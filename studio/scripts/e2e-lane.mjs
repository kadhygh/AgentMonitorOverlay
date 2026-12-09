#!/usr/bin/env node
// The full e2e run's own lane on master (2026-12-08, R4-33, plans/e2e-lane.md). Step one only keeps a record: nobody is
// called, nothing is held back, no session's rule changes.
//
//   node scripts/e2e-lane.mjs --if-due [--quiet 30] [--retry-after 30] [--timeout 50] [--dir-ok]   值守, every minute
//   npm run e2e:lane [-- --since 7d]                                      the last 10 runs, or a summary by test
//   (--file <lane.jsonl> in both: another record file)
//
// --if-due says nothing unless it runs. It runs when master's tip was not run here yet, master has been quiet for --quiet
// minutes, no folder runs e2e and the last lane run is over. It then checks that this folder may be moved (a linked
// worktree on a detached HEAD, no uncommitted change, named *-lane or --dir-ok), checks out master here and runs
// scripts/e2e-full.mjs --no-wait. One line per run goes to %LOCALAPPDATA%\amo-dev\e2e\lane.jsonl, shared by every folder
// of this machine. Failed tests are a result (exit 0). A run that did not finish is `stopped` (exit 1): its commit is
// run again, --retry-after minutes later (a master that does not build would be built every minute otherwise). Another
// folder taking the e2e lock while this one builds is no run at all: nothing recorded, looked at again the next minute.
//
// A run writes over the screenshots git tracks (e2e/support/studio.ts shoot) and leaves new ones: it puts those under
// studio/screenshots back afterwards, or the folder would be dirty and never run again; by list, nothing else is touched.
// A run that was killed (the 值守 item's time limit, Studio closing) leaves a marker in the git folder; the next one
// tidies up after it.

import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { constants, homedir, setPriority } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { E2E_LOCK_PATH, heldBy, takeE2eLock } from "./e2e-lock.mjs";
import { testsOf } from "./e2e-timings.mjs";

const REPO = resolve(fileURLToPath(import.meta.url), "..", "..", "..");
const SHOTS = "studio/screenshots";

export const KEEP = 200;
/** Minutes master has to be quiet. Sessions still run the full set themselves in step one: more often is in their way. */
export const QUIET_MIN = 30;
/** Minutes before a commit whose run did not finish is run again (R4-33 主导, plans/e2e-lane.md). */
export const RETRY_AFTER_MIN = 30;
/** Minutes a run may take: under the 值守 item's 3600 s, so that this script ends it and can still record why. */
export const TIMEOUT_MIN = 50;

export const laneFile = (env = process.env) => join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "amo-dev", "e2e", "lane.jsonl");

// ---- whether to run

/**
 * Why not to run now, or null to run. quietFor / quietNeeded / retryAfter in ms; stopped: the last run that did not
 * finish ({ sha, at }), which holds back its own commit only.
 */
export function notDue({ tip, lastRan, stopped, now, retryAfter, quietFor, quietNeeded, e2eBusy, laneBusy }) {
  if (laneBusy) return "车道上一次还在跑";
  if (tip === lastRan) return "master 这个提交跑过了";
  if (stopped?.sha === tip && now - stopped.at < retryAfter) return "这个提交上次没跑完，还没到再试的时间";
  if (quietFor < quietNeeded) return "master 还没安静够";
  if (e2eBusy) return "别的目录在跑 e2e";
  return null;
}

/**
 * Why this folder must not be moved to master, or null when it may. A folder on a branch is a session's own; the name
 * keeps a mistaken run out of the sessions', 值守's and 打包's folders, which may all be detached.
 */
export function dirProblem({ linked, branch, dirty, dirName, dirOk }) {
  if (!linked) return "这里不是 git worktree add 出来的目录";
  if (branch !== "HEAD") return `这个目录在分支 ${branch} 上（是会话在干活的目录），不能切走`;
  if (!dirOk && !dirName.toLowerCase().endsWith("-lane")) return `目录名 ${dirName} 不是以 -lane 结尾，怕切错目录（确实要在这里跑，加 --dir-ok）`;
  if (dirty.length) return `有没提交的改动，不能切走：${dirty.slice(0, 5).map((l) => l.slice(3)).join("、")}${dirty.length > 5 ? ` 等 ${dirty.length} 个` : ""}`;
  return null;
}

// ---- a run's line

export const firstLine = (text) => String(text ?? "").replace(/\x1b\[[0-9;]*m/g, "").trim().split(/\r?\n/)[0].slice(0, 200);

/** 「文件:行 标题」 */
const nameOf = (t) => `${t.file}${t.line ? `:${t.line}` : ""} ${t.title}`;

const OUTSIDE = "（用例之外）";

/**
 * The line of one run, from Playwright's JSON report (null: none was written). exit: e2e-full's exit code; step: the
 * last step it started; timedOut: the run was stopped after timeoutMin. `stopped` (not null: the run did not finish).
 */
export function laneLine({ sha, subject, startedAt, ms, report = null, exit = 0, step = null, timedOut = false, timeoutMin = TIMEOUT_MIN, stopped = null }) {
  const tests = report ? testsOf(report) : [];
  const errors = (report?.errors ?? []).map((e) => firstLine(e.message ?? e.value)).filter(Boolean);
  const ran = tests.filter((t) => t.attempts > 0).length;
  const line = {
    sha,
    subject,
    startedAt,
    ms,
    passed: tests.filter((t) => t.status === "expected").length,
    failed: tests.filter((t) => t.status === "unexpected").map(nameOf),
    flaky: tests.filter((t) => t.status === "flaky").map(nameOf),
    skipped: tests.filter((t) => t.status === "skipped").length,
    stopped,
  };
  if (line.stopped) return line;
  if (timedOut) line.stopped = `超过 ${timeoutMin} 分钟没跑完，停掉了`;
  else if (!report) line.stopped = `没跑到用例：停在 ${step ?? "开跑前"}${exit === null ? "" : `（退出码 ${exit}）`}`;
  else if (tests.some((t) => t.interrupted)) line.stopped = "跑到一半被打断了";
  // Nothing ran: another folder took the e2e lock while this one built, or a spec file would not load.
  else if (!ran) line.stopped = errors[0] ?? `一条用例都没跑（退出码 ${exit}）`;
  else if (errors.length && ran < tests.length) line.stopped = errors[0];
  // Every test ran and something outside them failed: a result of this commit, not a run to repeat.
  else if (errors.length) line.failed.push(...errors.map((e) => `${OUTSIDE} ${e}`));
  else if (exit !== 0 && !line.failed.length) line.failed.push(`${OUTSIDE} 退出码 ${exit}`);
  return line;
}

/** What e2e-lock.mjs says when --no-wait stops a run because another folder holds the lock. */
const NO_WAIT = /在跑 e2e（进程[^）]*）。没有等（/;

/** Another folder took the e2e lock while this one built: e2e-full stopped and not one test ran. */
export function lockedOut({ noWait = false, report = null }) {
  const said = noWait || (report?.errors ?? []).some((e) => NO_WAIT.test(String(e.message)));
  return said && !(report ? testsOf(report) : []).some((t) => t.attempts > 0);
}

/** The last of e2e-full's own steps named in `text`, else `previous`. */
export function lastStep(text, previous = null) {
  return [...text.matchAll(/^> (npm run build|npm run relay:release|npx playwright test)\b/gm)].at(-1)?.[1] ?? previous;
}

// ---- the record

export function readLane(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
  return text.split("\n").flatMap((l) => {
    try {
      return l.trim() ? [JSON.parse(l)] : [];
    } catch {
      return []; // a line cut short: the rest still reads
    }
  });
}

/** `line`: one, or several at once (e2e-flaky.mjs). */
export function appendLane(file, line, keep = KEEP) {
  const all = [...readLane(file), ...[line].flat()].slice(-keep);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, all.map((l) => `${JSON.stringify(l)}\n`).join(""));
  renameSync(`${file}.tmp`, file);
}

// ---- looking at it

const pad = (n) => String(n).padStart(2, "0");
export const when = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const minutesOf = (ms) => `${(ms / 60_000).toFixed(1)} 分钟`;

/** 「过 300，挂 1，重试后过 2，跳过 0」 */
const counts = (l) => `过 ${l.passed}，挂 ${l.failed.length}，重试后过 ${l.flaky.length}，跳过 ${l.skipped}`;

/** The last `n` runs, newest first. */
export function formatRuns(lines, n = 10) {
  return lines.slice(-n).reverse().flatMap((l) => [
    `${when(l.startedAt)}  ${l.sha.slice(0, 8)}  ${l.stopped ? `没跑完：${l.stopped}` : counts(l)}${l.ms ? `，用时 ${minutesOf(l.ms)}` : ""}  ${l.subject}`,
    ...l.failed.map((f) => `    挂：${f}`),
    ...l.flaky.map((f) => `    重试才过：${f}`),
  ]);
}

/**
 * The runs started at `from` or later, by test: how often each failed and passed only on a retry. A test is its file and
 * title (its line moves between commits). Runs that did not finish are counted apart, their tests left out.
 */
export function summarize(lines, from = 0) {
  const inRange = lines.filter((l) => l.startedAt >= from);
  const done = inRange.filter((l) => !l.stopped);
  const by = new Map();
  for (const l of done) {
    for (const [list, key] of [[l.failed, "failed"], [l.flaky, "flaky"]]) {
      for (const entry of list) {
        const name = entry.replace(/^(\S+?):\d+ /, "$1 ");
        const cur = by.get(name) ?? { name, failed: 0, flaky: 0 };
        cur[key] += 1;
        by.set(name, cur);
      }
    }
  }
  return { runs: done.length, stopped: inRange.length - done.length, tests: [...by.values()].sort((a, b) => b.failed - a.failed || b.flaky - a.flaky || a.name.localeCompare(b.name)) };
}

/** 「7d」「24h」 in ms; null when it is neither. */
export function sinceMs(text) {
  const m = /^(\d+)([dh])$/.exec(text);
  return m ? Number(m[1]) * (m[2] === "d" ? 24 : 1) * 3_600_000 : null;
}

// ---- this folder

const git = (repo, ...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).replace(/\n$/, "");

/** What dirProblem asks about `repo` (a worktree's top folder). */
export function lookAtDir(repo) {
  const [own, common] = git(repo, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir").split("\n");
  return {
    linked: resolve(own) !== resolve(common),
    branch: git(repo, "rev-parse", "--abbrev-ref", "HEAD"),
    dirty: git(repo, "status", "--porcelain", "--untracked-files=no").split("\n").filter(Boolean),
    dirName: basename(resolve(repo)),
  };
}

export const untrackedShots = (repo) => git(repo, "ls-files", "-z", "--others", "--exclude-standard", "--", SHOTS).split("\0").filter(Boolean);

/**
 * What tidying after a run touches. status: `git status --porcelain` entries of tracked files; untracked / before: the
 * untracked screenshots now and before the run. restore: changed in the working tree under studio/screenshots. remove:
 * untracked screenshots that were not there before (without that list, none). other: every other tracked change, which
 * is left as it is and reported.
 */
export function cleanupPlan({ status, untracked, before }) {
  const shot = (path) => path.startsWith(`${SHOTS}/`);
  const restore = [];
  const other = [];
  for (const entry of status) {
    const path = entry.slice(3);
    // A staged change is somebody's doing, not a run's.
    (entry[0] === " " && shot(path) ? restore : other).push(path);
  }
  const had = new Set(before);
  const remove = Array.isArray(before) ? untracked.filter((path) => shot(path) && !had.has(path)) : [];
  return { restore, remove, other };
}

/** Puts the screenshots a run wrote over back, deletes the ones it added; returns the other changed files. */
export function restoreShots(repo, before) {
  const status = git(repo, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=no").split("\0").filter(Boolean);
  const { restore, remove, other } = cleanupPlan({ status, untracked: untrackedShots(repo), before });
  // Exactly these paths, read from stdin (there can be more than a command line holds).
  if (restore.length) execFileSync("git", ["--literal-pathspecs", "checkout", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"], { cwd: repo, input: restore.join("\0"), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  for (const path of remove) rmSync(join(repo, path), { force: true });
  return other;
}

/** Adds to a line's `stopped` that files outside studio/screenshots were found changed. */
function noteOther(line, other) {
  if (!other.length) return;
  const said = `studio/screenshots 之外有文件被改了，没有动它们：${other.slice(0, 5).join("、")}${other.length > 5 ? ` 等 ${other.length} 个` : ""}`;
  line.stopped = line.stopped ? `${line.stopped}；${said}` : said;
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

// ---- the run

/** One command in studio/, its output passed on; its process tree is ended at `deadline`. */
function child(command, argv, { cwd, deadline, onText, shell = false }) {
  console.log(`\n> ${[command === process.execPath ? "node" : command, ...argv].join(" ")}`);
  return new Promise((done) => {
    const c = spawn(command, argv, { cwd, shell, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32") execFile("taskkill", ["/pid", String(c.pid), "/T", "/F"], { windowsHide: true }, () => undefined);
      else c.kill("SIGTERM");
    }, Math.max(0, deadline - Date.now()));
    for (const [from, to] of [[c.stdout, process.stdout], [c.stderr, process.stderr]]) {
      from.setEncoding("utf8");
      from.on("data", (text) => {
        to.write(text);
        onText?.(text);
      });
    }
    const end = (code) => {
      clearTimeout(timer);
      c.stdout.destroy();
      c.stderr.destroy();
      done({ code, timedOut });
    };
    c.on("error", () => end(null));
    c.on("close", end);
    // A program a test left running keeps the pipes open, and "close" would never come.
    c.on("exit", (code) => setTimeout(() => end(code), 10_000).unref());
  });
}

/** As release.mjs ensureDeps (the same stamp): installed again only when package-lock.json changed. */
async function ensureDeps(studio, deadline) {
  const stamp = join(studio, "node_modules", ".amo-lock-sha");
  const sha = createHash("sha256").update(readFileSync(join(studio, "package-lock.json"))).digest("hex");
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === sha) return null;
  const res = await child("npm ci", [], { cwd: studio, deadline, shell: true });
  if (res.code === 0) writeFileSync(stamp, sha);
  return res;
}

/** master checked out here and the full run; what laneLine needs beyond the commit. */
async function runMaster(repo, timeoutMin) {
  const studio = join(repo, "studio");
  const reportFile = join(studio, "test-results", "e2e-report.json");
  const deadline = Date.now() + timeoutMin * 60_000;
  // A build that fails leaves Playwright out: the last run's report must not pass for this one's.
  rmSync(reportFile, { force: true });
  // The record of runs (e2e-runs.mjs) tells the lane's apart; e2e-full keeps what it finds.
  process.env.AMO_E2E_KIND = "lane";
  const deps = await ensureDeps(studio, deadline);
  if (deps && deps.code !== 0) return { exit: deps.code, step: "npm ci", timedOut: deps.timedOut };
  let step = null;
  let noWait = false;
  let carry = "";
  const res = await child(process.execPath, ["scripts/e2e-full.mjs", "--no-wait"], {
    cwd: studio,
    deadline,
    onText: (t) => {
      step = lastStep(carry + t, step);
      noWait ||= NO_WAIT.test(carry + t);
      carry = (carry + t).slice(-300);
    },
  });
  return { exit: res.code, step, noWait, timedOut: res.timedOut, report: readJson(reportFile) };
}

/** --if-due. Returns the exit code. */
export async function ifDue({ repo = REPO, file = laneFile(), e2eLock = E2E_LOCK_PATH, quietMin = QUIET_MIN, retryAfterMin = RETRY_AFTER_MIN, timeoutMin = TIMEOUT_MIN, dirOk = false, log = console.log, now = () => Date.now() } = {}) {
  let gitDir;
  try {
    gitDir = git(repo, "rev-parse", "--absolute-git-dir");
  } catch {
    log("车道没跑：这里不是 git 目录");
    return 0;
  }
  const lockFile = join(gitDir, "amo-e2e-lane.lock");
  // { sha, at }: the last commit run to the end; stopped: { sha, at } of a run since that did not finish.
  const stateFile = join(gitDir, "amo-e2e-lane.json");
  const runningFile = join(gitDir, "amo-e2e-lane-running.json");
  const noteState = (line) => writeFileSync(stateFile, JSON.stringify(line.stopped ? { ...readJson(stateFile), stopped: { sha: line.sha, at: now() } } : { sha: line.sha, at: now() }));
  if (heldBy(lockFile)) return 0;
  const release = await takeE2eLock({ dir: repo, path: lockFile, wait: false, log: () => {} });
  try {
    const place = () => ({ ...lookAtDir(repo), dirOk });

    // A run that never got to its end (killed): its marker is still there and nobody holds the lane's lock. Only then is
    // anything put back, and before the check for uncommitted changes below: they are that run's.
    const left = readJson(runningFile);
    if (left && !dirProblem({ ...place(), dirty: [] })) {
      const line = laneLine({ sha: left.sha, subject: left.subject, startedAt: left.startedAt, ms: 0, stopped: "进程被停掉了，没跑完" });
      noteOther(line, restoreShots(repo, left.untracked));
      appendLane(file, line);
      noteState(line);
      rmSync(runningFile, { force: true });
      log(`车道上一次（${left.sha.slice(0, 8)}）没跑完，记下了`);
    }

    const tip = git(repo, "rev-parse", "master");
    // When master last moved: a commit written long before it was merged is older than the move.
    const moved = /@\{(\d+)\}/.exec(git(repo, "log", "-g", "-1", "--date=unix", "--format=%gd", "refs/heads/master"))?.[1];
    const movedAt = Math.max(Number(git(repo, "log", "-1", "--format=%ct", tip)), Number(moved ?? 0)) * 1000;
    const state = readJson(stateFile);
    if (notDue({ tip, lastRan: state?.sha, stopped: state?.stopped, now: now(), retryAfter: retryAfterMin * 60_000, quietFor: now() - movedAt, quietNeeded: quietMin * 60_000, e2eBusy: Boolean(heldBy(e2eLock)) })) return 0;
    const problem = dirProblem(place());
    if (problem) {
      log(`车道没跑：${problem}`);
      return 0;
    }

    const startedAt = now();
    const untracked = untrackedShots(repo);
    let subject = git(repo, "log", "-1", "--format=%s", tip);
    let sha = tip;
    const mark = () => writeFileSync(runningFile, JSON.stringify({ sha, subject, startedAt, untracked }));
    mark();
    let result;
    try {
      git(repo, "checkout", "-q", "--detach", "master");
      sha = git(repo, "rev-parse", "HEAD");
      subject = git(repo, "log", "-1", "--format=%s");
      mark();
      log(`车道开跑：master ${sha.slice(0, 8)} ${subject}`);
      result = await runMaster(repo, timeoutMin);
    } catch (err) {
      result = { stopped: firstLine(err.stderr || err.message) };
    }
    if (lockedOut(result)) {
      restoreShots(repo, untracked);
      rmSync(runningFile, { force: true });
      log("别的目录抢先占了 e2e 锁，这次不算，下一分钟再看");
      return 0;
    }
    const line = laneLine({ sha, subject, startedAt, ms: now() - startedAt, timeoutMin, ...result });
    let tidied = false;
    try {
      noteOther(line, restoreShots(repo, untracked));
      tidied = true;
    } catch (err) {
      // The marker stays: the next minute tries again.
      line.stopped = [line.stopped, `还原截图没成：${firstLine(err.stderr || err.message)}`].filter(Boolean).join("；");
    }
    appendLane(file, line);
    noteState(line);
    if (tidied) rmSync(runningFile, { force: true });
    // The 值守 item keeps the last line as the run's summary.
    for (const f of line.failed) log(`挂：${f}`);
    for (const f of line.flaky) log(`重试才过：${f}`);
    log(`车道 ${sha.slice(0, 8)}：${line.stopped ? `没跑完：${line.stopped}` : counts(line)}，用时 ${minutesOf(line.ms)}`);
    return line.stopped ? 1 : 0;
  } finally {
    release();
  }
}

export async function main(argv, log = console.log) {
  const { values } = parseArgs({
    args: argv,
    options: { "if-due": { type: "boolean" }, "dir-ok": { type: "boolean" }, quiet: { type: "string" }, "retry-after": { type: "string" }, timeout: { type: "string" }, since: { type: "string" }, file: { type: "string" } },
  });
  const number = (name, otherwise) => {
    if (values[name] === undefined) return otherwise;
    const n = Number(values[name]);
    if (!values[name].trim() || !Number.isFinite(n) || n < 0) throw new Error(`--${name} 要写分钟数`);
    return n;
  };
  const file = values.file ?? laneFile();
  if (values["if-due"]) {
    try {
      setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // Not allowed here: run as it is.
    }
    return ifDue({ file, quietMin: number("quiet", QUIET_MIN), retryAfterMin: number("retry-after", RETRY_AFTER_MIN), timeoutMin: number("timeout", TIMEOUT_MIN), dirOk: values["dir-ok"] ?? false, log });
  }
  const lines = readLane(file);
  if (!lines.length) {
    log(`车道还没有记录（${file}）`);
    return 0;
  }
  if (values.since === undefined) {
    for (const l of formatRuns(lines)) log(l);
    return 0;
  }
  const span = sinceMs(values.since);
  if (span === null) throw new Error("--since 写成 7d 或 24h");
  const sum = summarize(lines, Date.now() - span);
  log(`最近 ${values.since}：跑完 ${sum.runs} 次，没跑完 ${sum.stopped} 次`);
  if (!sum.tests.length) log("没有挂过、也没有重试过的用例");
  for (const t of sum.tests) log(`  挂 ${t.failed} 次，重试才过 ${t.flaky} 次  ${t.name}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (err) => {
      console.error(err.message);
      process.exitCode = 1;
    },
  );
}
