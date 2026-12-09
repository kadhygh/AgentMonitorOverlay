import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ModelProfile, Task } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { startHostServer, type HostServer } from "../http/server.js";
import { CodexRuntime } from "../runtime/codex/codex-runtime.js";
import { FakeServers } from "../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../service.js";
import { Store } from "../store/store.js";
import { McpIdentities, MCP_SESSION_HEADER } from "./identity.js";

// The AMO MCP over HTTP with the official MCP client: tools, read-only annotations, auth, and what each tool returns.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];
const TOKEN = "test-host-token";
const MCP_TOKEN = "test-mcp-token";
let root: string;
let store: Store;
let servers: FakeServers;
let http: HostServer;
let service: HostService;
let importTask: Task;
let configTask: Task;
let topicId: string;
let identities: McpIdentities;
let mainSessionId: string;
let configSessionId: string;

async function connect(token = TOKEN, sessionToken?: string): Promise<Client> {
  const client = new Client({ name: "amo-test", version: "0" });
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, ...(sessionToken ? { [MCP_SESSION_HEADER]: sessionToken } : {}) };
  await client.connect(new StreamableHTTPClientTransport(new URL(`${http.url}/mcp`), { requestInit: { headers } }));
  return client;
}
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
  return { ...r, data: r.isError ? null : JSON.parse(r.content.at(-1)!.text) };
};
/** A tool that answers in text (the role card, the guide). */
const text = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
  return { text: r.content[0]!.text, isError: r.isError === true };
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-mcp-"));
  mkdirSync(join(root, "alpha"));
  mkdirSync(join(root, "beta"));
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES);
  identities = new McpIdentities(store);
  http = await startHostServer({ service, token: TOKEN, mcpToken: MCP_TOKEN, mcpIdentities: identities });

  const alpha = service.projects.addWorkspace({ path: join(root, "alpha") });
  const beta = service.projects.addWorkspace({ path: join(root, "beta") });
  topicId = service.topics.createTopic({ title: "导入专题" }).id;
  importTask = store.createTask({ title: "导入重试", workspaceId: alpha.id, topicId });
  configTask = store.createTask({ title: "统一配置键", workspaceId: beta.id, topicId, column: "doing" });
  const main = store.createSession({ taskId: importTask.id, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "p-ds", workspaceId: alpha.id, title: "计划", status: "awaiting-approval", writer: "workbench", runtimeRef: "t1" });
  mainSessionId = main.id;
  store.createSession({ taskId: importTask.id, topicId: null, parentId: main.id, kind: "fork", runtime: "codex", profileId: "p-ds", workspaceId: alpha.id, title: "退避方案", status: "idle", writer: "workbench", runtimeRef: "t2" });
  store.appendItem({ id: "i1", sessionId: main.id, createdAt: new Date().toISOString(), type: "agent", markdown: "x".repeat(400), streaming: false });
  configSessionId = store.createSession({ taskId: configTask.id, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "p-ds", workspaceId: beta.id, title: "", status: "idle", writer: "workbench", runtimeRef: "t3" }).id;
  const canvas = service.canvases.canvas(topicId);
  service.canvases.saveCanvas(topicId, {
    ...canvas,
    groups: [{ id: "g1", title: "导入", workspaceId: alpha.id, rect: { x: 0, y: 0, w: 400, h: 300 } }],
    nodes: [
      { id: "n1", kind: "task", taskId: importTask.id, groupId: "g1", pos: { x: 10, y: 40 } },
      { id: "n2", kind: "task", taskId: configTask.id, groupId: null, pos: { x: 600, y: 40 } },
    ],
    edges: [{ id: "e1", kind: "depends", from: configTask.id, to: importTask.id }],
  });
});

afterAll(async () => {
  await http?.close();
  await servers?.close();
  store?.close();
  if (root) removeTempDir(root);
});

describe("AMO MCP", () => {
  it("lists every tool to a caller it cannot tell (twenty-two read-only, fifty-one that write; amo_tools in, cowork_conclude out 2026-11-26; cowork_start in 2026-11-26; window_* in 2026-12-03)", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "amo_guide", "amo_tools", "amo_whoami", "board_list", "canvas_callout", "canvas_callout_close", "canvas_color", "canvas_depend", "canvas_group_create", "canvas_item_update", "canvas_items_post", "canvas_place", "canvas_read", "checklist_check", "cowork_ask", "cowork_board", "cowork_mark", "cowork_matter", "cowork_note", "cowork_post", "cowork_read", "cowork_retract", "cowork_start", "decision_request", "duty_list", "duty_save", "duty_stop", "handoff_submit", "issue_get", "issue_list", "issue_released", "issue_reply", "issue_update", "list_file_marks",
      "mailbox_mark", "mailbox_send", "mcp_server_list", "mcp_server_save", "project_add", "project_context", "project_group_delete", "project_group_save", "project_remove", "prompt_template_delete", "prompt_template_list", "prompt_template_save", "review_open", "session_archive", "session_rename", "session_send", "session_start", "session_tree", "task_describe", "task_get", "task_message", "task_note_add", "task_plan_propose", "task_rename", "team_ask", "team_done", "team_file_get", "team_followup", "team_members", "team_session", "team_sessions", "topic_doc_write", "topic_docs", "topic_get", "topic_list", "view_open", "window_close", "window_list", "window_open",
    ]);
    expect(tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name).sort()).toEqual([
      "amo_guide", "amo_whoami", "board_list", "canvas_read", "cowork_read", "duty_list", "issue_get", "issue_list", "list_file_marks", "mcp_server_list", "project_context", "prompt_template_list", "session_tree", "task_get", "team_file_get", "team_members", "team_session", "team_sessions", "topic_docs", "topic_get", "topic_list", "window_list",
    ]);
    await client.close();
  });

  it("turns off only features that exist; 扩展包 (removed 2026-10-31) left in the settings is ignored", async () => {
    expect(() => service.config.updateSettings({ disabledFeatures: ["nope"] })).toThrow(/disabledFeatures/);
    expect(() => service.config.updateSettings({ disabledFeatures: ["packs"] })).toThrow(/disabledFeatures/);
    store.setKv("settings:disabled-features", JSON.stringify(["packs", "planning"]));
    expect(service.config.disabledFeatures()).toEqual(["planning"]);
    const client = await connect();
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("board_list");
    await client.close();
    expect(service.config.updateSettings({ disabledFeatures: [] }).disabledFeatures).toEqual([]);
  });

  it("测试功能 are off until turned on, and only ones that exist", () => {
    expect(service.config.settings().experimentalFeatures).toEqual([]);
    expect(() => service.config.updateSettings({ experimentalFeatures: ["nope"] })).toThrow(/experimentalFeatures/);
    expect(() => service.config.updateSettings({ experimentalFeatures: "whiteboard" })).toThrow(/experimentalFeatures/);
    expect(service.config.updateSettings({ experimentalFeatures: ["whiteboard", "whiteboard"] }).experimentalFeatures).toEqual(["whiteboard"]);
    // Kept in the list's order whatever order it was sent in.
    expect(service.config.updateSettings({ experimentalFeatures: ["typing-hold", "whiteboard"] }).experimentalFeatures).toEqual(["whiteboard", "typing-hold"]);
    expect(service.config.updateSettings({ experimentalFeatures: ["whiteboard"] }).experimentalFeatures).toEqual(["whiteboard"]);
    // One that was taken out again is ignored when read back (全景 and 脉络 went in R5-23).
    store.setKv("settings:experimental-features", JSON.stringify(["gone", "panorama", "tracks", "whiteboard"]));
    expect(service.config.experimentalFeatures()).toEqual(["whiteboard"]);
    expect(service.config.updateSettings({ experimentalFeatures: [] }).experimentalFeatures).toEqual([]);
  });

  it("opens a file for the identified caller's project and directs comments back to that caller", async () => {
    service.liveWindows = 1;
    const file = "review me.ts";
    writeFileSync(join(root, "alpha", file), "first\nsecond\n");
    const client = await connect(MCP_TOKEN, identities.tokenFor(mainSessionId));
    const anonymous = await connect(MCP_TOKEN);
    try {
      expect((await call(anonymous, "review_open", { mode: "file", file })).isError).toBe(true);
      const r = await call(client, "review_open", { mode: "file", file, line: 2 });
      expect(r.isError).not.toBe(true);
      // One file to look at becomes a 查看包 (2026-10-23): the line is its first mark.
      expect(service.viewPacks.get(r.data.packId)).toMatchObject({ workspaceId: importTask.workspaceId, sessionId: mainSessionId, items: [{ kind: "file", path: file, highlights: [{ line: 2, note: "" }] }] });
      writeFileSync(join(root, "beta", file), "other project\n");
      const other = await call(client, "review_open", { workspaceId: configTask.workspaceId, mode: "file", file });
      expect(service.viewPacks.get(other.data.packId)).toMatchObject({ workspaceId: configTask.workspaceId, sessionId: mainSessionId });
      const missing = await call(client, "review_open", { mode: "file", file: "missing.txt" });
      expect(missing.isError).toBe(true);
      expect(missing.content[0]!.text).toContain("not found");
      service.liveWindows = 0;
      expect((await call(client, "review_open", { mode: "file", file })).content[0]!.text).toContain("窗口没有打开");
    } finally {
      service.liveWindows = 0;
      await client.close();
      await anonymous.close();
    }
  });

  it("writes only for an identified caller, and only to the caller's own task", async () => {
    const anonymous = await connect(MCP_TOKEN);
    const refused = await call(anonymous, "task_note_add", { text: "x" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/没有 AMO 会话身份/);
    await anonymous.close();
    expect((await call(await connect(MCP_TOKEN, "not-a-session-token"), "task_note_add", { text: "x" })).isError).toBe(true);

    const token = identities.tokenFor(mainSessionId);
    expect(identities.tokenFor(mainSessionId)).toBe(token);
    expect(identities.sessionFor(token)).toBe(mainSessionId);
    const client = await connect(MCP_TOKEN, token);
    const note = (await call(client, "task_note_add", { text: "重试已加上，还差测试" })).data;
    expect(note).toMatchObject({ taskId: importTask.id, sessionId: mainSessionId, kind: "progress" });
    const handoff = (await call(client, "handoff_submit", { summary: "交接：importer.ts 已改，测试在 tests/import" })).data;
    expect(handoff).toMatchObject({ taskId: importTask.id, kind: "handoff" });
    expect((await call(client, "task_note_add", { text: " " })).isError).toBe(true);
    expect(service.collab.taskNotes(importTask.id).map((n) => n.kind)).toEqual(["progress", "handoff"]);
    expect(service.collab.taskNotes(configTask.id)).toEqual([]);
    await client.close();
  });

  // 2026-11-25 (plans/mail-release.md): mailbox_read is gone — messages go into the conversation by themselves; what is
  // left of it is marking (mailbox_mark, as cowork_mark) and 待你处理.
  it("sends mail to another session or task; the recipient marks it 处理了 with mailbox_mark and sees what is left", async () => {
    const sender = await connect(MCP_TOKEN, identities.tokenFor(mainSessionId));
    // The receiving session says 先问: what is sent waits for the person (to the session, or to its task).
    service.sessions.setAskFirst(configSessionId, true);
    expect((await call(sender, "mailbox_send", { toSessionId: configSessionId, text: "导入接口改好了" })).data).toMatchObject({ seq: 1, matter: "事项 1「导入接口改好了」", to: { kind: "session", sessionId: configSessionId }, state: "waiting for the person" });
    expect((await call(sender, "mailbox_send", { toTaskId: configTask.id, text: "记得同步配置键" })).data).toMatchObject({ to: { kind: "task" }, state: "waiting for the person" });
    expect((await call(sender, "mailbox_send", { text: "nobody" })).isError).toBe(true);
    expect((await call(sender, "mailbox_send", { toSessionId: mainSessionId, text: "me" })).isError).toBe(true);
    // sent: its own still queued.
    expect(((await call(sender, "mailbox_mark", { sent: true })).data as { queued: Array<{ seq: number }> }).queued.map((m) => m.seq)).toEqual([1, 2]);
    // Not the sender's to mark.
    expect((await call(sender, "mailbox_mark", { seqs: ["#1"] })).isError).toBe(true);
    await sender.close();

    const reader = await connect(MCP_TOKEN, identities.tokenFor(configSessionId));
    // Without seqs or matter: only what is still 待你处理.
    const left = (await call(reader, "mailbox_mark")).data as { pending: Array<{ seq?: number }>; marked?: unknown };
    expect(left.pending.map((p) => p.seq).sort()).toEqual([1, 2]);
    expect(left.marked).toBeUndefined();
    expect((await call(reader, "mailbox_mark", { seqs: ["#1", 2] })).data).toMatchObject({ marked: ["#1", "#2"], mark: "handled", pending: [] });
    expect(service.collab.mail({ forTaskId: configTask.id }).map((m) => m.receipts?.[0]?.state)).toEqual(["handled", "handled"]);
    expect((await call(reader, "mailbox_mark", { seqs: [99] })).isError).toBe(true);
    expect((await call(reader, "mailbox_mark", { matter: "事项 1", mark: "done" })).isError).toBe(true);
    await reader.close();
  });

  it("opens /mcp, and only /mcp, with the MCP token", async () => {
    const client = await connect(MCP_TOKEN);
    expect((await client.listTools()).tools).toHaveLength(73);
    await client.close();
    const res = await fetch(`${http.url}/api/state`, { headers: { authorization: `Bearer ${MCP_TOKEN}`, connection: "close" } });
    expect(res.status).toBe(401);
  });

  it("needs the Host token", async () => {
    await expect(connect("wrong")).rejects.toThrow();
    const res = await fetch(`${http.url}/mcp`, { method: "POST", headers: { "content-type": "application/json", connection: "close" }, body: "{}" });
    expect(res.status).toBe(401);
  });

  it("reads the board, a task, its session tree, the workspaces and the canvas", async () => {
    const client = await connect();
    const board = await call(client, "board_list");
    expect(board.data.tasks.map((t: { title: string; status: string | null; workspace: string }) => [t.title, t.status, t.workspace]).sort()).toEqual([
      ["导入重试", "awaiting-approval", "alpha"],
      ["统一配置键", "idle", "beta"],
    ]);
    expect((await call(client, "board_list", { workspace: "beta" })).data.tasks.map((t: { title: string }) => t.title)).toEqual(["统一配置键"]);
    expect((await call(client, "board_list", { column: "doing" })).data.tasks.map((t: { title: string }) => t.title)).toEqual(["统一配置键"]);

    const task = (await call(client, "task_get", { taskId: importTask.id })).data;
    expect(task).toMatchObject({ title: "导入重试", canvasGroup: "导入", dependsOn: [{ id: configTask.id, title: "统一配置键" }], dependents: [] });
    expect(task.sessions).toHaveLength(2);

    const tree = (await call(client, "session_tree", { taskId: importTask.id })).data;
    expect(tree.sessions).toHaveLength(1);
    expect(tree.sessions[0]).toMatchObject({ kind: "main", title: "计划", model: "Codex · DS", workspace: "alpha" });
    expect(tree.sessions[0].lastReply).toHaveLength(301); // 300 characters and an ellipsis, never the full transcript
    expect(tree.sessions[0].children[0]).toMatchObject({ kind: "fork", title: "退避方案" });

    const ctx = (await call(client, "project_context")).data;
    expect(ctx.workspaces.map((w: { name: string; openTasks: number }) => [w.name, w.openTasks])).toEqual([
      ["alpha", 1],
      ["beta", 1],
    ]);
    expect((await call(client, "project_context", { workspace: "alpha" })).data.openTasks.map((t: { title: string }) => t.title)).toEqual(["导入重试"]);

    // Without a caller there is no "own topic": the topic is named.
    expect((await call(client, "canvas_read")).isError).toBe(true);
    const topics = (await call(client, "topic_list")).data;
    expect(topics.topics).toEqual([expect.objectContaining({ title: "导入专题", projects: ["alpha", "beta"], openTasks: 2, sessions: 0 })]);
    const topic = (await call(client, "topic_get", { topic: "导入专题" })).data;
    expect(topic.tasks.map((t: { title: string }) => t.title).sort()).toEqual(["导入重试", "统一配置键"]);
    expect(topic.canvas).toContain("分组「导入」");
    const canvas = (await client.callTool({ name: "canvas_read", arguments: { topic: "导入专题" } })) as { content: Array<{ text: string }> };
    expect(canvas.content[0]!.text).toContain("分组「导入」（工作区 alpha）");
    expect(JSON.parse(canvas.content[1]!.text).dependencies).toEqual([{ from: configTask.id, to: importTask.id }]);
    expect(canvas.content[1]!.text).not.toMatch(/"pos"|"rect"/);
    await client.close();
  });

  it("keeps the person's prompt templates when asked, and ticks the caller's own checklist", async () => {
    const alpha = store.listWorkspaces().find((w) => w.name === "alpha")!;
    const client = await connect(MCP_TOKEN, identities.tokenFor(mainSessionId));
    const saved = (await call(client, "prompt_template_save", { title: "每日巡检", body: "看一遍昨天的提交\n列出风险", workspace: "alpha" })).data as { id: string };
    expect(saved).toMatchObject({ title: "每日巡检", body: "看一遍昨天的提交\n列出风险", project: "alpha", by: "AI" });
    expect(service.promptTemplates.list()[0]).toMatchObject({ id: saved.id, workspaceId: alpha.id, by: "agent" });
    service.promptTemplates.create({ title: "全局的", body: "x" });
    expect(((await call(client, "prompt_template_list", { workspace: "alpha" })).data as Array<{ title: string; by: string }>).map((t) => [t.title, t.by])).toEqual([["全局的", "人"], ["每日巡检", "AI"]]);
    expect((await call(client, "prompt_template_save", { id: saved.id, workspace: "all" })).data).toMatchObject({ project: "全局" });
    const unknown = await call(client, "prompt_template_save", { title: "x", body: "y", workspace: "nope" });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toBe("没有叫 nope 的项目");
    expect((await call(client, "prompt_template_delete", { id: saved.id })).data).toMatchObject({ removed: { title: "每日巡检" } });
    expect(service.promptTemplates.list().map((t) => t.title)).toEqual(["全局的"]);

    // A checklist on the caller's task (older tasks have them from 扩展包 templates): task_get shows it, checklist_check ticks it.
    for (const [position, text] of ["读规范", "实现"].entries()) {
      store.putChecklistItem({ id: `chk-${position}`, taskId: importTask.id, position, text, done: false, doneBySessionId: null, doneAt: null, source: "demo/t" });
    }
    store.putChecklistItem({ id: "chk-other", taskId: configTask.id, position: 0, text: "别人的", done: false, doneBySessionId: null, doneAt: null, source: "demo/t" });
    expect((await call(client, "checklist_check", { itemId: "chk-0" })).data).toEqual({ id: "chk-0", text: "读规范", done: true });
    const task = (await call(client, "task_get", { taskId: importTask.id })).data as { checklist: unknown };
    expect(task.checklist).toEqual([{ id: "chk-0", text: "读规范", done: true, by: "计划" }, { id: "chk-1", text: "实现", done: false }]);
    expect((await call(client, "checklist_check", { itemId: "chk-0", done: false })).data).toMatchObject({ done: false });
    const refused = await call(client, "checklist_check", { itemId: "chk-other" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toBe("a session can only tick its own task's checklist");
    await client.close();
  });

  it("offers schedule_propose only to the scheduler's sessions", async () => {
    const alpha = store.listWorkspaces().find((w) => w.name === "alpha")!;
    const scheduler = service.planning.schedulerTask();
    const round = store.createSession({ taskId: scheduler.id, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "p-ds", workspaceId: alpha.id, title: "调度", status: "idle", writer: "workbench", runtimeRef: "t-sched" });
    const todo = service.planning.addTodo({ text: "统一掉落表格式", workspaceId: alpha.id });

    const normal = await connect(MCP_TOKEN, identities.tokenFor(mainSessionId));
    expect((await normal.listTools()).tools.map((t) => t.name)).not.toContain("schedule_propose");
    await normal.close();

    const client = await connect(MCP_TOKEN, identities.tokenFor(round.id));
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("schedule_propose");
    const made = (await call(client, "schedule_propose", { todoId: todo.id, profileId: "p-ds", prompt: "统一 drops.json", reason: "alpha 空闲" })).data;
    expect(made).toMatchObject({ state: "pending" });
    expect(service.planning.proposals({ state: "pending" })).toMatchObject([{ todoId: todo.id, sessionId: round.id, workspaceId: alpha.id, reason: "alpha 空闲" }]);
    const again = await call(client, "schedule_propose", { todoId: todo.id, profileId: "p-ds", prompt: "再来" });
    expect(again.isError).toBe(true);
    expect(again.content[0]!.text).toBe("this todo already has a pending proposal");
    await client.close();
  });

  it("asks the person for a decision; the answer comes back as a message from the person", async () => {
    const client = await connect(MCP_TOKEN, identities.tokenFor(mainSessionId));
    const asked = (await call(client, "decision_request", { question: "重试几次？", options: ["3 次", "5 次"] })).data;
    expect(asked).toMatchObject({ state: "open" });
    expect(service.collab.decisions({ state: "open" })).toMatchObject([{ id: asked.id, sessionId: mainSessionId, taskId: importTask.id, options: ["3 次", "5 次"] }]);
    expect((await call(client, "decision_request", { question: " " })).isError).toBe(true);
    const answered = service.collab.answerDecision(asked.id, "3 次");
    expect(service.store.getMail(answered.mailId!)).toMatchObject({ text: "针对你的问题「重试几次？」，我的决定：3 次", fromSessionId: null, via: "answer" });
    await client.close();
  });

  it("arranges the canvas for an identified caller: groups, dependencies, placement", async () => {
    const client = await connect(MCP_TOKEN, identities.tokenFor(mainSessionId));
    const made = (await call(client, "canvas_group_create", { title: "配置", workspace: "beta" })).data as { groupId: string };
    expect((await call(client, "canvas_group_create", { title: "x", workspace: "nope" })).isError).toBe(true);
    // configTask already depends on nothing; importTask depends on configTask (seeded), so the reverse would cycle.
    expect((await call(client, "canvas_depend", { fromTaskId: importTask.id, toTaskId: configTask.id })).content[0]!.text).toMatch(/cycle/);
    expect((await call(client, "canvas_place", { taskId: configTask.id, groupId: made.groupId })).data).toMatchObject({ groupId: made.groupId });
    const canvas = service.canvases.canvas(topicId);
    expect(canvas.groups.find((g) => g.id === made.groupId)).toMatchObject({ title: "配置", workspaceId: expect.any(String) });
    expect(canvas.nodes.find((n) => n.kind === "task" && n.taskId === configTask.id)).toMatchObject({ groupId: made.groupId });
    await client.close();
    const anonymous = await connect(MCP_TOKEN);
    expect((await call(anonymous, "canvas_group_create", { title: "y" })).isError).toBe(true);
    await anonymous.close();
  });

  it("describes tasks and marks the canvas with colours, within the caller's topic (2026-10-17)", async () => {
    const client = await connect(MCP_TOKEN, identities.tokenFor(mainSessionId));
    // Its own task by default, another task of its topic by id.
    expect((await call(client, "task_describe", { description: "  导入失败时重试三次  " })).data).toMatchObject({ taskId: importTask.id, description: "导入失败时重试三次" });
    expect((await call(client, "task_describe", { taskId: configTask.id, description: "对齐配置键" })).data).toMatchObject({ taskId: configTask.id });
    expect(service.store.getTask(configTask.id)?.description).toBe("对齐配置键");
    expect((await call(client, "task_describe", { taskId: "nope", description: "x" })).isError).toBe(true);
    // task_rename (2026-11-11): the same tasks; an empty name is refused.
    expect((await call(client, "task_rename", { title: "  AMO维护 · 第 12 轮  " })).data).toMatchObject({ taskId: importTask.id, title: "AMO维护 · 第 12 轮" });
    expect((await call(client, "task_rename", { taskId: configTask.id, title: "对齐配置" })).data).toMatchObject({ taskId: configTask.id, title: "对齐配置" });
    expect((await call(client, "task_rename", { taskId: "nope", title: "x" })).isError).toBe(true);
    expect((await call(client, "task_rename", { title: " " })).isError).toBe(true);
    // session_rename: not a session this one started (its own name is tested in peer.test.ts — the fake thread here is not loaded).
    expect((await call(client, "session_rename", { sessionId: configSessionId, title: "x" })).isError).toBe(true);
    // The names back: the tests below read them.
    service.tasks.updateTask(importTask.id, { title: "导入重试" });
    service.tasks.updateTask(configTask.id, { title: "统一配置键" });
    // Colours: a task card, then off again; an unknown target is refused.
    service.canvases.canvasPlaceTask(importTask.id, null);
    expect((await call(client, "canvas_color", { target: importTask.id, color: "red" })).data).toMatchObject({ color: "red" });
    expect(service.canvases.canvas(topicId).nodes.find((n) => n.kind === "task" && n.taskId === importTask.id)).toMatchObject({ color: "red" });
    const outline = (await call(client, "canvas_read")).content[0]!.text;
    expect(outline).toContain("【红】");
    expect(outline).toContain("说明：导入失败时重试三次");
    await call(client, "canvas_color", { target: importTask.id, color: "none" });
    expect(service.canvases.canvas(topicId).nodes.find((n) => n.kind === "task" && n.taskId === importTask.id)).not.toHaveProperty("color");
    expect((await call(client, "canvas_color", { target: "nope", color: "blue" })).isError).toBe(true);
    // Both run without asking (their changes are marks and text on the caller's own topic).
    const tools = (await client.listTools()).tools;
    expect(tools.find((t) => t.name === "task_describe")?.annotations?.readOnlyHint).toBe(false);
    await client.close();
  });

  it("tells a session its role; a 主控 writes the topic's documents, which every session reads (stage 16)", async () => {
    const client = await connect(MCP_TOKEN, identities.tokenFor(mainSessionId));
    const card = (await text(client, "amo_whoami")).text;
    expect(card).toContain("你在 AMO Studio 里的角色：执行");
    expect(card).toContain("导入重试");
    expect(card).toContain("专题：导入专题");
    expect(card).toContain("专题的主控：还没有");
    expect((await text(client, "amo_guide", { section: "lead" })).text).toContain("# 主控");
    expect((await text(client, "amo_guide")).text).toContain("可选的 section");
    // Not the 主控 yet: refused, with what to do instead.
    const refused = await call(client, "topic_doc_write", { title: "迁移计划", body: "先导入" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("只有主控");
    service.tasks.updateTask(importTask.id, { lead: true });
    expect((await text(client, "amo_whoami")).text).toContain("角色：主控");
    const doc = (await call(client, "topic_doc_write", { title: "迁移计划", body: "1. 先导入\n2. 再统一配置键" })).data as { id: string };
    await call(client, "topic_doc_write", { docId: doc.id, body: "1. 先导入（已完成）" });
    const listed = (await call(client, "topic_docs")).data as { docs: Array<{ id: string; title: string }> };
    expect(listed.docs).toMatchObject([{ id: doc.id, title: "迁移计划" }]);
    expect((await call(client, "topic_docs", { docId: doc.id })).data).toMatchObject({ title: "迁移计划", body: "1. 先导入（已完成）" });
    expect((await text(client, "amo_whoami")).text).toContain("「迁移计划」");
    service.tasks.updateTask(importTask.id, { lead: false });
    await client.close();
    // Without an identity: no role card.
    const anonymous = await connect(MCP_TOKEN);
    expect((await text(anonymous, "amo_whoami")).isError).toBe(true);
    await anonymous.close();
  });

  it("answers an unknown id with a readable tool error", async () => {
    const client = await connect();
    const r = await call(client, "task_get", { taskId: "nope" });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toBe("task nope not found");
    await client.close();
  });
});
