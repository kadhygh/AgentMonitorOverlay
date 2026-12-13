import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flakyFile, flakyRows, gitState, KEEP, recordFlaky, showFlaky, summarizeFlaky } from "./e2e-flaky.mjs";
import { appendLane, readLane } from "./e2e-lane.mjs";

// The record of failed and retried e2e tests (R4-33): what a run's tests give, the file, and the list by test. Only
// temporary folders: never this machine's own record.

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "amo-e2e-flaky-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A Playwright TestCase as far as the record reads it. */
function testCase(outcome, statuses, { title = "opens", describe = "a window", file = "e2e/studio/a.spec.ts", line = 7, project = "studio", errors = [], expectedStatus = "passed", studio = join(dir, "repo", "studio") } = {}) {
  return {
    outcome: () => outcome,
    expectedStatus,
    results: statuses.map((status, i) => ({ status, errors: errors[i] ? [typeof errors[i] === "string" ? { message: errors[i] } : errors[i]] : [] })),
    location: { file: join(studio, file), line },
    parent: { project: () => ({ name: project }) },
    titlePath: () => ["", project, file, describe, title],
  };
}
const suiteOf = (...tests) => ({ allTests: () => tests });

describe("what a run gives to record", () => {
  const studio = () => join(dir, "repo", "studio");

  it("the failed and those that passed only on a retry, with the first failure's first line", () => {
    const rows = flakyRows([
      testCase("expected", ["passed"]),
      testCase("skipped", ["skipped"], { expectedStatus: "skipped" }),
      testCase("flaky", ["failed", "passed"], { errors: ["\x1b[31mError: not visible\x1b[39m\n\n  at a.spec.ts:9"] }),
      testCase("unexpected", ["timedOut", "failed"], { title: "closes", line: 30, errors: [`Test timeout of 60000ms exceeded.${"x".repeat(500)}`, "second try"] }),
    ], studio());
    expect(rows).toEqual([
      { project: "studio", file: "e2e/studio/a.spec.ts", line: 7, title: "a window › opens", outcome: "flaky", attempts: 2, error: "Error: not visible", message: "Error: not visible\n  at a.spec.ts:9" },
      { project: "studio", file: "e2e/studio/a.spec.ts", line: 30, title: "a window › closes", outcome: "unexpected", attempts: 2, error: expect.stringMatching(/^Test timeout of 60000ms exceeded\.x+$/), message: expect.stringMatching(/^Test timeout of 60000ms exceeded\.x+…$/) },
    ]);
    expect(rows[1].error).toHaveLength(200);
    expect(rows[1].message).toHaveLength(400);
  });

  it("where the assertion failed and the error's first lines, not its call log (R6-7)", () => {
    const message = [
      "\x1b[31mError: expect(locator).toBeInViewport() failed\x1b[39m",
      "",
      "Locator:  getByTestId('thread').getByTestId('lead-told')",
      "Expected: in viewport",
      "Received: viewport ratio 0",
      "Timeout:  5000ms",
      "",
      "Call log:",
      "  - Expect \"toBeInViewport\" with timeout 5000ms",
    ].join("\n");
    const [row] = flakyRows([testCase("flaky", ["failed", "passed"], { line: 291, errors: [{ message, location: { file: join(studio(), "e2e", "studio", "a.spec.ts"), line: 322, column: 3 } }] })], studio());
    expect(row).toMatchObject({ line: 291, where: "e2e/studio/a.spec.ts:322", error: "Error: expect(locator).toBeInViewport() failed" });
    expect(row.message).toBe("Error: expect(locator).toBeInViewport() failed\nLocator:  getByTestId('thread').getByTestId('lead-told')\nExpected: in viewport\nReceived: viewport ratio 0");
    // A failure Playwright gives no place for (a test's timeout): no where.
    const [timeout] = flakyRows([testCase("unexpected", ["timedOut"], { errors: [{ message: "Test timeout of 90000ms exceeded." }] })], studio());
    expect(timeout).not.toHaveProperty("where");
    expect(timeout.message).toBe("Test timeout of 90000ms exceeded.");
  });

  it("not the ones a run was cut off in", () => {
    expect(flakyRows([testCase("unexpected", ["failed", "interrupted"]), testCase("skipped", ["interrupted"])], studio())).toEqual([]);
  });
});

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function makeRepo() {
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "studio", "screenshots"), { recursive: true });
  git(repo, "init", "-q");
  writeFileSync(join(repo, "studio", "code.txt"), "1\n");
  writeFileSync(join(repo, "studio", "screenshots", "a.png"), "1");
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first");
  return repo;
}

describe("the commit and whether it was changed", () => {
  it("screenshots a run wrote over and untracked files are not changes; the code is, and a staged screenshot", () => {
    const repo = makeRepo();
    const sha = git(repo, "rev-parse", "HEAD").trim();
    writeFileSync(join(repo, "studio", "screenshots", "a.png"), "2");
    writeFileSync(join(repo, "studio", "new.txt"), "x");
    expect(gitState(repo)).toEqual({ sha, dirty: false });
    git(repo, "add", "studio/screenshots/a.png");
    expect(gitState(repo)).toEqual({ sha, dirty: true });
    git(repo, "reset", "-q");
    writeFileSync(join(repo, "studio", "code.txt"), "2\n");
    expect(gitState(repo)).toEqual({ sha, dirty: true });
  }, 30_000);

  it("unknown where git does not answer", () => {
    expect(gitState(join(dir, "nowhere"))).toEqual({ sha: null, dirty: null });
  });
});

describe("the record", () => {
  it("is %LOCALAPPDATA%\\amo-dev\\e2e\\flaky.jsonl", () => {
    expect(flakyFile({ LOCALAPPDATA: "C:/L" })).toBe(join("C:/L", "amo-dev", "e2e", "flaky.jsonl"));
  });

  it("adds one line for each, with the commit and the folder", () => {
    const repo = makeRepo();
    const file = join(dir, "deep", "flaky.jsonl");
    recordFlaky(suiteOf(testCase("flaky", ["failed", "passed"]), testCase("unexpected", ["failed"], { title: "closes" })), { file, repo, now: 5 });
    recordFlaky(suiteOf(testCase("flaky", ["failed", "passed"])), { file, repo, now: 6 });
    const lines = readLane(file);
    expect(lines.map((l) => [l.at, l.title, l.outcome])).toEqual([[5, "a window › opens", "flaky"], [5, "a window › closes", "unexpected"], [6, "a window › opens", "flaky"]]);
    expect(lines[0]).toEqual({ at: 5, sha: git(repo, "rev-parse", "HEAD").trim(), dirty: false, dir: "repo", project: "studio", file: "e2e/studio/a.spec.ts", line: 7, title: "a window › opens", outcome: "flaky", attempts: 2, error: "" });
  }, 30_000);

  it("writes nothing for a run with nothing to say", () => {
    const file = join(dir, "flaky.jsonl");
    recordFlaky(suiteOf(testCase("expected", ["passed"])), { file, repo: dir });
    recordFlaky(null, { file, repo: dir });
    expect(existsSync(file)).toBe(false);
  });

  it(`keeps the last ${KEEP}`, () => {
    const repo = join(dir, "repo");
    const file = join(dir, "flaky.jsonl");
    appendLane(file, Array.from({ length: KEEP }, (_, i) => ({ at: i })), KEEP);
    recordFlaky(suiteOf(testCase("flaky", ["failed", "passed"]), testCase("flaky", ["failed", "passed"])), { file, repo, now: 9999 });
    const lines = readLane(file);
    expect(lines).toHaveLength(KEEP);
    expect(lines[0].at).toBe(2);
    expect(lines.at(-1).at).toBe(9999);
  }, 30_000);

  it("says one line and does not throw when it cannot be written", () => {
    const said = [];
    writeFileSync(join(dir, "taken"), "a file where the folder should be");
    recordFlaky(suiteOf(testCase("flaky", ["failed", "passed"])), { file: join(dir, "taken", "flaky.jsonl"), repo: join(dir, "repo"), log: (l) => said.push(l) });
    recordFlaky({ allTests: () => { throw new Error("no tests\nhere"); } }, { file: join(dir, "flaky.jsonl"), repo: dir, log: (l) => said.push(l) });
    expect(said).toHaveLength(2);
    for (const l of said) expect(l).toMatch(/^e2e 的偶发记录没写成/);
    expect(said[1]).not.toContain("\n");
  });
});

const entry = (title, outcome, dirty, at, from = "main", line = 1) => ({ at, sha: "s", dirty, dir: from, project: "studio", file: "e2e/studio/a.spec.ts", line, title, outcome, attempts: 2, error: "" });

describe("by test", () => {
  const lines = [
    entry("old", "flaky", false, 1),
    // Seen most, but nearly only on changed folders.
    entry("changed", "unexpected", true, 100),
    entry("changed", "unexpected", true, 101),
    entry("changed", "unexpected", true, 102),
    entry("changed", "flaky", false, 103),
    // The same test under two line numbers.
    entry("flaky one", "flaky", false, 104, "lane", 10),
    entry("flaky one", "unexpected", false, 105, "main", 12),
    entry("unknown", "flaky", null, 106),
  ];

  it("most often seen on a clean commit first; a test is its file and title", () => {
    const tests = summarizeFlaky(lines, 50);
    expect(tests.map((t) => t.title)).toEqual(["flaky one", "changed", "unknown"]);
    expect(tests[0]).toEqual({ file: "e2e/studio/a.spec.ts", title: "flaky one", failed: 1, flaky: 1, clean: 2, dirty: 0, last: 105, dirs: ["lane", "main"], places: [], message: "" });
    expect(tests[1]).toMatchObject({ failed: 3, flaky: 1, clean: 1, dirty: 3 });
    expect(summarizeFlaky(lines).map((t) => t.title)).toContain("old");
  });

  it("lists them, for the last 14 days unless told otherwise", () => {
    const file = join(dir, "flaky.jsonl");
    const said = [];
    const log = (l) => said.push(l);
    showFlaky(["--flaky", "--file", file], log);
    expect(said.pop()).toMatch("还没有挂过或重试才过的记录");

    const day = 24 * 3_600_000;
    const now = 100 * day;
    appendLane(file, [entry("fifteen days old", "flaky", false, now - 15 * day), entry("recent", "unexpected", true, now - day), entry("unknown", "flaky", null, now - day)], KEEP);
    showFlaky(["--flaky", "--file", file], log, now);
    expect(said[0]).toMatch("最近 14d：2 条用例");
    const text = said.join("\n");
    expect(text).toContain("挂 1 次，重试才过 0 次（其中有未提交改动时 1 次）");
    expect(text).toContain("不知道有没有改动 1 次");
    expect(text).toContain("e2e/studio/a.spec.ts  recent");
    expect(text).not.toContain("fifteen days old");

    said.length = 0;
    showFlaky(["--flaky", "--file", file, "--since", "30d"], log, now);
    expect(said.join("\n")).toContain("fifteen days old");
    said.length = 0;
    showFlaky(["--flaky", "--file", file, "--since", "1h"], log, now);
    expect(said).toEqual([expect.stringMatching("最近 1h 没有")]);
    expect(() => showFlaky(["--flaky", "--since", "two weeks"], log)).toThrow("--since");
  });

  it("where each failed, most often first, and the last error's first lines; lines from before have neither (R6-7)", () => {
    const at = (where, n, message) => ({ ...entry("viewport", "flaky", false, n), ...(where ? { where } : {}), ...(message ? { message } : {}) });
    const lines = [at(null, 100), at("e2e/studio/a.spec.ts:367", 101, "old one"), at("e2e/studio/a.spec.ts:322", 102, "Error: expect(locator).toBeInViewport() failed\nReceived: viewport ratio 0"), at("e2e/studio/a.spec.ts:322", 103)];
    const [t] = summarizeFlaky(lines);
    expect(t.places).toEqual([{ where: "e2e/studio/a.spec.ts:322", times: 2 }, { where: "e2e/studio/a.spec.ts:367", times: 1 }]);
    expect(t.message).toBe("Error: expect(locator).toBeInViewport() failed\nReceived: viewport ratio 0");

    const file = join(dir, "flaky.jsonl");
    appendLane(file, lines, KEEP);
    const said = [];
    showFlaky(["--flaky", "--file", file], (l) => said.push(l), 200);
    const text = said.join("\n");
    expect(text).toContain("      挂在：e2e/studio/a.spec.ts:322 ×2、e2e/studio/a.spec.ts:367（更早的记录没有行号）");
    expect(text).toContain("        Error: expect(locator).toBeInViewport() failed\n        Received: viewport ratio 0");
    // Only lines from before: as before, no 挂在.
    said.length = 0;
    const old = join(dir, "old.jsonl");
    appendLane(old, [entry("viewport", "flaky", false, 100)], KEEP);
    showFlaky(["--flaky", "--file", old], (l) => said.push(l), 200);
    expect(said.join("\n")).not.toContain("挂在");
    expect(said).toHaveLength(3);
  });
});
