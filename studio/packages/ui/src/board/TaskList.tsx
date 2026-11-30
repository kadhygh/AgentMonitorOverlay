import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { isCommon, type Session, type StateSnapshot, type StudioSettings, type Task, type Workspace } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { showToast } from "../lib/toast.js";
import { relativeTime } from "../lib/status.js";
import { nameLine } from "@amo-studio/protocol";
import { filterTasks, hasFilter, lastActivity, STATUS_MARKS, STATUS_WORDS, tierOf, TIER_NAMES, type FilterHit, type FilterWorld, type Tier } from "../shell/filter.js";
import { FilterBox, QuickTags, saveQuickFilters } from "./FilterBox.js";
import { readFolds, readGroupProjects, setListFilter, useListFilter, writeFolds, writeGroupProjects, type FoldKey } from "./listPrefs.js";
import { ArchivedTasks } from "./ArchivedTasks.js";
import { ArchiveHelper } from "./ArchiveHelper.js";
import { KindIcon } from "./KindIcon.js";
import { dutyOfTask, useDuty } from "../duty/duty.js";

// 任务列表 (2026-12-01, plans/done/task-list.md): the home page instead of the board — every live task by its latest
// activity, in tiers 钉住 / 今天 / 3 天内 / 更早, filtered by one Everything-style box. Tasks are closed here: 归档 on a
// row, or several ticked at once (no confirm; 撤销 at the bottom), or the 归档助手 from 更早's 整理….

interface Row extends FilterHit {
  at: string;
}

const FOLD_ORDER: FoldKey[] = ["pinned", "today", "recent", "older"];
const FOLD_NAMES: Record<FoldKey, string> = { pinned: "钉住", ...TIER_NAMES };

export function TaskList({
  link,
  state,
  settings,
  asks,
  onOpen,
}: {
  link: HostLink;
  state: StateSnapshot;
  settings: StudioSettings | null;
  /** Open decisions and unread mail per task (they make a task 等你). */
  asks: ReadonlyMap<string, number>;
  onOpen(task: Task, sessionId?: string): void;
}) {
  const filter = useListFilter();
  const [folds, setFolds] = useState(readFolds);
  const [groupManual, setGroupManual] = useState(readGroupProjects);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const [undo, setUndo] = useState<{ ids: string[]; at: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [helper, setHelper] = useState(false);
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 12_000);
    return () => clearTimeout(t);
  }, [undo]);

  const projectGroups = settings?.projectGroups ?? [];
  const world: FilterWorld = { tasks: state.tasks, sessions: state.sessions, workspaces: state.workspaces, topics: state.topics, projectGroups, topicGroups: settings?.topicGroups ?? [], asks };
  const pinned = settings?.pinnedTasks ?? [];
  const live = useMemo(() => state.tasks.filter((t) => !t.archivedAt), [state.tasks]);
  const all = useMemo(() => filterTasks(live, world, [], ""), [live, state.sessions, asks]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = { waiting: all.filter((h) => h.status === "waiting").length, running: all.filter((h) => h.status === "running").length };
  const filtering = hasFilter(filter.chips, filter.text);
  const rows: Row[] = useMemo(
    () =>
      filterTasks(live, world, filter.chips, filter.text)
        .map((h) => ({ ...h, at: lastActivity(h.task, state.sessions) }))
        .sort((a, b) => b.at.localeCompare(a.at)),
    [live, state.sessions, state.workspaces, state.topics, settings, asks, filter], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const now = new Date();
  const tiers: Record<FoldKey, Row[]> = { pinned: [], today: [], recent: [], older: [] };
  for (const r of rows) tiers[pinned.includes(r.task.id) ? "pinned" : tierOf(r.at, now)].push(r);
  // Shown in this order (for Shift ranges), folded tiers left out.
  const open = (k: FoldKey) => filtering || !folds[k];
  const order = FOLD_ORDER.flatMap((k) => (open(k) ? tiers[k] : [])).map((r) => r.task.id);

  // 按项目分组: by hand, or by itself while a topic or a project group is picked (several projects then).
  const groupAuto = filter.chips.some((c) => !c.neg && (c.kind === "topic" || c.kind === "group"));
  const grouped = groupManual || groupAuto;
  const oneProject = filter.chips.filter((c) => c.kind === "workspace" && !c.neg).length === 1;
  const oneTopic = filter.chips.filter((c) => c.kind === "topic" && !c.neg).length === 1;

  // Ticked tasks that are gone (archived elsewhere) drop out.
  useEffect(() => {
    if ([...selected].some((id) => !live.some((t) => t.id === id))) setSelected(new Set([...selected].filter((id) => live.some((t) => t.id === id))));
  }, [live, selected]);

  const fail = (err: unknown) => showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true });
  const setPins = (ids: string[]) => void call(link, "PUT /api/settings", {}, { pinnedTasks: ids }).catch(fail);
  const archive = async (ids: string[]) => {
    const running = new Set(rows.filter((r) => r.status === "running").map((r) => r.task.id));
    const go = ids.filter((id) => !running.has(id));
    if (!go.length) return;
    setBusy(true);
    const done: string[] = [];
    try {
      for (const id of go) {
        await call(link, "POST /api/tasks/:id/archive", { id });
        done.push(id);
      }
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
      setSelected(new Set());
      if (done.length) setUndo({ ids: done, at: Date.now() });
      if (go.length < ids.length) showToast(`${ids.length - go.length} 个在跑的任务没有归档`);
    }
  };
  const unarchive = async (ids: string[]) => {
    setUndo(null);
    for (const id of ids) await call(link, "POST /api/tasks/:id/unarchive", { id }).catch(fail);
  };

  const click = (e: MouseEvent, task: Task) => {
    if (e.shiftKey && anchor.current) {
      e.preventDefault();
      const a = order.indexOf(anchor.current);
      const b = order.indexOf(task.id);
      if (a >= 0 && b >= 0) {
        const next = new Set(selected);
        for (const id of order.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(id);
        setSelected(next);
        return;
      }
    }
    if (e.ctrlKey || e.metaKey || selected.size > 0) {
      e.preventDefault();
      toggle(task.id);
      return;
    }
    onOpen(task);
  };
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    anchor.current = id;
    setSelected(next);
  };
  const fold = (k: FoldKey) => {
    const next = { ...folds, [k]: !folds[k] };
    setFolds(next);
    writeFolds(next);
  };

  const row = (r: Row) => (
    <TaskRow
      key={r.task.id}
      row={r}
      workspaces={state.workspaces}
      topicName={r.task.topicId ? (state.topics.find((t) => t.id === r.task.topicId)?.title ?? null) : null}
      showProject={!grouped && !oneProject}
      showTopic={!oneTopic}
      sessions={state.sessions}
      pinned={pinned.includes(r.task.id)}
      selected={selected.has(r.task.id)}
      selecting={selected.size > 0}
      onClick={(e) => click(e, r.task)}
      onToggle={() => toggle(r.task.id)}
      onPin={() => setPins(pinned.includes(r.task.id) ? pinned.filter((id) => id !== r.task.id) : [...pinned, r.task.id])}
      onArchive={() => void archive([r.task.id])}
      onOpenSession={(s) => onOpen(r.task, s.id)}
    />
  );
  const byProject = (list: Row[]) => {
    const groups = new Map<string, { ws: Workspace | undefined; rows: Row[] }>();
    for (const r of list) {
      const g = groups.get(r.task.workspaceId);
      if (g) g.rows.push(r);
      else groups.set(r.task.workspaceId, { ws: state.workspaces.find((w) => w.id === r.task.workspaceId), rows: [r] });
    }
    return [...groups.entries()].map(([id, g]) => (
      <div className="tl-pgroup" key={id} data-testid="list-project-group">
        <div className="tl-pgroup-head">
          <KindIcon kind="workspace" />
          <span className="tl-pgroup-name">{!g.ws || isCommon(g.ws) ? "公共目录" : g.ws.name}</span>
          {g.ws && !isCommon(g.ws) && <span className="tl-pgroup-path">{g.ws.path}</span>}
          <span className="tl-pgroup-count">{g.rows.length}</span>
        </div>
        {g.rows.map(row)}
      </div>
    ));
  };

  const selectedRows = rows.filter((r) => selected.has(r.task.id));
  const selectedRunning = selectedRows.filter((r) => r.status === "running").length;
  const allPinned = selectedRows.length > 0 && selectedRows.every((r) => pinned.includes(r.task.id));

  return (
    <section className="tasklist" aria-label="任务列表" data-testid="task-list">
      <div className="tl-head">
        <FilterBox
          world={world}
          filter={filter}
          onChange={setListFilter}
          counts={counts}
          saved={settings?.quickFilters ?? []}
          onSave={async (name) => {
            const list = settings?.quickFilters ?? [];
            const next = { id: "", name, chips: filter.chips, text: filter.text.trim() };
            const same = list.findIndex((q) => q.name === name);
            await saveQuickFilters(link, same >= 0 ? list.map((q, i) => (i === same ? { ...next, id: q.id } : q)) : [...list, next]);
          }}
        />
        <QuickTags link={link} tags={settings?.quickFilters ?? []} filter={filter} onApply={(f) => setListFilter(f)} />
        <div className="tl-tools">
          <span className="tl-total" data-testid="list-total">
            {filtering ? `找到 ${rows.length} 个任务` : `${rows.length} 个任务`}
          </span>
          {selected.size > 0 && (
            <span className="tl-selbar" data-testid="list-selection">
              已选 {selected.size} 个
              <button type="button" className="btn-ghost small" onClick={() => setPins(allPinned ? pinned.filter((id) => !selected.has(id)) : [...pinned, ...[...selected].filter((id) => !pinned.includes(id))])} data-testid="list-pin-selected">
                {allPinned ? "取消钉住" : "钉住"}
              </button>
              <button
                type="button"
                className="btn-ghost small soft-danger"
                disabled={busy || selectedRunning === selected.size}
                title={selectedRunning ? `${selectedRunning} 个在跑的不会归档` : "任务和它的会话一起归档；在「已归档」里能打开、恢复"}
                onClick={() => void archive([...selected])}
                data-testid="list-archive-selected"
              >
                归档{selectedRunning ? `（${selected.size - selectedRunning}）` : ""}
              </button>
              <button type="button" className="link-btn" onClick={() => setSelected(new Set())}>
                取消选择
              </button>
            </span>
          )}
          <span className="spacer" />
          <label className="board-toggle" title={groupAuto ? "选了专题或项目分组时自动按项目分组" : "每一档里，任务按项目分组排列"}>
            <input
              type="checkbox"
              checked={grouped}
              disabled={groupAuto}
              onChange={(e) => {
                setGroupManual(e.target.checked);
                writeGroupProjects(e.target.checked);
              }}
              data-testid="list-group-projects"
            />
            按项目分组
          </label>
        </div>
      </div>
      <div className="tl-body">
        {FOLD_ORDER.map((k) => {
          const list = tiers[k];
          // Empty tiers are left out, except 更早 (its 整理… is there) while nothing is filtered.
          if (!list.length && (k !== "older" || filtering)) return null;
          const isOpen = open(k);
          return (
            <div className="tl-tier" key={k} data-testid={`tier-${k}`}>
              <div className="tl-tier-head">
                <button type="button" className="tl-tier-fold" aria-expanded={isOpen} disabled={filtering} onClick={() => fold(k)} title={filtering ? "筛选时各档都展开" : isOpen ? "折叠" : "展开"}>
                  <span className="tl-chev" aria-hidden="true">
                    {isOpen ? "▾" : "▸"}
                  </span>
                  <span className="tl-tier-name">{FOLD_NAMES[k]}</span>
                  <span className="tl-tier-count">{list.length}</span>
                </button>
                <span className="tl-tier-rule" />
                {k === "older" && (
                  <button type="button" className="link-btn primary" onClick={() => setHelper(true)} title="按「多久没动静」挑出旧任务，一次归档" data-testid="list-tidy">
                    整理…
                  </button>
                )}
              </div>
              {isOpen && (list.length ? (grouped ? byProject(list) : list.map(row)) : <div className="tl-empty">没有</div>)}
            </div>
          );
        })}
        {!rows.length && (
          <div className="tl-none" data-testid="list-empty">
            {filtering ? (
              <>
                没有对得上的任务。
                <button type="button" className="link-btn primary" onClick={() => setListFilter({ chips: [], text: "" })}>
                  清除筛选
                </button>
              </>
            ) : (
              "还没有任务。点右上的「+ 新任务」开一个。"
            )}
          </div>
        )}
        <div className="tl-foot">
          <ArchivedTasks tasks={state.tasks} sessions={state.sessions} workspaces={state.workspaces} topics={state.topics} projectGroups={projectGroups} onOpen={onOpen} />
        </div>
      </div>
      {undo && (
        <div className="tl-undo" role="status" data-testid="list-undo-bar">
          已归档 {undo.ids.length} 个任务
          <button type="button" className="link-btn primary" onClick={() => void unarchive(undo.ids)} data-testid="list-undo">
            撤销
          </button>
          <button type="button" className="link-btn" aria-label="关掉" onClick={() => setUndo(null)}>
            ×
          </button>
        </div>
      )}
      {helper && <ArchiveHelper link={link} state={state} settings={settings} asks={asks} onClose={() => setHelper(false)} />}
    </section>
  );
}

function TaskRow({
  row,
  workspaces,
  topicName,
  showProject,
  showTopic,
  sessions,
  pinned,
  selected,
  selecting,
  onClick,
  onToggle,
  onPin,
  onArchive,
  onOpenSession,
}: {
  row: Row;
  workspaces: readonly Workspace[];
  topicName: string | null;
  showProject: boolean;
  showTopic: boolean;
  sessions: readonly Session[];
  pinned: boolean;
  selected: boolean;
  selecting: boolean;
  onClick(e: MouseEvent): void;
  onToggle(): void;
  onPin(): void;
  onArchive(): void;
  onOpenSession(s: Session): void;
}) {
  const { task, status } = row;
  const duty = dutyOfTask(useDuty(), task.id);
  const ws = workspaces.find((w) => w.id === task.workspaceId);
  const project = showProject && ws && !isCommon(ws) ? ws.name : null;
  const own = sessions.filter((s) => s.taskId === task.id && !s.archivedAt && s.kind === "main").length;
  const where = task.remote ? `远程 · ${task.remote.name ?? ""}` : [project, showTopic && topicName ? `专题 ${topicName}` : ""].filter(Boolean).join(" · ");
  const hits = row.sessions.slice(0, 2);
  return (
    <div className={["tl-row", selected ? "sel" : "", `st-${status}`].filter(Boolean).join(" ")} data-testid="list-row" data-task-id={task.id} data-status={status}>
      <input type="checkbox" className={selecting ? "tl-check on" : "tl-check"} checked={selected} onChange={onToggle} aria-label={`选中「${task.title || "未命名任务"}」`} data-testid="list-check" />
      <button type="button" className="tl-main" onClick={onClick} title="打开任务；Ctrl 点选，Shift 连选">
        <span className={`tl-mark ${status}`} title={STATUS_WORDS[status]} aria-label={STATUS_WORDS[status]}>
          {STATUS_MARKS[status]}
        </span>
        <span className="tl-title">
          {task.lead && <span className="lead-badge">主控</span>}
          {duty.length > 0 && <span className="duty-chip">值守</span>}
          {task.title || "未命名任务"}
        </span>
        <span className="tl-where" title={where}>
          {where}
        </span>
        <span className="tl-meta">{own ? `${own} 个会话` : task.firstMessage ? "第一句话已写好" : "还没有会话"}</span>
        <span className="tl-time" title={new Date(row.at).toLocaleString()}>
          {relativeTime(row.at)}
        </span>
      </button>
      <span className="tl-actions">
        <button type="button" className={pinned ? "tl-act on" : "tl-act"} onClick={onPin} aria-pressed={pinned} data-testid="list-pin">
          {pinned ? "取消钉住" : "钉住"}
        </button>
        {status !== "running" && (
          <button type="button" className="tl-act danger" onClick={onArchive} title="任务和它的会话一起归档；在「已归档」里能打开、恢复" data-testid="list-archive">
            归档
          </button>
        )}
      </span>
      {hits.length > 0 && (
        <span className="tl-hits">
          {hits.map((s) => (
            <button key={s.id} type="button" className="tl-hit" onClick={() => onOpenSession(s)} data-testid="list-session-hit">
              会话：{nameLine(s.title, "新会话")}
              {s.archivedAt ? "（已归档）" : ""}
            </button>
          ))}
          {row.sessions.length > 2 && <span className="tl-hit-more">还有 {row.sessions.length - 2} 个</span>}
        </span>
      )}
    </div>
  );
}
