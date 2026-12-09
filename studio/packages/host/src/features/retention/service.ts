import { collectSubtreeIds, RETENTION_DAYS_MAX, type Id, type RetentionEntry, type RetentionPreview, type RetentionSettings, type RetentionState, type Session, type Task } from "@amo-studio/protocol";
import { Feature } from "../../core/feature.js";
import { sameOwner } from "../../core/owner.js";
import { AUTO_ARCHIVED_KEY, readAutoArchived, readRetention, RETENTION_KEY } from "../../core/retention.js";
import { HostError, PINNED_TASKS_KEY, SCHEDULER_TASK_KEY } from "../../core/shared.js";
import { readMembers, readSquads } from "../../core/squads.js";
import { UnderArchive } from "./under.js";
import { readClaudeCleanup, writeClaudeCleanup } from "../../runtime/claude/cleanup-setting.js";

// 保留时间 (R4-19, 2026-12-08, plans/done/retention.md). The user: 「将 Studio 设置成比如说 60 天，然后 Claude 也会同步设置成
// 60 天。我们也要加自动删除的功能」, 「删归档满N天…也要有按时间自动归档的设置」. Off until turned on. What cannot be told is
// kept: a time that does not read, a window that never said which sessions have a draft.

const DRAFTS_KEY = "retention.drafts";
const DAY = 86_400_000;
/** After the Host's start, so that it does not compete with the windows opening and sessions going on. */
const FIRST_CHECK_MS = 10 * 60_000;
const breathe = () => new Promise<void>((r) => setImmediate(r));

/** Still waiting for something, or at work: neither archived nor deleted. */
const BUSY = new Set<Session["status"]>(["running", "awaiting-approval", "awaiting-answer", "awaiting-review"]);

/** What still uses a session that is not at work itself; "member": only that it is in a live 小队. */
export type SessionUse = "unsent" | "waiting" | "duty" | "lead" | "cowork" | "member";

export class RetentionFeature extends Feature<"config" | "data" | "desk" | "duty" | "sessions" | "tasks" | "teamRelay"> {
  private first: ReturnType<typeof setTimeout> | null = null;
  private daily: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private last: Promise<unknown> = Promise.resolve();
  /** Tests: another day. */
  now: () => number = Date.now;
  /** 归档做完的子会话 (R5-4): by hand, not by these settings; here for `inUse`. */
  readonly under = new UnderArchive(this.host, { inUse: (all) => this.inUse(all).sessions, now: () => this.now() });

  // ---- settings

  settings(): RetentionSettings {
    return readRetention(this.store);
  }

  state(): RetentionState {
    const dir = this.options.localClaudeHome;
    return { settings: this.settings(), claude: dir ? readClaudeCleanup(dir) : { file: "", days: null } };
  }

  async preview(input: unknown): Promise<RetentionPreview> {
    const s = checked(input);
    const { archive, remove } = this.due(s);
    let bytes = 0;
    let sessions = 0;
    for (const e of remove) {
      for (const id of e.sessionIds) {
        bytes += this.store.itemBytes(id);
        sessions++;
        await breathe();
      }
    }
    return { archive, remove: remove.map(({ sessionIds: _ids, ...e }) => e), sessions, bytes };
  }

  /** Claude's file first: when it cannot be written nothing is saved, and the person reads why. */
  save(input: unknown, confirmed: unknown): RetentionState {
    const s = checked(input);
    const was = this.settings();
    const { archive, remove } = this.due(s);
    const shown = new Set(Array.isArray(confirmed) ? (confirmed as unknown[]) : []);
    const asks = [...(s.archive && (!was.archive || s.archiveDays < was.archiveDays) ? archive : []), ...(s.remove && (!was.remove || s.keepDays < was.keepDays) ? remove : [])];
    if (asks.some((e) => !shown.has(e.id))) throw new HostError("conflict", "要归档或删除的名单变了，请再点一次「保存」看一遍");
    if (s.claude) this.writeClaude(s.keepDays);
    this.store.setKv(RETENTION_KEY, JSON.stringify(s));
    void this.check();
    return this.state();
  }

  private writeClaude(days: number): void {
    const dir = this.options.localClaudeHome;
    if (!dir) throw new HostError("internal", "没保存：不知道 Claude Code 的设置文件在哪");
    const now = readClaudeCleanup(dir);
    if (now.problem) throw new HostError("conflict", `没保存：${now.file} ${now.problem}，没有改它。改好这个文件再保存，或者先关掉「Claude Code 也保留这么久」。`);
    try {
      // Third-party channels run on Studio's own Claude dir; added accounts copy the default dir's file at each start.
      if (this.options.claudeHome) writeClaudeCleanup(this.options.claudeHome, days);
      writeClaudeCleanup(dir, days);
    } catch (err) {
      throw new HostError("internal", `没保存：写不了 Claude Code 的设置（${err instanceof Error ? err.message : String(err)}）`);
    }
  }

  /** What the windows have unsent; kept for when the Host runs without one. */
  drafts(sessionIds: unknown): void {
    if (!Array.isArray(sessionIds) || sessionIds.some((id) => typeof id !== "string")) throw new HostError("bad_request", "sessionIds must be a list of ids");
    const value = JSON.stringify(sessionIds);
    if (this.store.getKv(DRAFTS_KEY)?.value !== value) this.store.setKv(DRAFTS_KEY, value);
  }

  // ---- what is due

  private due(s: RetentionSettings): { archive: RetentionEntry[]; remove: Array<RetentionEntry & { sessionIds: Id[] }> } {
    const sessions = this.store.listSessions();
    const tasks = this.store.listTasks();
    const byTask = new Map<Id, Session[]>();
    for (const x of sessions) if (x.taskId) byTask.set(x.taskId, [...(byTask.get(x.taskId) ?? []), x]);
    const inUse = this.inUse(sessions);
    const older = (at: string | null | undefined, days: number) => !!at && Date.parse(at) <= this.now() - days * DAY;
    const free = (task: Task | undefined, own: readonly Session[]) => !(task && (task.remote || task.firstMessage || inUse.tasks.has(task.id))) && own.every((x) => x.runtime !== "remote" && !BUSY.has(x.status) && !x.wake && !inUse.sessions.has(x.id));

    const archive = !s.archive
      ? []
      : tasks.flatMap((t) => {
          const own = byTask.get(t.id) ?? [];
          if (t.archivedAt || !older(t.updatedAt, s.archiveDays) || !own.every((x) => older(x.updatedAt, s.archiveDays)) || !free(t, own)) return [];
          const at = own.reduce((a, x) => (x.updatedAt > a ? x.updatedAt : a), t.updatedAt);
          return [{ kind: "task" as const, id: t.id, title: t.title || "未命名任务", context: this.store.getWorkspace(t.workspaceId)?.name ?? "", at }];
        });

    const marked = new Set(s.remove ? this.store.listChatMarks().map((m) => m.sessionId) : []);
    const remove = !s.remove
      ? []
      : this.f.data.archived().flatMap((e) => {
          if ((e.kind !== "task" && e.kind !== "session") || !older(e.archivedAt, s.keepDays)) return [];
          // What its deletion takes (DataFeature.resolve, which checks again): a task's sessions, a session with all under it.
          const root = e.kind === "session" ? sessions.find((x) => x.id === e.id) : undefined;
          const owner = root ? sessions.filter((x) => sameOwner(x, root)) : [];
          const under = new Set(root ? collectSubtreeIds(owner, root.id) : []);
          const own = root ? owner.filter((x) => under.has(x.id)) : (byTask.get(e.id) ?? []);
          const ids = new Set(own.map((x) => x.id));
          if (sessions.some((x) => x.parentId && ids.has(x.parentId) && !ids.has(x.id))) return [];
          const task = e.kind === "task" ? tasks.find((t) => t.id === e.id) : undefined;
          if (!own.every((x) => older(x.archivedAt, s.keepDays) && !marked.has(x.id)) || !free(task, own)) return [];
          return [{ kind: e.kind, id: e.id, title: e.title, context: e.context, at: e.archivedAt, sessionIds: own.map((x) => x.id) }];
        });
    return { archive, remove };
  }

  /** The tasks and sessions something still uses: pinned, 工作台, 值守, a live 小队, a 协作, a question or message or draft waiting. */
  private inUse(all: readonly Session[]): { tasks: Set<Id>; sessions: Map<Id, SessionUse> } {
    const tasks = new Set<Id>(this.read<Id[]>(PINNED_TASKS_KEY, []));
    const sessions = new Map<Id, SessionUse>();
    const use = (id: Id, why: SessionUse) => void ((sessions.get(id) ?? "member") === "member" && sessions.set(id, why));
    for (const id of [...this.read<Id[]>(DRAFTS_KEY, []), ...this.f.sessions.inbox.waiting()]) use(id, "unsent");
    for (const id of [this.store.getKv(SCHEDULER_TASK_KEY)?.value, this.f.desk.taskId()]) if (id) tasks.add(id);
    for (const i of this.f.duty.items()) {
      if (i.setBy) use(i.setBy, "duty");
      if (i.action.kind === "session" && i.action.taskId) tasks.add(i.action.taskId);
    }
    const live = new Set<Id>();
    for (const q of readSquads(this.store)) {
      if (q.endedAt) continue;
      live.add(q.id);
      use(q.leadSessionId, "lead");
    }
    const members = readMembers(this.store);
    for (const x of all) if ((x.squadId && live.has(x.squadId)) || live.has(members[x.id]?.squad ?? "")) use(x.id, "member");
    for (const j of this.f.teamRelay.cowork.joined()) use(j.sessionId, "cowork");
    for (const d of this.store.listDecisions({ state: "open" })) {
      use(d.sessionId, "waiting");
      if (d.taskId) tasks.add(d.taskId);
    }
    for (const m of this.store.listMail({ states: ["unread"] })) {
      if (!m.ask || m.withdrawnAt) continue;
      if (m.to.kind === "task") tasks.add(m.to.taskId);
      else if (m.to.kind === "session") use(m.to.sessionId, "waiting");
    }
    return { tasks, sessions };
  }

  // ---- doing it

  start(): void {
    this.first = setTimeout(() => void this.check(), FIRST_CHECK_MS);
    this.first.unref?.();
    this.daily = setInterval(() => void this.check(), DAY);
    this.daily.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.first) clearTimeout(this.first);
    if (this.daily) clearInterval(this.daily);
  }

  /** Archives and deletes what is due, one at a time; a second call waits for the first. */
  check(): Promise<void> {
    const run = this.last.then(() => this.run()).catch((err: unknown) => this.log(`retention: stopped: ${String(err)}`));
    this.last = run;
    return run;
  }

  private async run(): Promise<void> {
    if (!this.stopped) this.f.data.forgetRecords();
    const start = this.settings();
    if (this.stopped || (!start.archive && !start.remove) || !this.store.getKv(DRAFTS_KEY)) return;
    const failed = new Set<Id>();
    const archived: Id[] = [];
    let deleted = { tasks: 0, sessions: 0, items: 0 };
    // Looked at again before each one: the person may have opened it, or turned this off, since the last.
    const next = (what: "archive" | "remove") => (this.stopped ? undefined : this.due(this.settings())[what].find((e) => !failed.has(e.id)));
    for (let e = next("archive"); e; e = next("archive")) {
      try {
        await this.f.tasks.archiveTask(e.id);
        archived.push(e.id);
      } catch (err) {
        this.log(`retention: task ${e.id} not archived: ${String(err)}`);
      }
      failed.add(e.id);
      await breathe();
    }
    if (archived.length) {
      this.store.setKv(AUTO_ARCHIVED_KEY, JSON.stringify({ at: new Date(this.now()).toISOString(), taskIds: [...(readAutoArchived(this.store)?.taskIds ?? []), ...archived] }));
      this.told();
    }
    for (let e = next("remove"); e; e = next("remove")) {
      try {
        const done = await this.f.data.purge(e.kind, e.id);
        deleted = { tasks: deleted.tasks + done.tasks, sessions: deleted.sessions + done.sessions, items: deleted.items + done.items };
      } catch (err) {
        this.log(`retention: ${e.kind} ${e.id} not deleted: ${String(err)}`);
      }
      failed.add(e.id);
      await breathe();
    }
    if (archived.length || deleted.tasks || deleted.sessions) this.log(`retention: archived ${archived.length} tasks; deleted ${deleted.tasks} tasks, ${deleted.sessions} sessions, ${deleted.items} items`);
  }

  async notice(undo: unknown): Promise<void> {
    const taskIds = readAutoArchived(this.store)?.taskIds ?? [];
    if (undo === true) for (const id of taskIds) await this.f.tasks.unarchiveTask(id);
    this.store.deleteKv(AUTO_ARCHIVED_KEY);
    this.told();
  }

  private told(): void {
    this.publish({ type: "settings.updated", settings: this.f.config.settings() });
  }

  private read<T>(key: string, fallback: T): T {
    const raw = this.store.getKv(key)?.value;
    return raw ? (JSON.parse(raw) as T) : fallback;
  }
}

function checked(input: unknown): RetentionSettings {
  const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const days = (v: unknown) => {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > RETENTION_DAYS_MAX) throw new HostError("bad_request", `天数要是 1 到 ${RETENTION_DAYS_MAX} 的整数`);
    return v;
  };
  return { archive: o.archive === true, archiveDays: days(o.archiveDays), keepDays: days(o.keepDays), claude: o.claude === true, remove: o.remove === true, records: o.records === true };
}
