import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { takeE2eLock } from "../scripts/e2e-lock.mjs";

// One e2e run on this machine at a time (2026-12-04, R3-13, scripts/e2e-lock.mjs): runs in the runner's process before
// the first test, whoever started it (npm run e2e, e2e:related --run, npx playwright test); what it returns is called
// when the run ends. AMO_E2E_LOCK=nowait: stop instead of waiting (npm run e2e -- --no-wait).
export default async function globalSetup(): Promise<() => void> {
  const studio = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  return takeE2eLock({ dir: studio, wait: process.env.AMO_E2E_LOCK !== "nowait" });
}
