# Cubby: notes for agents and contributors

A local "keep anything" app. One Bun process serves the page and the API, and fetches in the background. Data lives in one SQLite file plus files under `<data>/files`. It works on its own and also as an ai-space app (spec 1, `space.yaml`).

## Layout

| Path | What |
| --- | --- |
| `src/index.ts` | The entry point: `Bun.serve` on 127.0.0.1. On SIGTERM/SIGINT it stops the pipeline and the server, then closes the database. |
| `src/app.ts` | Wires config, database, files, tools, model, classifier, pipeline and handler. Tests build the app through it with stand-ins. |
| `src/config.ts` | Environment variables (see `.env.example`). `APP` is the one place the app's name lives in code. |
| `src/db.ts` | The schema: `items`, `archives` (snapshots), `videos`, `highlights`, `captures`. |
| `src/items.ts` | Saving and reading items. Ids are stable per thing, so saving twice is a no-op. |
| `src/ids.ts` | Turns a link into a type and an id (`web:`, `x:`, `yt:`, `video:`, `img:`; `text:` and `vid:` come from items.ts). |
| `src/fetchers.ts` | Fetchers per type: web page, PDF, X post (public embed data), video link, picture link. |
| `src/html.ts` | A small HTML parser, page metadata, main-content detection and Markdown conversion. |
| `src/snapshot.ts` | The self-contained HTML snapshot: inlined CSS and pictures, no scripts. |
| `src/tools.ts` | Optional local tools (Chrome, yt-dlp, ffmpeg, ffprobe), detected at start-up. |
| `src/pipeline.ts` | The background queue: fetch, analyse, classify, snapshot, and a separate serial queue for videos. |
| `src/model.ts` | The client for the Space's model service, and the analysis prompt and its parser. |
| `src/taxonomy.ts` | The topic tree and classification. |
| `src/server.ts` | HTTP routes. Every error is `{ok:false, error:<code>}`. |
| `src/cli.ts` | The CLI, which goes through HTTP only. Without `SERVER_URL` or `PORT` it reads the port the service wrote to `<workspace>/data/cubby/service.port`. |
| `space.release.yaml` | The package's declaration (spec 2). Its components equal `space.yaml`'s; `src/release.test.ts` checks. A `v<version>` tag publishes it (`.github/workflows/release.yml`). |
| `public/` | The page as plain browser JS (no build step), with its tests next to it (`*.test.js`, never served). `i18n.js` holds the zh/en dictionary. |
| `skills/cubby/SKILL.md` | The agent skill. |

## Rules

- Bun only: `Bun.serve`, `bun:sqlite`, `bun test`. No runtime dependencies.
- Nothing leaves the machine except the fetches of what the person saved and the calls to the Space's model service. Never add a third-party archive, image host or analytics.
- Models only through `POST $SPACE_API_URL/api/model/run` with `SPACE_APP_TOKEN` and a tier `tag`. Never spawn a model CLI and never name a model. Without the service, items get `ai_error: no_model` and everything else still works.
- Optional tools degrade gracefully. A missing tool becomes a note on the item (`media.notes`) and never a failure.
- Read X and other sites without signing in, and never act on them (no likes, posts or follows).
- Every visible string goes in `public/i18n.js` under both `zh` and `en`. Server errors are codes, and the page maps them as `err.<code>`.
- Tests sit next to the code. `bun test` must pass without network access, and `bun run typecheck` must stay clean.
- English in code, comments, docs and commits (Conventional Commits).
- No host names, private domains, ssh aliases or account details anywhere in the repository.

## Renaming

The name appears in a handful of places. To rename the app (for example to `foo`):

1. `src/config.ts`: `APP = "foo"`. This sets the default database file name and the `DATABASE_URL_FOO` override.
2. `package.json` `name`; `space.yaml` `name`, `title`, `capture.title`, and the `i18n` titles.
   Do the same in `space.release.yaml`.
3. `public/app.js`: `APP` and `APP_TITLE`, which also set the localStorage key prefix. Also `public/index.html`: `<title>`, the sidebar name, and the `cubby.theme` / `cubby.lang` keys in the inline script.
4. `skills/cubby/` → `skills/foo/`, with its `name:` and text.
5. README, this file, and the log line in `src/index.ts`.

`grep -rn -i cubby --exclude-dir=node_modules .` lists every place.

## The system bar

Inside ai-space the page's own header folds away and the panel's one bar stands over the app.
Every control in the header that the person needs carries `data-space-item` (`="main"` for the main
action, `="back"` for the way out of what is open), or it cannot be reached there; the logo, the name and the language and theme switches do not carry it. The breadcrumb and the capture field stay in the page: pictures are pasted, dropped and picked there. Keep the
`bar.js` line in the page's `<head>` and the `space-bar` listener in `public/app.js`
(docs/app-spec.md#the-system-bar in ai-space).
