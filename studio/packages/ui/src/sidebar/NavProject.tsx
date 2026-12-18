import { useState } from "react";
import { nameLine } from "@amo-studio/protocol";
import { splitRows, type ProjectNow, type ProjectRow } from "./model.js";
import { Ago, Chevron, StateMark } from "./parts.js";

// What a project shows under its row in the left column (R6-32, the user 12-18): a task with one session one row, with
// several a task head that opens to its sessions; each with how it stands. A click opens the conversation.

export function NavProjectRows({ now, current, isOpen, toggle, onOpenSession, onOpenTask }: { now: ProjectNow; current: string | null; isOpen(id: string, busy: boolean): boolean; toggle(id: string, busy: boolean): void; onOpenSession(sessionId: string): void; onOpenTask(taskId: string): void }) {
  const [all, setAll] = useState(false);
  const { shown, rest } = splitRows(now.rows);
  const list = all ? now.rows : shown;
  if (!now.rows.length) return <div className="sb-quiet sb-indent">还没有任务</div>;
  const line = (r: ProjectRow) => {
    if (r.kind === "session")
      return (
        <button key={r.key} type="button" className="nav-row sb-one" aria-current={r.session.id === current} onClick={() => onOpenSession(r.session.id)} title={[r.task.title, nameLine(r.session.title, "新会话")].filter(Boolean).join("\n")} data-testid="nav-session" data-session-id={r.session.id}>
          <StateMark mark={r.mark} />
          <span className="name">{r.task.title || nameLine(r.session.title, "新会话")}</span>
          <Ago at={r.at} />
        </button>
      );
    if (r.kind === "empty")
      return (
        <button key={r.key} type="button" className="nav-row sb-one" onClick={() => onOpenTask(r.task.id)} title={r.task.title} data-testid="nav-task" data-task-id={r.task.id}>
          <StateMark mark={r.mark} />
          <span className="name">{r.task.title || "未命名任务"}</span>
          <span className="sb-tm">还没开始</span>
        </button>
      );
    const busy = r.sessions.some((x) => x.mark === "run" || x.mark === "wait" || x.mark === "bad");
    const open = isOpen(`t:${r.task.id}`, busy);
    return (
      <div key={r.key} className="sb-taskgroup" data-testid="nav-task-group" data-task-id={r.task.id}>
        <div className="sb-line">
          <Chevron open={open} label={`「${r.task.title}」的会话`} onClick={() => toggle(`t:${r.task.id}`, busy)} testId="nav-task-chev" />
          <button type="button" className="nav-row sb-one sb-taskhead" onClick={() => onOpenTask(r.task.id)} title={`${r.task.title}\n${r.sessions.length} 个会话；点这里打开任务`} data-testid="nav-task" data-task-id={r.task.id}>
            <StateMark mark={r.mark} />
            <span className="name">{r.task.title || "未命名任务"}</span>
            <span className="sb-tm">{r.sessions.length} 个会话</span>
          </button>
        </div>
        {open &&
          r.sessions.map(({ session: s, mark }) => (
            <button key={s.id} type="button" className="nav-row sb-one sb-deep" aria-current={s.id === current} onClick={() => onOpenSession(s.id)} title={nameLine(s.title, "新会话")} data-testid="nav-session" data-session-id={s.id}>
              <StateMark mark={mark} />
              <span className="name">{nameLine(s.title, "新会话")}</span>
            </button>
          ))}
      </div>
    );
  };
  return (
    <div className="sb-under" data-testid="nav-project-rows">
      {list.map(line)}
      {rest.length > 0 && (
        <button type="button" className="nav-more sb-more" onClick={() => setAll(!all)} data-testid="nav-project-more">
          {all ? "收起" : `还有 ${rest.length} 条`}
        </button>
      )}
    </div>
  );
}
