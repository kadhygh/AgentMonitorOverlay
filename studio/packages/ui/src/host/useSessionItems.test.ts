import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostEvent, SessionItem } from "@amo-studio/protocol";
import { TEXT_BATCH_MS, textBatch } from "./textBatch.js";
import { applyItemEvent, applyText, itemFeed } from "./useSessionItems.js";

// R4-5: streaming text is joined for 50 ms, and nothing overtakes it.

const agent = (id: string, seq: number, markdown = "", streaming = true): SessionItem => ({ id, sessionId: "s", seq, createdAt: "2026-12-08T00:00:00.000Z", type: "agent", markdown, streaming });
const delta = (itemId: string, append: string, sessionId = "s"): Extract<HostEvent, { type: "item.delta" }> => ({ type: "item.delta", seq: 0, sessionId, itemId, append });

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }));
afterEach(() => void vi.useRealTimers());

describe("textBatch", () => {
  it("gives the first piece at once, then what came in 50 ms together, by item", () => {
    const given: Array<Record<string, string>> = [];
    const b = textBatch((t) => given.push(Object.fromEntries(t)));
    b.add(delta("a", "一"));
    expect(given).toEqual([{ a: "一" }]);
    b.add(delta("a", "二"));
    b.add(delta("b", "x"));
    b.add(delta("a", "三"));
    vi.advanceTimersByTime(TEXT_BATCH_MS - 1);
    expect(given).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(given[1]).toEqual({ a: "二三", b: "x" });
    // Nothing more waits; after a pause the next goes on at once again.
    vi.advanceTimersByTime(1000);
    expect(given).toHaveLength(2);
    b.add(delta("a", "四"));
    expect(given[2]).toEqual({ a: "四" });
  });

  it("goes on by the clock while text comes, when the timers of a hidden window do not fire", () => {
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const given: string[] = [];
    const b = textBatch((t) => given.push([...t.values()].join()));
    for (const c of "abcdefgh") {
      b.add(delta("a", c));
      now += 20;
    }
    expect(given).toEqual(["a", "bcd", "efg"]);
    b.flush();
    expect(given.join("")).toBe("abcdefgh");
  });
});

describe("itemFeed", () => {
  const feed = (items: readonly SessionItem[]) => {
    const seen: Array<readonly SessionItem[]> = [items];
    const f = itemFeed("s", (change) => seen.push(change(seen.at(-1)!)));
    return { f, seen, now: () => seen.at(-1)! };
  };
  const text = (items: readonly SessionItem[]) => items.map((i) => (i.type === "agent" ? i.markdown : i.type));

  it("puts waiting text in before a tool call, an approval, the reply's end or anything else not text", () => {
    const { f, seen, now } = feed([agent("a", 1)]);
    f.take(delta("a", "先"));
    f.take(delta("a", "说"));
    f.take(delta("a", "完"));
    expect(text(now())).toEqual(["先"]);
    const approval: SessionItem = { id: "p", sessionId: "s", seq: 2, createdAt: "", type: "approval", approvalId: "p", kind: "command", summary: "x", state: "pending" };
    f.take({ type: "item.appended", seq: 1, item: approval });
    // The text first, in a state of its own, then the approval.
    expect(text(seen.at(-2)!)).toEqual(["先说完"]);
    expect(text(now())).toEqual(["先说完", "approval"]);

    f.take(delta("a", "。"));
    f.take(delta("a", "尾"));
    f.take({ type: "item.updated", seq: 2, item: agent("a", 1, "先说完。尾巴", false) });
    expect(text(now())).toEqual(["先说完。尾巴", "approval"]);
    // Nothing held back comes after the end.
    vi.advanceTimersByTime(1000);
    expect(text(now())).toEqual(["先说完。尾巴", "approval"]);
    f.take(delta("a", "x"));
    expect(text(now())[0]).toBe("先说完。尾巴");
  });

  it("a session's change (its turn's end, a stop) lets the text out too; another session's rows do not touch it", () => {
    const { f, seen, now } = feed([agent("a", 1)]);
    f.take(delta("a", "一"));
    f.take(delta("a", "二"));
    const n = seen.length;
    f.take(delta("z", "别的", "other"));
    f.take({ type: "item.appended", seq: 1, item: { ...agent("z", 1), sessionId: "other" } });
    expect(seen).toHaveLength(n);
    f.take({ type: "session.upserted", seq: 2, session: { id: "s" } } as HostEvent);
    expect(text(now())).toEqual(["一二"]);
  });

  it("after stop nothing comes any more", () => {
    const { f, seen } = feed([agent("a", 1)]);
    f.take(delta("a", "一"));
    f.take(delta("a", "二"));
    const n = seen.length;
    f.stop();
    vi.advanceTimersByTime(1000);
    expect(seen).toHaveLength(n);
  });

  it("the same text as piece by piece, whatever comes between", () => {
    const events: HostEvent[] = [];
    let items: readonly SessionItem[] = [agent("a", 1)];
    for (let i = 0; i < 200; i++) {
      events.push(delta(i % 7 === 0 ? "t" : "a", `${i} `));
      if (i === 60) events.push({ type: "item.appended", seq: i, item: { id: "t", sessionId: "s", seq: 2, createdAt: "", type: "tool", name: "shell", kind: "command", summary: "x", status: "running" } });
      if (i === 150) events.push({ type: "item.updated", seq: i, item: { id: "t", sessionId: "s", seq: 2, createdAt: "", type: "tool", name: "shell", kind: "command", summary: "x", status: "completed", detail: "all of it" } });
    }
    const { f, now } = feed(items);
    for (const e of events) {
      items = applyItemEvent(items, e, "s");
      f.take(e);
      vi.advanceTimersByTime(9);
    }
    vi.advanceTimersByTime(TEXT_BATCH_MS);
    expect(now()).toEqual(items);
  });

  it("leaves the rows that got no text as they are", () => {
    const items = [agent("a", 1, "done", false), agent("b", 2, "x")];
    const next = applyText(items, new Map([["b", "y"]]));
    expect(next[0]).toBe(items[0]);
    expect(next[1]).toMatchObject({ markdown: "xy" });
    // Text for a row not here (dropped, as before) changes nothing.
    expect(applyText(items, new Map([["z", "y"]]))).toBe(items);
  });
});
