import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { backupBeforeUpgrade, backupsDir, listBackups, migrationFailed, pendingUpgrade, pruneBackups, StoreUpgradeError } from "./backup.js";
import { MIGRATIONS } from "./migrations.js";
import { Store } from "./store.js";

// 升级数据前先备份, and migration 30 (R3-25, 2026-12-07, plans/squad-view.md): data as 0.9.118 left it (database version 29).

const AT = "2026-12-01T00:00:00.000Z";
let root: string;
let path: string;
let store: Store | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-backup-"));
  path = join(root, "studio.db");
});

afterEach(() => {
  store?.close();
  store = undefined;
  removeTempDir(root);
});

/** A database at version 29 with every kind of session; left open (WAL) when asked. */
function version29(keepOpen = false): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = OFF;");
  db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  MIGRATIONS.slice(0, 29).forEach((m, i) => {
    db.exec(typeof m === "string" ? m : m.sql);
    db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(i + 1, AT);
  });
  db.prepare("INSERT INTO workspaces (id, name, path, created_at) VALUES ('ws', 'alpha', 'C:/alpha', ?)").run(AT);
  db.prepare("INSERT INTO topics (id, title, created_at, updated_at) VALUES ('tp', '专题', ?, ?)").run(AT, AT);
  db.prepare("INSERT INTO tasks (id, title, workspace_id, column_name, created_at, updated_at) VALUES ('t', '任务', 'ws', 'doing', ?, ?)").run(AT, AT);
  const add = db.prepare(
    `INSERT INTO sessions (id, task_id, topic_id, parent_id, kind, runtime, profile_id, workspace_id, title, status, writer, runtime_ref, created_at, updated_at, archived_at, options, wake, started_by, report_to, ended_at, fork_of, rank, ask_first)
     VALUES (?, ?, ?, ?, ?, 'codex', 'p', 'ws', ?, 'idle', 'workbench', ?, ?, ?, ?, '{"model":"m"}', NULL, ?, ?, ?, ?, ?, ?)`,
  );
  add.run("s-main", "t", null, null, "main", "主会话", "ref-1", AT, AT, null, null, null, AT, null, 1.5, 1);
  add.run("s-fork", "t", null, "s-main", "fork", "分支", "ref-2", AT, AT, AT, null, null, null, '{"sessionId":"s-main","turn":2}', null, 0);
  add.run("s-started", "t", null, null, "main", "执行", null, AT, AT, null, "s-main", "s-main", null, null, null, 0);
  add.run("s-topic", null, "tp", null, "main", "专题会话", "ref-3", AT, AT, null, null, null, null, null, null, 0);
  db.prepare("INSERT INTO items (session_id, seq, id, type, created_at, body) VALUES ('s-main', 1, 'i-1', 'user', ?, ?)").run(AT, JSON.stringify({ id: "i-1", sessionId: "s-main", type: "user", text: "hi", createdAt: AT }));
  const note = db.prepare("INSERT INTO task_notes (id, task_id, body, created_at) VALUES (?, 't', ?, ?)");
  note.run("n-1", JSON.stringify({ id: "n-1", taskId: "t", sessionId: "s-main", kind: "handoff", text: "做完了", createdAt: AT }), AT);
  note.run("n-2", JSON.stringify({ id: "n-2", taskId: "t", sessionId: null, kind: "progress", text: "人写的", createdAt: AT }), AT);
  if (!keepOpen) db.close();
  return db;
}

describe("migration 30: a session may have no task", () => {
  it("keeps every session, its owner, columns, indexes and foreign keys; notes learn their session", () => {
    version29();
    store = new Store(path);
    expect(store.schemaVersion()).toBe(MIGRATIONS.length);
    expect(store.getSession("s-main")).toMatchObject({ taskId: "t", topicId: null, parentId: null, runtimeRef: "ref-1", options: { model: "m" }, endedAt: AT, rank: 1.5, askFirst: true });
    expect(store.getSession("s-main")).not.toHaveProperty("squadId");
    expect(store.getSession("s-fork")).toMatchObject({ parentId: "s-main", kind: "fork", archivedAt: AT, forkOf: { sessionId: "s-main", turn: 2 } });
    expect(store.getSession("s-started")).toMatchObject({ startedBy: "s-main", reportTo: "s-main" });
    expect(store.getSession("s-topic")).toMatchObject({ taskId: null, topicId: "tp" });
    expect(store.listItems("s-main")).toHaveLength(1);
    expect(store.listSessionNotes("s-main").map((n) => n.id)).toEqual(["n-1"]);
    expect(store.listTaskNotes("t").map((n) => n.id).sort()).toEqual(["n-1", "n-2"]);
    expect(store.db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(store.db.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
    const indexes = (store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('sessions', 'task_notes') AND sql IS NOT NULL ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
    expect(indexes).toEqual(["sessions_runtime_ref", "sessions_squad", "sessions_task", "sessions_topic", "task_notes_session", "task_notes_task"]);
    // Items still belong to the new table.
    expect(() => store!.db.prepare("INSERT INTO items (session_id, seq, id, type, created_at, body) VALUES ('nobody', 1, 'i-x', 'user', ?, '{}')").run(AT)).toThrow(/FOREIGN KEY/);
  });

  it("at most one owner; under a 小队's session its 小队's; archiving and deleting stay within the tree", () => {
    version29();
    store = new Store(path);
    const base = { taskId: null, topicId: null, runtime: "codex", profileId: "p", workspaceId: "ws", title: "", status: "idle", writer: "workbench", runtimeRef: null } as const;
    expect(() => store!.createSession({ ...base, taskId: "t", squadId: "sq", parentId: null, kind: "main" })).toThrow(/CHECK/);
    const member = store.createSession({ ...base, squadId: "sq", parentId: null, kind: "main" });
    const fork = store.createSession({ ...base, parentId: member.id, kind: "fork" });
    const beside = store.createSession({ ...base, squadId: "sq", parentId: null, kind: "main" });
    const free = store.createSession({ ...base, parentId: null, kind: "main" });
    const freeFork = store.createSession({ ...base, parentId: free.id, kind: "fork" });
    const free2 = store.createSession({ ...base, parentId: null, kind: "main" });
    expect(store.getSession(fork.id)?.squadId).toBe("sq");
    expect(store.listSessions({ squadId: "sq" }).map((s) => s.id).sort()).toEqual([member.id, fork.id, beside.id].sort());
    expect(store.archiveSubtree(member.id).map((s) => s.id).sort()).toEqual([member.id, fork.id].sort());
    expect(store.archiveSubtree(free.id).map((s) => s.id).sort()).toEqual([free.id, freeFork.id].sort());
    expect(store.getSession(beside.id)?.archivedAt).toBeNull();
    expect(store.getSession(free2.id)?.archivedAt).toBeNull();
    store.addTaskNote({ id: "n-3", taskId: null, sessionId: member.id, kind: "handoff", text: "交接", createdAt: AT });
    expect(store.listSessionNotes(member.id)).toMatchObject([{ id: "n-3", taskId: null }]);
    store.purge({ sessionIds: [member.id, fork.id], taskIds: [], topicIds: [], workspaceIds: [] });
    expect(store.listSessionNotes(member.id)).toEqual([]);
    expect(store.listTaskNotes("t")).toHaveLength(2);
  });
});

describe("the backup before an upgrade", () => {
  it("only when an older Studio's data needs migrating", () => {
    expect(pendingUpgrade(path)).toBeNull();
    expect(existsSync(path)).toBe(false);
    version29();
    expect(pendingUpgrade(path)).toEqual({ from: 29, to: MIGRATIONS.length });
    new Store(path).close();
    expect(pendingUpgrade(path)).toBeNull();
  });

  it("copies everything, what is still only in the WAL too, and the copy opens as the old data", async () => {
    const live = version29(true);
    expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);
    const made = await backupBeforeUpgrade(path, { version: "0.9.119", now: () => new Date(2026, 11, 7, 15, 30, 5) });
    live.close();
    expect(basename(made.file)).toBe("studio-before-0.9.119-db29-20261207-153005.db");
    expect(made).toMatchObject({ from: 29, to: MIGRATIONS.length, bytes: statSync(made.file).size });
    expect(readdirSync(backupsDir(path)).sort()).toEqual([basename(made.file), "怎么退回旧版.txt"].sort());
    expect(readFileSync(join(backupsDir(path), "怎么退回旧版.txt"), "utf8")).toContain(root);
    new Store(path).close();
    const old = new DatabaseSync(made.file, { readOnly: true });
    expect(old.prepare("SELECT MAX(version) AS v FROM schema_migrations").get()).toEqual({ v: 29 });
    expect(old.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 4 });
    expect(old.prepare("SELECT COUNT(*) AS n FROM items").get()).toEqual({ n: 1 });
    old.close();
  });

  it("not enough room, or no folder to write to: says why, leaves nothing half-written and the data as it was", async () => {
    version29();
    const full = await backupBeforeUpgrade(path, { version: "0.9.119", freeBytes: () => 5 * 1024 * 1024 }).catch((e: unknown) => e as Error);
    expect(full).toBeInstanceOf(StoreUpgradeError);
    expect((full as Error).message).toMatch(/没有升级，数据还是原来的样子。\n原因：磁盘空间不够：备份要 \d+ MB，这个盘还剩 5 MB。\n备份放在：/);
    expect(readdirSync(backupsDir(path))).toEqual([]);
    removeTempDir(backupsDir(path));
    writeFileSync(backupsDir(path), "a file in the way");
    await expect(backupBeforeUpgrade(path, { version: "0.9.119" })).rejects.toBeInstanceOf(StoreUpgradeError);
    expect(pendingUpgrade(path)).toEqual({ from: 29, to: MIGRATIONS.length });
  });

  it("a migration that fails says where the backup is; tried again, the new copy takes the old one's place", async () => {
    version29();
    const first = await backupBeforeUpgrade(path, { version: "0.9.119", now: () => new Date(2026, 11, 7, 10) });
    expect(migrationFailed(new Error("坏了"), first).message).toContain(first.file);
    const second = await backupBeforeUpgrade(path, { version: "0.9.119", now: () => new Date(2026, 11, 7, 11) });
    expect(listBackups(path)).toEqual([second.file]);
  });

  it("keeps the newest two, for 30 days, and touches nothing else there", () => {
    const dir = backupsDir(path);
    mkdirSync(dir);
    for (const n of ["studio-before-0.9.1-db20-20261101-100000.db", "studio-before-0.9.2-db21-20261201-100000.db", "studio-before-0.9.3-db22-20261202-100000.db", "我自己留的.db"]) writeFileSync(join(dir, n), "");
    expect(pruneBackups(path, new Date(2026, 11, 7)).map((f) => basename(f))).toEqual(["studio-before-0.9.1-db20-20261101-100000.db"]);
    expect(pruneBackups(path, new Date(2027, 0, 1)).map((f) => basename(f))).toEqual(["studio-before-0.9.2-db21-20261201-100000.db"]);
    expect(readdirSync(dir).sort()).toEqual(["studio-before-0.9.3-db22-20261202-100000.db", "我自己留的.db"].sort());
  });
});
