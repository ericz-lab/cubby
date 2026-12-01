# Cubby

Keep anything in one place, on your own machine: web pages, X posts, pictures, notes and videos. Cubby fetches and stores everything itself. There is no web-archive service and no cloud storage, and no account is needed. When an [ai-space](https://ai-space.me) Space is around, Cubby uses its model service for summaries, tags and topics.

## What it keeps

| You give it | It keeps |
| --- | --- |
| A web page link | The readable text as Markdown, the article's pictures, a self-contained HTML snapshot (styles and pictures inlined, scripts removed, replayed in a sandbox), and a screenshot of the first screen when Chrome is installed. PDFs are stored as files. |
| An X post link | The text, author, date, photos, the video (MP4), and a quoted post. It reads X's public embed data only, without signing in. A long post's embed data has only its first part; the item says so. |
| A video link (YouTube, Bilibili, Vimeo, a direct `.mp4` …) | The title, author, description and thumbnail. With [yt-dlp](https://github.com/yt-dlp/yt-dlp) installed it also keeps the file (720p or lower), and ffmpeg merges the streams. Without yt-dlp it keeps the link and thumbnail and says the file was not downloaded. |
| A picture (upload, drop, paste, URL, or the Space's capture hook) | The file. |
| A video file | The file, uploaded in pieces that resume, plus a poster frame when ffmpeg is present. |
| Text | The text, exactly as written. |

The same link, text or picture always lands on the same item, so saving twice is harmless and saving a failed link again retries it.

With a model service, every item gets a title, a short summary and tags, and the library can be sorted into a two-level topic tree that the model designs from what you have kept. Without one, saving, browsing and search all still work.

The page has a grid and a list, folders by topic, search, highlights and notes in the reader, Chinese and English (中 / EN), and a system/light/dark theme.

## Run it

```sh
bun install
bun src/index.ts             # http://127.0.0.1:9192, data in ./data
PORT=9193 DATA_DIR=~/cubby-data bun src/index.ts
```

Optional tools are detected when the service starts, and it logs which ones it found:

- Google Chrome or Chromium: page screenshots, and pages that only render with scripts;
- yt-dlp: video files from video sites;
- ffmpeg and ffprobe: stream merging, posters and video sizes.

To get summaries outside a Space, point `SPACE_API_URL` and `SPACE_APP_TOKEN` at a Space's model service. See `.env.example` for every variable.

## In an ai-space Space

`space.yaml` (a source deployment) and `space.release.yaml` (the package) declare the following:

- the service, on port 9192 in a source deployment;
- a SQLite database;
- the model tiers (`analyze`, `taxonomy`, `classify`);
- the `cubby` skill;
- three capabilities other apps and agents can call:
  - `save` at `POST /api/save`;
  - `search` at `POST /api/search`;
  - `capture-image` for the Space's capture hook.

Install it from the app catalog in the Space's panel, or with:

```sh
space app install cubby
```

The package gets its port from the Space and writes it to `service.port` in its data directory, where the CLI finds it. To run it from source with the fixed port instead, put the repository under `<workspace>/apps/cubby` and run `space app sync`.

## Command line

The CLI talks to the running service over HTTP:

```sh
bun src/cli.ts save https://example.com/post --note "why I kept it"
bun src/cli.ts save "a thought worth keeping"
bun src/cli.ts save ./photo.png ./clip.mp4
bun src/cli.ts search robots --type video
bun src/cli.ts show web:1a2b3c4d5e6f7a8b
bun src/cli.ts categories
```

## HTTP API

Every answer is JSON. Successful answers carry `ok: true`. Errors return `{ "ok": false, "error": "<code>" }` with a matching status. The main routes:

| Route | What it does |
| --- | --- |
| `POST /api/collect` `{url? , text?, note?}` | Keep a link or text. Answers `{data: item, existed}`. |
| `POST /api/files` (multipart `file`, `note`) | Keep a picture. |
| `POST /api/videos/upload`, `PUT /api/videos/:id/upload?offset=`, `POST /api/videos/:id/upload/done` | Upload a video in pieces. |
| `GET /api/items?q=&type=&tag=&category=&status=&days=&limit=` | List or search items. |
| `GET /api/items/:id`, `DELETE /api/items/:id` | Read one item (with its snapshots and videos), or delete it and its files. |
| `POST /api/items/:id/retry`, `/archive`, `/analyze` | Fetch again, take a new snapshot, or summarise again. |
| `GET /api/categories`, `POST /api/classify`, `POST /api/taxonomy/generate` | Work with topics. |
| `POST /api/save`, `POST /api/search` | The capabilities, in a compact form. |
| `POST /api/capture/image` | The capture hook. It is idempotent on the client's `id`. |
| `GET /archive/:snapshotId`, `GET /files/…` | Serve kept files under a sandboxing Content-Security-Policy. |

## Development

```sh
bun test            # unit and end-to-end tests; no network access needed
bun run typecheck
```

The layout is described in [AGENTS.md](AGENTS.md).

## License

MIT. The bundled Inter font is under the SIL Open Font License.
