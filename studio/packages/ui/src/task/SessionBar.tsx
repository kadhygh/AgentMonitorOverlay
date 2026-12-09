import { useState, type ComponentProps } from "react";
import { capabilitiesOf, isCommon, taskLeadIn, type ModelProfile, type Session, type Task, type TodoView, type Workspace } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { openReview, useIsGitRepo } from "../gitreview/open.js";
import { sessionModelName, useProfileChoices } from "../lib/choices.js";
import { copySessionRef } from "../lib/copyRef.js";
import { shortModel } from "../lib/profiles.js";
import { showToast } from "../lib/toast.js";
import type { CopyStatus } from "../remote/remote.js";
import { CoworkBar, CoworkJoinDialog, useCoworkJoined } from "../teamrelay/Cowork.js";
import { mainSessionId } from "../viewer/owner.js";
import { ArchiveUnder, canArchiveUnder, RESTORE_IN_DATA, RESTORE_IN_LIST } from "./ArchiveUnder.js";
import { SessionBanners, SessionHead } from "./SessionHead.js";
import { forkOffOf, sessionRuntime } from "./SessionThread.js";
import { canBindTodo, loadTodoForBind, TodoBindDialog, type TodoBindTarget } from "./TodoBindDialog.js";

type HeadProps = ComponentProps<typeof SessionHead>;

/** What differs per page: 追踪, 归档, 起小队, and what the 小队页 puts on the bar. */
export type SessionBarPage = Pick<HeadProps, "tracked" | "onTrack" | "trackWhat" | "onArchive" | "archiveOff" | "squad" | "compact" | "before" | "after" | "actions" | "menu">;

/**
 * SessionHead with what its buttons do, the banners and the 协作 under it, and the dialogs it opens: one wiring for the
 * task page and the 小队页 (R4-32, 2026-12-08). What goes by a task (绑定到待办, 任务主控) is there only for a session in one.
 */
export function SessionBar({
  link,
  task,
  session,
  sessions,
  workspaces,
  profiles,
  copy,
  busy,
  run,
  onError,
  onFork,
  ...page
}: SessionBarPage & {
  link: HostLink;
  /** null: the session has no task (R3-25). */
  task: Task | null;
  session: Session;
  sessions: readonly Session[];
  workspaces: readonly Workspace[];
  profiles: readonly ModelProfile[];
  copy: CopyStatus | null;
  busy: boolean;
  run<T>(fn: () => Promise<T>): Promise<void>;
  onError(text: string): void;
  onFork(): void;
}) {
  const id = session.id;
  // The model by name ("GPT-6.1 Sol", "Opus 5.5"), also when it is the profile's default.
  const { choices } = useProfileChoices(link, session.profileId);
  const workspace = workspaces.find((w) => w.id === session.workspaceId);
  // The session's project (2026-11-09): a copy's as its own computer names it (its workspace here is the common folder).
  const project: string | null | undefined = task?.remote ? (task.remote.sessionProjects?.[id] !== undefined ? task.remote.sessionProjects[id] : task.remote.project) : workspace && !isCommon(workspace) ? workspace.name : null;
  // 远程分支 (2026-11-12): a copy's session is forked on the computer it runs on (SessionThread.tsx).
  const forkRuntime = sessionRuntime(task, session);
  const forkOff = (task && forkOffOf(task, copy)) || copy?.blocked;
  const joined = useCoworkJoined(link);
  // 拉进协作 (2026-11-23): the session whose dialog is open (the task page shows another in the same bar).
  const [coworking, setCoworking] = useState<string | null>(null);
  /** 归档做完的子会话 (R5-4): the session whose window is open. */
  const [tidying, setTidying] = useState<string | null>(null);
  /** 绑定到待办 (问题 #10): the 便签's 待办 to pick from. */
  const [todoBind, setTodoBind] = useState<{ view: TodoView; target: TodoBindTarget } | null>(null);
  // The task page has Review in its own head, for the task's project.
  const repo = useIsGitRepo(link, page.compact && !copy ? session.workspaceId : null);
  const here = !copy && !session.archivedAt && session.kind !== "sub";
  const terminal = () =>
    run(async () => {
      const r = await call(link, "POST /api/sessions/:id/terminal", { id }, { launch: true });
      showToast(capabilitiesOf(session.runtime).terminal === "handoff" ? { text: "已交给新终端窗口里的 Claude。工作台暂时只读，关闭终端后会自动收回。" } : { text: "已在新终端窗口接入同一会话。两边实时同步，都可以输入。", command: r.command });
    });
  return (
    <>
      <SessionHead
        {...page}
        link={link}
        session={session}
        topicId={task?.topicId ?? session.topicId}
        model={[shortModel(profiles.find((p) => p.id === session.profileId)), sessionModelName(choices, session.options)].filter(Boolean).join(" · ")}
        {...(project !== undefined ? { project } : {})}
        workdir={workspace?.path}
        busy={busy}
        onRename={(title) => void run(() => call(link, "PATCH /api/sessions/:id", { id }, { title }))}
        onTerminal={() => void terminal()}
        onFork={onFork}
        {...(forkRuntime ? { forkRuntime } : {})}
        {...(forkOff ? { forkOff } : {})}
        onError={onError}
        {...(!task?.archivedAt && canArchiveUnder(session, sessions) ? { onArchiveUnder: () => setTidying(id) } : {})}
        {...(repo ? { onReview: () => openReview({ workspaceId: session.workspaceId, sessionId: mainSessionId(sessions, id) }) } : {})}
        {...(task && !copy && canBindTodo() ? { onBindTodo: () => void loadTodoForBind().then((view) => view && setTodoBind({ view, target: { taskId: task.id, taskTitle: task.title, sessionId: id, sessionTitle: session.title } })) } : {})}
        {...(here ? { onCowork: () => setCoworking(id), onAskFirst: (askFirst: boolean) => void run(() => call(link, "PATCH /api/sessions/:id", { id }, { askFirst })) } : {})}
        {...(!copy ? { onCopyRef: () => void copySessionRef(link, id) } : {})}
        {...(task && !copy && session.kind === "main" && !session.archivedAt ? { taskLead: { is: taskLeadIn(task, sessions) === id, ...(!task.archivedAt ? { set: () => void run(() => call(link, "PATCH /api/tasks/:id", { id: task.id }, { leadSessionId: id })) } : {}) } } : {})}
      />
      <SessionBanners session={session} taskArchived={!!task?.archivedAt} busy={busy} onRestore={() => void run(() => call(link, "POST /api/sessions/:id/unarchive", { id }))} onReclaim={() => void run(() => call(link, "POST /api/sessions/:id/reclaim", { id }))} />
      {!copy && <CoworkBar link={link} session={session} joined={joined} onError={onError} />}
      {coworking === id && (
        <CoworkJoinDialog
          link={link}
          session={session}
          taskTitle={task?.title ?? ""}
          joined={joined}
          onClose={() => setCoworking(null)}
          onJoined={(j) => {
            setCoworking(null);
            showToast({ text: `已拉进协作「${j.coworkTitle}」，在里面叫「${j.name}」` });
          }}
        />
      )}
      {tidying === id && <ArchiveUnder link={link} session={session} restoreWhere={page.compact ? RESTORE_IN_DATA : RESTORE_IN_LIST} onClose={() => setTidying(null)} />}
      {todoBind && <TodoBindDialog view={todoBind.view} target={todoBind.target} onClose={() => setTodoBind(null)} />}
    </>
  );
}
