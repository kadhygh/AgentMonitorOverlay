import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AccountStaying, ModelProfile, SessionItem, Task, Workspace } from "@amo-studio/protocol";
import { MOCK_CLAUDE_MODEL, removeTempDir, startMockAnthropic, type ClaudeMockServer, mockClaudeProvider } from "@amo-studio/testkit";
import { Store } from "../../store/store.js";
import { StaticCredentialReader } from "../credentials.js";
import { ClaudeAccounts } from "./accounts.js";
import { ClaudeRuntime } from "./claude-runtime.js";
import { LIMIT_CONTINUE_GRACE_MS, LIMIT_CONTINUE_TEXT } from "./wake.js";

// R4-9 (plans/multi-account.md, the user 2026-12-08: 立刻换，跑着的做完这一轮): switching Claude accounts while sessions run.
// The real Claude Code against the mock API; which login a request went out with is its Authorization header. What the
// mock cannot produce (ScheduleWakeup, a usage limit) is fed to the runtime as the CLI sends it (as wake.integration.test.ts).

const SUB: ModelProfile = { id: "claude-sub", label: "Claude", runtime: "claude", provider: "mock-oauth", model: MOCK_CLAUDE_MODEL, credentialId: "claude-subscription" };
let root: string;
let mock: ClaudeMockServer;
let store: Store;
let runtime: ClaudeRuntime;
let accounts: ClaudeAccounts;
let workspace: Workspace;
let task: Task;
let second: string;
let third: string;

const until = async (pred: () => boolean, label: string, timeoutMs = 60_000) => {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};
const items = (id: string) => store.listItems(id);
const agentTexts = (id: string) => items(id).filter((i): i is Extract<SessionItem, { type: "agent" }> => i.type === "agent" && !i.streaming).map((i) => i.markdown);
const status = (id: string) => store.getSession(id)!.status;
const ofType = <T extends SessionItem["type"]>(id: string, type: T) => items(id).filter((i): i is Extract<SessionItem, { type: T }> => i.type === type);
/** The logins the model requests for this text went out with, in order. */
const logins = (text: string) => mock.requests.filter((r) => r.tools.length && r.lastUserText.includes(text)).map((r) => /login-(\w+)/.exec(r.authorization ?? "")?.[1]);
const staying = (id: string): AccountStaying | undefined => accounts.staying().find((s) => s.sessionId === id);
const live = (id: string) => (runtime as unknown as { live: Map<string, { account: string | null }> }).live.get(id);
const feed = (id: string, m: Record<string, unknown>) => (runtime as unknown as { onMessage(id: string, live: unknown, m: unknown): void }).onMessage(id, live(id), { parent_tool_use_id: null, ...m });
const assistant = (content: unknown[], extra: Record<string, unknown> = {}) => ({ type: "assistant", message: { role: "assistant", content }, ...extra });
const result = (isError = false) => ({ type: "result", subtype: "success", is_error: isError, usage: {}, modelUsage: {} });
const start = (text: string) => runtime.startSession({ taskId: task.id, topicId: null, profileId: "claude-sub", workspace, text });
async function started(text: string) {
  const s = await start(text);
  await until(() => agentTexts(s.id).includes(`MOCK: ${text}`) && status(s.id) === "idle", `reply to ${text}`);
  return s;
}
async function say(id: string, text: string) {
  await runtime.sendMessage(id, text);
  await until(() => agentTexts(id).includes(`MOCK: ${text}`) && status(id) === "idle", `reply to ${text}`);
}
const approve = async (id: string) => {
  await until(() => status(id) === "awaiting-approval", "approval");
  await runtime.respondApproval(id, ofType(id, "approval").at(-1)!.approvalId, "accept");
};
const signIn = (dir: string, name: string) => writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: `sk-ant-oat01-login-${name}`, refreshToken: "sk-ant-ort01-test", expiresAt: Date.now() + 365 * 24 * 3600_000, scopes: ["user:inference", "user:profile"], subscriptionType: "max" } }));

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-claude-switch-"));
  const mine = join(root, "my-claude");
  const wsDir = join(root, "workspace");
  mkdirSync(mine);
  mkdirSync(wsDir);
  signIn(mine, "first");
  mock = await startMockAnthropic();
  store = new Store(join(root, "studio.db"));
  accounts = new ClaudeAccounts(store, { defaultDir: mine, defaultExplicit: true, root: join(root, "accounts") });
  runtime = new ClaudeRuntime({ accounts, store, profiles: [SUB], providers: { "mock-oauth": mockClaudeProvider(mock.baseUrl, { auth: "oauth" }) }, credentials: new StaticCredentialReader({}), claudeHome: join(root, "claude-home"), localClaudeHome: mine });
  second = accounts.add("第二个", { signIn: false });
  third = accounts.add("第三个", { signIn: false });
  signIn(join(root, "accounts", second), "second");
  signIn(join(root, "accounts", third), "third");
  workspace = store.addWorkspace({ path: wsDir, name: "ws" });
  task = store.createTask({ title: "switch", workspaceId: workspace.id });
});

beforeEach(() => accounts.switchTo("default"));

afterAll(async () => {
  await runtime?.closeAll();
  store?.close();
  await mock?.close();
  if (root) removeTempDir(root);
});

describe("switching Claude accounts while sessions run", () => {
  it("等批准: the turn finishes on its login, the other sessions and its next message use the new one; nothing is cut off", async () => {
    const idle = await started("idle one");
    const s = await start("[[shell: mkdir made-after-switch]]");
    await until(() => status(s.id) === "awaiting-approval", "approval");
    await accounts.switchTo(second);
    expect(accounts.currentId()).toBe(second);
    // The idle process is gone by the time the switch answers; the one at work is listed.
    expect(live(idle.id)).toBeUndefined();
    expect(accounts.staying()).toEqual([{ sessionId: s.id, title: store.getSession(s.id)!.title, account: "default", why: "turn" }]);
    expect(status(s.id)).toBe("awaiting-approval");
    // Its account cannot be deleted meanwhile (the default one never can): tried with the second below.
    await say(idle.id, "other session goes on");
    expect(logins("other session goes on")).toEqual(["second"]);
    await approve(s.id);
    await until(() => agentTexts(s.id).includes("MOCK-DONE") && status(s.id) === "idle", "the turn's end");
    expect(existsSync(join(workspace.path, "made-after-switch"))).toBe(true);
    expect(logins("made-after-switch")).toEqual(["first", "first"]);
    await until(() => !live(s.id) && accounts.staying().length === 0, "its process to go");
    await say(s.id, "next message");
    expect(logins("next message")).toEqual(["second"]);
    expect(JSON.stringify(mock.requests.at(-1)!.body.messages)).toContain("MOCK-DONE");
    expect(ofType(s.id, "notice").filter((n) => n.level === "warning")).toEqual([]);
  }, 120_000);

  it("等回答: a question stays open over a switch, its answer goes to the turn that asked", async () => {
    const s = await start("[[ask]] over a switch");
    await until(() => status(s.id) === "awaiting-answer", "question");
    await accounts.switchTo(second);
    expect(staying(s.id)?.why).toBe("turn");
    const q = ofType(s.id, "question").at(-1)!;
    expect(q.state).toBe("pending");
    await runtime.answerQuestion(s.id, q.id, { action: "answer", answers: q.questions!.map((x) => ({ id: x.id, selected: [x.options[0]!.label] })) });
    await until(() => agentTexts(s.id).some((t) => t.startsWith("MOCK-ANSWERED")) && status(s.id) === "idle", "answered");
    expect(new Set(logins("over a switch"))).toEqual(new Set(["first"]));
    await say(s.id, "after the answer");
    expect(logins("after the answer")).toEqual(["second"]);
  }, 120_000);

  it("排队的消息: one already at Claude Code runs on the old login and is not lost; switched twice, the next goes straight to the last", async () => {
    const s = await start("[[slow]] long answer");
    await until(() => mock.requests.some((r) => r.lastUserText.includes("long answer")), "the turn");
    await runtime.sendMessage(s.id, "queued before");
    await accounts.switchTo(second);
    await accounts.switchTo(third);
    expect(staying(s.id)).toMatchObject({ account: "default", why: "turn" });
    await until(() => agentTexts(s.id).includes("MOCK: queued before") && status(s.id) === "idle", "the queued message");
    expect(logins("queued before")).toEqual(["first"]);
    expect(ofType(s.id, "user").some((u) => u.delivery === "unsent")).toBe(false);
    await say(s.id, "after two switches");
    expect(logins("after two switches")).toEqual(["third"]);
    expect(logins("long answer")).not.toContain("second");
  }, 120_000);

  it("switched back before the turn ends: the process is the account's again and stays", async () => {
    const s = await start("[[shell: mkdir back-again]]");
    await until(() => status(s.id) === "awaiting-approval", "approval");
    const was = live(s.id);
    await accounts.switchTo(second);
    await accounts.switchTo("default");
    expect(accounts.staying()).toEqual([]);
    await approve(s.id);
    await until(() => status(s.id) === "idle", "the turn's end");
    await say(s.id, "same process");
    expect(live(s.id)).toBe(was);
  }, 120_000);

  it("后台命令: not killed, the session stays on the old login until it ends, its own turn after it included; then it moves", async () => {
    const s = await start("[[bg: ping -n 9 127.0.0.1]]");
    await approve(s.id);
    await until(() => ofType(s.id, "background").length === 1 && status(s.id) === "idle", "background command");
    await accounts.switchTo(second);
    expect(staying(s.id)).toMatchObject({ account: "default", why: "background" });
    // A message meanwhile goes to the same process: a new one would kill the command.
    await say(s.id, "while it runs");
    expect(logins("while it runs")).toEqual(["first"]);
    await until(() => ofType(s.id, "background")[0]!.state !== "running", "the command's end");
    expect(ofType(s.id, "background")[0]!.state).toBe("completed");
    await until(() => !live(s.id), "its process to go");
    // Claude Code answered the command's end in a turn of its own before that, the third.
    expect(ofType(s.id, "turn").map((t) => t.state)).toEqual(["completed", "completed", "completed"]);
    expect(accounts.staying()).toEqual([]);
    await say(s.id, "command over");
    expect(logins("command over")).toEqual(["second"]);
  }, 120_000);

  it("后台命令 the person stops: the session moves without a message", async () => {
    const s = await start("[[bg: ping -n 60 127.0.0.1]]");
    await approve(s.id);
    await until(() => ofType(s.id, "background").length === 1 && status(s.id) === "idle", "background command");
    await accounts.switchTo(second);
    expect(staying(s.id)?.why).toBe("background");
    await runtime.stopBackground(s.id, ofType(s.id, "background")[0]!.taskId);
    await until(() => !live(s.id) && accounts.staying().length === 0, "its process to go", 30_000);
  }, 120_000);

  it("子 agent: one in the background finishes on the old login, and its report reaches the parent before the session moves", async () => {
    const s = await start("[[spawn-bg: watcher: [[slow]] read everything]]");
    await until(() => ofType(s.id, "subagent").length === 1 && status(s.id) === "idle", "background agent");
    const child = ofType(s.id, "subagent")[0]!.childSessionId;
    await accounts.switchTo(second);
    expect(staying(s.id)?.why).toBe("background");
    await until(() => status(child) === "completed", "the agent's end");
    await until(() => !live(s.id), "the process to go");
    expect(agentTexts(child)[0]).toContain("MOCK-SUB: watcher");
    // The parent's turn after the notification.
    expect(agentTexts(s.id).filter((t) => t === "MOCK-DONE").length).toBeGreaterThanOrEqual(2);
    expect(status(s.id)).toBe("idle");
  }, 120_000);

  it("loop: the process goes at once, Studio wakes the session on time with the loop's prompt on the new login", async () => {
    const s = await started("a loop");
    feed(s.id, assistant([{ type: "tool_use", id: "toolu_w", name: "ScheduleWakeup", input: { delaySeconds: 60, reason: "等", prompt: "loop tick" } }]));
    feed(s.id, { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_w", content: "ok" }] }, tool_use_result: { scheduledFor: Date.now() + 4_000 } });
    feed(s.id, result());
    await accounts.switchTo(second);
    expect(live(s.id)).toBeUndefined();
    expect(store.getSession(s.id)!.wake?.loop?.prompt).toBe("loop tick");
    await until(() => agentTexts(s.id).includes("MOCK: loop tick") && status(s.id) === "idle", "the wakeup");
    expect(logins("loop tick")).toEqual(["second"]);
  }, 120_000);

  const limit = (id: string, resetsAt: number | null) => {
    if (resetsAt) feed(id, { type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor(resetsAt / 1000) } });
    feed(id, assistant([{ type: "text", text: "You've hit your session limit · resets 12:30am (Asia/Hong_Kong)" }], { error: "rate_limit" }));
    feed(id, result(true));
  };

  it("额度用完: a switch starts nothing; a message goes on at once on the new login, else Studio at the reset it waited for", async () => {
    const s = await started("limited one");
    const other = await started("limited two");
    limit(s.id, Date.now() + 3_600_000);
    limit(other.id, Date.now() - LIMIT_CONTINUE_GRACE_MS + 8_000);
    await accounts.switchTo(second);
    expect([live(s.id), live(other.id)]).toEqual([undefined, undefined]);
    expect(status(s.id)).toBe("idle");
    expect(store.getSession(s.id)!.wake?.limit?.autoContinue).toBe(true);
    await say(s.id, "go on now");
    expect(logins("go on now")).toEqual(["second"]);
    expect(store.getSession(s.id)!.wake).toBeUndefined();
    await until(() => agentTexts(other.id).includes(`MOCK: ${LIMIT_CONTINUE_TEXT}`) && status(other.id) === "idle", "Studio's continuation");
    expect(logins(LIMIT_CONTINUE_TEXT)).toEqual(["second"]);
  }, 120_000);

  it("额度用完 with no reset time known: only Claude Code can go on by itself, so its process stays; a message moves it", async () => {
    const s = await started("limited three");
    // No quota window known to be used up either.
    (runtime as unknown as { usageTracker: { usedUpUntil(): null } }).usageTracker.usedUpUntil = () => null;
    limit(s.id, null);
    expect(store.getSession(s.id)!.wake?.limit?.resetsAt).toBeNull();
    await accounts.switchTo(second);
    expect(staying(s.id)?.why).toBe("wait");
    await say(s.id, "never mind the limit");
    expect(logins("never mind the limit")).toEqual(["second"]);
    expect(accounts.staying()).toEqual([]);
  }, 120_000);

  it("删除: refused while a session is at work on the account; a signed-out account is not switched to and the current one stays", async () => {
    const gone = accounts.add("要删的", { signIn: false });
    await expect(accounts.switchTo(gone)).rejects.toThrow(/还没登录/);
    expect(accounts.currentId()).toBe("default");
    signIn(join(root, "accounts", gone), "gone");
    await accounts.switchTo(gone);
    const s = await start("[[shell: mkdir on-the-gone-one]]");
    await until(() => status(s.id) === "awaiting-approval", "approval");
    await accounts.switchTo("default");
    expect(() => accounts.remove(gone)).toThrow(/有 1 个会话还在用这个账号/);
    await approve(s.id);
    await until(() => accounts.staying().length === 0 && status(s.id) === "idle", "the turn's end");
    await until(() => {
      try {
        accounts.remove(gone);
        return true;
      } catch {
        return false;
      }
    }, "the account to go", 15_000);
    expect(existsSync(join(root, "accounts", gone))).toBe(false);
    await say(s.id, "still here");
    expect(logins("still here")).toEqual(["first"]);
  }, 120_000);
});
