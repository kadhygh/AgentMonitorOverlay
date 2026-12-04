// One e2e run on this machine at a time (2026-12-04, R3-13). Each run's workers take their ports in their own slice of
// 47950–47999 (testkit workerPortRange, R3-8), but two runs from two folders have the same slices: a stand-in port, or a
// port a test lets go and takes again (nav-order.spec.ts), can be the other run's server. Until now each session looked
// for other folders' Playwright processes itself.
//
// The lock is a file in %TEMP% (amo-e2e.lock): the folder, the runner's pid and when it started. e2e/global-setup.ts
// takes it before the first test (so `npm run e2e`, `e2e:related --run` and a bare `npx playwright test` all wait) and
// lets it go at the end; a run that finds it held says who holds it and waits, or with AMO_E2E_LOCK=nowait (`npm run
// e2e -- --no-wait`) stops. A lock whose process is gone, or whose holder stopped touching it (every 30 s) for 3 min —
// a pid used again by another program — counts for nothing. vitest takes no lock: it runs in every folder all the time
// and 自动打包 runs it; its servers take a port that is free (EADDRINUSE: the next one), so they do not take a port in use.

import { closeSync, openSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const E2E_LOCK_PATH = join(tmpdir(), "amo-e2e.lock");
/** How often the holder touches the lock, and how long without that before it counts for nothing. */
export const BEAT_MS = 30_000;
export const STALE_MS = 3 * 60_000;

/** Whether a process with this pid runs (EPERM: it does, another user's). */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/** The lock's holder as written, with `text` (to tell it from a newer lock) and `touched` (ms); null when there is none. */
export function readHolder(path = E2E_LOCK_PATH) {
  let text;
  let touched;
  try {
    text = readFileSync(path, "utf8");
    touched = statSync(path).mtimeMs;
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
  let holder = {};
  try {
    holder = JSON.parse(text);
  } catch {
    // Being written this moment (it is written in one go, so rarely): its age decides.
  }
  return { ...holder, text, touched };
}

/** Why a holder counts for nothing, or null when it holds. */
export function staleReason(holder, now = Date.now(), alive = pidAlive) {
  if (Number.isInteger(holder.pid) && !alive(holder.pid)) return `进程 ${holder.pid} 已经不在了`;
  if (now - holder.touched > STALE_MS) return `${Math.round((now - holder.touched) / 60_000)} 分钟没有更新`;
  return null;
}

/** Who holds the lock now (a stale one is no one), for a word before the build: null when free. */
export function heldBy(path = E2E_LOCK_PATH) {
  const holder = readHolder(path);
  return holder && !staleReason(holder) && holder.pid !== process.pid ? holder : null;
}

/**
 * The scripts' --no-wait (npm run e2e -- --no-wait): taken out of `args` (Playwright does not know it) and passed on to
 * global-setup.ts as AMO_E2E_LOCK=nowait. Says before the build who runs e2e now; with --no-wait stops at once then.
 */
export function lockArgs(args, { env = process.env, log = console.log, path = E2E_LOCK_PATH } = {}) {
  const noWait = args.includes("--no-wait");
  const rest = args.filter((a) => a !== "--no-wait");
  if (noWait) env.AMO_E2E_LOCK = "nowait";
  const holder = heldBy(path);
  if (holder && (noWait || env.AMO_E2E_LOCK === "nowait")) return { args: rest, stop: `${describeHolder(holder)}。没有等（--no-wait），等它跑完再跑` };
  if (holder) log(`${describeHolder(holder)}：先构建，跑测试前等它跑完`);
  return { args: rest, stop: null };
}

const hhmm = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "?" : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** 「G:\…\studio 在跑 e2e（进程 123，13:46 开始）」 */
export function describeHolder(holder) {
  return `${holder.dir ?? "另一个目录"} 在跑 e2e（进程 ${holder.pid ?? "?"}，${hhmm(holder.startedAt)} 开始）`;
}

/** Takes away a stale lock, unless it was replaced meanwhile (another run took it over first: that one is put back). */
function removeStale(path, holder) {
  const aside = `${path}.${process.pid}.${Date.now()}.stale`;
  try {
    renameSync(path, aside);
  } catch (err) {
    if (err.code === "ENOENT") return;
    throw err;
  }
  let text = "";
  try {
    text = readFileSync(aside, "utf8");
  } catch {
    // gone: nothing to put back
  }
  if (text === holder.text) unlinkSync(aside);
  else renameSync(aside, path);
}

/** Writes the lock if nobody holds it; true when it did. */
function tryCreate(path, mine) {
  let fd;
  try {
    fd = openSync(path, "wx");
  } catch (err) {
    if (err.code === "EEXIST") return false;
    throw err;
  }
  try {
    writeSync(fd, JSON.stringify(mine));
  } finally {
    closeSync(fd);
  }
  return true;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Takes the lock for `dir`, waiting while another run holds it (or throwing at once with `wait: false`). Returns the
 * function that lets it go; meanwhile the lock is touched every BEAT_MS, and let go when the process exits.
 */
export async function takeE2eLock({ dir, path = E2E_LOCK_PATH, wait = true, pollMs = 5_000, log = console.log, now = () => Date.now(), alive = pidAlive } = {}) {
  const mine = { dir, pid: process.pid, startedAt: new Date(now()).toISOString() };
  let told = null;
  let toldAt = 0;
  for (;;) {
    if (tryCreate(path, mine)) break;
    const holder = readHolder(path);
    if (!holder) continue;
    const stale = staleReason(holder, now(), alive);
    if (stale) {
      log(`e2e 锁：${describeHolder(holder)}，但${stale}，不算数了`);
      removeStale(path, holder);
      continue;
    }
    const who = describeHolder(holder);
    if (!wait) throw new Error(`${who}。没有等（AMO_E2E_LOCK=nowait），等它跑完再跑`);
    if (who !== told || now() - toldAt >= 5 * 60_000) {
      log(who === told ? `还在等：${who}` : `${who}，等它跑完（本机同一时间只跑一套 e2e：几套抢同一段端口）`);
      told = who;
      toldAt = now();
    }
    await sleep(pollMs);
  }
  if (told) log("e2e 锁：轮到这里了，开跑");
  const mineText = JSON.stringify(mine);
  const ours = () => {
    try {
      return readFileSync(path, "utf8") === mineText;
    } catch {
      return false;
    }
  };
  const beat = setInterval(() => {
    if (!ours()) return;
    const t = new Date();
    try {
      utimesSync(path, t, t);
    } catch {
      // gone meanwhile
    }
  }, BEAT_MS);
  beat.unref?.();
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearInterval(beat);
    process.off("exit", release);
    if (!ours()) return;
    try {
      unlinkSync(path);
    } catch {
      // gone meanwhile
    }
  };
  process.on("exit", release);
  return release;
}
