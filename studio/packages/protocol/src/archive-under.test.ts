import { describe, expect, it } from "vitest";
import { hasUnder, underChosen, type UnderEntry } from "./archive-under.js";

const NOW = Date.parse("2026-12-09T10:00:00.000Z");
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const entry = (id: string, more: Partial<UnderEntry> = {}): UnderEntry => ({ id, parent: null, title: id, kind: "sub", status: "completed", at: daysAgo(5), hold: null, keep: null, ...more });
const chosen = (list: UnderEntry[], days: number | null = 3, picks: Record<string, boolean> = {}) => [...underChosen(list, days, NOW, new Map(Object.entries(picks)))].sort();

describe("underChosen", () => {
  it("takes what is old enough, not held and not kept for the person", () => {
    const list = [entry("old"), entry("edge", { at: daysAgo(3) }), entry("new", { at: daysAgo(2) }), entry("failed", { status: "error" }), entry("busy", { hold: "running" }), entry("fork", { kind: "fork", keep: "fork" })];
    expect(chosen(list)).toEqual(["edge", "failed", "old"]);
    expect(chosen(list, null)).toEqual(["edge", "failed", "new", "old"]);
    expect(chosen(list, 14)).toEqual([]);
  });

  it("goes by the person's ticks, never against a hold or the days", () => {
    const list = [entry("a"), entry("fork", { kind: "fork", keep: "fork" }), entry("busy", { hold: "waiting" }), entry("new", { at: daysAgo(1) })];
    expect(chosen(list, 3, { a: false, fork: true, busy: true, new: true })).toEqual(["fork"]);
  });

  it("keeps all above one that stays", () => {
    const list = [entry("a"), entry("b", { parent: "a" }), entry("c", { parent: "b" }), entry("d", { parent: "a" })];
    expect(chosen(list)).toEqual(["a", "b", "c", "d"]);
    expect(chosen(list, 3, { c: false })).toEqual(["d"]);
  });
});

it("hasUnder: a branch, a subagent or a started session not archived", () => {
  expect(hasUnder("a", [{ parentId: "a", archivedAt: null }])).toBe(true);
  expect(hasUnder("a", [{ parentId: null, startedBy: "a", archivedAt: null }])).toBe(true);
  expect(hasUnder("a", [{ parentId: "a", archivedAt: "x" }, { parentId: "b", startedBy: "a", archivedAt: null }])).toBe(false);
});
