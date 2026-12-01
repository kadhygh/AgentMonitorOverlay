import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { linkAccountDir, removeAccountTree } from "../account-dirs.js";
import { emailFromLogs, isSignInWarning, noBrowserDir, signInTrouble, withPathFirst } from "./signin.js";

// agy's words about its sign-in as seen on this machine (2026-11-24…12-01, its logs and stderr).

describe("signInTrouble", () => {
  it("tells an account agy will not serve, with Google's page to verify it", () => {
    const text = 'PERMISSION_DENIED (code 403): Verify your account to continue. {"links":[{"description":"Verify your account","url":"https://accounts.google.com/v3/signin/continue?plt=AK&continue=x&flowName=GlifWebSignIn"},{"url":"https://support.google.com/accounts?p=al_alert"}]}';
    expect(signInTrouble(text)).toEqual({ kind: "unusable", said: expect.stringMatching(/^PERMISSION_DENIED \(code 403\): Verify your account/), verifyUrl: "https://accounts.google.com/v3/signin/continue?plt=AK&continue=x&flowName=GlifWebSignIn" });
  });

  it("puts the account's trouble before agy asking to sign in again", () => {
    const stderr = "Your current account is not eligible for Antigravity. Verify your account to continue.\n\nAuthentication required. Please visit the URL to log in:\n  https://accounts.google.com/o/oauth2/auth?client_id=x\n";
    expect(signInTrouble(stderr)).toMatchObject({ kind: "unusable", said: "Your current account is not eligible for Antigravity. Verify your account to continue.", verifyUrl: null });
  });

  it("tells a missing sign-in (ACP's and print mode's words), never the sign-in page as a page to verify", () => {
    expect(signInTrouble("Authentication required")).toEqual({ kind: "signed-out", said: "Authentication required", verifyUrl: null });
    expect(signInTrouble("Authentication required. Please visit the URL to log in:\n  https://accounts.google.com/o/oauth2/auth?x=1")?.kind).toBe("signed-out");
    expect(signInTrouble("error getting token source: You are not logged into Antigravity.")?.kind).toBe("signed-out");
  });

  it("says nothing of other errors", () => {
    expect(signInTrouble("RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model.")).toBeNull();
    expect(signInTrouble("Internal error: fake agy failed")).toBeNull();
    expect(signInTrouble("")).toBeNull();
  });

  it("holds back only a ⚠ line about the account", () => {
    expect(isSignInWarning("\n⚠ Your current account is not eligible for Antigravity.\n")).toBe(true);
    expect(isSignInWarning("Please verify your account in the settings")).toBe(false);
    expect(isSignInWarning("\n⚠ Individual quota reached. Resets in 3h.\n")).toBe(false);
  });
});

describe("no browser for automatic runs", () => {
  let root = "";
  afterEach(() => root && removeTempDir(root));

  it("puts a do-nothing rundll32.bat first on PATH, keeping the name's case", () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-agy-signin-"));
    const dir = noBrowserDir(root);
    expect(readFileSync(join(dir, "rundll32.bat"), "utf8")).toMatch(/@exit \/b 0/);
    expect(withPathFirst({ Path: "C:\\Windows\\System32" }, dir)).toEqual({ Path: `${dir};C:\\Windows\\System32` });
    expect(withPathFirst({}, dir)).toEqual({ PATH: dir });
  });

  it("reads the email agy signed in as from its newest log", () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-agy-signin-"));
    expect(emailFromLogs(root)).toBeNull();
    const log = join(root, "antigravity-cli", "log");
    mkdirSync(log, { recursive: true });
    writeFileSync(join(log, "acp-server-1.log"), "I1201 server_oauth.go:226] OAuth: authenticated successfully as a@example.com\n");
    expect(emailFromLogs(root)).toBe("a@example.com");
  });
});

describe("account folders", () => {
  let root = "";
  afterEach(() => root && removeTempDir(root));

  it("links nested shared folders and removes the account without touching what they point to", () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-agy-dirs-"));
    const mine = join(root, "home", ".gemini");
    const accounts = join(root, "accounts");
    const dir = join(accounts, "ga-1", ".gemini");
    mkdirSync(join(mine, "config"), { recursive: true });
    writeFileSync(join(mine, "config", "mcp_config.json"), "{}");
    mkdirSync(join(mine, "antigravity-cli"), { recursive: true });
    writeFileSync(join(mine, "antigravity-cli", "settings.json"), '{"model":"x"}');
    linkAccountDir(mine, dir, { always: ["antigravity-cli/conversations"], dirs: ["config", "skills"], files: ["antigravity-cli/settings.json"] });
    expect(lstatSync(join(dir, "antigravity-cli", "conversations")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(dir, "config")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(dir, "skills"))).toBe(false);
    expect(readFileSync(join(dir, "antigravity-cli", "settings.json"), "utf8")).toBe('{"model":"x"}');
    writeFileSync(join(mine, "antigravity-cli", "conversations", "c.db"), "x");
    writeFileSync(join(dir, "fake-token"), "t");
    removeAccountTree(accounts, join(accounts, "ga-1"));
    expect(existsSync(join(accounts, "ga-1"))).toBe(false);
    expect(readFileSync(join(mine, "antigravity-cli", "conversations", "c.db"), "utf8")).toBe("x");
    expect(existsSync(join(mine, "config", "mcp_config.json"))).toBe(true);
  });
});
