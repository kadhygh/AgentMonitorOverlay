import { lstatSync, statSync } from "node:fs";
import { delimiter, extname, isAbsolute, resolve } from "node:path";
import type { McpServerSpec } from "@amo-studio/protocol";

// MCP 设置 (2026-11-04, plans/done/mcp.md): what a runtime starts a session's process with besides `amo`. Worked out by the
// MCP feature (features/mcp/service.ts launch); here so the runtimes need not import a feature.

export interface McpLaunch {
  /** Servers passed to the CLI explicitly, secrets filled in. */
  explicit: Record<string, McpServerSpec>;
  /** Claude in the person's own config dir: the CLI loads their servers itself; these names are denied to it. */
  deny: string[];
  /** Claude, same: .mcp.json servers approved for this process. */
  enableJson: string[];
  /** Claude: load only the explicit ones (strictMcpConfig). */
  strict: boolean;
}

/** A session not made yet: its project and its own choices. */
export interface McpDraft {
  workspaceId: string;
  mcp?: Record<string, boolean>;
}

/** What a runtime asks the MCP feature. `native`: Claude in the person's own config dir (see launch). */
export interface McpSource {
  /** For a session, or one about to be made (DSH asks before the session exists). */
  launch(target: string | McpDraft, native: boolean): McpLaunch;
  /** Claude: the statuses its process reported. */
  noteStatus?(sessionId: string, list: ReadonlyArray<{ name: string; status: string; source?: string; error?: string }>): void;
}

const sorted = (xs: readonly string[]) => [...xs].sort().join("\n");

/** Whether two launches differ in what only a new process can take (Claude: strict, denied and approved names). */
export function sameProcessPart(a: McpLaunch, b: McpLaunch): boolean {
  return a.strict === b.strict && sorted(a.deny) === sorted(b.deny) && sorted(a.enableJson) === sorted(b.enableJson);
}

/** A spec as the Claude Agent SDK's mcpServers takes it. */
export function sdkServer(spec: McpServerSpec): Record<string, unknown> {
  if (spec.type === "stdio") return { type: "stdio", command: spec.command ?? "", ...(spec.args?.length ? { args: spec.args } : {}), ...(spec.env ? { env: spec.env } : {}) };
  return { type: spec.type, url: spec.url ?? "", ...(spec.headers ? { headers: spec.headers } : {}) };
}

/** A spec as ACP's session/new and session/resume take it (DSH). */
export function acpServer(name: string, spec: McpServerSpec): Record<string, unknown> {
  if (spec.type === "stdio") return { name, command: spec.command ?? "", args: spec.args ?? [], env: Object.entries(spec.env ?? {}).map(([k, value]) => ({ name: k, value })) };
  return { type: spec.type, name, url: spec.url ?? "", headers: Object.entries(spec.headers ?? {}).map(([k, value]) => ({ name: k, value })) };
}

/**
 * The connections an agent takes besides a program of its own (stdio, which every one takes): ACP's
 * agentCapabilities.mcpCapabilities (DSH 2026-11: http only), or what Codex's config has (stdio and http).
 */
export interface McpTransports {
  http: boolean;
  sse: boolean;
}

/** Whether the agent can take this server as it is. */
export const mcpFits = (spec: McpServerSpec, t: McpTransports): boolean => spec.type === "stdio" || (spec.type === "http" && t.http) || (spec.type === "sse" && t.sse);

/**
 * The servers an ACP agent (DSH, agy) is given, in ACP's shape, and the ones that cannot go: a connection it does not
 * take (DSH refuses the whole session for one, 2026-11-09), or a program that is not on this computer. `cwd` is the
 * session's folder, `env` the environment the agent is started with.
 */
export function fitMcp(specs: ReadonlyArray<[string, McpServerSpec]>, transports: McpTransports, cwd: string, env: NodeJS.ProcessEnv): { list: Array<Record<string, unknown>>; skipped: McpSkipped[] } {
  const list: Array<Record<string, unknown>> = [];
  const skipped: McpSkipped[] = [];
  for (const [name, spec] of specs) {
    if (!mcpFits(spec, transports)) {
      skipped.push({ name, type: spec.type });
    } else if (spec.type === "stdio") {
      const command = resolveStdioCommand(spec.command ?? "", cwd, env, spec.env);
      if (command === null) skipped.push({ name, type: spec.type, missing: spec.command ?? "" });
      else list.push(acpServer(name, { ...spec, command }));
    } else {
      list.push(acpServer(name, spec));
    }
  }
  return { list, skipped };
}

/**
 * A stdio server's command as the full path of its program, or null when there is no such program (2026-12-16, R6-30).
 * ACP takes an absolute path, and DSH refuses the whole session/new for `npx` or `node`
 * (「mcpServers[1].command must be an absolute path」). A name is looked up on the PATH the server is started with (its
 * own env's, else the agent's), on Windows with PATHEXT: npm puts a sh script called `npx` beside `npx.cmd`. A relative
 * path is from the session's folder, where DSH starts the server. An absolute path is not touched. A `.cmd` needs no
 * `cmd /c`: DSH's MCP client starts it through cross-spawn.
 */
export function resolveStdioCommand(command: string, cwd: string, env: NodeJS.ProcessEnv, own: Record<string, string> = {}, windows = process.platform === "win32"): string | null {
  if (!command) return null;
  if (isAbsolute(command)) return command;
  // Names are case-insensitive on Windows (the variable is usually `Path`), and a copy of process.env is not.
  const read = (from: NodeJS.ProcessEnv, key: string) => (windows ? Object.entries(from).find(([k]) => k.toUpperCase() === key)?.[1] : from[key]);
  const get = (key: string) => read(own, key) ?? read(env, key);
  let names = [command];
  if (windows) {
    const exts = (get("PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
    const withExt = exts.map((e) => command + e.toLowerCase());
    names = exts.some((e) => e.toLowerCase() === extname(command).toLowerCase()) ? [command, ...withExt] : withExt;
  }
  const local = windows ? /[\\/]/.test(command) : command.includes("/");
  const dirs = local ? [cwd] : (get("PATH") ?? "").split(delimiter).map((d) => d.replace(/^"(.*)"$/, "$1")).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const file = resolve(cwd, dir, name);
      if (isProgramFile(file)) return file;
    }
  }
  return null;
}

function isProgramFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    // A Store app's alias (`python` in WindowsApps) is there and starts, but cannot be stat'ed through.
    try {
      return lstatSync(file).isSymbolicLink();
    } catch {
      return false;
    }
  }
}

const TRANSPORT_LABEL: Record<string, string> = { http: "HTTP", sse: "SSE" };

/**
 * What a session is told when MCP servers that are on could not go with it (2026-11-09, the user: 有人用子会话拉起
 * DeepSeek 会话，因为项目里一个 SSE 的 MCP 整个起不来 — 不应当要人去关掉项目里指定的 MCP，应该在子会话里去处理).
 */
export function mcpSkippedNotice(skipped: ReadonlyArray<McpSkipped>, runtime: string): string {
  const parts: string[] = [];
  const transport = skipped.filter((s) => s.failed === undefined && s.missing === undefined && s.refused === undefined);
  if (transport.length) {
    const names = transport.map((s) => `${s.name}（${TRANSPORT_LABEL[s.type] ?? s.type} 连接）`).join("、");
    parts.push(`这个会话没带上 MCP：${names}。${runtime} 不支持这种连接方式，其他 MCP 照常可用；要在 ${runtime} 会话里用它，得换成 HTTP 连接的地址，或在 Claude 会话里用。`);
  }
  // 2026-11-09 (ybf's report): DSH could not connect to Figma's MCP and refused the whole session with「Internal error」.
  // Figma's wants OAuth, which Claude Code goes through and DSH does not; the cause is not certain, so it is a "maybe".
  const failed = skipped.filter((s) => s.failed !== undefined);
  if (failed.length) {
    const names = failed.map((s) => (s.failed ? `${s.name}（${s.failed}）` : s.name)).join("、");
    parts.push(`这个会话没带上 MCP：${names}。${runtime} 连不上它，其他 MCP 照常可用。常见原因是这个服务要登录（比如 Figma 要 OAuth），${runtime} 会话不会走登录；不用它就在会话顶上的 MCP 里关掉，要用就在 Claude 会话里用。`);
  }
  const missing = skipped.filter((s) => s.missing !== undefined);
  if (missing.length) {
    const names = missing.map((s) => `${s.name}（${s.missing ? `找不到命令 ${s.missing}` : "没写命令"}）`).join("、");
    parts.push(`这个会话没带上 MCP：${names}。这台电脑上没找到要启动它的程序，其他 MCP 照常可用；装好它（Studio 开着时装的，要重开 Studio 才认得），或在 设置 → MCP 里把命令写成程序的完整路径。`);
  }
  const refused = skipped.filter((s) => s.refused !== undefined);
  if (refused.length) {
    const names = refused.map((s) => (s.refused ? `${s.name}（${s.refused}）` : s.name)).join("、");
    parts.push(`这个会话没带上 MCP：${names}。${runtime} 不接受它现在的配置，其他 MCP 照常可用；在 设置 → MCP 里改它的配置，或在 Claude 会话里用它。`);
  }
  return parts.join("\n");
}

/**
 * A server that did not go with a session: its program is not on this computer (missing), the agent could not connect to
 * it (failed) or would not take its declaration (refused), or, with none of those, its transport is not taken.
 */
export interface McpSkipped {
  name: string;
  type: string;
  /** The agent's own words for why it could not connect ("" when it said nothing more). */
  failed?: string;
  /** A stdio server's command as configured, when no program was found for it. */
  missing?: string;
  /** The agent's own words for what is wrong with the declaration (DSH's `mcpServers[N]…` Invalid params). */
  refused?: string;
}
