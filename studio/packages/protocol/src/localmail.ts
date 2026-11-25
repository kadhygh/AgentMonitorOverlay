// 本机的事项和消息 (2026-11-25, plans/collab-framework.md「留言和主控的来往也在本轮改」, step 4 of 「本轮分六步」): what used
// to be 留言 (mailbox_send), 传话 (task_message), session_start's first message and report, and session_send are now
// messages in a 事项 of the Host's own table (scope "task", the same fields as the 中转's 协作: matters.ts). Each message
// is still a MailMessage (the `mail` table, so the 留言 from before are all there and old Studio pages keep reading it),
// with the fields below added; a 事项 is a Matter with scope "task".
//
// The user 11-24/25: 留言变成事项里的消息 (回话 replyTo 回到原来那条线, 同一件事串成一个对话视图); 排队的消息看得见、撤得回、
// 改得了; 送到时附「发出于 HH:MM，之后你又做了：…」; session_start reports by default, its results being messages of the
// 委派事项; the person's 留言页 becomes 「待我处理」. 11-25 later (plans/mail-release.md): every message goes into the
// recipient's conversation by itself, whatever the distance; only a session that says 先问 holds it for the person.

import type { Id, MailMessage, Session, Task, Timestamp } from "./entities.js";
import type { Matter, MatterStatus, Party, PendingItem, ReceiptState } from "./matters.js";

/**
 * How a local message came about: `mail` 留言 (mailbox_send, or the person's), `start` session_start's first message,
 * `report` its turn's result, `send` session_send, `relay` 传话 (task_message), `background` 背景更新 for a session opened
 * forPerson (goes in with the person's next message), `answer` the answer to a decision request, `note` Studio's own
 * line (「传话已送到…」).
 */
export type LocalMessageVia = "mail" | "start" | "report" | "send" | "relay" | "background" | "answer" | "note";

export const LOCAL_VIA_LABEL: Record<LocalMessageVia, string> = {
  mail: "留言",
  start: "派活",
  report: "结果",
  send: "续发",
  relay: "传话",
  background: "背景更新",
  answer: "回答",
  note: "通知",
};

/**
 * How a message to another session or task goes in (deliveryMode).
 * - `auto`: into its conversation once its turn is over (the session's inbox).
 * - `ask`: it waits in 「待我处理」 until the person sends it in (or drops it): the session says 先问, or there is none.
 * - `background` (a session opened forPerson, from the session that opened it): with the person's next message.
 */
export type DeliveryMode = "auto" | "ask" | "background";

/** What deliveryMode needs of where the message goes. */
export interface DistanceInput {
  /** The person sends: always at once. */
  fromPerson?: boolean;
  /**
   * The session it goes into: the one named, a task's latest main session, a topic's own latest session. null: there
   * is none (a task or topic without a session: nowhere to put it in).
   */
  toSession: Pick<Session, "askFirst"> | null;
}

/**
 * The rule (the user 11-25, plans/mail-release.md「放行只剩两种」): the person's go at once; a session that says 先问
 * (Session.askFirst) waits for the person; with no session to go into it waits too (the person sends it into a new one,
 * or drops it); everything else at once — the same task, the same topic, another topic, none. Distance no longer counts:
 * the 24 that waited on 11-25 were all mail from before, and the 12 since all went in by themselves.
 */
export function deliveryMode(i: DistanceInput): Exclude<DeliveryMode, "background"> {
  if (i.fromPerson) return "auto";
  if (!i.toSession) return "ask";
  return i.toSession.askFirst ? "ask" : "auto";
}

/**
 * The main session a message for a task (or for a topic's own sessions) goes into: the one last worked in, not archived,
 * not handed to a terminal. The Host (collab/matters.ts targetSession) and the pages that show a waiting message read
 * the same rule (2026-11-25).
 */
export function latestMain<S extends Pick<Session, "kind" | "archivedAt" | "writer" | "updatedAt">>(sessions: readonly S[]): S | undefined {
  return sessions.filter((s) => s.kind === "main" && !s.archivedAt && s.writer !== "archived" && s.writer !== "terminal-handoff").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

/** A session's party in the Host's 事项 (its id is its mark). */
export const sessionParty = (sessionId: Id): Party => `agent:${sessionId}`;
/** The person at this computer, in the Host's 事项 (matters.ts: `person:me` when there is no account to name). */
export const LOCAL_PERSON: Party = "person:me";

/**
 * 「事项 3」, 「3」, 3 or a 事项's id; 「#7」, 「7」 or 7 for a message. Returns the number, or the id as given; null when
 * there is nothing.
 */
export function matterRef(ref: unknown): { no: number } | { id: string } | null {
  if (typeof ref === "number" && Number.isInteger(ref) && ref > 0) return { no: ref };
  if (typeof ref !== "string") return null;
  const s = ref.trim();
  if (!s) return null;
  const m = /^(?:事项\s*)?(\d+)$/.exec(s);
  return m ? { no: Number(m[1]) } : { id: s };
}

export function messageRef(ref: unknown): number | null {
  if (typeof ref === "number" && Number.isInteger(ref) && ref > 0) return ref;
  if (typeof ref !== "string") return null;
  const m = /^#?\s*(\d+)$/.exec(ref.trim());
  return m ? Number(m[1]) : null;
}

/** The receipt state of a message for one recipient (the first receipt when no party is named); null without receipts. */
export function receiptOf(m: Pick<MailMessage, "receipts">, party?: Party): ReceiptState | null {
  const r = party ? m.receipts?.find((x) => x.party === party) : m.receipts?.[0];
  return r?.state ?? null;
}

/** Still in a queue (no recipient has it yet): 撤回 and 改写 are possible. */
export const isQueued = (m: Pick<MailMessage, "receipts" | "withdrawnAt" | "state">): boolean =>
  m.withdrawnAt === undefined && m.state !== "dismissed" && (m.receipts ?? []).length > 0 && (m.receipts ?? []).every((r) => r.state === "queued");

/** 「发出于 HH:MM，之后你又做了 N 轮，最后的回复开头：「…」」 (the user 11-24), from the receiving session's own record. */
export function sinceLine(sentAt: Timestamp, turns: number, lastReply: string | null, now = Date.now()): string | null {
  if (turns <= 0) return null;
  const at = new Date(sentAt);
  const hhmm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const day = new Date(now).toDateString() === at.toDateString() ? "" : `${at.getMonth() + 1}-${at.getDate()} `;
  const opening = lastReply ? lastReply.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  return `（这条发出于 ${day}${hhmm}，之后你又做了 ${turns} 轮${opening ? `，最后的回复开头：「${opening}${lastReply!.replace(/\s+/g, " ").trim().length > 80 ? "…" : ""}」` : ""}。它说的可能已经过时，按你现在的情况处理。）`;
}

/** One 事项 of the page, with its messages (oldest first). Old 留言 without a 事项 are grouped under `matter: null`. */
export interface LocalThread {
  matter: Matter | null;
  messages: MailMessage[];
}

/**
 * The person's 「待我处理」 page, the Host's own part (the 协作 part comes from the 中转): `asks` — messages waiting for the
 * person to send them in (先问, or an agent's message that did not go in by itself: `ask` absent), oldest first; `threads` — the 事项 with something still open (a message not 处理了 by
 * its recipient, or the 事项 waiting on the person), newest first; `pending` — the person's own 待我处理 items
 * (matters.ts), for the count and Focus.
 */
export interface LocalPendingView {
  asks: MailMessage[];
  threads: LocalThread[];
  pending: PendingItem[];
}

/** A short title for a 事项 made from its first message (its first line, at most 60 characters). */
export function titleFrom(text: string, fallback = "事项"): string {
  const line = text.split(/\r?\n/).map((l) => l.replace(/^[#>*\-\s【]+|】$/g, "").trim()).find(Boolean) ?? "";
  if (!line) return fallback;
  return line.length > 60 ? `${line.slice(0, 60)}…` : line;
}

/**
 * 任务主控 (2026-11-25, plans/collab-agent-spec.md §1): the session the person picked (Task.leadSessionId), else the first
 * main session the person opened in the task — one no other session started (`startedBy`), not archived. The Host
 * (core/role.ts) and the task page (its mark, 设为任务主控) read the same rule.
 */
export function taskLeadIn(task: Pick<Task, "id" | "leadSessionId"> | undefined, sessions: readonly Pick<Session, "id" | "taskId" | "kind" | "archivedAt" | "startedBy" | "createdAt">[]): Id | null {
  if (!task) return null;
  const live = sessions.filter((s) => s.taskId === task.id && s.kind === "main" && !s.archivedAt);
  if (task.leadSessionId && live.some((s) => s.id === task.leadSessionId)) return task.leadSessionId;
  const own = live.filter((s) => !s.startedBy).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return own[0]?.id ?? null;
}

/** The session's place for the 「之后你又做了」 line: it is one of the Host's (not a subagent, not archived). */
export const takesMessages = (s: Pick<Session, "kind" | "archivedAt">): boolean => s.kind !== "sub" && !s.archivedAt;

/** The routes (protocol/src/api.ts merges them). */
export interface LocalMailRoutes {
  /** The person's 待我处理 (the Host's part); `?taskId=` only what concerns that task. */
  "GET /api/local-pending": { req: void; res: LocalPendingView };
  /** A task's 事项, newest first; `?open=1` only those not closed. */
  "GET /api/matters": { req: void; res: Matter[] };
  /** One 事项 and all of its messages. */
  "GET /api/matters/:id": { req: void; res: LocalThread };
  /** The person changes a 事项: its status (关闭 marks all of its messages 处理了). */
  "PATCH /api/matters/:id": { req: { status?: MatterStatus; note?: string }; res: Matter };
  /** The person marks messages 看过 / 处理了 (by mail id). */
  "POST /api/mail/marks": { req: { ids: Id[]; mark: "seen" | "handled" }; res: MailMessage[] };
}
