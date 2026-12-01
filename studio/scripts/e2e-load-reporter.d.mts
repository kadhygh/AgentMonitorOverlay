// For e2e/playwright.config.ts, which imports the reporter's worker side (the reporter itself is plain JS).
/** In a worker: notes which process this worker is, for the load reporter. */
export function noteWorkerPid(): void;
