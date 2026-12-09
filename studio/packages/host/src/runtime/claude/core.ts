import type { ApprovalRules } from "../../core/approval-rules.js";
import type { Id, Session, MessageSender } from "@amo-studio/protocol";
import type { RuntimeCore } from "../runtime.js";
import type { ClaudeHome } from "./claude-env.js";
import type { Live } from "./live.js";

/**
 * What the parts of the Claude runtime (stage 16: messages, turns, subagents, asks, wake, usage) use of it: the
 * shared persistence helpers, the running processes and the few operations they start themselves.
 */
export interface ClaudeCore extends RuntimeCore {
  /** The running Claude Code process per session. */
  readonly live: Map<Id, Live>;
  /** Processes being closed: a new one for the same session waits for it. */
  readonly closing: Map<Id, Promise<void>>;
  /** The config dir a session runs in (its transcript is there). */
  homeOf(sessionId: Id): ClaudeHome;
  /** The session's project folder. */
  cwdOf(sessionId: Id): string | undefined;
  /** Throws `memory_gone` when the model would remember nothing of the conversation (ClaudeRuntime.lostMemory). */
  ensureLive(session: Session): Live;
  sendMessage(sessionId: Id, text: string, by: MessageSender): Promise<unknown>;
  close(sessionId: Id): Promise<void>;
  clearIdle(live: Live): void;
  /** 多账号: closes the session's process when it is on another account than the one in use and nothing is under way in it. */
  leaveOldAccount(sessionId: Id): Promise<void>;
  /** What an AMO tool call the person is asked to approve would change (AmoTool.approvalNote), for the card. */
  approvalNote?(sessionId: Id, toolName: string, input: Record<string, unknown>): string | undefined;
  /** Why the session may not ask the person now, told to the model instead (R4-14: core/squads.ts asksLeadFirst); null: it may. */
  askGate?(sessionId: Id): string | null;
  /** 审批规则 (R5-3): asked before a command goes to the person (core/approval-rules.ts). */
  approvalRules?: ApprovalRules;
}
