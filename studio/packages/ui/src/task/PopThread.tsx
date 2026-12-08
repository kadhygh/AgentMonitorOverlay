import { useState } from "react";
import type { Session, StateSnapshot, Task } from "@amo-studio/protocol";
import { HostApiError, type HostLink } from "../host/client.js";
import { useSettings } from "../settings/useSettings.js";
import { useOpenDecisions } from "../collab/DecisionPanel.js";
import { copyStatus, useRemote } from "../remote/remote.js";
import { showToast } from "../lib/toast.js";
import { openViewer } from "../viewer/open.js";
import { mainSessionId } from "../viewer/owner.js";
import type { PreviewTarget } from "../files/FileLinks.js";
import { SessionThread, sessionRuntime, useSessionData } from "./SessionThread.js";
import { ForkDialog } from "./ForkDialog.js";

/** 在侧栏预览 has no side in a pop-up: the viewer shows the file (its changes, when the link was to a diff). */
export function previewInViewer(t: PreviewTarget, workspaceId: string, sessionId: string): void {
  const ws = t.file.workspaceId ?? workspaceId;
  openViewer({ path: t.file.path, workspaceId: ws, sessionId, ...(t.line ? { line: t.line, ...(t.endLine ? { endLine: t.endLine } : {}) } : {}), ...(t.diff ? { mode: "changes" as const } : {}) });
}

/**
 * A session's conversation outside its task page — the task page's own SessionThread with what it needs around it
 * (settings, the remote copy, open decisions, the rows, run/busy, previews in the viewer, 分支 from a turn). One wiring
 * for every pop-up that shows a conversation (12-03, plans/done/desk-windows.md; the user 12-02: 核心逻辑和显示都用通用的，
 * 不然要改多份): the 主控弹窗 now, the 工作台窗口 next. Where a jump or a new branch goes is the caller's.
 */
export function PopThread({
  link,
  state,
  task,
  session,
  onJump,
  onForked,
  atPassage,
}: {
  link: HostLink;
  state: StateSnapshot;
  /** null: the session has no task (R3-25). */
  task: Task | null;
  session: Session;
  onJump(sessionId: string): void;
  onForked(session: Session): void;
  atPassage?: boolean;
}) {
  const settings = useSettings(link);
  const remote = useRemote(link);
  const copy = task ? copyStatus(task, remote) : null;
  const decisions = useOpenDecisions(link);
  const data = useSessionData(link, session.id);
  const [busy, setBusy] = useState(false);
  const showError = (text: string) => showToast({ text, error: true });
  async function run<T>(fn: () => Promise<T>): Promise<void> {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      showError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  const [forking, setForking] = useState<string | null>(null);
  const forkRuntime = sessionRuntime(task, session);
  return (
    <>
      <SessionThread
        link={link}
        task={task}
        session={session}
        sessions={state.sessions}
        tasks={state.tasks}
        workspaces={state.workspaces}
        topics={state.topics}
        profiles={state.profiles}
        settings={settings}
        copy={copy}
        data={data}
        decisions={decisions}
        squads={state.squads}
        busy={busy}
        run={run}
        onError={showError}
        onJump={onJump}
        onForkTurn={(_sessionId, turnId) => setForking(turnId)}
        onPreview={(t) => previewInViewer(t, session.workspaceId, mainSessionId(state.sessions, session.id))}
        shortView
        atPassage={!!atPassage}
      />
      {forking && (
        <ForkDialog
          link={link}
          session={session}
          profile={state.profiles.find((p) => p.id === session.profileId)}
          turnId={forking}
          {...(copy ? { remote: { name: copy.name, ...(forkRuntime ? { runtime: forkRuntime } : {}), mcp: !!task?.remote?.mcp } } : {})}
          onClose={() => setForking(null)}
          onForked={(s) => {
            setForking(null);
            onForked(s);
          }}
        />
      )}
    </>
  );
}
