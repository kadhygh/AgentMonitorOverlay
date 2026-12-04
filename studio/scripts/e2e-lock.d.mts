// For e2e/global-setup.ts (the lock itself is plain JS, scripts/e2e-lock.mjs).
/** Takes the machine's e2e lock for `dir`, waiting while another run holds it (throws at once with `wait: false`); returns its release. */
export function takeE2eLock(options: { dir: string; path?: string; wait?: boolean; pollMs?: number; log?: (line: string) => void }): Promise<() => void>;
