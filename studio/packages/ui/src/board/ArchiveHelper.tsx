import { useMemo, useState } from "react";
import { isCommon, type StateSnapshot, type StudioSettings, type Workspace } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Modal } from "../lib/Modal.js";
import { relativeTime } from "../lib/status.js";
import { filterTasks, lastActivity, STATUS_MARKS, STATUS_WORDS, type FilterHit } from "../shell/filter.js";
import { FilterBox, QuickTags } from "./FilterBox.js";
import type { ListFilter } from "./listPrefs.js";

// 归档助手 (2026-12-01, plans/done/task-list.md): old tasks picked by 多久没动静 (and the list's filter writing), grouped by
// project, the eligible ones ticked; 归档选中的 archives them one by one with the existing route, 撤销 brings them back.
// Task by task only: old sessions inside a task that is still going are left alone. Never by itself.

const AGES: Array<{ days: number | null; label: string }> = [
  { days: 3, label: "3 天" },
  { days: 7, label: "7 天" },
  { days: 14, label: "14 天" },
  { days: 30, label: "30 天" },
  { days: null, label: "不限" },
];

interface Item extends FilterHit {
  at: string;
  pinned: boolean;
}

export function ArchiveHelper({ link, state, settings, asks = new Map(), onClose }: { link: HostLink; state: StateSnapshot; settings: StudioSettings | null; asks?: ReadonlyMap<string, number>; onClose(): void }) {
  const [days, setDays] = useState<number | null>(14);
  const [filter, setFilter] = useState<ListFilter>({ chips: [], text: "" });
  // What the person changed by hand; the rest follows the default (eligible ones ticked).
  const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<string[] | null>(null);
  const pinned = settings?.pinnedTasks ?? [];
  const projectGroups = settings?.projectGroups ?? [];
  const world = { tasks: state.tasks, sessions: state.sessions, workspaces: state.workspaces, topics: state.topics, projectGroups, asks };

  const items: Item[] = useMemo(() => {
    const cut = days === null ? null : new Date(Date.now() - days * 86_400_000).toISOString();
    return filterTasks(
      state.tasks.filter((t) => !t.archivedAt),
      world,
      filter.chips,
      filter.text,
    )
      .map((h) => ({ ...h, at: lastActivity(h.task, state.sessions), pinned: pinned.includes(h.task.id) }))
      .filter((i) => cut === null || i.at < cut)
      .sort((a, b) => a.at.localeCompare(b.at));
  }, [state.tasks, state.sessions, days, filter, settings]); // eslint-disable-line react-hooks/exhaustive-deps

  const canTick = (i: Item) => i.status !== "running";
  const byDefault = (i: Item) => canTick(i) && !i.pinned && i.status !== "waiting";
  const ticked = (i: Item) => canTick(i) && (picked.get(i.task.id) ?? byDefault(i));
  const chosen = items.filter(ticked);
  const set = (list: readonly Item[], on: boolean) => {
    const next = new Map(picked);
    for (const i of list) if (canTick(i)) next.set(i.task.id, on);
    setPicked(next);
  };

  const groups = new Map<string, { ws: Workspace | undefined; items: Item[] }>();
  for (const i of items) {
    const g = groups.get(i.task.workspaceId);
    if (g) g.items.push(i);
    else groups.set(i.task.workspaceId, { ws: state.workspaces.find((w) => w.id === i.task.workspaceId), items: [i] });
  }

  const archive = async () => {
    setBusy(true);
    setError("");
    const ok: string[] = [];
    try {
      for (const i of chosen) {
        await call(link, "POST /api/tasks/:id/archive", { id: i.task.id });
        ok.push(i.task.id);
      }
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
      setDone(ok);
      setPicked(new Map());
    }
  };
  const undo = async () => {
    if (!done) return;
    setBusy(true);
    try {
      for (const id of done) await call(link, "POST /api/tasks/:id/unarchive", { id });
      setDone(null);
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const reason = (i: Item): string => (i.status === "running" ? "在跑，不能归档" : i.pinned ? "钉住了，默认不勾" : i.status === "waiting" ? "在等你，默认不勾" : "");
  const row = (i: Item) => (
    <label key={i.task.id} className={canTick(i) ? "ah-row" : "ah-row off"} data-testid="helper-row" data-task-id={i.task.id}>
      <input type="checkbox" checked={ticked(i)} disabled={!canTick(i) || busy} onChange={(e) => set([i], e.target.checked)} />
      <span className={`tl-mark ${i.status}`} title={STATUS_WORDS[i.status]}>
        {STATUS_MARKS[i.status]}
      </span>
      <span className="ah-title">{i.task.title || "未命名任务"}</span>
      {reason(i) && <span className="ah-reason">{reason(i)}</span>}
      <span className="ah-time" title={new Date(i.at).toLocaleString()}>
        {relativeTime(i.at)}
      </span>
    </label>
  );

  return (
    <Modal portal className="archive-helper" labelledBy="archive-helper-title" testId="archive-helper" busy={busy} onClose={onClose}>
      <div className="modal-head">
        <span className="modal-title" id="archive-helper-title">
          归档助手
        </span>
        <span className="spacer" />
        <button type="button" className="btn-ghost small" disabled={busy} onClick={onClose}>
          关闭
        </button>
      </div>
      <p className="settings-hint">挑出很久没动静的任务，一次归档。任务和它的会话一起归档，在「已归档」里能打开、恢复；开着的任务里的旧会话不动。</p>
      <div className="ah-age" role="radiogroup" aria-label="多久没动静">
        <span className="ah-label">多久没动静</span>
        {AGES.map((a) => (
          <button key={a.label} type="button" role="radio" className="chip" aria-checked={days === a.days} aria-pressed={days === a.days} onClick={() => setDays(a.days)} data-testid={`helper-age-${a.days ?? "any"}`}>
            {a.days === null ? a.label : `超过 ${a.label}`}
          </button>
        ))}
      </div>
      <div className="ah-filter">
        <span className="ah-label">再筛一下</span>
        <FilterBox world={world} filter={filter} onChange={(next) => setFilter((f) => ({ ...f, ...next }))} testId="helper-filter" placeholder="和列表的筛选框一样的写法：项目、专题、路径、任务名…" />
        <QuickTags link={link} tags={settings?.quickFilters ?? []} filter={filter} onApply={setFilter} compact />
      </div>
      {done ? (
        <div className="ah-done" role="status" data-testid="helper-done">
          已归档 {done.length} 个任务。
          <button type="button" className="link-btn primary" disabled={busy} onClick={() => void undo()} data-testid="helper-undo">
            撤销
          </button>
          <button type="button" className="link-btn" onClick={() => setDone(null)}>
            接着整理
          </button>
        </div>
      ) : (
        <>
          <div className="ah-tools">
            <span className="ah-count" data-testid="helper-count">
              {items.length ? `${items.length} 个任务，勾了 ${chosen.length} 个` : "没有对得上的任务"}
            </span>
            <span className="spacer" />
            <button type="button" className="link-btn" disabled={busy} onClick={() => set(items, true)}>
              全选
            </button>
            <button type="button" className="link-btn" disabled={busy} onClick={() => set(items, false)}>
              全不选
            </button>
          </div>
          <div className="ah-list" data-testid="helper-list">
            {[...groups.entries()].map(([id, g]) => {
              const tickable = g.items.filter(canTick);
              const all = tickable.length > 0 && tickable.every(ticked);
              return (
                <div key={id} className="ah-group">
                  <label className="ah-group-head">
                    <input type="checkbox" checked={all} disabled={!tickable.length || busy} onChange={(e) => set(g.items, e.target.checked)} aria-label={`整组：${groupName(g.ws)}`} data-testid="helper-group-check" />
                    <span className="ah-group-name">{groupName(g.ws)}</span>
                    {g.ws && !isCommon(g.ws) && <span className="tl-pgroup-path">{g.ws.path}</span>}
                    <span className="tl-pgroup-count">{g.items.length}</span>
                  </label>
                  {g.items.map(row)}
                </div>
              );
            })}
          </div>
        </>
      )}
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
      {!done && (
        <div className="ah-foot">
          <span className="spacer" />
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn-danger" disabled={busy || !chosen.length} onClick={() => void archive()} data-testid="helper-archive">
            {busy ? "归档中…" : `归档选中的 ${chosen.length} 个`}
          </button>
        </div>
      )}
    </Modal>
  );
}

const groupName = (ws: Workspace | undefined) => (!ws || isCommon(ws) ? "公共目录" : ws.name);

