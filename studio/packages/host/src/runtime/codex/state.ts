import type { ApprovalRules } from "../../core/approval-rules.js";
import type { codex, Id, ModelProfile, QuestionPrompt, Session, MessageSender } from "@amo-studio/protocol";
import type { RuntimeCore } from "../runtime.js";
import type { ServerRequest } from "./rpc-client.js";
import type { CodexServerHandle } from "./server-manager.js";

// What the Codex runtime keeps per session and per pending request (stage 16 split out of codex-runtime.ts), and what
// its parts (events, asks) use of it.

export interface SessionState {
  activeTurnId: string | null;
  /** codex item id -> our item id */
  items: Map<string, Id>;
  /** streaming text per codex item id (agent messages, reasoning) */
  text: Map<string, string>;
  /** codex turn id -> our turn item id */
  turns: Map<string, Id>;
  /** reasoning items: which stream they show (summary or raw content) and when they started */
  reasoning: Map<string, { channel?: "summary" | "content"; startedAt: number }>;
  /**
   * Turns in review mode (review/start). Their items carry the review's own turn id, which is also what turn/completed
   * names, while turn/started names another one with it as `rootTurnId` (Codex 0.162; spikes/s12-e-codex-cli.mjs).
   */
  reviewTurns: Set<string>;
  /** notice key -> its item, for the turn in progress (repeats update the row) */
  notices: Map<string, Id>;
  /** The turn whose item shows a retry (cleared when the model answers). */
  retrying: string | null;
  /**
   * When the model call streaming now gave its first output (a reasoning or message item, or their text): its end is
   * the token usage it reports; the time between, with its output tokens, is the turn's speed (as DSH measures it).
   */
  callFirstAt: number | null;
  /**
   * Messages Studio shows already and Codex has not echoed yet (立即发送, 2026-11-02), by the clientUserMessageId they
   * went with: `steer` — steered into the running turn, not read yet (`waiting`); Codex drops such input when the turn
   * ends first, so Studio sends it again as the next turn. `start` — a turn 重新发送 started for a message shown before.
   * The echo (`userMessage` with that clientId) settles the row instead of adding one.
   */
  sent: Map<string, { itemId: Id; kind: "steer" | "start"; input: codex.v2.UserInput[] }>;
  /** Whose word a message of Studio's is that started a turn and has no row yet (R4-27), by its clientUserMessageId: its echo makes the row. */
  by: Map<string, MessageSender | undefined>;
  /**
   * A turn/start on its way (R6-14, 2026-12-14): until its turn/started, activeTurnId is null and the session looks idle,
   * so another turn/start meanwhile was refused by Codex ("a turn is already active"). Settles once that turn is seen (or
   * its start failed), never rejects; what is sent meanwhile waits for it, then is steered into the turn (startClaim).
   */
  starting: Promise<void> | null;
  /**
   * The effort the thread keeps (R6-15, 2026-12-14), as thread/start, thread/fork and thread/resume report it and as a
   * turn/start last set it; null when not known or none kept (Codex then goes by the model's default). A thread keeps
   * what it was started with: one started while a channel's catalog gave its model only "none" went on sending "none"
   * after the catalog was put right (keptEffort).
   */
  threadEffort: string | null;
}

export function newSessionState(): SessionState {
  return { activeTurnId: null, items: new Map(), text: new Map(), turns: new Map(), reasoning: new Map(), reviewTurns: new Set(), notices: new Map(), retrying: null, callFirstAt: null, sent: new Map(), by: new Map(), starting: null, threadEffort: null };
}

export interface PendingApproval {
  /** `elicitation`: an MCP server asking before a tool runs (answered with an action, not a decision). */
  kind: "approval" | "elicitation";
  sessionId: Id;
  itemId: Id;
  profileId: string;
  requestId: ServerRequest["id"];
}

/** request_user_input or an MCP form waiting for the person (a `question` item). */
export interface PendingQuestion {
  kind: "input" | "form";
  sessionId: Id;
  itemId: Id;
  profileId: string;
  requestId: ServerRequest["id"];
  questions: QuestionPrompt[];
}

export type ThreadLike = { id: string; forkedFromId?: string | null; parentThreadId?: string | null; modelProvider?: string };

export const ELICITATION = "mcpServer/elicitation/request";
export const USER_INPUT = "item/tool/requestUserInput";
export const isApprovalMethod = (method: string) => method.endsWith("requestApproval") || method === "applyPatchApproval" || method === "execCommandApproval" || method === ELICITATION;

export const approvalKey = (sessionId: Id, approvalId: string) => `${sessionId}:${approvalId}`;

/** The turn a turn event belongs to: a review's follow-up turn counts as the review's own (see reviewTurns). */
export function turnKey(st: { reviewTurns: Set<string> }, turn: { id: string; rootTurnId?: string | null }): string {
  return turn.rootTurnId && turn.rootTurnId !== turn.id && st.reviewTurns.has(turn.rootTurnId) ? turn.rootTurnId : turn.id;
}

/** What the parts of the Codex runtime (stage 16: events, asks) use of it. */
export interface CodexCore extends RuntimeCore {
  sessionState(id: Id): SessionState;
  /** The session's state if it has any yet (never made by asking). */
  knownState(id: Id): SessionState | undefined;
  /** The session whose thread this is. */
  findByThread(threadId: string): Session | undefined;
  handleFor(profileId: Id): Promise<CodexServerHandle>;
  profile(id: Id): ModelProfile;
  /** What an AMO tool call the person is asked to approve would change (AmoTool.approvalNote), for the card. */
  approvalNote?(sessionId: Id, toolName: string, args: Record<string, unknown>): string | undefined;
  /** Why the session may not ask the person now, answered to the model instead (R4-14: core/squads.ts asksLeadFirst); null: it may. */
  askGate?(sessionId: Id): string | null;
  /** 审批规则 (R5-3): asked before a command goes to the person (core/approval-rules.ts). */
  approvalRules?: ApprovalRules;
}
