import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";

// What AMO asks Windows about processes: which run, whether a pid is still the one that was written down, ending one.
// Moved here from the platform (R4-11, 2026-12-08), so Studio's shell and its Host check a pid the way the platform does
// (R4-4); the platform uses it through its running.ts and system.ts as before.

export function powershell(): string {
  const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  const full = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return existsSync(full) ? full : "powershell.exe";
}

/** A running process: its exe's name, and the exe's path where Windows tells it (not of an elevated or a system one). */
export interface ProcessInfo {
  pid: number;
  name: string;
  path: string | null;
  /** When it started (ms); null where Windows does not say. */
  started: number | null;
}

// CIM, not Get-Process (2026-11-03): Get-Process's .Path opens every process and took 10.9 s here (the platform read
// 正在连接 that long after each login, and an install's clean-up would wait as long); Win32_Process gives the same
// list (compared: the same 107 paths) in under a second.
const LINE = "$($_.ProcessId)|$(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') })|$($_.Name)|$($_.ExecutablePath)";

/** Runs one line of PowerShell (also for the platform's 打包日志, R4-12); null when it could not be run, or took longer than `timeoutMs`. */
export function ask(script: string, timeoutMs?: number): Promise<string | null> {
  return new Promise((done) => {
    // One line on stdin, not an encoded command (10-28: an antivirus took encoded PowerShell in AMO for a trojan).
    // UTF-8, so folders with Chinese names come through.
    const child = spawn(powershell(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    const timer = timeoutMs ? setTimeout(() => (child.kill(), done(null)), timeoutMs) : null;
    const end = (out: string | null) => {
      if (timer) clearTimeout(timer);
      done(out);
    };
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
    child.on("error", () => end(null));
    child.on("close", () => end(out));
    child.stdin.on("error", () => undefined);
    child.stdin.end(`[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}\n`);
  });
}

/** The running processes; empty when Windows could not be asked. */
export async function runningProcesses(): Promise<ProcessInfo[]> {
  if (process.platform !== "win32") return [];
  return parseProcesses((await ask(`Get-CimInstance Win32_Process -Property ProcessId, Name, ExecutablePath, CreationDate -ErrorAction SilentlyContinue | ForEach-Object { "${LINE}" }`)) ?? "");
}

/** runningProcesses' lines, `pid|started|name|path` (no file name has a |). */
export function parseProcesses(out: string): ProcessInfo[] {
  return out.split(/\r?\n/).flatMap((l) => {
    const m = /^(\d+)\|([^|]*)\|([^|]*)\|(.*)$/.exec(l.trim());
    return m ? [{ pid: Number(m[1]), name: m[3]!, path: m[4]! || null, started: Date.parse(m[2]!) || null }] : [];
  });
}

/** One process with its command line (null where Windows does not tell it). */
export interface ProcessDetail extends ProcessInfo {
  commandLine: string | null;
}

/** What has this pid now: null when nothing does, undefined when Windows could not be asked. */
export async function processDetail(pid: number, timeoutMs = 15_000): Promise<ProcessDetail | null | undefined> {
  if (process.platform !== "win32" || !Number.isInteger(pid) || pid <= 0) return undefined;
  // `asked` tells "no such process" from an answer that did not come (WMI broken: -ErrorAction Stop ends before it).
  const out = await ask(`try { Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction Stop | ForEach-Object { "${LINE}"; "cmd|$($_.CommandLine -replace '\\s+', ' ')" }; "asked" } catch { }`, timeoutMs);
  if (!out || !/^asked\s*$/m.test(out)) return undefined;
  const p = parseProcesses(out).find((x) => x.pid === pid);
  return p ? { ...p, commandLine: /^cmd\|(.*)$/m.exec(out)?.[1]?.trim() || null } : null;
}

/** A process as a tool wrote it down. */
export interface RunningRecord {
  pid: number;
  exe: string;
  /** When the tool wrote it, at its start (ms): its process started before that. Studio's shell.json says. */
  startedAt?: number;
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Whether `exe` is inside `folder` (case-insensitive, as Windows paths are). */
export function inFolder(exe: string, folder: string): boolean {
  return exe.toLowerCase().startsWith((resolve(folder) + sep).toLowerCase());
}

/**
 * Whether Windows' list has this record's pid as another program. Windows tells no path of an elevated process: the name
 * alone then. A pid not in the list says nothing (it started, or ended, since).
 */
export function isStranger(rec: RunningRecord, processes: readonly ProcessInfo[], folder: string | null): boolean {
  const p = processes.find((x) => x.pid === rec.pid);
  if (!p) return false;
  // A second for the two clocks' rounding.
  if (rec.startedAt && p.started && p.started > rec.startedAt + 1000) return true;
  return p.name.toLowerCase() !== basename(rec.exe).toLowerCase() || (!!p.path && !!folder && !inFolder(p.path, folder));
}

/**
 * Whether the process with this record's pid is the one that wrote it, as sure as to end it: the same exe, path and all,
 * started before the record was written (a name or a path alone also fits Studio's other processes). Anything Windows or
 * the record does not say: not sure.
 */
export function isSurelyIt(rec: RunningRecord, processes: readonly ProcessInfo[]): boolean {
  const p = processes.find((x) => x.pid === rec.pid);
  return !!p?.path && !!p.started && !!rec.startedAt && resolve(p.path).toLowerCase() === resolve(rec.exe).toLowerCase() && !isStranger(rec, processes, null);
}

/** Ends a process (TerminateProcess on Windows); one already gone is fine. */
export function killProcess(pid: number): void {
  try {
    process.kill(pid);
  } catch {
    // gone already, or not ours to end: the wait after it says which
  }
}

/** Waits for these processes to end; returns the ones still running after `timeoutMs`. */
export async function waitForExit(pids: readonly number[], timeoutMs: number, alive: (pid: number) => boolean = pidAlive): Promise<number[]> {
  for (const until = Date.now() + timeoutMs; ; ) {
    const left = pids.filter(alive);
    if (!left.length || Date.now() >= until) return left;
    await new Promise((r) => setTimeout(r, 200));
  }
}
