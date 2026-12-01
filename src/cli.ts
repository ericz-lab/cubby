#!/usr/bin/env bun
// The command line: agents, skills and people save and find through it. It talks to the running service over
// HTTP and never opens the database.
//   bun src/cli.ts save <link | text | file …> [--note <words>]   links, notes, pictures and videos, one item each
//   bun src/cli.ts save --latest [n] [--note <words>]            the newest n pictures pasted into a Space chat
//   bun src/cli.ts search <words> [--type webpage|x|video|image|text] [--days n] [--limit n]
//   bun src/cli.ts list [--type …] [--category id|__unsorted] [--tag t] [--status s] [--days n] [--limit n]
//   bun src/cli.ts show <id>
//   bun src/cli.ts categories | classify [--all] | taxonomy generate [--hint <topics>]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP, PORT_FILE } from "./config";

export const CHAT_WINDOW_MS = 30 * 60 * 1000;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|3gp|mkv)$/i;

/**
 * The port the service wrote at its start, in the workspace this file is installed in (<workspace>/apps/<app>/src).
 * SPACE_APP_DATA_DIR is not used: in another app's agent run it is that app's directory.
 */
export function assignedPort(workspace = path.resolve(import.meta.dir, "../../..")): string | null {
  try {
    const port = fs.readFileSync(path.join(workspace, "data", APP, PORT_FILE), "utf8").trim();
    return /^\d{1,5}$/.test(port) ? port : null;
  } catch { return null; }
}

export const baseUrl = () => (process.env.SERVER_URL || `http://127.0.0.1:${process.env.PORT || assignedPort() || 9192}`).replace(/\/+$/, "");

export function parseArgs(argv: string[]) {
  const words: string[] = [], flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) { flags[a.slice(2)] = next; i++; } else flags[a.slice(2)] = true;
    } else words.push(a);
  }
  return { words, flags };
}

/** The newest pictures a Space chat put in its temporary folders (space-chat-images-*), within the last half hour. */
export function latestChatImages(n = 1, { dir = os.tmpdir(), now = Date.now() } = {}): string[] {
  const found: { p: string; t: number }[] = [];
  const list = (d: string) => { try { return fs.readdirSync(d); } catch { return []; } };
  for (const name of list(dir)) {
    if (!name.startsWith("space-chat-images-")) continue;
    for (const f of list(path.join(dir, name))) {
      const p = path.join(dir, name, f);
      try {
        const st = fs.statSync(p);
        if (st.isFile() && now - st.mtimeMs <= CHAT_WINDOW_MS) found.push({ p, t: st.mtimeMs });
      } catch { /* gone meanwhile */ }
    }
  }
  return found.sort((a, b) => b.t - a.t).slice(0, n).map((x) => x.p);
}

type Json = Record<string, any>;
async function call(p: string, init: RequestInit = {}): Promise<Json> {
  let res: Response;
  try { res = await fetch(`${baseUrl()}${p}`, init); } catch {
    throw new Error(`the service is not answering at ${baseUrl()} (start it with \`bun src/index.ts\`, or set SERVER_URL)`);
  }
  const body = (await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))) as Json;
  if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}
const postJson = (p: string, b: unknown) => call(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });

export const line = (it: Json) => `${it.id}  [${it.type}/${it.status}]  ${it.title || it.url || String(it.content || "").replace(/\s+/g, " ").slice(0, 60) || "(untitled)"}${it.url && it.title ? `  ${it.url}` : ""}`;

async function saveFile(file: string, note: string | null): Promise<Json> {
  const name = path.basename(file);
  if (VIDEO_EXT.test(name)) {
    const size = fs.statSync(file).size;
    const r = await postJson("/api/videos/upload", { name, size, note });
    const vid = r.data.video.id;
    const piece = 16 * 1024 * 1024;
    for (let o = 0; o < size; o += piece) {
      await call(`/api/videos/${vid}/upload?offset=${o}`, { method: "PUT", body: Bun.file(file).slice(o, Math.min(size, o + piece)) });
    }
    await postJson(`/api/videos/${vid}/upload/done`, {});
    return { data: r.data.item, existed: false };
  }
  const form = new FormData();
  form.append("file", Bun.file(file), name);
  if (note) form.append("note", note);
  return call("/api/files", { method: "POST", body: form });
}

async function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  const { words, flags } = parseArgs(rest);
  const note = typeof flags.note === "string" ? flags.note : null;
  const out = (s: string) => console.log(s);
  switch (cmd) {
    case "save": {
      const inputs = flags.latest ? latestChatImages(Number(flags.latest === true ? 1 : flags.latest) || 1) : words;
      if (flags.latest && !inputs.length) throw new Error("no picture pasted into a chat in the last 30 minutes");
      // several words that are not links or files are one note
      const isThing = (w: string) => /^https?:\/\//i.test(w) || fs.existsSync(w);
      const items = inputs.every(isThing) ? inputs : [inputs.join(" ")];
      if (!items.length || !items[0]) throw new Error("nothing to save: give a link, some text or a file");
      for (const w of items) {
        const r = /^https?:\/\//i.test(w) ? await postJson("/api/collect", { url: w, note })
          : fs.existsSync(w) && fs.statSync(w).isFile() ? await saveFile(w, note) : await postJson("/api/collect", { text: w, note });
        out(`${r.existed ? "already kept  " : "kept  "}${line(r.data)}`);
      }
      out(`page: ${baseUrl()}/`);
      return;
    }
    case "search": case "list": {
      const q = new URLSearchParams();
      if (cmd === "search") q.set("q", words.join(" "));
      for (const k of ["type", "category", "subcategory", "tag", "status", "days", "limit"]) if (typeof flags[k] === "string") q.set(k, flags[k] as string);
      if (!q.has("limit")) q.set("limit", "20");
      const r = await call(`/api/items?${q}`);
      if (!r.data.length) out("nothing found");
      for (const it of r.data) out(line(it));
      return;
    }
    case "show": {
      if (!words[0]) throw new Error("show needs an id");
      const it = (await call(`/api/items/${encodeURIComponent(words[0])}`)).data;
      out(line(it));
      for (const [k, v] of [["author", it.author], ["site", it.site], ["saved", it.saved_at], ["tags", it.tags?.join(", ")], ["note", it.note]])
        if (v) out(`${k}: ${v}`);
      for (const n of it.media?.notes ?? []) out(`note: ${n}`);
      if (it.error) out(`error: ${it.error}`);
      if (it.summary) out(`\n## summary\n${it.summary}`);
      if (it.content) out(`\n## content\n${String(it.content).slice(0, 4000)}${it.content.length > 4000 ? "\n…" : ""}`);
      out(`\npage: ${baseUrl()}/?item=${encodeURIComponent(it.id)}`);
      return;
    }
    case "categories": {
      const r = (await call("/api/categories")).data;
      for (const c of r.categories) {
        out(`${c.id}  ${c.name_en} / ${c.name_zh}  (${c.count})`);
        for (const s of c.children) out(`  ${s.id}  ${s.name_en} / ${s.name_zh}  (${s.count})`);
      }
      out(`__unsorted  (${r.unsorted})   total ${r.total}`);
      return;
    }
    case "classify": out(JSON.stringify((await postJson("/api/classify", { all: flags.all === true })).status)); return;
    case "taxonomy":
      if (words[0] !== "generate") throw new Error("usage: taxonomy generate [--hint <topics>]");
      await postJson("/api/taxonomy/generate", { hint: typeof flags.hint === "string" ? flags.hint : "" });
      out("started; the topics appear in a few minutes");
      return;
    default:
      out("usage: bun src/cli.ts save <link|text|file…> [--note …] | save --latest [n] | search <words> | list | show <id> | categories | classify [--all] | taxonomy generate");
      if (cmd) process.exitCode = 2;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((e: Error) => { console.error(`error: ${e.message}`); process.exit(1); });
}
