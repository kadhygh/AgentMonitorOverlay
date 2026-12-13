#!/usr/bin/env node
// The e2e a 中转 deploy runs first (2026-12-13, R6-6, the user: 部署命令自己先跑一遍中转相关的 e2e，挂了不部署).
// `release -- relay-service` is by hand and has no full e2e gate (plans/done/e2e-flow.md), and since R6-4 a merge runs
// only the specs that use what changed directly, which are none for the relay packages. Every spec that starts a real
// 中转 server: the client's (e2e/relay) and what Studio and the 便签 do through the server (team, cowork, remote,
// 待办). Whatever changed since the last deploy: the server is one build for everyone, and picking by changes would miss
// what the Studio side does with it.
//
//   node scripts/relay-e2e.mjs [--list]
//
// scripts/e2e-full.mjs builds (with the client, relay:release) and runs them: 4 workers (relay at most 2), one retry, the
// e2e lock (another folder's run is waited for), below normal priority. A test that passed only on its retry is listed
// and does not stop the deploy. The screenshots the run writes over are put back. Exit 1: a test failed, or the run did
// not finish.

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { constants, setPriority } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { laneLine, restoreShots, untrackedShots } from "./e2e-lane.mjs";
import { loadSpecs } from "./e2e-related.mjs";

const STUDIO = resolve(fileURLToPath(import.meta.url), "..", "..");

/** The specs that start a 中转 server (by their text, so that a new one is taken without being listed here). */
export const relaySpecs = (specs) => specs.filter((s) => s.text.includes("startRelayServer(")).map((s) => s.path).sort();

/** What a run's line (e2e-lane.mjs laneLine) says, and whether the deploy may go on. */
export function outcome(line, files) {
  const list = (names) => names.map((n) => `  ${n}`).join("\n");
  const out = [`\n中转的 e2e：${files} 个 spec 文件，过 ${line.passed}，挂 ${line.failed.length}，重试后过 ${line.flaky.length}，跳过 ${line.skipped}，用时 ${(line.ms / 60_000).toFixed(1)} 分钟`];
  if (line.flaky.length) out.push(`重试才过（不拦部署，照 AGENTS.md「测试失败先分清是不是偶发」记下来）：\n${list(line.flaky)}`);
  if (line.failed.length) out.push(`挂了 ${line.failed.length} 条：\n${list(line.failed)}`);
  if (line.stopped) out.push(`没跑完：${line.stopped}`);
  return { ok: !line.failed.length && !line.stopped, text: out.join("\n") };
}

/** Tracked screenshots already changed before the run: somebody's, not to be put back. */
const changedShots = (repo) => execFileSync("git", ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=no", "--", "studio/screenshots"], { cwd: repo, encoding: "utf8", windowsHide: true }).split("\0").filter(Boolean).map((e) => e.slice(3));

function main(argv) {
  const specs = relaySpecs(loadSpecs());
  if (argv.includes("--list")) return console.log(specs.join("\n"));
  // None found is not a pass (the server's starter renamed, say).
  if (!specs.length) throw new Error("没有找到起中转服务的 spec（startRelayServer），改了名字的话跟着改 scripts/relay-e2e.mjs");
  try {
    setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // not allowed here: it runs at normal priority
  }
  const repo = resolve(STUDIO, "..");
  const reportFile = join(STUDIO, "test-results", "e2e-report.json");
  // A build that fails leaves Playwright out: the last run's report must not pass for this one's.
  rmSync(reportFile, { force: true });
  const keep = changedShots(repo);
  const before = untrackedShots(repo);
  const startedAt = Date.now();
  // Its runs' record says how they were started (e2e-runs.mjs); e2e-full keeps what it finds.
  process.env.AMO_E2E_KIND = "deploy";
  console.log(`部署中转前跑起中转服务的 e2e：${specs.length} 个 spec 文件`);
  let res;
  let report = null;
  try {
    res = spawnSync(process.execPath, [join(STUDIO, "scripts", "e2e-full.mjs"), ...specs], { cwd: STUDIO, stdio: "inherit" });
    try {
      report = JSON.parse(readFileSync(reportFile, "utf8"));
    } catch {
      // no report: laneLine says so
    }
  } finally {
    restoreShots(repo, before, keep);
  }
  const { ok, text } = outcome(laneLine({ sha: null, subject: null, startedAt, ms: Date.now() - startedAt, report, exit: res.status, step: "构建或开跑前" }), specs.length);
  console.log(text);
  if (!ok) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
