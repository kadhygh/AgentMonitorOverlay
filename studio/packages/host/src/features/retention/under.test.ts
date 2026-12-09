import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HostEvent, ModelProfile, Session, SessionItem, Task } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { SQUAD_MEMBERS_KEY, SQUADS_KEY } from "../../core/squads.js";
import { amoToolsFor } from "../../mcp/tools.js";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";

// 归档做完的子会话 (R5-4). Everything is made on 2026-01-01; the feature looks 10 days later.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];
const START = Date.parse("2026-01-01T00:00:00.000Z");
const DAY = 86_400_000;

let root: string;
let servers: FakeServers;
let store: Store;
let host: HostService;
let clock: number;
let ws: string;
let task: Task;
let main: Session;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-under-"));
  mkdirSync(join(root, "alpha"));
  clock = START;
  store = new Store(join(root, "studio.db"), () => new Date(clock));
  servers = new FakeServers(PROFILES);
  host = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  host.retention.now = () => START + 10 * DAY;
  ws = store.addWorkspace({ name: "alpha", path: join(root, "alpha") }).id;
  task = store.createTask({ title: "t", workspaceId: ws, topicId: null, column: "doing" });
  main = make("main");
});

afterEach(async () => {
  store.close();
  await servers.close();
  removeTempDir(root);
});

function make(title: string, more: Partial<Pick<Session, "kind" | "parentId" | "startedBy" | "status" | "squadId" | "taskId">> = {}): Session {
  const { startedBy, ...rest } = more;
  const s = store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "p-ds", workspaceId: ws, title, status: "completed", writer: "workbench", runtimeRef: null, ...rest });
  return startedBy ? store.setSessionStartedBy(s.id, startedBy) : s;
}
const sub = (title: string, parent: Session = main, more: Parameters<typeof make>[1] = {}) => make(title, { kind: "sub", parentId: parent.id, ...more });
const peer = (title: string, by: Session = main, more: Parameters<typeof make>[1] = {}) => make(title, { startedBy: by.id, status: "idle", ...more });
const archived = (s: Session) => !!store.getSession(s.id)!.archivedAt;
const holds = () => Object.fromEntries(host.retention.under.entries(main.id).map((e) => [e.title, e.hold ?? e.keep]));
const tool = async (from: Session, name: string, args: Record<string, unknown>) => {
  const r = await amoToolsFor(host, { sessionId: from.id }).find((t) => t.name === name)!.run(args as never);
  const text = (r.content[0] as { text: string }).text;
  return r.isError ? { error: text } : (JSON.parse(text) as Record<string, unknown>);
};

describe("what hangs under a session", () => {
  it("lists subagents, branches and started sessions at any depth, and says why some stay", () => {
    sub("sub");
    sub("failed", main, { status: "error" });
    sub("running", main, { status: "running" });
    make("fork", { kind: "fork", parentId: main.id });
    const a = peer("peer");
    sub("peer's sub", a);
    const b = peer("peer with one running");
    sub("its running sub", b, { status: "running" });
    peer("asking", main, { status: "awaiting-answer" });
    const c = peer("wake");
    store.updateSession(c.id, { wake: { loop: { at: "2026-01-02T00:00:00.000Z", reason: "", prompt: "" } } });
    const d = peer("terminal");
    store.updateSession(d.id, { writer: "terminal-shared" });
    const e = peer("background");
    store.appendItem({ id: "i-bg", sessionId: e.id, createdAt: new Date(clock).toISOString(), type: "background", taskId: "bg1", command: "npm run dev", state: "running", startedAt: new Date(clock).toISOString() } as SessionItem);
    const f = peer("draft");
    host.retention.drafts([f.id]);
    const g = peer("decision");
    host.collab.requestDecisionFromSession(g.id, "用哪个？", ["甲", "乙"]);
    make("the person's own");
    expect(holds()).toEqual({
      sub: null, failed: null, running: "running", fork: "fork", peer: null, "peer's sub": null, "peer with one running": "below", "its running sub": "running",
      asking: "waiting", wake: "wake", terminal: "terminal", background: "background", draft: "unsent", decision: "waiting",
    });
  });

  it("counts from the end of the last turn, of it or of anything under it; renaming is no activity", () => {
    const a = peer("a");
    const b = sub("b", a);
    clock = START + 5 * DAY;
    store.updateSession(a.id, { status: "running" });
    store.updateSession(a.id, { status: "idle" });
    clock = START + 8 * DAY;
    store.updateSession(a.id, { title: "a2" });
    const at = () => host.retention.under.entries(main.id).map((e) => [e.id, (Date.parse(e.at) - START) / DAY]);
    expect(at()).toEqual([[a.id, 5], [b.id, 0]]);
    store.updateSession(b.id, { status: "running" });
    store.updateSession(b.id, { status: "completed" });
    expect(at()).toEqual([[a.id, 8], [b.id, 8]]);
  });

  it("leaves a live 小队's 领队 alone, its 队员 unticked, their subagents ticked", () => {
    const lead = peer("lead");
    const member = peer("member");
    sub("member's sub", member);
    store.setKv(SQUADS_KEY, JSON.stringify([{ id: "sq", name: "队", leadSessionId: lead.id, grants: [], endedAt: null }]));
    store.setKv(SQUAD_MEMBERS_KEY, JSON.stringify({ [member.id]: { squad: "sq", mode: "semi" } }));
    expect(holds()).toEqual({ lead: "lead", member: "member", "member's sub": null });
  });

  it("is refused for an archived session", async () => {
    sub("sub");
    await host.sessions.archive(main.id);
    expect(() => host.retention.under.entries(main.id)).toThrow(/已归档/);
  });
});

describe("archiving and restoring a batch", () => {
  it("archives exactly those still free, at one time, and restores exactly them", async () => {
    const before = sub("archived before");
    await host.sessions.archive(before.id);
    const a = peer("a");
    const a1 = sub("a1", a);
    const b = sub("b");
    const moved = sub("moved meanwhile");
    const kept = sub("not asked for");
    const task0 = store.getTask(task.id)!.updatedAt;
    clock = START + 9 * DAY;
    store.updateSession(moved.id, { status: "running" });
    const events: HostEvent[] = [];
    host.on("event", (e) => events.push(e));
    const r = await host.retention.under.archive(main.id, { ids: [a.id, a1.id, b.id, moved.id, main.id], days: 3 });
    expect(r).toEqual({ ids: [a.id, a1.id, b.id], skipped: 2 });
    expect([main, before, a, a1, b, moved, kept].map(archived)).toEqual([false, true, true, true, true, false, false]);
    expect(new Set([a, a1, b].map((s) => store.getSession(s.id)!.archivedAt)).size).toBe(1);
    expect(store.getSession(a.id)).toMatchObject({ writer: "archived", updatedAt: a.updatedAt });
    expect(store.getTask(task.id)!.updatedAt).toBe(task0);
    expect(events.filter((e) => e.type === "session.upserted").map((e) => e.type === "session.upserted" && e.session.id)).toEqual([a.id, a1.id, b.id]);

    expect(await host.retention.under.restore(r.ids)).toEqual({ restored: 3 });
    expect([before, a, a1, b].map(archived)).toEqual([true, false, false, false]);
    expect(store.getSession(b.id)!.writer).toBe("workbench");
    // Still as old as it was: the same list finds it again.
    expect((await host.retention.under.archive(main.id, { ids: [b.id], days: 3 })).ids).toEqual([b.id]);
  });

  it("takes nothing above one that stays", async () => {
    const a = peer("a");
    const a1 = sub("a1", a);
    expect(await host.retention.under.archive(main.id, { ids: [a.id], days: null })).toEqual({ ids: [], skipped: 1 });
    expect([a, a1].map(archived)).toEqual([false, false]);
  });

  it("is not restored under an archived session or task", async () => {
    const b = sub("b");
    await host.retention.under.archive(main.id, { ids: [b.id], days: null });
    await host.sessions.archive(main.id);
    await expect(host.retention.under.restore([b.id])).rejects.toThrow(/先恢复它/);
    await host.tasks.archiveTask(task.id);
    await expect(host.retention.under.restore([b.id])).rejects.toThrow(/先恢复任务/);
  });
});

describe("the tools", () => {
  it("session_archive under: the caller's own, only how many", async () => {
    const subs = [1, 2, 3].map((n) => sub(`s${n}`));
    const busy = sub("busy", main, { status: "running" });
    const fork = make("fork", { kind: "fork", parentId: main.id });
    const a = peer("a");
    const b = peer("a's own", a);
    const r = await tool(main, "session_archive", { under: main.id });
    // `a` stays: what hangs under it is not this session's to archive.
    expect(r).toEqual({ archived: 3, skipped: 4, reasons: { 在跑: 1, 分支: 1, 不归这个会话管: 1, 下面有会话不能动: 1 } });
    expect([...subs, busy, fork, a, b, main].map(archived)).toEqual([true, true, true, false, false, false, false, false]);
  });

  it("session_archive under: a session it started, not one that is not its own; no stop, no sessionId", async () => {
    const a = peer("a");
    const a1 = sub("a1", a);
    const other = make("other");
    const o1 = sub("o1", other);
    expect(await tool(main, "session_archive", { under: a.id, olderThanDays: 11 })).toEqual({ archived: 0, skipped: 1, reasons: { "11 天内动过": 1 } });
    expect(await tool(main, "session_archive", { under: a.id })).toEqual({ archived: 1, skipped: 0, reasons: {} });
    expect([a, a1].map(archived)).toEqual([false, true]);
    expect(await tool(main, "session_archive", { under: other.id })).toMatchObject({ error: expect.stringMatching(/不是你用 session_start 开的/) });
    // The one it came from is not its own either.
    expect(await tool(a, "session_archive", { under: main.id })).toMatchObject({ error: expect.stringMatching(/不是你用 session_start 开的/) });
    expect(await tool(main, "session_archive", { under: main.id, stop: true })).toMatchObject({ error: expect.stringMatching(/不能和 sessionId、stop 一起用/) });
    expect(archived(o1)).toBe(false);
  });

  it("never takes the one asking nor those above it", async () => {
    const a = peer("a");
    const b = peer("b", a);
    const c = sub("c", b);
    const r = await host.retention.under.byTool(b.id, { under: main.id }, () => () => true);
    expect(r).toEqual({ archived: 1, skipped: 2, reasons: { 正在归档的会话或它的上级: 2 } });
    expect([a, b, c].map(archived)).toEqual([false, false, true]);
  });
});
