// What the app fetches for each kind of link. Everything it keeps is written under the item's own directory;
// nothing is left pointing at a third-party archive or image host.
import fs from "node:fs";
import path from "node:path";
import type { Config } from "./config";
import type { Media } from "./db";
import type { Files } from "./files";
import { readable } from "./html";
import { classifyUrl } from "./ids";
import { EXT, fetchBytes, fetchHtml, FetchError, sniffImage, UA } from "./net";
import { renderedDom, type Tools, ytdlpInfo } from "./tools";

export interface Ctx { files: Files; tools: Tools; cfg: Config }

export interface Fetched {
  title?: string | null; author?: string | null; site?: string | null; content?: string | null; published_at?: string | null;
  media: Media; notes: string[];
  videos?: { source: "link" | "direct"; url: string; idx: number; poster?: string | null }[];
  page?: { html: string; url: string };
}

/** A permanent failure: retrying the same link will not help. */
export class Gone extends Error {}

const IMAGE_MAX = 10 * 1024 * 1024;

/** Download a picture into the item's directory. → its /files/ URL, or null when it is not a picture or fails. */
export async function keepImage(ctx: Ctx, itemId: string, url: string, name: string, referer?: string, minBytes = 0): Promise<string | null> {
  try {
    const r = await fetchBytes(url, { maxBytes: IMAGE_MAX, timeout: 30000, referer });
    const type = sniffImage(r.bytes);
    if (!type || r.bytes.length < minBytes) return null;
    return await ctx.files.write(itemId, `${name}.${EXT[type] ?? "img"}`, r.bytes);
  } catch { return null; }
}

// ---------- web pages ----------

export async function fetchWebpage(ctx: Ctx, itemId: string, url: string): Promise<Fetched> {
  const notes: string[] = [];
  let page: { html: string; url: string; type: string };
  try {
    page = await fetchHtml(url);
  } catch (e) {
    const status = e instanceof FetchError ? e.status : 0;
    if (status === 404 || status === 410) throw new Gone(`the page is gone (HTTP ${status})`);
    throw e;
  }
  if (/application\/pdf/.test(page.type)) return fetchPdf(ctx, itemId, url);
  let r = readable(page.html, page.url);
  // a page that is empty without its scripts: let a local browser render it
  if (r.text.length < 300 && ctx.tools.chrome) {
    const dom = await renderedDom(ctx.tools.chrome, page.url).catch(() => null);
    if (dom) {
      const r2 = readable(dom, page.url);
      if (r2.text.length > r.text.length) { r = r2; page = { ...page, html: dom }; }
    }
  } else if (r.text.length < 300) {
    notes.push("little readable text; a page that needs scripts renders fully only when a Chrome-family browser is installed");
  }
  // pictures: the cover, then the article's own, kept locally; the text points at the local copies
  const images: string[] = [];
  let markdown = r.markdown;
  if (r.meta.image) {
    const cover = await keepImage(ctx, itemId, r.meta.image, "cover", page.url);
    if (cover) images.push(cover);
  }
  let n = 0;
  for (const src of r.images.slice(0, 30)) {
    // spacers, icons and tracking pixels are not pictures worth keeping
    const local = await keepImage(ctx, itemId, src, `img-${n + 1}`, page.url, 2048);
    if (local) {
      n++;
      images.push(local);
      markdown = markdown.split(`](${src})`).join(`](${local})`);
    } else {
      // a picture that was not kept leaves no remote link behind
      markdown = markdown.split("\n").filter((l) => !(l.includes(`](${src})`) && /^\s*!\[[^\]]*\]\([^)]*\)\s*$/.test(l))).join("\n");
    }
  }
  markdown = markdown.replace(/\n{3,}/g, "\n\n").trim();
  if (!r.text.trim() && !markdown.trim()) notes.push("no readable text found; the snapshot keeps the page as it was");
  const host = new URL(page.url).hostname.replace(/^www\./, "");
  return {
    title: r.meta.title, author: r.meta.author, site: r.meta.site || host, content: markdown || r.meta.description || null,
    published_at: r.meta.published, media: { images: [...new Set(images)] }, notes, page: { html: page.html, url: page.url },
  };
}

async function fetchPdf(ctx: Ctx, itemId: string, url: string): Promise<Fetched> {
  const r = await fetchBytes(url, { maxBytes: 100 * 1024 * 1024, timeout: 120000 });
  const name = decodeURIComponent(new URL(r.url).pathname.split("/").pop() || "document.pdf");
  const file = await ctx.files.write(itemId, "document.pdf", r.bytes);
  return { title: name.replace(/\.pdf$/i, ""), site: new URL(r.url).hostname, content: `[${name}](${file})`, media: { pdf: file },
    notes: ["PDF kept as a file; its text is not extracted"] };
}

// ---------- posts on X ----------
// X's public embed data (what its own embedded-post cards load): no login, no cookies. Long posts come cut.

interface Tweet {
  __typename?: string; id_str: string; text: string; created_at?: string; lang?: string;
  user?: { name?: string; screen_name?: string };
  entities?: { urls?: { url: string; expanded_url: string }[]; media?: { url: string }[] };
  mediaDetails?: { type: string; media_url_https: string; original_info?: { width: number; height: number };
    video_info?: { variants: { content_type: string; url: string; bitrate?: number }[]; duration_millis?: number } }[];
  quoted_tweet?: Tweet; note_tweet?: unknown; tombstone?: unknown; card?: { binding_values?: Record<string, { string_value?: string }> };
}

export const xToken = (id: string) => ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");

export async function xPost(id: string): Promise<Tweet> {
  const res = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${xToken(id)}`, {
    headers: { "user-agent": UA }, signal: AbortSignal.timeout(30000),
  });
  if (res.status === 404) throw new Gone("the post is gone, or not public");
  if (!res.ok) throw new Error(`X embed data HTTP ${res.status}`);
  const t = (await res.json()) as Tweet;
  if (t.__typename === "TweetTombstone" || t.tombstone || !t.id_str) throw new Gone("the post is gone, or not public");
  return t;
}

/** The post's text with its own short links expanded and the trailing media links dropped. */
export function postText(t: Tweet): string {
  let s = t.text ?? "";
  for (const m of t.entities?.media ?? []) s = s.split(m.url).join("");
  for (const u of t.entities?.urls ?? []) s = s.split(u.url).join(u.expanded_url);
  return s.trim();
}

/** The best MP4 at most about 720p. */
export function bestMp4(variants: { content_type: string; url: string; bitrate?: number }[]): string | null {
  const mp4 = variants.filter((v) => v.content_type === "video/mp4").sort((a, b) => (a.bitrate ?? 0) - (b.bitrate ?? 0));
  const fit = mp4.filter((v) => (v.bitrate ?? 0) <= 2_500_000 || /\/(\d+)x(\d+)\//.exec(v.url)?.slice(1).every((n) => Number(n) <= 1280));
  return (fit.at(-1) ?? mp4[0])?.url ?? null;
}

export function postMarkdown(t: Tweet): string {
  const parts = [postText(t)];
  const q = t.quoted_tweet;
  if (q?.id_str) {
    const who = q.user?.screen_name ? `@${q.user.screen_name}` : "quoted post";
    parts.push(`> **${q.user?.name ?? who}** (${who}):\n> ${postText(q).split("\n").join("\n> ")}\n>\n> [${who}](https://x.com/${q.user?.screen_name ?? "i"}/status/${q.id_str})`);
  }
  return parts.filter(Boolean).join("\n\n");
}

export async function fetchXPost(ctx: Ctx, itemId: string, url: string): Promise<Fetched> {
  const id = /status(?:es)?\/(\d+)/.exec(url)?.[1];
  if (!id) throw new Gone("not a link to a post");
  const t = await xPost(id);
  const notes: string[] = [];
  if (t.note_tweet) notes.push("long post: X's public embed data gives only its first part; open the original for the rest, or save it again with its full text");
  const images: string[] = [];
  const videos: NonNullable<Fetched["videos"]> = [];
  const all = [...(t.mediaDetails ?? []), ...(t.quoted_tweet?.mediaDetails ?? [])];
  let n = 0;
  for (const m of all) {
    n++;
    if (m.type === "photo") {
      const local = await keepImage(ctx, itemId, `${m.media_url_https}?name=orig`, `img-${n}`) ?? await keepImage(ctx, itemId, m.media_url_https, `img-${n}`);
      if (local) images.push(local);
    } else if ((m.type === "video" || m.type === "animated_gif") && m.video_info) {
      const poster = await keepImage(ctx, itemId, m.media_url_https, `poster-${n}`);
      if (poster) images.push(poster);
      const mp4 = bestMp4(m.video_info.variants);
      if (mp4) videos.push({ source: "direct", url: mp4, idx: videos.length, poster: poster });
    }
  }
  const text = postText(t);
  const firstLine = text.split("\n").find((l) => l.trim())?.trim() ?? "";
  const media: Media = { images };
  if (t.quoted_tweet?.user?.screen_name) media.quoted = { author: t.quoted_tweet.user.screen_name, url: `https://x.com/${t.quoted_tweet.user.screen_name}/status/${t.quoted_tweet.id_str}` };
  const d = t.created_at ? new Date(t.created_at) : null;
  return {
    title: firstLine ? (firstLine.length > 80 ? `${firstLine.slice(0, 78)}…` : firstLine) : null,
    author: t.user ? `${t.user.name ?? ""} (@${t.user.screen_name ?? ""})`.trim() : null,
    site: "x.com", content: postMarkdown(t) || null, published_at: d && !isNaN(+d) ? d.toISOString() : null,
    media, notes, videos,
  };
}

// ---------- videos ----------

export async function fetchVideoLink(ctx: Ctx, itemId: string, url: string): Promise<Fetched> {
  const kind = classifyUrl(url);
  const direct = /\.(mp4|m4v|mov|webm)$/i.test(new URL(url).pathname);
  if (direct) {
    const name = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "video");
    return { title: name.replace(/\.\w+$/, ""), site: kind?.site ?? null, media: {}, notes: [], videos: [{ source: "direct", url, idx: 0 }] };
  }
  const notes: string[] = [];
  if (ctx.tools.ytdlp) {
    try {
      const info = await ytdlpInfo(ctx.tools.ytdlp, url);
      const thumb = info.thumbnail ? await keepImage(ctx, itemId, info.thumbnail, "thumbnail") : null;
      const d = info.upload_date ? `${info.upload_date.slice(0, 4)}-${info.upload_date.slice(4, 6)}-${info.upload_date.slice(6, 8)}T00:00:00.000Z` : null;
      const media: Media = { images: thumb ? [thumb] : [] };
      if (info.duration) media.duration = info.duration;
      if (info.width && info.height) { media.width = info.width; media.height = info.height; }
      return { title: info.title, author: info.uploader, site: kind?.site ?? null, content: info.description, published_at: d, media, notes,
        videos: [{ source: "link", url, idx: 0, poster: thumb }] };
    } catch (e) {
      notes.push(`yt-dlp could not read this video: ${(e as Error).message}`);
    }
  } else {
    notes.push("video file not downloaded: yt-dlp is not installed on this machine; the link, title and thumbnail are kept");
  }
  // without yt-dlp (or when it failed): the page's own description of itself
  let title: string | null = null, author: string | null = null, thumbUrl: string | null = null, description: string | null = null;
  if (kind?.videoId) {
    try {
      const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20000) });
      if (r.ok) {
        const j = (await r.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
        title = j.title ?? null; author = j.author_name ?? null; thumbUrl = j.thumbnail_url ?? null;
      }
    } catch { /* fall back to the page */ }
  }
  if (!title) {
    const page = await fetchHtml(url).catch(() => null);
    if (page) {
      const r = readable(page.html, page.url);
      title = r.meta.title; author = r.meta.author; thumbUrl = r.meta.image; description = r.meta.description;
    }
  }
  const thumb = thumbUrl ? await keepImage(ctx, itemId, thumbUrl, "thumbnail") : null;
  return { title, author, site: kind?.site ?? null, content: description, media: { images: thumb ? [thumb] : [] }, notes };
}

// ---------- a picture by link ----------

export async function fetchImageLink(ctx: Ctx, itemId: string, url: string): Promise<Fetched> {
  const r = await fetchBytes(url, { maxBytes: IMAGE_MAX * 4, timeout: 60000 });
  const type = sniffImage(r.bytes);
  if (!type) throw new Gone("the link is not a picture");
  const file = await ctx.files.write(itemId, `image.${EXT[type]}`, r.bytes);
  const name = decodeURIComponent(new URL(r.url).pathname.split("/").pop() ?? "");
  return { title: name.replace(/\.\w+$/, "") || null, site: new URL(r.url).hostname, media: { images: [file] }, notes: [] };
}

/** Stream a file to disk with a size cap (videos are too large to hold in memory). */
export async function downloadTo(url: string, file: string, maxBytes: number): Promise<number> {
  const res = await fetch(url, { headers: { "user-agent": UA }, redirect: "follow", signal: AbortSignal.timeout(60 * 60000) });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  if (Number(res.headers.get("content-length") || 0) > maxBytes) throw new Error(`over the ${Math.round(maxBytes / 1048576)} MB limit`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const sink = Bun.file(file).writer();
  let total = 0;
  try {
    for await (const chunk of res.body) {
      total += chunk.length;
      if (total > maxBytes) throw new Error(`over the ${Math.round(maxBytes / 1048576)} MB limit`);
      sink.write(chunk);
    }
  } catch (e) {
    await sink.end();
    fs.rmSync(file, { force: true });
    throw e;
  }
  await sink.end();
  return total;
}
