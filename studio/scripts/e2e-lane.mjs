#!/usr/bin/env node
// The full e2e run's own lane on master (2026-12-08, R4-33, plans/e2e-lane.md). Step one only kept a record; since
// R5-16 (2026-12-09, plans/done/e2e-flow.md) it is also the gate before packaging: release.mjs auto --if-due --lane-dir reads
// laneVerdict() of the master it is about to build and builds only on one that passed.
//
//   node scripts/e2e-lane.mjs --if-due [--quiet 10] [--retry-after 30] [--timeout 50] [--dir-ok]   值守, every minute
//   npm run e2e:lane [-- --since 7d]                                      the last 10 runs, or a summary by test
//   node scripts/e2e-lane.mjs --accept <sha> --why "<原因>"               counts that commit as passed (值守, after
//                                                                         checking a failure is not that commit's)
//   (--file <lane.jsonl> in all: another record file)
//
// --if-due says nothing unless it runs. A master whose commits since the last commit run here only change what ships
// nothing (documents, change notes, screenshots: docsOnly) or are release commits is not run: it takes that run's result
// (a line with `inherited`), at once. Otherwise it runs when master's tip was not run here yet, master has been quiet for --quiet
// minutes (not at all once 发布打包 was clicked: R6-13), no folder runs e2e and the last lane run is over. It then checks that this folder may be moved (a linked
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
/**
 * Minutes master has to be quiet. 30 in step one, when sessions still ran the full set themselves; 10 since it is the gate
 * before packaging (R5-16): master was quiet 10 minutes plus a run 8–16 times a day from 12-07 to 12-09, 30 minutes plus
 * a run only 3–4 times (plans/done/e2e-flow.md), fewer than the day's test packages.
 */
export const QUIET_MIN = 10;
/** Minutes before a commit whose run did not finish is run again (R4-33 主导, plans/e2e-lane.md). */
export const RETRY_AFTER_MIN = 30;
/** Minutes a run may take: under the 值守 item's 3600 s, so that this script ends it and can still record why. */
export const TIMEOUT_MIN = 50;

export const laneFile = (env = process.env) => join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "amo-dev", "e2e", "lane.jsonl");

// ---- whether to run

const NOT_QUIET = "master 还没安静够";

/**
 * 发布打包 clicked (R6-13, 2026-12-14, the user: 点了发布打包，车道也不等 10 分钟安静): when 问题页's request was made (ms),
 * the one release.mjs auto --if-due goes by (a click in the 工作台 is passed on to it there), read the same way, with
 * this machine's platform login. It is cleared when the build went out. null without one, and when it cannot be read
 * (no login, the server out of reach): then master is waited on as before. Never throws.
 */
export async function releaseRequestedAt({ account = platformAccount, fetch: f = fetch, timeoutMs = 10_000 } = {}) {
  try {
    const a = await account();
    if (!a?.server || !a.key) return null;
    // after: no issues, only how the release stands (as release.mjs asks).
    const res = await f(`${a.server}/api/issues?after=1000000000000`, { headers: { authorization: `Bearer ${a.key}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const at = (await res.json())?.release?.requestedAt;
    return typeof at === "number" && Number.isFinite(at) && at > 0 ? at : null;
  } catch {
    return null;
  }
}

async function platformAccount() {
  const { readAccount } = await import("@amo-studio/account");
  return readAccount();
}

/**
 * Why not to run now, or null to run. quietFor / quietNeeded / retryAfter in ms; stopped: the last run that did not
 * finish ({ sha, at }), which holds back its own commit only.
 */
export function notDue({ tip, lastRan, stopped, now, retryAfter, quietFor, quietNeeded, e2eBusy, laneBusy, requested = false }) {
  if (laneBusy) return "车道上一次还在跑";
  if (tip === lastRan) return "master 这个提交跑过了";
  if (stopped?.sha === tip && now - stopped.at < retryAfter) return "这个提交上次没跑完，还没到再试的时间";
  if (!requested && quietFor < quietNeeded) return NOT_QUIET;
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

/**
 * A path whose change cannot change what e2e runs (R5-16): documents (any .md: plans, CHANGELOG.md, README.md), the
 * change notes in changes/, and screenshots, which e2e writes and never reads (no spec compares with one). Not anything
 * else outside studio/ (.github, the root package.json): only what is certain.
 */
export function docsOnly(path) {
  return /\.md$/i.test(path) || /(^|\/)changes\//.test(path) || /^(studio\/(plans|docs|screenshots)|docs)\//.test(path);
}

/**
 * Whether the commits after a run change nothing it ran (R5-16): each one a release commit (its version numbers, its
 * CHANGELOG sections; 12-09: 2 of the lane's 5 runs that had one before them came right after one) or one changing only
 * docsOnly paths. commits: { subject, parents, files }. None, a merge or a commit without files: no (look again by running).
 */
export function shipsNothing(commits) {
  return commits.length > 0 && commits.every((c) => c.parents === 1 && (/^chore\(release\)/.test(c.subject) || (c.files.length > 0 && c.files.every(docsOnly))));
}

// ---- a run's line

export const firstLine = (text) => String(text ?? "").replace(/\x1b\[[0-9;]*m/g, "").trim().split(/\r?\n/)[0].slice(0, 200);

/** 「文件:行 标题」 */
const nameOf = (t) => `${t.file}${t.line ? `:${t.line}` : ""} ${t.title}`;

/**
 * Where each test of failed / flaky failed (R6-7, 2026-12-13): { test: its entry there, where: 「e2e/studio/a.spec.ts:322」
 * or null, message: the error's first lines }. Beside the two lists, not in them: e2e-related, relay-e2e and the gate
 * read their entries as they are. Lines from before have none.
 */
const whereOf = (tests) => tests.filter((t) => t.failure && (t.status === "unexpected" || t.status === "flaky")).map((t) => ({ test: nameOf(t), ...t.failure }));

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
  const where = whereOf(tests);
  if (where.length) line.where = where;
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

// ---- the gate (R5-16)

/** Verdicts release.mjs builds on. */
export const PASSING = ["passed", "accepted"];

/**
 * What the record says of one commit: passed / failed (the last finished run of it, its own or inherited), accepted
 * (--accept: passed whatever ran), stopped (not finished once: the lane tries again), broken (not finished twice or more:
 * someone has to look), running (`running`: the lane runs it now), none. line: the line it goes by.
 */
export function verdictOf(lines, sha, { running = false } = {}) {
  const own = lines.filter((l) => l.sha === sha);
  const accepted = own.findLast((l) => l.accepted);
  if (accepted) return { state: "accepted", line: accepted };
  const done = own.findLast((l) => !l.stopped);
  if (done) return { state: done.failed.length ? "failed" : "passed", line: done };
  if (running) return { state: "running", line: null };
  const stopped = own.filter((l) => l.stopped);
  if (stopped.length) return { state: stopped.length > 1 ? "broken" : "stopped", line: stopped.at(-1), times: stopped.length };
  return { state: "none", line: null };
}

/** The last commit whose verdict passed, before `sha`'s lines (the start of the range a failure came in). */
export function lastPassed(lines, sha) {
  const first = lines.findIndex((l) => l.sha === sha);
  const before = first < 0 ? lines : lines.slice(0, first);
  for (const l of [...before].reverse()) if (l.sha !== sha && PASSING.includes(verdictOf(before, l.sha).state)) return l.sha;
  return null;
}

/**
 * laneVerdict(sha) for release.mjs: the record (`file`) and the lane folder's markers (`laneDir`: a run going on is its
 * running marker with the lane's lock held). Throws when laneDir is not a git folder.
 */
export function laneVerdict(sha, { laneDir, file = laneFile() }) {
  const gitDir = git(laneDir, "rev-parse", "--absolute-git-dir");
  const running = readJson(join(gitDir, "amo-e2e-lane-running.json"));
  return verdictOf(readLane(file), sha, { running: running?.sha === sha && Boolean(heldBy(join(gitDir, "amo-e2e-lane.lock"))) });
}

/** What the gate says of a verdict that does not pass: for 问题页 (failed, broken) or while it waits. */
export function verdictText(v, sha) {
  const at = v.line ? `（车道 ${when(v.line.startedAt)}）` : "";
  const short = sha.slice(0, 8);
  switch (v.state) {
    case "failed":
      return `全量 e2e 在 ${short} 上挂了 ${v.line.failed.length} 条：${v.line.failed.slice(0, 3).join("；")}${v.line.failed.length > 3 ? " 等" : ""}${at}${v.line.from ? `，上一个过了的是 ${v.line.from.slice(0, 8)}` : ""}`;
    case "broken":
      return `车道在 ${short} 上 ${v.times} 次都没跑完：${v.line.stopped}${at}`;
    case "stopped":
      return `等车道再跑 ${short}：上次没跑完（${v.line.stopped}）`;
    case "running":
      return `等车道跑完 ${short}`;
    default:
      return `等车道跑 ${short}`;
  }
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

/** Under a test of a run: where it failed and the error's first lines (R6-7); nothing for runs from before. */
const placeLines = (l, test) => {
  const w = l.where?.find((x) => x.test === test);
  if (!w) return [];
  return [`      在 ${w.where ?? "（没有位置）"}`, ...(w.message ? w.message.split("\n").map((m) => `        ${m}`) : [])];
};

/** The last `n` runs, newest first; a commit counted as passed (--accept) or taking an earlier run's result says so. */
export function formatRuns(lines, n = 10) {
  return lines.slice(-n).reverse().flatMap((l) => {
    const result = l.accepted ? `放行：${l.accepted}` : counts(l);
    const what = l.inherited ? `没跑，照 ${l.inherited.slice(0, 8)} 记：${result}` : l.stopped ? `没跑完：${l.stopped}` : result;
    return [
      `${when(l.startedAt)}  ${l.sha.slice(0, 8)}  ${what}${l.ms ? `，用时 ${minutesOf(l.ms)}` : ""}  ${l.subject}`,
      // Copies: the run they come from shows them.
      ...(l.accepted || l.inherited ? [] : [...l.failed.flatMap((f) => [`    挂：${f}`, ...placeLines(l, f)]), ...l.flaky.flatMap((f) => [`    重试才过：${f}`, ...placeLines(l, f)])]),
      ...(l.from && l.failed.length && !l.accepted && !l.inherited ? [`    从上一个过了的 ${l.from.slice(0, 8)} 到这里的提交里找`] : []),
    ];
  });
}

/**
 * The runs started at `from` or later, by test: how often each failed and passed only on a retry. A test is its file and
 * title (its line moves between commits). Runs that did not finish are counted apart, their tests left out; so are
 * the lines that are no run (inherited, accepted).
 */
export function summarize(lines, from = 0) {
  const inRange = lines.filter((l) => l.startedAt >= from && !l.inherited && !l.accepted);
  const done = inRange.filter((l) => !l.stopped);
  const by = new Map();
  for (const l of done) {
    for (const [list, key] of [[l.failed, "failed"], [l.flaky, "flaky"]]) {
      for (const entry of list) {
        const name = entry.replace(/^(\S+?):\d+ /, "$1 ");
        const cur = by.get(name) ?? { name, failed: 0, flaky: 0 };
        cur[key] += 1;
        // Where it failed, how often (R6-7); a test without any (runs from before) has no places.
        const where = l.where?.find((x) => x.test === entry)?.where;
        if (where) cur.places = { ...cur.places, [where]: (cur.places?.[where] ?? 0) + 1 };
        by.set(name, cur);
      }
    }
  }
  const others = lines.filter((l) => l.startedAt >= from);
  return { runs: done.length, stopped: inRange.length - done.length, inherited: others.filter((l) => l.inherited).length, accepted: others.filter((l) => l.accepted && !l.inherited).length, tests: [...by.values()].sort((a, b) => b.failed - a.failed || b.flaky - a.flaky || a.name.localeCompare(b.name)) };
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

/**
 * The commits after `from` up to `to`, as shipsNothing takes them; null when `from` is not an ancestor of `to` (master
 * rewritten), or there are more than `max` (just run).
 */
export function commitsBetween(repo, from, to, max = 200) {
  try {
    git(repo, "merge-base", "--is-ancestor", from, to);
  } catch {
    return null;
  }
  const shas = git(repo, "rev-list", `--max-count=${max + 1}`, `${from}..${to}`).split("\n").filter(Boolean);
  if (shas.length > max) return null;
  return shas.map((c) => {
    const [parents, subject] = git(repo, "log", "-1", "--format=%P%x09%s", c).split("\t");
    // -z: paths as they are (otherwise quoted when not ASCII). A merge lists nothing here: shipsNothing says no to it.
    const files = git(repo, "diff-tree", "-z", "--no-commit-id", "--name-only", "-r", "--no-renames", c).split("\0").filter(Boolean);
    return { sha: c, subject, parents: parents.split(" ").filter(Boolean).length, files };
  });
}

export const untrackedShots = (repo) => git(repo, "ls-files", "-z", "--others", "--exclude-standard", "--", SHOTS).split("\0").filter(Boolean);

/**
 * What tidying after a run touches. status: `git status --porcelain` entries of tracked files; untracked / before: the
 * untracked screenshots now and before the run. restore: changed in the working tree under studio/screenshots. remove:
 * untracked screenshots that were not there before (without that list, none). other: every other tracked change, which
 * is left as it is and reported. keep: paths changed before the run (relay-e2e.mjs, in a checkout someone works in),
 * not touched.
 */
export function cleanupPlan({ status, untracked, before, keep = [] }) {
  const shot = (path) => path.startsWith(`${SHOTS}/`);
  const restore = [];
  const other = [];
  for (const entry of status) {
    const path = entry.slice(3);
    if (keep.includes(path)) continue;
    // A staged change is somebody's doing, not a run's.
    (entry[0] === " " && shot(path) ? restore : other).push(path);
  }
  const had = new Set(before);
  const remove = Array.isArray(before) ? untracked.filter((path) => shot(path) && !had.has(path)) : [];
  return { restore, remove, other };
}

/** Puts the screenshots a run wrote over back, deletes the ones it added; returns the other changed files. */
export function restoreShots(repo, before, keep = []) {
  const status = git(repo, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=no").split("\0").filter(Boolean);
  const { restore, remove, other } = cleanupPlan({ status, untracked: untrackedShots(repo), before, keep });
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
export async function ifDue({ repo = REPO, file = laneFile(), e2eLock = E2E_LOCK_PATH, quietMin = QUIET_MIN, retryAfterMin = RETRY_AFTER_MIN, timeoutMin = TIMEOUT_MIN, dirOk = false, log = console.log, now = () => Date.now(), requested = async () => null } = {}) {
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
    // Only documents or release commits since the last run (R5-16): its result, now, without waiting to be quiet.
    const base = state?.sha && tip !== state.sha ? verdictOf(readLane(file), state.sha) : null;
    if (base?.line && ["passed", "failed", "accepted"].includes(base.state)) {
      const between = commitsBetween(repo, state.sha, tip);
      if (between && shipsNothing(between)) {
        const b = base.line;
        const line = { sha: tip, subject: git(repo, "log", "-1", "--format=%s", tip), startedAt: now(), ms: 0, passed: b.passed, failed: b.failed, flaky: [], skipped: b.skipped, stopped: null, inherited: b.inherited ?? state.sha, ...(b.accepted ? { accepted: b.accepted } : {}), ...(b.from ? { from: b.from } : {}) };
        appendLane(file, line);
        noteState(line);
        log(`车道 ${tip.slice(0, 8)}：从 ${state.sha.slice(0, 8)} 起 ${between.length} 个提交只改了文档或是发布提交，没跑，照 ${line.inherited.slice(0, 8)} 的结果记（${b.accepted ? `放行：${b.accepted}` : counts(b)}）`);
        return 0;
      }
    }
    const due = { tip, lastRan: state?.sha, stopped: state?.stopped, now: now(), retryAfter: retryAfterMin * 60_000, quietFor: now() - movedAt, quietNeeded: quietMin * 60_000, e2eBusy: Boolean(heldBy(e2eLock)) };
    let why = notDue(due);
    // Only waiting for quiet: 发布打包 clicked skips that (R6-13). The server is asked only then, not every minute.
    if (why === NOT_QUIET) {
      const at = await requested();
      if (at) {
        why = notDue({ ...due, requested: true });
        if (!why) log(`车道：人点了发布打包（${new Date(at).toLocaleTimeString("zh-CN", { hour12: false })}），不等 master 安静，现在就跑 ${tip.slice(0, 8)}`);
      }
    }
    if (why) return 0;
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
    // Where to look for what broke (R5-16): the commits after the last one that passed.
    const from = line.failed.length ? lastPassed(readLane(file), sha) : null;
    if (from) line.from = from;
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

/**
 * --accept <sha> --why "<原因>" (R5-16): a commit whose failure 值守 found is not its own (both reruns passed, issues-duty.md)
 * counts as passed, and packaging goes on. One line with `accepted`; the counts of its last run kept for the record.
 */
export function accept({ sha, why, repo = REPO, file = laneFile(), log = console.log, now = Date.now() }) {
  if (!why?.trim()) throw new Error('放行要写原因：--why "<原因>"');
  let full;
  try {
    full = git(repo, "rev-parse", "--verify", "--quiet", `${sha}^{commit}`);
  } catch {
    throw new Error(`没有这个提交：${sha}`);
  }
  const v = verdictOf(readLane(file), full);
  const ran = v.line && !v.line.accepted ? v.line : null;
  appendLane(file, { sha: full, subject: git(repo, "log", "-1", "--format=%s", full), startedAt: now, ms: 0, passed: ran?.passed ?? 0, failed: ran?.failed ?? [], flaky: [], skipped: ran?.skipped ?? 0, stopped: null, accepted: why.trim(), ...(ran?.from ? { from: ran.from } : {}) });
  log(`放行了 ${full.slice(0, 8)}（车道上原来是：${{ passed: "过了", failed: `挂了 ${ran?.failed.length ?? 0} 条`, stopped: "没跑完", broken: "几次都没跑完", running: "在跑", none: "还没跑", accepted: "已经放行过" }[v.state]}）：打包当它过了`);
  return 0;
}

export async function main(argv, log = console.log) {
  const { values } = parseArgs({
    args: argv,
    options: { "if-due": { type: "boolean" }, "dir-ok": { type: "boolean" }, quiet: { type: "string" }, "retry-after": { type: "string" }, timeout: { type: "string" }, since: { type: "string" }, file: { type: "string" }, accept: { type: "string" }, why: { type: "string" } },
  });
  if (values.accept !== undefined) return accept({ sha: values.accept, why: values.why, file: values.file ?? laneFile(), log });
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
    return ifDue({ file, quietMin: number("quiet", QUIET_MIN), retryAfterMin: number("retry-after", RETRY_AFTER_MIN), timeoutMin: number("timeout", TIMEOUT_MIN), dirOk: values["dir-ok"] ?? false, log, requested: releaseRequestedAt });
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
  log(`最近 ${values.since}：跑完 ${sum.runs} 次，没跑完 ${sum.stopped} 次${sum.inherited ? `，只改文档或发布、没跑 ${sum.inherited} 次` : ""}${sum.accepted ? `，放行 ${sum.accepted} 次` : ""}`);
  if (!sum.tests.length) log("没有挂过、也没有重试过的用例");
  for (const t of sum.tests) {
    log(`  挂 ${t.failed} 次，重试才过 ${t.flaky} 次  ${t.name}`);
    if (t.places) log(`      挂在：${Object.entries(t.places).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([w, n]) => `${w}${n > 1 ? ` ×${n}` : ""}`).join("、")}`);
  }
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
