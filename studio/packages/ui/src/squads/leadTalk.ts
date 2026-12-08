import { messageOrigin, splitRoleUpdate, type MessageOrigin, type Session, type SessionItem, type SquadView } from "@amo-studio/protocol";
import type { AgentItem, TurnItem } from "../chat/turns.js";
import { personName } from "./model.js";

// 领队对话分流 (R4-14 第 2 步, 2026-12-08, plans/lead-talk.md; the user: 聊天里只留我和领队的对话): which turns of a 领队's
// conversation are with the person (the chat) and which its 队员's messages set off (小队动态). Only what is drawn: the rows,
// their order and what the model reads stay. By the turn that read a message, not by its place: what a 队员 sends while the
// 领队 works is stored in the middle of that turn and read by the next one. Whatever cannot be told is in the chat.

type UserItem = Extract<SessionItem, { type: "user" }>;

export interface TalkMessage {
  item: UserItem;
  origin: MessageOrigin;
  body: string;
  /** Read by the 领队, or written where it has not read it yet. */
  at: string;
  read: boolean;
}

/** One time the 领队 dealt with its 队员: what they sent, what it wrote. */
export interface TalkRound {
  key: string;
  /** null: not read yet. */
  turn: TurnItem | null;
  messages: TalkMessage[];
  /** Whose matter it is: who wrote; of a turn without a message (a command ended) those of the one before. */
  people: string[];
  replies: AgentItem[];
  /** In the chat as well: the person wrote in the same turn, or it has to be seen (an error, a question, an approval that waits). */
  inChat: boolean;
}

export interface LeadTalk {
  /** The rows the chat shows. */
  chat: SessionItem[];
  /** A message of the person's → how many of its 队员's were read with it. */
  also: ReadonlyMap<string, number>;
  /** Rows not in the chat: going to one of them shows everything. */
  hidden: ReadonlySet<string>;
  rounds: TalkRound[];
}

/** Whether a message came from one of the 小队's (or another session the 领队 opened): not the person, not the 调度, not 中转. */
export function fromMember(squad: SquadView, sessions: readonly Pick<Session, "id" | "startedBy">[]): (o: MessageOrigin) => boolean {
  const lead = squad.lead.sessionId;
  const ids = new Set([...squad.sessions.filter((p) => p.role !== "lead").map((p) => p.sessionId), ...sessions.filter((s) => s.startedBy === lead).map((s) => s.id)]);
  ids.delete(lead);
  return (o) => o.kind === "report" || ((o.kind === "mail" || o.kind === "send") && !!o.sessionId && ids.has(o.sessionId));
}

export function splitLeadTalk(items: readonly SessionItem[], isMember: (o: MessageOrigin) => boolean, sessionInTurn: boolean): LeadTalk {
  const turns: TurnItem[] = [];
  const byTurnId = new Map<string, number>();
  /** Per row: the turn it is of, by its own word or the last one begun before it (-1: none). */
  const turnAt: number[] = [];
  /** Per row: the last turn begun before it. */
  const before: number[] = [];
  /** Per turn: when its last row was made. */
  const lastRow: number[] = [];
  for (const i of items) {
    if (i.type === "turn") {
      byTurnId.set(i.turnId, turns.length);
      turns.push(i);
    }
    const tid = i.raw?.turnId;
    before.push(turns.length - 1);
    const own = tid !== undefined ? byTurnId.get(tid) : undefined;
    turnAt.push(own ?? turns.length - 1);
    const of = i.type === "turn" ? turns.length - 1 : own;
    if (of !== undefined) lastRow[of] = Math.max(lastRow[of] ?? 0, Date.parse(i.createdAt));
  }
  /** One that never got its end (the Host went away) was over with its last row. */
  const endOf = (t: number) => (turns[t]!.endedAt ? Date.parse(turns[t]!.endedAt!) : turns[t]!.state === "running" && t === turns.length - 1 ? Infinity : lastRow[t]!);
  // Codex's end is cut to the second, so it can lie before all the turn did: what is made of a message comes after it is read.
  const overBy = (t: number, at: number) => endOf(t) < at && (endOf(t) % 1000 !== 0 || lastRow[t]! < at);

  const n = turns.length;
  const persons: UserItem[][] = turns.map(() => []);
  const members: TalkMessage[][] = turns.map(() => []);
  /** From which row of the turn on the person is in it: they wrote while it ran. */
  const cut: number[] = turns.map(() => Infinity);
  const spoke: Array<UserItem | undefined> = turns.map(() => undefined);
  const unread: TalkMessage[] = [];
  const memberRow = new Map<string, { m: TalkMessage; turn: number | undefined }>();
  /** The turns something was done in by the row looked at. */
  const begun = new Set<number>();
  items.forEach((i, at) => {
    if (i.type !== "user") {
      if (i.type !== "turn") begun.add(turnAt[at]!);
      return;
    }
    const { text } = splitRoleUpdate(i.text);
    const from = messageOrigin({ text, ...(i.origin ? { origin: i.origin } : {}) });
    const member = from && isMember(from.origin) ? from : null;
    const k = before[at]!;
    // The turn it was stored in: the one it opens, or the one that ran while it waited.
    const stored = i.raw?.turnId !== undefined ? byTurnId.get(i.raw.turnId) : undefined;
    let turn: number | undefined;
    let maybeNext = false;
    if (!i.delivery) {
      if (i.readAt) {
        const t = Date.parse(i.readAt);
        for (turn = Math.max(k, 0); turn < n && overBy(turn, t); ) turn++;
      } else if (stored !== undefined && (!member || (!begun.has(stored) && !persons[stored]!.length && !members[stored]!.length))) {
        turn = stored;
        maybeNext = true;
      } else if (!member && k >= 0 && endOf(k) > Date.parse(i.createdAt)) {
        // From before `readAt`: read by that turn or by the next, nobody knows.
        turn = k;
        maybeNext = true;
      } else turn = k + 1;
      if (turn >= n) turn = undefined;
    }
    if (member) {
      const m: TalkMessage = { item: i, origin: member.origin, body: member.body, at: i.readAt ?? i.createdAt, read: turn !== undefined };
      memberRow.set(i.id, { m, turn });
      if (turn !== undefined) members[turn]!.push(m);
      else if (i.delivery !== "withdrawn") unread.push(m);
      return;
    }
    if (turn === undefined) return;
    // Codex stores the message that opens a turn right behind the turn's own row: nothing of it was done before that.
    const opens = turn > k || !begun.has(turn);
    if (opens) persons[turn]!.push(i);
    else {
      cut[turn] = Math.min(cut[turn]!, i.seq);
      spoke[turn] = i;
      if (maybeNext && turn + 1 < n) persons[turn + 1]!.push(i);
    }
  });

  // What has to be seen wherever it happens: an error, a question to the person, an approval that waits.
  const seen = turns.map((t) => t.state === "failed" || t.state === "interrupted");
  items.forEach((i, at) => {
    const t = turnAt[at]!;
    if (t >= 0 && (i.type === "error" || i.type === "question" || (i.type === "approval" && i.state === "pending"))) seen[t] = true;
  });

  const feed: boolean[] = [];
  let talkedWith: string[] = [];
  let endsInFeed = false;
  const rounds: TalkRound[] = [];
  turns.forEach((turn, t) => {
    const who = [...new Set(members[t]!.map((m) => m.origin.sessionId ?? m.origin.from))];
    // Nothing new was said to it (a command ended, its own wake): goes with the turn before.
    const natural = persons[t]!.length ? false : members[t]!.length ? true : endsInFeed;
    feed.push(natural && !seen[t]);
    if (who.length) talkedWith = who;
    if (who.length || natural) rounds.push({ key: turn.id, turn, messages: members[t]!, people: talkedWith, replies: [], inChat: !feed[t] || cut[t] !== Infinity });
    endsInFeed = natural && cut[t] === Infinity;
  });
  const roundOf = new Map(rounds.map((r) => [r.turn!, r]));

  const chat: SessionItem[] = [];
  const hidden = new Set<string>();
  const also = new Map<string, number>();
  items.forEach((i, at) => {
    const t = turnAt[at]!;
    if (i.type === "agent" && t >= 0 && (i.markdown.trim() || i.streaming)) roundOf.get(turns[t]!)?.replies.push(i);
    const row = memberRow.get(i.id);
    let show: boolean;
    if (row) {
      const r = row.turn;
      const mine = r !== undefined ? (persons[r]!.at(-1) ?? spoke[r]) : undefined;
      if (mine) also.set(mine.id, (also.get(mine.id) ?? 0) + 1);
      // Not sent, or held while nothing runs: it waits for the person. What set off a turn that has to be seen goes with it.
      show = i.type === "user" && (i.delivery === "unsent" || (i.delivery === "held" && !sessionInTurn) || (r !== undefined && !mine && !feed[r]));
    } else show = i.type === "user" || i.type === "turn" || i.type === "notice" || i.type === "background" || i.type === "suggestion" || t < 0 || !feed[t] || i.seq > cut[t]!;
    if (show) chat.push(i);
    else hidden.add(i.id);
  });
  for (const m of unread) rounds.push({ key: m.item.id, turn: null, messages: [m], people: [m.origin.sessionId ?? m.origin.from], replies: [], inChat: false });
  return { chat, also, hidden, rounds };
}

// ---- 小队动态 -----------------------------------------------------------------------------------------------------

export interface TalkEvent {
  id: string;
  at: string;
  /** given: what the 领队 told it, from that session's own rows; wrote: what it sent; reply: the 领队's words about it. */
  kind: "given" | "wrote" | "reply";
  text: string;
  origin?: MessageOrigin;
  read?: boolean;
  /** A row of the 领队's conversation to go to in 全部按时间看. */
  itemId?: string;
}

/** One 事项 of one 队员. */
export interface TalkRow {
  key: string;
  sessionId: string | null;
  name: string;
  at: string;
  /** The 领队 is on it now. */
  running: boolean;
  events: TalkEvent[];
}

/** The 事项 a 队员 was on at a time; null: none named by then. */
function itemAt(squad: SquadView, sessionId: string, at: string): { since: string; item: string } | null {
  const items = squad.sessions.find((p) => p.sessionId === sessionId)?.items ?? [];
  return items.findLast((i) => i.since <= at) ?? null;
}

export const rowKey = (squad: SquadView, sessionId: string, at: string): string => `${sessionId}|${itemAt(squad, sessionId, at)?.since ?? ""}`;

/** 小队动态's rows, the latest first. */
export function talkRows(talk: Pick<LeadTalk, "rounds">, squad: SquadView, sessions: readonly Pick<Session, "id" | "title">[]): TalkRow[] {
  const rows = new Map<string, TalkRow>();
  const lastRow = new Map<string, string>();
  const rowFor = (who: string, at: string, name: string): TalkRow => {
    const key = rowKey(squad, who, at);
    lastRow.set(who, key);
    let row = rows.get(key);
    if (!row) {
      const p = squad.sessions.find((x) => x.sessionId === who);
      const s = p ?? sessions.find((x) => x.id === who);
      row = { key, sessionId: s ? who : null, name: itemAt(squad, who, at)?.item ?? (p ? personName(p).main : s?.title || name || "会话"), at, running: false, events: [] };
      rows.set(key, row);
    }
    return row;
  };
  for (const r of talk.rounds) {
    const mine = new Map<string, TalkRow>();
    for (const m of r.messages) {
      const who = m.origin.sessionId ?? m.origin.from;
      // The 事项 it was on as it wrote, not as the 领队 read it.
      const row = rowFor(who, m.item.createdAt, m.origin.from);
      mine.set(who, row);
      row.events.push({ id: m.item.id, at: m.item.createdAt, kind: "wrote", text: m.body, origin: m.origin, read: m.read, itemId: m.item.id });
      if (m.item.createdAt > row.at) row.at = m.item.createdAt;
    }
    for (const who of r.people) {
      const row = mine.get(who) ?? rows.get(lastRow.get(who) ?? "");
      if (!row) continue;
      if (r.turn?.state === "running") row.running = true;
      const text = r.replies.map((a) => a.markdown.trim()).filter(Boolean).join("\n\n");
      if (!text) continue;
      const at = r.replies.at(-1)!.createdAt;
      row.events.push({ id: `${r.key}:${who}`, at, kind: "reply", text, itemId: r.replies.at(-1)!.id });
      if (at > row.at) row.at = at;
    }
  }
  return [...rows.values()].sort((a, b) => b.at.localeCompare(a.at));
}
