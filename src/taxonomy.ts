// Topics: the server owns the topic tree and every item's topic.
// Two levels: up to 12 top topics and up to 8 subtopics each; ids are English slugs, a subtopic id is `<top>/<sub>`.
// The model designs the tree bottom-up from what is in the library (tag `taxonomy`), then sorts items into it in
// batches (tag `classify`). Rules: when the model is unsure the item stays unsorted (NULL), never forced; a topic
// set by hand (category_source = 'manual') is never overwritten by the model. A failed batch stops the run and
// leaves its error in the status; the next trigger (a new item, "sort again", a restart) continues.
import type { Database } from "bun:sqlite";

const now = () => new Date().toISOString();

export interface CategoryRow {
  id: string;
  parent: string | null;
  name_zh: string;
  name_en: string;
  description: string | null;
  position: number;
}
export type CategoryNode = CategoryRow & { count?: number; children: (CategoryRow & { count?: number })[] };

export function initTaxonomy(db: Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    parent TEXT,
    name_zh TEXT NOT NULL,
    name_en TEXT NOT NULL,
    description TEXT,                -- what belongs here and what does not; shown to the model when sorting
    position INTEGER NOT NULL DEFAULT 0
  )`);
}

export const getTaxonomy = (db: Database) =>
  db.query("SELECT id, parent, name_zh, name_en, description, position FROM categories ORDER BY position, id").all() as CategoryRow[];

const slug = (s: unknown) =>
  String(s ?? "").split("/").pop()!.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const text = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

type Raw = Record<string, unknown>;

/** A tree from the model or a person → rows; anything malformed throws instead of being guessed. */
export function normalizeTree(input: unknown): CategoryRow[] {
  const list = Array.isArray(input) ? input : (input as Raw | null)?.categories;
  if (!Array.isArray(list) || list.length < 2 || list.length > 12) throw new Error("the tree needs 2–12 top topics");
  const rows: CategoryRow[] = [];
  const seen = new Set<string>();
  list.forEach((c: Raw, i: number) => {
    const id = slug(c?.id), zh = text(c?.zh ?? c?.name_zh, 20), en = text(c?.en ?? c?.name_en, 40);
    if (!id || !(zh || en) || seen.has(id)) throw new Error(`top topic #${i + 1} has no id or name, or a repeated id`);
    seen.add(id);
    rows.push({ id, parent: null, name_zh: zh || en, name_en: en || zh, description: text(c.description, 200) || null, position: i });
    const kids = Array.isArray(c.children) ? (c.children as Raw[]) : [];
    if (kids.length > 8) throw new Error(`"${en || zh}" has more than 8 subtopics`);
    kids.forEach((s, j) => {
      const sid = `${id}/${slug(s?.id)}`, szh = text(s?.zh ?? s?.name_zh, 20), sen = text(s?.en ?? s?.name_en, 40);
      if (sid.endsWith("/") || !(szh || sen) || seen.has(sid)) throw new Error(`subtopic #${j + 1} of "${en || zh}" has no id or name, or a repeated id`);
      seen.add(sid);
      rows.push({ id: sid, parent: id, name_zh: szh || sen, name_en: sen || szh, description: text(s.description, 200) || null, position: j });
    });
  });
  return rows;
}

export function treeOf<T extends CategoryRow>(rows: T[]): (T & { children: T[] })[] {
  return rows.filter((r) => !r.parent).map((t) => ({ ...t, children: rows.filter((r) => r.parent === t.id) }));
}

/** Replace the tree: a hand-set topic whose top topic survives is kept; everything else is sorted again. */
export function saveTaxonomy(db: Database, rows: CategoryRow[]) {
  db.transaction(() => {
    db.run("DELETE FROM categories");
    const ins = db.prepare("INSERT INTO categories(id, parent, name_zh, name_en, description, position) VALUES(?, ?, ?, ?, ?, ?)");
    for (const r of rows) ins.run(r.id, r.parent, r.name_zh, r.name_en, r.description, r.position);
    db.run(`UPDATE items SET category_source = NULL WHERE category_source = 'manual'
      AND (category IS NULL OR category NOT IN (SELECT id FROM categories WHERE parent IS NULL))`);
    db.run(`UPDATE items SET subcategory = NULL WHERE subcategory IS NOT NULL
      AND subcategory NOT IN (SELECT id FROM categories WHERE parent = items.category)`);
    db.run(`UPDATE items SET categorized_at = NULL WHERE category_source IS NOT 'manual'`);
  })();
}

export const UNSORTED = "__unsorted";
/** "Recently added": kept in the last RECENT_DAYS days (public/app.js uses the same number). */
export const RECENT_DAYS = 7;
export const UNSORTED_SQL = `status = 'done' AND (category IS NULL OR category NOT IN (SELECT id FROM categories WHERE parent IS NULL))`;

const count1 = (db: Database, sql: string, ...args: (string | number)[]) => (db.query(sql).get(...args) as { n: number }).n;

export function categoryCounts(db: Database) {
  const rows = getTaxonomy(db);
  const count = new Map(rows.map((r) => [r.id, 0]));
  const groups = db.query(`SELECT category, subcategory, COUNT(*) n FROM items WHERE status = 'done' GROUP BY category, subcategory`).all() as {
    category: string | null; subcategory: string | null; n: number;
  }[];
  for (const r of groups) {
    if (r.category && count.has(r.category)) count.set(r.category, count.get(r.category)! + r.n);
    if (r.subcategory && count.has(r.subcategory)) count.set(r.subcategory, count.get(r.subcategory)! + r.n);
  }
  return {
    categories: treeOf(rows.map((r) => ({ ...r, count: count.get(r.id) ?? 0 }))),
    total: count1(db, "SELECT COUNT(*) n FROM items"),
    unsorted: count1(db, `SELECT COUNT(*) n FROM items WHERE ${UNSORTED_SQL}`),
    manual: count1(db, `SELECT COUNT(*) n FROM items WHERE category_source = 'manual'`),
    recent: count1(db, "SELECT COUNT(*) n FROM items WHERE saved_at >= ?", new Date(Date.now() - RECENT_DAYS * 86400000).toISOString()),
  };
}

export type ManualResult = { ok: true } | { error: string; status: number };

export function setManualCategory(db: Database, id: string, o: { category?: string | null; subcategory?: string | null; auto?: boolean }): ManualResult {
  if (!db.query("SELECT 1 FROM items WHERE id = ?").get(id)) return { error: "not_found", status: 404 };
  if (o.auto) {
    db.run("UPDATE items SET category_source = NULL, categorized_at = NULL WHERE id = ?", [id]);
    return { ok: true };
  }
  const category = o.category || null, subcategory = o.subcategory || null;
  if (category && !db.query("SELECT id FROM categories WHERE id = ? AND parent IS NULL").get(category)) return { error: "unknown_topic", status: 400 };
  if (subcategory && !db.query("SELECT id FROM categories WHERE id = ? AND parent = ?").get(subcategory, category))
    return { error: "unknown_subtopic", status: 400 };
  db.run(`UPDATE items SET category = ?, subcategory = ?, category_source = 'manual', categorized_at = ? WHERE id = ?`, [category, subcategory, now(), id]);
  return { ok: true };
}

export const requeueAll = (db: Database) => db.run(`UPDATE items SET categorized_at = NULL WHERE category_source IS NOT 'manual'`).changes;

const TYPE_NAME: Record<string, string> = { webpage: "web page", x: "X post", video: "video", image: "picture", text: "note" };

interface Sample { type: string; title: string | null; tags: string | null; summary: string | null; note?: string | null; id?: string }
const tagsOf = (s: string | null) => {
  try {
    const v = JSON.parse(s ?? "");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

function describeTree(rows: CategoryRow[]) {
  return treeOf(rows).map((t) => [`- ${t.id}: ${t.name_en} / ${t.name_zh} — ${t.description || ""}`,
    ...t.children.map((c) => `  - ${c.id}: ${c.name_en} / ${c.name_zh} — ${c.description || ""}`)].join("\n")).join("\n");
}

/** `hint`: topics the person asked for in their own words; they come before the principles below. */
export function taxonomyPrompt(items: Sample[], current: CategoryRow[] = [], hint = ""): string {
  const lines = items.map((it, i) => `${i + 1}. [${TYPE_NAME[it.type] || it.type}] ${text(it.title || it.summary, 70)} | ${tagsOf(it.tags).join(", ")}`);
  const cur = current.length ? `\nThe current tree (keep the id and name of a topic whose meaning stays; change only what is needed):\n${describeTree(current)}\n` : "";
  const want = text(hint, 300)
    ? `\nThe person asked for these topics: "${text(hint, 300)}". Each one gets its own top topic, named in their words (small changes allowed),\n` +
      `with the boundary they mean, even where it crosses the subject/form line below; design the other topics around them without overlap.\n`
    : "";
  return `You are an information architect designing the topic tree of one person's collection. Below are ${items.length} saved items (type, title | tags).

Principles (after faceted classification, Johnny.Decimal, PARA and Maps of Content):
1. Bottom-up: derive the topics from what these items are actually about; no generic template.
2. Subject only (what it is about). Never a topic for a form or a use (tool, news, tutorial, opinion, post, web page): form is filtered separately.
3. 6–10 top topics that do not overlap, with short names anyone understands at a glance; each holds at least about 3% of the items.
4. 0–6 subtopics under each top topic, each with at least 3 items; a small top topic may have none.
5. Split a very large subject (over about a fifth) into several top topics; merge scattered small subjects into the nearest one. A "Life notes" topic is fine for scattered everyday things; never "Other".
6. Give each topic one sentence that draws its boundary (what goes in, what does not); it is used to sort new items later.
7. ids are lowercase English slugs with hyphens (ai-design); a subtopic id is only its own part (components).
8. Every topic has a Chinese name (zh, 2–8 characters) and an English name (en).
${want}${cur}
Answer with one JSON object and nothing else:
{"categories":[{"id":"…","zh":"…","en":"…","description":"…","children":[{"id":"…","zh":"…","en":"…","description":"…"}]}]}

Items:
${lines.join("\n")}`;
}

export function classifyPrompt(rows: CategoryRow[], batch: Sample[]): string {
  const lines = batch.map((it, i) => {
    const parts = [`${i + 1}. [${TYPE_NAME[it.type] || it.type}] ${text(it.title, 100) || "(untitled)"}`];
    const tags = tagsOf(it.tags);
    if (tags.length) parts.push(`tags: ${tags.join(", ")}`);
    if (it.summary) parts.push(`summary: ${text(it.summary.replace(/[#*`>]/g, ""), 260)}`);
    if (it.note) parts.push(`note: ${text(it.note, 80)}`);
    return parts.join(" | ");
  });
  return `You are sorting a personal collection by subject. The topic tree (id: names — boundary):
${describeTree(rows)}

For each item below choose the best top topic id and, under it, the best subtopic id (null when none fits).
Judge by subject only, never by form (post, page, video). When nothing fits or you are unsure, give null for the top topic; never force it.
Answer with one JSON array, one entry per item, and nothing else:
[{"n":1,"category":"<top id or null>","subcategory":"<subtopic id or null>"}]

Items:
${lines.join("\n")}`;
}

function jsonIn(s: string, open: string, close: string): unknown {
  const t = String(s || "");
  const a = t.indexOf(open), b = t.lastIndexOf(close);
  if (a < 0 || b <= a) throw new Error("the model returned no JSON");
  return JSON.parse(t.slice(a, b + 1));
}

export const parseTaxonomy = (answer: string) => normalizeTree(jsonIn(answer, "{", "}"));

/** One result per item: an unknown id or a missing entry is NULL (unsorted), never a guess. */
export function parseClassification(answer: string, rows: CategoryRow[], batch: { id?: string }[]) {
  const list = jsonIn(answer, "[", "]");
  if (!Array.isArray(list)) throw new Error("the model returned no array");
  const tops = new Set(rows.filter((r) => !r.parent).map((r) => r.id));
  const subs = new Map(rows.filter((r) => r.parent).map((r) => [r.id, r.parent]));
  const byN = new Map((list as Raw[]).filter((x) => x && Number.isInteger(Number(x.n))).map((x) => [Number(x.n), x]));
  return batch.map((it, i) => {
    const x = byN.get(i + 1) ?? {};
    const category = typeof x.category === "string" && tops.has(x.category) ? x.category : null;
    const raw = typeof x.subcategory === "string" ? x.subcategory : null;
    const sub = raw && !raw.includes("/") && category ? `${category}/${raw}` : raw;
    const subcategory = category && sub && subs.get(sub) === category ? sub : null;
    return { id: it.id!, category, subcategory };
  });
}

const PENDING_SQL = `status = 'done' AND categorized_at IS NULL AND category_source IS NOT 'manual'`;
export const pendingCount = (db: Database) => count1(db, `SELECT COUNT(*) n FROM items WHERE ${PENDING_SQL}`);
const pendingBatch = (db: Database, n: number) =>
  db.query(`SELECT id, type, title, tags, note, substr(coalesce(summary, content), 1, 600) AS summary FROM items
    WHERE ${PENDING_SQL} ORDER BY saved_at DESC LIMIT ?`).all(n) as Sample[];

export function applyClassification(db: Database, results: { id: string; category: string | null; subcategory: string | null }[]) {
  const upd = db.prepare(`UPDATE items SET category = ?, subcategory = ?, category_source = ?, categorized_at = ?
    WHERE id = ? AND category_source IS NOT 'manual'`);
  const t = now();
  db.transaction(() => {
    for (const r of results) upd.run(r.category, r.subcategory, r.category ? "ai" : null, t, r.id);
  })();
}

const sampleForTaxonomy = (db: Database, n = 600) =>
  db.query(`SELECT type, title, tags, substr(summary, 1, 80) AS summary FROM items WHERE status = 'done' ORDER BY saved_at DESC LIMIT ?`).all(n) as Sample[];

export type RunModel = (prompt: string, o: { tag: string }) => Promise<string>;

/** The in-process sorter. Its state lives in memory; the queue is the database (categorized_at IS NULL). */
export function createClassifier({ db, run, available, batchSize = 20, log = console }: {
  db: Database; run: RunModel; available: () => boolean; batchSize?: number; log?: Pick<Console, "error">;
}) {
  const state = { generating: false, classifying: false, done: 0, error: null as string | null, finishedAt: null as string | null };
  let loop: Promise<void> | null = null, again = false, version = 0;

  async function work() {
    state.classifying = true; state.done = 0; state.error = null;
    try {
      for (;;) {
        const rows = getTaxonomy(db);
        if (!rows.length) break;
        const batch = pendingBatch(db, batchSize);
        if (!batch.length) break;
        const v = version;
        const answer = await run(classifyPrompt(rows, batch), { tag: "classify" });
        if (v !== version) continue; // the tree changed while this batch was out: sort it again by the new one
        applyClassification(db, parseClassification(answer, rows, batch));
        state.done += batch.length;
      }
    } catch (e) {
      state.error = `classify: ${(e as Error).message}`;
      log.error(`[classify] ${(e as Error).message}`);
    } finally {
      state.classifying = false; state.finishedAt = now();
    }
  }

  const api = {
    kick(): Promise<void> | null {
      if (!available() || !getTaxonomy(db).length) return null;
      if (loop) { again = true; return loop; }
      loop = (async () => { do { again = false; await work(); } while (again && !state.error); })().finally(() => { loop = null; });
      return loop;
    },
    status() {
      return { ...state, queued: pendingCount(db), hasTaxonomy: getTaxonomy(db).length > 0, model: available() };
    },
    save(rows: CategoryRow[]) { saveTaxonomy(db, rows); version++; api.kick(); },
    requeue() { const n = requeueAll(db); api.kick(); return n; },
    generate({ hint = "" } = {}): { started: boolean; error?: string; job?: Promise<void> } {
      if (!available()) return { started: false, error: "no_model" };
      if (state.generating) return { started: false };
      const items = sampleForTaxonomy(db);
      if (items.length < 10) return { started: false, error: "too_few_items" };
      state.generating = true; state.error = null;
      const job = (async () => {
        try {
          api.save(parseTaxonomy(await run(taxonomyPrompt(items, getTaxonomy(db), hint), { tag: "taxonomy" })));
        } catch (e) {
          state.error = `taxonomy: ${(e as Error).message}`;
          log.error(`[taxonomy] ${(e as Error).message}`);
        } finally { state.generating = false; }
      })();
      return { started: true, job };
    },
  };
  return api;
}
export type Classifier = ReturnType<typeof createClassifier>;
