import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { takeE2eLock } from "../scripts/e2e-lock.mjs";
import { RUN_ENV, runStart } from "../scripts/e2e-runs.mjs";

// One e2e run on this machine at a time (2026-12-04, R3-13, scripts/e2e-lock.mjs): runs in the runner's process before
// the first test, whoever started it (npm run e2e, e2e:related --run, npx playwright test); what it returns is called
// when the run ends. AMO_E2E_LOCK=nowait: stop instead of waiting (npm run e2e -- --no-wait).
// When it asked for the lock and got it stay in the runner's environment for the run's record (R5-16, e2e-runs.mjs),
// written at the end by e2e-load-reporter.mjs.
export default async function globalSetup(): Promise<() => void> {
  const studio = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const askedAt = Date.now();
  const release = await takeE2eLock({ dir: studio, wait: process.env.AMO_E2E_LOCK !== "nowait" });
  process.env[RUN_ENV] = runStart(askedAt, Date.now());
  return release;
}
