import { isCommon, nameLine, type AttentionView, type DecisionRequest, type Session, type SquadView, type Task, type Topic, type Workspace } from "@amo-studio/protocol";
import { liveDecisions } from "../lib/decisions.js";
import { leadsTalking, unseenSessions, type SeenData } from "../lib/sessionSeen.js";
import { isStuck, isWorking, personName, quietOf, squadNow, type Person, type SquadNow } from "../squads/model.js";
import { listSessions, replyAt } from "../board/TaskList.js";
import { searchAll, searchTokens, type SearchHit } from "../shell/search.js";

// 左栏 (R6-32, 2026-12-18, plans/sidebar.md): what the left column says — 最近 (等你 by priority, 在动 by time), a 小队's and a
// project's rows with how each stands. Pure, so it is tested without the page. The words come from what is there
// already (the user: 尽量复用现有的): a session's status, the 小队's 要你 (squads/model.ts, 卡住 until 知道了, 等你点头 / 放行),
// R6-33's quietOf (an 自动档 队员's handing over and stopping are its 领队's), Focus's 完成待审核 (unseenSessions, leadsTalking)
// and the open decision cards.

/** How a row stands, drawn before its name (the user 12-18: not by colour alone). */
export type Mark = "run" | "wait" | "bad" | "done" | "queued" | "idle";
export const MARK_WORD: Record<Mark, string> = { run: "在跑", wait: "等你", bad: "卡住或出错", done: "做完", queued: "排着", idle: "空闲" };

/** What an item of 等你 is, on its tag. The tier is its place: 审批 → 决策和提问 → 卡住、出错 → 交接、做完 (the user 12-18). */
export type WaitTag = "审批" | "点头" | "放行" | "决策" | "提问" | "卡住" | "出错" | "额度" | "交接" | "做完";
const TIER: Record<WaitTag, 1 | 2 | 3 | 4> = { 审批: 1, 点头: 1, 放行: 1, 决策: 2, 提问: 2, 卡住: 3, 出错: 3, 额度: 3, 交接: 4, 做完: 4 };
export const tierOf = (tag: WaitTag): 1 | 2 | 3 | 4 => TIER[tag];
export const markOfTag = (tag: WaitTag): Mark => (TIER[tag] <= 2 ? "wait" : TIER[tag] === 3 ? "bad" : "done");

/** Where a row comes from, on its second line: its 小队, else its task's project. */
export type Source = { kind: "squad"; id: string; name: string } | { kind: "project"; id: string; name: string } | { kind: "none"; name: string };

export interface RecentItem {
  key: string;
  sessionId: string;
  title: string;
  source: Source;
  mark: Mark;
  /** The task's name, when the session is one of several of it. */
  task?: string;
  /** 等你's: what it waits for. */
  tag?: WaitTag;
  /** A few words after the source: why it waits (a 卡住's line, a card's question). */
  why: string;
  /** Since when: 等你 the oldest first within a tier, 在动 the newest first. */
  at: string;
  /** 钉住 (the task list's): first in 在动. */
  pinned?: boolean;
  /** 关注's 追踪 (R6-37): first in 在动 too. */
  tracked?: boolean;
  /** Kept out of 等你 and 在动 (R6-37): 不打扰, or a device the task is granted to holds it. */
  hidden?: "quiet" | "handed";
}

export interface Recent {
  waiting: RecentItem[];
  moving: RecentItem[];
  /**
   * What 等你 and 在动 would list but leave out (R6-37): 关注's 不打扰, and tasks a device they are granted to holds now
   * (Focus does the same, 2026-11-02). Folded into one line under 最近 so nothing is lost: 等你's first.
   */
  hidden: RecentItem[];
}

export interface NavWorld {
  tasks: readonly Task[];
  sessions: readonly Session[];
  workspaces: readonly Workspace[];
  squads?: readonly SquadView[] | undefined;
  topics?: readonly Topic[];
}

/** 刚做完 for 在动: a turn that ended within this. */
export const JUST_DONE_MS = 2 * 3600_000;

const ended = (s: Session): string => s.endedAt ?? s.updatedAt;

/** A session that stands on its own in the left column: main or fork, not archived; a subagent is its parent's turn. */
const own = (s: Session): boolean => !s.archivedAt && s.kind !== "sub";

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

/**
 * A row's name and source: a 小队's person by its 事项; the session of a task with one by the task's name (the list shows it
 * that way too), one of several by its own title with the task's name after the source (`task`).
 */
export function describe(world: NavWorld, squadOf: (id: string) => SquadView | null, s: Session): { title: string; source: Source; task?: string } {
  const q = squadOf(s.id);
  if (q) {
    const p = q.sessions.find((x) => x.sessionId === s.id);
    return { title: p ? (p.role === "lead" ? `领队 · ${personName(p).main}` : personName(p).main) : nameLine(s.title, "新会话"), source: { kind: "squad", id: q.id, name: q.name } };
  }
  const task = s.taskId ? world.tasks.find((t) => t.id === s.taskId) : undefined;
  const ws = world.workspaces.find((w) => w.id === (task?.workspaceId ?? s.workspaceId));
  const name = nameLine(s.title, "");
  const several = !!task && listSessions(task, world.sessions).length > 1;
  const title = (several ? name || task?.title : task?.title || name) || "新会话";
  return { title, source: ws && !isCommon(ws) ? { kind: "project", id: ws.id, name: ws.name } : { kind: "none", name: ws?.name ?? "" }, ...(several && task?.title ? { task: task.title } : {}) };
}

export interface RecentInput {
  world: NavWorld;
  /** Open decision cards (not 知会). */
  decisions: readonly DecisionRequest[];
  seen: SeenData;
  /** 卡住 the person said 知道了 to (squads/ack.ts). */
  acked: ReadonlySet<string>;
  /** 钉住 tasks (settings.pinnedTasks), in their order. */
  pinnedTasks?: readonly string[];
  /** 关注 (R6-37): who is brought before the person here; absent, everyone. */
  attention?: AttentionView;
  /** 追踪's tasks and 小队 sessions, in the order they were set (lib/attention.ts). */
  trackedIds?: readonly string[];
  now?: number;
}

/**
 * 最近 (the user 12-18): 等你 across 小队, tasks and projects — 审批 (and 中转 waiting for 点头 / 放行), then 决策和提问, then 卡住
 * and 出错 (额度用完 too), then 交接 and 做完 not looked at yet; within a tier the one waiting longest first, one row a session
 * (its most urgent). An 自动档 队员's 卡住, handing over and errors are its 领队's (R6-33) and left out. 在动: the 钉住 tasks,
 * then what runs, then what ended within JUST_DONE_MS — none of what waits — the newest first.
 */
export function recentOf({ world, decisions, seen, acked, pinnedTasks = [], attention, trackedIds = [], now = Date.now() }: RecentInput): Recent {
  const sessions = world.sessions;
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const squadOf = squadIndex(world.squads, sessions);
  const quiet = quietOf(world.squads, sessions);
  const best = new Map<string, RecentItem>();
  const put = (s: Session, tag: WaitTag, at: string, why = "") => {
    const was = best.get(s.id);
    if (was && (tierOf(was.tag!) < tierOf(tag) || (tierOf(was.tag!) === tierOf(tag) && was.at <= at))) return;
    best.set(s.id, { key: `w:${s.id}`, sessionId: s.id, ...describe(world, squadOf, s), mark: markOfTag(tag), tag, why: why || was?.why || "", at });
  };
  // A subagent stopped at an approval or a question is its parent's: the row opens that conversation.
  const up = (s: Session): Session => {
    let at = s;
    for (let i = 0; at.kind === "sub" && at.parentId && i < 20; i++) at = byId.get(at.parentId) ?? at;
    return at;
  };
  for (const s of sessions) {
    if (s.archivedAt) continue;
    if (s.status === "awaiting-approval" || s.status === "awaiting-review") put(up(s), "审批", s.updatedAt);
    else if (s.status === "awaiting-answer") put(up(s), "提问", s.updatedAt);
  }
  for (const d of liveDecisions(decisions, sessions)) {
    const s = byId.get(d.sessionId);
    if (s) put(up(s), "决策", d.createdAt, nameLine(d.question));
  }
  const people: SquadNow[] = (world.squads ?? []).map((q) => squadNow(q, sessions, acked));
  for (const n of people)
    for (const x of n.needs) {
      if (!x.s || x.s.archivedAt) continue;
      if (x.wait) put(x.s, x.wait.kind === "relay" ? "点头" : "放行", x.s.updatedAt, nameLine(x.wait.text ?? ""));
      else if (x.stand === "asking") put(x.s, "提问", x.s.updatedAt);
      else if (isStuck(x) && !quiet(x.s.id)) put(x.s, "卡住", ended(x.s), nameLine(x.p.stuck ?? ""));
    }
  // Focus's 完成待审核 and 出错 (FocusApp: leadsTalking over unseenSessions, without 自动档's).
  for (const s of leadsTalking(unseenSessions(sessions, seen), world.squads, seen)) {
    if (quiet(s.id)) continue;
    const handed = squadOf(s.id)?.sessions.find((p) => p.sessionId === s.id)?.state === "handed";
    const tag: WaitTag = s.status === "error" || s.status === "interrupted" ? "出错" : s.wake?.limit ? "额度" : handed ? "交接" : "做完";
    put(s, tag, ended(s));
  }
  const hiddenAs = (s: Session): RecentItem["hidden"] => (!attention ? undefined : attention.quiet(s) ? "quiet" : attention.handedOff(s) ? "handed" : undefined);
  const hidden: RecentItem[] = [];
  const waiting = [...best.values()]
    .sort((a, b) => tierOf(a.tag!) - tierOf(b.tag!) || a.at.localeCompare(b.at))
    .filter((x) => {
      const why = hiddenAs(byId.get(x.sessionId)!);
      if (why) hidden.push({ ...x, hidden: why });
      return !why;
    })
    .map((x) => (attention?.tracked(byId.get(x.sessionId)!) ? { ...x, tracked: true } : x));

  const waits = new Set(best.keys());
  const moving: RecentItem[] = [];
  const taken = new Set<string>();
  const add = (s: Session, mark: Mark, at: string, first?: "pinned" | "tracked") => {
    if (taken.has(s.id)) return;
    taken.add(s.id);
    const item: RecentItem = { key: `m:${s.id}`, sessionId: s.id, ...describe(world, squadOf, s), mark, why: MARK_WORD[mark], at, ...(first ? { [first]: true } : {}) };
    const why = hiddenAs(s);
    if (why) {
      if (!best.has(s.id)) hidden.push({ ...item, hidden: why });
    } else moving.push(item);
  };
  const subsRun = new Set(sessions.filter((s) => s.kind === "sub" && s.status === "running" && !s.archivedAt && s.parentId).map((s) => s.parentId!));
  for (const id of pinnedTasks) {
    const task = world.tasks.find((t) => t.id === id && !t.archivedAt);
    const first = task ? listSessions(task, sessions)[0] : undefined;
    if (first) add(first, markOf(first, { subsRun: subsRun.has(first.id), listed: best.get(first.id)?.mark }), replyAt(first), "pinned");
  }
  // 追踪 (R6-37): a task's first session, or a 小队's session itself.
  for (const id of trackedIds) {
    const task = world.tasks.find((t) => t.id === id && !t.archivedAt);
    const s = task ? listSessions(task, sessions)[0] : byId.get(id);
    if (s && !s.archivedAt) add(s, markOf(s, { subsRun: subsRun.has(s.id), listed: best.get(s.id)?.mark }), replyAt(s), "tracked");
  }
  const rest = sessions
    .filter((s) => own(s) && !waits.has(s.id) && !taken.has(s.id))
    .flatMap((s): Array<{ s: Session; mark: Mark; at: string }> => {
      if (s.status === "running" || subsRun.has(s.id)) return [{ s, mark: s.status === "running" ? "run" : "queued", at: s.updatedAt }];
      if ((s.status === "idle" || s.status === "completed") && s.endedAt && now - Date.parse(s.endedAt) < JUST_DONE_MS) return [{ s, mark: "done", at: s.endedAt }];
      return [];
    })
    .sort((a, b) => Number(b.mark !== "done") - Number(a.mark !== "done") || b.at.localeCompare(a.at));
  for (const r of rest) add(r.s, r.mark, r.at);
  return { waiting, moving, hidden };
}

/**
 * How a session stands in a row: in a turn it spins; ◆ while it waits for an approval or an answer; else as 等你 lists
 * it (`listed`: a card ◆, 卡住 !, 做完 ✓); stopped at an error !; its subagents still running ◐; a finished turn not looked
 * at ✓; else ○.
 */
export function markOf(s: Pick<Session, "status">, { subsRun = false, listed, unseen = false }: { subsRun?: boolean; listed?: Mark | undefined; unseen?: boolean } = {}): Mark {
  if (s.status === "running") return "run";
  if (s.status === "awaiting-approval" || s.status === "awaiting-answer" || s.status === "awaiting-review") return "wait";
  if (listed) return listed;
  if (s.status === "error" || s.status === "interrupted") return "bad";
  if (subsRun) return "queued";
  return unseen ? "done" : "idle";
}

/** A 小队's person in a row (squads/model.ts's Stand in the left column's marks). */
export function personMark(x: Pick<Person, "stand" | "needs" | "wait">): Mark {
  if (x.wait || x.stand === "approval" || x.stand === "asking") return "wait";
  if (isStuck(x)) return "bad";
  if (x.stand === "running") return "run";
  if (x.stand === "background" || x.stand === "subs") return "queued";
  if (x.stand === "stuck") return "bad";
  return x.stand === "handed" ? "done" : "idle";
}

/** The counts at the end of a 小队's or a project's row: spinning, ◆, !, ✓. */
export interface Tally {
  run: number;
  wait: number;
  bad: number;
  done: number;
}
export const tally = (marks: readonly Mark[]): Tally => ({
  run: marks.filter((m) => m === "run" || m === "queued").length,
  wait: marks.filter((m) => m === "wait").length,
  bad: marks.filter((m) => m === "bad").length,
  done: marks.filter((m) => m === "done").length,
});
/** Opens by itself (the user 12-18): something in it runs, waits or is stuck. */
export const busyTally = (t: Tally): boolean => t.run + t.wait + t.bad > 0;

/** One row of a project in the left column (the user 12-18: a task with one session one row, with several a head). */
export type ProjectRow =
  | { kind: "session"; key: string; task: Task; session: Session; mark: Mark; at: string }
  | { kind: "task"; key: string; task: Task; sessions: Array<{ session: Session; mark: Mark }>; mark: Mark; at: string }
  | { kind: "empty"; key: string; task: Task; mark: Mark; at: string };

const MARK_RANK: Record<Mark, number> = { wait: 0, bad: 1, run: 2, queued: 3, done: 4, idle: 5 };
/** The most telling of several. */
export const topMark = (marks: readonly Mark[]): Mark => [...marks].sort((a, b) => MARK_RANK[a] - MARK_RANK[b])[0] ?? "idle";

export interface ProjectNow {
  workspace: Workspace;
  rows: ProjectRow[];
  tally: Tally;
}

/**
 * A project's rows: its live tasks with their main sessions, without those of a 小队 (the user 12-18: 小队队员的会话不在项目下
 * 重复出现; a task left with none of its own is not listed) — what runs or waits first, then the newest. `listed`: the marks
 * of the sessions 最近 lists as 等你; `unseen`: finished turns not looked at.
 */
export function projectNow(workspace: Workspace, world: NavWorld, { listed, unseen }: { listed: ReadonlyMap<string, Mark>; unseen: ReadonlySet<string> }): ProjectNow {
  const squadOf = squadIndex(world.squads, world.sessions);
  const subsRun = new Set(world.sessions.filter((s) => s.kind === "sub" && s.status === "running" && !s.archivedAt && s.parentId).map((s) => s.parentId!));
  const mark = (s: Session) => markOf(s, { subsRun: subsRun.has(s.id), listed: listed.get(s.id), unseen: unseen.has(s.id) });
  const rows: ProjectRow[] = [];
  // Grouped once: listSessions over all the sessions for every task was felt with a few hundred of them.
  const byTask = new Map<string, Session[]>();
  for (const s of world.sessions) if (s.taskId) byTask.set(s.taskId, [...(byTask.get(s.taskId) ?? []), s]);
  for (const task of world.tasks) {
    if (task.archivedAt || task.workspaceId !== workspace.id) continue;
    const all = listSessions(task, byTask.get(task.id) ?? []);
    const mine = all.filter((s) => !squadOf(s.id));
    if (all.length && !mine.length) continue;
    if (!mine.length) rows.push({ kind: "empty", key: task.id, task, mark: "idle", at: task.updatedAt });
    else if (mine.length === 1) rows.push({ kind: "session", key: task.id, task, session: mine[0]!, mark: mark(mine[0]!), at: replyAt(mine[0]!) });
    else {
      const list = mine.map((s) => ({ session: s, mark: mark(s) }));
      rows.push({ kind: "task", key: task.id, task, sessions: list, mark: topMark(list.map((x) => x.mark)), at: mine.map(replyAt).sort().at(-1)! });
    }
  }
  const active = (r: ProjectRow) => MARK_RANK[r.mark] <= MARK_RANK.queued;
  rows.sort((a, b) => Number(active(b)) - Number(active(a)) || b.at.localeCompare(a.at));
  const marks = rows.flatMap((r) => (r.kind === "task" ? r.sessions.map((x) => x.mark) : [r.mark]));
  return { workspace, rows, tally: tally(marks) };
}

/** Rows of a project listed before 「还有 N 条」: all that run or wait, and at least this many. */
export const PROJECT_SHOWN = 3;
export function splitRows<T extends { mark: Mark }>(rows: readonly T[], shown = PROJECT_SHOWN): { shown: T[]; rest: T[] } {
  const must = rows.filter((r) => MARK_RANK[r.mark] <= MARK_RANK.queued).length;
  const n = Math.max(shown, must);
  return { shown: rows.slice(0, n), rest: rows.slice(n) };
}

/** 等你 and 在动 shown before 「还有 N 件」 (the user 12-18). */
export const WAITING_SHOWN = 4;
export const MOVING_SHOWN = 3;

/** A 小队 in the left column: who of it is listed under its row (领队 and 队员 at work or waiting), the rest folded. */
export interface SquadRowNow {
  now: SquadNow;
  shown: Array<{ x: Person; mark: Mark }>;
  /** Folded into 「空闲 N · 交接了 M」. */
  rest: Array<{ x: Person; mark: Mark }>;
  idle: number;
  handed: number;
  tally: Tally;
}

/** The 领队 and the 队员 (not what they opened): those at work, waiting or stuck listed, the quiet ones folded. */
export function squadRow(now: SquadNow): SquadRowNow {
  const people = now.people.filter((x) => x.depth <= 1).map((x) => ({ x, mark: personMark(x) }));
  const loud = (m: Mark) => m === "run" || m === "queued" || m === "wait" || m === "bad";
  // The 领队 first, then what waits for the person, is stuck, runs (squadNow's order within each).
  const shown = people.filter((p) => loud(p.mark) || (p.x.p.role === "lead" && isWorking(p.x))).sort((a, b) => Number(b.x.p.role === "lead") - Number(a.x.p.role === "lead") || MARK_RANK[a.mark] - MARK_RANK[b.mark]);
  const rest = people.filter((p) => !shown.includes(p));
  return { now, shown, rest, idle: rest.filter((p) => p.mark !== "done").length, handed: rest.filter((p) => p.mark === "done").length, tally: tally(people.map((p) => p.mark)) };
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
export function findIn(world: NavWorld, query: string, { listed, unseen, limit = 30 }: { listed: ReadonlyMap<string, Mark>; unseen: ReadonlySet<string>; limit?: number }): FindHit[] {
  const words = searchTokens(query);
  if (!words.length) return [];
  const squadOf = squadIndex(world.squads, world.sessions);
  const byId = new Map(world.sessions.map((s) => [s.id, s]));
  const subsRun = new Set(world.sessions.filter((s) => s.kind === "sub" && s.status === "running" && !s.archivedAt && s.parentId).map((s) => s.parentId!));
  const mark = (s: Session) => markOf(s, { subsRun: subsRun.has(s.id), listed: listed.get(s.id), unseen: unseen.has(s.id) });
  const work = searchAll({ ...world, topics: world.topics ?? [] } as Parameters<typeof searchAll>[0], query, limit).map((h): FindHit => {
    if (h.kind === "task") {
      const task = world.tasks.find((t) => t.id === h.id);
      const ws = world.workspaces.find((w) => w.id === task?.workspaceId);
      const live = task ? listSessions(task, world.sessions) : [];
      return { ...h, key: `t:${h.id}`, source: ws && !isCommon(ws) ? { kind: "project", id: ws.id, name: ws.name } : { kind: "none", name: h.where }, mark: live.length ? topMark(live.map(mark)) : "idle" };
    }
    const s = byId.get(h.id)!;
    const { source } = describe(world, squadOf, s);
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
