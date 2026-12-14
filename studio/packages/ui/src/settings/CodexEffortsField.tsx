import { useState } from "react";
import { CODEX_EFFORT_LEVELS, codexDefaultEffort, type CodexModelEffort } from "@amo-studio/protocol";
import { effortLabel } from "../lib/choices.js";

// 渠道里给型号填思考强度 (R6-10, 2026-12-14, the user: 按型号填「能用的档位 + 默认档」, 只做 Codex): a Codex channel's
// models with the efforts they really take, over what the site's catalog says (it gave gpt-6.3-astra only "none", and the
// site refused that). Each row: the model's name, its efforts lit or not, the default among them. 从网址读型号 lists the
// site's catalog to add from, each with what the catalog says. R6-11 (2026-12-14, the user: 也能配「有 Fast」): a row's
// Fast tick gives the model Codex's Fast tier, so sessions on it get the Fast switch.

/** What a new row lights: the efforts nearly every GPT on a relay takes. */
export const NEW_ROW_EFFORTS = ["low", "medium", "high", "xhigh"];

export type SiteModel = { model: string; siteEfforts: string[]; siteDefault?: string };

/** What the site's catalog says of a model's efforts, for the person: 「只有『不思考』」, 「低、中、高」…; null for nothing. */
export function siteEffortsText(m: SiteModel | undefined): string | null {
  if (!m) return null;
  if (!m.siteEfforts.length) return "没有列出强度";
  if (m.siteEfforts.every((e) => e === "none")) return "只有「不思考」";
  return m.siteEfforts.map(effortLabel).join("、");
}

/** The row a site model adds: the efforts the site lists that can be given, else the usual four (a catalog of only "none"). */
export function rowFromSite(m: SiteModel): CodexModelEffort {
  const known = CODEX_EFFORT_LEVELS.filter((e) => m.siteEfforts.includes(e));
  const efforts = known.length ? known : NEW_ROW_EFFORTS;
  return { model: m.model, efforts, ...(m.siteDefault && efforts.includes(m.siteDefault) ? { defaultEffort: m.siteDefault } : {}) };
}

/** The row with Fast ticked or not (R6-11); unticked leaves the field out, as old data has it. */
function withFast(r: CodexModelEffort, fast: boolean): CodexModelEffort {
  const { fast: _old, ...rest } = r;
  return fast ? { ...rest, fast: true } : rest;
}

export function CodexEffortsField({ rows, onChange, readSite, busy }: { rows: CodexModelEffort[]; onChange(rows: CodexModelEffort[]): void; readSite(): Promise<SiteModel[] | null>; busy: boolean }) {
  const [site, setSite] = useState<SiteModel[] | null>(null);
  const siteOf = (model: string) => site?.find((m) => m.model === model);
  const update = (i: number, patch: Partial<CodexModelEffort>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const toggle = (i: number, effort: string) => {
    const r = rows[i]!;
    const efforts = r.efforts.includes(effort) ? r.efforts.filter((e) => e !== effort) : CODEX_EFFORT_LEVELS.filter((e) => e === effort || r.efforts.includes(e));
    // The default stays one of the lit ones; with none lit the row is kept so the person can light another (save says so).
    const keepDefault = r.defaultEffort && efforts.includes(r.defaultEffort) ? { defaultEffort: r.defaultEffort } : {};
    onChange(rows.map((x, j) => (j === i ? { model: x.model, efforts, ...keepDefault, ...(x.fast ? { fast: true } : {}) } : x)));
  };
  const addSite = (m: SiteModel) => {
    if (rows.some((r) => r.model === m.model)) onChange(rows.filter((r) => r.model !== m.model));
    else onChange([...rows, rowFromSite(m)]);
  };

  return (
    <div className="channel-efforts" data-testid="channel-efforts">
      <div className="channel-efforts-head">
        <span className="settings-label">型号的思考强度（可选）</span>
        <button
          type="button"
          className="btn-ghost small"
          disabled={busy}
          onClick={() => void readSite().then((list) => setSite(list))}
          title="向网址要 Codex 的型号目录（GET 网址/models?client_version=…），列出每个型号目录里给的强度，点一个加进来"
          data-testid="channel-efforts-read"
        >
          从网址读型号
        </button>
      </div>
      {site && site.length > 0 && (
        <div className="channel-site-models" role="group" aria-label="网址目录里的型号" data-testid="channel-efforts-site">
          {site.map((m) => {
            const text = siteEffortsText(m);
            const odd = m.siteEfforts.length > 0 && m.siteEfforts.every((e) => e === "none");
            return (
              <button key={m.model} type="button" className="chip small mono" aria-pressed={rows.some((r) => r.model === m.model)} title={`目录里：${text}`} onClick={() => addSite(m)}>
                {odd ? `! ${m.model}` : m.model}
              </button>
            );
          })}
        </div>
      )}
      {rows.map((r, i) => {
        const fromSite = siteEffortsText(siteOf(r.model));
        return (
          <div key={i} className="channel-effort-row" data-testid="channel-effort-row">
            <input className="field mono" value={r.model} spellCheck={false} onChange={(e) => update(i, { model: e.target.value.trim() })} placeholder="型号，例如 gpt-6.3-astra" aria-label="型号" data-testid="channel-effort-model" />
            <span className="channel-effort-levels" role="group" aria-label={`${r.model || "这个型号"}能用的强度`}>
              {CODEX_EFFORT_LEVELS.map((e) => (
                <button key={e} type="button" className="chip small" aria-pressed={r.efforts.includes(e)} onClick={() => toggle(i, e)} data-testid={`channel-effort-${e}`}>
                  {effortLabel(e)}
                </button>
              ))}
            </span>
            <label className="channel-effort-default">
              <span>默认</span>
              <select className="field" value={r.efforts.length ? codexDefaultEffort(r) : ""} disabled={!r.efforts.length} onChange={(e) => update(i, { defaultEffort: e.target.value })} aria-label="默认强度" data-testid="channel-effort-default">
                {r.efforts.map((e) => (
                  <option key={e} value={e}>
                    {effortLabel(e)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="chip small channel-effort-fast"
              aria-pressed={!!r.fast}
              onClick={() => onChange(rows.map((x, j) => (j === i ? withFast(x, !x.fast) : x)))}
              title="这个型号有 Fast（更快、更费额度）：勾了会话里才出 Fast 开关，开不开还是会话自己选；不勾照第三方的目录"
              data-testid="channel-effort-fast"
            >
              Fast
            </button>
            <button type="button" className="btn-ghost small" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={`去掉 ${r.model || "这一行"}`} title="去掉这一行">
              ×
            </button>
            {fromSite && <span className="channel-effort-site">目录里：{fromSite}</span>}
          </div>
        );
      })}
      <div className="settings-row">
        <button type="button" className="btn-ghost small" onClick={() => onChange([...rows, { model: "", efforts: NEW_ROW_EFFORTS }])} data-testid="channel-effort-add">
          + 加一个型号
        </button>
      </div>
      <span className="settings-hint">第三方的型号目录有时会把型号的强度标错（比如只给「不思考」），会话一发就报错。在这里填它真正能用的档位：填了的型号按这里的来，没填的照第三方的目录。勾「Fast」的型号在会话里出 Fast 开关。保存后这个渠道的 Codex 会重新启动（有会话在跑时，等它们停下）。</span>
    </div>
  );
}
