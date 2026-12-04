import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { heldBy, lockArgs, pidAlive, STALE_MS, takeE2eLock } from "./e2e-lock.mjs";

// One e2e run on the machine at a time (R3-13): taking the lock, waiting for it, and a lock that counts for nothing.
describe("e2e lock", () => {
  let dir;
  let path;
  const lines = [];
  const log = (l) => lines.push(l);
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "amo-e2e-lock-test-"));
    path = join(dir, "amo-e2e.lock");
    lines.length = 0;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** A pid that ran and is gone. */
  const goneP = () => spawnSync(process.execPath, ["-e", ""]).pid;

  it("takes a free lock with the folder, the pid and the time, and lets it go", async () => {
    const release = await takeE2eLock({ dir: "G:/A/studio", path, log });
    const held = JSON.parse(readFileSync(path, "utf8"));
    expect(held).toMatchObject({ dir: "G:/A/studio", pid: process.pid });
    expect(Number.isNaN(Date.parse(held.startedAt))).toBe(false);
    expect(lines).toEqual([]);
    release();
    expect(existsSync(path)).toBe(false);
  });

  it("says who holds it and stops at once without waiting", async () => {
    writeFileSync(path, JSON.stringify({ dir: "G:/B/studio", pid: process.pid, startedAt: "2026-12-04T05:46:00.000Z" }));
    await expect(takeE2eLock({ dir: "G:/A/studio", path, wait: false, log })).rejects.toThrow(/G:\/B\/studio 在跑 e2e（进程 \d+，\d\d:\d\d 开始）。没有等/);
  });

  it("waits while another run holds it and goes on once it is let go", async () => {
    const first = await takeE2eLock({ dir: "G:/B/studio", path, log });
    let got = null;
    const waiting = takeE2eLock({ dir: "G:/A/studio", path, pollMs: 20, log }).then((r) => (got = r));
    await new Promise((r) => setTimeout(r, 150));
    expect(got).toBeNull();
    expect(lines.some((l) => l.includes("G:/B/studio 在跑 e2e") && l.includes("等它跑完"))).toBe(true);
    first();
    await waiting;
    expect(JSON.parse(readFileSync(path, "utf8")).dir).toBe("G:/A/studio");
    expect(lines.at(-1)).toContain("轮到这里了");
    got();
  });

  it("takes over a lock whose process is gone", async () => {
    const gone = goneP();
    expect(pidAlive(gone)).toBe(false);
    expect(pidAlive(process.pid)).toBe(true);
    writeFileSync(path, JSON.stringify({ dir: "G:/B/studio", pid: gone, startedAt: new Date().toISOString() }));
    expect(heldBy(path)).toBeNull();
    const release = await takeE2eLock({ dir: "G:/A/studio", path, wait: false, log });
    expect(JSON.parse(readFileSync(path, "utf8")).dir).toBe("G:/A/studio");
    expect(lines[0]).toContain(`进程 ${gone} 已经不在了，不算数了`);
    release();
  });

  it("takes over a lock nobody touched for longer than STALE_MS (its pid used again by another program)", async () => {
    writeFileSync(path, JSON.stringify({ dir: "G:/B/studio", pid: process.pid, startedAt: new Date().toISOString() }));
    const old = new Date(Date.now() - STALE_MS - 60_000);
    utimesSync(path, old, old);
    const release = await takeE2eLock({ dir: "G:/A/studio", path, wait: false, log });
    expect(JSON.parse(readFileSync(path, "utf8")).dir).toBe("G:/A/studio");
    expect(lines[0]).toMatch(/分钟没有更新，不算数了/);
    release();
  });

  it("lets go only of its own lock", async () => {
    const release = await takeE2eLock({ dir: "G:/A/studio", path, log });
    // Taken over meanwhile (this run looked gone to another).
    writeFileSync(path, JSON.stringify({ dir: "G:/B/studio", pid: process.pid, startedAt: new Date().toISOString() }));
    release();
    expect(JSON.parse(readFileSync(path, "utf8")).dir).toBe("G:/B/studio");
  });

  it("--no-wait: taken out of the arguments, passed on, and stops before the build when another run holds the lock", () => {
    const env = {};
    expect(lockArgs(["--no-wait", "--project", "studio"], { env, log, path })).toEqual({ args: ["--project", "studio"], stop: null });
    expect(env.AMO_E2E_LOCK).toBe("nowait");
    writeFileSync(path, JSON.stringify({ dir: "G:/B/studio", pid: process.ppid, startedAt: new Date().toISOString() }));
    expect(lockArgs(["--no-wait"], { env: {}, log, path }).stop).toMatch(/G:\/B\/studio 在跑 e2e.*没有等（--no-wait）/);
    // Waiting: said before the build, then the global setup waits.
    expect(lockArgs([], { env: {}, log, path })).toEqual({ args: [], stop: null });
    expect(lines.at(-1)).toMatch(/G:\/B\/studio 在跑 e2e.*先构建，跑测试前等它跑完/);
  });
});
