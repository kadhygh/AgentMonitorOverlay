import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { collectSubtreeIds, ENDED_STATUSES, type CanvasDoc, type HostEvent, type Id, type Session, type SessionItem, type SessionOptions, type Task, type TaskColumn, type TaskRemote, type Topic, type Workspace } from "@amo-studio/protocol";
import { DocumentStore } from "./documents.js";
import { ATTACHMENT_ID, str, strOrNull, toItem, toSession, toTask, toTopic, toWorkspace, type Row } from "./rows.js";
import { MIGRATIONS } from "./migrations.js";
import { kvPrefixes, MCP_SESSION_PREFIX, MCP_TOKEN_PREFIX } from "./kv-keys.js";

/** A HostEvent before the store assigns its sequence number. */
export type HostEventInput = HostEvent extends infer E ? (E extends HostEvent ? Omit<E, "seq"> : never) : never;
/** A SessionItem before the store assigns its sequence number. */
export type SessionItemInput = SessionItem extends infer I ? (I extends SessionItem ? Omit<I, "seq"> : never) : never;

/**
 * The database was migrated by a newer AMO Studio than this one. Its message is for the person as it is: the shell
 * shows it in a dialog when the Host cannot start (host-link.ts).
 */
export class StoreTooNewError extends Error {
  constructor(readonly dbPath: string, readonly dbVersion: number, readonly knownVersion: number) {
    super(`这份数据（${dirname(dbPath)}）被更新版本的 AMO Studio 用过（数据库版本 ${dbVersion}，这个版本只认识到 ${knownVersion}）。请先把 Studio 更新到新版本再打开。`);
    this.name = "StoreTooNewError";
  }
}

/**
 * An item still under way: a pending approval or question, a reply streaming, a tool, command, turn or compaction
 * running, a message the model has not read. The WHERE of the partial index items_unfinished and of listUnfinishedItems
 * (SQLite uses the index only when the query has its condition as it is). Changing it builds the index again under a
 * new name — the old one would be kept up to date for nothing.
 */
export const UNFINISHED_ITEM = "(json_extract(body, '$.state') IN ('pending', 'running') OR json_extract(body, '$.streaming') = 1 OR json_extract(body, '$.status') = 'running' OR json_extract(body, '$.delivery') = 'waiting')";

/** An id as newId makes it; others (a remote copy's, a test's) are looked for one by one. */
const STUDIO_ID = /\b[a-z]+-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

/** The WAL file is cut back to this after a checkpoint (R4-18): one long transaction left it as big as it had been. */
const WAL_LIMIT = 64 * 1024 * 1024;

const attachmentsIn = (texts: readonly unknown[]): string[] => [...new Set(texts.flatMap((t) => (typeof t === "string" ? (t.match(ATTACHMENT_ID) ?? []) : [])))];

export function newId(prefix: string): Id {
  return `${prefix}-${randomUUID()}`;
}

/**
 * SQLite-backed store (node:sqlite, works in Node 24 and Electron 44's Node). Single writer: only the Host opens it.
 * All methods are synchronous; callers emit HostEvents through `appendEvent` alongside each change they publish, in one
 * transaction with it, and tell them `afterCommit`.
 */
export class Store extends DocumentStore {
  readonly db: DatabaseSync;
  /** What waits for the commit (afterCommit), in order. */
  private told: Array<() => void> = [];

  constructor(readonly path: string, private readonly now: () => Date = () => new Date()) {
    super();
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000; PRAGMA synchronous = FULL; PRAGMA journal_size_limit = ${WAL_LIMIT};`);
      // Upgrading the data still waits for the disk: it is rare, the person waits for it anyway, and what comes after a
      // migration (old backups deleted, the platform keeping an older version to go back to) takes it as done.
      this.migrate();
      // R3-11 (2026-12-04): the items still under way, indexed. Every start asks each session for them (the runtimes settle
      // what the last Host left open), and without it SQLite read and parsed every item there is, several times: 8.5 s
      // of a held event loop on 260 000 items (816 MB) before the Host could answer, longer from a cold disk — past the
      // shell's 20 s on a colleague's machine. Built once (1.3 s on that database), then a few rows. Not a migration: it
      // changes no table, so an older Studio still opens the data and keeps the index up to date without knowing it.
      this.db.exec(`CREATE INDEX IF NOT EXISTS items_unfinished ON items(session_id, seq) WHERE ${UNFINISHED_ITEM}`);
      // R4-18 (2026-12-08, the user knows and agreed): from here a commit does not wait for the disk (5.8 ms → 0.1 ms an
      // item). Power lost or a blue screen can take the last commits, never part of one nor the database; the Host ended
      // or crashed takes none. What must not be taken back (files deleted for good): `flush` first.
      this.db.exec("PRAGMA synchronous = NORMAL");
    } catch (err) {
      // Not left open: the file stays free for the newer Studio, and the Host can exit cleanly.
      this.db.close();
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }

  private timestamp(): string {
    return this.now().toISOString();
  }

  /** Runs `fn` in a transaction; nested calls join the outer one. */
  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec("BEGIN IMMEDIATE");
    // Still telling an earlier commit's (a listener writes): those stay.
    const before = this.told.length;
    let out: T;
    try {
      out = fn();
      this.db.exec("COMMIT");
    } catch (err) {
      this.told.length = before;
      // A commit that failed for the disk (full, an I/O error) may have rolled back by itself.
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
    if (!before) this.tell();
    return out;
  }

  /**
   * Runs `fn` once what is written now is committed: at once outside a transaction, after the outermost one's commit
   * inside it, never when that rolls back. Windows and features hear of a change this way (R4-18): not before it is
   * stored, and in the order it was.
   */
  afterCommit(fn: () => void): void {
    if (this.db.isTransaction || this.told.length) this.told.push(fn);
    else fn();
  }

  private tell(): void {
    const failed: unknown[] = [];
    for (let fn = this.told.shift(); fn; fn = this.told.shift()) {
      try {
        fn();
      } catch (err) {
        // The others still hear; the writer gets the first failure, as from a listener before.
        failed.push(err);
      }
    }
    if (failed.length) throw failed[0];
  }

  /** Everything committed so far is on the disk when this returns: before files it speaks of are deleted for good. */
  flush(): void {
    this.db.exec("PRAGMA wal_checkpoint(PASSIVE)");
  }

  private migrate(): void {
    this.db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    const row = this.db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as Row | undefined;
    const current = Number(row?.v ?? 0);
    // A newer Studio already migrated this data (2026-10-28: one data dir on the machine, opened by the Studio run from
    // source and by the one the AMO platform installed, which may be older). Its tables are not what this code knows:
    // refuse rather than read or write them.
    if (current > MIGRATIONS.length) throw new StoreTooNewError(this.path, current, MIGRATIONS.length);
    MIGRATIONS.forEach((migration, index) => {
      const version = index + 1;
      if (version <= current) return;
      const sql = typeof migration === "string" ? migration : migration.sql;
      const fkOff = typeof migration !== "string" && migration.foreignKeysOff;
      // The pragma has no effect inside a transaction, so it is switched around it.
      if (fkOff) this.db.exec("PRAGMA foreign_keys = OFF");
      try {
        this.transaction(() => {
          this.db.exec(sql);
          if (fkOff) {
            const broken = this.db.prepare("PRAGMA foreign_key_check").all();
            if (broken.length) throw new Error(`migration ${version} broke ${broken.length} foreign keys`);
          }
          this.db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(version, this.timestamp());
        });
      } finally {
        if (fkOff) this.db.exec("PRAGMA foreign_keys = ON");
      }
    });
  }

  schemaVersion(): number {
    const row = this.db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as Row;
    return Number(row.v ?? 0);
  }

  // Workspaces

  addWorkspace(input: { path: string; name: string; builtin?: "common" }): Workspace {
    const ws: Workspace = { id: newId("ws"), name: input.name, path: input.path, ...(input.builtin ? { builtin: input.builtin } : {}), createdAt: this.timestamp() };
    this.db.prepare("INSERT INTO workspaces (id, name, path, builtin, created_at) VALUES (?, ?, ?, ?, ?)").run(ws.id, ws.name, ws.path, ws.builtin ?? null, ws.createdAt);
    return ws;
  }

  /** Marks the common space (only one workspace is it at a time). */
  setCommonWorkspace(id: Id): Workspace {
    this.transaction(() => {
      this.db.prepare("UPDATE workspaces SET builtin = NULL WHERE builtin = 'common' AND id <> ?").run(id);
      this.db.prepare("UPDATE workspaces SET builtin = 'common' WHERE id = ?").run(id);
    });
    return this.getWorkspace(id)!;
  }

  setWorkspacePath(id: Id, path: string): Workspace {
    this.db.prepare("UPDATE workspaces SET path = ? WHERE id = ?").run(path, id);
    return this.getWorkspace(id)!;
  }

  getWorkspace(id: Id): Workspace | undefined {
    const r = this.db.prepare("SELECT * FROM workspaces WHERE id = ?").get(id) as Row | undefined;
    return r && toWorkspace(r);
  }

  findWorkspaceByPath(path: string): Workspace | undefined {
    const r = this.db.prepare("SELECT * FROM workspaces WHERE path = ?").get(path) as Row | undefined;
    return r && toWorkspace(r);
  }

  listWorkspaces(): Workspace[] {
    return (this.db.prepare("SELECT * FROM workspaces ORDER BY created_at, rowid").all() as Row[]).map(toWorkspace);
  }

  /** 编辑项目: its name in Studio (the folder keeps its own) and its note. */
  updateWorkspace(id: Id, patch: { name?: string; description?: string }): Workspace {
    if (patch.name !== undefined) this.db.prepare("UPDATE workspaces SET name = ? WHERE id = ?").run(patch.name, id);
    if (patch.description !== undefined) this.db.prepare("UPDATE workspaces SET description = ? WHERE id = ?").run(patch.description || null, id);
    return this.getWorkspace(id)!;
  }

  setWorkspaceArchived(id: Id, archivedAt: string | null): Workspace {
    this.db.prepare("UPDATE workspaces SET archived_at = ? WHERE id = ?").run(archivedAt, id);
    return this.getWorkspace(id)!;
  }

  /** Only workspaces without tasks or sessions can be removed. */
  removeWorkspace(id: Id): void {
    const used = this.db.prepare("SELECT 1 FROM tasks WHERE workspace_id = ? UNION SELECT 1 FROM sessions WHERE workspace_id = ? LIMIT 1").get(id, id);
    if (used) throw new Error(`workspace ${id} is still used by tasks or sessions`);
    // Git Review comments belong to the project and go with it.
    this.db.prepare("DELETE FROM review_comments WHERE workspace_id = ?").run(id);
    // So do its file marks (S12-D).
    this.db.prepare("DELETE FROM file_marks WHERE workspace_id = ?").run(id);
    this.db.prepare("DELETE FROM workspaces WHERE id = ?").run(id);
  }

  // Tasks

  /** `id` and `remote`: 远程 step 2, this computer's copy of a paired device's task, under that task's own id. */
  createTask(input: { title: string; workspaceId: Id; topicId?: Id | null; column?: TaskColumn; lead?: boolean; id?: Id; remote?: TaskRemote; firstMessage?: string }): Task {
    const at = this.timestamp();
    const firstMessage = input.firstMessage?.trim() || "";
    const task: Task = { id: input.id ?? newId("task"), title: input.title, workspaceId: input.workspaceId, topicId: input.topicId ?? null, column: input.column ?? "todo", ...(firstMessage ? { firstMessage } : {}), ...(input.lead ? { lead: true } : {}), ...(input.remote ? { remote: input.remote } : {}), createdAt: at, updatedAt: at, archivedAt: null };
    this.db
      .prepare("INSERT INTO tasks (id, title, workspace_id, topic_id, column_name, lead, remote, first_message, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)")
      .run(task.id, task.title, task.workspaceId, task.topicId, task.column, input.lead ? 1 : 0, input.remote ? JSON.stringify(input.remote) : null, firstMessage || null, at, at);
    return task;
  }

  /** Tasks from the old cross-workspace area that still have no workspace (resolved at Host start-up). */
  listTasksWithoutWorkspace(): Task[] {
    return (this.db.prepare("SELECT * FROM tasks WHERE workspace_id IS NULL ORDER BY created_at, rowid").all() as Row[]).map(toTask);
  }

  getTask(id: Id): Task | undefined {
    const r = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Row | undefined;
    return r && toTask(r);
  }

  listTasks(): Task[] {
    return (this.db.prepare("SELECT * FROM tasks ORDER BY created_at, rowid").all() as Row[]).map(toTask);
  }

  /** `description`, `firstMessage`: empty removes it. */
  updateTask(id: Id, patch: Partial<Pick<Task, "title" | "column" | "workspaceId" | "topicId" | "archivedAt" | "description" | "firstMessage" | "lead" | "remote">> & { leadSessionId?: Id | null }): Task {
    const task = this.getTask(id);
    if (!task) throw new Error(`task ${id} not found`);
    const { description: _old, firstMessage: _oldFirst, lead: _wasLead, remote: _wasRemote, leadSessionId: _wasLeadSession, ...rest } = task;
    const description = patch.description !== undefined ? patch.description.trim() : (task.description ?? "");
    const firstMessage = patch.firstMessage !== undefined ? patch.firstMessage.trim() : (task.firstMessage ?? "");
    const lead = patch.lead !== undefined ? patch.lead : !!task.lead;
    const remote = patch.remote !== undefined ? patch.remote : task.remote;
    // 任务主控 the person picked (2026-11-25); null / absent: the default (core/role.ts taskLeadOf).
    const leadSessionId = patch.leadSessionId !== undefined ? patch.leadSessionId : task.leadSessionId;
    const { description: _d, firstMessage: _f, lead: _l, remote: _m, leadSessionId: _ls, ...plain } = patch;
    const next: Task = { ...rest, ...plain, ...(description ? { description } : {}), ...(firstMessage ? { firstMessage } : {}), ...(lead ? { lead: true } : {}), ...(leadSessionId ? { leadSessionId } : {}), ...(remote ? { remote } : {}), updatedAt: this.timestamp() };
    this.db
      .prepare("UPDATE tasks SET title = ?, column_name = ?, workspace_id = ?, topic_id = ?, archived_at = ?, description = ?, first_message = ?, lead = ?, lead_session = ?, remote = ?, updated_at = ? WHERE id = ?")
      .run(next.title, next.column, next.workspaceId || null, next.topicId, next.archivedAt, description || null, firstMessage || null, lead ? 1 : 0, leadSessionId || null, remote ? JSON.stringify(remote) : null, next.updatedAt, id);
    return next;
  }

  // Topics

  createTopic(input: { title: string; workspaceIds?: Id[] }): Topic {
    const at = this.timestamp();
    const topic: Topic = { id: newId("tp"), title: input.title, workspaceIds: input.workspaceIds ?? [], createdAt: at, updatedAt: at, archivedAt: null };
    this.db
      .prepare("INSERT INTO topics (id, title, workspace_ids, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, NULL)")
      .run(topic.id, topic.title, JSON.stringify(topic.workspaceIds), at, at);
    return topic;
  }

  getTopic(id: Id): Topic | undefined {
    const r = this.db.prepare("SELECT * FROM topics WHERE id = ?").get(id) as Row | undefined;
    return r && toTopic(r);
  }

  listTopics(): Topic[] {
    return (this.db.prepare("SELECT * FROM topics ORDER BY created_at, rowid").all() as Row[]).map(toTopic);
  }

  updateTopic(id: Id, patch: Partial<Pick<Topic, "title" | "workspaceIds" | "archivedAt" | "description">>): Topic {
    const topic = this.getTopic(id);
    if (!topic) throw new Error(`topic ${id} not found`);
    const next: Topic = { ...topic, ...patch, updatedAt: this.timestamp() };
    if (!next.description) delete next.description;
    this.db
      .prepare("UPDATE topics SET title = ?, workspace_ids = ?, archived_at = ?, description = ?, updated_at = ? WHERE id = ?")
      .run(next.title, JSON.stringify(next.workspaceIds), next.archivedAt, next.description ?? null, next.updatedAt, id);
    return next;
  }

  // Sessions

  createSession(input: Omit<Session, "id" | "createdAt" | "updatedAt" | "archivedAt" | "options"> & { id?: Id; options?: SessionOptions }): Session {
    const at = this.timestamp();
    // Under a 小队's session (a fork, a sub-agent): that 小队's too. The runtimes copy the parent's task and topic, not this.
    const squadId = input.squadId ?? (input.parentId && !input.taskId && !input.topicId ? this.getSession(input.parentId)?.squadId : undefined);
    const s: Session = { ...input, ...(squadId ? { squadId } : {}), options: input.options ?? {}, id: input.id ?? newId("s"), createdAt: at, updatedAt: at, archivedAt: null, endedAt: null };
    this.db
      .prepare(
        `INSERT INTO sessions (id, task_id, topic_id, squad_id, parent_id, kind, runtime, profile_id, workspace_id, title, status, writer, runtime_ref, options, created_at, updated_at, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(s.id, s.taskId, s.topicId, s.squadId ?? null, s.parentId, s.kind, s.runtime, s.profileId, s.workspaceId, s.title, s.status, s.writer, s.runtimeRef, JSON.stringify(s.options), at, at);
    return s;
  }

  getSession(id: Id): Session | undefined {
    const r = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Row | undefined;
    return r && toSession(r);
  }

  findSessionByRuntimeRef(runtime: Session["runtime"], runtimeRef: string): Session | undefined {
    const r = this.db.prepare("SELECT * FROM sessions WHERE runtime = ? AND runtime_ref = ?").get(runtime, runtimeRef) as Row | undefined;
    return r && toSession(r);
  }

  /** All sessions, or one owner's (a task's, a topic's or a 小队's). */
  listSessions(filter: { taskId?: Id; topicId?: Id; squadId?: Id } = {}): Session[] {
    const rows = filter.taskId
      ? this.db.prepare("SELECT * FROM sessions WHERE task_id = ? ORDER BY created_at, rowid").all(filter.taskId)
      : filter.topicId
        ? this.db.prepare("SELECT * FROM sessions WHERE topic_id = ? ORDER BY created_at, rowid").all(filter.topicId)
        : filter.squadId
          ? this.db.prepare("SELECT * FROM sessions WHERE squad_id = ? ORDER BY created_at, rowid").all(filter.squadId)
          : this.db.prepare("SELECT * FROM sessions ORDER BY created_at, rowid").all();
    return (rows as Row[]).map(toSession);
  }

  /** The sessions sharing this session's owner; with none (R3-25), the others without one: its tree is among them. */
  private ownerSessions(s: Session): Session[] {
    if (s.taskId) return this.listSessions({ taskId: s.taskId });
    if (s.topicId) return this.listSessions({ topicId: s.topicId });
    if (s.squadId) return this.listSessions({ squadId: s.squadId });
    return (this.db.prepare("SELECT * FROM sessions WHERE task_id IS NULL AND topic_id IS NULL AND squad_id IS NULL ORDER BY created_at, rowid").all() as Row[]).map(toSession);
  }

  /**
   * Moves whole session trees to a topic. Only for resolving tasks from the old cross-workspace area at start-up;
   * otherwise a session's owner never changes.
   */
  moveSessionTreeToTopic(rootId: Id, topicId: Id): void {
    const root = this.getSession(rootId);
    if (!root) throw new Error(`session ${rootId} not found`);
    for (const id of collectSubtreeIds(this.ownerSessions(root), rootId)) {
      this.db.prepare("UPDATE sessions SET task_id = NULL, topic_id = ? WHERE id = ?").run(topicId, id);
    }
  }

  /** `wake: null` (or one with neither part) clears it. */
  updateSession(id: Id, patch: Partial<Pick<Session, "title" | "status" | "writer" | "runtimeRef" | "profileId" | "options" | "wake">>): Session {
    const s = this.getSession(id);
    if (!s) throw new Error(`session ${id} not found`);
    const at = this.timestamp();
    // A turn ended: the status became an ended one (Session.endedAt). Nothing else moves it.
    const ended = patch.status !== undefined && patch.status !== s.status && ENDED_STATUSES.includes(patch.status);
    const { wake: _old, ...rest } = { ...s, ...patch, updatedAt: at, ...(ended ? { endedAt: at } : {}) };
    const wake = patch.wake === undefined ? s.wake : patch.wake;
    const next: Session = { ...rest, ...(wake && (wake.loop || wake.limit) ? { wake } : {}) };
    this.db
      .prepare("UPDATE sessions SET title = ?, status = ?, writer = ?, runtime_ref = ?, profile_id = ?, options = ?, wake = ?, updated_at = ?, ended_at = ? WHERE id = ?")
      .run(next.title, next.status, next.writer, next.runtimeRef, next.profileId, JSON.stringify(next.options), next.wake ? JSON.stringify(next.wake) : null, next.updatedAt, next.endedAt ?? null, id);
    return next;
  }

  /** 委派: marks a main session as started by another (session_start). Only this column is written. */
  setSessionStartedBy(id: Id, by: Id): Session {
    this.db.prepare("UPDATE sessions SET started_by = ? WHERE id = ?").run(by, id);
    const s = this.getSession(id);
    if (!s) throw new Error(`session ${id} not found`);
    return s;
  }

  /** 分支 as a peer (2026-11-10): a fork made a main session beside its parent. Only these columns are written. */
  setSessionPlacement(id: Id, kind: Session["kind"], parentId: Id | null): Session {
    this.db.prepare("UPDATE sessions SET kind = ?, parent_id = ? WHERE id = ?").run(kind, parentId, id);
    const s = this.getSession(id);
    if (!s) throw new Error(`session ${id} not found`);
    return s;
  }

  /** 分支: where the session was forked from (its source session and turn). Only this column is written. */
  setSessionForkOf(id: Id, forkOf: { sessionId: Id; turn: number }): Session {
    this.db.prepare("UPDATE sessions SET fork_of = ? WHERE id = ?").run(JSON.stringify(forkOf), id);
    const s = this.getSession(id);
    if (!s) throw new Error(`session ${id} not found`);
    return s;
  }

  /**
   * 拖拽排序 (2026-11-17): the places of sessions side by side in the list. Only this column is written — not updatedAt,
   * which Focus and the times in the list follow. Returns the sessions whose rank changed.
   */
  setSessionRanks(ranks: ReadonlyArray<readonly [Id, number]>): Session[] {
    const put = this.db.prepare("UPDATE sessions SET rank = ? WHERE id = ?");
    return this.transaction(() => {
      const changed: Session[] = [];
      for (const [id, rank] of ranks) {
        const s = this.getSession(id);
        if (!s || s.rank === rank) continue;
        put.run(rank, id);
        changed.push({ ...s, rank });
      }
      return changed;
    });
  }

  /** 先问 (2026-11-25, Session.askFirst): only this column is written — not updatedAt, which Focus and the list follow. */
  setSessionAskFirst(id: Id, on: boolean): Session {
    this.db.prepare("UPDATE sessions SET ask_first = ? WHERE id = ?").run(on ? 1 : 0, id);
    const s = this.getSession(id);
    if (!s) throw new Error(`session ${id} not found`);
    return s;
  }

  /**
   * The tasks' old 「别的任务发来的先问我」 (tasks.relay_auto: 1 不用确认, 2 先问; 2026-11-25 it became the session's
   * 先问): the tasks that had 先问, and every task's value cleared to 0 — read once by the migration (matters.ts), which
   * finds nothing the next time.
   */
  takeOldRelayAuto(): Id[] {
    return this.transaction(() => {
      const ids = (this.db.prepare("SELECT id FROM tasks WHERE relay_auto = 2 ORDER BY id").all() as Row[]).map((r) => String(r.id));
      this.db.prepare("UPDATE tasks SET relay_auto = 0 WHERE relay_auto <> 0").run();
      return ids;
    });
  }

  /** session_start with report: the session this one's turns are reported to. Only this column is written. */
  setSessionReportTo(id: Id, to: Id): Session {
    this.db.prepare("UPDATE sessions SET report_to = ? WHERE id = ?").run(to, id);
    const s = this.getSession(id);
    if (!s) throw new Error(`session ${id} not found`);
    return s;
  }

  /**
   * 远程 step 2: this computer's copy of a session of a paired device, written as it came (new or replacing the copy);
   * its parent must be here already.
   */
  putRemoteSession(s: Session): Session {
    // kind, parent and forkOf follow A too (2026-11-12, 远程分支): A makes a 平级 branch as a fork and then puts it beside
    // its source, and says where it came from last — the copy kept the first of them, without 「第 N 轮分出」.
    this.db
      .prepare(
        `INSERT INTO sessions (id, task_id, topic_id, parent_id, kind, runtime, profile_id, workspace_id, title, status, writer, runtime_ref, options, wake, started_by, report_to, created_at, updated_at, archived_at, ended_at, fork_of, rank)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, status = excluded.status, writer = excluded.writer, runtime_ref = excluded.runtime_ref, profile_id = excluded.profile_id,
           options = excluded.options, wake = excluded.wake, started_by = excluded.started_by, report_to = excluded.report_to, updated_at = excluded.updated_at, archived_at = excluded.archived_at, ended_at = excluded.ended_at,
           kind = excluded.kind, parent_id = excluded.parent_id, fork_of = excluded.fork_of, rank = excluded.rank`,
      )
      // A's Host from before endedAt: an ended session's updatedAt stands in, as Focus read it before.
      .run(s.id, s.taskId, s.topicId, s.parentId, s.kind, s.runtime, s.profileId, s.workspaceId, s.title, s.status, s.writer, s.runtimeRef, JSON.stringify(s.options ?? {}), s.wake ? JSON.stringify(s.wake) : null, s.startedBy ?? null, s.reportTo ?? null, s.createdAt, s.updatedAt, s.archivedAt, s.endedAt !== undefined ? s.endedAt : ENDED_STATUSES.includes(s.status) ? s.updatedAt : null, s.forkOf ? JSON.stringify(s.forkOf) : null, typeof s.rank === "number" ? s.rank : null);
    return this.getSession(s.id)!;
  }

  /**
   * 远程 step 2: an item of a copied session as it came, under its own seq (new, or replacing the copy of it). `cut`:
   * another item was there. A lost its last commits (power lost, R4-18) and went on from before them: what this computer
   * has from there on is gone on A, and goes here too.
   */
  putRemoteItem(item: SessionItem): { item: SessionItem; added: boolean; cut: boolean } {
    const had = !!this.db.prepare("SELECT 1 FROM items WHERE id = ?").get(item.id);
    const { seq, ...body } = item;
    const cut = !had && !!this.db.prepare("SELECT 1 FROM items WHERE session_id = ? AND seq = ?").get(item.sessionId, seq);
    if (cut) this.db.prepare("DELETE FROM items WHERE session_id = ? AND seq >= ?").run(item.sessionId, seq);
    if (had) this.db.prepare("UPDATE items SET body = ? WHERE id = ?").run(JSON.stringify(body), item.id);
    else this.db.prepare("INSERT INTO items (session_id, seq, id, type, created_at, body) VALUES (?, ?, ?, ?, ?, ?)").run(item.sessionId, seq, item.id, item.type, item.createdAt, JSON.stringify(body));
    return { item: this.getItem(item.id)!, added: !had, cut };
  }

  /** The highest seq of a session's items (0 when it has none). */
  lastItemSeq(sessionId: Id): number {
    const row = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM items WHERE session_id = ?").get(sessionId) as Row;
    return Number(row.m);
  }

  /** Archives the session with all its forks and subagents. Returns the sessions that changed. */
  archiveSubtree(rootId: Id): Session[] {
    return this.transaction(() => {
      const root = this.getSession(rootId);
      if (!root) throw new Error(`session ${rootId} not found`);
      const ids = collectSubtreeIds(this.ownerSessions(root), rootId);
      const at = this.timestamp();
      const changed: Session[] = [];
      for (const id of ids) {
        const s = this.getSession(id)!;
        if (s.archivedAt) continue;
        this.db.prepare("UPDATE sessions SET archived_at = ?, writer = 'archived', updated_at = ? WHERE id = ?").run(at, at, id);
        changed.push({ ...s, archivedAt: at, writer: "archived", updatedAt: at });
      }
      return changed;
    });
  }

  /** Restores the session with all its forks and subagents to workbench writing. */
  unarchiveSubtree(rootId: Id): Session[] {
    return this.transaction(() => {
      const root = this.getSession(rootId);
      if (!root) throw new Error(`session ${rootId} not found`);
      const ids = collectSubtreeIds(this.ownerSessions(root), rootId);
      const at = this.timestamp();
      const changed: Session[] = [];
      for (const id of ids) {
        const s = this.getSession(id)!;
        if (!s.archivedAt) continue;
        this.db.prepare("UPDATE sessions SET archived_at = NULL, writer = 'workbench', updated_at = ? WHERE id = ?").run(at, id);
        changed.push({ ...s, archivedAt: null, writer: "workbench", updatedAt: at });
      }
      return changed;
    });
  }

  /**
   * Exactly these sessions archived, or restored, at one time (归档做完的子会话, R5-4): the shared `archivedAt` is what makes
   * them a batch in 已归档. updatedAt stays: putting old ones away, or back, is no activity of theirs or of their task.
   */
  setArchived(ids: readonly Id[], archived: boolean): Session[] {
    return this.transaction(() => {
      const at = archived ? this.timestamp() : null;
      return ids.flatMap((id) => {
        const s = this.getSession(id);
        if (!s || !!s.archivedAt === archived) return [];
        const writer = archived ? "archived" : "workbench";
        this.db.prepare("UPDATE sessions SET archived_at = ?, writer = ? WHERE id = ?").run(at, writer, id);
        return [{ ...s, archivedAt: at, writer } satisfies Session];
      });
    });
  }

  // Permanent deletion (数据管理, 2026-10-14)

  /**
   * The next `limit` items of a session after `seq`: how many, the last one's seq (null: no more) and the attachments they
   * mention. A piece at a time (R4-15, 2026-12-08): an archived project can be hundreds of MB, and reading or deleting it
   * in one go holds the Host.
   */
  itemBatch(sessionId: Id, seq: number, limit: number): { count: number; last: number | null; attachmentIds: string[] } {
    const rows = this.db.prepare("SELECT seq, CASE WHEN instr(body, 'att-') > 0 THEN body END AS body FROM items WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?").all(sessionId, seq, limit) as Row[];
    return { count: rows.length, last: rows.length ? Number(rows.at(-1)!.seq) : null, attachmentIds: attachmentsIn(rows.map((r) => r.body)) };
  }

  /** How big a session's conversation is, without reading it. */
  itemBytes(sessionId: Id): number {
    return Number((this.db.prepare("SELECT COALESCE(SUM(octet_length(body)), 0) AS n FROM items WHERE session_id = ?").get(sessionId) as Row).n);
  }

  /** Deletes a session's items up to `seq` (itemBatch's `last`). */
  deleteItemsThrough(sessionId: Id, seq: number): void {
    this.db.prepare("DELETE FROM items WHERE session_id = ? AND seq <= ?").run(sessionId, seq);
  }

  /** The attachments the next `limit` items of all sessions mention, after the row `after`; `last` null: no more. */
  attachmentsInItems(after: number, limit: number): { last: number | null; attachmentIds: string[] } {
    const rows = this.db.prepare("SELECT rowid AS n, CASE WHEN instr(body, 'att-') > 0 THEN body END AS body FROM items WHERE rowid > ? ORDER BY rowid LIMIT ?").all(after, limit) as Row[];
    return { last: rows.length ? Number(rows.at(-1)!.n) : null, attachmentIds: attachmentsIn(rows.map((r) => r.body)) };
  }

  /**
   * The attachments everything else mentions: every text column of every table (便签, canvases, documents, mail, a task's
   * first message…), so a table added later counts too. Not the event log, which only repeats them, nor the kv key `except`.
   */
  attachmentsElsewhere(except: string): string[] {
    const found: unknown[] = [];
    const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('items', 'events')").all() as Row[];
    for (const t of tables) {
      for (const c of this.db.prepare(`PRAGMA table_info("${str(t.name)}")`).all() as Row[]) {
        const rows = this.db.prepare(`SELECT "${str(c.name)}" AS v FROM "${str(t.name)}" WHERE instr("${str(c.name)}", 'att-') > 0${t.name === "kv" ? " AND key <> ?" : ""}`);
        found.push(...((t.name === "kv" ? rows.all(except) : rows.all()) as Row[]).map((r) => r.v));
      }
    }
    return attachmentsIn(found);
  }

  /**
   * Deletes sessions, tasks, topics and workspaces for good, with everything that belongs only to them: items,
   * annotations, decisions, task notes, checklists, mail to them, scheduler proposals about them, their topics'
   * canvases, their cards and dependencies on other canvases, and the events that carried them. Mail they sent to
   * others stays with the recipient; todos keep their text and lose the link. One transaction: all or nothing.
   */
  purge(ids: { sessionIds: readonly Id[]; taskIds: readonly Id[]; topicIds: readonly Id[]; workspaceIds: readonly Id[] }): void {
    const sessions = new Set(ids.sessionIds);
    const tasks = new Set(ids.taskIds);
    const topics = new Set(ids.topicIds);
    const each = (list: Iterable<Id>, sql: string) => {
      const stmt = this.db.prepare(sql);
      for (const id of list) stmt.run(id);
    };
    this.transaction(() => {
      each(sessions, "DELETE FROM items WHERE session_id = ?");
      each(sessions, "DELETE FROM annotations WHERE session_id = ?");
      each(sessions, "DELETE FROM permission_log WHERE session_id = ?");
      each(sessions, "DELETE FROM decisions WHERE session_id = ?");
      each(tasks, "DELETE FROM decisions WHERE task_id = ?");
      each(sessions, "DELETE FROM mail WHERE to_session = ?");
      each(tasks, "DELETE FROM mail WHERE to_task = ?");
      each(topics, "DELETE FROM mail WHERE to_topic = ?");
      each(tasks, "DELETE FROM matters WHERE scope_id = ?");
      each(topics, "DELETE FROM matters WHERE scope_id = ?");
      // A session without an owner keeps its 事项 under its own id (matters.ts scopeOf).
      each(sessions, "DELETE FROM matters WHERE scope_id = ?");
      each(tasks, "DELETE FROM task_notes WHERE task_id = ?");
      each(sessions, "DELETE FROM task_notes WHERE session_id = ? AND task_id IS NULL");
      each(tasks, "DELETE FROM checklist_items WHERE task_id = ?");
      for (const p of this.listProposals()) if ((p.taskId && tasks.has(p.taskId)) || (p.sessionId && sessions.has(p.sessionId))) this.db.prepare("DELETE FROM proposals WHERE id = ?").run(p.id);
      for (const t of this.listTodos()) if (t.taskId && tasks.has(t.taskId)) this.putTodo({ ...t, taskId: null });
      // Forks point at their parents: one statement per owner set is checked at its end, so order does not matter.
      if (sessions.size) this.db.prepare(`DELETE FROM sessions WHERE id IN (${[...sessions].map(() => "?").join(", ")})`).run(...sessions);
      each(tasks, "DELETE FROM tasks WHERE id = ?");
      each(topics, "DELETE FROM canvas_docs WHERE id = ?");
      each(topics, "DELETE FROM canvas_callouts WHERE topic_id = ?");
      each(topics, "DELETE FROM topic_docs WHERE topic_id = ?");
      // 书签 of a deleted topic stay, under 未归专题 (the body carries the topic too).
      for (const m of this.listFileMarks()) if (m.topicId && topics.has(m.topicId)) this.putFileMark({ ...m, topicId: null });
      for (const m of this.listChatMarks()) if (m.topicId && topics.has(m.topicId)) this.putChatMark({ ...m, topicId: null });
      // Cards and dependencies of the deleted tasks on the canvases that stay.
      for (const r of this.db.prepare("SELECT body FROM canvas_docs").all() as Row[]) {
        const doc = JSON.parse(str(r.body)) as CanvasDoc;
        if (!doc.nodes.some((n) => (n.kind === "task" || n.kind === "ref") && tasks.has(n.taskId))) continue;
        this.putCanvas({
          ...doc,
          version: doc.version + 1,
          nodes: doc.nodes.filter((n) => (n.kind !== "task" && n.kind !== "ref") || !tasks.has(n.taskId)),
          edges: doc.edges.filter((e) => !tasks.has(e.from) && !tasks.has(e.to)),
          updatedAt: this.timestamp(),
        });
      }
      each(topics, "DELETE FROM topics WHERE id = ?");
      for (const id of ids.workspaceIds) this.removeWorkspace(id);
      // Their kv keys (kv-keys.ts; 2026-11-04: until then they stayed for good), a session's MCP token's too.
      for (const id of sessions) {
        const token = this.getKv(MCP_SESSION_PREFIX + id)?.value;
        if (token) this.deleteKv(MCP_TOKEN_PREFIX + token);
      }
      const dropKv = (scope: "session" | "task" | "workspace", list: Iterable<Id>) => {
        const prefixes = kvPrefixes(scope);
        for (const id of list) for (const p of prefixes) this.deleteKv(p + id);
      };
      dropKv("session", sessions);
      dropKv("task", tasks);
      dropKv("workspace", ids.workspaceIds);
      // The event log is only for catching up after a reconnect; events about what is gone would bring it back.
      // One pass over it (R4-15): asking SQLite for each id took 5 s and more for a project with hundreds of sessions.
      const gone = new Set<Id>([...sessions, ...tasks, ...topics]);
      const odd = [...gone].filter((id) => id.match(STUDIO_ID)?.[0] !== id);
      const drop = this.db.prepare("DELETE FROM events WHERE seq = ?");
      for (const e of gone.size ? (this.db.prepare("SELECT seq, payload FROM events").all() as Row[]) : []) {
        const payload = str(e.payload);
        if (payload.match(STUDIO_ID)?.some((id) => gone.has(id)) || odd.some((id) => payload.includes(id))) drop.run(Number(e.seq));
      }
    });
  }

  // Items

  /** Appends an item with the next seq for its session. */
  appendItem(input: SessionItemInput): SessionItem {
    return this.transaction(() => {
      const row = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM items WHERE session_id = ?").get(input.sessionId) as Row;
      const item = { ...input, seq: Number(row.m) + 1 } as SessionItem;
      const { seq: _seq, ...body } = item;
      this.db
        .prepare("INSERT INTO items (session_id, seq, id, type, created_at, body) VALUES (?, ?, ?, ?, ?, ?)")
        .run(item.sessionId, item.seq, item.id, item.type, item.createdAt, JSON.stringify(body));
      return item;
    });
  }

  /**
   * Many items of one session at once: one transaction (R4-11, 2026-12-08: each commit waited for the disk then, and
   * thousands of appendItem in a row held the Host for minutes). Nobody is told: the caller publishes items.reloaded.
   */
  appendItems(sessionId: Id, inputs: readonly SessionItemInput[]): void {
    this.transaction(() => {
      let seq = Number((this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM items WHERE session_id = ?").get(sessionId) as Row).m);
      const insert = this.db.prepare("INSERT INTO items (session_id, seq, id, type, created_at, body) VALUES (?, ?, ?, ?, ?, ?)");
      for (const input of inputs) insert.run(sessionId, ++seq, input.id, input.type, input.createdAt, JSON.stringify({ ...input, sessionId }));
    });
  }

  getItem(id: Id): SessionItem | undefined {
    const r = this.db.prepare("SELECT * FROM items WHERE id = ?").get(id) as Row | undefined;
    return r && toItem(r);
  }

  /** Replaces an item's body in place; id, session, seq and type stay fixed. */
  replaceItem(item: SessionItem): SessionItem {
    const current = this.getItem(item.id);
    if (!current) throw new Error(`item ${item.id} not found`);
    if (current.sessionId !== item.sessionId || current.type !== item.type) throw new Error(`item ${item.id} cannot change session or type`);
    const next = { ...item, seq: current.seq } as SessionItem;
    const { seq: _seq, ...body } = next;
    this.db.prepare("UPDATE items SET body = ? WHERE id = ?").run(JSON.stringify(body), item.id);
    return next;
  }

  /** A session's items after `afterSeq`, oldest first; `limit`: only so many. */
  listItems(sessionId: Id, afterSeq = 0, limit = -1): SessionItem[] {
    return (this.db.prepare("SELECT * FROM items WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?").all(sessionId, afterSeq, limit) as Row[]).map(toItem);
  }

  /** A session's items before `beforeSeq` (and after `afterSeq`), oldest first; `count`: only the last so many of them. */
  listItemsBefore(sessionId: Id, beforeSeq: number, afterSeq = 0, count = -1): SessionItem[] {
    return (this.db.prepare("SELECT * FROM (SELECT * FROM items WHERE session_id = ? AND seq > ? AND seq < ? ORDER BY seq DESC LIMIT ?) ORDER BY seq").all(sessionId, afterSeq, beforeSeq, Math.floor(count)) as Row[]).map(toItem);
  }

  /** The last `count` items of a session, oldest first. */
  listLastItems(sessionId: Id, count: number): SessionItem[] {
    return (this.db.prepare("SELECT * FROM (SELECT * FROM items WHERE session_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq").all(sessionId, Math.floor(count)) as Row[]).map(toItem);
  }

  /**
   * A session's items of a type whose body fields (dotted paths, e.g. `raw.turnId`) have these values, picked out by
   * SQLite rather than reading and parsing the whole session (2026-10-20: several callers did that per event or poll);
   * oldest first, or the newest first with `newest`; `after`: only those after that seq.
   */
  findItems(sessionId: Id, type: SessionItem["type"], where: Record<string, string | number | boolean> = {}, opts: { newest?: boolean; limit?: number; after?: number } = {}): SessionItem[] {
    const keys = Object.keys(where);
    for (const k of keys) if (!/^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/.test(k)) throw new Error(`bad item field ${k}`);
    const sql = `SELECT * FROM items WHERE session_id = ? AND seq > ? AND type = ?${keys.map((k) => ` AND json_extract(body, '$.${k}') = ?`).join("")} ORDER BY seq${opts.newest ? " DESC" : ""}${opts.limit ? ` LIMIT ${Math.floor(opts.limit)}` : ""}`;
    const values = keys.map((k) => (typeof where[k] === "boolean" ? (where[k] ? 1 : 0) : where[k]!));
    return (this.db.prepare(sql).all(sessionId, opts.after ?? 0, type, ...values) as Row[]).map(toItem);
  }

  /** Items still under way: a pending approval or question, a reply streaming, a tool, command, turn or compaction running. */
  /** Every turn that recorded usage, with only what 设置 → 统计 needs (SQLite reads the JSON; nothing else is parsed). */
  listTurnUsage(): Array<{ sessionId: Id; startedAt: string; input: number; cached: number; output: number }> {
    return this.db
      .prepare(
        `SELECT session_id AS sessionId, COALESCE(json_extract(body, '$.startedAt'), created_at) AS startedAt,
                COALESCE(json_extract(body, '$.usage.input'), 0) AS input, COALESCE(json_extract(body, '$.usage.cachedInput'), 0) AS cached,
                COALESCE(json_extract(body, '$.usage.output'), 0) AS output
           FROM items WHERE type = 'turn' AND json_extract(body, '$.usage') IS NOT NULL`,
      )
      .all() as Array<{ sessionId: Id; startedAt: string; input: number; cached: number; output: number }>;
  }

  listUnfinishedItems(sessionId: Id): SessionItem[] {
    // The condition is the index's, word for word: only then does SQLite use items_unfinished (store.test.ts checks).
    return (this.db.prepare(`SELECT * FROM items WHERE session_id = ? AND ${UNFINISHED_ITEM} ORDER BY seq`).all(sessionId) as Row[]).map(toItem);
  }

  /** A session's questions and approvals that still wait for the person, oldest first; by the same index (R4-5: read twice over, the biggest session took 33 ms). */
  listPendingItems(sessionId: Id): SessionItem[] {
    return (this.db.prepare(`SELECT * FROM items WHERE session_id = ? AND ${UNFINISHED_ITEM} AND type IN ('question', 'approval') AND json_extract(body, '$.state') = 'pending' ORDER BY seq`).all(sessionId) as Row[]).map(toItem);
  }

  // Events

  appendEvent(event: HostEventInput): HostEvent {
    const result = this.db
      .prepare("INSERT INTO events (type, payload, created_at) VALUES (?, ?, ?)")
      .run(event.type, JSON.stringify(event), this.timestamp());
    return { ...event, seq: Number(result.lastInsertRowid) } as HostEvent;
  }

  listEvents(sinceSeq: number, limit = 1000): HostEvent[] {
    const rows = this.db.prepare("SELECT seq, payload FROM events WHERE seq > ? ORDER BY seq LIMIT ?").all(sinceSeq, limit) as Row[];
    return rows.map((r) => ({ ...(JSON.parse(str(r.payload)) as object), seq: Number(r.seq) }) as HostEvent);
  }

  lastEventSeq(): number {
    const row = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM events").get() as Row;
    return Number(row.m);
  }

  /**
   * Keeps the newest `keep` events (2026-10-20: the log was never trimmed, 38 MB after a week, and deleting a project
   * scanned all of it). It only serves a window catching up after it connects, from the snapshot it just read; seq
   * keeps counting up (AUTOINCREMENT).
   */
  pruneEvents(keep: number): number {
    return Number(this.db.prepare("DELETE FROM events WHERE seq <= (SELECT COALESCE(MAX(seq), 0) FROM events) - ?").run(keep).changes);
  }

  // Key/value settings

  getKv(key: string): { value: string; updatedAt: string } | undefined {
    const r = this.db.prepare("SELECT value, updated_at FROM kv WHERE key = ?").get(key) as Row | undefined;
    return r && { value: str(r.value), updatedAt: str(r.updated_at) };
  }

  setKv(key: string, value: string): { value: string; updatedAt: string } {
    const updatedAt = this.timestamp();
    this.db
      .prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(key, value, updatedAt);
    return { value, updatedAt };
  }

  deleteKv(key: string): void {
    this.db.prepare("DELETE FROM kv WHERE key = ?").run(key);
  }
}
