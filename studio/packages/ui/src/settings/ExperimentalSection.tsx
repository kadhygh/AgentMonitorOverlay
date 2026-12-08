import { useEffect, useState } from "react";
import { EXPERIMENTAL_FEATURES, type ExperimentalFeature, type StateSnapshot } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { useDesk } from "../desk/useDesk.js";
import { DeskFolderRow } from "../desk/DeskFolder.js";

// 设置 → 测试功能 (2026-11-01, the user: 设置里加个测试功能页，这个功能加个开关): features still being tried out, each
// off until turned on. Kept by the Host like 功能, so both windows follow the settings event; but the list here is the
// ones turned on (功能's is the ones turned off).
//
// R4-10 (2026-12-08, the user: 设置界面有点乱了，稍微分几组，然后测试功能单独分一组): a group of its own in the left column —
// 总览 (a line and a switch each), and a page for each one that is on: all it does, its switch, its own settings. One
// that is off is read about from 总览. An option of a feature (EXPERIMENTAL_FEATURES rows whose `parent` it is, 2026-11-15)
// is on that feature's page and counts only while it is on.

type Row = (typeof EXPERIMENTAL_FEATURES)[number];

/** In 总览 and the left column (the user agreed to this order; the Host keeps its own for what it stores). One not named here comes last. */
const ORDER: readonly ExperimentalFeature[] = ["tracks", "whiteboard", "review-progress", "agy", "desk", "panorama"];
const place = (f: Row) => (ORDER.includes(f.id) ? ORDER.indexOf(f.id) : ORDER.length);
export const EXPERIMENTAL_PAGES: readonly Row[] = EXPERIMENTAL_FEATURES.filter((f) => !f.parent).sort((a, b) => place(a) - place(b));

/** Its name in the left column, without what stands in brackets (「Gemini（Antigravity）」). */
export const shortLabel = (f: Row): string => f.label.replace(/（.*$/, "");

/** The switches, for the pages and the left column alike: shown at once; the Host's settings event confirms it (or the error puts it back). */
export function useExperimental(link: HostLink, on: readonly ExperimentalFeature[]) {
  const [shown, setShown] = useState<readonly ExperimentalFeature[]>(on);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = on.join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the list by content
  useEffect(() => setShown(on), [key]);

  async function toggle(id: ExperimentalFeature, next: boolean) {
    const list = next ? [...shown.filter((x) => x !== id), id] : shown.filter((x) => x !== id);
    setShown(list);
    setBusy(true);
    setError(null);
    try {
      await call(link, "PUT /api/settings", {}, { experimentalFeatures: list });
    } catch (err) {
      setShown(on);
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return { on, shown, busy, error, toggle, clearError: () => setError(null) };
}
type Switches = ReturnType<typeof useExperimental>;

const Stage = ({ f }: { f: Row }) =>
  f.stage === "dev" ? (
    <span className="settings-tag feature-stage" data-testid={`experimental-${f.id}-stage`}>
      开发中
    </span>
  ) : null;

const Failed = ({ switches }: { switches: Switches }) =>
  switches.error ? (
    <span className="form-error" role="alert">
      {switches.error}
    </span>
  ) : null;

function Check({ f, switches, label, hint, off = false, stage = true }: { f: Row; switches: Switches; label: string; hint?: string; off?: boolean; stage?: boolean }) {
  return (
    <label className={off ? "settings-row feature-row off" : "settings-row feature-row"}>
      <input type="checkbox" checked={switches.shown.includes(f.id)} disabled={switches.busy || off} onChange={(e) => void switches.toggle(f.id, e.target.checked)} data-testid={`experimental-${f.id}`} />
      <span className="feature-text">
        <span className="settings-label">
          {label}
          {stage && <Stage f={f} />}
        </span>
        {hint && <span className="settings-hint">{hint}</span>}
      </span>
    </label>
  );
}

/** 总览: a line each, with its switch; 详情 opens its page, on or off. */
export function ExperimentalSection({ switches, onOpen }: { switches: Switches; onOpen(id: ExperimentalFeature): void }) {
  return (
    <section className="settings-section" aria-label="测试功能">
      <span className="settings-heading">测试功能</span>
      <span className="settings-hint">还在试的新功能，默认都关着。打开后入口才出现，左边也多出它自己的一页；用着别扭、出错可以随时关掉，关掉不影响任务和会话的数据。</span>
      {EXPERIMENTAL_PAGES.map((f) => {
        const tried = EXPERIMENTAL_FEATURES.filter((o) => o.parent === f.id && switches.shown.includes(o.id)).length;
        return (
          <div key={f.id} className="feature-line">
            <Check f={f} switches={switches} label={f.label} hint={f.brief ?? f.hint} />
            <button type="button" className="btn-ghost small" onClick={() => onOpen(f.id)} aria-label={`${f.label}的详情`} title={`${f.label}：完整的说明和它自己的设置`} data-testid={`experimental-${f.id}-open`}>
              详情{tried ? ` · 开了 ${tried} 项` : ""} ›
            </button>
          </div>
        );
      })}
      <Failed switches={switches} />
    </section>
  );
}

/** A feature's own page. Turned off here, it stays in front (the left column then marks 总览). */
export function ExperimentalPage({ link, state, id, switches, onBack, onModels }: { link: HostLink; state: StateSnapshot; id: ExperimentalFeature; switches: Switches; onBack(): void; /** Gemini: its channel in 模型. */ onModels(): void }) {
  const f = EXPERIMENTAL_FEATURES.find((x) => x.id === id)!;
  const on = switches.shown.includes(id);
  const options = EXPERIMENTAL_FEATURES.filter((o) => o.parent === id);
  return (
    <section className="settings-section feature-page" aria-label={`${f.label}的设置`} data-testid="experimental-detail">
      <div className="settings-row feature-detail-head">
        <button type="button" className="btn-ghost small" onClick={onBack} data-testid="experimental-back">
          ‹ 总览
        </button>
        <span className="settings-heading">{f.label}</span>
        <Stage f={f} />
      </div>
      <Check f={f} switches={switches} label={`打开「${shortLabel(f)}」`} stage={false} />
      <span className="settings-hint">{f.hint}</span>
      {/* Once the Host has it on: before, it would not answer. */}
      {id === "desk" && <DeskFolder link={link} state={state} on={on && switches.on.includes("desk")} />}
      {id === "agy" && on && (
        <div className="settings-row">
          <span className="settings-hint">账号、登录和可用的模型在「模型」页。</span>
          <button type="button" className="link-btn" onClick={onModels} data-testid="experimental-agy-models">
            去「模型」页 ›
          </button>
        </div>
      )}
      {f.has && f.has.length > 0 && (
        <>
          <span className="settings-label feature-group">已经有的（打开「{f.label}」就有）</span>
          <ul className="feature-has">
            {f.has.map((h) => (
              <li key={h.label}>
                <b>{h.label}</b>
                <span className="settings-hint">{h.hint}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {options.length > 0 && (
        <>
          <span className="settings-label feature-group">开发中的，可以单独打开试</span>
          {!on && <span className="settings-hint">「{f.label}」关着，下面这些都不生效；先打开上面的总开关。</span>}
          {options.map((o) => (
            <Check key={o.id} f={o} switches={switches} label={o.label} hint={o.hint} off={!on} />
          ))}
        </>
      )}
      <Failed switches={switches} />
    </section>
  );
}

/** 工作台 (R3-1, 2026-12-02): where its folder is and 换位置…, while it is on. */
function DeskFolder({ link, state, on }: { link: HostLink; state: StateSnapshot; on: boolean }) {
  const desk = useDesk(link, on);
  return on && desk ? <DeskFolderRow link={link} info={desk} state={state} /> : null;
}
