---
name: cubby
description: The person's collection of kept things (the Cubby app) - web pages with a snapshot, X posts, pictures, notes and videos, fetched and summarised in the background on this machine. Use when they want something kept, or want to find something they kept. Triggers - "save this", "keep this link", "put it in cubby", "what did I save about X"; 当用户说"收藏一下""存进 cubby""记下这段""这张图存起来""我之前收藏过的 XX""找找收藏"时触发。
argument-hint: "[save <link | text | file> | search <words> | show <id>]"
allowed-tools: Bash(bun *), Read
user-invocable: true
---

# cubby

Cubby keeps links, text, pictures and videos. For each link it fetches the page itself: readable text, the pictures, a self-contained snapshot, a screenshot when Chrome is present; for X posts the text, photos and video; for video links the file when yt-dlp is installed. A title, summary and tags follow a little later when the Space's model service is reachable. Everything goes through the running service's HTTP API, wrapped by the app's CLI. Never open the database file.

## Where it is

- The app directory is the one holding this skill's `skills/` folder: `SPACE_APP_DIR` inside a Space, else `${SPACE_HOME:-~/.ai-space}/apps/cubby`. The CLI is `bun src/cli.ts` there.
- Service: `SERVER_URL` when set, else `PORT` on 127.0.0.1, else the port the running service wrote to `<workspace>/data/cubby/service.port`, else 9192; the CLI works it out. If the CLI says the service is not answering, say so; do not start a second copy.
- The page to give the person: the base URL the CLI prints (`page: …`); one item is `<base>/?item=<id, URL-encoded>`.

## What to do

| The person gives or says | Do |
| --- | --- |
| A link (web page, X post, YouTube/Bilibili/other video, a picture URL) | `bun src/cli.ts save <url> [--note "<their words about it>"]` |
| Text to keep (a quote, an idea) | `bun src/cli.ts save "<the text>" [--note …]`; kept as written, do not rewrite it |
| Several links | `bun src/cli.ts save <url1> <url2> …` (one item each) |
| A picture or video file | `bun src/cli.ts save <path> [--note …]` |
| A picture pasted into this chat | `bun src/cli.ts save --latest [n]` keeps the newest n pictures of the chat (from `space-chat-images-*` under the temporary directory, last 30 minutes) |
| "我收藏过的 XX / find what I saved about" | `bun src/cli.ts search <words> [--type webpage\|x\|video\|image\|text] [--days n]`, then `show <id>` |
| "失败的那些 / the failed ones" | `bun src/cli.ts list --status failed`; saving the same link again retries it |
| A topic ("设计类的收藏") | `bun src/cli.ts categories`, then `bun src/cli.ts list --category <id>` (`__unsorted` = not sorted yet) |
| "重新分类 / sort again" | `bun src/cli.ts classify --all`; `bun src/cli.ts taxonomy generate` redesigns the topic tree first |

Each line the CLI prints is `<id>  [<type>/<status>]  <title>  <url>`. `already kept` means it was kept before: the same link, text or picture lands on the same item. A new item is `pending` until it is fetched; its summary and tags come later, and not at all without a model service. Say so instead of inventing them.

## Rules

- Keep what was given, unchanged; put the person's own words about it in `--note`.
- Answer from what `show` prints; do not guess at content the app has not fetched.
- Errors come back as codes (`bad_url`, `not_found`, `video_too_large` …); report them as they are.
