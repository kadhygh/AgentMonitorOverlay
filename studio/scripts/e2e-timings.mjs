#!/usr/bin/env node
// Where the e2e time goes (2026-12-01, the user: 全量越跑越慢). Reads the JSON report every Playwright run leaves
// (e2e/playwright.config.ts → test-results/e2e-report.json) and lists the slowest tests and files, and the share of
// the run each program and the slowest ones take.
//
//   node scripts/e2e-timings.mjs [report.json] [--top 20]
//
// A test's time is all its attempts (a retry runs it again); the run's time is the report's own (setup included).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const STUDIO = resolve(fileURLToPath(import.meta.url), "..", "..");

/** Every test of the report: file, title (describe › test), program, time of all attempts, attempts, last status. */
export function testsOf(report) {
  const out = [];
  const walk = (suite, file, path) => {
    const here = suite.file ?? file;
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const results = t.results ?? [];
        out.push({
          file: spec.file ?? here,
          title: [...path, spec.title].join(" › "),
          project: t.projectName ?? "",
          ms: results.reduce((n, r) => n + (r.duration ?? 0), 0),
          attempts: results.length,
          status: t.status ?? results.at(-1)?.status ?? "",
        });
      }
    }
    // A describe adds its title; a file's own suite does not.
    for (const child of suite.suites ?? []) walk(child, here, child.title === child.file ? path : [...path, child.title]);
  };
  for (const s of report.suites ?? []) walk(s, s.file, []);
  return out;
}

/** Sums by a key, largest first. */
export function totals(tests, key) {
  const m = new Map();
  for (const t of tests) {
    const k = key(t);
    const cur = m.get(k) ?? { key: k, ms: 0, count: 0 };
    cur.ms += t.ms;
    cur.count += 1;
    m.set(k, cur);
  }
  return [...m.values()].sort((a, b) => b.ms - a.ms);
}

const sec = (ms) => `${(ms / 1000).toFixed(1)} s`;
const min = (ms) => `${(ms / 60_000).toFixed(1)} min`;
const pct = (part, all) => `${all ? ((part / all) * 100).toFixed(0) : 0}%`;

function main(argv) {
  const topAt = argv.indexOf("--top");
  const top = topAt >= 0 ? Number(argv[topAt + 1]) || 20 : 20;
  const file = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--top") ?? resolve(STUDIO, "test-results", "e2e-report.json");
  const report = JSON.parse(readFileSync(file, "utf8"));
  const tests = testsOf(report);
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

  console.log("\n按程序：");
  for (const p of totals(tests, (t) => t.project)) console.log(`  ${p.key.padEnd(9)} ${String(p.count).padStart(4)} 条  ${min(p.ms).padStart(9)}  ${pct(p.ms, sum).padStart(4)}`);

  console.log(`\n最慢的 ${Math.min(top, sorted.length)} 条：`);
  for (const t of sorted.slice(0, top)) {
    const retried = t.attempts > 1 ? `  (跑了 ${t.attempts} 次，${t.status})` : "";
    console.log(`  ${sec(t.ms).padStart(8)}  ${t.file}  ${t.title}${retried}`);
  }

  console.log(`\n最慢的 ${Math.min(top, 20)} 个文件：`);
  for (const f of totals(tests, (t) => `${t.project}/${t.file}`).slice(0, Math.min(top, 20))) console.log(`  ${min(f.ms).padStart(9)}  ${pct(f.ms, sum).padStart(4)}  ${String(f.count).padStart(3)} 条  ${f.key}`);

  const retried = tests.filter((t) => t.attempts > 1);
  if (retried.length) {
    console.log(`\n重试过的 ${retried.length} 条（重试多花 ${min(retried.reduce((n, t) => n + t.ms, 0) / 2)} 左右）：`);
    for (const t of retried) console.log(`  ${t.status.padEnd(10)} ${t.file}  ${t.title}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
