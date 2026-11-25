// A self-contained copy of a page: scripts removed, stylesheets, pictures and fonts inlined as data URIs, links
// made absolute. It opens offline and is replayed in a sandbox (no scripts, no requests out). When it is too
// large, large pictures give way to an empty pixel, then smaller ones; a copy still too large is refused.
import { absUrl, decodeEntities } from "./html";
import { fetchBytes, sniffImage } from "./net";

const PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const RESOURCE_MAX = 3 * 1024 * 1024;

export interface Snapshot { html: string; degraded: string | null; resources: number; failed: number }
export type Fetcher = (url: string, referer: string) => Promise<{ bytes: Uint8Array; type: string } | null>;

const defaultFetcher: Fetcher = async (url, referer) => {
  try {
    const r = await fetchBytes(url, { maxBytes: RESOURCE_MAX, timeout: 20000, referer });
    return { bytes: r.bytes, type: r.type };
  } catch { return null; }
};

const attrRe = (name: string) => new RegExp(`(\\s${name}\\s*=\\s*)("[^"]*"|'[^']*'|[^\\s>]+)`, "i");
const getAttr = (tag: string, name: string) => {
  const m = attrRe(name).exec(tag);
  return m ? decodeEntities(m[2]!.replace(/^["']|["']$/g, "")) : null;
};
const setAttr = (tag: string, name: string, value: string) => {
  const v = `"${value.replace(/"/g, "&quot;")}"`;
  return attrRe(name).test(tag) ? tag.replace(attrRe(name), `$1${v}`) : tag.replace(/^<([a-zA-Z][\w-]*)/, `<$1 ${name}=${v}`);
};
const dropAttr = (tag: string, name: string) => tag.replace(new RegExp(`\\s${name}\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)`, "gi"), "");

function dataUri(bytes: Uint8Array, type: string) {
  return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
}

/** Replace every match of `re` in `s` by the awaited result of `fn` (concurrently, at most `limit` at a time). */
async function replaceAsync(s: string, re: RegExp, fn: (m: RegExpExecArray) => Promise<string>, limit = 8): Promise<string> {
  const matches = [...s.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"))] as RegExpExecArray[];
  const results: string[] = new Array(matches.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, matches.length) }, async () => {
    while (next < matches.length) { const i = next++; results[i] = await fn(matches[i]!); }
  }));
  let out = "", last = 0;
  matches.forEach((m, i) => { out += s.slice(last, m.index) + results[i]; last = m.index! + m[0].length; });
  return out + s.slice(last);
}

export async function makeSnapshot(html: string, pageUrl: string, { fetcher = defaultFetcher, maxBytes = 25 * 1024 * 1024 } = {}): Promise<Snapshot> {
  let resources = 0, failed = 0;
  const cache = new Map<string, Promise<string | null>>();
  const inline = (url: string | null, referer: string, kind: "image" | "any"): Promise<string | null> => {
    if (!url) return Promise.resolve(null);
    if (url.startsWith("data:")) return Promise.resolve(url);
    const key = `${kind}:${url}`;
    if (!cache.has(key)) cache.set(key, (async () => {
      const r = await fetcher(url, referer);
      if (!r) { failed++; return null; }
      resources++;
      const sniffed = sniffImage(r.bytes);
      const type = kind === "image" ? sniffed : sniffed ?? (r.type.split(";")[0] || "application/octet-stream");
      return type ? dataUri(r.bytes, type) : null;
    })());
    return cache.get(key)!;
  };
  const cssUrls = (css: string, base: string) =>
    replaceAsync(css, /url\(\s*(["']?)([^"')]+)\1\s*\)/gi, async (m) => {
      const abs = absUrl(m[2], base);
      const d = abs ? await inline(abs, pageUrl, "any") : null;
      return d ? `url("${d}")` : `url("${abs ?? m[2]}")`;
    });

  let s = html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<(iframe|frame|object|embed)\b[\s\S]*?(<\/\1\s*>|\/>)/gi, "")
    .replace(/<base\b[^>]*>/gi, "")
    .replace(/<meta[^>]+http-equiv\s*=\s*["']?(refresh|content-security-policy)[^>]*>/gi, "")
    .replace(/<link\b[^>]*rel\s*=\s*["']?(preload|prefetch|modulepreload|dns-prefetch|preconnect|manifest)[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, "");

  // stylesheets → <style>, with their own url()s and @imports (one level) inlined
  s = await replaceAsync(s, /<link\b[^>]*>/gi, async (m) => {
    const tag = m[0];
    if (!/rel\s*=\s*["']?[^"'>]*stylesheet/i.test(tag)) return /rel\s*=\s*["']?[^"'>]*icon/i.test(tag) ? tag : "";
    const href = absUrl(getAttr(tag, "href") ?? undefined, pageUrl);
    if (!href) return "";
    const r = await fetcher(href, pageUrl);
    if (!r) { failed++; return ""; }
    resources++;
    let css = new TextDecoder().decode(r.bytes);
    css = await replaceAsync(css, /@import\s+(?:url\()?\s*["']?([^"')\s;]+)["']?\s*\)?[^;]*;/gi, async (im) => {
      const u = absUrl(im[1], href);
      const sub = u ? await fetcher(u, pageUrl) : null;
      return sub ? new TextDecoder().decode(sub.bytes) : "";
    });
    const media = getAttr(tag, "media");
    return `<style${media ? ` media="${media}"` : ""}>${(await cssUrls(css, href)).replace(/<\/style/gi, "<\\/style")}</style>`;
  });
  s = await replaceAsync(s, /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, async (m) => m[1] + (await cssUrls(m[2]!, pageUrl)) + m[3]);

  // pictures: the real source (lazy loaders keep it in data-*), as a data URI; srcset and <source> go
  s = s.replace(/<source\b[^>]*>/gi, (tag) => (/srcset/i.test(tag) ? "" : tag));
  s = await replaceAsync(s, /<img\b[^>]*>/gi, async (m) => {
    let tag = m[0];
    const raw = getAttr(tag, "src");
    const src = (raw && !raw.startsWith("data:") ? raw : null) ?? getAttr(tag, "data-src") ?? getAttr(tag, "data-original") ?? getAttr(tag, "data-lazy-src")
      ?? getAttr(tag, "srcset")?.split(",").pop()?.trim().split(/\s+/)[0] ?? raw;
    const abs = src?.startsWith("data:") ? src : absUrl(src ?? undefined, pageUrl);
    const d = await inline(abs, pageUrl, "image");
    for (const a of ["srcset", "sizes", "data-src", "data-srcset", "data-original", "data-lazy-src", "loading"]) tag = dropAttr(tag, a);
    return setAttr(tag, "src", d ?? abs ?? PIXEL);
  });
  s = await replaceAsync(s, /\sstyle\s*=\s*("[^"]*url\([^"]*"|'[^']*url\([^']*')/gi, async (m) => {
    const q = m[1]![0]!;
    const css = await cssUrls(decodeEntities(m[1]!.slice(1, -1)), pageUrl);
    return ` style=${q}${css.replace(new RegExp(q, "g"), q === '"' ? "&quot;" : "&#39;")}${q}`;
  });
  // links point at the original site
  s = s.replace(/<a\b[^>]*>/gi, (tag) => {
    const href = getAttr(tag, "href");
    const abs = href && !href.startsWith("#") ? absUrl(href, pageUrl) : null;
    return abs ? setAttr(setAttr(tag, "href", abs), "target", "_blank") : tag;
  });
  // the copy is stored as UTF-8 whatever the page declared
  s = s.replace(/<meta\b[^>]*charset[^>]*>/gi, "");
  s = /<head\b[^>]*>/i.test(s) ? s.replace(/<head\b[^>]*>/i, (h) => `${h}<meta charset="utf-8">`) : `<meta charset="utf-8">${s}`;

  let degraded: string | null = null;
  const size = () => Buffer.byteLength(s);
  for (const [limit, label] of [[100 * 1024, "large-images-removed"], [8 * 1024, "images-removed"]] as const) {
    if (size() <= maxBytes) break;
    s = s.replace(/data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/g, (d) => (d.length > limit * 1.37 ? PIXEL : d));
    degraded = label;
  }
  if (size() > maxBytes) throw new Error(`snapshot too large (${Math.round(size() / 1048576)} MB)`);
  return { html: s, degraded, resources, failed };
}
