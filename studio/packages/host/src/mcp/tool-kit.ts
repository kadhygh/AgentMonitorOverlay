import { z } from "zod";
import type { Id } from "@amo-studio/protocol";
import type { HostService } from "../service.js";
import { HostError } from "../core/shared.js";
import type { ToolsSubject } from "./groups.js";
import { NotFoundError, ReadModel } from "./read-model.js";

// What every AMO MCP tool is built from: the tool shape, the result helpers and the caller's context. The tools live
// with their features (features/<name>/mcp.ts); mcp/tools.ts gathers them.

/** The session a tool call comes from, if Studio could tell. */
export interface McpCaller {
  sessionId: Id;
}

export interface ToolResult {
  [key: string]: unknown;
  /** Text; a picture too where the agent should see it at once (team_file_get, 2026-11-13). */
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  isError?: boolean;
}

export interface AmoTool {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodRawShape;
  /** Reads only Studio's state (annotated readOnlyHint). */
  readOnly: boolean;
  /**
   * Runs without asking the person: reads, and writes that only touch the caller's own task. Codex gets
   * `tools.<name>.approval_mode = "approve"` for these; Claude lists them in allowedTools.
   */
  autoApprove: boolean;
  /**
   * For a write the person approves: what this call would change, in their words, under the approval card (2026-11-18,
   * project_remove: how many tasks go with the project). Read before the call runs; a refusal it meets shows no note.
   */
  approvalNote?(args: Record<string, unknown>): string | undefined;
  /** A write that waits for the runtime (session_start) answers with a promise. */
  run(args: Record<string, unknown>, signal?: AbortSignal): ToolResult | Promise<ToolResult>;
  /**
   * A short description for Gemini on agy (mcp/agy-tools.ts), where a long tool definition may be why the tool does not
   * show (2026-11-25); there `description` comes with amo_guide's collab section instead. Other clients get `description`.
   */
  brief?: string;
}

/** An item's words; an image has none (callers and tests that read a result as text). */
export const textOf = (c: ToolResult["content"][number]): string => (c.type === "text" ? c.text : "");

export const json = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });

/** Runs a read and turns a missing id into a tool error the agent can read, instead of a protocol error. */
export function answer(read: () => unknown): ToolResult {
  try {
    return json(read());
  } catch (err) {
    if (err instanceof NotFoundError || err instanceof HostError) return { content: [{ type: "text", text: err.message }], isError: true };
    throw err;
  }
}

export const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

/**
 * A field that `cleared` clears and that still takes null and "" for it (as callers sent before), without a null type in
 * its JSON Schema. A `const`, a `"null"` type or a typed additionalProperties were the first guess for the three tools
 * Gemini on agy did not show (2026-11-25); taking them out did not bring the tools back (0.9.88), but no client needs
 * them, so tool-schemas.test.ts still keeps every tool clear of them.
 */
export const clearable = <T extends z.ZodType>(cleared: string, schema: T) => z.preprocess((v) => (v === null || v === "" ? cleared : v), schema);

/** Runs a write for the caller; Studio's own refusals become readable tool errors. */
export function write(caller: McpCaller | null, run: (caller: McpCaller) => unknown): ToolResult {
  if (!caller) return fail("这次调用没有 AMO 会话身份（例如由 Codex 自己派生的子 agent），只能使用只读工具。");
  try {
    return json(run(caller));
  } catch (err) {
    if (err instanceof HostError) return fail(err.message);
    throw err;
  }
}

/** {@link write} for a write that waits (starting a session). */
export async function writeAsync(caller: McpCaller | null, run: (caller: McpCaller) => Promise<unknown>): Promise<ToolResult> {
  if (!caller) return fail("这次调用没有 AMO 会话身份（例如由 Codex 自己派生的子 agent），只能使用只读工具。");
  try {
    return json(await run(caller));
  } catch (err) {
    if (err instanceof HostError) return fail(err.message);
    throw err;
  }
}

/** What a feature's tools get: the service, the caller (null: reading only), the read model and the caller's own task and topic. */
export interface ToolContext {
  service: HostService;
  caller: McpCaller | null;
  /** No caller yet, but a session about to start asks what it will have (McpIdentities.startingFor). */
  starting: ToolsSubject | null;
  model: ReadModel;
  /** The caller's own task; refused for a topic session. */
  ownTask(c: McpCaller): Id;
  /** The topic whose canvas the caller may arrange: its own topic, or its task's. */
  ownTopic(c: McpCaller): Id;
  /** Refuses tasks outside the caller's topic. */
  inOwnTopic(c: McpCaller, ...taskIds: unknown[]): void;
}

export function toolContext(service: HostService, caller: McpCaller | null, starting: ToolsSubject | null = null): ToolContext {
  const ownTask = (c: McpCaller): Id => {
    const session = service.store.getSession(c.sessionId)!;
    const taskId = session.taskId;
    if (!taskId && !session.topicId) throw new HostError("bad_request", "你不在任何任务里：要操作某个任务，写上它的 taskId（board_list 能查到）。");
    if (!taskId) throw new HostError("bad_request", "你是专题会话，没有自己的任务：用 mailbox_send 给任务或它们的会话留言。");
    return taskId;
  };
  const ownTopic = (c: McpCaller): Id => {
    const topic = service.topics.topicOfSession(c.sessionId);
    if (!topic) throw new HostError("bad_request", "你的任务不在任何专题里，没有画布可以整理。");
    return topic.id;
  };
  const inOwnTopic = (c: McpCaller, ...taskIds: unknown[]) => {
    const topicId = ownTopic(c);
    for (const id of taskIds) {
      if (service.store.getTask(String(id))?.topicId !== topicId) throw new HostError("bad_request", `任务 ${String(id)} 不在你所在的专题里`);
    }
  };
  return { service, caller, starting, model: new ReadModel(service, caller), ownTask, ownTopic, inOwnTopic };
}
