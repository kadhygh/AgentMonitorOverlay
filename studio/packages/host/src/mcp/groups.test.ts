import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { splitRoleUpdate, type ModelProfile, type Session, type SessionOptions, type Task, type Workspace } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { FEATURES } from "../features/index.js";
import { CodexRuntime } from "../runtime/codex/codex-runtime.js";
import { FakeServers } from "../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../service.js";
import { Store } from "../store/store.js";
import { writeCoworkCards } from "../core/cowork.js";
import { acpCarded, CLAUDE_INSTRUCTIONS_MAX } from "../core/role.js";
import { roleCard } from "../features/guide/role.js";
import { createAmoMcpServer, listedNames } from "./amo-mcp.js";
import { GIVEN_AS_BEFORE, groupOf, sessionGroups, TOOL_GROUPS } from "./groups.js";
import { McpIdentities } from "./identity.js";
import { AUTO_APPROVED_WRITE_TOOLS, PROMPTED_WRITE_TOOLS } from "./names.js";
import { listedFor, listStale, nextListing, noteListed, resetListed } from "./slim.js";
import { textOf, toolContext } from "./tool-kit.js";
import { amoInstructions, amoToolsFor, CODEX_MCP_INSTRUCTIONS } from "./tools.js";

// AMO MCP 瘦身, first batch (2026-11-26, plans/mcp-size.md「第一批的做法」): every tool in one group, the groups each kind
// of session is listed, amo_tools, every tool answered when called, and the bytes each kind of session is given.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];
let root: string;
let store: Store;
let service: HostService;
let ws: Workspace;
let plain: Task;
let worker: Task;
let lead: Task;
let topicId: string;

type Listed = { name: string; description?: string; inputSchema: Record<string, unknown> };

async function listFrom(server: McpServer): Promise<Listed[]> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "amo-test", version: "0" });
  await client.connect(b);
  const out = (await client.listTools()).tools as Listed[];
  await client.close();
  await server.close();
  return out;
}

/** What a client is given, measured as agy caches it (tool-schemas.test.ts agyBytes), after slim.ts. */
const bytes = (tools: readonly Listed[]): number => tools.reduce((n, t) => n + Buffer.byteLength(JSON.stringify({ name: t.name, description: t.description ?? "", parameters: t.inputSchema })), 0);

function session(task: Task | null, extra: { runtime?: Session["runtime"]; options?: SessionOptions; startedBy?: string; topic?: string } = {}): Session {
  const s = store.createSession({ taskId: task?.id ?? null, topicId: task ? null : (extra.topic ?? topicId), parentId: null, kind: "main", runtime: extra.runtime ?? "codex", profileId: "p-ds", workspaceId: ws.id, title: "s", status: "idle", writer: "workbench", runtimeRef: null, ...(extra.options ? { options: extra.options } : {}) });
  return extra.startedBy ? store.setSessionStartedBy(s.id, extra.startedBy) : s;
}
const groupsOf = (s: Session) => [...sessionGroups(service, { ...s, tools: s.options.tools })].sort();
const listedOf = async (s: Session) => listFrom(createAmoMcpServer(service, { sessionId: s.id }));

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-tool-groups-"));
  mkdirSync(join(root, "alpha"));
  store = new Store(join(root, "studio.db"));
  service = new HostService(store, new CodexRuntime({ store, servers: new FakeServers(PROFILES), profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  ws = service.projects.addWorkspace({ path: join(root, "alpha") });
  topicId = service.topics.createTopic({ title: "专题" }).id;
  plain = store.createTask({ title: "普通任务", workspaceId: ws.id });
  worker = store.createTask({ title: "专题里的执行", workspaceId: ws.id, topicId });
  lead = store.createTask({ title: "主控任务", workspaceId: ws.id, topicId, lead: true });
});

beforeEach(() => resetListed());

afterAll(() => {
  store.close();
  removeTempDir(root);
});

describe("tool groups", () => {
  it("puts every tool in one group or in the list of those given as before; each group's tools exist", () => {
    // All of them: every feature (also those off by default) and the scheduler's own schedule_propose.
    const spy = vi.spyOn(service.planning, "isSchedulerSession").mockReturnValue(true);
    const ctx = toolContext(service, { sessionId: "s-any" });
    const names = [...FEATURES.flatMap((f) => f.tools?.(ctx) ?? []).map((t) => t.name), "amo_tools"];
    spy.mockRestore();
    const grouped = TOOL_GROUPS.flatMap((g) => g.tools);
    expect(new Set(grouped).size).toBe(grouped.length);
    expect(names.filter((n) => !grouped.includes(n) && !GIVEN_AS_BEFORE.includes(n))).toEqual([]);
    // (Those given as before come only with a 白板 or 脉络, behind 测试功能: not made for this caller.)
    expect(grouped.filter((n) => !names.includes(n))).toEqual([]);
    expect(names).not.toContain("cowork_conclude");
    // amo_tools runs unasked in Codex too.
    expect(AUTO_APPROVED_WRITE_TOOLS).toContain("amo_tools");
  });

  it("gives each kind of session its groups", () => {
    // mail for every session (2026-11-26, the 主控 of the slimming).
    expect(groupsOf(session(plain))).toEqual(["ask", "base", "mail", "sessions", "tasks", "view"]);
    expect(groupsOf(session(worker))).toEqual(["ask", "base", "mail", "sessions", "tasks", "topics", "view"]);
    expect(groupsOf(session(lead))).toEqual(["ask", "base", "canvas", "canvasreview", "lead", "mail", "sessions", "tasks", "topics", "view"]);
    expect(groupsOf(session(null))).toEqual(["ask", "base", "canvas", "canvasreview", "lead", "mail", "sessions", "tasks", "topics", "view"]);
    // session_start's: only what it was given (nothing named: what every session has).
    const starter = session(lead);
    expect(groupsOf(session(lead, { options: { tools: { only: [] } }, startedBy: starter.id }))).toEqual(["ask", "base", "mail", "view"]);
    expect(groupsOf(session(plain, { options: { tools: { only: ["tasks"] } } }))).toEqual(["ask", "base", "mail", "tasks", "view"]);
    // One that reports at a handoff: handoff_submit, and nothing else of tasks (R3-28) — told by its options as it starts,
    // by its wake rule when it was started before.
    const handsOff = session(plain, { options: { tools: { only: ["handoff"] } } });
    const before = session(plain, { options: { tools: { only: [] } } });
    expect(listedNames(service, before.id)).not.toContain("handoff_submit");
    store.setKv(`report-when:${before.id}`, "handoff");
    for (const s of [handsOff, before]) expect(listedNames(service, s.id).filter((n) => !["base", "ask", "view", "mail"].includes(groupOf(n)!))).toEqual(["handoff_submit"]);
    expect(roleCard(service, before.id)).toContain("带着 base、ask、view、mail；没带 tasks、");
    // 值守's: its own and the 问题页 on top.
    expect(groupsOf(session(plain, { options: { tools: { add: ["duty", "issues"] } } }))).toEqual(["ask", "base", "duty", "issues", "mail", "sessions", "tasks", "view"]);
    // Unknown ids are left out.
    expect(groupsOf(session(plain, { options: { tools: { add: ["nope"] } } }))).toEqual(["ask", "base", "mail", "sessions", "tasks", "view"]);
  });

  it("adds 协作 (and its 主控's tools unless 执行) and what it loaded, whatever only says", async () => {
    const own = session(lead);
    const worked = session(lead, { options: { tools: { only: ["cowork"] } }, startedBy: own.id });
    const card = (role: string) => [{ coworkId: "c1", title: "协作", role, card: "卡", pending: 0 }];
    writeCoworkCards(store, { [own.id]: card("主控"), [worked.id]: card("执行（事项 3）") });
    expect(groupsOf(own)).toEqual(expect.arrayContaining(["cowork", "coworklead"]));
    expect(groupsOf(worked)).toEqual(["ask", "base", "cowork", "mail", "view"]);
    writeCoworkCards(store, {});

    const child = session(plain, { options: { tools: { only: [] } }, startedBy: session(plain).id });
    // Loaded with amo_tools: kept.
    const loader = amoToolsFor(service, { sessionId: child.id }).find((t) => t.name === "amo_tools")!;
    const loaded = await loader.run({ load: ["team"] });
    expect(textOf(loaded.content[0]!)).toContain("从下一轮起直接调用");
    expect(groupsOf(child)).toEqual(["ask", "base", "mail", "team", "view"]);
    expect((await loader.run({ load: ["team"] })).content.map(textOf).join("")).toContain("已经带着");
    expect((await loader.run({ load: ["nope"] })).isError).toBe(true);
  });

  it("amo_tools lists what the session lacks, calls one for it, and refuses to call what needs approval", async () => {
    const s = session(plain);
    const run = (args: Record<string, unknown>) => amoToolsFor(service, { sessionId: s.id }).find((t) => t.name === "amo_tools")!.run(args);
    const list = (await run({})).content.map(textOf).join("");
    expect(list).toContain("这个会话带着的组：基础（base）");
    expect(list).toContain("## topics 专题");
    expect(list).toContain("- topic_list：");
    expect(list).not.toContain("## tasks");
    // A read of a group it lacks, for it, once.
    const topics = await run({ call: "topic_list" });
    expect(topics.isError).not.toBe(true);
    expect(textOf(topics.content[0]!)).toContain("专题");
    expect(groupsOf(s)).not.toContain("topics");
    // What the person approves first, or what asks the person in Studio: load it instead.
    for (const name of ["canvas_place", "duty_save", "project_add"]) {
      const r = await run({ call: name, args: {} });
      expect(r.isError, name).toBe(true);
      expect(textOf(r.content[0]!), name).toMatch(/要人批准，不能代调：先 load/);
    }
    expect((await run({ call: "task_get", args: {} })).isError).toBe(true);
    expect((await run({ call: "nope" })).isError).toBe(true);
    // No session behind the call: nothing to load.
    expect((await amoToolsFor(service, null).find((t) => t.name === "amo_tools")!.run({})).isError).toBe(true);
  });

  it("tells a DeepSeek session the tools that need approval are not for it, rather than to load them (2026-11-26)", async () => {
    const s = session(plain, { runtime: "dsh" });
    const run = (args: Record<string, unknown>) => amoToolsFor(service, { sessionId: s.id }).find((t) => t.name === "amo_tools")!.run(args);
    const called = await run({ call: "canvas_place", args: {} });
    expect(called.isError).toBe(true);
    expect(textOf(called.content[0]!)).toContain("canvas_place 要人批准，DeepSeek 的会话没有它");
    expect(textOf(called.content[0]!)).not.toContain("load");
    // A group with only such tools: not loaded, and said so.
    const projects = await run({ load: ["projects"] });
    expect(projects.isError).toBe(true);
    expect(textOf(projects.content[0]!)).toContain("projects 这组的工具都要人批准，DeepSeek 的会话没有它们");
    expect(groupsOf(s)).not.toContain("projects");
    // With one it can use: that one is loaded, the other named.
    const both = textOf((await run({ load: ["canvas", "projects"] })).content[0]!);
    expect(both).toContain("已加载 canvas（canvas_color）");
    expect(both).toContain("projects 这组的工具都要人批准");
    expect(groupsOf(s)).toContain("canvas");
    expect(groupsOf(s)).not.toContain("projects");
    // The list leaves such a group out.
    expect(textOf((await run({})).content[0]!)).not.toContain("## projects");
  });

  it("lists a session's groups, answers a call with every tool, and still gives DSH none of the 8 it must not get", async () => {
    const s = session(plain);
    const listed = (await listedOf(s)).map((t) => t.name);
    expect(listed).toContain("amo_tools");
    expect(listed).not.toContain("topic_list");
    expect(listed).toEqual(listedNames(service, s.id));
    const calling = (await listFrom(createAmoMcpServer(service, { sessionId: s.id }, { calling: true }))).map((t) => t.name);
    expect(calling).toEqual(expect.arrayContaining(["topic_list", "canvas_place", "cowork_post", "team_ask"]));
    const dsh = session(lead, { runtime: "dsh" });
    const dshListed = (await listedOf(dsh)).map((t) => t.name);
    const dshCalling = (await listFrom(createAmoMcpServer(service, { sessionId: dsh.id }, { calling: true }))).map((t) => t.name);
    for (const name of PROMPTED_WRITE_TOOLS) {
      expect(dshListed).not.toContain(name);
      expect(dshCalling).not.toContain(name);
    }
    expect(dshListed).toContain("canvas_color");
    expect(listedNames(service, dsh.id)).not.toContain("canvas_place");
    // No caller Studio can tell: every tool, as before.
    expect((await listFrom(createAmoMcpServer(service, null))).length).toBe(amoToolsFor(service, null).length);
  });

  it("gives Codex one line as instructions, and a new DSH session its card with the first message when DSH would not take it (R3-30)", () => {
    // Codex 0.173 shows the model 250 characters of them.
    expect(CODEX_MCP_INSTRUCTIONS.length).toBeLessThanOrEqual(240);
    const s = session(plain, { runtime: "dsh" });
    acpCarded(service, s.id, false);
    expect(service.sessions.withWholeCard(s.id, "开始").text).toBe("开始");
    acpCarded(service, s.id, true);
    const first = service.sessions.withWholeCard(s.id, "开始");
    expect(splitRoleUpdate(first.text).update).toContain(roleCard(service, s.id));
    first.told();
    expect(service.sessions.withWholeCard(s.id, "接着做").text).toBe("接着做");
  });

  it("answers a starting session as it will be: its groups, noted under its token until it binds", async () => {
    const identities = new McpIdentities(store);
    const subject = { taskId: plain.id, topicId: null, workspaceId: ws.id, kind: "main" as const, runtime: "dsh" as const, tools: { only: [] } };
    const token = identities.issue(subject);
    const listed = await listFrom(createAmoMcpServer(service, null, { starting: identities.startingFor(token), listedAs: `token:${token}` }));
    expect(listed.map((t) => t.name).sort()).toEqual(["amo_guide", "amo_tools", "amo_whoami", "decision_request", "list_file_marks", "mailbox_mark", "mailbox_send", "review_open", "view_open"]);
    const s = session(plain, { runtime: "dsh", options: { tools: { only: [] } } });
    identities.bind(token, s.id);
    expect([...(listedFor(s.id) ?? [])].sort()).toEqual(listed.map((t) => t.name).sort());
    expect(listedFor(`token:${token}`)).toBeUndefined();
    // The same as it lists once it exists: nothing to bring along.
    expect(listStale(s.id, listedNames(service, s.id))).toBe(false);
  });

  it("says a list is out of date once per different list, and never for a session not listed yet", () => {
    expect(listStale("s-x", ["a"])).toBe(false);
    noteListed("s-x", ["a", "b"]);
    expect(listStale("s-x", ["b", "a"])).toBe(false);
    expect(listStale("s-x", ["a", "b", "c"])).toBe(true);
    // Tried: not asked again until it lists again or the list changes once more.
    expect(listStale("s-x", ["a", "b", "c"])).toBe(false);
    expect(listStale("s-x", ["a"])).toBe(true);
    noteListed("s-x", ["a"]);
    expect(listStale("s-x", ["a"])).toBe(false);
  });

  it("tells who waits when a session's client lists next, or that it did not in time (Codex's resume, R3-9)", async () => {
    const next = nextListing("s-y", 1_000);
    noteListed("s-other", ["a"]);
    noteListed("s-y", ["a", "b"]);
    expect(await next).toBe(true);
    expect(await nextListing("s-y", 20)).toBe(false);
  });

  it("keeps what each kind of session is given under its limit (bytes as agy caches them, after slim.ts)", async () => {
    const starter = session(lead);
    const coworkLead = session(lead);
    const coworkWorker = session(lead, { options: { tools: { only: ["cowork"] } }, startedBy: starter.id });
    const agyLead = session(lead, { runtime: "agy" });
    const agyWorker = session(lead, { runtime: "agy", options: { tools: { only: ["cowork"] } }, startedBy: starter.id });
    const card = (role: string) => [{ coworkId: "c1", title: "协作", role, card: "卡", pending: 0 }];
    writeCoworkCards(store, { [coworkLead.id]: card("主控"), [agyLead.id]: card("主控"), [coworkWorker.id]: card("执行（事项 1）"), [agyWorker.id]: card("执行（事项 1）") });
    // Limits: the size measured 2026-11-26 plus about 5% (plans/mcp-size.md「第一批实测」). Over it: the message names the 10 biggest.
    const kinds: Array<[string, Session | null, number]> = [
      ["普通任务的会话", session(plain), 18_400],
      ["专题里的执行", session(worker), 19_900],
      ["主控 / 专题会话", session(lead), 27_700],
      ["干活的子会话", session(lead, { options: { tools: { only: [] } }, startedBy: starter.id }), 8_100],
      ["值守开的会话", session(plain, { options: { tools: { add: ["duty", "issues"] } } }), 24_500],
      ["协作主控", coworkLead, 41_900],
      ["协作执行", coworkWorker, 15_300],
      ["Gemini 协作主控", agyLead, 36_100],
      ["Gemini 协作执行", agyWorker, 14_400],
    ];
    const measured: Record<string, number> = {};
    for (const [name, s, limit] of kinds) {
      const listed = s ? await listedOf(s) : await listFrom(createAmoMcpServer(service, null));
      measured[name] = bytes(listed);
      const biggest = [...listed].sort((x, y) => bytes([y]) - bytes([x])).slice(0, 10).map((t) => `${t.name} ${bytes([t])}`);
      expect.soft(measured[name], `${name}: ${measured[name]} B, the biggest: ${biggest.join(", ")}`).toBeLessThanOrEqual(limit);
    }
    // What it is told besides the tools (R3-26, R3-28): the general part, and a role card with nothing people wrote in it.
    // Claude Code takes 4096 characters of a server's instructions; past that the card goes with a message (core/role.ts),
    // so AMO's own words leave room for theirs. Limits: measured 2026-12-07 plus about 5%, as above.
    const general = Buffer.byteLength(amoInstructions(service));
    expect.soft(general, "instructions").toBeLessThanOrEqual(3_900);
    for (const [name, s] of kinds) {
      const card = roleCard(service, s!.id);
      measured[`${name}：角色卡`] = Buffer.byteLength(card);
      expect.soft(Buffer.byteLength(card), `${name}: the role card`).toBeLessThanOrEqual(2_100);
      expect.soft(card.length, `${name}: the role card in characters`).toBeLessThanOrEqual(CLAUDE_INSTRUCTIONS_MAX / 2);
    }
    measured["instructions"] = general;
    measured["没有身份（全部）"] = bytes(await listFrom(createAmoMcpServer(service, null)));
    writeCoworkCards(store, {});
    // For plans/mcp-size.md (run with --reporter=verbose to read them).
    console.info(`AMO tools by kind of session (bytes): ${JSON.stringify(measured)}`);
  });
});
