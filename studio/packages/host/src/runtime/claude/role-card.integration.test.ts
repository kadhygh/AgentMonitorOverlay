import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { splitRoleUpdate, type ModelProfile, type SessionItem, type Task, type Workspace } from "@amo-studio/protocol";
import { MOCK_CLAUDE_MODEL, mockClaudeProvider, removeTempDir, startMockAnthropic, type ClaudeMockServer } from "@amo-studio/testkit";
import { CLAUDE_INSTRUCTIONS_MAX, cardInstructions } from "../../core/role.js";
import { writeCoworkCards } from "../../core/cowork.js";
import { roleCard } from "../../features/guide/role.js";
import { amoInstructions, amoToolsFor, listedTools } from "../../mcp/tools.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { StaticCredentialReader } from "../credentials.js";
import { ClaudeRuntime } from "./claude-runtime.js";

// R3-28 (2026-12-07): what a Claude session is really given of AMO — read from the requests the real CLI sends to the mock
// API. Claude Code cuts an MCP server's instructions at 4096 characters; the role card has to arrive whole all the same.

const PROFILES: ModelProfile[] = [{ id: "claude-mock", label: "Mock Claude", runtime: "claude", provider: "mock", model: MOCK_CLAUDE_MODEL, credentialId: "mock" }];
let root: string;
let mock: ClaudeMockServer;
let store: Store;
let runtime: ClaudeRuntime;
let service: HostService;
let ws: Workspace;

const items = (id: string) => store.listItems(id);
const replies = (id: string) => items(id).filter((i): i is Extract<SessionItem, { type: "agent" }> => i.type === "agent" && !i.streaming).length;
const sentTexts = (id: string) => items(id).flatMap((i) => (i.type === "user" ? [i.text] : []));
const until = async (pred: () => boolean, label: string) => {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > 60_000) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};
/** The text of everything in a request's messages / system prompt. */
const textOf = (v: unknown): string => (typeof v === "string" ? v : Array.isArray(v) ? v.map(textOf).join("\n") : v && typeof v === "object" ? [(v as { text?: unknown }).text, (v as { content?: unknown }).content].map(textOf).join("\n") : "");
const last = (what: string) => mock.requests.filter((r) => r.tools.length && textOf(r.body.messages).includes(what)).at(-1)!;
const start = async (task: Task, text: string, options?: Record<string, unknown>) => {
  const s = await service.tasks.startSession({ taskId: task.id, topicId: null }, ws, { profileId: "claude-mock", text, ...(options ? { options } : {}) });
  await until(() => replies(s.id) > 0 && store.getSession(s.id)!.status === "idle", `the reply to ${text}`);
  return s;
};
const send = async (id: string, text: string) => {
  const n = replies(id);
  await service.sessions.sendMessage(id, text);
  await until(() => replies(id) > n && store.getSession(id)!.status === "idle", `the reply to ${text}`);
  return splitRoleUpdate(sentTexts(id).at(-1)!);
};
const times = (text: string, what: string) => text.split(what).length - 1;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-role-card-"));
  process.env.AMO_STUDIO_DESK_DIR = join(root, "AMO 工作台");
  for (const d of ["alpha", "claude-home"]) mkdirSync(join(root, d));
  mock = await startMockAnthropic();
  store = new Store(join(root, "studio.db"));
  // Wired as host-process does.
  runtime = new ClaudeRuntime({
    store,
    profiles: PROFILES,
    providers: { mock: mockClaudeProvider(mock.baseUrl) },
    credentials: new StaticCredentialReader({ mock: "mock-key" }),
    claudeHome: join(root, "claude-home"),
    mcpTools: (id) => listedTools(service, { sessionId: id }),
    amoCallable: (id) => amoToolsFor(service, { sessionId: id }),
    amoPrompt: () => amoInstructions(service),
    mcpInstructions: (id, fresh) => cardInstructions(service, id, roleCard(service, id), fresh),
    firstMessage: (id, text) => service.sessions.withWholeCard(id, text),
  });
  service = new HostService(store, runtime, PROFILES, { commonDir: join(root, "common") });
  ws = service.projects.addWorkspace({ path: join(root, "alpha") });
});

afterAll(async () => {
  service?.desk.close();
  delete process.env.AMO_STUDIO_DESK_DIR;
  await runtime?.closeAll();
  store?.close();
  await mock?.close();
  if (root) removeTempDir(root);
});

describe("a Claude session's role card (R3-28)", () => {
  it("has the general part in the system prompt and its whole card from the instructions; its subagents are given neither, as before", async () => {
    const task = service.tasks.updateTask(store.createTask({ title: "普通任务", workspaceId: ws.id }).id, { description: "说明".repeat(150) });
    const s = await start(task, "[[spawn: helper: look around]]");
    const main = mock.requests.find((r) => r.tools.length && !r.subagent && textOf(r.body.messages).includes("look around"))!;
    expect(times(textOf(main.body.system), amoInstructions(service))).toBe(1);
    expect(textOf(main.body.messages).includes("AMO Studio: the workbench")).toBe(false);
    expect(textOf(main.body.messages).includes(roleCard(service, s.id))).toBe(true);
    expect(splitRoleUpdate(sentTexts(s.id)[0]!).update).toBeNull();
    const sub = mock.requests.find((r) => r.subagent === "helper")!;
    expect([textOf(sub.body.system).includes("AMO Studio: the workbench"), textOf(sub.body.messages).includes("AMO Studio: the workbench"), textOf(sub.body.messages).includes("你在 AMO Studio 里的角色")]).toEqual([false, false, false]);
  }, 120_000);

  it("gives a session from before its whole card with its next message, once; not with a / command", async () => {
    const task = store.createTask({ title: "旧会话", workspaceId: ws.id });
    const s = await start(task, "old one");
    // As 0.9.118 left it: a stamp, no record of the card. A new Host resumes it.
    store.deleteKv(`role-card:${s.id}`);
    await runtime.closeAll();
    await service.sessions.sendMessage(s.id, "/cost");
    await until(() => store.getSession(s.id)!.status === "idle", "the command");
    expect(sentTexts(s.id).at(-1)).toBe("/cost");
    const told = await send(s.id, "go on");
    expect(told.update).toContain(roleCard(service, s.id));
    expect(textOf(last("go on").body.messages).includes(roleCard(service, s.id).split("\n")[0]!)).toBe(true);
    expect((await send(s.id, "and on")).update).toBeNull();
    // What changes while its process is closed is told too: a resumed conversation is not shown the instructions again.
    await runtime.closeAll();
    service.tasks.updateTask(task.id, { description: "新的说明" });
    const before = times(textOf(last("and on").body.messages), "你在 AMO Studio 里的角色");
    expect((await send(s.id, "third")).update).toContain("任务说明改成了：新的说明");
    expect(times(textOf(last("third").body.messages), "你在 AMO Studio 里的角色")).toBe(before);
  }, 180_000);

  it("sends a card too long for the instructions whole with the first message, and again after a compaction", async () => {
    const task = store.createTask({ title: "很长", workspaceId: ws.id });
    const s = await service.tasks.addSession(task.id, { profileId: "claude-mock" });
    const long = `【协作「长」· 你的角色：主控】${"规则一条。".repeat(900)}卡的最后一句。`;
    writeCoworkCards(store, { [s.id]: [{ coworkId: "c1", title: "长", role: "主控", card: long, pending: 0 }] });
    expect(roleCard(service, s.id).length).toBeGreaterThan(CLAUDE_INSTRUCTIONS_MAX);
    const first = await send(s.id, "long one");
    expect(first.update).toContain(long);
    const req = textOf(last("long one").body.messages);
    expect(req.includes("完整的一份随消息给你")).toBe(true);
    expect(req.includes("… [truncated]")).toBe(false);
    expect(times(req, "卡的最后一句。")).toBe(1);
    expect((await send(s.id, "again")).update).toBeNull();
    await service.sessions.sendMessage(s.id, "/compact");
    await until(() => items(s.id).some((i) => i.type === "compaction" && i.state !== "running") && store.getSession(s.id)!.status === "idle", "the compaction");
    expect((await send(s.id, "after")).update).toContain("卡的最后一句。");
    writeCoworkCards(store, {});
  }, 180_000);

  it("is shown the instructions again after a compaction: a card that fits is not sent, one changed since is", async () => {
    const task = store.createTask({ title: "压缩", workspaceId: ws.id });
    const s = await start(task, "short one");
    const compact = async () => {
      const n = items(s.id).filter((i) => i.type === "compaction").length;
      await service.sessions.sendMessage(s.id, "/compact");
      await until(() => items(s.id).filter((i) => i.type === "compaction" && i.state !== "running").length > n && store.getSession(s.id)!.status === "idle", "the compaction");
    };
    await compact();
    expect((await send(s.id, "after one")).update).toBeNull();
    expect(textOf(last("after one").body.messages).includes("你在 AMO Studio 里的角色：执行")).toBe(true);
    service.tasks.updateTask(task.id, { description: "压缩前改的" });
    expect((await send(s.id, "changed")).update).toContain("任务说明改成了：压缩前改的");
    await compact();
    expect((await send(s.id, "after two")).update).toContain(roleCard(service, s.id));
    expect((await send(s.id, "after three")).update).toBeNull();
  }, 180_000);

  it("gives a branch its own card with its first message", async () => {
    const s = await start(store.createTask({ title: "分支", workspaceId: ws.id }), "branch me");
    const child = await service.sessions.fork(s.id, {});
    expect((await send(child.id, "from here")).update).toContain(roleCard(service, child.id));
    expect((await send(child.id, "more")).update).toBeNull();
  }, 120_000);

  it("gives a 领队, a 队员 and a 协作 主控 the whole of theirs, as long as real ones", async () => {
    service.config.updateSettings({ experimentalFeatures: ["desk"] });
    const info = await service.desk.setup();
    const deskTask = store.createTask({ title: "工作台主控", workspaceId: info.workspaceId! });
    const dispatch = await service.tasks.addSession(deskTask.id, { profileId: "claude-mock" });
    service.desk.markTask({ taskId: deskTask.id });
    const work = store.createTask({ title: "AMO维护 · 第 4 轮", workspaceId: ws.id });
    const { session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: work.workspaceId, text: "lead this" });
    await until(() => replies(lead.id) > 0 && store.getSession(lead.id)!.status === "idle", "the 领队");
    const leadPart = roleCard(service, lead.id).split("## 小队")[1]!.split("- AMO 工具组")[0]!.trim();
    expect(leadPart.length).toBeGreaterThan(1000);
    const given = textOf(last("lead this").body.messages);
    expect(leadPart.split("\n").filter((l) => !given.includes(l))).toEqual([]);
    expect(given.includes(service.desk.squadsView().squads[0]!.name)).toBe(true);
    // R5-6 (12-09): from its first turn it reads itself as the 领队, and has the desk_* it was given, those only.
    const deskTools = (what: string) => last(what).tools.filter((t) => t.startsWith("mcp__amo__desk_")).map((t) => t.slice("mcp__amo__".length)).sort();
    const leadTools = ["desk_message", "desk_session_archive", "desk_session_start", "desk_squad_update", "desk_task_archive", "desk_task_create", "desk_tell"];
    expect(given).toContain("你在 AMO Studio 里的角色：小队领队");
    expect(given).not.toContain("你在 AMO Studio 里的角色：执行");
    expect(deskTools("lead this")).toEqual(leadTools);
    const byPerson = await service.desk.startSquadByPerson({ template: "AMO 维护", workspaceId: ws.id, session: { profileId: "claude-mock", text: "the person's" } });
    await until(() => replies(byPerson.session.id) > 0 && store.getSession(byPerson.session.id)!.status === "idle", "the person's 领队");
    expect(textOf(last("the person's").body.messages)).not.toContain("你在 AMO Studio 里的角色：执行");
    expect(deskTools("the person's")).toEqual(leadTools);
    await service.desk.updateSquad(null, byPerson.squad.id, { end: true });
    await start(work, "no squad");
    expect(deskTools("no squad")).toEqual([]);

    const member = await service.desk.startSession(lead.id, { taskId: work.id, text: "member work", mode: "auto", item: "R4-1 · 试" });
    await until(() => replies(member.id) > 0 && store.getSession(member.id)!.status === "idle", "the 队员");
    const memberPart = roleCard(service, member.id).split("## 小队")[1]!.split("- AMO 工具组")[0]!.trim();
    expect(textOf(last("member work").body.messages).includes(memberPart)).toBe(true);
    // It is told to hand off with handoff_submit, and has it from its first turn.
    expect(last("member work").tools).toContain("mcp__amo__handoff_submit");
    expect(last("member work").tools).not.toContain("mcp__amo__task_get");

    // 协作主控: pulled in later, told with its next message; a card as long as the relay's (7 KB, 11-25).
    const cw = await start(store.createTask({ title: "协作", workspaceId: ws.id }), "cowork lead");
    const card = `【协作「射速」· 你的角色：主控】${"一条规则，写得和真的差不多长。".repeat(200)}卡的最后一句。`;
    writeCoworkCards(store, { [cw.id]: [{ coworkId: "c2", title: "射速", role: "主控", card, pending: 0 }] });
    expect((await send(cw.id, "in it")).update).toContain(card);
    expect(textOf(last("in it").body.messages).includes(card)).toBe(true);
    writeCoworkCards(store, {});
  }, 180_000);
});
