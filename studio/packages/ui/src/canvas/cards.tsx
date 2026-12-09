import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { taskWhere, type CanvasNode, type Session, type SquadView, type Task, type Topic, type Workspace } from "@amo-studio/protocol";
import { relativeTime, SESSION_LOOK, taskSessions, taskStatus } from "../lib/status.js";
import { TaskMarks } from "../lib/taskMarks.js";

// The canvas's cards (stage 16 split out of CanvasPage.tsx): a task of the topic, a reference to another topic's task,
// and a note. A task's description shows on its card (two lines); a colour mark is its outline (data-color).

export const CARD_W = 220;
export const CARD_H = 66;
/** A card with a description: two more lines. */
export const CARD_H_DESC = 102;
export const NOTE_W = 180;
export const NOTE_H = 90;

/** How tall a task's card is (edges and placement go by it). */
export const cardHeight = (task: Task | undefined) => (task?.description ? CARD_H_DESC : CARD_H);

/**
 * The smallest a card may be dragged to (2026-10-29): a task or reference card keeps its title and status line (the
 * description gives way first), a note at least two lines.
 */
export const CARD_MIN = { w: 140, h: CARD_H };
export const NOTE_MIN = { w: 120, h: 56 };
/** A description line on a task or reference card; the card's first CARD_H are its title and status line. */
const DESC_LINE = 17;
/** A note's line when it has a size (its text is cut to the lines that fit, with an ellipsis). */
const NOTE_LINE = 18;

/** How many description lines fit a card dragged to `h` (2 at the card's own size); 0 hides the description. */
export const descLines = (h: number) => Math.max(0, Math.floor((h - CARD_H) / DESC_LINE));

interface CardEvents {
  selected: boolean;
  /** 画布审阅: the card has an open question or remark on it (highlighted). */
  flag?: "question" | "note";
  /** 连线's four side handles (2026-10-19). */
  handles?: ReactNode;
  onMouseDown(e: ReactMouseEvent): void;
  onContextMenu(e: ReactMouseEvent): void;
}

export function TaskCard({ node, task, sessions, workspaces, selected, flag, linking, handles, onOpen, onMouseDown, onContextMenu }: CardEvents & { node: CanvasNode; task: Task; sessions: readonly Session[]; workspaces: readonly Workspace[]; linking: boolean; onOpen(): void }) {
  const own = taskSessions(task, sessions);
  const status = taskStatus(own);
  const look = status ? SESSION_LOOK[status] : null;
  const live = own.filter((s) => !s.archivedAt).length;
  const where = taskWhere(task, workspaces);
  // An archived task keeps its card (2026-10-22): greyed, marked 已归档, so its links and dependencies still make sense.
  const archived = !!task.archivedAt;
  const size = node.size ?? { w: CARD_W, h: cardHeight(task) };
  const lines = node.size ? descLines(size.h) : 2;
  return (
    <div
      className={`canvas-card${archived ? " is-archived" : ""}${selected ? " selected" : ""}${linking ? " link-target" : ""}`}
      style={{ left: node.pos.x, top: node.pos.y, width: size.w, height: size.h }}
      role="button"
      tabIndex={0}
      aria-label={task.title || "未命名任务"}
      data-testid="canvas-card"
      data-node-id={node.id}
      data-group-id={node.groupId ?? ""}
      data-color={node.color}
      data-callout={flag}
      onMouseDown={onMouseDown}
      onContextMenu={onContextMenu}
      onDoubleClick={onOpen}
      onKeyDown={(e) => e.key === "Enter" && onOpen()}
    >
      <span className="canvas-card-title">
        {archived && (
          <span className="archived-mark" title="任务已归档：打开只能查看，在任务页「恢复任务」可放回看板" data-testid="canvas-card-archived">
            已归档
          </span>
        )}
        {!archived && <TaskMarks task={task} />}
        {task.title || "未命名任务"}
      </span>
      <span className="canvas-card-meta">
        {archived ? (
          <span>{[where, task.archivedAt ? `${relativeTime(task.archivedAt)}归档` : ""].filter(Boolean).join(" · ")}</span>
        ) : (
          <>
            <span className="dot" style={{ background: look?.dot ?? "var(--muted-dot)" }} />
            <span style={{ color: look?.text ?? "var(--text-dim)" }}>{look?.label ?? "未开始"}</span>
            <span>· {[where, live ? `${live} 个会话` : ""].filter(Boolean).join(" · ")}</span>
          </>
        )}
      </span>
      {task.description && lines > 0 && (
        <span className="canvas-card-desc" title={task.description} style={lines !== 2 ? { WebkitLineClamp: lines } : undefined} data-testid="canvas-card-desc">
          {task.description}
        </span>
      )}
      {handles}
    </div>
  );
}

export function RefCard({ node, target, topics, sessions, workspaces, selected, flag, handles, onOpen, onMouseDown, onContextMenu }: CardEvents & { node: CanvasNode; target: Task | undefined; topics: readonly Topic[]; sessions: readonly Session[]; workspaces: readonly Workspace[]; onOpen(): void }) {
  const gone = !target ? "任务不存在" : target.archivedAt ? "任务已归档" : "";
  const refStatus = target && !gone ? taskStatus(taskSessions(target, sessions)) : null;
  const refLook = refStatus ? SESSION_LOOK[refStatus] : null;
  const home = target ? `${topics.find((t) => t.id === target.topicId)?.title ?? "不在专题里"} / ${taskWhere(target, workspaces)}` : "";
  const described = !gone && target?.description;
  const size = node.size ?? { w: CARD_W, h: described ? CARD_H_DESC : CARD_H };
  const lines = node.size ? descLines(size.h) : 2;
  return (
    <div
      className={`canvas-card canvas-ref${gone ? " gone" : ""}${selected ? " selected" : ""}`}
      style={{ left: node.pos.x, top: node.pos.y, width: size.w, height: size.h }}
      role="button"
      tabIndex={0}
      aria-label={`引用 ${target?.title || "未命名任务"}`}
      title={gone ? "引用的任务已不在了；删掉这张卡片即可" : "引用卡片：任务属于别的专题，删掉卡片不影响任务"}
      data-testid="canvas-ref"
      data-node-id={node.id}
      data-group-id={node.groupId ?? ""}
      data-color={node.color}
      data-callout={flag}
      onMouseDown={onMouseDown}
      onContextMenu={onContextMenu}
      onDoubleClick={onOpen}
      onKeyDown={(e) => e.key === "Enter" && onOpen()}
    >
      <span className="canvas-card-title">
        <span className="ref-mark">引用</span>
        {gone && target ? `${gone} · ${target.title || "未命名任务"}` : gone || target?.title || "未命名任务"}
      </span>
      <span className="canvas-card-meta">
        {!gone && <span className="dot" style={{ background: refLook?.dot ?? "var(--muted-dot)" }} />}
        {!gone && <span style={{ color: refLook?.text ?? "var(--text-dim)" }}>{refLook?.label ?? "未开始"}</span>}
        <span className="ref-home">{gone ? "可以删掉这张卡片" : `· ${home}`}</span>
      </span>
      {described && lines > 0 && (
        <span className="canvas-card-desc" title={target.description} style={lines !== 2 ? { WebkitLineClamp: lines } : undefined}>
          {target.description}
        </span>
      )}
      {handles}
    </div>
  );
}

/**
 * A 小队 put into the topic (R5-10, 2026-12-09): its name, how its 领队 stands, how many 队员; a double-click opens its
 * page. `squad`: the live one; absent: archived (`name` then from the archived list, if known), greyed as an archived task.
 */
export function SquadCard({ node, squad, name, sessions, selected, flag, handles, onOpen, onMouseDown, onContextMenu }: CardEvents & { node: Extract<CanvasNode, { kind: "squad" }>; squad: SquadView | undefined; name: string | undefined; sessions: readonly Session[]; onOpen(): void }) {
  const lead = squad ? sessions.find((s) => s.id === squad.lead.sessionId) : undefined;
  const look = lead && !lead.archivedAt ? SESSION_LOOK[lead.status] : null;
  const title = squad?.name ?? name ?? "小队";
  const size = node.size ?? { w: CARD_W, h: CARD_H };
  return (
    <div
      className={`canvas-card canvas-squad${squad ? "" : " gone"}${selected ? " selected" : ""}`}
      style={{ left: node.pos.x, top: node.pos.y, width: size.w, height: size.h }}
      role="button"
      tabIndex={0}
      aria-label={`小队 ${title}`}
      title={squad ? "小队：双击打开小队页。它的领队和队员能读这个专题，但不是专题的主控" : "小队已归档：恢复后照常显示；要拿掉卡片，在小队页移出专题"}
      data-testid="canvas-squad"
      data-node-id={node.id}
      data-squad={node.squadId}
      data-group-id={node.groupId ?? ""}
      data-color={node.color}
      data-callout={flag}
      onMouseDown={onMouseDown}
      onContextMenu={onContextMenu}
      onDoubleClick={onOpen}
      onKeyDown={(e) => e.key === "Enter" && onOpen()}
    >
      <span className="canvas-card-title">
        <span className="ref-mark squad-mark">小队</span>
        {title}
      </span>
      <span className="canvas-card-meta">
        {squad ? (
          <>
            <span className="dot" style={{ background: look?.dot ?? "var(--muted-dot)" }} />
            <span style={{ color: look?.text ?? "var(--text-dim)" }} data-testid="canvas-squad-lead">
              领队{look ? look.label : "不在了"}
            </span>
            <span className="ref-home" data-testid="canvas-squad-members">
              · {squad.members ? `${squad.members} 个队员` : "还没有队员"}
            </span>
          </>
        ) : (
          <span className="ref-home">已归档</span>
        )}
      </span>
      {handles}
    </div>
  );
}

export function NoteCard({ node, selected, flag, handles, onMouseDown, onContextMenu, onEdit }: CardEvents & { node: Extract<CanvasNode, { kind: "note" }>; onEdit(): void }) {
  // Its own size grows with the text; dragged to a size (2026-10-29), the text is cut to the lines that fit.
  const size = node.size;
  const lines = size ? Math.max(1, Math.floor((size.h - 20) / NOTE_LINE)) : null;
  return (
    <div
      className={`canvas-note${size ? " is-sized" : ""}${selected ? " selected" : ""}`}
      style={size ? { left: node.pos.x, top: node.pos.y, width: size.w, height: size.h } : { left: node.pos.x, top: node.pos.y, width: NOTE_W, minHeight: NOTE_H }}
      data-testid="canvas-note"
      data-node-id={node.id}
      data-group-id={node.groupId ?? ""}
      data-color={node.color}
      data-callout={flag}
      onMouseDown={onMouseDown}
      onContextMenu={onContextMenu}
      onDoubleClick={onEdit}
    >
      {lines ? (
        <span className="canvas-note-text" style={{ WebkitLineClamp: lines }} title={node.text || undefined}>
          {node.text || <span className="dim">空便签，双击或在侧栏编辑</span>}
        </span>
      ) : (
        node.text || <span className="dim">空便签，双击或在侧栏编辑</span>
      )}
      {handles}
    </div>
  );
}
