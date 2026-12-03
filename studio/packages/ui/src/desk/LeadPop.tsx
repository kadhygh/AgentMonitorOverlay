import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import type { StateSnapshot, Task } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { SESSION_LOOK, needsPerson, taskStatus } from "../lib/status.js";
import { IconX } from "../chat/icons.js";
import type { View } from "../shell/views.js";
import { keepLead, LeadSessionSwitch, LeadThread, readLeadKept, useLeadSession, type LeadKept } from "./LeadBody.js";
import { deskWinShell } from "./windows/shell.js";

// 主控弹窗 (工作台, 测试功能, 2026-12-02, plans/desk.md): the 工作台主控's conversation in a window of its own inside Studio,
// called up from any page by the 「主控」 button beside 「+ 新任务」 or Ctrl J (the user 12-02: 先做出一版自由的对话弹窗，这样
// 相当于我可以随时和你聊). It floats, is moved by its head and sized by its edges, and keeps where it was. Not pinned it
// goes on Esc or a press outside it; pinned it stays until 收起. Only a shell: the conversation, the composer and the
// approval / question / decision cards are the task page's own SessionThread (the user: 核心逻辑和显示…都应该用通用的
// 逻辑，不然的话要改多份儿), wired by PopThread (task/PopThread.tsx), shared with the 工作台窗口. The 主控 task stays a task: the
// list opens its task page, a second door onto the same sessions.
// R3-6 第 2 批 (2026-12-03, plans/done/desk-windows.md; the user: 主控对话改用这套，能拖出 AMO): with Studio's shell, 「主控」 and
// Ctrl J open the 主控对话 as a 工作台窗口 of its own (`_lead`, desk/windows/LeadWindow.tsx) instead; this floating pop is
// kept for when there is none (the UI in a browser, an older shell). Its inside is LeadBody.tsx for both.

const OPEN_EVENT = "amo:desk-lead";
const MIN_W = 360;
const MIN_H = 320;

type Rect = NonNullable<LeadKept["rect"]>;
const readKept = readLeadKept;
const keep = keepLead;
const isRect = (r: unknown): r is Rect => !!r && typeof r === "object" && ["x", "y", "w", "h"].every((k) => typeof (r as Record<string, unknown>)[k] === "number");

/** Inside the window, the head always reachable; at least the smallest size. */
function fit(r: Rect): Rect {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.min(Math.max(r.w, MIN_W), Math.max(MIN_W, vw - 16));
  const h = Math.min(Math.max(r.h, MIN_H), Math.max(MIN_H, vh - 16));
  return { w, h, x: Math.min(Math.max(r.x, 8 - w + 120), vw - 120), y: Math.min(Math.max(r.y, 8), vh - 40) };
}
function firstRect(): Rect {
  const w = 560;
  const h = Math.min(720, window.innerHeight - 140);
  return fit({ x: window.innerWidth - w - 24, y: 104, w, h });
}

/** Opens the 主控弹窗 from elsewhere (the 工作台 page's head, the new-task page once the 主控 is made). */
export function openDeskLead(): void {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT));
}

/**
 * The 主控弹窗's button (for the view bar) and the window itself, while 工作台 is on and its 主控 task is there (`task`);
 * nothing otherwise — no button, no window, no Ctrl J.
 */
export function useDeskLead(world: { link: HostLink; state: StateSnapshot } | null, task: Task | undefined, setView: (view: View) => void): { button: ReactNode; pop: ReactNode } {
  // The 主控对话 window when the shell has it; whether it is showing comes from the shell's window events.
  const shell = deskWinShell();
  const asWindow = !!shell?.lead;
  const [open, setOpenState] = useState(() => !asWindow && !!readKept().pinned && !!readKept().open);
  const [pinned, setPinnedState] = useState(() => !!readKept().pinned);
  const live = !!world && !!task;
  useEffect(() => {
    if (!asWindow) return;
    return shell!.onEvent((e) => {
      if (e.id === "_lead") setOpenState(e.type !== "closed" && e.visible !== false);
    });
  }, [asWindow, shell]);
  const setOpen = (on: boolean) => {
    if (asWindow) {
      const k = readKept();
      void shell!.lead!({ op: on ? "open" : "toggle", pin: !!k.pinned, top: !!k.top });
      return;
    }
    setOpenState(on);
    keep({ open: on });
  };
  const toggle = useRef(() => {});
  toggle.current = () => {
    if (asWindow) {
      const k = readKept();
      void shell!.lead!({ op: "toggle", pin: !!k.pinned, top: !!k.top });
    } else setOpen(!open);
  };

  useEffect(() => {
    if (!live) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "j") return;
      e.preventDefault();
      toggle.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [live]);
  // Heard before the 主控 task is known too: the new-task page asks for it as the task is made.
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);

  if (!world || !task) return { button: null, pop: null };
  const own = world.state.sessions.filter((s) => s.taskId === task.id);
  const status = taskStatus(own);
  const button = (
    <button
      type="button"
      className="btn-ghost desk-lead-toggle"
      aria-pressed={open}
      onClick={() => toggle.current()}
      title="和工作台主控对话（Ctrl J）：在任何页面叫出来，再按一次收起"
      data-lead-toggle
      data-testid="desk-lead-toggle"
    >
      {status && (status === "running" || needsPerson(status)) && <span className="desk-lead-dot" style={{ background: SESSION_LOOK[status].dot }} aria-label={SESSION_LOOK[status].label} />}
      主控
    </button>
  );
  const pop = open && !asWindow ? (
    <LeadPop
      link={world.link}
      state={world.state}
      task={task}
      pinned={pinned}
      onPin={(on) => {
        setPinnedState(on);
        keep({ pinned: on });
      }}
      onClose={() => setOpen(false)}
      setView={setView}
    />
  ) : null;
  return { button, pop };
}

function LeadPop({ link, state, task, pinned, onPin, onClose, setView }: { link: HostLink; state: StateSnapshot; task: Task; pinned: boolean; onPin(on: boolean): void; onClose(): void; setView(view: View): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [rect, setRectState] = useState<Rect>(() => {
    const kept = readKept().rect;
    return isRect(kept) ? fit(kept) : firstRect();
  });
  const rectNow = useRef(rect);
  rectNow.current = rect;
  const setRect = (r: Rect, save: boolean) => {
    setRectState(r);
    if (save) keep({ rect: r });
  };
  useEffect(() => {
    const onResize = () => setRectState((r) => fit(r));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const { sessions, session, pick } = useLeadSession(task, state);

  // Not pinned: Esc, or a press outside it (the 工作台 page's frame takes presses for itself: the focus going into it
  // counts), puts it away — not while a dialog or menu is open over it, nor for the 「主控」 button (that toggles it).
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (pinned) return;
    const overlay = () => !!document.querySelector('[aria-modal="true"], .modal-backdrop, .ctx-menu');
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || overlay()) return;
      const t = e.target as Element | null;
      // Typing in a box elsewhere keeps its own Esc; the composer here lets it put the window away.
      if (t?.closest?.("textarea, input, select, [contenteditable]") && !box.current?.contains(t)) return;
      close.current();
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t?.closest || box.current?.contains(t) || t.closest("[data-lead-toggle], .ctx-menu, .modal-backdrop, [aria-modal='true'], .toaster") || overlay()) return;
      close.current();
    };
    const onBlur = () =>
      window.setTimeout(() => {
        const a = document.activeElement;
        if (a?.tagName === "IFRAME" && !box.current?.contains(a)) close.current();
      }, 0);
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("blur", onBlur);
    };
  }, [pinned]);
  // Opened: straight into the composer.
  useEffect(() => {
    box.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus();
  }, [session?.id]);

  // Moving by the head, sizing by an edge or a corner (`dir`: which of n / s / e / w).
  const drag = (e: ReactMouseEvent, dir: string) => {
    if (e.button !== 0) return;
    if (!dir && (e.target as Element).closest("button, a, input, [role='button']")) return;
    e.preventDefault();
    const start = rectNow.current;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let last = start;
    const move = (m: MouseEvent) => {
      const dx = m.clientX - x0;
      const dy = m.clientY - y0;
      let { x, y, w, h } = start;
      if (!dir) {
        x += dx;
        y += dy;
      } else {
        if (dir.includes("e")) w = Math.max(MIN_W, start.w + dx);
        if (dir.includes("s")) h = Math.max(MIN_H, start.h + dy);
        if (dir.includes("w")) {
          w = Math.max(MIN_W, start.w - dx);
          x = start.x + start.w - w;
        }
        if (dir.includes("n")) {
          h = Math.max(MIN_H, start.h - dy);
          y = start.y + start.h - h;
        }
      }
      last = fit({ x, y, w, h });
      setRect(last, false);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("desk-lead-dragging");
      setRect(last, true);
    };
    document.body.classList.add("desk-lead-dragging");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const openTask = () => {
    setView({ kind: "task", taskId: task.id, ...(session ? { sessionId: session.id } : {}), nav: Date.now() });
    if (!pinned) onClose();
  };
  return (
    <div className={pinned ? "desk-lead-pop pinned" : "desk-lead-pop"} ref={box} role="dialog" aria-label="工作台主控" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }} data-testid="desk-lead">
      <div className="desk-lead-head" onMouseDown={(e) => drag(e, "")} title="拖这里移动">
        <span className="amo-mark" data-mark="lead">主控</span>
        <LeadSessionSwitch sessions={sessions} session={session} pick={pick} />
        <span className="desk-lead-gap" />
        <button type="button" className="btn-ghost small" onClick={openTask} title="在任务页打开：会话列表、侧栏、Review、书签都在那里" data-testid="desk-lead-task">
          任务页
        </button>
        <button type="button" className="btn-ghost small" aria-pressed={pinned} onClick={() => onPin(!pinned)} title={pinned ? "已钉住：换页面、点别处都开着，点 × 才收起。再点取消钉住" : "钉住：换页面、点别处都开着，点 × 才收起"} data-testid="desk-lead-pin">
          {pinned ? "已钉住" : "钉住"}
        </button>
        <button type="button" className="btn-ghost small icon" aria-label="收起" title="收起（Ctrl J）" onClick={onClose} data-testid="desk-lead-close">
          <IconX />
        </button>
      </div>
      <div className="desk-lead-body thread-col">
        <LeadThread link={link} state={state} task={task} session={session} pick={pick} toTask={(taskId, sessionId) => setView({ kind: "task", taskId, sessionId, nav: Date.now() })} />
      </div>
      {["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((d) => (
        <div key={d} className={`desk-lead-edge ${d}`} onMouseDown={(e) => drag(e, d)} aria-hidden />
      ))}
    </div>
  );
}
