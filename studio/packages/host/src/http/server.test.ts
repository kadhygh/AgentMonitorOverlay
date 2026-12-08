import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { composeAnnotationRefs, type Annotation, type ProjectFiles, type CanvasDoc, type HostEvent, type ModelProfile, type Session, type SessionItem, type StateSnapshot, type StudioSettings, type Task, type Topic, type Workspace } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../runtime/codex/codex-runtime.js";
import { FakeServers } from "../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../service.js";
import { Store } from "../store/store.js";
import { startHostServer, type HostServer } from "./server.js";

// Each test boots a fresh server, and the OS may hand out a port that a closed server just used. A pooled keep-alive
// socket to that old server would then fail ("fetch failed"), so test requests never reuse connections.
const fetch = (url: string, init: RequestInit = {}) => globalThis.fetch(url, { ...init, headers: { connection: "close", ...(init.headers as Record<string, string> | undefined) } });

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];
const TOKEN = "test-host-token";

let root: string;
let store: Store;
let servers: FakeServers;
let http: HostServer;
let service: HostService;

async function boot() {
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  const runtime = new CodexRuntime({ store, servers, profiles: PROFILES });
  service = new HostService(store, runtime, PROFILES);
  http = await startHostServer({ service, token: TOKEN, allowedOrigins: ["http://127.0.0.1:47901"] });
}

async function shutdown() {
  await http.close();
  await servers.close();
  store.close();
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-api-"));
  mkdirSync(join(root, "alpha"));
  mkdirSync(join(root, "beta"));
  mkdirSync(join(root, "spare"));
  await boot();
});

afterEach(async () => {
  await shutdown();
  removeTempDir(root);
});

async function api<T>(method: string, path: string, body?: unknown, token = TOKEN): Promise<{ status: number; data: T }> {
  const res = await fetch(`${http.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, data: (await res.json()) as T };
}
const ok = async <T>(method: string, path: string, body?: unknown) => {
  const r = await api<T>(method, path, body);
  if (r.status !== 200) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};

const until = async (pred: () => Promise<boolean> | boolean, label: string, timeoutMs = 5000) => {
  const start = Date.now();
  while (!(await pred())) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

async function createTask(text = "hello") {
  const existing = (await ok<StateSnapshot>("GET", "/api/state")).workspaces.find((w) => w.name === "alpha");
  const ws = existing ?? (await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "alpha") }));
  const created = await ok<{ task: Task; session: Session }>("POST", "/api/tasks", {
    workspaceId: ws.id,
    firstSession: { profileId: "p-ds", text },
  });
  return { ws, ...created };
}

const items = (sessionId: string) => ok<SessionItem[]>("GET", `/api/sessions/${sessionId}/items`);
const lastAgentText = async (sessionId: string) => (await items(sessionId)).filter((i) => i.type === "agent").map((i) => (i as { markdown: string }).markdown).at(-1);

describe("Host API", () => {
  it("rejects requests without the host token", async () => {
    expect((await api("GET", "/api/state", undefined, "wrong")).status).toBe(401);
    const res = await fetch(`${http.url}/api/state`);
    expect(res.status).toBe(401);
  });

  it("registers workspaces and validates the path", async () => {
    const ws = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "alpha") });
    expect(ws.name).toBe("alpha");
    expect((await api("POST", "/api/workspaces", { path: join(root, "alpha") })).status).toBe(409);
    expect((await api("POST", "/api/workspaces", { path: join(root, "missing") })).status).toBe(400);
    const state = await ok<StateSnapshot>("GET", "/api/state");
    expect(state.workspaces.filter((w) => !w.builtin).map((w) => w.id)).toEqual([ws.id]);
    // The common space is always there, as a built-in workspace the UI does not list.
    expect(state.workspaces.filter((w) => w.builtin === "common")).toHaveLength(1);
    expect(state.profiles.map((p) => p.id)).toEqual(["p-ds"]);
  });

  it("creates a task with its first session and streams the reply", async () => {
    const { task, session } = await createTask("hello there");
    expect(task).toMatchObject({ title: "hello there", column: "doing" });
    expect(session).toMatchObject({ taskId: task.id, kind: "main", profileId: "p-ds" });
    await until(async () => (await lastAgentText(session.id)) === "FAKE: hello there", "reply");
  });

  it("files a task without a project in the common space and keeps its sessions in the task's project", async () => {
    const a = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "alpha") });
    const b = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "beta") });
    const { commonWorkspace } = await ok<StudioSettings>("GET", "/api/settings");
    const filed = await ok<{ task: Task; session: Session | null }>("POST", "/api/tasks", { title: "先记下来" });
    expect(filed.session).toBeNull();
    expect(filed.task).toMatchObject({ title: "先记下来", workspaceId: commonWorkspace.id, topicId: null, column: "todo", archivedAt: null });
    // The project can change until the first session starts; then it is fixed.
    expect((await ok<Task>("PATCH", `/api/tasks/${filed.task.id}`, { workspaceId: a.id })).workspaceId).toBe(a.id);
    const session = await ok<Session>("POST", `/api/tasks/${filed.task.id}/sessions`, { profileId: "p-ds" });
    expect(session).toMatchObject({ taskId: filed.task.id, topicId: null, workspaceId: a.id });
    expect((await api("PATCH", `/api/tasks/${filed.task.id}`, { workspaceId: null })).status).toBe(409);
    expect((await api("POST", `/api/tasks/${filed.task.id}/sessions`, { profileId: "p-ds", workspaceId: b.id })).status).toBe(400);
    // Starting at once: no project means the common space.
    const quick = await ok<{ task: Task; session: Session }>("POST", "/api/tasks", { firstSession: { profileId: "p-ds", text: "问个问题" } });
    expect(quick.task).toMatchObject({ workspaceId: commonWorkspace.id, column: "doing", title: "问个问题" });
    expect(quick.session.workspaceId).toBe(commonWorkspace.id);
  });

  it("keeps topics: tasks in them, transfer between them, topic sessions, archiving with their tasks", async () => {
    const a = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "alpha") });
    const b = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "beta") });
    const spare = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "spare") });
    const { commonWorkspace } = await ok<StudioSettings>("GET", "/api/settings");
    expect((await api("POST", "/api/topics", { title: " " })).status).toBe(400);
    expect((await api("POST", "/api/topics", { title: "x", workspaceIds: [commonWorkspace.id] })).status).toBe(400);
    const topic = await ok<Topic>("POST", "/api/topics", { title: "掉落表重构", workspaceIds: [b.id] });
    const other = await ok<Topic>("POST", "/api/topics", { title: "武器 v2" });
    const t1 = (await ok<{ task: Task }>("POST", "/api/tasks", { title: "校验", workspaceId: a.id, topicId: topic.id, firstSession: { profileId: "p-ds" } })).task;
    const t2 = (await ok<{ task: Task }>("POST", "/api/tasks", { title: "补测试", workspaceId: b.id, topicId: topic.id })).task;
    expect(t1.topicId).toBe(topic.id);

    // Each topic has its own canvas, holding only its own tasks.
    const empty = await ok<CanvasDoc>("GET", `/api/topics/${topic.id}/canvas`);
    expect(empty).toMatchObject({ id: topic.id, version: 0, nodes: [] });
    const outsider = (await ok<{ task: Task }>("POST", "/api/tasks", { title: "别处" })).task;
    const withOutsider = { ...empty, nodes: [{ id: "n9", kind: "task", taskId: outsider.id, groupId: null, pos: { x: 0, y: 0 } }] };
    expect((await api("PUT", `/api/topics/${topic.id}/canvas`, withOutsider)).status).toBe(400);
    const saved = await ok<CanvasDoc>("PUT", `/api/topics/${topic.id}/canvas`, {
      ...empty,
      nodes: [
        { id: "n1", kind: "task", taskId: t1.id, groupId: null, pos: { x: 0, y: 0 } },
        { id: "n2", kind: "task", taskId: t2.id, groupId: null, pos: { x: 300, y: 0 } },
      ],
      edges: [{ id: "e1", kind: "depends", from: t1.id, to: t2.id }],
    });

    // Transfer: t2 moves to the other topic and leaves the first canvas with its dependency.
    expect((await ok<Task>("PATCH", `/api/tasks/${t2.id}`, { topicId: other.id })).topicId).toBe(other.id);
    const after = await ok<CanvasDoc>("GET", `/api/topics/${topic.id}/canvas`);
    expect(after.version).toBe(saved.version + 1);
    expect(after.nodes.map((n) => n.id)).toEqual(["n1"]);
    expect(after.edges).toEqual([]);

    // Topic sessions run in one of the topic's projects (hand-added or from its tasks) or in the common space.
    const coord = await ok<Session>("POST", `/api/topics/${topic.id}/sessions`, { profileId: "p-ds" });
    expect(coord).toMatchObject({ taskId: null, topicId: topic.id, workspaceId: commonWorkspace.id, kind: "main" });
    expect((await ok<Session>("POST", `/api/topics/${topic.id}/sessions`, { profileId: "p-ds", workspaceId: a.id })).workspaceId).toBe(a.id);
    expect((await ok<Session>("POST", `/api/topics/${topic.id}/sessions`, { profileId: "p-ds", workspaceId: b.id })).workspaceId).toBe(b.id);
    expect((await api("POST", `/api/topics/${topic.id}/sessions`, { profileId: "p-ds", workspaceId: spare.id })).status).toBe(400);

    // Archiving the topic archives its sessions and its tasks with theirs; the moved task is not touched.
    const archived = await ok<{ topic: Topic; tasks: Task[] }>("POST", `/api/topics/${topic.id}/archive`);
    expect(archived.topic.archivedAt).not.toBeNull();
    expect(archived.tasks.map((t) => t.id)).toEqual([t1.id]);
    let state = await ok<StateSnapshot>("GET", "/api/state");
    expect(state.tasks.find((t) => t.id === t1.id)?.archivedAt).not.toBeNull();
    expect(state.tasks.find((t) => t.id === t2.id)?.archivedAt).toBeNull();
    expect(state.sessions.filter((s) => s.topicId === topic.id || s.taskId === t1.id).every((s) => s.archivedAt)).toBe(true);
    expect((await api("POST", `/api/tasks/${t1.id}/sessions`, { profileId: "p-ds" })).status).toBe(409);
    expect((await api("POST", `/api/topics/${topic.id}/sessions`, { profileId: "p-ds" })).status).toBe(409);
    expect((await api("POST", "/api/tasks", { title: "y", topicId: topic.id })).status).toBe(409);
    expect((await api("POST", `/api/tasks/${t1.id}/unarchive`)).status).toBe(409); // its topic is archived

    // Restoring the topic brings back its tasks and the sessions archived with them.
    const restored = await ok<{ topic: Topic; tasks: Task[] }>("POST", `/api/topics/${topic.id}/unarchive`);
    expect(restored.topic.archivedAt).toBeNull();
    expect(restored.tasks.map((t) => t.id)).toEqual([t1.id]);
    state = await ok<StateSnapshot>("GET", "/api/state");
    expect(state.sessions.filter((s) => s.topicId === topic.id || s.taskId === t1.id).every((s) => !s.archivedAt)).toBe(true);
    expect(state.topics.map((t) => t.title)).toEqual(["掉落表重构", "武器 v2"]);
  });

  it("archives a single task with its sessions and restores them", async () => {
    const { task, session } = await createTask("archive me");
    const archived = await ok<Task>("POST", `/api/tasks/${task.id}/archive`);
    expect(archived.archivedAt).not.toBeNull();
    expect((await ok<StateSnapshot>("GET", "/api/state")).sessions.find((s) => s.id === session.id)?.archivedAt).not.toBeNull();
    expect((await api("PATCH", `/api/tasks/${task.id}`, { column: "done" })).status).toBe(409);
    const back = await ok<Task>("POST", `/api/tasks/${task.id}/unarchive`);
    expect(back.archivedAt).toBeNull();
    expect((await ok<StateSnapshot>("GET", "/api/state")).sessions.find((s) => s.id === session.id)?.archivedAt).toBeNull();
  });

  it("reads the subscription quota only when asked to refresh", async () => {
    // p-ds is routed to its own provider: no ChatGPT quota. A profile on the person's own login has one.
    expect(await ok("GET", "/api/usage")).toEqual([]);
  });

  it("renames tasks, and sessions in their own runtime", async () => {
    const { task, session } = await createTask("first words");
    expect((await ok<Task>("PATCH", `/api/tasks/${task.id}`, { title: "导入重试" })).title).toBe("导入重试");
    const renamed = await ok<Session>("PATCH", `/api/sessions/${session.id}`, { title: "先看看现状" });
    expect(renamed.title).toBe("先看看现状");
    // The Codex thread got the name (thread/name/set), so the TUI and `codex resume` show it as well.
    expect(servers.fakes.get("p-ds")!.calls.some((c) => c.method === "thread/name/set" && (c.params as { name?: string }).name === "先看看现状")).toBe(true);
    expect((await api("PATCH", `/api/sessions/${session.id}`, { title: " " })).status).toBe(400);
  });

  it("moves cards between columns only when asked and rejects unknown columns", async () => {
    const { task } = await createTask();
    expect((await ok<Task>("PATCH", `/api/tasks/${task.id}`, { column: "review" })).column).toBe("review");
    expect((await api("PATCH", `/api/tasks/${task.id}`, { column: "nope" })).status).toBe(400);
    expect((await api("PATCH", "/api/tasks/missing", { column: "done" })).status).toBe(404);
  });

  it("handles approvals, steer, fork and archive through the API", async () => {
    const { session } = await createTask("seed");
    await until(async () => (await lastAgentText(session.id)) === "FAKE: seed", "seed");

    expect(await ok("POST", `/api/sessions/${session.id}/messages`, { text: "[[shell: cmd /c echo x]]" })).toEqual({ mode: "start" });
    let approvalId = "";
    await until(async () => {
      const a = (await items(session.id)).find((i) => i.type === "approval") as { approvalId: string } | undefined;
      approvalId = a?.approvalId ?? "";
      return !!a;
    }, "approval");
    expect(await ok("POST", `/api/approvals/${approvalId}`, { sessionId: session.id, decision: "accept" })).toEqual({ ok: true });
    expect((await api("POST", `/api/approvals/${approvalId}`, { sessionId: session.id, decision: "accept" })).status).toBe(409);
    await until(async () => (await lastAgentText(session.id)) === "FAKE-RAN", "approved run");

    const fork = await ok<Session>("POST", `/api/sessions/${session.id}/fork`, {});
    expect(fork).toMatchObject({ kind: "fork", parentId: session.id });
    const archived = await ok<Session[]>("POST", `/api/sessions/${session.id}/archive`);
    expect(archived).toHaveLength(2);
    const blocked = await api<{ error: { code: string } }>("POST", `/api/sessions/${session.id}/messages`, { text: "x" });
    expect(blocked.status).toBe(409);
    expect(blocked.data.error.code).toBe("read_only");
    expect(await ok<Session[]>("POST", `/api/sessions/${session.id}/unarchive`)).toHaveLength(2);
  });

  it("streams events over WS with a backlog after ?since=", async () => {
    const before = (await ok<StateSnapshot>("GET", "/api/state")).eventSeq;
    const refused = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`${http.url.replace("http", "ws")}/api/events?token=wrong`);
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("open", () => resolve(200));
    });
    expect(refused).toBe(401);

    const { session } = await createTask("events");
    await until(async () => (await lastAgentText(session.id)) === "FAKE: events", "reply");
    const received: HostEvent[] = [];
    const ws = new WebSocket(`${http.url.replace("http", "ws")}/api/events?token=${TOKEN}&since=${before}`);
    ws.on("message", (raw) => received.push(JSON.parse(String(raw)) as HostEvent));
    await until(() => received.some((e) => e.type === "item.updated"), "backlog");
    expect(received[0]!.seq).toBeGreaterThan(before);
    expect(received.some((e) => e.type === "workspace.upserted")).toBe(true);
    expect(received.some((e) => e.type === "item.delta")).toBe(false); // deltas are live-only

    const count = received.length;
    await ok("POST", `/api/sessions/${session.id}/messages`, { text: "live" });
    await until(() => received.slice(count).some((e) => e.type === "item.delta"), "live delta");
    ws.close();
  });

  it("keeps tasks, sessions and items across a Host restart", async () => {
    const { task, session } = await createTask("persist");
    await until(async () => (await lastAgentText(session.id)) === "FAKE: persist", "reply");
    await shutdown();
    await boot();
    const state = await ok<StateSnapshot>("GET", "/api/state");
    expect(state.tasks.map((t) => t.id)).toEqual([task.id]);
    expect(state.sessions.map((s) => s.id)).toEqual([session.id]);
    expect(await lastAgentText(session.id)).toBe("FAKE: persist");
  });

  it("answers CORS preflight only for allowed origins and serves 404 outside the API", async () => {
    const pre = await fetch(`${http.url}/api/state`, { method: "OPTIONS", headers: { origin: "http://127.0.0.1:47901" } });
    expect(pre.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:47901");
    const other = await fetch(`${http.url}/api/state`, { method: "OPTIONS", headers: { origin: "http://evil.example" } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
    expect((await fetch(`${http.url}/nothing`)).status).toBe(404);
  });

  it("serves the UI without escaping its folder and survives malformed paths", async () => {
    const uiDir = join(root, "ui");
    mkdirSync(uiDir);
    writeFileSync(join(uiDir, "index.html"), "<!doctype html><title>ui</title>");
    writeFileSync(join(root, "secret.txt"), "do not serve");
    const runtime = new CodexRuntime({ store, servers, profiles: PROFILES });
    const ui = await startHostServer({ service: new HostService(store, runtime, PROFILES), token: TOKEN, uiDir });
    try {
      expect(await (await fetch(`${ui.url}/`)).text()).toContain("<title>ui</title>");
      expect(await (await fetch(`${ui.url}/..%2f..%2fsecret.txt`)).text()).not.toContain("do not serve");
      expect((await fetch(`${ui.url}/%E0%A4%A`)).status).toBe(404);
      expect((await fetch(`${ui.url}/api/state`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
    } finally {
      await ui.close();
    }
  });

  it("serves a 开发界面目录 instead of the installed UI while it is set, only UI files, and forgets it with the Host", async () => {
    const uiDir = join(root, "ui");
    const devDir = join(root, "dev");
    mkdirSync(uiDir);
    mkdirSync(join(devDir, "assets"), { recursive: true });
    writeFileSync(join(uiDir, "index.html"), "<title>installed</title>");
    writeFileSync(join(devDir, "index.html"), "<title>dev</title>");
    writeFileSync(join(devDir, "assets", "x.js"), "export const dev = 1;");
    writeFileSync(join(devDir, "notes.txt"), "not a UI file");
    const runtime = new CodexRuntime({ store, servers, profiles: PROFILES });
    const svc = new HostService(store, runtime, PROFILES);
    const ui = await startHostServer({ service: svc, token: TOKEN, uiDir });
    const put = (body: unknown) => fetch(`${ui.url}/api/settings`, { method: "PUT", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      expect(svc.config.settings().devUiDir).toBeNull();
      expect((await put({ devUiDir: "relative\\dist" })).status).toBe(400);
      expect((await put({ devUiDir: uiDir + "-missing" })).status).toBe(400);
      expect((await put({ devUiDir: devDir })).status).toBe(200);
      expect(svc.config.settings().devUiDir).toBe(devDir);
      expect(await (await fetch(`${ui.url}/`)).text()).toContain("dev");
      expect(await (await fetch(`${ui.url}/assets/x.js`)).text()).toContain("dev = 1");
      expect(await (await fetch(`${ui.url}/notes.txt`)).text()).not.toContain("not a UI file");
      expect((await put({ devUiDir: null })).status).toBe(200);
      expect(await (await fetch(`${ui.url}/`)).text()).toContain("installed");
      await put({ devUiDir: devDir });
      // In memory only: a new Host (a restart) serves the installed UI again.
      expect(new HostService(store, runtime, PROFILES).config.settings().devUiDir).toBeNull();
    } finally {
      await ui.close();
    }
  });

  it("keeps notes and handoffs on a task, written by the person or by the task's own sessions", async () => {
    const { task, session } = await createTask("notes");
    const other = await createTask("other");
    const note = await ok<{ kind: string; sessionId: string | null; text: string }>("POST", `/api/tasks/${task.id}/notes`, { text: " 先查导入日志 " });
    expect(note).toMatchObject({ kind: "progress", sessionId: null, text: "先查导入日志" });
    expect(service.collab.addTaskNote(task.id, { text: "交接：重试已加，测试待补", kind: "handoff" }, session.id)).toMatchObject({ kind: "handoff", sessionId: session.id });
    expect(() => service.collab.addTaskNote(other.task.id, { text: "x" }, session.id)).toThrow(/its own task/);
    expect((await ok<Array<{ kind: string }>>("GET", `/api/tasks/${task.id}/notes`)).map((n) => n.kind)).toEqual(["progress", "handoff"]);
    expect((await api("POST", `/api/tasks/${task.id}/notes`, { text: " " })).status).toBe(400);
    expect((await api("POST", `/api/tasks/${task.id}/notes`, { text: "x".repeat(8001) })).status).toBe(400);
  });

  it("passes mail between sessions and lets the person forward or dismiss what waits (先问 on the session)", async () => {
    const a = await createTask("a");
    const b = await createTask("b");
    // 先问 (2026-11-25): set and cleared through PATCH /api/sessions/:id, with or without a name.
    expect(await ok("PATCH", `/api/sessions/${b.session.id}`, { askFirst: true })).toMatchObject({ id: b.session.id, askFirst: true });
    expect((await api("PATCH", `/api/sessions/${b.session.id}`, { askFirst: "yes" })).status).toBe(400);
    expect((await api("PATCH", `/api/sessions/${b.session.id}`, {})).status).toBe(400);
    const toB = service.collab.sendMail(a.session.id, { kind: "session", sessionId: b.session.id }, "接口改好了，你可以接着做导入");
    expect(toB).toMatchObject({ fromSessionId: a.session.id, fromTaskId: a.task.id, state: "unread", ask: true });
    expect(() => service.collab.sendMail(a.session.id, { kind: "session", sessionId: a.session.id }, "me")).toThrow(/itself/);
    const toTask = await ok<{ id: string; fromSessionId: string | null }>("POST", "/api/mail", { to: { kind: "task", taskId: a.task.id }, text: "记得更新文档" });
    expect(toTask.fromSessionId).toBeNull();
    expect((await api("POST", "/api/mail", { to: { kind: "task", taskId: "nope" }, text: "x" })).status).toBe(404);
    expect((await api("POST", "/api/mail", { to: { kind: "task", taskId: b.task.id }, text: "x".repeat(8001) })).status).toBe(400);

    // The person's go in by themselves; what an agent sent to the 先问 session waits.
    expect((await ok<Array<{ id: string }>>("GET", `/api/mail?sessionId=${b.session.id}&taskId=${b.task.id}&state=unread`)).map((m) => m.id)).toEqual([toB.id]);
    const waiting = service.collab.sendMail(a.session.id, { kind: "task", taskId: b.task.id }, "记得更新文档");

    // Forwarding puts it into the conversation as a user message marked as AMO mail.
    const forwarded = await ok<{ state: string }>("POST", `/api/mail/${toB.id}/forward`, {});
    expect(forwarded.state).toBe("forwarded");
    expect((await api("POST", `/api/mail/${toB.id}/forward`, {})).status).toBe(409);
    expect(servers.fakes.get("p-ds")!.calls.filter((c) => c.method === "turn/start").at(-1)?.params).toMatchObject({
      input: [{ type: "text", text: expect.stringMatching(/^【留言 #1 · 事项 1「接口改好了，你可以接着做导入」】来自任务「.*」的会话「a」（s-[^）]+）：\n\n接口改好了/) }],
    });
    // Task mail goes into a session of that task (its latest, unless one is named); dismissing is the other way out.
    expect((await api("POST", `/api/mail/${waiting.id}/forward`, { sessionId: a.session.id })).status).toBe(400);
    expect(await ok("PATCH", `/api/mail/${waiting.id}`, { state: "dismissed" })).toMatchObject({ state: "dismissed" });
    expect(await ok("PATCH", `/api/sessions/${b.session.id}`, { askFirst: false, title: "b2" })).toMatchObject({ title: "b2" });
    expect(service.store.getSession(b.session.id)?.askFirst).toBeUndefined();
  });

  it("answers a decision request and sends the answer back to the asking session", async () => {
    const { session } = await createTask("decide");
    const d = service.collab.requestDecisionFromSession(session.id, "掉落表按关卡拆还是按怪物拆？", ["按关卡", "按怪物", " "]);
    expect(d).toMatchObject({ state: "open", options: ["按关卡", "按怪物"] });
    expect((await ok<Array<{ id: string }>>("GET", "/api/decisions?state=open")).map((x) => x.id)).toEqual([d.id]);
    // 改 / 不答了 / 撤回 (2026-11-27): the asking session's own open card only; answered or declined, ask again.
    const { session: other } = await createTask("other");
    expect(() => service.collab.ownOpenDecision(other.id, d.id)).toThrow(/没有问过/);
    const edited = service.collab.editDecision(service.collab.ownOpenDecision(d.sessionId, d.id).id, "按关卡还是按怪物？（改）", ["按关卡", "按怪物"]);
    expect(edited).toMatchObject({ id: d.id, question: "按关卡还是按怪物？（改）", editedAt: expect.any(String), state: "open" });
    const spare = service.collab.requestDecisionFromSession(d.sessionId, "先备份吗？", ["要", "不要"]);
    expect(await ok("POST", `/api/decisions/${spare.id}/decline`, { reason: "不归我定" })).toMatchObject({ state: "declined", declineReason: "不归我定" });
    expect(service.store.getMail(service.collab.decisions().find((x) => x.id === spare.id)!.mailId!)!.text).toBe("你的问题「先备份吗？」我没答：不归我定");
    expect(() => service.collab.ownOpenDecision(d.sessionId, spare.id)).toThrow(/再问一张/);
    expect((await api("POST", `/api/decisions/${spare.id}/decline`, {})).status).toBe(409);
    const gone = service.collab.requestDecisionFromSession(d.sessionId, "要不要删旧表？", []);
    expect(service.collab.withdrawDecision(gone.id)).toMatchObject({ state: "withdrawn", withdrawnAt: expect.any(String) });
    const answered = await ok<{ state: string; answer: string }>("POST", `/api/decisions/${d.id}/answer`, { answer: "按关卡" });
    expect(answered).toMatchObject({ state: "answered", answer: "按关卡" });
    expect((await api("POST", `/api/decisions/${d.id}/answer`, { answer: "x" })).status).toBe(409);
    expect(await ok("GET", "/api/decisions?state=open")).toEqual([]);
    // The answer, and the decline of the spare one above.
    const mail = service.collab.mail({ sessionId: session.id });
    expect(mail).toHaveLength(2);
    expect(mail.find((m) => m.text.startsWith("针对"))).toMatchObject({ fromSessionId: null, text: "针对你的问题「按关卡还是按怪物？（改）」，我的决定：按关卡" });
  });

  it("an answer that comes after the asking turn ended goes into the session as a message (2026-11-05)", async () => {
    const { session } = await createTask("decide");
    const status = () => service.store.getSession(session.id)!.status;
    const turnStarts = () => servers.fakes.get("p-ds")!.calls.filter((c) => c.method === "turn/start").map((c) => JSON.stringify((c.params as { input: unknown }).input));
    await until(() => status() === "idle", "the first turn to end");
    // Answered once the turn is over: before, it sat in the mailbox unread and nothing happened.
    const late = service.collab.requestDecisionFromSession(session.id, "掉落表按关卡拆还是按怪物拆？", ["按关卡", "按怪物"]);
    await ok("POST", `/api/decisions/${late.id}/answer`, { answer: "按关卡" });
    await until(() => turnStarts().some((t) => t.includes("针对你的问题「掉落表按关卡拆还是按怪物拆？」，我的决定：按关卡")), "the answer as a message");
    expect(service.store.getMail(service.collab.decisions().find((d) => d.id === late.id)!.mailId!)).toMatchObject({ state: "forwarded" });
    await until(() => status() === "idle", "idle again");

    // Answered while the turn runs: it waits, and goes in once the turn is over.
    await ok("POST", `/api/sessions/${session.id}/messages`, { text: "[[busy: 600]]" });
    await until(() => status() === "running", "running");
    const during = service.collab.requestDecisionFromSession(session.id, "重试几次？", ["3 次", "5 次"]);
    await ok("POST", `/api/decisions/${during.id}/answer`, { answer: "5 次" });
    const duringMail = service.collab.decisions().find((d) => d.id === during.id)!.mailId!;
    expect(service.store.getMail(duringMail)).toMatchObject({ state: "unread" });
    expect(turnStarts().some((t) => t.includes("重试几次？"))).toBe(false);
    await until(() => turnStarts().some((t) => t.includes("针对你的问题「重试几次？」，我的决定：5 次")), "the unread answer after the turn");
    expect(service.store.getMail(duringMail)).toMatchObject({ state: "forwarded" });
    await until(() => status() === "idle", "idle after the answer");
    // Once only (2026-11-25: there is no mailbox_read to read it during the turn any more).
    expect(turnStarts().filter((t) => t.includes("针对你的问题「重试几次？」")).length).toBe(1);
  });

  it("keeps prompt templates, global or for one project", async () => {
    const ws = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "alpha") });
    const events: string[] = [];
    service.on("event", (e: { type: string }) => events.push(e.type));
    const global = await ok<{ id: string; workspaceId: string | null; by: string }>("POST", "/api/prompt-templates", { title: " 每日 巡检 ", body: "看一遍昨天的提交\n\n" });
    expect(global).toMatchObject({ title: "每日 巡检", body: "看一遍昨天的提交", workspaceId: null, by: "person" });
    const own = await ok<{ id: string }>("POST", "/api/prompt-templates", { title: "打包", body: "打 portable 包", workspaceId: ws.id });
    const other = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "beta") });
    await ok("POST", "/api/prompt-templates", { title: "别处的", body: "x", workspaceId: other.id });
    const titles = (r: Array<{ title: string }>) => r.map((t) => t.title);
    expect(titles(await ok("GET", "/api/prompt-templates"))).toEqual(["别处的", "打包", "每日 巡检"]);
    expect(titles(await ok("GET", `/api/prompt-templates?workspace=${ws.id}`))).toEqual(["打包", "每日 巡检"]);
    // An edit goes on top; a template can turn global.
    expect(await ok("PATCH", `/api/prompt-templates/${global.id}`, { body: "新的" })).toMatchObject({ body: "新的", title: "每日 巡检" });
    expect(await ok("PATCH", `/api/prompt-templates/${own.id}`, { workspaceId: null })).toMatchObject({ workspaceId: null });
    expect(titles(await ok("GET", `/api/prompt-templates?workspace=${other.id}`))).toEqual(["打包", "每日 巡检", "别处的"]);
    expect((await api("POST", "/api/prompt-templates", { title: "", body: "x" })).status).toBe(400);
    expect((await api("POST", "/api/prompt-templates", { title: "x", body: " " })).status).toBe(400);
    expect((await api("POST", "/api/prompt-templates", { title: "x".repeat(81), body: "x" })).status).toBe(400);
    expect((await api("POST", "/api/prompt-templates", { title: "x", body: "x", workspaceId: "nope" })).status).toBe(404);
    expect((await api("PATCH", "/api/prompt-templates/nope", { body: "x" })).status).toBe(404);
    expect(await ok("DELETE", `/api/prompt-templates/${own.id}`)).toEqual({ ok: true });
    expect((await api("DELETE", `/api/prompt-templates/${own.id}`)).status).toBe(404);
    expect(titles(await ok("GET", "/api/prompt-templates"))).toEqual(["每日 巡检", "别处的"]);
    expect(events.filter((e) => e === "prompt-templates.changed")).toHaveLength(6);
  });

  it("ticks a task's checklist (older tasks have one from 扩展包 templates)", async () => {
    const { task } = await createTask("冲刺");
    for (const [position, text] of ["读规范", "实现", "补测试"].entries()) {
      service.store.putChecklistItem({ id: `chk-${position}`, taskId: task.id, position, text, done: false, doneBySessionId: null, doneAt: null, source: "demo/feat" });
    }
    const items = await ok<Array<{ id: string; text: string; done: boolean }>>("GET", `/api/checklist?taskId=${task.id}`);
    expect(items.map((i) => [i.text, i.done])).toEqual([["读规范", false], ["实现", false], ["补测试", false]]);
    expect(await ok("PATCH", `/api/checklist/${items[1]!.id}`, { done: true })).toMatchObject({ done: true, doneBySessionId: null });
    expect((await ok<Array<{ done: boolean }>>("GET", "/api/checklist")).map((i) => i.done)).toEqual([false, true, false]);
    expect((await api("PATCH", `/api/checklist/${items[1]!.id}`, { done: "yes" })).status).toBe(400);
    expect((await api("PATCH", "/api/checklist/nope", { done: true })).status).toBe(404);
    // A session ticks only its own task's steps.
    const { session } = await createTask("other task");
    expect(() => service.collab.setChecklistDone(items[0]!.id, true, session.id)).toThrow("a session can only tick its own task's checklist");
  });

  it("keeps whole-picture todos", async () => {
    const ws = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "alpha") });
    expect(await ok("GET", "/api/todos")).toEqual([]);
    const todo = await ok<{ id: string; text: string; done: boolean; workspaceId: string | null }>("POST", "/api/todos", { text: " 统一掉落表格式 ", workspaceId: ws.id });
    expect(todo).toMatchObject({ text: "统一掉落表格式", done: false, workspaceId: ws.id });
    expect((await api("POST", "/api/todos", { text: "  " })).status).toBe(400);
    expect((await api("POST", "/api/todos", { text: "x", workspaceId: "nope" })).status).toBe(400);
    expect(await ok("PATCH", `/api/todos/${todo.id}`, { done: true, workspaceId: null })).toMatchObject({ done: true, workspaceId: null });
    expect(await ok("DELETE", `/api/todos/${todo.id}`)).toEqual({ ok: true });
    expect((await api("DELETE", `/api/todos/${todo.id}`)).status).toBe(404);
    expect(await ok("GET", "/api/todos")).toEqual([]);
  });

  it("drops todo, topic and group hints when their workspace is removed", async () => {
    const ws = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "spare") });
    const todo = await ok<{ id: string }>("POST", "/api/todos", { text: "x", workspaceId: ws.id });
    const topic = await ok<Topic>("POST", "/api/topics", { title: "备用专题", workspaceIds: [ws.id] });
    const canvas = await ok<CanvasDoc>("GET", `/api/topics/${topic.id}/canvas`);
    await ok("PUT", `/api/topics/${topic.id}/canvas`, { ...canvas, groups: [{ id: "g1", title: "备用", workspaceId: ws.id, rect: { x: 0, y: 0, w: 300, h: 200 } }] });
    expect(await ok("DELETE", `/api/workspaces/${ws.id}`)).toEqual({ ok: true });
    expect((await ok<Array<{ id: string; workspaceId: string | null }>>("GET", "/api/todos")).find((t) => t.id === todo.id)?.workspaceId).toBeNull();
    const after = await ok<CanvasDoc>("GET", `/api/topics/${topic.id}/canvas`);
    expect(after.groups[0]?.workspaceId).toBeNull();
    expect(after.version).toBe(canvas.version + 2);
    expect((await ok<StateSnapshot>("GET", "/api/state")).topics[0]?.workspaceIds).toEqual([]);
    // The common space cannot be removed.
    const { commonWorkspace } = await ok<StudioSettings>("GET", "/api/settings");
    expect((await api("DELETE", `/api/workspaces/${commonWorkspace.id}`)).status).toBe(409);
  });

  it("turns a todo into a task in its workspace, or in the common space", async () => {
    const ws = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "alpha") });
    const todo = await ok<{ id: string }>("POST", "/api/todos", { text: "统一掉落表格式", workspaceId: ws.id });
    const converted = await ok<{ todo: { taskId: string; done: boolean }; task: Task; session: Session }>("POST", `/api/todos/${todo.id}/convert`, { profileId: "p-ds" });
    expect(converted.task).toMatchObject({ title: "统一掉落表格式", workspaceId: ws.id, topicId: null });
    expect(converted.todo).toMatchObject({ taskId: converted.task.id, done: true });
    // No first message, so the session has not started a turn (no model call).
    expect(converted.session.status).toBe("idle");
    expect((await ok<SessionItem[]>("GET", `/api/sessions/${converted.session.id}/items`)).filter((i) => i.type === "user")).toEqual([]);
    expect((await api("POST", `/api/todos/${todo.id}/convert`, { profileId: "p-ds" })).status).toBe(409);
    // A profile is required; a todo without a workspace lands in the common space.
    const loose = await ok<{ id: string }>("POST", "/api/todos", { text: "随便看看" });
    expect((await api("POST", `/api/todos/${loose.id}/convert`, { workspaceId: ws.id })).status).toBe(400);
    const { commonWorkspace } = await ok<StudioSettings>("GET", "/api/settings");
    expect((await ok<{ task: Task }>("POST", `/api/todos/${loose.id}/convert`, { profileId: "p-ds" })).task.workspaceId).toBe(commonWorkspace.id);
  });

  it("starts a proposal's work only when the person approves it", async () => {
    const ws = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "alpha") });
    const todo = await ok<{ id: string }>("POST", "/api/todos", { text: "统一掉落表格式", workspaceId: ws.id });
    const p = await ok<{ id: string; state: string; workspaceId: string }>("POST", "/api/proposals", { todoId: todo.id, profileId: "p-ds", prompt: "统一 drops.json 的字段", reason: "alpha 空闲" });
    expect(p).toMatchObject({ state: "pending", workspaceId: ws.id });
    expect((await ok<StateSnapshot>("GET", "/api/state")).tasks).toEqual([]);
    expect((await api("POST", "/api/proposals", { todoId: todo.id, profileId: "p-ds", prompt: "again" })).status).toBe(409);
    expect((await ok<Array<{ id: string }>>("GET", "/api/proposals?state=pending")).map((x) => x.id)).toEqual([p.id]);

    // Approving with an edited prompt: the todo becomes a task whose first session starts with it.
    const approved = await ok<{ proposal: { state: string; taskId: string; prompt: string }; task: Task; session: Session }>("POST", `/api/proposals/${p.id}/approve`, { prompt: "统一 drops.json 的字段，先别改 skills" });
    expect(approved.proposal).toMatchObject({ state: "approved", taskId: approved.task.id, prompt: "统一 drops.json 的字段，先别改 skills" });
    expect(approved.task.title).toBe("统一掉落表格式");
    await until(async () => (await ok<SessionItem[]>("GET", `/api/sessions/${approved.session.id}/items`)).some((i) => i.type === "user" && i.by?.kind === "studio"), "first message");
    expect((await ok<Array<{ taskId: string | null; done: boolean }>>("GET", "/api/todos")).find((t) => t.taskId === approved.task.id)?.done).toBe(true);
    expect((await api("POST", `/api/proposals/${p.id}/approve`, {})).status).toBe(409);

    // Rejecting; deleting a todo expires its pending proposal.
    const other = await ok<{ id: string }>("POST", "/api/todos", { text: "清理导表脚本", workspaceId: ws.id });
    const q = await ok<{ id: string }>("POST", "/api/proposals", { todoId: other.id, profileId: "p-ds", prompt: "清理" });
    expect(await ok("POST", `/api/proposals/${q.id}/reject`)).toMatchObject({ state: "rejected" });
    const r = await ok<{ id: string }>("POST", "/api/proposals", { todoId: other.id, profileId: "p-ds", prompt: "再试" });
    await ok("DELETE", `/api/todos/${other.id}`);
    expect((await ok<Array<{ id: string; state: string }>>("GET", "/api/proposals")).find((x) => x.id === r.id)?.state).toBe("expired");
    expect((await api("POST", "/api/proposals", { todoId: "nope", profileId: "p-ds", prompt: "x" })).status).toBe(404);
  });

  it("runs a scheduler round by hand in the fixed scheduler task", async () => {
    const ws = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "alpha") });
    await ok("POST", "/api/todos", { text: "统一掉落表格式", workspaceId: ws.id });
    const { commonWorkspace } = await ok<StudioSettings>("GET", "/api/settings");
    const first = await ok<{ task: Task; session: Session }>("POST", "/api/scheduler/run", { profileId: "p-ds" });
    expect(first.task).toMatchObject({ title: "调度", workspaceId: commonWorkspace.id, topicId: null });
    expect(first.session.workspaceId).toBe(commonWorkspace.id);
    await until(async () => (await ok<SessionItem[]>("GET", `/api/sessions/${first.session.id}/items`)).some((i) => i.type === "user"), "brief");
    const brief = (await ok<SessionItem[]>("GET", `/api/sessions/${first.session.id}/items`)).find((i) => i.type === "user") as { text: string };
    expect(brief.text).toContain("统一掉落表格式");
    expect(service.planning.isSchedulerSession(first.session.id)).toBe(true);
    const second = await ok<{ task: Task; session: Session }>("POST", "/api/scheduler/run", { profileId: "p-ds" });
    expect(second.task.id).toBe(first.task.id);
    expect(second.session.id).not.toBe(first.session.id);
  });

  it("caps proposals per scheduler round", async () => {
    const ws = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "alpha") });
    const { session } = await createTask("scheduler");
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await ok<{ id: string }>("POST", "/api/todos", { text: `待办 ${i}`, workspaceId: ws.id })).id);
    for (const id of ids.slice(0, 3)) service.planning.propose({ todoId: id, profileId: "p-ds", prompt: "做" }, session.id);
    expect(() => service.planning.propose({ todoId: ids[3], profileId: "p-ds", prompt: "做" }, session.id)).toThrow("at most 3 proposals per scheduler round");
  });

  it("turns a todo into one task even when asked twice at once", async () => {
    const ws = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "alpha") });
    const todo = service.planning.addTodo({ text: "双击批准", workspaceId: ws.id });
    const both = await Promise.allSettled([service.planning.convertTodo(todo.id, { profileId: "p-ds" }), service.planning.convertTodo(todo.id, { profileId: "p-ds" })]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await ok<StateSnapshot>("GET", "/api/state")).tasks.filter((t) => t.title === "双击批准")).toHaveLength(1);
  });

  it("saves 常用预设 and checks them", async () => {
    const profileId = (await ok<StateSnapshot>("GET", "/api/state")).profiles[0]!.id;
    const saved = await ok<{ presets: Array<{ id: string; name: string }> }>("PUT", "/api/settings", { presets: [{ name: " 深度 ", profileId, options: { effort: "high", permission: "ask", junk: "x" } }] });
    expect(saved.presets).toEqual([{ id: expect.stringMatching(/^pre/), name: "深度", profileId, options: { effort: "high", permission: "ask" } }]);
    expect((await api("PUT", "/api/settings", { presets: [{ name: "x", profileId: "nope", options: {} }] })).status).toBe(400);
    expect((await api("PUT", "/api/settings", { presets: [{ name: "x", profileId, options: { model: "bad;rm" } }] })).status).toBe(400);
    expect((await ok<{ presets: unknown[] }>("PUT", "/api/settings", { presets: [] })).presets).toEqual([]);
  });

  it("keeps the common space next to the data and lets the person move it", async () => {
    const initial = await ok<StudioSettings>("GET", "/api/settings");
    expect(initial.commonWorkspace).toMatchObject({ path: join(root, "common"), name: "公共", builtin: "common" });
    expect(initial.presets).toEqual([]);
    const dir = join(root, "common", "space");
    const moved = await ok<StudioSettings>("PUT", "/api/settings", { commonDir: dir });
    expect(moved.commonWorkspace).toMatchObject({ id: initial.commonWorkspace.id, path: dir });
    // A registered project cannot become the common space; neither can a file or nothing.
    const alpha = await ok<Workspace>("POST", "/api/workspaces", { path: join(root, "alpha") });
    expect((await api("PUT", "/api/settings", { commonDir: alpha.path })).status).toBe(409);
    expect((await api("PUT", "/api/settings", { commonDir: null })).status).toBe(400);
    writeFileSync(join(root, "a-file"), "x");
    expect((await api("PUT", "/api/settings", { commonDir: join(root, "a-file") })).status).toBe(400);
    const round = await ok<{ session: Session }>("POST", "/api/scheduler/run", { profileId: "p-ds" });
    expect(round.session.workspaceId).toBe(initial.commonWorkspace.id);
    // It survives a restart.
    await shutdown();
    await boot();
    expect((await ok<StudioSettings>("GET", "/api/settings")).commonWorkspace).toMatchObject({ id: initial.commonWorkspace.id, path: dir });
  });

  it("saves a topic's canvas with optimistic versions and serves its outline", async () => {
    const { ws } = await createTask("canvas");
    const topic = await ok<Topic>("POST", "/api/topics", { title: "导入" });
    const task = (await ok<{ task: Task }>("POST", "/api/tasks", { title: "画布上的任务", workspaceId: ws.id, topicId: topic.id })).task;
    const empty = await ok<CanvasDoc>("GET", `/api/topics/${topic.id}/canvas`);
    expect(empty).toMatchObject({ id: topic.id, version: 0, groups: [], nodes: [], edges: [] });

    const draft: CanvasDoc = {
      ...empty,
      groups: [{ id: "g1", title: "导入", workspaceId: null, rect: { x: 0, y: 0, w: 400, h: 300 } }],
      nodes: [{ id: "n1", kind: "task", taskId: task.id, groupId: "g1", pos: { x: 10, y: 10 } }],
    };
    const saved = await ok<CanvasDoc>("PUT", `/api/topics/${topic.id}/canvas`, draft);
    expect(saved.version).toBe(1);
    expect((await api("PUT", `/api/topics/${topic.id}/canvas`, draft)).status).toBe(409); // still based on version 0
    const bad = await api<{ error: { message: string } }>("PUT", `/api/topics/${topic.id}/canvas`, { ...saved, nodes: [{ id: "n9", kind: "task", taskId: "missing", groupId: null, pos: { x: 0, y: 0 } }] });
    expect(bad.status).toBe(400);
    expect(bad.data.error.message).toMatch(/missing task/);
    expect((await api("GET", "/api/topics/nope/canvas")).status).toBe(404);

    const { outline, json } = await ok<{ outline: string; json: { groups: Array<{ tasks: Array<{ id: string }> }> } }>("GET", `/api/topics/${topic.id}/canvas/outline`);
    expect(json.groups[0]!.tasks.map((t) => t.id)).toEqual([task.id]);
    expect(outline).toContain("分组「导入」");

    // An archived task keeps its card, and the canvas can still be saved (it used to be refused as a missing task).
    await ok("POST", `/api/tasks/${task.id}/archive`);
    const cleared = await ok<CanvasDoc>("PUT", `/api/topics/${topic.id}/canvas`, { ...saved, groups: [], nodes: [{ ...saved.nodes[0]!, groupId: null }] });
    expect(cleared.nodes.map((n) => n.id)).toEqual(["n1"]);
    await ok("POST", `/api/tasks/${task.id}/unarchive`);
    // Sizes the person dragged a group and a card to (2026-10-29) are kept, across a restart too; a broken one is refused.
    const sized = await ok<CanvasDoc>("PUT", `/api/topics/${topic.id}/canvas`, {
      ...cleared,
      groups: [{ id: "g2", title: "大一点", workspaceId: null, rect: { x: 0, y: 0, w: 640, h: 420 } }],
      nodes: [{ ...cleared.nodes[0]!, groupId: "g2", size: { w: 300, h: 140 } }],
    });
    expect((await api("PUT", `/api/topics/${topic.id}/canvas`, { ...sized, nodes: [{ ...sized.nodes[0]!, size: { w: -1, h: 10 } }] })).status).toBe(400);

    await shutdown();
    await boot();
    const reopened = await ok<CanvasDoc>("GET", `/api/topics/${topic.id}/canvas`);
    expect(reopened.version).toBe(3);
    expect(reopened.groups[0]!.rect).toEqual({ x: 0, y: 0, w: 640, h: 420 });
    expect(reopened.nodes[0]).toMatchObject({ id: "n1", size: { w: 300, h: 140 } });
  });

  it("shows or hides a task on its topic's canvas; hidden tasks are listed as not placed", async () => {
    const { ws } = await createTask("canvas");
    const topic = await ok<Topic>("POST", "/api/topics", { title: "导入" });
    const a = (await ok<{ task: Task }>("POST", "/api/tasks", { title: "改导入", workspaceId: ws.id, topicId: topic.id })).task;
    const b = (await ok<{ task: Task }>("POST", "/api/tasks", { title: "跑校验", workspaceId: ws.id, topicId: topic.id })).task;
    // Created outside the canvas: not placed until asked.
    expect((await ok<CanvasDoc>("GET", `/api/topics/${topic.id}/canvas`)).nodes).toEqual([]);
    let doc = await ok<CanvasDoc>("PUT", `/api/tasks/${a.id}/canvas`, { onCanvas: true });
    doc = await ok<CanvasDoc>("PUT", `/api/tasks/${b.id}/canvas`, { onCanvas: true });
    expect(doc.nodes.map((n) => n.kind === "task" && n.taskId)).toEqual([a.id, b.id]);
    expect((await ok<CanvasDoc>("PUT", `/api/tasks/${a.id}/canvas`, { onCanvas: true })).version).toBe(doc.version); // already there
    doc = await ok<CanvasDoc>("PUT", `/api/topics/${topic.id}/canvas`, { ...doc, edges: [{ id: "e1", kind: "depends", from: a.id, to: b.id }] });

    // Hidden: the card goes, the dependency stays, and the outline lists the task as not placed.
    doc = await ok<CanvasDoc>("PUT", `/api/tasks/${a.id}/canvas`, { onCanvas: false });
    expect(doc.nodes.map((n) => n.kind === "task" && n.taskId)).toEqual([b.id]);
    expect(doc.edges).toHaveLength(1);
    const { json } = await ok<{ json: { unplaced: Array<{ id: string }> } }>("GET", `/api/topics/${topic.id}/canvas/outline`);
    expect(json.unplaced.map((t) => t.id)).toEqual([a.id]);

    const loose = (await ok<{ task: Task }>("POST", "/api/tasks", { title: "不在专题里" })).task;
    expect((await api("PUT", `/api/tasks/${loose.id}/canvas`, { onCanvas: true })).status).toBe(400);
    expect((await api("PUT", `/api/tasks/${a.id}/canvas`, {})).status).toBe(400);
  });

  it("keeps reference cards to other topics' tasks; a referenced task joining the topic gets its own card there", async () => {
    const { ws } = await createTask("canvas");
    const here = await ok<Topic>("POST", "/api/topics", { title: "这里" });
    const there = await ok<Topic>("POST", "/api/topics", { title: "别处" });
    const own = (await ok<{ task: Task }>("POST", "/api/tasks", { title: "自己的", workspaceId: ws.id, topicId: here.id })).task;
    const other = (await ok<{ task: Task }>("POST", "/api/tasks", { title: "别处的", workspaceId: ws.id, topicId: there.id })).task;
    const loose = (await ok<{ task: Task }>("POST", "/api/tasks", { title: "没有专题" })).task;
    const empty = await ok<CanvasDoc>("GET", `/api/topics/${here.id}/canvas`);
    const ref = (id: string, taskId: string) => ({ id, kind: "ref", taskId, groupId: null, pos: { x: 0, y: 0 } });

    // A reference to one of the topic's own tasks is refused; others are fine, also on a second canvas.
    const refused = await api<{ error: { message: string } }>("PUT", `/api/topics/${here.id}/canvas`, { ...empty, nodes: [ref("r0", own.id)] });
    expect(refused.status).toBe(400);
    expect(refused.data.error.message).toMatch(/of this topic/);
    let doc = await ok<CanvasDoc>("PUT", `/api/topics/${here.id}/canvas`, { ...empty, nodes: [ref("r1", other.id), ref("r2", loose.id)] });
    const elsewhere = await ok<CanvasDoc>("GET", `/api/topics/${there.id}/canvas`);
    await ok("PUT", `/api/topics/${there.id}/canvas`, { ...elsewhere, nodes: [ref("r3", loose.id)] });

    // The outline names where each referenced task lives; archived ones say so.
    await ok("POST", `/api/tasks/${loose.id}/archive`);
    const { outline, json } = await ok<{ outline: string; json: { ungrouped: { refs: Array<{ taskId: string; topic: string | null; gone: string | null }> } } }>(
      "GET",
      `/api/topics/${here.id}/canvas/outline`,
    );
    expect(json.ungrouped.refs).toMatchObject([
      { taskId: other.id, topic: "别处", gone: null },
      { taskId: loose.id, gone: "archived" },
    ]);
    expect(outline).toContain("引用：别处的（专题 别处 / 项目 alpha");

    // 别处的 moves here: its reference becomes its own card, in the same place; the task keeps no reference.
    await ok("PATCH", `/api/tasks/${other.id}`, { topicId: here.id });
    doc = await ok<CanvasDoc>("GET", `/api/topics/${here.id}/canvas`);
    expect(doc.nodes.map((n) => [n.id, n.kind])).toEqual([
      ["r1", "task"],
      ["r2", "ref"],
    ]);
  });

  it("annotates replies and sends the annotations back as one message", async () => {
    const { session } = await createTask("first reply");
    await until(async () => (await lastAgentText(session.id)) === "FAKE: first reply", "first reply");
    await ok("POST", `/api/sessions/${session.id}/messages`, { text: "second reply" });
    await until(async () => (await lastAgentText(session.id)) === "FAKE: second reply", "second reply");
    const agents = (await items(session.id)).filter((i) => i.type === "agent");
    const userItem = (await items(session.id)).find((i) => i.type === "user")!;

    // Validation: only agent replies, non-empty quote and note, a real range.
    expect((await api("POST", `/api/sessions/${session.id}/annotations`, { itemId: userItem.id, quote: "x", start: 0, end: 1, note: "n" })).status).toBe(400);
    expect((await api("POST", `/api/sessions/${session.id}/annotations`, { itemId: agents[0]!.id, quote: "x", start: 0, end: 1, note: " " })).status).toBe(400);
    expect((await api("POST", `/api/sessions/${session.id}/annotations`, { itemId: agents[0]!.id, quote: "x", start: 3, end: 3, note: "n" })).status).toBe(400);
    expect((await api("POST", `/api/sessions/${session.id}/annotations`, { itemId: agents[0]!.id, quote: "x", start: 0, end: 9999, note: "n" })).status).toBe(400);
    expect((await api("POST", `/api/sessions/${session.id}/annotations/send`)).status).toBe(400);

    // Created out of order on purpose: the summary follows reply order.
    const later = await ok<Annotation>("POST", `/api/sessions/${session.id}/annotations`, { itemId: agents[1]!.id, quote: "second", start: 6, end: 12, prefix: "FAKE: ", suffix: " reply", note: "这里要改" });
    const earlier = await ok<Annotation>("POST", `/api/sessions/${session.id}/annotations`, { itemId: agents[0]!.id, quote: "first", start: 6, end: 11, note: "这里不对" });
    const scrap = await ok<Annotation>("POST", `/api/sessions/${session.id}/annotations`, { itemId: agents[0]!.id, quote: "reply", start: 12, end: 17, note: "删掉我" });
    expect(later).toMatchObject({ prefix: "FAKE: ", suffix: " reply", sentAt: null });
    expect((await ok<Annotation>("PATCH", `/api/annotations/${earlier.id}`, { note: "这里不对，换一种写法" })).note).toBe("这里不对，换一种写法");
    expect(await ok("DELETE", `/api/annotations/${scrap.id}`)).toEqual({ ok: true });
    expect((await ok<Annotation[]>("GET", `/api/sessions/${session.id}/annotations`)).map((a) => a.id).sort()).toEqual([earlier.id, later.id].sort());

    // Numbered in the order they were made (批注1 is the one made first); deleting one renumbers nothing.
    expect([later.n, earlier.n, scrap.n]).toEqual([1, 2, 3]);

    // 2026-10-15: a message refers to annotations (批注1…) after its own text instead of sending them on their own.
    await ok("POST", `/api/sessions/${session.id}/messages`, { text: "按批注改", annotations: [earlier.id, later.id] });
    const expected = composeAnnotationRefs("按批注改", [
      { n: 2, quote: "first", note: "这里不对，换一种写法" },
      { n: 1, quote: "second", note: "这里要改" },
    ]);
    await until(async () => (await items(session.id)).some((i) => i.type === "user" && i.text === expected), "message with references");
    expect(expected).toBe("按批注改\n\n【引用的批注】\n【批注1】针对你回复中的这段：\n> second\n我的批注：这里要改\n\n【批注2】针对你回复中的这段：\n> first\n我的批注：这里不对，换一种写法");
    const after = await ok<Annotation[]>("GET", `/api/sessions/${session.id}/annotations`);
    expect(after.every((a) => a.sentAt)).toBe(true);

    // Sent annotations are frozen, nothing is left to send at once, but a sent one can be referred to again.
    expect((await api("PATCH", `/api/annotations/${earlier.id}`, { note: "again" })).status).toBe(409);
    // 2026-10-19: a sent one can still be pinned to the top of the panel, and unpinned.
    const pinned = await ok<Annotation>("PATCH", `/api/annotations/${earlier.id}`, { pinned: true });
    expect(pinned.pinnedAt).toBeTruthy();
    expect(pinned.note).toBe("这里不对，换一种写法");
    expect((await ok<Annotation>("PATCH", `/api/annotations/${earlier.id}`, { pinned: true })).pinnedAt).toBe(pinned.pinnedAt);
    expect((await ok<Annotation>("PATCH", `/api/annotations/${earlier.id}`, { pinned: false })).pinnedAt).toBeNull();
    expect((await api("PATCH", `/api/annotations/${earlier.id}`, { pinned: "yes" })).status).toBe(400);
    expect((await api("PATCH", `/api/annotations/${earlier.id}`, {})).status).toBe(400);
    expect((await api("POST", `/api/sessions/${session.id}/annotations/send`)).status).toBe(400);
    await until(async () => (await lastAgentText(session.id)) === `FAKE: ${expected}`, "reply to the references");
    await ok("POST", `/api/sessions/${session.id}/messages`, { annotations: [later.id] });
    await until(async () => (await items(session.id)).some((i) => i.type === "user" && i.text.startsWith("【引用的批注】\n【批注1】")), "referred again");
    // Annotations of another session are refused.
    const other = await createTask("other");
    expect((await api("POST", `/api/sessions/${other.session.id}/messages`, { text: "x", annotations: [later.id] })).status).toBe(400);

    // The one-click summary of the unsent ones still exists and writes the same block.
    const fresh = await ok<Annotation>("POST", `/api/sessions/${session.id}/annotations`, { itemId: agents[0]!.id, quote: "reply", start: 12, end: 17, note: "再看看" });
    expect(fresh.n).toBe(4);
    await until(async () => ((await lastAgentText(session.id)) ?? "").startsWith("FAKE: 【引用的批注】"), "second reply to the references");
    const result = await ok<{ mode: string; sent: Annotation[] }>("POST", `/api/sessions/${session.id}/annotations/send`);
    expect(result.sent.map((a) => a.id)).toEqual([fresh.id]);
    expect(result.sent[0]!.sentAt).not.toBeNull();
  });
  it("keeps attachments: raw image upload, the file back (header or ?token=), images only", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082", "hex");
    const up = await fetch(`${http.url}/api/attachments?name=${encodeURIComponent("截图.png")}&type=image/png`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "image/png" },
      body: png,
    });
    expect(up.status).toBe(200);
    const a = (await up.json()) as { id: string; name: string; mime: string; size: number; path: string };
    expect(a).toMatchObject({ name: "截图.png", mime: "image/png", size: png.length });
    expect(a.path.startsWith(join(root))).toBe(true);
    const back = await fetch(`${http.url}/api/attachments/${a.id}`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(back.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await back.arrayBuffer()).equals(png)).toBe(true);
    // An <img> sends the token in the query; that works only on this route and only with the right token.
    expect((await fetch(`${http.url}/api/attachments/${a.id}?token=${TOKEN}`)).status).toBe(200);
    expect((await fetch(`${http.url}/api/attachments/${a.id}?token=wrong`)).status).toBe(401);
    expect((await fetch(`${http.url}/api/state?token=${TOKEN}`)).status).toBe(401);
    // Images only; unknown ids are 404 (and cannot reach outside the folder).
    const text = await fetch(`${http.url}/api/attachments?type=text/plain`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: "hi" });
    expect(text.status).toBe(400);
    expect((await api("GET", "/api/attachments/att-..%2F..%2Fstudio.db")).status).toBe(404);
  });

  it("sends a message with images by attachment id, text optional", async () => {
    const { session } = await createTask();
    await until(async () => (await lastAgentText(session.id)) === "FAKE: hello", "first reply");
    const up = await fetch(`${http.url}/api/attachments?type=image/png`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "image/png" }, body: Buffer.from("png") });
    const a = (await up.json()) as { id: string; path: string };
    expect(await ok("POST", `/api/sessions/${session.id}/messages`, { attachments: [a.id] })).toEqual({ mode: "start" });
    await until(async () => (await lastAgentText(session.id)) === "FAKE:  [images: 1]", "reply to the image");
    expect((await items(session.id)).filter((i) => i.type === "user").at(-1)).toMatchObject({ text: "", images: [{ id: a.id, path: a.path }] });
    // Unknown ids, a bad list, or nothing at all are refused before anything is sent.
    expect((await api("POST", `/api/sessions/${session.id}/messages`, { text: "x", attachments: ["att-00000000-0000-4000-8000-000000000000"] })).status).toBe(400);
    expect((await api("POST", `/api/sessions/${session.id}/messages`, { text: "x", attachments: "nope" })).status).toBe(400);
    expect((await api("POST", `/api/sessions/${session.id}/messages`, { text: " ", attachments: [] })).status).toBe(400);
  });

  it("starts a task whose first message carries images (the new-task page, 2026-10-19)", async () => {
    const up = await fetch(`${http.url}/api/attachments?type=image/png`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "image/png" }, body: Buffer.from("png") });
    const a = (await up.json()) as { id: string; path: string };
    const { task, session } = await ok<{ task: Task; session: Session }>("POST", "/api/tasks", { firstSession: { profileId: "p-ds", text: "看看这张图", attachments: [a.id] } });
    expect(task.title).toBe("看看这张图");
    await until(async () => (await lastAgentText(session.id)) === "FAKE: 看看这张图 [images: 1]", "reply to the first message with its image");
    expect((await items(session.id)).filter((i) => i.type === "user")).toMatchObject([{ text: "看看这张图", images: [{ id: a.id, path: a.path }] }]);
    // An unknown image is refused before the task is made.
    const before = (await ok<StateSnapshot>("GET", "/api/state")).tasks.length;
    expect((await api("POST", "/api/tasks", { firstSession: { profileId: "p-ds", text: "x", attachments: ["att-00000000-0000-4000-8000-000000000000"] } })).status).toBe(400);
    expect((await ok<StateSnapshot>("GET", "/api/state")).tasks.length).toBe(before);
  });

  it("lists a git project's files (tracked and untracked, not ignored) with fuzzy search and recent changes", async () => {
    const dir = join(root, "alpha");
    const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, stdio: "ignore" });
    mkdirSync(join(dir, "src", "app"), { recursive: true });
    mkdirSync(join(dir, "node_modules", "lib"), { recursive: true });
    writeFileSync(join(dir, "src", "app", "main.ts"), "export {};\n");
    writeFileSync(join(dir, "README.md"), "# alpha\n");
    writeFileSync(join(dir, ".gitignore"), "node_modules/\n*.log\n");
    writeFileSync(join(dir, "node_modules", "lib", "main.js"), "");
    writeFileSync(join(dir, "debug.log"), "");
    run("init", "-q");
    run("add", ".");
    run("commit", "-q", "-m", "init");
    writeFileSync(join(dir, "README.md"), "# alpha, changed\n");
    writeFileSync(join(dir, "src", "app", "new-main.ts"), "");
    const ws = await ok<Workspace>("POST", "/api/workspaces", { path: dir });

    const all = await ok<ProjectFiles>("GET", `/api/workspaces/${ws.id}/files`);
    expect(all).toMatchObject({ root: dir, source: "git", partial: false });
    expect(all.files.map((f) => f.path).sort()).toEqual([".gitignore", "README.md", "src/app/main.ts", "src/app/new-main.ts"]);
    expect(all.files.find((f) => f.path === "README.md")).toMatchObject({ size: expect.any(Number), modifiedAt: expect.any(String) });

    const found = await ok<ProjectFiles>("GET", `/api/workspaces/${ws.id}/files?q=main&limit=1`);
    expect(found.total).toBe(2);
    expect(found.files).toEqual([expect.objectContaining({ path: "src/app/main.ts", match: [8, 9, 10, 11] })]);

    const recent = await ok<ProjectFiles>("GET", `/api/workspaces/${ws.id}/files/recent`);
    expect(Object.fromEntries(recent.files.map((f) => [f.path, f.change]))).toEqual({ "README.md": "M", "src/app/new-main.ts": "??" });
  });

  it("walks a project without git, skipping build output", async () => {
    const dir = join(root, "beta");
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(join(dir, "src", "index.ts"), "");
    writeFileSync(join(dir, "dist", "index.js"), "");
    const ws = await ok<Workspace>("POST", "/api/workspaces", { path: dir });
    const all = await ok<ProjectFiles>("GET", `/api/workspaces/${ws.id}/files?q=index`);
    expect(all).toMatchObject({ source: "walk", total: 1, files: [{ path: "src/index.ts", size: 0 }] });
    const recent = await ok<ProjectFiles>("GET", `/api/workspaces/${ws.id}/files/recent`);
    expect(recent.files.map((f) => f.path)).toEqual(["src/index.ts"]);
    expect((await api("GET", "/api/workspaces/nope/files")).status).toBe(404);
  });
});
