import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fromMember, itemKey, messageOrigin, splitLeadTalk, type Id, type LeadChat, type SquadRecap, type SquadRecapLine, type SquadTold, type SquadToldWho, type SquadView } from "@amo-studio/protocol";
import { itemsOf, personTyped, type SquadMemberRecord } from "../../core/squads.js";
import { HostError } from "../../core/shared.js";
import type { Store } from "../../store/store.js";

// What a 领队 and its 小队 have for the person besides the conversation (R4-14 第 3 步, 2026-12-08, plans/done/lead-talk.md):
// 领队告诉你, the last it said in the chat, and 小结. No model.

const TOLD_KEY = "desk-told:";
const CHAT_KEY = "desk-lead-chat:";
const TOLD_KEPT = 50;
const BEFORE_KEPT = 5;
const TOLD_MAX = 2000;
const LINE_MAX = 120;
const CHAT_MAX = 300;
/** How many turns back the last one is told apart with: one without a message goes by those before it. */
const TURNS_BACK = 8;
const RECAP_ROWS = 30;

function readJson<T>(store: Store, key: string): T | undefined {
  try {
    const raw = store.getKv(key)?.value;
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

export const readTold = (store: Store, leadId: Id): SquadTold[] => readJson<SquadTold[]>(store, TOLD_KEY + leadId) ?? [];
export const readLeadChat = (store: Store, leadId: Id): LeadChat | undefined => readJson<LeadChat>(store, CHAT_KEY + leadId);

/**
 * The 队员 of this 小队 whose 事项 so far had this card's number (R5-20; `key`: itemKey — the whole name without a number),
 * by id: a 队员 renamed is still found, one archived too.
 */
export function membersOn(members: Record<Id, SquadMemberRecord>, squadId: Id, key: string): Id[] {
  return Object.entries(members).flatMap(([id, m]) => (m.squad === squadId && itemsOf(m).some((x) => itemKey(x.item) === key) ? [id] : []));
}

/** The cards as the views show them (R5-20): each with its 队员 as they are now; one from before names them by its number now. */
export function toldWho(store: Store, told: readonly SquadTold[], members: Record<Id, SquadMemberRecord>, squadId: Id): SquadTold[] {
  return told.map((t) => {
    const who = (t.sessions ?? membersOn(members, squadId, t.key)).flatMap((id): SquadToldWho[] => {
      const s = store.getSession(id);
      return s ? [{ sessionId: s.id, title: s.title, archived: !!s.archivedAt, workspaceId: s.workspaceId }] : [];
    });
    return who.length ? { ...t, who } : t;
  });
}

/** desk_tell's sessions (R5-20): absent, or ids. */
function sessionsOf(v: unknown): Id[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !x)) throw new HostError("bad_request", "sessions 写队员会话的 id 数组，或者不填（按 item 的编号找）");
  return [...new Set(v as Id[])];
}

/**
 * desk_tell: the card of this 事项, new or changed. Its 队员 (R5-20): `sessions` when the 领队 named them, else `found`
 * (membersOn) — kept with the card.
 */
export function tell(store: Store, leadId: Id, input: { item?: unknown; text?: unknown; sessions?: unknown }, now = new Date().toISOString(), found: (key: string) => Id[] = () => []): { told: SquadTold; first: boolean } {
  const item = typeof input.item === "string" ? input.item.trim().slice(0, 80) : "";
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (!item || !text) throw new HostError("bad_request", "item（哪件事）和 text 都要写");
  if (text.length > TOLD_MAX) throw new HostError("bad_request", `太长了（${text.length} 字，最多 ${TOLD_MAX}）：只写人必须知道的`);
  const named = sessionsOf(input.sessions);
  const all = readTold(store, leadId);
  const old = all.find((t) => t.key === itemKey(item));
  const spoke = !!old && store.findItems(leadId, "user", {}, { newest: true, limit: 50 }).some((u) => u.createdAt > old.placedAt && personTyped(u) !== null);
  // None found yet (told before it was given to anyone): found when shown, as a card from before.
  const sessions = named ?? found(itemKey(item));
  const told: SquadTold = { key: itemKey(item), item, text, at: now, placedAt: old && !spoke ? old.placedAt : now, before: old ? [...old.before, { at: old.at, text: old.text }].slice(-BEFORE_KEPT) : [], ...(named || sessions.length ? { sessions } : {}) };
  store.setKv(TOLD_KEY + leadId, JSON.stringify([...all.filter((t) => t !== old), told].slice(-TOLD_KEPT)));
  return { told, first: !old };
}

/** A turn of the 领队 ended: kept when it is one the chat shows. Only its last turns are read. */
export function noteLeadChat(store: Store, squad: SquadView): void {
  const leadId = squad.lead.sessionId;
  const turns = store.findItems(leadId, "turn", {}, { newest: true, limit: TURNS_BACK });
  const last = turns[0];
  if (!last || last.type !== "turn") return;
  const from = turns.at(-1)!.seq;
  // What set off the first of them may stand right before it.
  const items = store.listItems(leadId, Math.max(0, from - 20));
  const { chat } = splitLeadTalk(items, fromMember(squad, store.listSessions({})), false);
  const shown = chat.findLast((i) => i.seq > last.seq && (i.type === "agent" || i.type === "error"));
  if (!shown && readLeadChat(store, leadId)) return;
  const text = shown?.type === "agent" ? shown.markdown.trim() : shown?.type === "error" ? shown.message : "";
  store.setKv(CHAT_KEY + leadId, JSON.stringify({ at: shown ? new Date().toISOString() : "", text: text.length > CHAT_MAX ? `${text.slice(0, CHAT_MAX)}…` : text } satisfies LeadChat));
}

/** The first line of what a 队员 sent, without the heads Studio and it put over it. */
const firstLine = (text: string): string => {
  const line = text.replace(/[#*`>]/g, "").split("\n").map((l) => l.trim()).find((l) => l && !/^【[^】]*】/.test(l)) ?? "";
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}…` : line;
};

/**
 * 小结 from the reports' days since then and the 领队's rows; also what the Host tells the 领队 when the person writes to it
 * (R5-27, digest.ts) — the same for both. Stuck (R5-27): a 队员 whose last word in that time was handoff_submit stuck, or a
 * turn that failed or hit a usage limit — gone again with a handoff, or a turn after the one it was stuck in.
 */
export function recapOf(store: Store, squad: SquadView, reports: string, since: string, until = "9999"): SquadRecap {
  const inside = (at: string) => at > since && at <= until;
  const done = new Map<string, SquadRecapLine>();
  const stuck = new Map<Id, SquadRecapLine & { turn: number | null }>();
  // A day's file is named by the local day: one day earlier is read too.
  const firstDay = new Date(Date.parse(since) - 86_400_000).toISOString().slice(0, 10);
  for (const name of existsSync(reports) ? readdirSync(reports).sort() : []) {
    if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) || name.slice(0, 10) < firstDay) continue;
    for (const raw of readFileSync(join(reports, name), "utf8").split("\n")) {
      if (!raw.includes('"type":"handoff"') && !raw.includes('"type":"stuck"') && !raw.includes('"type":"turn"')) continue;
      try {
        const l = JSON.parse(raw) as { type: string; at: string; text?: string; turn?: number; state?: string; error?: string; session?: { id: Id; title?: string; role?: string; item?: string } };
        if (!inside(l.at) || !l.session || l.session.role !== "队员") continue;
        const who = { sessionId: l.session.id, name: l.session.item || l.session.title?.split("\n")[0] || "队员", at: l.at };
        const was = stuck.get(l.session.id);
        if (l.type === "handoff") {
          const key = `${l.session.id}|${l.session.item ?? ""}`;
          done.delete(key);
          done.set(key, { ...who, text: firstLine(l.text ?? "") });
          stuck.delete(l.session.id);
        } else if (l.type === "stuck") {
          stuck.delete(l.session.id);
          stuck.set(l.session.id, { ...who, text: firstLine(l.text ?? ""), turn: null });
        } else if (l.state === "failed" || l.state === "limit") {
          stuck.delete(l.session.id);
          stuck.set(l.session.id, { ...who, text: l.state === "limit" ? "碰到额度上限" : firstLine(l.error ?? "") || "出错停下了", turn: l.turn ?? null });
        } else if (was && was.turn === null) was.turn = l.turn ?? null;
        else if (was && typeof l.turn === "number" && was.turn !== null && l.turn > was.turn) stuck.delete(l.session.id);
      } catch {
        // a line cut short: left out
      }
    }
  }
  const isMember = fromMember(squad, store.listSessions({}));
  const asked = new Map<string, SquadRecapLine>();
  for (const u of store.findItems(squad.lead.sessionId, "user", {}, { newest: true, limit: 200 }).reverse()) {
    if (u.type !== "user" || u.delivery === "withdrawn" || !inside(u.createdAt)) continue;
    const from = messageOrigin(u);
    if (!from?.origin.sessionId || from.origin.kind === "report" || !isMember(from.origin)) continue;
    const p = squad.sessions.find((x) => x.sessionId === from.origin.sessionId);
    asked.set(from.origin.sessionId, { sessionId: from.origin.sessionId, name: p?.item || p?.title.split("\n")[0] || from.origin.from, at: u.createdAt, text: firstLine(from.body) });
  }
  return { done: [...done.values()].slice(-RECAP_ROWS), asked: [...asked.values()].slice(-RECAP_ROWS), stuck: [...stuck.values()].slice(-RECAP_ROWS).map(({ turn: _, ...l }) => l) };
}
