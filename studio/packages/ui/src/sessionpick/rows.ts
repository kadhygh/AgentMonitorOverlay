import { nameLine, pastedRef, projectWorkspaces, type Session, type Task, type Topic, type Workspace } from "@amo-studio/protocol";

// 通用的选会话 / 新建会话 (2026-11-26, plans/cowork.md「通用的选会话 / 新建会话窗口」 — the user: 「需要将创建 session 的一些内容
// 统一一下，然后根据需要弹不同的版本，和不同版本的专属功能，做成组件式」; picking one 「应该能像搜索栏一样找到对话，或者说是贴对话的
// ID」): the rows the pickers list and how a search box finds them. Pure, so the rules are tested without a page.

/** What the pickers read: the workbench's state. */
export interface PickWorld {
  sessions: readonly Session[];
  tasks: readonly Task[];
  workspaces: readonly Workspace[];
  topics: readonly Topic[];
}

export interface SessionRow {
  id: string;
  session: Session;
  task: Task;
  /** The session's name as one line (older names have line breaks, 「gemini优化」第 5 条). */
  name: string;
  taskTitle: string;
  project: string;
  topic: string;
  updatedAt: string;
}

export interface TaskRow {
  id: string;
  task: Task;
  title: string;
  project: string;
  topic: string;
  updatedAt: string;
}

/** A search's outcome: the rows shown, the one a pasted reference named (picked), and a line saying what was recognised. */
export interface Found<R> {
  rows: R[];
  picked: string | null;
  note: string | null;
}

const byNewest = (a: { updatedAt: string }, b: { updatedAt: string }) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);

/** Tasks here that can get a session: not archived, not a remote task's copy. */
const liveTask = (t: Task | undefined): t is Task => !!t && !t.archivedAt && !t.remote;

/**
 * The person's sessions that can take work (a 协作, a handoff): main sessions and branches of live tasks on this computer,
 * not archived, newest first. `keep` narrows it further.
 */
export function sessionRows(world: PickWorld, keep?: (s: Session) => boolean): SessionRow[] {
  const taskOf = new Map(world.tasks.map((t) => [t.id, t]));
  const wsName = new Map(world.workspaces.map((w) => [w.id, w.name]));
  const topicName = new Map(world.topics.map((t) => [t.id, t.title]));
  return world.sessions
    .filter((s) => s.kind !== "sub" && !s.archivedAt && s.writer !== "archived" && s.runtime !== "remote" && s.taskId && liveTask(taskOf.get(s.taskId)) && (!keep || keep(s)))
    .map((s): SessionRow => {
      const task = taskOf.get(s.taskId!)!;
      return { id: s.id, session: s, task, name: nameLine(s.title, "未命名会话"), taskTitle: nameLine(task.title, "未命名任务"), project: wsName.get(task.workspaceId) ?? "", topic: task.topicId ? (topicName.get(task.topicId) ?? "") : "", updatedAt: s.updatedAt };
    })
    .sort(byNewest);
}

/** Tasks a new session can go into: live, on this computer, in a project (not the common space), newest first. */
export function taskRows(world: PickWorld): TaskRow[] {
  const projects = new Map(projectWorkspaces(world.workspaces).map((w) => [w.id, w.name]));
  const topicName = new Map(world.topics.map((t) => [t.id, t.title]));
  return world.tasks
    .filter((t) => liveTask(t) && projects.has(t.workspaceId))
    .map((t): TaskRow => ({ id: t.id, task: t, title: nameLine(t.title, "未命名任务"), project: projects.get(t.workspaceId) ?? "", topic: t.topicId ? (topicName.get(t.topicId) ?? "") : "", updatedAt: t.updatedAt }))
    .sort(byNewest);
}

/** Every word typed is somewhere in the row's texts (case does not matter). */
function matches(texts: readonly string[], query: string): boolean {
  const hay = texts.join("\n").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

/**
 * The search box over sessions: words find them by 任务名、会话名、项目、专题; a pasted 复制会话引用 (or its
 * `studio:<设备号>:<会话id>`, a bare session id) picks that session, a task's number its newest session of that task.
 */
export function findSessions(rows: readonly SessionRow[], query: string): Found<SessionRow> {
  const q = query.trim();
  if (!q) return { rows: [...rows], picked: null, note: null };
  const ref = pastedRef(q);
  if (ref && "sessionId" in ref) {
    const row = rows.find((r) => r.id === ref.sessionId);
    if (row) return { rows: [row], picked: row.id, note: `认出了会话引用：「${row.taskTitle}」里的「${row.name}」` };
    return { rows: [], picked: null, note: `这台电脑上没有能选的会话 ${ref.sessionId}：可能在另一台电脑上、已归档，或是子 agent。` };
  }
  if (ref) {
    const of = rows.filter((r) => r.task.id === ref.taskId);
    if (of.length) return { rows: of, picked: of[0]!.id, note: `认出了任务编号：任务「${of[0]!.taskTitle}」，选了它最近的会话${of.length > 1 ? `（共 ${of.length} 个）` : ""}` };
    return { rows: [], picked: null, note: `没有任务 ${ref.taskId} 里能选的会话。` };
  }
  return { rows: rows.filter((r) => matches([r.name, r.taskTitle, r.project, r.topic], q)), picked: null, note: null };
}

/** The search box over tasks: by 任务名、项目、专题; a pasted task number picks it, a session reference picks its task. */
export function findTasks(rows: readonly TaskRow[], query: string, sessions: readonly Session[] = []): Found<TaskRow> {
  const q = query.trim();
  if (!q) return { rows: [...rows], picked: null, note: null };
  const ref = pastedRef(q);
  if (ref) {
    const taskId = ref.taskId ?? ("sessionId" in ref ? sessions.find((s) => s.id === ref.sessionId)?.taskId : undefined);
    const row = taskId ? rows.find((r) => r.id === taskId) : undefined;
    if (row) return { rows: [row], picked: row.id, note: `认出了${"sessionId" in ref ? "会话引用，选了它的任务" : "任务编号"}：「${row.title}」` };
    return { rows: [], picked: null, note: "这台电脑上没有能放新会话的这个任务：可能在另一台电脑上、已归档，或不在项目里。" };
  }
  return { rows: rows.filter((r) => matches([r.title, r.project, r.topic], q)), picked: null, note: null };
}
