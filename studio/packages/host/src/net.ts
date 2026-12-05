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

/**
 * The Host's own port taken by another program (R3-23, 2026-12-06): before, the listen's error went uncaught and the Host
 * stayed up listening on nothing, the shell waiting for it to time out. `holder`: that program, when it could be found.
 */
export class PortInUseError extends Error {
  constructor(
    readonly port: number,
    readonly holder: string | null,
  ) {
    super(`端口 ${port} 被别的程序占用${holder ? `（${holder}）` : ""}`);
    this.name = "PortInUseError";
  }
}

/**
 * Listens on `port`, a fixed one (47900, or AMO_STUDIO_PORT). Taken: tried again for `waitMs` — a Host just stopped (the
 * platform's 重启, 重启 Studio) may not have let it go yet — then PortInUseError with the program holding it.
 */
export async function listenOnPort(server: Server, port: number, options: { host?: string; waitMs?: number; stepMs?: number; holderOf?: (port: number) => Promise<string | null> } = {}): Promise<void> {
  const deadline = Date.now() + (options.waitMs ?? 2500);
  for (;;) {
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
        server.listen(port, options.host ?? "127.0.0.1");
      });
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
      if (Date.now() >= deadline) throw new PortInUseError(port, await (options.holderOf ?? portHolder)(port).catch(() => null));
      await new Promise((r) => setTimeout(r, options.stepMs ?? 250));
    }
  }
}

/** The program listening on `port` here (Windows: netstat, then tasklist), as 「node.exe，进程 1234」; null when not found. */
export async function portHolder(port: number): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const { execFile } = await import("node:child_process");
  const run = (file: string, args: string[]) =>
    new Promise<string>((resolve, reject) => execFile(file, args, { timeout: 2000, windowsHide: true, encoding: "utf8" }, (err, out) => (err ? reject(err) : resolve(out))));
  const pid = listeningPid(await run("netstat", ["-ano", "-p", "tcp"]), port);
  if (!pid) return null;
  const name = (await run("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]).catch(() => "")).match(/^"([^"]+)"/m)?.[1];
  return name ? `${name}，进程 ${pid}` : `进程 ${pid}`;
}

/** The pid listening on `port` (any local address) in netstat -ano's lines, or null. */
export function listeningPid(netstat: string, port: number): number | null {
  for (const line of netstat.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols[0] !== "TCP" || cols[3] !== "LISTENING" || !cols[1]?.endsWith(`:${port}`)) continue;
    const pid = Number(cols[4]);
    if (Number.isInteger(pid) && pid > 0) return pid;
  }
  return null;
}
