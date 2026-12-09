import type { Id, Session, SessionStatus, Timestamp } from "./entities.js";

// 归档做完的子会话 (R5-4, 2026-12-09, plans/done/archive-subsessions.md; the user: 「只有一个session但是有大量的子session，有很多
// 几天前的 已经不用了，帮我archive掉」): what hangs under a session that is still in use — subagents, 委派会话, 分支 — archived
// many at a time. The Host says what there is (features/retention/under.ts); which of it goes is worked out here, the
// same for the window and for the tools.

/** Why a session is left alone, as the window and the tools say it. */
export const UNDER_HOLDS = {
  running: "在跑",
  waiting: "在等你",
  wake: "等着自己继续",
  background: "有命令在后台跑",
  terminal: "在终端里",
  unsent: "有没发出去的消息",
  duty: "设了值守",
  cowork: "在协作里",
  lead: "小队的领队",
  caller: "正在归档的会话或它的上级",
  scope: "不归这个会话管",
  below: "下面有会话不能动",
} as const;
export type UnderHold = keyof typeof UNDER_HOLDS;

export interface UnderEntry {
  id: Id;
  /** The entry it hangs under; null: right under the session asked about. Comes before its own in the list. */
  parent: Id | null;
  title: string;
  kind: Session["kind"];
  status: SessionStatus;
  /** When it or anything under it last moved: the end of a turn. */
  at: Timestamp;
  hold: UnderHold | null;
  /** Not ticked by itself: the person's own 分支, a 队员 of a live 小队. */
  keep: "fork" | "member" | null;
}

/** 多久没动静 the window offers (null: any time) and what it starts on. */
export const UNDER_DAYS: ReadonlyArray<number | null> = [1, 3, 7, 14, null];
export const UNDER_DAYS_DEFAULT = 3;

/** Whether nothing moved in it, nor under it, for that long. */
export const underOld = (e: Pick<UnderEntry, "at">, days: number | null, now: number): boolean => days === null || Date.parse(e.at) <= now - days * 86_400_000;

/**
 * The entries that go: old enough, nothing holding them, ticked (`picks`, else by itself) — and all under them going
 * too, so nothing is left hanging under an archived session.
 */
export function underChosen(entries: readonly UnderEntry[], days: number | null, now: number, picks: ReadonlyMap<Id, boolean> = new Map()): Set<Id> {
  const out = new Set<Id>();
  const stays = new Set<Id>();
  for (const e of [...entries].reverse()) {
    if (underOld(e, days, now) && !e.hold && (picks.get(e.id) ?? !e.keep) && !stays.has(e.id)) out.add(e.id);
    else if (e.parent) stays.add(e.parent);
  }
  return out;
}

/** Whether anything not archived hangs under a session in the lists (a branch, a subagent, one it started). */
export const hasUnder = (id: Id, sessions: readonly Pick<Session, "parentId" | "startedBy" | "archivedAt">[]): boolean => sessions.some((s) => !s.archivedAt && (s.parentId ?? s.startedBy) === id);

export interface UnderArchived {
  /** What was archived: POST /api/sessions/restore brings exactly these back. */
  ids: Id[];
  /** Asked for and left alone: one of them moved meanwhile. */
  skipped: number;
}

/** What the tools answer: numbers only (two hundred names would fill the conversation). */
export interface UnderReport {
  archived: number;
  skipped: number;
  /** How many were skipped, by reason. */
  reasons: Record<string, number>;
}

export interface UnderRoutes {
  "GET /api/sessions/:id/under": { req: void; res: { entries: UnderEntry[] } };
  /** `days`: what the list was shown for, checked again. */
  "POST /api/sessions/:id/under/archive": { req: { ids: Id[]; days: number | null }; res: UnderArchived };
  /** 全部恢复 / 撤销: these sessions, and nothing else that hangs under them. */
  "POST /api/sessions/restore": { req: { ids: Id[] }; res: { restored: number } };
}
