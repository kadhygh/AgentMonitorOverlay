import { useState } from "react";
import { taskLeadIn, type Session, type StateSnapshot, type Task } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { readStoredJson, writeStoredJson } from "../lib/stored.js";
import { SESSION_LOOK } from "../lib/status.js";
import { PopThread } from "../task/PopThread.js";
import { openSessionWindow } from "./windows/openSession.js";
import { PopMenu, below, type Anchor } from "../task/TaskHead.js";

// The 主控对话's inside (R3-6 第 2 批, 2026-12-03, plans/done/desk-windows.md): which of the 主控 task's sessions, the switch
// between them, and the conversation (PopThread) — one piece for the 主控对话 window (desk/windows/LeadWindow.tsx) and
// the floating 主控弹窗 (LeadPop.tsx, kept for when there is no shell: the UI in a browser, an older shell).

const KEY = "amo.desk.lead";

/** localStorage amo.desk.lead: the floating pop's place, pin and top (the window's too), the session per 主控 task. */
export interface LeadKept {
  rect?: { x: number; y: number; w: number; h: number };
  pinned?: boolean;
  /** 置顶, for the window (the floating pop has none). */
  top?: boolean;
  /** Pinned and open when the floating pop closed: open again. */
  open?: boolean;
  /** The session last looked at, per 主控 task. */
  session?: Record<string, string>;
}

export function readLeadKept(): LeadKept {
  const v = readStoredJson(KEY);
  return v && typeof v === "object" ? (v as LeadKept) : {};
}
export function keepLead(patch: Partial<LeadKept>): void {
  writeStoredJson(KEY, { ...readLeadKept(), ...patch });
}

/** The task's sessions offered in the switch: its own, not archived, not subagents; the oldest first. */
export const leadSessions = (task: Task, sessions: readonly Session[]) => sessions.filter((s) => s.taskId === task.id && s.kind !== "sub" && !s.archivedAt).sort((a, b) => a.createdAt.localeCompare(b.createdAt));

/** Which session: the one last looked at, else the task's 主控 session, else its first. */
export function useLeadSession(task: Task, state: StateSnapshot): { sessions: Session[]; session: Session | null; pick(id: string): void } {
  const sessions = leadSessions(task, state.sessions);
  const [picked, setPicked] = useState<string | null>(() => readLeadKept().session?.[task.id] ?? null);
  const session = sessions.find((s) => s.id === picked) ?? sessions.find((s) => s.id === taskLeadIn(task, state.sessions)) ?? sessions[0] ?? null;
  const pick = (id: string) => {
    setPicked(id);
    keepLead({ session: { ...readLeadKept().session, [task.id]: id } });
  };
  return { sessions, session, pick };
}

/** 「会话名 ▾」 and its menu of the 主控 task's sessions; then its status. */
export function LeadSessionSwitch({ sessions, session, pick }: { sessions: Session[]; session: Session | null; pick(id: string): void }) {
  const [menu, setMenu] = useState<Anchor | null>(null);
  const look = session ? SESSION_LOOK[session.status] : null;
  return (
    <>
      <button type="button" className="desk-lead-session" onClick={(e) => setMenu(menu ? null : below(e.currentTarget))} title="换一个会话（主控任务的会话）" data-testid="desk-lead-session">
        <span>{session?.title || "会话"}</span>
        <span className="desk-lead-caret" aria-hidden>
          ▾
        </span>
      </button>
      {look && (
        <span className="desk-lead-status" style={{ color: look.text }} data-testid="desk-lead-status">
          <span className="desk-lead-dot" style={{ background: look.dot }} />
          {look.label}
        </span>
      )}
      {menu && (
        <PopMenu at={menu} label="主控的会话" onClose={() => setMenu(null)} testId="desk-lead-menu">
          {sessions.map((s) => (
            <button
              key={s.id}
              type="button"
              role="menuitemradio"
              aria-checked={s.id === session?.id}
              onClick={() => {
                pick(s.id);
                setMenu(null);
              }}
            >
              <span className="desk-lead-dot" style={{ background: SESSION_LOOK[s.status].dot }} />
              {s.title || "会话"}
              <span className="menu-note">{SESSION_LOOK[s.status].label}</span>
            </button>
          ))}
          {!sessions.length && <span className="menu-note">主控任务还没有会话</span>}
        </PopMenu>
      )}
    </>
  );
}

/** The conversation: a session of the 主控 task is shown here; another task's (one it handed work to) goes to `toTask`. */
export function LeadThread({ link, state, task, session, pick, toTask, side }: { link: HostLink; state: StateSnapshot; task: Task; session: Session | null; pick(id: string): void; toTask(taskId: string, sessionId: string): void; side?: { open: boolean; onCount(unsent: number): void } }) {
  if (!session) return <div className="placeholder">主控任务还没有会话：到任务页开一个。</div>;
  return (
    <PopThread
      key={session.id}
      link={link}
      state={state}
      task={task}
      session={session}
      onJump={(id) => {
        const to = state.sessions.find((s) => s.id === id);
        if (to?.taskId === task.id && to.kind !== "sub") pick(id);
        else if (to?.taskId) toTask(to.taskId, id);
        // A 小队's session without a task (a 队员 named over its 领队's composer, R4-14).
        else if (to && !to.topicId) openSessionWindow(id);
      }}
      onForked={(s) => pick(s.id)}
      {...(side ? { side } : {})}
    />
  );
}
