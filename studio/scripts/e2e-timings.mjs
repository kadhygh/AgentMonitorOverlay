#!/usr/bin/env node
// Where the e2e time goes (2026-12-01, the user: 全量越跑越慢). Reads the JSON report every Playwright run leaves
// (e2e/playwright.config.ts → test-results/e2e-report.json) and lists the slowest tests and files, and the share of
// the run each program and the slowest ones take.
//
//   node scripts/e2e-timings.mjs [report.json] [--top 20]
//   node scripts/e2e-timings.mjs --flaky [--since 14d]     which tests failed or passed on a retry, over many runs of
//                                                          this machine (e2e-flaky.mjs; not from the report)
//   node scripts/e2e-timings.mjs --runs [--since 7d]      every e2e run of this machine: how long in all, by folder and
//                                                          by kind, and how long runs waited for one another (R5-16,
//                                                          e2e-runs.mjs)
//
// A test's time is all its attempts (a retry runs it again); the run's time is the report's own (setup included).
// With e2e-load.json beside the report (scripts/e2e-load-reporter.mjs) also each test's load: the CPU its processes
// used (all attempts), how many cores that is on average, their memory at most, how busy the machine was.

import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const STUDIO = resolve(fileURLToPath(import.meta.url), "..", "..");

// Where a test failed and what it said (R6-7, 2026-12-13): the flaky record and the lane kept only the error's first line,
// so the lane's lead-talk.spec.ts:291 of 12-10 could not be told apart between its two toBeInViewport (plans/maintenance.md).

/** 「e2e/studio/a.spec.ts:322」 from Playwright's location ({ file, line }), the file relative to `root` (studio/); null without one. */
export function placeOf(location, root = STUDIO) {
  if (!location?.file || !location.line) return null;
  const file = isAbsolute(location.file) ? relative(root, location.file) : location.file;
  return `${file.replaceAll("\\", "/")}:${location.line}`;
}

export const MESSAGE_LINES = 4;
export const MESSAGE_MAX = 400;

/** An error's first lines that say something (no colours, no empty lines), cut short: never the whole call log or stack. */
export function messageHead(text, lines = MESSAGE_LINES, max = MESSAGE_MAX) {
  const head = String(text ?? "").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim()).slice(0, lines).join("\n");
  return head.length > max ? `${head.slice(0, max - 1)}…` : head;
}

/** Where the first failed attempt of a test failed: { where, message } (where null when Playwright gave no place). */
export function failureOf(error, root = STUDIO) {
  return { where: placeOf(error?.location, root), message: messageHead(error?.message ?? error?.value) };
}

/** Every test of the report: file, title (describe › test), program, time of all attempts, attempts, last status. */
export function testsOf(report) {
  const out = [];
  const walk = (suite, file, path) => {
    const here = suite.file ?? file;
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const results = t.results ?? [];
        // The first attempt that failed (R6-7): of a flaky test, the one before the retry.
        const bad = results.find((r) => r.status && r.status !== (t.expectedStatus ?? "passed") && r.status !== "skipped" && r.status !== "interrupted");
        const error = bad?.errors?.[0] ?? bad?.error;
        const failure = bad && error ? failureOf({ ...error, location: error.location ?? bad.errorLocation }) : null;
        out.push({
          file: spec.file ?? here,
          title: [...path, spec.title].join(" › "),
          project: t.projectName ?? "",
          ms: results.reduce((n, r) => n + (r.duration ?? 0), 0),
          attempts: results.length,
          status: t.status ?? results.at(-1)?.status ?? "",
          // For the e2e lane (e2e-lane.mjs): where the test is written, and whether a run was cut off in it.
          line: spec.line,
          ...(results.some((r) => r.status === "interrupted") ? { interrupted: true } : {}),
          ...(failure ? { failure } : {}),
        });
      }
    }
    // A describe adds its title; a file's own suite does not.
    for (const child of suite.suites ?? []) walk(child, here, child.title === child.file ? path : [...path, child.title]);
  };
  for (const s of report.suites ?? []) walk(s, s.file, []);
  return out;
}

const keyOf = (t) => `${t.project}|${t.file}|${t.title}`;

/** Puts each test's load (e2e-load.json: one entry per attempt) on the tests: cpuMs summed, peakMB the most, machine the mean. */
export function withLoad(tests, load) {
  const by = new Map();
  for (const a of load?.tests ?? []) {
    const k = keyOf(a);
    const cur = by.get(k) ?? { cpuMs: 0, peakMB: 0, machine: [], ms: 0 };
    cur.cpuMs += a.cpuMs;
    cur.ms += a.ms;
    cur.peakMB = Math.max(cur.peakMB, a.peakMB);
    if (a.machine !== null) cur.machine.push(a.machine);
    by.set(k, cur);
  }
  return tests.map((t) => {
    const l = by.get(keyOf(t));
    if (!l) return t;
    return { ...t, cpuMs: l.cpuMs, cores: l.ms ? l.cpuMs / l.ms : 0, peakMB: l.peakMB, machine: l.machine.length ? Math.round(l.machine.reduce((a, b) => a + b, 0) / l.machine.length) : null };
  });
}

/** Sums by a key, largest first. */
export function totals(tests, key) {
  const m = new Map();
  for (const t of tests) {
    const k = key(t);
    const cur = m.get(k) ?? { key: k, ms: 0, count: 0 };
    cur.ms += t.ms;
    cur.cpuMs = (cur.cpuMs ?? 0) + (t.cpuMs ?? 0);
    cur.count += 1;
    m.set(k, cur);
  }
  return [...m.values()].sort((a, b) => b.ms - a.ms);
}

const sec = (ms) => `${(ms / 1000).toFixed(1)} s`;
const min = (ms) => `${(ms / 60_000).toFixed(1)} min`;
const pct = (part, all) => `${all ? ((part / all) * 100).toFixed(0) : 0}%`;

function main(argv) {
  if (argv.includes("--runs")) {
    // Loaded only here, as e2e-flaky.mjs below.
    import("./e2e-runs.mjs")
      .then((m) => m.showRuns(argv))
      .catch((err) => {
        console.error(err.message);
        process.exitCode = 1;
      });
    return;
  }
  if (argv.includes("--flaky")) {
    // Loaded only here: it comes with e2e-lane.mjs, which imports this file.
    import("./e2e-flaky.mjs")
      .then((m) => m.showFlaky(argv))
      .catch((err) => {
        console.error(err.message);
        process.exitCode = 1;
      });
    return;
  }
  const topAt = argv.indexOf("--top");
  const top = topAt >= 0 ? Number(argv[topAt + 1]) || 20 : 20;
  const file = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--top") ?? resolve(STUDIO, "test-results", "e2e-report.json");
  const report = JSON.parse(readFileSync(file, "utf8"));
  const loadFile = join(dirname(file), "e2e-load.json");
  const load = existsSync(loadFile) ? JSON.parse(readFileSync(loadFile, "utf8")) : null;
  const tests = withLoad(testsOf(report), load);
  const loaded = tests.some((t) => t.cpuMs !== undefined);
  const loadText = (t) => (t.cpuMs === undefined ? "" : `  CPU ${sec(t.cpuMs)} · ${t.cores.toFixed(1)} 核 · ${t.peakMB} MB · 机器 ${t.machine ?? "?"}%`);
  const sum = tests.reduce((n, t) => n + t.ms, 0);
  const wall = report.stats?.duration ?? sum;
  const stats = report.stats ?? {};
  console.log(`报告：${file}`);
  console.log(`${tests.length} 条用例，整轮 ${min(wall)}（用例本身合计 ${min(sum)}，其余是启动和收尾）；通过 ${stats.expected ?? "?"}，失败 ${stats.unexpected ?? "?"}，重试后通过 ${stats.flaky ?? "?"}，跳过 ${stats.skipped ?? "?"}`);
  if (!tests.length) return;
  const avg = sum / tests.length;
  const sorted = [...tests].sort((a, b) => b.ms - a.ms);
  const half = (() => {
    let n = 0;
    let acc = 0;
    for (const t of sorted) {
      acc += t.ms;
      n += 1;
      if (acc >= sum / 2) break;
    }
    return n;
  })();
  console.log(`平均每条 ${sec(avg)}；最慢的 ${half} 条占了一半的时间。`);
  if (loaded) {
    const cpu = tests.reduce((n, t) => n + (t.cpuMs ?? 0), 0);
    console.log(`负载（${loadFile}）：每 ${load.sampleMs} ms 采样一次，机器 ${load.cores} 核，${load.workers} 个 worker；用例合计用 CPU ${min(cpu)}，用例之外 ${sec(load.outsideCpuMs)}。「核」是这条用例的进程平均同时占几个核，「机器」是这段时间整台机器忙的比例（含别的程序）。`);
  } else console.log(`没有负载数据（${loadFile}）：Windows 上跑一次 e2e 就有。`);

  console.log("\n按程序：");
  for (const p of totals(tests, (t) => t.project)) console.log(`  ${p.key.padEnd(9)} ${String(p.count).padStart(4)} 条  ${min(p.ms).padStart(9)}  ${pct(p.ms, sum).padStart(4)}${loaded ? `  CPU ${min(p.cpuMs)}，平均 ${(p.cpuMs / p.ms).toFixed(1)} 核` : ""}`);

  console.log(`\n最慢的 ${Math.min(top, sorted.length)} 条：`);
  for (const t of sorted.slice(0, top)) {
    const retried = t.attempts > 1 ? `  (跑了 ${t.attempts} 次，${t.status})` : "";
    console.log(`  ${sec(t.ms).padStart(8)}  ${t.file}  ${t.title}${retried}${loadText(t)}`);
  }
  if (loaded) {
    const heavy = tests.filter((t) => t.cpuMs !== undefined);
    console.log(`
平均占核最多的 ${Math.min(top, heavy.length)} 条（并行时最挤别人的）：`);
    for (const t of [...heavy].sort((a, b) => b.cores - a.cores).slice(0, top)) console.log(`  ${t.cores.toFixed(1).padStart(5)} 核  ${t.file}  ${t.title}${loadText(t)}`);
    console.log(`
内存最多的 ${Math.min(top, heavy.length)} 条：`);
    for (const t of [...heavy].sort((a, b) => b.peakMB - a.peakMB).slice(0, top)) console.log(`  ${String(t.peakMB).padStart(6)} MB  ${t.file}  ${t.title}${loadText(t)}`);
  }

  console.log(`\n最慢的 ${Math.min(top, 20)} 个文件：`);
  for (const f of totals(tests, (t) => t.file).slice(0, Math.min(top, 20))) console.log(`  ${min(f.ms).padStart(9)}  ${pct(f.ms, sum).padStart(4)}  ${String(f.count).padStart(3)} 条  ${f.key}`);

  const retried = tests.filter((t) => t.attempts > 1);
  if (retried.length) {
    console.log(`\n重试过的 ${retried.length} 条（重试多花 ${min(retried.reduce((n, t) => n + t.ms, 0) / 2)} 左右）：`);
    for (const t of retried) console.log(`  ${t.status.padEnd(10)} ${t.file}  ${t.title}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
