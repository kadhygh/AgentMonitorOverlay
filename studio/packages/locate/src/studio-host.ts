import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isSurelyIt, killProcess, pidAlive, processDetail, waitForExit, type ProcessDetail } from "./processes.js";

// How the Host of a data dir stands, from outside it (R4-11, 2026-12-08): nothing there, running, or its pid now another
// program's — and ending one that does not answer, when the person asks. For the Host's own lock, Studio's shell (启动窗口,
// keepalive) and later AMO 平台 (R4-12): only Node and Windows, nothing of Electron or of the Host.
//
// A pid that lives was taken for the Host until now; Windows gives pids out again within seconds, and host.lock outlives a
// restart of the computer. What tells them apart: two processes never have one pid at the same moment, and the Host wrote
// the lock while it ran. So a process that started before the lock was written is the one that wrote it, and one that
// started after it is not. Two Hosts on one database is the worst that can happen: whatever is not certain is "unsure",
// and then nothing is taken over or ended.

/**
 * Who has the data dir, written by a Host once it has host.lock, and removed with it. Not in host.lock itself: an older
 * Studio reads a number there and takes a lock it cannot read for a stale one.
 */
export interface HostOwner {
  pid: number;
  exe: string;
  version: string;
  /** When the file was written, right after the lock (ISO). */
  at: string;
}

const ownerFile = (dataDir: string) => join(dataDir, "host-owner.json");
const lockFile = (dataDir: string) => join(dataDir, "host.lock");

export function writeHostOwner(dataDir: string, version: string): void {
  writeFileSync(ownerFile(dataDir), JSON.stringify({ pid: process.pid, exe: process.execPath, version, at: new Date().toISOString() } satisfies HostOwner));
}

export function removeHostOwner(dataDir: string): void {
  rmSync(ownerFile(dataDir), { force: true });
}

function readJson(file: string): Record<string, unknown> {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** host.lock: the pid in it and when it was written. */
export interface HostLock {
  pid: number;
  mtime: number;
}

export function readHostLock(dataDir: string): HostLock | null {
  try {
    const pid = Number(readFileSync(lockFile(dataDir), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? { pid, mtime: statSync(lockFile(dataDir)).mtimeMs } : null;
  } catch {
    return null;
  }
}

/** host.json, written once the Host listens: its pid, and when that was (ms); null where it does not say. */
export function readHostJson(dataDir: string): { pid: number | null; startedAt: number | null } {
  const { pid, startedAt } = readJson(join(dataDir, "host.json"));
  return { pid: typeof pid === "number" ? pid : null, startedAt: (typeof startedAt === "string" && Date.parse(startedAt)) || null };
}

/**
 * Whether a process has the database open. SQLite opens it without letting others delete or rename it, so renaming it to
 * its own name — which changes nothing — fails while one does. Windows only (elsewhere a rename always works).
 */
export function databaseHeld(dataDir: string): boolean {
  const db = join(dataDir, "studio.db");
  try {
    renameSync(db, db);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

export interface HostLook {
  /**
   * none: no lock, or its process is gone. running: the lock's process is the Host. foreign: the pid is another program's
   * now, the Host is gone. unsure: a process has the pid, and it cannot be told whether it is the Host.
   */
  kind: "none" | "running" | "foreign" | "unsure";
  pid: number | null;
  /** The exe's name of what has the pid now. */
  name: string | null;
  /** running: the Host's version, when known, and when its process started (ms). */
  version: string | null;
  started: number | null;
}

const NOTHING: HostLook = { kind: "none", pid: null, name: null, version: null, started: null };

/** Studio starts its Host as `<exe> …/packages/host/dist/bin.js`. */
const isHostCommand = (line: string | null) => !!line && /[\\/]host[\\/]dist[\\/]bin\.js/i.test(line);

/**
 * A process that started later than this after the lock was written did not write it. Some room, not a second: the two
 * times come from a clock Windows may set right meanwhile (a Studio started with the computer).
 */
const LATER_MS = 60_000;

/** The decision alone: `at`, when the Host last is known to have run; `held`, whether the database is open somewhere. */
export function judgeHost(at: number, owner: HostOwner | null, p: ProcessDetail, held: () => boolean): HostLook["kind"] {
  if (!p.started) return "unsure";
  if (p.started <= at + 1000) {
    const it = owner ? isSurelyIt({ pid: owner.pid, exe: owner.exe, startedAt: at }, [p]) : isHostCommand(p.commandLine);
    return it ? "running" : "unsure";
  }
  return p.started > at + LATER_MS && !isHostCommand(p.commandLine) && !held() ? "foreign" : "unsure";
}

/** How the data dir's Host stands; whether it answers is hostAnswers'. About half a second when a process has the pid (Windows is asked). */
export async function lookAtHost(dataDir: string, ask: (pid: number) => Promise<ProcessDetail | null | undefined> = processDetail): Promise<HostLook> {
  const lock = readHostLock(dataDir);
  if (!lock) return NOTHING;
  if (!pidAlive(lock.pid)) return { ...NOTHING, pid: lock.pid };
  const p = await ask(lock.pid);
  if (p === null) return { ...NOTHING, pid: lock.pid };
  if (!p) return { ...NOTHING, kind: "unsure", pid: lock.pid };
  const said = readJson(ownerFile(dataDir));
  const owner = said.pid === lock.pid && typeof said.exe === "string" && typeof said.at === "string" ? (said as unknown as HostOwner) : null;
  const info = readJson(join(dataDir, "host.json"));
  // The Host's own times beside the file's: a data dir on another machine's disk has that machine's clock.
  const at = Math.max(lock.mtime, (owner && Date.parse(owner.at)) || 0, (info.pid === lock.pid && typeof info.startedAt === "string" && Date.parse(info.startedAt)) || 0);
  const kind = judgeHost(at, owner, p, () => databaseHeld(dataDir));
  // A Host from before host-owner.json: its version folder, when the platform installed it.
  const version = typeof owner?.version === "string" ? owner.version : (/[\\/](\d+\.\d+\.\d+)[\\/]/.exec(p.path ?? "")?.[1] ?? null);
  return { kind, pid: lock.pid, name: p.name || null, version: kind === "running" ? version : null, started: kind === "running" ? p.started : null };
}

/** Whether the Host in host.json answers within `timeoutMs` (GET /api/health needs no token). */
export async function hostAnswers(dataDir: string, timeoutMs: number): Promise<boolean> {
  const { url, pid } = readJson(join(dataDir, "host.json"));
  if (typeof url !== "string" || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(url)) return false;
  try {
    const res = await fetch(`${url.replace(/\/$/, "")}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const body = (await res.json()) as { pid?: unknown } | null;
    return res.ok && body?.pid === pid;
  } catch {
    return false;
  }
}

/** Removes a lock judged stale, unless another Host took the data dir meanwhile. */
export function clearHostLock(dataDir: string, judged: HostLock): boolean {
  const now = readHostLock(dataDir);
  if (now && (now.pid !== judged.pid || now.mtime !== judged.mtime)) return false;
  rmSync(lockFile(dataDir), { force: true });
  return true;
}

export type HostEnd =
  /** It is gone: ended now (`pid`), or it was already. */
  | { ok: true; pid: number | null }
  /** answers: it came back meanwhile, left alone. unsure: not certain it is the Host, left alone. still: it could not be ended. */
  | { ok: false; reason: "answers" | "unsure" | "still"; look: HostLook };

/**
 * Ends the Host of this data dir that does not answer. Only ever because the person asked (10-27: a busy Host taken for a
 * dead one was replaced, and its sessions were cut). Looked at again first; only its own process is ended, so Codex's
 * app-servers stay and the next Host takes them back.
 */
export async function endHost(dataDir: string, options: { answerMs?: number; exitMs?: number; ask?: (pid: number) => Promise<ProcessDetail | null | undefined> } = {}): Promise<HostEnd> {
  if (await hostAnswers(dataDir, options.answerMs ?? 3000)) return { ok: false, reason: "answers", look: NOTHING };
  const look = await lookAtHost(dataDir, options.ask);
  if (look.kind === "none" || look.kind === "foreign") return { ok: true, pid: null };
  if (look.kind === "unsure" || look.pid === process.pid) return { ok: false, reason: "unsure", look };
  killProcess(look.pid!);
  return (await waitForExit([look.pid!], options.exitMs ?? 10_000)).length ? { ok: false, reason: "still", look } : { ok: true, pid: look.pid };
}

/** 12-07 11:47. */
const when = (ms: number) => {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** The person's words for a Host that does not answer. */
export function hostLookText(look: HostLook): string {
  const pid = `进程 ${look.pid}`;
  switch (look.kind) {
    case "none":
      return "后台没有在运行。";
    case "running":
      return `后台在运行，但没有反应（${[pid, look.version ? `版本 ${look.version}` : "", look.started ? `${when(look.started)} 启动` : ""].filter(Boolean).join("，")}）。`;
    case "foreign":
      return `后台已经不在了：它原来的进程号 ${look.pid} 现在是别的程序${look.name ? `（${look.name}）` : ""}。`;
    case "unsure":
      return `核对不了${pid}${look.name ? `（${look.name}）` : ""}是不是 AMO Studio 的后台，所以不能从这里结束它。请重启电脑再打开 Studio。`;
  }
}

/** Why endHost left it, for the person. */
export function hostEndText(end: Extract<HostEnd, { ok: false }>): string {
  if (end.reason === "answers") return "后台又有反应了，没有结束它。";
  if (end.reason === "still") return `没能结束后台（进程 ${end.look.pid}）。请重启电脑再打开 Studio。`;
  return hostLookText(end.look);
}
