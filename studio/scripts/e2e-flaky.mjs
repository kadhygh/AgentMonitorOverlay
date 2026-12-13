// Which e2e tests failed, or passed only on a retry (2026-12-08, R4-33, plans/architecture-review.md 建议 5): every
// Playwright run appends one line for each to %LOCALAPPDATA%\amo-dev\e2e\flaky.jsonl, beside the lane's record and, like
// it, shared by every folder of this machine. e2e-load-reporter.mjs calls recordFlaky at the end of a run;
// `npm run e2e:timings -- --flaky [--since 14d]` lists them by test (--file <flaky.jsonl>: another record file).
//
// A line: { at, sha, dirty, dir, project, file, line, title, outcome: "unexpected" | "flaky", attempts, error, where?, message? }.
// where (R6-7, 2026-12-13): the failed assertion's place, 「e2e/studio/a.spec.ts:322」 (line is where the test begins);
// message: the error's first few lines, cut short. Lines from before have neither and are read as before.
// dirty: tracked files had uncommitted changes, so the failure may well be the change's own; null (sha too) when git
// did not answer. Both are read when the run ends.

import { execFileSync } from "node:child_process";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { appendLane, cleanupPlan, firstLine, laneFile, readLane, sinceMs, when } from "./e2e-lane.mjs";
import { failureOf } from "./e2e-timings.mjs";

const REPO = resolve(fileURLToPath(import.meta.url), "..", "..", "..");

export const KEEP = 2000;
export const SINCE = "14d";

export const flakyFile = (env = process.env) => join(dirname(laneFile(env)), "flaky.jsonl");

// ---- a run's lines

/** What a run's tests (Playwright's TestCase) give to record, without the folder and the commit. */
export function flakyRows(tests, studio) {
  return tests.flatMap((test) => {
    const outcome = test.outcome();
    if (outcome !== "unexpected" && outcome !== "flaky") return [];
    // A run cut off in it says nothing about the test.
    if (test.results.some((r) => r.status === "interrupted")) return [];
    const failed = test.results.find((r) => r.status !== test.expectedStatus && r.status !== "skipped");
    const error = failed?.errors?.[0] ?? failed?.error;
    const { where, message } = failureOf(error, studio);
    return [{
      project: test.parent.project()?.name ?? "",
      file: relative(studio, test.location.file).replaceAll("\\", "/"),
      line: test.location.line,
      // titlePath: root, project, file, then the describes and the test.
      title: test.titlePath().slice(3).join(" › "),
      outcome,
      attempts: test.results.length,
      error: firstLine(error?.message ?? error?.value),
      ...(where ? { where } : {}),
      ...(message ? { message } : {}),
    }];
  });
}

// --no-optional-locks: a look from here must not get in the way of a session committing in the same folder.
const git = (repo, ...a) => execFileSync("git", ["--no-optional-locks", ...a], { cwd: repo, encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });

/**
 * The commit `repo` is on and whether it has uncommitted changes of tracked files. The screenshots a run itself writes
 * over (unstaged, under studio/screenshots) do not count, or nearly every run would pass for a changed one.
 */
export function gitState(repo) {
  let sha = null;
  let dirty = null;
  try {
    sha = git(repo, "rev-parse", "HEAD").trim();
    const status = git(repo, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=no").split("\0").filter(Boolean);
    dirty = cleanupPlan({ status, untracked: [], before: [] }).other.length > 0;
  } catch {
    // what was read stays, the rest is unknown
  }
  return { sha, dirty };
}

/** At the end of a run: `suite` is the root suite Playwright gave the reporter. Never throws: a run does not fail on this. */
export function recordFlaky(suite, { file = flakyFile(), repo = REPO, now = Date.now(), log = console.log } = {}) {
  try {
    const rows = flakyRows(suite?.allTests() ?? [], join(repo, "studio"));
    if (!rows.length) return;
    const { sha, dirty } = gitState(repo);
    appendLane(file, rows.map((row) => ({ at: now, sha, dirty, dir: basename(repo), ...row })), KEEP);
  } catch (err) {
    log(`e2e 的偶发记录没写成（${file}）：${firstLine(err.message)}`);
  }
}

// ---- looking at it

/**
 * The lines from `from` on, by test (its file and title: the line number moves between commits). Most often seen on a
 * clean commit first: those are the ones no uncommitted change can explain.
 */
export function summarizeFlaky(lines, from = 0) {
  const by = new Map();
  for (const l of lines) {
    if (l.at < from) continue;
    const key = `${l.file}\n${l.title}`;
    const t = by.get(key) ?? { file: l.file, title: l.title, failed: 0, flaky: 0, clean: 0, dirty: 0, last: 0, dirs: new Set(), places: new Map(), message: "" };
    t[l.outcome === "flaky" ? "flaky" : "failed"] += 1;
    if (l.dirty === false) t.clean += 1;
    if (l.dirty === true) t.dirty += 1;
    if (l.at >= t.last && l.message) t.message = l.message;
    t.last = Math.max(t.last, l.at);
    t.dirs.add(l.dir);
    if (l.where) t.places.set(l.where, (t.places.get(l.where) ?? 0) + 1);
    by.set(key, t);
  }
  const times = (t) => t.failed + t.flaky;
  return [...by.values()]
    // places: where it failed, most often first (R6-7); none for lines from before.
    .map((t) => ({ ...t, dirs: [...t.dirs].sort(), places: [...t.places].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([where, times]) => ({ where, times })) }))
    .sort((a, b) => b.clean - a.clean || times(b) - times(a) || b.last - a.last || a.file.localeCompare(b.file) || a.title.localeCompare(b.title));
}

/** `npm run e2e:timings -- --flaky`. */
export function showFlaky(argv, log = console.log, now = Date.now()) {
  const { values } = parseArgs({ args: argv, options: { flaky: { type: "boolean" }, since: { type: "string" }, file: { type: "string" } } });
  const since = values.since ?? SINCE;
  const span = sinceMs(since);
  if (span === null) throw new Error("--since 写成 14d 或 24h");
  const file = values.file ?? flakyFile();
  const lines = readLane(file);
  if (!lines.length) return log(`还没有挂过或重试才过的记录（${file}）`);
  const tests = summarizeFlaky(lines, now - span);
  if (!tests.length) return log(`最近 ${since} 没有挂过、也没有重试才过的用例（${file}）`);
  log(`最近 ${since}：${tests.length} 条用例挂过或重试才过，在干净提交上出现得多的在前（${file}）`);
  for (const t of tests) {
    const unknown = t.failed + t.flaky - t.clean - t.dirty;
    log(`  挂 ${t.failed} 次，重试才过 ${t.flaky} 次（其中有未提交改动时 ${t.dirty} 次${unknown ? `，不知道有没有改动 ${unknown} 次` : ""}）  最近 ${when(t.last)}  ${t.dirs.join("、")}`);
    log(`      ${t.file}  ${t.title}`);
    if (t.places.length) log(`      挂在：${t.places.map((p) => `${p.where}${p.times > 1 ? ` ×${p.times}` : ""}`).join("、")}${t.places.reduce((n, p) => n + p.times, 0) < t.failed + t.flaky ? "（更早的记录没有行号）" : ""}`);
    if (t.message) log(t.message.split("\n").map((l) => `        ${l}`).join("\n"));
  }
}
