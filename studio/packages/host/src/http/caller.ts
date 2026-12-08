import { timingSafeEqual } from "node:crypto";

// Who is calling the Host (plans/callers.md, step 1, 2026-12-08). Every request is first told apart here, then goes on
// with its caller: what each may call is said where it arrives (dispatch.ts for /api, server.ts for /mcp and the event
// socket), and each place names the kinds it takes, so a kind added later (`device`, `service`) can call nothing until
// one says so.

export type Caller =
  /** This computer's own windows, the platform, other AMO tools: the host token. All of /api, /mcp, the events. */
  | { kind: "local" }
  /**
   * An agent process: the mcp token, which opens /mcp only. Which session it is stays with /mcp (X-AMO-Session-Token,
   * mcp/identity.ts): it is looked up once the body is in, since a starting session may be bound only meanwhile, and a
   * caller with the host token may send it too.
   */
  | { kind: "session" };

/** What a request brought, from the places that count for it (a query token only where one is taken). */
export interface Credentials {
  /** The Authorization header. */
  authorization?: string | undefined;
  /** `?token=`: for what cannot send a header (an <img>, a browser's WebSocket). */
  query?: string | null | undefined;
}

export interface HostTokens {
  host: string;
  mcp?: string | undefined;
}

const same = (given: string, expected: string | undefined) => {
  if (!expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Who brought these, or null: nobody known. A Bearer header counts before the query, also when it is wrong. */
export function callerOf({ authorization, query }: Credentials, tokens: HostTokens): Caller | null {
  const given = authorization?.startsWith("Bearer ") ? authorization.slice(7) : query;
  if (!given) return null;
  if (same(given, tokens.host)) return { kind: "local" };
  if (same(given, tokens.mcp)) return { kind: "session" };
  return null;
}
