import { useCallback, useEffect, useState } from "react";
import { DESK_CAPABILITIES, DESK_CAPABILITY_LABEL, SQUAD_MODE_LABEL, SQUAD_STATE_LABEL, SQUAD_TEMPLATE_DIR, type DeskCapability, type DeskSquads, type SquadSession, type SquadState, type SquadView } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { onHostEvent, onHostReconnect } from "../host/events.js";
import { Modal } from "../lib/Modal.js";
import { openSessionWindow } from "./windows/openSession.js";

// 小队面板 (R3-4 第一批, 2026-12-03, plans/desk-squads.md). The user (批注 10): AMO 的小队面板保持最简，只做必须由 AMO 管的事
// — tick what each 领队 may do, 归档 and 恢复, see which 小队 there are, a broken 小队模板 in red. Their turns and the
// reports are the 工作台 page's to draw (it reads _amo/squads.json and _amo/reports/), not this panel's. Its 队员 are listed
// since R3-25 (the user 12-07, changing 12-03's 面板上不做队员列表): they are in no task, so this is how they are reached
// when the 工作台 page does not show them — the name and how it stands, a click opens its window, nothing more.

/** The 小队 and templates, read again when _amo/squads.json or a template changed. */
export function useSquads(link: HostLink): [DeskSquads | null, (data: DeskSquads) => void] {
  const [data, setData] = useState<DeskSquads | null>(null);
  const load = useCallback(() => {
    call(link, "GET /api/desk/squads")
      .then(setData)
      .catch(() => setData(null));
  }, [link]);
  useEffect(load, [load]);
  useEffect(() => onHostReconnect(load), [load]);
  useEffect(
    () =>
      onHostEvent((e) => {
        if (e.type === "desk.changed" && e.paths.some((p) => p === "_amo/squads.json" || p.startsWith(`${SQUAD_TEMPLATE_DIR}/`))) load();
      }),
    [load],
  );
  return [data, setData];
}

/** 「小队」 in the 工作台's head: how many, and a mark when a template is broken. */
export function SquadsButton({ link, onOpenTask }: { link: HostLink; onOpenTask(taskId: string, sessionId?: string): void }) {
  const [data, setData] = useSquads(link);
  const [open, setOpen] = useState(false);
  const broken = data?.templates.filter((t) => t.error).length ?? 0;
  return (
    <>
      <button type="button" className="btn-ghost small desk-squads-btn" onClick={() => setOpen(true)} title="有哪些小队、各领队能用哪些派活工具" data-testid="desk-squads-open">
        小队{data?.squads.length ? ` ${data.squads.length}` : ""}
        {broken > 0 && (
          <span className="desk-squads-bad" title={`${broken} 个小队模板坏了`}>
            !
          </span>
        )}
      </button>
      {open && <SquadsDialog link={link} data={data} onData={setData} onOpenTask={(t, s) => (setOpen(false), onOpenTask(t, s))} onClose={() => setOpen(false)} />}
    </>
  );
}

const STATE_DOT: Record<SquadState, string> = { approval: "var(--attention)", asking: "var(--attention)", running: "var(--running)", stuck: "var(--error)", background: "var(--running)", handed: "var(--primary)", idle: "var(--muted-dot)" };
const STATE_TEXT: Record<SquadState, string> = { approval: "var(--attention)", asking: "var(--attention)", running: "var(--running-text)", stuck: "var(--error-text)", background: "var(--running-text)", handed: "var(--text-dim)", idle: "var(--text-dim)" };

/** The 队员 (and, a step in, what they opened): the 事项 each is on, else its title. */
function SquadMembers({ sessions }: { sessions: readonly SquadSession[] }) {
  const byId = new Map(sessions.map((s) => [s.sessionId, s]));
  const depth = (s: SquadSession): number => {
    const up = s.parentId ? byId.get(s.parentId) : undefined;
    return up && up.role !== "lead" ? depth(up) + 1 : 0;
  };
  const rows = sessions.filter((s) => s.role !== "lead");
  if (!rows.length) return null;
  return (
    <ul className="desk-squad-members" aria-label="队员">
      {rows.map((s) => {
        const name = (s.item ?? s.title) || "新会话";
        return (
          <li key={s.sessionId} style={{ paddingLeft: Math.min(depth(s), 3) * 16 }}>
            <button type="button" className="desk-squad-member" onClick={() => openSessionWindow(s.sessionId)} title={s.item && s.title && s.title !== s.item ? `${s.item}\n会话「${s.title}」` : name} data-testid="desk-squad-member" data-session={s.sessionId} data-state={s.state}>
              <span className="desk-squad-mname">{name}</span>
              <span className="desk-squad-mstate" style={{ color: STATE_TEXT[s.state] }}>
                <i aria-hidden="true" style={{ background: STATE_DOT[s.state] }} />
                {SQUAD_STATE_LABEL[s.state]}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function SquadsDialog({ link, data, onData, onOpenTask, onClose }: { link: HostLink; data: DeskSquads | null; onData(data: DeskSquads): void; onOpenTask(taskId: string, sessionId?: string): void; onClose(): void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [ending, setEnding] = useState("");
  // The boxes as ticked, until the Host answers (then its answer).
  const [pending, setPending] = useState<{ id: string; grants: DeskCapability[] } | null>(null);
  const grantsOf = (s: SquadView) => (pending?.id === s.id ? pending.grants : s.grants);

  async function patch(squad: { id: string }, body: { grants?: DeskCapability[]; end?: boolean }) {
    setBusy(squad.id);
    setError("");
    if (body.grants) setPending({ id: squad.id, grants: body.grants });
    try {
      onData(await call(link, "PATCH /api/desk/squads/:id", { id: squad.id }, body));
      setEnding("");
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setPending(null);
      setBusy("");
    }
  }
  // Its own sessions, not those in tasks.
  const ownOf = (s: SquadView) => s.sessions.filter((x) => !x.taskId).length;
  const toggle = (squad: SquadView, c: DeskCapability, on: boolean) => void patch(squad, { grants: on ? [...grantsOf(squad), c] : grantsOf(squad).filter((g) => g !== c) });

  return (
    <Modal portal className="desk-squads-modal" labelledBy="desk-squads-title" testId="desk-squads-dialog" onClose={onClose}>
      <span className="modal-title" id="desk-squads-title">
        小队
      </span>
      <span className="settings-hint">起小队：在任务页会话的「更多」里点「设为领队…」或「起小队…」，在新建任务页选「小队」，或者在主控对话里让调度起。这里管领队能用哪些派活工具、归档和恢复，点队员打开它的会话；每一轮的回报在工作台页面上看。勾选、归档和恢复都记进这个小队的回报里。</span>
      {!data ? (
        <span className="settings-hint">正在读取…</span>
      ) : data.squads.length === 0 ? (
        <span className="desk-squads-none" data-testid="desk-squads-none">
          还没有小队。
        </span>
      ) : (
        <ul className="desk-squads-list">
          {data.squads.map((s) => (
            <li key={s.id} className="desk-squad" data-testid="desk-squad" data-squad={s.id}>
              <div className="desk-squad-head">
                <span className="desk-squad-name">{s.name}</span>
                <code className="desk-squad-template" title="从这个模板起的；模板改了，领队和队员的角色卡跟着变">
                  {s.template}
                </code>
                <span className="spacer" />
                {ending === s.id ? (
                  <>
                    <span className="desk-squad-confirm">{ownOf(s) ? `小队自己的 ${ownOf(s)} 个会话一起归档，以后能恢复` : "会话都在别的任务里，不动；以后能恢复"}</span>
                    <button type="button" className="btn-ghost small" onClick={() => setEnding("")} disabled={busy === s.id}>
                      取消
                    </button>
                    <button type="button" className="btn-danger small" onClick={() => void patch(s, { end: true })} disabled={busy === s.id} data-testid="desk-squad-end-go">
                      归档
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn-ghost small" onClick={() => setEnding(s.id)} disabled={busy === s.id} data-testid="desk-squad-end">
                    归档…
                  </button>
                )}
              </div>
              <div className="desk-squad-lead">
                领队{" "}
                {s.lead.taskId ? (
                  <button type="button" className="link-btn" onClick={() => onOpenTask(s.lead.taskId!, s.lead.sessionId)} title="打开它的任务" data-testid="desk-squad-lead">
                    {s.lead.title}
                  </button>
                ) : (
                  <button type="button" className="link-btn" onClick={() => openSessionWindow(s.lead.sessionId)} title="打开它的会话窗口" data-testid="desk-squad-lead">
                    {s.lead.title}
                  </button>
                )}
                {s.lead.archived && <span className="desk-squad-warn">（已归档）</span>}
                <span className="desk-squad-meta">
                  {[s.lead.project, s.lead.task].filter(Boolean).join(" · ")} · 队员默认{SQUAD_MODE_LABEL[s.mode]} · {s.members} 个队员
                </span>
              </div>
              <SquadMembers sessions={s.sessions} />
              <div className="desk-squad-grants" role="group" aria-label={`小队「${s.name}」的领队能用`}>
                {DESK_CAPABILITIES.map((c) => (
                  <label key={c} className="desk-squad-grant">
                    <input type="checkbox" checked={grantsOf(s).includes(c)} disabled={busy === s.id} onChange={(e) => toggle(s, c, e.target.checked)} data-testid={`desk-squad-grant-${c}`} />
                    {DESK_CAPABILITY_LABEL[c]}
                  </label>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {data && data.archived.length > 0 && (
        <details className="desk-squads-archived" data-testid="desk-squads-archived">
          <summary>已归档 {data.archived.length}</summary>
          <ul>
            {data.archived.map((s) => (
              <li key={s.id} data-testid="desk-squad-archived" data-squad={s.id}>
                <span className="desk-squads-tname">{s.name}</span>
                <span className="desk-squads-tnote">
                  {new Date(s.archivedAt).toLocaleDateString("zh-CN")} 归档{s.sessions ? ` · ${s.sessions} 个会话一起恢复` : ""}
                </span>
                <span className="spacer" />
                <button type="button" className="btn-ghost small" onClick={() => void patch(s, { end: false })} disabled={busy === s.id} data-testid="desk-squad-restore">
                  恢复
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {error && (
        <span className="form-error" role="alert" data-testid="desk-squads-error">
          {error}
        </span>
      )}
      {data && data.templates.length > 0 && (
        <div className="desk-squads-templates">
          <span className="settings-label">模板（工作台的 {SQUAD_TEMPLATE_DIR}/）</span>
          <ul>
            {data.templates.map((t) => (
              <li key={t.file} className={t.error ? "bad" : ""} data-testid="desk-squad-template" data-bad={t.error ? "true" : undefined}>
                <span className="desk-squads-tname">{t.error ? `✕ ${t.name}` : t.name}</span>
                <span className="desk-squads-tnote">{t.error ? `坏了：${t.error}` : t.brief}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="settings-row end">
        <button type="button" className="btn-ghost small" onClick={onClose}>
          关闭
        </button>
      </div>
    </Modal>
  );
}
