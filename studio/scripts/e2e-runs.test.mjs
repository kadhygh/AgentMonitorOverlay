import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLane, readLane } from "./e2e-lane.mjs";
import { KIND_ENV, recordRun, RUN_ENV, runLine, runsFile, runStart, showRuns, summarizeRuns } from "./e2e-runs.mjs";

// The record of every e2e run (R5-16 step 1): the line of a run, the file and the summary. Only temporary folders: never
// this machine's own record.

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "amo-e2e-runs-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const studio = () => join(dir, "repo", "studio");
const testCase = (outcome, file = "e2e/studio/a.spec.ts") => ({ outcome: () => outcome, location: { file: join(studio(), file), line: 1 } });

describe("the line of a run", () => {
  it("how long it waited for the lock and ran, its kind, files and outcomes", () => {
    const tests = [testCase("expected"), testCase("expected", "e2e/studio/b.spec.ts"), testCase("unexpected", "e2e/studio/b.spec.ts"), testCase("flaky"), testCase("skipped", "e2e/notes/c.spec.ts")];
    expect(runLine({ start: runStart(1_000, 61_000), kind: "lane", tests, status: "failed", studio: studio(), now: 661_000 })).toEqual({
      at: 1_000,
      kind: "lane",
      waitMs: 60_000,
      ms: 600_000,
      status: "failed",
      files: 3,
      tests: 5,
      passed: 2,
      failed: 1,
      flaky: 1,
      skipped: 1,
    });
  });

  it("none when the lock was never taken; an unknown kind is other", () => {
    expect(runLine({ start: runStart(5, 5), kind: "related", broad: "3", tests: [], status: "passed", studio: studio(), now: 9 })).toMatchObject({ broad: 3 });
    expect(runLine({ start: runStart(5, 5), kind: "full", broad: "3", tests: [], status: "passed", studio: studio(), now: 9 })).not.toHaveProperty("broad");
    expect(runLine({ start: undefined, kind: "full", tests: [], status: "failed", studio: studio(), now: 1 })).toBeNull();
    expect(runLine({ start: "not json", kind: "full", tests: [], status: "failed", studio: studio(), now: 1 })).toBeNull();
    expect(runLine({ start: runStart(5, 5), kind: undefined, tests: [], status: "passed", studio: studio(), now: 9 })).toMatchObject({ kind: "other", waitMs: 0, ms: 4 });
  });
});

describe("the record", () => {
  it("is %LOCALAPPDATA%\\amo-dev\\e2e\\runs.jsonl", () => {
    expect(runsFile({ LOCALAPPDATA: "C:\\L" })).toBe(join("C:\\L", "amo-dev", "e2e", "runs.jsonl"));
  });

  it("a run writes its line with the folder and the commit (git not answering: null), and never throws", () => {
    const file = join(dir, "runs.jsonl");
    const env = { [RUN_ENV]: runStart(10, 20), [KIND_ENV]: "related" };
    recordRun({ suite: { allTests: () => [testCase("expected")] }, status: "passed", repo: join(dir, "repo"), env, file, now: 80 });
    expect(readLane(file)).toEqual([{ at: 10, kind: "related", waitMs: 10, ms: 60, status: "passed", files: 1, tests: 1, passed: 1, failed: 0, flaky: 0, skipped: 0, dir: "repo", sha: null, dirty: null }]);
    // Without the start (the lock never taken), nothing.
    recordRun({ suite: { allTests: () => [] }, status: "failed", repo: join(dir, "repo"), env: {}, file, now: 90 });
    expect(readLane(file)).toHaveLength(1);
    const said = [];
    recordRun({ suite: { allTests: () => { throw new Error("broken suite"); } }, status: "failed", repo: dir, env, file, log: (l) => said.push(l) });
    expect(said[0]).toMatch(/运行记录没写成.*broken suite/);
  });
});

describe("the summary", () => {
  const line = (o) => ({ at: 0, dir: "AgentMonitorOverlay-e2e", kind: "related", waitMs: 0, ms: 60_000, failed: 0, ...o });
  const lines = [
    line({ at: 5, dir: "AgentMonitorOverlay-lane", kind: "lane", ms: 600_000 }),
    line({ at: 6, waitMs: 120_000, failed: 2 }),
    line({ at: 7, dir: "AgentMonitorOverlay-squadview", kind: "full", ms: 540_000, waitMs: 30_000 }),
    line({ at: 1, ms: 999_999 }),
  ];

  it("from a time on: in all, by folder and kind, and the waits of a minute or more", () => {
    const s = summarizeRuns(lines, 5);
    expect(s).toMatchObject({ runs: 3, ms: 1_200_000, waitMs: 150_000, waited: 1 });
    expect(s.byDir.map((g) => [g.key, g.runs, g.ms, g.waitMs, g.failedRuns])).toEqual([
      ["AgentMonitorOverlay-lane", 1, 600_000, 0, 0],
      ["AgentMonitorOverlay-squadview", 1, 540_000, 30_000, 0],
      ["AgentMonitorOverlay-e2e", 1, 60_000, 120_000, 1],
    ]);
    expect(s.byKind.map((g) => g.key)).toEqual(["lane", "full", "related"]);
    expect(s.longestWaits.map((l) => l.at)).toEqual([6]);
  });

  it("npm run e2e:timings -- --runs reads the record and says so when there is none", () => {
    const file = join(dir, "runs.jsonl");
    const out = [];
    showRuns(["--runs", "--file", file], (l) => out.push(l), 10);
    expect(out[0]).toMatch(/还没有 e2e 的运行记录/);
    out.length = 0;
    const now = Date.now();
    for (const l of lines) appendLane(file, { ...l, at: now - 1000 });
    showRuns(["--runs", "--since", "24h", "--file", file], (l) => out.push(l), now);
    expect(out[0]).toMatch(/^最近 24h：跑了 4 次 e2e，合计 36\.7 分钟；等别的目录跑完合计 2\.5 分钟，等了 1 分钟以上的 1 次/);
    expect(out.join("\n")).toMatch(/车道/);
    expect(() => showRuns(["--runs", "--since", "week", "--file", file], () => {}, now)).toThrow(/7d 或 24h/);
  });
});
