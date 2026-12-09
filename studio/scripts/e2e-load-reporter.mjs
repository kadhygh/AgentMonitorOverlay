// Each e2e test's load (2026-12-01, the user: 给每个测试都加上时间……看一下负载，后续根据实际的负载和时间来将任务分组).
// A Playwright reporter (e2e/playwright.config.ts): scripts/e2e-load-sampler.ps1 samples, every 500 ms, the CPU time and
// working set of everything under the runner — the workers, the programs a test launches (Electron, the Host, the
// model mocks) and what they start — and the machine's CPU. Each sample's growth goes to the test its worker is
// running; at the end test-results/e2e-load.json, which scripts/e2e-timings.mjs puts beside the times:
//   cpuMs    CPU time the test's processes used (all cores; 2 cores for 1 s = 2000)
//   peakMB   the most their working sets came to at once
//   machine  how busy the whole machine was meanwhile (%, this run and anything else)
// Not exact: a process ending between two samples loses its last half second, and a test of a few hundred ms may get
// no sample. Windows only (the sampler is Win32); elsewhere it does nothing.
// Which worker is which process: each worker loads the config, which notes its pid (workerPidDir).
// Apart from the load, and on every system: at the end the tests that failed or passed only on a retry are added to this
// machine's record (e2e-flaky.mjs), and the run itself to its record of runs (e2e-runs.mjs, R5-16).

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, constants, setPriority, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { recordFlaky } from "./e2e-flaky.mjs";
import { recordRun } from "./e2e-runs.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
export const SAMPLE_MS = 500;

/** Where a run's workers note their pids: one file per worker index, under the runner's pid. */
export const workerPidDir = (runnerPid) => join(tmpdir(), "amo-e2e-load", String(runnerPid));

/** One sampler line: the machine's busy and total CPU time, and the processes (100 ns, bytes). */
export function parseSample(line) {
  const [machine, list = ""] = line.trim().split("|");
  const [busy, total] = machine.split(",").map(Number);
  const procs = new Map();
  for (const p of list.split(";")) {
    if (!p) continue;
    const [pid, ppid, cpu, ws] = p.split(":").map(Number);
    procs.set(pid, { ppid, cpu, ws });
  }
  return { busy, total, procs };
}

/** The bookkeeping, apart from Playwright and the sampler (tested in e2e-related.test.mjs). */
export class LoadBook {
  constructor() {
    /** pid → its CPU time at the last sample. */
    this.last = new Map();
    /** pid → the worker index it belongs to (kept while it lives: its parent may end first). */
    this.owner = new Map();
    /** worker pid → worker index. */
    this.workers = new Map();
    /** worker index → the test it runs. */
    this.running = new Map();
    this.machine = null;
    /** CPU between tests (a worker starting, beforeAll/afterAll outside a test), ms. */
    this.outsideMs = 0;
  }

  setWorker(index, pid) {
    this.workers.set(pid, index);
  }

  begin(index, test) {
    this.running.set(index, { ...test, cpu: 0, peak: 0, busy: 0, total: 0, samples: 0 });
  }

  /** The test's load as it goes into the file. */
  end(index) {
    const t = this.running.get(index);
    this.running.delete(index);
    if (!t) return null;
    const { cpu, peak, busy, total, samples, ...rest } = t;
    return { ...rest, cpuMs: Math.round(cpu / 1e4), peakMB: Math.round(peak / 2 ** 20), machine: total ? Math.round((busy / total) * 100) : null, samples };
  }

  ownerOf(pid, procs) {
    const known = this.owner.get(pid);
    if (known !== undefined) return known;
    let at = pid;
    for (let i = 0; i < 30 && at; i++) {
      const w = this.workers.get(at);
      if (w !== undefined) {
        this.owner.set(pid, w);
        return w;
      }
      at = procs.get(at)?.ppid;
    }
    return undefined;
  }

  tick(sample) {
    const first = this.machine === null;
    const busyD = first ? 0 : sample.busy - this.machine.busy;
    const totalD = first ? 0 : sample.total - this.machine.total;
    this.machine = { busy: sample.busy, total: sample.total };
    const byWorker = new Map();
    for (const [pid, p] of sample.procs) {
      const before = this.last.get(pid);
      // New since the last sample: all it used is from now (the very first sample is only where counting starts).
      const grew = before === undefined ? (first ? 0 : p.cpu) : Math.max(0, p.cpu - before);
      this.last.set(pid, p.cpu);
      const w = this.ownerOf(pid, sample.procs);
      if (w === undefined) continue;
      const acc = byWorker.get(w) ?? { cpu: 0, ws: 0 };
      acc.cpu += grew;
      acc.ws += p.ws;
      byWorker.set(w, acc);
    }
    for (const pid of [...this.last.keys()]) {
      if (sample.procs.has(pid)) continue;
      this.last.delete(pid);
      this.owner.delete(pid);
    }
    for (const [w, acc] of byWorker) {
      const t = this.running.get(w);
      if (!t) {
        this.outsideMs += acc.cpu / 1e4;
        continue;
      }
      t.cpu += acc.cpu;
      t.peak = Math.max(t.peak, acc.ws);
    }
    for (const t of this.running.values()) {
      t.busy += busyD;
      t.total += totalD;
      t.samples += 1;
    }
  }
}

export default class LoadReporter {
  /** options.flakyFile, options.runsFile: other record files than this machine's. */
  constructor(options = {}) {
    this.flakyFile = options.flakyFile;
    this.runsFile = options.runsFile;
    this.suite = null;
    this.book = new LoadBook();
    this.results = [];
    this.sampler = null;
    this.out = null;
    this.rootDir = "";
  }

  printsToStdio() {
    return false;
  }

  onBegin(config, suite) {
    this.suite = suite;
    if (process.platform !== "win32") return;
    this.rootDir = config.rootDir;
    this.out = resolve(dirname(config.configFile ?? join(config.rootDir, "x")), "..", "test-results", "e2e-load.json");
    rmSync(workerPidDir(process.pid), { recursive: true, force: true });
    try {
      this.sampler = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(HERE, "e2e-load-sampler.ps1"), "-Root", String(process.pid), "-Every", String(SAMPLE_MS)], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
      this.sampler.on("error", () => (this.sampler = null));
      if (this.sampler.pid) setPriority(this.sampler.pid, constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      this.sampler = null;
      return;
    }
    let rest = "";
    this.sampler.stdout.setEncoding("utf8");
    this.sampler.stdout.on("data", (chunk) => {
      rest += chunk;
      const lines = rest.split(/\r?\n/);
      rest = lines.pop() ?? "";
      for (const line of lines) if (line.includes("|")) this.book.tick(parseSample(line));
    });
  }

  /** Workers note their pid as they load the config; read when a test starts on one not known yet. */
  knowWorker(index) {
    if ([...this.book.workers.values()].includes(index)) return;
    const file = join(workerPidDir(process.pid), String(index));
    if (existsSync(file)) this.book.setWorker(index, Number(readFileSync(file, "utf8")));
  }

  onTestBegin(test, result) {
    if (!this.sampler) return;
    this.knowWorker(result.workerIndex);
    this.book.begin(result.workerIndex, {
      project: test.parent.project()?.name ?? "",
      file: relative(this.rootDir, test.location.file).replaceAll("\\", "/"),
      title: test.titlePath().slice(3).join(" › "),
      retry: result.retry,
    });
  }

  onTestEnd(test, result) {
    if (!this.sampler) return;
    const t = this.book.end(result.workerIndex);
    if (t) this.results.push({ ...t, ms: result.duration, status: result.status });
  }

  onEnd(result) {
    this.writeLoad();
    recordFlaky(this.suite, { file: this.flakyFile });
    recordRun({ suite: this.suite, status: result?.status, repo: REPO, ...(this.runsFile ? { file: this.runsFile } : {}) });
  }

  writeLoad() {
    if (!this.sampler) return;
    this.sampler.kill();
    rmSync(workerPidDir(process.pid), { recursive: true, force: true });
    if (!this.out) return;
    mkdirSync(dirname(this.out), { recursive: true });
    writeFileSync(this.out, JSON.stringify({ sampleMs: SAMPLE_MS, cores: availableParallelism(), workers: this.book.workers.size, outsideCpuMs: Math.round(this.book.outsideMs), tests: this.results }, null, 1));
  }
}

/** For the config, in a worker: note which process this worker is. */
export function noteWorkerPid() {
  const index = process.env.TEST_WORKER_INDEX;
  if (index === undefined || process.platform !== "win32") return;
  try {
    const dir = workerPidDir(process.ppid);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, index), String(process.pid));
  } catch {
    // no load for this worker's tests
  }
}

