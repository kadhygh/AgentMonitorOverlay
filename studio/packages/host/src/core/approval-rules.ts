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
  /**
   * Where the command starts, when the runtime says; else the session's project folder. null: not known (a Gemini
   * sub-agent that may run in a clone of its own, R5-9): only script and workflow rules count, by where the script
   * is, and a command's arguments have to be full paths.
   */
  cwd?: string | null;
}

/** The rules that let it through, or null: ask the person. Never throws. */
export type ApprovalRules = (ask: ApprovalAsk) => PermissionRuleRef[] | null;
