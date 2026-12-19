import type { Id, Session } from "./entities.js";

/**
 * 关注 (R6-37, 2026-12-19, plans/attention.md; the user: 追踪、我也关心以及不打扰应该一起整理一下，做一个功能): how much a task
 * (or a session without a task: a 小队's) is brought before the person on this computer. One level each, kept in the
 * Host's settings, one copy per computer:
 * - `track` 追踪: on top in Focus and first in the left column's 在动; reminds here even while a device it is granted to holds it;
 * - absent 正常: as before; a task granted to a device online now reminds there only (remoteHeldTasks);
 * - `also` 正常 + 我也关心: a granted task reminds here too (and what agents open in the device's turns pops up here);
 * - `quiet` 不打扰: not in 最近 (等你, 在动), Focus or 需要你, no 查看包 / Review popping up; still on its row under its project.
 */
export type AttentionLevel = "track" | "also" | "quiet";
export const ATTENTION_LEVELS: readonly AttentionLevel[] = ["track", "also", "quiet"];
export type AttentionMap = Readonly<Record<Id, AttentionLevel>>;
/** At most this many entries are kept (archived ones are dropped on the next write). */
export const MAX_ATTENTION = 500;

type Keyed = Pick<Session, "id" | "taskId"> & Partial<Pick<Session, "kind" | "parentId">>;

/**
 * What a session's level is kept under: its task; without one (a 小队's session) itself — a subagent it opened goes by
 * that session, so 不打扰 on a 队员 covers what it runs.
 */
export function attentionKey(s: Keyed, byId?: ReadonlyMap<Id, Keyed>): Id {
  let at = s;
  for (let i = 0; !at.taskId && at.kind === "sub" && at.parentId && byId && i < 20; i++) at = byId.get(at.parentId) ?? at;
  return at.taskId ?? at.id;
}

export interface AttentionView {
  level(s: Keyed): AttentionLevel | null;
  /** 不打扰. */
  quiet(s: Keyed): boolean;
  /** 追踪. */
  tracked(s: Keyed): boolean;
  /** Whether it is brought before the person here: not 不打扰, and a task a device holds only when 追踪 or 我也关心. */
  here(s: Keyed): boolean;
  /** Kept out here because a device it is granted to holds it (not 不打扰). */
  handedOff(s: Keyed): boolean;
}

/** The levels as the lists read them; `held`: the tasks a paired device holds now (protocol remoteHeldTasks). */
export function attentionView(map: AttentionMap | null | undefined, held: ReadonlySet<Id> = new Set(), sessions: readonly Keyed[] = []): AttentionView {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const level = (s: Keyed) => map?.[attentionKey(s, byId)] ?? null;
  const handedOff = (s: Keyed) => {
    const l = level(s);
    return !!s.taskId && held.has(s.taskId) && l !== "track" && l !== "also" && l !== "quiet";
  };
  return {
    level,
    quiet: (s) => level(s) === "quiet",
    tracked: (s) => level(s) === "track",
    here: (s) => level(s) !== "quiet" && !handedOff(s),
    handedOff,
  };
}

/** A level as the person reads it. */
export const ATTENTION_WORD: Record<AttentionLevel | "normal", string> = { track: "追踪", also: "正常", quiet: "不打扰", normal: "正常" };
