import { useEffect, useState } from "react";
import { DESK_CAPABILITIES, DESK_CAPABILITY_LABEL, SQUAD_BACKGROUND_MAX, SQUAD_TEMPLATE_DIR, type DeskCapability, type DeskSquads, type ModelProfile, type NewSessionInput, type Session, type SquadStartInput, type SquadView, type Task } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Modal } from "../lib/Modal.js";
import { SessionSetupFields, useSessionSetup } from "../sessionpick/SessionSetup.js";
import { ModeMark } from "../squads/ModeMark.js";
import { useSquads } from "./SquadsPanel.js";

// 人起小队 (R3-4 第二批, 2026-12-04, plans/desk-squads.md): before, only the 调度 could (desk_squad_start); now the person
// can too, in three places — the task page's session menu (设为领队… on the session shown, 起小队… for a new one in this
// task) and the new-task page's 「小队」 row. All three pick a 小队模板 and what its 领队 may do, here; the Host checks the
// rest (POST /api/desk/squads: not in the 调度's task, not a session already leading).

export interface SquadPick {
  template: string;
  grants: DeskCapability[];
  name: string;
  /** 小队背景 (R5-27): goes into the 领队's card only. */
  background: string;
}

/** The templates and the pick, its grants starting from the template's 默认 (its `tools`) each time another is picked. */
export function useSquadPick(link: HostLink, initial?: string) {
  const [data] = useSquads(link);
  const [pick, setPick] = useState<SquadPick | null>(null);
  const usable = data?.templates.filter((t) => !t.error) ?? [];
  useEffect(() => {
    if (pick || !data) return;
    const first = usable.find((t) => t.file === initial || t.name === initial) ?? usable[0];
    if (first) setPick({ template: first.file, grants: first.tools ?? [], name: "", background: "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  const choose = (file: string) => {
    const t = data?.templates.find((x) => x.file === file);
    if (t) setPick((cur) => ({ template: t.file, grants: t.tools ?? [], name: cur?.name ?? "", background: cur?.background ?? "" }));
  };
  const body = (): Pick<SquadStartInput, "template" | "grants" | "name" | "background"> | null =>
    pick ? { template: pick.template, grants: pick.grants, ...(pick.name.trim() ? { name: pick.name.trim() } : {}), ...(pick.background.trim() ? { background: pick.background.trim() } : {}) } : null;
  return { data, pick, setPick, choose, body, usable };
}
export type SquadPicker = ReturnType<typeof useSquadPick>;

/** 模板, 名称, 领队能用: one row each, in the fork-field rows the session dialogs use. */
export function SquadFields({ picker, busy, compact }: { picker: SquadPicker; busy: boolean; compact?: boolean }) {
  const { data, pick, setPick, choose } = picker;
  const template = data?.templates.find((t) => t.file === pick?.template);
  if (!data) return <span className="settings-hint">正在读取小队模板…</span>;
  if (!data.templates.length) return <span className="settings-hint" data-testid="squad-start-none">工作台里还没有小队模板（{SQUAD_TEMPLATE_DIR}/）：先打开一次工作台页面，它会放进两个起步用的。</span>;
  return (
    <>
      <div className="fork-field">
        <span className="fork-label">小队模板</span>
        <div className="squad-start-templates" role="radiogroup" aria-label="小队模板">
          {data.templates.map((t) => (
            <label key={t.file} className={`squad-start-template${t.error ? " bad" : ""}`} title={t.error ? `坏了：${t.error}` : t.brief}>
              <input type="radio" name="squad-template" checked={pick?.template === t.file} disabled={busy || !!t.error} onChange={() => choose(t.file)} data-testid="squad-start-template" data-name={t.name} />
              <span className="squad-start-tname">{t.error ? `✕ ${t.name}` : t.name}</span>
              {!compact && <span className="squad-start-tnote">{t.error ? `坏了：${t.error}` : t.brief}</span>}
            </label>
          ))}
        </div>
      </div>
      <div className="fork-field">
        <span className="fork-label">小队名</span>
        <div>
          <input className="fork-input" aria-label="小队名" value={pick?.name ?? ""} maxLength={40} placeholder={template ? `可不填：叫「${template.name}」` : ""} disabled={busy || !pick} onChange={(e) => pick && setPick({ ...pick, name: e.target.value })} data-testid="squad-start-name" />
        </div>
      </div>
      <div className="fork-field">
        <span className="fork-label">领队能用</span>
        <div>
          <div className="desk-squad-grants" role="group" aria-label="领队能用的派活工具">
            {DESK_CAPABILITIES.map((c) => (
              <label key={c} className="desk-squad-grant">
                <input type="checkbox" checked={!!pick?.grants.includes(c)} disabled={busy || !pick} onChange={(e) => pick && setPick({ ...pick, grants: e.target.checked ? [...pick.grants, c] : pick.grants.filter((g) => g !== c) })} data-testid={`squad-start-grant-${c}`} />
                {DESK_CAPABILITY_LABEL[c]}
              </label>
            ))}
          </div>
          {template && <span className="settings-hint">按模板勾好了；队员默认 <ModeMark mode={template.mode ?? "semi"} />。以后在工作台的「小队」里也能改。</span>}
        </div>
      </div>
      <div className="fork-field">
        <span className="fork-label">背景</span>
        <div>
          <BackgroundInput value={pick?.background ?? ""} disabled={busy || !pick} onChange={(background) => pick && setPick({ ...pick, background })} testId="squad-start-background" />
        </div>
      </div>
    </>
  );
}

/** 小队背景 (R5-27, 2026-12-13): what the 小队 is for; only its 领队 reads it, in its role card. */
export function BackgroundInput({ value, disabled, onChange, testId, rows = 2 }: { value: string; disabled?: boolean; onChange(v: string): void; testId: string; rows?: number }) {
  return <textarea className="fork-input new-session-text" rows={rows} aria-label="小队背景" value={value} maxLength={SQUAD_BACKGROUND_MAX} placeholder="可不写：这个小队主要做什么，比如「日常的 AMO 维护，主要是 bug 修复和新功能开发」。只放进领队的角色卡，以后在小队页能改" disabled={disabled} onChange={(e) => onChange(e.target.value)} data-testid={testId} />;
}

const fail = (err: unknown) => (err instanceof HostApiError ? err.message : String(err));

/** 设为领队…: the session shown leads a new 小队; told now with a line of the person's, or with their next message. */
export function MakeLeadDialog({ link, session, onClose, onDone }: { link: HostLink; session: Session; onClose(): void; onDone(squad: SquadView, told: boolean): void }) {
  const picker = useSquadPick(link);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const leads = picker.data?.squads.find((s) => s.lead.sessionId === session.id);
  async function submit() {
    const body = picker.body();
    if (!body || busy || leads) return;
    setBusy(true);
    setError("");
    try {
      const r = await call(link, "POST /api/desk/squads", {}, { ...body, sessionId: session.id, ...(text.trim() ? { text: text.trim() } : {}) });
      onDone(r.squad, !!text.trim());
    } catch (err) {
      setError(fail(err));
      setBusy(false);
    }
  }
  return (
    <Modal portal className="new-session-dialog squad-start-dialog" labelledBy="squad-lead-title" testId="squad-lead-dialog" busy={busy} onClose={onClose}>
      <div className="fork-head">
        <span className="modal-title" id="squad-lead-title">
          设为领队
        </span>
        <span className="fork-from">会话「{session.title || "新会话"}」</span>
      </div>
      {leads ? (
        <span className="settings-hint" data-testid="squad-lead-already">
          它已经是小队「{leads.name}」的领队了。要改它能用的派活工具，或者归档这个小队，在工作台的「小队」里。
        </span>
      ) : (
        <>
          <SquadFields picker={picker} busy={busy} />
          <div className="fork-field">
            <span className="fork-label">顺带说</span>
            <div>
              <textarea className="fork-input new-session-text" rows={2} aria-label="顺带说" value={text} placeholder="可不写：不写就等你下次在对话里发消息时，连同领队的角色卡一起告诉它" disabled={busy} onChange={(e) => setText(e.target.value)} data-testid="squad-lead-text" />
            </div>
          </div>
        </>
      )}
      {error && (
        <span className="form-error" role="alert" data-testid="squad-start-error">
          {error}
        </span>
      )}
      <div className="fork-actions">
        <span className="settings-hint">它开的会话、派的活都算这个小队；这个任务的主控也换成它。</span>
        <span className="spacer" />
        <button type="button" className="btn-ghost" onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={busy || !picker.pick || !!leads} onClick={() => void submit()} data-testid="squad-lead-go">
          设为领队
        </button>
      </div>
    </Modal>
  );
}

/** 起小队…: a new session in this task's project, the 领队 of a 小队 and its own (R3-25: in no task), its role card ahead of the person's first message. */
export function SquadSessionDialog({ link, task, profiles, onClose, onStarted }: { link: HostLink; task: Task; profiles: readonly ModelProfile[]; onClose(): void; onStarted(squad: SquadView, session: Session): void }) {
  const picker = useSquadPick(link);
  const setup = useSessionSetup({ link, profiles, scope: { task: task.id } });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = setup.ready && !!picker.pick && !!setup.text.trim() && !busy;
  async function submit() {
    const body = picker.body();
    if (!ready || !body) return;
    setBusy(true);
    setError("");
    try {
      const session: NewSessionInput = setup.input();
      const r = await call(link, "POST /api/desk/squads", {}, { ...body, workspaceId: task.workspaceId, session });
      onStarted(r.squad, r.session);
    } catch (err) {
      setError(fail(err));
      setBusy(false);
    }
  }
  return (
    <Modal portal className="new-session-dialog squad-start-dialog" labelledBy="squad-start-title" testId="squad-start-dialog" busy={busy} onClose={onClose}>
      <div className="fork-head">
        <span className="modal-title" id="squad-start-title">
          起小队
        </span>
        <span className="fork-from">开一个会话当领队，和「{task.title}」同一个项目</span>
      </div>
      <SquadFields picker={picker} busy={busy} />
      <SessionSetupFields setup={setup} link={link} profiles={profiles} busy={busy} onSubmit={() => void submit()} autoFocus={false} textLabel="交代领队" textPlaceholder="要写：这个小队做什么。领队的角色卡放在前面一起发给它。Ctrl+Enter 开始" titlePlaceholder="可不填：按交代的第一行起名" />
      {error && (
        <span className="form-error" role="alert" data-testid="squad-start-error">
          {error}
        </span>
      )}
      <div className="fork-actions">
        <span className="settings-hint">领队和它的队员归小队，不进这个任务：从左栏的「小队」里打开。</span>
        <span className="spacer" />
        <button type="button" className="btn-ghost" onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={!ready} onClick={() => void submit()} data-testid="squad-start-go">
          起小队
        </button>
      </div>
    </Modal>
  );
}

/**
 * 新建任务页的「小队」 row (shown with 工作台 on, not in its own tab): 不起 by default; a template picked starts a 小队
 * instead of a task (R3-25), its 领队 the session started, with what it may do ticked below.
 */
export function DraftSquadRow({ picker, on, onToggle, busy }: { picker: SquadPicker; on: boolean; onToggle(on: boolean): void; busy: boolean }) {
  const { data, pick, setPick, choose } = picker;
  if (!data?.templates.length) return null;
  return (
    <>
      <div className="pick-row" role="group" aria-label="小队" data-testid="draft-squad">
        <span className="pick-lab">小队</span>
        <button type="button" className="chip none" aria-pressed={!on} onClick={() => onToggle(false)} data-testid="draft-squad-none">
          不起
        </button>
        {data.templates.map((t) => (
          <button
            key={t.file}
            type="button"
            className="chip"
            aria-pressed={on && pick?.template === t.file}
            disabled={busy || !!t.error}
            title={t.error ? `坏了：${t.error}` : t.brief}
            onClick={() => {
              choose(t.file);
              onToggle(true);
            }}
            data-testid="draft-squad-template"
            data-name={t.name}
          >
            {t.error ? `✕ ${t.name}` : t.name}
          </button>
        ))}
      </div>
      {on && pick && (
        <div className="pick-row draft-squad-grants">
          <span className="pick-lab" />
          <div className="desk-squad-grants" role="group" aria-label="领队能用的派活工具">
            {DESK_CAPABILITIES.map((c) => (
              <label key={c} className="desk-squad-grant">
                <input type="checkbox" checked={pick.grants.includes(c)} disabled={busy} onChange={(e) => setPick({ ...pick, grants: e.target.checked ? [...pick.grants, c] : pick.grants.filter((g) => g !== c) })} data-testid={`draft-squad-grant-${c}`} />
                {DESK_CAPABILITY_LABEL[c]}
              </label>
            ))}
          </div>
          <span className="drawer-note">起的是小队，不建任务：开一个会话当领队，角色卡放在第一句话前面</span>
        </div>
      )}
      {on && pick && (
        <div className="pick-row draft-squad-background">
          <span className="pick-lab">背景</span>
          <BackgroundInput value={pick.background} disabled={busy} onChange={(background) => setPick({ ...pick, background })} testId="draft-squad-background" rows={1} />
        </div>
      )}
    </>
  );
}
