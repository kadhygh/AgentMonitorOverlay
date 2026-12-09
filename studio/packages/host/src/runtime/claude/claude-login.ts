import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ClaudeLogin } from "@amo-studio/protocol";
import type { Store } from "../../store/store.js";

// How the Claude subscription profile signs in. "local": the person's own Claude Code login and config dir, like the
// CLI in a terminal — the only way since 2026-10-27 (the person's call: the `claude setup-token` token mode is gone, so
// Studio keeps no Claude.ai credential). "token" (Studio's own config dir, a stored token) is left for test runs
// (AMO_STUDIO_TEST=1), which must never touch the real ~/.claude: they sign in on a test token unless they point
// CLAUDE_CONFIG_DIR at a stand-in. Each session keeps the way it was started (its transcript lives in that config dir).

const KEY = "settings:claude-login";
const sessionKey = (sessionId: string) => `claude.login:${sessionId}`;

export function readClaudeLogin(store: Store, env: NodeJS.ProcessEnv = process.env): ClaudeLogin {
  if (env.AMO_STUDIO_TEST !== "1") return "local";
  const saved = store.getKv(KEY)?.value;
  if (saved === "local" || saved === "token") return saved;
  return env.CLAUDE_CONFIG_DIR?.trim() ? "local" : "token";
}

/** Tests only: how the subscription signs in (outside tests it is always the local login). */
export function writeClaudeLogin(store: Store, login: ClaudeLogin): void {
  store.setKv(KEY, login);
}

/** The way a session was started; sessions from before this setting existed are "token". */
export function sessionClaudeLogin(store: Store, sessionId: string): ClaudeLogin {
  return store.getKv(sessionKey(sessionId))?.value === "local" ? "local" : "token";
}

export function rememberSessionLogin(store: Store, sessionId: string, login: ClaudeLogin): void {
  if (login === "local") store.setKv(sessionKey(sessionId), "local");
}

/** The person's Claude Code config dir: their CLAUDE_CONFIG_DIR if they set one, else ~/.claude. */
export function localClaudeHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude");
}

/**
 * Whether Claude Code can sign in there. On Windows the CLI keeps its login in `.credentials.json` (only its presence
 * is checked, never read); elsewhere it is in the system keychain, so the answer is unknown (null). A key in its
 * settings counts too (R5-14, 2026-12-09): someone who only ever used a third-party address (CC Switch writes it that
 * way) never signed in to an Anthropic account, and the `claude` in their terminal works all the same.
 */
export function localClaudeSignedIn(dir: string): boolean | null {
  if (settingsHaveKey(dir)) return true;
  if (process.platform !== "win32") return null;
  return existsSync(join(dir, ".credentials.json"));
}

/** Names whose presence in settings.json's env gives Claude Code a key of its own (never read out, never logged). */
const KEY_ENV = ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];

/**
 * Whether Claude Code's user settings in `dir` give it a key: env.ANTHROPIC_AUTH_TOKEN, env.ANTHROPIC_API_KEY,
 * env.CLAUDE_CODE_OAUTH_TOKEN, or an apiKeyHelper. Read as endpoints.ts reads it (a BOM is fine); only whether a
 * value is there is looked at. A settings.json that cannot be read gives no key.
 */
export function settingsHaveKey(dir: string): boolean {
  let json: { env?: unknown; apiKeyHelper?: unknown };
  try {
    json = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8").replace(/^\uFEFF/, "")) as typeof json;
  } catch {
    return false;
  }
  const filled = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  if (!json || typeof json !== "object") return false;
  if (filled(json.apiKeyHelper)) return true;
  const env = json.env && typeof json.env === "object" ? (json.env as Record<string, unknown>) : {};
  return KEY_ENV.some((k) => filled(env[k]));
}
