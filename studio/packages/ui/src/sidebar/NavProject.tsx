import { useState, type MouseEvent } from "react";
import { nameLine, type Task } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { AttentionItems, QuietMark, type AttentionControl } from "../lib/AttentionMenu.js";
import { ContextMenu } from "../lib/ContextMenu.js";
import { ConfirmDialog } from "../lib/ConfirmDialog.js";
import { copyTaskRef } from "../lib/copyRef.js";
import { showToast } from "../lib/toast.js";
import { ArchiveIcon } from "../task/Archived.js";
import { NameField } from "../task/EditableName.js";
import { MARK_WORD, splitRows, type ProjectRow } from "./model.js";
import { StateMark } from "./parts.js";

interface Props {
  link: HostLink;
  rows: readonly ProjectRow[];
  section: "pinned" | "project" | "common";
  current: string | null;
  pins: readonly string[];
  attentionFor(task: Task): AttentionControl;
  canRename(task: Task): boolean;
  onOpen(row: ProjectRow): void;
}

const fail = (err: unknown) => showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true });

/** The same task actions in all three places. 置顶 edits the task list's pins independently of 关注. */
export function NavProjectRows({ link, rows, section, current, pins, attentionFor, canRename, onOpen }: Props) {
  const [all, setAll] = useState(false);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [archiving, setArchiving] = useState<Task | null>(null);
  const [busy, setBusy] = useState(false);
  const target = rows.find((r) => r.task.id === menu?.id);
  const pinned = !!target && pins.includes(target.task.id);
  const shown = section === "project" ? splitRows(rows) : rows;
  const openMenu = (e: MouseEvent, id: string) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    setMenu({ id, x: e.clientX || rect.left, y: e.clientY || rect.bottom });
  };
  const archive = async (task: Task) => {
    setBusy(true);
    try {
      await call(link, "POST /api/tasks/:id/archive", { id: task.id });
      showToast(task.remote ? "已清掉这台电脑上的副本" : "任务已归档，可在「已归档」里恢复");
      setArchiving(null);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };
  const line = (r: ProjectRow) => {
    const { task, session, mark, at, quiet, tracked, running } = r;
    if (editing === task.id) return <NameField key={task.id} className="nav-rename" value={task.title} label="任务名" onClose={() => setEditing(null)} onSave={(title) => void call(link, "PATCH /api/tasks/:id", { id: task.id }, { title }).catch(fail)} />;
    const title = task.title || nameLine(session?.title ?? "", "未命名任务");
    const info = [pins.includes(task.id) && "钉住", tracked && "追踪", quiet ? "不打扰" : MARK_WORD[mark], r.count > 1 && `${r.count} 段对话，打开最近一段`].filter(Boolean).join(" · ");
    const tip = `${title}\n${info}\n最后更新 ${new Date(at).toLocaleString()}`;
    return (
      <div key={task.id} className="sb-task" onContextMenu={(e) => openMenu(e, task.id)}>
        <button type="button" className={quiet ? "nav-row sb-one quiet" : "nav-row sb-one"} aria-current={task.id === current} onClick={() => onOpen(r)} title={tip} data-testid="nav-task" data-task-id={task.id} data-nav-session={session?.id}>
          <span className="name">{title}</span>
          {quiet ? <QuietMark /> : <StateMark mark={mark} />}
        </button>
        <div className="sb-acts">
          <button type="button" title={running ? "在跑的任务不能归档" : "归档"} aria-label="归档" disabled={running} onClick={() => setArchiving(task)} data-testid="nav-archive"><ArchiveIcon size={14} /></button>
          <button type="button" title="更多" aria-label="更多" aria-haspopup="menu" onClick={(e) => openMenu(e, task.id)} data-testid="nav-more">⋯</button>
        </div>
      </div>
    );
  };
  return (
    <div className={section === "project" ? "sb-under" : "sb-flat"} data-testid={`nav-${section}-rows`}>
      {!rows.length && <div className="sb-quiet">暂无其他任务</div>}
      {(all ? rows : shown).map(line)}
      {shown.length < rows.length && <button type="button" className="nav-more sb-more" aria-expanded={all} onClick={() => setAll(!all)} data-testid="nav-project-more">{all ? "收起" : "显示更多"}</button>}
      {menu && target && (
        <ContextMenu at={menu} label="任务" onClose={() => setMenu(null)} className="attention-menu sb-menu" testId="nav-task-menu">
          <button type="button" role="menuitem" data-testid="nav-task-pin" onClick={() => {
            setMenu(null);
            const id = target.task.id;
            void call(link, "PUT /api/settings", {}, { pinnedTasks: pinned ? pins.filter((p) => p !== id) : [...pins, id] }).catch(fail);
          }}>{pinned ? "取消置顶" : "置顶"}{target.tracked && <span className="attention-hint">追踪中的任务也会置顶</span>}</button>
          <div className="menu-sep" role="separator" />
          <div className="sb-menu-title">关注</div>
          <AttentionItems control={attentionFor(target.task)} what="这个任务" onDone={() => setMenu(null)} />
          <div className="menu-sep" role="separator" />
          <button type="button" role="menuitem" disabled={!canRename(target.task)} onClick={() => { setMenu(null); setEditing(target.task.id); }}>重命名</button>
          <button type="button" role="menuitem" onClick={() => { setMenu(null); void copyTaskRef(target.task.title, target.task.id); }}>复制编号</button>
          <button type="button" role="menuitem" className="menu-danger" disabled={target.running} onClick={() => { setMenu(null); setArchiving(target.task); }}>归档</button>
        </ContextMenu>
      )}
      {archiving && <ConfirmDialog title={`归档任务「${archiving.title}」？`} action="归档" danger busy={busy} onCancel={() => setArchiving(null)} onConfirm={() => void archive(archiving)} testId="nav-archive-confirm">
        {archiving.remote ? "这会清掉这台电脑上的副本，原任务不受影响。" : "任务和它的对话会一起归档，可以在「已归档」里恢复。"}
      </ConfirmDialog>}
    </div>
  );
}
