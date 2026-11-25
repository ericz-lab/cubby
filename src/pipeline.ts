// The work behind each saved item, in the app's own process: fetch it, keep a copy of a web page, download
// videos, then ask the model for a summary and tags and let the sorter place it. Items go one at a time;
// videos have their own line so a long download never holds up the rest.
import type { Database } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";
import { type ItemRow, type Media, now, safeArr, safeObj } from "./db";
import { type Ctx, downloadTo, type Fetched, fetchImageLink, fetchVideoLink, fetchWebpage, fetchXPost, Gone } from "./fetchers";
import { getRow } from "./items";
import { analysisPrompt, type ModelClient, readAnalysis } from "./model";
import { fetchHtml, sniffImage } from "./net";
import { makeSnapshot } from "./snapshot";
import type { Classifier } from "./taxonomy";
import { poster, probe, screenshot, ytdlpDownload } from "./tools";

const MODEL_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MODEL_MAX = 5 * 1024 * 1024;

export interface Pipeline {
  kick(): void;
  kickVideos(): void;
  archive(itemId: string): Promise<void>;
  analyze(itemId: string): Promise<void>;
  finishUpload(videoId: number): Promise<void>;
  idle(): Promise<void>;
  stop(): void;
}

export function createPipeline({ db, ctx, model, classifier, log = console }: {
  db: Database; ctx: Ctx; model: ModelClient; classifier: Classifier; log?: Pick<Console, "log" | "error">;
}): Pipeline {
  let running: Promise<void> | null = null, again = false, stopped = false;
  let videoRunning: Promise<void> | null = null, videoAgain = false;
  const pendingWork = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>) => { pendingWork.add(p); p.finally(() => pendingWork.delete(p)); return p; };

  // a restart leaves nothing half done: interrupted work goes back to the queue
  db.run("UPDATE items SET status = 'pending' WHERE status = 'processing'");
  db.run("UPDATE archives SET status = 'failed', error = 'interrupted by a restart' WHERE status IN ('pending', 'processing')");
  db.run("UPDATE videos SET status = 'pending' WHERE status = 'processing'");

  const setNotes = (media: Media, notes: string[]) => { if (notes.length) media.notes = [...new Set([...(media.notes ?? []), ...notes])]; else delete media.notes; return media; };

  async function fetchFor(row: ItemRow): Promise<Fetched> {
    switch (row.type) {
      case "webpage": return fetchWebpage(ctx, row.id, row.url!);
      case "x": return fetchXPost(ctx, row.id, row.url!);
      case "video": return row.url ? fetchVideoLink(ctx, row.id, row.url) : { media: safeObj(row.media), notes: [] };
      case "image": return row.url && !safeObj(row.media).upload ? fetchImageLink(ctx, row.id, row.url) : { media: safeObj(row.media), notes: [] };
      case "text": return { content: row.content, media: {}, notes: [] };
    }
  }

  async function processItem(row: ItemRow) {
    db.run("UPDATE items SET status = 'processing', error = NULL WHERE id = ?", [row.id]);
    let f: Fetched;
    try {
      f = await fetchFor(row);
    } catch (e) {
      // content the caller handed over is enough on its own
      if (row.provided) f = { media: safeObj(row.media), notes: [`fetching failed (${(e as Error).message}); kept the text that came with it`] };
      else {
        const msg = (e as Error).message || String(e);
        db.run("UPDATE items SET status = 'failed', error = ?, processed_at = ? WHERE id = ?", [`${e instanceof Gone ? "" : "fetch: "}${msg}`.slice(0, 500), now(), row.id]);
        log.error(`[item] ${row.id}: ${msg}`);
        return;
      }
    }
    const content = row.provided ?? f.content ?? null;
    const media = setNotes({ ...safeObj(row.media), ...f.media }, f.notes);
    db.run(`UPDATE items SET status = 'done', title = COALESCE(?, title), author = COALESCE(?, author), site = COALESCE(?, site), content = ?,
      media = ?, published_at = COALESCE(?, published_at), error = NULL, processed_at = ?,
      categorized_at = CASE WHEN category_source = 'manual' THEN categorized_at ELSE NULL END WHERE id = ?`,
      [row.title ? null : f.title ?? null, f.author ?? null, f.site ?? null, content, JSON.stringify(media), f.published_at ?? null, now(), row.id]);
    for (const v of f.videos ?? []) {
      if (db.query("SELECT 1 FROM videos WHERE item_id = ? AND idx = ?").get(row.id, v.idx)) continue;
      db.run(`INSERT INTO videos(item_id, idx, source, url, status, poster, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)`,
        [row.id, v.idx, v.source, v.url, v.source === "link" && !ctx.tools.ytdlp ? "skipped" : "pending", v.poster?.replace(/^\/files\//, "") ?? null, now()]);
    }
    if (f.videos?.length) kickVideos();
    await analyze(row.id);
    classifier.kick();
    if (row.type === "webpage" && f.page) await archiveFrom(row.id, f.page.html, f.page.url);
  }

  /** Images of an item the model can look at (as bytes), at most four. */
  function imagesFor(row: ItemRow): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (const u of safeObj(row.media).images ?? []) {
      if (out.length >= 4) break;
      const file = ctx.files.resolve(u);
      if (!file || !fs.existsSync(file) || fs.statSync(file).size > MODEL_MAX) continue;
      const bytes = new Uint8Array(fs.readFileSync(file));
      if (MODEL_TYPES.includes(sniffImage(bytes) ?? "")) out.push(bytes);
    }
    return out;
  }

  async function analyze(itemId: string) {
    const row = getRow(db, itemId);
    if (!row || row.status !== "done") return;
    if (!model.available()) {
      db.run("UPDATE items SET ai_error = ? WHERE id = ?", ["no_model", itemId]);
      return;
    }
    const text = row.content ?? "";
    const images = ["image", "x", "video"].includes(row.type) || text.length < 200 ? imagesFor(row) : [];
    if (!text.trim() && !images.length) { db.run("UPDATE items SET ai_error = ? WHERE id = ?", ["nothing_to_read", itemId]); return; }
    try {
      const a = readAnalysis(await model.run(analysisPrompt({ type: row.type, title: row.title, note: row.note, content: text, language: ctx.cfg.summaryLanguage,
        hasImages: images.length > 0 }), { tag: "analyze", images }));
      const keepTitle = row.title && !(row.type === "x" || row.type === "image" || (row.type === "video" && !row.url));
      db.run(`UPDATE items SET summary = ?, tags = ?, title = ?, ai_error = NULL,
        categorized_at = CASE WHEN category_source = 'manual' THEN categorized_at ELSE NULL END WHERE id = ?`,
        [a.summary, JSON.stringify(a.tags.length ? a.tags : safeArr(row.tags)), keepTitle ? row.title : a.title ?? row.title, itemId]);
    } catch (e) {
      db.run("UPDATE items SET ai_error = ? WHERE id = ?", [`model: ${(e as Error).message}`.slice(0, 500), itemId]);
      log.error(`[analyze] ${itemId}: ${(e as Error).message}`);
    }
  }

  async function archiveFrom(itemId: string, html: string, pageUrl: string) {
    const t = now();
    const id = Number(db.run("INSERT INTO archives(item_id, status, created_at) VALUES(?, 'processing', ?)", [itemId, t]).lastInsertRowid);
    try {
      const snap = await makeSnapshot(html, pageUrl, { maxBytes: ctx.cfg.snapshotMaxMb * 1024 * 1024 });
      const raw = Buffer.from(snap.html);
      const gz = Bun.gzipSync(raw);
      const dir = ctx.files.dir(itemId);
      const file = path.join(dir, `snapshot-${id}.html.gz`);
      await Bun.write(file, gz);
      const rel = path.relative(ctx.files.root, file).split(path.sep).join("/");
      db.run(`UPDATE archives SET status = 'done', file = ?, bytes = ?, raw_bytes = ?, final_url = ?, degraded = ?, captured_at = ? WHERE id = ?`,
        [rel, gz.length, raw.length, pageUrl, snap.degraded, now(), id]);
      // the first screen, for the grid; only with a local browser
      if (ctx.tools.chrome) {
        const tmp = path.join(dir, `.snapshot-${id}.html`);
        await Bun.write(tmp, raw);
        try {
          const out = await screenshot(ctx.tools.chrome, tmp, path.join(dir, "shot.png"));
          if (out && fs.statSync(out).size > 15000) {
            const row = getRow(db, itemId);
            const media = safeObj(row?.media);
            media.shot = { url: `${ctx.files.urlOf(out)}?v=${id}`, w: 1280, h: 800 };
            db.run("UPDATE items SET media = ? WHERE id = ?", [JSON.stringify(media), itemId]);
          }
        } finally { fs.rmSync(tmp, { force: true }); }
      }
    } catch (e) {
      db.run("UPDATE archives SET status = 'failed', error = ? WHERE id = ?", [(e as Error).message.slice(0, 300), id]);
      log.error(`[archive] ${itemId}: ${(e as Error).message}`);
    }
  }

  async function archive(itemId: string) {
    const row = getRow(db, itemId);
    if (!row?.url || row.type !== "webpage") return;
    const page = await fetchHtml(row.url);
    await archiveFrom(itemId, page.html, page.url);
  }

  async function processVideo(v: { id: number; item_id: string; source: string; url: string | null; poster: string | null }) {
    db.run("UPDATE videos SET status = 'processing', error = NULL WHERE id = ?", [v.id]);
    const dir = ctx.files.dir(v.item_id, `v${v.id}`);
    try {
      let file: string;
      if (v.source === "link") {
        if (!ctx.tools.ytdlp) throw new Error("yt-dlp is not installed on this machine");
        file = await ytdlpDownload(ctx.tools.ytdlp, v.url!, dir, { maxMb: ctx.cfg.videoMaxMb, ffmpeg: ctx.tools.ffmpeg });
      } else {
        const ext = /\.(mp4|m4v|mov|webm)(\?|$)/i.exec(v.url ?? "")?.[1]?.toLowerCase() ?? "mp4";
        file = path.join(dir, `video.${ext}`);
        await downloadTo(v.url!, file, ctx.cfg.videoMaxMb * 1024 * 1024);
      }
      await finishFile(v.id, v.item_id, file, v.poster);
    } catch (e) {
      db.run("UPDATE videos SET status = 'failed', error = ? WHERE id = ?", [(e as Error).message.slice(0, 300), v.id]);
      log.error(`[video] ${v.item_id}#${v.id}: ${(e as Error).message}`);
    }
  }

  /** A video file is on disk: its size, length, frame size and a poster when ffmpeg is there. */
  async function finishFile(videoId: number, itemId: string, file: string, posterRel: string | null) {
    const rel = (p: string) => path.relative(ctx.files.root, p).split(path.sep).join("/");
    const facts = ctx.tools.ffprobe ? await probe(ctx.tools.ffprobe, file) : { duration: null, width: null, height: null };
    let poster_ = posterRel;
    if (!poster_ && ctx.tools.ffmpeg) {
      const out = await poster(ctx.tools.ffmpeg, file, path.join(path.dirname(file), "poster.jpg"));
      if (out) poster_ = rel(out);
    }
    db.run(`UPDATE videos SET status = 'done', file = ?, bytes = ?, duration = ?, width = ?, height = ?, poster = ?, stored_at = ?, error = NULL WHERE id = ?`,
      [rel(file), fs.statSync(file).size, facts.duration, facts.width, facts.height, poster_, now(), videoId]);
    // an uploaded video's item gets the poster as its picture, so the grid and the model have something to see
    const row = getRow(db, itemId);
    if (row && poster_) {
      const media = safeObj(row.media);
      if (!media.images?.length) {
        media.images = [`/files/${poster_}`];
        if (facts.width && facts.height) { media.width = facts.width; media.height = facts.height; }
        if (facts.duration) media.duration = facts.duration;
        db.run("UPDATE items SET media = ? WHERE id = ?", [JSON.stringify(media), itemId]);
        if (!row.summary) await analyze(itemId);
        classifier.kick();
      }
    }
  }

  async function finishUpload(videoId: number) {
    const v = db.query("SELECT id, item_id, file, poster FROM videos WHERE id = ?").get(videoId) as { id: number; item_id: string; file: string; poster: string | null } | null;
    if (!v) return;
    const file = ctx.files.resolve(v.file);
    if (!file || !fs.existsSync(file)) { db.run("UPDATE videos SET status = 'failed', error = 'the upload has no file' WHERE id = ?", [videoId]); return; }
    db.run("UPDATE videos SET status = 'processing' WHERE id = ?", [videoId]);
    try { await finishFile(videoId, v.item_id, file, v.poster); }
    catch (e) { db.run("UPDATE videos SET status = 'failed', error = ? WHERE id = ?", [(e as Error).message.slice(0, 300), videoId]); }
  }

  async function loop() {
    while (!stopped) {
      const row = db.query("SELECT * FROM items WHERE status = 'pending' ORDER BY saved_at LIMIT 1").get() as ItemRow | null;
      if (!row) break;
      try { await processItem(row); } catch (e) {
        db.run("UPDATE items SET status = 'failed', error = ? WHERE id = ?", [`internal: ${(e as Error).message}`.slice(0, 500), row.id]);
        log.error(`[item] ${row.id}: ${(e as Error).stack}`);
      }
    }
  }
  async function videoLoop() {
    while (!stopped) {
      const v = db.query("SELECT id, item_id, source, url, poster FROM videos WHERE status = 'pending' ORDER BY id LIMIT 1").get() as
        { id: number; item_id: string; source: string; url: string | null; poster: string | null } | null;
      if (!v) break;
      await processVideo(v);
    }
  }

  function kick() {
    if (running) { again = true; return; }
    running = track((async () => { do { again = false; await loop(); } while (again && !stopped); })().finally(() => { running = null; }));
  }
  function kickVideos() {
    if (videoRunning) { videoAgain = true; return; }
    videoRunning = track((async () => { do { videoAgain = false; await videoLoop(); } while (videoAgain && !stopped); })().finally(() => { videoRunning = null; }));
  }

  return {
    kick, kickVideos,
    archive: (id) => track(archive(id)),
    analyze: (id) => track(analyze(id)),
    finishUpload: (id) => track(finishUpload(id)),
    async idle() { while (pendingWork.size) await Promise.allSettled([...pendingWork]); },
    stop() { stopped = true; },
  };
}
