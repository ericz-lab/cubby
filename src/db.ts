// The database: items, their snapshots and videos, highlights and the topic tree (taxonomy.ts adds its table).
// bun:sqlite: .get() returns null when nothing matches; only positional `?` parameters are used.
import { Database } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";
import { initTaxonomy } from "./taxonomy";

export type ItemType = "webpage" | "x" | "video" | "image" | "text";
export type Status = "pending" | "processing" | "done" | "failed";

/** An item row as stored (JSON columns still strings). */
export interface ItemRow {
  id: string;
  type: ItemType;
  url: string | null;
  title: string | null;
  author: string | null;
  site: string | null;
  content: string | null;
  summary: string | null;
  tags: string | null;
  media: string | null;
  note: string | null;
  provided: string | null;
  status: Status;
  error: string | null;
  ai_error: string | null;
  published_at: string | null;
  saved_at: string;
  processed_at: string | null;
  category: string | null;
  subcategory: string | null;
  category_source: string | null;
  categorized_at: string | null;
}

/** What `media` holds. Paths are the app's own `/files/...` URLs. */
export interface Media {
  images?: string[];
  shot?: { url: string; w: number; h: number };
  screenshot?: boolean;
  width?: number;
  height?: number;
  duration?: number;
  quoted?: { author: string; url: string };
  notes?: string[];
  upload?: boolean;
  [k: string]: unknown;
}

export function openDb(file: string): Database {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,           -- web:<sha16 of the normalised URL> | x:<post id> | video:<sha16> | yt:<id> | img:<sha16 of bytes> | text:<sha16> | vid:<random>
    type TEXT NOT NULL,            -- webpage | x | video | image | text
    url TEXT,                      -- where it came from; NULL for uploads and notes
    title TEXT, author TEXT, site TEXT,
    content TEXT,                  -- Markdown: the readable text, the post, a description of a picture
    summary TEXT,                  -- Markdown, written by the model; NULL when there is none (never invented)
    tags TEXT,                     -- JSON array
    media TEXT,                    -- JSON (Media)
    note TEXT,                     -- the person's own words when they kept it
    provided TEXT,                 -- content the caller handed over (used instead of fetching)
    status TEXT NOT NULL DEFAULT 'pending',   -- pending | processing | done | failed
    error TEXT,                    -- why fetching failed (status failed), or what is missing (status done)
    ai_error TEXT,                 -- why there is no summary
    published_at TEXT, saved_at TEXT NOT NULL, processed_at TEXT,
    category TEXT, subcategory TEXT, category_source TEXT, categorized_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_items_saved ON items(saved_at DESC);
  CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);
  CREATE TABLE IF NOT EXISTS archives (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    status TEXT NOT NULL,          -- pending | processing | done | failed
    file TEXT,                     -- path under files/ of the gzipped, self-contained HTML
    bytes INTEGER, raw_bytes INTEGER,
    final_url TEXT, degraded TEXT, error TEXT,
    created_at TEXT NOT NULL, captured_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_archives_item ON archives(item_id);
  CREATE TABLE IF NOT EXISTS videos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL,          -- link | direct | upload
    url TEXT,                      -- page (yt-dlp) or file (direct) to download from
    status TEXT NOT NULL,          -- uploading | pending | processing | done | failed | skipped
    file TEXT, poster TEXT,        -- paths under files/
    bytes INTEGER, duration REAL, width INTEGER, height INTEGER,
    error TEXT, created_at TEXT NOT NULL, stored_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_videos_item ON videos(item_id);
  CREATE TABLE IF NOT EXISTS highlights (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    quote TEXT NOT NULL, prefix TEXT DEFAULT '', suffix TEXT DEFAULT '', note TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_hl_item ON highlights(item_id);
  CREATE TABLE IF NOT EXISTS captures (
    id TEXT PRIMARY KEY,           -- the client's id for one capture: a retry answers the first result
    item_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`);
  initTaxonomy(db);
  return db;
}

export const now = () => new Date().toISOString();

export function safeArr(s: string | null | undefined): string[] {
  try {
    const v = JSON.parse(s ?? "");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

export function safeObj(s: string | null | undefined): Media {
  try {
    const v = JSON.parse(s ?? "");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Media) : {};
  } catch {
    return {};
  }
}
