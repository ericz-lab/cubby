// Fetching from the web: pages (decoded by their declared charset) and files (with a size cap).

export const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export class FetchError extends Error {
  constructor(message: string, public status = 0) { super(message); }
}

export interface Fetched { bytes: Uint8Array; type: string; url: string; status: number }

/** GET a URL; refuses an answer over `maxBytes` (reading stops there) and anything that is not 2xx. */
export async function fetchBytes(url: string, { maxBytes = 20 * 1024 * 1024, timeout = 30000, referer, accept }:
  { maxBytes?: number; timeout?: number; referer?: string; accept?: string } = {}): Promise<Fetched> {
  const headers: Record<string, string> = { "user-agent": UA, "accept-language": "zh-CN,zh;q=0.9,en;q=0.8" };
  if (referer) headers.referer = referer;
  if (accept) headers.accept = accept;
  let res: Response;
  try {
    res = await fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(timeout) });
  } catch (e) {
    throw new FetchError(`fetch failed: ${(e as Error).message}`);
  }
  if (!res.ok) throw new FetchError(`HTTP ${res.status}`, res.status);
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > maxBytes) throw new FetchError(`too large (${declared} bytes)`, 413);
  const reader = res.body?.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) { await reader.cancel().catch(() => {}); throw new FetchError(`too large (over ${maxBytes} bytes)`, 413); }
      parts.push(value);
    }
  }
  const bytes = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  return { bytes, type: (res.headers.get("content-type") || "").toLowerCase(), url: res.url || url, status: res.status };
}

/** Bytes → text, by the charset in the header, then a <meta charset> in the first 2 KB, else UTF-8. */
export function decodeHtml(bytes: Uint8Array, contentType = ""): string {
  const head = Buffer.from(bytes.subarray(0, 2048)).toString("latin1");
  const label = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? "utf-8";
  try {
    // Bun decodes the legacy encodings (gbk, big5, shift_jis …) though its type lists only a few
    return new TextDecoder(label.toLowerCase() as ConstructorParameters<typeof TextDecoder>[0]).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export async function fetchHtml(url: string, o: { timeout?: number } = {}) {
  const r = await fetchBytes(url, { maxBytes: 15 * 1024 * 1024, timeout: o.timeout ?? 30000, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8" });
  return { html: decodeHtml(r.bytes, r.type), url: r.url, type: r.type };
}

/** The real image type from the first bytes; null when it is not one the app keeps as a picture. */
export function sniffImage(b: Uint8Array): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  const ascii = (a: number, z: number) => String.fromCharCode(...b.subarray(a, z));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (/^avi[fs]$/.test(brand)) return "image/avif";
    if (/^(heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/.test(brand)) return "image/heic";
  }
  if (b[0] === 0x42 && b[1] === 0x4d) return "image/bmp";
  const start = new TextDecoder().decode(b.subarray(0, 256)).trimStart().toLowerCase();
  if (start.startsWith("<svg") || (start.startsWith("<?xml") && start.includes("<svg"))) return "image/svg+xml";
  return null;
}

export const EXT: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif", "image/heic": "heic",
  "image/bmp": "bmp", "image/svg+xml": "svg", "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
};
