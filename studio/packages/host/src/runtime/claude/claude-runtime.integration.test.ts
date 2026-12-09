import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AccountUsage, ModelProfile, SessionItem, Task, Workspace } from "@amo-studio/protocol";
import { MOCK_CLAUDE_MODEL, TINY_PNG_BASE64, removeTempDir, startMockAnthropic, type ClaudeMockServer, mockClaudeProvider } from "@amo-studio/testkit";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { StaticCredentialReader } from "../credentials.js";
import { ClaudeRuntime } from "./claude-runtime.js";
import { writeClaudeLogin } from "./claude-login.js";
import { ClaudeAccounts } from "./accounts.js";

// Integration: Store + ClaudeRuntime + the real Claude Agent SDK against the mock Anthropic API, in a temp
// CLAUDE_CONFIG_DIR. Covers a turn, approvals, queued messages, interrupt, resume and a Host restart. No model budget.

const PROFILES: ModelProfile[] = [{ id: "claude-mock", label: "Mock Claude", runtime: "claude", provider: "mock", model: MOCK_CLAUDE_MODEL, credentialId: "mock" }];
// Created in beforeAll, not at import: when every test is filtered out the hooks do not run and nothing would remove it.
let root: string;
let claudeHome: string;
let wsDir: string;
let mock: ClaudeMockServer;
let store: Store;
let runtime: ClaudeRuntime;
let workspace: Workspace;
let task: Task;

function startRuntime(): ClaudeRuntime {
  return new ClaudeRuntime({
    store,
    profiles: PROFILES,
    providers: { mock: mockClaudeProvider(mock.baseUrl) },
    credentials: new StaticCredentialReader({ mock: "mock-key" }),
    claudeHome,
  });
}

const until = async (pred: () => boolean, label: string, timeoutMs = 60_000) => {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};
const items = (sessionId: string) => store.listItems(sessionId);
const agentTexts = (sessionId: string) => items(sessionId).filter((i): i is Extract<SessionItem, { type: "agent" }> => i.type === "agent" && !i.streaming).map((i) => i.markdown);
const status = (sessionId: string) => store.getSession(sessionId)!.status;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-claude-runtime-"));
  claudeHome = join(root, "claude-home");
  wsDir = join(root, "workspace");
  mkdirSync(wsDir, { recursive: true });
  mock = await startMockAnthropic();
  store = new Store(join(root, "studio.db"));
  runtime = startRuntime();
  workspace = store.addWorkspace({ path: wsDir, name: "ws" });
  task = store.createTask({ title: "claude", workspaceId: workspace.id });
});

afterAll(async () => {
  await runtime?.closeAll();
  store?.close();
  await mock?.close();
  if (root) removeTempDir(root);
});

describe("ClaudeRuntime", () => {
  it("starts with the chosen model and effort, and switches them in a running session", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "opts one", options: { model: "mock-claude-b", effort: "high" } });
    await until(() => agentTexts(s.id).includes("MOCK: opts one") && status(s.id) === "idle", "first reply");
    const first = mock.requests.filter((r) => r.lastUserText === "opts one" && r.tools.length).at(-1)!.body as Record<string, unknown>;
    // Claude Code sends the effort as output_config.effort.
    expect(first).toMatchObject({ model: "mock-claude-b", output_config: { effort: "high" } });
    await runtime.setOptions(s.id, { model: "mock-claude-c", effort: "low", permission: "plan" });
    await runtime.sendMessage(s.id, "opts two");
    await until(() => agentTexts(s.id).includes("MOCK: opts two") && status(s.id) === "idle", "second reply");
    const second = mock.requests.filter((r) => r.lastUserText === "opts two" && r.tools.length).at(-1)!.body as Record<string, unknown>;
    expect(second).toMatchObject({ model: "mock-claude-c", output_config: { effort: "low" } });
  }, 120_000);

  it("keeps on a failed turn the API error the CLI gave as its reply, and tells it to the session it reports to (R3-29)", async () => {
    // As on 12-07: 529 until the CLI gives up (here at once), the error said as a reply, the result an error without `errors`.
    const own = new ClaudeRuntime({
      store,
      profiles: PROFILES,
      providers: { mock: { ...mockClaudeProvider(mock.baseUrl), env: { ...mockClaudeProvider(mock.baseUrl).env, CLAUDE_CODE_MAX_RETRIES: "0" } } },
      credentials: new StaticCredentialReader({ mock: "mock-key" }),
      claudeHome,
    });
    try {
      const s = await own.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[retry:99]] overloaded" });
      await until(() => status(s.id) === "error", "the failed turn");
      expect(agentTexts(s.id).at(-1)).toMatch(/API Error.*529.*Overloaded/s);
      const turn = items(s.id).find((i) => i.type === "turn") as Extract<SessionItem, { type: "turn" }>;
      expect(turn).toMatchObject({ state: "failed", error: agentTexts(s.id).at(-1) });
      const service = new HostService(store, own, PROFILES, { commonDir: join(root, "common") });
      expect(service.collab.matters.turnResult(store.getSession(s.id)!, turn, "s-lead")).toBe(`出错停下了：${turn.error}`);
    } finally {
      await own.closeAll();
    }
  }, 120_000);

  it("runs a turn and continues the same Claude session on the next message", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "hello" });
    expect(s).toMatchObject({ runtime: "claude", kind: "main", title: "hello" });
    expect(s.runtimeRef).toMatch(/^[0-9a-f-]{36}$/);
    await until(() => agentTexts(s.id).includes("MOCK: hello") && status(s.id) === "idle", "first reply");
    expect(items(s.id).map((i) => i.type)).toEqual(["turn", "user", "agent"]);
    // The speed's measure: the model call's output tokens and its time from first output to end (as DSH).
    const turnItem = items(s.id).find((i) => i.type === "turn") as Extract<SessionItem, { type: "turn" }>;
    expect(turnItem.decode?.tokens).toBe(5);
    expect(turnItem.decode?.ms).toBeGreaterThanOrEqual(0);
    // The transcript lives in Studio's config dir, under the id Studio chose.
    const sent = await runtime.sendMessage(s.id, "again");
    expect(sent.mode).toBe("start");
    await until(() => agentTexts(s.id).includes("MOCK: again"), "second reply");
    const last = mock.requests.at(-1)!;
    expect(JSON.stringify(last.body.messages)).toContain("MOCK: hello"); // same conversation
    expect(existsSync(join(claudeHome, "projects"))).toBe(true);
    // Claude Code's own system prompt, as in a terminal; nothing of Studio's added.
    const system = JSON.stringify(last.body.system);
    expect(system.length).toBeGreaterThan(3000);
    expect(system).not.toContain("AMO Studio");
  }, 120_000);

  it("loads the project's CLAUDE.md as a terminal does, and its AGENTS.md when there is no CLAUDE.md", async () => {
    const sent = async (name: string, files: Record<string, string>) => {
      const dir = join(root, name);
      mkdirSync(dir, { recursive: true });
      for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
      const ws = store.addWorkspace({ path: dir, name });
      const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace: ws, text: `md ${name}` });
      await until(() => agentTexts(s.id).includes(`MOCK: md ${name}`) && status(s.id) === "idle", `reply in ${name}`);
      return JSON.stringify(mock.requests.filter((r) => r.lastUserText === `md ${name}` && r.tools.length).at(-1)!.body);
    };
    const both = await sent("ws-both", { "CLAUDE.md": "CLAUDE-MD-MARKER", "AGENTS.md": "AGENTS-MD-MARKER" });
    expect(both).toContain("CLAUDE-MD-MARKER");
    expect(both).not.toContain("AGENTS-MD-MARKER");
    const agentsOnly = await sent("ws-agents", { "AGENTS.md": "AGENTS-ONLY-MARKER" });
    expect(agentsOnly).toContain("AGENTS-ONLY-MARKER");
  }, 120_000);

  it("waits for the person on a command, and runs it once approved", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[shell: mkdir approved-dir]]" });
    await until(() => status(s.id) === "awaiting-approval", "approval");
    const approval = items(s.id).find((i) => i.type === "approval")!;
    expect(approval).toMatchObject({ kind: "command", summary: "mkdir approved-dir", state: "pending" });
    expect(existsSync(join(wsDir, "approved-dir"))).toBe(false);
    await runtime.respondApproval(s.id, (approval as { approvalId: string }).approvalId, "accept");
    await until(() => agentTexts(s.id).includes("MOCK-DONE") && status(s.id) === "idle", "after approval");
    expect(existsSync(join(wsDir, "approved-dir"))).toBe(true);
    expect(items(s.id).find((i) => i.type === "approval")).toMatchObject({ state: "accepted" });
    expect(items(s.id).find((i) => i.type === "tool")).toMatchObject({ name: "shell", summary: "mkdir approved-dir", status: "completed" });
  }, 120_000);

  it("lets through what the person's rules allow (R5-3)", async () => {
    const asked: unknown[] = [];
    const own = new ClaudeRuntime({
      store,
      profiles: PROFILES,
      providers: { mock: mockClaudeProvider(mock.baseUrl) },
      credentials: new StaticCredentialReader({ mock: "mock-key" }),
      claudeHome,
      approvalRules: (ask) => (asked.push(ask), [{ id: "pr-1", label: "npm …" }]),
    });
    try {
      // A command with a path in the project comes with blockedPath in this test's folder (that one stays the person's);
      // in plan mode the CLI does not ask for commands at all.
      const s = await own.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[shell: npm --version]]" });
      await until(() => agentTexts(s.id).includes("MOCK-DONE") && status(s.id) === "idle", "ran by the rule");
      expect(items(s.id).find((i) => i.type === "tool")).toMatchObject({ summary: "npm --version", status: "completed" });
      expect(items(s.id).find((i) => i.type === "approval")).toMatchObject({ state: "accepted", rules: [{ id: "pr-1" }] });
      expect(asked).toEqual([expect.objectContaining({ sessionId: s.id, kind: "command", text: "npm --version", shell: "bash" })]);
    } finally {
      await own.closeAll();
    }
  }, 120_000);

  it("自动接受编辑: what writing into .git asks (R5-3: git rules run what .git/config and hooks name)", async () => {
    // A folder of its own: a .git folder in the shared workspace changes what the CLI does in the other tests.
    const dir = join(root, "workspace-git");
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
    const own = store.addWorkspace({ path: dir, name: "ws-git" });
    const ownTask = store.createTask({ title: "claude git", workspaceId: own.id });
    const seen: Record<string, string> = {};
    for (const [name, path] of [["plain", join(dir, "notes.md")], ["hook", join(dir, ".git", "hooks", "pre-commit")]] as const) {
      const s = await runtime.startSession({ taskId: ownTask.id, topicId: null, profileId: "claude-mock", workspace: own, text: `[[write: ${path}]]`, options: { permission: "acceptEdits" } });
      await until(() => status(s.id) === "awaiting-approval" || (status(s.id) === "idle" && agentTexts(s.id).includes("MOCK-DONE")), `${name} written or asked`);
      seen[name] = status(s.id) === "awaiting-approval" ? "asked" : existsSync(path) ? "written" : "refused";
      if (status(s.id) === "awaiting-approval") {
        const approval = items(s.id).find((i) => i.type === "approval") as { approvalId: string };
        await runtime.respondApproval(s.id, approval.approvalId, "decline");
        await until(() => status(s.id) === "idle", "declined");
      }
    }
    // Seen 2026-12-09 (Claude Code of this repo): a file in the project is written unasked, one in .git/hooks is asked.
    expect(seen).toEqual({ plain: "written", hook: "asked" });
  }, 120_000);

  it("keeps the key out of the agent's commands", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[shell: echo T=$ANTHROPIC_AUTH_TOKEN B=$ANTHROPIC_BASE_URL]]" });
    await until(() => status(s.id) === "awaiting-approval", "approval");
    const approval = items(s.id).find((i) => i.type === "approval") as { approvalId: string };
    await runtime.respondApproval(s.id, approval.approvalId, "accept");
    await until(() => status(s.id) === "idle" && agentTexts(s.id).includes("MOCK-DONE"), "after approval");
    const detail = (items(s.id).find((i) => i.type === "tool") as { detail?: string }).detail ?? "";
    expect(detail).toMatch(/B=http:\/\/127\.0\.0\.1/); // the command really ran and expanded variables
    expect(detail).toMatch(/T= B=/);
    expect(detail).not.toContain("mock-key");
  }, 120_000);

  it("does not run a declined command", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[shell: mkdir declined-dir]]" });
    await until(() => status(s.id) === "awaiting-approval", "approval");
    const approval = items(s.id).find((i) => i.type === "approval") as { approvalId: string };
    await runtime.respondApproval(s.id, approval.approvalId, "decline");
    await until(() => status(s.id) === "idle" && agentTexts(s.id).length > 0, "after decline");
    expect(existsSync(join(wsDir, "declined-dir"))).toBe(false);
    expect(items(s.id).find((i) => i.type === "tool")).toMatchObject({ status: "declined" });
  }, 120_000);

  it("queues a message sent during a turn, and interrupts a slow reply", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[slow]]" });
    await until(() => status(s.id) === "running" && items(s.id).some((i) => i.type === "agent"), "slow reply started");
    expect((await runtime.sendMessage(s.id, "next one")).mode).toBe("queue");
    await until(() => agentTexts(s.id).includes("MOCK: next one") && status(s.id) === "idle", "queued message answered");

    await runtime.sendMessage(s.id, "[[slow]]");
    await until(() => status(s.id) === "running" && items(s.id).filter((i) => i.type === "agent").length >= 3, "second slow reply");
    await runtime.interrupt(s.id);
    await until(() => status(s.id) === "idle", "interrupted");
    expect(items(s.id).some((i) => i.type === "error")).toBe(false);
    // The session goes on afterwards (a new query resumes it).
    await runtime.sendMessage(s.id, "after interrupt");
    await until(() => agentTexts(s.id).includes("MOCK: after interrupt"), "reply after interrupt");
  }, 180_000);

  it("停止 a CLI does not answer (2026-11-01): Studio closes its process after the grace, says so, and the session goes on", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[slow]]" });
    await until(() => status(s.id) === "running" && items(s.id).some((i) => i.type === "agent"), "slow reply started");
    // Stuck as the user's was (a command hung on the memory folder): the interrupt is never answered.
    const internals = runtime as unknown as { live: Map<string, { q: { interrupt(): Promise<void> } }>; options: { stopGraceMs?: number } };
    internals.live.get(s.id)!.q.interrupt = () => new Promise(() => undefined);
    internals.options.stopGraceMs = 1500;
    try {
      const asked = Date.now();
      await runtime.interrupt(s.id);
      // The person's request returns after the grace, not never.
      expect(Date.now() - asked).toBeLessThan(5000);
      await until(() => status(s.id) === "idle", "stopped by Studio", 20_000);
      expect(items(s.id).some((i) => i.type === "notice" && i.message.includes("Studio 关掉了它的进程"))).toBe(true);
      expect(items(s.id).some((i) => i.type === "error")).toBe(false);
    } finally {
      delete internals.options.stopGraceMs;
    }
    await runtime.sendMessage(s.id, "after stuck");
    await until(() => agentTexts(s.id).includes("MOCK: after stuck"), "reply after the forced stop");
  }, 120_000);

  it("停止's fallback is for the stopped turn only: a message sent right after a quick stop runs to its end (2026-11-09)", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[slow]] first" });
    await until(() => status(s.id) === "running" && items(s.id).some((i) => i.type === "agent"), "slow reply started");
    const internals = runtime as unknown as { options: { stopGraceMs?: number } };
    internals.options.stopGraceMs = 1500;
    try {
      // The stop is answered at once; the fuller message goes in the same process, and outlives the grace.
      await runtime.interrupt(s.id);
      await until(() => status(s.id) === "idle", "stopped");
      await runtime.sendMessage(s.id, "[[slow]] fuller");
      await until(() => status(s.id) === "running", "the new turn runs");
      await new Promise((r) => setTimeout(r, 2500));
      expect(status(s.id)).toBe("running");
      await until(() => status(s.id) === "idle", "the new turn ends", 30_000);
      expect(items(s.id).some((i) => i.type === "notice" && /Studio 关掉了它的进程|Host 关闭时/.test(i.message))).toBe(false);
      expect(items(s.id).filter((i) => i.type === "turn").at(-1)).toMatchObject({ state: "completed" });
    } finally {
      delete internals.options.stopGraceMs;
    }
  }, 120_000);

  // 立即发送 (2026-11-02). The mock's [[slow]] reply is 40 words over 6 s: a cut one has fewer.
  const userItem = (sessionId: string, text: string) => items(sessionId).find((i): i is Extract<SessionItem, { type: "user" }> => i.type === "user" && i.text === text);
  const slowWords = (sessionId: string) => Math.max(0, ...items(sessionId).filter((i): i is Extract<SessionItem, { type: "agent" }> => i.type === "agent" && i.markdown.startsWith("slow")).map((i) => i.markdown.split(" ").length));

  it("立即发送: a message sent mid-turn waits until the CLI reads it, and Send now makes the turn give way to it", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[slow]]" });
    await until(() => status(s.id) === "running" && items(s.id).some((i) => i.type === "agent"), "slow reply started");
    expect((await runtime.sendMessage(s.id, "read me now")).mode).toBe("queue");
    await until(() => userItem(s.id, "read me now")?.delivery === "waiting", "shown as waiting", 5000);
    await runtime.sendNow(s.id, userItem(s.id, "read me now")!.id);
    await until(() => agentTexts(s.id).includes("MOCK: read me now") && status(s.id) === "idle", "answered at once");
    expect(userItem(s.id, "read me now")!.delivery).toBeUndefined();
    expect(slowWords(s.id)).toBeLessThan(40);
    // The turn that gave way ended as stopped, not as an error.
    expect(items(s.id).some((i) => i.type === "error")).toBe(false);
    expect(items(s.id).filter((i) => i.type === "turn").map((i) => (i.type === "turn" ? i.state : ""))).toEqual(["interrupted", "completed"]);
  }, 120_000);

  it("立即发送 from the composer (now): the running turn gives way at once", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[slow]]" });
    await until(() => status(s.id) === "running" && items(s.id).some((i) => i.type === "agent"), "slow reply started");
    expect((await runtime.sendMessage(s.id, "right now", [], { now: true })).mode).toBe("queue");
    await until(() => agentTexts(s.id).includes("MOCK: right now") && status(s.id) === "idle", "answered at once");
    expect(slowWords(s.id)).toBeLessThan(40);
    expect(userItem(s.id, "right now")!.delivery).toBeUndefined();
    expect(items(s.id).some((i) => i.type === "error")).toBe(false);
  }, 120_000);

  // 问题 #16 (2026-11-03): as a `priority: "now"` message it waited out a shell command that had run a second or two.
  it("立即发送 from the composer while a shell command has run a while: the turn gives way at once", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[shell: sleep 30]]" });
    await until(() => status(s.id) === "awaiting-approval" || items(s.id).some((i) => i.type === "tool" && i.status === "running"), "the command asked for or running");
    const approval = items(s.id).find((i) => i.type === "approval");
    if (approval?.type === "approval") await runtime.respondApproval(s.id, approval.approvalId, "accept");
    await until(() => items(s.id).some((i) => i.type === "tool" && i.status === "running"), "the command running");
    await new Promise((r) => setTimeout(r, 4000));
    const sent = Date.now();
    expect((await runtime.sendMessage(s.id, "while it sleeps", [], { now: true })).mode).toBe("queue");
    await until(() => agentTexts(s.id).includes("MOCK: while it sleeps") && status(s.id) === "idle", "answered at once", 15_000);
    expect(Date.now() - sent).toBeLessThan(10_000);
    expect(items(s.id).find((i) => i.type === "tool")).toMatchObject({ status: "failed" });
  }, 120_000);

  // 撤回 (R3-5, 2026-12-03): the CLI's cancel_async_message takes it out of its queue; the turn goes on, the model never reads it.
  it("撤回: a waiting message is taken out of the CLI's queue; the turn goes on and the model never reads it", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[slow]]" });
    await until(() => status(s.id) === "running" && items(s.id).some((i) => i.type === "agent"), "slow reply started");
    await runtime.sendMessage(s.id, "typo take me back");
    await runtime.sendMessage(s.id, "keep me");
    await until(() => userItem(s.id, "typo take me back")?.delivery === "waiting" && userItem(s.id, "keep me")?.delivery === "waiting", "both waiting", 5000);
    expect(await runtime.withdraw(s.id, userItem(s.id, "typo take me back")!.id)).toBe(true);
    expect(userItem(s.id, "typo take me back")!.delivery).toBe("withdrawn");
    await until(() => agentTexts(s.id).includes("MOCK: keep me") && status(s.id) === "idle", "the other one answered");
    // The slow turn was not cut, and only the one kept reached the model.
    expect(slowWords(s.id)).toBe(40);
    expect(mock.requests.some((r) => JSON.stringify(r.body.messages).includes("typo take me back"))).toBe(false);
    expect(userItem(s.id, "typo take me back")!.delivery).toBe("withdrawn");
    expect(items(s.id).some((i) => i.type === "error")).toBe(false);
    // Read already: nothing to take back.
    expect(await runtime.withdraw(s.id, userItem(s.id, "keep me")!.id)).toBe(false);
  }, 120_000);

  it("停止 with a message waiting: the turn stops and the waiting message runs next (as the CLI's esc does)", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[slow]]" });
    await until(() => status(s.id) === "running" && items(s.id).some((i) => i.type === "agent"), "slow reply started");
    await runtime.sendMessage(s.id, "still wanted");
    await until(() => userItem(s.id, "still wanted")?.delivery === "waiting", "shown as waiting", 5000);
    await runtime.interrupt(s.id);
    await until(() => agentTexts(s.id).includes("MOCK: still wanted") && status(s.id) === "idle", "the waiting one answered");
    expect(userItem(s.id, "still wanted")!.delivery).toBeUndefined();
    expect(items(s.id).some((i) => i.type === "error")).toBe(false);
  }, 120_000);

  it("a message waiting when Studio closes a stuck process is shown 没送到, and 重新发送 sends that same row", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[slow]]" });
    await until(() => status(s.id) === "running" && items(s.id).some((i) => i.type === "agent"), "slow reply started");
    await runtime.sendMessage(s.id, "do not lose me");
    await until(() => userItem(s.id, "do not lose me")?.delivery === "waiting", "shown as waiting", 5000);
    const internals = runtime as unknown as { live: Map<string, { q: { interrupt(): Promise<void> } }>; options: { stopGraceMs?: number } };
    internals.live.get(s.id)!.q.interrupt = () => new Promise(() => undefined);
    internals.options.stopGraceMs = 1500;
    try {
      await runtime.interrupt(s.id);
      await until(() => status(s.id) === "idle" && userItem(s.id, "do not lose me")?.delivery === "unsent", "marked unsent", 20_000);
    } finally {
      delete internals.options.stopGraceMs;
    }
    // Not sent by itself: the model never got it.
    expect(agentTexts(s.id)).not.toContain("MOCK: do not lose me");
    const row = userItem(s.id, "do not lose me")!;
    expect((await runtime.resend(s.id, row.id)).mode).toBe("start");
    await until(() => agentTexts(s.id).includes("MOCK: do not lose me") && status(s.id) === "idle", "sent again");
    expect(store.getItem(row.id)).toMatchObject({ type: "user", text: "do not lose me" });
    expect((store.getItem(row.id) as { delivery?: string }).delivery).toBeUndefined();
    expect(items(s.id).filter((i) => i.type === "user" && i.text === "do not lose me")).toHaveLength(1);
  }, 120_000);

  it("sends images as image blocks, with or without text, also when queued", async () => {
    const id = "att-00000000-0000-4000-8000-000000000002";
    const path = join(root, `${id}.png`);
    writeFileSync(path, Buffer.from(TINY_PNG_BASE64, "base64"));
    const image = { id, name: "dot.png", mime: "image/png", size: 68, path, createdAt: "" };
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace });
    await runtime.sendMessage(s.id, "", [image]);
    await until(() => agentTexts(s.id).includes("MOCK:  [images: 1]") && status(s.id) === "idle", "reply to the image");
    expect(store.getSession(s.id)!.title).toBe("图片");
    expect(items(s.id).find((i) => i.type === "user")).toMatchObject({ text: "", images: [{ id, path }] });
    const sent = mock.requests.filter((r) => r.images === 1 && r.tools.length).at(-1)!.body as { messages: Array<{ content: unknown }> };
    expect(JSON.stringify(sent.messages)).toContain(TINY_PNG_BASE64);

    await runtime.sendMessage(s.id, "[[slow]]");
    await until(() => status(s.id) === "running" && items(s.id).some((i) => i.type === "agent" && i.streaming), "slow reply");
    expect((await runtime.sendMessage(s.id, "this too", [image])).mode).toBe("queue");
    await until(() => agentTexts(s.id).includes("MOCK: this too [images: 1]") && status(s.id) === "idle", "queued image answered");
    expect(items(s.id).filter((i) => i.type === "user").at(-1)).toMatchObject({ text: "this too", images: [{ id }] });
  }, 180_000);

  it("forks a session: the branch carries the context and goes its own way", async () => {
    const parent = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "remember the apples" });
    await until(() => agentTexts(parent.id).includes("MOCK: remember the apples") && status(parent.id) === "idle", "parent reply");
    const branch = await runtime.fork(parent.id);
    expect(branch).toMatchObject({ kind: "fork", parentId: parent.id, runtime: "claude", title: "remember the apples · 分支" });
    expect(branch.runtimeRef).not.toBe(parent.runtimeRef);
    await runtime.sendMessage(branch.id, "in the branch");
    await until(() => agentTexts(branch.id).includes("MOCK: in the branch"), "branch reply");
    expect(JSON.stringify(mock.requests.at(-1)!.body.messages)).toContain("MOCK: remember the apples");
    expect(agentTexts(parent.id)).toEqual(["MOCK: remember the apples"]);
    const fresh = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace });
    await expect(runtime.fork(fresh.id)).rejects.toThrow(/还没有对话内容/);
  }, 120_000);

  it("forks through a chosen turn: each turn records its last message, and the branch remembers only up to it (分支, 2026-11-10)", async () => {
    const parent = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "remember the apples" });
    await until(() => agentTexts(parent.id).includes("MOCK: remember the apples") && status(parent.id) === "idle", "first turn");
    await runtime.sendMessage(parent.id, "now the pears");
    await until(() => agentTexts(parent.id).includes("MOCK: now the pears") && status(parent.id) === "idle", "second turn");
    const turns = items(parent.id).filter((i) => i.type === "turn");
    expect(turns).toHaveLength(2);
    const first = turns[0]!;
    if (first.type !== "turn") throw new Error("not a turn");
    expect(first.forkPoint).toMatch(/^[0-9a-f-]{36}$/);
    const branch = await runtime.fork(parent.id, { through: { turnId: first.turnId, forkPoint: first.forkPoint! }, peer: true, title: "只到苹果" });
    expect(branch).toMatchObject({ kind: "main", parentId: null, title: "只到苹果" });
    await runtime.sendMessage(branch.id, "in the branch");
    await until(() => agentTexts(branch.id).includes("MOCK: in the branch"), "branch reply");
    const sent = JSON.stringify(mock.requests.at(-1)!.body.messages);
    expect(sent).toContain("MOCK: remember the apples");
    expect(sent).not.toContain("pears");
  }, 180_000);

  it("runs the subscription on the person's own Claude Code login, whatever was chosen before (2026-10-27: no token mode); sessions keep the way they started", async () => {
    // A stand-in for ~/.claude with a login in it (the CLI sends its access token to the mock as it would to Anthropic).
    const mine = join(root, "my-claude");
    mkdirSync(mine, { recursive: true });
    const expiresAt = Date.now() + 365 * 24 * 3600_000;
    writeFileSync(join(mine, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat01-local-test", refreshToken: "sk-ant-ort01-local-test", expiresAt, scopes: ["user:inference", "user:profile"], subscriptionType: "max" } }));
    const sub: ModelProfile = { id: "claude-sub", label: "Claude", runtime: "claude", provider: "mock-oauth", model: MOCK_CLAUDE_MODEL, credentialId: "claude-subscription" };
    // Claude 多账号: added accounts' dirs go under the test's own folder, never ~/.claude-accounts.
    const accounts = new ClaudeAccounts(store, { defaultDir: mine, defaultExplicit: true, root: join(root, "accounts") });
    const local = new ClaudeRuntime({
      accounts,
      store,
      profiles: [...PROFILES, sub],
      providers: { mock: mockClaudeProvider(mock.baseUrl), "mock-oauth": mockClaudeProvider(mock.baseUrl, { auth: "oauth" }) },
      credentials: new StaticCredentialReader({ mock: "mock-key" }), // no subscription token saved
      claudeHome,
      localClaudeHome: mine,
    });
    try {
      // A token way chosen before it was removed counts for nothing outside tests: the local login is used.
      writeClaudeLogin(store, "token");
      // 远程额度 (2026-11-06): what is cached (synchronous: the account is not asked), never read yet — nothing.
      const fetched = vi.spyOn(globalThis, "fetch");
      expect(local.cachedUsage("claude-sub")).toBeNull();
      expect(fetched).not.toHaveBeenCalled();
      fetched.mockRestore();
      // The local login reads the quota: 5 小时, 每周 and Fable 每周 with their resets, as Claude Code's /usage reads them.
      const usage = (await local.usage("claude-sub", true)) as AccountUsage;
      expect(usage).toMatchObject({ note: null, windows: [{ label: "5 小时", usedPercent: 37 }, { label: "每周", usedPercent: 12 }, { label: "Fable 每周", usedPercent: 48, model: "Fable" }] });
      // Once read, the cache has it.
      expect(local.cachedUsage("claude-sub")).toEqual(usage);
      expect(Date.parse(usage!.windows[0]!.resetsAt!) - Date.now()).toBeGreaterThan(90 * 60_000);
      const s = await local.startSession({ taskId: task.id, topicId: null, profileId: "claude-sub", workspace, text: "from my login" });
      await until(() => agentTexts(s.id).includes("MOCK: from my login") && status(s.id) === "idle", "local reply");
      expect(existsSync(join(mine, "projects"))).toBe(true);
      // The session goes on with it (its transcript is there).
      await local.sendMessage(s.id, "still mine");
      await until(() => agentTexts(s.id).includes("MOCK: still mine") && status(s.id) === "idle", "second local reply");
      expect(JSON.stringify(mock.requests.at(-1)!.body.messages)).toContain("MOCK: from my login");
      // A branch stays with it too, and cannot move to another provider.
      const branch = await local.fork(s.id);
      await local.sendMessage(branch.id, "in my branch");
      await until(() => agentTexts(branch.id).includes("MOCK: in my branch"), "local branch reply");
      await expect(local.fork(s.id, { profileId: "claude-mock" })).rejects.toThrow(/只能继续用 Claude 订阅/);

      // Claude 多账号 (2026-11-03): a second account in a dir of its own (its login written here as `auth login` would),
      // linked to the default dir's records.
      const second = accounts.add("第二个", { signIn: false });
      const secondDir = join(root, "accounts", second);
      writeFileSync(join(secondDir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat01-local-second", refreshToken: "sk-ant-ort01-local-second", expiresAt, scopes: ["user:inference", "user:profile"], subscriptionType: "pro" } }));
      expect(lstatSync(join(secondDir, "projects")).isSymbolicLink()).toBe(true);
      await accounts.switchTo(second);
      expect(accounts.currentId()).toBe(second);
      // The same session goes on under the second account: its token goes out, and the conversation is all there.
      await local.sendMessage(s.id, "on the second account");
      await until(() => agentTexts(s.id).includes("MOCK: on the second account") && status(s.id) === "idle", "reply on the second account");
      const last = mock.requests.at(-1)!;
      expect(last.authorization).toContain("local-second");
      expect(JSON.stringify(last.body.messages)).toContain("MOCK: from my login");
      // The quota per account, the one in use first.
      const both = (await local.usage("claude-sub", true)) as AccountUsage[];
      expect(both.map((u) => u.account)).toMatchObject([{ id: second, current: true, label: "第二个" }, { id: "default", current: false }]);
      expect(both[0]).toMatchObject({ note: null, windows: [{ label: "5 小时", usedPercent: 37 }, { label: "每周", usedPercent: 12 }, { label: "Fable 每周", usedPercent: 48, model: "Fable" }] });
      // Back to the default account; the added one goes, the shared records stay.
      await accounts.switchTo("default");
      accounts.remove(second);
      expect(existsSync(secondDir)).toBe(false);
      expect(existsSync(join(mine, "projects"))).toBe(true);
    } finally {
      writeClaudeLogin(store, "token");
      await local.closeAll();
    }
  }, 180_000);

  it("groups a subagent's work in a child session under the Agent call", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[spawn: helper: say hi]]" });
    await until(() => status(s.id) === "idle" && agentTexts(s.id).includes("MOCK-DONE"), "spawn done");
    const line = items(s.id).find((i) => i.type === "subagent") as { childSessionId: string; summary: string } | undefined;
    expect(line?.summary).toBe("helper");
    expect(items(s.id).some((i) => i.type === "tool")).toBe(false); // no tool card for the Agent call itself
    const child = store.getSession(line!.childSessionId)!;
    expect(child).toMatchObject({ kind: "sub", parentId: s.id, runtime: "claude", title: "helper", status: "completed" });
    // Its usage turn (its calls now come whole, forwardSubagentText, 2026-10-27), then its reply.
    expect(items(child.id).map((i) => i.type)).toEqual(["user", "turn", "agent"]);
    expect(agentTexts(child.id)).toEqual(["MOCK-SUB: helper"]);
    await expect(runtime.sendMessage(child.id, "hi")).rejects.toThrow(/子 agent/);
  }, 120_000);

  it("asks the person before a subagent's command, even when the Agent call asks to bypass permissions", async () => {
    // A retry (release runs with --retry=1) found the folder the first try made and failed at once (2026-10-31).
    rmSync(join(wsDir, "sub-made-dir"), { recursive: true, force: true });
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[spawn-mode-bypassPermissions: helper: [[shell: mkdir sub-made-dir]]]]" });
    await until(() => status(s.id) === "awaiting-approval", "subagent approval");
    const approval = items(s.id).find((i) => i.type === "approval") as { approvalId: string; summary: string };
    expect(approval.summary).toBe("mkdir sub-made-dir");
    expect(existsSync(join(wsDir, "sub-made-dir"))).toBe(false);
    await runtime.respondApproval(s.id, approval.approvalId, "accept");
    await until(() => status(s.id) === "idle" && agentTexts(s.id).includes("MOCK-DONE"), "after subagent approval");
    expect(existsSync(join(wsDir, "sub-made-dir"))).toBe(true);
    const child = (items(s.id).find((i) => i.type === "subagent") as { childSessionId: string }).childSessionId;
    expect(items(child).find((i) => i.type === "tool")).toMatchObject({ name: "shell", summary: "mkdir sub-made-dir", status: "completed" });
    // Its two model calls (the mock reports 10 input each), counted from its transcript once it ends (2026-10-27), in
    // the child with a speed measured from each request, and on the parent's row.
    // Both calls counted, not only the first (under load the second came a look later; 2026-10-31).
    await until(() => {
      const turn = items(child).find((i) => i.type === "turn") as { decode?: unknown; usage?: { input?: number } } | undefined;
      return turn?.decode !== undefined && turn.usage?.input === 20;
    }, "subagent stats");
    expect(items(child).find((i) => i.type === "turn")).toMatchObject({ state: "completed", usage: { input: 20 }, decode: { basis: "request" } });
    expect(items(s.id).find((i) => i.type === "subagent")).toMatchObject({ usage: { input: 20 } });
  }, 120_000);

  it("keeps a background subagent running until its notification arrives", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[spawn-bg: watcher: check later]]" });
    await until(() => items(s.id).some((i) => i.type === "subagent"), "background subagent");
    const child = (items(s.id).find((i) => i.type === "subagent") as { childSessionId: string }).childSessionId;
    await until(() => status(child) === "completed", "background subagent completed");
    await until(() => status(s.id) === "idle" && agentTexts(s.id).filter((t) => t === "MOCK-DONE").length >= 2, "parent's second turn");
    expect(agentTexts(child)).toEqual(["MOCK-SUB: watcher"]);
  }, 120_000);

  it("settles a background subagent the parent stops with TaskStop (2026-10-22: it showed running until a restart)", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[spawn-bg-stop: reviewer: [[slow]] read everything]]" });
    await until(() => items(s.id).some((i) => i.type === "subagent"), "background subagent");
    const child = (items(s.id).find((i) => i.type === "subagent") as { childSessionId: string }).childSessionId;
    // TaskStop is deferred: the mock loads it with ToolSearch, then stops the agent by the id its Agent call returned.
    await until(() => items(s.id).some((i) => i.type === "tool" && (i as { name?: string }).name === "TaskStop"), "the parent's TaskStop");
    await until(() => status(child) !== "running", "stopped subagent settled");
    expect(status(child)).toBe("interrupted");
    await until(() => status(s.id) === "idle", "parent idle");
    expect(status(child)).toBe("interrupted");
  }, 120_000);

  it("after a crash, marks turns that were in flight as over", async () => {
    // As a crashed Host leaves it: no process, the session still awaiting approval, a card still pending.
    const s = store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", runtime: "claude", profileId: "claude-mock", workspaceId: workspace.id, title: "crashed", status: "awaiting-approval", writer: "workbench", runtimeRef: "00000000-0000-4000-8000-000000000000" });
    store.appendItem({ id: "i-crash-approval", sessionId: s.id, createdAt: new Date().toISOString(), type: "approval", approvalId: "t1", kind: "command", summary: "mkdir x", state: "pending" });
    store.appendItem({ id: "i-crash-agent", sessionId: s.id, createdAt: new Date().toISOString(), type: "agent", markdown: "half", streaming: true });
    // Its subagents: one was running, one was stopped before 2026-10-27 (left idle then), one had finished.
    const sub = (title: string, st: "running" | "idle" | "completed") =>
      store.createSession({ taskId: task.id, topicId: null, parentId: s.id, kind: "sub", runtime: "claude", profileId: "claude-mock", workspaceId: workspace.id, title, status: st, writer: "workbench", runtimeRef: null });
    const [running, stopped, done] = [sub("running", "running"), sub("stopped", "idle"), sub("done", "completed")];
    const recovered = startRuntime();
    // Cut off from outside (2026-10-28): red until a message carries it on.
    expect(status(s.id)).toBe("interrupted");
    // A subagent cannot be carried on with a message: stopped ones show as interrupted (red), not idle.
    expect([status(running.id), status(stopped.id), status(done.id)]).toEqual(["interrupted", "interrupted", "completed"]);
    expect(items(running.id).filter((i) => i.type === "notice")).toHaveLength(0);
    expect(items(s.id).map((i) => [i.type, (i as { state?: string }).state ?? (i as { streaming?: boolean }).streaming ?? null])).toEqual([
      ["approval", "resolved-elsewhere"],
      ["agent", false],
      ["notice", null],
    ]);
    await recovered.closeAll();
  });

  it("ends in-flight turns when the Host restarts", async () => {
    const s = await runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text: "[[shell: mkdir restart-dir]]" });
    await until(() => status(s.id) === "awaiting-approval", "approval before restart");
    await runtime.closeAll();
    runtime = startRuntime();
    expect(status(s.id)).toBe("interrupted");
    expect(items(s.id).find((i) => i.type === "approval")).toMatchObject({ state: "resolved-elsewhere" });
    expect(items(s.id).filter((i) => i.type === "notice")).toHaveLength(1);
    await runtime.sendMessage(s.id, "still there?");
    await until(() => agentTexts(s.id).includes("MOCK: still there?"), "reply after restart");
  }, 120_000);
});
