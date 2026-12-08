import { createRequire } from "node:module";
import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { getSessionMessages } from "@anthropic-ai/claude-agent-sdk";
import type { Id, MessageSender } from "@amo-studio/protocol";
import type { RuntimeCore } from "../runtime.js";
import { tail } from "../items.js";
import type { ClaudeHome } from "./claude-env.js";
import { describeToolUse, toolResultText } from "./tool-use.js";

// Claude Code's own transcripts of Studio's sessions (stage 16 split out of claude-runtime.ts): whether one exists,
// reading it, and importing what a terminal added while the session was handed off.

let configDirFree: Promise<unknown> = Promise.resolve();

/**
 * In-process SDK helpers (forkSession, getSessionMessages) read CLAUDE_CONFIG_DIR from this process. One at a time
 * (R4-18, 2026-12-08): two at once read each other's dir, and the one that ended last left its own behind for the whole
 * Host. Never one inside another: it would wait for itself.
 */
export function withConfigDir<T>(home: ClaudeHome, fn: () => Promise<T>): Promise<T> {
  const run = configDirFree.then(async () => {
    const previous = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = home.dir;
    try {
      return await fn();
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = previous;
    }
  });
  configDirFree = run.catch(() => undefined);
  return run;
}

export function readTranscript(ref: string, dir: string, home: ClaudeHome) {
  return withConfigDir(home, () => getSessionMessages(ref, { dir }));
}

export function hasTranscript(ref: string, home: ClaudeHome): boolean {
  const projects = join(home.dir, "projects");
  if (!existsSync(projects)) return false;
  return readdirSync(projects).some((dir) => existsSync(join(projects, dir, `${ref}.jsonl`)));
}

/**
 * Whether a config dir has the transcript (R4-16): `none` only when everything was read and it is not there. A folder that
 * cannot be read, or a link whose target is away (an account's `projects`, a project's folder moved to another disk),
 * says nothing about it.
 */
export function lookForTranscript(ref: string, configDir: string): "here" | "none" | { unreadable: string } {
  const projects = join(configDir, "projects");
  try {
    const entries = readdirSync(projects, { withFileTypes: true }).filter((e) => !e.isFile());
    if (entries.some((e) => existsSync(join(projects, e.name, `${ref}.jsonl`)))) return "here";
    for (const e of entries) {
      if (statSync(join(projects, e.name, `${ref}.jsonl`), { throwIfNoEntry: false })) return "here";
      if (e.isSymbolicLink()) statSync(join(projects, e.name));
      else readdirSync(join(projects, e.name));
    }
    return "none";
  } catch (err) {
    const { code = "", path = projects } = err as NodeJS.ErrnoException;
    // No conversation was ever kept here, or all of them were deleted.
    if (code === "ENOENT" && path === projects && existsSync(configDir) && !lstatSync(projects, { throwIfNoEntry: false })) return "none";
    return { unreadable: `${path}${code ? `，${code}` : ""}` };
  }
}

/** Turns transcript messages (written by a terminal) into items (`by`: whose its messages are, when known: an outside session may be a script's); returns how many were added. In the caller's transaction: all of them or none. */
export function importTranscript(core: RuntimeCore, sessionId: Id, cwd: string | undefined, messages: Array<{ type: string; message: unknown }>, by?: MessageSender): number {
  let added = 0;
  const tools = new Map<string, Id>();
  for (const m of messages) {
    const content = (m.message as { content?: unknown })?.content;
    const blocks: Array<Record<string, unknown>> = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
    for (const b of blocks) {
      if (m.type === "user" && b.type === "text" && typeof b.text === "string" && !/^\s*(<[a-z-]+>|\[Request interrupted|\[Image: source:)/.test(b.text)) {
        core.appendItem(sessionId, { type: "user", text: b.text, ...(by ? { by } : {}) }, { method: "transcript" });
        added++;
      } else if (m.type === "user" && b.type === "tool_result") {
        const itemId = tools.get(String(b.tool_use_id));
        const detail = toolResultText(b.content);
        if (itemId) core.updateItem(itemId, (it) => (it.type === "tool" ? { ...it, status: b.is_error ? "failed" : "completed", ...(detail ? { detail: tail(detail) } : {}) } : it));
      } else if (m.type === "assistant" && b.type === "text" && typeof b.text === "string" && b.text.trim()) {
        core.appendItem(sessionId, { type: "agent", markdown: b.text, streaming: false }, { method: "transcript" });
        added++;
      } else if (m.type === "assistant" && b.type === "tool_use") {
        const created = core.appendItem(sessionId, { type: "tool", ...describeToolUse(String(b.name), (b.input ?? {}) as Record<string, unknown>, cwd), status: "completed" }, { method: "transcript", itemId: String(b.id) });
        tools.set(String(b.id), created.id);
        added++;
      }
    }
  }
  return added;
}

/** How far the transcript went when the session was handed to a terminal (kv key). */
export const handoffKey = (sessionId: Id) => `claude-handoff-seen:${sessionId}`;

/** The Claude Code executable that ships with the SDK (same version as the SDK's own processes). */
export function bundledClaudeExe(): string {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve("@anthropic-ai/claude-agent-sdk-win32-x64/package.json")), "claude.exe");
}

// The person's own `claude` on PATH, and the PATH lookup: in @amo-studio/locate since 2026-10-28 (AMO 平台's 环境 page
// looks in the same places), under the names the Host has always used.
export { claudeOnPath as installedClaudeExe, firstOnPath } from "@amo-studio/locate";
