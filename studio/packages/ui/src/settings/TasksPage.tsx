import { useEffect, useState } from "react";
import { AUTO_TITLE_DEFAULTS, AUTO_TITLE_EXTRA_MAX, AUTO_TITLE_LOCAL, AUTO_TITLE_MAX_CHARS, isAutoTitleLocal, type AutoTitleSettings, type ModelChannel, type StudioSettings } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { useChannels } from "./ChannelsSection.js";
import { NavSectionsSetting } from "./NavSectionsSetting.js";

// 设置 → 任务 (2026-12-01, plans/done/task-list.md): 显示看板 (the list is the home page; the board's tab can go) and 自动命名
// (a weak model of a channel names a task's session and the task after the first turn; the session's ⋯ has 自动命名).

/** The model a channel answers with when none is written (the Host's ChannelRegistry.directCall picks the same). */
export function channelDefaultModel(c: ModelChannel): string {
  return (c.kind === "dsh" ? (c.model ?? c.models?.[0]) : c.kind === "claude" ? (c.smallModel ?? c.model) : c.model) ?? "";
}

const KIND_NAMES: Record<ModelChannel["kind"], string> = { dsh: "DeepSeek", claude: "Claude", codex: "Codex" };

/** This computer's own logins (2026-12-01, the user: 没看到本机的渠道): what they are called, ask with, and suggest. */
const LOCAL_NAMERS = {
  [AUTO_TITLE_LOCAL.claude]: { label: "本机 Claude Code", model: "haiku", models: ["haiku", "sonnet"], note: "每次起名启动一次本机的 Claude Code（不带工具、不留记录），用你 Claude 订阅的额度，大约 8 秒。" },
  [AUTO_TITLE_LOCAL.codex]: { label: "本机 Codex", model: "列表里第一个 mini 模型", models: [] as string[], note: "每次起名跑一次 codex exec（不留记录、不读你的 config.toml），用你 Codex 登录的额度，大约 10 秒。" },
} as const;

export function TasksPage({ link, settings }: { link: HostLink; settings: StudioSettings | null }) {
  const [error, setError] = useState<string | null>(null);
  const save = async (patch: { showBoard: boolean }): Promise<boolean> => {
    setError(null);
    try {
      await call(link, "PUT /api/settings", {}, patch);
      return true;
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      return false;
    }
  };
  // Shown at once; the Host's settings event confirms it (or the error puts it back).
  const savedBoard = settings?.showBoard ?? true;
  const [showBoard, setShowBoard] = useState(savedBoard);
  useEffect(() => setShowBoard(savedBoard), [savedBoard]);
  return (
    <>
      <section className="settings-section" aria-label="任务列表">
        <span className="settings-heading">任务列表</span>
        <span className="settings-hint">首页是按最近活动排的任务列表。看板保留在「列表」旁边的页签里，不用的话可以关掉。</span>
        <label className="settings-row feature-row">
          <input type="checkbox" checked={showBoard} onChange={(e) => {
              setShowBoard(e.target.checked);
              void save({ showBoard: e.target.checked }).then((ok) => ok || setShowBoard(savedBoard));
            }} data-testid="settings-show-board" />
          <span className="feature-text">
            <span className="settings-label">显示看板</span>
            <span className="settings-hint">关掉后顶上只剩「列表」和「画布」。任务的列照旧跟着会话变，agent 的看板工具不受影响。</span>
          </span>
        </label>
      </section>
      <NavSectionsSetting link={link} saved={settings?.navSections} onError={setError} />
      <AutoTitleSection link={link} saved={settings?.autoTitle ?? AUTO_TITLE_DEFAULTS} onError={setError} />
      {error && (
        <span className="form-error" role="alert" data-testid="tasks-settings-error">
          {error}
        </span>
      )}
    </>
  );
}

function AutoTitleSection({ link, saved, onError }: { link: HostLink; saved: AutoTitleSettings; onError(text: string | null): void }) {
  const [channels] = useChannels(link);
  const [draft, setDraft] = useState<AutoTitleSettings>(saved);
  const [trying, setTrying] = useState(false);
  const [tried, setTried] = useState<{ title: string; ms: number } | { error: string } | null>(null);
  const savedKey = JSON.stringify(saved);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the saved settings by content
  useEffect(() => setDraft(saved), [savedKey]);
  const usable = channels.filter((c) => c.keySaved || c.keyFrom);
  const channel = channels.find((c) => c.id === draft.channelId) ?? null;
  const local = isAutoTitleLocal(draft.channelId) ? LOCAL_NAMERS[draft.channelId] : null;
  const dirty = JSON.stringify(draft) !== savedKey;

  const put = async (patch: Partial<AutoTitleSettings>) => {
    onError(null);
    try {
      await call(link, "PUT /api/settings", {}, { autoTitle: patch });
    } catch (err) {
      onError(err instanceof HostApiError ? err.message : String(err));
      setDraft(saved);
    }
  };
  /** Switches and the channel save at once; the words wait for 保存. */
  const change = (patch: Partial<AutoTitleSettings>, now = false) => {
    setDraft((d) => ({ ...d, ...patch }));
    setTried(null);
    if (now) void put(patch);
  };
  const tryIt = async () => {
    setTrying(true);
    setTried(null);
    try {
      setTried(await call(link, "POST /api/auto-title/try", {}, draft));
    } catch (err) {
      setTried({ error: err instanceof HostApiError ? err.message : String(err) });
    } finally {
      setTrying(false);
    }
  };

  return (
    <section className="settings-section" aria-label="自动命名" data-testid="auto-title-settings">
      <span className="settings-heading">自动命名</span>
      <span className="settings-hint">
        用一个便宜、快的模型给会话和任务起名。会话和任务的名字原来是第一句话的第一行；第一轮结束后，只要名字还是那一行（没人改过），就换成模型起的。会话的 ⋯ 里还有「自动命名」，按最近 3 轮重新起一个。只发文字，每段最多 1500 字。
      </span>
      <label className="settings-row">
        <span className="settings-label">渠道</span>
        <select
          className="field"
          value={draft.channelId ?? ""}
          onChange={(e) => change({ channelId: e.target.value || null, model: null }, true)}
          data-testid="auto-title-channel"
        >
          <option value="">不用（不自动命名）</option>
          <optgroup label="本机（用你已经登录的账号，不用 Key）">
            {Object.entries(LOCAL_NAMERS).map(([id, l]) => (
              <option key={id} value={id}>
                {l.label}
              </option>
            ))}
          </optgroup>
          {usable.length > 0 && (
            <optgroup label="设置 → 模型 里的渠道（直接调接口，更快）">
              {usable.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}（{KIND_NAMES[c.kind]}）
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      {local && <span className="settings-hint" data-testid="auto-title-local-note">{local.note}</span>}
      {!usable.length && !local && <span className="settings-hint">设置 → 模型 里存了 Key 的渠道也会列在这里，直接调接口，比本机的快。</span>}
      {(channel || local) && (
        <>
          <label className="settings-row">
            <span className="settings-label">模型</span>
            <input
              className="field"
              value={draft.model ?? ""}
              placeholder={`默认：${local ? local.model : (channel && channelDefaultModel(channel)) || "渠道自己的"}`}
              list="auto-title-models"
              onChange={(e) => change({ model: e.target.value.trim() || null })}
              data-testid="auto-title-model"
            />
            <datalist id="auto-title-models">
              {(local ? [...local.models] : [...(channel?.models ?? []), channel?.model, channel?.smallModel]).filter((m): m is string => !!m).map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </label>
          <label className="settings-row feature-row">
            <input type="checkbox" checked={draft.afterFirstTurn} onChange={(e) => change({ afterFirstTurn: e.target.checked }, true)} data-testid="auto-title-first-turn" />
            <span className="feature-text">
              <span className="settings-label">第一轮结束后自动命名会话和任务</span>
              <span className="settings-hint">关掉后只在会话的 ⋯ 里手动点「自动命名」时起名。</span>
            </span>
          </label>
          <label className="settings-row feature-row">
            <input type="checkbox" checked={draft.projectPrefix} onChange={(e) => change({ projectPrefix: e.target.checked }, true)} data-testid="auto-title-prefix" />
            <span className="feature-text">
              <span className="settings-label">标题前加项目名</span>
              <span className="settings-hint">起出来是「项目名 · 标题」；公共目录里的任务不加。</span>
            </span>
          </label>
          <label className="settings-row">
            <span className="settings-label">最多几个字</span>
            <input
              className="field"
              type="number"
              min={AUTO_TITLE_MAX_CHARS.min}
              max={AUTO_TITLE_MAX_CHARS.max}
              style={{ width: 80 }}
              value={draft.maxChars}
              onChange={(e) => change({ maxChars: Number(e.target.value) || AUTO_TITLE_DEFAULTS.maxChars })}
              data-testid="auto-title-max"
            />
          </label>
          <label className="settings-row auto-title-extra">
            <span className="settings-label">补充要求</span>
            <textarea
              className="field"
              rows={2}
              maxLength={AUTO_TITLE_EXTRA_MAX}
              value={draft.extra}
              placeholder="可以不填。例如：英文专有名词保留原文；动词开头"
              onChange={(e) => change({ extra: e.target.value })}
              data-testid="auto-title-extra"
            />
          </label>
          <div className="settings-row">
            <button type="button" className="btn-ghost small" disabled={trying} onClick={() => void tryIt()} data-testid="auto-title-try">
              {trying ? "起名中…" : "试一下"}
            </button>
            {dirty && (
              <button type="button" className="btn-primary small" onClick={() => void put(draft)} data-testid="auto-title-save">
                保存
              </button>
            )}
            {tried && (
              <span className={"error" in tried ? "form-error" : "settings-hint"} data-testid="auto-title-result">
                {"error" in tried ? tried.error : `「${tried.title}」 · ${(tried.ms / 1000).toFixed(1)} 秒（用一段示例对话起的，没有保存）`}
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
}
