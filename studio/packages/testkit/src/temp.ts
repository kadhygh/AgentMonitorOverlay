import { rmSync } from "node:fs";

/** How long a busy temp dir is tried: hooks have 10 s (vitest's default), the rest of theirs included. */
const GIVE_UP_MS = 6000;

/**
 * Removes a test temp dir. Codex processes can hold files (sqlite, logs) for a few seconds after they are killed,
 * so retry for a while and give up quietly; a leftover dir under %TEMP% must not fail a test run.
 *
 * Its own loop, not rmSync's maxRetries (R4-4, 2026-12-07): that waits retryDelay longer after each try, so the 40 tries
 * 250 ms apart meant here came to 205 s, with the worker blocked — a dir something still held failed the hook instead.
 */
export function removeTempDir(dir: string, giveUpMs = GIVE_UP_MS): void {
  const from = Date.now();
  for (;;) {
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      if (Date.now() - from >= giveUpMs) return console.warn(`could not remove ${dir} in ${Date.now() - from} ms: ${String(err)}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}
