import { itemKey, originBody, type DecisionRequest, type LeadTalk, type MessageOrigin, type Session, type SessionItem, type SquadTold, type SquadView } from "@amo-studio/protocol";
import { personName } from "./model.js";

// What a 领队's conversation shows besides its own rows (R4-14, plans/done/lead-talk.md). Which turn is whose: protocol/src/lead-talk.ts.

// ---- 小队动态 -----------------------------------------------------------------------------------------------------

export interface TalkEvent {
  id: string;
  at: string;
  /**
   * given: what the 领队 told it, from that session's own rows; wrote: what it sent; reply: the 领队's words about it; told:
   * what it told the person (desk_tell); answered: the person answered (or declined) a card it put to them itself (R5-8).
   */
  kind: "given" | "wrote" | "reply" | "told" | "answered";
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

/** The row of a 事项 only the 领队 spoke of. */
export const toldRow = (key: string): string => `told|${key}`;

/** 小队动态's rows, the latest first. */
export function talkRows(talk: Pick<LeadTalk, "rounds">, squad: SquadView, sessions: readonly Pick<Session, "id" | "title">[], told: readonly SquadTold[] = []): TalkRow[] {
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
      row.events.push({ id: m.item.id, at: m.item.createdAt, kind: "wrote", text: originBody(m.origin, m.body), origin: m.origin, read: m.read, itemId: m.item.id });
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
  for (const t of told) {
    const events = [...t.before, t].map((x): TalkEvent => ({ id: `told:${t.key}:${x.at}`, at: x.at, kind: "told", text: x.text }));
    const row = [...rows.values()].filter((r) => itemKey(r.name) === t.key).sort((a, b) => b.at.localeCompare(a.at))[0];
    if (row) row.events = [...row.events, ...events].sort((a, b) => a.at.localeCompare(b.at));
    else rows.set(toldRow(t.key), { key: toldRow(t.key), sessionId: null, name: t.item, at: t.at, running: false, events });
  }
  return [...rows.values()].sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * The cards a 队员 put to the person itself, answered or declined (R5-8): the answer went to it and the 领队 heard nothing,
 * so this is where the 领队's conversation shows them — in that 事项's row, as it was when asked.
 */
export function answeredEvents(cards: readonly DecisionRequest[], squad: SquadView, row: Pick<TalkRow, "key" | "sessionId">): TalkEvent[] {
  return cards
    .filter((d) => d.sessionId === row.sessionId && !d.notice && (d.state === "answered" || d.state === "declined") && d.answeredAt && rowKey(squad, d.sessionId, d.createdAt) === row.key)
    .map((d) => {
      const asked = d.questions?.length ? d.questions.map((q) => q.text.split("\n")[0]).join("\n") : d.question;
      const said = d.state === "declined" ? `没答${d.declineReason ? `：${d.declineReason}` : ""}` : (d.answer ?? "");
      return { id: `answered:${d.id}`, at: d.answeredAt!, kind: "answered", text: `> ${asked.split("\n").join("\n> ")}\n\n${said}` };
    });
}

// ---- 领队告诉你 ----------------------------------------------------------------------------------------------------

export const toldId = (t: SquadTold): string => `told:${t.key}`;
const toldItems = new Map<string, SessionItem>();

/**
 * The conversation with its 领队告诉你 cards, each behind the turn that ran where it was placed: rows of the window only
 * (notices the Transcript draws as cards), the same object while a card stays the same.
 */
export function withTold(items: readonly SessionItem[], told: readonly SquadTold[]): readonly SessionItem[] {
  if (!told.length || !items.length) return items;
  const after = new Map<number, SessionItem[]>();
  for (const t of [...told].sort((a, b) => a.placedAt.localeCompare(b.placedAt))) {
    let at = items.findLastIndex((i) => i.createdAt <= t.placedAt);
    const turn = items.slice(0, at + 1).findLast((i) => i.type === "turn");
    if (turn?.type === "turn") for (let n = at + 1; n < items.length && items[n]!.type !== "turn" && items[n]!.raw?.turnId === turn.turnId; n++) at = n;
    const id = `${items[0]!.sessionId}|${t.key}|${t.at}|${at}`;
    let row = toldItems.get(id);
    if (!row) {
      row = { id: toldId(t), sessionId: items[0]!.sessionId, seq: (items[at]?.seq ?? 0) + 0.5, createdAt: t.at, type: "notice", level: "info", message: t.text } as SessionItem;
      if (toldItems.size > 500) toldItems.clear();
      toldItems.set(id, row);
    }
    after.set(at, [...(after.get(at) ?? []), row]);
  }
  const out: SessionItem[] = [...(after.get(-1) ?? [])];
  items.forEach((i, n) => {
    out.push(i);
    const cards = after.get(n);
    if (cards) out.push(...cards);
  });
  return out;
}
