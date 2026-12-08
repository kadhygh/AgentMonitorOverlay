import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RETENTION_DEFAULTS, type HostEvent, type ModelProfile, type RetentionSettings, type Session, type Task } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { SQUAD_MEMBERS_KEY, SQUADS_KEY } from "../../core/squads.js";
import { PINNED_TASKS_KEY } from "../../core/shared.js";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { RecordInUse } from "../../runtime/runtime.js";
import { Store } from "../../store/store.js";

// 保留时间 (R4-19): what 自动归档 and 自动删除 take, and everything they leave alone. The store's clock stands at
// 2026-01-01 while things are made; the feature looks 40 days later.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];
const ON: RetentionSettings = { archive: true, archiveDays: 30, keepDays: 30, claude: false, remove: true, records: false };
const START = Date.parse("2026-01-01T00:00:00.000Z");
const DAY = 86_400_000;

let root: string;
let claudeDir: string;
let servers: FakeServers;
let store: Store;
let host: HostService;
let clock: number;
let ws: string;
const logs: string[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-retention-"));
  mkdirSync(join(root, "alpha"));
  claudeDir = join(root, "claude");
  mkdirSync(claudeDir);
  clock = START;
  store = new Store(join(root, "studio.db"), () => new Date(clock));
  servers = new FakeServers(PROFILES);
  host = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common"), localClaudeHome: claudeDir, claudeHome: join(root, "claude-home") });
  host.retention.now = () => START + 40 * DAY;
  host.retention.drafts([]);
  logs.length = 0;
  host.on("log", (line) => logs.push(line));
  ws = store.addWorkspace({ name: "alpha", path: join(root, "alpha") }).id;
});

afterEach(async () => {
  host.retention.stop();
  await host.data.settled();
  store.close();
  await servers.close();
  removeTempDir(root);
});

const session = (taskId: string, parentId: string | null = null): Session =>
  store.createSession({ taskId, topicId: null, parentId, kind: parentId ? "fork" : "main", runtime: "codex", profileId: "p-ds", workspaceId: ws, title: "s", status: "idle", writer: "workbench", runtimeRef: null });
function task(title = "t"): { task: Task; session: Session } {
  const t = store.createTask({ title, workspaceId: ws, topicId: null, column: "doing" });
  return { task: t, session: session(t.id) };
}
const archiveSession = (id: string, at: string) => void store["db"].prepare("UPDATE sessions SET archived_at = ? WHERE id = ?").run(at, id);
const archiveAt = (day: number, t: Task, ...sessions: Session[]) => {
  clock = START + day * DAY;
  const at = new Date(clock).toISOString();
  store.updateTask(t.id, { archivedAt: at });
  for (const s of sessions) archiveSession(s.id, at);
};
const due = async (s: Partial<RetentionSettings> = {}) => {
  const p = await host.retention.preview({ ...ON, ...s });
  return { archive: p.archive.map((e) => e.id), remove: p.remove.map((e) => e.id), sessions: p.sessions, bytes: p.bytes };
};

describe("自动归档", () => {
  it("takes a task only when it and all its sessions have been still long enough", async () => {
    const { task: t } = task();
    const other = task().task;
    clock = START + 20 * DAY;
    session(other.id);
    expect((await due()).archive).toEqual([t.id]);
    expect((await due({ archiveDays: 20 })).archive.sort()).toEqual([t.id, other.id].sort());
    expect((await due({ archive: false })).archive).toEqual([]);
  });

  const leftAlone: Array<[string, (t: Task, s: Session) => void]> = [
    ["running", (_t, s) => store.updateSession(s.id, { status: "running" })],
    ["waiting for approval", (_t, s) => store.updateSession(s.id, { status: "awaiting-approval" })],
    ["waiting for an answer", (_t, s) => store.updateSession(s.id, { status: "awaiting-answer" })],
    ["a question card is open", (t, s) => store.putDecision({ id: "d", sessionId: s.id, taskId: t.id, question: "?", options: [], state: "open", answer: null, createdAt: s.createdAt, answeredAt: null })],
    ["a loop", (_t, s) => store.updateSession(s.id, { wake: { loop: { at: s.createdAt, reason: "", prompt: "/loop" } } })],
    ["waiting for its quota", (_t, s) => store.updateSession(s.id, { wake: { limit: { resetsAt: null, message: "", autoContinue: true } } })],
    ["a draft in the composer", (_t, s) => host.retention.drafts([s.id])],
    ["a first sentence not sent yet", (t) => store.updateTask(t.id, { firstMessage: "go" })],
    ["pinned", (t) => store.setKv(PINNED_TASKS_KEY, JSON.stringify([t.id]))],
    ["工作台's", (t) => store.setKv("desk:task", t.id)],
    ["调度's", (t) => store.setKv("scheduler:task", t.id)],
    ["值守 starts sessions in it", (t) => store.setKv("duty.items", JSON.stringify([{ id: "d", action: { kind: "session", taskId: t.id } }]))],
    ["its session set a 值守", (_t, s) => store.setKv("duty.items", JSON.stringify([{ id: "d", setBy: s.id, action: { kind: "command" } }]))],
    ["its session leads a 小队", (_t, s) => store.setKv(SQUADS_KEY, JSON.stringify([{ id: "q", leadSessionId: s.id, endedAt: null }]))],
    ["its session is in a 小队", (_t, s) => (store.setKv(SQUADS_KEY, JSON.stringify([{ id: "q", leadSessionId: "x", endedAt: null }])), store.setKv(SQUAD_MEMBERS_KEY, JSON.stringify({ [s.id]: { squad: "q" } })))],
    ["its session is in a 协作", (_t, s) => store.setKv("teamrelay.cowork.joined", JSON.stringify([{ sessionId: s.id }]))],
    ["a copy of another computer's", (t) => store.updateTask(t.id, { remote: { account: "a", device: "B", name: "B", state: "active", profiles: [], allowed: [] } as unknown as NonNullable<Task["remote"]> })],
  ];
  it.each(leftAlone)("leaves alone: %s", async (name, make) => {
    const { task: t, session: s } = task();
    expect((await due()).archive).toEqual([t.id]);
    make(t, s);
    expect((await due()).archive).toEqual([]);
    // The same once archived: not deleted either. An archived 主控 task is no longer the 工作台's.
    if (name === "工作台's") return;
    archiveAt(1, t, s);
    expect((await due()).remove).toEqual([]);
  });

  it("an archived 小队 is no reason to keep its sessions", async () => {
    const { task: t, session: s } = task();
    store.setKv(SQUADS_KEY, JSON.stringify([{ id: "q", leadSessionId: s.id, endedAt: "2026-01-01" }]));
    expect((await due()).archive).toEqual([t.id]);
  });
});

describe("自动删除", () => {
  it("counts from the day it was archived, with its size", async () => {
    const { task: t, session: s } = task();
    store.appendItem({ id: "i1", sessionId: s.id, type: "user", text: "中文", createdAt: s.createdAt } as Parameters<Store["appendItem"]>[0]);
    archiveAt(11, t, s);
    expect((await due()).remove).toEqual([]);
    const d = await due({ keepDays: 29 });
    expect(d).toMatchObject({ remove: [t.id], sessions: 1 });
    expect(d.bytes).toBeGreaterThan(Buffer.byteLength("中文"));
  });

  it("a session goes with all under it or not at all", async () => {
    const { session: s } = task();
    const fork = session(s.taskId!, s.id);
    const at = (day: number) => new Date(START + day * DAY).toISOString();
    archiveSession(s.id, at(1));
    expect((await due()).remove).toEqual([]);
    archiveSession(fork.id, at(20));
    expect((await due()).remove).toEqual([]);
    archiveSession(fork.id, at(2));
    expect(await due()).toMatchObject({ remove: [s.id], sessions: 2 });
  });

  it("leaves what has a 书签, archived projects and topics, and a time that does not read", async () => {
    const marked = task();
    store.putChatMark({ id: "m", topicId: null, order: 0, sessionId: marked.session.id, createdAt: marked.session.createdAt } as Parameters<Store["putChatMark"]>[0]);
    archiveAt(1, marked.task, marked.session);
    const odd = task();
    store.updateTask(odd.task.id, { archivedAt: "?" });
    archiveSession(odd.session.id, "?");
    const topic = store.createTopic({ title: "x" });
    store.updateTopic(topic.id, { archivedAt: new Date(START).toISOString() });
    expect((await due()).remove).toEqual([]);
  });
});

describe("check", () => {
  it("is off by default, and waits until a window has told its drafts", async () => {
    const { task: t } = task();
    expect(host.retention.settings()).toEqual({ ...RETENTION_DEFAULTS });
    await host.retention.check();
    expect(store.getTask(t.id)!.archivedAt).toBeNull();
    store.setKv("retention.settings", JSON.stringify(ON));
    store.deleteKv("retention.drafts");
    await host.retention.check();
    expect(store.getTask(t.id)!.archivedAt).toBeNull();
  });

  it("archives and deletes what is due, says so once without names; 撤销 brings the archived ones back for good", async () => {
    const old = task("secret");
    archiveAt(1, old.task, old.session);
    clock = START;
    const idle = task("secret too");
    clock = Date.now() + 1000; // tasks are archived by the real clock, sessions by the store's
    const events: HostEvent["type"][] = [];
    host.on("event", (e) => events.push(e.type));
    expect(() => host.retention.save(ON, [idle.task.id])).toThrow("名单变了");
    expect(host.retention.settings().remove).toBe(false);
    host.retention.save(ON, [idle.task.id, old.task.id]);
    await host.retention.check();
    expect(store.getTask(old.task.id)).toBeUndefined();
    expect(store.getSession(old.session.id)).toBeUndefined();
    expect(store.getTask(idle.task.id)!.archivedAt).toBeTruthy();
    expect(logs.filter((l) => l.startsWith("retention"))).toEqual(["retention: archived 1 tasks; deleted 1 tasks, 1 sessions, 0 items"]);
    expect(host.config.settings().autoArchived?.taskIds).toEqual([idle.task.id]);
    expect(events).toContain("settings.updated");

    await host.retention.notice(true);
    expect(store.getTask(idle.task.id)!.archivedAt).toBeNull();
    expect(store.getSession(idle.session.id)!.archivedAt).toBeNull();
    expect(host.config.settings().autoArchived).toBeNull();
    await host.retention.check();
    expect(store.getTask(idle.task.id)!.archivedAt).toBeNull();
  });
});

describe("the CLIs' own records", () => {
  const withRef = (s: Session, ref: string) => store.updateSession(s.id, { runtimeRef: ref });

  it("stay when the switch is off", async () => {
    const asked: string[] = [];
    host.runtime.forget = async (r) => void asked.push(r.ref);
    const { task: t, session: s } = task();
    withRef(s, "t1");
    archiveAt(1, t, s);
    expect((await host.data.preview("task", t.id)).records).toBe(0);
    await host.data.purge("task", t.id);
    await host.data.settled();
    expect(asked).toEqual([]);
  });

  it("go with what is deleted by hand too, the newest first; one still needed, or a CLI that is away, is tried again", async () => {
    store.setKv("retention.settings", JSON.stringify({ ...ON, archive: false, remove: false, records: true }));
    const asked: string[] = [];
    let fail: Error | null = new RecordInUse("forked");
    host.runtime.forget = async (r) => {
      asked.push(r.ref);
      if (r.ref === "t1" && fail) throw fail;
    };
    const { task: t, session: s } = task();
    withRef(s, "t1");
    clock = START + 1000;
    const fork = session(t.id, s.id);
    withRef(fork, "t2");
    archiveAt(1, t, s, fork);
    expect((await host.data.preview("task", t.id)).records).toBe(2);
    expect((await host.data.purge("task", t.id)).records).toBe(2);
    await host.data.settled();
    expect(asked).toEqual(["t2", "t1"]);
    fail = new Error("no Codex");
    await host.data.forgetRecords();
    expect(logs.at(-1)).toContain("1 wait (codex: Error: no Codex)");
    fail = null;
    await host.retention.check();
    await host.data.settled();
    await host.data.forgetRecords();
    expect(asked).toEqual(["t2", "t1", "t1", "t1"]);
    expect(store.getKv("data.purging")).toBeUndefined();
  });
});

describe("Claude's days", () => {
  const file = () => join(claudeDir, "settings.json");

  it("are written on 保存 only, for Studio's own Claude dir too; a value changed elsewhere stays, and so does it when switched off", async () => {
    writeFileSync(file(), '{ "model": "opus" }');
    host.retention.save({ ...RETENTION_DEFAULTS, keepDays: 90 }, []);
    expect(readFileSync(file(), "utf8")).toBe('{ "model": "opus" }');
    expect(host.retention.save({ ...RETENTION_DEFAULTS, keepDays: 90, claude: true }, []).claude.days).toBe(90);
    expect(JSON.parse(readFileSync(join(root, "claude-home", "settings.json"), "utf8"))).toEqual({ cleanupPeriodDays: 90 });
    writeFileSync(file(), '{ "cleanupPeriodDays": 7 }');
    await host.retention.check();
    expect(host.retention.state().claude.days).toBe(7);
    expect(host.retention.save({ ...RETENTION_DEFAULTS, keepDays: 90 }, []).claude.days).toBe(7);
  });

  it("a file that does not read: nothing is written, nothing is saved, and it says why", () => {
    writeFileSync(file(), "{ oops");
    expect(() => host.retention.save({ ...RETENTION_DEFAULTS, claude: true }, [])).toThrow("没保存");
    expect(readFileSync(file(), "utf8")).toBe("{ oops");
    expect(host.retention.settings().claude).toBe(false);
  });
});
