// 自动命名 (2026-12-01, plans/done/task-list.md): one question to a weak model of the person's channel — "name this
// conversation" — asked directly over HTTP (Anthropic Messages or Responses), not through a session. The key stays in
// this process; nothing of it is ever in an error.

/** How to reach the model (ChannelRegistry.directCall). */
export interface NamerTarget {
  api: "messages" | "responses";
  baseUrl: string;
  key: string;
  model: string;
  auth: "bearer" | "x-api-key" | "both";
}

/** One round of the conversation: the person's message and the reply, as plain text. */
export interface NamerRound {
  user: string;
  reply: string;
}

/** Each part sent is cut to this many characters, the whole to TOTAL_MAX (the model needs the gist, not everything). */
export const PART_MAX = 1500;
const TOTAL_MAX = 6000;
export const NAMER_TIMEOUT_MS = 20_000;

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);

/** What the model is told. */
export function namerSystem(maxChars: number, extra: string): string {
  return [
    "你给一段人和 AI 的工作对话起一个标题。",
    `要求：不超过 ${maxChars} 个字；说清这段对话在做什么，写成一个短语；用中文，专有名词、代码名、文件名保持原样；`,
    "不要引号、书名号和句末标点，不要用「关于」「讨论一下」「帮我」这类空话开头；只输出标题本身，不要解释。",
    extra ? `另外：${extra}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The conversation as the model reads it: the project, then the rounds (each part cut), oldest first. */
export function namerInput(project: string | null, rounds: readonly NamerRound[]): string {
  const parts = rounds.map((r, i) => [`【第 ${i + 1} 轮 · 人】`, cut(r.user.trim(), PART_MAX), r.reply.trim() ? `【第 ${i + 1} 轮 · AI】\n${cut(r.reply.trim(), PART_MAX)}` : ""].filter(Boolean).join("\n"));
  return cut([project ? `项目：${project}` : "", ...parts].filter(Boolean).join("\n\n"), TOTAL_MAX);
}

/** The reply made a title: its first line with words, quotes, a 「标题：」 and end punctuation taken off, at most `maxChars`. */
export function cleanTitle(raw: string, maxChars: number): string {
  const line = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return "";
  // Quotes, markdown marks and end punctuation come in any order (「…」。 / **…**), so strip until nothing changes.
  let t = line.replace(/^(标题|题目|title)\s*[:：]\s*/i, "");
  for (let prev = ""; prev !== t; ) {
    prev = t;
    t = t
      .replace(/^[#*\s"'“”‘’「」『』《》【】`]+/, "")
      .replace(/[*\s"'“”‘’「」『』《》【】`。！？!?.，,；;：:]+$/, "")
      .trim();
  }
  const chars = Array.from(t);
  if (chars.length > maxChars) t = chars.slice(0, maxChars).join("");
  return t;
}

/** The address of the API under the channel's (an address already ending in /v1 takes the path directly). */
export function apiUrl(baseUrl: string, path: "messages" | "responses"): string {
  const base = baseUrl.replace(/\/+$/, "");
  return /\/v1$/.test(base) ? `${base}/${path}` : `${base}/v1/${path}`;
}

/** Asks for a title; throws (with a reason the person can read) when there is none. */
export async function askTitle(target: NamerTarget, system: string, input: string, maxChars: number, timeoutMs = NAMER_TIMEOUT_MS, fetchImpl: typeof fetch = fetch): Promise<string> {
  const auth: Record<string, string> = {};
  if (target.auth !== "x-api-key") auth.authorization = `Bearer ${target.key}`;
  if (target.auth !== "bearer") auth["x-api-key"] = target.key;
  const url = apiUrl(target.baseUrl, target.api);
  // Thinking off (2026-12-01, Dxx-DS deepseek-v4-flash): with it on, the reply's tokens went to thinking and no title came.
  const body =
    target.api === "messages"
      ? { model: target.model, max_tokens: 200, thinking: { type: "disabled" }, system, messages: [{ role: "user", content: input }] }
      : { model: target.model, instructions: system, input, max_output_tokens: 800 };
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json", ...(target.api === "messages" ? { "anthropic-version": "2023-06-01" } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const why = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError") ? `${Math.round(timeoutMs / 1000)} 秒没有回答` : err instanceof Error ? err.message : String(err);
    throw new Error(`连不上 ${url}：${why}`.replaceAll(target.key, "<key>"));
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`${url} 回答 ${res.status}：${text.slice(0, 200)}`.replaceAll(target.key, "<key>"));
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${url} 回的不是 JSON`);
  }
  const title = cleanTitle(replyText(parsed), maxChars);
  if (!title) throw new Error("模型没有给出标题（回答里没有文字）");
  return title;
}

/** The text of a Messages or Responses answer (thinking left out). */
export function replyText(body: unknown): string {
  const b = body as { content?: unknown; output_text?: unknown; output?: unknown };
  if (Array.isArray(b.content)) return (b.content as Array<{ type?: string; text?: string }>).filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text!).join("\n");
  if (typeof b.output_text === "string") return b.output_text;
  if (Array.isArray(b.output)) {
    return (b.output as Array<{ type?: string; content?: unknown }>)
      .filter((o) => o?.type === "message" && Array.isArray(o.content))
      .flatMap((o) => (o.content as Array<{ type?: string; text?: string }>).filter((c) => c?.type === "output_text" && typeof c.text === "string").map((c) => c.text!))
      .join("\n");
  }
  return "";
}
