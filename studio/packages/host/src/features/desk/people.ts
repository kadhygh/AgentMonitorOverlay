import { isCommon, type Id, type Session, type SquadSession, type SquadState, type SquadWait } from "@amo-studio/protocol";
import type { Store } from "../../store/store.js";
import { itemsOf, readMembers, SQUAD_HANDOFF_KEY, type SquadHandoff, type SquadMemberRecord, type SquadRecord } from "../../core/squads.js";
import { readTeamSends, waitsForPerson } from "../../core/waits.js";
import { openedForPersonBy } from "../sessions/service.js";

// The sessions of a 小队 as they stand (R3-25 第 2 批, 2026-12-07, plans/squad-view.md): who opened whom, the 事项 each is on,
// and a state finer than the session's own — for the 小队 panel, the state the windows get and _amo/squads.json.

/** What is read once for a whole pass over the 小队. */
export interface Pass {
  store: Store;
  members: Record<Id, SquadMemberRecord>;
  /** Sessions with a decision_request nobody answered (a 知会 waits for no answer). */
  asking: Set<Id>;
  /** What else of a session waits for the person, 中转 first. */
  waits: Map<Id, SquadWait[]>;
  /** Live sessions (subagents left out). */
  live: Session[];
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200);

/** The messages to send through 中转 and the 留言 to let in, by session (a 传话 waiting has its own card). */
function readWaits(store: Store): Map<Id, SquadWait[]> {
  const out = new Map<Id, SquadWait[]>();
  const add = (id: Id, wait: SquadWait) => out.set(id, [...(out.get(id) ?? []), wait]);
  for (const s of readTeamSends(store)) if (s.state === "pending") add(s.sessionId, { kind: "relay", text: `想用中转${s.kind === "ask" ? "找" : "追问"} ${s.to}：${oneLine(s.title)}` });
  for (const m of store.listMail({ states: ["unread"] })) if (m.to.kind === "session" && !m.relayId && waitsForPerson(m)) add(m.to.sessionId, { kind: "mail", text: `留言：${oneLine(m.text)}` });
  return out;
}

export function readPass(store: Store): Pass {
  return {
    store,
    members: readMembers(store),
    asking: new Set(store.listDecisions({ state: "open" }).flatMap((d) => (d.notice ? [] : [d.sessionId]))),
    waits: readWaits(store),
    live: store.listSessions().filter((s) => !s.archivedAt && s.kind !== "sub"),
  };
}

export function handoffOf(store: Pick<Store, "getKv">, sessionId: Id): SquadHandoff | null {
  try {
    const raw = store.getKv(SQUAD_HANDOFF_KEY + sessionId)?.value;
    return raw ? (JSON.parse(raw) as SquadHandoff) : null;
  } catch {
    return null;
  }
}

/** The commands a session left running, oldest first (Claude's run_in_background). */
export function runningCommands(store: Store, sessionId: Id): SquadSession["background"] {
  return store.listUnfinishedItems(sessionId).flatMap((i) => (i.type === "background" && i.state === "running" ? [{ command: i.command, description: i.description ?? null, startedAt: i.startedAt }] : []));
}

/** Where it is stuck, in a line or two: why its turn failed, or what it said at its handoff. */
function stuckText(pass: Pick<Pass, "store">, s: Session): string {
  const [turn] = pass.store.findItems(s.id, "turn", {}, { newest: true, limit: 1 });
  const why = turn?.type === "turn" && turn.state === "failed" ? turn.error || "出错停下了" : s.wake?.limit ? "碰到额度上限" : handoffOf(pass.store, s.id)?.text;
  return (why ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
}

/** The first that holds, in SQUAD_STATES' order. */
export function stateOf(pass: Pick<Pass, "store" | "asking">, s: Session, background: SquadSession["background"]): SquadState {
  // A plan to review waits for the person's go-ahead too.
  if (s.status === "awaiting-approval" || s.status === "awaiting-review") return "approval";
  if (s.status === "awaiting-answer" || pass.asking.has(s.id)) return "asking";
  if (s.status === "running") return "running";
  const [turn] = pass.store.findItems(s.id, "turn", {}, { newest: true, limit: 1 });
  const handoff = handoffOf(pass.store, s.id);
  // Only while nothing was done since: a new turn is new work.
  const handed = !!turn && handoff?.turn === turn.id ? handoff : null;
  if ((turn?.type === "turn" && turn.state === "failed") || s.wake?.limit || handed?.stuck) return "stuck";
  if (background.length) return "background";
  return handed ? "handed" : "idle";
}

/**
 * A 小队's live sessions: its 领队, its 队员 (in other tasks too), what those opened, and whatever else is the 小队's own —
 * each followed by what it opened.
 */
export function peopleOf(pass: Pass, squad: Pick<SquadRecord, "id" | "leadSessionId">): SquadSession[] {
  const picked = new Map<Id, Session>();
  for (const s of pass.live) if (s.id === squad.leadSessionId || s.squadId === squad.id || pass.members[s.id]?.squad === squad.id) picked.set(s.id, s);
  // A 队员 in a task opens its sub-sessions there; not the 领队's: what it opens is a 队员 already.
  for (let grew = true; grew; ) {
    grew = false;
    for (const s of pass.live) {
      if (picked.has(s.id) || !s.startedBy || s.startedBy === squad.leadSessionId || !picked.has(s.startedBy) || pass.members[s.id]) continue;
      picked.set(s.id, s);
      grew = true;
    }
  }
  const lead = picked.get(squad.leadSessionId);
  const parentOf = (s: Session): Id | null => {
    if (s.id === squad.leadSessionId) return null;
    const by = s.parentId ?? s.startedBy ?? openedForPersonBy(pass.store, s.id);
    return by && by !== s.id && picked.has(by) ? by : (lead?.id ?? null);
  };
  const children = new Map<Id | null, Session[]>();
  for (const s of picked.values()) children.set(parentOf(s), [...(children.get(parentOf(s)) ?? []), s]);
  const out: SquadSession[] = [];
  const seen = new Set<Id>();
  const walk = (of: Id | null) => {
    for (const s of children.get(of) ?? []) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      out.push(personOf(pass, s, s.id === squad.leadSessionId ? "lead" : pass.members[s.id]?.squad === squad.id ? "member" : "sub", of));
      walk(s.id);
    }
  };
  walk(null);
  return out;
}

export function personOf(pass: Pass, s: Session, role: SquadSession["role"], parentId: Id | null): SquadSession {
  const m = pass.members[s.id];
  const ws = pass.store.getWorkspace(s.workspaceId);
  const background = runningCommands(pass.store, s.id);
  const state = stateOf(pass, s, background);
  const stuck = state === "stuck" ? stuckText(pass, s) : "";
  const waits = pass.waits.get(s.id);
  return {
    sessionId: s.id,
    title: s.title,
    role,
    parentId,
    mode: m?.mode ?? null,
    item: m?.item ?? null,
    items: m ? itemsOf(m) : [],
    ...(m?.preset ? { preset: m.preset } : {}),
    state,
    ...(stuck ? { stuck } : {}),
    ...(waits ? { waits } : {}),
    background,
    folder: ws?.path ?? null,
    project: ws ? (isCommon(ws) ? "公共" : ws.name) : null,
    taskId: s.taskId,
  };
}
