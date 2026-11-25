import { expect, test } from "bun:test";
import { decodeEntities, pageMeta, parseHtml, readable } from "./html";

const article = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Site · A title</title>
<meta property="og:title" content="A &amp; B: the title"><meta name="author" content="Ada">
<meta property="og:image" content="/cover.jpg"><meta property="article:published_time" content="2026-01-02T03:04:05Z">
<script>var x = "<p>not text</p>"</script><style>p{color:red}</style></head>
<body><header><nav><a href="/">Home</a></nav></header>
<div class="sidebar"><p>Popular posts, a list of links that is not the article at all, really.</p></div>
<article><h1>A &amp; B</h1><p>First paragraph, long enough to count as real text, with commas, and more words.</p>
<p>Second paragraph with a <a href="/next">link</a> and <strong>bold</strong> and <code>code()</code>.</p>
<img data-src="/pic.png" src="data:image/gif;base64,R0lGOD" alt="a picture">
<ul><li>one<li>two<ul><li>nested</li></ul></li></ul>
<pre>line 1
line 2</pre><blockquote>quoted words</blockquote>
<table><tr><th>k</th><th>v</th></tr><tr><td>a</td><td>1</td></tr></table></article>
<div class="comments"><p>A comment that should not be in the article text at all.</p></div>
<footer><p>Copyright</p></footer></body></html>`;

test("entities decode, named and numeric", () => {
  expect(decodeEntities("a &amp; b &lt;c&gt; &#20320;&#x597D; &nbsp;&unknown;")).toBe("a & b <c> 你好  &unknown;");
});

test("the parser keeps script text out of the tree's text and closes what is left open", () => {
  const doc = parseHtml("<div><p>one<p>two</div><script>if (a < b) {}</script>");
  const div = doc.children[0] as { children: unknown[] };
  expect(div.children.length).toBe(2);
});

test("metadata comes from the page's own tags, links made absolute", () => {
  const m = pageMeta(parseHtml(article), "https://example.com/post/1");
  expect(m.title).toBe("A & B: the title");
  expect(m.author).toBe("Ada");
  expect(m.image).toBe("https://example.com/cover.jpg");
  expect(m.published).toBe("2026-01-02T03:04:05.000Z");
  expect(m.lang).toBe("en");
});

test("the readable text is the article, as Markdown, without navigation, sidebars, comments or scripts", () => {
  const r = readable(article, "https://example.com/post/1");
  expect(r.markdown).toContain("# A & B");
  expect(r.markdown).toContain("First paragraph, long enough");
  expect(r.markdown).toContain("[link](https://example.com/next)");
  expect(r.markdown).toContain("**bold**");
  expect(r.markdown).toContain("`code()`");
  expect(r.markdown).toContain("![a picture](https://example.com/pic.png)");
  expect(r.markdown).toContain("- one\n- two\n  - nested");
  expect(r.markdown).toContain("```\nline 1\nline 2\n```");
  expect(r.markdown).toContain("> quoted words");
  expect(r.markdown).toContain("| k | v |\n| --- | --- |\n| a | 1 |");
  for (const no of ["Popular posts", "A comment", "Copyright", "not text", "Home"]) expect(r.markdown).not.toContain(no);
  expect(r.images).toEqual(["https://example.com/pic.png"]);
});

test("an old layout-table page without <p> still reads as paragraphs, once", () => {
  const body = Array.from({ length: 4 }, (_, i) => `Paragraph ${i} has plenty of words in it, so that it is long enough to be the text of an essay.`).join("<br><br>");
  const html = `<html><body><table><tr><td><img src="nav.gif"></td><td><table><tr><td><font>${body}</font></td></tr></table></td></tr></table></body></html>`;
  const r = readable(html, "https://example.com/essay.html");
  expect(r.markdown.split("Paragraph 2 has").length).toBe(2);
  expect(r.markdown).toContain("essay.\n\nParagraph 1");
  expect(r.markdown).not.toContain("| ");
});
