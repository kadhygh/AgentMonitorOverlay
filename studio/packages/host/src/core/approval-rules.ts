import type { Id, PermissionRuleRef, PermissionShell } from "@amo-studio/protocol";

// 审批规则 (R5-3, 2026-12-09): what a runtime tells the Host when its model asks for a command or a file, before it puts
// the request to the person. The answer is features/permissions'; a runtime without it asks as before.

export interface ApprovalAsk {
  sessionId: Id;
  /** The approval item's, when the request goes on to the person. */
  approvalId: string;
  kind: "command" | "read" | "workflow";
  /** The whole command as the model wrote it (never the shortened text of a row), the file's path, or the workflow script's. */
  text: string;
  /** null: not known; then the command has to be allowed read either way. */
  shell: PermissionShell | null;
  /** Where the command starts, when the runtime says; else the session's project folder. */
  cwd?: string;
  /** A sub-agent's request, put to its parent session (Gemini: toolCallId `<agent id>:call_…`): which one, for the log. */
  agent?: string;
}

/** The rules that let it through, or null: ask the person. Never throws. */
export type ApprovalRules = (ask: ApprovalAsk) => PermissionRuleRef[] | null;
