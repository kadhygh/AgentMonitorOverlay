import { resolve } from "node:path";
import type { ApprovalKind, FileDiff, Id, PermissionShell, SessionItem, ToolFields, ToolKind, ToolStatus } from "@amo-studio/protocol";
import type { DshTurnStats } from "./session-log.js";
import { newId } from "../../store/store.js";
import type { RuntimeCore } from "../runtime.js";
import { classifyCommand, fileDiff, formatInput, head, shortPath, tail, textDiff } from "../items.js";
import { DSH_MCP_PREFIX, DSH_SEND_MESSAGE, DSH_SHELL_TOOLS, DSH_SUBAGENT_TOOLS } from "./install.js";
import type { DshSubagents } from "./subagents.js";

// A DSH session's ACP updates as Studio rows (stage 17). DSH sends whole committed messages, not token deltas: an
// assistant message comes as one chunk per block (thought, text) with the message's id, a tool call as `tool_call`
// (title = the tool's name, rawInput = its arguments) and `tool_call_update` (its result), and `usage_update` after
// each model call (context in use and the window). spikes/RESULTS.md s17-00.

export interface AcpUpdate {
  sessionUpdate: string;
  messageId?: string;
  content?: unknown;
  toolCallId?: string;
  title?: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  used?: number;
  size?: number;
}

/** How much earlier than Studio's turn DSH's may start and still be the same one (clock steps, process start). */
const STATS_SLACK_MS = 5000;

export class DshTranscript {
  private turn: { turnId: string; itemId: Id } | null = null;
  /** The message being written: later blocks of the same message (or plain text right after it) join it. */
  private last: { type: "agent" | "reasoning"; messageId: string | undefined; itemId: Id } | null = null;
  private readonly tools = new Map<string, { itemId: Id; name: string; rawInput: unknown }>();
  /** Subagent calls waiting for their agent's id (subagents.ts: a ▸ row and a child session, not a tool row). */
  private readonly subCalls = new Set<string>();

  constructor(
    private readonly core: RuntimeCore,
    private readonly sessionId: Id,
    private readonly cwd?: string,
    private readonly subs?: DshSubagents,
  ) {}

  /** `raw.turnId` for items of the running turn. */
  turnRef(): { turnId?: string } {
    return this.turn ? { turnId: this.turn.turnId } : {};
  }

  /** The running turn's item, if a turn runs. */
  turnItemId(): Id | null {
    return this.turn?.itemId ?? null;
  }

  /** The latest update was a reply (no tool call after it). */
  lastWasReply(): boolean {
    return this.last?.type === "agent";
  }

  /** A tool call of the running turn has not come back yet. */
  toolsRunning(): boolean {
    return this.tools.size > 0;
  }

  /**
   * `u` starts a new model call right after a reply, with no tool call between: the reply was the last message of a
   * DSH turn (one ends on a message without tool calls), so `u` belongs to the next (2026-11-03, 问题 #13).
   */
  endsRound(u: AcpUpdate): boolean {
    const call = u.sessionUpdate === "agent_message_chunk" || u.sessionUpdate === "agent_thought_chunk";
    return call && !!blockText(u.content) && this.last?.type === "agent" && !!u.messageId && u.messageId !== this.last.messageId;
  }

  /** Tokens and generation time of a turn, read from DSH's log (session-log.ts); the context size stays ACP's. */
  applyStats(turnItemId: Id, stats: DshTurnStats): void {
    this.core.updateItem(turnItemId, (it) =>
      // DSH's latest turn may still be the one before (this one not written yet): only a turn that began with this one.
      it.type === "turn" && stats.startedAt >= Date.parse(it.startedAt) - STATS_SLACK_MS
        ? {
            ...it,
            usage: { ...(it.usage ?? { reasoning: 0 }), input: stats.input, cachedInput: stats.cachedInput, output: stats.output, reasoning: it.usage?.reasoning ?? 0 },
            ...(stats.decode ? { decode: stats.decode } : {}),
          }
        : it,
    );
  }

  openTurn(): void {
    const turnId = newId("t");
    const item = this.core.appendItem(this.sessionId, { type: "turn", turnId, state: "running", startedAt: this.core.now().toISOString() }, { method: "session/prompt", turnId });
    this.turn = { turnId, itemId: item.id };
    this.last = null;
  }

  /** The prompt settled: its stop reason (or the error) ends the turn; tools still running were cut off. */
  closeTurn(stopReason: string, error?: string): void {
    const turn = this.turn;
    this.turn = null;
    this.last = null;
    if (!turn) return;
    const state = error ? "failed" : stopReason === "cancelled" ? "interrupted" : "completed";
    const endedAt = this.core.now().toISOString();
    this.core.updateItem(turn.itemId, (it) => (it.type === "turn" ? { ...it, state, endedAt, ...(error ? { error } : {}) } : it));
    for (const [callId, t] of this.tools) {
      this.core.updateItem(t.itemId, (it) => (it.type === "tool" && it.status === "running" ? { ...it, status: "declined" } : it));
      this.tools.delete(callId);
    }
    const note = STOP_NOTES[stopReason];
    if (note && !error) this.core.appendItem(this.sessionId, { type: "notice", level: "warning", message: note }, { method: "session/prompt", turnId: turn.turnId });
  }

  update(u: AcpUpdate): void {
    switch (u.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const text = blockText(u.content);
        if (!text) return;
        const type = u.sessionUpdate === "agent_message_chunk" ? "agent" : "reasoning";
        const last = this.last;
        if (last && last.type === type && (last.messageId === u.messageId || !u.messageId)) {
          this.core.updateItem(last.itemId, (it) =>
            it.type === "agent" ? { ...it, markdown: it.markdown + text } : it.type === "reasoning" ? { ...it, text: it.text + text } : it,
          );
          return;
        }
        const body = type === "agent" ? { type: "agent" as const, markdown: text, streaming: false } : { type: "reasoning" as const, text, streaming: false };
        const item = this.core.appendItem(this.sessionId, body, { method: u.sessionUpdate, ...(u.messageId ? { itemId: u.messageId } : {}), ...this.turnRef() });
        this.last = { type, messageId: u.messageId, itemId: item.id };
        return;
      }
      case "tool_call": {
        if (!u.toolCallId) return;
        this.last = null;
        const name = u.title ?? "tool";
        if (this.subs && DSH_SUBAGENT_TOOLS.has(name)) {
          this.subCalls.add(u.toolCallId);
          this.subs.begin(this.sessionId, u.toolCallId, u.rawInput, this.turnRef());
          return;
        }
        if (name === DSH_SEND_MESSAGE) this.subs?.messageTo(this.sessionId, u.rawInput);
        const fields = describeDshTool(name, u.rawInput, this.cwd);
        const item = this.core.appendItem(this.sessionId, { type: "tool", ...fields, status: toolStatus(u.status) ?? "running" }, { method: "tool_call", itemId: u.toolCallId, ...this.turnRef() });
        this.tools.set(u.toolCallId, { itemId: item.id, name, rawInput: u.rawInput });
        return;
      }
      case "tool_call_update": {
        if (u.toolCallId && this.subCalls.has(u.toolCallId)) {
          if (u.rawInput !== undefined) this.subs?.describe(this.sessionId, u.toolCallId, u.rawInput);
          const status = toolStatus(u.status);
          if (status && status !== "running") {
            this.subCalls.delete(u.toolCallId);
            const output = toolOutput(u.content) || (u.rawOutput !== undefined ? (formatInput(u.rawOutput) ?? "") : "");
            this.subs?.settle(this.sessionId, u.toolCallId, status === "completed", output);
          }
          return;
        }
        const t = u.toolCallId ? this.tools.get(u.toolCallId) : undefined;
        if (!t) return;
        const status = toolStatus(u.status);
        const output = toolOutput(u.content) || (u.rawOutput !== undefined ? (formatInput(u.rawOutput) ?? "") : "");
        this.core.updateItem(t.itemId, (it) =>
          it.type === "tool"
            ? {
                ...it,
                ...(u.rawInput !== undefined ? describeDshTool(t.name, u.rawInput, this.cwd) : {}),
                ...(status ? { status } : {}),
                ...(output ? { detail: tail(output) } : {}),
              }
            : it,
        );
        if (status && status !== "running") this.tools.delete(u.toolCallId!);
        return;
      }
      case "usage_update": {
        if (!this.turn || typeof u.used !== "number") return;
        const context = u.used;
        const window = typeof u.size === "number" ? u.size : undefined;
        this.core.updateItem(this.turn.itemId, (it) =>
          it.type === "turn" ? { ...it, usage: { input: it.usage?.input ?? 0, cachedInput: it.usage?.cachedInput ?? 0, output: it.usage?.output ?? 0, reasoning: 0, context, ...(window ? { contextWindow: window } : {}) } } : it,
        );
        return;
      }
      default:
        // config_option_update, available_commands_update, plan…: nothing to show.
        return;
    }
  }

  /** The whole command of a shell call, for 审批规则 (R5-3); null for another tool. */
  commandOf(toolCallId: string | undefined, toolCall?: { rawInput?: unknown }): { text: string; shell: PermissionShell | null; cwd?: string } | null {
    const known = toolCallId ? this.tools.get(toolCallId) : undefined;
    const input = (toolCall?.rawInput ?? known?.rawInput) as Record<string, unknown> | undefined;
    // DSH's plain `shell` tool: which shell runs it on Windows was not found out (its terminal defaults to cmd.exe, whose
    // reading rules do not follow): not by rules (the review of 2026-12-09).
    if (!known || !DSH_SHELL_TOOLS.has(known.name) || known.name === "shell" || typeof input?.command !== "string") return null;
    const cwd = str(input.workdir) || str(input.cwd);
    return { text: input.command, shell: known.name === "bash" ? "bash" : "powershell", ...(cwd ? { cwd: resolve(this.cwd ?? "", cwd) } : {}) };
  }

  /** What an approval card shows for a tool call DSH wants to run with wider permissions. */
  approvalText(toolCallId: string | undefined, toolCall?: { title?: string; rawInput?: unknown }): { kind: ApprovalKind; summary: string; detail?: string } {
    const known = toolCallId ? this.tools.get(toolCallId) : undefined;
    const item: SessionItem | undefined = known ? this.core.store.getItem(known.itemId) : undefined;
    // DSH's request names only the call; its arguments (the command, why it needs more room) came with tool_call.
    const raw = toolCall?.rawInput ?? known?.rawInput;
    const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : undefined;
    const tool = item?.type === "tool" ? item : undefined;
    const kind: ApprovalKind = tool?.kind === "edit" ? "fileChange" : "command";
    const summary = (tool?.kind === "command" ? tool.input : tool?.summary) || str(input?.command) || toolCall?.title || "DSH 请求批准";
    const wider = str(input?.sandbox_permissions);
    const reason = str(input?.justification);
    const why = [reason && `理由：${reason}`, wider && `要放宽到 ${wider === "danger-full-access" ? "完全访问" : wider === "workspace-write" ? "工作区可写" : wider}`].filter(Boolean).join(" · ");
    return { kind, summary, ...(why ? { detail: why } : {}) };
  }
}

const STOP_NOTES: Record<string, string> = {
  max_tokens: "回复达到了输出长度上限，没有写完",
  max_turn_requests: "这一轮的步数到了 DSH 的上限，停了下来",
  refusal: "模型拒绝了这个请求",
};

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function blockText(content: unknown): string {
  const c = content as { type?: string; text?: string } | undefined;
  return c?.type === "text" && typeof c.text === "string" ? c.text : "";
}

function toolStatus(status: string | undefined): ToolStatus | undefined {
  return status === "completed" ? "completed" : status === "failed" ? "failed" : status === "pending" || status === "in_progress" ? "running" : undefined;
}

/** Text of ACP tool-call content (`{ type: "content", content: { type: "text" } }`). */
export function toolOutput(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => (c && typeof c === "object" && (c as { type?: string }).type === "content" ? blockText((c as { content?: unknown }).content) : ""))
    .filter(Boolean)
    .join("\n");
}

/** A DSH tool call as a row: its kind, a one-line summary and its input (DSH's tool names, spikes s17-00). */
export function describeDshTool(name: string, rawInput: unknown, cwd: string | undefined): Omit<ToolFields, "status"> {
  const input = rawInput && typeof rawInput === "object" ? (rawInput as Record<string, unknown>) : {};
  const path = str(input.path) || str(input.file_path) || str(input.filePath);
  const shown = path ? shortPath(path, cwd) : "";
  const asJson = formatInput(rawInput);
  if (DSH_SHELL_TOOLS.has(name)) {
    const command = str(input.command) || (typeof rawInput === "string" ? rawInput : "");
    const guess = classifyCommand(command);
    const kind: ToolKind = guess?.kind ?? "command";
    return { name: "shell", kind, summary: guess ? (guess.kind === "search" ? guess.target : shortPath(guess.target, cwd)) : str(input.description) && !command ? str(input.description) : command, input: head(command) };
  }
  if (name.startsWith(DSH_MCP_PREFIX)) {
    const [, server = "", tool = name] = name.split("__");
    return { name, kind: "mcp", summary: `${server} · ${tool}`, ...(asJson ? { input: asJson } : {}) };
  }
  if (name === "read" || name === "read_image") return { name, kind: "read", summary: shown || name, ...(asJson ? { input: asJson } : {}) };
  if (name === "glob" || name === "grep") return { name, kind: "search", summary: [str(input.pattern) || str(input.query), shown].filter(Boolean).join(" · ") || name, ...(asJson ? { input: asJson } : {}) };
  if (name === "web_search" || name === "web_fetch") return { name, kind: "web", summary: str(input.query) || str(input.url) || name, ...(asJson ? { input: asJson } : {}) };
  if (name === "todo_write") return { name, kind: "plan", summary: "更新待办", ...(asJson ? { input: asJson } : {}) };
  if (name === "write" || name === "edit" || name === "str_replace_editor") {
    const before = str(input.old_str) || str(input.old_string) || str(input.oldText);
    const after = str(input.new_str) || str(input.new_string) || str(input.newText) || str(input.content) || str(input.file_text);
    const files: FileDiff[] = shown && (before || after) ? [fileDiff(shown, name === "write" || str(input.command) === "create" ? "add" : "update", textDiff(before, after))] : [];
    return { name, kind: "edit", summary: shown || name, ...(files.length ? { files } : {}), ...(asJson ? { input: asJson } : {}) };
  }
  if (/subagent/.test(name)) return { name, kind: "subagent", summary: str(input.description) || str(input.prompt).slice(0, 80) || name, ...(asJson ? { input: asJson } : {}) };
  return { name, kind: "other", summary: shown || str(input.description) || name, ...(asJson ? { input: asJson } : {}) };
}
