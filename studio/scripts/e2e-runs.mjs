// Every e2e run of this machine, one line each (2026-12-09, R5-16 step 1, plans/done/e2e-flow.md「要加的记录」): until now the
// lock kept only who runs now and each folder only its last report, so how long e2e took in all and how long runs waited
// for one another was not known. %LOCALAPPDATA%\amo-dev\e2e\runs.jsonl, beside lane.jsonl and flaky.jsonl.
//
// e2e/global-setup.ts notes when the run asked for the e2e lock (scripts/e2e-lock.mjs) and when it got it
// (AMO_E2E_RUN, the runner's own environment); e2e-load-reporter.mjs writes the line when the run ends. Apart from
// e2e-lock.mjs, which e2e-lane.mjs imports while this file imports it (no circle).
//
// A line: { at, dir, sha, dirty, kind, waitMs, ms, status, files, tests, passed, failed, flaky, skipped }.
//   at      when it asked for the lock (ms)            waitMs  how long it waited for another folder's run
//   ms      from getting the lock to the end           status  Playwright's: passed / failed / timedout / interrupted
//   kind    lane / full (npm run e2e) / related (e2e:related --run) / deploy (relay-service's, relay-e2e.mjs) / other
//           (npx playwright test)
//   files, tests  spec files and tests in the run; passed … skipped  by outcome (flaky: passed on a retry)
//   broad   related only: how many changed files were 影响面广 (e2e-related.mjs)
//
//   npm run e2e:timings -- --runs [--since 7d] [--file <runs.jsonl>]

import { basename, dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";
import { appendLane, firstLine, laneFile, readLane, sinceMs } from "./e2e-lane.mjs";
import { gitState } from "./e2e-flaky.mjs";

export const KEEP = 2000;
export const SINCE = "7d";
export const KINDS = ["lane", "full", "related", "deploy", "other"];
/** The runner's environment: when the run asked for the lock and when it got it (global-setup.ts). */
export const RUN_ENV = "AMO_E2E_RUN";
/** Who started the run (e2e-full.mjs, e2e-related.mjs, e2e-lane.mjs, relay-e2e.mjs set it for theirs). */
export const KIND_ENV = "AMO_E2E_KIND";
export const BROAD_ENV = "AMO_E2E_BROAD";

export const runsFile = (env = process.env) => join(dirname(laneFile(env)), "runs.jsonl");

/** For global-setup.ts: what to keep in the runner's environment once the lock is taken. */
export const runStart = (askedAt, tookAt) => JSON.stringify({ askedAt, tookAt });

/**
 * The line of a run, without the folder and the commit. start: RUN_ENV's text (null: the lock was never taken, no
 * line); tests: Playwright's TestCases; status: the run's result.
 */
export function runLine({ start, kind, tests, status, studio, now, broad }) {
  let s;
  try {
    s = JSON.parse(start ?? "null");
  } catch {
    s = null;
  }
  if (!s || !Number.isFinite(s.askedAt) || !Number.isFinite(s.tookAt)) return null;
  const outcomes = { expected: 0, unexpected: 0, flaky: 0, skipped: 0 };
  for (const t of tests) outcomes[t.outcome()] = (outcomes[t.outcome()] ?? 0) + 1;
  return {
    at: s.askedAt,
    kind: KINDS.includes(kind) ? kind : "other",
    waitMs: Math.max(0, s.tookAt - s.askedAt),
    ms: Math.max(0, now - s.tookAt),
    status: status ?? null,
    files: new Set(tests.map((t) => relative(studio, t.location.file).replaceAll("\\", "/"))).size,
    tests: tests.length,
    passed: outcomes.expected,
    failed: outcomes.unexpected,
    flaky: outcomes.flaky,
    skipped: outcomes.skipped,
    ...(kind === "related" && broad !== undefined ? { broad: Number(broad) } : {}),
  };
}

/** At the end of a run (e2e-load-reporter.mjs). Never throws: a run does not fail on its record. */
export function recordRun({ suite, status, repo, env = process.env, file = runsFile(env), now = Date.now(), log = console.log }) {
  try {
    const line = runLine({ start: env[RUN_ENV], kind: env[KIND_ENV], broad: env[BROAD_ENV], tests: suite?.allTests() ?? [], status, studio: join(repo, "studio"), now });
    if (!line) return;
    const { sha, dirty } = gitState(repo);
    appendLane(file, { ...line, dir: basename(repo), sha, dirty }, KEEP);
  } catch (err) {
    log(`e2e 的运行记录没写成（${file}）：${firstLine(err.message)}`);
  }
}

// ---- looking at it

const min = (ms) => `${(ms / 60_000).toFixed(1)} 分钟`;

/** The runs from `from` on: in all, by folder and by kind; the longest waits. */
export function summarizeRuns(lines, from = 0) {
  const runs = lines.filter((l) => l.at >= from);
  const sum = (list, key) => list.reduce((n, l) => n + (l[key] ?? 0), 0);
  const group = (key) =>
    [...new Set(runs.map((l) => l[key]))]
      .map((k) => {
        const list = runs.filter((l) => l[key] === k);
        return { key: k, runs: list.length, ms: sum(list, "ms"), waitMs: sum(list, "waitMs"), failedRuns: list.filter((l) => l.failed > 0).length };
      })
      .sort((a, b) => b.ms - a.ms || String(a.key).localeCompare(String(b.key)));
  return {
    runs: runs.length,
    ms: sum(runs, "ms"),
    waitMs: sum(runs, "waitMs"),
    waited: runs.filter((l) => l.waitMs >= 60_000).length,
    byDir: group("dir"),
    byKind: group("kind"),
    longestWaits: [...runs].sort((a, b) => b.waitMs - a.waitMs).filter((l) => l.waitMs >= 60_000).slice(0, 5),
  };
}

const KIND_NAME = { lane: "车道", full: "全量（npm run e2e）", related: "相关（e2e:related）", deploy: "中转部署前", other: "直接 playwright" };

/** `npm run e2e:timings -- --runs`. */
export function showRuns(argv, log = console.log, now = Date.now()) {
  const { values } = parseArgs({ args: argv, options: { runs: { type: "boolean" }, since: { type: "string" }, file: { type: "string" } }, strict: false });
  const since = typeof values.since === "string" ? values.since : SINCE;
  const span = sinceMs(since);
  if (span === null) throw new Error("--since 写成 7d 或 24h");
  const file = typeof values.file === "string" ? values.file : runsFile();
  const lines = readLane(file);
  if (!lines.length) return log(`还没有 e2e 的运行记录（${file}）：从 R5-16 起每次跑 e2e 记一行`);
  const s = summarizeRuns(lines, now - span);
  if (!s.runs) return log(`最近 ${since} 没有跑过 e2e（${file}）`);
  log(`最近 ${since}：跑了 ${s.runs} 次 e2e，合计 ${min(s.ms)}；等别的目录跑完合计 ${min(s.waitMs)}，等了 1 分钟以上的 ${s.waited} 次（${file}）`);
  log("按目录：");
  for (const g of s.byDir) log(`  ${String(g.key).padEnd(28)} ${String(g.runs).padStart(3)} 次  跑 ${min(g.ms).padStart(10)}  等 ${min(g.waitMs).padStart(10)}  有挂的 ${g.failedRuns} 次`);
  log("按怎么跑的：");
  for (const g of s.byKind) log(`  ${(KIND_NAME[g.key] ?? g.key).padEnd(20)} ${String(g.runs).padStart(3)} 次  跑 ${min(g.ms).padStart(10)}  等 ${min(g.waitMs).padStart(10)}`);
  if (s.longestWaits.length) {
    log("等得最久的：");
    for (const l of s.longestWaits) log(`  ${min(l.waitMs).padStart(10)}  ${l.dir}  ${l.kind}  ${new Date(l.at).toLocaleString("zh-CN", { hour12: false })}`);
  }
}
