import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { taskLeadIn, type Session, type StateSnapshot, type Task } from "@amo-studio/protocol";
import { HostApiError, type HostLink } from "../host/client.js";
import { useSettings } from "../settings/useSettings.js";
import { useOpenDecisions } from "../collab/DecisionPanel.js";
import { copyStatus, useRemote } from "../remote/remote.js";
import { showToast } from "../lib/toast.js";
import { readStoredJson, writeStoredJson } from "../lib/stored.js";
import { SESSION_LOOK, needsPerson, taskStatus } from "../lib/status.js";
import { openViewer } from "../viewer/open.js";
import { IconX } from "../chat/icons.js";
import { SessionThread, sessionRuntime, useSessionData } from "../task/SessionThread.js";
import { ForkDialog } from "../task/ForkDialog.js";
import { PopMenu, below, type Anchor } from "../task/TaskHead.js";
import type { PreviewTarget } from "../files/FileLinks.js";
import type { View } from "../shell/views.js";

// 主控弹窗 (工作台, 测试功能, 2026-12-02, plans/desk.md): the 工作台主控's conversation in a window of its own inside Studio,
// called up from any page by the 「主控」 button beside 「+ 新任务」 or Ctrl J (the user 12-02: 先做出一版自由的对话弹窗，这样
// 相当于我可以随时和你聊). It floats, is moved by its head and sized by its edges, and keeps where it was. Not pinned it
// goes on Esc or a press outside it; pinned it stays until 收起. Only a shell: the conversation, the composer and the
// approval / question / decision cards are the task page's own SessionThread (the user: 核心逻辑和显示…都应该用通用的
// 逻辑，不然的话要改多份儿), wired as 脉络's 会话弹窗 window wires it (tracks/RoundApp.tsx). The 主控 task stays a task: the
// list opens its task page, a second door onto the same sessions.

const KEY = "amo.desk.lead";
const OPEN_EVENT = "amo:desk-lead";
const MIN_W = 360;
const MIN_H = 320;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Kept {
  rect?: Rect;
  pinned?: boolean;
  /** Pinned and open when the window closed: open again. */
  open?: boolean;
  /** The session last looked at here, per 主控 task. */
  session?: Record<string, string>;
}

function readKept(): Kept {
  const v = readStoredJson(KEY);
  return v && typeof v === "object" ? (v as Kept) : {};
}
function keep(patch: Partial<Kept>): void {
  writeStoredJson(KEY, { ...readKept(), ...patch });
}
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

/** The task's sessions offered in the switch: its own, not archived, not subagents; the oldest first. */
const leadSessions = (task: Task, sessions: readonly Session[]) => sessions.filter((s) => s.taskId === task.id && s.kind !== "sub" && !s.archivedAt).sort((a, b) => a.createdAt.localeCompare(b.createdAt));

/**
 * The 主控弹窗's button (for the view bar) and the window itself, while 工作台 is on and its 主控 task is there (`task`);
 * nothing otherwise — no button, no window, no Ctrl J.
 */
export function useDeskLead(world: { link: HostLink; state: StateSnapshot } | null, task: Task | undefined, setView: (view: View) => void): { button: ReactNode; pop: ReactNode } {
  const [open, setOpenState] = useState(() => !!readKept().pinned && !!readKept().open);
  const [pinned, setPinnedState] = useState(() => !!readKept().pinned);
  const live = !!world && !!task;
  const setOpen = (on: boolean) => {
    setOpenState(on);
    keep({ open: on });
  };
  const toggle = useRef(() => {});
  toggle.current = () => setOpen(!open);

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
      onClick={() => setOpen(!open)}
      title="和工作台主控对话（Ctrl J）：在任何页面叫出来，再按一次收起"
      data-lead-toggle
      data-testid="desk-lead-toggle"
    >
      {status && (status === "running" || needsPerson(status)) && <span className="desk-lead-dot" style={{ background: SESSION_LOOK[status].dot }} aria-label={SESSION_LOOK[status].label} />}
      主控
    </button>
  );
  const pop = open ? (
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

  // Which session: the one last looked at here, else the task's 主控 session, else its first.
  const sessions = leadSessions(task, state.sessions);
  const [picked, setPickedState] = useState<string | null>(() => readKept().session?.[task.id] ?? null);
  const session = sessions.find((s) => s.id === picked) ?? sessions.find((s) => s.id === taskLeadIn(task, state.sessions)) ?? sessions[0] ?? null;
  const pick = (id: string) => {
    setPickedState(id);
    keep({ session: { ...readKept().session, [task.id]: id } });
  };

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

  const [menu, setMenu] = useState<Anchor | null>(null);
  const openTask = () => {
    setView({ kind: "task", taskId: task.id, ...(session ? { sessionId: session.id } : {}), nav: Date.now() });
    if (!pinned) onClose();
  };
  const look = session ? SESSION_LOOK[session.status] : null;

  return (
    <div className={pinned ? "desk-lead-pop pinned" : "desk-lead-pop"} ref={box} role="dialog" aria-label="工作台主控" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }} data-testid="desk-lead">
      <div className="desk-lead-head" onMouseDown={(e) => drag(e, "")} title="拖这里移动">
        <span className="amo-mark" data-mark="lead">主控</span>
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
      <div className="desk-lead-body thread-col">
        {session ? <LeadThread key={session.id} link={link} state={state} task={task} session={session} onPick={pick} setView={setView} /> : <div className="placeholder">主控任务还没有会话：到任务页开一个。</div>}
      </div>
      {["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((d) => (
        <div key={d} className={`desk-lead-edge ${d}`} onMouseDown={(e) => drag(e, d)} aria-hidden />
      ))}
    </div>
  );
}

/** The session's conversation: the task page's SessionThread, wired as 脉络's 会话弹窗 wires it. */
function LeadThread({ link, state, task, session, onPick, setView }: { link: HostLink; state: StateSnapshot; task: Task; session: Session; onPick(id: string): void; setView(view: View): void }) {
  const settings = useSettings(link);
  const remote = useRemote(link);
  const copy = copyStatus(task, remote);
  const decisions = useOpenDecisions(link);
  const data = useSessionData(link, session.id);
  const [busy, setBusy] = useState(false);
  const showError = (text: string) => showToast({ text, error: true });
  async function run<T>(fn: () => Promise<T>): Promise<void> {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      showError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  const [forking, setForking] = useState<string | null>(null);
  const forkRuntime = sessionRuntime(task, session);
  return (
    <>
      <SessionThread
        link={link}
        task={task}
        session={session}
        sessions={state.sessions}
        tasks={state.tasks}
        workspaces={state.workspaces}
        topics={state.topics}
        profiles={state.profiles}
        settings={settings}
        copy={copy}
        data={data}
        decisions={decisions}
        busy={busy}
        run={run}
        onError={showError}
        // A session of the 主控 task: shown here; another task's (one it handed work to): that task's page.
        onJump={(id) => {
          const to = state.sessions.find((s) => s.id === id);
          if (to?.taskId === task.id && to.kind !== "sub") onPick(id);
          else if (to?.taskId) setView({ kind: "task", taskId: to.taskId, sessionId: id, nav: Date.now() });
        }}
        onForkTurn={(_sessionId, turnId) => setForking(turnId)}
        // No side column here: the viewer shows the file (its changes, when the link was to a diff).
        onPreview={(t: PreviewTarget) => {
          const ws = t.file.workspaceId ?? session.workspaceId;
          openViewer({ path: t.file.path, workspaceId: ws, sessionId: session.id, ...(t.line ? { line: t.line, ...(t.endLine ? { endLine: t.endLine } : {}) } : {}), ...(t.diff ? { mode: "changes" as const } : {}) });
        }}
        shortView
      />
      {forking && (
        <ForkDialog
          link={link}
          session={session}
          profile={state.profiles.find((p) => p.id === session.profileId)}
          turnId={forking}
          {...(copy ? { remote: { name: copy.name, ...(forkRuntime ? { runtime: forkRuntime } : {}), mcp: !!task.remote?.mcp } } : {})}
          onClose={() => setForking(null)}
          onForked={(s) => {
            setForking(null);
            onPick(s.id);
          }}
        />
      )}
    </>
  );
}
