import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { step, textSize, logStalls } from "./stalls.js";

// R4-17 (2026-12-08): a stall's line names what the Host was at, with no content; watching costs next to nothing.

const hold = (ms: number) => {
  for (const end = performance.now() + ms; performance.now() < end; );
};

it("names the step, the slow query with its rows, the process started, and nothing of the content", async () => {
  const dir = mkdtempSync(join(tmpdir(), "amo-studio-test-stalls-"));
  const all = StatementSync.prototype.all;
  const lines: string[] = [];
  const stop = logStalls((l) => lines.push(l), () => "2 running");
  const db = new DatabaseSync(join(dir, "a.db"));
  try {
    db.exec("CREATE TABLE t (body TEXT)");
    db.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20000) INSERT INTO t SELECT ? || i FROM n").run("my secret words ".repeat(20));
    await new Promise((r) => setTimeout(r, 250));
    lines.length = 0;
    step("GET /api/things/:id", () => {
      db.prepare("SELECT body\n  FROM t WHERE instr(body, ?) > 0").all("secret");
      step("inner", () => hold(50));
      hold(600);
      return "x".repeat(2_500_000);
    }, textSize);
    const child = spawn(process.execPath, ["--version", "my-secret-argument"], { windowsHide: true, stdio: "ignore" });
    await new Promise((r) => child.on("exit", r));
    await expect.poll(() => lines.filter((l) => l.startsWith("Host stalled")).length).toBe(1);
    const line = lines.find((l) => l.startsWith("Host stalled"))!;
    expect(line).toMatch(/^Host stalled \d+ms \(event loop\): GET \/api\/things\/:id \d+ms \(2\.5 MB\) · sql \d+ms\/1 · start \d+ms\/1 · top: .*SELECT body FROM t WHERE instr\(body, \?\) > 0 \d+ms \(20000 rows\)/);
    expect(line).toContain("start node.exe");
    expect(line).toMatch(/Host cpu at least \d+% · (computer at least \d+% · )?2 running · rss /);
    expect(line).not.toContain("secret");
    expect(line).not.toContain("inner");
  } finally {
    stop();
    db.close();
    removeTempDir(dir);
  }
  expect(StatementSync.prototype.all).toBe(all);
});

it("adds a few microseconds to a query at most", () => {
  const db = new DatabaseSync(":memory:");
  const q = db.prepare("SELECT 1 AS one");
  const run = () => {
    const began = performance.now();
    for (let i = 0; i < 100_000; i++) q.get();
    return (performance.now() - began) * 10;
  };
  run();
  const before = run();
  const stop = logStalls(() => undefined);
  run();
  const after = run();
  stop();
  db.close();
  console.log(`one query: ${before.toFixed(0)} ns, watched ${after.toFixed(0)} ns`);
  expect(after - before).toBeLessThan(5000);
});
