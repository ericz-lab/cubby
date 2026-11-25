// Files on disk under <data>/files/<item dir>/. The page reaches them as /files/<item dir>/<name>.
import fs from "node:fs";
import path from "node:path";
import { dirOf } from "./ids";

export class Files {
  constructor(public root: string) { fs.mkdirSync(root, { recursive: true }); }

  dir(itemId: string, sub = ""): string {
    const d = path.join(this.root, dirOf(itemId), sub);
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  /** Write bytes; → the URL the page uses. */
  async write(itemId: string, name: string, bytes: Uint8Array | string): Promise<string> {
    const file = path.join(this.dir(itemId), name);
    await Bun.write(file, bytes);
    return this.urlOf(file);
  }

  urlOf(file: string): string {
    const rel = path.relative(this.root, file).split(path.sep).map(encodeURIComponent).join("/");
    return `/files/${rel}`;
  }

  /** A /files/... URL (or a path relative to the root) → the file, only when it lies inside the root. */
  resolve(urlOrRel: string): string | null {
    const rel = decodeURIComponent(urlOrRel.replace(/^\/?files\//, ""));
    const file = path.resolve(this.root, rel);
    return file.startsWith(this.root + path.sep) ? file : null;
  }

  remove(itemId: string) {
    fs.rmSync(path.join(this.root, dirOf(itemId)), { recursive: true, force: true });
  }
}

const TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif",
  ".svg": "image/svg+xml", ".heic": "image/heic", ".bmp": "image/bmp", ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm",
  ".mov": "video/quicktime", ".mkv": "video/x-matroska", ".3gp": "video/3gpp", ".pdf": "application/pdf", ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".woff2": "font/woff2", ".ico": "image/x-icon",
};
export const typeOf = (file: string) => TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";

/** A file as a response, with byte ranges (video players seek with them). */
export function serveFile(req: Request, file: string, extra: Record<string, string> = {}): Response {
  const f = Bun.file(file);
  const size = f.size;
  const headers: Record<string, string> = { "content-type": typeOf(file), "accept-ranges": "bytes", "cache-control": "private, max-age=86400", ...extra };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    end = Math.min(end, size - 1);
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    start = Math.max(0, start);
    return new Response(f.slice(start, end + 1), { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  return new Response(f, { headers: { ...headers, "content-length": String(size) } });
}
