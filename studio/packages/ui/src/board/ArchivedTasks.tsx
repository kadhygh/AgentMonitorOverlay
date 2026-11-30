import { useEffect, useRef, useState } from "react";
import { nameLine, taskProject, type ProjectGroup, type Session, type Task, type Topic, type Workspace } from "@amo-studio/protocol";
import { relativeTime } from "../lib/status.js";
import { filterTasks, parseQuery } from "../shell/filter.js";
import type { Scope } from "./Board.js";

// 已归档: archived tasks are never on the board or the list; this lists the ones of the current scope (newest archived
// first) to open them — read-only, with 恢复任务 on their page. 2026-12-01 (plans/done/task-list.md「已归档面板」): the search
// takes the list's writing and finds sessions by name too (subagents included), listed under their task.

export function inScopeArchived(task: Task, scope: Scope): boolean {
  if (!task.archivedAt) return false;
  if (scope.kind === "all") return true;
  if (scope.kind === "topic") return task.topicId === scope.id;
  return task.workspaceId === scope.id;
}

export function ArchivedTasks({
  tasks,
  sessions,
  workspaces,
  topics,
  projectGroups = [],
  scope = { kind: "all" },
  onOpen,
}: {
  tasks: readonly Task[];
  sessions: readonly Session[];
  workspaces: readonly Workspace[];
  topics: readonly Topic[];
  projectGroups?: readonly ProjectGroup[];
  scope?: Scope;
  onOpen(t: Task, sessionId?: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const archived = tasks.filter((t) => inScopeArchived(t, scope)).sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
  const typed = parseQuery(query).length > 0;
  const shown = typed ? filterTasks(archived, { tasks, sessions, workspaces, topics, projectGroups }, [], query) : archived.map((task) => ({ task, sessions: [] as Session[] }));

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  if (!archived.length) return null;
  return (
    <div className="archived-tasks" ref={box}>
      <button type="button" className="archived-open" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="archived-open">
        已归档 {archived.length}
      </button>
      {open && (
        <div className="archived-pop" role="dialog" aria-label="已归档的任务" data-testid="archived-list">
          <input className="field" autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="找任务或会话：名字、项目、路径、专题（写法和列表的筛选框一样）" aria-label="筛选已归档的任务" data-testid="archived-filter" />
          <div className="archived-rows">
            {shown.map(({ task: t, sessions: hits }) => {
              const project = scope.kind === "workspace" ? null : taskProject(t, workspaces)?.name;
              const topic = scope.kind === "topic" || !t.topicId ? null : topics.find((x) => x.id === t.topicId)?.title;
              return (
                <div key={t.id} className="archived-item">
                  <button
                    type="button"
                    className="archived-row"
                    onClick={() => {
                      setOpen(false);
                      onOpen(t);
                    }}
                    data-testid="archived-task"
                  >
                    <span className="archived-title">{t.title}</span>
                    <span className="archived-meta">{[project, topic ? `专题 ${topic}` : "", t.archivedAt ? `${relativeTime(t.archivedAt)}归档` : ""].filter(Boolean).join(" · ")}</span>
                  </button>
                  {hits.slice(0, 5).map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className="archived-row archived-session"
                      onClick={() => {
                        setOpen(false);
                        onOpen(t, s.id);
                      }}
                      data-testid="archived-session"
                    >
                      <span className="archived-title">
                        {s.kind === "main" ? "会话" : "子会话"}：{nameLine(s.title, "新会话")}
                      </span>
                    </button>
                  ))}
                </div>
              );
            })}
            {!shown.length && <span className="archived-empty">没有对得上「{query.trim()}」的任务或会话。</span>}
          </div>
          <span className="archived-hint">打开后只能查看；在任务页点「恢复任务」可放回列表。</span>
        </div>
      )}
    </div>
  );
}
