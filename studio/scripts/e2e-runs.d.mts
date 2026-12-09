// For e2e/global-setup.ts (the record itself is plain JS, scripts/e2e-runs.mjs).
/** The runner's environment variable that keeps when the run asked for the e2e lock and when it got it. */
export const RUN_ENV: string;
/** Its value. */
export function runStart(askedAt: number, tookAt: number): string;
