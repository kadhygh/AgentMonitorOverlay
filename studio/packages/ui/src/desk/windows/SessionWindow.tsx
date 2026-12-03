import { useEffect } from "react";
import type { StateSnapshot } from "@amo-studio/protocol";
import type { HostLink } from "../../host/client.js";
import { SESSION_LOOK } from "../../lib/status.js";
import { PopThread } from "../../task/PopThread.js";
import { WinBy, WinClose, WinSwitches } from "./WinHead.js";
import type { DeskWinSpec } from "./shell.js";

// A session's conversation in a 工作台窗口 (R3-6 第 2 批, 2026-12-03, plans/done/desk-windows.md): amo.window.open({ session }).
// The page that opened it cannot reach it (no amo in here: nothing typed, read or sent for it); the person works in it
// as on the task page (PopThread: the task page's SessionThread). Head: the session's name, its status, 任务页, the
// opener's switches, ×.

const toWorkbench = (taskId: string, sessionId: string) => void window.amo?.openInWorkbench?.({ taskId, sessionId, show: true });

export function SessionWindow({ link, state, spec, onSet }: { link: HostLink; state: StateSnapshot; spec: DeskWinSpec; onSet(patch: { pin?: boolean; top?: boolean }): void }) {
  const session = state.sessions.find((s) => s.id === spec.session);
  const task = session ? state.tasks.find((t) => t.id === session.taskId) : undefined;
  const name = spec.title || session?.title || "会话";
  useEffect(() => {
    document.title = name;
  }, [name]);
  const look = session ? SESSION_LOOK[session.status] : null;
  const gone = !session || !task ? "这个会话不在了。" : session.archivedAt ? "这个会话归档了。" : "";
  return (
    <div className="desk-win" data-testid="desk-win" data-win-id={spec.id}>
      <div className="desk-win-head titlebar" data-testid="desk-win-head">
        <WinBy spec={spec} />
        <span className="desk-win-title" data-testid="desk-win-title">
          {name}
        </span>
        {look && !gone && (
          <span className="desk-lead-status" style={{ color: look.text }} data-testid="desk-win-status">
            <span className="desk-lead-dot" style={{ background: look.dot }} />
            {look.label}
          </span>
        )}
        {session && task && (
          <button type="button" className="desk-win-btn" onClick={() => toWorkbench(task.id, session.id)} title="在任务页打开：会话列表、侧栏、Review、书签都在那里" data-testid="desk-win-task">
            任务页
          </button>
        )}
        <WinSwitches spec={spec} onSet={onSet} />
        <WinClose />
      </div>
      <div className="desk-win-body thread-col">
        {gone || !session || !task ? (
          <div className="desk-win-empty" data-testid="desk-win-gone">
            {gone}
          </div>
        ) : (
          <PopThread
            key={session.id}
            link={link}
            state={state}
            task={task}
            session={session}
            onJump={(id) => {
              const to = state.sessions.find((s) => s.id === id);
              if (to?.taskId) toWorkbench(to.taskId, id);
            }}
            onForked={(s) => toWorkbench(task.id, s.id)}
          />
        )}
      </div>
    </div>
  );
}
