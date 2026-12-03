import type { Server } from "node:net";

// LOOP_RULES red line 6: Studio listens only on 47900–47999. Servers that would otherwise take any free port (tests,
// mocks, a Host started with port 0) take a free one in 47950–47999 instead; Codex app-servers use 47910–47949 and the
// Host itself defaults to 47900. (Kept in sync with the copy in the other package: host does not depend on testkit at
// runtime, and testkit must not depend on host.)

export const STUDIO_SPARE_PORTS: readonly [number, number] = [47950, 47999];

/**
 * The part of the spare range this e2e worker takes (2026-12-03, R3-8; the same as testkit's workerPortRange): a Host an
 * e2e worker starts inherits TEST_PARALLEL_INDEX (Playwright's, per worker) and AMO_TEST_PORT_SLOTS (the number of
 * workers, e2e/playwright.config.ts), and takes its port in that worker's slice, where no other worker's server is.
 * Without them (vitest, a Host for people) the whole range.
 */
export function workerPortRange(env: Record<string, string | undefined> = process.env, range: readonly [number, number] = STUDIO_SPARE_PORTS): readonly [number, number] {
  const slots = Number(env.AMO_TEST_PORT_SLOTS);
  const index = Number(env.TEST_PARALLEL_INDEX);
  if (!Number.isInteger(slots) || slots < 2 || env.TEST_PARALLEL_INDEX === undefined || !Number.isInteger(index) || index < 0) return range;
  const [lo, hi] = range;
  const size = Math.floor((hi - lo + 1) / slots);
  if (size < 1) return range;
  const slot = index % slots;
  const from = lo + slot * size;
  return [from, slot === slots - 1 ? hi : from + size - 1];
}

/** Listens on a free port of the range (random start, then the next ones) and returns it; by default this e2e worker's slice. */
export async function listenInStudioRange(server: Server, host = "127.0.0.1", range: readonly [number, number] = workerPortRange()): Promise<number> {
  const [lo, hi] = range;
  const count = hi - lo + 1;
  const first = Math.floor(Math.random() * count);
  for (let i = 0; i < count; i++) {
    const port = lo + ((first + i) % count);
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          server.off("listening", onListening);
          reject(err);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, host);
      });
      return port;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EADDRINUSE" && code !== "EACCES") throw err;
    }
  }
  throw new Error(`no free port in ${lo}-${hi}`);
}
