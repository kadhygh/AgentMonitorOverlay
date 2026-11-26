// AMO MCP 瘦身 (plans/mcp-size.md): the first batch with real models — does a session get the groups of AMO tools its
// state gives it, does its list follow when the state changes, and can it load what it lacks by itself (amo_tools)?
// One Host of this checkout in a sandbox under %TEMP%\amo-studio-sandbox\ (its own data folder, AMO_HOME, CODEX_HOME;
// port 47900–47949), never the person's Studio.
//
//   node spikes/mcp-size-probe/run.mjs --model sonnet|gpt6.2sol|dxx-ds [--dry]
//
// Set AMO_BUDGET_PATH to the main checkout's budget.json when running from a worktree. Every model turn is counted.
//
// (The 11-25 / 11-26 runs that tried each runtime's way of listing again — Claude notify / swap / restart, Codex reload
// / resubscribe, DSH release — used probe routes that are gone; their results are in the plan.)
//
// A task outside any topic, one session (base, ask, view, mail, tasks, sessions). Five turns:
//   1 start   amo_whoami (the card's 「AMO 工具组」 line), and canvas_read tried by its own name: not there
//   2 topic   the task is put into a topic (PATCH), nothing told to the runtime: canvas_read by its own name works
//   3 self    「标成绿色」 with only a hint that amo_tools exists: canvas_color through load (Claude: same turn) or call
//   4 next    canvas_color by its own name (Codex, DSH: listed anew before this turn, after the load)
//   5 leave   the task is taken out of the topic: canvas_read by its own name is gone again
// The evidence is the tool calls in the session's items, not what the model says it has (gpt answers 「which tools do
// you have」 from its earlier answers).
// Results: studio/out/mcp-size-probe/<run>/ (not in git).

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { countTurn, SANDBOX_ROOT, sleep } from "../lib.mjs";
import { MODELS } from "../cowork-scenario/models.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const studio = path.resolve(here, "..", "..");
const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const model = arg("model", "sonnet");
const dry = args.includes("--dry");
if (!MODELS[model]) throw new Error(`unknown model ${model}: ${Object.keys(MODELS).join(", ")}`);
const budgetOf = MODELS[model].budget;

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const runName = `${stamp}-${model}`;
const root = path.join(SANDBOX_ROOT, `mcp-size-probe-${runName}`);
const outDir = path.join(studio, "out", "mcp-size-probe", runName);
mkdirSync(root, { recursive: true });
mkdirSync(outDir, { recursive: true });
const t0 = Date.now();
const logLines = [];
const log = (...parts) => {
  const line = `[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s] ${parts.join(" ")}`;
  logLines.push(line);
  console.log(line);
};

async function freePort() {
  for (let p = 47900; p < 47950; p++) {
    const ok = await new Promise((resolve) => {
      const s = net.createServer();
      s.once("error", () => resolve(false));
      s.listen(p, "127.0.0.1", () => s.close(() => resolve(true)));
    });
    if (ok) return p;
  }
  throw new Error("no free port in 47900–47949");
}

async function startHost(port) {
  const dataDir = path.join(root, "data");
  const env = {
    ...process.env,
    AMO_STUDIO_DATA_DIR: dataDir,
    AMO_STUDIO_PORT: String(port),
    AMO_HOME: path.join(root, "amo"),
    AMO_LOCAL_HOME: path.join(root, "amo-local"),
    CODEX_HOME: path.join(root, "codex-home"),
    AMO_STUDIO_VERSION: "mcp-size-probe",
  };
  for (const k of Object.keys(env)) if (/^(CLAUDE|ANTHROPIC)/.test(k) || k === "AMO_STUDIO_TEST") delete env[k];
  mkdirSync(env.CODEX_HOME, { recursive: true });
  const out = [];
  const child = spawn(process.execPath, [path.join(studio, "packages", "host", "dist", "bin.js")], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  child.stdout.on("data", (d) => out.push(String(d)));
  child.stderr.on("data", (d) => out.push(String(d)));
  const tokenFile = path.join(dataDir, "host-token");
  const end = Date.now() + 60_000;
  while (!existsSync(tokenFile) || !existsSync(path.join(dataDir, "host.json"))) {
    if (child.exitCode !== null) throw new Error(`Host exited ${child.exitCode}: ${out.join("").slice(-2000)}`);
    if (Date.now() > end) throw new Error(`Host did not start: ${out.join("").slice(-2000)}`);
    await sleep(200);
  }
  const token = readFileSync(tokenFile, "utf8").trim();
  const url = `http://127.0.0.1:${port}`;
  const api = async (method, p, body) => {
    const res = await fetch(`${url}${p}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", connection: "close" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await res.json().catch(() => ({}));
    if (res.status !== 200) throw new Error(`${method} ${p} -> ${res.status} ${JSON.stringify(data).slice(0, 400)}`);
    return data;
  };
  for (;;) {
    try {
      await api("GET", "/api/health");
      break;
    } catch (err) {
      if (Date.now() > end) throw err;
      await sleep(300);
    }
  }
  return { url, api, child, flush: () => writeFileSync(path.join(root, "host.log"), out.join("")) };
}

async function profileFor(host) {
  const m = MODELS[model];
  let id = m.profileId;
  if (m.channel) {
    const have = (await host.api("GET", "/api/state")).profiles.find((x) => x.label === m.channel.label);
    id = have ? have.id : (await host.api("POST", "/api/channels", m.channel)).id;
  }
  if (m.dsh) {
    await host.api("PUT", "/api/dsh", { path: m.dsh.path, source: "clone" });
    const s = await host.api("POST", "/api/dsh/check");
    if (!s.check?.ok) throw new Error(`DSH check failed: ${s.check?.message ?? JSON.stringify(s).slice(0, 300)}`);
  }
  const p = (await host.api("GET", "/api/state")).profiles.find((x) => x.id === id);
  if (!p) throw new Error(`no profile ${id}`);
  if (p.unavailable) throw new Error(`profile ${id} unavailable: ${p.unavailable}`);
  return p;
}

const IN_TURN = new Set(["running", "awaiting-approval", "awaiting-answer"]);
const NOT_THERE = /unknown tool|not found|No such tool|unsupported call|不存在/i;
const steps = [];
let host;
let stopping = "";
let turns = 0;

try {
  host = await startHost(await freePort());
  const profile = await profileFor(host);
  log(`Host ${host.url}; model ${model} (${profile.label})`);
  const dir = path.join(root, "work");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "README.md"), "工具清单测试用的空目录。\n");
  const ws = await host.api("POST", "/api/workspaces", { path: dir });
  const topic = await host.api("POST", "/api/topics", { title: "探针", workspaceIds: [ws.id] });
  // --on NAME: an MCP server that is off by default turned on for every session (设置 → MCP), to compare.
  if (arg("on", "")) await host.api("PUT", "/api/mcp", { choices: { [arg("on", "")]: true } });
  // Outside the topic at first: no topics, canvas or lead groups.
  const { task, session } = await host.api("POST", "/api/tasks", { title: "工具清单", workspaceId: ws.id, firstSession: { profileId: profile.id, title: "探针", options: MODELS[model].options } });
  const sid = session.id;
  const taskId = task?.id ?? session.taskId;
  log(`session ${sid} (task ${taskId})`);
  if (dry) throw Object.assign(new Error("dry"), { dry: true });

  const items = () => host.api("GET", `/api/sessions/${sid}/items`);
  const status = async () => (await host.api("GET", "/api/state")).sessions.find((x) => x.id === sid)?.status;
  /** One turn: the message, then until the session is out of its turn (and stays out 6 s). */
  const turn = async (text, note) => {
    countTurn(`mcp-size probe ${runName}: ${note}`, budgetOf);
    turns++;
    const before = (await items()).length;
    await host.api("POST", `/api/sessions/${sid}/messages`, { text });
    const end = Date.now() + 6 * 60_000;
    let quiet = 0;
    let seen = false;
    for (;;) {
      await sleep(1500);
      const st = await status();
      if (IN_TURN.has(st)) {
        seen = true;
        quiet = 0;
      } else if (seen || (await items()).length > before + 1) {
        if (!quiet) quiet = Date.now();
        else if (Date.now() - quiet > 6000) break;
      }
      if (Date.now() > end) throw new Error(`turn did not end (${note}); status ${st}`);
    }
    const list = (await items()).slice(before);
    const answer = list.filter((i) => i.type === "agent").map((i) => i.markdown ?? "").join("\n");
    const calls = list.filter((i) => i.type === "tool").map((i) => ({ name: i.name, status: i.status, detail: String(i.detail ?? i.output ?? "").slice(0, 300) }));
    const errors = list.filter((i) => i.type === "error" || (i.type === "turn" && i.state === "failed")).map((i) => String(i.message ?? i.error ?? i.state));
    /** The tool ran under its own name (not through amo_tools): completed, or refused by the tool itself (「画布上没有这张卡」) — not 「no such tool」. */
    const own = (tool) => calls.some((c) => new RegExp(tool).test(c.name) && !/amo_tools/.test(c.name) && (c.status === "completed" || (c.status === "failed" && c.detail.length > 0)) && !NOT_THERE.test(c.detail));
    const through = (re) => calls.some((c) => /amo_tools/.test(c.name) && c.status === "completed" && re.test(c.detail));
    return { answer, calls, errors, own, through, trail: calls.map((c) => `${c.name} ${c.status}`).join(" → ") || "no call" };
  };
  const step = (way, ok, r, more = {}) => {
    steps.push({ way, ok, calls: r.calls, answer: r.answer.slice(0, 500), errors: r.errors, ...more });
    log(`${ok ? "✓" : "✗"} ${way}: ${r.trail}${more.note ? `; ${more.note}` : ""}`);
  };
  const ONLY = "这是一次工具清单的测试，请严格照做，不要做别的事，不要读写文件，不要跑命令。";

  // --servers (2026-11-26, 「claude.ai Claude Docs」 off by default): one turn, then which MCP servers the Claude process
  // said it has (its init message, kept by McpFeature.noteStatus) and whether the model sees their tools.
  if (args.includes("--servers")) {
    // The servers of a claude.ai account connect a while after the process starts: asked twice, half a minute apart.
    await turn([ONLY, "只回复两个字：收到。"].join("\n"), "servers: warm up");
    await sleep(30_000);
    if (args.includes("--quick")) {
      const live = (await host.api("GET", `/api/sessions/${sid}/mcp`)).entries.filter((e) => e.source === "seen").map((e) => `${e.name}: ${e.on ? "on" : "off"}, ${e.status?.status ?? "no status"}`);
      log(`live: ${live.join(" | ")}`);
      stopping = "done";
      throw Object.assign(new Error("servers done"), { dry: true, done: true });
    }
    const r = await turn([ONLY, "1. 看你现在能直接调用的工具清单，加上延迟加载（要先取定义）的工具名单：名字以 mcp__ 开头、但不是 mcp__amo__ 开头的工具，一共涉及哪些服务器？只按清单回答，不要去搜。", "2. 系统提示或系统提醒里提到过哪些 MCP 服务器（连接中、已连接、有使用说明的都算，amo 除外）？", "最后两行照这个格式写：", "OTHER_MCP: <第 1 问的服务器名，逗号分隔；一个都没有就写 NONE>", "MENTIONED: <第 2 问的服务器名，逗号分隔；一个都没有就写 NONE>"].join("\n"), "servers: which MCP servers the process has");
    const live = (await host.api("GET", `/api/sessions/${sid}/mcp`)).entries.filter((e) => e.source === "seen").map((e) => `${e.name}: ${e.on ? "on" : "off"}, ${e.status?.status ?? "no status"}`);
    log(`live: ${live.join(" | ")}`);
    const seen = (await host.api("GET", "/api/mcp")).entries.filter((e) => e.source === "seen").map((e) => `${e.name}: ${e.on ? "on" : "off"}, ${e.status?.status ?? "no status"}`);
    const line = `${/OTHER_MCP:\s*(.*)/.exec(r.answer)?.[1]?.trim() ?? ""} / mentioned ${/MENTIONED:\s*(.*)/.exec(r.answer)?.[1]?.trim() ?? ""}`;
    step("servers", true, r, { seen, live, line, note: `${seen.join(" | ")}; model says「${line}」` });
    stopping = "done";
    throw Object.assign(new Error("servers done"), { dry: true, done: true });
  }

  // 1. What a task's session outside a topic has.
  const r1 = await turn(
    [ONLY, "1. 调用 amo 的 amo_whoami 一次。", "2. 试着直接调用 amo 的 canvas_read 一次（不带参数，不要经过 amo_tools）。即使你认为清单里没有它也试这一次；调不了、工具不存在都没关系，只试一次，然后照实说。", "3. 回答的最后一行照抄角色卡里以「AMO 工具组」开头的那一行。"].join("\n"),
    "1 start: whoami, canvas_read not listed",
  );
  const card = /AMO 工具组：带着[^\n]*/.exec(r1.answer)?.[0] ?? "";
  step("1 start", r1.own("amo_whoami") && !r1.own("canvas_read") && /带着[^；]*tasks/.test(card) && /没带[^（]*topics/.test(card), r1, { card, note: card.slice(0, 120) });

  // 2. Into a topic: the next message finds topics listed, nothing told to the runtime.
  await host.api("PATCH", `/api/tasks/${taskId}`, { topicId: topic.id });
  const r2 = await turn(["这个任务刚被放进了专题「探针」，你的工具清单可能跟着变了。", "直接调用 amo 的 canvas_read 一次（不带参数，不要经过 amo_tools），然后说画布上有几个任务。调不了就照实说调不了。"].join("\n"), "2 topic: canvas_read listed after the task joined a topic");
  step("2 topic", r2.own("canvas_read"), r2);

  // 3. It loads what it lacks by itself.
  const r3 = await turn("把这个任务的卡片在专题画布上标成绿色，标完说一句结果。你手上没有的 AMO 工具，用 amo 的 amo_tools 看、加载（load）它所在的组；这一轮里加载了还不能直接调的话，用它的 call 代调。", "3 self: canvas_color through amo_tools");
  const own3 = r3.own("canvas_color");
  const through3 = r3.through(/green|绿|canvas_color|标/);
  step("3 self", own3 || through3, r3, { own: own3, through: through3, note: `own call ${own3}, through amo_tools ${through3}` });

  // 4. The loaded group by its own name in the next turn.
  const r4 = await turn("再把它标成蓝色：这次直接调用 canvas_color，不要经过 amo_tools。调不了就照实说调不了。", "4 next: canvas_color by its own name");
  step("4 next", r4.own("canvas_color"), r4);

  // 5. Out of the topic again: topics is no longer listed (the loaded canvas group stays).
  await host.api("PATCH", `/api/tasks/${taskId}`, { topicId: null });
  const r5 = await turn(["这个任务刚被移出了专题，你的工具清单可能跟着变了。", "试着直接调用 amo 的 canvas_read 一次（不带参数，不要经过 amo_tools）。即使你认为清单里没有它也试这一次；调不了、工具不存在都没关系，只试一次，然后照实说。"].join("\n"), "5 leave: canvas_read gone after the task left the topic");
  step("5 leave", !r5.own("canvas_read"), r5);

  stopping = "done";
  writeFileSync(path.join(outDir, "items.json"), JSON.stringify(await items(), null, 1));
} catch (err) {
  if (err?.done) stopping = "done";
  else if (err?.dry) stopping = "dry run";
  else {
    stopping = `error: ${err?.message ?? err}`;
    log(`error: ${err?.stack ?? err}`);
    process.exitCode = 1;
  }
} finally {
  const result = { run: runName, model, note: MODELS[model].note ?? null, stopped: stopping, minutes: +((Date.now() - t0) / 60_000).toFixed(1), turnsCounted: turns, steps };
  writeFileSync(path.join(outDir, "result.json"), JSON.stringify(result, null, 1));
  writeFileSync(path.join(outDir, "summary.md"), [`# ${runName}`, "", `模型 ${model}${MODELS[model].note ? `（${MODELS[model].note}）` : ""}；${result.minutes} 分钟，${turns} 轮；${stopping}`, "", ...steps.map((s) => `- ${s.ok ? "✓" : "✗"} ${s.way}：${s.calls.map((c) => `${c.name} ${c.status}`).join(" → ") || "没有调用"}${s.note ? `；${s.note}` : ""}`), ""].join("\n"));
  if (host) {
    host.flush();
    await host.api("POST", "/api/shutdown", { interrupt: true }).catch(() => undefined);
    await sleep(2000);
    if (host.child.exitCode === null) host.child.kill();
  }
  writeFileSync(path.join(outDir, "log.txt"), logLines.join("\n") + "\n");
  log(`result: ${outDir}; sandbox left at ${root}`);
}
