import type { ModelProfile, Session, Task, Topic, Workspace } from "@amo-studio/protocol";
import { isCommon } from "@amo-studio/protocol";

// 工作台's _amo/ (2026-12-02, plans/desk.md; the user: 平台可以提供中间层，为 project 状态做存储): what AMO itself knows, written
// by the Host as AMO changes so the 主控 sees what runs where without asking anything (no MCP: it reads files). Short on
// purpose — it is read before each piece of work is handed out — and without what only the person's screens need.

const WAITING = new Set(["awaiting-approval", "awaiting-answer"]);
const RUNNING = new Set(["running", "awaiting-approval", "awaiting-answer"]);

export interface DeskSnapshotInput {
  workspaces: readonly Workspace[];
  topics: readonly Topic[];
  tasks: readonly Task[];
  sessions: readonly Session[];
  profiles: readonly ModelProfile[];
}

/** A session's model as _amo/ names it (sessions.json, and squads.json's lead and members). */
export function modelOf(s: Session, profiles: readonly ModelProfile[]): string {
  const name = profiles.find((x) => x.id === s.profileId)?.label ?? s.profileId;
  return s.options.model ? `${name} · ${s.options.model}` : name;
}

/** The three files of _amo/, by name. */
export function deskSnapshot(input: DeskSnapshotInput, at = new Date()): Record<string, unknown> {
  const projects = input.workspaces.filter((w) => !w.archivedAt);
  const tasks = input.tasks.filter((t) => !t.archivedAt && !t.remote);
  // A task's, and those without one (a 小队's, or 自由; R3-25): the page opens them in a window. A topic's stay out, as before.
  const live = input.sessions.filter((s) => !s.archivedAt && !s.topicId && s.kind !== "sub");
  const projectName = (id: string) => {
    const w = input.workspaces.find((x) => x.id === id);
    return w ? (isCommon(w) ? "公共" : w.name) : "?";
  };
  const taskOf = new Map(input.tasks.map((t) => [t.id, t]));
  const titleOf = new Map(input.sessions.map((s) => [s.id, s.title]));
  const generatedAt = at.toISOString();
  return {
    "projects.json": {
      generatedAt,
      projects: projects.map((w) => ({
        id: w.id,
        name: isCommon(w) ? "公共" : w.name,
        path: w.path,
        ...(w.description ? { note: w.description } : {}),
        openTasks: tasks.filter((t) => t.workspaceId === w.id).length,
        running: live.filter((s) => s.workspaceId === w.id && RUNNING.has(s.status)).length,
      })),
    },
    "tasks.json": {
      generatedAt,
      tasks: tasks.map((t) => {
        const mine = live.filter((s) => s.taskId === t.id);
        const topic = t.topicId ? input.topics.find((x) => x.id === t.topicId) : undefined;
        return {
          id: t.id,
          title: t.title,
          project: projectName(t.workspaceId),
          ...(topic ? { topic: topic.title } : {}),
          column: t.column,
          ...(t.lead ? { lead: true } : {}),
          sessions: mine.length,
          running: mine.filter((s) => RUNNING.has(s.status)).length,
          waiting: mine.filter((s) => WAITING.has(s.status)).length,
          updatedAt: t.updatedAt,
        };
      }),
    },
    "sessions.json": {
      generatedAt,
      sessions: live.map((s) => ({
        id: s.id,
        title: s.title,
        taskId: s.taskId,
        task: (s.taskId && taskOf.get(s.taskId)?.title) || null,
        ...(s.squadId ? { squadId: s.squadId } : {}),
        project: projectName(s.workspaceId),
        model: modelOf(s, input.profiles),
        status: s.status,
        running: RUNNING.has(s.status),
        ...(s.startedBy ? { startedBy: s.startedBy, startedByTitle: titleOf.get(s.startedBy) ?? null } : {}),
        updatedAt: s.updatedAt,
      })),
    },
  };
}
