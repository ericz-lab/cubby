// The HTTP side: the page, its API, the capabilities other apps and agents call, and the saved files.
// Errors answer { ok: false, error: <code> } with a fitting status; the page maps codes to its own language.
import type { Database } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";
import { APP, type Config } from "./config";
import { now } from "./db";
import type { Ctx } from "./fetchers";
import { Files, serveFile, typeOf } from "./files";
import { isUrl, sha16 } from "./ids";
import {
  addHighlight, createVideoUpload, deleteItem, getItem, getRow, listHighlights, listItems, type ListQuery, saveImage, saveText, saveUrl,
  type SaveResult, tagCounts,
} from "./items";
import type { ModelClient } from "./model";
import { EXT, sniffImage } from "./net";
import type { Pipeline } from "./pipeline";
import { categoryCounts, type Classifier, normalizeTree, setManualCategory } from "./taxonomy";
import type { Tools } from "./tools";

const ROOT = path.resolve(import.meta.dir, "..");
const PUBLIC = path.join(ROOT, "public");
const IMAGE_MAX = 20 * 1024 * 1024;
const BODY_MAX = 30 * 1024 * 1024;

export interface AppDeps { db: Database; cfg: Config; files: Files; tools: Tools; model: ModelClient; classifier: Classifier; pipeline: Pipeline }

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
const ok = (data: Record<string, unknown> = {}) => json({ ok: true, ...data });
const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => json({ ok: false, error, ...extra }, status);

class HttpError extends Error { constructor(public status: number, public code: string) { super(code); } }

async function body(req: Request): Promise<Record<string, unknown>> {
  if (Number(req.headers.get("content-length") || 0) > BODY_MAX) throw new HttpError(413, "too_large");
  try {
    const v = await req.json();
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch { throw new HttpError(400, "bad_json"); }
}
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? null : String(v));

/** Keep a picture from bytes (upload, capture, CLI). The same bytes land on the same item. */
export async function keepPicture(d: AppDeps, bytes: Uint8Array, o: { name?: string | null; note?: string | null }): Promise<SaveResult> {
  if (!bytes.length) return { error: "empty_file" };
  if (bytes.length > IMAGE_MAX) return { error: "image_too_large" };
  const type = sniffImage(bytes);
  if (!type) return { error: "not_an_image" };
  const id = `img:${sha16(bytes)}`;
  const existing = getRow(d.db, id);
  const fileUrl = existing ? "" : await d.files.write(id, `image.${EXT[type]}`, bytes);
  const r = saveImage(d.db, { id, fileUrl, name: o.name, note: o.note });
  d.pipeline.kick();
  return r;
}

/** One way in for every kind: a link, a note, or a link with the text that goes with it. */
export function keepInput(d: AppDeps, b: Record<string, unknown>): SaveResult {
  const url = str(b.url)?.trim(), text = str(b.text)?.trim();
  const note = str(b.note), content = str(b.content), title = str(b.title);
  let r: SaveResult;
  if (url && isUrl(url)) r = saveUrl(d.db, { url, note, content, title });
  else if (url || text) {
    const t = (url || text)!;
    r = isUrl(t) ? saveUrl(d.db, { url: t, note, content, title }) : saveText(d.db, { text: t, note });
  } else return { error: "nothing_to_keep" };
  if (!("error" in r)) d.pipeline.kick();
  return r;
}

const listQuery = (p: URLSearchParams): ListQuery => ({
  q: p.get("q") ?? "", type: p.get("type") ?? "", tag: p.get("tag") ?? "", category: p.get("category") ?? "", subcategory: p.get("subcategory") ?? "",
  status: p.get("status") ?? "", days: Number(p.get("days") || 0), limit: Number(p.get("limit") || 500),
});

/** A compact line per item, for agents and other apps. */
const brief = (it: ReturnType<typeof listItems>[number]) => ({
  id: it.id, type: it.type, status: it.status, title: it.title, url: it.url, summary: it.summary?.slice(0, 400) ?? null, tags: it.tags,
  saved_at: it.saved_at, page: `/?item=${encodeURIComponent(it.id)}`,
});

export function createHandler(d: AppDeps) {
  const { db } = d;

  async function route(req: Request, server?: { timeout(req: Request, s: number): void }): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname, m = req.method;

    if (p === "/healthz") return new Response("ok");

    // ---------- keep ----------
    if (p === "/api/collect" && m === "POST") {
      const r = keepInput(d, await body(req));
      return "error" in r ? fail(400, r.error) : ok({ data: r.item, existed: r.existed });
    }
    if (p === "/api/upload" && m === "POST") {
      const b = await body(req);
      const mm = /^data:[\w/.+-]*;base64,([A-Za-z0-9+/=]+)$/.exec(str(b.dataUrl) ?? "");
      if (!mm) return fail(400, "not_an_image");
      const r = await keepPicture(d, new Uint8Array(Buffer.from(mm[1]!, "base64")), { name: str(b.name), note: str(b.note) });
      return "error" in r ? fail(400, r.error) : ok({ data: r.item, existed: r.existed });
    }
    if (p === "/api/files" && m === "POST") {
      const form = await req.formData().catch(() => null);
      const file = form?.get("file");
      if (!(file instanceof Blob)) return fail(400, "no_file");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const r = await keepPicture(d, bytes, { name: (file as File).name ?? null, note: str(form!.get("note")) });
      return "error" in r ? fail(400, r.error) : ok({ data: r.item, existed: r.existed });
    }

    // the Space's capture hook (docs/events.md#capture): a picture from a client, idempotent on its id
    if (p === "/api/capture/image" && m === "POST") {
      const form = await req.formData().catch(() => null);
      const file = form?.get("file");
      const cid = str(form?.get("id"))?.slice(0, 100) ?? null;
      if (cid) {
        const seen = db.query("SELECT item_id FROM captures WHERE id = ?").get(cid) as { item_id: string } | null;
        const it = seen && getItem(db, seen.item_id);
        if (it) return ok({ url: `/?item=${encodeURIComponent(it.id)}`, label: it.title || "Picture", id: it.id });
      }
      if (!(file instanceof Blob)) return fail(400, "no_file");
      const r = await keepPicture(d, new Uint8Array(await file.arrayBuffer()), { name: (file as File).name ?? null, note: str(form!.get("text")) });
      if ("error" in r) return fail(400, r.error);
      if (cid) db.run("INSERT OR IGNORE INTO captures(id, item_id, created_at) VALUES(?, ?, ?)", [cid, r.item.id, now()]);
      return ok({ url: `/?item=${encodeURIComponent(r.item.id)}`, label: r.item.title || "Picture", id: r.item.id });
    }

    // capabilities for other apps and agents (space.yaml `provides`)
    if (p === "/api/save" && m === "POST") {
      const r = keepInput(d, await body(req));
      return "error" in r ? fail(400, r.error) : ok({ item: brief(r.item), existed: r.existed });
    }
    if (p === "/api/search" && (m === "POST" || m === "GET")) {
      const q = m === "POST" ? await body(req) : Object.fromEntries(url.searchParams);
      const items = listItems(db, { q: str(q.q) ?? "", type: str(q.type) ?? "", tag: str(q.tag) ?? "", category: str(q.category) ?? "",
        days: Number(q.days || 0), status: str(q.status) ?? "", limit: Math.min(100, Number(q.limit || 20)) });
      return ok({ items: items.map(brief) });
    }

    // ---------- videos ----------
    if (p === "/api/videos/upload" && m === "POST") {
      const b = await body(req);
      const size = Number(b.size || 0);
      if (!(size > 0)) return fail(400, "empty_file");
      if (size > d.cfg.videoUploadMaxMb * 1048576) return fail(413, "video_too_large");
      const ext = (/\.(mp4|mov|m4v|webm|3gp|mkv)$/i.exec(str(b.name) ?? "")?.[1] ?? (str(b.type)?.includes("quicktime") ? "mov" : "mp4")).toLowerCase();
      const placeholder = `pending/${crypto.randomUUID()}`;
      const { itemId, videoId } = createVideoUpload(db, { name: str(b.name), note: str(b.note), file: placeholder });
      const rel = path.relative(d.files.root, path.join(d.files.dir(itemId, `v${videoId}`), `video.${ext}`)).split(path.sep).join("/");
      db.run("UPDATE videos SET file = ? WHERE id = ?", [rel, videoId]);
      return ok({ data: { item: getItem(db, itemId), video: { id: videoId } } });
    }
    const mUp = /^\/api\/videos\/(\d+)\/upload$/.exec(p);
    if (mUp && m === "PUT") {
      server?.timeout(req, 0);
      const v = db.query("SELECT id, file, status FROM videos WHERE id = ? AND source = 'upload'").get(Number(mUp[1])) as { id: number; file: string; status: string } | null;
      if (!v) return fail(404, "not_found");
      if (v.status !== "uploading") return fail(409, "upload_closed");
      const file = d.files.resolve(v.file)!;
      const offset = Number(url.searchParams.get("offset") ?? -1);
      const have = fs.existsSync(file) ? fs.statSync(file).size : 0;
      if (offset !== 0 && offset !== have) return fail(409, "bad_offset", { size: have });
      const chunk = new Uint8Array(await req.arrayBuffer());
      if (offset + chunk.length > d.cfg.videoUploadMaxMb * 1048576) return fail(413, "video_too_large");
      if (offset === 0) fs.writeFileSync(file, chunk); else fs.appendFileSync(file, chunk);
      const size = fs.statSync(file).size;
      db.run("UPDATE videos SET bytes = ? WHERE id = ?", [size, v.id]);
      return ok({ data: { size } });
    }
    const mDone = /^\/api\/videos\/(\d+)\/upload\/done$/.exec(p);
    if (mDone && m === "POST") {
      const id = Number(mDone[1]);
      const v = db.query("SELECT status FROM videos WHERE id = ? AND source = 'upload'").get(id) as { status: string } | null;
      if (!v) return fail(404, "not_found");
      if (v.status === "uploading") void d.pipeline.finishUpload(id);
      return ok();
    }
    const mRetry = /^\/api\/videos\/(\d+)\/retry$/.exec(p);
    if (mRetry && m === "POST") {
      const r = db.run("UPDATE videos SET status = 'pending', error = NULL WHERE id = ? AND status IN ('failed', 'skipped') AND source != 'upload'", [Number(mRetry[1])]);
      if (!r.changes) return fail(409, "not_retryable");
      d.pipeline.kickVideos();
      return ok();
    }

    // ---------- items ----------
    if (p === "/api/items" && m === "GET") return ok({ data: listItems(db, listQuery(url.searchParams)) });
    if (p === "/api/tags" && m === "GET") return ok({ data: tagCounts(db, url.searchParams.get("category") ?? "") });
    const mHl = /^\/api\/items\/([^/]+)\/highlights$/.exec(p);
    if (mHl) {
      const id = decodeURIComponent(mHl[1]!);
      if (!getRow(db, id)) return fail(404, "not_found");
      if (m === "GET") return ok({ data: listHighlights(db, id) });
      if (m === "POST") {
        const h = addHighlight(db, id, await body(req));
        return h ? ok({ data: h }) : fail(400, "empty_quote");
      }
    }
    const mHlOne = /^\/api\/highlights\/(\d+)$/.exec(p);
    if (mHlOne) {
      const hid = Number(mHlOne[1]);
      if (m === "POST") {
        const b = await body(req);
        const r = db.run("UPDATE highlights SET note = ? WHERE id = ?", [str(b.note)?.slice(0, 5000) || null, hid]);
        return r.changes ? ok() : fail(404, "not_found");
      }
      if (m === "DELETE") return db.run("DELETE FROM highlights WHERE id = ?", [hid]).changes ? ok() : fail(404, "not_found");
    }
    const mCat = /^\/api\/items\/([^/]+)\/category$/.exec(p);
    if (mCat && m === "POST") {
      const id = decodeURIComponent(mCat[1]!);
      const b = await body(req);
      const r = setManualCategory(db, id, { category: str(b.category), subcategory: str(b.subcategory), auto: b.auto === true });
      if ("error" in r) return fail(r.status, r.error);
      if (b.auto === true) d.classifier.kick();
      return ok({ data: getItem(db, id) });
    }
    const mArch = /^\/api\/items\/([^/]+)\/archive$/.exec(p);
    if (mArch && m === "POST") {
      const id = decodeURIComponent(mArch[1]!);
      const row = getRow(db, id);
      if (!row) return fail(404, "not_found");
      if (row.type !== "webpage" || !row.url) return fail(400, "not_a_webpage");
      void d.pipeline.archive(id).catch(() => {});
      return ok();
    }
    const mRe = /^\/api\/items\/([^/]+)\/(retry|analyze)$/.exec(p);
    if (mRe && m === "POST") {
      const id = decodeURIComponent(mRe[1]!);
      const row = getRow(db, id);
      if (!row) return fail(404, "not_found");
      if (mRe[2] === "retry") { db.run("UPDATE items SET status = 'pending', error = NULL WHERE id = ?", [id]); d.pipeline.kick(); }
      else void d.pipeline.analyze(id).then(() => d.classifier.kick());
      return ok();
    }
    const mItem = /^\/api\/items\/([^/]+)$/.exec(p);
    if (mItem) {
      const id = decodeURIComponent(mItem[1]!);
      if (m === "GET") { const it = getItem(db, id); return it ? ok({ data: it }) : fail(404, "not_found"); }
      if (m === "DELETE") {
        if (!deleteItem(db, id)) return fail(404, "not_found");
        d.files.remove(id);
        return ok();
      }
    }

    // ---------- topics ----------
    if (p === "/api/categories" && m === "GET") return ok({ data: { ...categoryCounts(db), status: d.classifier.status() } });
    if (p === "/api/taxonomy/generate" && m === "POST") {
      const b = await body(req);
      const r = d.classifier.generate({ hint: str(b.hint) ?? "" });
      return r.error ? fail(409, r.error) : ok({ started: r.started });
    }
    if (p === "/api/taxonomy" && m === "PUT") {
      try { d.classifier.save(normalizeTree(await body(req))); } catch (e) { return e instanceof HttpError ? fail(e.status, e.code) : fail(400, "bad_tree", { detail: (e as Error).message }); }
      return ok();
    }
    if (p === "/api/classify" && m === "POST") {
      const b = await body(req);
      if (!d.model.available()) return fail(409, "no_model");
      const n = b.all === true ? d.classifier.requeue() : (d.classifier.kick(), 0);
      return ok({ requeued: n, status: d.classifier.status() });
    }
    if (p === "/api/status" && m === "GET") {
      return ok({ app: APP, model: d.model.available(), tools: Object.fromEntries(Object.entries(d.tools).map(([k, v]) => [k, !!v])) });
    }

    // ---------- saved files ----------
    const mSnap = /^\/archive\/(\d+)$/.exec(p);
    if (mSnap && m === "GET") {
      const a = db.query("SELECT file FROM archives WHERE id = ? AND status = 'done'").get(Number(mSnap[1])) as { file: string } | null;
      const file = a && d.files.resolve(a.file);
      if (!file || !fs.existsSync(file)) return new Response("Not found", { status: 404 });
      const headers: Record<string, string> = {
        "content-type": "text/html; charset=utf-8",
        // replayed with no scripts, no forms, no requests out, and no access to this app's origin
        "content-security-policy": "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline' data:; font-src data:; media-src data:",
        "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "private, max-age=3600",
      };
      const gz = fs.readFileSync(file);
      if (/\bgzip\b/.test(req.headers.get("accept-encoding") ?? "")) return new Response(gz, { headers: { ...headers, "content-encoding": "gzip" } });
      return new Response(Bun.gunzipSync(gz), { headers });
    }
    if (p.startsWith("/files/") && (m === "GET" || m === "HEAD")) {
      const file = d.files.resolve(p);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile() || path.basename(file).startsWith(".")) return new Response("Not found", { status: 404 });
      return serveFile(req, file, { "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'", "x-content-type-options": "nosniff" });
    }

    // ---------- the page ----------
    if (m === "GET" || m === "HEAD") {
      if (p === "/icon.svg" || p === "/favicon.ico") return serveFile(req, path.join(ROOT, "icon.svg"), { "content-type": "image/svg+xml" });
      const rel = p === "/" ? "index.html" : decodeURIComponent(p.slice(1));
      const file = path.resolve(PUBLIC, rel);
      if (file.startsWith(PUBLIC + path.sep) && !/\.test\.js$/.test(file) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        return new Response(Bun.file(file), { headers: { "content-type": typeOf(file), "cache-control": rel === "index.html" ? "no-cache" : "public, max-age=300" } });
      }
    }
    if (p.startsWith("/api/")) return fail(404, "no_such_route");
    return new Response("Not found", { status: 404 });
  }

  return async (req: Request, server?: { timeout(req: Request, s: number): void }) => {
    try {
      return await route(req, server);
    } catch (e) {
      if (e instanceof HttpError) return fail(e.status, e.code);
      console.error(`[http] ${req.method} ${new URL(req.url).pathname}: ${(e as Error).stack}`);
      return fail(500, "internal");
    }
  };
}

export type { Ctx };
