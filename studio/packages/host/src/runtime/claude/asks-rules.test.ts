import { describe, expect, it } from "vitest";
import type { ApprovalAsk } from "../../core/approval-rules.js";
import { ClaudeAsks } from "./asks.js";
import type { ClaudeCore } from "./core.js";
import { newLive } from "./live.js";

// 审批规则 (R5-3): which of Claude's permission requests a stored rule may answer. 帮我审批 (auto) and 只做计划 (plan) never:
// what reaches the person there was stopped by the classifier, and the SDK says no stored grant may answer that
// (the lead, 2026-12-09: a test that a saved rule still asks). The integration test covers 每次询问 with a real CLI.

function setup(permission: string, liveMode?: string) {
  const asked: ApprovalAsk[] = [];
  const added: Array<{ state: string; rules?: unknown }> = [];
  const core = {
    requireSession: () => ({ id: "s", options: { permission } }),
    approvalRules: (ask: ApprovalAsk) => (asked.push(ask), [{ id: "pr-1", label: "npm …" }]),
    appendItem: (_: string, item: { state: string; rules?: unknown }) => (added.push(item), { id: `i${added.length}` }),
    setStatus: () => undefined,
    updateItem: () => undefined,
  } as unknown as ClaudeCore;
  const live = newLive(() => undefined, () => undefined);
  live.permissionMode = liveMode;
  const asks = new ClaudeAsks(core);
  const run = (ctx: Record<string, unknown> = {}) => {
    const signal = new AbortController().signal;
    void asks.askPerson("s", live, "Bash", { command: "npm --version" }, { signal, toolUseID: `t${added.length}`, ...ctx });
    return added.at(-1)!;
  };
  return { asked, run };
}

describe("Claude and 审批规则", () => {
  it("lets a rule answer in 每次询问 and 自动接受编辑", () => {
    for (const mode of ["default", "acceptEdits"]) {
      const { asked, run } = setup(mode);
      expect(run()).toMatchObject({ state: "accepted", rules: [{ id: "pr-1" }] });
      expect(asked).toHaveLength(1);
    }
  });

  it("asks in 帮我审批 and 只做计划 even what a rule allows, also when the mode was changed in the CLI", () => {
    for (const [permission, live] of [["auto", undefined], ["plan", undefined], ["default", "auto"], ["default", "plan"]] as const) {
      const { asked, run } = setup(permission, live);
      expect(run()).toMatchObject({ state: "pending" });
      expect(asked).toEqual([]);
    }
  });

  it("asks what the CLI marks as the person's: a path outside, their ask rule, a wider grant", () => {
    for (const ctx of [{ blockedPath: "C:/x" }, { suppressAlwaysAllowRule: true }, { defaultToNo: true }, { matchedAskRule: {} }]) {
      const { asked, run } = setup("default");
      expect(run(ctx)).toMatchObject({ state: "pending" });
      expect(asked).toEqual([]);
    }
  });
});
