import { expect, test } from "bun:test";
import { sqlitePath } from "./config";
import { bestMp4, postMarkdown, postText, xToken } from "./fetchers";
import { classifyUrl, normalizeUrl } from "./ids";
import { analysisPrompt, modelClient, readAnalysis } from "./model";
import { makeSnapshot } from "./snapshot";
import { normalizeTree, parseClassification } from "./taxonomy";

test("links are told apart, and the same thing gets the same id", () => {
  expect(classifyUrl("https://x.com/a/status/123?s=20")).toMatchObject({ type: "x", id: "x:123" });
  expect(classifyUrl("https://twitter.com/a/status/123")?.id).toBe("x:123");
  expect(classifyUrl("https://youtu.be/abc123XYZ_-")).toMatchObject({ type: "video", id: "yt:abc123XYZ_-" });
  expect(classifyUrl("https://www.youtube.com/watch?v=abc&t=3")?.id).toBe("yt:abc");
  expect(classifyUrl("https://m.youtube.com/shorts/xyz")?.id).toBe("yt:xyz");
  expect(classifyUrl("https://www.bilibili.com/video/BV1xx/")?.type).toBe("video");
  expect(classifyUrl("https://cdn.example.com/a.mp4")?.type).toBe("video");
  expect(classifyUrl("https://cdn.example.com/a.png")?.type).toBe("image");
  expect(classifyUrl("https://example.com/post?utm_source=x")?.id).toBe(classifyUrl("https://example.com/post/#top")?.id);
  expect(classifyUrl("ftp://example.com")).toBeNull();
  expect(classifyUrl("not a link")).toBeNull();
  expect(normalizeUrl("https://a.com/p/?si=1&q=2#h")).toBe("https://a.com/p?q=2");
});

test("the database URL the Space hands over", () => {
  expect(sqlitePath("sqlite:///data/app/main.db")).toBe("/data/app/main.db");
  expect(sqlitePath("sqlite:/data/x.db")).toBe("/data/x.db");
  expect(sqlitePath("postgres://h/db")).toBeNull();
  expect(sqlitePath("")).toBeNull();
});

test("X posts: the token, the text with links expanded, a quoted post, the best MP4", () => {
  expect(xToken("2124017842387562753")).toMatch(/^[0-9a-z]+$/);
  const t = {
    id_str: "1", text: "Look https://t.co/a and https://t.co/m", user: { name: "Ann", screen_name: "ann" },
    entities: { urls: [{ url: "https://t.co/a", expanded_url: "https://example.com/" }], media: [{ url: "https://t.co/m" }] },
    quoted_tweet: { id_str: "2", text: "quoted\nwords", user: { name: "Bo", screen_name: "bo" } },
  };
  expect(postText(t)).toBe("Look https://example.com/ and");
  expect(postMarkdown(t)).toContain("> **Bo** (@bo):\n> quoted\n> words");
  expect(postMarkdown(t)).toContain("https://x.com/bo/status/2");
  expect(bestMp4([
    { content_type: "application/x-mpegURL", url: "m3u8" },
    { content_type: "video/mp4", bitrate: 256000, url: "https://v/vid/416x270/a.mp4" },
    { content_type: "video/mp4", bitrate: 2176000, url: "https://v/vid/1112x720/b.mp4" },
    { content_type: "video/mp4", bitrate: 10368000, url: "https://v/vid/1668x1080/c.mp4" },
  ])).toBe("https://v/vid/1112x720/b.mp4");
  expect(bestMp4([])).toBeNull();
});

test("the model's answer: a summary is required, tags are trimmed, nothing is made up", () => {
  expect(readAnalysis('ok {"summary":"- a","tags":["x"," y ",3],"title":"T"} done')).toEqual({ summary: "- a", tags: ["x", "y"], title: "T" });
  expect(() => readAnalysis('{"summary":""}')).toThrow("no summary");
  expect(() => readAnalysis("no json")).toThrow("no JSON");
  expect(analysisPrompt({ type: "text", content: "hi", language: "Chinese" })).toContain("in Chinese");
  expect(analysisPrompt({ type: "text", content: "hi" })).toContain("same language as the content");
});

test("the model client sends the app token and no model name; without a Space it is unavailable", async () => {
  let seen: { url: string; auth: string | null; body: Record<string, unknown> } | null = null;
  const fake = (async (url: string, init: RequestInit) => {
    seen = { url, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) };
    return Response.json({ ok: true, text: "answer" });
  }) as unknown as typeof fetch;
  const m = modelClient("http://space.test", "tok", fake);
  expect(await m.run("p", { tag: "analyze" })).toBe("answer");
  expect(seen!.url).toBe("http://space.test/api/model/run");
  expect(seen!.auth).toBe("Bearer tok");
  expect(seen!.body.tag).toBe("analyze");
  expect(seen!.body.model).toBeUndefined();
  expect(modelClient("", "", fake).available()).toBe(false);
  await expect(modelClient("", "", fake).run("p", { tag: "x" })).rejects.toThrow("no model service");
});

test("topic trees are checked, and the model's sorting keeps only ids it knows", () => {
  const rows = normalizeTree({ categories: [{ id: "AI Tools", zh: "AI 工具", en: "AI tools", children: [{ id: "agents", zh: "智能体", en: "Agents" }] },
    { id: "food", zh: "吃", en: "Food" }] });
  expect(rows.map((r) => r.id)).toEqual(["ai-tools", "ai-tools/agents", "food"]);
  expect(() => normalizeTree({ categories: [{ id: "a", zh: "a" }] })).toThrow();
  const out = parseClassification('[{"n":1,"category":"ai-tools","subcategory":"agents"},{"n":2,"category":"nope"},{"n":3,"category":"food","subcategory":"x"}]',
    rows, [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]);
  expect(out).toEqual([
    { id: "a", category: "ai-tools", subcategory: "ai-tools/agents" },
    { id: "b", category: null, subcategory: null },
    { id: "c", category: "food", subcategory: null },
    { id: "d", category: null, subcategory: null },
  ]);
});

test("a snapshot drops scripts and handlers, inlines what it can, and gives up large pictures before it gives up", async () => {
  const big = new Uint8Array(200 * 1024);
  big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const fetcher = async (url: string) => (url.endsWith("big.png") ? { bytes: big, type: "image/png" } : url.endsWith(".css") ? { bytes: new TextEncoder().encode("p{x:1}"), type: "text/css" } : null);
  const html = `<html><head><meta charset="gbk"><link rel="stylesheet" href="a.css"><script>x()</script></head><body onload="x()">
    <img src="big.png"><img src="missing.png"><a href="/next">n</a></body></html>`;
  const s = await makeSnapshot(html, "https://site.test/page", { fetcher, maxBytes: 100 * 1024 });
  expect(s.html).not.toContain("<script");
  expect(s.html).not.toContain("onload");
  expect(s.html).toContain("<style>p{x:1}</style>");
  expect(s.html).toContain('<meta charset="utf-8">');
  expect(s.html).not.toContain("gbk");
  expect(s.html).toContain('href="https://site.test/next"');
  expect(s.html).toContain('src="https://site.test/missing.png"');
  expect(s.degraded).toBe("large-images-removed");
  await expect(makeSnapshot("x".repeat(2000), "https://site.test/", { fetcher, maxBytes: 1000 })).rejects.toThrow("too large");
});
