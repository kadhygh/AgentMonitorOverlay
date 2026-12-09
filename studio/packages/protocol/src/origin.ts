import { splitRoleUpdate } from "./api.js";
import type { MessageOrigin, MessageOriginKind, MessageSender } from "./entities.js";
import { LOCAL_VIA_LABEL } from "./localmail.js";
import { withoutFrames } from "./outside.js";

// 交流框架 (2026-11-15, plans/collab-framework.md): a message an agent or Studio put into a session is told apart from
// the person's. New rows carry `origin`; rows from before (and the first message of a session another one opened,
// which goes in through the runtime as the person's do) only have the 【…】 line written for the model — read here, so
// conversations that were already under way look right too. The line's wording lives where it is written
// (sessions/service.ts, teamrelay/service.ts, relays/service.ts, collab/service.ts); origin.test.ts holds them together.

const SESSION = "「(.*?)」（([^（）\\s]+)）";
const HEADS: { kind: MessageOriginKind; re: RegExp; state?: MessageOrigin["state"]; from?: string }[] = [
  { kind: "team", re: /^【中转回复】\n/, from: "中转" },
  { kind: "report", re: new RegExp(`^【你开的会话${SESSION}这一轮做完了(?:，它已经用留言把结果发给你)?】\\n?`), state: "done" },
  { kind: "report", re: new RegExp(`^【你开的会话${SESSION}被人停下了，还没有结论】`), state: "stopped" },
  { kind: "report", re: new RegExp(`^【你开的会话${SESSION}出错停下了】\\n?`), state: "failed" },
  { kind: "send", re: new RegExp(`^【开启你的会话${SESSION}发来】\\n`) },
  { kind: "relay", re: /^【主控「(.*?)」传话】\n/ },
  { kind: "start", re: /^【由本任务的会话「(.*?)」开启】\n/ },
  { kind: "start", re: /^【本任务的会话「(.*?)」应人的要求开启：人会在这里和你一起推进】\n/ },
  { kind: "mail", re: /^\[AMO 留言\] 来自(.+?)：\n\n/ },
  // 协作 (2026-11-23, teamrelay/cowork.ts): 【协作「标题」· 程序老李 在群聊里 @ 了你】. The row's origin names the person.
  { kind: "cowork", re: /^【协作「(.*?)」·[^】\n]*】\n/ },
];

/**
 * Who a user row is from when it is not the person, and its text without the line that says so (`body`; the whole text
 * when the row has `origin` but no such line, as 值守's), and without the frames around others' words (outside.ts).
 * null: the person's own message.
 */
export function messageOrigin(item: { text: string; origin?: MessageOrigin }): { origin: MessageOrigin; body: string } | null {
  for (const h of HEADS) {
    const m = h.re.exec(item.text);
    if (!m) continue;
    const read: MessageOrigin = { kind: h.kind, from: h.from ?? (m[1] || "未命名会话"), ...(h.kind !== "relay" && h.kind !== "start" && h.kind !== "mail" && h.kind !== "cowork" && m[2] ? { sessionId: m[2] } : {}), ...(h.state ? { state: h.state } : {}) };
    // A stored origin wins (it has what the line does not: the people who answered, the 中转 sessions); the line only
    // gives the body.
    return { origin: item.origin ?? read, body: withoutFrames(item.text.slice(m[0].length)) };
  }
  return item.origin ? { origin: item.origin, body: withoutFrames(item.text) } : null;
}

/** How what was put in as a plain message begins, on rows from before `by`: drawn as the person's, so not in HEADS. */
const PUT_IN = [
  /^【[^】\n]*(传话|把你设为)/,
  /^【[^\n]*」传话：要回复它/,
  /^【来自工作台页面】/,
  /^【工作台搬家】/,
  /^【由[^\n]*」开启】/,
  /^【[^\n]*」应人的要求开启：/,
  /^【就这条展开聊】/,
  /^额度已恢复（AMO Studio 自动发送）/,
  /^<<autonomous-loop/,
];

/**
 * Whether a message is the person's own word (R4-27): the one place that decides it. `unsure`: a row from before `by` that
 * nothing tells apart. Where it only informs (what the person told a 队员) that counts as theirs; where it stands for
 * their consent (a 协作's 闸门) only `person` does, and they are asked again.
 */
export function whoSaid(item: { text: string; origin?: MessageOrigin; by?: MessageSender }): "person" | "other" | "unsure" {
  if (item.origin) return "other";
  if (item.by) return item.by.kind === "person" ? "person" : "other";
  const { text } = splitRoleUpdate(item.text);
  return messageOrigin({ text }) || PUT_IN.some((re) => re.test(text)) ? "other" : "unsure";
}

/** The head of such a row, as the conversation and the 事项 list word it. */
export function originLabel(origin: MessageOrigin): string {
  switch (origin.kind) {
    case "start":
      return `会话「${origin.from}」开启了这个会话`;
    case "report":
      return origin.state === "stopped" ? `子会话「${origin.from}」被人停下了` : origin.state === "failed" ? `子会话「${origin.from}」出错停下了` : `子会话「${origin.from}」回报`;
    case "send":
      return `会话「${origin.from}」发来`;
    case "team":
      return origin.from === "中转" ? "中转回复" : `${origin.from} 回复（中转）`;
    case "relay":
      return `主控「${origin.from}」传话`;
    case "mail":
      return `留言 · 来自${origin.from}`;
    case "duty":
      return `值守「${origin.from}」`;
    case "cowork":
      return origin.cowork ? `${origin.from} ${origin.cowork.where}（协作「${origin.cowork.title}」）` : `协作「${origin.from}」`;
  }
}

/**
 * What kind of message a row of a 事项 is, with its #number (R5-8): 「留言 #4」「结果 #5」「出错停下了 #6」 — said after the
 * name of the session it came from, which originLabel puts in its words. Rows from before `via` by their kind.
 */
export function originWord(origin: MessageOrigin): string {
  const stopped = origin.state === "failed" ? "出错停下了" : origin.state === "stopped" ? "被人停下了" : null;
  if (!origin.via) {
    const kind: Partial<Record<MessageOrigin["kind"], string>> = { report: "回报", send: "发来", mail: "留言", relay: "传话", start: "开启了这个会话" };
    return stopped ?? kind[origin.kind] ?? originLabel(origin);
  }
  const word = stopped ?? LOCAL_VIA_LABEL[origin.via];
  return origin.seq ? `${word} #${origin.seq}` : word;
}

/**
 * What the person reads of a 事项's message (R5-8): without the 【…】 line over it and the how-to-answer line under it,
 * both written for the model (matters.ts modelText) and said by the row's head instead. Only on rows that say they are
 * one (`seq`); the model's text itself is unchanged.
 */
export function originBody(origin: MessageOrigin, body: string): string {
  if (!origin.seq) return body;
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  if (/^【[^】]*】/.test(lines[0] ?? "")) lines.shift();
  const text = lines.join("\n").trim();
  return origin.sessionId ? text.replace(/\n\n（[^\n]*）$/, "").trim() : text;
}
