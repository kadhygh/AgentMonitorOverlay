import { useEffect, useState } from "react";
import type { CoworkJoin, CoworkRoleChoices, Session } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { useLiveResource } from "../host/live.js";
import { Modal } from "../lib/Modal.js";
import { showToast } from "../lib/toast.js";

// 协作 (cowork, 2026-11-23, plans/cowork.md 第 4 步): the Studio end. A session is brought into a 协作 on AMO 中转 from its
// 「更多」 menu (拉进协作…); a line under its bar says which 协作 it is in, how its AI stands there (the state this Host
// reports), its drafts waiting in 中转, 在中转里打开 and 退出. What the 协作 sends comes into the conversation folded as
// one row (chat/OriginMessage.tsx). The whole 协作 is only seen in the 中转 client (the user, 11-23: 第一版只在中转客户端里看
// 协作全貌). 转到我的会话 from the 中转 client asks here which session takes the 子会话 (CoworkHandoffs).

export const COWORK_STATE: Record<CoworkJoin["state"], { mark: string; label: string; hint: string }> = {
  idle: { mark: "✓", label: "待命", hint: "有人 @ 它时马上送进这个会话" },
  busy: { mark: "◐", label: "处理中", hint: "正在跑一轮：@ 它的先排队，这一轮完了再送进来" },
  owner: { mark: "!", label: "等主人", hint: "在等你（审批、提问、草稿，或输入框里有字）：@ 它的先排队，你这边空下来再送进来" },
  offline: { mark: "○", label: "不在线", hint: "会话不在了或已归档" },
};

/** This computer's sessions in 协作, kept current. */
export function useCoworkJoined(link: HostLink | null): CoworkJoin[] {
  const [joined] = useLiveResource<CoworkJoin[]>(
    { load: link ? () => call(link, "GET /api/cowork/joined", {}) : null, initial: [], onEvent: (cur, e) => (e.type === "cowork.joined.changed" ? e.joined : cur) },
    [link],
  );
  return joined;
}

/** Under a session's bar: the 协作 it is in. */
export function CoworkBar({ link, session, joined, onError }: { link: HostLink; session: Session; joined: readonly CoworkJoin[]; onError(text: string): void }) {
  const mine = joined.filter((j) => j.sessionId === session.id);
  const [busy, setBusy] = useState(false);
  const [roleOf, setRoleOf] = useState<CoworkJoin | null>(null);
  if (!mine.length) return null;
  // 让主控现在看一遍 (2026-11-24): the patrol, now, with its whole 待处理 (it waits for the turn when one runs).
  const patrol = async () => {
    try {
      const r = await call(link, "POST /api/pending/patrol", {}, { sessionIds: [session.id] });
      showToast({ text: r.woke.length ? "已经把待处理送进这个会话。" : r.later.length ? "它这一轮做完就把待处理送进去。" : "它现在没有待处理。", testId: "cowork-patrolled" });
    } catch (err) {
      onError(err instanceof HostApiError ? err.message : String(err));
    }
  };
  const leave = async (j: CoworkJoin) => {
    setBusy(true);
    try {
      await call(link, "POST /api/cowork/leave", {}, { sessionId: session.id, coworkId: j.coworkId });
    } catch (err) {
      onError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  // The line opens the 协作 in the AMO 中转 client (2026-11-23, 反向跳转): the Host starts it with --open=cowork:<id>. An
  // older client starts without going there; Studio cannot tell, so the notice does not promise it.
  const open = async (j: CoworkJoin) => {
    try {
      await call(link, "POST /api/cowork/open-in-relay", {}, { target: `cowork:${j.coworkId}` });
      showToast({ text: `正在 AMO 中转里打开协作「${j.coworkTitle}」。`, testId: "cowork-opened" });
    } catch (err) {
      onError(err instanceof HostApiError ? err.message : String(err));
    }
  };
  return (
    <div className="cowork-bar" data-testid="cowork-bar">
      {mine.map((j) => {
        const st = COWORK_STATE[j.state];
        return (
          <span key={j.coworkId} className="cowork-line" data-testid="cowork-line" data-state={j.state}>
            <span className="cowork-mark">协作</span>
            <button type="button" className="cowork-text cowork-open" title={`在 AMO 中转里打开这个协作（这个会话在里面显示为「${j.name}」）`} onClick={() => void open(j)} data-testid="cowork-open">
              「{j.coworkTitle}」{j.ended ? "（已结束）" : ""} · 这个会话的 AI：
              <span className={`cowork-state ${j.state}`} title={st.hint} data-testid="cowork-state">
                {st.mark} {st.label}
              </span>
              {j.queued > 0 && <span className="cowork-dim"> · 排队 {j.queued} 条</span>}
            </button>
            {j.matters && (
              <span className={`cowork-role${j.role ? "" : " unset"}`} title={roleHint(j)} data-testid="cowork-role">
                {roleText(j)}
              </span>
            )}
            {j.matters && j.role !== "worker" && (j.pending ?? 0) > 0 && (
              <span className="cowork-pending" title="它的待处理：@ 它的、在等它的事项、发给它的消息，还没标处理了的。Studio 每 2 分钟看一次，有变化才叫它。" data-testid="cowork-pending">
                待处理 {j.pending}
              </span>
            )}
            {j.matters && j.role !== "worker" && !j.ended && (
              <button type="button" className="btn-ghost small" title="让它现在把待处理看一遍（它在跑时，这一轮做完再送进去）" onClick={() => void patrol()} data-testid="cowork-patrol">
                现在看一遍
              </button>
            )}
            {j.matters && !j.ended && (
              <button type="button" className="btn-ghost small dim" title="改这个会话在协作里的角色：这一方的主控，或某件事项的执行" onClick={() => setRoleOf(j)} data-testid="cowork-role-change">
                {j.role ? "改角色" : "选角色"}
              </button>
            )}
            {j.drafts > 0 && (
              <span className="cowork-drafts" title="「AI 发起 @ 和提问」关着：AI 想 @ 人或开子会话时先存成草稿，在中转里发出或不发" data-testid="cowork-drafts">
                {j.drafts} 条草稿等你确认
              </span>
            )}
            <button type="button" className="btn-ghost small dim" disabled={busy} title="让这个会话离开协作：排队给它的消息不再送进来；以后可以再拉进来" onClick={() => void leave(j)} data-testid="cowork-leave">
              退出
            </button>
          </span>
        );
      })}
      {roleOf && <CoworkRoleDialog link={link} session={session} join={roleOf} onClose={() => setRoleOf(null)} />}
    </div>
  );
}

/** 「主控」「执行 · 事项 3」「未分角色」. */
function roleText(j: CoworkJoin): string {
  if (j.role === "lead") return "主控";
  if (j.role === "worker") return `执行${j.matter ? ` · 事项 ${j.matter.no}` : ""}`;
  return "未分角色";
}

function roleHint(j: CoworkJoin): string {
  if (j.role === "lead") return "这一方的主控：理流程、派活、和你沟通、改它负责的事项的状态。每一方一个。";
  if (j.role === "worker") return `执行会话：只管${j.matter ? `事项 ${j.matter.no}「${j.matter.title}」` : "一件事项"}，在里面贴技术事实，结果交回给主控。`;
  return "角色出现之前拉进来的：权限照旧。点「选角色」给它定成主控或某件事项的执行。";
}

/** The role picker of 改角色 (拉进协作 has its own two steps since 2026-11-26): this side's 主控 (or who already is), or 执行 of one open 事项. */
function RolePicker({ choices, sessionId, role, matter, onRole, onMatter }: { choices: CoworkRoleChoices; sessionId: string; role: "lead" | "worker"; matter: string; onRole(r: "lead" | "worker"): void; onMatter(id: string): void }) {
  const leadTaken = !!choices.lead && choices.lead.sessionId !== sessionId;
  return (
    <div className="cowork-roles" role="radiogroup" aria-label="角色" data-testid="cowork-roles">
      <label className={`cowork-choice${role === "lead" ? " on" : ""}${leadTaken ? " off" : ""}`}>
        <input type="radio" name="cowork-role" checked={role === "lead"} disabled={leadTaken} onChange={() => onRole("lead")} data-testid="cowork-role-lead" />
        <span className="cowork-choice-text">
          <b>这一方的主控</b>
          <span className="cowork-dim">{leadTaken ? `你这一方已经有主控：${choices.lead!.name}。要换，先把它改成执行或让它退出。` : "理流程、派活、和你沟通、改事项状态。每一方一个。"}</span>
        </span>
      </label>
      <label className={`cowork-choice${role === "worker" ? " on" : ""}${choices.openMatters.length ? "" : " off"}`}>
        <input type="radio" name="cowork-role" checked={role === "worker"} disabled={!choices.openMatters.length} onChange={() => onRole("worker")} data-testid="cowork-role-worker" />
        <span className="cowork-choice-text">
          <b>一件事项的执行</b>
          <span className="cowork-dim">{choices.openMatters.length ? "只管这一件：在里面贴技术事实，结果交回给主控。" : "协作里还没有开着的事项。"}</span>
          {role === "worker" && choices.openMatters.length > 0 && (
            <select value={matter} onChange={(e) => onMatter(e.target.value)} aria-label="事项" data-testid="cowork-role-matter">
              {choices.openMatters.map((m) => (
                <option key={m.id} value={m.id}>
                  事项 {m.no}「{m.title}」· {m.status} · {m.side}
                </option>
              ))}
            </select>
          )}
        </span>
      </label>
    </div>
  );
}

/** Reads the role choices of a 协作 (null while loading or on a service without roles). */
function useRoleChoices(link: HostLink, coworkId: string): { choices: CoworkRoleChoices | null; error: string | null } {
  const [choices, setChoices] = useState<CoworkRoleChoices | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setChoices(null);
    setError(null);
    if (!coworkId) return;
    let alive = true;
    call(link, "GET /api/cowork/:id/roles", { id: coworkId }).then(
      (v) => alive && setChoices(v),
      (err: unknown) => alive && setError(err instanceof HostApiError ? err.message : String(err)),
    );
    return () => {
      alive = false;
    };
  }, [link, coworkId]);
  return { choices, error };
}

/** 改角色 / 选角色 of a session already in a 协作. */
function CoworkRoleDialog({ link, session, join, onClose }: { link: HostLink; session: Session; join: CoworkJoin; onClose(): void }) {
  const { choices, error: loadError } = useRoleChoices(link, join.coworkId);
  const [role, setRole] = useState<"lead" | "worker">(join.role === "worker" ? "worker" : "lead");
  const [matter, setMatter] = useState(join.matter?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!choices) return;
    if (role === "lead" && choices.lead && choices.lead.sessionId !== session.id && choices.openMatters.length) setRole("worker");
    if (!matter && choices.openMatters.length) setMatter(choices.openMatters[0]!.id);
  }, [choices]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await call(link, "POST /api/cowork/role", {}, { sessionId: session.id, coworkId: join.coworkId, role, ...(role === "worker" ? { matter } : {}) });
      onClose();
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      setBusy(false);
    }
  };
  return (
    <Modal className="cowork-dialog" label="协作里的角色" testId="cowork-role-dialog" busy={busy} onClose={onClose}>
      <span className="modal-title">「{join.coworkTitle}」里的角色</span>
      <span className="settings-hint">改了之后，下一条消息会带上新的角色说明。</span>
      {!choices && !loadError && <span className="settings-hint">正在读协作…</span>}
      {choices && <RolePicker choices={choices} sessionId={session.id} role={role} matter={matter} onRole={setRole} onMatter={setMatter} />}
      {(error || loadError) && (
        <span className="form-error" role="alert">
          {error || loadError}
        </span>
      )}
      <div className="description-dialog-actions">
        <span className="spacer" />
        <button type="button" className="btn-ghost" onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={busy || !choices || (role === "worker" && !matter)} onClick={() => void save()} data-testid="cowork-role-save">
          保存
        </button>
      </div>
    </Modal>
  );
}


// 拉进协作 and 转到我的会话 / 开这一方的主控 moved to their own files (2026-11-26, the 通用的选会话 parts).
export { CoworkJoinDialog } from "./CoworkJoinDialog.js";
export { CoworkHandoffs } from "./CoworkHandoff.js";
