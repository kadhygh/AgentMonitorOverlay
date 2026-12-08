import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import { processDetail, type ProcessDetail } from "@amo-studio/locate/processes";
import { clearHostLock, databaseHeld, endHost, hostEndText, lookAtHost, readHostJson, readHostLock, type HostLook } from "@amo-studio/locate/studio-host";
import { pidAlive } from "./running.js";
import type { StudioHealth } from "./system.js";
import type { HostActionResult, StudioHostView } from "./view.js";

// 后台 (R4-12, 2026-12-08, the user: 「我觉得我们的amo平台或者我们开始的loading页面应该能有host的管理功能」): how Studio's Host
// stands, from what Studio leaves in its data dir (host.lock, host.json, host-owner.json, host.log) and from Windows, and
// the two things the person can do about one that is stuck. Nothing here asks anything new of Studio, so an older one is
// seen too; what it does not say is null, shown as 不知道. Windows is asked (half a second) only when the Host does not
// answer while its lock's process lives.

/** Not answering for this long reads 没有反应 and can be ended: a Host may be busy for some seconds (10-27: a busy one taken for dead cut its sessions). */
const SILENT_MS = 30_000;
/** No new step of its start for this long: the same as the 启动窗口's. */
const START_STALL_MS = 90_000;
/** What Windows said of a process stays true while it lives; anything less certain is asked again sooner. */
const LOOK_KEPT_MS = { running: 60_000, other: 10_000 };

/** The end of a file, from a line's beginning; `cut`: there is more before it. Null when it cannot be read. */
export function tail(file: string, max: number): { text: string; size: number; cut: boolean } | null {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const { size } = fstatSync(fd);
    const buf = Buffer.alloc(Math.min(size, max));
    const read = readSync(fd, buf, 0, buf.length, size - buf.length);
    const cut = size > buf.length;
    const bytes = buf.subarray(0, read);
    // The first line of a cut piece is half of one: an email or a token cut in two would not be recognised (log-pack.ts).
    return { text: (cut ? bytes.subarray(bytes.indexOf(10) + 1 || read) : bytes).toString("utf8"), size, cut };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

export interface HostStart {
  pid: number;
  /** The last step it said; null: a Studio from before 2026-12-04 says none. */
  step: string | null;
  label: string | null;
  /** When its last line about the start was written (ms, host.log's local time). */
  at: number | null;
}

/** The last start in host.log that has not come to 「listening」, or null. */
export function lastStart(log: string): HostStart | null {
  let start: HostStart | null = null;
  for (const line of log.split(/\r?\n/)) {
    const m = /^(?:(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) )?(AMO Studio Host .*|Host start: .*)$/.exec(line);
    if (!m) continue;
    const at = m[1] ? Date.parse(m[1].replace(" ", "T")) || null : null;
    const pid = /^AMO Studio Host \S+ starting \(pid (\d+)[,)]/.exec(m[2]!)?.[1];
    const step = /^Host start: (.*) \((\w+), \+/.exec(m[2]!);
    if (pid) start = { pid: Number(pid), step: null, label: null, at };
    else if (step && start) start = Object.assign(start, { label: step[1]!, step: step[2]!, at });
    else if (/^AMO Studio Host .*listening on /.test(m[2]!)) start = null;
  }
  return start;
}

const NOT_THERE: StudioHostView = { kind: "none", pid: null, name: null, version: null, since: null, sessions: null, dataDir: null, step: null, silentSince: null, staleLock: false, canEnd: false, whyNotEnd: null, canClear: false };

/** Before the first look. */
export const hostNotSeen = (dataDir: string | null): StudioHostView => ({ ...NOT_THERE, kind: dataDir ? "none" : "no-dir", dataDir });

export interface StudioHostOptions {
  ask?: (pid: number) => Promise<ProcessDetail | null | undefined>;
  silentMs?: number;
  startStallMs?: number;
}

export class StudioHostWatch {
  private silent: { pid: number; since: number } | null = null;
  private seen: { key: string; at: number; look: HostLook } | null = null;

  constructor(private readonly options: StudioHostOptions = {}) {}

  /** `health`: what the Host answered just now (studioHealth). */
  async look(dataDir: string | null, health: StudioHealth, fresh = false): Promise<StudioHostView> {
    if (!dataDir) return { ...NOT_THERE, kind: "no-dir" };
    const none = { ...NOT_THERE, dataDir };
    if (health.hostUp) {
      this.silent = null;
      const { pid, startedAt } = readHostJson(dataDir);
      return { ...none, kind: "ok", pid, since: startedAt, version: health.version, sessions: health.sessions };
    }
    const lock = readHostLock(dataDir);
    const starting = lastStart(tail(join(dataDir, "host.log"), 256 * 1024)?.text ?? "");
    const look = await this.ask(dataDir, lock ? `${dataDir}|${lock.pid}|${lock.mtime}` : null, fresh);
    if (look.kind === "none" || look.kind === "foreign") {
      this.silent = null;
      // Loading its program (tens of seconds in a fresh folder): the Host takes the lock only after that.
      if (starting && starting.pid !== lock?.pid && starting.at && Date.now() - starting.at < 10 * 60_000 && pidAlive(starting.pid))
        return { ...none, kind: "starting", pid: starting.pid, since: starting.at, step: starting.label, whyNotEnd: "后台刚开始载入，等它一会儿。" };
      const staleLock = lock !== null;
      return { ...none, kind: look.kind, pid: look.pid, name: look.name, staleLock, canClear: staleLock && !databaseHeld(dataDir) };
    }
    const base = { ...none, pid: look.pid, name: look.name, version: look.version, since: look.started };
    if (look.kind === "running" && readHostJson(dataDir).pid !== look.pid) {
      // host.json is written once it listens: until then it is starting.
      this.silent = null;
      const own = starting?.pid === look.pid ? starting : null;
      const stuck = !!own?.at && Date.now() - own.at >= (this.options.startStallMs ?? START_STALL_MS);
      const upgrading = mayUpgrade(dataDir, look.pid!, own);
      return {
        ...base,
        kind: "starting",
        step: own?.label ?? null,
        canEnd: stuck && !upgrading,
        whyNotEnd: upgrading ? "这一步可能正在备份或升级数据，中途结束可能弄坏数据，所以不能强制结束。等它做完。" : stuck ? null : "后台还在启动，等它一会儿。",
      };
    }
    if (this.silent?.pid !== look.pid) this.silent = { pid: look.pid!, since: Date.now() };
    const silentSince = this.silent!.since;
    if (look.kind === "unsure") return { ...base, kind: "unsure", silentSince, whyNotEnd: "核对不了这个进程是不是 AMO Studio 的后台，所以不能从这里结束它。请重启电脑再打开 Studio。" };
    const long = Date.now() - silentSince >= (this.options.silentMs ?? SILENT_MS);
    return { ...base, kind: long ? "silent" : "waiting", silentSince, canEnd: long, whyNotEnd: long ? null : "后台可能只是在忙，再等等看。" };
  }

  private async ask(dataDir: string, key: string | null, fresh: boolean): Promise<HostLook> {
    const seen = this.seen;
    if (!fresh && key && seen?.key === key && Date.now() - seen.at < (seen.look.kind === "running" ? LOOK_KEPT_MS.running : LOOK_KEPT_MS.other) && pidAlive(seen.look.pid!)) return seen.look;
    const look = await lookAtHost(dataDir, this.options.ask);
    this.seen = key ? { key, at: Date.now(), look } : null;
    return look;
  }

  /** 强制结束: `pid` is the one the person was shown and confirmed. Everything is looked at again; not certain, not ended. */
  async end(dataDir: string, pid: number, health: StudioHealth): Promise<HostActionResult> {
    if (health.hostUp) return { ok: false, message: "后台又有反应了，没有结束它。" };
    const now = await this.look(dataDir, health, true);
    if (now.kind === "none" || now.kind === "foreign") return { ok: true, message: "后台已经不在了，没有结束任何进程。" };
    if (now.pid !== pid) return { ok: false, message: `后台换了一个进程（现在是 ${now.pid}），没有结束它。` };
    if (!now.canEnd) return { ok: false, message: `没有结束后台：${now.whyNotEnd}` };
    let upgrading = false;
    const ended = await endHost(dataDir, {
      ask: async (p) => {
        const detail = await (this.options.ask ?? processDetail)(p);
        // Right before it is ended: a start that went on meanwhile may be at the upgrade now.
        upgrading = now.kind === "starting" && mayUpgrade(dataDir, p, lastStart(tail(join(dataDir, "host.log"), 256 * 1024)?.text ?? ""));
        return p !== pid || upgrading ? undefined : detail;
      },
    });
    if (upgrading) return { ok: false, message: "没有结束后台：它可能正在备份或升级数据。" };
    if (!ended.ok) return { ok: false, message: hostEndText(ended) };
    this.silent = null;
    return { ok: true, message: ended.pid ? `已结束后台（进程 ${ended.pid}）。Studio 还开着的话，它会自己重新启动后台；没开着就点「打开 Studio」。` : "后台已经不在了，没有结束任何进程。" };
  }

  /** 清掉失效的锁: only when its process is gone or another program's, and nothing has the database open. */
  async clear(dataDir: string, health: StudioHealth): Promise<HostActionResult> {
    const judged = readHostLock(dataDir);
    if (!judged) return { ok: true, message: "已经没有锁了。" };
    const now = await this.look(dataDir, health, true);
    if (!now.canClear) return { ok: false, message: now.staleLock ? "没有清掉：有程序正开着 Studio 的数据库。" : "没有清掉：不能确定没有后台在用这个数据目录。" };
    return clearHostLock(dataDir, judged) ? { ok: true, message: "已清掉失效的锁，可以打开 Studio 了。" } : { ok: false, message: "没有清掉：另一个后台刚刚用上了这个数据目录。" };
  }
}

/**
 * Whether a Host still starting may be copying or migrating the data. It says so itself (the step 「upgrade」) since 12-07;
 * before that the migration was part of 「database」, and before 12-04 no step was said. host-owner.json (12-08) tells a
 * Host that names the step.
 */
function mayUpgrade(dataDir: string, pid: number, start: HostStart | null): boolean {
  if (!start || start.pid !== pid || !start.step) return true;
  if (start.step === "upgrade") return true;
  if (start.step !== "load" && start.step !== "database") return false;
  try {
    return (JSON.parse(readFileSync(join(dataDir, "host-owner.json"), "utf8")) as { pid?: unknown }).pid !== pid;
  } catch {
    return true;
  }
}
