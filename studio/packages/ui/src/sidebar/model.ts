import { isCommon, nameLine, type AttentionView, type DecisionRequest, type NavPin, type Session, type SquadView, type Task, type Topic, type Workspace } from "@amo-studio/protocol";
import { liveDecisions } from "../lib/decisions.js";
import { leadsTalking, unseenSessions, type SeenData } from "../lib/sessionSeen.js";
import { isStuck, isWorking, personName, quietOf, extraPerson, type Person, type SquadNow } from "../squads/model.js";
import { listSessions } from "../board/TaskList.js";
import { searchAll, searchTokens, type SearchHit } from "../shell/search.js";

// R6-38: a task has just one place, one destination and one mark. Sorting does not depend on the mark.
export const MARK_WORD = { approval: "待批准", answer: "待回答", decision: "待决定", stuck: "卡住", error: "出错", run: "在跑", done: "做完了，还没看", idle: "空闲" };
export type Mark = keyof typeof MARK_WORD;
const priority: Mark[] = ["approval", "answer", "decision", "stuck", "error", "run", "done", "idle"];
export const waiting = (m: Mark) => m === "approval" || m === "answer" || m === "decision";
export const failed = (m: Mark) => m === "error" || m === "stuck";
const active = (m: Mark) => m !== "idle" && m !== "done";
const topMark = (marks: readonly Mark[]): Mark => priority.find((m) => marks.includes(m)) ?? "idle";

export type Source = { kind: "squad"; id: string; name: string } | { kind: "project"; id: string; name: string } | { kind: "none"; name: string };

export interface NavWorld {
  tasks: readonly Task[];
  sessions: readonly Session[];
  workspaces: readonly Workspace[];
  squads?: readonly SquadView[] | undefined;
  topics?: readonly Topic[];
}

/** The session's 小队 (lead or member, or under one), by the snapshot. */
function squadIndex(squads: readonly SquadView[] | undefined, sessions: readonly Session[]): (id: string) => SquadView | null {
  const byMember = new Map<string, SquadView>();
  for (const q of squads ?? []) {
    for (const p of q.sessions) if (!byMember.has(p.sessionId)) byMember.set(p.sessionId, q);
    byMember.set(q.lead.sessionId, q);
  }
  const parent = new Map(sessions.map((s) => [s.id, s.parentId ?? null]));
  return (id) => {
    const seen = new Set<string>();
    for (let at: string | null | undefined = id; at && !seen.has(at); at = parent.get(at)) {
      const q = byMember.get(at);
      if (q) return q;
      seen.add(at);
    }
    return null;
  };
}

export function markOf(s: Pick<Session, "status" | "wake">, unseen = false): Mark {
  switch (s.status) {
    case "awaiting-review":
    case "awaiting-approval": return "approval";
    case "awaiting-answer": return "answer";
    case "error":
    case "interrupted": return "error";
    case "running": return "run";
    default: return !unseen ? "idle" : s.wake?.limit ? "stuck" : "done";
  }
}

export type Marks = ReadonlyMap<string, Mark>;

/** One pass for projects, 小队 and search. A subagent's approval, decision or running turn belongs to its parent. */
export function sessionMarks(world: NavWorld, decisions: readonly DecisionRequest[], seen: SeenData, attention: AttentionView): Marks {
  const { sessions, squads } = world;
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const quiet = quietOf(squads, sessions);
  const unseen = new Set(leadsTalking(unseenSessions(sessions, seen), squads, seen).map((s) => s.id));
  const asks = new Set(liveDecisions(decisions, sessions).map((d) => d.sessionId));
  const marks = new Map<string, Mark>();
  for (const s of sessions) {
    if (s.archivedAt || !attention.here(s)) continue;
    const mark = topMark([markOf(s, unseen.has(s.id) && !quiet(s.id)), asks.has(s.id) ? "decision" : "idle"]);
    if (mark === "idle" || (s.kind === "sub" && failed(mark))) continue;
    let root = s;
    for (let i = 0; root.kind === "sub" && root.parentId && i < 20; i++) {
      const parent = byId.get(root.parentId);
      if (!parent || parent.archivedAt) break;
      root = parent;
    }
    if (attention.here(root)) marks.set(root.id, topMark([marks.get(root.id) ?? "idle", mark]));
  }
  return marks;
}

export interface ProjectRow {
  task: Task;
  session: Session | undefined;
  count: number;
  mark: Mark;
  at: string;
  quiet: boolean;
  tracked: boolean;
  running: boolean;
}

/** Pinned tasks are taken out of the project (or 公共) before counting and folding. */
export function projectNow(world: NavWorld, marks: Marks, attention: AttentionView, pins: readonly NavPin[]) {
  const squadOf = squadIndex(world.squads, world.sessions);
  const byTask = new Map<string, Session[]>();
  for (const s of world.sessions) {
    if (!s.taskId || s.archivedAt) continue;
    const list = byTask.get(s.taskId) ?? [];
    list.push(s);
    byTask.set(s.taskId, list);
  }
  const groups = new Map(world.workspaces.filter((w) => !w.archivedAt).map((w) => [w.id, [] as ProjectRow[]]));
  const pinnedTasks = new Map(pins.filter((p) => p.kind === "task").map((p, index) => [p.id, index]));
  const pinned: ProjectRow[] = [];
  const common: ProjectRow[] = [];
  const commonIds = new Set(world.workspaces.filter(isCommon).map((w) => w.id));
  for (const task of world.tasks) {
    const project = groups.get(task.workspaceId);
    if (!project || task.archivedAt) continue;
    const all = byTask.get(task.id) ?? [];
    const mine = all.filter((s) => !squadOf(s.id));
    if (all.length && !mine.length && !pinnedTasks.has(task.id) && !attention.tracked({ id: task.id, taskId: task.id })) continue;
    // listSessions puts a running turn first. Here even a waiting older conversation must not take over a newer one.
    const own = mine.filter((s) => s.kind !== "sub" && !s.startedBy).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const session = own[0];
    const target = { id: task.id, taskId: task.id };
    const tracked = attention.tracked(target);
    const rows = pinnedTasks.has(task.id) ? pinned : commonIds.has(task.workspaceId) ? common : project;
    rows.push({
      task, session, count: own.length, tracked, quiet: attention.quiet(target),
      at: session && session.updatedAt > task.updatedAt ? session.updatedAt : task.updatedAt,
      mark: topMark(mine.map((s) => marks.get(s.id) ?? "idle")),
      running: all.some((s) => s.status === "running"),
    });
  }
  for (const rows of [common, ...groups.values()]) rows.sort((a, b) => b.at.localeCompare(a.at));
  pinned.sort((a, b) => pinnedTasks.get(a.task.id)! - pinnedTasks.get(b.task.id)!);
  return { groups, pinned, common };
}

export function splitRows(rows: readonly ProjectRow[]) {
  return rows.filter((r, i) => i < 5 || active(r.mark));
}

/** Count tasks, not sessions. Only the most urgent label and the spinner need room on a folded row. */
export function tally(rows: readonly ProjectRow[]) {
  return priority.flatMap((mark) => {
    const count = rows.filter((r) => r.mark === mark).length;
    return active(mark) && count ? [{ mark, count }] : [];
  });
}

function personMark(x: Person, marks: Marks): Mark {
  const mark = marks.get(x.p.sessionId) ?? "idle";
  if (x.wait || x.stand === "approval") return "approval";
  if (x.stand === "asking" && !waiting(mark)) return "answer";
  if (x.stand === "stuck" && !waiting(mark)) return "stuck";
  if (x.stand === "running" || x.stand === "background" || x.stand === "subs") return topMark([mark, "run"]);
  return mark;
}

/** Drop complete, repeated labels only. The squad name can itself contain several · separated parts. */
export function leadTitle(squadName: string, title: string): string {
  const parts = nameLine(title, "").split(/\s*·\s*/);
  const team = squadName.trim().split(/\s*·\s*/);
  const keep = ["领队"];
  for (let i = 0; i < parts.length; i++) {
    if (team.every((part, j) => part === parts[i + j])) i += team.length - 1;
    else if (parts[i] && parts[i] !== "领队") keep.push(parts[i]!);
  }
  return keep.join(" · ");
}

/** R6-39: one count per conversation. A decision takes precedence over the unread reply that raised it. */
export function squadRow(now: SquadNow, marks: Marks, attention: AttentionView) {
  const automatic = quietOf([now.squad], []);
  const person = (x: Person) => {
    const target = x.s ?? { id: x.p.sessionId, taskId: x.p.taskId };
    const here = attention.here(target);
    const mark = here ? personMark(x, marks) : "idle";
    return { x, mark, here, quiet: attention.quiet(target), tracked: attention.tracked(target) };
  };
  const people = now.people.map(person);
  const lead = people.find(({ x }) => x === now.lead);
  const members = people.filter(({ x }) => x.p.role === "member");
  const running = members.some(({ x, here }) => here && (isWorking(x) || x.s?.status === "running"));
  let decisions = 0;
  let reviews = 0;
  for (const { x, mark, here } of people) {
    if (!here) continue;
    // As in Focus, only a person can answer a real approval or question, even for an 自动档 member.
    if (waiting(mark)) decisions++;
    else if (!automatic(x.p.sessionId) && (mark === "done" || isStuck(x))) reviews++;
  }
  const session = (id: string) => {
    const direct = people.find(({ x }) => x.p.sessionId === id);
    if (direct) return direct;
    for (const [parent, list] of now.extra) {
      const s = list.find((x) => x.id === id);
      if (s) return person(extraPerson(s, parent, 0));
    }
    return undefined;
  };
  return { now, lead, members, running, decisions, reviews, needs: decisions + reviews, session };
}

export type SquadRow = ReturnType<typeof squadRow>;

/** Pinned groups retain their contents, except for children that already have their own pin. */
export function partitionNav(pins: readonly NavPin[], projects: readonly Workspace[], squads: readonly SquadRow[]) {
  const ids = (kind: NavPin["kind"]) => new Set(pins.filter((p) => p.kind === kind).map((p) => p.id));
  const projectIds = ids("project");
  const squadIds = ids("squad");
  const sessionIds = ids("session");
  return {
    projects: projects.filter((w) => !projectIds.has(w.id)),
    squads: squads.filter((r) => !squadIds.has(r.now.squad.id)),
    leadPinned: (r: SquadRow) => sessionIds.has(r.now.squad.lead.sessionId),
  };
}

/** What the quick find lists (the user 12-18: by name or number, each with where it comes from). */
export type FindHit =
  | (Extract<SearchHit, { kind: "session" }> & { key: string; source: Source; mark: Mark })
  | (Extract<SearchHit, { kind: "task" }> & { key: string; source: Source; mark: Mark })
  | { kind: "squad"; key: string; squadId: string; title: string; archived: false }
  | { kind: "project"; key: string; workspaceId: string; title: string; archived: false };

/**
 * The quick find: tasks and sessions as 搜索 found them (shell/search.ts: every word in the name, the task, project, topic or
 * 小队; an id; archived last), each with how it stands and where it comes from; then the 小队 and projects whose name
 * holds every word.
 */
export function findIn(world: NavWorld, query: string, marks: Marks, limit = 30): FindHit[] {
  const words = searchTokens(query);
  if (!words.length) return [];
  const squadOf = squadIndex(world.squads, world.sessions);
  const byId = new Map(world.sessions.map((s) => [s.id, s]));
  const mark = (s: Session) => marks.get(s.id) ?? "idle";
  const work = searchAll({ ...world, topics: world.topics ?? [] } as Parameters<typeof searchAll>[0], query, limit).map((h): FindHit => {
    if (h.kind === "task") {
      const task = world.tasks.find((t) => t.id === h.id);
      const ws = world.workspaces.find((w) => w.id === task?.workspaceId);
      const live = task ? listSessions(task, world.sessions) : [];
      return { ...h, key: `t:${h.id}`, source: ws && !isCommon(ws) ? { kind: "project", id: ws.id, name: ws.name } : { kind: "none", name: h.where }, mark: live.length ? topMark(live.map(mark)) : "idle" };
    }
    const s = byId.get(h.id)!;
    const q = squadOf(s.id);
    const ws = world.workspaces.find((w) => w.id === s.workspaceId);
    const source: Source = q ? { kind: "squad", id: q.id, name: q.name } : ws && !isCommon(ws) ? { kind: "project", id: ws.id, name: ws.name } : { kind: "none", name: ws?.name ?? "" };
    return { ...h, key: `s:${h.id}`, source, mark: mark(s) };
  });
  const named = (name: string) => words.every((w) => name.toLowerCase().includes(w));
  // A 队员 by its 事项 (「R6-32 · …」), which 搜索 does not read.
  const found = new Set(work.map((h) => h.key));
  for (const q of world.squads ?? [])
    for (const p of q.sessions) {
      const s = byId.get(p.sessionId);
      if (!s || s.archivedAt || found.has(`s:${s.id}`) || !p.item || !named(`${p.item}\n${q.name}`)) continue;
      found.add(`s:${s.id}`);
      work.push({ kind: "session", id: s.id, taskId: s.taskId, topicId: s.topicId, title: personName(p).main, owner: `小队「${q.name}」`, where: "", archived: false, updatedAt: s.updatedAt, key: `s:${s.id}`, source: { kind: "squad", id: q.id, name: q.name }, mark: mark(s) });
    }
  const squads = (world.squads ?? []).filter((q) => named(q.name)).map((q): FindHit => ({ kind: "squad", key: `q:${q.id}`, squadId: q.id, title: q.name, archived: false }));
  const projects = world.workspaces.filter((w) => !w.archivedAt && !isCommon(w) && named(w.name)).map((w): FindHit => ({ kind: "project", key: `p:${w.id}`, workspaceId: w.id, title: w.name, archived: false }));
  return [...work, ...squads, ...projects];
}

/** 「2分」「3时」「昨天」「12-08」: how long ago, short enough for a 264-wide row. */
export function shortAgo(iso: string, now = Date.now()): string {
  const min = Math.floor(Math.max(0, now - Date.parse(iso)) / 60_000);
  if (min < 1) return "现在";
  if (min < 60) return `${min}分`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}时`;
  if (min < 48 * 60) return "昨天";
  const d = new Date(iso);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, "0")}`;
}
