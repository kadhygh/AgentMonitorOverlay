import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Session, SessionItem } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { MIGRATIONS } from "./migrations.js";
import { Store, StoreTooNewError, UNFINISHED_ITEM } from "./store.js";

const open: Store[] = [];
const dirs: string[] = [];
afterEach(() => {
  while (open.length) open.pop()!.close();
  while (dirs.length) removeTempDir(dirs.pop()!);
});

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "amo-studio-test-store-"));
  dirs.push(dir);
  return join(dir, "studio.db");
}

function makeStore(path = ":memory:"): Store {
  let tick = 0;
  // Deterministic, strictly increasing timestamps keep ordering assertions stable.
  const store = new Store(path, () => new Date(Date.UTC(2026, 9, 12, 10, 0, tick++)));
  open.push(store);
  return store;
}

function seed(store: Store) {
  const ws = store.addWorkspace({ path: "C:/sandbox/alpha", name: "alpha" });
  const task = store.createTask({ title: "Retry", workspaceId: ws.id });
  const base = { taskId: task.id, topicId: null, runtime: "codex", profileId: "p", workspaceId: ws.id, title: "", status: "idle", writer: "workbench", runtimeRef: null } as const;
  const main = store.createSession({ ...base, parentId: null, kind: "main" });
  const fork = store.createSession({ ...base, parentId: main.id, kind: "fork" });
  const sub = store.createSession({ ...base, parentId: fork.id, kind: "sub" });
  const other = store.createSession({ ...base, parentId: null, kind: "main" });
  return { ws, task, main, fork, sub, other };
}

describe("Store", () => {
  it("applies migrations once", () => {
    const path = tempDbPath();
    expect(makeStore(path).schemaVersion()).toBe(31);
    open.pop()!.close();
    expect(makeStore(path).schemaVersion()).toBe(31);
  });

  it("refuses data a newer Studio migrated, says so for the person, and leaves the file alone (2026-10-28)", () => {
    const path = tempDbPath();
    const store = makeStore(path);
    store.db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(MIGRATIONS.length + 3, "2026-10-28T00:00:00.000Z");
    open.pop()!.close();
    let caught: unknown;
    try {
      makeStore(path);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(StoreTooNewError);
    expect((caught as StoreTooNewError).message).toBe(
      `这份数据（${dirname(path)}）被更新版本的 AMO Studio 用过（数据库版本 ${MIGRATIONS.length + 3}，这个版本只认识到 ${MIGRATIONS.length}）。请先把 Studio 更新到新版本再打开。`,
    );
    // Closed again (the temp dir can be removed) and unchanged: nothing was migrated or written.
    const db = new DatabaseSync(path);
    expect((db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v).toBe(MIGRATIONS.length + 3);
    db.close();
  });

  it("keeps a session's wake until it is cleared (stage 15)", () => {
    const store = makeStore();
    const { main } = seed(store);
    expect("wake" in store.getSession(main.id)!).toBe(false);
    const loop = { at: "2026-10-16T03:00:00.000Z", reason: "兜底", prompt: "/loop go on" };
    store.updateSession(main.id, { wake: { loop } });
    expect(store.getSession(main.id)!.wake).toEqual({ loop });
    // Other changes leave it alone.
    expect(store.updateSession(main.id, { status: "running" }).wake).toEqual({ loop });
    expect(store.getSession(main.id)!.wake).toEqual({ loop });
    // Cleared by null, or by one with nothing in it.
    store.updateSession(main.id, { wake: {} });
    expect("wake" in store.getSession(main.id)!).toBe(false);
    store.updateSession(main.id, { wake: { loop } });
    expect("wake" in store.updateSession(main.id, { wake: null })).toBe(false);
    expect("wake" in store.getSession(main.id)!).toBe(false);
  });

  it("creates, reads and updates workspaces, tasks and sessions", () => {
    const store = makeStore();
    const { ws, task, main } = seed(store);
    expect(store.findWorkspaceByPath("C:/sandbox/alpha")?.id).toBe(ws.id);
    expect(store.updateTask(task.id, { column: "doing" }).column).toBe("doing");
    expect(store.getTask(task.id)?.column).toBe("doing");
    const topic = store.createTopic({ title: "掉落表重构", workspaceIds: [ws.id] });
    expect(store.updateTask(task.id, { topicId: topic.id }).topicId).toBe(topic.id);
    expect(store.updateTopic(topic.id, { title: "掉落表" })).toMatchObject({ title: "掉落表", workspaceIds: [ws.id], archivedAt: null });
    expect(store.listTopics().map((t) => t.id)).toEqual([topic.id]);
    store.updateSession(main.id, { status: "running", runtimeRef: "thread-1" });
    expect(store.findSessionByRuntimeRef("codex", "thread-1")?.id).toBe(main.id);
    expect(store.listSessions({ taskId: task.id })).toHaveLength(4);
  });

  it("rejects a duplicate workspace path and removing a workspace in use", () => {
    const store = makeStore();
    const { ws } = seed(store);
    expect(() => store.addWorkspace({ path: "C:/sandbox/alpha", name: "again" })).toThrow();
    expect(() => store.removeWorkspace(ws.id)).toThrow(/still used/);
    const spare = store.addWorkspace({ path: "C:/sandbox/spare", name: "spare" });
    store.removeWorkspace(spare.id);
    expect(store.getWorkspace(spare.id)).toBeUndefined();
  });

  it("archives and restores a session together with its forks and subagents", () => {
    const store = makeStore();
    const { main, fork, sub, other } = seed(store);
    const archived = store.archiveSubtree(main.id);
    expect(archived.map((s) => s.id)).toEqual([main.id, fork.id, sub.id]);
    expect(archived.every((s) => s.writer === "archived" && s.archivedAt)).toBe(true);
    expect(store.getSession(other.id)?.archivedAt).toBeNull();

    // Archiving again changes nothing; restoring a subtree restores only that subtree.
    expect(store.archiveSubtree(main.id)).toEqual([]);
    expect(store.unarchiveSubtree(fork.id).map((s) => s.id)).toEqual([fork.id, sub.id]);
    expect(store.getSession(main.id)?.archivedAt).not.toBeNull();
    expect(store.getSession(sub.id)?.writer).toBe("workbench");
  });

  it("keeps when a session's turn ended: only a status that ends a turn writes it (2026-11-04)", () => {
    const store = makeStore();
    const { main } = seed(store);
    expect(store.getSession(main.id)?.endedAt).toBeNull();
    store.updateSession(main.id, { status: "running" });
    expect(store.getSession(main.id)?.endedAt).toBeNull();
    const done = store.updateSession(main.id, { status: "idle" });
    const ended = done.endedAt!;
    expect(ended).toBe(done.updatedAt);
    // Renaming, settings, the same status again, archiving and restoring leave it.
    store.updateSession(main.id, { title: "改个名", options: { model: "x" }, status: "idle" });
    store.archiveSubtree(main.id);
    store.unarchiveSubtree(main.id);
    const s = store.getSession(main.id)!;
    expect(s.endedAt).toBe(ended);
    expect(s.updatedAt > ended).toBe(true);
  });

  it("assigns monotonic item seq per session and replaces bodies in place", () => {
    const store = makeStore();
    const { main, fork } = seed(store);
    const at = "2026-10-12T10:00:00.000Z";
    const a = store.appendItem({ id: "i-a", sessionId: main.id, createdAt: at, type: "user", text: "hi" });
    const b = store.appendItem({ id: "i-b", sessionId: main.id, createdAt: at, type: "agent", markdown: "he", streaming: true });
    const c = store.appendItem({ id: "i-c", sessionId: fork.id, createdAt: at, type: "user", text: "fork" });
    expect([a.seq, b.seq, c.seq]).toEqual([1, 2, 1]);

    const done = store.replaceItem({ ...(b as Extract<SessionItem, { type: "agent" }>), markdown: "hello", streaming: false });
    expect(done.seq).toBe(2);
    expect(store.listItems(main.id)).toEqual([a, done]);
    expect(store.listItems(main.id, 1)).toEqual([done]);
    expect(() => store.replaceItem({ ...a, sessionId: fork.id })).toThrow(/cannot change/);
    expect(() => store.appendItem({ id: "i-a", sessionId: main.id, createdAt: at, type: "user", text: "dup" })).toThrow();
  });

  it("keeps a global monotonic event log", () => {
    const store = makeStore();
    const { task } = seed(store);
    const e1 = store.appendEvent({ type: "task.upserted", task });
    const e2 = store.appendEvent({ type: "item.delta", sessionId: "s", itemId: "i", append: "x" });
    expect(e2.seq).toBeGreaterThan(e1.seq);
    expect(store.listEvents(e1.seq)).toEqual([e2]);
    expect(store.lastEventSeq()).toBe(e2.seq);
  });

  it("keeps only the newest events when pruned, and goes on counting (2026-10-20)", () => {
    const store = makeStore();
    const { task } = seed(store);
    const seqs = Array.from({ length: 10 }, () => store.appendEvent({ type: "task.upserted", task }).seq);
    expect(store.pruneEvents(3)).toBe(7);
    expect(store.listEvents(0).map((e) => e.seq)).toEqual(seqs.slice(-3));
    expect(store.appendEvent({ type: "task.upserted", task }).seq).toBe(seqs.at(-1)! + 1);
    expect(store.pruneEvents(100)).toBe(0);
  });

  it("finds items by type and body fields, and the ones still under way, without reading the session (2026-10-20)", () => {
    const store = makeStore();
    const { main, other } = seed(store);
    const at = "2026-10-12T10:00:00.000Z";
    const add = (id: string, body: Record<string, unknown>, sessionId = main.id) => store.appendItem({ id, sessionId, createdAt: at, ...body } as never);
    add("t1", { type: "turn", turnId: "a", state: "completed", raw: { turnId: "a" } });
    add("t2", { type: "turn", turnId: "b", state: "running", raw: { turnId: "b" } });
    add("g1", { type: "agent", markdown: "one", streaming: false });
    add("g2", { type: "agent", markdown: "two", streaming: true });
    add("q1", { type: "question", state: "pending", source: "codex-async", questions: [] });
    add("b1", { type: "background", taskId: "bg-1", state: "running", command: "x" });
    add("x1", { type: "turn", turnId: "a", state: "running" }, other.id);
    expect(store.findItems(main.id, "turn", { turnId: "a" }).map((i) => i.id)).toEqual(["t1"]);
    expect(store.findItems(main.id, "turn", { "raw.turnId": "b" }).map((i) => i.id)).toEqual(["t2"]);
    expect(store.findItems(main.id, "agent", {}, { newest: true, limit: 1 }).map((i) => i.id)).toEqual(["g2"]);
    expect(store.findItems(main.id, "agent", { streaming: false }).map((i) => i.id)).toEqual(["g1"]);
    expect(store.findItems(main.id, "question", { source: "codex-async", state: "pending" }).map((i) => i.id)).toEqual(["q1"]);
    expect(store.findItems(main.id, "background", { taskId: "bg-1" }).map((i) => i.id)).toEqual(["b1"]);
    expect(() => store.findItems(main.id, "turn", { "a') OR 1=1 --": "x" })).toThrow(/bad item field/);
    expect(store.listUnfinishedItems(main.id).map((i) => i.id)).toEqual(["t2", "g2", "q1", "b1"]);
    // An item that finishes leaves the index; one replaced into being under way joins it.
    store.replaceItem({ ...store.getItem("t2")!, state: "completed" } as never);
    store.replaceItem({ ...store.getItem("g1")!, streaming: true } as never);
    expect(store.listUnfinishedItems(main.id).map((i) => i.id)).toEqual(["g1", "g2", "q1", "b1"]);
  });

  it("reads the items under way from their index, not every item (R3-11: 8.5 s of a Host's start on 260 000 items)", () => {
    const store = makeStore();
    const plan = store.db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM items WHERE session_id = ? AND ${UNFINISHED_ITEM} ORDER BY seq`).all("s") as Array<{ detail: string }>;
    expect(plan.map((p) => p.detail).join(" | ")).toContain("USING INDEX items_unfinished");
    // So do the questions and approvals still waiting, asked for with every read of a session's last items (R4-5).
    const asked: string[] = [];
    const prepare = store.db.prepare.bind(store.db);
    store.db.prepare = (sql: string) => (asked.push(sql), prepare(sql));
    expect(store.listPendingItems("s")).toEqual([]);
    store.db.prepare = prepare;
    expect((prepare(`EXPLAIN QUERY PLAN ${asked[0]}`).all("s") as Array<{ detail: string }>).map((p) => p.detail).join(" | ")).toContain("USING INDEX items_unfinished");
    // Not a migration: an older Studio still opens the data (schema version unchanged by it).
    expect(store.schemaVersion()).toBe(MIGRATIONS.length);
  });

  it("stores annotations, canvas and todos", () => {
    const store = makeStore();
    const { main } = seed(store);
    const at = "2026-10-12T10:00:00.000Z";
    store.putAnnotation({ id: "a1", sessionId: main.id, itemId: "i", quote: "q", start: 0, end: 1, prefix: "", suffix: "", note: "n", createdAt: at, sentAt: null });
    store.putAnnotation({ id: "a1", sessionId: main.id, itemId: "i", quote: "q", start: 0, end: 1, prefix: "", suffix: "", note: "edited", createdAt: at, sentAt: null });
    expect(store.listAnnotations(main.id).map((a) => a.note)).toEqual(["edited"]);
    const canvas = { id: "main", version: 1, groups: [], nodes: [{ id: "n1", kind: "note" as const, text: "x", groupId: null, pos: { x: 1, y: 2 } }], edges: [], updatedAt: at };
    store.putCanvas(canvas);
    expect(store.getCanvas("main")).toEqual(canvas);
    store.putTodo({ id: "t1", text: "later", done: false, workspaceId: null, taskId: null, createdAt: at });
    expect(store.listTodos()).toHaveLength(1);
  });

  it("stores key/value settings", () => {
    const store = makeStore();
    expect(store.getKv("scratchpad")).toBeUndefined();
    store.setKv("scratchpad", "first");
    const second = store.setKv("scratchpad", "second");
    expect(store.getKv("scratchpad")).toEqual(second);
    expect(second.value).toBe("second");
  });

  it("keeps data across a restart", () => {
    const path = tempDbPath();
    const first = makeStore(path);
    const { main } = seed(first);
    first.appendItem({ id: "i-1", sessionId: main.id, createdAt: "2026-10-12T10:00:00.000Z", type: "user", text: "persist me" });
    first.archiveSubtree(main.id);
    const seq = first.appendEvent({ type: "workspace.removed", workspaceId: "x" }).seq;
    open.pop()!.close();

    const second = makeStore(path);
    expect(second.listWorkspaces()).toHaveLength(1);
    expect(second.listSessions().filter((s: Session) => s.archivedAt)).toHaveLength(3);
    expect(second.listItems(main.id).map((i) => i.type === "user" && i.text)).toEqual(["persist me"]);
    expect(second.lastEventSeq()).toBe(seq);
  });
});
