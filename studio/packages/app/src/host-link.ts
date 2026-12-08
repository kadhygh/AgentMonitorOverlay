import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { lookAtHost, type HostLook } from "@amo-studio/locate/studio-host";
import { HOST_START_FAILED, HOST_START_STEP, HOST_START_STEP_LABELS, HOST_START_STEPS, type HostStartFailedMessage, type HostStartStep, type HostStartStepMessage } from "@amo-studio/protocol";

// Finds a running Host for the data dir, or starts one with Electron's own Node (ELECTRON_RUN_AS_NODE).
// The Host is a resident process: in normal use it keeps running after the window closes so sessions continue.

export interface HostConnection {
  url: string;
  token: string;
  /** Present when this shell started the Host. */
  child: ChildProcess | null;
  /** The Host's process (host.json), to tell it was asked to stop (stoppedOnPurpose) and to wait for it to end. */
  pid?: number;
}

export interface HostLinkOptions {
  dataDir: string;
  hostBin: string;
  uiDir?: string;
  port?: number;
  /** Tests: keep the Host attached so it can be stopped with the app. */
  attached?: boolean;
  /** Studio's version, handed to a Host this shell starts (its /api/health says it, for the AMO platform). */
  version?: string;
  /**
   * How long without a new step before the start is given up and the Host it started ended (default 90 s; R3-11,
   * 2026-12-04: it was 20 s for the whole start, which a colleague's Host passed while still busy). null: never by itself —
   * the 启动窗口 decides with the person and ends it through `signal`.
   */
  stallMs?: number | null;
  /** Each step of the start as it begins: the shell's own (connect, spawn), then the Host's (HOST_START_STEP). */
  onProgress?(progress: HostStartProgress): void;
  /** The person gave up (启动窗口's 退出): the Host this start began is ended, and the start fails. */
  signal?: AbortSignal;
}

/**
 * Where a start is. `connect`: looking for a running Host, or waiting for one that runs but does not answer yet (another
 * Studio started it, or it is busy); `spawn`: a Host process was started and has not said its first step yet.
 */
export type HostStartPhase = "connect" | "spawn" | HostStartStep;

export interface HostStartProgress {
  step: HostStartPhase;
  /** When this step began (ms since the epoch). */
  since: number;
  /** When the start began. */
  startedAt: number;
}

/** The person's words for a step (启动窗口, the error). */
export function startPhaseLabel(step: HostStartPhase): string {
  if (step === "connect") return "连接后台";
  if (step === "spawn") return "启动后台进程";
  return HOST_START_STEP_LABELS[step];
}

/**
 * The Host did not start. `forPerson` is set when the Host said why in words for the person (e.g. the data was migrated
 * by a newer Studio, 2026-10-28): the shell shows it as it is. `step`: where the start was; `gaveUp`: it was waited for
 * until no step came for too long, or the person stopped it (`quit`).
 */
export class HostStartError extends Error {
  constructor(
    message: string,
    readonly forPerson: string | null = null,
    readonly detail: { step?: HostStartPhase; gaveUp?: boolean; quit?: boolean; exitCode?: number } = {},
  ) {
    super(message);
    this.name = "HostStartError";
  }
}

/** What the person reads when the Host did not start (启动窗口): the Host's own words, or where it stopped. */
export function startErrorText(err: HostStartError): string {
  if (err.forPerson) return err.forPerson;
  const at = err.detail.step ? `「${startPhaseLabel(err.detail.step)}」这一步` : "启动时";
  if (err.detail.exitCode !== undefined) return `后台（Host）在${at}退出了（退出码 ${err.detail.exitCode}）。`;
  if (err.detail.gaveUp) return `后台（Host）在${at}很久没有进展，已经停下它。`;
  return `后台（Host）没能启动：${err.message}`;
}

const isStartFailed = (msg: unknown): msg is HostStartFailedMessage =>
  !!msg && typeof msg === "object" && (msg as { type?: unknown }).type === HOST_START_FAILED && typeof (msg as { message?: unknown }).message === "string";

const isStartStep = (msg: unknown): msg is HostStartStepMessage =>
  !!msg && typeof msg === "object" && (msg as { type?: unknown }).type === HOST_START_STEP && (HOST_START_STEPS as readonly unknown[]).includes((msg as { step?: unknown }).step);

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/**
 * Whether the Host answers. 2026-10-27: /api/health (was /api/state, the whole state) with a longer wait: a Host busy
 * for a moment (just started, resuming sessions) was taken for a dead one.
 */
async function ping(url: string, token: string, timeoutMs = 1500): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/health`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Whether a process still runs (a busy Host is not a dead one). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The process holding the data dir's Host lock (host-process.ts acquireLock writes its pid), or null. */
function lockOwner(dataDir: string): number | null {
  try {
    const pid = Number(readFileSync(join(dataDir, "host.lock"), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function current(dataDir: string): { url: string; token: string; pid: number } | null {
  const info = readJson<{ url: string; pid: number }>(join(dataDir, "host.json"));
  const tokenFile = join(dataDir, "host-token");
  if (!info || !existsSync(tokenFile)) return null;
  return { url: info.url, pid: info.pid, token: readFileSync(tokenFile, "utf8").trim() };
}

export async function connectHost(options: HostLinkOptions): Promise<HostConnection> {
  mkdirSync(options.dataDir, { recursive: true });
  const startedAt = Date.now();
  let progress: HostStartProgress = { step: "connect", since: startedAt, startedAt };
  const advance = (step: HostStartPhase): void => {
    progress = { step, since: Date.now(), startedAt };
    options.onProgress?.(progress);
  };
  options.onProgress?.(progress);
  const existing = current(options.dataDir);
  if (existing && (await ping(existing.url, existing.token))) return { url: existing.url, token: existing.token, child: null, pid: existing.pid };
  if (options.signal?.aborted) throw new HostStartError("the person stopped the start", null, { step: progress.step, quit: true });

  advance("spawn");
  const log = openSync(join(options.dataDir, "host.log"), "a");
  const child = spawn(process.execPath, [options.hostBin], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      AMO_STUDIO_DATA_DIR: options.dataDir,
      ...(options.uiDir ? { AMO_STUDIO_UI_DIR: options.uiDir } : {}),
      ...(options.port !== undefined ? { AMO_STUDIO_PORT: String(options.port) } : {}),
      ...(options.version ? { AMO_STUDIO_VERSION: options.version } : {}),
    },
    detached: !options.attached,
    stdio: ["ignore", log, log, "ipc"],
    windowsHide: true,
  });
  if (!options.attached) {
    child.unref();
    child.channel?.unref();
  }
  // How it ended, when it did not say so itself (R4-11, 2026-12-08: a crash in native code writes nothing). 3: another runs.
  child.once("exit", (code, signal) => {
    if (code === 0 || code === 3) return;
    try {
      appendFileSync(join(options.dataDir, "host.log"), `${new Date().toLocaleString("sv-SE")} Host pid ${child.pid} ended: ${signal ?? `exit code ${code}`} (seen by the shell)\n`);
    } catch {
      // a log only
    }
  });
  const refusal: { message: string | null } = { message: null };
  child.on("message", (msg) => {
    if (isStartFailed(msg)) refusal.message = msg.message;
    else if (isStartStep(msg)) advance(msg.step);
  });

  // Waited for as long as it moves on (R3-11, 2026-12-04). A Host whose event loop is held cannot say its next step: the
  // start stays on the slow one, so the person (or the log) sees which it is.
  const stallMs = options.stallMs === undefined ? 90_000 : options.stallMs;
  /** Exit code 3: another Host owns the data dir (another Studio started it at the same time, or it runs but is busy). */
  let other: { pid: number } | null = null;
  for (;;) {
    if (options.signal?.aborted) {
      child.kill();
      throw new HostStartError(`the person stopped the start at ${progress.step}`, null, { step: progress.step, quit: true });
    }
    if (!other && child.exitCode !== null) {
      // Waited for while it lives: before 2026-12-04 a busy one (no answer within 1.5 s) failed the start at once.
      const owner = lockOwner(options.dataDir);
      if (child.exitCode === 3 && owner && owner !== child.pid && alive(owner)) {
        other = { pid: owner };
        advance("connect");
        continue;
      }
      // Its message is sent before it exits, but may be read just after the exit is seen.
      for (let i = 0; i < 10 && refusal.message === null; i++) await new Promise((r) => setTimeout(r, 50));
      if (refusal.message !== null) throw new HostStartError(refusal.message, refusal.message, { step: progress.step });
      throw new HostStartError(`Host exited with code ${child.exitCode} at ${progress.step}; see ${join(options.dataDir, "host.log")}`, null, { step: progress.step, exitCode: child.exitCode });
    }
    const info = current(options.dataDir);
    if (other) {
      if (info && info.pid === other.pid && (await ping(info.url, info.token))) return { url: info.url, token: info.token, child: null, pid: info.pid };
      if (!alive(other.pid)) throw new HostStartError(`the Host that owned ${options.dataDir} ended before it answered; see ${join(options.dataDir, "host.log")}`, null, { step: progress.step });
    } else if (info && info.pid === child.pid && (await ping(info.url, info.token))) return { url: info.url, token: info.token, child, pid: info.pid };
    if (stallMs !== null && Date.now() - progress.since >= stallMs) {
      child.kill();
      throw new HostStartError(`Host did not start: no progress for ${Math.round(stallMs / 1000)} s at ${progress.step}; see ${join(options.dataDir, "host.log")}`, null, { step: progress.step, gaveUp: true });
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}

export interface KeepAliveOptions {
  link: HostLinkOptions;
  current(): HostConnection;
  /** A new Host answers (same port and token, so the windows reconnect by themselves). */
  onRestarted(conn: HostConnection): void;
  log(line: string): void;
  intervalMs?: number;
  /** Missed answers in a row before the Host counts as gone (default 3). */
  misses?: number;
  /** How long one answer may take (default 5 s). */
  answerMs?: number;
  /** Tests: whether the Host's process still runs (default: by its pid in host.json). */
  isAlive?(): boolean;
  /**
   * Whose the pid is, asked while the Host does not answer but its pid runs (at once, then each `lookMs`, default 60 s): another
   * program's since (R4-11), the Host is gone and is started again. Not certain: busy, as before. Default: lookAtHost.
   */
  look?(): Promise<HostLook>;
  lookMs?: number;
  /** It has not answered since `since` though its process runs; called each round. */
  onBusy?(since: number): void;
  /** It answers again after that. */
  onAnswers?(): void;
  /** Restarts allowed within `windowMs`; past that the shell stops trying (something keeps killing it). */
  maxRestarts?: number;
  windowMs?: number;
  /**
   * The Host went quiet because it was asked to stop (POST /api/shutdown: the tray's 完全退出, or the platform's 重启
   * Studio, 2026-10-29): not started again; this is called instead, and the keepalive ends. Default check: host-exit.json
   * names the Host's pid (stoppedOnPurpose).
   */
  onStopped?(): void;
  stoppedOnPurpose?(conn: HostConnection): boolean;
}

/**
 * Keeps the Host running: when it stops answering several times in a row and its process is gone (it crashed or was
 * killed), starts it again on the same port. Codex app-servers outlive the Host and are adopted again, so their
 * sessions keep going. A Host whose process still runs is only busy: it is logged, never replaced (2026-10-27: a busy
 * one was restarted 30 s after a start, cutting the sessions it was resuming). Returns stop().
 */
export function keepHostAlive(options: KeepAliveOptions): () => void {
  const every = options.intervalMs ?? 3000;
  const needed = options.misses ?? 3;
  const answerMs = options.answerMs ?? 5000;
  const isAlive = options.isAlive ?? (() => {
    const pid = current(options.link.dataDir)?.pid;
    return typeof pid === "number" && alive(pid);
  });
  const look = options.look ?? (() => lookAtHost(options.link.dataDir));
  let looked = 0;
  /** The pid the Host had is another program's now. */
  const taken = async (): Promise<boolean> => {
    if (Date.now() - looked < (options.lookMs ?? 60_000)) return false;
    looked = Date.now();
    const seen = await look();
    if (seen.kind !== "foreign") return false;
    options.log(`pid ${seen.pid} is another program now (${seen.name ?? "?"}): the Host is gone`);
    return true;
  };
  let busySince: number | null = null;
  const max = options.maxRestarts ?? 5;
  const windowMs = options.windowMs ?? 10 * 60_000;
  const restarts: number[] = [];
  let misses = 0;
  let busy = false;
  let stopped = false;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const conn = options.current();
      if (await ping(conn.url, conn.token, answerMs)) {
        if (busySince !== null) {
          options.log(`Host answers again after ${Math.round((Date.now() - busySince) / 1000)} s`);
          options.onAnswers?.();
        }
        looked = 0;
        busySince = null;
        misses = 0;
        return;
      }
      // Asked to stop: at the first missed answer, without waiting for more.
      if (options.onStopped && (options.stoppedOnPurpose ?? ((c) => stoppedOnPurpose(options.link.dataDir, c.pid)))(conn)) {
        stopped = true;
        clearInterval(timer);
        options.log("Host was asked to stop (host-exit.json); not starting it again");
        options.onStopped();
        return;
      }
      if (++misses < needed || stopped) return;
      if (isAlive() && !(await taken())) {
        if (busySince === null) {
          busySince = Date.now();
          options.log(`Host has not answered ${misses} times in a row but its process runs: busy, left alone`);
        }
        options.onBusy?.(busySince);
        return;
      }
      const now = Date.now();
      while (restarts.length && now - restarts[0]! > windowMs) restarts.shift();
      if (restarts.length >= max) {
        if (restarts.length === max) options.log(`Host stopped ${max} times in ${Math.round(windowMs / 60_000)} minutes; not restarting it again`);
        restarts.push(now);
        return;
      }
      restarts.push(now);
      options.log(`Host is not answering and its process is gone; starting it again`);
      const port = Number(new URL(conn.url).port);
      const next = await connectHost({ ...options.link, ...(port ? { port } : {}) });
      misses = 0;
      busySince = null;
      options.log("Host started again");
      if (!stopped) options.onRestarted(next);
    } catch (err) {
      options.log(`restarting the Host failed: ${String(err)}`);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), every);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/** Whether the Host with this pid was asked to stop: POST /api/shutdown wrote host-exit.json naming it (a crash does not). */
export function stoppedOnPurpose(dataDir: string, pid: number | undefined): boolean {
  if (!pid) return false;
  return readJson<{ pid?: unknown }>(join(dataDir, "host-exit.json"))?.pid === pid;
}

export type ShutdownAnswer =
  | { ok: true; running: number }
  /** Sessions are at work and `interrupt` was not given. */
  | { ok: false; reason: "running"; running: number }
  /** A Host from before 2026-10-29: it has no such route. */
  | { ok: false; reason: "unsupported" }
  | { ok: false; reason: "failed"; message: string };

/** POST /api/shutdown (完全退出): `interrupt` only after the person agreed to cut the sessions at work. */
export async function requestShutdown(conn: HostConnection, interrupt: boolean, timeoutMs = 5000): Promise<ShutdownAnswer> {
  try {
    const res = await fetch(`${conn.url}/api/shutdown`, {
      method: "POST",
      headers: { authorization: `Bearer ${conn.token}`, "content-type": "application/json" },
      body: JSON.stringify(interrupt ? { interrupt: true } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await res.json().catch(() => null)) as { running?: unknown; error?: { message?: unknown } } | null;
    const running = typeof body?.running === "number" ? body.running : 0;
    if (res.ok) return { ok: true, running };
    if (res.status === 409 && running > 0) return { ok: false, reason: "running", running };
    if (res.status === 404) return { ok: false, reason: "unsupported" };
    return { ok: false, reason: "failed", message: typeof body?.error?.message === "string" ? body.error.message : `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, reason: "failed", message: err instanceof Error ? err.message : String(err) };
  }
}

/** GET one of the Host's JSON routes (with the token); null when it does not answer as expected. */
export async function readHostJson<T>(conn: HostConnection, path: string, timeoutMs = 3000): Promise<T | null> {
  try {
    const res = await fetch(`${conn.url}${path}`, { headers: { authorization: `Bearer ${conn.token}` }, signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/** PUT one of the Host's JSON routes (with the token); false when it does not take it. */
export async function putHostJson(conn: HostConnection, path: string, body: unknown, timeoutMs = 3000): Promise<boolean> {
  try {
    const res = await fetch(`${conn.url}${path}`, { method: "PUT", headers: { authorization: `Bearer ${conn.token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Waits until the process ends; false when it still runs after `timeoutMs`. */
export async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  for (const until = Date.now() + timeoutMs; Date.now() < until; ) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return !alive(pid);
}

/** Asks a Host started by this shell to stop (tests, or an explicit "quit Studio"). */
export function stopHost(conn: HostConnection): Promise<void> {
  const child = conn.child;
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, 10_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    // The Host may be on its way out already (完全退出 asked it over HTTP): its IPC channel closes before its exit code
    // is known, and a send then threw ERR_IPC_CHANNEL_CLOSED uncaught in the main process — a dialog on the desktop
    // during a loaded e2e run (2026-11-05). Without a channel, or when the send fails, the process is ended instead.
    if (!child.connected || !child.send) child.kill();
    else child.send("shutdown", (err) => err && child.kill());
  });
}
