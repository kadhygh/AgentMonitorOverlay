import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelOption, RemoteChoices } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";
import { CLAUDE_BUILTIN_MODELS } from "../../runtime/choices.js";
import { ModelLists } from "./model-lists.js";

// R6-41 (2026-12-22): B's kept lists of A's models — answered at once, asked again behind.

const m = (id: string): ModelOption => ({ id, label: id, efforts: [] });
const list = (...ids: string[]): RemoteChoices => ({ models: ids.map(m), source: "cli" });
const ids = (c: RemoteChoices) => c.models.map((x) => x.id);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("ModelLists", () => {
  it("an A that answers its old list first (an older Studio, which never says it changed): the later asks find the new one", async () => {
    const changed = vi.fn();
    const lists = new ModelLists(changed);
    let answer = list("opus-5.5");
    const ask = vi.fn(async () => answer);
    expect(ids(await lists.get("p", ask))).toEqual(["opus-5.5"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ask).toHaveBeenCalledTimes(3);
    expect(changed).not.toHaveBeenCalled();

    // Days later the picker opens again: the old list at once; A's CLI needs three seconds for the new one.
    await vi.advanceTimersByTimeAsync(48 * 3600_000);
    expect(ids(await lists.get("p", ask))).toEqual(["opus-5.5"]);
    await vi.advanceTimersByTimeAsync(3_000);
    answer = list("opus-5.6");
    expect(changed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_500);
    expect(changed).toHaveBeenCalledTimes(1);
    // The windows ask again: the new one, and nothing more to A than the round under way.
    expect(ids(await lists.get("p", ask))).toEqual(["opus-5.6"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ask).toHaveBeenCalledTimes(6);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("many pickers at once ask A once; offline keeps the list, a refusal drops it", async () => {
    const changed = vi.fn();
    const lists = new ModelLists(changed);
    let fail: Error | null = null;
    const ask = vi.fn(async () => {
      if (fail) throw fail;
      return list("a");
    });
    await Promise.all([lists.get("p", ask), lists.get("p", ask), lists.get("p", ask)]);
    expect(ask).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    fail = new HostError("runtime_error", "A 离线");
    expect(ids(await lists.get("p", ask))).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(changed).not.toHaveBeenCalled();
    fail = new HostError("bad_request", "不在允许的模型里");
    expect(ids(await lists.get("p", ask))).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(10);
    expect(changed).toHaveBeenCalledTimes(1);
    await expect(lists.get("p", ask)).rejects.toThrow("不在允许的模型里");
  });

  it("Claude Code's aliases from an A that could not ask it do not replace the real list, also after clear()", async () => {
    const changed = vi.fn();
    const lists = new ModelLists(changed);
    let answer = list("default", "opus-5.6");
    const ask = async () => answer;
    await lists.get("p", ask);
    answer = { models: CLAUDE_BUILTIN_MODELS, source: "builtin" };
    await vi.advanceTimersByTimeAsync(60_000);
    expect(changed).not.toHaveBeenCalled();
    lists.clear();
    expect(await lists.get("p", ask)).toMatchObject({ source: "cli", models: [{ id: "default" }, { id: "opus-5.6" }] });
    // None known: they are all there is.
    expect((await lists.get("other", ask)).source).toBe("builtin");
  });

  it("an answer still on its way when the lists are cleared is not kept", async () => {
    const lists = new ModelLists(vi.fn());
    let answer!: (l: RemoteChoices) => void;
    const slow = lists.get("p", () => new Promise((r) => (answer = r)));
    lists.clear();
    answer({ ...list("a"), locked: "关着" });
    await slow;
    expect(await lists.get("p", async () => list("a"))).toEqual(list("a"));
  });
});
