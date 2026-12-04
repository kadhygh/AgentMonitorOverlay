import type { Id } from "@amo-studio/protocol";

// AMO MCP 瘦身 (plans/mcp-size.md, 2026-11-25). What the MCP SDK adds to every tool's JSON Schema and no model needs:
// `$schema` (52 bytes a tool) and the safe-integer bounds zod writes for `.int()` (about 960 bytes over the tools).
// Taken out where the tools are listed; the zod schema that checks a call is not touched. Tried on Claude, Codex and
// DSH with the real models (11-25): listed and called as before.

const SAFE_MAX = Number.MAX_SAFE_INTEGER;

/** A listed tool's inputSchema without `$schema` and without the safe-integer bounds. */
export function slimSchema<T>(schema: T, top = true): T {
  if (Array.isArray(schema)) return schema.map((s) => slimSchema(s, false)) as T;
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (top && k === "$schema") continue;
    if (k === "maximum" && v === SAFE_MAX) continue;
    if (k === "minimum" && v === -SAFE_MAX) continue;
    out[k] = slimSchema(v, false);
  }
  return out as T;
}

type ListHandler = (request: unknown, extra: unknown) => unknown;
interface Listing {
  tools?: Array<{ name: string; inputSchema?: unknown }>;
}

/**
 * Makes an MCP server (the SDK's McpServer, after its first tool is registered) list its tools slim. The SDK builds the
 * JSON Schema inside its own tools/list handler, so the handler is wrapped (its map is private in the types only).
 * `listed`: told the names each time a client lists.
 */
export function slimToolList(mcpServer: unknown, listed?: (names: string[]) => void): boolean {
  const handlers = (mcpServer as { server?: { _requestHandlers?: Map<string, ListHandler> } }).server?._requestHandlers;
  const inner = handlers?.get("tools/list");
  if (!handlers || !inner) return false;
  handlers.set("tools/list", async (request, extra) => {
    const result = (await inner(request, extra)) as Listing;
    if (!Array.isArray(result?.tools)) return result;
    listed?.(result.tools.map((t) => t.name));
    return { ...result, tools: result.tools.map((t) => (t.inputSchema ? { ...t, inputSchema: slimSchema(t.inputSchema) } : t)) };
  });
  return true;
}

// ---- what each session was last listed (plans/mcp-size.md「清单怎么跟上」) ------------------------------------------
// In memory: after a Host restart nothing is known, and a session is left as it is until its client lists again (a
// Codex app-server or a DSH process starts again with the Host anyway). Keyed by session, or by a token while its
// session is starting (McpIdentities moves it over when it binds).

const LISTED = new Map<string, string[]>();
/** The list a session was last brought to: each different list is tried once. */
const TRIED = new Map<Id, string>();

const keyOf = (names: readonly string[]): string => [...names].sort().join(",");

/** Who waits for a client to list again (nextListing). */
const WAITING = new Map<string, Set<() => void>>();

export function noteListed(key: string, names: readonly string[]): void {
  LISTED.set(key, [...names]);
  const waiting = WAITING.get(key);
  WAITING.delete(key);
  for (const done of waiting ?? []) done();
}

/**
 * True once the client of `key` lists its tools next, false after `ms` without. Codex's thread/resume can answer before
 * its app-server has listed the AMO tools again: a turn started at once went out on the old list now and then — a group
 * just loaded missing from it (2026-12-04, R3-9: 2 of 12 runs of desk-windows.spec.ts with 4 workers, the list ~10 ms
 * after turn/start).
 */
export function nextListing(key: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (listed: boolean) => {
      clearTimeout(timer);
      WAITING.get(key)?.delete(heard);
      resolve(listed);
    };
    const heard = () => done(true);
    const timer = setTimeout(() => done(false), ms);
    timer.unref?.();
    let set = WAITING.get(key);
    if (!set) WAITING.set(key, (set = new Set()));
    set.add(heard);
  });
}

export const listedFor = (key: string): readonly string[] | undefined => LISTED.get(key);

/** A token's session now exists: what was listed for the token is the session's. */
export function moveListed(from: string, to: Id): void {
  const names = LISTED.get(from);
  LISTED.delete(from);
  if (names) LISTED.set(to, names);
}

/**
 * Whether the session's client should be brought to `wanted` now: it listed something else, and that list was not
 * tried already (a runtime that cannot change it is not asked again and again). Asked only when the runtime can act
 * (idle, written by Studio): a true is taken as tried.
 */
export function listStale(sessionId: Id, wanted: readonly string[]): boolean {
  const listed = LISTED.get(sessionId);
  if (!listed) return false;
  const want = keyOf(wanted);
  if (keyOf(listed) === want || TRIED.get(sessionId) === want) return false;
  TRIED.set(sessionId, want);
  return true;
}

/** Tests: forget everything. */
export function resetListed(): void {
  LISTED.clear();
  TRIED.clear();
}
