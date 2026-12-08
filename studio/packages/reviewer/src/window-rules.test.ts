import { describe, expect, it } from "vitest";
import { canSwitch, reviewHash } from "./review-rules.js";
import { arrival, asideSpot, overlaps, roomyWidth } from "./window-rules.js";

it("makes a session's window wider where the screen has the room", () => {
  expect([2560, 1280, 1000].map((w) => roomyWidth(1060, 1220, w))).toEqual([1220, 1220, 1060]);
});

describe("arrival", () => {
  it("brings what the person opened to the front", () => {
    for (const isNew of [true, false]) for (const focused of [true, false]) expect(arrival({ background: false, isNew, focused })).toEqual({ show: "front", flash: false });
  });

  it("leaves a window an AI opened where it is, and flashes it unless the person is in it", () => {
    expect(arrival({ background: true, isNew: true, focused: false })).toEqual({ show: "aside", flash: true });
    expect(arrival({ background: true, isNew: false, focused: false })).toEqual({ show: "leave", flash: true });
    expect(arrival({ background: true, isNew: false, focused: true })).toEqual({ show: "leave", flash: false });
  });
});

describe("asideSpot", () => {
  const home = { x: 750, y: 282, width: 1060, height: 820 };
  const main = { x: 0, y: 0, width: 2560, height: 1440 };
  const near = (s: { x: number; y: number }) => ({ ...home, ...s });

  it("is off every display, next to its own", () => {
    const right = { x: 2560, y: -592, width: 1440, height: 2560 };
    expect(asideSpot(home, main, [main, right])).toEqual({ x: 750, y: 1500 });
    const below = { x: 0, y: 1440, width: 2560, height: 1440 };
    expect(asideSpot(home, main, [main, below])).toEqual({ x: 750, y: -880 });
  });

  it("finds a place with displays all round", () => {
    const all = [main, { ...main, y: 1440 }, { ...main, y: -1440 }, { ...main, x: 2560 }, { ...main, x: -2560 }];
    const spot = near(asideSpot(home, main, all));
    expect(all.some((d) => overlaps(spot, d))).toBe(false);
  });
});

describe("reviewHash", () => {
  const key = (t: object, bySession = true) => reviewHash({ workspaceId: "ws-1", ...t }, bySession)!.key;

  it("has a window per session and project; without a session one per project", () => {
    expect(key({ sessionId: "s-1" })).toBe(key({ sessionId: "s-1", file: "a.cs" }));
    expect(key({ sessionId: "s-1" })).not.toBe(key({ sessionId: "s-2" }));
    expect(key({ sessionId: "s-1" })).not.toBe(key({}));
    expect(key({})).toBe("ws-1");
    expect(key({ sessionId: "s-1", remote: "task-1" })).not.toBe(key({ sessionId: "s-1" }));
  });

  it("keeps one per project in the Reviewer program, whatever session is named", () => {
    expect(key({ sessionId: "s-1" }, false)).toBe(key({ sessionId: "s-2" }, false));
    expect(reviewHash({ workspaceId: "ws-1", commit: "abc1234", sessionId: "s-1" })!.hash).toBe("#review?workspace=ws-1&commit=abc1234");
  });

  it("has a window per commit and session, which can switch to that session's other commits only", () => {
    const one = key({ commit: "abc1234", sessionId: "s-1" });
    expect(one).not.toBe(key({ commit: "abc1234", sessionId: "s-2" }));
    expect(reviewHash({ workspaceId: "ws-1", commit: "abc1234", sessionId: "s-1" }, true)!.hash).toBe("#review?workspace=ws-1&commit=abc1234&session=s-1");
    expect(canSwitch(one, key({ commit: "abc9999", sessionId: "s-1" }))).toBe(true);
    expect(canSwitch(one, key({ commit: "abc9999" }))).toBe(false);
    expect(canSwitch(one, key({ sessionId: "s-1" }))).toBe(false);
  });

  it("says in the address that an AI asked", () => {
    expect(new URLSearchParams(reviewHash({ workspaceId: "ws-1", background: true }, true)!.hash.slice(8)).get("bg")).toBe("1");
    expect(new URLSearchParams(reviewHash({ workspaceId: "ws-1" }, true)!.hash.slice(8)).get("bg")).toBeNull();
  });
});
