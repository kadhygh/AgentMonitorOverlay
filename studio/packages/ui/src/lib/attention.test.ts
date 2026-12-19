import { describe, expect, it } from "vitest";
import { OLD_ALSO_MINE_KEY, OLD_PINNED_KEY, OLD_TRACKED_KEY, oldAttention } from "./attention.js";

describe("关注: this computer's older 追踪 and 我也关心 (R6-37)", () => {
  it("become levels, 追踪 over 我也关心", () => {
    const old: Record<string, string[]> = { [OLD_PINNED_KEY]: ["t-1", "t-2"], [OLD_TRACKED_KEY]: ["s-9"], [OLD_ALSO_MINE_KEY]: ["t-2", "t-3"] };
    expect(oldAttention((k) => old[k] ?? [])).toEqual({ "t-1": "track", "t-2": "track", "t-3": "also", "s-9": "track" });
    expect(oldAttention(() => [])).toEqual({});
  });
});
