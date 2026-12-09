#!/usr/bin/env node
// npm run e2e (2026-12-01): build, then the relay specs' client, then Playwright with the arguments given.
//
//   npm run e2e [-- [--no-wait] <playwright arguments>]
//
// Another folder's e2e running: the tests wait for it (one run on the machine at a time, scripts/e2e-lock.mjs, R3-13);
// --no-wait stops instead.
//
// The relay specs load the client's content from release/relay/client (what the service hands out), which npm run
// build leaves alone: an older copy fails them by the dozen (12-01: 10 relay specs failed on an 11-25 copy, the
// 11-26/27 relay-ui features missing). relay-ui also takes code from ui and relay, so it is rebuilt each time rather
// than judged by dates (about half a minute in a full run of about ten); skipped only when no relay spec can run.
// Only built here (scripts/relay-release.mjs), nothing is published.
//
// With 4 workers (e2e/playwright.config.ts) and one retry unless --retries is given (2026-12-03, R3-8, the user): a test
// that failed and passed on its retry is listed as flaky at the end, and is told apart as AGENTS.md says.

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lockArgs } from "./e2e-lock.mjs";

const STUDIO = resolve(fileURLToPath(import.meta.url), "..", "..");

/** Whether a Playwright run with these arguments can run relay specs: --project picks them, or spec paths do. */
export function relayMayRun(args) {
  const projects = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--project=")) projects.push(a.slice("--project=".length));
    else if (a === "--project" && args[i + 1]) projects.push(args[++i]);
  }
  if (projects.length) return projects.includes("relay");
  const paths = args.filter((a) => !a.startsWith("-") && /\.spec\.ts|^e2e[\\/]|[\\/]e2e[\\/]/.test(a));
  if (paths.length) return paths.some((p) => /(^|[\\/])relay[\\/]/.test(p.replace(/^e2e[\\/]/, "")));
  return true;
}

/** The arguments with --retries=1 added, unless they name --retries themselves. */
export function withRetries(args) {
  return args.some((a) => /^--retries(=|$)/.test(a)) ? args : [...args, "--retries=1"];
}

/** The shell joins the arguments as they are: one with a space (--grep "两个 词") is quoted. */
const quoted = (a) => (/[\s&|<>^()"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

function run(cmd, argv) {
  console.log(`\n> ${cmd} ${argv.join(" ")}`);
  const r = spawnSync(cmd, argv.map(quoted), { cwd: STUDIO, stdio: "inherit", shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function main(argv) {
  // Its runs' record says how they were started (R5-16, e2e-runs.mjs); the lane's own run stays the lane's.
  process.env.AMO_E2E_KIND ??= "full";
  // One run on the machine at a time (R3-13, scripts/e2e-lock.mjs): Playwright's global setup waits for it.
  const { args, stop } = lockArgs(argv);
  if (stop) {
    console.error(stop);
    process.exit(1);
  }
  run("npm", ["run", "build"]);
  if (relayMayRun(args)) run("npm", ["run", "relay:release"]);
  else console.log("\n(这次跑不到 relay 的 spec，不构建中转客户端)");
  run("npx", ["playwright", "test", "-c", "e2e/playwright.config.ts", ...withRetries(args)]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
