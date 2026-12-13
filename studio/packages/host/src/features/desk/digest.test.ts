import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { digestText, type SquadView } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { Store } from "../../store/store.js";
import { recapOf } from "./lead-words.js";
import { digestLine, digestOf } from "./digest.js";

// 进度摘要 (R5-27, 2026-12-13, plans/squad-plan.md): counted from the reports by code — who handed over, who is stuck at its
// last word, the line it makes. The flow through a person's message is in squads.test.ts.

let root: string;
let store: Store;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-digest-"));
  store = new Store(":memory:");
});
afterEach(() => {
  store.close();
  removeTempDir(root);
});

const squad = { id: "sq-1", lead: { sessionId: "s-lead" }, sessions: [] } as unknown as SquadView;
const member = (id: string, item: string) => ({ id, title: id, role: "队员", item });

describe("进度摘要", () => {
  it("counts who handed over and who is stuck at its last word since then", () => {
    const reports = join(root, "reports");
    mkdirSync(reports);
    const lines = [
      { type: "handoff", at: "2026-12-13T01:00:00.000Z", session: member("s-old", "R0 · 早的"), text: "之前的" },
      { type: "handoff", at: "2026-12-13T02:01:00.000Z", session: member("s-1", "R1 · 列表"), text: "列表修好了\n细节" },
      // Stuck at its handoff; the turn that ends right after is the same one.
      { type: "stuck", at: "2026-12-13T02:02:00.000Z", session: member("s-2", "R2 · 按钮"), text: "图找不到" },
      { type: "turn", at: "2026-12-13T02:02:30.000Z", session: member("s-2", "R2 · 按钮"), turn: 3, state: "done" },
      // A failed turn, then a turn after it: going again.
      { type: "turn", at: "2026-12-13T02:03:00.000Z", session: member("s-3", "R3"), turn: 5, state: "failed", error: "网络断了" },
      { type: "turn", at: "2026-12-13T02:04:00.000Z", session: member("s-3", "R3"), turn: 6, state: "done" },
      // Stuck, then handed over.
      { type: "stuck", at: "2026-12-13T02:05:00.000Z", session: member("s-4", "R4"), text: "等人" },
      { type: "handoff", at: "2026-12-13T02:06:00.000Z", session: member("s-4", "R4"), text: "做完了" },
      { type: "turn", at: "2026-12-13T02:07:00.000Z", session: member("s-5", "R5"), turn: 2, state: "limit" },
      // The 领队's own lines are not counted.
      { type: "handoff", at: "2026-12-13T02:08:00.000Z", session: { id: "s-lead", role: "领队" }, text: "x" },
    ];
    writeFileSync(join(reports, "2026-12-13.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n{\"type\":\"handoff\",\"at\"");
    const recap = recapOf(store, squad, reports, "2026-12-13T02:00:00.000Z");
    expect(recap.done.map((l) => [l.sessionId, l.text])).toEqual([
      ["s-1", "列表修好了"],
      ["s-4", "做完了"],
    ]);
    expect(recap.stuck!.map((l) => [l.name, l.text])).toEqual([
      ["R2 · 按钮", "图找不到"],
      ["R5", "碰到额度上限"],
    ]);
    const d = digestOf(recap, 1, "2026-12-13T02:00:00.000Z");
    expect(digestText(d)).toBe("交接 2 件（R1 · 列表、R4），2 个队员卡住（R2 · 按钮、R5）；现在 1 个问题在等人回答");
    expect(digestLine(d, "D:/desk/_amo/reports/sq-1")).toMatch(/^小队进度（你上次看过之后，12-13 \d\d:00 起；Studio 按回报算的，不经过模型）：交接 2 件.*D:\/desk\/_amo\/reports\/sq-1/);
  });

  it("says nothing when nothing happened, and takes the plan engine's parts when it has them", () => {
    const empty = { done: [], asked: [], stuck: [] };
    expect(digestText(digestOf(empty, 0, "2026-12-13T00:00:00.000Z"))).toBeNull();
    expect(digestLine(digestOf(empty, 0, "2026-12-13T00:00:00.000Z"), "x")).toBeNull();
    const many = Array.from({ length: 5 }, (_, i) => ({ sessionId: `s-${i}`, name: `R${i}`, at: "", text: "" }));
    expect(digestText(digestOf({ ...empty, asked: many }, 0, ""))).toBe("5 个队员来问过你（R2、R3、R4 等）");
    expect(digestText(digestOf(empty, 0, "", { steps: { done: 3, stuck: 1 }, toAccept: 1 }))).toBe("做完 3 步，1 个事项待验收，1 步卡住");
  });
});
