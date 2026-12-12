import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { HostService } from "../service.js";
import type { ToolsSubject } from "./groups.js";
import { listedAs as startingListed, MCP_SESSION_HEADER, type McpIdentities } from "./identity.js";
import { acpCarded } from "../core/role.js";
import { step } from "../core/stalls.js";
import { AMO_MCP_NAME, amoInstructions, amoToolsFor, CODEX_MCP_INSTRUCTIONS, listedTools, type McpCaller } from "./tools.js";
import { PROMPTED_WRITE_TOOLS } from "./names.js";
import { agyTools } from "./agy-tools.js";
import { listStale, noteListed, slimToolList } from "./slim.js";
import { recordRole, roleCard, roleCardFor } from "../features/guide/role.js";

// AMO MCP over Streamable HTTP, stateless (one server per request), served by the Host at /mcp. Codex sessions reach
// it with a token that opens /mcp only, plus a per-thread header naming the session; Claude sessions get the same
// tools in-process (see tools.ts). DSH sessions (stage 17) come the same way as Codex ones; DSH puts a server's
// instructions into its system prompt, so theirs carry the session's role card (as Claude's do), and DSH runs MCP
// tools without asking, so the writes the person approves first are left out for them.

/** How one request's server is made (handleMcpRequest). */
export interface AmoServerFor {
  /** The request is the client's `initialize`, the one that reads the instructions. */
  connecting?: boolean;
  /**
   * No session yet, but the token was issued for one about to start (McpIdentities.startingFor): it is answered as that
   * session will be — its runtime's tools, its groups and its role card — instead of as nobody.
   */
  starting?: ToolsSubject | null;
  /** The request calls a tool: every tool is there, whatever the caller is listed (plans/mcp-size.md, 2026-11-26). */
  calling?: boolean;
  /** A starting session connects: its card went out, or did not fit (`cut`); told once it exists (McpIdentities.onCarded). */
  carded?: (cut: boolean) => void;
  /** Where what a client is listed is noted (slim.ts): the session's id, or the starting token's. */
  listedAs?: string | null;
}

export function createAmoMcpServer(service: HostService, caller: McpCaller | null = null, how: AmoServerFor = {}): McpServer {
  const starting = how.starting ?? null;
  const runtime = caller ? service.store.getSession(caller.sessionId)?.runtime : starting?.runtime;
  const dsh = runtime === "dsh";
  // Gemini on agy (2026-11-24) gets the role card the same way; agy asks before an MCP tool runs, so the writes the
  // person approves first stay (its runtime lets the other AMO tools through without a card).
  const acp = dsh || runtime === "agy";
  const max = dsh ? DSH_INSTRUCTIONS_MAX : Infinity;
  const instructions = !acp
    ? runtime === "codex"
      ? CODEX_MCP_INSTRUCTIONS
      : amoInstructions(service)
    : caller
      ? acpInstructions(service, () => roleCard(service, caller.sessionId), max, how.connecting ? (cut) => (dsh ? acpCarded(service, caller.sessionId, cut) : recordRole(service, caller.sessionId)) : null)
      : starting
        ? acpInstructions(service, () => roleCardFor(service, starting), max, how.connecting ? (cut) => how.carded?.(cut) : null)
        : amoInstructions(service);
  const server = new McpServer({ name: AMO_MCP_NAME, version: "0.5.0" }, { instructions });
  // AMO MCP 瘦身 (plans/mcp-size.md): listed, the caller's groups; called, every tool — a client still on an older
  // list, or a model calling a name amo_tools showed it, does not meet 「工具不存在」. Approval goes by the tool's name
  // in each runtime, so it is not touched by this.
  const tools = how.calling ? amoToolsFor(service, caller) : listedTools(service, caller, starting);
  for (const t of runtime === "agy" ? agyTools(tools) : tools) {
    if (dsh && PROMPTED.has(t.name)) continue;
    const annotations = { readOnlyHint: t.readOnly, destructiveHint: false, openWorldHint: false };
    server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: t.inputSchema, annotations }, (args: Record<string, unknown>, extra) => step(`tool ${t.name}`, () => t.run(args, extra.signal)));
  }
  const key = how.listedAs ?? null;
  slimToolList(server, key && !how.calling ? (names) => noteListed(key, names) : undefined);
  return server;
}

const PROMPTED = new Set<string>(PROMPTED_WRITE_TOOLS);

/** The names a session is listed now, as /mcp would list them (the runtimes bring their client to it, runtime/*). */
export function listedNames(service: HostService, sessionId: string): string[] {
  const runtime = service.store.getSession(sessionId)?.runtime;
  return listedTools(service, { sessionId }).map((t) => t.name).filter((n) => !(runtime === "dsh" && PROMPTED.has(n)));
}

/** Whether a session's client should be brought to its list now (asked by a runtime that can do so at once). */
export function amoToolsStale(service: HostService, sessionId: string): boolean {
  try {
    return listStale(sessionId, listedNames(service, sessionId));
  } catch {
    return false;
  }
}

/**
 * The most bytes of instructions DSH takes: its mcp-client (maxInstructionBytes, 32768) counts them with the line it puts
 * before them, and does not connect to a server over it (R3-30).
 */
export const DSH_INSTRUCTIONS_MAX = 32_768 - Buffer.byteLength(`### MCP server: ${AMO_MCP_NAME}\n\n`);

/** Instead of a card that does not fit. */
const CARD_APART = "（你的角色卡太长，放不进这里：完整的一份随消息给你，没看到就调 amo_whoami。）";

/** The role card goes into the instructions when it fits (`told`: not `cut`); the session counts as told only when it connects. */
function acpInstructions(service: HostService, card: () => string, max: number, told: ((cut: boolean) => void) | null): string {
  const instructions = `${amoInstructions(service)}\n\nThis ACP session has no native user-question channel. When you need the person's decision, use decision_request: AMO shows its shared question popup, and the answer comes in as a message once your turn is over.`;
  try {
    const whole = `${instructions}\n\n${card()}`;
    const cut = Buffer.byteLength(whole) > max;
    told?.(cut);
    return cut ? `${instructions}\n\n${CARD_APART}` : whole;
  } catch {
    return instructions;
  }
}

/** Handles one /mcp request (already authenticated). */
export async function handleMcpRequest(service: HostService, req: IncomingMessage, res: ServerResponse, body: unknown, identities?: McpIdentities): Promise<void> {
  const header = req.headers[MCP_SESSION_HEADER.toLowerCase()];
  const token = Array.isArray(header) ? header[0] : header;
  const sessionId = identities?.sessionFor(token) ?? null;
  const starting = sessionId ? null : (identities?.startingFor(token) ?? null);
  const methods = (Array.isArray(body) ? body : [body]).map((m) => (m && typeof m === "object" ? (m as { method?: unknown }).method : undefined));
  const connecting = methods.includes("initialize");
  const listedAs = sessionId ?? (starting && token ? startingListed(token) : null);
  const server = createAmoMcpServer(service, sessionId ? { sessionId } : null, { connecting, starting, carded: (cut) => identities?.carded(token, cut), calling: methods.includes("tools/call"), listedAs });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
