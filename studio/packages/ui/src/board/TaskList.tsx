import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { isCommon, type ModelProfile, type Session, type SessionLatest, type SessionStatus, type StateSnapshot, type StudioSettings, type Task, type Workspace } from "@amo-studio/protocol";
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
import { shortModel } from "../lib/profiles.js";
import { TaskMarks } from "../lib/taskMarks.js";
import { copyStatus, useRemote, type CopyStatus } from "../remote/remote.js";
import { useSessionLatest } from "./sessionLatest.js";
import { filterSquads, ListSquads } from "../squads/ListSquads.js";
import { isWorking, type SquadNow } from "../squads/model.js";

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
  deskTaskId = null,
  squads = [],
  asked = new Map(),
  onOpenSquad,
  onOpen,
}: {
  link: HostLink;
  state: StateSnapshot;
  settings: StudioSettings | null;
  /** Open decisions and unread mail per task (they make a task 等你). */
  asks: ReadonlyMap<string, number>;
  /** 工作台 (测试功能, 2026-12-02): the 工作台主控's task, drawn apart. */
  deskTaskId?: string | null;
  /** 小队 (R4-2, 2026-12-07): a block each under 钉住. */
  squads?: readonly SquadNow[];
  asked?: ReadonlyMap<string, string>;
  onOpenSquad?(squadId: string, sessionId?: string): void;
  onOpen(task: Task, sessionId?: string): void;
}) {
  const filter = useListFilter();
  // A remote task's 远程 mark greys while its computer is away (as on the board's cards).
  const remote = useRemote(link);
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
  // With the 小队's own sessions (in no task): the two filters find those too.
  const alone = squads.flatMap((q) => q.people.filter((x) => !x.p.taskId));
  const counts = { waiting: all.filter((h) => h.status === "waiting").length + alone.filter((x) => x.needs).length, running: all.filter((h) => h.status === "running").length + alone.filter((x) => !x.needs && isWorking(x)).length };
  const filtering = hasFilter(filter.chips, filter.text);
  const foundSquads = filterSquads(squads, world, filter.chips, filter.text);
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

  // The words after each shown session's title (sessionLatest.ts): only the sessions of tiers that are open.
  const shownKey = order.join(",");
  const shownSessions = useMemo(() => {
    const shownTasks = new Set(order);
    return state.sessions.filter((s) => s.taskId && shownTasks.has(s.taskId) && s.kind === "main" && !s.archivedAt);
  }, [state.sessions, shownKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const latest = useSessionLatest(link, shownSessions);

  const click = (e: MouseEvent, task: Task, sessionId?: string) => {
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
    onOpen(task, sessionId);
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
      copy={copyStatus(r.task, remote)}
      workspaces={state.workspaces}
      topicName={r.task.topicId ? (state.topics.find((t) => t.id === r.task.topicId)?.title ?? null) : null}
      showProject={!grouped && !oneProject}
      showTopic={!oneTopic}
      sessions={state.sessions}
      profiles={state.profiles}
      latest={latest}
      pinned={pinned.includes(r.task.id)}
      desk={r.task.id === deskTaskId}
      selected={selected.has(r.task.id)}
      selecting={selected.size > 0}
      onClick={(e, sessionId) => click(e, r.task, sessionId)}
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
          const squadTier = k === "today" && foundSquads.length > 0 ? <ListSquads key="squads" link={link} squads={foundSquads} asked={asked} filtering={filtering} onOpen={(q, s) => onOpenSquad?.(q, s)} /> : null;
          // Empty tiers are left out, except 更早 (its 整理… is there) while nothing is filtered.
          if (!list.length && (k !== "older" || filtering)) return squadTier;
          const isOpen = open(k);
          const tier = (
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
          return squadTier ? [squadTier, tier] : tier;
        })}
        {!rows.length && !(filtering && foundSquads.length) && (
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
      {!undo && settings?.autoArchived && (
        <div className="tl-undo" role="status" data-testid="auto-archived-bar">
          自动归档了 {settings.autoArchived.taskIds.length} 个任务
          <button type="button" className="link-btn primary" onClick={() => void call(link, "POST /api/retention/notice", {}, { undo: true }).catch(fail)} data-testid="auto-archived-undo">
            撤销
          </button>
          <button type="button" className="link-btn" aria-label="关掉" onClick={() => void call(link, "POST /api/retention/notice", {}, { undo: false }).catch(fail)}>
            ×
          </button>
        </div>
      )}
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

/** A session's mark in the list: ● 在跑, ! 等你 (approval, answer, review) or 出错, ✓ 完成, ◌ 中断, ○ 停着. */
const SESSION_MARK: Record<SessionStatus, { mark: string; cls: string; word: string }> = {
  running: { mark: "●", cls: "running", word: "在跑" },
  "awaiting-approval": { mark: "!", cls: "waiting", word: "等你批准" },
  "awaiting-answer": { mark: "!", cls: "waiting", word: "等你回答" },
  "awaiting-review": { mark: "!", cls: "waiting", word: "等你看" },
  error: { mark: "!", cls: "error", word: "出错了" },
  idle: { mark: "○", cls: "", word: "停着" },
  completed: { mark: "✓", cls: "", word: "完成" },
  interrupted: { mark: "◌", cls: "", word: "中断了" },
};

/** Shown sessions of a task with several before the rest fold into 「还有 N 个会话」. */
const SHOWN_SESSIONS = 3;

/** A session in the middle of a turn: replying now (or waiting for the person before it can go on). */
const IN_TURN: ReadonlySet<SessionStatus> = new Set(["running", "awaiting-approval", "awaiting-answer"]);

/**
 * When a session last replied, for the list (2026-12-02, the user: task 里列出的多个 session……按照回复的顺序走): in a
 * turn, now — its updatedAt moves with the turn; otherwise when its last turn ended (endedAt: renaming, auto-naming,
 * settings and reordering move updatedAt, not it); one whose turn never ended, when it was made; an older Host's,
 * updatedAt.
 */
export function replyAt(s: Session): string {
  if (IN_TURN.has(s.status)) return s.updatedAt;
  return s.endedAt === undefined ? s.updatedAt : (s.endedAt ?? s.createdAt);
}

/**
 * A task's main sessions in the list: those the filter found first, then those in a turn, then by their last reply,
 * newest first — not the task page's order (its rank), which stays the task's own.
 */
export function listSessions(task: Task, sessions: readonly Session[], hits: readonly Session[] = []): Session[] {
  const hit = new Set(hits.map((s) => s.id));
  return sessions
    .filter((s) => s.taskId === task.id && s.kind === "main" && !s.archivedAt)
    .sort((a, b) => Number(hit.has(b.id)) - Number(hit.has(a.id)) || Number(IN_TURN.has(b.status)) - Number(IN_TURN.has(a.status)) || replyAt(b).localeCompare(replyAt(a)));
}

function LatestWords({ latest }: { latest: SessionLatest | undefined }) {
  if (!latest || latest.kind === "none") return <span className="tl-latest" />;
  const who = latest.kind === "approve" ? "等你批准：" : latest.kind === "ask" ? "等你回答：" : latest.kind === "reply" ? "AI：" : latest.kind === "user" ? "你：" : latest.kind === "error" ? "出错：" : "";
  return (
    <span className={`tl-latest k-${latest.kind}`} title={latest.text} data-testid="list-latest">
      {who && <span className="tl-who">{who}</span>}
      {latest.text}
    </span>
  );
}

/**
 * A task in the list, its sessions first (2026-12-01, plans/done/task-list-sessions.md, C 任务分组): one main session → one
 * row, the session's title and the task after it; several → a thin head (the task) and a row per session under it, past
 * SHOWN_SESSIONS folded; none → the task's own row. 钉住 / 归档 / ticking are the task's.
 */
function TaskRow({
  row,
  copy,
  workspaces,
  topicName,
  showProject,
  showTopic,
  sessions,
  profiles,
  latest,
  pinned,
  desk = false,
  selected,
  selecting,
  onClick,
  onToggle,
  onPin,
  onArchive,
  onOpenSession,
}: {
  row: Row;
  copy: CopyStatus | null;
  workspaces: readonly Workspace[];
  topicName: string | null;
  showProject: boolean;
  showTopic: boolean;
  sessions: readonly Session[];
  profiles: readonly ModelProfile[];
  latest: ReadonlyMap<string, SessionLatest>;
  pinned: boolean;
  desk?: boolean;
  selected: boolean;
  selecting: boolean;
  onClick(e: MouseEvent, sessionId?: string): void;
  onToggle(): void;
  onPin(): void;
  onArchive(): void;
  onOpenSession(s: Session): void;
}) {
  const { task, status } = row;
  const [unfolded, setUnfolded] = useState(false);
  const ws = workspaces.find((w) => w.id === task.workspaceId);
  const project = showProject && ws && !isCommon(ws) ? ws.name : null;
  // A remote task's device is on its 远程 mark (2026-12-01); after the name only its project there, when that computer says it.
  const where = task.remote ? task.remote.project ?? "" : [project, showTopic && topicName ? `专题 ${topicName}` : ""].filter(Boolean).join(" · ");
  const own = listSessions(task, sessions, row.sessions);
  const hitCount = row.sessions.filter((s) => own.some((o) => o.id === s.id)).length;
  const shown = unfolded ? own : own.slice(0, Math.max(SHOWN_SESSIONS, hitCount));
  const rest = own.length - shown.length;
  // Archived sessions the filter found: named under the task, as before (they have no row of their own).
  const archivedHits = row.sessions.filter((s) => s.archivedAt);
  const taskName = task.title || "未命名任务";
  const badges = <TaskMarks task={task} copy={copy} desk={desk} />;
  const check = <input type="checkbox" className={selecting ? "tl-check on" : "tl-check"} checked={selected} onChange={onToggle} aria-label={`选中「${taskName}」`} data-testid="list-check" />;
  const actions = (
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
  );
  const subsOf = (s: Session) => sessions.filter((c) => c.parentId === s.id && !c.archivedAt && c.kind !== "main").length;
  const sessionMain = (s: Session, withTask: boolean) => {
    const look = SESSION_MARK[s.status];
    const subs = subsOf(s);
    const profile = profiles.find((p) => p.id === s.profileId);
    const name = nameLine(s.title, "新会话");
    // The task after the session's title, unless it says the same.
    const after = [name !== taskName ? taskName : "", where].filter(Boolean).join(" · ");
    return (
      <button type="button" className="tl-main" onClick={(e) => onClick(e, s.id)} title="打开这个会话；Ctrl 点选任务，Shift 连选" data-testid="list-session" data-session-id={s.id}>
        <span className={`tl-mark ${look.cls}`} title={look.word} aria-label={look.word}>
          {look.mark}
        </span>
        <span className="tl-title">
          {withTask && badges}
          <span className="tl-sname">{name}</span>
          {subs > 0 && <span className="tl-subs">▸ {subs} 个子会话</span>}
          {withTask && after && (
            <span className="tl-task" title={after}>
              {after}
            </span>
          )}
        </span>
        <LatestWords latest={latest.get(s.id)} />
        <span className="tl-model">{profile ? shortModel(profile) : ""}</span>
        <span className="tl-time" title={new Date(replyAt(s)).toLocaleString()}>
          {relativeTime(replyAt(s))}
        </span>
      </button>
    );
  };
  const hits = archivedHits.length > 0 && (
    <span className="tl-hits">
      {archivedHits.slice(0, 2).map((s) => (
        <button key={s.id} type="button" className="tl-hit" onClick={() => onOpenSession(s)} data-testid="list-session-hit">
          会话：{nameLine(s.title, "新会话")}（已归档）
        </button>
      ))}
    </span>
  );
  const rowClass = ["tl-row", selected ? "sel" : "", desk ? "desk" : "", `st-${status}`].filter(Boolean).join(" ");

  if (own.length <= 1) {
    const only = own[0];
    return (
      <div className={rowClass} data-testid="list-row" data-task-id={task.id} data-status={status}>
        {check}
        {only ? (
          sessionMain(only, true)
        ) : (
          <button type="button" className="tl-main" onClick={(e) => onClick(e)} title="打开任务；Ctrl 点选，Shift 连选">
            <span className={`tl-mark ${status}`} title={STATUS_WORDS[status]} aria-label={STATUS_WORDS[status]}>
              {STATUS_MARKS[status]}
            </span>
            <span className="tl-title">
              {badges}
              <span className="tl-sname">{taskName}</span>
              {where && <span className="tl-task">{where}</span>}
            </span>
            <span className="tl-latest k-none">{task.firstMessage ? "第一句话已写好，还没开始" : "还没有会话"}</span>
            <span className="tl-model" />
            <span className="tl-time" title={new Date(row.at).toLocaleString()}>
              {relativeTime(row.at)}
            </span>
          </button>
        )}
        {actions}
        {hits}
      </div>
    );
  }
  return (
    <div className={["tl-group", selected ? "sel" : "", desk ? "desk" : "", `st-${status}`].filter(Boolean).join(" ")} data-testid="list-row" data-task-id={task.id} data-status={status}>
      <div className="tl-row tl-ghead">
        {check}
        <button type="button" className="tl-gmain" onClick={(e) => onClick(e)} title="打开任务；Ctrl 点选，Shift 连选">
          {badges}
          <span className="tl-gname">{taskName}</span>
          {where && <span className="tl-gwhere">{where}</span>}
          <span className="tl-gcount">· {own.length} 个会话</span>
          <span className="tl-grule" />
        </button>
        {actions}
      </div>
      {shown.map((s) => (
        <div className="tl-row tl-srow" key={s.id}>
          {sessionMain(s, false)}
        </div>
      ))}
      {rest > 0 && (
        <button type="button" className="tl-more" onClick={() => setUnfolded(true)} data-testid="list-more-sessions">
          ▸ 还有 {rest} 个会话（{own.slice(shown.length).map((s) => nameLine(s.title, "新会话")).join("、")}）
        </button>
      )}
      {unfolded && own.length > SHOWN_SESSIONS && (
        <button type="button" className="tl-more" onClick={() => setUnfolded(false)}>
          ▾ 收起
        </button>
      )}
      {hits}
    </div>
  );
}
