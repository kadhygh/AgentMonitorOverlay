import { defineConfig } from "@playwright/test";

// R4-3 (2026-12-07): how to run it is at the top of measure.spec.ts. The e2e lock keeps other folders' e2e apart from it.
export default defineConfig({
  testDir: ".",
  globalSetup: "../../e2e/global-setup.ts",
  timeout: 20 * 60_000,
  workers: 1,
  retries: 0,
  reporter: "list",
  outputDir: "../../test-results/long-conversation",
});
