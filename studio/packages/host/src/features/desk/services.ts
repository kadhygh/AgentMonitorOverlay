import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { get } from "node:http";
import { connect, createServer } from "node:net";
import { join, resolve } from "node:path";
import { DESK_SERVICE_DIR, DESK_SERVICE_FILE, type DeskService, type DeskServiceLog, type DeskServiceState } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";
import { withoutHostEnv } from "../../runtime/agent-env.js";
import { lowerAgentPriority } from "../../runtime/priority.js";
import type { Store } from "../../store/store.js";
import { within } from "./move.js";

// 工作台服务 (R3-21 C, 2026-12-07, plans/done/desk-components.md「第 3 步」): the small local servers the 调度 writes for its page,
// each a folder 服务/<name>/ of the 工作台 with a service.json. The Host runs them: they stay when Studio's window closes,
// stop with the Host, and the autostart ones start again with it (C1). The person approves each once, by name (C2) — kept
// in the Host's kv, not in the folder the 调度 writes, and given only by POST …/approve, which neither a page's bridge nor
// an MCP tool has. A process AMO did not start is never stopped: a port already taken is said, and that is all.

/** Approved services: the 工作台 folder each was approved in. A 工作台 taken up from elsewhere has other code under the same name. */
const okKey = (name: string) => `desk:service-ok:${name}`;
/** What runs now ({ name: { pid, at } }), for the Host after one that was killed and left them running. */
const RUNNING_KEY = "desk:services-running";

const NAME = /^[a-z0-9-]+$/;
const SCHEMA = 1;
const LOG_MAX = 2 * 1024 * 1024;
const LOG_TAIL_BYTES = 256 * 1024;

/** Tests make these short. */
export interface ServiceTiming {
  /** Between health checks, and between those of a service still starting (given up after `startMs`). */
  healthMs: number;
  startingMs: number;
  startMs: number;
  /** Before a restart: after the 1st, 2nd… crash within `windowMs`; `crashes` of them stop it. */
  backoffMs: number[];
  windowMs: number;
  crashes: number;
  /** How long a port just left may stay taken before it counts as someone else's. */
  portMs: number;
}
export const SERVICE_TIMING: ServiceTiming = { healthMs: 10_000, startingMs: 500, startMs: 30_000, backoffMs: [1_000, 5_000, 30_000, 300_000], windowMs: 600_000, crashes: 5, portMs: 2_000 };

/** A service.json as read; `problem`: why it cannot be started. */
interface Def {
  name: string;
  title: string;
  brief: string;
  command: string;
  dir: string;
  cwd: string;
  port: number | null;
  health: string | null;
  autostart: boolean;
  restart: "on-failure" | "never";
  connect: string | null;
  problem: string | null;
}

interface Run {
  child: ChildProcess;
  def: Def;
  token: string;
  at: number;
  state: "starting" | "running" | "unhealthy";
  error: string | null;
  fails: number;
  /** Being stopped by the person, the page or the Host: its exit is no crash. */
  stopping: boolean;
  /** Killed for its health: what to say of the exit. */
  failed: string | null;
  timer: NodeJS.Timeout | null;
  exited: Promise<void>;
}

interface Entry {
  def: Def;
  run: Run | null;
  /** How it is without a process: stopped, crashed, or blocked by a taken port. */
  idle: { state: DeskServiceState; error: string | null };
  crashes: number[];
  retry: NodeJS.Timeout | null;
  starting: Promise<void> | null;
  /** A start asked for before this changed is called off (a stop during the port check). */
  asked: number;
}

export interface ServiceKeeperDeps {
  store(): Store;
  folder(): string;
  ready(): boolean;
  logDir(): string;
  publish(services: DeskService[]): void;
  log(line: string): void;
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
const stopped = { state: "stopped" as const, error: null };

/** Reads 服务/<name>/service.json. Fields it does not know (第 4 步: version, source, remote, ops) are left alone. */
export function readServiceDef(root: string, name: string): Def {
  const dir = join(root, DESK_SERVICE_DIR, name);
  const def: Def = { name, title: name, brief: "", command: "", dir, cwd: dir, port: null, health: null, autostart: false, restart: "on-failure", connect: null, problem: null };
  const bad = (problem: string): Def => ({ ...def, problem });
  let raw: Record<string, unknown>;
  try {
    const v = JSON.parse(readFileSync(join(dir, DESK_SERVICE_FILE), "utf8").replace(/^﻿/, "")) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return bad(`${DESK_SERVICE_FILE} 要是一个 JSON 对象`);
    raw = v as Record<string, unknown>;
  } catch (err) {
    return bad(`${DESK_SERVICE_FILE} 读不了：${err instanceof Error ? err.message : String(err)}`);
  }
  def.title = text(raw.title) || name;
  def.brief = text(raw.brief);
  def.command = text(raw.command);
  def.autostart = raw.autostart === true;
  if (raw.schema !== undefined && raw.schema !== SCHEMA) return bad(typeof raw.schema === "number" && raw.schema > SCHEMA ? "说明文件的格式太新，更新 AMO" : `schema 要写 ${SCHEMA}`);
  if (!NAME.test(name)) return bad(`文件夹名只能用小写字母、数字和 -：${name}`);
  if (raw.name !== name) return bad(`name（${text(raw.name) || "没写"}）要和文件夹名 ${name} 一样`);
  if (!within(real(dir), real(root))) return bad("这个文件夹是指到工作台外面的链接");
  if (!def.command) return bad("没有写 command");
  if (raw.port !== undefined && raw.port !== null) {
    if (!Number.isInteger(raw.port) || (raw.port as number) < 1 || (raw.port as number) > 65535) return bad("port 要是 1–65535 的整数");
    def.port = raw.port as number;
  }
  if (text(raw.health)) {
    if (!text(raw.health).startsWith("/")) return bad("health 要是 / 开头的路径");
    if (!def.port) return bad("写了 health 就要写 port");
    def.health = text(raw.health);
  }
  if (raw.restart !== undefined && raw.restart !== "on-failure" && raw.restart !== "never") return bad('restart 只能是 "on-failure" 或 "never"');
  if (raw.restart === "never") def.restart = "never";
  def.cwd = resolve(dir, text(raw.cwd) || ".");
  if (!within(def.cwd, dir) || !within(real(def.cwd), real(dir))) return bad("cwd 只能在这个服务的文件夹里");
  if (!existsSync(def.cwd)) return bad(`cwd 不存在：${def.cwd}`);
  if (text(raw.connect)) {
    const file = resolve(dir, text(raw.connect));
    if (!within(file, dir) || file === resolve(dir) || file.toLowerCase() === resolve(dir, DESK_SERVICE_FILE).toLowerCase()) return bad("connect 只能是这个服务的文件夹里的一个文件");
    def.connect = file;
  }
  return def;
}

export class ServiceKeeper {
  timing: ServiceTiming = SERVICE_TIMING;
  /** The folder whose services are kept; null while 工作台 is off, not set up, or moving. */
  private active: string | null = null;
  private entries = new Map<string, Entry>();
  private leftovers: Promise<void> | null = null;
  private said = "[]";

  constructor(private readonly deps: ServiceKeeperDeps) {}

  // ---- which services there are

  /** The Host started, or 工作台 was turned on or off, set up, or moved: what runs follows. */
  sync(): void {
    // What a killed Host left goes first, with 工作台 off too.
    this.leftovers ??= this.killLeftovers();
    const want = this.deps.ready() ? resolve(this.deps.folder()) : null;
    if (want === this.active) return;
    if (!want) return void this.pause();
    const before = this.active ? this.pause() : Promise.resolve();
    this.active = want;
    this.scan();
    this.say();
    void Promise.all([before, this.leftovers]).then(() => {
      if (this.active !== want) return;
      for (const e of this.entries.values()) if (e.def.autostart && !e.def.problem && this.approved(e.def.name)) void this.launch(e).catch(() => undefined);
    });
  }

  /** Files of the folder changed: the service.json files are read again. What runs goes on as it was started. */
  reload(paths: string[]): void {
    if (!this.active || !paths.some((p) => p === DESK_SERVICE_DIR || (p.startsWith(`${DESK_SERVICE_DIR}/`) && (p.split("/").length === 2 || p.endsWith(`/${DESK_SERVICE_FILE}`))))) return;
    this.scan();
    this.say();
  }

  private scan(): void {
    const root = this.active!;
    let names: string[] = [];
    try {
      names = readdirSync(join(root, DESK_SERVICE_DIR)).filter((n) => existsSync(join(root, DESK_SERVICE_DIR, n, DESK_SERVICE_FILE)));
    } catch {
      // No 服务/ folder: no services.
    }
    for (const name of names) {
      const def = readServiceDef(root, name);
      const e = this.entries.get(name);
      if (e) e.def = def;
      else this.entries.set(name, { def, run: null, idle: stopped, crashes: [], retry: null, starting: null, asked: 0 });
    }
    for (const [name, e] of this.entries) {
      if (names.includes(name)) continue;
      this.entries.delete(name);
      void this.halt(e);
    }
  }

  private approved(name: string): boolean {
    const at = this.deps.store().getKv(okKey(name))?.value;
    return !!at && !!this.active && at.toLowerCase() === this.active.toLowerCase();
  }

  private view(e: Entry, withToken: boolean): DeskService {
    const { def, run } = e;
    const approved = this.approved(def.name);
    const port = run ? run.def.port : def.port;
    let { state, error } = run ?? e.idle;
    if (!run && def.problem) [state, error] = ["blocked", def.problem];
    else if (!run && def.autostart && !approved) [state, error] = ["blocked", "等你批准"];
    return {
      name: def.name,
      title: def.title,
      brief: def.brief,
      state,
      error: error ?? def.problem,
      problem: def.problem,
      port,
      url: port ? `http://127.0.0.1:${port}` : null,
      where: "local",
      from: "",
      approved,
      autostart: def.autostart,
      command: def.command,
      cwd: def.cwd,
      log: this.logFile(def.name),
      ...(withToken && run ? { token: run.token } : {}),
    };
  }

  /** With the tokens of what runs: for AMO's own UI, which gives them to the pages that may have them (C3). */
  list(): DeskService[] {
    return this.all(true);
  }

  private all(withToken: boolean): DeskService[] {
    return [...this.entries.values()].map((e) => this.view(e, withToken)).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The event is kept in the database and reaches every window: no tokens in it. */
  private say(): void {
    try {
      const now = this.all(false);
      const s = JSON.stringify(now);
      if (s === this.said) return;
      this.said = s;
      this.deps.publish(now);
    } catch (err) {
      // From a process's exit after the Host closed its store.
      this.deps.log(`desk: services not said: ${String(err)}`);
    }
  }

  private entry(name: string): Entry {
    const e = this.entries.get(name);
    if (!e) throw new HostError("not_found", `没有服务 ${name}（${DESK_SERVICE_DIR}/${name}/${DESK_SERVICE_FILE}）`);
    return e;
  }

  // ---- approving, starting, stopping

  /** The person's 「允许」, in AMO's own UI. */
  approve(name: string): DeskService {
    const e = this.entry(name);
    if (e.def.problem) throw new HostError("conflict", `「${e.def.title}」的说明文件有问题：${e.def.problem}`);
    this.deps.store().setKv(okKey(name), this.active!);
    this.deps.log(`desk: service ${name} approved: ${e.def.command} in ${e.def.cwd}`);
    this.say();
    return this.view(e, true);
  }

  async start(name: string): Promise<DeskService> {
    const e = this.entry(name);
    if (!e.run) {
      if (e.def.problem) throw new HostError("conflict", `「${e.def.title}」起不来：${e.def.problem}`);
      if (!this.approved(name)) throw new HostError("conflict", `「${e.def.title}」还没有批准：第一次起要人在 AMO 里批准`);
      e.crashes = [];
      await this.launch(e);
    }
    return this.view(e, true);
  }

  async stop(name: string): Promise<DeskService> {
    const e = this.entry(name);
    await this.halt(e);
    this.say();
    return this.view(e, true);
  }

  async restart(name: string): Promise<DeskService> {
    await this.stop(name);
    return this.start(name);
  }

  /** Everything stops: the Host is leaving, 工作台 was turned off, or its folder moves (a process in it holds it on Windows). */
  async pause(): Promise<void> {
    if (!this.active) return;
    const all = [...this.entries.values()];
    this.active = null;
    this.entries.clear();
    this.say();
    await Promise.all(all.map((e) => this.halt(e).catch((err: unknown) => this.deps.log(`desk: ${String(err)}`))));
  }

  /** The 工作台 moved (the same one, elsewhere): what was approved in it stays approved. */
  repath(from: string, to: string): void {
    const store = this.deps.store();
    let names: string[] = [];
    try {
      names = readdirSync(join(to, DESK_SERVICE_DIR));
    } catch {
      return;
    }
    for (const name of names) if (store.getKv(okKey(name))?.value.toLowerCase() === resolve(from).toLowerCase()) store.setKv(okKey(name), resolve(to));
  }

  private launch(e: Entry): Promise<void> {
    e.starting ??= this.open(e).finally(() => {
      e.starting = null;
      this.say();
    });
    return e.starting;
  }

  private async open(e: Entry): Promise<void> {
    if (e.retry) clearTimeout(e.retry);
    e.retry = null;
    if (e.run) return;
    const asked = e.asked;
    const def = e.def;
    e.idle = { state: "starting", error: null };
    this.say();
    await this.leftovers;
    if (def.port && !(await this.portFree(def.port))) {
      if (asked !== e.asked) return;
      e.idle = { state: "blocked", error: `端口 ${def.port} 被占着：已经有一份在跑（可能是手动起的），或者是别的程序。先停掉它再起` };
      throw new HostError("conflict", e.idle.error!);
    }
    if (asked !== e.asked) throw new HostError("conflict", `「${def.title}」在启动时被停掉了`);
    const token = randomBytes(24).toString("hex");
    const env = { ...withoutHostEnv(process.env), AMO_SERVICE_TOKEN: token, ...(def.port ? { AMO_SERVICE_PORT: String(def.port) } : {}) };
    const write = this.logger(def.name);
    write(`[AMO ${new Date().toLocaleString("zh-CN")}] 启动：${def.command}\n`);
    const child = spawn(def.command, { cwd: def.cwd, shell: true, windowsHide: true, env, stdio: ["ignore", "pipe", "pipe"] });
    lowerAgentPriority(child.pid);
    child.stdout!.on("data", write);
    child.stderr!.on("data", write);
    let gone = () => undefined as void;
    const run: Run = { child, def, token, at: Date.now(), state: def.health ? "starting" : "running", error: null, fails: 0, stopping: false, failed: null, timer: null, exited: new Promise((done) => (gone = () => done())) };
    e.run = run;
    this.noteRunning(def.name, child.pid ? { pid: child.pid, at: run.at } : null);
    let over = false;
    const exit = (why: string, ok: boolean) => {
      if (over) return;
      over = true;
      write(`[AMO ${new Date().toLocaleString("zh-CN")}] ${run.stopping ? "停了" : why}\n`);
      this.ended(e, run, why, ok);
      gone();
    };
    child.on("error", (err) => exit(`运行不了：${err.message}`, false));
    child.on("exit", (code, signal) => exit(run.failed ?? (code === null ? `被停掉了（${signal ?? "?"}）` : `退出了，退出码 ${code}`), code === 0 && !run.failed));
    if (def.health) this.checkLater(e, run);
  }

  private ended(e: Entry, run: Run, why: string, ok: boolean): void {
    if (run.timer) clearTimeout(run.timer);
    this.noteRunning(run.def.name, null);
    // Killed with /F, a service cannot take its connect file away itself.
    try {
      if (run.def.connect && lstatSync(run.def.connect).isFile()) rmSync(run.def.connect);
    } catch {
      // None there.
    }
    if (e.run !== run) return;
    e.run = null;
    if (run.stopping || ok) e.idle = stopped;
    else {
      const now = Date.now();
      e.crashes = [...e.crashes.filter((t) => now - t < this.timing.windowMs), now];
      this.deps.log(`desk: service ${run.def.name}: ${why}`);
      if (run.def.restart === "never") e.idle = { state: "crashed", error: why };
      else if (e.crashes.length >= this.timing.crashes) e.idle = { state: "crashed", error: `挂得太多，停了（最后一次：${why}）` };
      else {
        const wait = this.timing.backoffMs[Math.min(e.crashes.length, this.timing.backoffMs.length) - 1]!;
        e.idle = { state: "crashed", error: `${why}，${wait >= 60_000 ? `${Math.round(wait / 60_000)} 分钟` : `${Math.round(wait / 1000)} 秒`}后再起` };
        e.retry = setTimeout(() => {
          e.retry = null;
          // Its service.json may have been broken meanwhile: the list says so, and the person starts it.
          if (e.def.problem) e.idle = { state: "crashed", error: why };
          else void this.launch(e).catch(() => undefined);
        }, wait);
        e.retry.unref?.();
      }
    }
    this.say();
  }

  /** Its process tree ends, and no restart waits. */
  private async halt(e: Entry): Promise<void> {
    e.asked++;
    if (e.retry) clearTimeout(e.retry);
    e.retry = null;
    // Still looking at its port: called off by `asked`, before anything is started again.
    if (e.starting) await e.starting.catch(() => undefined);
    const run = e.run;
    if (!run) {
      e.idle = stopped;
      return;
    }
    run.stopping = true;
    if (run.timer) clearTimeout(run.timer);
    killTree(run.child.pid);
    const late = Symbol();
    const out = await Promise.race([run.exited, new Promise((r) => setTimeout(() => r(late), 8_000).unref?.())]);
    if (out !== late) return;
    // Still there: it stays listed as it is.
    run.stopping = false;
    run.error = `停不下来（进程 ${run.child.pid}）`;
    this.say();
    throw new HostError("conflict", `「${run.def.title}」${run.error}`);
  }

  // ---- health

  private checkLater(e: Entry, run: Run): void {
    run.timer = setTimeout(() => void this.check(e, run), run.state === "starting" ? this.timing.startingMs : this.timing.healthMs);
    run.timer.unref?.();
  }

  private async check(e: Entry, run: Run): Promise<void> {
    const ok = await alive(`http://127.0.0.1:${run.def.port}${run.def.health}`);
    if (e.run !== run || run.stopping || run.failed) return;
    if (ok) {
      run.fails = 0;
      run.state = "running";
      run.error = null;
    } else if (run.state === "starting") {
      if (Date.now() - run.at >= this.timing.startMs) return this.giveUp(run, `启动 ${Math.round(this.timing.startMs / 1000)} 秒还没通过健康检查（${run.def.health}）`);
    } else {
      run.fails++;
      run.state = "unhealthy";
      run.error = `健康检查没通过（连着 ${run.fails} 次）`;
      if (run.fails >= 3 && run.def.restart !== "never") return this.giveUp(run, "健康检查连着 3 次没通过");
    }
    this.say();
    this.checkLater(e, run);
  }

  private giveUp(run: Run, why: string): void {
    run.failed = why;
    run.error = why;
    run.state = "unhealthy";
    this.say();
    killTree(run.child.pid);
  }

  private async portFree(port: number): Promise<boolean> {
    const until = Date.now() + this.timing.portMs;
    for (;;) {
      if (await portFreeNow(port)) return true;
      if (Date.now() >= until) return false;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  // ---- a Host that was killed

  private noteRunning(name: string, at: { pid: number; at: number } | null): void {
    try {
      const store = this.deps.store();
      const all = JSON.parse(store.getKv(RUNNING_KEY)?.value ?? "{}") as Record<string, unknown>;
      if (at) all[name] = at;
      else delete all[name];
      if (Object.keys(all).length) store.setKv(RUNNING_KEY, JSON.stringify(all));
      else store.deleteKv(RUNNING_KEY);
    } catch {
      // The store is closed: the Host is gone, and what it noted is looked at by the next one.
    }
  }

  /**
   * The Host before this one ended without stopping its services (killed, a crash): they hold their ports. Stopped only
   * when the process with that number started when ours did — numbers are used again.
   */
  private async killLeftovers(): Promise<void> {
    const raw = this.deps.store().getKv(RUNNING_KEY)?.value;
    if (!raw) return;
    let all: Record<string, { pid: number; at: number }> = {};
    try {
      all = JSON.parse(raw) as typeof all;
    } catch {
      // Not ours to read: forgotten below.
    }
    for (const [name, { pid, at }] of Object.entries(all)) {
      const started = await startedAt(pid);
      if (started === null || Math.abs(started - at) > 3_000) continue;
      this.deps.log(`desk: service ${name} was left running by the Host before (process ${pid}): stopped`);
      await new Promise<void>((done) => killTree(pid, done));
    }
    try {
      this.deps.store().deleteKv(RUNNING_KEY);
    } catch {
      // The Host is gone meanwhile: the next one looks again.
    }
  }

  // ---- logs

  private logFile(name: string): string {
    return join(this.deps.logDir(), `${name}.log`);
  }

  /** Writes a service's output: gathered for a moment, so a talkative one does not write the disk line by line. */
  private logger(name: string): (chunk: Buffer | string) => void {
    const file = this.logFile(name);
    let held: Buffer[] = [];
    let timer: NodeJS.Timeout | null = null;
    const flush = () => {
      timer = null;
      const out = Buffer.concat(held);
      held = [];
      try {
        mkdirSync(this.deps.logDir(), { recursive: true });
        if (existsSync(file) && statSync(file).size + out.length > LOG_MAX) renameSync(file, file.replace(/\.log$/, ".old.log"));
        appendFileSync(file, out.length > LOG_MAX ? out.subarray(-LOG_MAX) : out);
      } catch (err) {
        this.deps.log(`desk: log of service ${name}: ${String(err)}`);
      }
    };
    return (chunk) => {
      held.push(Buffer.from(chunk as Buffer));
      timer ??= setTimeout(flush, 200);
    };
  }

  /** The last lines, for AMO's status panel (C4). */
  logTail(name: string, tail: unknown): DeskServiceLog {
    const e = this.entry(name);
    const n = Math.min(1000, Math.max(1, Math.floor(Number(tail)) || 200));
    const file = this.logFile(e.def.name);
    let lines = lastLines(file);
    if (lines.length < n) lines = [...lastLines(file.replace(/\.log$/, ".old.log")), ...lines];
    return { path: file, lines: lines.slice(-n) };
  }
}

function lastLines(file: string): string[] {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return [];
  }
  try {
    const size = fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, LOG_TAIL_BYTES));
    const read = readSync(fd, buf, 0, buf.length, size - buf.length);
    const lines: string[] = [];
    let from = 0;
    for (let i = 0; i <= read; i++) {
      if (i < read && buf[i] !== 10) continue;
      if (i > from) lines.push(decode(buf.subarray(from, i)));
      from = i + 1;
    }
    // Cut in the middle of its first line.
    return size > buf.length ? lines.slice(1) : lines;
  } finally {
    closeSync(fd);
  }
}

/** A line as UTF-8; cmd's own words (「不是内部或外部命令」) come in the system's code page, GBK here. */
function decode(line: Buffer): string {
  const strip = (s: string) => s.replace(/\r$/, "");
  try {
    return strip(new TextDecoder("utf-8", { fatal: true }).decode(line));
  } catch {
    try {
      return strip(new TextDecoder("gbk").decode(line));
    } catch {
      return strip(line.toString("utf8"));
    }
  }
}

function killTree(pid: number | undefined, done: () => void = () => undefined): void {
  if (pid === undefined) return done();
  if (process.platform === "win32") execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => done());
  else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Gone already.
    }
    done();
  }
}

/** When a process started (ms since 1970); null when there is none, or off Windows. */
function startedAt(pid: number): Promise<number | null> {
  if (process.platform !== "win32" || !Number.isInteger(pid) || pid <= 0) return Promise.resolve(null);
  return new Promise((done) => {
    // On stdin, not as an encoded command (10-28, see runtime/priority.ts).
    const child = execFile("powershell", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"], { windowsHide: true, timeout: 15_000 }, (_err, out) => {
      const ms = Number(String(out).trim());
      done(ms > 0 ? ms : null);
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(`$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() }\n`);
  });
}

function alive(url: string): Promise<boolean> {
  return new Promise((done) => {
    const req = get(url, { timeout: 5_000, agent: false }, (res) => {
      res.resume();
      done(!!res.statusCode && res.statusCode >= 200 && res.statusCode < 300);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", () => done(false));
  });
}

/** Nobody answers on it (a server on 0.0.0.0 leaves 127.0.0.1 free to listen on in Windows), and it can be listened on. */
async function portFreeNow(port: number): Promise<boolean> {
  const answered = await new Promise<boolean>((done) => {
    const s = connect({ port, host: "127.0.0.1" });
    const end = (v: boolean) => {
      s.destroy();
      done(v);
    };
    s.once("connect", () => end(true));
    s.once("error", () => end(false));
    s.setTimeout(500, () => end(false));
  });
  if (answered) return false;
  return new Promise((done) => {
    const s = createServer();
    s.once("error", () => done(false));
    s.listen({ port, host: "127.0.0.1", exclusive: true }, () => s.close(() => done(true)));
  });
}
