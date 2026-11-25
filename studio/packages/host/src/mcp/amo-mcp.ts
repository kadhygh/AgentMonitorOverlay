import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { HostService } from "../service.js";
import { MCP_SESSION_HEADER, type McpIdentities } from "./identity.js";
import { AMO_MCP_NAME, amoInstructions, amoToolsFor, type McpCaller } from "./tools.js";
import { PROMPTED_WRITE_TOOLS } from "./names.js";
import { agyTools } from "./agy-tools.js";
import { recordRole, roleCard } from "../features/guide/role.js";

// AMO MCP over Streamable HTTP, stateless (one server per request), served by the Host at /mcp. Codex sessions reach
// it with a token that opens /mcp only, plus a per-thread header naming the session; Claude sessions get the same
// tools in-process (see tools.ts). DSH sessions (stage 17) come the same way as Codex ones; DSH puts a server's
// instructions into its system prompt, so theirs carry the session's role card (as Claude's do), and DSH runs MCP
// tools without asking, so the writes the person approves first are left out for them.

/** `connecting`: the request is the client's `initialize`, the one that reads the instructions. */
export function createAmoMcpServer(service: HostService, caller: McpCaller | null = null, connecting = false): McpServer {
  const runtime = caller ? service.store.getSession(caller.sessionId)?.runtime : undefined;
  const dsh = runtime === "dsh";
  // Gemini on agy (2026-11-24) gets the role card the same way; agy asks before an MCP tool runs, so the writes the
  // person approves first stay (its runtime lets the other AMO tools through without a card).
  const acp = dsh || runtime === "agy";
  const server = new McpServer({ name: AMO_MCP_NAME, version: "0.5.0" }, { instructions: acp && caller ? dshInstructions(service, caller.sessionId, connecting) : amoInstructions(service) });
  const prompted = new Set<string>(PROMPTED_WRITE_TOOLS);
  const tools = amoToolsFor(service, caller);
  // agy: short definitions for the long tools (agy-tools.ts), the whole descriptions in amo_guide's collab section.
  for (const t of runtime === "agy" ? agyTools(tools) : tools) {
    if (dsh && prompted.has(t.name)) continue;
    const annotations = { readOnlyHint: t.readOnly, destructiveHint: false, openWorldHint: false };
    server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: t.inputSchema, annotations }, (args: Record<string, unknown>) => t.run(args));
  }
  return server;
}

/** The role card goes into the instructions; the session counts as told only when it connects. */
function dshInstructions(service: HostService, sessionId: string, connecting: boolean): string {
  const instructions = `${amoInstructions(service)}\n\nThis ACP session has no native user-question channel. When you need the person's decision, use decision_request: AMO shows its shared question popup, and the answer comes in as a message once your turn is over.`;
  try {
    const card = roleCard(service, sessionId);
    if (connecting) recordRole(service, sessionId);
    return `${instructions}

${card}`;
  } catch {
    return instructions;
  }
}

/** Handles one /mcp request (already authenticated). */
export async function handleMcpRequest(service: HostService, req: IncomingMessage, res: ServerResponse, body: unknown, identities?: McpIdentities): Promise<void> {
  const header = req.headers[MCP_SESSION_HEADER.toLowerCase()];
  const sessionId = identities?.sessionFor(Array.isArray(header) ? header[0] : header) ?? null;
  const connecting = !!body && typeof body === "object" && (body as { method?: unknown }).method === "initialize";
  const server = createAmoMcpServer(service, sessionId ? { sessionId } : null, connecting);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
