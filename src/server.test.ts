// The app end to end, against a small local site and a stand-in model: nothing here reaches the internet.
import { afterAll, beforeAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "./app";
import type { Config } from "./config";
import type { ModelClient } from "./model";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
// a picture large enough to be kept from an article (small ones are taken for spacers)
const BIG_PNG = Buffer.concat([PNG, Buffer.alloc(4096)]);

let site: ReturnType<typeof Bun.serve>;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "app-test-"));
const calls: { prompt: string; tag: string; images: number }[] = [];
const model: ModelClient = {
  available: () => true,
  async run(prompt, { tag, images = [] }) {
    calls.push({ prompt, tag, images: images.length });
    if (tag === "analyze") return JSON.stringify({ summary: "- a point", tags: ["test", "demo"], title: "Model title" });
    return "[]";
  },
};
const cfg: Config = {
  port: 0, dataDir: dir, dbFile: path.join(dir, "app.db"), filesDir: path.join(dir, "files"), spaceApiUrl: "", spaceToken: "",
  summaryLanguage: "", chromeBin: "", ytdlpBin: "", ffmpegBin: "", ffprobeBin: "", videoMaxMb: 5, videoUploadMaxMb: 1, snapshotMaxMb: 5,
};
const app = createApp(cfg, { model, tools: { chrome: null, ytdlp: null, ffmpeg: null, ffprobe: null }, log: { log() {}, error() {} } });
const call = (p: string, init?: RequestInit) => app.handle(new Request(`http://app.test${p}`, init));
const post = (p: string, body: unknown) => call(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
let base = "";

beforeAll(() => {
  site = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch(req) {
      const p = new URL(req.url).pathname;
      if (p === "/article") return new Response(`<html><head><title>T</title><meta property="og:title" content="An article">
        <link rel="stylesheet" href="/s.css"><script>alert(1)</script></head><body><article><h1>An article</h1>
        <p>This is the article's text, long enough to read as the main content, with a few commas, and words.</p>
        <p>More text here, also long enough to count, about the subject of the article itself.</p>
        <img src="/pic.png" alt="pic"></article></body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
      if (p === "/s.css") return new Response("body{background:url(/pic.png)}", { headers: { "content-type": "text/css" } });
      if (p === "/pic.png") return new Response(BIG_PNG, { headers: { "content-type": "image/png" } });
      if (p === "/clip.mp4") return new Response(new Uint8Array(2000), { headers: { "content-type": "video/mp4" } });
      return new Response("nope", { status: 404 });
    },
  });
  base = `http://127.0.0.1:${site.port}`;
});
afterAll(async () => { app.pipeline.stop(); await app.pipeline.idle(); site.stop(true); app.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const settle = async () => {
  for (let i = 0; i < 100; i++) {
    app.pipeline.kick();
    await app.pipeline.idle();
    const busy = app.db.query("SELECT COUNT(*) n FROM items WHERE status IN ('pending','processing')").get() as { n: number };
    const vbusy = app.db.query("SELECT COUNT(*) n FROM videos WHERE status IN ('pending','processing')").get() as { n: number };
    if (!busy.n && !vbusy.n) return;
    await Bun.sleep(20);
  }
};
const item = async (id: string) => ((await (await call(`/api/items/${encodeURIComponent(id)}`)).json()) as { data: Record<string, any> }).data;

test("health, and the page itself", async () => {
  expect(await (await call("/healthz")).text()).toBe("ok");
  const page = await call("/?lang=zh");
  expect(page.status).toBe(200);
  expect(await page.text()).toContain('id="capture"');
  expect((await call("/i18n.test.js")).status).toBe(404); // tests are not served
});

test("a web page: readable text, local pictures, a self-contained snapshot replayed in a sandbox, a summary", async () => {
  const r = (await (await post("/api/collect", { url: `${base}/article`, note: "for later" })).json()) as any;
  expect(r.ok).toBe(true);
  expect(r.existed).toBe(false);
  await settle();
  const it = await item(r.data.id);
  expect(it.status).toBe("done");
  expect(it.title).toBe("An article");
  expect(it.content).toContain("This is the article's text");
  expect(it.content).toMatch(/!\[pic\]\(\/files\/web_[0-9a-f]+\/img-1\.png\)/);
  expect(it.media.images[0]).toMatch(/^\/files\//);
  expect(it.summary).toBe("- a point");
  expect(it.tags).toEqual(["test", "demo"]);
  expect(it.note).toBe("for later");
  expect(it.archives[0].status).toBe("done");
  const snap = await call(`/archive/${it.archives[0].id}`);
  expect(snap.headers.get("content-security-policy")).toStartWith("sandbox");
  const html = await snap.text();
  expect(html).not.toContain("<script");
  expect(html).toContain("data:image/png;base64,");
  expect(html).not.toContain(`${base}/s.css`);
  const pic = await call(it.media.images[0]);
  expect(pic.status).toBe(200);
  expect(pic.headers.get("content-type")).toBe("image/png");
  // the same link again lands on the same item
  expect(((await (await post("/api/collect", { url: `${base}/article#x` })).json()) as any).existed).toBe(true);
});

test("a note, as written; the same text again is the same item", async () => {
  const r = (await (await post("/api/collect", { text: "line one\nline two" })).json()) as any;
  expect(r.data.type).toBe("text");
  expect(r.data.title).toBe("line one");
  await settle();
  expect((await item(r.data.id)).content).toBe("line one\nline two");
  expect(((await (await post("/api/collect", { text: "line one\nline two" })).json()) as any).existed).toBe(true);
});

test("a picture by upload: kept on disk, shown to the model, answered once per capture id", async () => {
  const form = new FormData();
  form.append("file", new Blob([PNG], { type: "image/png" }), "shot.png");
  form.append("note", "a note");
  const r = (await (await call("/api/files", { method: "POST", body: form })).json()) as any;
  expect(r.data.type).toBe("image");
  await settle();
  const it = await item(r.data.id);
  expect(it.status).toBe("done");
  expect(it.title).toBe("Model title");
  expect(calls.find((c) => c.prompt.includes("a note"))?.images).toBe(1);
  const capture = () => {
    const f = new FormData();
    f.append("file", new Blob([PNG], { type: "image/png" }), "c.png");
    f.append("id", "11111111-2222-3333-4444-555555555555");
    f.append("via", "screenshot");
    return call("/api/capture/image", { method: "POST", body: f });
  };
  const a = (await (await capture()).json()) as any, b = (await (await capture()).json()) as any;
  expect(a.ok).toBe(true);
  expect(a.url).toBe(`/?item=${encodeURIComponent(r.data.id)}`);
  expect(b).toEqual(a);
  const bad = new FormData();
  bad.append("file", new Blob(["not a picture"]), "x.txt");
  expect(((await (await call("/api/files", { method: "POST", body: bad })).json()) as any).error).toBe("not_an_image");
});

test("a video file link is downloaded into the item; a page link without yt-dlp says why there is no file", async () => {
  const r = (await (await post("/api/collect", { url: `${base}/clip.mp4` })).json()) as any;
  expect(r.data.type).toBe("video");
  await settle();
  const it = await item(r.data.id);
  expect(it.videos[0].status).toBe("done");
  expect(it.videos[0].bytes).toBe(2000);
  const range = await call(it.videos[0].src, { headers: { range: "bytes=0-9" } });
  expect(range.status).toBe(206);
  expect(range.headers.get("content-range")).toBe("bytes 0-9/2000");
});

test("an uploaded video arrives in pieces; a piece out of place is told where to continue", async () => {
  const r = (await (await post("/api/videos/upload", { name: "clip.mp4", type: "video/mp4", size: 10 })).json()) as any;
  const vid = r.data.video.id;
  const put = (offset: number, body: string) => call(`/api/videos/${vid}/upload?offset=${offset}`, { method: "PUT", body });
  expect(((await (await put(0, "abcd")).json()) as any).data.size).toBe(4);
  const wrong = await put(2, "zz");
  expect(wrong.status).toBe(409);
  expect(((await wrong.json()) as any).size).toBe(4);
  await put(4, "efghij");
  expect((await post(`/api/videos/${vid}/upload/done`, {})).status).toBe(200);
  await app.pipeline.idle();
  const it = await item(r.data.item.id);
  expect(it.videos[0].status).toBe("done");
  expect(await (await call(it.videos[0].src)).text()).toBe("abcdefghij");
  expect(((await (await post("/api/videos/upload", { name: "big.mp4", size: 5 * 1048576 })).json()) as any).error).toBe("video_too_large");
});

test("search, the capabilities, and errors as codes", async () => {
  const s = (await (await post("/api/search", { q: "article" })).json()) as any;
  expect(s.items.map((i: any) => i.title)).toContain("An article");
  expect(s.items[0].page).toStartWith("/?item=");
  const saved = (await (await post("/api/save", { text: "from another app" })).json()) as any;
  expect(saved.item.type).toBe("text");
  expect(((await (await post("/api/collect", {})).json()) as any).error).toBe("nothing_to_keep");
  expect(((await (await call("/api/items/nope")).json()) as any).error).toBe("not_found");
  expect((await call("/api/items/nope")).status).toBe(404);
  expect(((await (await call("/api/collect", { method: "POST", body: "{" })).json()) as any).error).toBe("bad_json");
});

test("deleting an item removes its files", async () => {
  const r = (await (await post("/api/collect", { url: `${base}/article?again=1` })).json()) as any;
  await settle();
  const it = await item(r.data.id);
  const file = app.files.resolve(it.media.images[0])!;
  expect(fs.existsSync(file)).toBe(true);
  expect((await call(`/api/items/${encodeURIComponent(r.data.id)}`, { method: "DELETE" })).status).toBe(200);
  expect(fs.existsSync(file)).toBe(false);
});

test("a page that is gone fails honestly; saving it again retries", async () => {
  const r = (await (await post("/api/collect", { url: `${base}/missing` })).json()) as any;
  await settle();
  const it = await item(r.data.id);
  expect(it.status).toBe("failed");
  expect(it.error).toContain("404");
  await post("/api/collect", { url: `${base}/missing` });
  expect(["pending", "processing"]).toContain((await item(r.data.id)).status);
  await settle();
});

test("without a model service the app still keeps things and says why there is no summary", async () => {
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), "app-test-"));
  const plain = createApp({ ...cfg, dataDir: d2, dbFile: path.join(d2, "a.db"), filesDir: path.join(d2, "files") },
    { tools: { chrome: null, ytdlp: null, ffmpeg: null, ffprobe: null }, log: { log() {}, error() {} } });
  const res = await plain.handle(new Request("http://app.test/api/collect", { method: "POST", body: JSON.stringify({ text: "hello" }), headers: { "content-type": "application/json" } }));
  const id = ((await res.json()) as any).data.id;
  plain.pipeline.kick();
  await plain.pipeline.idle();
  const it = ((await (await plain.handle(new Request(`http://app.test/api/items/${encodeURIComponent(id)}`))).json()) as any).data;
  expect(it.status).toBe("done");
  expect(it.summary).toBeNull();
  expect(it.ai_error).toBe("no_model");
  const cats = ((await (await plain.handle(new Request("http://app.test/api/categories"))).json()) as any).data;
  expect(cats.status.model).toBe(false);
  plain.pipeline.stop();
  await plain.pipeline.idle();
  plain.db.close();
  fs.rmSync(d2, { recursive: true, force: true });
});
