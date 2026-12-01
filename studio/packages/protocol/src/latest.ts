import type { Session, SessionItem } from "./entities.js";

// 任务列表 · 会话在前 (2026-12-01, plans/done/task-list-sessions.md): what a session's row says after its title — what it waits
// for, what it is doing, or how its last reply begins. Worked out by the Host from the session's last items
// (POST /api/sessions/latest), not kept on the session: streaming would send it with every delta.

export interface SessionLatest {
  /**
   * approve / ask: waits for the person (its approval's summary, its question); running: what it does now; reply: the
   * AI's last reply; user: the person's last message with no reply yet; error: the last error; none: nothing yet.
   */
  kind: "approve" | "ask" | "running" | "reply" | "user" | "error" | "none";
  text: string;
}

/** How many of a session's last items are read for it. */
export const LATEST_ITEMS = 40;
const MAX = 200;

/** The first line with words of some Markdown, its marks taken off, at most MAX characters. */
export function firstLine(markdown: string): string {
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw
      .replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, "")
      .replace(/(\*\*|__|`)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .trim();
    if (line && !/^(```|---+|\|[-:| ]+\|)$/.test(line)) return Array.from(line).length > MAX ? `${Array.from(line).slice(0, MAX).join("")}…` : line;
  }
  return "";
}

/** The row's words for a session from its last items (oldest first). */
export function sessionLatest(session: Pick<Session, "status">, items: readonly SessionItem[]): SessionLatest {
  const last = [...items].reverse();
  const approval = last.find((i) => i.type === "approval" && i.state === "pending");
  if (approval?.type === "approval") return { kind: "approve", text: firstLine(approval.summary) || "要你批准一个操作" };
  const question = last.find((i) => i.type === "question" && i.state === "pending");
  if (question?.type === "question") {
    const text = question.plan ? "要你看一个计划" : firstLine(question.questions?.[0]?.question ?? question.message ?? "");
    return { kind: "ask", text: text || "有问题要你回答" };
  }
  if (session.status === "running") {
    for (const i of last) {
      if (i.type === "tool" && i.status === "running") return { kind: "running", text: firstLine(i.summary) || i.name };
      if (i.type === "agent" && i.markdown.trim()) return { kind: "running", text: firstLine(i.markdown) };
      if (i.type === "reasoning") return { kind: "running", text: "在想…" };
      if (i.type === "compaction" && i.state === "running") return { kind: "running", text: "在压缩上下文" };
      if (i.type === "user") break;
    }
    return { kind: "running", text: "在跑" };
  }
  for (const i of last) {
    if (i.type === "agent" && !i.streaming && i.markdown.trim()) return { kind: "reply", text: firstLine(i.markdown) };
    if (i.type === "error") return { kind: "error", text: firstLine(i.message) };
    if (i.type === "user" && i.text.trim()) return { kind: "user", text: firstLine(i.text) };
  }
  return { kind: "none", text: "" };
}
