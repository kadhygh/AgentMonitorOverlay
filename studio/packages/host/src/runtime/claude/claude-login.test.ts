import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { Store } from "../../store/store.js";
import { localClaudeSignedIn, readClaudeLogin, settingsHaveKey, writeClaudeLogin } from "./claude-login.js";

let root: string;
let store: Store;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-login-"));
  store = new Store(join(root, "studio.db"));
});

afterEach(() => {
  store.close();
  removeTempDir(root);
});

describe("how the Claude subscription signs in", () => {
  it("is always the local Claude Code login; test runs use a test token unless they point CLAUDE_CONFIG_DIR at a stand-in (2026-10-27)", () => {
    expect(readClaudeLogin(store, {})).toBe("local");
    // A token chosen before the mode was removed counts for nothing.
    writeClaudeLogin(store, "token");
    expect(readClaudeLogin(store, {})).toBe("local");
    expect(readClaudeLogin(store, { AMO_STUDIO_TEST: "1" })).toBe("token");
    writeClaudeLogin(store, "local");
    expect(readClaudeLogin(store, { AMO_STUDIO_TEST: "1" })).toBe("local");
    store.setKv("settings:claude-login", "");
    expect(readClaudeLogin(store, { AMO_STUDIO_TEST: "1" })).toBe("token");
    expect(readClaudeLogin(store, { AMO_STUDIO_TEST: "1", CLAUDE_CONFIG_DIR: "D:/stand-in" })).toBe("local");
  });
});

// R5-14 (2026-12-09): someone who only uses a third-party address never signed in to an Anthropic account; their
// ~/.claude/settings.json gives Claude Code the key (CC Switch writes it so), and that counts as signed in.
describe("whether the local Claude Code can sign in", () => {
  const dir = () => {
    const d = join(root, `claude-${Math.random().toString(36).slice(2)}`);
    mkdirSync(d);
    return d;
  };
  const windows = process.platform === "win32";

  it("only a login (.credentials.json)", () => {
    const d = dir();
    writeFileSync(join(d, ".credentials.json"), "{}");
    expect(localClaudeSignedIn(d)).toBe(windows ? true : null);
  });

  it("only a key in settings.json's env, or an apiKeyHelper; a BOM is fine; an empty value is none", () => {
    const d = dir();
    writeFileSync(join(d, "settings.json"), `\uFEFF${JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://relay.example", ANTHROPIC_AUTH_TOKEN: "sk-relay" } })}`);
    expect(settingsHaveKey(d)).toBe(true);
    expect(localClaudeSignedIn(d)).toBe(true);
    writeFileSync(join(d, "settings.json"), JSON.stringify({ env: { ANTHROPIC_API_KEY: "sk-ant-api" } }));
    expect(localClaudeSignedIn(d)).toBe(true);
    writeFileSync(join(d, "settings.json"), JSON.stringify({ apiKeyHelper: "node get-key.mjs" }));
    expect(localClaudeSignedIn(d)).toBe(true);
    writeFileSync(join(d, "settings.json"), JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: " ", ANTHROPIC_BASE_URL: "https://relay.example" } }));
    expect(settingsHaveKey(d)).toBe(false);
  });

  it("neither", () => {
    const d = dir();
    expect(localClaudeSignedIn(d)).toBe(windows ? false : null);
    writeFileSync(join(d, "settings.json"), JSON.stringify({ model: "opus", env: { ANTHROPIC_BASE_URL: "https://relay.example" } }));
    expect(localClaudeSignedIn(d)).toBe(windows ? false : null);
  });

  it("a settings.json that cannot be read gives no key; a login still counts", () => {
    const d = dir();
    writeFileSync(join(d, "settings.json"), '{ "env": { "ANTHROPIC_AUTH_TOKEN": "sk-relay", }');
    expect(settingsHaveKey(d)).toBe(false);
    expect(localClaudeSignedIn(d)).toBe(windows ? false : null);
    writeFileSync(join(d, ".credentials.json"), "{}");
    expect(localClaudeSignedIn(d)).toBe(windows ? true : null);
  });
});
