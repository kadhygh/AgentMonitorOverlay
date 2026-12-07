import type { DecisionRequest, Session } from "@amo-studio/protocol";
import { needsPerson } from "../../lib/status.js";
import { showToast } from "../../lib/toast.js";
import { deskWinShell, unwrap } from "./shell.js";

// A session without a task (a 小队's, R3-25, 2026-12-07, plans/squad-view.md) has no page in the workbench: its window is
// where it is opened, from Focus, 「需要你」, 搜索 and the 小队 panel.

/** Opens (or brings forward) AMO's own window on a session. Only the workbench may ask the shell for it. */
export function openSessionWindow(sessionId: string): void {
  const open = deskWinShell()?.session;
  if (!open) return showToast({ text: "这个会话不在任务里，要在 AMO Studio 的窗口里打开。", error: true });
  void unwrap(open(sessionId)).catch((err: Error) => showToast({ text: err.message, error: true }));
}

/** The sessions without a task that wait for the person: an approval, an answer, a review, or an open decision. The longest waiting first. */
export function withoutTaskWaiting(sessions: readonly Session[], decisions: readonly Pick<DecisionRequest, "sessionId">[]): Session[] {
  const asking = new Set(decisions.map((d) => d.sessionId));
  return sessions.filter((s) => !s.taskId && !s.topicId && !s.archivedAt && (needsPerson(s.status) || asking.has(s.id))).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
}
