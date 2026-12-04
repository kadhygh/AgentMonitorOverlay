import { defineConfig } from "@playwright/test";
import { noteWorkerPid } from "../scripts/e2e-load-reporter.mjs";

// Each worker loads this file too: it notes its pid, so the load reporter knows which processes are whose.
noteWorkerPid();

// 4 workers (2026-12-03, R3-7/R3-8, the user): one at a time the full run took 26 min with the machine 2–5 % busy; with
// 4 it took 10.6 min (each test about 1.2–1.4 × as long). --workers on the command line still wins.
const WORKERS = 4;

/** The workers this run has: --workers / -j from the command line (the runner's), else WORKERS. */
function workersAsked(argv: readonly string[]): number {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const m = /^(?:--workers|-j)=?(.*)$/.exec(a);
    if (!m) continue;
    const v = m[1] || argv[i + 1] || "";
    const n = Number(v);
    if (Number.isInteger(n) && n > 0) return n;
    return WORKERS; // a percentage: not known here, the default slices still keep workers apart mostly
  }
  return WORKERS;
}

// Each worker takes its servers' ports in its own slice of 47950–47999 (testkit workerPortRange, host/src/net.ts): the
// runner sets this before it starts the workers, which inherit it (and so do the Studios, Hosts and mocks they start).
// The workers load this file again without the command line: what the runner set stays.
process.env.AMO_TEST_PORT_SLOTS ??= String(workersAsked(process.argv));

// Electron end-to-end tests of AMO Studio and the programs that come with it (the 便签, the Reviewer). Windows stay hidden and never take focus; screenshots use webContents.capturePage.
export default defineConfig({
  // One folder per program (2026-10-23): `--project notes` runs the 便签's alone; support/ holds the launch helpers.
  projects: [
    // The long files that run one test after another first (R3-9, 2026-12-04): platform.spec.ts (1.3 min) and
    // relay.spec.ts (1 min) run last had the end of a full run to themselves, one worker busy for its last 1–1.5 min.
    { name: "platform", testDir: "./platform" },
    // At most 2 at once (2026-12-03): a relay test runs several clients, 2–6.5 GB each.
    { name: "relay", testDir: "./relay", workers: 2 },
    { name: "studio", testDir: "./studio" },
    { name: "notes", testDir: "./notes" },
    { name: "reviewer", testDir: "./reviewer" },
  ],
  // One run on the machine at a time (R3-13): waits while another folder's run holds the lock (scripts/e2e-lock.mjs).
  globalSetup: "./global-setup.ts",
  timeout: 90_000,
  workers: WORKERS,
  // The JSON report (2026-12-01, the user: 全量越跑越慢): every run leaves each test's time there, and
  // scripts/e2e-timings.mjs lists the slowest. In test-results/, which a run clears first, so it is the last run's.
  // Beside it each test's load (CPU, memory, how busy the machine was): test-results/e2e-load.json, read by the same script.
  reporter: [["list"], ["json", { outputFile: "../test-results/e2e-report.json" }], ["../scripts/e2e-load-reporter.mjs"]],
  outputDir: "../test-results",
});
