import { useEffect, useState } from "react";
import { REMOTE_SESSION_TITLE_SINCE, type ModelProfile, type NewSessionInput, type SessionOptions } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { activeModel, GONE_MODEL_NOTE, goneModel, modelName, useProfileChoices } from "../lib/choices.js";
import { defaultProfile, rememberProfile, repick } from "../lib/profiles.js";
import { rememberPick, type ModelPick } from "../lib/recents.js";
import { EffortBars, FastToggle, PermissionSegments } from "../chat/pickers.js";
import { ModelRow } from "../newtask/ModelRow.js";
import { PresetChips } from "../newtask/PresetChips.js";
import { useSettings } from "../settings/useSettings.js";
import { McpPick, mcpToSend, useMcpOffer } from "../mcp/McpPick.js";
import { ASK_FIRST_HINT, ASK_FIRST_LABEL } from "../collab/release.js";

// 新会话那一套 (2026-11-26, plans/cowork.md「通用的选会话 / 新建会话窗口」): the setup of a new session — its name, first
// message, model (tiles and the drawer), effort, Fast, permissions, 预设, MCP, 先问 — taken out of the 新会话 dialog
// (2026-11-17) so every place that starts a session (the dialog, 转到我的会话, 开这一方的主控, next 从对话里拉起协作) has the
// same one. `useSessionSetup` keeps the choices; `SessionSetupFields` shows them; the caller puts them into its dialog and
// sends `setup.input()`. A remote task's copy: the models and MCP its computer offers, its permissions that computer's
// 远程设置's; since R6-35 (2026-12-19) also the model type, effort and Fast from that computer's list, when it allows it.

export interface NewSessionRemote {
  /** The computer the task runs on. */
  name: string;
  /** This computer's ids of the models it allows; the first is its default. */
  allowed: readonly string[];
  /** Why no session can start now (offline, revoked…). */
  blocked: string | null;
  /** It lists its MCP (an older Studio does not: greyed, saying what to update to). */
  mcp: boolean;
  /** It takes the session's name (an older Studio names it itself). */
  sessionTitle: boolean;
}

/** Where the MCP offered come from: the task the session goes into, or a new task's project (null: the common folder). */
export type McpScope = { task: string } | { workspace: string | null };

export interface SessionSetup {
  title: string;
  setTitle(v: string): void;
  text: string;
  setText(v: string): void;
  pick: ModelPick;
  /** The model can be picked and nothing blocks starting (the caller adds its own busy). */
  ready: boolean;
  /** What POST …/sessions takes (and NewSessionTarget.session). Remembers the model picked (not for a copy). */
  input(): NewSessionInput;
  /** For the fields. */
  state: ReturnType<typeof useSetupState>;
}

function useSetupState({ link, profiles, remote, scope, init }: { link: HostLink; profiles: readonly ModelProfile[]; remote?: NewSessionRemote | undefined; scope: McpScope; init?: { title?: string; text?: string } | undefined }) {
  const [title, setTitle] = useState(init?.title ?? "");
  const [text, setText] = useState(init?.text ?? "");
  const [pick, setPick] = useState<ModelPick>(() => ({ profileId: remote ? (remote.allowed[0] ?? "") : (defaultProfile(profiles)?.id ?? ""), model: null }));
  const [options, setOptions] = useState<Omit<SessionOptions, "model" | "mcp">>({});
  const [drawer, setDrawer] = useState(false);
  const [morePerms, setMorePerms] = useState(false);
  const [mcpWant, setMcpWant] = useState<Record<string, boolean>>({});
  // 先问 (2026-11-25, plans/mail-release.md): not for a copy's session, which lives on the other computer.
  const [askFirst, setAskFirst] = useState(false);
  const settings = useSettings(link);
  // A model hidden in 设置 → 模型 meanwhile gives way to the default (问题 #14); a remote one no longer allowed there, to its first.
  useEffect(() => {
    if (remote) {
      if (!remote.allowed.includes(pick.profileId)) setPick({ profileId: remote.allowed[0] ?? "", model: null });
      return;
    }
    const next = repick(profiles, pick.profileId);
    if (next !== null) choose({ profileId: next, model: null });
  }, [profiles, pick.profileId, remote?.allowed.join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps
  // A copy's channel: its computer's list (远程选型号, R6-35), `locked` when it cannot be picked from here.
  const { choices } = useProfileChoices(link, pick.profileId);
  const model = choices && choices.models.length && !(remote && choices.locked) ? activeModel(choices, pick.model ? { model: pick.model } : {}) : undefined;
  // The MCP a session of this model would have there (a copy's: read on its computer, through the same route).
  const mcpOk = !remote || remote.mcp;
  const where: Record<string, string> = "task" in scope ? { task: scope.task } : scope.workspace ? { workspace: scope.workspace } : {};
  const whereKey = "task" in scope ? `task ${scope.task}` : `ws ${scope.workspace ?? ""}`;
  const mcp = useMcpOffer(mcpOk && pick.profileId && !remote?.blocked ? () => call(link, "GET /api/mcp/offer", {}, undefined, { ...where, profile: pick.profileId }) : null, `${whereKey} ${pick.profileId}`);
  // Another model (or project) may have another list (Codex: none to pick): what was changed goes.
  useEffect(() => setMcpWant({}), [pick.profileId, whereKey]);

  function choose(next: ModelPick, keep?: Omit<SessionOptions, "model">) {
    setPick(next);
    const { mcp: _mcp, ...rest } = keep ?? {};
    setOptions(rest);
  }
  return { title, setTitle, text, setText, pick, setPick, options, setOptions, drawer, setDrawer, morePerms, setMorePerms, mcpWant, setMcpWant, askFirst, setAskFirst, settings, choices, model, mcpOk, mcp, choose, remote };
}

/** The choices of a new session; `scope` says whose MCP are offered. */
export function useSessionSetup(opts: { link: HostLink; profiles: readonly ModelProfile[]; remote?: NewSessionRemote | undefined; scope: McpScope; init?: { title?: string; text?: string } | undefined }): SessionSetup {
  const st = useSetupState(opts);
  const { remote, pick, options, model, mcp, mcpWant } = st;
  const titleOff = !!remote && !remote.sessionTitle;
  const ready = !!pick.profileId && !remote?.blocked;
  const input = (): NewSessionInput => {
    const send = mcpToSend(mcp, mcpWant);
    const opts: SessionOptions = remote
      ? { ...(model && pick.model ? { model: pick.model } : {}), ...(model && options.effort ? { effort: options.effort } : {}), ...(options.fast !== undefined && model?.fast ? { fast: options.fast } : {}), ...(send ? { mcp: send } : {}) }
      : { ...(pick.model ? { model: pick.model } : {}), ...(options.effort ? { effort: options.effort } : {}), ...(options.fast !== undefined && model?.fast ? { fast: options.fast } : {}), ...(options.permission ? { permission: options.permission } : {}), ...(send ? { mcp: send } : {}) };
    if (!remote) {
      rememberProfile(pick.profileId);
      rememberPick(pick);
    }
    return { profileId: pick.profileId, ...(st.title.trim() && !titleOff ? { title: st.title.trim() } : {}), ...(st.text.trim() ? { text: st.text.trim() } : {}), ...(Object.keys(opts).length ? { options: opts } : {}), ...(st.askFirst && !remote ? { askFirst: true } : {}) };
  };
  return { title: st.title, setTitle: st.setTitle, text: st.text, setText: st.setText, pick, ready, input, state: st };
}

/**
 * 远程选型号 (R6-35, 2026-12-19, the user: 在新开 session 里面选择模型，也要能支持选择具体的渠道、模型类型，还有思考强度):
 * a copy's new session's model type, effort and Fast from its computer's list for the channel picked above — or why
 * they cannot be picked (an older Studio there, or its 远程设置 turned it off: the session runs that computer's default).
 */
function RemoteModelPick({ setup, busy }: { setup: SessionSetup; busy: boolean }) {
  const st = setup.state;
  const { choices, model, options, pick, remote } = st;
  if (!remote || !choices) return null;
  if (choices.locked)
    return (
      <span className="settings-hint" role="note" data-testid="remote-pick-locked">
        {choices.locked}
      </span>
    );
  if (!choices.models.length) return null;
  const gone = goneModel(choices, pick.model ? { model: pick.model } : {});
  return (
    <>
      <div className="tray-row" role="group" aria-label="型号" data-testid="new-session-remote-types">
        {choices.models.map((m) => (
          <button key={m.id} type="button" className="chip" aria-pressed={model?.id === m.id} disabled={busy || !!remote.blocked} title={m.description} onClick={() => st.choose({ profileId: pick.profileId, model: m.id })} data-testid="new-session-remote-type">
            {modelName(m)}
          </button>
        ))}
        {gone && (
          <button type="button" className="chip" aria-pressed="true" disabled title={GONE_MODEL_NOTE} data-testid="gone-model">
            {modelName(gone)}（列表里没有了）
          </button>
        )}
      </div>
      <div className="cbar">
        {model && model.efforts.length > 0 && <EffortBars efforts={model.efforts} value={options.effort ?? null} fallback={model.defaultEffort} onChange={(effort) => st.setOptions((o) => ({ ...o, effort }))} small />}
        <FastToggle fast={model?.fast} value={options.fast} onChange={(fast) => st.setOptions((o) => ({ ...o, fast }))} small />
      </div>
    </>
  );
}

/**
 * The fields, one row each (名称, 第一句话, 模型, 审批, MCP, 留言, 预设). `onSubmit`: Enter in the name, Ctrl+Enter in the first
 * message. The caller can rename the first message's row and its hint (转到我的会话: what goes with the 子会话) and
 * leave out the name (`noTitle`).
 */
export function SessionSetupFields({
  setup,
  link,
  profiles,
  busy,
  onSubmit,
  textLabel = "第一句话",
  textPlaceholder = "可不写：不写就先开着，等你在对话里发消息。Ctrl+Enter 开始",
  titlePlaceholder = "可不填：按第一句话自动起名",
  autoFocus = true,
}: {
  setup: SessionSetup;
  link: HostLink;
  profiles: readonly ModelProfile[];
  busy: boolean;
  onSubmit(): void;
  textLabel?: string;
  textPlaceholder?: string;
  titlePlaceholder?: string;
  autoFocus?: boolean;
}) {
  const st = setup.state;
  const { remote, pick, options, choices, model, mcp } = st;
  const titleOff = !!remote && !remote.sessionTitle;
  const label = (id: string) => profiles.find((p) => p.id === id)?.label ?? id;
  return (
    <>
      <div className="fork-field">
        <span className="fork-label">名称</span>
        <div>
          <input
            className="fork-input"
            aria-label="会话名称"
            value={st.title}
            maxLength={100}
            disabled={titleOff}
            placeholder={titlePlaceholder}
            onChange={(e) => st.setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                onSubmit();
              }
            }}
            data-testid="new-session-title"
            autoFocus={autoFocus}
          />
          {titleOff && <span className="settings-hint">{remote!.name} 上的 Studio 要更新到 {REMOTE_SESSION_TITLE_SINCE} 或更新的版本，才能在这里给新会话起名；现在按那边的规则自动起名。</span>}
        </div>
      </div>
      <div className="fork-field">
        <span className="fork-label">{textLabel}</span>
        <div>
          <textarea
            className="fork-input new-session-text"
            aria-label={textLabel}
            rows={3}
            value={st.text}
            placeholder={textPlaceholder}
            onChange={(e) => st.setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                e.preventDefault();
                onSubmit();
              }
            }}
            data-testid="new-session-text"
          />
        </div>
      </div>
      <div className="fork-field">
        <span className="fork-label">模型</span>
        <div className="new-session-model">
          {remote ? (
            remote.allowed.length === 0 ? (
              <span className="settings-hint">{remote.name} 没有允许远程新开会话的模型：在那台电脑顶栏的「远程」→「远程设置」里勾选。</span>
            ) : (
              <>
                <div className="tray-row" role="group" aria-label="模型">
                  {remote.allowed.map((id) => (
                    <button key={id} type="button" className="chip" aria-pressed={pick.profileId === id} disabled={busy || !!remote.blocked} onClick={() => st.choose({ profileId: id, model: null })} data-testid="new-session-remote-model">
                      {label(id)}
                    </button>
                  ))}
                </div>
                <RemoteModelPick setup={setup} busy={busy} />
                <span className="settings-hint">只列 {remote.name} 允许的模型，在那台电脑上跑、用那边的额度；审批按它的远程设置里定的权限。</span>
              </>
            )
          ) : (
            <>
              <ModelRow link={link} profiles={profiles} pick={pick} onPick={(next) => st.choose(next)} drawer={st.drawer} onToggleDrawer={() => st.setDrawer((v) => !v)} small />
              <div className="cbar">
                {model && model.efforts.length > 0 && <EffortBars efforts={model.efforts} value={options.effort ?? null} fallback={model.defaultEffort} onChange={(effort) => st.setOptions((o) => ({ ...o, effort }))} small />}
                <FastToggle fast={model?.fast} value={options.fast} onChange={(fast) => st.setOptions((o) => ({ ...o, fast }))} small />
              </div>
            </>
          )}
        </div>
      </div>
      {!remote && (
        <div className="fork-field">
          <span className="fork-label">审批</span>
          <div>
            {choices ? (
              <PermissionSegments choices={choices} value={options.permission ?? null} onChange={(permission) => st.setOptions((o) => ({ ...o, permission }))} expanded={st.morePerms} onExpand={() => st.setMorePerms(true)} />
            ) : (
              <span className="settings-hint">正在读取这个模型的选项…</span>
            )}
          </div>
        </div>
      )}
      <div className="fork-field" data-testid="new-session-mcp">
        <span className="fork-label">MCP</span>
        <McpPick {...(remote ? { where: remote.name } : {})} state={mcp} want={st.mcpWant} onWant={st.setMcpWant} old={!st.mcpOk} disabled={busy || !!remote?.blocked} />
      </div>
      {!remote && (
        <div className="fork-field">
          <span className="fork-label">留言</span>
          <label className="new-session-ask" title={ASK_FIRST_HINT}>
            <input type="checkbox" checked={st.askFirst} onChange={(e) => st.setAskFirst(e.target.checked)} data-testid="new-session-ask-first" />
            {ASK_FIRST_LABEL}
          </label>
        </div>
      )}
      {!remote && st.settings?.presets?.length ? <PresetChips presets={st.settings.presets} profiles={profiles} pick={pick} options={options} onPick={(next, keep) => st.choose(next, keep)} /> : null}
      {remote?.blocked && (
        <span className="settings-hint" role="note">
          {remote.blocked}
        </span>
      )}
    </>
  );
}
