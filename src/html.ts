// A small, forgiving HTML parser and what the app reads from a page with it: the page's own metadata and
// its readable text as Markdown. No dependencies; good enough for articles, not a browser.

export interface El { tag: string; attrs: Record<string, string>; children: Node[]; parent: El | null }
export type Node = El | string;

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "textarea", "title", "xmp"]);
const SELF_CLOSING_SIBLINGS = new Set(["p", "li", "dt", "dd", "tr", "td", "th", "option"]);
const CLOSES_P = new Set(["address", "article", "aside", "blockquote", "div", "dl", "fieldset", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul"]);

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", laquo: "«", raquo: "»",
  ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", middot: "·", bull: "•", copy: "©", reg: "®", trade: "™", times: "×", hearts: "♥",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);?/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const ATTR = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(ATTR)) {
    const k = m[1]!.toLowerCase();
    if (!(k in out)) out[k] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

export function parseHtml(html: string): El {
  const root: El = { tag: "#root", attrs: {}, children: [], parent: null };
  let cur = root;
  const TOKEN = /<!--[\s\S]*?-->|<![^>]*>|<\?[^>]*>|<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let last = 0;
  const text = (s: string) => { if (s) cur.children.push(decodeEntities(s)); };
  for (let m = TOKEN.exec(html); m; m = TOKEN.exec(html)) {
    text(html.slice(last, m.index));
    last = TOKEN.lastIndex;
    if (!m[2]) continue; // comment, doctype
    const tag = m[2].toLowerCase();
    if (m[1]) {
      // close the nearest open element with this name, and everything left open inside it
      for (let e: El | null = cur; e && e !== root; e = e.parent) {
        if (e.tag === tag) { cur = e.parent ?? root; break; }
      }
      continue;
    }
    if (SELF_CLOSING_SIBLINGS.has(tag) && cur.tag === tag) cur = cur.parent ?? root;
    else if (CLOSES_P.has(tag) && cur.tag === "p") cur = cur.parent ?? root;
    const el: El = { tag, attrs: parseAttrs(m[3] ?? ""), children: [], parent: cur };
    cur.children.push(el);
    if (VOID.has(tag) || /\/\s*$/.test(m[3] ?? "")) continue;
    if (RAW.has(tag)) {
      const end = html.toLowerCase().indexOf(`</${tag}`, last);
      const stop = end < 0 ? html.length : end;
      el.children.push(tag === "title" || tag === "textarea" ? decodeEntities(html.slice(last, stop)) : html.slice(last, stop));
      const close = end < 0 ? html.length : html.indexOf(">", end) + 1 || html.length;
      last = close;
      TOKEN.lastIndex = close;
      continue;
    }
    cur = el;
  }
  text(html.slice(last));
  return root;
}

export function* walk(el: El): Generator<El> {
  for (const c of el.children) if (typeof c !== "string") { yield c; yield* walk(c); }
}
export const find = (el: El, pred: (e: El) => boolean) => { for (const e of walk(el)) if (pred(e)) return e; return null; };
export const findAll = (el: El, pred: (e: El) => boolean) => [...walk(el)].filter(pred);

export function textOf(n: Node): string {
  if (typeof n === "string") return n;
  if (n.tag === "script" || n.tag === "style") return "";
  return n.children.map(textOf).join("");
}
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

export function absUrl(href: string | undefined, base: string): string | null {
  if (!href) return null;
  const h = href.trim();
  if (!h || /^(javascript|mailto|tel|data|about|blob):/i.test(h) || h.startsWith("#")) return null;
  try { return new URL(h, base).href; } catch { return null; }
}

export interface PageMeta {
  title: string | null; author: string | null; site: string | null; published: string | null; description: string | null;
  image: string | null; canonical: string | null; lang: string | null; video: string | null;
}

export function pageMeta(doc: El, base: string): PageMeta {
  const metas = findAll(doc, (e) => e.tag === "meta");
  const meta = (...keys: string[]) => {
    for (const k of keys) {
      const m = metas.find((e) => (e.attrs.property ?? e.attrs.name ?? e.attrs.itemprop ?? "").toLowerCase() === k && e.attrs.content?.trim());
      if (m) return squash(m.attrs.content!);
    }
    return null;
  };
  const titleEl = find(doc, (e) => e.tag === "title");
  const h1 = find(doc, (e) => e.tag === "h1");
  const canonical = find(doc, (e) => e.tag === "link" && /\bcanonical\b/i.test(e.attrs.rel ?? ""));
  const time = find(doc, (e) => e.tag === "time" && !!e.attrs.datetime);
  const html = find(doc, (e) => e.tag === "html");
  const published = meta("article:published_time", "og:published_time", "datepublished", "publishdate", "pubdate", "date") ?? time?.attrs.datetime ?? null;
  const d = published ? new Date(published) : null;
  return {
    title: meta("og:title", "twitter:title") ?? (titleEl ? squash(textOf(titleEl)) || null : null) ?? (h1 ? squash(textOf(h1)) || null : null),
    author: meta("author", "article:author", "twitter:creator", "byl"),
    site: meta("og:site_name", "application-name"),
    published: d && !isNaN(+d) ? d.toISOString() : null,
    description: meta("og:description", "description", "twitter:description"),
    image: absUrl(meta("og:image", "og:image:url", "twitter:image", "twitter:image:src") ?? undefined, base),
    canonical: absUrl(canonical?.attrs.href, base),
    lang: html?.attrs.lang ?? null,
    video: absUrl(meta("og:video:secure_url", "og:video:url", "og:video") ?? undefined, base),
  };
}

const DROP = new Set(["script", "style", "noscript", "svg", "nav", "footer", "form", "iframe", "button", "input", "select", "textarea", "template",
  "canvas", "aside", "dialog", "object", "embed", "head", "link", "meta"]);
const NOISE = /(^|[\s_-])(comments?|sidebar|side-bar|footer|navbar|nav|menu|share|sharing|social|related|recommend\w*|advert\w*|ads?|promo|cookie|consent|subscribe|newsletter|breadcrumbs?|popup|modal|banner|toolbar|signup|login)([\s_-]|$)/i;

/** Drops what is never part of an article: scripts, navigation, forms and boxes named like ads or comments. */
export function prune(el: El, keep: (e: El) => boolean = () => false) {
  el.children = el.children.filter((c) => {
    if (typeof c === "string") return true;
    if (keep(c)) return true;
    if (DROP.has(c.tag)) return false;
    if (c.attrs.hidden !== undefined || /display\s*:\s*none/i.test(c.attrs.style ?? "") || c.attrs["aria-hidden"] === "true") return false;
    const name = `${c.attrs.class ?? ""} ${c.attrs.id ?? ""} ${c.attrs.role ?? ""}`;
    if (!["body", "article", "main", "html"].includes(c.tag) && NOISE.test(name) && textOf(c).length < 3000) return false;
    if (c.tag === "header" && find(c, (e) => e.tag === "nav")) return false;
    return true;
  });
  for (const c of el.children) if (typeof c !== "string") prune(c, keep);
}

/** The element that holds the article: an <article> or <main> with real text, else the best-scoring container. */
export function mainContent(doc: El): El {
  const body = find(doc, (e) => e.tag === "body") ?? doc;
  const len = (e: El) => squash(textOf(e)).length;
  const articles = findAll(body, (e) => e.tag === "article" || e.attrs.itemprop === "articleBody");
  const best = articles.sort((a, b) => len(b) - len(a))[0];
  if (best && len(best) > 400) return best;
  const scores = new Map<El, number>();
  for (const p of findAll(body, (e) => e.tag === "p" || e.tag === "pre" || e.tag === "blockquote")) {
    const t = squash(textOf(p));
    if (t.length < 25) continue;
    const s = 1 + (t.match(/[,，、。.]/g)?.length ?? 0) + Math.min(3, Math.floor(t.length / 100));
    const parent = p.parent, grand = parent?.parent;
    if (parent) scores.set(parent, (scores.get(parent) ?? 0) + s);
    if (grand) scores.set(grand, (scores.get(grand) ?? 0) + s / 2);
  }
  let top: El | null = null, topScore = 0;
  for (const [e, s] of scores) if (s > topScore) { top = e; topScore = s; }
  const main = find(body, (e) => e.tag === "main" || e.attrs.role === "main");
  if (top && topScore >= 5) return top;
  if (main && len(main) > 200) return main;
  return body;
}

/** An element → Markdown. Links and pictures become absolute; `image(src)` may map a picture to a local copy. */
export function toMarkdown(root: El, base: string, image: (src: string) => string | null = (s) => s): string {
  const out: string[] = [];
  const inline = (n: Node): string => {
    if (typeof n === "string") return n.replace(/\s+/g, " ");
    switch (n.tag) {
      case "br": return "\n";
      case "img": {
        if (n.attrs.usemap) return ""; // an image map is site navigation
        const src = absUrl(n.attrs.src && !n.attrs.src.startsWith("data:") ? n.attrs.src : n.attrs["data-src"] ?? n.attrs["data-original"] ?? n.attrs.srcset?.split(/\s+/)[0], base);
        const local = src ? image(src) : null;
        return local ? `![${squash(n.attrs.alt ?? "").replace(/[[\]]/g, "")}](${local})` : "";
      }
      case "a": {
        const t = n.children.map(inline).join("").trim();
        const href = absUrl(n.attrs.href, base);
        return href && t && !t.startsWith("![") ? `[${t.replace(/[[\]]/g, "")}](${href})` : t;
      }
      case "strong": case "b": { const t = n.children.map(inline).join("").trim(); return t ? `**${t}**` : ""; }
      case "code": { const t = textOf(n).trim(); return t ? `\`${t.replace(/`/g, "'")}\`` : ""; }
      default: return n.children.map(inline).join("");
    }
  };
  const flush = (s: string, prefix = "") => {
    const t = s.split("\n").map((l) => l.trim()).join("\n").trim();
    if (t) out.push(t.split("\n").map((l) => prefix + l).join("\n"));
  };
  const block = (n: Node, depth = 0): void => {
    if (typeof n === "string") { flush(n.replace(/\s+/g, " ")); return; }
    const t = n.tag;
    if (/^h[1-6]$/.test(t)) { const s = squash(n.children.map(inline).join("")); if (s) out.push(`${"#".repeat(Number(t[1]))} ${s}`); return; }
    if (t === "pre") { const s = textOf(n).replace(/\n+$/, ""); if (s.trim()) out.push("```\n" + s + "\n```"); return; }
    if (t === "ul" || t === "ol") {
      const lines: string[] = [];
      const list = (l: El, d: number) => {
        let i = 0;
        for (const li of l.children) {
          if (typeof li === "string" || li.tag !== "li") continue;
          i++;
          const nested = li.children.filter((c) => typeof c !== "string" && (c.tag === "ul" || c.tag === "ol")) as El[];
          const s = squash(li.children.filter((c) => !nested.includes(c as El)).map(inline).join(""));
          if (s) lines.push(`${"  ".repeat(d)}${l.tag === "ol" ? `${i}.` : "-"} ${s}`);
          for (const sub of nested) list(sub, d + 1);
        }
      };
      list(n, depth);
      if (lines.length) out.push(lines.join("\n"));
      return;
    }
    if (t === "blockquote") { const s = n.children.map(inline).join("").trim(); if (s) flush(s, "> "); return; }
    if (t === "table") {
      // a table used for page layout (old sites): its cells are containers, not data
      const cells = findAll(n, (e) => e.tag === "td" || e.tag === "th");
      if (find(n, (e) => e.tag === "table") || cells.some((c) => squash(textOf(c)).length > 300)) {
        for (const c of cells.filter((c) => !cells.some((o) => o !== c && find(o, (e) => e === c)))) block(c, depth);
        return;
      }
      const rows = findAll(n, (e) => e.tag === "tr").map((tr) => tr.children.filter((c): c is El => typeof c !== "string" && (c.tag === "td" || c.tag === "th"))
        .map((c) => squash(c.children.map(inline).join("")).replace(/\|/g, "/")));
      const w = Math.max(0, ...rows.map((r) => r.length));
      // a one-column or empty table is layout, not data: its cells read as paragraphs
      if (w < 2 || rows.every((r) => r.every((c) => !c))) {
        for (const r of rows) for (const c of r) if (c) out.push(c);
        return;
      }
      if (w) out.push(rows.map((r, i) => `| ${[...r, ...Array(w - r.length).fill("")].join(" | ")} |${i === 0 ? `\n|${" --- |".repeat(w)}` : ""}`).join("\n"));
      return;
    }
    if (t === "hr") { out.push("---"); return; }
    // a container: paragraphs inside it are blocks; a run of inline content is one paragraph
    const isBlock = (c: Node) => typeof c !== "string" && /^(p|div|section|article|main|header|figure|figcaption|ul|ol|pre|blockquote|table|h[1-6]|hr|dl|dt|dd|center|details|summary)$/.test(c.tag);
    let run = "";
    for (const c of n.children) {
      if (isBlock(c)) { flush(run); run = ""; block(c, depth); } else run += inline(c);
    }
    flush(run);
  };
  block(root);
  return out.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

export interface Readable { meta: PageMeta; markdown: string; text: string; images: string[] }

/** A whole page → its metadata, readable Markdown and the pictures in it (absolute URLs, in order). */
export function readable(html: string, base: string, image?: (src: string) => string | null): Readable {
  const doc = parseHtml(html);
  const meta = pageMeta(doc, base);
  prune(doc);
  const main = mainContent(doc);
  const images: string[] = [];
  const markdown = toMarkdown(main, base, (src) => { if (!images.includes(src)) images.push(src); return image ? image(src) : src; });
  return { meta, markdown, text: squash(textOf(main)), images };
}
