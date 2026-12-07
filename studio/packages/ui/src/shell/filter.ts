import { isCommon, nameLine, type FilterChip, type ProjectGroup, type Session, type Task, type TaskListStatus, type Topic, type TopicGroup, type Workspace } from "@amo-studio/protocol";
import { needsPerson, taskStatus } from "../lib/status.js";

// 任务列表的筛选 (2026-12-01, plans/done/task-list.md「筛选框」): one box for project, topic and status, Everything-style.
// Words separated by spaces must all be found; `a|b` is either; `!x` (or `！x`) leaves x out; a word with `\` or `/`
// matches the project's path only; `p:` / `项目:`, `t:` / `专题:` (`t:无`: in no topic) and `s:` / `状态:` look in one
// place. Chips are exact picks from the suggestions. Pure, so the list, the archived panel and the 归档助手 share it.

/** What the filter looks through. */
export interface FilterWorld {
  tasks: readonly Task[];
  sessions: readonly Session[];
  workspaces: readonly Workspace[];
  topics: readonly Topic[];
  projectGroups: readonly ProjectGroup[];
  topicGroups?: readonly TopicGroup[];
  /** Open decisions and unread mail per task: they wait for the person too. */
  asks?: ReadonlyMap<string, number>;
}

export const STATUS_WORDS: Record<TaskListStatus, string> = { running: "在跑", waiting: "等你", idle: "停着", todo: "待办" };
export const STATUS_MARKS: Record<TaskListStatus, string> = { running: "●", waiting: "!", idle: "○", todo: "◌" };
const STATUS_OF_WORD = new Map<string, TaskListStatus>([
  ...Object.entries(STATUS_WORDS).map(([k, v]) => [v, k as TaskListStatus] as const),
  ...(Object.keys(STATUS_WORDS) as TaskListStatus[]).map((k) => [k, k] as const),
]);

/**
 * A task's mark in the list: ! 等你 (a session waits for approval, an answer or review, or a decision or mail waits),
 * ● 在跑, ◌ 待办 (never had a session), ○ 停着 (the rest; 待审阅 counts as stopped here).
 */
export function listStatus(task: Task, sessions: readonly Session[], asks = 0): TaskListStatus {
  const own = sessions.filter((s) => s.taskId === task.id && !s.archivedAt);
  const status = taskStatus(own);
  if ((status && needsPerson(status)) || asks > 0) return "waiting";
  if (own.some((s) => s.status === "running")) return "running";
  if (!sessions.some((s) => s.taskId === task.id)) return "todo";
  return "idle";
}

/** The latest of the task's own change and its sessions' (the list's order). */
export function lastActivity(task: Task, sessions: readonly Session[]): string {
  let at = task.updatedAt;
  for (const s of sessions) if (s.taskId === task.id && s.updatedAt > at) at = s.updatedAt;
  return at;
}

export type Tier = "today" | "recent" | "older";
export const TIER_NAMES: Record<Tier, string> = { today: "今天", recent: "3 天内", older: "更早" };

/** By the calendar: 今天 from midnight, 3 天内 the three days before, 更早 the rest. */
export function tierOf(iso: string, now: Date = new Date()): Tier {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(new Date(iso))) / 86_400_000);
  return days <= 0 ? "today" : days <= 3 ? "recent" : "older";
}

/** One word of the typed text. */
export type Term =
  | { field: "any" | "path" | "project" | "topic"; neg: boolean; alts: string[] }
  | { field: "status"; neg: boolean; alts: string[]; statuses: TaskListStatus[] };

const PREFIXES: Array<[RegExp, "project" | "topic" | "status"]> = [
  [/^(p|项目)[:：]/i, "project"],
  [/^(t|专题)[:：]/i, "topic"],
  [/^(s|状态)[:：]/i, "status"],
];

/** The typed text as words; an empty word (a lone `!`, `p:`) is left out. */
export function parseQuery(text: string): Term[] {
  const terms: Term[] = [];
  for (const raw of text.trim().split(/\s+/)) {
    if (!raw) continue;
    let word = raw;
    const neg = /^[!！]/.test(word);
    if (neg) word = word.slice(1);
    let field: Term["field"] = "any";
    for (const [re, f] of PREFIXES) {
      if (re.test(word)) {
        field = f;
        word = word.replace(re, "");
        break;
      }
    }
    const alts = word
      .split(/[|｜]/)
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean);
    if (!alts.length) continue;
    if (field === "status") {
      const statuses = alts.map((a) => STATUS_OF_WORD.get(a)).filter((s): s is TaskListStatus => !!s);
      terms.push({ field, neg, alts, statuses });
      continue;
    }
    if (field === "any" && alts.every((a) => a.includes("\\") || a.includes("/"))) field = "path";
    terms.push({ field, neg, alts });
  }
  return terms;
}

const slash = (s: string) => s.replace(/\\/g, "/").toLowerCase();

/** What a task is found by, per place (lower case). */
export interface TaskFacts {
  task: Pick<Task, "workspaceId" | "topicId">;
  status: TaskListStatus;
  title: string;
  sessions: Array<{ session: Session; name: string }>;
  project: string;
  path: string;
  groups: string[];
  topic: string;
  /** Its project's group ids (for group chips). */
  groupIds: string[];
}

export function taskFacts(task: Task, world: FilterWorld): TaskFacts {
  const ws = world.workspaces.find((w) => w.id === task.workspaceId);
  const project = ws && !isCommon(ws) ? ws : null;
  const groups = project ? world.projectGroups.filter((g) => g.workspaceIds.includes(project.id)) : [];
  const topic = task.topicId ? world.topics.find((t) => t.id === task.topicId) : undefined;
  const topicGroups = topic ? (world.topicGroups ?? []).filter((g) => g.topicIds.includes(topic.id)).map((g) => g.name) : [];
  return {
    task,
    status: listStatus(task, world.sessions, world.asks?.get(task.id) ?? 0),
    title: (task.title || "未命名任务").toLowerCase(),
    sessions: world.sessions.filter((s) => s.taskId === task.id).map((session) => ({ session, name: nameLine(session.title, "新会话").toLowerCase() })),
    project: (project?.name ?? "").toLowerCase(),
    // The common space has no project name, but its folder is found by its path.
    path: ws ? slash(ws.path) : "",
    groups: [...groups.map((g) => g.name.toLowerCase()), ...topicGroups.map((n) => n.toLowerCase())],
    topic: (topic?.title ?? "").toLowerCase(),
    groupIds: groups.map((g) => g.id),
  };
}

/** Whether the task matches one word: where it was found (`session` with the sessions whose name holds it). */
function termHit(f: TaskFacts, term: Term): { hit: boolean; sessions: Session[] } {
  if (term.field === "status") return { hit: term.statuses.includes(f.status), sessions: [] };
  const sessions: Session[] = [];
  let hit = false;
  for (const a of term.alts) {
    if (term.field === "path") {
      if (f.path.includes(slash(a))) hit = true;
      continue;
    }
    if (term.field === "topic") {
      if (a === "无" || a === "none" ? !f.task.topicId : f.topic.includes(a)) hit = true;
      continue;
    }
    if (term.field === "project") {
      if (f.project.includes(a) || f.path.includes(slash(a)) || f.groups.some((g) => g.includes(a))) hit = true;
      continue;
    }
    if (f.title.includes(a) || f.project.includes(a) || f.path.includes(slash(a)) || f.topic.includes(a) || f.groups.some((g) => g.includes(a))) hit = true;
    for (const s of f.sessions) if (s.name.includes(a) && !sessions.includes(s.session)) sessions.push(s.session);
  }
  return { hit: hit || sessions.length > 0, sessions };
}

function chipHit(f: TaskFacts, chip: FilterChip): boolean {
  if (chip.kind === "workspace") return f.task.workspaceId === chip.value;
  if (chip.kind === "group") return f.groupIds.includes(chip.value);
  if (chip.kind === "topic") return chip.value === "none" ? !f.task.topicId : f.task.topicId === chip.value;
  return f.status === chip.value;
}

/** Whether one thing with a task's facts matches (a 小队's session in the list, squads/ListSquads.tsx): as filterTasks. */
export function factsMatch(f: TaskFacts, chips: readonly FilterChip[], text: string): boolean {
  if (chips.some((c) => c.neg && chipHit(f, c))) return false;
  const picked = chips.filter((c) => !c.neg);
  if (picked.some((c) => !picked.some((o) => o.kind === c.kind && chipHit(f, o)))) return false;
  return parseQuery(text).every((term) => termHit(f, term).hit !== term.neg);
}

export interface FilterHit {
  task: Task;
  status: TaskListStatus;
  /** Sessions found by their name (shown under the task). */
  sessions: Session[];
}

/**
 * The tasks of `tasks` that match: chips of one kind are either-or, kinds all must hold, a `neg` chip leaves its tasks
 * out; then every typed word. Order is kept.
 */
export function filterTasks(tasks: readonly Task[], world: FilterWorld, chips: readonly FilterChip[], text: string): FilterHit[] {
  const terms = parseQuery(text);
  const kinds = new Map<FilterChip["kind"], FilterChip[]>();
  for (const c of chips) if (!c.neg) kinds.set(c.kind, [...(kinds.get(c.kind) ?? []), c]);
  const out: FilterHit[] = [];
  for (const task of tasks) {
    const f = taskFacts(task, world);
    if ([...kinds.values()].some((list) => !list.some((c) => chipHit(f, c)))) continue;
    if (chips.some((c) => c.neg && chipHit(f, c))) continue;
    const sessions: Session[] = [];
    let ok = true;
    for (const term of terms) {
      const r = termHit(f, term);
      if (term.neg ? r.hit : !r.hit) {
        ok = false;
        break;
      }
      // A session shows under its task only when its name is what was found (not the task's title or project).
      if (!term.neg && r.sessions.length && !(term.field === "any" && term.alts.some((a) => f.title.includes(a) || f.project.includes(a) || f.topic.includes(a)))) {
        for (const s of r.sessions) if (!sessions.includes(s)) sessions.push(s);
      }
    }
    if (ok) out.push({ task, status: f.status, sessions });
  }
  return out;
}

export const hasFilter = (chips: readonly FilterChip[], text: string): boolean => chips.length > 0 || parseQuery(text).length > 0;

/** A suggestion under the box: picking it turns the word being typed into this chip. */
export interface Suggestion {
  chip: FilterChip;
  label: string;
  /** Its path (a project), what it holds (a group). */
  detail: string;
}

/** The chip's name as the box shows it. */
export function chipLabel(chip: FilterChip, world: Pick<FilterWorld, "workspaces" | "topics" | "projectGroups">): string {
  const name =
    chip.kind === "workspace"
      ? (world.workspaces.find((w) => w.id === chip.value)?.name ?? "已删除的项目")
      : chip.kind === "group"
        ? (world.projectGroups.find((g) => g.id === chip.value)?.name ?? "已删除的分组")
        : chip.kind === "topic"
          ? chip.value === "none"
            ? "不属于专题"
            : (world.topics.find((t) => t.id === chip.value)?.title ?? "已删除的专题")
          : `${STATUS_MARKS[chip.value as TaskListStatus] ?? ""} ${STATUS_WORDS[chip.value as TaskListStatus] ?? chip.value}`.trim();
  const kind = chip.kind === "workspace" ? "项目" : chip.kind === "group" ? "分组" : chip.kind === "topic" ? "专题" : "状态";
  return `${chip.neg ? "不要 " : ""}${kind}：${name}`;
}

const sameChip = (a: FilterChip, b: FilterChip) => a.kind === b.kind && a.value === b.value && !!a.neg === !!b.neg;

/** Adds the chip (or flips it when the same one with the other sign is there); one already there stays once. */
export function addChip(chips: readonly FilterChip[], chip: FilterChip): FilterChip[] {
  const rest = chips.filter((c) => !(c.kind === chip.kind && c.value === chip.value));
  return [...rest, chip.neg ? chip : { kind: chip.kind, value: chip.value }];
}

/** A chip there → taken away; else added (the status buttons beside the box). */
export function toggleChip(chips: readonly FilterChip[], chip: FilterChip): FilterChip[] {
  return chips.some((c) => sameChip(c, chip)) ? chips.filter((c) => !sameChip(c, chip)) : addChip(chips, chip);
}

export const hasChip = (chips: readonly FilterChip[], chip: FilterChip): boolean => chips.some((c) => sameChip(c, chip));

/** Whether two filters are the same (a quick tag shows lit). */
export function sameFilter(a: { chips: readonly FilterChip[]; text: string }, b: { chips: readonly FilterChip[]; text: string }): boolean {
  const key = (chips: readonly FilterChip[]) => chips.map((c) => `${c.neg ? "!" : ""}${c.kind}:${c.value}`).sort().join("\n");
  return key(a.chips) === key(b.chips) && a.text.trim().replace(/\s+/g, " ") === b.text.trim().replace(/\s+/g, " ");
}

/**
 * Suggestions for the last word being typed: projects (with their path), project groups, topics and statuses whose
 * name (or a project's path) holds it. A word starting with `!` suggests the chip that leaves it out.
 */
export function suggest(word: string, world: Pick<FilterWorld, "workspaces" | "topics" | "projectGroups">, chips: readonly FilterChip[] = [], limit = 8): Suggestion[] {
  let w = word.trim();
  const neg = /^[!！]/.test(w);
  if (neg) w = w.slice(1);
  let only: "project" | "topic" | "status" | null = null;
  for (const [re, f] of PREFIXES) {
    if (re.test(w)) {
      only = f;
      w = w.replace(re, "");
      break;
    }
  }
  const q = w.toLowerCase();
  if (!q && !only) return [];
  const out: Suggestion[] = [];
  const push = (chip: FilterChip, label: string, detail: string) => {
    const c = neg ? { ...chip, neg: true } : chip;
    if (!hasChip(chips, c)) out.push({ chip: c, label, detail });
  };
  if (!only || only === "project") {
    for (const ws of world.workspaces) if (!ws.archivedAt && !isCommon(ws) && (ws.name.toLowerCase().includes(q) || slash(ws.path).includes(slash(q)))) push({ kind: "workspace", value: ws.id }, ws.name, ws.path);
    for (const g of world.projectGroups) if (g.name.toLowerCase().includes(q)) push({ kind: "group", value: g.id }, g.name, `项目分组 · ${g.workspaceIds.length} 个项目`);
  }
  if (!only || only === "topic") {
    for (const t of world.topics) if (!t.archivedAt && t.title.toLowerCase().includes(q)) push({ kind: "topic", value: t.id }, t.title, "专题");
    if ("无不属于专题none".includes(q) || q === "") push({ kind: "topic", value: "none" }, "不属于专题", "专题");
  }
  if (!only || only === "status") {
    for (const [s, name] of Object.entries(STATUS_WORDS) as Array<[TaskListStatus, string]>) if (name.includes(q) || s.startsWith(q)) push({ kind: "status", value: s }, `${STATUS_MARKS[s]} ${name}`, "状态");
  }
  return out.slice(0, limit);
}

/** The one place a filter of a single project or topic chip names (the left column lights that row). */
export function scopeOfChips(chips: readonly FilterChip[], text: string): { kind: "all" } | { kind: "workspace" | "topic"; id: string } {
  if (chips.length === 1 && !chips[0]!.neg && !parseQuery(text).length) {
    const c = chips[0]!;
    if (c.kind === "workspace") return { kind: "workspace", id: c.value };
    if (c.kind === "topic" && c.value !== "none") return { kind: "topic", id: c.value };
  }
  return { kind: "all" };
}
