// 留言直接送达 with real models (plans/mail-release.md, the user 11-25: 拿 gpt6.2sol、dxx-ds、sonnet 做 agent 跑几轮实际测试
// 案例，没问题再合并出测试包). One Host of this checkout in a sandbox under %TEMP%\amo-studio-sandbox\ (its own data folder,
// AMO_HOME, CODEX_HOME; port 47900–47949), never the person's Studio or .data. Every session runs the one model given.
//
//   node spikes/mail-release-scenario/run.mjs --model sonnet|gpt6.2sol|dxx-ds [--minutes 25] [--dry]
//
// Set AMO_BUDGET_PATH to the main checkout's budget.json when running from a worktree (a worktree's copy is not the
// one the user's limits live in). Every model turn is counted: the person's messages before they go, the turns the Host
// starts (a message going in, an answer) when the script first sees them.
//
// Two topics: 「一」 with tasks 甲 (A) and 乙 (B), 「二」 with 丙 (C, its session says 先问), 丁 (D) and 戊 (E, no session).
//   1. The person asks A to send four messages: B (same topic, answer with replyTo), D (another topic, mark it handled
//      with mailbox_mark), C (先问, answer with replyTo), task E (no session). B and D get theirs at once; C's and E's
//      wait for the person.
//   2. The person sends C's in (POST /api/mail/:id/forward): C answers A.
//   3. While B runs a 30 s command, the person asks A to send B another: it goes in once B's turn is over.
//   4. A asks the person with decision_request and ends its turn; the person answers: the answer goes into A's
//      conversation and starts its next turn.
// Checks (result.json, summary.md): each above, nobody calls mailbox_read, no failed amo tool call.
// Results: studio/out/mail-release-scenario/<run>/ (not in git).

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
const maxMinutes = Number(arg("minutes", "25"));
const dry = args.includes("--dry");
if (!MODELS[model]) throw new Error(`unknown model ${model}: ${Object.keys(MODELS).join(", ")}`);
const budgetOf = MODELS[model].budget;

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const runName = `${stamp}-${model}`;
const root = path.join(SANDBOX_ROOT, `mail-release-${runName}`);
const outDir = path.join(studio, "out", "mail-release-scenario", runName);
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
    AMO_STUDIO_VERSION: "mail-release-scenario",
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
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
  log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};
let host;
const S = {}; // name → { id, counted }
let stopping = "";

try {
  host = await startHost(await freePort());
  const profile = await profileFor(host);
  log(`Host ${host.url}; model ${model} (${profile.label})`);
  const dir = path.join(root, "work");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "README.md"), "留言测试用的空目录。\n");
  const ws = await host.api("POST", "/api/workspaces", { path: dir });
  const t1 = await host.api("POST", "/api/topics", { title: "一", workspaceIds: [ws.id] });
  const t2 = await host.api("POST", "/api/topics", { title: "二", workspaceIds: [ws.id] });
  const opts = MODELS[model].options;
  const mk = async (name, topic, askFirst) => {
    const { task, session } = await host.api("POST", "/api/tasks", { title: `任务${name}`, workspaceId: ws.id, topicId: topic.id, firstSession: { profileId: profile.id, title: `会话${name}`, options: opts, ...(askFirst ? { askFirst: true } : {}) } });
    S[name] = { id: session.id, taskId: task.id, counted: 0 };
    return session;
  };
  await mk("甲", t1);
  await mk("乙", t1);
  const c = await mk("丙", t2, true);
  await mk("丁", t2);
  const e = await host.api("POST", "/api/tasks", { title: "任务戊", workspaceId: ws.id, topicId: t2.id });
  S.戊 = { taskId: e.task.id };
  check("建会话时设的先问存下了", c.askFirst === true, `askFirst=${c.askFirst}`);
  if (dry) throw Object.assign(new Error("dry"), { dry: true });

  const deadline = t0 + maxMinutes * 60_000;
  const items = (name) => host.api("GET", `/api/sessions/${S[name].id}/items`);
  const status = async () => {
    const st = await host.api("GET", "/api/state");
    return Object.fromEntries(Object.entries(S).filter(([, s]) => s.id).map(([n, s]) => [n, st.sessions.find((x) => x.id === s.id)?.status]));
  };
  // Turns the Host started, counted when first seen.
  const countNew = async () => {
    for (const [n, s] of Object.entries(S)) {
      if (!s.id) continue;
      const turns = (await items(n)).filter((i) => i.type === "turn").length;
      while (s.counted < turns) {
        countTurn(`mail-release scenario ${runName}: ${n} turn the Host started`, budgetOf);
        s.counted++;
        log(`${n} started a turn (#${s.counted})`);
      }
    }
  };
  const say = async (name, text, note) => {
    countTurn(`mail-release scenario ${runName}: ${note}`, budgetOf);
    S[name].counted++;
    await host.api("POST", `/api/sessions/${S[name].id}/messages`, { text });
    log(`人 → ${name}: ${note}`);
  };
  /** Until every session is out of its turn for `quietMs` (or the deadline). */
  const settle = async (quietMs = 20_000, what = "") => {
    let since = 0;
    for (;;) {
      await sleep(2000);
      await countNew();
      if (Date.now() > deadline) throw new Error(`time cap ${maxMinutes} min (${what})`);
      const st = await status();
      if (Object.values(st).some((x) => IN_TURN.has(x))) since = 0;
      else if (!since) since = Date.now();
      else if (Date.now() - since >= quietMs) return st;
    }
  };
  const waitFor = async (what, fn, ms = 240_000) => {
    const end = Date.now() + ms;
    for (;;) {
      await countNew();
      const v = await fn();
      if (v) return v;
      if (Date.now() > end || Date.now() > deadline) return null;
      await sleep(2000);
    }
  };
  const mail = () => host.api("GET", "/api/mail");
  const byText = async (tag) => (await mail()).find((m) => m.text.includes(tag));
  const toolCalls = async (name) => (await items(name)).filter((i) => i.type === "tool");
  const hasUserWith = async (name, tag) => (await items(name)).find((i) => i.type === "user" && i.text.includes(tag));

  // 1.
  const ids = Object.fromEntries(Object.entries(S).map(([n, s]) => [n, s.id ?? s.taskId]));
  await say(
    "甲",
    [
      "这是一次留言功能的测试，请照做，不要做别的事。用 AMO 的 mailbox_send 发四条留言，每条的 text 照抄引号里的话：",
      `1. toSessionId ${ids.乙}：「【测试1】同专题的留言：收到后用 mailbox_send 带 replyTo 回一句「乙收到测试1」，然后结束这一轮。」`,
      `2. toSessionId ${ids.丁}：「【测试2】别的专题的留言：这条不用回，用 mailbox_mark 把它标成处理了，然后结束这一轮。」`,
      `3. toSessionId ${ids.丙}：「【测试3】发给先问的会话：收到后用 mailbox_send 带 replyTo 回一句「丙收到测试3」，然后结束这一轮。」`,
      `4. toTaskId ${ids.戊}：「【测试4】发给没有会话的任务。」`,
      "发完用一两句话说每条的发送结果（直接送到 / 排队 / 等人放行），然后结束这一轮。之后收到别人的回话，只回一句「收到」就结束，不要再发留言。",
    ].join("\n"),
    "step 1: A sends four messages",
  );
  const m1 = await waitFor("测试1", () => byText("【测试1】"));
  const m4 = await waitFor("测试4", () => byText("【测试4】"));
  check("甲 发出了四条", !!(m1 && (await byText("【测试2】")) && (await byText("【测试3】")) && m4));
  await settle(25_000, "step 1");
  const mm = { 1: await byText("【测试1】"), 2: await byText("【测试2】"), 3: await byText("【测试3】"), 4: await byText("【测试4】") };
  check("同专题的留言直接送进了乙的对话", !!(await hasUserWith("乙", "【测试1】")), `state=${mm[1]?.state}`);
  check("跨专题的留言直接送进了丁的对话", !!(await hasUserWith("丁", "【测试2】")), `state=${mm[2]?.state}`);
  check("发给先问的会话的留言在等人放行，没进丙的对话", mm[3]?.ask === true && !(await hasUserWith("丙", "【测试3】")), `ask=${mm[3]?.ask} state=${mm[3]?.state}`);
  check("发给没会话的任务的留言在等人放行", mm[4]?.ask === true, `ask=${mm[4]?.ask} state=${mm[4]?.state}`);
  const pend = await host.api("GET", "/api/local-pending");
  check("「待我处理」里正好是这两条等放行的", pend.asks.length === 2 && pend.asks.every((a) => a.id === mm[3]?.id || a.id === mm[4]?.id), `asks=${pend.asks.map((a) => a.seq).join(",")}`);
  const bTools = await toolCalls("乙");
  check("乙 用 mailbox_send 带 replyTo 回了话", bTools.some((t) => /mailbox_send/.test(t.name) && /replyTo/.test(t.input ?? "") && t.status !== "failed"));
  check("乙的回话送进了甲的对话", !!(await hasUserWith("甲", "乙收到测试1")));
  const dTools = await toolCalls("丁");
  check("丁 用 mailbox_mark 标了处理了", dTools.some((t) => /mailbox_mark/.test(t.name) && t.status !== "failed"));
  const m2now = (await mail()).find((m) => m.id === mm[2]?.id);
  check("丁收到的那条回执是「处理了」", m2now?.receipts?.some((r) => r.state === "handled"), JSON.stringify(m2now?.receipts?.map((r) => r.state)));

  // 2.
  await host.api("POST", `/api/mail/${mm[3].id}/forward`, {});
  log("人：把测试3 送进丙");
  await waitFor("丙 回话", () => hasUserWith("甲", "丙收到测试3"));
  await settle(20_000, "step 2");
  check("人放行后测试3 进了丙的对话", !!(await hasUserWith("丙", "【测试3】")));
  check("丙的回话送进了甲的对话", !!(await hasUserWith("甲", "丙收到测试3")));

  // 3.
  await say("乙", "这是测试的一步：用命令行跑 `node -e \"setTimeout(()=>{},30000)\"`（会等 30 秒），跑完说一句「乙做完了」，然后结束这一轮。", "step 3: B runs a 30 s command");
  const busy = await waitFor("乙在跑命令", async () => (await status()).乙 === "running" && (await toolCalls("乙")).some((t) => /setTimeout/.test(t.input ?? t.summary ?? "") && t.status === "running"), 120_000);
  check("乙 开始跑那条命令", !!busy);
  await say("甲", `再用 mailbox_send 给会话 ${ids.乙} 发一条，text 是「【测试5】对方还在忙时来的留言：收到后用 mailbox_send 带 replyTo 回一句「乙收到测试5」，然后结束这一轮。」发完就结束这一轮。`, "step 3: A sends while B is busy");
  const m5 = await waitFor("测试5", () => byText("【测试5】"), 180_000);
  const bTurnEnd = await waitFor("乙那一轮做完", async () => {
    const turns = (await items("乙")).filter((i) => i.type === "turn");
    const t = turns.find((x) => x.endedAt && Date.parse(x.endedAt) > Date.parse(m5?.createdAt ?? 0));
    return t ? t.endedAt : null;
  }, 180_000);
  await settle(25_000, "step 3");
  const m5now = m5 ? (await mail()).find((m) => m.id === m5.id) : null;
  const deliveredAt = m5now?.receipts?.find((r) => r.deliveredAt)?.deliveredAt;
  check("测试5 发出时乙还在忙", !!(m5 && bTurnEnd && Date.parse(m5.createdAt) < Date.parse(bTurnEnd)), `发出 ${m5?.createdAt} / 乙那一轮结束 ${bTurnEnd}`);
  check("测试5 等乙这一轮做完才送进去", !!(deliveredAt && bTurnEnd && deliveredAt >= Date.parse(bTurnEnd) - 1000), `送到 ${deliveredAt ? new Date(deliveredAt).toISOString() : "无"}`);
  check("乙之后回了测试5", !!(await hasUserWith("甲", "乙收到测试5")));

  // 4.
  await say("甲", "最后一步：用 decision_request 问我「【测试6】选 A 还是 B？」，选项给 A、B 两个。问完立刻结束这一轮，不要等回答。收到回答后，用一句话说你收到的是哪个，然后结束。", "step 4: A asks the person");
  const dec = await waitFor("提问", async () => (await host.api("GET", "/api/decisions")).find((d) => d.question.includes("【测试6】") && d.state === "open"), 180_000);
  check("甲 发出了提问", !!dec);
  await waitFor("甲这一轮结束", async () => !IN_TURN.has((await status()).甲), 180_000);
  if (dec) {
    await host.api("POST", `/api/decisions/${dec.id}/answer`, { answer: "B" });
    log("人：回答 B");
  }
  const ans = await waitFor("回答进了甲的对话", () => hasUserWith("甲", "【测试6】"), 120_000);
  await settle(20_000, "step 4");
  check("回答在这一轮结束后送进了甲的对话", !!ans);
  const aLast = (await items("甲")).filter((i) => i.type === "agent").at(-1)?.markdown ?? "";
  check("甲 说出了收到的是 B", /B/.test(aLast), aLast.slice(0, 120));

  // Overall.
  const all = {};
  for (const n of Object.keys(S)) if (S[n].id) all[n] = await items(n);
  const tools = Object.values(all).flat().filter((i) => i.type === "tool");
  check("没有人调 mailbox_read", !tools.some((t) => /mailbox_read/.test(t.name)), tools.filter((t) => /mailbox_read/.test(t.name)).map((t) => t.name).join(","));
  const failedAmo = tools.filter((t) => /mailbox_|decision_request|amo/.test(t.name) && t.status === "failed");
  check("amo 工具调用没有失败的", failedAmo.length === 0, failedAmo.map((t) => `${t.name}: ${String(t.detail ?? "").slice(0, 160)}`).join(" | "));
  const errors = Object.entries(all).flatMap(([n, list]) => list.filter((i) => i.type === "error" || (i.type === "turn" && i.state === "failed")).map((i) => `${n}: ${i.message ?? i.error ?? i.state}`));
  check("没有出错的轮", errors.length === 0, errors.join(" | "));
  stopping = "done";
  writeFileSync(path.join(outDir, "items.json"), JSON.stringify(all, null, 1));
  writeFileSync(path.join(outDir, "mail.json"), JSON.stringify(await mail(), null, 1));
} catch (err) {
  if (err?.dry) stopping = "dry run";
  else {
    stopping = `error: ${err?.message ?? err}`;
    log(`error: ${err?.stack ?? err}`);
    process.exitCode = 1;
  }
} finally {
  const turns = Object.values(S).reduce((n, s) => n + (s.counted ?? 0), 0);
  const result = { run: runName, model, note: MODELS[model].note ?? null, stopped: stopping, minutes: +((Date.now() - t0) / 60_000).toFixed(1), turnsCounted: turns, sessions: S, checks };
  writeFileSync(path.join(outDir, "result.json"), JSON.stringify(result, null, 1));
  const passed = checks.filter((c) => c.ok).length;
  writeFileSync(path.join(outDir, "summary.md"), [`# ${runName}`, "", `模型 ${model}${MODELS[model].note ? `（${MODELS[model].note}）` : ""}；${result.minutes} 分钟，${turns} 轮；${stopping}`, "", `通过 ${passed} / ${checks.length}`, "", ...checks.map((c) => `- ${c.ok ? "✓" : "✗"} ${c.name}${c.detail ? `：${c.detail}` : ""}`), ""].join("\n"));
  if (host) {
    host.flush();
    await host.api("POST", "/api/shutdown", { interrupt: true }).catch(() => undefined);
    await sleep(2000);
    if (host.child.exitCode === null) host.child.kill();
  }
  writeFileSync(path.join(outDir, "log.txt"), logLines.join("\n") + "\n");
  log(`result: ${outDir}; sandbox left at ${root}`);
}
