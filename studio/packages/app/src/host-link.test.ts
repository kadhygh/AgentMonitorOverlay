import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { HOST_START_FAILED, HOST_START_STEP } from "@amo-studio/protocol";
import { connectHost, HostStartError, keepHostAlive, startErrorText, startPhaseLabel, stoppedOnPurpose, type HostStartPhase } from "./host-link.js";

// The shell's keepalive (2026-10-27): a Host that stops answering while its process still runs is busy — logged, never
// replaced (a busy one restarted 30 s after a start cut the sessions it was resuming).

let root = "";
afterEach(() => root && removeTempDir(root));

describe("keepHostAlive", () => {
  it("leaves a Host alone that does not answer while its process runs, and says so once", async () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-keepalive-"));
    const lines: string[] = [];
    let restarted = 0;
    const stop = keepHostAlive({
      link: { dataDir: root, hostBin: join(root, "missing.js") },
      // Nothing listens here: every ping fails at once.
      current: () => ({ url: "http://127.0.0.1:9", token: "t", child: null }),
      onRestarted: () => restarted++,
      log: (line) => lines.push(line),
      intervalMs: 20,
      answerMs: 200,
      isAlive: () => true,
    });
    await new Promise((r) => setTimeout(r, 400));
    stop();
    expect(restarted).toBe(0);
    expect(lines).toEqual(["Host has not answered 3 times in a row but its process runs: busy, left alone"]);
  });

  // R4-11 (2026-12-08): the Host crashed and its pid went to another program. Only when that is certain; looked at once
  // a minute, not each round.
  it("starts the Host again when its pid is another program's now, and not while that is unsure", async () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-keepalive-"));
    const bin = join(root, "new-host.mjs");
    writeFileSync(bin, "process.exit(1);");
    const run = async (kind: "unsure" | "foreign") => {
      const lines: string[] = [];
      let looks = 0;
      const busy: number[] = [];
      const stop = keepHostAlive({
        link: { dataDir: root, hostBin: bin, attached: true, stallMs: 5000 },
        current: () => ({ url: "http://127.0.0.1:9", token: "t", child: null }),
        onRestarted: () => undefined,
        log: (line) => lines.push(line),
        intervalMs: 20,
        answerMs: 200,
        isAlive: () => true,
        look: () => (looks++, Promise.resolve({ kind, pid: 4242, name: "game.exe", version: null, started: null })),
        onBusy: (since) => busy.push(since),
      });
      await expect.poll(() => lines.length, { timeout: 5000 }).toBeGreaterThan(kind === "foreign" ? 1 : 0);
      await new Promise((r) => setTimeout(r, 300));
      stop();
      return { lines, looks, busy: busy.length };
    };
    const unsure = await run("unsure");
    expect(unsure.lines).toEqual(["Host has not answered 3 times in a row but its process runs: busy, left alone"]);
    expect(unsure.looks).toBe(1);
    expect(unsure.busy).toBeGreaterThan(1);
    expect((await run("foreign")).lines.slice(0, 2)).toEqual(["pid 4242 is another program now (game.exe): the Host is gone", "Host is not answering and its process is gone; starting it again"]);
  }, 20_000);

  // 2026-10-29: 完全退出 or the platform's 重启 Studio stopped the Host (POST /api/shutdown wrote host-exit.json with its
  // pid): the shell quits with it at the first missed answer instead of starting it again.
  it("does not start again a Host that was asked to stop, and says so at the first missed answer", async () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-keepalive-"));
    writeFileSync(join(root, "host-exit.json"), JSON.stringify({ pid: 4242, reason: "shutdown", at: "2026-10-29T00:00:00.000Z" }));
    const lines: string[] = [];
    let restarted = 0;
    let stoppedCalls = 0;
    const stop = keepHostAlive({
      link: { dataDir: root, hostBin: join(root, "missing.js") },
      current: () => ({ url: "http://127.0.0.1:9", token: "t", child: null, pid: 4242 }),
      onRestarted: () => restarted++,
      onStopped: () => stoppedCalls++,
      log: (line) => lines.push(line),
      intervalMs: 20,
      answerMs: 200,
      isAlive: () => false,
    });
    await new Promise((r) => setTimeout(r, 300));
    stop();
    expect(stoppedCalls).toBe(1);
    expect(restarted).toBe(0);
    expect(lines).toEqual(["Host was asked to stop (host-exit.json); not starting it again"]);
  });

  it("stoppedOnPurpose: only when host-exit.json names that Host", () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-keepalive-"));
    expect(stoppedOnPurpose(root, 4242)).toBe(false);
    writeFileSync(join(root, "host-exit.json"), JSON.stringify({ pid: 4242, reason: "shutdown" }));
    expect(stoppedOnPurpose(root, 4242)).toBe(true);
    // An earlier Host's mark, or a connection without a pid: a crash as before.
    expect(stoppedOnPurpose(root, 77)).toBe(false);
    expect(stoppedOnPurpose(root, undefined)).toBe(false);
  });
});

describe("connectHost", () => {
  // 2026-10-28: a Host that refuses to start says why in words for the person (data of a newer Studio); the shell gets
  // that message as it is, to show it, instead of only "exited with code 4" pointing at host.log.
  it("passes on what a Host that cannot start says, as it is", async () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-hostlink-"));
    const said = "这份数据（D:\\data）被更新版本的 AMO Studio 用过（数据库版本 30，这个版本只认识到 22）。请先把 Studio 更新到新版本再打开。";
    const bin = join(root, "refusing-host.mjs");
    writeFileSync(bin, `process.send({ type: ${JSON.stringify(HOST_START_FAILED)}, message: ${JSON.stringify(said)} }, () => process.exit(4));\n`);
    const err = await connectHost({ dataDir: join(root, "data"), hostBin: bin, attached: true, stallMs: 10_000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostStartError);
    expect((err as HostStartError).forPerson).toBe(said);
    expect((err as HostStartError).message).toBe(said);
  });

  it("says where the log is when a Host exits without a word", async () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-hostlink-"));
    const bin = join(root, "crashing-host.mjs");
    writeFileSync(bin, "process.exit(1);\n");
    const err = await connectHost({ dataDir: join(root, "data"), hostBin: bin, attached: true, stallMs: 10_000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostStartError);
    expect((err as HostStartError).forPerson).toBeNull();
    expect((err as HostStartError).message).toMatch(/Host exited with code 1 at spawn; see .*host\.log/);
  });

  // R3-11 (2026-12-04): the start is followed step by step, and given up only when no step came for a long time — not at
  // a fixed 20 s, which a colleague's busy Host passed with nothing in its log.
  const stepScript = (steps: string[], then: string) =>
    `for (const step of ${JSON.stringify(steps)}) process.send({ type: ${JSON.stringify(HOST_START_STEP)}, step });\n${then}\n`;

  it("passes on each step the Host reports, and says the last one when it fails", async () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-hostlink-"));
    const bin = join(root, "stepping-host.mjs");
    // A step it does not know (an older or newer Host) is left out.
    writeFileSync(bin, stepScript(["load", "database", "nonsense", "claude"], "setTimeout(() => process.exit(1), 200);"));
    const seen: HostStartPhase[] = [];
    const err = await connectHost({ dataDir: join(root, "data"), hostBin: bin, attached: true, stallMs: 10_000, onProgress: (p) => seen.push(p.step) }).catch((e: unknown) => e);
    expect(seen).toEqual(["connect", "spawn", "load", "database", "claude"]);
    expect((err as HostStartError).detail.step).toBe("claude");
    expect((err as HostStartError).message).toMatch(/exited with code 1 at claude/);
    expect(startPhaseLabel("claude")).toBe("准备 Claude 会话");
    expect(startErrorText(err as HostStartError)).toBe("后台（Host）在「准备 Claude 会话」这一步退出了（退出码 1）。");
  });

  it("gives up when no step came for stallMs, ends the Host, and says at which step", async () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-hostlink-"));
    const bin = join(root, "stuck-host.mjs");
    writeFileSync(bin, stepScript(["load", "database"], "setInterval(() => {}, 1000);"));
    const err = await connectHost({ dataDir: join(root, "data"), hostBin: bin, attached: true, stallMs: 600 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostStartError);
    expect((err as HostStartError).detail).toEqual({ step: "database", gaveUp: true });
    expect((err as HostStartError).message).toMatch(/no progress for 1 s at database/);
  });

  it("waits without a limit when stallMs is null, until the person stops it (signal)", async () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-hostlink-"));
    const bin = join(root, "stuck-host.mjs");
    writeFileSync(bin, stepScript(["load"], "setInterval(() => {}, 1000);"));
    const quit = new AbortController();
    const at: HostStartPhase[] = [];
    setTimeout(() => quit.abort(), 1500);
    const began = Date.now();
    const err = await connectHost({ dataDir: join(root, "data"), hostBin: bin, attached: true, stallMs: null, signal: quit.signal, onProgress: (p) => at.push(p.step) }).catch((e: unknown) => e);
    expect(Date.now() - began).toBeGreaterThanOrEqual(1400);
    expect((err as HostStartError).detail).toEqual({ step: "load", quit: true });
    expect(at.at(-1)).toBe("load");
  });

  it("waits for a Host that owns the data dir but does not answer yet, instead of failing at once", async () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-hostlink-"));
    const data = join(root, "data");
    mkdirSync(data, { recursive: true });
    // This test's own process holds the lock (alive); its host.json names an address nothing answers on (as above).
    writeFileSync(join(data, "host.lock"), String(process.pid));
    writeFileSync(join(data, "host.json"), JSON.stringify({ url: "http://127.0.0.1:9", pid: process.pid }));
    writeFileSync(join(data, "host-token"), "t");
    const bin = join(root, "second-host.mjs");
    writeFileSync(bin, "process.exit(3);\n");
    const seen: HostStartPhase[] = [];
    const err = await connectHost({ dataDir: data, hostBin: bin, attached: true, stallMs: 800, onProgress: (p) => seen.push(p.step) }).catch((e: unknown) => e);
    expect(seen).toEqual(["connect", "spawn", "connect"]);
    expect((err as HostStartError).detail).toEqual({ step: "connect", gaveUp: true });
  });
});
