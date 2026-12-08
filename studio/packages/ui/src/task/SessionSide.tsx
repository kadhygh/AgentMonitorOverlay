import { useState, type ReactNode } from "react";
import type { Session, StateSnapshot, Task } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { readStored, writeStored } from "../lib/stored.js";
import { AskPanel } from "../collab/MailAsk.js";
import { ChecklistPanel, useChecklist } from "../collab/ChecklistPanel.js";
import { NotesPanel, useTaskNotes } from "../collab/NotesPanel.js";
import { useLocalPending } from "../collab/useInbox.js";
import { AnnotationPanel } from "../review/AnnotationPanel.js";
import { locateAnnotation } from "./locate.js";
import type { SessionData } from "./SessionThread.js";

// The right column beside a conversation: the task page's, and since R4-28 (2026-12-08, the user: 小队没有右侧面板，导致我看不到
// 之前的注释了) the 小队页's and a conversation window's (PopThread).

/** Whether a page's right column shows, remembered per `key`; off until opened. */
export function useSideShown(key: string): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => readStored(key) === "1");
  return [
    on,
    (next) => {
      setOn(next);
      writeStored(key, next ? "1" : "0");
    },
  ];
}

/** 侧栏 in a head; `count`: what waits in the column while it is hidden. */
export function SideToggle({ on, count, what, className = "btn-ghost small", onToggle }: { on: boolean; count: number; what: string; className?: string; onToggle(on: boolean): void }) {
  return (
    <button type="button" className={`${className} sidebar-toggle`} aria-pressed={on} title={on ? "收起侧栏" : `显示侧栏：${what}`} onClick={() => onToggle(!on)} data-testid="sidebar-toggle">
      <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="2" y="2.5" width="12" height="11" rx="1" />
        <path d="M10 2.5v11" />
      </svg>
      侧栏
      {!on && count > 0 && <span className="sidebar-count">{count}</span>}
    </button>
  );
}

/** The column: `header`, then the session's annotations, sent ones too. */
export function SessionSide({ link, session, data, busy, run, header }: { link: HostLink; session: Session | null; data: SessionData; busy: boolean; run<T>(fn: () => Promise<T>): Promise<void>; header?: ReactNode }) {
  return (
    <AnnotationPanel
      header={header}
      annotations={data.annotations}
      busy={busy}
      canSend={!!session && session.writer !== "archived" && session.writer !== "terminal-handoff"}
      onEdit={(id, note) => void run(() => call(link, "PATCH /api/annotations/:id", { id }, { note }))}
      onDelete={(id) => void run(() => call(link, "DELETE /api/annotations/:id", { id }))}
      onPin={(id, pinned) => void run(() => call(link, "PATCH /api/annotations/:id", { id }, { pinned }))}
      onLocate={locateAnnotation}
      refs={data.annotationRefs}
    />
  );
}

/** What is the task's, over the annotations away from its page; what waits for an answer is over the composer there, a 留言 for this very session over the conversation. */
export function TaskSide({ link, state, task, session }: { link: HostLink; state: StateSnapshot; task: Task; session: Session }) {
  const pending = useLocalPending(link, task.id);
  const checklist = useChecklist(link);
  const notes = useTaskNotes(link, task.id);
  return (
    <>
      <AskPanel link={link} names={state} view={{ ...pending, asks: pending.asks.filter((m) => m.to.kind !== "session" || m.to.sessionId !== session.id) }} current={session} />
      <ChecklistPanel link={link} items={checklist.filter((i) => i.taskId === task.id)} sessions={state.sessions} />
      <NotesPanel link={link} taskId={task.id} notes={notes} sessions={state.sessions} />
    </>
  );
}
