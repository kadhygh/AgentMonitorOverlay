import { ChildProcess } from "node:child_process";
import { cpus } from "node:os";
import { basename } from "node:path";
import { PerformanceObserver } from "node:perf_hooks";
import { DatabaseSync, StatementSync } from "node:sqlite";

// 「Host stalled」 says what the Host was at (R4-17, 2026-12-08). Until then only how long: 527 lines on the user's computer
// since 10-21, most with nothing else logged around them, and no telling a slow query from a busy computer.
//
// What can hold the event loop is timed where it all passes: SQLite's calls (a commit waits for the disk), starting a
// process (Windows' CreateProcess is synchronous), and the steps named with `step` (a route, an MCP tool, an event told
// to everyone). Kept only until the next tick, and only what took a millisecond or more. Never content: route patterns,
// tool names, SQL as written in the code (values are bound), a program's file name, counts and bytes.
//
//   Host stalled 2310ms (event loop): GET /api/data/purge 2290ms · sql 2200ms/45 · top: SELECT body FROM items WHERE
//   session_id = ? 2100ms/1 (5000 rows) · Host cpu at least 96% · computer at least 12% · 3 running · rss 410 MB

const TICK = 100;
/** A stall this long is written. */
const STALL = 500;
/** Calls under this are only counted. */
const WORTH = 1;
/** How often the whole computer's CPU is read (0.5 ms each). */
const COMPUTER_EVERY = 5000;

type Kind = "sql" | "start";
interface Spent {
  ms: number;
  n: number;
  size: string;
}

const spent: Record<Kind, Spent> = { sql: { ms: 0, n: 0, size: "" }, start: { ms: 0, n: 0, size: "" } };
const calls = new Map<string, Spent>();
const steps = new Map<string, Spent>();
let depth = 0;
let on = false;

function add(to: Map<string, Spent>, label: string, ms: number, size: string): void {
  const was = to.get(label);
  if (!was) to.set(label, { ms, n: 1, size });
  else {
    was.ms += ms;
    was.n++;
    was.size = size || was.size;
  }
}

/** Runs `fn` as a named step: what it holds the event loop for (until its first await) is in the log if that is long. */
export function step<T>(label: string, fn: () => T, size?: (out: T) => string): T {
  if (!on) return fn();
  const began = performance.now();
  depth++;
  let note = "";
  try {
    const out = fn();
    if (size && performance.now() - began >= WORTH) note = size(out);
    return out;
  } finally {
    depth--;
    const ms = performance.now() - began;
    // The outermost only: what is inside it would be counted twice.
    if (!depth && ms >= WORTH) add(steps, label, ms, note);
  }
}

type Method = (this: never, ...args: never[]) => unknown;
/** Times every call of a built-in method; `label` is only asked for a slow one. */
function time(proto: object, name: string, kind: Kind, label: (self: never, args: never[], out: unknown) => [string, string]): () => void {
  const methods = proto as Record<string, Method>;
  const real = methods[name]!;
  methods[name] = function (this: never, ...args: never[]) {
    const began = performance.now();
    let out: unknown;
    try {
      return (out = real.apply(this, args));
    } finally {
      const ms = performance.now() - began;
      spent[kind].ms += ms;
      spent[kind].n++;
      if (ms >= WORTH) add(calls, ...(([l, s]) => [l, ms, s] as const)(label(this, args, out)));
    }
  };
  return () => void (methods[name] = real);
}

const brief = (sql: string) => sql.replace(/\s+/g, " ").trim().slice(0, 100);
const bytes = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`);
export const textSize = (text: string) => bytes(text.length);

function computer(): { idle: number; all: number } {
  let idle = 0;
  let all = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    all += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, all };
}

const top = (from: Map<string, Spent>, n: number) =>
  [...from]
    .sort((a, b) => b[1].ms - a[1].ms)
    .slice(0, n)
    .map(([label, s]) => `${label} ${Math.round(s.ms)}ms${s.n > 1 ? `/${s.n}` : ""}${s.size ? ` (${s.size})` : ""}`)
    .join(", ");

// 「at least」: Windows can count far too little CPU time. On the user's computer (2026-12-08) a loop that ran for 1.5 s, by its
// cycles, was counted as 0.1–0.2 s, and the whole computer the same way. A high number is true; a low one says nothing.

/** Starts watching; `context`: one more word at a stall (how many sessions run). Returns what stops it. */
export function logStalls(log: (line: string) => void, context: () => string = () => ""): () => void {
  on = true;
  const undo = [
    ...["all", "get", "run"].map((m) => time(StatementSync.prototype, m, "sql", (self: StatementSync, _args, out) => [brief(self.sourceSQL), Array.isArray(out) ? `${out.length} rows` : ""])),
    time(DatabaseSync.prototype, "exec", "sql", (_self, args: string[]) => [brief(String(args[0])), ""]),
    time(ChildProcess.prototype, "spawn", "start", (_self, args: Array<{ file?: string }>) => [`start ${basename(args[0]?.file ?? "?")}`, ""]),
  ];
  const gc = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) if (e.duration >= STALL / 2) log(`Host memory cleanup (gc) held the event loop ${Math.round(e.duration)}ms`);
  });
  gc.observe({ entryTypes: ["gc"] });

  let last = performance.now();
  let cpu = process.cpuUsage();
  let whole = computer();
  let wholeAt = last;
  const timer = setInterval(() => {
    const now = performance.now();
    const late = now - last - TICK;
    const used = process.cpuUsage(cpu);
    if (late >= STALL) {
      const after = computer();
      const busy = after.all > whole.all ? Math.round(100 * (1 - (after.idle - whole.idle) / (after.all - whole.all))) : null;
      let more = "";
      try {
        more = context();
      } catch {
        // The Host is starting or closing.
      }
      const parts = [
        top(steps, 2),
        ...(["sql", "start"] as const).map((k) => (spent[k].ms >= WORTH ? `${k} ${Math.round(spent[k].ms)}ms/${spent[k].n}` : "")),
        calls.size ? `top: ${top(calls, 3)}` : "",
        `Host cpu at least ${Math.round((used.user + used.system) / 10 / (now - last))}%`,
        busy === null ? "" : `computer at least ${busy}%`,
        more,
        `rss ${bytes(process.memoryUsage.rss())}`,
      ];
      log(`Host stalled ${Math.round(late)}ms (event loop): ${parts.filter(Boolean).join(" · ")}`);
    }
    if (late >= STALL || now - wholeAt >= COMPUTER_EVERY) {
      whole = computer();
      wholeAt = now;
    }
    steps.clear();
    calls.clear();
    for (const s of Object.values(spent)) s.ms = s.n = 0;
    cpu = process.cpuUsage();
    last = performance.now();
  }, TICK);
  timer.unref();
  return () => {
    clearInterval(timer);
    gc.disconnect();
    for (const u of undo) u();
    on = false;
  };
}
