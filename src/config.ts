// Every setting the app reads, in one place. Bun loads `.env` by itself; inside a Space the variables also
// come from `space.env` and `space.yaml` (service.env). Nothing here names a machine.
import path from "node:path";

/** The app's name: the one word to change when renaming (see AGENTS.md, "Renaming"). */
export const APP = "cubby";

const env = (k: string) => (process.env[k] ?? "").trim();
const num = (k: string, d: number) => {
  const v = Number(env(k));
  return Number.isFinite(v) && v > 0 ? v : d;
};

/** Where the service writes its port, under its data directory: ai-space gives an installed package a new one at each start. */
export const PORT_FILE = "service.port";

export interface Config {
  port: number;
  dataDir: string;
  dbFile: string;
  filesDir: string;
  spaceApiUrl: string;
  spaceToken: string;
  summaryLanguage: string;
  chromeBin: string;
  ytdlpBin: string;
  ffmpegBin: string;
  ffprobeBin: string;
  videoMaxMb: number;
  videoUploadMaxMb: number;
  snapshotMaxMb: number;
}

/** The SQLite file from a `sqlite:` / `file:` URL or a plain path; null for anything else. */
export function sqlitePath(url: string): string | null {
  if (!url) return null;
  if (url.startsWith("sqlite://")) return decodeURIComponent(url.slice("sqlite://".length));
  if (url.startsWith("sqlite:")) return decodeURIComponent(url.slice("sqlite:".length));
  if (url.startsWith("file:")) return decodeURIComponent(new URL(url).pathname);
  if (url.startsWith("/")) return url;
  return null;
}

export function loadConfig(): Config {
  // Inside a Space: SPACE_APP_DATA_DIR. On its own: DATA_DIR, else ./data next to where it was started.
  const dataDir = path.resolve(env("DATA_DIR") || env("SPACE_APP_DATA_DIR") || "data");
  const dbFile = sqlitePath(env(`DATABASE_URL_${APP.toUpperCase()}`)) ?? sqlitePath(env("DATABASE_URL")) ?? path.join(dataDir, `${APP}.db`);
  return {
    port: num("PORT", 9192),
    dataDir,
    dbFile,
    filesDir: path.join(dataDir, "files"),
    spaceApiUrl: env("SPACE_API_URL").replace(/\/+$/, ""),
    spaceToken: env("SPACE_APP_TOKEN"),
    summaryLanguage: env("SUMMARY_LANGUAGE"),
    chromeBin: env("CHROME_BIN"),
    ytdlpBin: env("YTDLP_BIN"),
    ffmpegBin: env("FFMPEG_BIN"),
    ffprobeBin: env("FFPROBE_BIN"),
    videoMaxMb: num("VIDEO_MAX_MB", 500),
    videoUploadMaxMb: num("VIDEO_UPLOAD_MAX_MB", 2048),
    snapshotMaxMb: num("SNAPSHOT_MAX_MB", 25),
  };
}
