import { query, type SDKUserMessage, type SlashCommand as SdkSlashCommand } from "@anthropic-ai/claude-agent-sdk";
import type { ModelOption, ModelProfile } from "@amo-studio/protocol";
import { requireClaudeCode } from "./executable.js";

// Starting Claude Code with no prompt just to ask it something (stage 16 split out of claude-runtime.ts): no model
// request is made, and the process is closed right after.

/** The settings files Claude Code reads in a terminal (the SDK reads none unless told). */
export const CLI_SETTING_SOURCES: Array<"user" | "project" | "local"> = ["user", "project", "local"];

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), ms).unref?.())]);
}

async function asking<T>(options: Parameters<typeof query>[0]["options"], ask: (q: ReturnType<typeof query>) => Promise<T>): Promise<T> {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  async function* none(): AsyncGenerator<SDKUserMessage> {
    await gate;
  }
  const q = query({ prompt: none(), options: { ...options, pathToClaudeCodeExecutable: requireClaudeCode() } });
  try {
    return await ask(q);
  } finally {
    release();
    q.close();
  }
}

/** ModelOption.fast for a Claude model with fast mode (the session's `options.fast` turns on the `fastMode` setting). */
export const CLAUDE_FAST_TIER = "fast-mode";
export const CLAUDE_FAST_NOTE = "Claude 的 fast mode：输出更快；按额外用量（usage credits）计费，不算订阅额度，账号没开额外用量时会报错";

/** Claude Code's model list for the account. */
export function askModels(profile: ModelProfile, env: Record<string, string | undefined>, cwd: string): Promise<ModelOption[]> {
  return asking({ cwd, env, settingSources: [], permissionMode: "default" }, async (q) => {
    const list = await withTimeout(q.supportedModels(), 20_000);
    return list.map((m) => ({
      id: m.value,
      label: m.value === "default" ? `默认（${m.resolvedModel ?? m.displayName}）` : m.displayName,
      ...(m.description ? { description: m.description } : {}),
      efforts: m.supportedEffortLevels ?? [],
      // Fast mode (2026-11-05, for sub-sessions first): Opus models that have it. A subscription pays for it as extra
      // usage (usage credits), outside its limits; without them Claude Code refuses it (code.claude.com/docs/en/fast-mode).
      ...(m.supportsFastMode ? { fast: { tier: CLAUDE_FAST_TIER, description: CLAUDE_FAST_NOTE } } : {}),
      ...((profile.model ? m.value === profile.model : m.value === "default") ? { isDefault: true } : {}),
    }));
  });
}

/** Claude Code's commands and skills in a project folder (its settings and skills read as in a terminal). */
export function askCommands(env: Record<string, string | undefined>, cwd: string): Promise<SdkSlashCommand[]> {
  return asking({ cwd, env, settingSources: CLI_SETTING_SOURCES, permissionMode: "default" }, (q) => withTimeout(q.supportedCommands(), 20_000));
}

/**
 * 自动命名 on the local login (2026-12-01): one question to Claude Code with no tools, no settings files and nothing
 * kept (persistSession off), in an empty folder; the answer's text. Throws a reason the person can read.
 */
export async function askOnce(env: Record<string, string | undefined>, cwd: string, req: { system: string; input: string; model: string | null; timeoutMs: number }): Promise<string> {
  const q = query({
    prompt: req.input,
    options: { cwd, env, model: req.model ?? "haiku", systemPrompt: req.system, tools: [], maxTurns: 1, settingSources: [], persistSession: false, permissionMode: "default", pathToClaudeCodeExecutable: requireClaudeCode() },
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    q.close();
  }, req.timeoutMs);
  try {
    for await (const m of q) {
      if (m.type !== "result") continue;
      if (m.subtype === "success" && !m.is_error) return m.result;
      throw new Error(m.subtype === "success" ? m.result.slice(0, 200) || "Claude Code 回答出错" : `Claude Code 没答完（${m.subtype}）`);
    }
    throw new Error(timedOut ? `${Math.round(req.timeoutMs / 1000)} 秒没有回答` : "Claude Code 没有回答就结束了");
  } catch (err) {
    if (timedOut) throw new Error(`${Math.round(req.timeoutMs / 1000)} 秒没有回答`);
    throw err;
  } finally {
    clearTimeout(timer);
    q.close();
  }
}
