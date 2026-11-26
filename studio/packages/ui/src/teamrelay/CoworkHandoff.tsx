import { useMemo, useState } from "react";
import type { CoworkHandoff, ModelProfile, Session, Task, Topic, Workspace } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { useLiveResource } from "../host/live.js";
import { Modal } from "../lib/Modal.js";
import { SessionPickerFields, useSessionPicker } from "../sessionpick/SessionPicker.js";
import { coworkLeadVersion, handoffVersion } from "../sessionpick/versions.js";

/**
 * 转到我的会话 (2026-11-23): the 中转 client on this computer handed a 子会话 to Studio; this asks which session takes it — one
 * of the person's or a new one — then the Host brings that session into the 协作 and gives it the 子会话 in full, and the
 * workbench goes there. Comes forward when one arrives. 开这一方的主控 (2026-11-24, `lead`) asks the same way.
 * 2026-11-26 (plans/cowork.md「通用的选会话 / 新建会话窗口」): the session is picked with sessionpick — 已有的 searched (or a
 * pasted 会话引用), a new one placed (new task in a project and topic, or a task's) and set up like 新会话; before, the 30
 * newest in a drop-down, and only a project and a model for a new one. 主控 defaults to a new one.
 */
export function CoworkHandoffs({ link, tasks, sessions, workspaces, topics, profiles }: { link: HostLink; tasks: readonly Task[]; sessions: readonly Session[]; workspaces: readonly Workspace[]; topics: readonly Topic[]; profiles: readonly ModelProfile[] }) {
  const [handoffs] = useLiveResource<CoworkHandoff[]>(
    {
      load: () => call(link, "GET /api/cowork/handoffs", {}),
      initial: [],
      onEvent: (cur, e) => {
        if (e.type !== "cowork.handoffs.changed") return cur;
        if (e.added) void window.amo?.openInWorkbench?.({ show: true });
        return e.handoffs;
      },
    },
    [link],
  );
  const h = handoffs[0];
  if (!h) return null;
  return <HandoffDialog key={h.threadId} link={link} handoff={h} world={{ tasks, sessions, workspaces, topics }} profiles={profiles} />;
}

function HandoffDialog({ link, handoff: h, world, profiles }: { link: HostLink; handoff: CoworkHandoff; world: { tasks: readonly Task[]; sessions: readonly Session[]; workspaces: readonly Workspace[]; topics: readonly Topic[] }; profiles: readonly ModelProfile[] }) {
  const version = useMemo(() => (h.lead ? coworkLeadVersion(h.coworkTitle) : handoffVersion(h.title)), [h.lead, h.coworkTitle, h.title]);
  const picker = useSessionPicker({ link, world, profiles, version });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (what: "accept" | "dismiss") => {
    const picked = what === "accept" ? picker.picked() : null;
    if (what === "accept" && !picked) return;
    setBusy(true);
    setError(null);
    try {
      if (what === "dismiss") await call(link, "POST /api/cowork/handoff/dismiss", {}, { threadId: h.threadId });
      else await call(link, "POST /api/cowork/handoff/accept", {}, picked!.kind === "new" ? { threadId: h.threadId, start: picked!.target } : { threadId: h.threadId, sessionId: picked!.sessionId });
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      setBusy(false);
    }
  };
  return (
    <Modal className="cowork-dialog spick-dialog" label={h.lead ? "开这一方的主控" : "转到我的会话"} testId="cowork-handoff-dialog" busy={busy} onClose={() => void act("dismiss")}>
      <span className="modal-title">{h.lead ? `在 Studio 里开「${h.coworkTitle}」这一方的主控` : "转到我的会话"}</span>
      <span className="settings-hint">
        {h.lead
          ? `你在 AMO 中转里要在这台电脑上开协作「${h.coworkTitle}」里你这一方的主控。选一个会话当主控（建议新开一个）：它会以主控加入协作，收到目标、已定的事和开着的事项；之后有人 @ 它、有事项在等它时，Studio 把待它处理的送进去。`
          : `你在 AMO 中转里把协作「${h.coworkTitle}」的子会话「${h.title}」（${h.from} 问 ${h.to}）转到了这里。选一个会话接手：它会被拉进这个协作，收到子会话的全文；你和它商量后，可以让它替你回复，也可以自己去回。`}
      </span>
      {/* 邀请 (2026-11-26, 从对话里拉起协作): what whoever brought me in wants; it goes into the 主控's first message. */}
      {h.lead && h.invite && (
        <span className="cowork-invite-line" data-testid="handoff-invite">
          <b>{h.invite.from} 拉你进来时说：</b>
          {h.invite.text}
          <span className="cowork-dim">（这句话和挂在你名下、还开着的事项会一起送给主控）</span>
        </span>
      )}
      <SessionPickerFields picker={picker} link={link} profiles={profiles} busy={busy} onSubmit={() => void act("accept")} testId="handoff" />
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
      <div className="description-dialog-actions">
        <span className="spacer" />
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => void act("dismiss")} data-testid="handoff-dismiss">
          {h.lead ? "不开了" : "不转了"}
        </button>
        <button type="button" className="btn-primary" disabled={busy || !picker.ready} onClick={() => void act("accept")} data-testid="handoff-accept">
          {h.lead ? "开主控" : "转过去"}
        </button>
      </div>
    </Modal>
  );
}
