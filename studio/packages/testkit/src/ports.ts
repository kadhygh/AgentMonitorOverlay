import type { Server } from "node:net";

// LOOP_RULES red line 6: Studio listens only on 47900–47999. Servers that would otherwise take any free port (tests,
// mocks, a Host started with port 0) take a free one in 47950–47999 instead; Codex app-servers use 47910–47949 and the
// Host itself defaults to 47900. (Kept in sync with the copy in the other package: host does not depend on testkit at
// runtime, and testkit must not depend on host.)

export const STUDIO_SPARE_PORTS: readonly [number, number] = [47950, 47999];

/**
 * The part of the spare range this e2e worker takes (2026-12-03, R3-8, the e2e run with 4 workers): Playwright gives each
 * worker TEST_PARALLEL_INDEX, e2e/playwright.config.ts puts the number of workers in AMO_TEST_PORT_SLOTS, and the range is
 * cut into that many slices, one per worker. A port another worker's server let go was taken by this one's in the
 * meantime: nav-order.spec.ts reopens Studio on its first Host's port and that Host could not listen (2 runs in 8 with 4
 * workers). The Host (net.ts) and every process an e2e worker starts inherit both variables. Without them (vitest, a Host
 * for people) the whole range.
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

/**
 * A port for an address a test only pretends something listens on (it answers the requests to it itself — a routed
 * fetch, a host.json nobody connects to): the highest of the range that none of `taken` has, where `taken` are the
 * servers the test really talks to (their urls or ports). A port written by hand in that range is taken by such a
 * server one run in 50 (2026-11-16: platform.test.ts's stand-in Host at a fixed 47999 answered the fake team server's
 * own requests, and 自动打包 stopped on it twice); scripts/test-ports.test.mjs refuses one. In an e2e worker, of its own
 * slice (workerPortRange): another worker's servers are not in `taken`.
 */
export function standInPort(...taken: Array<number | string | URL>): number {
  const used = new Set(taken.map((t) => (typeof t === "number" ? t : Number(new URL(String(t)).port))));
  const [lo, hi] = workerPortRange();
  for (let port = hi; port >= lo; port--) if (!used.has(port) && !kept.has(port)) return port;
  throw new Error("no port left for a stand-in: every port of the spare range is taken");
}

/** Ports kept for a server the test starts later itself (keepStudioPort). */
const kept = new Set<number>();

/**
 * Keeps `port` out of what listenInStudioRange and standInPort in this process give, until the returned function is
 * called (2026-12-03, R3-8): nav-order.spec.ts reopens Studio on its first Host's port, and the mocks launchStudio
 * starts before it must not take that port first.
 */
export function keepStudioPort(port: number): () => void {
  kept.add(port);
  return () => {
    kept.delete(port);
  };
}

/**
 * The ports this process was handed already (2026-11-23). A test's server closed and the next test's server on the same
 * port meet the client's pooled keep-alive sockets to the old one: the request fails with ECONNRESET. Found when
 * mirror.test.ts moved from port 0 to this range, where two of its fake mirrors shared a port now and then (with the
 * range narrowed to two ports it failed every other run, to one port 3 tests every run). So a port is handed out again
 * only once the rest of the range has been.
 */
const handedOut = new Set<number>();

/** The order to try `ports` in: not handed out yet first, then (all of them were, or are taken) any free one. */
export function portsInTurn(ports: readonly number[], handed: ReadonlySet<number>): number[] {
  return [...ports.filter((p) => !handed.has(p)), ...ports.filter((p) => handed.has(p))];
}

/** Notes `port` of `ports` as handed out; once every one of them was, a new round starts with only `port` in it. */
export function noteHandedOut(handed: Set<number>, ports: readonly number[], port: number): void {
  if (ports.every((p) => p === port || handed.has(p))) for (const p of ports) handed.delete(p);
  handed.add(port);
}

/**
 * Listens on a free port of the range (random start, then the next ones; one not handed out yet first) and returns it.
 * By default the range is this e2e worker's slice of the spare range (workerPortRange; the whole range outside e2e); a
 * port kept by keepStudioPort is passed over.
 */
export async function listenInStudioRange(server: Server, host = "127.0.0.1", range: readonly [number, number] = workerPortRange()): Promise<number> {
  const [lo, hi] = range;
  const count = hi - lo + 1;
  const first = Math.floor(Math.random() * count);
  const ports = Array.from({ length: count }, (_, i) => lo + ((first + i) % count)).filter((p) => !kept.has(p));
  for (const port of portsInTurn(ports, handedOut)) {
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
      noteHandedOut(handedOut, ports, port);
      return port;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EADDRINUSE" && code !== "EACCES") throw err;
    }
  }
  throw new Error(`no free port in ${lo}-${hi}`);
}
