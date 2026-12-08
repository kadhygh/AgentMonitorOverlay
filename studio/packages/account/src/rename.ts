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
