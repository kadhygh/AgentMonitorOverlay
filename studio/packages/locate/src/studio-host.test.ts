import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { pidAlive, processDetail, type ProcessDetail } from "./processes.js";
import { clearHostLock, databaseHeld, endHost, hostLookText, judgeHost, lookAtHost, readHostLock, type HostOwner } from "./studio-host.js";

// R4-11 (2026-12-08): whether host.lock's pid is still the Host. Two Hosts on one database is the worst outcome, so every
// doubt has to come out "unsure", which neither takes the lock over nor ends the process.

const AT = Date.parse("2026-12-07T03:47:49Z");
const MIN = 60_000;
const HOST = '"C:\\AMO\\studio\\0.9.118\\AMO Studio.exe" C:\\AMO\\studio\\0.9.118\\resources\\app\\packages\\host\\dist\\bin.js';
const proc = (over: Partial<ProcessDetail> = {}): ProcessDetail => ({ pid: 60888, name: "AMO Studio.exe", path: "C:\\AMO\\studio\\0.9.118\\AMO Studio.exe", started: AT - 5000, commandLine: HOST, ...over });
const owner: HostOwner = { pid: 60888, exe: "C:\\AMO\\studio\\0.9.118\\AMO Studio.exe", version: "0.9.118", at: new Date(AT).toISOString() };
const game = { name: "game.exe", path: "D:\\game.exe", commandLine: "D:\\game.exe" };
const free = () => false;
const held = () => true;

describe("judgeHost", () => {
  it("started before the lock was written, and looks like a Host: it is the one", () => {
    expect(judgeHost(AT, owner, proc(), held)).toBe("running");
    // A Host from before host-owner.json: by its command line.
    expect(judgeHost(AT, null, proc(), held)).toBe("running");
  });

  it("started long after it, no Host, the database free: another program", () => {
    expect(judgeHost(AT, owner, proc({ ...game, started: AT + 24 * 60 * MIN }), free)).toBe("foreign");
    expect(judgeHost(AT, null, proc({ ...game, started: AT + 2 * MIN }), free)).toBe("foreign");
    // Studio's own window that got the pid is no Host either.
    expect(judgeHost(AT, owner, proc({ commandLine: '"C:\\AMO\\studio\\0.9.122\\AMO Studio.exe"', started: AT + 2 * MIN }), free)).toBe("foreign");
  });

  it("anything in doubt: unsure", () => {
    const later = { started: AT + 2 * MIN };
    expect(judgeHost(AT, null, proc({ ...game, ...later }), held)).toBe("unsure");
    expect(judgeHost(AT, null, proc(later), free)).toBe("unsure");
    expect(judgeHost(AT, null, proc({ ...game, started: AT + 30_000 }), free)).toBe("unsure");
    expect(judgeHost(AT, owner, proc({ started: null }), free)).toBe("unsure");
    expect(judgeHost(AT, owner, proc({ path: null }), free)).toBe("unsure");
    expect(judgeHost(AT, owner, proc({ path: "C:\\other\\AMO Studio.exe" }), free)).toBe("unsure");
    expect(judgeHost(AT, null, proc({ commandLine: null }), free)).toBe("unsure");
  });
});

describe.skipIf(process.platform !== "win32")("on a data dir", () => {
  let root: string;
  let dataDir: string;
  let child: ChildProcess | null = null;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-hoststate-"));
    dataDir = join(root, "data");
    mkdirSync(dataDir);
  });
  afterEach(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child!.once("exit", r));
      child.kill();
      await gone;
    }
    child = null;
    removeTempDir(root);
  });

  /** A process that answers nothing: as a Host (by its command line), or as any other program. */
  const run = async (as: "host" | "other"): Promise<number> => {
    const dir = as === "host" ? join(root, "host", "dist") : root;
    mkdirSync(dir, { recursive: true });
    const script = join(dir, as === "host" ? "bin.js" : "other.js");
    writeFileSync(script, 'process.stdout.write("up"); setInterval(() => {}, 1000);\n');
    child = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    await new Promise((r) => child!.stdout!.once("data", r));
    return child.pid!;
  };
  const lock = (pid: number, at = new Date()) => {
    writeFileSync(join(dataDir, "host.lock"), String(pid));
    utimesSync(join(dataDir, "host.lock"), at, at);
  };

  it("asks Windows about one process", async () => {
    const me = await processDetail(process.pid);
    expect(me).toMatchObject({ pid: process.pid, name: expect.stringMatching(/^node/i) as string });
    expect(me!.commandLine).toBeTruthy();
    expect(Math.abs(me!.started! - performance.timeOrigin)).toBeLessThan(10_000);
    const pid = await run("other");
    const gone = new Promise((r) => child!.once("exit", r));
    child!.kill();
    await gone;
    expect((await processDetail(pid)) ?? null).toBeNull();
  }, 30_000);

  it("no lock, or a dead pid in it: nothing runs", async () => {
    expect((await lookAtHost(dataDir)).kind).toBe("none");
    lock(4_000_000);
    expect((await lookAtHost(dataDir)).kind).toBe("none");
  });

  it("sees the database open, and free again", () => {
    expect(databaseHeld(dataDir)).toBe(false);
    const db = new DatabaseSync(join(dataDir, "studio.db"));
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (a)");
    expect(databaseHeld(dataDir)).toBe(true);
    db.close();
    expect(databaseHeld(dataDir)).toBe(false);
  });

  it("ends a Host that does not answer, for the person", async () => {
    const pid = await run("host");
    lock(pid);
    const look = await lookAtHost(dataDir);
    expect(look).toMatchObject({ kind: "running", pid });
    expect(hostLookText(look)).toMatch(new RegExp(`^后台在运行，但没有反应（进程 ${pid}，\\d\\d-\\d\\d \\d\\d:\\d\\d 启动）。$`));
    expect(await endHost(dataDir, { answerMs: 200 })).toEqual({ ok: true, pid });
    expect(pidAlive(pid)).toBe(false);
  }, 30_000);

  it("leaves alone a process it cannot tell to be the Host, and one that Windows does not say", async () => {
    const pid = await run("other");
    lock(pid);
    expect(await endHost(dataDir, { answerMs: 200 })).toMatchObject({ ok: false, reason: "unsure" });
    expect(await endHost(dataDir, { answerMs: 200, ask: () => Promise.resolve(undefined) })).toMatchObject({ ok: false, reason: "unsure" });
    expect(pidAlive(pid)).toBe(true);
    expect(hostLookText(await lookAtHost(dataDir))).toContain("请重启电脑");
  }, 30_000);

  it("another program with an old lock's pid: foreign, never ended; the database open, or host.json newer: unsure", async () => {
    const pid = await run("other");
    lock(pid, new Date(Date.now() - 60 * MIN));
    expect(await lookAtHost(dataDir)).toMatchObject({ kind: "foreign", pid });
    expect(await endHost(dataDir, { answerMs: 200 })).toEqual({ ok: true, pid: null });
    expect(pidAlive(pid)).toBe(true);
    const db = new DatabaseSync(join(dataDir, "studio.db"));
    db.exec("CREATE TABLE t (a)");
    expect((await lookAtHost(dataDir)).kind).toBe("unsure");
    db.close();
    expect((await lookAtHost(dataDir)).kind).toBe("foreign");
    // The lock file's time from another machine's clock: the Host's own, in host.json, counts.
    writeFileSync(join(dataDir, "host.json"), JSON.stringify({ pid, url: "http://127.0.0.1:9", startedAt: new Date().toISOString() }));
    expect((await lookAtHost(dataDir)).kind).toBe("unsure");
  }, 60_000);

  it("clears a judged lock only while it is still that one", () => {
    lock(4_000_000);
    const judged = readHostLock(dataDir)!;
    lock(4_000_004);
    expect(clearHostLock(dataDir, judged)).toBe(false);
    expect(readFileSync(join(dataDir, "host.lock"), "utf8")).toBe("4000004");
    expect(clearHostLock(dataDir, readHostLock(dataDir)!)).toBe(true);
    expect(readHostLock(dataDir)).toBeNull();
  });
});
