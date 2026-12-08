import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ModelProfile, SessionItem, Workspace } from "@amo-studio/protocol";
import { DEMO_FILE, DEMO_FILE_TEXT, TINY_PNG_BASE64, mockCodexProvider, removeTempDir, startMockModel, type MockModelServer } from "@amo-studio/testkit";
import { Store } from "../../store/store.js";
import { StaticCredentialReader } from "../credentials.js";
import { RecordInUse } from "../runtime.js";
import { CodexRuntime } from "./codex-runtime.js";
import { CodexServerManager } from "./server-manager.js";

// Integration: Store + CodexServerManager + CodexRuntime against the real `codex app-server` (npm CLI) and the mock
// model. Covers start, approval, fork, archive, server crash and a Host restart. No model budget.

const PROFILES: ModelProfile[] = [
  { id: "codex-mock", label: "Mock", runtime: "codex", provider: "amo-mock", model: "mock-model", credentialId: "mock" },
];
const root = mkdtempSync(join(tmpdir(), "amo-studio-test-runtime-"));
const dataDir = join(root, "data");
const dbPath = join(dataDir, "studio.db");
const wsDir = join(root, "workspace");
mkdirSync(join(root, "codex-home"), { recursive: true });
mkdirSync(wsDir, { recursive: true });

let mock: MockModelServer;

interface Host {
  store: Store;
  manager: CodexServerManager;
  runtime: CodexRuntime;
}
const hosts: Host[] = [];

function startHost(): Host {
  const store = new Store(dbPath);
  const manager = new CodexServerManager({
    dataDir,
    profiles: PROFILES,
    credentials: new StaticCredentialReader({ mock: "mock-key" }),
    cwd: root,
    env: { CODEX_HOME: join(root, "codex-home"), AMO_STUDIO_MCP_TOKEN: "mcp-token-in-server-env" },
    providers: { "amo-mock": mockCodexProvider(mock.baseUrl) },
    portRange: [47930, 47939],
    backoffMs: { first: 200, max: 1000 },
  });
  const runtime = new CodexRuntime({ store, servers: manager, profiles: PROFILES, approvalPolicy: "untrusted", sandbox: "read-only" });
  const host = { store, manager, runtime };
  hosts.push(host);
  return host;
}

const until = async (pred: () => boolean, label: string, timeoutMs = 30_000) => {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

beforeAll(async () => {
  mock = await startMockModel();
});

// 60 s, not vitest's 10 (2026-11-06, 自动打包 Studio 0.9.49 failed on it): the hosts' app-servers are stopped one
// after another, each waiting up to 5 s for its process tree to go, which a busy machine runs into.
afterAll(async () => {
  for (const h of hosts) {
    await h.manager.stopAll();
    h.store.close();
  }
  await mock.close();
  removeTempDir(root);
}, 60_000);

describe("Codex runtime against the real app-server", () => {
  let host: Host;
  let workspace: Workspace;
  let taskId: string;
  let mainId: string;

  const items = (id: string) => host.store.listItems(id);
  const lastAgent = (id: string) => items(id).filter((i): i is Extract<SessionItem, { type: "agent" }> => i.type === "agent").at(-1);
  const status = (id: string) => host.store.getSession(id)!.status;
  const settled = (id: string) => () => status(id) === "idle" && !items(id).some((i) => i.type === "agent" && i.streaming);

  it("starts a session and gets the streamed reply", async () => {
    host = startHost();
    workspace = host.store.addWorkspace({ path: wsDir, name: "workspace" });
    taskId = host.store.createTask({ title: "integration", workspaceId: workspace.id }).id;
    const s = await host.runtime.startSession({ taskId, topicId: null, profileId: "codex-mock", workspace, text: "hello" });
    mainId = s.id;
    // A new session is idle before its first turn starts, so wait for the reply itself.
    await until(() => lastAgent(mainId)?.markdown === "MOCK: hello" && settled(mainId)(), "first reply");
    expect(items(mainId).map((i) => i.type)).toEqual(["turn", "user", "agent"]);
    // The turn item ties the items together and records how the turn went and what it used.
    const turn = items(mainId)[0] as Extract<SessionItem, { type: "turn" }>;
    expect(turn).toMatchObject({ state: "completed", usage: { input: expect.any(Number), output: expect.any(Number) } });
    expect(turn.endedAt).toBeTruthy();
    expect(items(mainId).every((i) => i.raw?.turnId === turn.turnId)).toBe(true);
  }, 60_000);

  it("sends a pasted image to the model and shows it on the person's message", async () => {
    const id = "att-00000000-0000-4000-8000-000000000001";
    const path = join(dataDir, "attachments", `${id}.png`);
    mkdirSync(join(dataDir, "attachments"), { recursive: true });
    writeFileSync(path, Buffer.from(TINY_PNG_BASE64, "base64"));
    await host.runtime.sendMessage(mainId, "what is this", [{ id, name: "dot.png", mime: "image/png", size: 68, path, createdAt: "" }]);
    await until(() => lastAgent(mainId)?.markdown === "MOCK: what is this [images: 1]" && settled(mainId)(), "reply about the image");
    expect(items(mainId).filter((i) => i.type === "user").at(-1)).toMatchObject({ text: "what is this", images: [{ id, path }] });
    // Codex read the file itself and sent it to the model inline.
    expect(JSON.stringify(mock.requests.at(-1)!.body)).toContain("data:image/png;base64,");
  }, 60_000);

  it("routes a command approval and records the tool result", async () => {
    await host.runtime.sendMessage(mainId, "[[shell: cmd /c echo studio-approval]]");
    await until(() => status(mainId) === "awaiting-approval", "approval");
    const approval = items(mainId).find((i): i is Extract<SessionItem, { type: "approval" }> => i.type === "approval")!;
    expect(approval.state).toBe("pending");
    await host.runtime.respondApproval(mainId, approval.approvalId, "accept");
    await until(settled(mainId), "after approval");
    const tool = items(mainId).find((i) => i.type === "tool");
    expect(tool).toMatchObject({ name: "shell", status: "completed" });
    expect((tool as { detail?: string }).detail).toContain("studio-approval");
    expect(lastAgent(mainId)!.markdown).toBe("MOCK-DONE");
  }, 60_000);

  it("keeps the provider key and the MCP token out of the agent's commands", async () => {
    const before = items(mainId).filter((i) => i.type === "tool").length;
    // Only the variables in question: a full listing would be cut to its last 4000 characters.
    await host.runtime.sendMessage(mainId, "[[shell: cmd /c echo K=%AMO_MOCK_API_KEY% M=%AMO_STUDIO_MCP_TOKEN% E=%PATHEXT%]]");
    await until(() => status(mainId) === "awaiting-approval", "approval");
    const approval = items(mainId).filter((i): i is Extract<SessionItem, { type: "approval" }> => i.type === "approval").at(-1)!;
    await host.runtime.respondApproval(mainId, approval.approvalId, "accept");
    await until(settled(mainId), "after approval");
    const tool = items(mainId).filter((i) => i.type === "tool")[before] as { detail?: string };
    expect(tool.detail).toMatch(/E=\.COM/i); // the command really ran and expanded variables
    expect(tool.detail).not.toContain("mock-key");
    expect(tool.detail).not.toContain("mcp-token-in-server-env");
  }, 60_000);

  it("shows a working turn: thinking, reading, editing, running a check, answering", async () => {
    writeFileSync(join(wsDir, DEMO_FILE), DEMO_FILE_TEXT);
    const before = items(mainId).length;
    await host.runtime.sendMessage(mainId, "[[demo]] 给导入器加上重试");
    // Approve whatever the turn asks for until it is done.
    const start = Date.now();
    for (;;) {
      if (Date.now() - start > 60_000) throw new Error("demo turn did not finish");
      const pending = items(mainId).find((i): i is Extract<SessionItem, { type: "approval" }> => i.type === "approval" && i.state === "pending");
      if (pending) await host.runtime.respondApproval(mainId, pending.approvalId, "accept");
      const turn = items(mainId).slice(before).find((i) => i.type === "turn");
      if (turn?.type === "turn" && turn.state !== "running" && settled(mainId)()) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const added = items(mainId).slice(before);
    const thinking = added.filter((i): i is Extract<SessionItem, { type: "reasoning" }> => i.type === "reasoning");
    expect(thinking.length).toBeGreaterThan(0);
    expect(thinking[0]!.text).toContain("importer.py");
    expect(thinking.every((t) => !t.streaming && typeof t.durationMs === "number")).toBe(true);
    const tools = added.filter((i): i is Extract<SessionItem, { type: "tool" }> => i.type === "tool");
    expect(tools.find((t) => t.kind === "read")).toMatchObject({ summary: DEMO_FILE, status: "completed" });
    const edit = tools.find((t) => t.kind === "edit")!;
    expect(edit.files?.[0]).toMatchObject({ path: DEMO_FILE, change: "update" });
    expect(edit.files![0]!.added).toBeGreaterThan(5);
    expect(tools.find((t) => t.kind === "command")).toMatchObject({ exitCode: 0, status: "completed" });
    expect(lastAgent(mainId)!.markdown).toContain("| `retries` | 3 |");
  }, 90_000);

  it("lists the profile's models with their efforts, and switches effort and permissions per session", async () => {
    const choices = await host.runtime.choices("codex-mock");
    const mockModel = choices.models.find((m) => m.id === "mock-model")!;
    expect(mockModel.efforts).toEqual(expect.arrayContaining(["low", "high", "max"]));
    expect(choices.permissions.map((p) => p.id)).toEqual(["ask", "auto-review", "on-request", "full-auto", "workspace-write", "read-only"]);

    // The runtime here is fixed to untrusted/read-only by the test setup, so only model and effort are checked against
    // the requests; the permission mapping itself is covered by the unit tests.
    await host.runtime.setOptions(mainId, { model: "mock-model", effort: "max" });
    expect(host.store.getSession(mainId)!.options).toEqual({ model: "mock-model", effort: "max" });
    const before = mock.requests.length;
    await host.runtime.sendMessage(mainId, "effort check");
    await until(() => lastAgent(mainId)?.markdown === "MOCK: effort check" && settled(mainId)(), "reply");
    const body = mock.requests[before]!.body as { model?: string; reasoning?: { effort?: string } };
    expect(body.model).toBe("mock-model");
    expect(body.reasoning?.effort).toBe("max");

    await host.runtime.setOptions(mainId, { effort: "low" });
    const next = mock.requests.length;
    await host.runtime.sendMessage(mainId, "effort low");
    await until(() => lastAgent(mainId)?.markdown === "MOCK: effort low" && settled(mainId)(), "reply");
    expect((mock.requests[next]!.body as { reasoning?: { effort?: string } }).reasoning?.effort).toBe("low");
  }, 60_000);

  it("forks on the same provider and keeps context", async () => {
    const fork = await host.runtime.fork(mainId);
    expect(fork).toMatchObject({ kind: "fork", parentId: mainId });
    expect(host.store.listSessions({ taskId }).filter((s) => s.kind === "fork")).toHaveLength(1);
    await host.runtime.sendMessage(fork.id, "in the fork");
    await until(() => lastAgent(fork.id)?.markdown === "MOCK: in the fork", "fork reply");
    expect(items(fork.id).some((i) => i.type === "notice")).toBe(false);
  }, 60_000);

  it("recovers after the app-server crashes", async () => {
    const ready = new Promise((r) => host.manager.once("ready", r));
    host.manager.killForTest("codex-mock");
    await ready;
    // The runtime resubscribes on "ready"; the next turn must work without any manual step.
    await until(() => host.manager.handle("codex-mock") !== null, "handle");
    await new Promise((r) => setTimeout(r, 300));
    await host.runtime.sendMessage(mainId, "after crash");
    await until(() => lastAgent(mainId)?.markdown === "MOCK: after crash", "reply after crash");
  }, 90_000);

  it("survives a Host restart: data reloads and the adopted server keeps the thread", async () => {
    host.manager.detachAll();
    host.store.close();
    hosts.splice(hosts.indexOf(host), 1);

    host = startHost();
    expect(host.store.listSessions({ taskId }).map((s) => s.id)).toContain(mainId);
    expect(lastAgent(mainId)!.markdown).toBe("MOCK: after crash");
    await host.manager.ensure("codex-mock");
    await new Promise((r) => setTimeout(r, 300));
    await host.runtime.sendMessage(mainId, "after host restart");
    await until(() => lastAgent(mainId)?.markdown === "MOCK: after host restart", "reply after host restart");
  }, 90_000);

  it("archives the session with its fork and blocks further writes", async () => {
    const archived = await host.runtime.archive(mainId);
    expect(archived.map((s) => s.kind).sort()).toEqual(["fork", "main"]);
    await expect(host.runtime.sendMessage(mainId, "nope")).rejects.toThrow(/已归档/);
    const restored = await host.runtime.unarchive(mainId);
    expect(restored).toHaveLength(2);
    await host.runtime.sendMessage(mainId, "after unarchive");
    await until(() => lastAgent(mainId)?.markdown === "MOCK: after unarchive", "reply after unarchive");
  }, 90_000);

  it("deletes a thread for good, not while another was forked from it (R4-19)", async () => {
    const start = async (text: string) => {
      const s = await host.runtime.startSession({ taskId, topicId: null, profileId: "codex-mock", workspace, text });
      await until(() => lastAgent(s.id)?.markdown === `MOCK: ${text}` && settled(s.id)(), text);
      return s;
    };
    const s = await start("to delete");
    const fork = await host.runtime.fork(s.id, { peer: true });
    const record = (id: string) => ({ runtime: "codex" as const, ref: host.store.getSession(id)!.runtimeRef!, profileId: "a profile since removed" });
    await host.runtime.archive(s.id);
    await expect(host.runtime.forget(record(s.id))).rejects.toThrow(RecordInUse);
    await host.runtime.sendMessage(fork.id, "in the fork");
    await until(() => lastAgent(fork.id)?.markdown === "MOCK: in the fork" && settled(fork.id)(), "the fork goes on");
    await host.runtime.archive(fork.id);
    await host.runtime.forget(record(fork.id));
    await host.runtime.forget(record(s.id));
    const left = (readdirSync(join(root, "codex-home"), { recursive: true }) as string[]).filter((f) => f.includes("rollout"));
    for (const id of [s.id, fork.id]) expect(left.filter((f) => f.includes(record(id).ref))).toEqual([]);
    expect(left.length).toBeGreaterThan(0);
    // Gone already: fine.
    await host.runtime.forget(record(s.id));
  }, 60_000);
});
