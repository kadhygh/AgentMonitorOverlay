import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgyStatus, ModelProfile, ProfileChoices, Session, SessionItem, StateSnapshot, StudioSettings, SubscriptionAccounts, Task, Workspace } from "@amo-studio/protocol";
import { fakeAgyAgent, removeTempDir } from "@amo-studio/testkit";
import { EXPERIMENTAL_FEATURES_KEY } from "../../core/shared.js";
import { startHost, type RunningHost } from "../../host-process.js";
import { FakeServers } from "../codex/fake-servers.test-support.js";
import { StaticCredentialReader } from "../credentials.js";
import { AGY_PROFILE_ID } from "../profiles.js";
import { accountKey } from "./accounts.js";
import { AGY_QUOTA_KEY } from "./install.js";

// Gemini sessions on Antigravity (2026-11-24, plans/agy.md) through a whole Host, with a scripted ACP agent standing in
// for `agy acp` (testkit fake-agy-agent.ts). No Google account or model is reached.

const fetch = (url: string, init: RequestInit = {}) => globalThis.fetch(url, { ...init, headers: { connection: "close", ...(init.headers as Record<string, string> | undefined) } });

const PROFILES: ModelProfile[] = [
  { id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" },
  { id: AGY_PROFILE_ID, label: "Gemini", runtime: "agy", provider: "google", model: null },
];

let root: string;
let dataDir: string;
const running: RunningHost[] = [];

async function boot(extra: { env?: NodeJS.ProcessEnv; agyVersion?: string } = {}): Promise<RunningHost> {
  const servers = new FakeServers(PROFILES.filter((p) => p.runtime === "codex"));
  const host = await startHost({
    dataDir,
    port: 0,
    profiles: PROFILES,
    servers: Object.assign(servers, { stopAll: () => servers.close() }),
    credentials: new StaticCredentialReader({}),
    agyAgent: { ...fakeAgyAgent(), ...(extra.agyVersion ? { version: extra.agyVersion } : {}) },
    // Gemini 多账号: the default account's .gemini and the added accounts' folders are the test's own, never the person's.
    agyGeminiDir: join(root, "agy-home"),
    agyAccountsDir: join(root, "agy-accounts"),
    agyAgentsPollMs: 150,
    // What the Host's own environment might hold about Google: agy must not see it.
    agyEnv: { ...process.env, FAKE_AGY_HOME: join(root, "agy-home"), GEMINI_API_KEY: "from-host", Google_Cloud_Project: "p", ...extra.env },
  });
  running.push(host);
  return host;
}

async function call<T>(host: RunningHost, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${host.info.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${host.token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = (await res.json()) as T;
  if (res.status !== 200) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(data)}`);
  return data;
}

async function until<T>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 15_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 800)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const state = (host: RunningHost) => call<StateSnapshot>(host, "GET", "/api/state");
const items = (host: RunningHost, id: string) => call<SessionItem[]>(host, "GET", `/api/sessions/${id}/items`);
const status = async (host: RunningHost, id: string) => (await state(host)).sessions.find((s) => s.id === id)?.status;
const replies = (list: SessionItem[]) => list.filter((i) => i.type === "agent").map((i) => (i.type === "agent" ? i.markdown : ""));
const idle = (host: RunningHost, id: string) => until(() => status(host, id), (s) => s === "idle");
const lastReply = async (host: RunningHost, id: string, n: number) => replies(await until(() => items(host, id), (l) => replies(l).length >= n)).at(n - 1);

async function start(host: RunningHost, text: string, options: Record<string, unknown> = {}): Promise<Session> {
  const ws = (await state(host)).workspaces.find((w) => w.path === join(root, "ws")) ?? (await call<Workspace>(host, "POST", "/api/workspaces", { path: join(root, "ws") }));
  const { session } = await call<{ task: Task; session: Session }>(host, "POST", "/api/tasks", { title: "Gemini 任务", workspaceId: ws.id, firstSession: { profileId: AGY_PROFILE_ID, text, options } });
  return session;
}

async function send(host: RunningHost, id: string, text: string): Promise<void> {
  await call(host, "POST", `/api/sessions/${id}/messages`, { text });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-agy-"));
  dataDir = join(root, "data");
  mkdirSync(join(root, "ws"));
});

afterEach(async () => {
  for (const h of running.splice(0)) await h.shutdown();
  removeTempDir(root);
});

describe("agy runtime", () => {
  it("always offers Gemini (R5-18: no longer a 测试功能); an \"agy\" left in the saved 测试功能 is dropped quietly", async () => {
    const host = await boot();
    expect((await state(host)).profiles.map((p) => p.id)).toContain(AGY_PROFILE_ID);
    // Saved by a Studio from before R5-18, with 白板 on too.
    host.service.store.setKv(EXPERIMENTAL_FEATURES_KEY, JSON.stringify(["agy", "whiteboard"]));
    expect((await call<StudioSettings>(host, "GET", "/api/settings")).experimentalFeatures).toEqual(["whiteboard"]);
    await call(host, "PUT", "/api/settings", { experimentalFeatures: [] });
    expect((await state(host)).profiles.map((p) => p.id)).toContain(AGY_PROFILE_ID);
  });

  it("runs a turn, keeps Google's variables from agy and turns its updater off", async () => {
    const host = await boot();
    const s = await start(host, "你好");
    await idle(host, s.id);
    const list = await items(host, s.id);
    expect(replies(list)).toEqual(["MOCK-AGY: 你好"]);
    expect(list.map((i) => i.type)).toEqual(["user", "turn", "reasoning", "agent"]);
    expect((await state(host)).sessions.find((x) => x.id === s.id)?.runtimeRef).toMatch(/^[0-9a-f-]{36}$/);
    await send(host, s.id, "[[env]]");
    expect(await lastReply(host, s.id, 2)).toBe("mode=accept-edits skip=false model=gemini-3.8-flash thought=high update=true leaked=none");
  });

  it("maps the permissions: 只读 = plan, 完全访问 = a process with --dangerously-skip-permissions", async () => {
    const host = await boot();
    const s = await start(host, "[[env]]", { permission: "plan" });
    expect(await lastReply(host, s.id, 1)).toMatch(/^mode=plan skip=false /);
    await idle(host, s.id);
    await call(host, "PATCH", `/api/sessions/${s.id}/options`, { permission: "full-access" });
    await send(host, s.id, "[[env]]");
    expect(await lastReply(host, s.id, 2)).toMatch(/^mode=default skip=true /);
    await idle(host, s.id);
    await call(host, "PATCH", `/api/sessions/${s.id}/options`, { permission: "accept-edits" });
    await send(host, s.id, "[[env]]");
    expect(await lastReply(host, s.id, 3)).toMatch(/^mode=accept-edits skip=false /);
  });

  it("asks before a command; the answer goes back to agy", async () => {
    const host = await boot();
    const s = await start(host, "[[ask: dir]]");
    const pending = await until(() => items(host, s.id), (l) => l.some((i) => i.type === "approval" && i.state === "pending"));
    expect(await status(host, s.id)).toBe("awaiting-approval");
    const approval = pending.find((i) => i.type === "approval");
    // The command itself, though `dir` reads as a listing (its row says ".").
    expect(approval).toMatchObject({ kind: "command", summary: "dir" });
    await call(host, "POST", `/api/approvals/${approval?.type === "approval" ? approval.approvalId : ""}`, { sessionId: s.id, decision: "accept" });
    expect(await lastReply(host, s.id, 1)).toBe("MOCK-AGY: ran dir");
    await idle(host, s.id);
    await send(host, s.id, "[[ask: del x]]");
    const second = await until(() => items(host, s.id), (l) => l.filter((i) => i.type === "approval").length === 2 && l.some((i) => i.type === "approval" && i.state === "pending"));
    const next = second.find((i) => i.type === "approval" && i.state === "pending");
    await call(host, "POST", `/api/approvals/${next?.type === "approval" ? next.approvalId : ""}`, { sessionId: s.id, decision: "decline" });
    expect(await lastReply(host, s.id, 2)).toBe("MOCK-AGY: not allowed");
  });

  it("审批规则 (R5-3): a script rule and a folder rule let through what the person allowed; its own brain folder is read unasked", async () => {
    const brain = join(root, "agy-home", "antigravity-cli", "brain");
    const host = await boot({ env: { FAKE_AGY_BRAIN: brain } });
    const pendingOf = (l: SessionItem[]) => l.filter((i): i is Extract<SessionItem, { type: "approval" }> => i.type === "approval" && i.state === "pending");
    const s = await start(host, "你好");
    await idle(host, s.id);
    const conversation = (await state(host)).sessions.find((x) => x.id === s.id)!.runtimeRef!;
    mkdirSync(join(brain, conversation), { recursive: true });
    writeFileSync(join(brain, conversation, "draft.md"), "draft");
    writeFileSync(join(root, "agy-home", "oauth_creds.json"), "{}");
    // Its own conversation's folder: no card, no row. Out of it by `..`: asked.
    await send(host, s.id, "[[read: {brain}/draft.md]]");
    expect(await lastReply(host, s.id, 2)).toMatch(/^MOCK-AGY: read .*draft\.md$/);
    expect((await items(host, s.id)).some((i) => i.type === "approval")).toBe(false);
    await send(host, s.id, "[[read: {brain}/../../../oauth_creds.json]]");
    let card = pendingOf(await until(() => items(host, s.id), (l) => pendingOf(l).length === 1))[0]!;
    await call(host, "POST", `/api/approvals/${card.approvalId}`, { sessionId: s.id, decision: "decline" });
    await idle(host, s.id);
    // A sub-agent reading it, even one giving this conversation's id as its own: asked (the re-review of 2026-12-09).
    await send(host, s.id, "[[sub-read: {brain}/draft.md]]");
    card = pendingOf(await until(() => items(host, s.id), (l) => pendingOf(l).length === 1))[0]!;
    await call(host, "POST", `/api/approvals/${card.approvalId}`, { sessionId: s.id, decision: "decline" });
    await idle(host, s.id);

    // A file outside the project: saved as 「读这个文件夹」 from the card, then the next one in it goes through.
    const docs = join(root, "docs");
    mkdirSync(docs);
    writeFileSync(join(docs, "a.md"), "a");
    writeFileSync(join(docs, "b.md"), "b");
    await send(host, s.id, `[[read: ${join(docs, "a.md").replace(/\\/g, "/")}]]`);
    card = pendingOf(await until(() => items(host, s.id), (l) => pendingOf(l).length === 1))[0]!;
    const offer = await call<{ parts: Array<{ choices: Array<{ kind: string; text: string }> }> }>(host, "GET", `/api/sessions/${s.id}/approvals/${card.approvalId}/proposal`);
    expect(offer.parts[0]!.choices).toEqual([{ kind: "read", text: docs.replace(/\\/g, "/") }]);
    await call(host, "POST", "/api/permissions/rules", { rules: [{ effect: "allow", ...offer.parts[0]!.choices[0], project: null }], approval: { sessionId: s.id, approvalId: card.approvalId } });
    await idle(host, s.id);
    await send(host, s.id, `[[read: ${join(docs, "b.md").replace(/\\/g, "/")}]]`);
    expect(await lastReply(host, s.id, 6)).toMatch(/^MOCK-AGY: read .*b\.md$/);

    // A script with any arguments, as the person's chapters are checked.
    const script = join(root, "ws", "scripts", "check_chapter.py").replace(/\\/g, "/");
    await call(host, "POST", "/api/permissions/rules", { rules: [{ effect: "allow", kind: "script", text: `python "${script}"`, project: null }] });
    for (const [n, arg] of ["ch1", "ch2 --fix"].entries()) {
      await send(host, s.id, `[[ask: python "${script}" ${arg}]]`);
      expect(await lastReply(host, s.id, 7 + n)).toBe(`MOCK-AGY: ran python "${script}" ${arg}`);
    }
    const ruled = (await items(host, s.id)).filter((i) => i.type === "approval" && i.state === "accepted");
    expect(ruled.map((i) => (i.type === "approval" ? i.rules?.[0]?.label : null))).toEqual([undefined, `读 ${docs.replace(/\\/g, "/")}`, `python "${script}" …`, `python "${script}" …`]);
    // Not the script: asked.
    await send(host, s.id, `[[ask: python -c "print(1)"]]`);
    await until(() => items(host, s.id), (l) => pendingOf(l).length === 1);
  }, 30_000);

  it("审批规则 (R5-3): a workflow script file by its own rule, not by python's; sub-agents by where they run (R5-9)", async () => {
    const host = await boot({ env: { FAKE_AGY_BRAIN: join(root, "agy-home", "antigravity-cli", "brain") } });
    const pendingOf = (l: SessionItem[]) => l.filter((i): i is Extract<SessionItem, { type: "approval" }> => i.type === "approval" && i.state === "pending");
    const s = await start(host, "你好");
    await idle(host, s.id);

    // run_workflow of a saved script: the card offers 「这个工作流脚本」; saved, the next run (other Args) is not asked.
    const flow = join(root, "ws", "scripts", "run_batch_workflow.py").replace(/\\/g, "/");
    mkdirSync(join(root, "ws", "scripts"), { recursive: true });
    writeFileSync(flow, "log('x')\n");
    await send(host, s.id, `[[run-workflow: ${flow}]]`);
    let card = pendingOf(await until(() => items(host, s.id), (l) => pendingOf(l).length === 1))[0]!;
    const offer = await call<{ parts: Array<{ choices: Array<{ kind: string; text: string }> }> }>(host, "GET", `/api/sessions/${s.id}/approvals/${card.approvalId}/proposal`);
    expect(offer.parts[0]!.choices).toEqual([{ kind: "workflow", text: flow }]);
    // The card names the script in full under the workflow's description.
    expect(card).toMatchObject({ summary: "fake workflow", detail: `脚本：${flow}` });
    await call(host, "POST", "/api/permissions/rules", { rules: [{ effect: "allow", ...offer.parts[0]!.choices[0], project: null }], approval: { sessionId: s.id, approvalId: card.approvalId } });
    expect(await lastReply(host, s.id, 2)).toBe("MOCK-AGY: workflow started");
    await idle(host, s.id);
    await send(host, s.id, `[[run-workflow: ${flow}]]`);
    expect(await lastReply(host, s.id, 3)).toBe("MOCK-AGY: workflow started");
    expect((await items(host, s.id)).filter((i) => i.type === "approval").map((i) => (i.type === "approval" ? i.rules?.[0]?.label : null))).toEqual([undefined, `工作流 ${flow} …`]);
    await idle(host, s.id);
    // The same file run by python: another thing, asked.
    await send(host, s.id, `[[ask: python "${flow}" ch1]]`);
    card = pendingOf(await until(() => items(host, s.id), (l) => pendingOf(l).length === 1))[0]!;
    await call(host, "POST", `/api/approvals/${card.approvalId}`, { sessionId: s.id, decision: "decline" });
    await idle(host, s.id);

    // Sub-agents (R5-9). invoke_subagent's in the session's own folder (agy's record of the parent says so): by the rules.
    await call(host, "POST", "/api/permissions/rules", { rules: [{ effect: "allow", kind: "prefix", text: "Get-ChildItem", project: null }] });
    const asked = async () => (await items(host, s.id)).filter((i) => i.type === "approval" && i.state === "pending").length;
    await send(host, s.id, "[[sub-asks@inherit: Get-ChildItem scripts]]");
    expect(await lastReply(host, s.id, 5)).toBe("MOCK-AGY: sub-agents ran ran");
    expect(await asked()).toBe(0);
    await idle(host, s.id);
    // In a clone of its own: asked, and nothing but a script's full path could be saved from the card.
    await send(host, s.id, "[[sub-asks@branch: Get-ChildItem scripts]]");
    let both = pendingOf(await until(() => items(host, s.id), (l) => pendingOf(l).length === 2));
    const sub = await call<{ parts: unknown[]; why?: string }>(host, "GET", `/api/sessions/${s.id}/approvals/${both[0]!.approvalId}/proposal`);
    expect(sub).toMatchObject({ parts: [], why: expect.stringContaining("看不出来") });
    for (const c of both) await call(host, "POST", `/api/approvals/${c.approvalId}`, { sessionId: s.id, decision: "accept" });
    expect(await lastReply(host, s.id, 6)).toBe("MOCK-AGY: sub-agents ran ran");
    await idle(host, s.id);
    // Where it runs not known (a workflow's agent): a script rule with full paths goes through; rg's prefix rule does not.
    const check = join(root, "ws", "scripts", "check_chapter.py").replace(/\\/g, "/");
    const chapter = join(root, "ws", "001.md").replace(/\\/g, "/");
    writeFileSync(check, "x");
    writeFileSync(chapter, "x");
    await call(host, "POST", "/api/permissions/rules", { rules: [{ effect: "allow", kind: "script", text: `python "${check}"`, project: null }, { effect: "allow", kind: "prefix", text: "rg", project: null }] });
    await send(host, s.id, `[[sub-asks: python "${check}" "${chapter}"]]`);
    expect(await lastReply(host, s.id, 7)).toBe("MOCK-AGY: sub-agents ran ran");
    expect(await asked()).toBe(0);
    await idle(host, s.id);
    await send(host, s.id, "[[sub-asks: rg TODO]]");
    both = pendingOf(await until(() => items(host, s.id), (l) => pendingOf(l).length === 2));
    for (const c of both) await call(host, "POST", `/api/approvals/${c.approvalId}`, { sessionId: s.id, decision: "accept" });
    expect(await lastReply(host, s.id, 8)).toBe("MOCK-AGY: sub-agents ran ran");
    const log = host.service.store.listPermissionLog();
    expect(log.filter((e) => e.text.includes("check_chapter")).map((e) => e.by)).toEqual(["rule", "rule"]);
    expect(log.filter((e) => e.text.startsWith("rg")).map((e) => e.by)).toEqual(["person", "person"]);
    await idle(host, s.id);
    // 完全访问: let through at once, agy's record not looked for (it would wait a second for one that is not there).
    // (A first turn starts its agy process; the second is timed.)
    await call(host, "PATCH", `/api/sessions/${s.id}/options`, { permission: "full-access" });
    await send(host, s.id, "[[env]]");
    expect(await lastReply(host, s.id, 9)).toMatch(/ skip=true /);
    await idle(host, s.id);
    const t0 = Date.now();
    await send(host, s.id, "[[sub-asks: rg TODO]]");
    expect(await lastReply(host, s.id, 10)).toBe("MOCK-AGY: sub-agents ran ran");
    expect(Date.now() - t0).toBeLessThan(1000);
  }, 30_000);

  it("lets AMO's own tools through, but asks for the writes the person approves first", async () => {
    const host = await boot();
    const s = await start(host, "[[mcp: task_get]]");
    expect(await lastReply(host, s.id, 1)).toBe("MOCK-AGY: task_get allowed");
    expect((await items(host, s.id)).some((i) => i.type === "approval")).toBe(false);
    await idle(host, s.id);
    await send(host, s.id, "[[mcp: project_add]]");
    await until(() => items(host, s.id), (l) => l.some((i) => i.type === "approval" && i.state === "pending"));
  });

  it("asks for a command whatever it names: amo/ in it is no AMO tool (R5-7)", async () => {
    const host = await boot();
    const s = await start(host, "你好");
    await idle(host, s.id);
    for (const [n, cmd] of ["python amo/x.py", 'del "amo/data"', "amo/task_get", "mcp_amo_task_get"].entries()) {
      await send(host, s.id, `[[ask: ${cmd}]]`);
      const asked = await until(() => items(host, s.id), (l) => l.filter((i) => i.type === "approval").length === n + 1);
      const card = asked.filter((i) => i.type === "approval").at(-1);
      expect(card).toMatchObject({ summary: cmd, state: "pending" });
      await call(host, "POST", `/api/approvals/${card?.type === "approval" ? card.approvalId : ""}`, { sessionId: s.id, decision: "decline" });
      await idle(host, s.id);
    }
  });

  it("gives agy the AMO MCP over HTTP", async () => {
    const host = await boot();
    const s = await start(host, "[[mcp-list]]");
    expect(await lastReply(host, s.id, 1)).toBe("mcp=amo:http");
  });

  it("offers Gemini with its thinking levels; other models only once turned on in 设置", async () => {
    const host = await boot();
    const s = await start(host, "你好");
    await idle(host, s.id);
    const choices = await call<ProfileChoices>(host, "GET", `/api/profiles/${AGY_PROFILE_ID}/choices`);
    expect(choices.models.map((m) => m.id)).toEqual(["gemini-3.8-flash"]);
    expect(choices.models[0]).toMatchObject({ efforts: ["low", "medium", "high"], isDefault: true });
    expect(choices.permissions.map((p) => p.id)).toEqual(["accept-edits", "plan", "full-access"]);
    const st = await call<AgyStatus>(host, "PUT", "/api/agy", { extraModels: ["claude-sonnet-4-6"] });
    expect(st.offered.map((m) => m.id)).toEqual(["gemini-3.8-flash", "claude-sonnet-4-6", "gpt-oss-120b-medium"]);
    const more = await call<ProfileChoices>(host, "GET", `/api/profiles/${AGY_PROFILE_ID}/choices`);
    expect(more.models.map((m) => m.id)).toEqual(["gemini-3.8-flash", "claude-sonnet-4-6"]);
    expect(more.models[1]!.efforts).toEqual([]);
    // A model and a level picked for the session reach agy.
    await call(host, "PATCH", `/api/sessions/${s.id}/options`, { model: "gemini-3.8-flash", effort: "low" });
    await send(host, s.id, "[[env]]");
    expect(await lastReply(host, s.id, 2)).toMatch(/ model=gemini-3.8-flash thought=low /);
    await idle(host, s.id);
    await call(host, "PATCH", `/api/sessions/${s.id}/options`, { model: "claude-sonnet-4-6" });
    await send(host, s.id, "[[env]]");
    expect(await lastReply(host, s.id, 3)).toMatch(/ model=claude-sonnet-4-6 /);
  });

  it("cancels a running turn with 停止", async () => {
    const host = await boot();
    const s = await start(host, "[[slow]]");
    await until(() => items(host, s.id), (l) => l.some((i) => i.type === "tool"));
    await call(host, "POST", `/api/sessions/${s.id}/interrupt`);
    await until(() => status(host, s.id), (x) => x !== "running");
    const turn = (await items(host, s.id)).find((i) => i.type === "turn");
    expect(turn?.type === "turn" ? turn.state : null).toBe("interrupted");
  });

  it("撤回 a waiting message (R3-5, 2026-12-03): it leaves Studio's queue; the one kept goes after 停止", async () => {
    const host = await boot();
    const s = await start(host, "[[slow]]");
    await until(() => items(host, s.id), (l) => l.some((i) => i.type === "tool"));
    await send(host, s.id, "打错了");
    await send(host, s.id, "留下我");
    const typo = (await items(host, s.id)).find((i) => i.type === "user" && i.text === "打错了")!;
    await call(host, "POST", `/api/sessions/${s.id}/items/${typo.id}/withdraw`);
    await call(host, "POST", `/api/sessions/${s.id}/interrupt`);
    await until(() => items(host, s.id), (l) => replies(l).includes("MOCK-AGY: 留下我"));
    await idle(host, s.id);
    const list = await items(host, s.id);
    expect(replies(list).some((r) => r.includes("打错了"))).toBe(false);
    expect(list.find((i) => i.id === typo.id)).toMatchObject({ delivery: "withdrawn" });
  });

  it("goes on in a new agy process after the Host restarts (session/resume)", async () => {
    let host = await boot();
    const s = await start(host, "第一句");
    await idle(host, s.id);
    await host.shutdown();
    running.splice(running.indexOf(host), 1);
    host = await boot();
    await send(host, s.id, "第二句");
    expect(await lastReply(host, s.id, 2)).toBe("MOCK-AGY: 第二句");
  });

  // agy's run_workflow (1.5.20, this machine, 2026-12-01): its agents run in agy's own hidden conversations, nothing of
  // them comes over ACP; the call is 「完成」 as soon as they started (方案 A: said as such, plans/agy.md).
  describe("background workflows", () => {
    const tools = (list: SessionItem[]) => list.flatMap((i) => (i.type === "tool" ? [i] : []));

    it("shows run_workflow as 「后台工作流：<description>」 that only started, its script folded in the input", async () => {
      const host = await boot();
      const s = await start(host, "[[workflow]]");
      await idle(host, s.id);
      const list = await items(host, s.id);
      const [tool] = tools(list);
      expect(tool).toMatchObject({ name: "后台工作流", summary: "probe", status: "completed", kind: "other", progress: expect.stringContaining("「完成」只表示启动了") });
      expect(tool?.input).toContain("parallel([\\\"alpha\\\", \\\"beta\\\"]");
      expect(replies(list)).toEqual(["Started the `probe` workflow in the background; waiting for it to finish."]);
    });

    it("does not call a tool cut off at the turn's end 拒绝", async () => {
      const host = await boot();
      const s = await start(host, "[[workflow-cut]]");
      await idle(host, s.id);
      const [tool] = tools(await items(host, s.id));
      expect(tool).toMatchObject({ name: "后台工作流", status: "failed", progress: expect.stringContaining("这一轮结束时它还没有结果") });
    });

    // Gemini 子 agent (2026-12-01, the user #781: 和现有的子 agent 工作流一样): its agents read from agy's own files, shown
    // as Claude's subagents — a child session each (running while agy runs it), a subagent row in the parent with its tokens.
    it("lists the workflow's agents as subagents: running ones from their conversations, then their steps, result and tokens", async () => {
      const host = await boot({ env: { FAKE_AGY_AGENTS_MS: "2500" } });
      const s = await start(host, "[[workflow-agents]]");
      const subs = () => call<{ sessions: Session[] }>(host, "GET", "/api/state").then((st) => st.sessions.filter((x) => x.parentId === s.id));
      // Before the workflow's log names them: found by their conversations, titled by their prompt, running.
      const early = await until(subs, (x) => x.length === 2);
      expect(early.every((x) => x.kind === "sub" && x.runtime === "agy" && x.status === "running")).toBe(true);
      expect(early.map((x) => x.title).sort()).toEqual([expect.stringMatching(/^Read the file alpha\.txt in the working directory.*…$/), expect.stringMatching(/^Read the file beta\.txt in the working directory.*…$/)]);
      await idle(host, s.id);
      const done = await until(subs, (x) => x.every((y) => y.status === "completed"));
      expect(done.map((x) => x.title).sort()).toEqual(["Echo alpha", "Echo beta"]);

      const list = await items(host, s.id);
      const rows = list.flatMap((i) => (i.type === "subagent" ? [i] : []));
      expect(rows.map((r) => r.summary).sort()).toEqual(["Echo alpha", "Echo beta"]);
      // 15061 + (3172 + 12124 cache reads) in, 143 + 53 out (agy's input_tokens leave the cache reads out).
      for (const r of rows) expect(r.usage).toMatchObject({ input: 30357, cachedInput: 12124, output: 196 });
      // The rows sit in the turn that started the workflow, after its 后台工作流 row.
      const turnId = list.find((i) => i.type === "turn")?.raw?.turnId;
      expect(rows.every((r) => r.raw?.turnId === turnId)).toBe(true);
      expect(replies(list).at(-1)).toBe("`['Alpha', 'Beta']`");

      const alpha = done.find((x) => x.title === "Echo alpha")!;
      expect(alpha.options?.model).toBe("gemini-3.5-flash-lite");
      const steps = await items(host, alpha.id);
      expect(steps.map((i) => i.type)).toEqual(["user", "reasoning", "tool", "turn", "reasoning", "agent"]);
      expect(steps[0]).toMatchObject({ type: "user", text: "Read the file alpha.txt in the working directory, then call finish with its first word.\n\nWhen you are done, call the finish tool with your result." });
      expect(tools(steps)[0]).toMatchObject({ name: "read_file", kind: "read", status: "completed", detail: expect.stringContaining("1: Alpha is the first word here.") });
      expect(replies(steps)).toEqual(["Alpha"]);
      expect(steps.find((i) => i.type === "turn")).toMatchObject({ state: "completed", usage: { input: 30357, output: 196 } });
      // It takes no message of its own.
      await expect(send(host, alpha.id, "你好")).rejects.toThrow(/不能单独接收消息/);
    }, 30_000);

    it("leaves the 后台工作流 row as it was when agy's files are not there", async () => {
      const host = await boot();
      const s = await start(host, "[[workflow]]");
      await idle(host, s.id);
      const st = await call<{ sessions: Session[] }>(host, "GET", "/api/state");
      expect(st.sessions.filter((x) => x.parentId === s.id)).toEqual([]);
      expect((await items(host, s.id)).some((i) => i.type === "subagent")).toBe(false);
    });
  });

  it("refuses to fork", async () => {
    const host = await boot();
    const s = await start(host, "你好");
    await idle(host, s.id);
    await expect(call(host, "POST", `/api/sessions/${s.id}/fork`, {})).rejects.toThrow(/Gemini 会话不能分支/);
  });

  it("「检查」 says when agy needs a sign-in, and 「登录」 signs it in", async () => {
    const host = await boot({ env: { FAKE_AGY_NEEDS_LOGIN: "1" } });
    const before = await call<AgyStatus>(host, "POST", "/api/agy/check");
    expect(before.check).toMatchObject({ ok: false, needsLogin: true });
    expect(before.accounts[0]?.signIn.state).toBe("signed-out");
    const st = await call<AgyStatus>(host, "POST", "/api/agy/login");
    expect(st.accounts[0]?.login?.state).toBe("running");
    const after = await until(() => call<AgyStatus>(host, "GET", "/api/agy"), (x) => x.accounts[0]?.login === null && !!x.check?.ok);
    expect(after.accounts[0]).toMatchObject({ signIn: { state: "signed-in" }, email: "fake@example.com" });
    expect(after.check?.message).toMatch(/^可用 · ACP 1 · /);
    expect(after.offered.length).toBe(3);
  });

  // 2026-11-25, 协作「gemini优化」事项 6: each shown only when agy gives it (real agy still to be checked, 事项 5).
  describe("usage, speed, quota and plan", () => {
    const turns = (list: SessionItem[]) => list.flatMap((i) => (i.type === "turn" ? [i] : []));
    const notices = (list: SessionItem[]) => list.flatMap((i) => (i.type === "notice" ? [i.message] : []));
    const agyUsage = async (host: RunningHost) => (await call<Array<{ profileId: string; windows: Array<{ label: string; usedPercent: number | null; resetsAt: string | null }> }>>(host, "GET", "/api/usage")).find((u) => u.profileId === AGY_PROFILE_ID);
    const settled = (host: RunningHost, id: string) => until(() => status(host, id), (x) => x === "idle" || x === "error");

    it("writes the turn's tokens from the prompt's answer, and no speed (agy sends its text in a few big pieces)", async () => {
      const host = await boot();
      const s = await start(host, "[[usage]] [[chunks]]");
      await idle(host, s.id);
      const [turn] = turns(await items(host, s.id));
      expect(turn?.usage).toMatchObject({ input: 12000, cachedInput: 8000, output: 500, reasoning: 200, context: 1000, contextWindow: 1048576 });
      // 2026-12-01: the estimate from the streamed pieces is gone (a real agy sent 577 tokens as one piece).
      expect(turn?.decode).toBeUndefined();
    });

    // 2026-12-03 (the user: token速度计算针对agy更新一下): from agy's own record of the turn's model calls (speed.ts).
    it("writes the turn's speed from agy's record of its model calls: their output over their time, only this turn's", async () => {
      const host = await boot();
      const s = await start(host, "[[calls]]");
      await idle(host, s.id);
      const decoded = async () => turns(await items(host, s.id)).map((t) => t.decode ?? null);
      expect(await until(decoded, (d) => d.every(Boolean))).toEqual([{ ms: 10000, tokens: 1200, basis: "agy" }]);
      // The next turn counts its own calls only (the file holds both turns' now).
      await call(host, "POST", `/api/sessions/${s.id}/messages`, { text: "[[calls]] again" });
      await until(decoded, (d) => d.length === 2 && d.every(Boolean));
      expect(await decoded()).toEqual([{ ms: 10000, tokens: 1200, basis: "agy" }, { ms: 10000, tokens: 1200, basis: "agy" }]);
    });

    it("reads a real agy 1.5.20 answer's tokens: cache reads apart from the input, the thinking inside the output", async () => {
      const host = await boot();
      const s = await start(host, "[[usage-agy]]");
      await idle(host, s.id);
      const [turn] = turns(await items(host, s.id));
      expect(turn?.usage).toMatchObject({ input: 29728, cachedInput: 15222, output: 577, reasoning: 459 });
    });

    it("leaves input and output at 0 and gives no speed when agy gives no tokens", async () => {
      const host = await boot();
      const s = await start(host, "[[chunks]]");
      await idle(host, s.id);
      const [turn] = turns(await items(host, s.id));
      expect(turn?.usage).toMatchObject({ input: 0, output: 0, context: 1000 });
      expect(turn?.decode).toBeUndefined();
    });

    // ybf's agy, 11-25: "…on this model. Your quota will reset after 4h24m40s." (testkit QUOTA).
    const RESET_MS = (4 * 3600 + 24 * 60 + 40) * 1000;
    // These are what 左下角 has when agy's /usage gives nothing (2026-11-26): only what a turn ran into.
    const noUsage = { env: { FAKE_AGY_USAGE_FAIL: "1" } };

    it("says a used-up quota (a refusal) as such, marks 左下角's 额度 for that model until a turn goes through", async () => {
      const host = await boot(noUsage);
      expect(await agyUsage(host)).toBeUndefined();
      const s = await start(host, "[[quota]]");
      await settled(host, s.id);
      const said = notices(await items(host, s.id));
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(/^Gemini 额度用完了，约 (\d\d-\d\d )?\d\d:\d\d 重置$/);
      expect(said.join()).not.toContain("模型拒绝");
      const u = await agyUsage(host);
      expect(u?.windows).toEqual([{ label: "Gemini 3.8 Flash 额度", usedPercent: 100, resetsAt: expect.any(String) }]);
      expect(Math.abs(Date.parse(u!.windows[0]!.resetsAt!) - (Date.now() + RESET_MS))).toBeLessThan(60_000);
      await send(host, s.id, "你好");
      await until(() => items(host, s.id), (l) => turns(l).length === 2 && turns(l)[1]!.state === "completed");
      expect(await agyUsage(host)).toBeUndefined();
    });

    it("marks 左下角 only while the model that ran out is in use", async () => {
      const host = await boot(noUsage);
      await call(host, "PUT", "/api/agy", { extraModels: ["claude-sonnet-4-6"] });
      const s = await start(host, "你好");
      await idle(host, s.id);
      await call(host, "PATCH", `/api/sessions/${s.id}/options`, { model: "claude-sonnet-4-6" });
      await send(host, s.id, "[[quota]]");
      await until(() => items(host, s.id), (l) => turns(l).length === 2 && turns(l)[1]!.state !== "running");
      expect(notices(await items(host, s.id)).at(-1)).toMatch(/^Gemini 额度用完了/);
      expect((await agyUsage(host))?.windows[0]?.label).toBe("Claude Sonnet 4.6 (Thinking) 额度");
      // The session goes back to Gemini: nothing in use ran out.
      await call(host, "PATCH", `/api/sessions/${s.id}/options`, { model: "gemini-3.8-flash" });
      expect(await agyUsage(host)).toBeUndefined();
    });

    it("does not take a tool's quota error for the session's (the turn goes on)", async () => {
      const host = await boot(noUsage);
      const s = await start(host, "[[tool-quota]]");
      await idle(host, s.id);
      const list = await items(host, s.id);
      expect(turns(list)[0]?.state).toBe("completed");
      expect(notices(list)).toEqual([]);
      expect(list.find((i) => i.type === "tool")).toMatchObject({ status: "failed", detail: expect.stringContaining("RESOURCE_EXHAUSTED") });
      expect(await agyUsage(host)).toBeUndefined();
    });

    it("says a used-up quota (a failed prompt) with the reset time from its delay", async () => {
      const host = await boot(noUsage);
      const s = await start(host, "[[quota-error]]");
      await settled(host, s.id);
      const list = await items(host, s.id);
      const errors = list.flatMap((i) => (i.type === "error" ? [i.message] : []));
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/^Gemini 额度用完了，约 (\d\d-\d\d )?\d\d:\d\d 重置$/);
      expect(turns(list)[0]).toMatchObject({ state: "failed", error: errors[0] });
      const u = await agyUsage(host);
      expect(Math.abs(Date.parse(u!.windows[0]!.resetsAt!) - (Date.now() + RESET_MS))).toBeLessThan(60_000);
    });

    // agy 1.5.20 (this machine, 2026-12-01): its own ⚠ line as one more reply chunk, then end_turn (testkit QUOTA_LINE).
    const LINE_RESET_MS = (3 * 3600 + 46 * 60 + 35) * 1000;
    const wakeOf = async (host: RunningHost, id: string) => (await state(host)).sessions.find((x) => x.id === id)?.wake;

    it("takes agy's ⚠ quota line for a used-up quota: said once, not in the reply, and the session waits for the reset", async () => {
      let host = await boot(noUsage);
      const s = await start(host, "[[quota-line]]");
      await idle(host, s.id);
      const list = await items(host, s.id);
      expect(replies(list)).toEqual(["MOCK-AGY: 开始"]);
      const said = notices(list);
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(/^Gemini 额度用完了，约 (\d\d-\d\d )?\d\d:\d\d 重置（agy：Individual quota reached\. .*Resets in 3h46m35s\.）$/);
      const u = await agyUsage(host);
      expect(Math.abs(Date.parse(u!.windows[0]!.resetsAt!) - (Date.now() + LINE_RESET_MS))).toBeLessThan(60_000);
      // The same state as a Claude session at its limit: WakeBar, 「等额度」, 「恢复后自动继续」 on by default.
      const limit = (await wakeOf(host, s.id))?.limit;
      expect(limit).toMatchObject({ message: expect.stringMatching(/^Individual quota reached\. .*Resets in 3h46m35s\.$/), autoContinue: true });
      expect(Math.abs(Date.parse(limit!.resetsAt!) - (Date.now() + LINE_RESET_MS))).toBeLessThan(60_000);
      await call(host, "POST", `/api/sessions/${s.id}/wake`, { autoContinue: false });
      expect((await wakeOf(host, s.id))?.limit?.autoContinue).toBe(false);
      // A Host restart keeps the wait.
      await host.shutdown();
      running.splice(running.indexOf(host), 1);
      host = await boot(noUsage);
      expect((await wakeOf(host, s.id))?.limit).toMatchObject({ resetsAt: limit!.resetsAt, autoContinue: false });
      // The person goes on first: the wait is over, and the turn that went through clears 左下角's mark.
      await send(host, s.id, "你好");
      expect(await lastReply(host, s.id, 2)).toBe("MOCK-AGY: 你好");
      await idle(host, s.id);
      expect(await wakeOf(host, s.id)).toBeUndefined();
      expect(await agyUsage(host)).toBeUndefined();
    });

    it("waits for the reset after a refusal about the quota too, until the next turn", async () => {
      const host = await boot(noUsage);
      const s = await start(host, "[[quota]]");
      await settled(host, s.id);
      expect((await wakeOf(host, s.id))?.limit?.autoContinue).toBe(true);
      await send(host, s.id, "[[chunks]]");
      await until(() => items(host, s.id), (l) => turns(l).length === 2 && turns(l)[1]!.state === "completed");
      expect(await wakeOf(host, s.id)).toBeUndefined();
    });

    it("keeps 「模型拒绝了这个请求」 for a refusal that is not about the quota", async () => {
      const host = await boot(noUsage);
      const s = await start(host, "[[refuse]]");
      await settled(host, s.id);
      expect(notices(await items(host, s.id))).toEqual(["模型拒绝了这个请求"]);
      expect(await agyUsage(host)).toBeUndefined();
    });

    // 2026-11-26 (the user: 「gemini的额度追踪接上来吗」): agy's own `agy -p /usage`, its lines as a real agy 1.5.16 printed them.
    // 2026-12-03 (the user: usage 更一下): `agy usage --json` from agy 1.5.22 on (the stand-in plays the newest unless told).
    const usageRunLines = () => {
      try {
        return readFileSync(join(root, "agy-home", "fake-agy-usage-runs"), "utf8").split("\n").filter(Boolean);
      } catch {
        return [];
      }
    };
    const usageRuns = () => usageRunLines().length;
    const refreshed = async (host: RunningHost) => (await call<Array<{ profileId: string; note?: string | null; windows: Array<{ label: string; usedPercent: number | null; resetsAt: string | null }>; updatedAt: string | null }>>(host, "GET", "/api/usage?refresh=1")).find((u) => u.profileId === AGY_PROFILE_ID);
    const ahead = (h: number) => expect.toSatisfy((v: unknown) => typeof v === "string" && Math.abs(Date.parse(v) - Date.now() - h * 3_600_000) < 10 * 60_000);

    it("shows agy's quota in 左下角: Gemini's windows, Claude/GPT's once turned on; asks agy again no sooner than a minute", async () => {
      const host = await boot();
      const u = await refreshed(host);
      expect(u?.windows).toEqual([
        { label: "5 小时", usedPercent: 9, resetsAt: ahead(3) },
        { label: "每周", usedPercent: 2, resetsAt: ahead(6 * 24 + 1) },
      ]);
      expect(u?.updatedAt).toEqual(expect.any(String));
      expect(usageRunLines()).toEqual(["run usage"]);
      // 刷新 again at once, and a plain read: the reading of a moment ago.
      await refreshed(host);
      await agyUsage(host);
      expect(usageRuns()).toBe(1);
      // Claude/GPT through agy: once one of them is turned on in 设置; not started yet, so no reset time.
      await call(host, "PUT", "/api/agy", { extraModels: ["claude-sonnet-4-6"] });
      expect((await agyUsage(host))?.windows.slice(2)).toEqual([
        { label: "Claude/GPT 5 小时", usedPercent: 0, resetsAt: null },
        { label: "Claude/GPT 每周", usedPercent: 0, resetsAt: null },
      ]);
      expect(usageRuns()).toBe(1);
    });

    it("asks an agy older than 1.5.22 with its /usage in print mode (it has no `agy usage`)", async () => {
      const host = await boot({ agyVersion: "1.5.20" });
      expect((await refreshed(host))?.windows.map((w) => [w.label, w.usedPercent])).toEqual([["5 小时", 9], ["每周", 2]]);
      expect(usageRunLines()).toEqual(["run -p"]);
    });

    it("shows nothing when agy's /usage fails, and does not run it again at once", async () => {
      const host = await boot(noUsage);
      expect(await refreshed(host)).toBeUndefined();
      expect(await agyUsage(host)).toBeUndefined();
      expect(usageRuns()).toBe(1);
    });

    it("a used-up quota a turn ran into after the last /usage wins until agy is asked again", async () => {
      const host = await boot();
      expect((await refreshed(host))?.windows[0]?.label).toBe("5 小时");
      const s = await start(host, "[[quota]]");
      await settled(host, s.id);
      expect((await agyUsage(host))?.windows).toEqual([{ label: "Gemini 3.8 Flash 额度", usedPercent: 100, resetsAt: expect.any(String) }]);
    });

    it("shows the plan agy names at session/new, and none when it names none", async () => {
      const host = await boot({ env: { FAKE_AGY_TIER: "Google AI Pro" } });
      expect((await call<AgyStatus>(host, "GET", "/api/agy")).tier).toBeNull();
      const s = await start(host, "你好");
      await idle(host, s.id);
      expect((await call<AgyStatus>(host, "GET", "/api/agy")).tier).toBe("Google AI Pro");
      await host.shutdown();
      running.splice(running.indexOf(host), 1);
      // agy stops naming one (initialize's `tier: true` is a capability, not a plan): 「检查」 drops it.
      const plain = await boot();
      expect((await call<AgyStatus>(plain, "GET", "/api/agy")).tier).toBe("Google AI Pro");
      expect((await call<AgyStatus>(plain, "POST", "/api/agy/check")).tier).toBeNull();
    });
  });
  // 2026-12-01 (the user): only 「登录 / 重新登录」 opens a browser; a sign-in problem is said, never signed in again by
  // itself; several Google accounts, each its own folder (--gemini-dir, the sign-in in a file).
  describe("sign-in and accounts", () => {
    const home = () => join(root, "agy-home");
    const has = (dir: string, name: string) => existsSync(join(dir, name));
    const agyAll = async (host: RunningHost) => (await call<Array<{ profileId: string; note: string | null; windows: unknown[]; account?: { id: string; current: boolean } }>>(host, "GET", "/api/usage?refresh=1")).filter((u) => u.profileId === AGY_PROFILE_ID);
    const errors = (list: SessionItem[]) => list.flatMap((i) => (i.type === "error" ? [i.message] : []));

    it("reads no quota of a signed-out account and opens no browser", async () => {
      const host = await boot({ env: { FAKE_AGY_NEEDS_LOGIN: "1" } });
      const [u] = await agyAll(host);
      expect(u?.note).toMatch(/^没有登录/);
      expect((await call<AgyStatus>(host, "GET", "/api/agy")).accounts[0]?.signIn.state).toBe("signed-out");
      // The passive check found it signed out: agy's /usage (which would open the sign-in page) never ran.
      expect(has(home(), "fake-agy-usage-runs")).toBe(false);
      expect(has(home(), "fake-agy-browser-opened")).toBe(false);
      await agyAll(host);
      expect(has(home(), "fake-agy-usage-runs")).toBe(false);
      expect(has(home(), "fake-agy-authenticate-runs")).toBe(false);
    });

    it("an account agy will not serve: /usage stopped at its words (no browser, no 60 s wait), said in 设置 and 左下角", async () => {
      const host = await boot();
      mkdirSync(home(), { recursive: true });
      writeFileSync(join(home(), "fake-agy-ineligible"), "");
      const t0 = Date.now();
      const st = await call<AgyStatus>(host, "POST", "/api/agy/check");
      expect(Date.now() - t0).toBeLessThan(20_000);
      expect(st.check).toMatchObject({ ok: false });
      expect(st.check?.message).toMatch(/这个 Google 账号现在用不了 Gemini/);
      expect(st.accounts[0]?.signIn).toMatchObject({ state: "unusable", said: expect.stringMatching(/not eligible for Antigravity/) });
      expect(has(home(), "fake-agy-usage-runs")).toBe(true);
      expect(has(home(), "fake-agy-browser-opened")).toBe(false);
      expect(has(home(), "fake-agy-authenticate-runs")).toBe(false);
      expect((await agyAll(host))[0]?.note).toMatch(/用不了 Gemini/);
    });

    it("a session meeting agy's 403 says it with the page to verify, and signs nothing in", async () => {
      const host = await boot();
      const s = await start(host, "[[verify]]");
      await until(() => status(host, s.id), (x) => x === "error");
      const [message] = errors(await items(host, s.id));
      expect(message).toMatch(/^这个 Google 账号现在用不了 Gemini（Gemini 账号「本机账号」；agy：.*Verify your account/);
      expect(message).toContain("https://accounts.google.com/v3/signin/continue?plt=fake");
      expect(message).toContain("「重新登录」");
      const st = await call<AgyStatus>(host, "GET", "/api/agy");
      expect(st.accounts[0]?.signIn).toMatchObject({ state: "unusable", verifyUrl: "https://accounts.google.com/v3/signin/continue?plt=fake&flowName=GlifWebSignIn" });
      expect(has(home(), "fake-agy-authenticate-runs")).toBe(false);
      // A turn that goes through again: the account works.
      await send(host, s.id, "你好");
      await idle(host, s.id);
      expect((await call<AgyStatus>(host, "GET", "/api/agy")).accounts[0]?.signIn.state).toBe("signed-in");
    });

    it("agy's ⚠ line saying the account cannot be used is said as Studio's notice, not as a reply", async () => {
      const host = await boot();
      const s = await start(host, "[[verify-line]]");
      await idle(host, s.id);
      const list = await items(host, s.id);
      expect(replies(list)).toEqual([]);
      expect(list.flatMap((i) => (i.type === "notice" ? [i.message] : [])).join()).toMatch(/用不了 Gemini/);
      expect((await call<AgyStatus>(host, "GET", "/api/agy")).accounts[0]?.signIn.state).toBe("unusable");
    });

    it("「重新登录」 signs out first so the browser asks again; 「登出」 keeps the account, signed out", async () => {
      const host = await boot({ env: { FAKE_AGY_NEEDS_LOGIN: "1" } });
      await call(host, "POST", "/api/agy/login");
      await until(() => call<AgyStatus>(host, "GET", "/api/agy"), (x) => x.accounts[0]?.signIn.state === "signed-in" && x.accounts[0]?.login === null);
      expect(has(home(), "fake-agy-logout-runs")).toBe(false);
      await call(host, "POST", "/api/agy/accounts/default/login", { fresh: true });
      await until(() => call<AgyStatus>(host, "GET", "/api/agy"), (x) => x.accounts[0]?.login === null && x.accounts[0]?.signIn.state === "signed-in");
      expect(readFileSync(join(home(), "fake-agy-logout-runs"), "utf8").trim().split("\n")).toHaveLength(1);
      expect(readFileSync(join(home(), "fake-agy-authenticate-runs"), "utf8").trim().split("\n")).toHaveLength(2);
      expect((await call<AgyStatus>(host, "GET", "/api/agy")).accounts[0]?.email).toBe("fake@example.com");
      const out = await call<AgyStatus>(host, "POST", "/api/agy/accounts/default/logout");
      expect(out.accounts).toHaveLength(1);
      // 12-01: the old email no longer shows in 设置 and 左下角 once signed out.
      expect(out.accounts[0]).toMatchObject({ signIn: { state: "signed-out" }, email: null });
      expect(has(home(), "fake-agy-signed-in")).toBe(false);
    });

    it("adds an account in a folder of its own, signs it in there, switches to it and removes it", async () => {
      const host = await boot();
      const added = await call<AgyStatus>(host, "POST", "/api/agy/accounts", { label: "工作号", signIn: false });
      const acc = added.accounts.find((a) => !a.isDefault)!;
      expect(acc).toMatchObject({ label: "工作号", signIn: { state: "signed-out" } });
      expect(acc.dir.startsWith(join(root, "agy-accounts"))).toBe(true);
      // Its folder links to the default one's conversation records.
      expect(lstatSync(join(acc.dir, "antigravity-cli", "conversations")).isSymbolicLink()).toBe(true);
      await expect(call(host, "PUT", "/api/agy/accounts/current", { id: acc.id })).rejects.toThrow(/还没登录，先登录再切换/);
      await call(host, "POST", `/api/agy/accounts/${acc.id}/login`, {});
      await until(() => call<AgyStatus>(host, "GET", "/api/agy"), (x) => x.accounts.find((a) => a.id === acc.id)?.signIn.state === "signed-in");
      // Signed in inside its own folder (agy's file token storage), not the default account's.
      expect(has(acc.dir, "fake-agy-signed-in")).toBe(true);
      expect(has(home(), "fake-agy-authenticate-runs")).toBe(false);
      const usage = await agyAll(host);
      expect(usage.map((u) => [u.account?.id, u.account?.current])).toEqual([
        ["default", true],
        [acc.id, false],
      ]);
      const switched = await call<AgyStatus>(host, "PUT", "/api/agy/accounts/current", { id: acc.id });
      expect(switched.current).toBe(acc.id);
      const s = await start(host, "你好");
      await idle(host, s.id);
      expect(replies(await items(host, s.id))).toEqual(["MOCK-AGY: 你好"]);
      await expect(call(host, "DELETE", `/api/agy/accounts/${acc.id}`)).rejects.toThrow(/正在使用的账号不能删除/);
      // Signing it out: the session's next message says so (nothing signs in again).
      expect((await call<AgyStatus>(host, "GET", "/api/agy")).accounts.find((a) => a.id === acc.id)?.email).toBe(`${acc.id}@example.com`);
      const out = await call<AgyStatus>(host, "POST", `/api/agy/accounts/${acc.id}/logout`);
      expect(out.accounts.find((a) => a.id === acc.id)).toMatchObject({ signIn: { state: "signed-out" }, email: null });
      // 左下角 names the accounts once there are several: no old email there either.
      expect((await agyAll(host)).find((u) => u.account?.id === acc.id)?.account).toMatchObject({ email: null });
      await expect(send(host, s.id, "还在吗")).rejects.toThrow(/agy 没有登录 Google 账号（Gemini 账号「工作号」）/);
      await expect(call(host, "PUT", "/api/agy/accounts/current", { id: "default" })).resolves.toMatchObject({ current: "default" });
      const gone = await call<AgyStatus>(host, "DELETE", `/api/agy/accounts/${acc.id}`);
      expect(gone.accounts.map((a) => a.id)).toEqual(["default"]);
      expect(existsSync(acc.dir)).toBe(false);
      // The linked records are the default account's: still there.
      expect(existsSync(join(home(), "antigravity-cli", "conversations"))).toBe(true);
    }, 30_000);

    // R4-9: the browser picks the account that is signed in already. One row, once agy itself named both; the folder of the
    // second goes without agy's logout (the other sign-in is the terminal's).
    it("the same Google account signed in twice is one row, and stays signed in when the second goes", async () => {
      const host = await boot();
      await call(host, "POST", "/api/agy/accounts/default/check");
      const added = await call<AgyStatus>(host, "POST", "/api/agy/accounts", { signIn: false });
      const acc = added.accounts.find((a) => !a.isDefault)!;
      writeFileSync(join(acc.dir, "fake-agy-email"), "fake@example.com");
      const rows = async () => (await call<SubscriptionAccounts[]>(host, "GET", "/api/accounts")).find((s) => s.provider === "agy")!;
      expect((await rows()).accounts).toHaveLength(2);
      await call(host, "POST", `/api/agy/accounts/${acc.id}/login`, {});
      const one = await until(rows, (x) => x.accounts.length === 1);
      expect(one).toMatchObject({ current: "default", accounts: [{ id: "default", label: "fake@example.com", withTerminal: true, logins: ["default", acc.id] }] });
      const logout = vi.spyOn(host.service.options.agy!, "logout");
      await call(host, "DELETE", `/api/agy/accounts/${acc.id}`);
      expect(logout).not.toHaveBeenCalled();
      expect(existsSync(acc.dir)).toBe(false);
      expect((await rows()).accounts).toMatchObject([{ id: "default", signIn: "ok", logins: ["default"] }]);
    }, 30_000);

    it("a switch while the quota is read leaves each account its own numbers", async () => {
      const host = await boot();
      await call(host, "POST", "/api/agy/accounts/default/check");
      const added = await call<AgyStatus>(host, "POST", "/api/agy/accounts", { signIn: false });
      const acc = added.accounts.find((a) => !a.isDefault)!;
      // The added account is not signed in: its entry has no windows, the default one's has.
      const runtime = host.service.options.agy as unknown as { accounts: { setCurrent(id: string): void }; readUsage(id: string): Promise<unknown>; usageReading(id?: string): unknown; usage(id: string, refresh: boolean): Promise<Array<{ windows: unknown[]; account: { id: string; current: boolean } }>> };
      const held = runtime.readUsage.bind(runtime);
      runtime.usageReading = () => null;
      runtime.readUsage = async (id) => {
        runtime.accounts.setCurrent(acc.id);
        return held(id);
      };
      const list = await runtime.usage(AGY_PROFILE_ID, true);
      expect(list.map((u) => [u.account.id, u.account.current, u.windows.length > 0])).toEqual([
        [acc.id, true, false],
        ["default", false, true],
      ]);
    }, 30_000);

    // R4-9 (the user 2026-12-08: 立刻换，跑着的做完这一轮).
    describe("switching while sessions run", () => {
      const accountsOf = async (host: RunningHost) => (await call<SubscriptionAccounts[]>(host, "GET", "/api/accounts")).find((s) => s.provider === "agy")!;
      const use = (host: RunningHost, id: string) => call<AgyStatus>(host, "PUT", "/api/agy/accounts/current", { id });
      const signedIn = async (host: RunningHost, label: string) => {
        const before = (await call<AgyStatus>(host, "GET", "/api/agy")).accounts.map((x) => x.id);
        const added = await call<AgyStatus>(host, "POST", "/api/agy/accounts", { label, signIn: false });
        const acc = added.accounts.find((x) => !before.includes(x.id))!;
        await call(host, "POST", `/api/agy/accounts/${acc.id}/login`, {});
        await until(() => call<AgyStatus>(host, "GET", "/api/agy"), (x) => x.accounts.find((y) => y.id === acc.id)?.signIn.state === "signed-in" && !x.accounts.some((y) => y.login?.state === "running"));
        return acc.id;
      };
      const approve = async (host: RunningHost, id: string) => {
        const item = (await until(() => items(host, id), (l) => l.some((i) => i.type === "approval" && i.state === "pending"))).find((i) => i.type === "approval" && i.state === "pending") as Extract<SessionItem, { type: "approval" }>;
        await call(host, "POST", `/api/approvals/${item.approvalId}`, { sessionId: id, decision: "accept" });
      };

      it("等批准、排队: the turn goes on on its account; what waited and the next message go to the account in use, switched twice or not", async () => {
        const host = await boot();
        const work = await signedIn(host, "工作号");
        const spare = await signedIn(host, "备用");
        const s = await start(host, "[[ask: echo hi]]");
        const other = await start(host, "[[who]]");
        await idle(host, other.id);
        await until(() => status(host, s.id), (x) => x === "awaiting-approval");
        await send(host, s.id, "[[who]] 排队的");
        await use(host, work);
        expect(await accountsOf(host)).toMatchObject({ current: work, staying: [{ sessionId: s.id, account: "default", why: "turn" }] });
        await use(host, spare);
        expect(await status(host, s.id)).toBe("awaiting-approval");
        // Its sign-in cannot be taken away meanwhile.
        for (const path of ["logout", "login"]) await expect(call(host, "POST", `/api/agy/accounts/default/${path}`, { fresh: true })).rejects.toThrow(/有 1 个会话还在用这个账号/);
        await send(host, other.id, "[[who]]");
        await approve(host, s.id);
        const list = await until(() => items(host, s.id), (l) => replies(l).some((r) => r.startsWith("who=")));
        expect(replies(list)).toEqual(["MOCK-AGY: ran echo hi", `who=${spare}`]);
        expect(list.filter((i) => i.type === "user" && i.delivery)).toEqual([]);
        await idle(host, s.id);
        expect(await lastReply(host, other.id, 2)).toBe(`who=${spare}`);
        expect((await accountsOf(host)).staying).toBeUndefined();
      }, 40_000);

      it("后台工作流: its agents are not cut off by a switch; the session moves once they are done", async () => {
        const host = await boot({ env: { FAKE_AGY_AGENTS_MS: "4000" } });
        const work = await signedIn(host, "工作号");
        const s = await start(host, "[[workflow-later]]");
        await idle(host, s.id);
        await use(host, work);
        expect((await accountsOf(host)).staying).toMatchObject([{ sessionId: s.id, why: "background" }]);
        await send(host, s.id, "[[who]]");
        await until(() => items(host, s.id), (l) => replies(l).includes("who=default"));
        await until(() => accountsOf(host), (x) => !x.staying, 20_000);
        const subs = (await state(host)).sessions.filter((x) => x.kind === "sub" && x.parentId === s.id);
        expect(subs.map((x) => x.status)).toEqual(["completed", "completed"]);
        await send(host, s.id, "[[who]] 再来");
        await until(() => items(host, s.id), (l) => replies(l).includes(`who=${work}`));
      }, 60_000);

      it("a quota used up after a switch is the account's the turn ran on; the wait goes on and a message uses the account in use", async () => {
        const host = await boot();
        const work = await signedIn(host, "工作号");
        const s = await start(host, "[[ask: echo hi]] [[then-quota]]");
        await until(() => status(host, s.id), (x) => x === "awaiting-approval");
        await use(host, work);
        await approve(host, s.id);
        await until(async () => (await state(host)).sessions.find((x) => x.id === s.id)?.wake?.limit, (x) => !!x);
        await idle(host, s.id);
        expect((await state(host)).sessions.find((x) => x.id === s.id)).toMatchObject({ status: "idle", wake: { limit: { autoContinue: true } } });
        // Kept for the account it ran on only.
        const kept = (id: string) => host.service.store.getKv(accountKey(AGY_QUOTA_KEY, id));
        expect([!!kept("default"), !!kept(work)]).toEqual([true, false]);
        await send(host, s.id, "[[who]]");
        await until(() => items(host, s.id), (l) => replies(l).includes(`who=${work}`));
        expect((await state(host)).sessions.find((x) => x.id === s.id)?.wake).toBeFalsy();
      }, 40_000);

      it("to a signed-out account: refused, the one in use stays", async () => {
        const host = await boot();
        const added = await call<AgyStatus>(host, "POST", "/api/agy/accounts", { signIn: false });
        const acc = added.accounts.find((x) => !x.isDefault)!;
        await call(host, "POST", `/api/agy/accounts/${acc.id}/logout`);
        await expect(use(host, acc.id)).rejects.toThrow(/还没登录/);
        expect((await accountsOf(host)).current).toBe("default");
      }, 30_000);
    });
  });
});
