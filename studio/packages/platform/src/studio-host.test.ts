import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProcessDetail } from "@amo-studio/locate/processes";
import { lastStart, StudioHostWatch, tail } from "./studio-host.js";

const DOWN = { hostUp: false, sessions: null, version: null };
const UP = { hostUp: true, sessions: 2, version: "0.9.120" };

let dir = "";
let child: ChildProcess;
let pid = 0;
let asked = 0;
let detail: ProcessDetail | null | undefined;
const ask = async () => (asked++, detail);
const watch = (o: { silentMs?: number; startStallMs?: number } = {}) => new StudioHostWatch({ ask, ...o });
const put = (name: string, value: unknown) => writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
const stamp = (ms: number) => new Date(ms).toLocaleString("sv-SE");
const alive = () => child.exitCode === null && child.signalCode === null;

// A process that may really be ended stands for the Host; what Windows says of it is made up.
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "amo-host-watch-"));
  child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  pid = child.pid!;
  asked = 0;
  detail = { pid, name: "AMO Studio.exe", path: "D:\\AMO\\apps\\studio\\0.9.118\\AMO Studio.exe", started: Date.now() - 5000, commandLine: '"AMO Studio.exe" D:\\x\\packages\\host\\dist\\bin.js' };
});
afterEach(() => {
  child.kill();
  rmSync(dir, { recursive: true, force: true });
});
/** The lock of a Host that came to listen. */
const listening = () => {
  put("host.lock", String(pid));
  put("host.json", { url: "http://127.0.0.1:9", port: 9, pid, startedAt: new Date().toISOString() });
};

describe("how the Host stands (R4-12)", () => {
  it("no data dir, nothing there, answering", async () => {
    expect(await watch().look(null, DOWN)).toMatchObject({ kind: "no-dir" });
    expect(await watch().look(dir, DOWN)).toMatchObject({ kind: "none", sessions: null, staleLock: false, canEnd: false, canClear: false });
    listening();
    expect(await watch().look(dir, UP)).toMatchObject({ kind: "ok", pid, sessions: 2, version: "0.9.120", since: expect.any(Number), canEnd: false });
    expect(asked).toBe(0);
  });

  it("not answering: waited for first, then silent; what it cannot say is null; Windows is not asked each time", async () => {
    listening();
    const w = watch({ silentMs: 80 });
    expect(await w.look(dir, DOWN)).toMatchObject({ kind: "waiting", canEnd: false, sessions: null, version: "0.9.118" });
    await new Promise((r) => setTimeout(r, 100));
    expect(await w.look(dir, DOWN)).toMatchObject({ kind: "silent", canEnd: true, pid, sessions: null });
    expect(asked).toBe(1);
    // It answers in between: the wait begins anew.
    await w.look(dir, UP);
    expect(await w.look(dir, DOWN)).toMatchObject({ kind: "waiting" });
  });

  it("starting, with the step it said; loading, before it has the lock", async () => {
    put("host.log", `${stamp(Date.now())} AMO Studio Host 0.9.120 starting (pid ${pid}, Node 24, data: x)\n${stamp(Date.now())} Host start: 载入后台程序 (load, +0.01 s)\n`);
    expect(await watch().look(dir, DOWN)).toMatchObject({ kind: "starting", pid, step: "载入后台程序", canEnd: false });
    put("host.lock", String(pid));
    // An earlier Host's host.json is not this one's.
    put("host.json", { url: "http://127.0.0.1:9", pid: pid + 1 });
    expect(await watch().look(dir, DOWN)).toMatchObject({ kind: "starting", pid, canEnd: false });
  });

  it.each([
    ["upgrade", true, false],
    ["credentials", false, true],
    // Until 12-07 the migration was part of 「database」: only a Host that names 「upgrade」 can be ended there.
    ["database", false, false],
    ["database", true, true],
  ])("a start stuck at %s (host-owner.json: %s): can be ended %s", async (step, owner, can) => {
    const old = Date.now() - 200_000;
    put("host.log", `${stamp(old)} AMO Studio Host 0.9.120 starting (pid ${pid}, Node 24, data: x)\n${stamp(old)} Host start: 这一步 (${step}, +1.00 s)\n`);
    put("host.lock", String(pid));
    if (owner) put("host-owner.json", { pid, exe: detail!.path, version: "0.9.120", at: new Date().toISOString() });
    expect(await watch().look(dir, DOWN)).toMatchObject({ kind: "starting", canEnd: can });
    if (!can) {
      expect(await watch().end(dir, pid, DOWN)).toMatchObject({ ok: false });
      expect(alive()).toBe(true);
    }
  });

  it("a start that says no step (before 12-04) is never ended: it may be at the data's upgrade", async () => {
    put("host.lock", String(pid));
    put("host.log", `${stamp(Date.now() - 900_000)} AMO Studio Host 0.9.90 starting (pid ${pid}, Node 24, data: x)\n`);
    expect(await watch().look(dir, DOWN)).toMatchObject({ kind: "starting", step: null, canEnd: false, whyNotEnd: expect.stringContaining("升级数据") });
  });
});

describe("强制结束", () => {
  it("ends the one the person was shown", async () => {
    listening();
    const w = watch({ silentMs: 1 });
    await w.look(dir, DOWN);
    await new Promise((r) => setTimeout(r, 20));
    expect(await w.end(dir, pid + 1, DOWN)).toMatchObject({ ok: false, message: expect.stringContaining("换了一个进程") });
    expect(await w.end(dir, pid, UP)).toMatchObject({ ok: false, message: expect.stringContaining("又有反应") });
    expect(alive()).toBe(true);
    expect(await w.end(dir, pid, DOWN)).toMatchObject({ ok: true, message: expect.stringContaining(`已结束后台（进程 ${pid}）`) });
    expect(await w.look(dir, DOWN)).toMatchObject({ kind: "none", staleLock: true, canClear: true });
  });

  it("not certain, not ended: another program's command line, or Windows not asked — nor after it looked certain a moment ago", async () => {
    listening();
    const w = watch({ silentMs: 1 });
    await w.look(dir, DOWN);
    await new Promise((r) => setTimeout(r, 20));
    expect(await w.look(dir, DOWN)).toMatchObject({ kind: "silent", canEnd: true });
    for (const d of [{ ...detail!, commandLine: "notepad.exe" }, undefined]) {
      detail = d;
      expect(await w.end(dir, pid, DOWN)).toMatchObject({ ok: false, message: expect.stringContaining("核对不了") });
    }
    expect(alive()).toBe(true);
  });
});

describe("清掉失效的锁", () => {
  it("another program has the pid: cleared; a Host that may be there, or an open database: not", async () => {
    put("host.lock", String(pid));
    expect(await watch().clear(dir, DOWN)).toMatchObject({ ok: false });
    expect(existsSync(join(dir, "host.lock"))).toBe(true);
    const old = new Date(Date.now() - 3600_000);
    utimesSync(join(dir, "host.lock"), old, old);
    detail = { ...detail!, name: "notepad.exe", commandLine: "notepad.exe" };
    expect(await watch().look(dir, DOWN)).toMatchObject({ kind: "foreign", name: "notepad.exe", staleLock: true, canClear: true });
    expect(await watch().clear(dir, DOWN)).toMatchObject({ ok: true });
    expect(existsSync(join(dir, "host.lock"))).toBe(false);
    expect(alive()).toBe(true);
  });

  it.runIf(process.platform === "win32")("its process gone but the database open somewhere: not cleared", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(dir, "studio.db"));
    try {
      db.exec("CREATE TABLE t (x)");
      put("host.lock", "999999");
      expect(await watch().look(dir, DOWN)).toMatchObject({ kind: "none", staleLock: true, canClear: false });
      expect(await watch().clear(dir, DOWN)).toMatchObject({ ok: false, message: expect.stringContaining("数据库") });
      expect(readFileSync(join(dir, "host.lock"), "utf8")).toBe("999999");
    } finally {
      db.close();
    }
  });
});

it("lastStart: the last one not listening; tail: from a line's beginning", () => {
  const a = "2026-12-08 10:00:00 AMO Studio Host 0.9.1 starting (pid 5, Node 24)\n2026-12-08 10:00:01 Host start: 打开数据库 (database, +1.00 s)\n";
  expect(lastStart(a)).toMatchObject({ pid: 5, step: "database", label: "打开数据库" });
  expect(lastStart(`${a}2026-12-08 10:00:02 AMO Studio Host 0.9.1 listening on http://x\n`)).toBeNull();
  put("x.log", "first line\nsecond\nthird\n");
  expect(tail(join(dir, "x.log"), 10)).toEqual({ text: "third\n", size: 24, cut: true });
  expect(tail(join(dir, "x.log"), 99)).toMatchObject({ cut: false });
  mkdirSync(join(dir, "d"));
  expect(tail(join(dir, "none"), 10)).toBeNull();
});
