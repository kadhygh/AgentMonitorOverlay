import { renameSync } from "node:fs";

/** Errors Windows gives while another program has a file open: an antivirus scanning what was just written. */
const HELD = new Set(["EPERM", "EACCES", "EBUSY"]);
export const isHeld = (err: unknown): boolean => HELD.has((err as NodeJS.ErrnoException | null)?.code ?? "");

/**
 * renameSync, tried again for a while when the file or folder is held (2026-11-03: 火绒 opens a freshly downloaded exe
 * or dll to scan it, and while it does Windows refuses to rename the folder they are in — the platform's update to
 * 0.9.17 failed so; a moment later the same rename went through). Up to `waitMs`, then the error as it is.
 */
export async function renamePatiently(from: string, to: string, waitMs = 30_000, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<void> {
  const until = Date.now() + waitMs;
  for (let pause = 100; ; pause = Math.min(pause * 2, 2000)) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      if (!isHeld(err) || Date.now() + pause > until) throw err;
      await sleep(pause);
    }
  }
}

/** When a file was last still held after the wait (whileHeld), by its path. */
const stuck = new Map<string, number>();
const STUCK_MS = 60_000;

/**
 * The same for code that is not async (R5-5, 12-09: 便签's pages, 待办's copy, the platform's login and install records):
 * `attempt` tried again while `file` is held, up to `waitMs`, then its error as it is. It blocks the thread meanwhile:
 * as a rule some ms, and no other write of this program gets in between a caller's read and its write. A file held on and
 * on costs that wait once: until it goes through, or a minute passes without a try, the next ones are tried once only, so
 * saving while typing does not freeze the window each time.
 */
export function whileHeld<T>(file: string, attempt: () => T, waitMs = 1000): T {
  const until = Date.now() - (stuck.get(file) ?? -Infinity) < STUCK_MS ? 0 : Date.now() + waitMs;
  for (let pause = 10; ; pause = Math.min(pause * 2, 100)) {
    try {
      const done = attempt();
      stuck.delete(file);
      return done;
    } catch (err) {
      if (!isHeld(err)) throw err;
      if (Date.now() + pause > until) {
        stuck.set(file, Date.now());
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause);
    }
  }
}
