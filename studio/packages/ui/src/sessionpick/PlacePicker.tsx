import { useCallback, useMemo } from "react";
import { projectWorkspaces, type NewSessionInput, type NewSessionTarget } from "@amo-studio/protocol";
import { lastWorkspace } from "../lib/profiles.js";
import { findTasks, taskRows, type PickWorld, type TaskRow } from "./rows.js";
import { SearchList, TaskRowView } from "./SearchList.js";
import type { McpScope } from "./SessionSetup.js";

// 建在哪 (2026-11-26, plans/cowork.md「通用的选会话 / 新建会话窗口」): a new session goes into a new task — its project, a topic
// if wanted, its name — or into one of the tasks here (searched like the sessions, a pasted task number or session
// reference picks it). The 协作 dialogs use it; the task page's 新会话 has no 建在哪 (the session goes into that task).

export type Place = { kind: "newTask"; workspaceId: string; topicId: string | null; taskTitle: string } | { kind: "inTask"; taskId: string };

/** A new task in the project last used (or the first), no topic, the caller's default name. */
export function initialPlace(world: PickWorld): Place {
  const projects = projectWorkspaces(world.workspaces);
  return { kind: "newTask", workspaceId: projects.find((w) => w.id === lastWorkspace())?.id ?? projects[0]?.id ?? "", topicId: null, taskTitle: "" };
}

export const placeReady = (p: Place): boolean => (p.kind === "newTask" ? !!p.workspaceId : !!p.taskId);

/** Whose MCP the new session is offered. */
export const placeScope = (p: Place): McpScope => (p.kind === "inTask" ? { task: p.taskId } : { workspace: p.workspaceId || null });

/** What the Host takes (NewSessionTarget). */
export function placeTarget(p: Place, session: NewSessionInput): NewSessionTarget {
  if (p.kind === "inTask") return { taskId: p.taskId, session };
  return { workspaceId: p.workspaceId, ...(p.topicId ? { topicId: p.topicId } : {}), ...(p.taskTitle.trim() ? { taskTitle: p.taskTitle.trim() } : {}), session };
}

export function PlacePicker({ world, value, onChange, taskTitlePlaceholder, disabled = false }: { world: PickWorld; value: Place; onChange(p: Place): void; taskTitlePlaceholder: string; disabled?: boolean }) {
  const projects = projectWorkspaces(world.workspaces);
  const topics = world.topics.filter((t) => !t.archivedAt);
  const tasks = useMemo(() => taskRows(world), [world]);
  const find = useCallback((rows: readonly TaskRow[], q: string) => findTasks(rows, q, world.sessions), [world.sessions]);
  // Switching keeps what was picked on the other side for coming back.
  const toNew = () => onChange(value.kind === "newTask" ? value : initialPlace(world));
  const toTask = () => onChange(value.kind === "inTask" ? value : { kind: "inTask", taskId: "" });
  return (
    <div className="fork-field" data-testid="place-picker">
      <span className="fork-label">建在哪</span>
      <div>
        <div className="tray-row" role="group" aria-label="建在哪">
          <button type="button" className="chip" aria-pressed={value.kind === "newTask"} disabled={disabled} onClick={toNew} data-testid="place-new-task">
            新任务
          </button>
          <button type="button" className="chip" aria-pressed={value.kind === "inTask"} disabled={disabled || !tasks.length} title={tasks.length ? undefined : "还没有能放新会话的任务"} onClick={toTask} data-testid="place-in-task">
            已有任务里的新会话
          </button>
        </div>
        {value.kind === "newTask" ? (
          <div className="spick-place-row">
            {projects.length ? (
              <select className="fork-select" value={value.workspaceId} disabled={disabled} onChange={(e) => onChange({ ...value, workspaceId: e.target.value })} aria-label="项目" data-testid="place-workspace">
                {projects.map((w) => (
                  <option key={w.id} value={w.id}>
                    项目：{w.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="settings-hint">还没有项目：先在看板上添加一个项目文件夹。</span>
            )}
            <select className="fork-select" value={value.topicId ?? ""} disabled={disabled} onChange={(e) => onChange({ ...value, topicId: e.target.value || null })} aria-label="专题" data-testid="place-topic">
              <option value="">不放进专题</option>
              {topics.map((t) => (
                <option key={t.id} value={t.id}>
                  专题：{t.title}
                </option>
              ))}
            </select>
            <input className="fork-input" value={value.taskTitle} maxLength={200} disabled={disabled} placeholder={taskTitlePlaceholder} onChange={(e) => onChange({ ...value, taskTitle: e.target.value })} aria-label="任务名" data-testid="place-task-title" />
          </div>
        ) : (
          <SearchList rows={tasks} find={find} value={value.taskId} onPick={(taskId) => onChange({ kind: "inTask", taskId })} renderRow={(r) => <TaskRowView row={r} />} label="任务" placeholder="搜任务名、项目、专题，或贴任务编号、会话引用" testId="place-task" empty="还没有能放新会话的任务" disabled={disabled} limit={12} />
        )}
      </div>
    </div>
  );
}
