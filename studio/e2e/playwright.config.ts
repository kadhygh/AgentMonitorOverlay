import { defineConfig } from "@playwright/test";
import { noteWorkerPid } from "../scripts/e2e-load-reporter.mjs";

// Each worker loads this file too: it notes its pid, so the load reporter knows which processes are whose.
noteWorkerPid();

// Electron end-to-end tests of AMO Studio and the programs that come with it (the 便签, the Reviewer). Windows stay hidden and never take focus; screenshots use webContents.capturePage.
export default defineConfig({
  // One folder per program (2026-10-23): `--project notes` runs the 便签's alone; support/ holds the launch helpers.
  projects: [
    { name: "studio", testDir: "./studio" },
    { name: "notes", testDir: "./notes" },
    { name: "reviewer", testDir: "./reviewer" },
    { name: "relay", testDir: "./relay" },
    { name: "platform", testDir: "./platform" },
  ],
  timeout: 90_000,
  workers: 1,
  // The JSON report (2026-12-01, the user: 全量越跑越慢): every run leaves each test's time there, and
  // scripts/e2e-timings.mjs lists the slowest. In test-results/, which a run clears first, so it is the last run's.
  // Beside it each test's load (CPU, memory, how busy the machine was): test-results/e2e-load.json, read by the same script.
  reporter: [["list"], ["json", { outputFile: "../test-results/e2e-report.json" }], ["../scripts/e2e-load-reporter.mjs"]],
  outputDir: "../test-results",
});
