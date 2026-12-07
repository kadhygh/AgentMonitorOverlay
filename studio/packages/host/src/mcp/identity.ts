import { randomBytes } from "node:crypto";
import type { Id } from "@amo-studio/protocol";
import type { Store } from "../store/store.js";
import type { ToolsSubject } from "./groups.js";
import { moveListed } from "./slim.js";
import type { CodexConfig } from "../runtime/profiles.js";
import { MCP_SESSION_PREFIX, MCP_TOKEN_PREFIX } from "../store/kv-keys.js";

// Who is calling the AMO MCP. A Codex thread sends its own token in a header that Studio set at thread/start (and sets
// again on resume and fork); the Host maps the token back to the session. Tokens are kept in the store so an app-server
// adopted after a Host restart, whose threads still carry the old headers, is still recognised.

export const MCP_SESSION_HEADER = "X-AMO-Session-Token";

const byToken = (token: string) => MCP_TOKEN_PREFIX + token;
const bySession = (sessionId: Id) => MCP_SESSION_PREFIX + sessionId;

/** What a starting session's client was listed is kept under this until the session exists (slim.ts). */
export const listedAs = (token: string): string => `token:${token}`;

/** A token issued for a session that did not start is forgotten after this. */
const STARTING_KEEP_MS = 5 * 60_000;

export class McpIdentities {
  /**
   * Sessions about to start (2026-11-26, plans/mcp-size.md): DSH — and agy, the same order — connects to AMO's MCP and
   * lists its tools inside session/new, and answers session/new only then, so its runtime has no session to bind the
   * token to yet. Until then the token stands for what the session will be (as Codex's role card is written for a
   * draft); before, such a request was answered as from no caller: every tool, also those DSH must not get, the long
   * descriptions for agy, and no role card. Codex's thread/start too lists before the thread is bound; with the groups of
   * AMO tools (plans/mcp-size.md) every runtime's starting session is listed what it will have.
   */
  private readonly starting = new Map<string, { subject: ToolsSubject; carded: boolean; cut?: boolean }>();
  /** Told when a session whose role card went out with its MCP instructions before it existed now exists; `cut`: it did not fit (R3-30). */
  onCarded: ((sessionId: Id, cut: boolean) => void) | null = null;

  constructor(private readonly store: Store) {}

  /** A new token, not yet tied to a session (a thread is started before Studio knows its session id). `subject`: what it will be. */
  issue(subject?: ToolsSubject): string {
    const token = randomBytes(24).toString("hex");
    if (subject) {
      this.starting.set(token, { subject, carded: false });
      setTimeout(() => this.starting.delete(token), STARTING_KEEP_MS).unref?.();
    }
    return token;
  }

  bind(token: string, sessionId: Id): void {
    this.store.setKv(byToken(token), sessionId);
    this.store.setKv(bySession(sessionId), token);
    const was = this.starting.get(token);
    this.starting.delete(token);
    moveListed(listedAs(token), sessionId);
    if (was?.carded) this.onCarded?.(sessionId, !!was.cut);
  }

  /** The session's token, created on first use (sessions from before stage 5 have none yet). */
  tokenFor(sessionId: Id): string {
    const known = this.store.getKv(bySession(sessionId))?.value;
    if (known) return known;
    const token = this.issue();
    this.bind(token, sessionId);
    return token;
  }

  sessionFor(token: string | null | undefined): Id | null {
    if (!token) return null;
    const id = this.store.getKv(byToken(token))?.value;
    return id && this.store.getSession(id) ? id : null;
  }

  /** What the session a token was issued for will be, while it has not started. */
  startingFor(token: string | null | undefined): ToolsSubject | null {
    return (token && this.starting.get(token)?.subject) || null;
  }

  /** The starting session's role card went out (its MCP `initialize`): recorded as told once it exists. */
  carded(token: string | null | undefined, cut = false): void {
    const s = token ? this.starting.get(token) : undefined;
    if (s) Object.assign(s, { carded: true, cut });
  }

  /** Thread config that makes the AMO MCP send this token. */
  static threadConfig(token: string): CodexConfig {
    return { "mcp_servers.amo.http_headers": { [MCP_SESSION_HEADER]: token } };
  }
}
