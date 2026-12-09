import { useEffect, useRef, useState } from "react";
import { buildSessionTree, nameLine, type ModelProfile, type Session, type SessionNode, type Task, type Workspace } from "@amo-studio/protocol";
import { shortModel } from "../lib/profiles.js";
import { sessionModelName, storedChoices } from "../lib/choices.js";
import type { HostLink } from "../host/client.js";
import { useDragWidth } from "../lib/dragWidth.js";
import { needsPerson, relativeTime, SESSION_LOOK } from "../lib/status.js";
import { wakeLabel } from "../chat/WakeBar.js";
import { Mark } from "../chat/pickers.js";
import { ArchiveIcon, formatDay } from "./Archived.js";
import { useStoredIds } from "../lib/storedIds.js";
import { dutyOfSession, useDuty } from "../duty/duty.js";
import { ASK_FIRST_ON } from "../collab/release.js";
import { MarkTag } from "../lib/MarkTag.js";
import { ContextMenu } from "../lib/ContextMenu.js";
import { ArchiveUnder, canArchiveUnder, RESTORE_IN_LIST } from "./ArchiveUnder.js";
import { KIND_ICON } from "./SessionIcons.js";

const KIND = { main: "会话", fork: "分支", sub: "子 agent" } as const;

/**
 * 委派 (2026-10-22): a main session another session of the task started (session_start). The list shows it under that
 * one, like a subagent, with its own icon; it is archived on its own.
 */
const delegatedBy = (s: Session, all: readonly Session[]): Session | undefined =>
  s.parentId || !s.startedBy ? undefined : all.find((x) => x.id === s.startedBy);

/** The session a row hangs under in the list: its parent, or the one that started it. */
const listParent = (s: Session): string | null => s.parentId ?? s.startedBy ?? null;

const kindText = (s: Session, all: readonly Session[]): string => (delegatedBy(s, all) ? "委派会话" : s.kind === "main" ? "" : KIND[s.kind]);

interface SessionTreeProps {
  task: Task;
  sessions: readonly Session[];
  workspaces: readonly Workspace[];
  profiles: readonly ModelProfile[];
  selected: string | null;
  busy: boolean;
  onSelect(id: string): void;
  link: HostLink;
  onRestore(id: string): void;
  /** 全部恢复 of sessions archived together (R5-4). */
  onRestoreAll(ids: string[]): void;
  /** 归档会话 in a row's right-click menu. */
  onArchive(id: string): void;
  /** Unread mail per session id. */
  unread?: ReadonlyMap<string, number>;
  /**
   * Opens the 新会话 dialog (2026-11-17: a dialog, no longer a form in this list) — from the list of a task with no live
   * session; the task head's 新会话 opens it too.
   */
  onNewSession(): void;
  /**
   * 拖拽排序 (2026-11-17): saves the order of one level of the list (the main sessions, or those under one session).
   * Absent: the list is not reordered here (an archived task).
   */
  onReorder?(order: string[]): Promise<unknown>;
  /** Why the order cannot be changed here (a remote task whose computer has an older Studio); said when the person tries. */
  reorderBlocked?: string | null;
}

/** 拖拽排序: the drag in progress and where it would land, shared by every level of the list. */
interface OrderCtl {
  dragging: string | null;
  over: { id: string; after: boolean } | null;
  start(id: string): boolean;
  overAt(id: string, after: boolean | null): void;
  end(): void;
  /** Puts `id` at `to` among the rest of `level` (its index once `id` is taken out). */
  move(level: readonly string[], id: string, to: number): void;
}

/** Left column of the task page: session tree (forks and subagents indented), new session, archived area. Shown or hidden as a whole by 会话 in the task head (2026-10-15). */
export function SessionTree({ link, task, sessions, workspaces, profiles, selected, busy, onSelect, onNewSession, onRestore, onRestoreAll, onArchive, unread, onReorder, reorderBlocked }: SessionTreeProps) {
  // 拖拽排序 (2026-11-17): a new order shows at once; it stays until the sessions come back with it (or after a while).
  const [moved, setMoved] = useState<Record<string, number> | null>(null);
  const [orderNote, setOrderNote] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; after: boolean } | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const say = (text: string) => {
    setOrderNote(text);
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setOrderNote(null), 8000);
  };
  useEffect(() => () => clearTimeout(noteTimer.current), []);
  const live = sessions.filter((s) => !s.archivedAt).map((s) => (moved?.[s.id] !== undefined ? { ...s, rank: moved[s.id] } : s));
  useEffect(() => {
    if (moved && sessions.every((s) => moved[s.id] === undefined || s.rank === moved[s.id])) setMoved(null);
  }, [sessions]); // eslint-disable-line react-hooks/exhaustive-deps
  // An archived subtree shows once, by its top-most archived session.
  const archivedRoots = sessions.filter((s) => s.archivedAt && !sessions.some((p) => p.id === s.parentId && p.archivedAt));
  // Archived together (归档做完的子会话, R5-4): one row for all of them. A copy's are restored on its own computer, one by one.
  const together = new Map<string, Session[]>();
  if (!task.remote) for (const s of archivedRoots) together.set(s.archivedAt!, [...(together.get(s.archivedAt!) ?? []), s]);
  const batches = [...together].filter(([, roots]) => roots.length > 1).sort(([a], [b]) => b.localeCompare(a));
  const single = archivedRoots.filter((s) => !batches.some(([at]) => at === s.archivedAt));
  const [openBatch, setOpenBatch] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [tidying, setTidying] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  // The list's width, dragged at its right edge (2026-10-15).
  const listW = useDragWidth("amo.sessionListWidth", 236, 180, 480);
  // An archived session brought to the front (from search, Focus, or an archived task) shows its row. Only on a change
  // of selection: archiving the session in front leaves the folded list alone.
  const selectedArchived = sessions.some((s) => s.id === selected && s.archivedAt);
  useEffect(() => {
    if (selectedArchived) setShowArchived(true);
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps
  // An archived task takes no new sessions (stage 14): its banner restores it first.
  const closed = !!task.archivedAt;
  const profile = (id: string) => profiles.find((p) => p.id === id);

  // Folded sessions (10-22): their subagents, forks and 委派 sessions hide under「▸ N」, remembered per machine. A
  // session selected inside a folded one (from Focus, search, a link) opens the way to it.
  const folded = useStoredIds(TREE_FOLDED_KEY);
  useEffect(() => {
    const seen = new Set<string>();
    for (let s = live.find((x) => x.id === selected); s && !seen.has(s.id); s = live.find((x) => x.id === listParent(s!))) {
      seen.add(s.id);
      const up = listParent(s);
      if (up && folded.has(up)) folded.toggle(up);
    }
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  const tree = buildSessionTree(live, { delegated: true });
  const order: OrderCtl | null =
    closed || !onReorder
      ? null
      : {
          dragging,
          over,
          start: (id) => {
            if (reorderBlocked) {
              say(reorderBlocked);
              return false;
            }
            setDragging(id);
            return true;
          },
          overAt: (id, after) => setOver(after === null ? (cur) => (cur?.id === id ? null : cur) : { id, after }),
          end: () => {
            setDragging(null);
            setOver(null);
          },
          move: (level, id, to) => {
            if (reorderBlocked) return say(reorderBlocked);
            const rest = level.filter((x) => x !== id);
            const next = [...rest.slice(0, to), id, ...rest.slice(to)];
            if (next.every((x, i) => x === level[i])) return;
            setMoved((m) => ({ ...m, ...Object.fromEntries(next.map((x, i) => [x, i + 1])) }));
            onReorder(next).then(
              // The sessions normally come back first; should they not, the list follows them again after a while.
              () => setTimeout(() => setMoved(null), 3000),
              (err: unknown) => {
                setMoved(null);
                say(`顺序没改成：${err instanceof Error ? err.message : String(err)}`);
              },
            );
          },
        };
  // The model by name when known ("Opus 5.5"), from the last list this install saw.
  const modelOf = (s: Session) => {
    const p = profile(s.profileId);
    return (p && sessionModelName(storedChoices(p.id), s.options)) || shortModel(p);
  };
  const selectedLive = live.find((s) => s.id === selected) ?? null;
  // A session working in another project than its task's (session_start's workspace, 2026-10-22) says which.
  const elsewhere = (s: Session): string | null => {
    if (s.workspaceId === task.workspaceId) return null;
    const w = workspaces.find((x) => x.id === s.workspaceId);
    return w ? (w.builtin === "common" ? "公共目录" : w.name) : null;
  };

  const archivedRow = (s: Session) => {
    const p = profile(s.profileId);
    const modelText = (p && sessionModelName(storedChoices(p.id), s.options)) || shortModel(p);
    const meta = [kindText(s, sessions), modelText].filter(Boolean).join(" · ");
    return (
      <div key={s.id} className="srow archived-srow" aria-current={s.id === selected} data-testid="archived-row">
        <button
          type="button"
          className="srow-open"
          onClick={() => onSelect(s.id)}
          title={`查看这个已归档的会话（只读）${s.archivedAt ? `
${formatDay(s.archivedAt)} 归档` : ""}`}
        >
          <span className="srow-top">
            <ArchiveIcon size={13} />
            <span className="srow-title">{nameLine(s.title, "新会话")}</span>
            <span className="srow-time">{relativeTime(s.archivedAt ?? s.updatedAt)}</span>
          </span>
          <span className="srow-meta">
            <Mark profile={p} small />
            <span className="srow-meta-text">{[meta, "已归档"].filter(Boolean).join(" · ")}</span>
          </span>
        </button>
        <span className="srow-actions">
          <button type="button" className="link-btn" onClick={() => onSelect(s.id)}>
            查看
          </button>
          <button type="button" className="link-btn primary" disabled={busy} onClick={() => onRestore(s.id)}>
            恢复
          </button>
        </span>
      </div>
    );
  };
  const menuFor = menu && live.find((s) => s.id === menu.id);
  const tidy = tidying && sessions.find((s) => s.id === tidying);

  return (
    <>
    <aside className="session-list" aria-label="会话" style={{ flexBasis: listW.width }}>
      <div className="slist-head">
        <span className="nav-label">会话 {live.length}</span>
      </div>
      {orderNote && (
        <div className="slist-note" role="status" data-testid="session-order-note">
          {orderNote}
        </div>
      )}

      {!closed && live.length === 0 && (
        <div className="new-session-empty">
          <span className="settings-hint">这个任务还没有会话。</span>
          <button type="button" className="btn-primary small" disabled={busy} onClick={onNewSession} data-testid="new-session-empty">
            开始新会话…
          </button>
        </div>
      )}

      <div className="slist tree" role="tree" aria-label="会话树">
        <TreeLevel nodes={tree} all={live} elsewhere={elsewhere} depth={0} parentProfile={null} selected={selected} unread={unread} profileOf={profile} onSelect={onSelect} modelOf={modelOf} folded={folded} order={order} {...(closed ? {} : { onMenu: (id: string, x: number, y: number) => setMenu({ id, x, y }) })} />
      </div>
      {selectedLive && <SessionDetail session={selectedLive} all={live} project={elsewhere(selectedLive)} model={modelOf(selectedLive)} letters={unread?.get(selectedLive.id) ?? 0} />}

      {archivedRoots.length > 0 && (
        <div className="archived">
          <button type="button" className="archived-toggle" onClick={() => setShowArchived((v) => !v)} aria-expanded={showArchived} data-testid="archived-toggle">
            <span className="archived-caret" aria-hidden="true">
              {showArchived ? "▾" : "▸"}
            </span>
            <ArchiveIcon size={14} />
            已归档 {archivedRoots.length}
          </button>
          {showArchived &&
            batches.map(([at, roots]) => {
              const ids = sessions.filter((s) => s.archivedAt === at).map((s) => s.id);
              return (
                <div key={at} className="archived-batch" data-testid="archived-batch">
                  {formatDay(at)} <b>一起归档了 {ids.length} 个</b>
                  <span>
                    <button type="button" className="link-btn" aria-expanded={openBatch === at} onClick={() => setOpenBatch(openBatch === at ? null : at)} data-testid="archived-batch-open">
                      {openBatch === at ? "收起" : "展开"}
                    </button>
                    {!closed && (
                      <button type="button" className="link-btn primary" disabled={busy} onClick={() => onRestoreAll(ids)} data-testid="archived-batch-restore">
                        全部恢复
                      </button>
                    )}
                  </span>
                  {(openBatch === at || roots.some((s) => s.id === selected)) && <div>{roots.filter((s) => openBatch === at || s.id === selected).map(archivedRow)}</div>}
                </div>
              );
            })}
          {showArchived && single.map(archivedRow)}
        </div>
      )}
    </aside>
    {listW.handle("调整会话列表宽度")}
    {menu && menuFor && (
      <ContextMenu at={menu} label="会话" onClose={() => setMenu(null)} testId="session-row-menu">
        {canArchiveUnder(menuFor, live) && (
          <>
            <button
              type="button"
              role="menuitem"
              title="挑出它下面很久没动静的子 agent 和委派会话，一次归档；它自己不动"
              onClick={() => {
                setMenu(null);
                setTidying(menuFor.id);
              }}
              data-testid="session-row-archive-under"
            >
              归档做完的子会话…
            </button>
            <div className="menu-sep" role="separator" />
          </>
        )}
        <button
          type="button"
          role="menuitem"
          className="menu-danger"
          title="归档会话：变成只读，从它开出的分支一起归档；之后可以恢复"
          disabled={busy}
          onClick={() => {
            setMenu(null);
            onArchive(menuFor.id);
          }}
          data-testid="session-row-archive"
        >
          归档会话
        </button>
      </ContextMenu>
    )}
    {tidy && <ArchiveUnder link={link} session={tidy} restoreWhere={RESTORE_IN_LIST} onArchived={(ids) => selected && ids.includes(selected) && onSelect(tidy.id)} onClose={() => setTidying(null)} />}
    </>
  );
}

/** Beyond this depth the tree stops moving right (its lines still show the nesting), so titles keep their room. */
const MAX_INDENT = 4;

export const TREE_FOLDED_KEY = "amo.sessionTreeFolded";

/** Everything that hangs under a session, at any depth. */
const below = (node: SessionNode): Session[] => node.children.flatMap((c) => [c.session, ...below(c)]);

/**
 * One level of the session tree (2026-10-15, design B 「细线树」): each session one line — what it is (会话 / 子 agent /
 * 分支 / 委派会话), its name, its model where it differs from its parent's, and its state (a dot, or a word when it needs the
 * person). Children hang under it on their own thin line, to any depth.
 */
function TreeLevel({
  nodes,
  all,
  elsewhere,
  depth,
  parentProfile,
  selected,
  unread,
  profileOf,
  onSelect,
  modelOf,
  folded,
  order,
  onMenu,
}: {
  nodes: readonly SessionNode[];
  all: readonly Session[];
  elsewhere(s: Session): string | null;
  depth: number;
  parentProfile: string | null;
  selected: string | null;
  unread: ReadonlyMap<string, number> | undefined;
  profileOf(id: string): ModelProfile | undefined;
  onSelect(id: string): void;
  modelOf(s: Session): string;
  folded: { has(id: string): boolean; toggle(id: string): void };
  order: OrderCtl | null;
  /** A row right-clicked; absent: no menu (an archived task). */
  onMenu?(id: string, x: number, y: number): void;
}) {
  const duty = useDuty();
  // 拖拽排序: this level's sessions, the only ones a session of it changes places with.
  const level = nodes.map((n) => n.session.id);
  const afterMiddle = (e: React.DragEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return e.clientY > box.top + box.height / 2;
  };
  const ours = (id: string) => !!order?.dragging && order.dragging !== id && level.includes(order.dragging);
  return (
    <>
      {nodes.map((node) => {
        const s = node.session;
        const onDuty = dutyOfSession(duty, s.id);
        const look = SESSION_LOOK[s.status];
        const letters = unread?.get(s.id) ?? 0;
        const terminal = s.writer === "terminal-shared";
        const hidden = below(node);
        const open = !folded.has(s.id);
        // Folded, it still says when something under it needs the person.
        const alert = !open && hidden.some((x) => needsPerson(x.status) || x.status === "error");
        const cut = !open && !alert && hidden.some((x) => x.status === "interrupted");
        const starter = delegatedBy(s, all);
        const kind = starter ? "委派会话" : KIND[s.kind];
        const project = elsewhere(s);
        // 分支 (2026-11-10): where it was forked from; a peer stands beside its source, so its row says so too.
        const source = s.forkOf ? all.find((x) => x.id === s.forkOf!.sessionId) : undefined;
        const forkedFrom = s.forkOf ? `从「${source?.title || "会话"}」第 ${s.forkOf.turn} 轮分出` : "";
        const peer = !!s.forkOf && s.kind === "main";
        return (
          <div key={s.id} className="tree-node" role="none" data-drop={order?.over?.id === s.id && ours(s.id) ? (order.over.after ? "after" : "before") : undefined} data-dragging={order?.dragging === s.id || undefined}>
            <div
              className="tree-line"
              onDragOver={(e) => {
                // Only among the sessions of its own level (2026-11-17: never across, never under another).
                if (!order || !ours(s.id)) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = "move";
                order.overAt(s.id, afterMiddle(e));
              }}
              onDragLeave={(e) => {
                if (order && !e.currentTarget.contains(e.relatedTarget as Node | null)) order.overAt(s.id, null);
              }}
              onDrop={(e) => {
                if (!order || !ours(s.id)) return;
                e.preventDefault();
                e.stopPropagation();
                const from = order.dragging!;
                const rest = level.filter((x) => x !== from);
                order.move(level, from, rest.indexOf(s.id) + (afterMiddle(e) ? 1 : 0));
                order.end();
              }}
            >
              <button
                type="button"
                role="treeitem"
                className={depth > 0 ? "srow tree-row child" : "srow tree-row"}
                aria-current={s.id === selected}
                aria-level={depth + 1}
                title={[nameLine(s.title, "新会话"), [kind, modelOf(s), look.label, relativeTime(s.updatedAt)].join(" · "), starter ? `由「${nameLine(starter.title, "新会话")}」开的，单独归档` : "", forkedFrom ? `${forkedFrom}${peer ? "，平级会话，单独归档" : ""}` : "", project ? `在项目「${project}」里工作（和任务的项目不同）` : "", order && level.length > 1 ? "拖动可以调整顺序（同一层里），Alt ↑ / ↓ 也行" : ""].filter(Boolean).join("\n")}
                onClick={() => onSelect(s.id)}
                onContextMenu={(e) => {
                  if (!onMenu) return;
                  e.preventDefault();
                  onMenu(s.id, e.clientX, e.clientY);
                }}
                draggable={!!order && level.length > 1}
                onDragStart={(e) => {
                  if (!order) return;
                  e.stopPropagation();
                  if (!order.start(s.id)) return e.preventDefault();
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("application/x-amo-session", s.id);
                }}
                onDragEnd={() => order?.end()}
                onKeyDown={(e) => {
                  // Alt ↑ / ↓ moves it among its level, as dragging does (and not the conversation's Alt ↑ / ↓ to the replies).
                  if (!order || !e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const to = level.indexOf(s.id) + (e.key === "ArrowDown" ? 1 : -1);
                  if (to < 0 || to >= level.length) return;
                  order.move(level, s.id, to);
                  // The row moves in the list: keep it focused for the next press.
                  setTimeout(() => document.querySelector<HTMLElement>(`[data-session-id="${s.id}"]`)?.focus());
                }}
                data-session-id={s.id}
                data-testid="session-row"
                data-kind={s.kind}
                data-delegated={starter ? true : undefined}
                data-depth={depth}
              >
                <span className="tree-icon">{KIND_ICON[starter ? "delegated" : s.kind]}</span>
                <span className="srow-title">{nameLine(s.title, "新会话")}</span>
                {peer && (
                  <span className="tree-ws" title={forkedFrom} data-testid="session-forked-from">
                    第 {s.forkOf!.turn} 轮分出
                  </span>
                )}
                {project && (
                  <span className="tree-ws" data-testid="session-project">
                    {project}
                  </span>
                )}
                {s.askFirst && (
                  <span className="tree-ask" title={ASK_FIRST_ON} data-testid="session-ask-chip">
                    先问
                  </span>
                )}
                {letters > 0 && (
                  <span className="srow-mail" aria-label={`${letters} 条留言`} title={`${letters} 条留言`} data-testid="session-mail">
                    {letters}
                  </span>
                )}
                {terminal && (
                  <span className="tree-term" aria-label="终端已接入" title="终端已接入">
                    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
                      <rect x="2" y="3" width="12" height="10" rx="1.5" />
                      <path d="M5 7l2 1.5L5 10M8.5 10.5H11" />
                    </svg>
                  </span>
                )}
                {s.profileId !== parentProfile && <Mark profile={profileOf(s.profileId)} small />}
                {s.wake && (s.wake.loop || s.wake.limit) && (
                  <span className="tree-wake" data-kind={s.wake.limit ? "limit" : "loop"} data-testid="session-wake">
                    {wakeLabel(s.wake)}
                  </span>
                )}
                {onDuty.started && (
                  <MarkTag id="duty" label="值守开的" title={onDuty.startedBy ? `值守项「${onDuty.startedBy.title}」开的会话` : "值守开的会话（那一项已经删了）"} testId="session-duty" />
                )}
                {onDuty.set.length > 0 && (
                  <MarkTag id="duty" label="设了值守" title={`这个会话设了值守：${onDuty.set.map((i) => `${i.title}（${i.enabled ? "开着" : "关着"}）`).join("、")}`} testId="session-duty-set" />
                )}
                <TreeState status={s.status} />
              </button>
              {hidden.length > 0 && (
                <button
                  type="button"
                  className="tree-fold"
                  aria-expanded={open}
                  aria-label={open ? `收起下面的 ${hidden.length} 个会话` : `展开下面的 ${hidden.length} 个会话`}
                  title={open ? "收起下面的子 agent、分支和委派会话" : alert ? "下面有会话等你处理，展开看" : cut ? "下面有会话被中断了，展开看" : "展开下面的子 agent、分支和委派会话"}
                  data-alert={alert || undefined}
                  data-cut={cut || undefined}
                  onClick={() => folded.toggle(s.id)}
                  data-testid="session-fold"
                >
                  {open ? "▾" : "▸"} {hidden.length}
                </button>
              )}
            </div>
            {open && node.children.length > 0 && (
              <div className={depth + 1 >= MAX_INDENT ? "tree-children flat" : "tree-children"} role="group">
                <TreeLevel nodes={node.children} all={all} elsewhere={elsewhere} depth={depth + 1} parentProfile={s.profileId} selected={selected} unread={unread} profileOf={profileOf} onSelect={onSelect} modelOf={modelOf} folded={folded} order={order} {...(onMenu ? { onMenu } : {})} />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

/**
 * A row's state at its end: a word when it needs the person or stopped badly — 被中断 too (2026-10-28: a main session cut
 * off from outside, a subagent stopped before it finished) — else a dot. The 小队's tree shows its sessions so (R5-17).
 */
export function TreeState({ status }: { status: Session["status"] }) {
  const look = SESSION_LOOK[status];
  if (needsPerson(status) || status === "error" || status === "interrupted")
    return (
      <span className="tree-badge" style={{ color: look.text }}>
        {look.label}
      </span>
    );
  return <span className={`tree-dot ${status}`} style={{ background: status === "completed" ? "transparent" : look.dot }} title={look.label} aria-label={look.label} />;
}

/** Under the tree: the selected session in words — what it is, model, state, when, and what hangs under it. */
function SessionDetail({ session: s, all, project, model, letters }: { session: Session; all: readonly Session[]; project: string | null; model: string; letters: number }) {
  const look = SESSION_LOOK[s.status];
  const under = (id: string): Session[] => all.filter((x) => listParent(x) === id).flatMap((x) => [x, ...under(x.id)]);
  const below = under(s.id);
  const subs = below.filter((x) => x.kind === "sub");
  const forks = below.filter((x) => x.kind === "fork");
  const delegated = below.filter((x) => delegatedBy(x, all));
  const starter = delegatedBy(s, all);
  const parts = [
    subs.length ? `${subs.length} 个子 agent${subs.some((x) => x.status === "running") ? `（${subs.filter((x) => x.status === "running").length} 个在运行）` : ""}` : "",
    forks.length ? `${forks.length} 个分支` : "",
    delegated.length ? `${delegated.length} 个委派会话` : "",
    below.some((x) => needsPerson(x.status)) ? `${below.filter((x) => needsPerson(x.status)).length} 个等你处理` : "",
  ].filter(Boolean);
  return (
    <div className="slist-detail" data-testid="session-detail">
      <span className="slist-detail-title">{nameLine(s.title, "新会话")}</span>
      <span>
        {[kindText(s, all), model].filter(Boolean).join(" · ")} · <span style={{ color: look.text }}>{look.label}</span> · {relativeTime(s.updatedAt)}
      </span>
      {starter && <span>由「{nameLine(starter.title, "新会话")}」开的</span>}
      {project && <span>在项目「{project}」里工作</span>}
      {parts.length > 0 && <span>{parts.join(" · ")}</span>}
      {(letters > 0 || s.writer === "terminal-shared") && <span>{[letters > 0 ? `${letters} 条留言` : "", s.writer === "terminal-shared" ? "终端已接入" : ""].filter(Boolean).join(" · ")}</span>}
    </div>
  );
}

/** The chevron of the fold buttons (左栏, 会话列表). */
export function FoldIcon({ dir }: { dir: "left" | "right" }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" className="fold-icon">
      <path d={dir === "left" ? "M10 3 5 8l5 5" : "M6 3l5 5-5 5"} />
    </svg>
  );
}
