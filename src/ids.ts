// What a link is, and the stable id that makes saving the same thing twice land on the same item.
import crypto from "node:crypto";
import type { ItemType } from "./db";

export const sha16 = (s: string | Uint8Array) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 16);

/** For de-duplication: no fragment, no tracking parameters, no trailing slash. */
export function normalizeUrl(url: string): string {
  const u = new URL(url);
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|spm|ref_?src|share_|vd_source)|^si$/i.test(k)) u.searchParams.delete(k);
  return u.origin + u.pathname.replace(/\/$/, "") + (u.search || "");
}

export interface Kind { type: ItemType; id: string; site: string; videoId?: string }

/** A URL → its kind and id; null for anything that is not an http(s) URL. */
export function classifyUrl(url: string): Kind | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const h = u.hostname.replace(/^(www|m|mobile)\./, "");
  const status = u.pathname.match(/\/status(?:es)?\/(\d+)/);
  if ((h === "x.com" || h === "twitter.com" || h === "fxtwitter.com" || h === "vxtwitter.com") && status) return { type: "x", id: `x:${status[1]}`, site: "x.com" };
  if (h === "youtu.be" && u.pathname.length > 1) {
    const v = u.pathname.slice(1).split("/")[0]!;
    return { type: "video", id: `yt:${v}`, site: "youtube.com", videoId: v };
  }
  if (h.endsWith("youtube.com") && (u.searchParams.get("v") || /^\/(shorts|live)\//.test(u.pathname))) {
    const v = u.searchParams.get("v") || u.pathname.split("/")[2]!;
    return { type: "video", id: `yt:${v}`, site: "youtube.com", videoId: v };
  }
  if (h.endsWith("bilibili.com") && /\/video\//.test(u.pathname)) return { type: "video", id: `video:${sha16(u.origin + u.pathname)}`, site: "bilibili.com" };
  if (h === "b23.tv" || h === "v.douyin.com" || (h.endsWith("douyin.com") && /^\/video\/\d+/.test(u.pathname)) || h === "vimeo.com" && /^\/\d+/.test(u.pathname))
    return { type: "video", id: `video:${sha16(normalizeUrl(url))}`, site: h };
  if (/\.(mp4|m4v|mov|webm)$/i.test(u.pathname)) return { type: "video", id: `video:${sha16(normalizeUrl(url))}`, site: h };
  if (/\.(jpe?g|png|gif|webp|avif|bmp|svg)$/i.test(u.pathname)) return { type: "image", id: `img:${sha16(normalizeUrl(url))}`, site: h };
  return { type: "webpage", id: `web:${sha16(normalizeUrl(url))}`, site: h };
}

export const isUrl = (s: string) => /^https?:\/\/\S+$/i.test(s.trim());

/** An item id as a directory name under files/ (ids carry a colon). */
export const dirOf = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_");
