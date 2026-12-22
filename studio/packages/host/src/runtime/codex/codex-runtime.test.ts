import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attachment, HostEvent, ModelProfile, Session, SessionItem, Workspace } from "@amo-studio/protocol";
import { Store } from "../../store/store.js";
import { describeReview, CodexRuntime } from "./codex-runtime.js";
import { FakeServers } from "./fake-servers.test-support.js";
import { CodexRpcClient } from "./rpc-client.js";

const PROFILES: ModelProfile[] = [
  { id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" },
  { id: "p-default", label: "Default", runtime: "codex", provider: null, model: null },
];

let store: Store;
let servers: FakeServers;
let runtime: CodexRuntime;
let events: HostEvent[];
let workspace: Workspace;
let taskId: string;

beforeEach(() => {
  store = new Store(":memory:");
  servers = new FakeServers(PROFILES);
  runtime = new CodexRuntime({ store, servers, profiles: PROFILES });
  events = [];
  runtime.on("event", (e) => events.push(e));
  workspace = store.addWorkspace({ path: "C:/sandbox/ws", name: "ws" });
  taskId = store.createTask({ title: "t", workspaceId: workspace.id }).id;
});

afterEach(async () => {
  await servers.close();
  store.close();
});

const until = async (pred: () => boolean, label = "condition", timeoutMs = 4000) => {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};
const items = (sessionId: string) => store.listItems(sessionId);
const session = (id: string) => store.getSession(id)!;
const lastAgent = (sessionId: string) => items(sessionId).filter((i): i is Extract<SessionItem, { type: "agent" }> => i.type === "agent").at(-1);
const idle = (id: string) => () => session(id).status === "idle" && !items(id).some((i) => i.type === "agent" && i.streaming);

describe("CodexRuntime", () => {
  // R6-41 (2026-12-22): as Claude's (claude-models.test.ts).
  it("answers an old model list at once, asks again behind it and tells when it changed", async () => {
    const told = vi.fn();
    runtime.on("models", told);
    const first = (await runtime.choices("p-ds")).models;
    const handle = await servers.ensure("p-ds");
    const real = handle.client.request.bind(handle.client) as (...a: unknown[]) => Promise<unknown>;
    vi.spyOn(handle.client, "request").mockImplementation((async (method: string, params: unknown) => {
      const r = await real(method, params);
      if (method !== "model/list") return r;
      const { data } = r as { data: Array<Record<string, unknown>> };
      return { data: [...data, { ...data[0], id: "gpt-new", model: "gpt-new", displayName: "GPT New", isDefault: false }] };
    }) as never);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 11 * 60_000);
    try {
      expect((await runtime.choices("p-ds")).models).toEqual(first);
      await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
      expect((await runtime.choices("p-ds")).models.map((m) => m.id)).toEqual([...first.map((m) => m.id), "gpt-new"]);
      expect(told).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("starts a session, streams the reply and settles to idle", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "hello" });
    expect(s.runtimeRef).toBeTruthy();
    expect(s.title).toBe("hello");
    await until(idle(s.id), "idle");
    expect(items(s.id).map((i) => i.type)).toEqual(["turn", "user", "agent"]);
    expect(lastAgent(s.id)).toMatchObject({ markdown: "FAKE: hello", streaming: false });
    const types = new Set(events.map((e) => e.type));
    expect([...types]).toEqual(expect.arrayContaining(["session.upserted", "item.appended", "item.delta", "item.updated"]));
    const fake = servers.fakes.get("p-ds")!;
    expect(fake.threads.get(s.runtimeRef!)!.modelProvider).toBe("amo-ds");
  });

  it("loads a thread again before a turn when its AMO tools are out of date: unsubscribed, unloaded, resumed (AMO MCP 瘦身, 2026-11-26)", async () => {
    let stale = false;
    const asked: string[] = [];
    // The client lists again a moment after resume answers: the turn waits for that (R3-9).
    let callsWhenListed = -1;
    const amoToolsListed = () => new Promise<boolean>((r) => setTimeout(() => ((callsWhenListed = methods().length), r(true)), 50));
    const own = new CodexRuntime({ store, servers, profiles: PROFILES, amoToolsStale: (id) => (asked.push(id), stale), amoToolsListed });
    // A thread with no turn yet cannot be resumed (no rollout): not even asked.
    const s = await own.startSession({ taskId, topicId: null, profileId: "p-ds", workspace });
    const fake = servers.fakes.get("p-ds")!;
    const methods = () => fake.calls.map((c) => c.method).filter((m) => m.startsWith("thread/") || m === "turn/start");
    await own.sendMessage(s.id, "one");
    await until(idle(s.id), "first turn");
    expect(asked).toEqual([]);
    // Up to date: asked, nothing done.
    const before = methods().length;
    await own.sendMessage(s.id, "two");
    await until(() => lastAgent(s.id)?.markdown === "FAKE: two" && idle(s.id)(), "second turn");
    expect(asked).toEqual([s.id]);
    expect(methods().slice(before)).toEqual(["turn/start"]);
    // Out of date: unsubscribed (the fake unloads it, thread/closed), resumed, then the turn — on the same thread.
    stale = true;
    const at = methods().length;
    await own.sendMessage(s.id, "three");
    await until(() => lastAgent(s.id)?.markdown === "FAKE: three" && idle(s.id)(), "third turn");
    expect(methods().slice(at)).toEqual(["thread/unsubscribe", "thread/resume", "turn/start"]);
    expect(methods().slice(at, callsWhenListed)).toEqual(["thread/unsubscribe", "thread/resume"]);
    expect(session(s.id).runtimeRef).toBe(s.runtimeRef);
  });

  it("says which MCP servers that are on Codex cannot take (SSE), instead of leaving them out unsaid (2026-11-09)", async () => {
    (servers as FakeServers & { unsupportedMcp(): Array<{ name: string; type: string }> }).unsupportedMcp = () => [{ name: "gorilla-canvas", type: "sse" }];
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace });
    const notices = items(s.id).filter((i) => i.type === "notice");
    expect(notices).toEqual([expect.objectContaining({ level: "warning", message: expect.stringContaining("没带上 MCP：gorilla-canvas（SSE 连接）。Codex 不支持这种连接方式") })]);
  });

  it("lists a model's fast tier and sends it as serviceTier only when Fast is chosen (stage 13)", async () => {
    const c = await runtime.choices("p-default");
    expect(c.models.find((m) => m.id === "fake-model")).toMatchObject({ isDefault: true, fast: { tier: "priority", description: "2x speed, increased usage" } });
    expect(c.models.find((m) => m.id === "fake-slow")!.fast).toBeUndefined();

    const tiers = () => servers.fakes.get("p-default")!.calls.filter((x) => x.method === "turn/start").map((x) => (x.params as { serviceTier?: string }).serviceTier ?? "(inherit)");
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-default", workspace, text: "one" });
    await until(idle(s.id), "idle 1");
    await runtime.setOptions(s.id, { fast: true });
    await runtime.sendMessage(s.id, "two");
    await until(() => tiers().length === 2 && idle(s.id)(), "idle 2");
    await runtime.setOptions(s.id, { fast: false });
    await runtime.sendMessage(s.id, "three");
    await until(() => tiers().length === 3 && idle(s.id)(), "idle 3");
    // Fast on a model without a fast tier runs at standard speed.
    await runtime.setOptions(s.id, { fast: true, model: "fake-slow" });
    await runtime.sendMessage(s.id, "four");
    await until(() => tiers().length === 4 && idle(s.id)(), "idle 4");
    expect(tiers()).toEqual(["(inherit)", "priority", "default", "default"]);
    expect(session(s.id).options).toEqual({ fast: true, model: "fake-slow" });
  });

  it("keeps whose word a message is on its row: one that starts a turn, a steered one, one typed in the attached terminal (R4-27)", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "[[busy: 1500]]", by: { kind: "session", sessionId: "s-lead" } });
    await until(() => items(s.id).some((i) => i.type === "tool" && i.status === "running"), "the command");
    await runtime.sendMessage(s.id, "插一句", [], { by: { kind: "person" } });
    await until(() => items(s.id).some((i) => i.type === "user" && i.text === "插一句" && !i.delivery) && idle(s.id)(), "idle");
    await runtime.sendMessage(s.id, "没说是谁");
    await until(() => items(s.id).some((i) => i.type === "user" && i.text === "没说是谁") && idle(s.id)(), "idle 2");
    // Studio's own messages stay what they are while a terminal shares the session; only the terminal's are the person's.
    runtime.setWriter(s.id, "terminal-shared");
    const { url, token, threadId } = await runtime.attachInfo(s.id);
    const tui = await CodexRpcClient.connect({ url, token });
    await tui.request("turn/start", { threadId, input: [{ type: "text", text: "终端里打的", text_elements: [] }] });
    await until(() => items(s.id).some((i) => i.type === "user" && i.text === "终端里打的") && idle(s.id)(), "the terminal's turn");
    tui.close();
    expect(items(s.id).flatMap((i) => (i.type === "user" ? [[i.text, i.by?.kind]] : []))).toEqual([["[[busy: 1500]]", "session"], ["插一句", "person"], ["没说是谁", undefined], ["终端里打的", "person"]]);
  });

  it("never sends a speed tier on a profile whose models have none (DeepSeek)", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "one", options: { fast: true } });
    await until(idle(s.id), "idle");
    expect((await runtime.choices("p-ds")).models.some((m) => m.fast)).toBe(false);
    const sent = servers.fakes.get("p-ds")!.calls.find((x) => x.method === "turn/start")!.params as Record<string, unknown>;
    expect("serviceTier" in sent).toBe(false);
  });

  it("routes approvals to the person and records the decision", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "[[shell: cmd /c echo x]]" });
    await until(() => session(s.id).status === "awaiting-approval", "awaiting-approval");
    const approval = items(s.id).find((i) => i.type === "approval")!;
    expect(approval).toMatchObject({ kind: "command", summary: "cmd /c echo x", state: "pending" });
    await runtime.respondApproval(s.id, (approval as Extract<SessionItem, { type: "approval" }>).approvalId, "accept");
    await until(idle(s.id), "idle");
    expect(store.getItem(approval.id)).toMatchObject({ state: "accepted" });
    expect(items(s.id).find((i) => i.type === "tool")).toMatchObject({ name: "shell", status: "completed" });
    expect(lastAgent(s.id)!.markdown).toBe("FAKE-RAN");
    await expect(runtime.respondApproval(s.id, "0", "decline")).rejects.toThrow(/not pending/);
  });

  it("lets through what the person's rules allow, without waiting (R5-3)", async () => {
    const asked: unknown[] = [];
    // Servers of its own: the other runtime of this file would take the request too.
    const own = new FakeServers(PROFILES);
    const ruled = new CodexRuntime({ store, servers: own, profiles: PROFILES, approvalRules: (ask) => (asked.push(ask), ask.text === "git status" ? [{ id: "pr-1", label: "git status …" }] : null) });
    const s = await ruled.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "[[shell: git status]]" });
    await until(idle(s.id), "idle");
    expect(items(s.id).find((i) => i.type === "approval")).toMatchObject({ state: "accepted", rules: [{ id: "pr-1", label: "git status …" }] });
    expect(lastAgent(s.id)!.markdown).toBe("FAKE-RAN");
    expect(asked).toEqual([expect.objectContaining({ sessionId: s.id, kind: "command", text: "git status", shell: null, cwd: workspace.path })]);
    // Not allowed: the person is asked as before.
    await ruled.sendMessage(s.id, "[[shell: git push]]");
    await until(() => session(s.id).status === "awaiting-approval", "awaiting-approval");
    expect(items(s.id).filter((i) => i.type === "approval").at(-1)).toMatchObject({ state: "pending" });
    await own.close();
  });

  it("asks in 帮我审批 even what a rule allows: the review agent wanted the person (R5-3)", async () => {
    const asked: unknown[] = [];
    const own = new FakeServers(PROFILES);
    const ruled = new CodexRuntime({ store, servers: own, profiles: PROFILES, approvalRules: (ask) => (asked.push(ask), [{ id: "pr-1", label: "git status …" }]) });
    const s = await ruled.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "[[shell: git status]]", options: { permission: "auto-review" } });
    await until(() => session(s.id).status === "awaiting-approval", "awaiting-approval");
    expect(items(s.id).find((i) => i.type === "approval")).toMatchObject({ state: "pending" });
    expect(asked).toEqual([]);
    await own.close();
  });

  it("完全访问 chosen mid-turn accepts what the turn waits for, and what it asks next (2026-10-22)", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "[[shell: cmd /c echo x]]" });
    await until(() => session(s.id).status === "awaiting-approval", "awaiting-approval");
    await runtime.setOptions(s.id, { permission: "full-auto" });
    await until(idle(s.id), "idle");
    expect(items(s.id).find((i) => i.type === "approval")).toMatchObject({ state: "accepted" });
    expect(lastAgent(s.id)!.markdown).toBe("FAKE-RAN");
    // A request that comes while the option is on is accepted as it comes.
    await runtime.sendMessage(s.id, "[[shell: cmd /c echo y]]");
    await until(() => items(s.id).filter((i) => i.type === "approval").length === 2 && idle(s.id)(), "second accepted");
    expect(items(s.id).filter((i) => i.type === "approval").at(-1)).toMatchObject({ state: "accepted" });
  });

  it("turns an MCP tool elicitation into an approval card and answers with an action", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "[[elicit]]" });
    await until(() => session(s.id).status === "awaiting-approval", "awaiting-approval");
    const approval = items(s.id).find((i) => i.type === "approval") as Extract<SessionItem, { type: "approval" }>;
    expect(approval).toMatchObject({ kind: "permissions", summary: 'Allow the amo MCP server to run tool "canvas_group_create"?', detail: "MCP：amo", state: "pending" });
    await runtime.respondApproval(s.id, approval.approvalId, "accept");
    await until(idle(s.id), "idle");
    expect(lastAgent(s.id)!.markdown).toBe("FAKE-ELICITED: accept");

    await runtime.sendMessage(s.id, "[[elicit]]");
    await until(() => items(s.id).filter((i) => i.type === "approval").length === 2 && session(s.id).status === "awaiting-approval", "second elicitation");
    const second = items(s.id).filter((i) => i.type === "approval").at(-1) as Extract<SessionItem, { type: "approval" }>;
    await runtime.respondApproval(s.id, second.approvalId, "decline");
    await until(() => lastAgent(s.id)?.markdown === "FAKE-ELICITED: decline" && idle(s.id)(), "declined");
  });

  it("marks an approval answered by another client (e.g. the attached TUI) as resolved elsewhere", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "seed" });
    await until(idle(s.id), "seed");
    const fake = servers.fakes.get("p-ds")!;
    const tui = await CodexRpcClient.connect({ url: fake.url, token: fake.token });
    tui.on("request", (r) => tui.respond(r.id, { decision: "decline" }));
    await tui.request("thread/resume", { threadId: s.runtimeRef! } as never);
    await runtime.sendMessage(s.id, "[[shell: cmd /c echo y]]");
    await until(idle(s.id), "idle");
    const approval = items(s.id).find((i) => i.type === "approval")!;
    expect(store.getItem(approval.id)).toMatchObject({ state: "resolved-elsewhere" });
    expect(lastAgent(s.id)!.markdown).toBe("FAKE-DENIED");
    tui.close();
  });

  it("forks with an explicit provider and records the parent once", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "seed" });
    await until(idle(s.id), "seed");
    const fork = await runtime.fork(s.id);
    expect(fork).toMatchObject({ kind: "fork", parentId: s.id, profileId: "p-ds" });
    expect(store.listSessions({ taskId }).filter((x) => x.kind === "fork")).toHaveLength(1);
    expect(servers.fakes.get("p-ds")!.threads.get(fork.runtimeRef!)!.modelProvider).toBe("amo-ds");
    expect(items(fork.id).some((i) => i.type === "notice")).toBe(false);
  });

  it("forks through a chosen turn, as a peer with its own title and options (分支, 2026-11-10)", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "first" });
    await until(idle(s.id), "first");
    await runtime.sendMessage(s.id, "second");
    await until(() => items(s.id).filter((i) => i.type === "turn" && i.state === "completed").length === 2, "second");
    const first = items(s.id).find((i) => i.type === "turn")!;
    const fork = await runtime.fork(s.id, { through: { turnId: first.type === "turn" ? first.turnId : "" }, peer: true, title: "只到第一轮", options: { effort: "low" } });
    expect(fork).toMatchObject({ kind: "main", parentId: null, title: "只到第一轮", options: { effort: "low" } });
    expect(servers.fakes.get("p-ds")!.threads.get(fork.runtimeRef!)!.turns).toHaveLength(1);
    expect(servers.fakes.get("p-ds")!.threads.get(s.runtimeRef!)!.turns).toHaveLength(2);
  });

  it("adopts a fork made by another client and warns when its provider drifted", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "seed" });
    await until(idle(s.id), "seed");
    const fake = servers.fakes.get("p-ds")!;
    const other = await CodexRpcClient.connect({ url: fake.url, token: fake.token });
    // A TUI /fork sends no provider; force a different one to simulate the drift seen with a mismatched server default.
    const r = await other.request("thread/fork", { threadId: s.runtimeRef!, modelProvider: "openai" } as never);
    await until(() => !!store.findSessionByRuntimeRef("codex", r.thread.id), "fork adopted");
    const child = store.findSessionByRuntimeRef("codex", r.thread.id)!;
    expect(child).toMatchObject({ kind: "fork", parentId: s.id });
    expect(items(child.id).find((i) => i.type === "notice")).toMatchObject({ level: "warning" });
    other.close();
  });

  it("records subagents as child sessions with a summary item in the parent", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "[[subagent]]" });
    await until(idle(s.id), "idle");
    const sub = store.listSessions({ taskId }).find((x) => x.kind === "sub")!;
    expect(sub.parentId).toBe(s.id);
    await until(() => session(sub.id).status === "completed", "sub completed");
    expect(items(s.id).find((i) => i.type === "subagent")).toMatchObject({ childSessionId: sub.id });
    expect(lastAgent(sub.id)!.markdown).toBe("FAKE-SUB-DONE");
  });

  it("steers a running turn and interrupts it", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "[[slow]]" });
    await until(() => events.some((e) => e.type === "item.delta"), "streaming");
    expect(await runtime.sendMessage(s.id, "also this")).toEqual({ mode: "steer" });
    await until(idle(s.id), "idle", 8000);
    expect(items(s.id).filter((i) => i.type === "user").map((i) => (i as { text: string }).text)).toEqual(["[[slow]]", "also this"]);

    await runtime.sendMessage(s.id, "[[slow]]");
    await until(() => session(s.id).status === "running", "running");
    await runtime.interrupt(s.id);
    await until(() => session(s.id).status === "idle", "idle after interrupt");
  });

  // 立即发送 (2026-11-02). `[[busy: ms]]`: a command runs; like Codex 0.165, steered input waits for it to finish and is
  // dropped when the turn is interrupted first.
  const userRows = (sessionId: string, text: string) => items(sessionId).filter((i): i is Extract<SessionItem, { type: "user" }> => i.type === "user" && i.text === text);
  const turnStates = (sessionId: string) => items(sessionId).flatMap((i) => (i.type === "turn" ? [i.state] : []));
  const busy = async (ms: number) => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: `[[busy: ${ms}]]` });
    await until(() => items(s.id).some((i) => i.type === "tool" && i.status === "running"), "command running");
    return s;
  };

  it("messages sent at once to an idle session all go in: one starts the turn, the rest wait for it and are steered (R6-14)", async () => {
    // Until a turn's turn/started is handled the session looks idle; a second turn/start then was refused by Codex
    // ("a turn is already active": squads.test 进度摘要, under load, when the person wrote as two 结果 came in).
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "hello" });
    await until(idle(s.id), "first turn");
    const sent = await Promise.all(["one", "two", "three"].map((t) => runtime.sendMessage(s.id, t)));
    expect(sent.filter((r) => r.mode === "start").length).toBeGreaterThanOrEqual(1);
    await until(() => idle(s.id)() && ["one", "two", "three"].every((t) => userRows(s.id, t).length === 1 && userRows(s.id, t)[0]!.delivery === undefined), "all read", 8000);
  });

  it("a message sent as a compaction starts (its turn/started not in yet) goes into it, not refused (R6-14)", async () => {
    // Compaction and review start their turns outside startClaim: the fake's compaction holds the thread at once and says
    // turn/started 20 ms later, so a turn/start meanwhile is refused and falls back to steering.
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "hello" });
    await until(idle(s.id), "first turn");
    await runtime.runCommand(s.id, "compact", "");
    await runtime.sendMessage(s.id, "after compact");
    await until(() => idle(s.id)() && userRows(s.id, "after compact").length === 1 && userRows(s.id, "after compact")[0]!.delivery === undefined, "read", 8000);
  });

  it("插话 shows at once as waiting, and settles in place when Codex reads it", async () => {
    const s = await busy(600);
    expect(await runtime.sendMessage(s.id, "after the command")).toEqual({ mode: "steer" });
    expect(userRows(s.id, "after the command")).toMatchObject([{ delivery: "waiting" }]);
    await until(idle(s.id), "idle");
    expect(lastAgent(s.id)!.markdown).toBe("FAKE-STEERED: after the command");
    expect(userRows(s.id, "after the command")).toHaveLength(1);
    expect(userRows(s.id, "after the command")[0]!.delivery).toBeUndefined();
  });

  it("立即发送 on a waiting message interrupts the turn, and the message runs as the next one", async () => {
    const s = await busy(10_000);
    await runtime.sendMessage(s.id, "read this now");
    const row = userRows(s.id, "read this now")[0]!;
    await runtime.sendNow(s.id, row.id);
    await until(() => idle(s.id)() && lastAgent(s.id)?.markdown === "FAKE: read this now", "answered", 4000);
    expect(turnStates(s.id)).toEqual(["interrupted", "completed"]);
    expect(userRows(s.id, "read this now")).toHaveLength(1);
    expect(store.getItem(row.id)).not.toHaveProperty("delivery");
  });

  it("立即发送 from the composer (now) does the same in one go", async () => {
    const s = await busy(10_000);
    expect(await runtime.sendMessage(s.id, "now please", [], { now: true })).toEqual({ mode: "steer" });
    await until(() => idle(s.id)() && lastAgent(s.id)?.markdown === "FAKE: now please", "answered", 4000);
    expect(turnStates(s.id)).toEqual(["interrupted", "completed"]);
    expect(userRows(s.id, "now please")).toHaveLength(1);
  });

  it("停止 with messages waiting: they are not lost (Codex drops them), they go on as the next turn", async () => {
    const s = await busy(10_000);
    await runtime.sendMessage(s.id, "keep one");
    await runtime.sendMessage(s.id, "keep two");
    await runtime.interrupt(s.id);
    // The first opens the turn; the second is steered into it, or (the fake's turn is over at once) opens the next.
    await until(() => idle(s.id)() && items(s.id).some((i) => i.type === "agent" && /keep two/.test(i.markdown)), "the second answered", 4000);
    expect(items(s.id).some((i) => i.type === "agent" && i.markdown.startsWith("FAKE: keep one"))).toBe(true);
    expect(userRows(s.id, "keep one")).toHaveLength(1);
    expect(userRows(s.id, "keep two")).toHaveLength(1);
    expect(items(s.id).filter((i) => i.type === "user" && i.delivery)).toEqual([]);
  });

  it("a message taken on to the next turn brings the thread to its AMO tools first, as a turn sent does (R3-9)", async () => {
    let stale = false;
    const own = new CodexRuntime({ store, servers, profiles: PROFILES, amoToolsStale: () => stale, amoToolsListed: async () => true });
    const s = await own.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: `[[busy: 10000]]` });
    await until(() => items(s.id).some((i) => i.type === "tool" && i.status === "running"), "command running");
    expect(await own.sendMessage(s.id, "after the load")).toEqual({ mode: "steer" });
    // The running turn loaded a group meanwhile: the message it never read goes on with the new list.
    stale = true;
    const fake = servers.fakes.get("p-ds")!;
    const methods = () => fake.calls.map((c) => c.method).filter((m) => m.startsWith("thread/") || m === "turn/start");
    const at = methods().length;
    await own.interrupt(s.id);
    await until(() => idle(s.id)() && lastAgent(s.id)?.markdown === "FAKE: after the load", "taken on", 4000);
    expect(methods().slice(at)).toEqual(["thread/unsubscribe", "thread/resume", "turn/start"]);
  });

  it("重新发送 sends a message Codex never read as the same row", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "hello" });
    await until(idle(s.id), "idle");
    // As left by an app-server that went away before reading it.
    const lost = store.appendItem({ id: "i-lost", sessionId: s.id, createdAt: new Date().toISOString(), type: "user", text: "lost words", delivery: "unsent" });
    expect(await runtime.resend(s.id, lost.id)).toEqual({ mode: "start" });
    await until(() => idle(s.id)() && lastAgent(s.id)?.markdown === "FAKE: lost words", "sent again");
    expect(userRows(s.id, "lost words")).toHaveLength(1);
    expect(store.getItem(lost.id)).not.toHaveProperty("delivery");
  });

  it("sends images as localImage input, also when steering, and keeps them on the person's item", async () => {
    const image = (n: number): Attachment => ({ id: `att-00000000-0000-4000-8000-00000000000${n}`, name: "a.png", mime: "image/png", size: 1, path: `C:/data/attachments/att-00000000-0000-4000-8000-00000000000${n}.png`, createdAt: "" });
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace });
    await runtime.sendMessage(s.id, "", [image(1)]);
    await until(() => idle(s.id)() && !!lastAgent(s.id), "image reply");
    expect(session(s.id).title).toBe("图片");
    expect(lastAgent(s.id)!.markdown).toBe("FAKE:  [images: 1]");
    const thread = servers.fakes.get("p-ds")!.threads.get(s.runtimeRef!)!;
    expect(thread.turns[0]!.items.find((i) => i.type === "userMessage")!.content).toEqual([{ type: "localImage", path: image(1).path }]);
    expect(items(s.id).find((i) => i.type === "user")).toMatchObject({ text: "", images: [{ id: image(1).id, path: image(1).path }] });

    await runtime.sendMessage(s.id, "[[slow]]");
    await until(() => session(s.id).status === "running", "running");
    expect(await runtime.sendMessage(s.id, "and this", [image(2)])).toEqual({ mode: "steer" });
    await until(idle(s.id), "idle", 8000);
    expect(items(s.id).filter((i) => i.type === "user").at(-1)).toMatchObject({ text: "and this", images: [{ id: image(2).id }] });
  });

  it("archives with descendants, blocks writes, and restores", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "seed" });
    await until(idle(s.id), "seed");
    const fork = await runtime.fork(s.id);
    const archived = await runtime.archive(s.id);
    expect(archived.map((x: Session) => x.id).sort()).toEqual([s.id, fork.id].sort());
    expect(servers.fakes.get("p-ds")!.threads.get(s.runtimeRef!)!.archived).toBe(true);
    await expect(runtime.sendMessage(s.id, "x")).rejects.toThrow(/已归档/);
    await runtime.unarchive(s.id);
    expect(session(fork.id).writer).toBe("workbench");
    expect(servers.fakes.get("p-ds")!.threads.get(s.runtimeRef!)!.archived).toBe(false);
  });

  // R6-15 (2026-12-14): a session started while a channel's catalog gave its model only "none" kept sending "none" after
  // the person gave the model its efforts, and the site refused it. fake-model takes low and high, default high.
  describe("an effort its thread keeps that the model does not take now (R6-15)", () => {
    const efforts = (fake: { calls: Array<{ method: string; params: unknown }> }) => fake.calls.filter((c) => c.method === "turn/start").map((c) => (c.params as { effort?: string }).effort ?? null);
    const reconnect = async () => {
      const fake = servers.fakes.get("p-ds")!;
      const before = fake.calls.filter((c) => c.method === "thread/resume").length;
      servers.handles.get("p-ds")!.client.close();
      await servers.ensure("p-ds");
      await until(() => fake.calls.filter((c) => c.method === "thread/resume").length > before, "resume after reconnect");
    };
    const say = async (id: string, text: string) => {
      await runtime.sendMessage(id, text);
      await until(() => lastAgent(id)?.markdown === `FAKE: ${text}`, text);
      await until(idle(id), `${text} idle`);
    };

    it("goes with the model's default once the resumed thread says it keeps one, and the thread keeps that", async () => {
      const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "seed", options: { model: "fake-model" } });
      await until(idle(s.id), "seed");
      const fake = servers.fakes.get("p-ds")!;
      fake.threads.get(s.runtimeRef!)!.effort = "none";
      await reconnect();
      await say(s.id, "after the catalog was put right");
      await say(s.id, "and again");
      expect(efforts(fake)).toEqual([null, "high", null]);
      expect(fake.threads.get(s.runtimeRef!)!.effort).toBe("high");
    });

    it("leaves alone an effort the model takes, and the one the session chose", async () => {
      const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "seed", options: { model: "fake-model" } });
      await until(idle(s.id), "seed");
      const fake = servers.fakes.get("p-ds")!;
      fake.threads.get(s.runtimeRef!)!.effort = "low";
      await reconnect();
      await say(s.id, "kept low");
      const chose = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "seed two", options: { model: "fake-model", effort: "low" } });
      await until(idle(chose.id), "seed two");
      fake.threads.get(chose.runtimeRef!)!.effort = "none";
      await reconnect();
      await say(chose.id, "chose low");
      expect(efforts(fake)).toEqual([null, null, "low", "low"]);
    });

    it("on a thread that starts keeping one the model does not take (config.toml's, held to an old catalog)", async () => {
      const own = new FakeServers(PROFILES, { threadEffort: "none" });
      const rt = new CodexRuntime({ store, servers: own, profiles: PROFILES });
      try {
        const s = await rt.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "first", options: { model: "fake-model" } });
        await until(idle(s.id), "first");
        expect(efforts(own.fakes.get("p-ds")!)).toEqual(["high"]);
      } finally {
        await own.close();
      }
    });
  });

  it("resubscribes live threads after the server connection comes back", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "seed" });
    await until(idle(s.id), "seed");
    const fake = servers.fakes.get("p-ds")!;
    servers.handles.get("p-ds")!.client.close();
    const before = fake.calls.filter((c) => c.method === "thread/resume").length;
    await servers.ensure("p-ds");
    await until(() => fake.calls.filter((c) => c.method === "thread/resume").length > before, "resume after reconnect");
    await runtime.sendMessage(s.id, "after reconnect");
    await until(() => lastAgent(s.id)?.markdown === "FAKE: after reconnect", "reply after reconnect");
  });

  it("closes pending approvals when the connection drops and picks up the replay after reconnecting", async () => {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "p-ds", workspace, text: "[[shell: cmd /c echo x]]" });
    await until(() => session(s.id).status === "awaiting-approval", "awaiting-approval");
    const first = items(s.id).find((i) => i.type === "approval")!;
    servers.handles.get("p-ds")!.client.close();
    await until(() => (store.getItem(first.id) as { state: string }).state === "resolved-elsewhere", "closed after drop");
    await servers.ensure("p-ds");
    // The fake replays the still-pending request to the new subscriber; it becomes a fresh pending card.
    await until(() => items(s.id).filter((i) => i.type === "approval").length === 2, "replayed approval");
    const replay = items(s.id).filter((i): i is Extract<SessionItem, { type: "approval" }> => i.type === "approval")[1]!;
    expect(replay.state).toBe("pending");
    expect(session(s.id).status).toBe("awaiting-approval");
    await runtime.respondApproval(s.id, replay.approvalId, "accept");
    await until(idle(s.id), "idle after replayed approval");
  });

  it("renews an expired ChatGPT token and reads the quota again (问题 #18)", async () => {
    await servers.ensure("p-default");
    const fake = servers.fakes.get("p-default")!;
    fake.expireToken();
    const usage = await runtime.usage("p-default", true);
    expect(usage).toMatchObject({ note: null, windows: [{ label: "5 小时", usedPercent: 32 }, { label: "每周", usedPercent: 8 }] });
    expect(fake.calls.map((c) => c.method).filter((m) => m.startsWith("account/"))).toEqual(["account/rateLimits/read", "account/read", "account/rateLimits/read"]);
    expect(fake.calls.find((c) => c.method === "account/read")!.params).toEqual({ refreshToken: true });
  });
});

describe("describeReview", () => {
  it("shows the verdict, risk and target of an automatic review, and its reasons when opened", () => {
    expect(
      describeReview(
        { startedAtMs: 1000, completedAtMs: 3500, review: { status: "approved", riskLevel: "low", rationale: "只读命令" }, action: { type: "command", command: "npm test" } },
        "C:/w",
      ),
    ).toEqual({ name: "auto_review", kind: "review", summary: "已批准 · 低风险 · npm test", input: "npm test", detail: "只读命令", durationMs: 2500, status: "completed" });
    expect(describeReview({ startedAtMs: 0, review: { status: "inProgress", riskLevel: null, rationale: null }, action: { type: "applyPatch", files: ["C:/w/src/a.ts"] } }, "C:/w")).toMatchObject({
      summary: "审查中 · src/a.ts",
      status: "running",
    });
    expect(describeReview({ startedAtMs: 0, completedAtMs: 1, review: { status: "denied", riskLevel: "high", rationale: "会删文件" }, action: { type: "command", command: "rm -rf x" } })).toMatchObject({
      summary: "已拒绝 · 高风险 · rm -rf x",
      status: "declined",
    });
  });
});
