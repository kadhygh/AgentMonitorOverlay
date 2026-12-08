import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// What agy says about its Google sign-in, and keeping its automatic runs from opening a browser (2026-12-01, plans/agy.md
// 「登录卡住和反复弹登录页」). Found on this machine (agy 1.5.20):
// - `agy -p /usage` (左下角's 额度) on a computer where agy is not signed in prints "Authentication required. Please visit
//   the URL to log in: …", opens Google's sign-in page itself (`rundll32 url.dll,FileProtocolHandler <url>`) and waits
//   60 s; Studio stopped it at 30 s and ran it again every 5 minutes — a sign-in page every few minutes.
// - Its print mode, when the account-eligibility check fails, goes on to "triggering interactive OAuth" (two strings side
//   by side in the binary: inferred, not seen) — the other computer's page that kept coming back.
// - A sign-in kept by agy is used again silently by ACP `authenticate` (11-26: four 「登录」 in a row on an account that had
//   to be verified, no browser, `403 Verify your account to continue` on and on): only `logout` first makes it ask again.
// The user (12-01): only 「登录 / 重新登录」 in 设置 opens a browser; nothing automatic does, and a session that meets a
// sign-in problem says so and stops.

export type AgySignInTrouble = { kind: "signed-out" | "unusable"; said: string; verifyUrl: string | null };

/** agy saying the account cannot be used although signed in (1.5.16/1.5.20 wordings, its log and binary). */
const UNUSABLE = /verify your account|not eligible for antigravity|account is not eligible|ACCOUNT_NOT_ELIGIBLE|GEMINI_ENTERPRISE_LICENSE_REQUIRED|ineligible tier|account ineligible|personal agents are not available for this account|unable to verify account eligibility/i;
/** agy saying it has no sign-in (ACP: "Authentication required"; print mode: the URL to visit and the wait). */
const SIGNED_OUT = /authentication required|not logged in|not logged into antigravity|please visit the url to log in|waiting for authentication|paste the authorization code|auth(entication)? (is )?required/i;

/**
 * What a text of agy's says about the sign-in, or null when nothing: `unusable` wins (agy may ask to sign in again
 * because the account is not eligible). `said` is the line that says it; `verifyUrl` Google's page to verify the account.
 */
export function signInTrouble(text: string): AgySignInTrouble | null {
  if (!text) return null;
  const kind = UNUSABLE.test(text) ? "unusable" : SIGNED_OUT.test(text) ? "signed-out" : null;
  if (!kind) return null;
  const re = kind === "unusable" ? UNUSABLE : SIGNED_OUT;
  const lines = text.split(/\r?\n|\\n/).map((l) => l.trim()).filter(Boolean);
  const said = (lines.find((l) => re.test(l)) ?? lines[0] ?? "").replace(/^\s*⚠\s*/, "").slice(0, 300);
  return { kind, said, verifyUrl: kind === "unusable" ? verifyUrlOf(text) : null };
}

/** Google's page to verify the account (`validation_url`, 11-24: accounts.google.com/v3/signin/continue?…), or its help page. */
export function verifyUrlOf(text: string): string | null {
  const urls = [...text.matchAll(/https:\/\/(?:accounts|support)\.google\.com\/[^\s"'\\<>)]+/g)].map((m) => m[0]).filter((u) => !/\/o\/oauth2\//.test(u));
  return urls.find((u) => /signin\/continue|verify/i.test(u)) ?? urls[0] ?? null;
}

/** A ⚠ line of agy's at a turn's end saying the account cannot be used (as its quota line, usage.ts isQuotaWarning). */
export function isSignInWarning(text: string): boolean {
  return /^\s*⚠/.test(text) && signInTrouble(text)?.kind === "unusable";
}

/**
 * A folder whose `rundll32.bat` does nothing, put first on PATH for agy's automatic runs (`/usage`, 「检查」's probe): agy
 * opens the browser with `rundll32 url.dll,FileProtocolHandler` found on PATH (1.5.20 ran this .bat instead, 12-01), so
 * no page opens whatever agy decides. Never for a session's agy (the agent may open a page for the person) nor for
 * 「登录」 (the page is the point).
 */
export function noBrowserDir(base: string): string {
  const dir = join(base, "no-browser");
  const bat = join(dir, "rundll32.bat");
  const body = "@rem AMO Studio (plans/agy.md): agy's automatic runs open no browser.\r\n@exit /b 0\r\n";
  try {
    if (!existsSync(bat) || readFileSync(bat, "utf8") !== body) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(bat, body);
    }
  } catch {
    // Without it the stderr watch still stops the run at the first word of a sign-in.
  }
  return dir;
}

/** `env` with `dir` first on its PATH (Windows names it Path; the case of the existing name is kept). */
export function withPathFirst(env: NodeJS.ProcessEnv, dir: string): NodeJS.ProcessEnv {
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const out = { ...env };
  out[key] = env[key] ? `${dir};${env[key]}` : dir;
  return out;
}

/**
 * The Google account agy last signed in as, from its own log (`acp-server-*.log`: "OAuth: authenticated successfully as
 * <email>", 1.5.20). agy's internal log: null when it is not there or says nothing. `since`: only logs written after it
 * (ms), for who it is signed in as now.
 */
export function emailFromLogs(geminiDir: string, since = 0): string | null {
  const dir = join(geminiDir, "antigravity-cli", "log");
  let files: Array<{ name: string; at: number }>;
  try {
    files = readdirSync(dir)
      .filter((n) => /^acp-server-.*\.log$/.test(n))
      .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }))
      .filter((f) => f.at >= since)
      .sort((a, b) => b.at - a.at)
      .slice(0, 8);
  } catch {
    return null;
  }
  for (const f of files) {
    try {
      const text = readFileSync(join(dir, f.name), "utf8");
      const all = [...text.matchAll(/authenticated successfully as ([^\s"']+@[^\s"']+)/g)];
      if (all.length) return all[all.length - 1]![1]!;
    } catch {
      // the next one
    }
  }
  return null;
}
