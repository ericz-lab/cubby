// The model, through the Space's model service (POST /api/model/run with the app's token). No model is named:
// the Space picks one by the tag, as space.yaml declares, and the operator can change it. Without a Space the
// app keeps working and leaves summaries empty, saying why.

export interface ModelClient {
  available(): boolean;
  run(prompt: string, o: { tag: string; images?: Uint8Array[]; timeoutMs?: number }): Promise<string>;
}

export class ModelUnavailable extends Error {
  constructor() { super("no model service: run the app inside an ai-space, or set SPACE_API_URL and SPACE_APP_TOKEN"); }
}

export function modelClient(apiUrl: string, token: string, fetchFn: typeof fetch = fetch): ModelClient {
  return {
    available: () => !!(apiUrl && token),
    async run(prompt, { tag, images = [], timeoutMs = 300000 }) {
      if (!apiUrl || !token) throw new ModelUnavailable();
      const body: Record<string, unknown> = { prompt, tag, timeoutMs };
      if (images.length) body.images = images.slice(0, 8).map((b) => ({ data: Buffer.from(b).toString("base64") }));
      else body.mode = "slim";
      const res = await fetchFn(`${apiUrl}/api/model/run`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs + 15000),
      });
      const r = (await res.json().catch(() => ({ ok: false, error: `model service HTTP ${res.status}` }))) as { ok?: boolean; text?: string; error?: string };
      if (!res.ok || !r.ok || typeof r.text !== "string") throw new Error(r.error || `model service HTTP ${res.status}`);
      return r.text;
    },
  };
}

const KIND: Record<string, string> = { webpage: "web article", x: "post on X", video: "video", image: "picture", text: "note the person wrote" };

/** The prompt that turns one item into a summary, tags and (when missing) a title. */
export function analysisPrompt(o: { type: string; title?: string | null; note?: string | null; content: string; language?: string; hasImages?: boolean }): string {
  const lang = o.language?.trim() ? o.language.trim() : "the same language as the content";
  const body = o.content.slice(0, 12000);
  return `You are filing one ${KIND[o.type] ?? "item"}${o.title ? ` titled "${o.title}"` : ""} in a personal collection.${o.hasImages ? " The attached pictures are part of it (img1, img2, …): describe what they show." : ""}
Answer with one JSON object and nothing else:
{"summary":"Markdown: 3–8 bullet points (- …) or a short paragraph, faithful to the source","tags":["2–5 short topic tags"],"title":"a title of at most 30 characters when the original is missing or poor, else the original title"}
Write the summary, tags and title in ${lang}. Use only what is given; when unsure, write less. Never invent.${o.note ? `\nThe person's note when keeping it: ${o.note}` : ""}
Content${o.content.length > 12000 ? " (cut, too long)" : ""}:
<<<
${body || "(no text; see the pictures)"}
>>>`;
}

export interface Analysis { summary: string; tags: string[]; title: string | null }

export function readAnalysis(text: string): Analysis {
  const m = String(text || "").match(/\{[\s\S]*\}/);
  if (!m) throw new Error("the model returned no JSON");
  const j = JSON.parse(m[0]) as { summary?: unknown; tags?: unknown; title?: unknown };
  if (typeof j.summary !== "string" || !j.summary.trim()) throw new Error("the model returned no summary");
  const tags = Array.isArray(j.tags) ? j.tags.filter((t): t is string => typeof t === "string" && !!t.trim()).map((t) => t.trim().slice(0, 30)).slice(0, 5) : [];
  return { summary: j.summary.trim(), tags, title: typeof j.title === "string" && j.title.trim() ? j.title.trim().slice(0, 120) : null };
}
