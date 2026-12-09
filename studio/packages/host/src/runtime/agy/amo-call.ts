import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GIVEN_AS_BEFORE, TOOL_GROUPS } from "../../mcp/groups.js";
import { AMO_MCP_NAME } from "../../mcp/tools.js";
import type { AcpUpdate } from "./transcript.js";

// Which of agy's permission requests are for AMO's own tools (R5-7, 2026-12-09): those run unasked, so whatever is not
// certain is the person's to answer. Before, AMO's name anywhere in the title was enough: a command whose title is the
// command itself (`python amo/x.py`) ran without a card, and agy's real titles (`Run mcp_amo_amo_whoami`) were not known.

/** What agy says of a tool call, in its tool_call updates and again in the request. */
export type AgyCall = Pick<AcpUpdate, "name" | "title" | "kind" | "rawInput" | "content">;

const AMO_TOOLS: ReadonlySet<string> = new Set([...TOOL_GROUPS.flatMap((g) => g.tools), ...GIVEN_AS_BEFORE]);

/**
 * The whole title (or agy's `name`): `mcp_amo_<tool>` is agy's own (seen in real sessions, 12-09); the others are the
 * guesses from t3code's notes.
 */
const CALL = new RegExp(`^(?:Run(?:ning)? )?(?:mcp_${AMO_MCP_NAME}_|(?:mcp__)?${AMO_MCP_NAME}(?:__|/|:|\\.))([a-z_]+)$`);
/** agy's tool for calling an MCP tool it did not load up front: which one is in its arguments. */
const CALLER = /^(?:Run(?:ning)? )?call_mcp_tool$/;

const named = (text: string, input: unknown): string | null => {
  const tool = CALLER.test(text) ? calledTool(input) : CALL.exec(text)?.[1];
  return tool && AMO_TOOLS.has(tool) ? tool : null;
};

/** call_mcp_tool's arguments. The model writes them: every way of naming the server and the tool has to say the same. */
function calledTool(rawInput: unknown): string | null {
  const input = rawInput && typeof rawInput === "object" ? (rawInput as Record<string, unknown>) : {};
  const all = (keys: string[]) => [...new Set(keys.filter((k) => k in input).map((k) => input[k]))];
  const servers = all(["server", "serverName", "ServerName"]);
  const tools = all(["tool", "toolName", "ToolName"]);
  return servers.length === 1 && servers[0] === AMO_MCP_NAME && tools.length === 1 && typeof tools[0] === "string" ? tools[0] : null;
}

/**
 * The AMO tool a permission request is for; null: not one, or not certain. `known`: what agy said of the call before;
 * `servers`: the other MCP servers the session may have (otherServers), null when that cannot be told.
 */
export function amoToolOf(asked: AgyCall | undefined, known: AgyCall | undefined, servers: readonly string[] | null): string | null {
  const said = [asked, known].filter((c): c is AgyCall => !!c);
  // ACP's kind of an MCP tool is `other`, and agy says so. A command, an edit, a deletion — or no kind — is never one.
  const kinds = said.flatMap((c) => c.kind ?? []);
  if (!kinds.length || kinds.some((k) => k !== "other")) return null;
  if (said.some((c) => Array.isArray(c.content) && c.content.some((x) => (x as { type?: string } | null)?.type === "diff"))) return null;
  const title = asked?.title ?? known?.title;
  const tool = title ? named(title, asked?.rawInput ?? known?.rawInput) : null;
  if (!tool || !servers) return null;
  // agy's own name of the tool, when it gives one, is the same tool.
  if (said.some((c) => c.name && c.name !== tool && named(c.name, c.rawInput ?? asked?.rawInput ?? known?.rawInput) !== tool)) return null;
  // `mcp_amo_task_get` is also tool `get` of a server `amo_task`; and another server may be called amo as well.
  return servers.map(plain).some((s) => s === AMO_MCP_NAME || `${AMO_MCP_NAME}_${tool}`.startsWith(`${s}_`)) ? null : tool;
}

/** A server's name as it may look inside a tool's: how agy writes other characters there is not known. */
const plain = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/**
 * The MCP servers a session may have besides AMO's: those Studio gave it, those in the person's own mcp_config.json, and
 * every one agy keeps tools of (`antigravity-cli/mcp/<server>/`, wherever it was set up). null: agy's folder has no AMO,
 * or a file cannot be read, so there may be others.
 */
export function otherServers(geminiDir: string, given: readonly string[]): string[] | null {
  try {
    const kept = readdirSync(join(geminiDir, "antigravity-cli", "mcp"));
    if (!kept.includes(AMO_MCP_NAME)) return null;
    return [...given, ...configured(join(geminiDir, "config", "mcp_config.json")), ...kept.filter((n) => n !== AMO_MCP_NAME)];
  } catch {
    return null;
  }
}

function configured(file: string): string[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8").replace(/^﻿/, "").trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const servers = text ? (JSON.parse(text) as { mcpServers?: object } | null)?.mcpServers : undefined;
  return Object.keys(servers ?? {});
}
