// Items in the database: keeping, reading, listing, deleting, highlights. Saving the same link, text or
// picture again lands on the same item; a failed one goes back to the queue.
import type { Database } from "bun:sqlite";
import crypto from "node:crypto";
import { type ItemRow, type ItemType, type Media, now, safeArr, safeObj } from "./db";
import { classifyUrl, sha16 } from "./ids";
import { UNSORTED, UNSORTED_SQL } from "./taxonomy";

export const MAX_TEXT = 200_000;

export interface ItemView extends Omit<ItemRow, "tags" | "media" | "provided"> {
  tags: string[];
  media: Media;
  archives?: ArchiveView[];
  videos?: VideoView[];
}
export interface ArchiveView { id: number; status: string; captured_at: string | null; bytes: number | null; degraded: string | null; error: string | null }
export interface VideoView {
  id: number; idx: number; source: string; status: string; src: string | null; poster: string | null;
  bytes: number | null; duration: number | null; width: number | null; height: number | null; error: string | null;
}

export type SaveResult = { item: ItemView; existed: boolean } | { error: string };

const clip = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);

export function view(r: ItemRow): ItemView {
  const { provided: _p, ...rest } = r;
  return { ...rest, tags: safeArr(r.tags), media: safeObj(r.media) };
}

export function getRow(db: Database, id: string): ItemRow | null {
  return db.query("SELECT * FROM items WHERE id = ?").get(id) as ItemRow | null;
}

export function getItem(db: Database, id: string): ItemView | null {
  const r = getRow(db, id);
  if (!r) return null;
  const archives = db.query(`SELECT id, status, captured_at, bytes, degraded, error FROM archives WHERE item_id = ? ORDER BY id DESC`).all(id) as ArchiveView[];
  const videos = (db.query(`SELECT * FROM videos WHERE item_id = ? ORDER BY idx, id`).all(id) as Record<string, unknown>[]).map((v) => ({
    id: v.id as number, idx: v.idx as number, source: v.source as string, status: v.status as string,
    src: v.status === "done" && v.file ? `/files/${v.file}` : null, poster: v.poster ? `/files/${v.poster}` : null,
    bytes: v.bytes as number | null, duration: v.duration as number | null, width: v.width as number | null, height: v.height as number | null,
    error: v.error as string | null,
  }));
  return { ...view(r), archives, videos };
}

/** Keep a link. `content` handed over by the caller is used instead of what fetching finds. */
export function saveUrl(db: Database, o: { url: string; note?: string | null; content?: string | null; title?: string | null }): SaveResult {
  const k = classifyUrl(o.url.trim());
  if (!k) return { error: "bad_url" };
  const note = clip(o.note, 2000), provided = clip(o.content, MAX_TEXT), title = clip(o.title, 300);
  const old = getRow(db, k.id);
  if (!old) {
    db.run(`INSERT INTO items(id, type, url, site, title, note, provided, status, saved_at) VALUES(?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [k.id, k.type, o.url.trim(), k.site, title, note, provided, now()]);
  } else if (old.status === "failed" || provided) {
    db.run(`UPDATE items SET status = 'pending', error = NULL, note = COALESCE(?, note), provided = COALESCE(?, provided), title = COALESCE(?, title) WHERE id = ?`,
      [note, provided, title, k.id]);
  } else if (note) {
    db.run("UPDATE items SET note = ? WHERE id = ?", [note, k.id]);
  }
  return { item: getItem(db, k.id)!, existed: !!old };
}

/** Keep text as a note, exactly as written. */
export function saveText(db: Database, o: { text: string; note?: string | null }): SaveResult {
  const text = String(o.text ?? "").trim();
  if (text.length < 1) return { error: "empty_text" };
  if (text.length > MAX_TEXT) return { error: "text_too_long" };
  const id = `text:${sha16(text)}`;
  const old = getRow(db, id);
  if (!old) {
    const firstLine = text.split("\n")[0]!.trim();
    const title = firstLine.length <= 80 && text.includes("\n") ? firstLine : null;
    db.run(`INSERT INTO items(id, type, title, content, note, status, saved_at) VALUES(?, 'text', ?, ?, ?, 'pending', ?)`, [id, title, text, clip(o.note, 2000), now()]);
  } else if (old.status === "failed") {
    db.run(`UPDATE items SET status = 'pending', error = NULL WHERE id = ?`, [id]);
  }
  return { item: getItem(db, id)!, existed: !!old };
}

/** Keep a picture already written to disk (`url` is its /files/ address). The id follows the bytes. */
export function saveImage(db: Database, o: { id: string; fileUrl: string; name?: string | null; note?: string | null; source?: string | null }): SaveResult {
  const old = getRow(db, o.id);
  if (!old) {
    const title = o.name ? o.name.replace(/\.[A-Za-z0-9]{1,5}$/, "").slice(0, 200) : null;
    const media: Media = { images: [o.fileUrl], upload: true };
    db.run(`INSERT INTO items(id, type, url, site, title, note, media, status, saved_at) VALUES(?, 'image', ?, ?, ?, ?, ?, 'pending', ?)`,
      [o.id, o.source ?? null, null, title, clip(o.note, 2000), JSON.stringify(media), now()]);
  } else if (old.status === "failed") {
    db.run(`UPDATE items SET status = 'pending', error = NULL WHERE id = ?`, [o.id]);
  }
  return { item: getItem(db, o.id)!, existed: !!old };
}

/** An uploaded video: the item first (done at once), the bytes follow in pieces into its videos row. */
export function createVideoUpload(db: Database, o: { name?: string | null; note?: string | null; file: string }) {
  const id = `vid:${crypto.randomBytes(8).toString("hex")}`;
  const title = String(o.name ?? "").replace(/\.[A-Za-z0-9]{1,5}$/, "").trim().slice(0, 200) || null;
  const t = now();
  db.run(`INSERT INTO items(id, type, title, note, media, status, saved_at, processed_at) VALUES(?, 'video', ?, ?, ?, 'done', ?, ?)`,
    [id, title, clip(o.note, 2000), JSON.stringify({ upload: true }), t, t]);
  const r = db.run(`INSERT INTO videos(item_id, idx, source, status, file, bytes, created_at) VALUES(?, 0, 'upload', 'uploading', ?, 0, ?)`, [id, o.file, t]);
  return { itemId: id, videoId: Number(r.lastInsertRowid) };
}

export interface ListQuery { q?: string; type?: string; tag?: string; category?: string; subcategory?: string; days?: number; status?: string; limit?: number }

export function listItems(db: Database, f: ListQuery = {}): ItemView[] {
  const cond: string[] = [], args: (string | number)[] = [];
  for (const word of (f.q ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 8)) {
    cond.push("(title LIKE ? OR summary LIKE ? OR content LIKE ? OR note LIKE ? OR tags LIKE ? OR author LIKE ? OR url LIKE ?)");
    args.push(...Array<string>(7).fill(`%${word}%`));
  }
  if (f.type) { cond.push("type = ?"); args.push(f.type); }
  if (f.tag) { cond.push("tags LIKE ?"); args.push(`%${JSON.stringify(f.tag)}%`); }
  if (f.category === UNSORTED) cond.push(UNSORTED_SQL);
  else if (f.category) { cond.push("category = ?"); args.push(f.category); }
  if (f.subcategory) { cond.push("subcategory = ?"); args.push(f.subcategory); }
  if (f.status) { cond.push("status = ?"); args.push(f.status); }
  if (f.days && f.days > 0) { cond.push("saved_at >= ?"); args.push(new Date(Date.now() - f.days * 86400000).toISOString()); }
  const limit = Math.min(500, Math.max(1, f.limit ?? 500));
  // the list leaves out the full text; a note without a summary shows its first lines instead
  const rows = db.query(`SELECT id, type, url, title, author, site,
      CASE WHEN summary IS NULL AND type = 'text' THEN substr(content, 1, 240) ELSE summary END AS summary,
      NULL AS content, NULL AS provided, tags, media, note, status, error, ai_error, published_at, saved_at, processed_at,
      category, subcategory, category_source, categorized_at
    FROM items ${cond.length ? "WHERE " + cond.join(" AND ") : ""} ORDER BY saved_at DESC LIMIT ?`).all(...args, limit) as ItemRow[];
  return rows.map(view);
}

export function tagCounts(db: Database, category = ""): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  const rows = (category === UNSORTED ? db.query(`SELECT tags FROM items WHERE ${UNSORTED_SQL}`).all()
    : category ? db.query("SELECT tags FROM items WHERE status = 'done' AND category = ?").all(category)
    : db.query("SELECT tags FROM items WHERE status = 'done'").all()) as { tags: string | null }[];
  for (const r of rows) for (const t of safeArr(r.tags)) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
}

export function deleteItem(db: Database, id: string): boolean {
  return db.run("DELETE FROM items WHERE id = ?", [id]).changes > 0;
}

export const listHighlights = (db: Database, itemId: string) => db.query("SELECT * FROM highlights WHERE item_id = ? ORDER BY id").all(itemId);

export function addHighlight(db: Database, itemId: string, h: { quote?: unknown; prefix?: unknown; suffix?: unknown; note?: unknown }) {
  const quote = clip(h.quote, 5000);
  if (!quote) return null;
  const r = db.run(`INSERT INTO highlights(item_id, quote, prefix, suffix, note, created_at) VALUES(?, ?, ?, ?, ?, ?)`,
    [itemId, quote, String(h.prefix ?? "").slice(0, 200), String(h.suffix ?? "").slice(0, 200), clip(h.note, 5000), now()]);
  return db.query("SELECT * FROM highlights WHERE id = ?").get(Number(r.lastInsertRowid));
}

export type { ItemType };
