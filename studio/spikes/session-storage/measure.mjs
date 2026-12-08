// R4-13 (2026-12-08, plans/session-storage.md): what holds the Host's event loop when there is much data. In studio/,
// after `npm run build`, one or more parts at a time (each run holds the e2e lock; keep it under 20 min):
//   node spikes/session-storage/measure.mjs write read remote purge transcript real worker env
// Made-up data in <temp>/amo-session-storage (AMO_MEASURE_DIR: another folder, e.g. on a hard disk), deleted at the end.
// `real` (and the field sizes it prints) opens AMO_MEASURE_DB read-only; no Host ever starts on it. Only counts, bytes
// and times are printed. No model is called: forkSession / getSessionMessages only read and write files.
import { fork as forkProcess } from "node:child_process";
import { closeSync, fsyncSync, mkdirSync, mkdtempSync, openSync, rmSync, statSync, writeSync } from "node:fs";
import { constants, cpus, setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { randomUUID } from "node:crypto";
import { takeE2eLock } from "../../scripts/e2e-lock.mjs";

const dist = (p) => new URL(`../../packages/host/dist/${p}`, import.meta.url).href;
const { Store } = await import(dist("store/store.js"));
const r1 = (v) => Math.round(v * 10) / 10;
const ms = (fn) => {
  const a = performance.now();
  const out = fn();
  return [performance.now() - a, out];
};

// ---- a database on a thread of its own (part `worker`)
if (!isMainThread) {
  const db = new DatabaseSync(workerData.path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  parentPort.on("message", (m) => {
    if (m.op === "one") parentPort.postMessage({ n: m.n, row: db.prepare("SELECT * FROM sessions WHERE id = ?").get(m.id) });
    if (m.op === "items") {
      const rows = db.prepare("SELECT seq, body FROM items WHERE session_id = ? ORDER BY seq").all(m.id);
      // The answer as the HTTP server would send it: put together here, handed over without a copy.
      const buf = new TextEncoder().encode(`[${rows.map((r) => `{"seq":${r.seq},${r.body.slice(1)}`).join(",")}]`);
      parentPort.postMessage({ n: m.n, buf }, [buf.buffer]);
    }
    if (m.op === "scan") parentPort.postMessage({ n: m.n, row: db.prepare("SELECT 1 FROM items WHERE instr(body, ?) > 0 LIMIT 1").get(m.id) ?? null });
  });
}

/** The longest time the event loop was held while `fn` ran, and how long it took. */
async function held(fn) {
  let last = performance.now();
  let worst = 0;
  const tick = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last - 5);
    last = now;
  }, 5);
  await new Promise((r) => setTimeout(r, 20));
  const began = performance.now();
  last = began;
  const out = await fn();
  const total = performance.now() - began;
  await new Promise((r) => setTimeout(r, 20));
  clearInterval(tick);
  return { ms: r1(total), held: r1(worst), out };
}

/** A conversation like the real ones: 2.5 KB an item on average, one turn item in 40, tools with output. */
function item(sessionId, n, attachment) {
  const base = { id: `i-${randomUUID()}`, sessionId, createdAt: new Date(1764000000000 + n * 1000).toISOString(), raw: { runtime: "claude", method: "x" } };
  if (n % 40 === 0) return { ...base, type: "turn", turnId: randomUUID(), state: "completed", startedAt: base.createdAt, endedAt: base.createdAt, usage: { input: 1000, cachedInput: 900, output: 50 } };
  if (n % 40 === 1) return { ...base, type: "user", text: `第 ${n} 条。`.repeat(20), ...(attachment ? { images: [{ id: attachment }] } : {}) };
  if (n % 4 === 2) return { ...base, type: "agent", markdown: "这是一段回复，长度和真的差不多。".repeat(25), streaming: false };
  return { ...base, type: "tool", kind: "command", title: "npm test", status: "completed", input: "npm test", detail: `line ${n} ${"output of a command, as it was printed\n".repeat(80)}` };
}

function seed(path, sessions) {
  const store = new Store(path);
  const ws = store.addWorkspace({ path: "C:/x", name: "x" });
  const task = store.createTask({ title: "t", workspaceId: ws.id });
  const ids = sessions.map(({ n, attachments = 0 }) => {
    const s = store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", runtime: "claude", profileId: "p", workspaceId: ws.id, title: "s", status: "idle", writer: "workbench", runtimeRef: randomUUID() });
    const put = store.db.prepare("INSERT INTO items (session_id, seq, id, type, created_at, body) VALUES (?, ?, ?, ?, ?, ?)");
    const atts = Array.from({ length: attachments }, () => `att-${randomUUID()}`);
    store.transaction(() => {
      for (let i = 0; i < n; i++) {
        const it = item(s.id, i, i % 40 === 1 ? atts.pop() : undefined);
        put.run(s.id, i + 1, it.id, it.type, it.createdAt, JSON.stringify(it));
      }
    });
    return s.id;
  });
  return { store, ids, taskId: task.id };
}

async function main() {
  const DIR = mkdtempSync(join(process.env.AMO_MEASURE_DIR ?? tmpdir(), "amo-session-storage-"));
  if (process.argv[2] === "--busy-disk") return busyDisk(DIR);
  const parts = process.argv.slice(2);
  setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
  const release = await takeE2eLock({ dir: process.cwd() });
  const idle = () => cpus().reduce((t, c) => [t[0] + c.times.idle, t[1] + Object.values(c.times).reduce((x, y) => x + y, 0)], [0, 0]);
  try {
    for (const p of parts) {
      const a = idle();
      const began = performance.now();
      console.log(`\n== ${p} (${DIR.slice(0, 2)})`);
      await PARTS[p](DIR);
      const b = idle();
      console.log(`   [${Math.round((performance.now() - began) / 1000)} s; whole machine's CPU ${r1(100 * (1 - (b[0] - a[0]) / (b[1] - a[1])))} %]`);
    }
  } finally {
    rmSync(DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    release();
  }
  process.exit(0);
}

/** Another program writing hard to the same disk: 8 MB, flushed, again and again. */
function busyDisk(dir) {
  const fd = openSync(join(dir, "busy.bin"), "w");
  const block = Buffer.alloc(8 * 1024 * 1024, 7);
  process.on("disconnect", () => {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
    process.exit(0);
  });
  let n = 0;
  const go = () => {
    writeSync(fd, block, 0, block.length, (n++ % 32) * block.length);
    fsyncSync(fd);
    setImmediate(go);
  };
  go();
}

const PARTS = {
  /** What a commit costs, and the same items in one transaction. AMO_MEASURE_BUSY=1: while another program writes. */
  async write(dir) {
    const noisy = process.env.AMO_MEASURE_BUSY === "1" ? forkProcess(new URL(import.meta.url), ["--busy-disk"], { env: { ...process.env, AMO_MEASURE_DIR: dir } }) : null;
    if (noisy) await new Promise((r) => setTimeout(r, 1000));
    const N = Number(process.env.AMO_MEASURE_N ?? 1500);
    // Before R4-18: FULL, the item and its event a commit each. Now: NORMAL, one commit.
    for (const [sync, one] of [["FULL", false], ["NORMAL", false], ["NORMAL", true]]) {
      const { store, ids } = seed(join(dir, `w-${sync}-${one}.db`), [{ n: 1000 }]);
      store.db.exec(`PRAGMA synchronous = ${sync}`);
      const each = [];
      const [t] = ms(() => {
        const put = (i) => store.appendEvent({ type: "item.appended", item: store.appendItem(item(ids[0], i)) });
        for (let i = 0; i < N; i++) each.push(ms(() => (one ? store.transaction(() => put(i)) : put(i)))[0]);
      });
      each.sort((a, b) => a - b);
      console.log(`   ${sync}: ${N} items one by one (append + event, ${one ? "1 commit" : "2 commits"} each) ${r1(t)} ms; one item median ${each[N >> 1].toFixed(2)}, 95% ${r1(each[Math.floor(N * 0.95)])}, worst ${r1(each[N - 1])} ms`);
      store.close();
    }
    for (const n of noisy ? [5000] : [5000, 20000, 100000]) {
      const { store, ids } = seed(join(dir, `t-${n}.db`), [{ n: 10 }]);
      const list = Array.from({ length: n }, (_, i) => item(ids[0], i));
      const put = store.db.prepare("INSERT INTO items (session_id, seq, id, type, created_at, body) VALUES (?, ?, ?, ?, ?, ?)");
      const [t] = ms(() => store.transaction(() => list.forEach((it, i) => put.run(it.sessionId, i + 100, it.id, it.type, it.createdAt, JSON.stringify(it)))));
      console.log(`   one transaction, ${n} items: ${r1(t)} ms; WAL left ${r1(statSync(join(dir, `t-${n}.db-wal`)).size / 1e6)} MB`);
      store.close();
    }
    noisy?.disconnect();
  },

  /** Opening a conversation; what a 小队's turn end reads; all of it on the Host's only thread. */
  async read(dir) {
    for (const n of [5000, 20000, 100000]) {
      const { store, ids } = seed(join(dir, `r-${n}.db`), [{ n }]);
      const run = () => {
        const [read, items] = ms(() => store.listItems(ids[0]));
        const [json, text] = ms(() => JSON.stringify(items));
        return { read, json, mb: text.length / 1e6 };
      };
      run();
      const a = run();
      const [tools] = ms(() => store.findItems(ids[0], "tool"));
      const [turns] = ms(() => store.findItems(ids[0], "turn").length);
      const [now] = ms(() => {
        const [, earlier] = store.findItems(ids[0], "turn", {}, { newest: true, limit: 2 });
        store.findItems(ids[0], "tool", {}, { after: earlier.seq });
        store.findItems(ids[0], "turn", {}, { after: earlier.seq });
      });
      console.log(`   ${n} items (${r1(a.mb)} MB): GET items ${r1(a.read)} + ${r1(a.json)} ms; 小队 turn end: all tools ${r1(tools)}, all turns ${r1(turns)} ms; now ${r1(now)} ms`);
      store.close();
    }
  },

  /** 远程: this computer serving a whole session page by page (grants.ts items), and the copy writing it (copies.ts putItem). */
  async remote(dir) {
    const { fitItem } = await import(dist("features/remote/grants.js"));
    const { itemForPeer } = await import(dist("features/remote/files.js"));
    for (const n of [5000, 20000]) {
      const { store, ids } = seed(join(dir, `a-${n}.db`), [{ n }]);
      // As RemoteGrants.items: before R4-18 every page read and parsed everything left, now 100 at a time.
      function* rows(since, read) {
        for (;;) {
          const got = store.listItems(ids[0], since, read);
          yield* got;
          if (read < 0 || got.length < read) return;
          since = got.at(-1).seq;
        }
      }
      const page = (since, read) => {
        const out = [];
        let bytes = 0;
        for (const it of rows(since, read)) {
          const f = itemForPeer(fitItem(it), "C:/x");
          const b = Buffer.byteLength(JSON.stringify(f));
          if (out.length && (bytes + b > 600_000 || out.length >= 400)) return { out, more: true };
          out.push(f);
          bytes += b;
        }
        return { out, more: false };
      };
      let all;
      for (const read of [-1, 100]) {
        let total = 0, worst = 0, since = 0;
        all = [];
        for (;;) {
          const [t, p] = ms(() => page(since, read));
          total += t;
          worst = Math.max(worst, t);
          all.push(p.out);
          if (!p.more) break;
          since = p.out.at(-1).seq;
        }
        console.log(`   ${n} items, the serving side, ${read < 0 ? "before" : "now"}: ${all.length} pages, ${r1(total)} ms in all, one page at most ${r1(worst)} ms`);
      }
      store.close();
      for (const now of [false, true]) {
        const b = seed(join(dir, `b-${n}-${now}.db`), [{ n: 0 }]);
        if (!now) b.store.db.exec("PRAGMA synchronous = FULL");
        let total = 0, worst = 0;
        for (const p of all.slice(0, 12)) {
          const put = () => p.forEach((it) => b.store.putRemoteItem({ ...it, sessionId: b.ids[0] }));
          const [t] = ms(() => (now ? b.store.transaction(put) : put()));
          total += t;
          worst = Math.max(worst, t);
        }
        console.log(`   the copy, ${now ? "now" : "before"}: ${all.slice(0, 12).reduce((x, p) => x + p.length, 0)} items ${r1(total)} ms, one page at most ${r1(worst)} ms`);
        b.store.close();
      }
    }
  },

  /**
   * 彻底删除 as it was before R4-15: the bodies read twice, Store.purge, then one scan of every item left for each picture.
   * Now features/datamgmt/purge-big.test.ts measures it.
   */
  async purge(dir) {
    const { store, ids, taskId } = seed(join(dir, "p.db"), [{ n: 5000, attachments: 40 }, { n: 100000 }]);
    const read = () => [...new Set(store.db.prepare("SELECT body FROM items WHERE session_id = ?").all(ids[0]).flatMap((r) => r.body.match(/att-[0-9a-f-]{36}/g) ?? []))];
    const [count, pictures] = ms(() => (read(), read()));
    void taskId;
    const [del] = ms(() => store.purge({ sessionIds: [ids[0]], taskIds: [], topicIds: [], workspaceIds: [] }));
    const [scan] = ms(() => pictures.forEach((a) => store.db.prepare("SELECT 1 FROM items WHERE instr(body, ?) > 0 LIMIT 1").get(a)));
    console.log(`   a session of 5000 items with ${pictures.length} pictures, 100000 items left (${r1(statSync(join(dir, "p.db")).size / 1e6)} MB): counting ${r1(count)}, deleting ${r1(del)}, looking whether the pictures are used ${r1(scan)} ms`);
    store.close();
  },

  /** 分支 and 接续 of a long Claude transcript: the SDK's forkSession and getSessionMessages, in the Host's process. */
  async transcript(dir) {
    const { forkSession, getSessionMessages, listSessions } = await import("@anthropic-ai/claude-agent-sdk");
    process.env.CLAUDE_CONFIG_DIR = join(dir, "claude");
    const project = join(dir, "claude", "projects", "C--x");
    mkdirSync(project, { recursive: true });
    for (const mb of (process.env.AMO_MEASURE_MB ?? "5,50,300,600").split(",").map(Number)) {
      const sessionId = randomUUID();
      const file = join(project, `${sessionId}.jsonl`);
      const fd = openSync(file, "w");
      let size = 0, lines = 0, parentUuid = null, chunk = "";
      const out = "output of a command, as it was printed\n".repeat(120);
      while (size < mb * 1e6) {
        const uuid = randomUUID();
        const user = lines % 2 === 0;
        const content = user ? (lines === 0 ? "开始" : [{ type: "tool_result", tool_use_id: `t${lines - 1}`, content: out }]) : [{ type: "text", text: "好" }, { type: "tool_use", id: `t${lines}`, name: "Bash", input: { command: "npm test" } }];
        const line = `${JSON.stringify({ parentUuid, isSidechain: false, userType: "external", cwd: "C:\\x", sessionId, version: "2.1.309", entrypoint: "cli", type: user ? "user" : "assistant", message: user ? { role: "user", content } : { id: `m${lines}`, type: "message", role: "assistant", model: "x", content, usage: { input_tokens: 1, output_tokens: 1 } }, uuid, timestamp: new Date(1764000000000 + lines * 1000).toISOString() })}\n`;
        parentUuid = uuid;
        chunk += line;
        size += Buffer.byteLength(line);
        lines++;
        if (chunk.length > 4e6) {
          writeSync(fd, chunk);
          chunk = "";
        }
      }
      writeSync(fd, chunk);
      closeSync(fd);
      const read = await held(() => getSessionMessages(sessionId).catch((e) => e));
      const rssRead = process.memoryUsage().rss;
      const copy = await held(() => forkSession(sessionId, { title: "x" }).catch((e) => e));
      const say = (r) => (r.out instanceof Error ? `FAILED ${r.out.message.slice(0, 120)}` : Array.isArray(r.out) ? `${r.out.length} messages` : "ok");
      console.log(`   ${mb} MB (${lines} lines): getSessionMessages ${read.ms} ms, loop held ${read.held} (${say(read)}); forkSession ${copy.ms} ms, held ${copy.held} (${say(copy)}); RSS ${Math.round(rssRead / 1e6)} → ${Math.round(process.memoryUsage().rss / 1e6)} MB`);
    }
    const list = await held(() => listSessions({ includeProgrammatic: false }));
    console.log(`   listSessions: ${list.ms} ms, held ${list.held} (${list.out.length} sessions)`);
    delete process.env.CLAUDE_CONFIG_DIR;
  },

  /** The real database, read-only: the scans under suspicion, and what its bytes are. */
  async real() {
    const db = new DatabaseSync(process.env.AMO_MEASURE_DB, { readOnly: true });
    const time = (name, q, ...a) => {
      const runs = [0, 1, 2].map(() => ms(() => db.prepare(q).all(...a)));
      console.log(`   ${name}: ${runs.map(([t]) => r1(t)).join(" / ")} ms (${runs[0][1].length} rows)`);
      return runs[0][1];
    };
    time("is one picture still used (attachmentInUse, not found)", "SELECT 1 FROM items WHERE instr(body, ?) > 0 LIMIT 1", `att-${randomUUID()}`);
    time("设置 → 统计 (listTurnUsage)", "SELECT session_id, COALESCE(json_extract(body, '$.startedAt'), created_at) AS s, json_extract(body, '$.usage.input') AS i, json_extract(body, '$.usage.cachedInput') AS c, json_extract(body, '$.usage.output') AS o FROM items WHERE type = 'turn' AND json_extract(body, '$.usage') IS NOT NULL");
    const sessions = time("every session (GET /api/state, MCP, 快照…)", "SELECT * FROM sessions ORDER BY created_at, id");
    console.log(`   the sessions as JSON: ${r1(JSON.stringify(sessions).length / 1e6)} MB`);
    time("no compaction found, biggest session", "SELECT * FROM items WHERE session_id = (SELECT session_id FROM items GROUP BY session_id ORDER BY COUNT(*) DESC LIMIT 1) AND type = 'nothing' ORDER BY seq DESC LIMIT 1");
    const by = db.prepare("SELECT type, COUNT(*) n, SUM(length(CAST(body AS BLOB))) b, SUM(length(CAST(json_extract(body, '$.detail') AS BLOB))) detail, SUM(length(CAST(json_extract(body, '$.files') AS BLOB))) files, SUM(length(CAST(json_extract(body, '$.input') AS BLOB))) input FROM items GROUP BY type ORDER BY b DESC").all();
    for (const t of by.slice(0, 7)) console.log(`   ${t.type}: ${t.n} rows, ${r1(t.b / 1e6)} MB; output ${r1((t.detail ?? 0) / 1e6)}, diffs ${r1((t.files ?? 0) / 1e6)}, input ${r1((t.input ?? 0) / 1e6)}`);
    const size = db.prepare("SELECT COUNT(*) n, SUM(length(CAST(json_extract(body, '$.detail') AS BLOB))) b FROM items WHERE type = 'tool' AND length(json_extract(body, '$.detail')) > 2000").get();
    console.log(`   tool outputs over 2000 characters: ${size.n}, ${r1(size.b / 1e6)} MB`);
    // Rows a branch copied from its source: older than the branch itself.
    const copied = db.prepare("SELECT COUNT(DISTINCT s.id) s, COUNT(*) n, SUM(length(CAST(i.body AS BLOB))) b FROM sessions s JOIN items i ON i.session_id = s.id WHERE (s.kind = 'fork' OR s.fork_of IS NOT NULL) AND i.created_at < s.created_at").get();
    console.log(`   copied into branches: ${copied.s} sessions, ${copied.n} rows, ${r1((copied.b ?? 0) / 1e6)} MB`);
    const old = db.prepare("SELECT COUNT(DISTINCT s.id) s, SUM(length(CAST(i.body AS BLOB))) b FROM sessions s JOIN items i ON i.session_id = s.id WHERE s.archived_at IS NOT NULL").get();
    const subs = db.prepare("SELECT COUNT(DISTINCT s.id) s, SUM(length(CAST(i.body AS BLOB))) b FROM sessions s JOIN items i ON i.session_id = s.id WHERE s.kind = 'sub'").get();
    console.log(`   archived: ${old.s} sessions, ${r1(old.b / 1e6)} MB; subagents: ${subs.s} sessions, ${r1(subs.b / 1e6)} MB`);
    for (const m of db.prepare("SELECT substr(created_at, 1, 7) m, COUNT(*) n, SUM(length(CAST(body AS BLOB))) b FROM items GROUP BY m ORDER BY m").all()) console.log(`   written in ${m.m}: ${m.n} rows, ${r1(m.b / 1e6)} MB`);
    const { zstdCompressSync } = await import("node:zlib");
    const sample = db.prepare("SELECT json_extract(body, '$.detail') d FROM items WHERE type = 'tool' AND rowid % 40 = 0 AND length(json_extract(body, '$.detail')) > 2000").all().map((r) => Buffer.from(r.d));
    const raw = sample.reduce((t, b) => t + b.length, 0);
    const [t, packed] = ms(() => sample.reduce((n, b) => n + zstdCompressSync(b).length, 0));
    console.log(`   zstd on ${sample.length} of those outputs, each by itself: ${r1(raw / 1e6)} → ${r1(packed / 1e6)} MB in ${r1(t)} ms`);
    db.close();
  },

  /** The database on a worker thread: what a small question costs then, and what the main thread still waits for. */
  async worker(dir) {
    const path = join(dir, "k.db");
    const { store, ids } = seed(path, [{ n: 20000 }, { n: 80000 }]);
    const w = new Worker(new URL(import.meta.url), { workerData: { path } });
    let n = 0;
    const waiting = new Map();
    w.on("message", (m) => waiting.get(m.n)(m));
    const ask = (m) => new Promise((r) => (waiting.set(++n, r), w.postMessage({ ...m, n })));
    await ask({ op: "one", id: ids[0] });
    const [direct] = ms(() => {
      for (let i = 0; i < 2000; i++) store.getSession(ids[0]);
    });
    const a = performance.now();
    for (let i = 0; i < 2000; i++) await ask({ op: "one", id: ids[0] });
    console.log(`   one session read: direct ${Math.round((direct / 2000) * 1000)} µs, through a worker ${Math.round(((performance.now() - a) / 2000) * 1000)} µs`);
    const here = await held(async () => Buffer.from(JSON.stringify(store.listItems(ids[0]))).length);
    const there = await held(async () => (await ask({ op: "items", id: ids[0] })).buf.length);
    console.log(`   GET items, 20000 items (${r1(there.out / 1e6)} MB): here ${here.ms} ms, loop held ${here.held}; in a worker ${there.ms} ms, held ${there.held}`);
    const scan = await held(() => ask({ op: "scan", id: "att-none" }));
    console.log(`   a scan of all 100000 items in a worker: ${scan.ms} ms, held ${scan.held}`);
    await w.terminate();
    store.close();
  },

  /** transcripts.ts withConfigDir, two at once with different folders: what each sees, and what is left set. */
  async env(dir) {
    const { withConfigDir } = await import(dist("runtime/claude/transcripts.js"));
    const before = process.env.CLAUDE_CONFIG_DIR;
    const wait = (t) => new Promise((r) => setTimeout(r, t));
    const saw = {};
    await Promise.all([
      withConfigDir({ dir: join(dir, "A") }, async () => (await wait(40), (saw.a = process.env.CLAUDE_CONFIG_DIR?.slice(-1)))),
      wait(10).then(() => withConfigDir({ dir: join(dir, "B") }, async () => (await wait(60), (saw.b = process.env.CLAUDE_CONFIG_DIR?.slice(-1) ?? "(unset)")))),
    ]);
    console.log(`   A saw ${saw.a}, B saw ${saw.b}; before ${before ?? "(unset)"}, left set: ${process.env.CLAUDE_CONFIG_DIR?.slice(-1) ?? "(unset)"}`);
    delete process.env.CLAUDE_CONFIG_DIR;
  },
};

if (isMainThread) await main();
