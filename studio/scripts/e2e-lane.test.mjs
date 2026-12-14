import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accept, appendLane, cleanupPlan, commitsBetween, dirProblem, docsOnly, formatRuns, ifDue, laneFile, laneLine, laneVerdict, lastPassed, lastStep, lockedOut, lookAtDir, main, notDue, QUIET_MIN, readLane, releaseRequestedAt, restoreShots, shipsNothing, sinceMs, summarize, untrackedShots, verdictOf, verdictText } from "./e2e-lane.mjs";
import { lockArgs, takeE2eLock } from "./e2e-lock.mjs";

// The e2e lane (R4-33, plans/e2e-lane.md): whether to run, the line a report gives, the record, and what keeps it from
// moving a folder that is somebody's. Checking master out and running Playwright is not run here.

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "amo-e2e-lane-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("whether to run", () => {
  const due = { tip: "b", lastRan: "a", now: 100 * 60_000, retryAfter: 30 * 60_000, quietFor: 31 * 60_000, quietNeeded: 30 * 60_000, e2eBusy: false, laneBusy: false };

  it("runs a tip not run yet, once master is quiet and nothing runs e2e", () => {
    expect(notDue(due)).toBeNull();
    expect(notDue({ ...due, lastRan: undefined })).toBeNull();
    expect(notDue({ ...due, quietFor: due.quietNeeded })).toBeNull();
  });

  it("does not otherwise", () => {
    expect(notDue({ ...due, laneBusy: true })).toMatch("上一次还在跑");
    expect(notDue({ ...due, lastRan: "b" })).toMatch("跑过了");
    expect(notDue({ ...due, quietFor: 29 * 60_000 })).toMatch("还没安静够");
    expect(notDue({ ...due, e2eBusy: true })).toMatch("别的目录在跑 e2e");
  });

  it("holds a commit whose run did not finish for a while, and that commit only", () => {
    const stopped = { sha: "b", at: due.now - 29 * 60_000 };
    expect(notDue({ ...due, stopped })).toMatch("还没到再试的时间");
    expect(notDue({ ...due, stopped: { ...stopped, at: due.now - 30 * 60_000 } })).toBeNull();
    expect(notDue({ ...due, stopped, tip: "c" })).toBeNull();
  });

  it("does not wait for quiet once 发布打包 was clicked, and for everything else still (R6-13)", () => {
    const loud = { ...due, quietFor: 0, requested: true };
    expect(notDue(loud)).toBeNull();
    expect(notDue({ ...loud, requested: false })).toMatch("还没安静够");
    expect(notDue({ ...loud, laneBusy: true })).toMatch("上一次还在跑");
    expect(notDue({ ...loud, lastRan: "b" })).toMatch("跑过了");
    expect(notDue({ ...loud, e2eBusy: true })).toMatch("别的目录在跑 e2e");
    expect(notDue({ ...loud, stopped: { sha: "b", at: due.now - 60_000 } })).toMatch("还没到再试的时间");
  });
});

describe("发布打包 as the lane reads it (R6-13)", () => {
  const account = async () => ({ server: "http://team.example", key: "k-1" });
  const answer = (body, status = 200) => async (url, init) => {
    answer.asked = { url, auth: init.headers.authorization };
    return new Response(JSON.stringify(body), { status });
  };

  it("is when 问题页's request was made, asked as release.mjs asks", async () => {
    const f = answer({ issues: [], release: { requestedAt: 1_765_700_000_000 } });
    expect(await releaseRequestedAt({ account, fetch: f })).toBe(1_765_700_000_000);
    expect(answer.asked).toEqual({ url: "http://team.example/api/issues?after=1000000000000", auth: "Bearer k-1" });
  });

  it("is null without a request", async () => {
    expect(await releaseRequestedAt({ account, fetch: answer({ issues: [], release: { requestedAt: null } }) })).toBeNull();
    expect(await releaseRequestedAt({ account, fetch: answer({ issues: [] }) })).toBeNull();
  });

  it("is null when it cannot be read, and never throws", async () => {
    expect(await releaseRequestedAt({ account: async () => null, fetch: answer({ release: { requestedAt: 5 } }) })).toBeNull();
    expect(await releaseRequestedAt({ account: async () => { throw new Error("加密的文件读不了"); }, fetch: answer({}) })).toBeNull();
    expect(await releaseRequestedAt({ account, fetch: async () => { throw new TypeError("fetch failed"); } })).toBeNull();
    expect(await releaseRequestedAt({ account, fetch: answer({ error: "no" }, 401) })).toBeNull();
    expect(await releaseRequestedAt({ account, fetch: async () => new Response("<html>", { status: 200 }) })).toBeNull();
  });
});

describe("what tidying after a run touches", () => {
  const status = [" M studio/screenshots/a.png", " D studio/screenshots/relay/b.png", " M studio/package.json", " M studio/screenshots-notes.md", "M  studio/screenshots/staged.png"];
  const untracked = ["studio/screenshots/was.png", "studio/screenshots/new.png", "studio/new.txt"];

  it("only studio/screenshots: tracked ones changed in the folder, and untracked ones that are new", () => {
    expect(cleanupPlan({ status, untracked, before: ["studio/screenshots/was.png"] })).toEqual({
      restore: ["studio/screenshots/a.png", "studio/screenshots/relay/b.png"],
      remove: ["studio/screenshots/new.png"],
      other: ["studio/package.json", "studio/screenshots-notes.md", "studio/screenshots/staged.png"],
    });
  });

  it("deletes nothing without the list from before the run", () => {
    expect(cleanupPlan({ status: [], untracked, before: undefined }).remove).toEqual([]);
  });
});

describe("a folder it may move", () => {
  const ok = { linked: true, branch: "HEAD", dirty: [], dirName: "AgentMonitorOverlay-lane", dirOk: false };

  it("a detached, clean linked worktree named -lane", () => {
    expect(dirProblem(ok)).toBeNull();
    expect(dirProblem({ ...ok, dirName: "AgentMonitorOverlay-e2e", dirOk: true })).toBeNull();
  });

  it("no other: the main checkout, a branch, another name, uncommitted changes", () => {
    expect(dirProblem({ ...ok, linked: false })).toMatch("git worktree");
    expect(dirProblem({ ...ok, branch: "studio/r4-33" })).toMatch("分支 studio/r4-33");
    for (const dirName of ["AgentMonitorOverlay-duty", "AgentMonitorOverlay-release", "lane"]) expect(dirProblem({ ...ok, dirName })).toMatch("-lane 结尾");
    expect(dirProblem({ ...ok, dirty: [" M studio/package.json"] })).toMatch("studio/package.json");
    // --dir-ok is about the name alone.
    expect(dirProblem({ ...ok, branch: "master", dirOk: true })).toMatch("分支 master");
    expect(dirProblem({ ...ok, dirty: [" M a"], dirOk: true })).toMatch("没提交的改动");
  });
});

/** A repository with one tracked screenshot, and a linked worktree of it. */
function repoWithWorktree(name) {
  const main = join(dir, "main");
  const tree = join(dir, name);
  const git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...a], { cwd, encoding: "utf8", stdio: "pipe" });
  mkdirSync(join(main, "studio", "screenshots"), { recursive: true });
  git(main, "init", "-q", "-b", "master");
  writeFileSync(join(main, "studio", "screenshots", "a.png"), "as committed");
  git(main, "add", "-A");
  git(main, "commit", "-q", "-m", "first");
  git(main, "worktree", "add", "-q", "--detach", tree, "master");
  return { main, tree, git };
}

// 60 s: each starts git many times (1-2 s in all on a quiet computer, past 5 s on a busy one).
describe("on a real git folder", { timeout: 60_000 }, () => {
  it("reads whether it is a linked worktree, its branch and its uncommitted changes", () => {
    const { main, tree, git } = repoWithWorktree("x-lane");
    expect(lookAtDir(main)).toMatchObject({ linked: false, branch: "master", dirty: [] });
    expect(lookAtDir(tree)).toEqual({ linked: true, branch: "HEAD", dirty: [], dirName: "x-lane" });
    writeFileSync(join(tree, "studio", "untracked.txt"), "x");
    expect(lookAtDir(tree).dirty).toEqual([]);
    writeFileSync(join(tree, "studio", "screenshots", "a.png"), "changed");
    expect(lookAtDir(tree).dirty).toEqual([" M studio/screenshots/a.png"]);
    git(tree, "checkout", "-q", "--", ".");
    git(tree, "switch", "-q", "-c", "work");
    expect(lookAtDir(tree).branch).toBe("work");
  });

  it("puts the screenshots back after a run, and deletes only the new untracked ones", () => {
    const { tree } = repoWithWorktree("x-lane");
    const shot = (name) => join(tree, "studio", "screenshots", name);
    writeFileSync(shot("somebody's 截图.png"), "was here");
    const before = untrackedShots(tree);
    expect(before).toEqual(["studio/screenshots/somebody's 截图.png"]);
    writeFileSync(shot("a.png"), "the run's");
    writeFileSync(shot("new 新的.png"), "the run's");
    expect(restoreShots(tree, undefined)).toEqual([]);
    expect(readFileSync(shot("a.png"), "utf8")).toBe("as committed");
    expect(existsSync(shot("new 新的.png"))).toBe(true);
    expect(restoreShots(tree, before)).toEqual([]);
    expect(existsSync(shot("new 新的.png"))).toBe(false);
    expect(readFileSync(shot("somebody's 截图.png"), "utf8")).toBe("was here");
  });

  // Each of these is due (never run, quiet 0, e2e free): only the folder keeps it from running.
  it.each([
    ["x-duty", () => {}, "-lane 结尾"],
    ["x-lane", ({ tree, git }) => git(tree, "switch", "-q", "-c", "work"), "分支 work"],
    ["x-lane", ({ tree }) => writeFileSync(join(tree, "studio", "screenshots", "a.png"), "mine"), "没提交的改动"],
  ])("--if-due leaves a folder it may not move as it is, and says why (%s)", async (name, spoil, why) => {
    const repo = repoWithWorktree(name);
    spoil(repo);
    const said = [];
    const file = join(dir, "lane.jsonl");
    const before = lookAtDir(repo.tree);
    expect(await ifDue({ repo: repo.tree, file, e2eLock: join(dir, "e2e.lock"), quietMin: 0, log: (l) => said.push(l) })).toBe(0);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(why);
    expect(lookAtDir(repo.tree)).toEqual(before);
    expect(existsSync(file)).toBe(false);
  });

  it("--if-due says nothing when there is nothing to do", async () => {
    const { tree, git } = repoWithWorktree("x-duty");
    const said = [];
    const options = { repo: tree, file: join(dir, "lane.jsonl"), e2eLock: join(dir, "e2e.lock"), log: (l) => said.push(l) };
    expect(await ifDue({ ...options, quietMin: 30 })).toBe(0);
    writeFileSync(options.e2eLock, JSON.stringify({ dir: "G:/B/studio", pid: process.ppid, startedAt: new Date().toISOString() }));
    expect(await ifDue({ ...options, quietMin: 0 })).toBe(0);
    rmSync(options.e2eLock);
    const gitDir = git(tree, "rev-parse", "--absolute-git-dir").trim();
    writeFileSync(join(gitDir, "amo-e2e-lane.json"), JSON.stringify({ sha: git(tree, "rev-parse", "master").trim() }));
    expect(await ifDue({ ...options, quietMin: 0 })).toBe(0);
    expect(said).toEqual([]);
  });

  it("--if-due asks for 发布打包 only when it waits for quiet, and a request does not run past the rest (R6-13)", async () => {
    const { tree, git } = repoWithWorktree("x-duty");
    const said = [];
    let asked = 0;
    const options = { repo: tree, file: join(dir, "lane.jsonl"), e2eLock: join(dir, "e2e.lock"), log: (l) => said.push(l), quietMin: 30 };
    // Not quiet, no request (or none to read): nothing, as before.
    expect(await ifDue({ ...options, requested: async () => (asked++, null) })).toBe(0);
    expect(asked).toBe(1);
    // A request, but another folder runs e2e: still nothing.
    writeFileSync(options.e2eLock, JSON.stringify({ dir: "G:/B/studio", pid: process.ppid, startedAt: new Date().toISOString() }));
    expect(await ifDue({ ...options, requested: async () => (asked++, Date.now()) })).toBe(0);
    expect(asked).toBe(2);
    rmSync(options.e2eLock);
    // The tip run already: the server is not asked at all.
    const gitDir = git(tree, "rev-parse", "--absolute-git-dir").trim();
    writeFileSync(join(gitDir, "amo-e2e-lane.json"), JSON.stringify({ sha: git(tree, "rev-parse", "master").trim() }));
    expect(await ifDue({ ...options, requested: async () => (asked++, Date.now()) })).toBe(0);
    expect(asked).toBe(2);
    expect(said).toEqual([]);
  });

  it("--if-due records a run that was killed, and tidies up after it", async () => {
    const { tree, git } = repoWithWorktree("x-lane");
    const sha = git(tree, "rev-parse", "master").trim();
    const gitDir = git(tree, "rev-parse", "--absolute-git-dir").trim();
    writeFileSync(join(gitDir, "amo-e2e-lane-running.json"), JSON.stringify({ sha, subject: "first", startedAt: 5, untracked: [] }));
    writeFileSync(join(tree, "studio", "screenshots", "a.png"), "the run's");
    writeFileSync(join(tree, "studio", "screenshots", "new.png"), "the run's");
    const file = join(dir, "lane.jsonl");
    // master not quiet yet: only the tidying.
    expect(await ifDue({ repo: tree, file, e2eLock: join(dir, "e2e.lock"), quietMin: 30, log: () => {} })).toBe(0);
    expect(readLane(file)).toMatchObject([{ sha, startedAt: 5, stopped: "进程被停掉了，没跑完" }]);
    expect(lookAtDir(tree).dirty).toEqual([]);
    expect(untrackedShots(tree)).toEqual([]);
    expect(existsSync(join(gitDir, "amo-e2e-lane-running.json"))).toBe(false);
    // Not run to the end: held back as stopped, not taken as run.
    expect(JSON.parse(readFileSync(join(gitDir, "amo-e2e-lane.json"), "utf8"))).toEqual({ stopped: { sha, at: expect.any(Number) } });
    // The next minute, quiet or not: the same commit waits its --retry-after.
    const said = [];
    expect(await ifDue({ repo: tree, file, e2eLock: join(dir, "e2e.lock"), quietMin: 0, log: (l) => said.push(l) })).toBe(0);
    expect(said).toEqual([]);
    expect(readLane(file)).toHaveLength(1);
  });

  it("--if-due leaves what is changed outside studio/screenshots, and names it", async () => {
    const { tree, git } = repoWithWorktree("x-lane");
    const gitDir = git(tree, "rev-parse", "--absolute-git-dir").trim();
    writeFileSync(join(tree, "studio", "other.txt"), "as committed");
    git(tree, "add", "studio/other.txt");
    git(tree, "commit", "-q", "-m", "second");
    writeFileSync(join(tree, "studio", "other.txt"), "changed");
    writeFileSync(join(gitDir, "amo-e2e-lane-running.json"), JSON.stringify({ sha: "abcdef12", subject: "first", startedAt: 5, untracked: [] }));
    const file = join(dir, "lane.jsonl");
    await ifDue({ repo: tree, file, e2eLock: join(dir, "e2e.lock"), quietMin: 30, log: () => {} });
    expect(readLane(file)[0].stopped).toBe("进程被停掉了，没跑完；studio/screenshots 之外有文件被改了，没有动它们：studio/other.txt");
    expect(readFileSync(join(tree, "studio", "other.txt"), "utf8")).toBe("changed");
  });

  it("--if-due without a marker of its own puts nothing back", async () => {
    const { tree } = repoWithWorktree("x-lane");
    const shot = join(tree, "studio", "screenshots", "a.png");
    writeFileSync(shot, "somebody's");
    await ifDue({ repo: tree, file: join(dir, "lane.jsonl"), e2eLock: join(dir, "e2e.lock"), quietMin: 0, log: () => {} });
    expect(readFileSync(shot, "utf8")).toBe("somebody's");
  });
});

const spec = (title, line, status, results = [{ status: status === "unexpected" ? "failed" : "passed", duration: 1 }]) => ({
  title,
  line,
  file: "studio/board.spec.ts",
  tests: [{ projectName: "studio", status, results }],
});
const reportOf = (specs, errors = []) => ({ suites: [{ title: "studio/board.spec.ts", file: "studio/board.spec.ts", specs }], errors });
const run = { sha: "abc", subject: "feat: x", startedAt: 1000, ms: 600_000 };

describe("the line of a run", () => {
  it("counts the report and names what failed and what passed only on a retry", () => {
    const report = reportOf([spec("a", 3, "expected"), spec("b", 9, "unexpected"), spec("c", 20, "flaky"), spec("d", 30, "skipped", [{ status: "skipped" }])]);
    expect(laneLine({ ...run, report, exit: 1 })).toEqual({
      ...run,
      passed: 1,
      failed: ["studio/board.spec.ts:9 b"],
      flaky: ["studio/board.spec.ts:20 c"],
      skipped: 1,
      stopped: null,
    });
  });

  it("where each failed and the error's first lines, beside the lists (R6-7)", () => {
    const studio = resolve(fileURLToPath(import.meta.url), "..", "..");
    const at = (line) => ({ file: join(studio, "e2e", "studio", "board.spec.ts"), line, column: 5 });
    const failedAt = (line, message) => ({ status: "failed", duration: 1, errors: [{ message, location: at(line) }] });
    const report = reportOf([
      spec("a", 3, "expected"),
      spec("b", 9, "unexpected", [failedAt(12, "Error: expect(locator).toHaveCount(expected) failed\n\nLocator: x\nExpected: 1\nReceived: 0\nCall log:")]),
      // flaky: the attempt before the retry; the location may come as errorLocation only.
      spec("c", 20, "flaky", [{ status: "failed", duration: 1, error: { message: "\u001b[31mError: not in view\u001b[39m" }, errorLocation: at(25) }, { status: "passed", duration: 1 }]),
      spec("d", 40, "unexpected", [{ status: "timedOut", duration: 1, errors: [{ message: "Test timeout of 90000ms exceeded." }] }]),
    ]);
    const line = laneLine({ ...run, report, exit: 1 });
    expect(line.failed).toEqual(["studio/board.spec.ts:9 b", "studio/board.spec.ts:40 d"]);
    expect(line.where).toEqual([
      { test: "studio/board.spec.ts:9 b", where: "e2e/studio/board.spec.ts:12", message: "Error: expect(locator).toHaveCount(expected) failed\nLocator: x\nExpected: 1\nReceived: 0" },
      { test: "studio/board.spec.ts:20 c", where: "e2e/studio/board.spec.ts:25", message: "Error: not in view" },
      { test: "studio/board.spec.ts:40 d", where: null, message: "Test timeout of 90000ms exceeded." },
    ]);
    const out = formatRuns([{ ...line, ms: 60_000 }]);
    expect(out.slice(1)).toEqual([
      "    挂：studio/board.spec.ts:9 b",
      "      在 e2e/studio/board.spec.ts:12",
      "        Error: expect(locator).toHaveCount(expected) failed",
      "        Locator: x",
      "        Expected: 1",
      "        Received: 0",
      "    挂：studio/board.spec.ts:40 d",
      "      在 （没有位置）",
      "        Test timeout of 90000ms exceeded.",
      "    重试才过：studio/board.spec.ts:20 c",
      "      在 e2e/studio/board.spec.ts:25",
      "        Error: not in view",
    ]);
    // By test: where, how often; a run from before (no where) counts without a place.
    const old = { ...run, startedAt: 2000, passed: 1, failed: [], flaky: ["studio/board.spec.ts:20 c"], skipped: 0, stopped: null };
    const again = { ...line, startedAt: 3000, failed: [], flaky: ["studio/board.spec.ts:20 c"], where: [{ test: "studio/board.spec.ts:20 c", where: "e2e/studio/board.spec.ts:25", message: "" }] };
    const c = summarize([line, old, again], 0).tests.find((t) => t.name === "studio/board.spec.ts c");
    expect(c).toEqual({ name: "studio/board.spec.ts c", failed: 0, flaky: 3, places: { "e2e/studio/board.spec.ts:25": 2 } });
    expect(summarize([old], 0).tests).toEqual([{ name: "studio/board.spec.ts c", failed: 0, flaky: 1 }]);
  });

  it("did not finish: no report, nothing ran, cut off, or out of time", () => {
    expect(laneLine({ ...run, exit: 2, step: "npm run build" }).stopped).toBe("没跑到用例：停在 npm run build（退出码 2）");
    expect(laneLine({ ...run, report: reportOf([], [{ message: "\u001b[31mError: G:/B/studio 在跑 e2e\u001b[39m\n    at x" }]), exit: 1 }).stopped).toBe("Error: G:/B/studio 在跑 e2e");
    expect(laneLine({ ...run, report: reportOf([spec("a", 3, "skipped", [])]), exit: 1 }).stopped).toMatch("一条用例都没跑");
    expect(laneLine({ ...run, report: reportOf([spec("a", 3, "expected"), spec("b", 9, "skipped", [{ status: "interrupted" }])]), exit: 130 }).stopped).toMatch("打断");
    expect(laneLine({ ...run, report: reportOf([spec("a", 3, "expected"), spec("b", 9, "skipped", [])], [{ message: "Error: worker gone" }]), exit: 1 }).stopped).toBe("Error: worker gone");
    expect(laneLine({ ...run, report: reportOf([spec("a", 3, "expected")]), exit: 1, timedOut: true, timeoutMin: 50 }).stopped).toMatch("超过 50 分钟");
    expect(laneLine({ ...run, stopped: "进程被停掉了" }).stopped).toBe("进程被停掉了");
  });

  it("every test ran and something outside them failed: a result, not a run to repeat", () => {
    const all = reportOf([spec("a", 3, "expected")], [{ message: "Error: worker teardown timeout" }]);
    expect(laneLine({ ...run, report: all, exit: 1 })).toMatchObject({ stopped: null, failed: ["（用例之外） Error: worker teardown timeout"] });
    expect(laneLine({ ...run, report: reportOf([spec("a", 3, "expected")]), exit: 1 })).toMatchObject({ stopped: null, failed: ["（用例之外） 退出码 1"] });
  });

  it("another folder taking the e2e lock while this one built is no run: told from e2e-lock's own words", async () => {
    const path = join(dir, "e2e.lock");
    writeFileSync(path, JSON.stringify({ dir: "G:/B (2)/studio", pid: process.ppid, startedAt: "2026-12-04T05:46:00.000Z" }));
    // e2e-full's two places to say it: before the build, and Playwright's global setup.
    const early = lockArgs(["--no-wait"], { env: {}, path }).stop;
    const late = await takeE2eLock({ dir: "G:/A/studio", path, wait: false, log: () => {} }).catch((err) => err.message);
    expect(lockedOut({ report: reportOf([], [{ message: `Error: ${early}` }]) })).toBe(true);
    expect(lockedOut({ report: reportOf([spec("a", 3, "skipped", [])], [{ message: `Error: ${late}\n    at x` }]) })).toBe(true);
    expect(lockedOut({ noWait: true })).toBe(true);
    // Tests ran, so it was a run, whatever a test printed.
    expect(lockedOut({ noWait: true, report: reportOf([spec("a", 3, "expected")]) })).toBe(false);
    expect(lockedOut({ report: reportOf([], [{ message: "Error: build" }]) })).toBe(false);
    expect(lockedOut({})).toBe(false);
  });

  it("knows which of e2e-full's steps it got to, not npm's own lines", () => {
    expect(lastStep("\n> npm run build\n\n> amo@0.0.0 build\n> tsc -b\n")).toBe("npm run build");
    expect(lastStep("tsc: error", "npm run build")).toBe("npm run build");
    expect(lastStep("\r\n> npm run relay:release\n\n> npx playwright test -c e2e/playwright.config.ts\n")).toBe("npx playwright test");
  });
});

describe("the record", () => {
  const line = (n, over = {}) => ({ sha: `sha${n}`, subject: `s${n}`, startedAt: n, ms: 60_000, passed: 1, failed: [], flaky: [], skipped: 0, stopped: null, ...over });

  it("is %LOCALAPPDATA%\\amo-dev\\e2e\\lane.jsonl", () => {
    expect(laneFile({ LOCALAPPDATA: "C:/L" })).toBe(join("C:/L", "amo-dev", "e2e", "lane.jsonl"));
  });

  it("keeps the last ones, and reads past a line cut short", () => {
    const file = join(dir, "deep", "lane.jsonl");
    expect(readLane(file)).toEqual([]);
    for (let n = 1; n <= 5; n++) appendLane(file, line(n), 3);
    expect(readLane(file).map((l) => l.sha)).toEqual(["sha3", "sha4", "sha5"]);
    writeFileSync(file, `${JSON.stringify(line(1))}\n{"sha": "ha`);
    expect(readLane(file).map((l) => l.sha)).toEqual(["sha1"]);
  });

  it("lists the last runs, newest first", () => {
    const lines = [...Array.from({ length: 11 }, (_, i) => line(i)), line(11, { failed: ["a.spec.ts:1 x"], flaky: ["a.spec.ts:2 y"] }), line(12, { stopped: "停了", ms: 0 })];
    const out = formatRuns(lines);
    expect(out.filter((l) => !l.startsWith("    "))).toHaveLength(10);
    expect(out[0]).toContain("sha12  没跑完：停了  s12");
    expect(out[1]).toContain("sha11  过 1，挂 1，重试后过 1，跳过 0，用时 1.0 分钟");
    expect(out.slice(2, 4)).toEqual(["    挂：a.spec.ts:1 x", "    重试才过：a.spec.ts:2 y"]);
  });

  it("sums by test since a time, one test however its line moved", () => {
    const lines = [
      line(1, { failed: ["a.spec.ts:1 old"] }),
      line(10, { failed: ["a.spec.ts:1 x"], flaky: ["a.spec.ts:9 y: 2 个"] }),
      line(11, { flaky: ["a.spec.ts:5 x"] }),
      line(12, { failed: ["a.spec.ts:7 half"], stopped: "停了" }),
    ];
    expect(summarize(lines, 10)).toEqual({
      runs: 2,
      stopped: 1,
      inherited: 0,
      accepted: 0,
      tests: [
        { name: "a.spec.ts x", failed: 1, flaky: 1 },
        { name: "a.spec.ts y: 2 个", failed: 0, flaky: 1 },
      ],
    });
    expect([sinceMs("7d"), sinceMs("24h"), sinceMs("7")]).toEqual([7 * 86_400_000, 86_400_000, null]);
  });

  it("npm run e2e:lane reads the record and nothing else", async () => {
    const file = join(dir, "lane.jsonl");
    const said = [];
    const log = (l) => said.push(l);
    await main(["--file", file], log);
    expect(said[0]).toContain("还没有记录");
    appendLane(file, line(Date.now(), { failed: ["a.spec.ts:1 x"] }));
    said.length = 0;
    await main(["--file", file, "--since", "7d"], log);
    expect(said).toEqual(["最近 7d：跑完 1 次，没跑完 0 次", "  挂 1 次，重试才过 0 次  a.spec.ts x"]);
    await expect(main(["--file", file, "--since", "week"], log)).rejects.toThrow("7d");
    await expect(main(["--if-dew"], log)).rejects.toThrow();
  });
});

// R5-16 (plans/done/e2e-flow.md): the lane as the gate before packaging.
const gateLine = (sha, over = {}) => ({ sha, subject: `s ${sha}`, startedAt: 1, ms: 60_000, passed: 3, failed: [], flaky: [], skipped: 0, stopped: null, ...over });

describe("the gate", () => {

  it("waits 10 minutes for master to be quiet", () => {
    expect(QUIET_MIN).toBe(10);
  });

  it("what ships nothing: documents, change notes, screenshots, release commits; a merge or an empty commit does", () => {
    for (const p of ["studio/plans/done/e2e-flow.md", "AGENTS.md", "studio/packages/app/CHANGELOG.md", "studio/packages/app/changes/R5-16-x.md", "studio/docs/nav/studio.json", "studio/screenshots/studio/a.png", "studio/plans/x.html", "docs/a.png"]) expect(docsOnly(p), p).toBe(true);
    for (const p of ["studio/packages/app/src/a.ts", "studio/e2e/studio/a.spec.ts", "studio/scripts/release.mjs", "package.json", ".github/workflows/ci.yml", "studio/package-lock.json"]) expect(docsOnly(p), p).toBe(false);
    const docs = { subject: "docs(studio): R5-16 方案", parents: 1, files: ["studio/plans/done/e2e-flow.md"] };
    const release = { subject: "chore(release): test channel — AMO Studio 0.9.90", parents: 1, files: ["studio/packages/app/package.json", "studio/package-lock.json"] };
    const code = { subject: "fix(studio): R5-1 x", parents: 1, files: ["studio/plans/a.md", "studio/packages/app/src/a.ts"] };
    expect(shipsNothing([docs, release])).toBe(true);
    expect(shipsNothing([docs, code])).toBe(false);
    expect(shipsNothing([])).toBe(false);
    expect(shipsNothing([{ ...docs, parents: 2 }])).toBe(false);
    expect(shipsNothing([{ ...docs, files: [] }])).toBe(false);
  });

  it("a commit's verdict: its last finished run, accepted whatever ran after, else how its runs stopped", () => {
    expect(verdictOf([], "a")).toEqual({ state: "none", line: null });
    expect(verdictOf([], "a", { running: true }).state).toBe("running");
    const stop1 = gateLine("a", { stopped: "停了" });
    expect(verdictOf([stop1], "a")).toMatchObject({ state: "stopped", times: 1 });
    expect(verdictOf([stop1, gateLine("a", { stopped: "又停了" })], "a")).toMatchObject({ state: "broken", times: 2, line: { stopped: "又停了" } });
    expect(verdictOf([stop1, gateLine("a")], "a").state).toBe("passed");
    const failed = gateLine("a", { failed: ["a.spec.ts:1 x"] });
    expect(verdictOf([gateLine("a"), failed], "a")).toMatchObject({ state: "failed", line: failed });
    expect(verdictOf([failed, gateLine("a", { accepted: "重跑两次都过" }), failed], "a").state).toBe("accepted");
    expect(verdictOf([gateLine("b", { failed: ["x"] })], "a").state).toBe("none");
    expect(verdictOf([gateLine("a", { inherited: "z", failed: ["x"] })], "a").state).toBe("failed");
  });

  it("the last commit that passed before a failure", () => {
    const lines = [gateLine("a"), gateLine("b", { failed: ["x"] }), gateLine("c", { failed: ["x"] }), gateLine("c", { accepted: "不是它" }), gateLine("d", { stopped: "停了" })];
    expect(lastPassed(lines, "e")).toBe("c");
    expect(lastPassed(lines, "c")).toBe("a");
    expect(lastPassed(lines.slice(1, 3), "e")).toBeNull();
  });

  it("what it says when it does not pass", () => {
    const sha = "0123456789abcdef";
    const failed = { state: "failed", line: gateLine(sha, { startedAt: new Date(2026, 11, 9, 14, 58).getTime(), failed: ["a.spec.ts:1 一", "b.spec.ts:2 二", "c.spec.ts:3 三", "d.spec.ts:4 四"], from: "fedcba9876543210" }) };
    expect(verdictText(failed, sha)).toBe("全量 e2e 在 01234567 上挂了 4 条：a.spec.ts:1 一；b.spec.ts:2 二；c.spec.ts:3 三 等（车道 12-09 14:58），上一个过了的是 fedcba98");
    expect(verdictText({ state: "broken", times: 2, line: gateLine(sha, { startedAt: new Date(2026, 11, 9, 9, 5).getTime(), stopped: "没跑到用例：停在 npm run build（退出码 1）" }) }, sha)).toBe("车道在 01234567 上 2 次都没跑完：没跑到用例：停在 npm run build（退出码 1）（车道 12-09 09:05）");
    expect(verdictText({ state: "running", line: null }, sha)).toBe("等车道跑完 01234567");
    expect(verdictText({ state: "none", line: null }, sha)).toBe("等车道跑 01234567");
  });

  it("lists commits counted as passed and those that took an earlier run's result; sums them apart", () => {
    const lines = [gateLine("aaaaaaaa1", { startedAt: 10 }), gateLine("bbbbbbbb2", { startedAt: 11, failed: ["a.spec.ts:1 x"], from: "aaaaaaaa1" }), gateLine("bbbbbbbb2", { startedAt: 12, failed: ["a.spec.ts:1 x"], accepted: "重跑两次都过" }), gateLine("cccccccc3", { startedAt: 13, inherited: "bbbbbbbb2", failed: ["a.spec.ts:1 x"], accepted: "重跑两次都过" })];
    const out = formatRuns(lines);
    expect(out[0]).toContain("cccccccc  没跑，照 bbbbbbbb 记：放行：重跑两次都过，用时 1.0 分钟");
    expect(out[1]).toContain("bbbbbbbb  放行：重跑两次都过");
    expect(out.slice(3, 5)).toEqual(["    挂：a.spec.ts:1 x", "    从上一个过了的 aaaaaaaa 到这里的提交里找"]);
    expect(summarize(lines, 10)).toMatchObject({ runs: 2, stopped: 0, inherited: 1, accepted: 1, tests: [{ name: "a.spec.ts x", failed: 1, flaky: 0 }] });
  });
});

describe("the gate on a real git folder", { timeout: 60_000 }, () => {
  const commit = ({ main, git }, path, subject) => {
    mkdirSync(join(main, path, ".."), { recursive: true });
    writeFileSync(join(main, path), subject);
    git(main, "add", "-A");
    git(main, "commit", "-q", "-m", subject);
    return git(main, "rev-parse", "HEAD").trim();
  };

  it("a master after a run with only documents and release commits takes that run's result at once; one with code waits to run", async () => {
    const repo = repoWithWorktree("x-lane");
    const { tree, git } = repo;
    const first = git(tree, "rev-parse", "master").trim();
    const gitDir = git(tree, "rev-parse", "--absolute-git-dir").trim();
    const file = join(dir, "lane.jsonl");
    appendLane(file, gateLine(first, { failed: ["a.spec.ts:1 x"], from: "0000" }));
    writeFileSync(join(gitDir, "amo-e2e-lane.json"), JSON.stringify({ sha: first, at: 1 }));
    commit(repo, "studio/plans/a.md", "docs: 方案");
    commit(repo, "studio/packages/app/changes/R5-16-x.md", "docs: 改动说明");
    commit(repo, "studio/packages/app/package.json", "chore(release): test channel — AMO Studio 0.1.1");
    const tip = git(tree, "rev-parse", "master").trim();
    expect(commitsBetween(tree, first, tip).map((c) => [c.subject, c.parents, c.files])).toEqual([
      ["chore(release): test channel — AMO Studio 0.1.1", 1, ["studio/packages/app/package.json"]],
      ["docs: 改动说明", 1, ["studio/packages/app/changes/R5-16-x.md"]],
      ["docs: 方案", 1, ["studio/plans/a.md"]],
    ]);
    expect(commitsBetween(tree, tip, first)).toBeNull();
    const said = [];
    // Not quiet (just committed), and still: no waiting for that.
    expect(await ifDue({ repo: tree, file, e2eLock: join(dir, "e2e.lock"), quietMin: 30, log: (l) => said.push(l), now: () => 5 })).toBe(0);
    expect(said).toEqual([`车道 ${tip.slice(0, 8)}：从 ${first.slice(0, 8)} 起 3 个提交只改了文档或是发布提交，没跑，照 ${first.slice(0, 8)} 的结果记（过 3，挂 1，重试后过 0，跳过 0）`]);
    expect(readLane(file).at(-1)).toEqual({ sha: tip, subject: "chore(release): test channel — AMO Studio 0.1.1", startedAt: 5, ms: 0, passed: 3, failed: ["a.spec.ts:1 x"], flaky: [], skipped: 0, stopped: null, inherited: first, from: "0000" });
    expect(laneVerdict(tip, { laneDir: tree, file }).state).toBe("failed");
    // Accepted: so is what takes its result.
    accept({ sha: tip, why: "重跑两次都过", repo: tree, file, log: () => {}, now: 6 });
    expect(laneVerdict(tip, { laneDir: tree, file }).state).toBe("accepted");
    commit(repo, "README.md", "docs: 说明");
    said.length = 0;
    await ifDue({ repo: tree, file, e2eLock: join(dir, "e2e.lock"), quietMin: 30, log: (l) => said.push(l), now: () => 7 });
    const next = git(tree, "rev-parse", "master").trim();
    expect(readLane(file).at(-1)).toMatchObject({ sha: next, inherited: tip, accepted: "重跑两次都过", failed: ["a.spec.ts:1 x"] });
    expect(laneVerdict(next, { laneDir: tree, file }).state).toBe("accepted");
    // Code: nothing taken over, and master is not quiet: nothing at all.
    commit(repo, "studio/packages/app/src/a.ts", "fix: 代码");
    said.length = 0;
    const before = readLane(file).length;
    expect(await ifDue({ repo: tree, file, e2eLock: join(dir, "e2e.lock"), quietMin: 30, log: (l) => said.push(l), now: () => 8 })).toBe(0);
    expect(said).toEqual([]);
    expect(readLane(file)).toHaveLength(before);
    expect(laneVerdict(git(tree, "rev-parse", "master").trim(), { laneDir: tree, file }).state).toBe("none");
  });

  it("a commit the lane runs now: running while its marker is there and the lane's lock held", async () => {
    const { tree, git } = repoWithWorktree("x-lane");
    const sha = git(tree, "rev-parse", "master").trim();
    const gitDir = git(tree, "rev-parse", "--absolute-git-dir").trim();
    const file = join(dir, "lane.jsonl");
    writeFileSync(join(gitDir, "amo-e2e-lane-running.json"), JSON.stringify({ sha, subject: "first", startedAt: 5, untracked: [] }));
    expect(laneVerdict(sha, { laneDir: tree, file }).state).toBe("none");
    // Held by another process (this test's parent, alive), as the lane's run holds it while release.mjs reads.
    writeFileSync(join(gitDir, "amo-e2e-lane.lock"), JSON.stringify({ dir: tree, pid: process.ppid, startedAt: new Date().toISOString() }));
    expect(laneVerdict(sha, { laneDir: tree, file }).state).toBe("running");
    expect(laneVerdict("other", { laneDir: tree, file }).state).toBe("none");
    expect(() => laneVerdict(sha, { laneDir: join(dir, "nowhere"), file })).toThrow();
  });

  it("--accept needs a reason and a commit git knows", async () => {
    const { tree, git } = repoWithWorktree("x-lane");
    const sha = git(tree, "rev-parse", "master").trim();
    const file = join(dir, "lane.jsonl");
    expect(() => accept({ sha, why: " ", repo: tree, file })).toThrow("--why");
    expect(() => accept({ sha: "f".repeat(40), why: "x", repo: tree, file })).toThrow("没有这个提交");
    await expect(main(["--accept", sha, "--file", file], () => {})).rejects.toThrow("--why");
    expect(existsSync(file)).toBe(false);
    const said = [];
    accept({ sha: sha.slice(0, 8), why: "车道目录坏了，手动跑全量过了", repo: tree, file, log: (l) => said.push(l), now: 9 });
    expect(readLane(file)).toEqual([{ sha, subject: "first", startedAt: 9, ms: 0, passed: 0, failed: [], flaky: [], skipped: 0, stopped: null, accepted: "车道目录坏了，手动跑全量过了" }]);
    expect(said[0]).toContain("车道上原来是：还没跑");
  });
});
