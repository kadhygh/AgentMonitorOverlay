import { describe, expect, it } from "vitest";
import { cleanupPlan } from "./e2e-lane.mjs";
import { loadSpecs } from "./e2e-related.mjs";
import { outcome, relaySpecs } from "./relay-e2e.mjs";

// The e2e a 中转 deploy runs first (R6-6): which specs, and what stops the deploy.

describe("relay-e2e", () => {
  it("takes the specs that start a 中转 server", () => {
    const specs = [
      { path: "e2e/studio/b.spec.ts", text: "server = await relay.startRelayServer({ store })" },
      { path: "e2e/relay/a.spec.ts", text: "const s = await relay.startRelayServer({ port: 0 })" },
      { path: "e2e/studio/c.spec.ts", text: 'import x from "../../packages/relay/src/protocol.js"' },
    ];
    expect(relaySpecs(specs)).toEqual(["e2e/relay/a.spec.ts", "e2e/studio/b.spec.ts"]);
  });

  it("finds every spec of the 中转 client today, and Studio's and the 便签's that go through the server", () => {
    const all = loadSpecs();
    const taken = relaySpecs(all);
    expect(taken).toEqual(expect.arrayContaining(all.filter((s) => s.project === "relay").map((s) => s.path)));
    expect(taken).toEqual(expect.arrayContaining(["e2e/studio/teamrelay.spec.ts", "e2e/studio/cowork.spec.ts", "e2e/studio/remote.spec.ts", "e2e/notes/notes-todo.spec.ts"]));
  });

  it("lets a deploy on only when nothing failed and the run finished; retried ones are listed", () => {
    const line = (o) => ({ passed: 3, failed: [], flaky: [], skipped: 0, stopped: null, ms: 90_000, ...o });
    expect(outcome(line({}), 2)).toEqual({ ok: true, text: "\n中转的 e2e：2 个 spec 文件，过 3，挂 0，重试后过 0，跳过 0，用时 1.5 分钟" });
    const flaky = outcome(line({ flaky: ["a.spec.ts:1 x"] }), 2);
    expect(flaky.ok).toBe(true);
    expect(flaky.text).toContain("重试才过（不拦部署");
    const failed = outcome(line({ failed: ["a.spec.ts:1 x", "b.spec.ts:2 y"] }), 2);
    expect(failed.ok).toBe(false);
    expect(failed.text).toContain("挂了 2 条：\n  a.spec.ts:1 x\n  b.spec.ts:2 y");
    const stopped = outcome(line({ passed: 0, stopped: "没跑到用例" }), 2);
    expect(stopped.ok).toBe(false);
    expect(stopped.text).toContain("没跑完：没跑到用例");
  });

  it("leaves a screenshot somebody had changed before the run", () => {
    const status = [" M studio/screenshots/relay/mine.png", " M studio/screenshots/relay/run.png"];
    const plan = cleanupPlan({ status, untracked: ["studio/screenshots/relay/new.png"], before: [], keep: ["studio/screenshots/relay/mine.png"] });
    expect(plan).toEqual({ restore: ["studio/screenshots/relay/run.png"], remove: ["studio/screenshots/relay/new.png"], other: [] });
  });
});
