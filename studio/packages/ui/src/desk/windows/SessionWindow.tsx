import { useEffect, useState } from "react";
import type { Session, StateSnapshot } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../../host/client.js";
import { showToast } from "../../lib/toast.js";
import { SESSION_LOOK } from "../../lib/status.js";
import { PopThread } from "../../task/PopThread.js";
import { SideToggle, useSideShown } from "../../task/SessionSide.js";
import { WinBy, WinClose, WinSwitches } from "./WinHead.js";
import type { DeskWinSpec } from "./shell.js";

// A session's conversation in a 工作台窗口 (R3-6 第 2 批, 2026-12-03, plans/done/desk-windows.md): amo.window.open({ session }).
// The page that opened it cannot reach it (no amo in here: nothing typed, read or sent for it); the person works in it
// as on the task page (PopThread: the task page's SessionThread). Head: the session's name, its status, 任务页, the
// opener's switches, ×. R3-25 (2026-12-07, plans/squad-view.md): the one place a session without a task is worked in (a
// 小队's): no 任务页, so 归档 is here. AMO opens it itself then (openSession.ts), also with the 工作台 off.

/** Not `show: true` (fa6802e6 had it): that only brings the workbench forward, where it is. */
const toWorkbench = (taskId: string | null, sessionId: string) => void window.amo?.openInWorkbench?.({ ...(taskId ? { taskId } : {}), sessionId });

const AT_WORK: ReadonlyArray<Session["status"]> = ["running", "awaiting-approval", "awaiting-answer"];

export function SessionWindow({ link, state, spec, onSet }: { link: HostLink; state: StateSnapshot; spec: DeskWinSpec; onSet(patch: { pin?: boolean; top?: boolean }): void }) {
  const session = state.sessions.find((s) => s.id === spec.session);
  const task = session ? state.tasks.find((t) => t.id === session.taskId) : undefined;
  const name = spec.title || session?.title || "会话";
  useEffect(() => {
    document.title = name;
  }, [name]);
  const [busy, setBusy] = useState(false);
  const [side, setSide] = useSideShown("amo.windowSidebar");
  const [unsent, setUnsent] = useState(0);
  const alone = !!session && !session.taskId && !session.topicId;
  const working = !!session && AT_WORK.includes(session.status);
  async function setArchived(archive: boolean) {
    setBusy(true);
    try {
      await call(link, archive ? "POST /api/sessions/:id/archive" : "POST /api/sessions/:id/unarchive", { id: session!.id });
    } catch (err) {
      showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true });
    } finally {
      setBusy(false);
    }
  }
  const look = session ? SESSION_LOOK[session.status] : null;
  const gone = !session || (session.taskId && !task) ? "这个会话不在了。" : session.archivedAt ? "这个会话归档了。" : "";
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
        {alone && !session.archivedAt && (
          <button type="button" className="desk-win-btn" disabled={busy || working} onClick={() => void setArchived(true)} title={working ? "这一轮还没结束，停下来再归档" : "归档这个会话；以后在 设置 → 数据管理 里能恢复"} data-testid="desk-win-archive">
            归档
          </button>
        )}
        {session && !gone && <SideToggle className="desk-win-btn" on={side} count={unsent} what={task ? "批注，和它任务的进度、清单" : "这个会话的批注，发过的也在"} onToggle={setSide} />}
        <WinSwitches spec={spec} onSet={onSet} />
        <WinClose />
      </div>
      <div className="desk-win-body thread-col">
        {gone || !session ? (
          <div className="desk-win-empty" data-testid="desk-win-gone">
            {gone}
            {alone && session.archivedAt && (
              <button type="button" className="btn-ghost small" disabled={busy} onClick={() => void setArchived(false)} data-testid="desk-win-unarchive">
                恢复
              </button>
            )}
          </div>
        ) : (
          <PopThread
            key={session.id}
            link={link}
            state={state}
            task={task ?? null}
            session={session}
            onJump={(id) => {
              const to = state.sessions.find((s) => s.id === id);
              if (to && !to.topicId) toWorkbench(to.taskId, id);
            }}
            onForked={(s) => toWorkbench(s.taskId, s.id)}
            side={{ open: side, onCount: setUnsent }}
          />
        )}
      </div>
    </div>
  );
}
