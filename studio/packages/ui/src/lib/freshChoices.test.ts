import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostEvent, ModelOption, ProfileChoices } from "@amo-studio/protocol";

// R6-41 (2026-12-22, the user: 被控机已经有新模型更新了，但是控制机依然没有新模型): a window asked each profile's list once for as
// long as it lived.

const m = (id: string, label = id): ModelOption => ({ id, label, efforts: ["low", "high"] });
const list = (models: ModelOption[], source: ProfileChoices["source"] = "cli"): ProfileChoices => ({ profileId: "p", models, permissions: [], defaultPermission: "", source });
const link = { url: "http://127.0.0.1:1", token: "t" } as never;

let answer: ProfileChoices;
let asked = 0;
let changed = 0;
const stored = new Map<string, string>();

async function lib() {
  vi.resetModules();
  vi.doMock("../host/client.js", () => ({
    HostApiError: class extends Error {},
    call: async () => (asked++, answer),
  }));
  const c = await import("./choices.js");
  const { emitHostEvent } = await import("../host/events.js");
  return { ...c, emitHostEvent };
}

beforeEach(() => {
  vi.useFakeTimers();
  asked = 0;
  changed = 0;
  stored.clear();
  const w = new EventTarget();
  w.addEventListener("amo:choices-changed", () => changed++);
  vi.stubGlobal("window", w);
  vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) });
  answer = list([m("default"), m("opus-5.5", "Opus 5.5")]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock("../host/client.js");
});

describe("loadChoices", () => {
  it("asks once for everything one picker opens, again when one opens later, and tells the others only of a change", async () => {
    const c = await lib();
    await Promise.all([c.loadChoices(link, "p"), c.loadChoices(link, "p"), c.loadChoices(link, "p")]);
    expect(asked).toBe(1);
    vi.advanceTimersByTime(3 * 24 * 3600_000);
    // A header naming the model never asks.
    await c.loadChoices(link, "p", true);
    expect(asked).toBe(1);
    await c.loadChoices(link, "p");
    expect(asked).toBe(2);
    expect(changed).toBe(0);
    vi.advanceTimersByTime(60_000);
    answer = list([m("default"), m("opus-5.6", "Opus 5.6")]);
    expect((await c.loadChoices(link, "p")).models[1]!.id).toBe("opus-5.6");
    expect(changed).toBe(1);
    expect(c.storedChoices("p")!.models[1]!.id).toBe("opus-5.6");
  });

  it("asks again at once when the Host says the lists changed", async () => {
    const c = await lib();
    await c.loadChoices(link, "p");
    c.emitHostEvent({ type: "profiles.updated", profiles: [], seq: 1 } as unknown as HostEvent);
    expect(changed).toBe(1);
    await c.loadChoices(link, "p", true);
    expect(asked).toBe(2);
  });

  it("keeps the real list over Claude Code's aliases; a CLI with nothing to pick is not asked by every picker", async () => {
    const c = await lib();
    await c.loadChoices(link, "p");
    vi.advanceTimersByTime(60_000);
    answer = list([m("default"), m("opus"), m("sonnet")], "builtin");
    expect((await c.loadChoices(link, "p")).models.map((x) => x.id)).toEqual(["default", "opus-5.5"]);
    expect(c.storedChoices("p")!.source).toBe("cli");
    answer = list([], "builtin");
    vi.advanceTimersByTime(60_000);
    await c.loadChoices(link, "p");
    expect(asked).toBe(3);
    vi.advanceTimersByTime(60_000);
    await c.loadChoices(link, "p");
    expect(asked).toBe(3);
  });

  it("a picked model that left the list keeps its name and efforts, never shown as the default", async () => {
    const c = await lib();
    await c.loadChoices(link, "p");
    vi.advanceTimersByTime(60_000);
    answer = list([m("default"), m("opus-5.6", "Opus 5.6")]);
    const now = await c.loadChoices(link, "p");
    expect(c.goneModel(now, { model: "opus-5.6" })).toBeNull();
    expect(c.goneModel(now, {})).toBeNull();
    expect(c.activeModel(now, { model: "opus-5.5" })).toMatchObject({ label: "Opus 5.5", efforts: ["low", "high"] });
    expect(c.sessionModelName(now, { model: "opus-5.5" })).toBe("Opus 5.5");
    // One this window never saw: by its id.
    expect(c.sessionModelName(now, { model: "opus-4" })).toBe("opus-4");
    expect(c.activeModel(now, {})!.id).toBe("default");
  });
});
