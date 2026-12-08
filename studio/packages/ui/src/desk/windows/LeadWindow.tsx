import { useEffect, useRef, useState } from "react";
import type { DeskInfo, StateSnapshot, Task } from "@amo-studio/protocol";
import type { HostLink } from "../../host/client.js";
import { SideToggle, useSideShown } from "../../task/SessionSide.js";
import { keepLead, LeadSessionSwitch, LeadThread, readLeadKept, useLeadSession } from "../LeadBody.js";
import { WinClose, WinSwitches } from "./WinHead.js";
import { deskWinShell, type DeskWinSpec } from "./shell.js";

// The 主控对话 as a 工作台窗口 of its own (`_lead`, R3-6 第 2 批, 2026-12-03, plans/done/desk-windows.md; the user: 主控对话
// （Ctrl J）改用这套，能拖出 AMO). AMO opens it, so AMO decides its head: 「主控」, the session switch, its status, 任务页,
// 钉住, 置顶, ×. Pin and top are remembered for next time (localStorage amo.desk.lead, shared with the workbench). Ctrl J
// here puts it away as in the workbench; not pinned, a press back in AMO hides it (the shell).

const toWorkbench = (taskId: string, sessionId?: string) => void window.amo?.openInWorkbench?.({ taskId, ...(sessionId ? { sessionId } : {}) });

export function LeadWindow({ link, state, info, spec, onSet }: { link: HostLink; state: StateSnapshot; info: DeskInfo | null; spec: DeskWinSpec; onSet(patch: { pin?: boolean; top?: boolean }): void }) {
  const task = info?.taskId ? state.tasks.find((t) => t.id === info.taskId && !t.archivedAt) : undefined;
  useEffect(() => {
    document.title = "主控";
  }, []);
  // Ctrl J puts it away; so does Esc while not pinned (as the floating pop's), not while a dialog or menu takes it.
  const pinned = useRef(spec.pin);
  pinned.current = spec.pin;
  useEffect(() => {
    const away = () => {
      const k = readLeadKept();
      void deskWinShell()?.lead?.({ op: "toggle", pin: !!k.pinned, top: !!k.top });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pinned.current && !e.defaultPrevented && !document.querySelector('[aria-modal="true"], .modal-backdrop, .ctx-menu, [role="menu"]')) return away();
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "j") return;
      e.preventDefault();
      away();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const set = (patch: { pin?: boolean; top?: boolean }) => {
    keepLead({ ...(patch.pin !== undefined ? { pinned: patch.pin } : {}), ...(patch.top !== undefined ? { top: patch.top } : {}) });
    onSet(patch);
  };
  return (
    <div className="desk-win desk-lead-win" data-testid="desk-win" data-win-id={spec.id}>
      {task ? (
        <LeadInside link={link} state={state} task={task} spec={spec} onSet={set} />
      ) : (
        <>
          <div className="desk-win-head titlebar">
            <span className="amo-mark" data-mark="lead">
              主控
            </span>
            <span className="desk-win-title" />
            <WinClose title="收起（Ctrl J）" />
          </div>
          <div className="desk-win-empty">还没有工作台主控：在「工作台」页面新建一个。</div>
        </>
      )}
    </div>
  );
}

function LeadInside({ link, state, task, spec, onSet }: { link: HostLink; state: StateSnapshot; task: Task; spec: DeskWinSpec; onSet(patch: { pin?: boolean; top?: boolean }): void }) {
  const { sessions, session, pick } = useLeadSession(task, state);
  const body = useRef<HTMLDivElement>(null);
  const [side, setSide] = useSideShown("amo.windowSidebar");
  const [unsent, setUnsent] = useState(0);
  // Opened (or another session picked): straight into the composer.
  useEffect(() => {
    body.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus();
  }, [session?.id]);
  return (
    <>
      <div className="desk-win-head titlebar" data-testid="desk-win-head">
        <span className="amo-mark" data-mark="lead">
          主控
        </span>
        <LeadSessionSwitch sessions={sessions} session={session} pick={pick} />
        <span className="desk-lead-gap" />
        <button type="button" className="desk-win-btn" onClick={() => toWorkbench(task.id, session?.id)} title="在任务页打开：会话列表、侧栏、Review、书签都在那里" data-testid="desk-lead-task">
          任务页
        </button>
        {session && <SideToggle className="desk-win-btn" on={side} count={unsent} what="批注、任务的进度和清单" onToggle={setSide} />}
        <WinSwitches spec={spec} onSet={onSet} />
        <WinClose title="收起（Ctrl J）" />
      </div>
      <div className="desk-win-body thread-col" ref={body}>
        <LeadThread link={link} state={state} task={task} session={session} pick={pick} toTask={(taskId, sessionId) => toWorkbench(taskId, sessionId)} side={{ open: side, onCount: setUnsent }} />
      </div>
    </>
  );
}
