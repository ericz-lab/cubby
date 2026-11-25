// Optional programs the app uses when the machine has them: a Chrome-family browser (first-screen pictures,
// pages that only render with scripts), yt-dlp (video downloads) and ffmpeg/ffprobe (video facts and posters).
// Each is found at run time; without one the app does less and says so on the item, never fails for it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Config } from "./config";

const HOME = os.homedir();
const EXTRA_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/snap/bin", path.join(HOME, ".local/bin"),
  path.join(HOME, "miniconda3/bin"), path.join(HOME, "anaconda3/bin"), "/opt/miniconda3/bin", "/opt/anaconda3/bin"];
const CHROMES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];

const exists = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

function locate(override: string, names: string[], extra: string[] = []): string | null {
  if (override) return exists(override) ? override : null;
  for (const n of names) {
    const hit = Bun.which(n);
    if (hit) return hit;
    for (const d of EXTRA_DIRS) if (exists(path.join(d, n))) return path.join(d, n);
  }
  return extra.find(exists) ?? null;
}

export interface Tools { chrome: string | null; ytdlp: string | null; ffmpeg: string | null; ffprobe: string | null }

export function detectTools(c: Pick<Config, "chromeBin" | "ytdlpBin" | "ffmpegBin" | "ffprobeBin">): Tools {
  return {
    chrome: locate(c.chromeBin, ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"], CHROMES),
    ytdlp: locate(c.ytdlpBin, ["yt-dlp"]),
    ffmpeg: locate(c.ffmpegBin, ["ffmpeg"]),
    ffprobe: locate(c.ffprobeBin, ["ffprobe"]),
  };
}

export interface RunResult { code: number; stdout: string; stderr: string; timedOut: boolean }

/** Run a program with a time limit; output is kept to the last `keep` characters. */
export async function run(cmd: string[], { timeout = 60000, cwd, keep = 4 * 1024 * 1024 }: { timeout?: number; cwd?: string; keep?: number } = {}): Promise<RunResult> {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; p.kill("SIGKILL"); }, timeout);
  const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  clearTimeout(timer);
  return { code, stdout: stdout.slice(-keep), stderr: stderr.slice(-4000), timedOut };
}

const tmpProfile = () => fs.mkdtempSync(path.join(os.tmpdir(), "headless-"));
const headless = (chrome: string, profile: string) => [chrome, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
  "--disable-extensions", "--mute-audio", `--user-data-dir=${profile}`];

/** A picture of the first screen of a local HTML file, offline (every host name fails; snapshots carry no scripts). → PNG path or null */
export async function screenshot(chrome: string, file: string, out: string, { width = 1280, height = 800 } = {}): Promise<string | null> {
  const profile = tmpProfile();
  try {
    const r = await run([...headless(chrome, profile), "--hide-scrollbars", `--window-size=${width},${height}`, "--force-device-scale-factor=1",
      "--host-resolver-rules=MAP * ~NOTFOUND", "--virtual-time-budget=4000",
      `--screenshot=${out}`, `file://${file}`], { timeout: 60000 });
    return r.code === 0 && exists(out) ? out : null;
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
}

/** The page after its scripts ran, for pages that are empty without them. → HTML or null */
export async function renderedDom(chrome: string, url: string): Promise<string | null> {
  const profile = tmpProfile();
  try {
    const r = await run([...headless(chrome, profile), "--virtual-time-budget=10000", "--dump-dom", url], { timeout: 60000 });
    return r.code === 0 && r.stdout.trim().length > 200 ? r.stdout : null;
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
}

export interface VideoInfo { title: string | null; uploader: string | null; description: string | null; duration: number | null;
  thumbnail: string | null; upload_date: string | null; width: number | null; height: number | null; webpage_url: string | null }

export async function ytdlpInfo(ytdlp: string, url: string): Promise<VideoInfo> {
  const r = await run([ytdlp, "--dump-single-json", "--no-playlist", "--no-warnings", "--skip-download", url], { timeout: 120000 });
  if (r.code !== 0) throw new Error(lastLine(r.stderr) || `yt-dlp exited ${r.code}`);
  const j = JSON.parse(r.stdout) as Record<string, unknown>;
  const str = (k: string) => (typeof j[k] === "string" && (j[k] as string).trim() ? (j[k] as string) : null);
  const n = (k: string) => (typeof j[k] === "number" ? (j[k] as number) : null);
  return { title: str("title"), uploader: str("uploader") ?? str("channel"), description: str("description"), duration: n("duration"),
    thumbnail: str("thumbnail"), upload_date: str("upload_date"), width: n("width"), height: n("height"), webpage_url: str("webpage_url") };
}

/** Download one video (at most 720p, mp4 when there is one) into `dir`. → the file's path */
export async function ytdlpDownload(ytdlp: string, url: string, dir: string, { maxMb = 500, ffmpeg }: { maxMb?: number; ffmpeg?: string | null } = {}): Promise<string> {
  fs.mkdirSync(dir, { recursive: true });
  const format = ffmpeg
    ? "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/bv*[height<=720]+ba/b[height<=720]/b"
    : "b[height<=720][ext=mp4]/b[height<=720]/b";
  const args = [ytdlp, "--no-playlist", "--no-warnings", "--no-progress", "-f", format, "--max-filesize", `${maxMb}M`,
    "-o", path.join(dir, "video.%(ext)s"), "--print", "after_move:filepath"];
  if (ffmpeg) args.push("--merge-output-format", "mp4", "--ffmpeg-location", ffmpeg);
  const r = await run([...args, url], { timeout: 60 * 60000 });
  const file = r.stdout.trim().split("\n").pop()?.trim();
  if (r.code !== 0 || !file || !exists(file)) throw new Error(lastLine(r.stderr) || (r.timedOut ? "download took over an hour" : "yt-dlp saved no file (over the size limit?)"));
  return file;
}

export interface Probe { duration: number | null; width: number | null; height: number | null }

export async function probe(ffprobe: string, file: string): Promise<Probe> {
  const r = await run([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", file], { timeout: 30000 });
  try {
    const j = JSON.parse(r.stdout) as { streams?: { width?: number; height?: number }[]; format?: { duration?: string } };
    const d = Number(j.format?.duration);
    return { duration: Number.isFinite(d) ? d : null, width: j.streams?.[0]?.width ?? null, height: j.streams?.[0]?.height ?? null };
  } catch { return { duration: null, width: null, height: null }; }
}

/** One frame (a second in, or the first) as a JPEG. → its path or null */
export async function poster(ffmpeg: string, file: string, out: string): Promise<string | null> {
  for (const at of ["1", "0"]) {
    const r = await run([ffmpeg, "-y", "-v", "error", "-ss", at, "-i", file, "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-q:v", "4", out], { timeout: 60000 });
    if (r.code === 0 && exists(out) && fs.statSync(out).size > 0) return out;
  }
  return null;
}

const lastLine = (s: string) => s.trim().split("\n").filter(Boolean).pop()?.replace(/^ERROR:\s*/, "").slice(0, 300) ?? "";
