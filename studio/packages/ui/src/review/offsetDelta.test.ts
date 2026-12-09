import { describe, expect, it } from "vitest";
import { offsetDelta } from "./highlights.js";

// 到对话里看 (R3-23, 2026-12-06, for the 会话弹窗 window that went with 脉络 in R5-23): a row read at some distance from the top of a view goes to the same distance from the top in
// another; when none of it would show there (a shorter view), it goes where other reveals put it.
describe("a row at the distance it was read at", () => {
  // The workbench's conversation: its view's top at 100 on the page, 416 high.
  const view = { top: 100, height: 416 };

  it("scrolls so the row's top is as far from the view's top as it was there", () => {
    // A reply 412 high read to its last 48 px (its top 364 above the window's view): here its top is 900 down the page.
    expect(offsetDelta({ top: 900, height: 412 }, view, -364)).toBe(900 - 100 + 364);
    // Below the top: put that far down.
    expect(offsetDelta({ top: 300, height: 40 }, view, 120)).toBe(300 - 100 - 120);
    // Where it is already: nothing to scroll.
    expect(offsetDelta({ top: 220, height: 40 }, view, 120)).toBe(0);
  });

  it("is null when none of the row would show at that distance: as other reveals then", () => {
    // Read further down than this view is high (the window is taller).
    expect(offsetDelta({ top: 300, height: 40 }, view, 416)).toBeNull();
    expect(offsetDelta({ top: 300, height: 40 }, view, 500)).toBeNull();
    // Its top so far above that its bottom would be above the view too.
    expect(offsetDelta({ top: 300, height: 40 }, view, -40)).toBeNull();
    // A sliver still shows: kept.
    expect(offsetDelta({ top: 300, height: 40 }, view, -39)).toBe(300 - 100 + 39);
    expect(offsetDelta({ top: 300, height: 40 }, view, 415)).toBe(300 - 100 - 415);
  });
});
