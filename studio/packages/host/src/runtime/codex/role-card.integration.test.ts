import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { splitRoleUpdate, type SessionItem, type Task, type Workspace } from "@amo-studio/protocol";
import { defaultScript, MOCK_MODEL_CATALOG, mockCodexProvider, removeTempDir, startMockModel, type MockModelServer } from "@amo-studio/testkit";
import { DESK_TOOLS } from "../../features/desk/mcp.js";
import { roleCard } from "../../features/guide/role.js";
import { startHost, type RunningHost } from "../../host-process.js";
import { amoInstructions, CODEX_MCP_INSTRUCTIONS } from "../../mcp/instructions.js";
import { StaticCredentialReader } from "../credentials.js";

// R3-30 (2026-12-07): what a Codex session is really given of AMO — read from the requests the real app-server sends to the
// mock model. The models Codex has now keep MCP tools behind a search, and show 250 characters of a server's instructions.

const GENERAL = "AMO Studio: the workbench";
const GENERAL_END = "loads a group or calls one of its tools once.";
const CARD = "你在 AMO Studio 里的角色";
let root: string;
let mock: MockModelServer;
let host: RunningHost;
let ws: Workspace;

/** The mock model, its tools offered the way gpt-6's catalog has it. */
const boot = () =>
  startHost({
    dataDir: join(root, "data"),
    port: 0,
    profiles: [{ id: "codex-mock", label: "Mock", runtime: "codex", provider: "amo-mock", model: "mock-model", credentialId: "mock" }],
    credentials: new StaticCredentialReader({ mock: "mock-key" }),
    codexEnv: { CODEX_HOME: join(root, "codex-home") },
    providers: { "amo-mock": { ...mockCodexProvider(mock.baseUrl), catalog: join(root, "models.json").replaceAll("\\", "/") } },
  });
/** Studio and its app-servers closed and started again: every thread is loaded anew, the session's at once. */
const restart = async (id: string) => {
  await host.shutdown();
  host = await boot();
  await host.service.runtime.attachInfo(id);
};
const store = () => host.service.store;
const items = (id: string) => store().listItems(id);
const replies = (id: string) => items(id).filter((i) => i.type === "agent" && !i.streaming).length;
const lastSent = (id: string) => items(id).filter((i): i is Extract<SessionItem, { type: "user" }> => i.type === "user").at(-1)!.text;
const until = async (pred: () => boolean, label: string) => {
  const from = Date.now();
  while (!pred()) {
    if (Date.now() - from > 60_000) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};
const idle = (id: string) => store().getSession(id)!.status === "idle";
const start = async (task: Task, text: string) => {
  const s = await host.service.tasks.startSession({ taskId: task.id, topicId: null }, ws, { profileId: "codex-mock", text });
  await until(() => replies(s.id) > 0 && idle(s.id), `the reply to ${text}`);
  return s.id;
};
/** Sends a message; what Studio wrote after it. */
const send = async (id: string, text: string) => {
  const n = replies(id);
  await host.service.sessions.sendMessage(id, text);
  await until(() => replies(id) > n && idle(id), `the reply to ${text}`);
  return splitRoleUpdate(lastSent(id)).update;
};
const compact = async (id: string) => {
  const count = () => items(id).filter((i) => i.type === "compaction").length;
  const n = count();
  await host.service.runtime.runCommand!(id, "compact", "");
  await until(() => count() > n && idle(id), "the compaction");
};
/** What the model was last sent, as text (`role`: only the messages of that role). */
const input = (role?: string) => JSON.stringify((mock.requests.at(-1)!.body.input as Array<{ role?: string }>).filter((x) => !role || x.role === role)).replaceAll("\\n", "\n");
const times = (text: string, what: string) => text.split(what).length - 1;
/**
 * How often the last request has the general part's first and last words, and a role card; "developer": in its developer
 * messages (a compaction keeps the person's messages, with what Studio wrote after them).
 */
const given = (role?: string) => [GENERAL, GENERAL_END, CARD].map((w) => times(input(role), w));

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-codex-card-"));
  process.env.AMO_STUDIO_DESK_DIR = join(root, "AMO 工作台");
  for (const d of ["alpha", "codex-home"]) mkdirSync(join(root, d));
  const catalog = JSON.parse(readFileSync(MOCK_MODEL_CATALOG, "utf8")) as { models: object[] };
  writeFileSync(join(root, "models.json"), JSON.stringify({ models: catalog.models.map((m) => ({ ...m, supports_search_tool: true, tool_mode: "code_mode_only", use_responses_lite: true })) }));
  mock = await startMockModel({
    // [[look up]]: the AMO tools' descriptions, as a model looks them up.
    script: (req) => (req.lastUserText.includes("[[look up]]") && !req.afterToolOutput ? { kind: "custom_tool_call", name: "exec", input: "text(ALL_TOOLS.filter((t) => /amo/.test(t.name)).map((t) => t.name + t.description.slice(-400)).join(' | '))" } : defaultScript(req)),
  });
  host = await boot();
  ws = host.service.projects.addWorkspace({ path: join(root, "alpha") });
}, 60_000);

afterAll(async () => {
  await host?.shutdown();
  delete process.env.AMO_STUDIO_DESK_DIR;
  await mock?.close();
  if (root) removeTempDir(root);
}, 60_000);

describe("what a Codex session is told of AMO (R3-30)", () => {
  it("has the general part and its card once, from the start, also after a restart and a compaction", async () => {
    const task = store().createTask({ title: "普通任务", workspaceId: ws.id });
    const id = await start(task, "[[look up]]");
    expect(splitRoleUpdate(lastSent(id)).update).toBeNull();
    expect(input().includes(amoInstructions(host.service).split("\n")[0]!)).toBe(true);
    // The server's own line is shown whole; looked up, a tool's description has that line after it, not the general part.
    expect(input()).toContain(`mcp__amo: ${CODEX_MCP_INSTRUCTIONS}`);
    expect(input()).toContain("mcp__amo__amo_whoami");
    expect(given()).toEqual([1, 1, 1]);
    await restart(id);
    expect(await send(id, "go on")).toBeNull();
    expect(given()).toEqual([1, 1, 1]);
    await compact(id);
    expect(await send(id, "and on")).toBeNull();
    expect(given()).toEqual([1, 1, 1]);
  }, 180_000);

  it("gives a session from before both with its next message, once; after a compaction it has them again", async () => {
    const task = store().createTask({ title: "旧会话", workspaceId: ws.id });
    const id = await start(task, "old one");
    store().deleteKv(`role-card:${id}`);
    const update = await send(id, "go on");
    expect(update).toContain(amoInstructions(host.service));
    expect(update).toContain(roleCard(host.service, id));
    expect(await send(id, "and on")).toBeNull();
    // Its thread is still the one loaded without them, as far as Studio knows: a compaction lost them, whatever is loaded next.
    await compact(id);
    await restart(id);
    expect(await send(id, "compacted")).toContain(amoInstructions(host.service));
    await compact(id);
    expect(await send(id, "again")).toBeNull();
    expect(given("developer")).toEqual([1, 1, 1]);
  }, 180_000);

  it("gives a new 小队 领队 its card as one from the start, and its desk_* tools, those only (R5-6)", async () => {
    const service = host.service;
    service.config.updateSettings({ experimentalFeatures: ["desk"] });
    await service.desk.setup();
    const desk = () => DESK_TOOLS.filter((t) => input().includes(`mcp__amo__${t}`));
    const { session } = await service.desk.startSquadByPerson({ template: "通用小队", grants: ["session_start"], workspaceId: ws.id, session: { profileId: "codex-mock", text: "[[look up]]" } });
    await until(() => replies(session.id) > 0 && idle(session.id), "the 领队");
    expect(input("developer").includes(`${CARD}：小队领队`)).toBe(true);
    expect(given("developer")).toEqual([1, 1, 1]);
    expect(desk()).toEqual(["desk_session_start", "desk_tell", "desk_squad_update"]);
    await start(store().createTask({ title: "别的", workspaceId: ws.id }), "[[look up]]");
    expect(input().includes("mcp__amo__amo_whoami")).toBe(true);
    expect(desk()).toEqual([]);
    service.config.updateSettings({ experimentalFeatures: [] });
  }, 120_000);

  it("gives a branch its own card with its first message, and one compacted with an older card the new one", async () => {
    const task = store().createTask({ title: "原来的", workspaceId: ws.id });
    const id = await start(task, "first");
    const branch = await host.service.runtime.fork(id, {});
    const update = await send(branch.id, "try it");
    expect(update).toContain(roleCard(host.service, branch.id));
    expect(update).not.toContain(GENERAL);
    await compact(branch.id);
    expect(await send(branch.id, "on")).toBeNull();
    expect(input("developer")).toContain(`${CARD}：分支`);
    expect(given("developer")).toEqual([1, 1, 1]);
    // Told with a message what changed; the compaction writes the card its thread was loaded with.
    host.service.tasks.updateTask(task.id, { description: "新的说明" });
    expect(await send(id, "changed")).toContain("任务说明改成了：新的说明");
    await compact(id);
    const whole = await send(id, "what now");
    expect(whole).toContain(roleCard(host.service, id));
    expect(whole).not.toContain(GENERAL);
  }, 180_000);
});
