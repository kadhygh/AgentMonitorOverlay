import { describe, expect, it } from "vitest";
import { attentionKey, attentionView } from "./attention.js";

// 关注 (R6-37, plans/attention.md): what a level is kept under, and who is brought before the person here.

describe("关注", () => {
  const lead = { id: "s-lead", taskId: null, kind: "main" as const, parentId: null };
  const sub = { id: "s-sub", taskId: null, kind: "sub" as const, parentId: "s-lead" };
  const inTask = { id: "s-1", taskId: "t-1" };
  it("a session goes by its task; one without (a 小队's) by itself, its subagents by it", () => {
    expect(attentionKey(inTask)).toBe("t-1");
    expect(attentionKey(lead)).toBe("s-lead");
    expect(attentionKey(sub, new Map([[lead.id, lead]]))).toBe("s-lead");
    expect(attentionKey(sub)).toBe("s-sub");
  });
  it("不打扰 is never here; a task another device holds only with 追踪 or 我也关心", () => {
    const held = new Set(["t-1", "t-2", "t-3"]);
    const v = attentionView({ "t-2": "also", "t-3": "track", "s-lead": "quiet" }, held, [lead, sub]);
    expect(v.here(inTask)).toBe(false);
    expect(v.handedOff(inTask)).toBe(true);
    expect(v.here({ id: "s-2", taskId: "t-2" })).toBe(true);
    expect(v.here({ id: "s-3", taskId: "t-3" })).toBe(true);
    expect(v.tracked({ id: "s-3", taskId: "t-3" })).toBe(true);
    expect(v.here(sub)).toBe(false);
    expect(v.quiet(sub)).toBe(true);
    expect(v.handedOff(sub)).toBe(false);
    expect(attentionView({ "t-1": "quiet" }, held).handedOff(inTask)).toBe(false);
    expect(attentionView(undefined).here(inTask)).toBe(true);
  });
});
