/// <reference lib="dom" />
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type CDPSession, type Page } from "@playwright/test";
import { listenInStudioRange, parseClaudeRequest, startMockAnthropic } from "@amo-studio/testkit";
import type { DeskInfo, Session, StateSnapshot, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, showMainWindow, type Studio } from "../../e2e/support/studio.js";

// R4-3 (2026-12-07, plans/long-conversation.md): how long a long conversation takes to open, and what a streaming reply
// costs in it. In studio/, after `npm run build`, one part at a time (each holds the e2e lock for 1–15 min):
//   $env:AMO_MEASURE_DB = "<data dir>\studio.db"
//   npx playwright test -c spikes/long-conversation/playwright.config.ts -g "host"      (then open, stream, rate, compare, "windows a", "windows b")
// The database is opened read-only; a few sessions' rows are copied into a temporary Studio with the mock model, which is
// deleted at the end. No Host ever starts on the real data. Only counts, bytes and times are printed and written
// (%TEMP%\amo-long-conversation\<part>.json).

const DB = process.env.AMO_MEASURE_DB ?? "";
const OUT = join(tmpdir(), "amo-long-conversation");
const RUNS = Number(process.env.AMO_MEASURE_RUNS ?? 5);

type Row = { seq: number; id: string; type: string; created_at: string; body: string };
type Shape = { id: string; turns: number; n: number; bytes: number };
type Tier = "short" | "mid" | "long" | "max" | "maxSlim";
type Seeded = { taskId: string; sessionId: string; turns: number; items: number; bytes: number };
type Run = Record<string, number>;

const pct = (a: readonly number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))] ?? 0;
const r1 = (v: number) => Math.round(v * 10) / 10;
/** 「median / slowest」 */
const mm = (a: readonly number[]) => `${r1(pct(a, 0.5))} / ${r1(Math.max(...a))}`;
/** The same fields of several runs, each as median / slowest. */
const summary = (runs: readonly Run[]) => Object.fromEntries(Object.keys(runs[0]!).map((k) => [k, mm(runs.map((r) => r[k] ?? 0))]));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function save(part: string, data: unknown) {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${part}.json`), JSON.stringify(data, null, 1));
  console.log(JSON.stringify(data, null, 1));
}

/** The whole machine's CPU use since the last call, %. */
const busy = (() => {
  const read = () => cpus().reduce((t, c) => ({ idle: t.idle + c.times.idle, all: t.all + Object.values(c.times).reduce((x, y) => x + y, 0) }), { idle: 0, all: 0 });
  let last = read();
  return () => {
    const now = read();
    const used = 100 * (1 - (now.idle - last.idle) / Math.max(1, now.all - last.all));
    last = now;
    return r1(used);
  };
})();

/** One Claude session per tier, the one whose size is in the middle of its group; `max` is the biggest of all. */
function pick(db: DatabaseSync): Record<Exclude<Tier, "maxSlim">, Shape> {
  const all = db.prepare("SELECT i.session_id id, SUM(i.type = 'turn') turns, COUNT(*) n, SUM(length(CAST(i.body AS BLOB))) bytes FROM items i JOIN sessions s ON s.id = i.session_id WHERE s.runtime = 'claude' GROUP BY i.session_id").all() as unknown as Shape[];
  all.sort((a, b) => a.bytes - b.bytes);
  const middle = (lo: number, hi: number) => {
    const g = all.filter((s) => s.turns >= lo && s.turns < hi);
    return g[Math.floor(g.length / 2)]!;
  };
  return { short: middle(8, 13), mid: middle(40, 65), long: middle(100, Infinity), max: all.at(-1)! };
}

const rowsOf = (db: DatabaseSync, id: string) => db.prepare("SELECT seq, id, type, created_at, body FROM items WHERE session_id = ? ORDER BY seq").all(id) as unknown as Row[];

/** A tool row as a list without its output would have it (命令输出按需取): no output, arguments or diffs. */
function slim(body: string): string {
  const b = JSON.parse(body) as { type: string; detail?: string; input?: string; files?: Array<{ diff?: string }> };
  if (b.type !== "tool") return body;
  delete b.detail;
  delete b.input;
  for (const f of b.files ?? []) delete f.diff;
  return JSON.stringify(b);
}

// ---- Host: reading, parsing and writing out, in a plain Node ---------------------------------------------------------

test("host", () => {
  const db = new DatabaseSync(DB, { readOnly: true });
  const tiers = pick(db);
  db.close();
  const out: Record<string, unknown> = {};
  busy();
  for (const [tier, shape] of Object.entries(tiers)) {
    let slimBytes = 0;
    const runs = Array.from({ length: RUNS * 2 }, () => {
      // A connection of its own each time: SQLite's page cache starts empty (the file is in the system's cache).
      const conn = new DatabaseSync(DB, { readOnly: true });
      const t0 = performance.now();
      const rows = conn.prepare("SELECT * FROM items WHERE session_id = ? AND seq > ? ORDER BY seq").all(shape.id, 0) as unknown as Row[];
      const t1 = performance.now();
      const items = rows.map((r) => ({ ...(JSON.parse(r.body) as object), seq: Number(r.seq) }));
      const t2 = performance.now();
      const json = JSON.stringify(items);
      const t3 = performance.now();
      const last = conn.prepare("SELECT * FROM (SELECT * FROM items WHERE session_id = ? ORDER BY seq DESC LIMIT 300) ORDER BY seq").all(shape.id) as unknown as Row[];
      const lastJson = JSON.stringify(last.map((r) => ({ ...(JSON.parse(r.body) as object), seq: Number(r.seq) })));
      const t4 = performance.now();
      conn.close();
      slimBytes = rows.reduce((t, r) => t + Buffer.byteLength(slim(r.body)), 0);
      return { sql: t1 - t0, parse: t2 - t1, stringify: t3 - t2, total: t3 - t0, bytes: Buffer.byteLength(json), last300: t4 - t3, last300Bytes: Buffer.byteLength(lastJson) };
    });
    out[tier] = { turns: shape.turns, items: shape.n, ...summary(runs), slimBytes };
  }
  out.machineBusy = busy(); // this test keeps about one core busy itself
  save("host", out);
});

// ---- a Studio with the sessions in it --------------------------------------------------------------------------------

/** `[[flow: <deltas a second> <characters a second> <seconds>]]` streams a made-up Markdown reply; the rest goes to the mock. */
async function flowModel() {
  const mock = await startMockAnthropic();
  const para = "这一段是量速度用的假文字，说明改了哪些地方、为什么这样改，`packages/ui/src/example.ts` 里有对应的代码。";
  const unit = ["## 小节", para + para, `- **第一点**：${para}\n- 第二点：${para}\n  - 里面一层`, "```ts\nexport function example(a: number, b: number) {\n  return a + b; // 示例\n}\n```", "| 列一 | 列二 |\n|---|---|\n| 1 | `two` |\n| 3 | four |", ""].join("\n\n");
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const parsed = req.method === "POST" && req.url?.startsWith("/v1/messages") && !req.url.includes("count_tokens") ? parseClaudeRequest(JSON.parse(body.toString("utf8")) as Record<string, unknown>) : null;
    const flow = parsed?.stream && parsed.tools.length ? /\[\[flow: (\d+) (\d+) (\d+)\]\]/.exec(parsed.lastUserText) : null;
    if (!flow) {
      const answer = await fetch(`${mock.baseUrl}${req.url}`, { method: req.method ?? "GET", headers: { "content-type": "application/json", authorization: String(req.headers.authorization ?? "") }, ...(body.length ? { body } : {}) });
      res.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "application/json" });
      res.end(Buffer.from(await answer.arrayBuffer()));
      return;
    }
    const [perSec, chars, secs] = [Number(flow[1]), Number(flow[2]), Number(flow[3])];
    const size = Math.max(1, Math.round(chars / perSec));
    const total = perSec * secs;
    const text = unit.repeat(Math.ceil((size * total) / unit.length));
    const send = (d: Record<string, unknown>) => res.write(`event: ${String(d.type)}\ndata: ${JSON.stringify(d)}\n\n`);
    res.writeHead(200, { "content-type": "text/event-stream" });
    send({ type: "message_start", message: { id: `msg_flow_${Date.now()}`, type: "message", role: "assistant", model: "mock-claude", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
    send({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    const began = performance.now();
    for (let sent = 0; sent < total && !res.destroyed; ) {
      // Node's timers come every 15 ms or so here: what is due by now goes out, each piece as a delta of its own.
      const due = Math.min(total, Math.floor(((performance.now() - began) / 1000) * perSec));
      for (; sent < due; sent++) send({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text.slice(sent * size, (sent + 1) * size) } });
      await sleep(5);
    }
    send({ type: "content_block_stop", index: 0 });
    send({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1000 } });
    send({ type: "message_stop" });
    res.end();
  });
  const port = await listenInStudioRange(server);
  return {
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections();
      server.close();
      await mock.close();
    },
  };
}

interface Bench {
  studio: Studio;
  tiers: Record<Tier, Seeded>;
  host: { url: string; token: string; pid: number };
  close(): Promise<void>;
}

async function bench(view: "standard" | "detailed" = "standard"): Promise<Bench> {
  const model = await flowModel();
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const env = { AMO_STUDIO_TEST_CLAUDE_URL: model.url, AMO_STUDIO_DESK_DIR: join(root, "desk") };
  let studio = await launchStudio({ root, home: "list", env });
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  // The 测试功能 the user has on that draw in the conversation or its windows.
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["whiteboard", "review-progress", "desk"] });
  const real = new DatabaseSync(DB, { readOnly: true });
  const shapes = pick(real);
  const tiers = {} as Record<Tier, Seeded>;
  for (const tier of ["short", "mid", "long", "max", "maxSlim"] as const) {
    const { task, session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: `measure ${tier}`, workspaceId: ws.id, firstSession: { profileId: "claude-mock", text: "hello" } });
    await idle(studio, session.id, true);
    tiers[tier] = { taskId: task.id, sessionId: session.id, turns: 0, items: 0, bytes: 0 };
  }
  await studio.close({ keepData: true });

  const db = new DatabaseSync(join(root, "data", "studio.db"));
  db.exec("BEGIN");
  const insert = db.prepare("INSERT INTO items (session_id, seq, id, type, created_at, body) VALUES (?, ?, ?, ?, ?, ?)");
  for (const tier of Object.keys(tiers) as Tier[]) {
    const from = shapes[tier === "maxSlim" ? "max" : tier].id;
    const to = tiers[tier];
    // The session's own first turn goes: the copied ones stand in its place.
    db.prepare("DELETE FROM items WHERE session_id = ?").run(to.sessionId);
    for (const r of rowsOf(real, from)) {
      const id = `${r.id}-${tier}`;
      const copied = r.body.replaceAll(from, to.sessionId).replaceAll(r.id, id);
      const body = tier === "maxSlim" ? slim(copied) : copied;
      insert.run(to.sessionId, r.seq, id, r.type, r.created_at, body);
      to.items++;
      to.bytes += Buffer.byteLength(body);
      if (r.type === "turn") to.turns++;
    }
  }
  // As many tasks and sessions as the real workbench has, empty: what every window holds and the list draws.
  const clone = (table: string, like: string, change: Record<string, unknown>) => {
    const row = { ...(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(like) as Record<string, unknown>), ...change };
    db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...(Object.values(row) as string[]));
  };
  const archived = (table: string) => (real.prepare(`SELECT archived_at a FROM ${table}`).all() as Array<{ a: string | null }>).map((r) => r.a);
  const tasks = archived("tasks");
  tasks.forEach((a, i) => clone("tasks", tiers.short.taskId, { id: `t-fill-${i}`, title: `filler ${i}`, archived_at: a }));
  archived("sessions").forEach((a, i) => clone("sessions", tiers.short.sessionId, { id: `s-fill-${i}`, task_id: `t-fill-${i % tasks.length}`, title: `filler ${i}`, runtime_ref: null, archived_at: a }));
  db.exec("COMMIT");
  db.close();
  real.close();

  studio = await launchStudio({ root, home: "list", env, transcriptView: view, taskSidebar: false });
  await studio.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes("#"))?.setSize(1600, 1000));
  await showMainWindow(studio.app);
  await instrument(studio.page);
  const info = JSON.parse(readFileSync(join(studio.dataDir, "host.json"), "utf8")) as { url: string; pid: number };
  const token = readFileSync(join(studio.dataDir, "host-token"), "utf8").trim();
  return {
    studio,
    tiers,
    host: { ...info, token },
    close: async () => {
      await studio.close();
      await model.close();
    },
  };
}

/** Until the session's turn is over; `fresh`: its first one, before which a session is idle too. */
async function idle(studio: Studio, id: string, fresh = false) {
  for (let i = 0; i < 300; i++) {
    const begun = !fresh || (await studio.api<Array<{ type: string }>>("GET", `/api/sessions/${id}/items`)).some((t) => t.type === "turn");
    const status = (await studio.api<StateSnapshot>("GET", "/api/state")).sessions.find((s) => s.id === id)?.status;
    if (begun && status === "idle") return;
    await sleep(200);
  }
  throw new Error("the session's turn did not end");
}

// ---- in the page -----------------------------------------------------------------------------------------------------

interface Probe {
  longs: Array<{ at: number; ms: number }>;
  fetched: { start: number; headers: number; text: number; parsed: number; chars: number; n: number } | null;
  tail: number;
  keys: number[];
  frames: number[];
}
type Probed = Window & { __m: Probe };

const instrument = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as Probed;
    if (w.__m) return;
    const m: Probe = (w.__m = { longs: [], fetched: null, tail: 0, keys: [], frames: [] });
    new PerformanceObserver((l) => l.getEntries().forEach((e) => m.longs.push({ at: e.startTime, ms: e.duration }))).observe({ entryTypes: ["longtask"] });
    const real = window.fetch.bind(window);
    // The conversation's read, timed in its parts; `tail` asks for only the last rows (what 先只取最近几轮 would do).
    window.fetch = async (input, init) => {
      const url = String(input);
      if (!/\/api\/sessions\/[^/]+\/items$/.test(url)) return real(input, init);
      const start = performance.now();
      const res = await real(m.tail ? `${url}?tail=${m.tail}` : url, init);
      const headers = performance.now();
      const text = await res.text();
      const got = performance.now();
      const data = JSON.parse(text) as unknown[];
      m.fetched = { start, headers, text: got, parsed: performance.now(), chars: text.length, n: data.length };
      return { ok: res.ok, status: res.status, statusText: res.statusText, json: async () => data } as Response;
    };
    // A key pressed until the frame after it is drawn.
    window.addEventListener("keydown", (e) => requestAnimationFrame(() => setTimeout(() => m.keys.push(performance.now() - e.timeStamp))), true);
    let last = performance.now();
    const frame = () => {
      const now = performance.now();
      m.frames.push(now - last);
      last = now;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });

const metrics = async (cdp: CDPSession) => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value])) as Run;

async function toList(page: Page) {
  await page.locator(".view-tabs").getByRole("button", { name: "列表", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="turn"]'));
  await page.waitForTimeout(700);
}

/** Opens a session from the list; times in ms from the ask to open it. */
async function open(page: Page, cdp: CDPSession, at: Seeded, tail = 0): Promise<Run> {
  const before = await metrics(cdp);
  const seen = await page.evaluate(
    async ({ taskId, sessionId, tail }) => {
      const m = (window as unknown as Probed).__m;
      m.longs.length = 0;
      m.fetched = null;
      m.tail = tail;
      const t0 = performance.now();
      void window.amo!.openInWorkbench!({ taskId, sessionId });
      await new Promise<void>((done) => {
        const seenTurn = new MutationObserver(() => {
          if (!document.querySelector('[data-testid="turn"]')) return;
          seenTurn.disconnect();
          done();
        });
        seenTurn.observe(document.body, { childList: true, subtree: true });
      });
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
      const painted = performance.now();
      // Until nothing long ran for 600 ms.
      let quiet = painted;
      for (;;) {
        await new Promise((r) => setTimeout(r, 100));
        const last = m.longs.at(-1);
        if (last) quiet = Math.max(quiet, last.at + last.ms);
        if (performance.now() - quiet > 600) break;
      }
      const f = m.fetched!;
      return {
        painted: painted - t0,
        quiet: quiet - t0,
        beforeFetch: f.start - t0,
        hostWait: f.headers - f.start,
        transfer: f.text - f.headers,
        jsonParse: f.parsed - f.text,
        draw: painted - f.parsed,
        longest: Math.max(0, ...m.longs.map((l) => l.ms)),
        rows: f.n,
        kchars: f.chars / 1000,
        turnsDrawn: document.querySelectorAll('[data-testid="turn"]').length,
      };
    },
    { taskId: at.taskId, sessionId: at.sessionId, tail },
  );
  const after = await metrics(cdp);
  const spent = (k: string) => (after[k]! - before[k]!) * 1000;
  return { ...seen, script: spent("ScriptDuration"), layout: spent("LayoutDuration"), style: spent("RecalcStyleDuration"), nodes: after.Nodes!, heapMB: after.JSHeapUsedSize! / 1e6 };
}

for (const view of ["standard", "detailed"] as const)
  test(`open ${view}`, async () => {
    const b = await bench(view);
    const out: Record<string, unknown> = { view, tiers: b.tiers };
    try {
      const { page } = b.studio;
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      const cells: Array<[string, Tier, number]> = [["short", "short", 0], ["mid", "mid", 0], ["long", "long", 0], ["max", "max", 0], ["max, last 300 rows", "max", 300], ["max, no tool output", "maxSlim", 0]];
      const first: Record<string, Run[]> = {};
      const again: Record<string, Run[]> = {};
      busy();
      // Round after round, so a busy moment of the machine falls on every cell alike.
      for (let run = 0; run < RUNS; run++)
        for (const [name, tier, tail] of cells) {
          await toList(page);
          // First: a new page (nothing of the conversation drawn or compiled yet). Again: the list, then back.
          await page.reload();
          await page.locator(".view-tabs").waitFor();
          await page.waitForTimeout(1500);
          await instrument(page);
          (first[name] ??= []).push(await open(page, cdp, b.tiers[tier], tail));
          await toList(page);
          (again[name] ??= []).push(await open(page, cdp, b.tiers[tier], tail));
        }
      out.machineBusy = busy();
      out.first = Object.fromEntries(Object.entries(first).map(([k, v]) => [k, summary(v)]));
      out.again = Object.fromEntries(Object.entries(again).map(([k, v]) => [k, summary(v)]));
    } finally {
      await b.close();
    }
    save(`open-${view}`, out);
  });

// ---- while a reply streams -------------------------------------------------------------------------------------------

/** What the Host sends every window, counted from a connection of our own. */
async function listen(host: Bench["host"]) {
  const got = { n: 0, deltas: 0, bytes: 0, deltaOf: new Set<string>() };
  const state = (await (await fetch(`${host.url}/api/state`, { headers: { authorization: `Bearer ${host.token}` } })).json()) as StateSnapshot;
  const ws = new WebSocket(`${host.url.replace(/^http/, "ws")}/api/events?token=${encodeURIComponent(host.token)}&since=${state.eventSeq}`);
  ws.onmessage = (e) => {
    const text = String(e.data);
    got.n++;
    got.bytes += Buffer.byteLength(text);
    if (!text.includes('"item.delta"')) return;
    got.deltas++;
    got.deltaOf.add((JSON.parse(text) as { sessionId: string }).sessionId);
  };
  await new Promise((r) => (ws.onopen = r));
  return { got, close: () => ws.close() };
}

/** `ms` of the page as it is: how busy its main thread is, and how its frames come. */
async function sample(page: Page, cdp: CDPSession, ms: number, meanwhile: () => Promise<unknown> = () => sleep(100)): Promise<Run> {
  const before = await metrics(cdp);
  await page.evaluate(() => {
    const m = (window as unknown as Probed).__m;
    m.longs.length = m.frames.length = m.keys.length = 0;
  });
  const t0 = performance.now();
  while (performance.now() - t0 < ms) await meanwhile();
  const m = await page.evaluate(() => {
    const { longs, frames, keys } = (window as unknown as Probed).__m;
    return { longs: longs.map((l) => l.ms), frames: [...frames], keys: [...keys] };
  });
  const after = await metrics(cdp);
  const wall = performance.now() - t0;
  const share = (k: string) => ((after[k]! - before[k]!) * 1000 * 100) / wall;
  return {
    mainPct: share("TaskDuration"),
    scriptPct: share("ScriptDuration"),
    layoutPct: share("LayoutDuration") + share("RecalcStyleDuration"),
    fps: (m.frames.length * 1000) / wall,
    frameP95: pct(m.frames, 0.95),
    frameMax: Math.max(0, ...m.frames),
    longTasksPerSec: (m.longs.length * 1000) / wall,
    longestTask: Math.max(0, ...m.longs),
    ...(m.keys.length ? { keyP50: pct(m.keys, 0.5), keyP95: pct(m.keys, 0.95) } : {}),
  };
}

const PHASE = 4000;
/** Reading along, then typing in the composer, then scrolling up and back. */
async function phases(page: Page, cdp: CDPSession) {
  const read = await sample(page, cdp, PHASE);
  const composer = page.locator("textarea").last();
  await composer.focus();
  const type = await sample(page, cdp, PHASE, async () => {
    await page.keyboard.press("a");
    await sleep(90);
  });
  await composer.fill("");
  const box = (await page.getByTestId("thread").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  let n = 0;
  const scroll = await sample(page, cdp, PHASE, async () => {
    await page.mouse.wheel(0, n++ % 80 < 40 ? -400 : 400);
    await sleep(25);
  });
  await page.getByTestId("thread").evaluate((el) => (el.scrollTop = el.scrollHeight));
  return { read, type, scroll };
}

for (const [part, cells] of [
  ["stream", [["short", "short", 60], ["mid", "mid", 60], ["long", "long", 60], ["max", "max", 60], ["short, idle", "short", 0], ["max, idle", "max", 0]]],
  ["rate", [["max 20/s", "max", 20], ["max 60/s", "max", 60], ["max 130/s", "max", 130], ["short 20/s", "short", 20], ["short 130/s", "short", 130], ["max, no tool output, 60/s", "maxSlim", 60]]],
  // R4-5: before and after a change of the page, the same four.
  ["compare", [["long 60/s", "long", 60], ["long 130/s", "long", 130], ["max 60/s", "max", 60], ["max 130/s", "max", 130]]],
] as Array<[string, Array<[string, Tier, number]>]>)
  test(part, async () => {
    const b = await bench();
    const out: Record<string, unknown> = { tiers: b.tiers };
    try {
      const { page } = b.studio;
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      const all: Record<string, Record<"read" | "type" | "scroll" | "wire", Run[]>> = {};
      busy();
      for (let run = 0; run < RUNS; run++)
        for (const [name, tier, rate] of cells) {
          const at = b.tiers[tier];
          await toList(page);
          await open(page, cdp, at);
          const cell = (all[name] ??= { read: [], type: [], scroll: [], wire: [] });
          const wire = await listen(b.host);
          if (rate) {
            await b.studio.api("POST", `/api/sessions/${at.sessionId}/messages`, { text: `[[flow: ${rate} 300 16]]` });
            while (!wire.got.deltas) await sleep(50);
            await sleep(500);
          }
          const from = { ...wire.got };
          const t0 = performance.now();
          const p = await phases(page, cdp);
          const secs = (performance.now() - t0) / 1000;
          cell.read.push(p.read);
          cell.type.push(p.type);
          cell.scroll.push(p.scroll);
          cell.wire.push({ eventsPerSec: (wire.got.n - from.n) / secs, deltasPerSec: (wire.got.deltas - from.deltas) / secs, kbPerSec: (wire.got.bytes - from.bytes) / secs / 1000, secs });
          wire.close();
          if (rate) await idle(b.studio, at.sessionId);
        }
      out.machineBusy = busy();
      out.cells = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([p, runs]) => [p, summary(runs)]))]));
    } finally {
      await b.close();
    }
    save(part, out);
  });

// ---- several windows -------------------------------------------------------------------------------------------------

/**
 * CPU time and memory of the Host's process. By its cycles, not its processor time: that is counted in 15.6 ms ticks,
 * and work in small bursts (an event sent on) came out as 0. Cycles ÷ the processor's base clock: about right.
 */
function hostUse(pid: number) {
  const script = `Add-Type -Name K -Namespace W -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool QueryProcessCycleTime(IntPtr h, out ulong c);'; $p = Get-Process -Id ${pid}; $c = [uint64]0; [void][W.K]::QueryProcessCycleTime($p.Handle, [ref]$c); "$c $($p.WorkingSet64)"`;
  const [cycles, mem] = execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8" }).trim().split(" ").map(Number);
  return { at: performance.now(), cpuMs: cycles! / (cpus()[0]!.speed * 1000), memMB: mem! / 1e6 };
}

/** How long the Host takes to answer its smallest question, asked again and again: its event loop, held up or not. */
function ping(host: Bench["host"]) {
  const took: number[] = [];
  let on = true;
  const done = (async () => {
    while (on) {
      const t0 = performance.now();
      await (await fetch(`${host.url}/api/health`, { headers: { authorization: `Bearer ${host.token}` } })).text();
      took.push(performance.now() - t0);
      await sleep(10);
    }
  })();
  return async () => {
    on = false;
    await done;
    return took;
  };
}

type Opened = "main" | "focus" | "squad" | Tier;
/** What is open (`main`: the workbench on max, else on the list; a tier: a window on that session) and which sessions stream. */
const WINDOWS: Array<[string, Opened[], Tier[]]> = [
  ["a1 list, nothing runs", [], []],
  ["a2 list, max streams unseen", [], ["max"]],
  ["a3 main on max, nothing runs", ["main"], []],
  ["a4 main on max", ["main"], ["max"]],
  ["a5 main on max, 3 others stream", ["main"], ["long", "mid", "short"]],
  ["b1 main on max + Focus", ["main", "focus"], ["max"]],
  ["b2 main + a window, both on max, + Focus", ["main", "focus", "max"], ["max"]],
  ["b3 main + 4 windows + Focus, 1 streams", ["main", "focus", "max", "long", "mid", "short"], ["max"]],
  ["b4 main + 4 windows + Focus, 4 stream", ["main", "focus", "max", "long", "mid", "short"], ["max", "long", "mid", "short"]],
  ["b5 小队页 (its 领队 is max) + Focus", ["focus", "squad"], ["max"]],
];

// Each in a Studio of its own: the streamed replies stay in the session, and measured one after another in one Studio
// the later ones were up to half as busy again for that alone.
for (const [name, shown, streams] of WINDOWS)
  test(`windows ${name}`, async () => {
    const b = await bench();
    try {
      const { page, app, api } = b.studio;
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      const appUse = async () => ({ at: performance.now(), list: await app.evaluate(({ app }) => app.getAppMetrics().map((p) => ({ pid: p.pid, type: String(p.type), cpu: (p.cpu.cumulativeCPUUsage ?? 0) * 1000, mem: p.memory.workingSetSize / 1000 }))) });
      for (const what of shown) {
        if (what === "main") await open(page, cdp, b.tiers.max);
        else if (what === "focus") {
          const opened = app.waitForEvent("window");
          await page.getByRole("button", { name: /^Focus/ }).click();
          await opened;
        } else if (what === "squad") {
          // The biggest session as a 小队's 领队: its conversation beside the 小队's tree.
          await api<DeskInfo>("POST", "/api/desk/setup");
          const { templates } = await api<{ templates: Array<{ file: string }> }>("GET", "/api/desk/squads");
          await api("POST", "/api/desk/squads", { template: templates[0]!.file, sessionId: b.tiers.max.sessionId });
          await page.getByTestId("nav-squad").first().click();
          await page.getByTestId("squad-page").getByTestId("turn").first().waitFor();
        } else {
          const opened = app.waitForEvent("window");
          await page.evaluate((id) => void window.amo!.deskWin!.session!(id), b.tiers[what].sessionId);
          await (await opened).getByTestId("turn").first().waitFor();
          await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes("#desk-win")).forEach((w) => w.showInactive()));
        }
      }
      await sleep(2000);
      busy();
      const runs: Run[] = [];
      for (let run = 0; run < RUNS; run++) {
        for (const t of Object.values(b.tiers)) await idle(b.studio, t.sessionId);
        const wire = await listen(b.host);
        await Promise.all(streams.map((t) => api("POST", `/api/sessions/${b.tiers[t].sessionId}/messages`, { text: "[[flow: 60 300 13]]" })));
        while (wire.got.deltaOf.size < streams.length) await sleep(50);
        const host0 = hostUse(b.host.pid);
        const app0 = await appUse();
        const n0 = wire.got.n;
        const main = await sample(page, cdp, 4000);
        const eventsPerSec = ((wire.got.n - n0) / (performance.now() - app0.at)) * 1000;
        const app1 = await appUse();
        const host1 = hostUse(b.host.pid);
        // Asked after the CPU was read: the questions cost the Host some themselves.
        const stop = ping(b.host);
        await sleep(3000);
        const took = await stop();
        wire.close();
        const cpu = (type: string) => (app1.list.filter((p) => p.type === type).reduce((t, p) => t + p.cpu - (app0.list.find((q) => q.pid === p.pid)?.cpu ?? p.cpu), 0) / (app1.at - app0.at)) * 100;
        const tabs = app1.list.filter((p) => p.type === "Tab");
        runs.push({
          hostCpuPct: ((host1.cpuMs - host0.cpuMs) / (host1.at - host0.at)) * 100,
          pagesCpuPct: cpu("Tab"),
          gpuCpuPct: cpu("GPU"),
          shellCpuPct: cpu("Browser"),
          hostMB: host1.memMB,
          pagesMB: tabs.reduce((t, p) => t + p.mem, 0),
          pages: tabs.length,
          pingP50: pct(took, 0.5),
          pingP95: pct(took, 0.95),
          pingMax: Math.max(...took),
          eventsPerSec,
          mainPct: main.mainPct!,
          mainFps: main.fps!,
          mainFrameP95: main.frameP95!,
          mainLongest: main.longestTask!,
        });
      }
      const out: Record<string, unknown> = { ...summary(runs), mainPctRuns: runs.map((r) => Math.round(r.mainPct!)).join(" "), machineBusy: busy() };
      // Reading the biggest conversation is what holds the Host longest.
      if (!shown.length && !streams.length) {
        const held: number[] = [];
        for (let i = 0; i < RUNS * 2; i++) {
          const stop = ping(b.host);
          await sleep(100);
          await api("GET", `/api/sessions/${b.tiers.max.sessionId}/items`);
          held.push(Math.max(...(await stop())));
        }
        out.slowestAnswerWhileMaxIsRead = mm(held);
      }
      save(`windows-${name.split(" ")[0]}`, { name, ...out });
    } finally {
      await b.close();
    }
  });

// ---- where the time goes ---------------------------------------------------------------------------------------------

// Names only with an unminified page: `npx vite build --minify false` in packages/ui first, `npm run build` after.
test("profile", async () => {
  const b = await bench();
  const out: Record<string, unknown> = {};
  try {
    const { page } = b.studio;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
    for (const [name, shown, streams] of [["long streams", "long", "long"], ["max streams", "max", "max"], ["max shown, long streams", "max", "long"]] as Array<[string, Tier, Tier]>) {
      await toList(page);
      await open(page, cdp, b.tiers[shown]);
      const wire = await listen(b.host);
      await b.studio.api("POST", `/api/sessions/${b.tiers[streams].sessionId}/messages`, { text: "[[flow: 60 300 12]]" });
      while (!wire.got.deltas) await sleep(50);
      await sleep(2000);
      const n0 = wire.got.deltas;
      await cdp.send("Profiler.start");
      await sleep(6000);
      const { profile } = await cdp.send("Profiler.stop");
      const deltas = wire.got.deltas - n0;
      wire.close();
      const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
      const parent = new Map(profile.nodes.flatMap((n) => (n.children ?? []).map((c) => [c, n.id] as const)));
      const self = new Map<string, number>();
      const within = new Map<string, number>();
      profile.samples!.forEach((id, i) => {
        const ms = profile.timeDeltas![i]! / 1000 / deltas;
        self.set(nodes.get(id)!.callFrame.functionName, (self.get(nodes.get(id)!.callFrame.functionName) ?? 0) + ms);
        const names = new Set<string>();
        for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) names.add(nodes.get(at)!.callFrame.functionName);
        for (const f of names) within.set(f, (within.get(f) ?? 0) + ms);
      });
      const top = (m: Map<string, number>, n: number) => Object.fromEntries([...m].sort((x, y) => y[1] - x[1]).slice(0, n).map(([k, v]) => [k || "(anonymous)", Math.round(v * 100) / 100]));
      // ms for each delta
      out[name] = { deltas, self: top(self, 25), within: top(within, 70) };
      await idle(b.studio, b.tiers[streams].sessionId);
    }
  } finally {
    await b.close();
  }
  save("profile", out);
});
