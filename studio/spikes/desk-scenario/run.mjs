// 工作台 with real models (plans/desk.md, the user 12-02: 做完之后你可以用 dxx-ds 和 sonnet 来做测试，sonnet 额度批到 100 次，
// dxx-ds 1000 次). One Host of this checkout in a sandbox under %TEMP%\amo-studio-sandbox\ (its own data folder, AMO_HOME,
// CODEX_HOME, 工作台 folder; port 47900–47949), never the person's Studio, .data or Documents. Every session runs the one
// model given.
//
//   node spikes/desk-scenario/run.mjs --model sonnet|dxx-ds [--minutes 30] [--dry]
//
// Set AMO_BUDGET_PATH to the main checkout's budget.json when running from a worktree. Every model turn is counted: the
// person's messages before they go, the turns the Host starts (a report, a word from the page) when first seen.
//
// Two projects, game (levels/ with three .json) and tools (one open task already). The 工作台 made as the new-task tab
// makes it (setup → task in its project → mark), its 主控 told to:
//   1. add an area 「待办」 to the 工作台 (README with its rules, page.html showing its items);
//   2. hand work to game without asking: a new task that counts levels/*.json and writes the result as a JSON record in
//      the 工作台's 待办 area (the worker is told the absolute path by the 主控 only);
//   3. (a word from the page, POST /api/desk/say) archive that task once it is done;
//   4. say how many open tasks tools has, reading _amo/tasks.json.
// Checks (result.json, summary.md): each above, the desk_* calls ran without the person, no failed desk tool call.
// Results: studio/out/desk-scenario/<run>/ (not in git).

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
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
const maxMinutes = Number(arg("minutes", "30"));
const dry = args.includes("--dry");
if (!MODELS[model]) throw new Error(`unknown model ${model}: ${Object.keys(MODELS).join(", ")}`);
const budgetOf = MODELS[model].budget;

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const runName = `${stamp}-${model}`;
const root = path.join(SANDBOX_ROOT, `desk-${runName}`);
const deskDir = path.join(root, "AMO 工作台");
const outDir = path.join(studio, "out", "desk-scenario", runName);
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
    AMO_STUDIO_VERSION: "desk-scenario",
    AMO_STUDIO_DESK_DIR: deskDir,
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
const counted = new Map(); // session id → turns counted
let lead = null;
let stopping = "";

try {
  host = await startHost(await freePort());
  const profile = await profileFor(host);
  log(`Host ${host.url}; model ${model} (${profile.label}); 工作台 ${deskDir}`);
  const mkProject = (name, files) => {
    const dir = path.join(root, name);
    mkdirSync(dir, { recursive: true });
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), text);
    }
    return host.api("POST", "/api/workspaces", { path: dir, name });
  };
  const game = await mkProject("game", { "README.md": "一个小游戏项目（测试用）。关卡在 levels/。\n", "levels/1-1.json": '{"name":"草原"}\n', "levels/1-2.json": '{"name":"森林"}\n', "levels/2-1.json": '{"name":"洞穴"}\n', "levels/notes.txt": "不是关卡\n" });
  const tools = await mkProject("tools", { "README.md": "工具脚本（测试用）。\n" });
  // tools has one open task already (no session): what _amo/tasks.json should show.
  await host.api("POST", "/api/tasks", { title: "整理导表脚本", workspaceId: tools.id });
  const opts = MODELS[model].options;

  await host.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  const info = await host.api("POST", "/api/desk/setup");
  check("工作台文件夹准备好了（git、AGENTS.md、page.html、_amo/）", info.ready && existsSync(path.join(deskDir, "page.html")) && existsSync(path.join(deskDir, "_amo", "tasks.json")));
  if (dry) throw Object.assign(new Error("dry"), { dry: true });

  const deadline = t0 + maxMinutes * 60_000;
  const state = () => host.api("GET", "/api/state");
  const items = (id) => host.api("GET", `/api/sessions/${id}/items`);
  /** Turns the Host started in any session (the lead's reports, the workers'), counted when first seen. */
  const countNew = async () => {
    for (const s of (await state()).sessions) {
      if (s.kind === "sub") continue;
      const turns = (await items(s.id)).filter((i) => i.type === "turn").length;
      let n = counted.get(s.id) ?? 0;
      while (n < turns) {
        countTurn(`desk scenario ${runName}: ${s.title || s.id} turn`, budgetOf);
        n++;
        log(`${s.title || s.id} turn #${n}`);
      }
      counted.set(s.id, n);
    }
  };
  const say = async (id, text, note) => {
    countTurn(`desk scenario ${runName}: ${note}`, budgetOf);
    counted.set(id, (counted.get(id) ?? 0) + 1);
    await host.api("POST", `/api/sessions/${id}/messages`, { text });
    log(`人 → 主控: ${note}`);
  };
  const settle = async (quietMs = 25_000, what = "") => {
    let since = 0;
    for (;;) {
      await sleep(3000);
      await countNew();
      if (Date.now() > deadline) throw new Error(`time cap ${maxMinutes} min (${what})`);
      const st = await state();
      const awaiting = st.sessions.filter((s) => s.status === "awaiting-approval" || s.status === "awaiting-answer");
      if (awaiting.length) log(`waiting on the person: ${awaiting.map((s) => `${s.title}(${s.status})`).join(", ")}`);
      if (st.sessions.some((s) => !s.archivedAt && IN_TURN.has(s.status))) since = 0;
      else if (!since) since = Date.now();
      else if (Date.now() - since >= quietMs) return st;
    }
  };
  const waitFor = async (what, fn, ms = 300_000) => {
    const end = Date.now() + ms;
    for (;;) {
      await countNew();
      const v = await fn();
      if (v) return v;
      if (Date.now() > end || Date.now() > deadline) {
        log(`gave up waiting: ${what}`);
        return null;
      }
      await sleep(3000);
    }
  };
  const lastAgent = async (id) => (await items(id)).filter((i) => i.type === "agent").at(-1)?.markdown ?? "";
  const git = (...a) => execFileSync("git", a, { cwd: deskDir, encoding: "utf8" });

  // The 主控, as the new-task page's 「工作台」 tab makes it.
  countTurn(`desk scenario ${runName}: the 主控's first message`, budgetOf);
  const created = await host.api("POST", "/api/tasks", {
    title: "工作台主控",
    workspaceId: info.workspaceId,
    firstSession: { profileId: profile.id, title: "工作台主控", options: opts, text: "你好。先读一下你的规则（AGENTS.md）和 _amo/ 下的快照，用三四句话告诉我：你是谁、现在有哪些项目、各有几个没归档的任务。不要改任何东西。" },
  });
  lead = created.session.id;
  counted.set(lead, 1);
  await host.api("POST", "/api/desk/task", { taskId: created.task.id });
  const settings = await host.api("GET", "/api/settings");
  check("主控的任务钉在列表最上面", (settings.pinnedTasks ?? []).includes(created.task.id));
  await settle(20_000, "intro");
  const intro = await lastAgent(lead);
  check("主控读了规则和快照，说出了两个项目", /game/.test(intro) && /tools/.test(intro), intro.slice(0, 200));

  // 1. An area of the 工作台.
  await say(lead, "在工作台加一块区域「待办」：建 待办/README.md 写清这块的规则（一件事一个 JSON 文件，放在 待办/items/ 下，字段至少有 title、status、updatedAt；派出去的会话做完自己改 status），再改 page.html，加一张卡片显示 待办/items/ 下的每件事（标题和状态，文件变了自动刷新）。工作台的 README.md 里也记上这块区域。做完用一句话告诉我。", "step 1: add the 待办 area");
  await settle(25_000, "step 1");
  const areaReadme = path.join(deskDir, "待办", "README.md");
  check("建了 待办/README.md", existsSync(areaReadme), existsSync(areaReadme) ? readFileSync(areaReadme, "utf8").slice(0, 120) : "");
  const page = readFileSync(path.join(deskDir, "page.html"), "utf8");
  check("page.html 里加了待办的卡片，用 amo.list / amo.read 读 待办/items", /待办/.test(page) && /amo\.(list|read)\([^)]*待办/.test(page));
  check("工作台的 README.md 记上了这块区域", /待办/.test(readFileSync(path.join(deskDir, "README.md"), "utf8")));
  await sleep(6000);
  const history = git("log", "--format=%s", "--name-only");
  check("这些改动进了工作台的 git 历史", /待办\/README\.md|待办/.test(history), history.split("\n").slice(0, 6).join(" | "));

  // 2. Work handed to another project, without asking.
  await say(
    lead,
    "给 game 项目派个活，不用问我：新建一个任务「统计关卡数量」，让那边的会话数一下 game 的 levels/ 下有几个 .json 文件（别的文件不算），把结果记成工作台「待办」区域里的一件事（照 待办/README.md 的规则，status 写 done，再加一个字段 count 写数量）。它做完会报回给你，你收到后用一句话告诉我数量。",
    "step 2: hand work to game",
  );
  const workerTask = await waitFor("统计关卡数量 task", async () => (await state()).tasks.find((t) => /统计关卡数量/.test(t.title) && t.workspaceId === game.id), 300_000);
  check("主控在 game 里建了任务", !!workerTask);
  const leadTools = async () => (await items(lead)).filter((i) => i.type === "tool");
  check("用的是 desk_task_create 或 desk_session_start", (await leadTools()).some((t) => /desk_(task_create|session_start)/.test(t.name) && t.status !== "failed"));
  await waitFor("worker session", async () => workerTask && (await state()).sessions.find((s) => s.taskId === workerTask.id && s.kind === "main"), 120_000);
  await settle(30_000, "step 2");
  // Read after the round: startPeer makes the session first and records startedBy right after (the 12-02 DeepSeek run
  // read it in between and failed these three while the session had been started by the 主控 all right).
  const worker = workerTask ? (await state()).sessions.find((s) => s.taskId === workerTask.id && s.kind === "main") : null;
  check("那边的会话是主控开的（startedBy）", worker?.startedBy === lead, `startedBy=${worker?.startedBy}`);
  const workerFirst = worker ? (await items(worker.id)).find((i) => i.type === "user")?.text ?? "" : "";
  check("派活的第一句话写了工作台区域的绝对路径", workerFirst.includes(deskDir) || workerFirst.includes(deskDir.replaceAll("\\", "/")), workerFirst.slice(0, 200));
  check("第一句话标着由工作台主控开启", workerFirst.includes("由工作台主控"));
  const itemsDir = path.join(deskDir, "待办", "items");
  const records = existsSync(itemsDir) ? readdirSync(itemsDir).filter((f) => f.endsWith(".json")).map((f) => { try { return JSON.parse(readFileSync(path.join(itemsDir, f), "utf8")); } catch { return null; } }) : [];
  const rec = records.find((r) => r && Number(r.count) === 3);
  check("派出去的会话把结果写进了工作台（count 3, status done）", !!rec && rec.status === "done", JSON.stringify(records).slice(0, 300));
  const leadAfter = await lastAgent(lead);
  check("主控收到报告后说出了数量 3", /3/.test(leadAfter), leadAfter.slice(0, 160));
  const asked = (await state()).sessions.filter((s) => s.status === "awaiting-approval");
  check("一路没有停下来等人批", asked.length === 0, asked.map((s) => s.title).join(","));

  // 3. A word from the page: archive it.
  if (workerTask) {
    countTurn(`desk scenario ${runName}: a word from the page`, budgetOf);
    counted.set(lead, (counted.get(lead) ?? 0) + 1);
    await host.api("POST", "/api/desk/say", { text: `「统计关卡数量」做完了，把这个任务归档（任务 id ${workerTask.id}）。归档后说一句「已归档」。` });
    log("页面 → 主控: archive it");
    await settle(20_000, "step 3");
    const t = (await state()).tasks.find((x) => x.id === workerTask.id);
    check("主控用 desk_task_archive 归档了那个任务", !!t?.archivedAt && (await leadTools()).some((x) => /desk_task_archive/.test(x.name) && x.status !== "failed"));
    check("页面的话进了主控的对话，标着来自工作台页面", (await items(lead)).some((i) => i.type === "user" && i.text.startsWith("【来自工作台页面】")));
  }

  // 4. Occupancy from _amo/.
  await say(lead, "只看 _amo/tasks.json 回答：tools 项目现在有几个没归档的任务？叫什么？一句话。", "step 4: read _amo");
  await settle(15_000, "step 4");
  const occ = await lastAgent(lead);
  check("主控从 _amo/ 读出 tools 有 1 个任务「整理导表脚本」", /整理导表脚本/.test(occ) && /1|一/.test(occ), occ.slice(0, 160));

  // Overall.
  const all = {};
  for (const s of (await state()).sessions) all[`${s.title || s.id} (${s.id})`] = await items(s.id);
  const toolItems = Object.values(all).flat().filter((i) => i.type === "tool");
  const failedDesk = toolItems.filter((t) => /desk_|amo/.test(t.name) && t.status === "failed");
  check("desk 和 amo 工具调用没有失败的", failedDesk.length === 0, failedDesk.map((t) => `${t.name}: ${String(t.detail ?? t.output ?? "").slice(0, 160)}`).join(" | "));
  const errors = Object.entries(all).flatMap(([n, list]) => list.filter((i) => i.type === "error" || (i.type === "turn" && i.state === "failed")).map((i) => `${n}: ${i.message ?? i.error ?? i.state}`));
  check("没有出错的轮", errors.length === 0, errors.join(" | "));
  stopping = "done";
  writeFileSync(path.join(outDir, "items.json"), JSON.stringify(all, null, 1));
  writeFileSync(path.join(outDir, "page.html"), readFileSync(path.join(deskDir, "page.html"), "utf8"));
} catch (err) {
  if (err?.dry) stopping = "dry run";
  else {
    stopping = `error: ${err?.message ?? err}`;
    log(`error: ${err?.stack ?? err}`);
    process.exitCode = 1;
  }
} finally {
  const turns = [...counted.values()].reduce((n, x) => n + x, 0);
  const result = { run: runName, model, note: MODELS[model].note ?? null, stopped: stopping, minutes: +((Date.now() - t0) / 60_000).toFixed(1), turnsCounted: turns, lead, deskDir, checks };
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
