import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AccountUsage, ModelProfile } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { Store } from "../../store/store.js";
import type { ClaudeAccounts } from "./accounts.js";
import { writeClaudeLogin } from "./claude-login.js";
import { ClaudeUsageTracker } from "./usage-tracker.js";

let root: string;
let store: Store;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-usage-"));
  store = new Store(join(root, "studio.db"));
  writeClaudeLogin(store, "local");
});

afterEach(() => {
  store.close();
  removeTempDir(root);
});

const SUB: ModelProfile = { id: "claude-subscription", label: "Claude 订阅", runtime: "claude", provider: "anthropic", model: null };

function tracker(dir: string): ClaudeUsageTracker {
  const accounts = { homes: () => [{ id: "default", dir, explicit: false, current: true, label: "默认" }], currentId: () => "default", count: () => 1 } as unknown as ClaudeAccounts;
  return new ClaudeUsageTracker(store, { accounts, baseUrl: () => undefined });
}

describe("the subscription's usage", () => {
  // R5-14 (2026-12-09): a key in Claude Code's settings (a third-party address, CC Switch) is not 「没登录」.
  it("says there is none to show when Claude Code runs on a key from its settings, and 没登录 only when there is neither", async () => {
    const note = async () => ((await tracker(root).usage(SUB, true)) as AccountUsage).note;
    expect(await note()).toBe("没找到本机 Claude Code 的登录：在终端运行 claude 登录一次");
    writeFileSync(join(root, "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://relay.example", ANTHROPIC_AUTH_TOKEN: "sk-relay" } }));
    expect(await note()).toBe("Claude Code 用的是 settings.json 里的 Key，不是官方账号的登录，没有订阅用量可看");
  });
});
