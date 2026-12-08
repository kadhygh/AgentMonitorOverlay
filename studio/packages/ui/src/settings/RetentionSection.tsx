import { useEffect, useState } from "react";
import { CLAUDE_CLEANUP_DEFAULT, DATA_KIND_LABEL, RETENTION_DAYS_MAX, type RetentionEntry, type RetentionPreview, type RetentionSettings, type RetentionState } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { formatBytes } from "../lib/bytes.js";
import { ConfirmDialog } from "../lib/ConfirmDialog.js";
import { formatDay } from "../task/Archived.js";

// 设置 → 数据管理 → 保留时间 (R4-19, 2026-12-08, plans/done/retention.md). Nothing changes until 保存; turning 自动归档 or
// 自动删除 on, or any of the days down, first shows what goes.

/** The days as typed: "" while the person clears the box. */
type Draft = Omit<RetentionSettings, "archiveDays" | "keepDays"> & { archiveDays: string; keepDays: string };

const asDraft = (s: RetentionSettings): Draft => ({ ...s, archiveDays: String(s.archiveDays), keepDays: String(s.keepDays) });
const validDays = (v: string) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= RETENTION_DAYS_MAX;
const reason = (err: unknown) => (err instanceof HostApiError ? err.message : String(err));

function Names({ list, verb, testId }: { list: readonly RetentionEntry[]; verb: string; testId: string }) {
  return (
    <details className="retention-names" data-testid={testId}>
      <summary>看名字</summary>
      <ul>
        {list.map((e) => (
          <li key={e.id}>
            {DATA_KIND_LABEL[e.kind]}「{e.title}」<span className="data-meta">{[e.context, `${formatDay(e.at)} ${verb}`].filter(Boolean).join(" · ")}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function RetentionSection({ link }: { link: HostLink }) {
  const [state, setState] = useState<RetentionState | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [ask, setAsk] = useState<{ next: RetentionSettings; preview: RetentionPreview } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    call(link, "GET /api/retention")
      .then((s) => {
        setState(s);
        setDraft(asDraft(s.settings));
      })
      .catch((err: unknown) => setMessage({ text: reason(err), error: true }));
  }, [link]);

  if (!state || !draft)
    return (
      <section className="settings-section" aria-label="保留时间">
        <span className="settings-heading">保留时间</span>
        <span className={message ? "form-error" : "settings-hint"}>{message?.text ?? "读取中…"}</span>
      </section>
    );

  const was = state.settings;
  const claudeNow = state.claude.days ?? CLAUDE_CLEANUP_DEFAULT;
  const valid = validDays(draft.archiveDays) && validDays(draft.keepDays);
  const next: RetentionSettings = { ...draft, archiveDays: Number(draft.archiveDays), keepDays: Number(draft.keepDays) };
  const changed = JSON.stringify(asDraft(was)) !== JSON.stringify(draft);
  // Claude's value is another one by now (changed elsewhere): said, and 保存 sets it; never by itself.
  const claudeOff = next.claude && !state.claude.problem && state.claude.days !== next.keepDays;
  const dirty = changed || claudeOff;
  const archiving = next.archive && (!was.archive || next.archiveDays < was.archiveDays);
  const removing = next.remove && (!was.remove || next.keepDays < was.keepDays);
  const shortening = claudeOff && next.keepDays < claudeNow;

  const change = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    setMessage(null);
  };

  async function save(settings: RetentionSettings, preview?: RetentionPreview) {
    setBusy(true);
    try {
      const saved = await call(link, "PUT /api/retention", {}, { settings, confirmed: [...(preview?.archive ?? []), ...(preview?.remove ?? [])].map((e) => e.id) });
      setState(saved);
      setDraft(asDraft(saved.settings));
      const doing = [archiving && preview?.archive.length ? `归档 ${preview.archive.length} 个任务` : "", removing && preview?.remove.length ? `删除 ${preview.remove.length} 项` : ""].filter(Boolean);
      setMessage({ text: doing.length ? `已保存，正在后台${doing.join("、")}。` : "已保存" });
    } catch (err) {
      setMessage({ text: reason(err), error: true });
    } finally {
      setAsk(null);
      setBusy(false);
    }
  }

  async function onSave() {
    setMessage(null);
    if (!archiving && !removing && !shortening) return save(next);
    setBusy(true);
    try {
      setAsk({ next, preview: await call(link, "POST /api/retention/preview", {}, { settings: next }) });
    } catch (err) {
      setMessage({ text: reason(err), error: true });
    } finally {
      setBusy(false);
    }
  }

  const days = (key: "archiveDays" | "keepDays", label: string) => (
    <input className="field retention-days" type="number" min={1} max={RETENTION_DAYS_MAX} value={draft[key]} aria-label={label} aria-invalid={!validDays(draft[key])} onChange={(e) => change({ [key]: e.target.value })} data-testid={`retention-${key}`} />
  );

  return (
    <section className="settings-section" aria-label="保留时间" data-testid="retention">
      <span className="settings-heading">保留时间</span>
      <div className="settings-row feature-row">
        <input id="retention-archive" type="checkbox" checked={draft.archive} disabled={busy} onChange={(e) => change({ archive: e.target.checked })} data-testid="retention-archive" />
        <span className="feature-text">
          <span className="settings-label">
            <label htmlFor="retention-archive">自动归档</label> {days("archiveDays", "多少天没动静就归档")} 天没动静的任务
          </span>
          <span className="settings-hint">归档能恢复。在跑的、在等你的、有草稿的、钉住的，还有 loop、值守、小队、协作在用的不归档。</span>
        </span>
      </div>
      <div className="settings-row">
        <span className="settings-label">对话保留 {days("keepDays", "对话保留多少天")} 天</span>
      </div>
      <label className="settings-row feature-row retention-sub">
        <input type="checkbox" checked={draft.claude} disabled={busy} onChange={(e) => change({ claude: e.target.checked })} data-testid="retention-claude" />
        <span className="feature-text">
          <span className="settings-label">Claude Code 也保留这么久</span>
          <span className="settings-hint" data-testid="retention-claude-now">
            {state.claude.problem ? `读不到 Claude 那边现在是几天：${state.claude.file} ${state.claude.problem}。` : `Claude 那边现在是 ${claudeNow} 天${state.claude.days === null ? "（默认）" : ""}${claudeOff && was.claude && !changed ? `，和这里不一样，点「保存」会改成 ${next.keepDays} 天` : ""}${was.claude && !next.claude ? "，关掉后不会改回去" : ""}。`}
            从最后一次对话算，也管你在终端里开的 Claude Code 会话；改短了，Claude 会自己删掉更早的。不管 Claude 桌面版的会话。
          </span>
        </span>
      </label>
      <label className="settings-row feature-row retention-sub">
        <input type="checkbox" checked={draft.remove} disabled={busy} onChange={(e) => change({ remove: e.target.checked })} data-testid="retention-remove" />
        <span className="feature-text">
          <span className="settings-label">自动删除归档满 {draft.keepDays || "?"} 天的任务和会话</span>
          <span className="settings-hint">从归档那天算，删了找不回来。没归档的一直留着；带书签的会话、归档的项目和专题不删。</span>
        </span>
      </label>
      <label className="settings-row feature-row retention-sub">
        <input type="checkbox" checked={draft.records} disabled={busy} onChange={(e) => change({ records: e.target.checked })} data-testid="retention-records" />
        <span className="feature-text">
          <span className="settings-label">彻底删除时，连 Codex、Gemini、DeepSeek 那边的记录一起删</span>
          <span className="settings-hint">自动删的、手动点「彻底删除」的都算，找不回来。关着时只删 Studio 里的。你在终端和 Codex 应用里自己开的会话不碰；Claude Code 的记录由它按天数自己清理。</span>
        </span>
      </label>
      <div className="settings-row">
        <button type="button" className="btn-primary small" disabled={!dirty || !valid || busy} onClick={() => void onSave()} data-testid="retention-save">
          保存
        </button>
        <span className={message?.error || !valid ? "form-error" : "settings-hint"} role={message?.error ? "alert" : "status"} data-testid="retention-message">
          {!valid ? `天数要填 1 到 ${RETENTION_DAYS_MAX} 的整数` : (message?.text ?? (changed ? "有改动，还没保存" : ""))}
        </span>
      </div>
      {ask && (
        <ConfirmDialog title="确认这次的改动？" action="确认并保存" danger={removing || shortening} busy={busy} onCancel={() => setAsk(null)} onConfirm={() => void save(ask.next, ask.preview)} testId="retention-confirm">
          <ul className="confirm-risks">
            {archiving && (
              <li>
                {ask.preview.archive.length ? `现在归档 ${ask.preview.archive.length} 个任务，能恢复。` : "现在没有要归档的任务。"}以后每天检查一次，到期的直接归档。
                {ask.preview.archive.length > 0 && <Names list={ask.preview.archive} verb="最后有动静" testId="retention-archive-names" />}
              </li>
            )}
            {claudeOff && (
              <li>
                Claude 的保留时间从 {claudeNow} 天改成 {next.keepDays} 天，原来的设置文件先备份。{shortening && "比现在短：Claude 会删掉更早的对话记录，终端里开的也算，找不回来。"}
              </li>
            )}
            {removing && (
              <li>
                {ask.preview.remove.length
                  ? `现在彻底删除 ${ask.preview.remove.filter((e) => e.kind === "task").length} 个任务、${ask.preview.sessions} 个会话（${formatBytes(ask.preview.bytes)}），找不回来。`
                  : "现在没有要删的。"}
                {next.records && "它们在 Codex、Gemini、DeepSeek 那边的记录也一起删。"}
                以后每天检查一次，到期的直接删，不再问。
                {ask.preview.remove.length > 0 && <Names list={ask.preview.remove} verb="归档" testId="retention-remove-names" />}
              </li>
            )}
          </ul>
        </ConfirmDialog>
      )}
    </section>
  );
}
