import { useCallback, useEffect, useState } from "react";
import { hasUnder, underChosen, underOld, UNDER_DAYS, UNDER_DAYS_DEFAULT, UNDER_HOLDS, type Session, type UnderEntry } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Modal } from "../lib/Modal.js";
import { showToast } from "../lib/toast.js";
import { KIND_ICON } from "./SessionIcons.js";

// 归档做完的子会话 (R5-4, 2026-12-09, plans/done/archive-subsessions.md): what hangs under a session still in use, the ones
// done for a while ticked, archived together; 撤销 brings exactly those back. Looks like 归档助手 (board/ArchiveHelper.tsx),
// by day instead of by project. Only by hand. Opened from the session's ⋯ and its right-click in the list (the user: 只要 A).

/** More than this and the days start folded, so that all of them are seen at once. */
const FOLD_OVER = 30;
const STAYS = "stays";
/** Where the batch is found once the window is closed: on a task page, and where there is no such list (the 小队页). */
export const RESTORE_IN_LIST = "关了这个窗口也能恢复：在会话列表下面的「已归档」里点「全部恢复」。";
export const RESTORE_IN_DATA = "关了这个窗口，就要在 设置 → 数据管理 里一个个恢复。";

const dayOf = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear() === new Date().getFullYear() ? "" : `${d.getFullYear()} 年 `}${d.getMonth() + 1} 月 ${d.getDate()} 日`;
};
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const agoOf = (iso: string) => {
  const n = Math.round((midnight(new Date()) - midnight(new Date(iso))) / 86_400_000);
  return n > 0 ? `${n} 天前` : "今天";
};
const ageLabel = (days: number | null) => (days === null ? "不限" : `超过 ${days} 天`);

/** Where 归档做完的子会话… is offered: something hangs under it, and it is this computer's and not archived. */
export const canArchiveUnder = (s: Session, sessions: readonly Session[]): boolean => s.runtime !== "remote" && !s.archivedAt && hasUnder(s.id, sessions);

/** `restoreWhere`: where the batch is found once this window is closed. */
export function ArchiveUnder({ link, session, restoreWhere, onArchived, onClose }: { link: HostLink; session: Session; restoreWhere: string; onArchived?(ids: readonly string[]): void; onClose(): void }) {
  const [entries, setEntries] = useState<UnderEntry[] | null>(null);
  const [now, setNow] = useState(Date.now);
  const [days, setDays] = useState<number | null>(UNDER_DAYS_DEFAULT);
  /** What the person changed by hand. */
  const [picks, setPicks] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ ids: string[]; skipped: number } | null>(null);

  const load = useCallback(async () => {
    const r = await call(link, "GET /api/sessions/:id/under", { id: session.id });
    setEntries(r.entries);
    setNow(Date.now());
  }, [link, session.id]);
  async function run(fn: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => void run(load), [load]);

  const all = entries ?? [];
  const under = new Map<string, UnderEntry[]>();
  for (const e of all) if (e.parent) under.set(e.parent, [...(under.get(e.parent) ?? []), e]);
  const withBelow = (e: UnderEntry): UnderEntry[] => [e, ...(under.get(e.id) ?? []).flatMap(withBelow)];
  const free = (d: number | null) => all.filter((e) => !e.hold && underOld(e, d, now));
  const shown = free(days).sort((a, b) => a.at.localeCompare(b.at));
  const held = all.filter((e) => e.hold && underOld(e, days, now));
  const chosen = underChosen(all, days, now, picks);
  // One ticked takes all that hangs under it along; one unticked keeps what it hangs under (underChosen).
  const tick = (list: readonly UnderEntry[], on: boolean) => {
    const next = new Map(picks);
    for (const e of list) for (const x of on ? withBelow(e) : [e]) next.set(x.id, on);
    setPicks(next);
  };
  const groups = new Map<string, UnderEntry[]>();
  for (const e of shown) groups.set(dayOf(e.at), [...(groups.get(dayOf(e.at)) ?? []), e]);
  const isOpen = (key: string) => opened.get(key) ?? shown.length + held.length <= FOLD_OVER;
  const anyOpen = [...groups.keys()].some(isOpen);
  const pickDays = (d: number | null) => {
    setDays(d);
    setOpened(new Map());
  };

  const archive = () =>
    run(async () => {
      const r = await call(link, "POST /api/sessions/:id/under/archive", { id: session.id }, { ids: [...chosen], days });
      setPicks(new Map());
      setDone(r);
      onArchived?.(r.ids);
      await load();
    });
  const undo = () =>
    run(async () => {
      const r = await call(link, "POST /api/sessions/restore", {}, { ids: done!.ids });
      setDone(null);
      showToast(`已恢复 ${r.restored} 个子会话`);
      await load();
    });

  const note = (e: UnderEntry): string => {
    if (e.hold) return UNDER_HOLDS[e.hold];
    const ended = e.status === "error" ? "出错停下" : e.status === "interrupted" ? "被中断" : "";
    if (e.keep && !picks.has(e.id)) return e.keep === "fork" ? "分支，默认不勾" : "小队的队员，默认不勾";
    if (!chosen.has(e.id) && (picks.get(e.id) ?? true)) return "下面有没勾的";
    return [e.keep === "fork" ? "分支" : e.kind === "main" ? "委派会话" : "", ended].filter(Boolean).join(" · ");
  };
  const row = (e: UnderEntry) => (
    <label key={e.id} className={e.hold ? "ah-row under-row off" : "ah-row under-row"} data-testid="under-row" data-session-id={e.id}>
      <input type="checkbox" checked={chosen.has(e.id)} disabled={!!e.hold || busy} onChange={(ev) => tick([e], ev.target.checked)} />
      <span className="tree-icon">{KIND_ICON[e.kind === "main" ? "delegated" : e.kind]}</span>
      <span className="ah-title" title={e.title}>
        {e.title || "新会话"}
      </span>
      <span className="ah-reason">{note(e)}</span>
      <span className="ah-time" title={new Date(e.at).toLocaleString()}>
        {e.hold ? dayOf(e.at) : timeOf(e.at)}
      </span>
    </label>
  );
  const head = (key: string, name: string, text: string, bad = 0) => (
    <button type="button" className="under-open" aria-expanded={isOpen(key)} onClick={() => setOpened(new Map(opened).set(key, !isOpen(key)))} data-testid="under-day">
      <span className="archived-caret" aria-hidden="true">
        {isOpen(key) ? "▾" : "▸"}
      </span>
      <span className="ah-group-name">{name}</span>
      <span>{text}</span>
      {bad > 0 && <span className="under-bad">{bad} 个出错或中断</span>}
    </button>
  );

  const empty = () => {
    const stuck = all.filter((e) => e.hold).length;
    const recent = all.length - stuck;
    const next = [...UNDER_DAYS].reverse().find((d) => d !== null && days !== null && d < days && free(d).length) ?? (days !== null && free(null).length ? null : undefined);
    return (
      <div className="under-empty" data-testid="under-empty">
        没有可以归档的子会话。
        {all.length > 0 && `现在有 ${all.length} 个：${[recent && days !== null ? `${recent} 个在 ${days} 天内动过` : "", stuck ? `${stuck} 个在跑、在等你或还在用` : ""].filter(Boolean).join("，")}。`}
        {next !== undefined && (
          <button type="button" className="link-btn primary" onClick={() => pickDays(next)} data-testid="under-empty-next">
            {next === null ? `看最近动过的 ${free(null).length} 个` : `${ageLabel(next)}的有 ${free(next).length} 个，看看`}
          </button>
        )}
      </div>
    );
  };

  return (
    <Modal portal className="archive-helper archive-under" labelledBy="archive-under-title" testId="archive-under" busy={busy} onClose={onClose}>
      <div className="modal-head">
        <span className="modal-title" id="archive-under-title">
          归档做完的子会话
        </span>
        <span className="spacer" />
        <button type="button" className="btn-ghost small" disabled={busy} onClick={onClose} data-testid="under-close">
          关闭
        </button>
      </div>
      {done ? (
        <div className="ah-done under-done" role="status" data-testid="under-done">
          <span>
            已归档 {done.ids.length} 个子会话，还留着 {all.length} 个。
            {done.skipped > 0 && `有 ${done.skipped} 个刚刚又动了，没归档。`}
            {restoreWhere}
          </span>
          <span>
            {done.ids.length > 0 && (
              <button type="button" className="link-btn primary" disabled={busy} onClick={() => void undo()} data-testid="under-undo">
                撤销
              </button>
            )}
            <button type="button" className="link-btn" disabled={busy} onClick={() => setDone(null)}>
              接着整理
            </button>
          </span>
        </div>
      ) : (
        <>
          <p className="settings-hint">挑出很久没动静的子会话，一次归档。「{session.title || "新会话"}」自己不动；归档的还能打开、恢复。</p>
          <div className="ah-age" role="radiogroup" aria-label="多久没动静">
            <span className="ah-label">多久没动静</span>
            {UNDER_DAYS.map((d) => (
              <button key={String(d)} type="button" role="radio" className="chip" aria-checked={days === d} aria-pressed={days === d} disabled={busy} onClick={() => pickDays(d)} data-testid={`under-age-${d ?? "any"}`}>
                {ageLabel(d)}
              </button>
            ))}
          </div>
          {entries && !shown.length && empty()}
          {shown.length > 0 && (
            <>
              <div className="ah-tools">
                <span className="ah-count" data-testid="under-count">
                  能归档 {shown.length} 个，勾了 {chosen.size} 个{held.length > 0 && `；另有 ${held.length} 个不动`}
                </span>
                <span className="spacer" />
                <button type="button" className="link-btn" onClick={() => setOpened(new Map([...groups.keys(), STAYS].map((k) => [k, !anyOpen])))} data-testid="under-fold">
                  {anyOpen ? "全部收起" : "全部展开"}
                </button>
                <button type="button" className="link-btn" disabled={busy} onClick={() => tick(shown, true)}>
                  全选
                </button>
                <button type="button" className="link-btn" disabled={busy} onClick={() => tick(shown, false)}>
                  全不选
                </button>
              </div>
              <div className="ah-list under-list" data-testid="under-list">
                {[...groups].map(([day, list]) => {
                  const n = list.filter((e) => chosen.has(e.id)).length;
                  return (
                    <div key={day} className="under-group">
                      <div className="ah-group-head under-head">
                        <input
                          type="checkbox"
                          checked={n === list.length}
                          ref={(el) => {
                            if (el) el.indeterminate = n > 0 && n < list.length;
                          }}
                          disabled={busy}
                          onChange={(e) => tick(list, e.target.checked)}
                          aria-label={`${day}的全部`}
                        />
                        {head(day, day, `${agoOf(list[0]!.at)} · ${list.length} 个${n < list.length ? `，勾了 ${n} 个` : ""}`, list.filter((e) => e.status === "error" || e.status === "interrupted").length)}
                      </div>
                      {isOpen(day) && list.map(row)}
                    </div>
                  );
                })}
                {held.length > 0 && (
                  <div className="under-group">
                    <div className="ah-group-head under-head">
                      <span className="under-nobox" />
                      {head(STAYS, "不动的", `${held.length} 个`)}
                    </div>
                    {isOpen(STAYS) && held.map(row)}
                  </div>
                )}
              </div>
            </>
          )}
        </>
      )}
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
      <div className="ah-foot">
        <span className="spacer" />
        <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>
          {done ? "关闭" : "取消"}
        </button>
        {!done && (
          <button type="button" className="btn-danger" disabled={busy || !chosen.size} onClick={() => void archive()} data-testid="under-archive">
            {busy && entries ? "归档中…" : chosen.size ? `归档选中的 ${chosen.size} 个` : "归档"}
          </button>
        )}
      </div>
    </Modal>
  );
}
