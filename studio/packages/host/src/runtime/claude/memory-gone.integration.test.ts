import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ModelProfile, SessionItem, Task, Workspace } from "@amo-studio/protocol";
import { MOCK_CLAUDE_MODEL, removeTempDir, startMockAnthropic, type ClaudeMockServer, mockClaudeProvider } from "@amo-studio/testkit";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { RecordingTerminalLauncher } from "../../terminal/launcher.js";
import { StaticCredentialReader } from "../credentials.js";
import { RuntimeRouter } from "../runtime.js";
import { ClaudeRuntime } from "./claude-runtime.js";
import { lookForTranscript } from "./transcripts.js";

// R4-16 (2026-12-08): Claude Code deleted a session's record (cleanupPeriodDays). Nothing goes into an empty conversation
// without the person's word, and what came while nobody was there is kept and shown. The real CLI against the mock API.

const PROFILES: ModelProfile[] = [{ id: "claude-mock", label: "Mock Claude", runtime: "claude", provider: "mock", model: MOCK_CLAUDE_MODEL, credentialId: "mock" }];

let root: string;
let home: string;
let mock: ClaudeMockServer;
let store: Store;
let claude: ClaudeRuntime;
let service: HostService;
let workspace: Workspace;
let task: Task;

const until = async (pred: () => boolean, label: string, timeoutMs = 60_000) => {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};
const session = (id: string) => store.getSession(id)!;
const replies = (id: string) => store.listItems(id).flatMap((i) => (i.type === "agent" && !i.streaming ? [i.markdown] : []));
const notices = (id: string) => store.listItems(id).flatMap((i) => (i.type === "notice" ? [i.message] : []));
const last = () => JSON.stringify(mock.requests.filter((r) => JSON.stringify(r.body.messages).includes("now:")).at(-1)!.body.messages);
const makeHost = () => new HostService(store, new RuntimeRouter(store, PROFILES, { claude }), PROFILES, { launcher: new RecordingTerminalLauncher() });

/** A session that was talked to, its process gone (as after a Host restart). */
async function talked(text: string) {
  const s = await claude.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace, text });
  await until(() => replies(s.id).length === 1 && session(s.id).status === "idle", "first reply");
  await (claude as unknown as { close(id: string): Promise<void> }).close(s.id);
  expect(lookForTranscript(s.runtimeRef!, home)).toBe("here");
  return s;
}
/** What Claude Code's cleanup does. */
function cleanUp(ref: string): void {
  for (const dir of readdirSync(join(home, "projects"))) rmSync(join(home, "projects", dir, `${ref}.jsonl`), { force: true });
  expect(lookForTranscript(ref, home)).toBe("none");
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-memory-"));
  home = join(root, "claude-home");
  mkdirSync(join(root, "workspace"));
  mock = await startMockAnthropic();
  store = new Store(join(root, "studio.db"));
  claude = new ClaudeRuntime({ store, profiles: PROFILES, providers: { mock: mockClaudeProvider(mock.baseUrl) }, credentials: new StaticCredentialReader({ mock: "mock-key" }), claudeHome: home, baseEnv: process.env });
  service = makeHost();
  workspace = store.addWorkspace({ path: join(root, "workspace"), name: "ws" });
  task = store.createTask({ title: "memory", workspaceId: workspace.id });
});

afterAll(async () => {
  await claude?.closeAll();
  store?.close();
  await mock?.close();
  if (root) removeTempDir(root);
});

describe("a Claude session whose record was deleted", () => {
  it("sends nothing until the person says so, then starts over and tells the model", async () => {
    const s = await talked("the old secret");
    cleanUp(s.runtimeRef!);
    const before = store.lastItemSeq(s.id);
    await expect(service.sessions.sendMessage(s.id, "now: go on")).rejects.toMatchObject({ code: "memory_gone", message: expect.stringMatching(/^Claude 那边的记录已被清理，模型不记得上面的对话。\n/) });
    await expect(service.sessions.fork(s.id)).rejects.toThrow("Claude 那边的记录已被清理，模型不记得上面的对话。所以不能分支。");
    await expect(service.sessions.terminal(s.id, true)).rejects.toMatchObject({ code: "memory_gone" });
    expect(store.lastItemSeq(s.id)).toBe(before);
    expect(session(s.id)).toMatchObject({ status: "idle", runtimeRef: s.runtimeRef, writer: "workbench" });

    await service.sessions.sendMessage(s.id, "now: go on", [], [], { startOver: true });
    await until(() => replies(s.id).length === 2 && session(s.id).status === "idle", "reply after starting over");
    expect(last()).toContain("你看不到之前的内容");
    expect(last()).not.toContain("the old secret");
    const rows = store.listItems(s.id).filter((i): i is Extract<SessionItem, { type: "user" | "notice" }> => i.type === "user" || i.type === "notice");
    expect(rows.slice(-2).map((i) => (i.type === "user" ? i.text : i.message))).toEqual(["从这里重新开始：Claude 那边没有上面的对话了，模型只记得这条以下的内容。", expect.stringMatching(/^now: go on/)]);
    expect(rows.at(-1)).not.toMatchObject({ text: expect.stringContaining("你看不到之前的内容") });

    // It has a record again: the next message goes on from there, and only turns since can be branched from.
    await (claude as unknown as { close(id: string): Promise<void> }).close(s.id);
    await service.sessions.sendMessage(s.id, "now: and more");
    await until(() => replies(s.id).length === 3 && session(s.id).status === "idle", "next reply");
    expect(last()).toContain("now: go on");
    expect((await service.sessions.forkTurns(s.id)).map((t) => t.forkable)).toEqual([false, true, true]);
  }, 180_000);

  it("keeps what others send, shows it once, and lets it in behind the person's message", async () => {
    const s = await talked("hello");
    cleanUp(s.runtimeRef!);
    expect(await service.sessions.inbox.put(s.id, "now: a report")).toMatchObject({ delivered: false, waiting: 1 });
    expect(await service.sessions.inbox.put(s.id, "now: another report")).toMatchObject({ delivered: false, waiting: 2 });
    expect(session(s.id)).toMatchObject({ status: "error", runtimeRef: s.runtimeRef });
    expect(service.sessions.inbox.waitsForPerson(s.id)).toContain("已被清理");
    // A Host that starts again finds out again, without saying it twice.
    service = makeHost();
    await service.sessions.inbox.flush(s.id);
    expect(service.sessions.inbox.waitsForPerson(s.id)).toContain("已被清理");
    expect(notices(s.id).filter((m) => m.includes("先留在这里"))).toHaveLength(1);
    expect(replies(s.id)).toHaveLength(1);

    const first = service.sessions.inbox.held(s.id)[0]!;
    await expect(service.sessions.sendNow(s.id, first.id)).rejects.toMatchObject({ code: "memory_gone" });
    await service.sessions.sendMessage(s.id, "now: mine", [], [], { startOver: true });
    await until(() => !service.sessions.inbox.held(s.id).length && replies(s.id).some((t) => t.includes("another report")) && session(s.id).status === "idle", "the held ones after it");
    expect(service.sessions.inbox.waitsForPerson(s.id)).toBeNull();
  }, 180_000);

  it("going on by itself after a usage limit stops there, and the session shows it", async () => {
    const s = await talked("hello");
    cleanUp(s.runtimeRef!);
    store.updateSession(s.id, { wake: { limit: { resetsAt: new Date(Date.now() - 3_600_000).toISOString(), message: "limit", autoContinue: true } } });
    (claude as unknown as { wake: { arm(id: string): void } }).wake.arm(s.id);
    await until(() => session(s.id).status === "error", "the session shown as failed", 10_000);
    expect(session(s.id).wake ?? null).toBeNull();
    expect(notices(s.id).at(-1)).toBe("Studio 没能自动继续这条会话：Claude 那边的记录已被清理，模型不记得上面的对话。");
    expect(replies(s.id)).toHaveLength(1);
  }, 120_000);

  it("does not say deleted for a folder that moved or cannot be read, nor anything for a session never answered", async () => {
    const s = await talked("hello again");
    const projects = join(home, "projects");
    const [dir] = readdirSync(projects).filter((d) => existsSync(join(projects, d, `${s.runtimeRef}.jsonl`)));
    // The project's folder has another path now: the record is found all the same.
    renameSync(join(projects, dir!), join(projects, "elsewhere"));
    expect(claude.lostMemory(s.id)).toBeNull();
    // Its folder is a link whose target is away (a disk not plugged in), or the whole `projects` is.
    renameSync(join(projects, "elsewhere"), join(root, "away"));
    symlinkSync(join(root, "no-such-dir"), join(projects, dir!), "junction");
    expect(claude.lostMemory(s.id)).toMatch(/^现在读不到 Claude 的记录（.*它可能还在/);
    rmSync(join(projects, dir!));
    renameSync(projects, join(root, "projects-away"));
    symlinkSync(join(root, "no-such-dir"), projects, "junction");
    expect(claude.lostMemory(s.id)).toMatch(/^现在读不到 Claude 的记录/);
    rmSync(projects);
    renameSync(join(root, "projects-away"), projects);
    renameSync(join(root, "away"), join(projects, dir!));
    expect(claude.lostMemory(s.id)).toBeNull();

    const quiet = await claude.startSession({ taskId: task.id, topicId: null, profileId: "claude-mock", workspace });
    expect(claude.lostMemory(quiet.id)).toBeNull();
  }, 120_000);
});
