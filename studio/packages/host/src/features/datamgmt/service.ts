import { existsSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { collectSubtreeIds, isCommon, type ArchivedEntry, type DataKind, type Id, type PurgeSummary, type Session } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";
import { Feature } from "../../core/feature.js";
import { sameOwner } from "../../core/owner.js";
import { PURGING_KEY, PURGING_NOTE, purging, type CliRecord, type PurgeWork } from "../../core/purging.js";
import { readRetention } from "../../core/retention.js";
import { readSquads } from "../../core/squads.js";
import { RecordInUse } from "../../runtime/runtime.js";

const KINDS: readonly DataKind[] = ["workspace", "topic", "task", "session"];

/** What one deletion takes: the ids by kind, plus its title. */
type PurgeSet = PurgeWork["sets"][number];

/** The CLIs whose records go with the session when the person says so; Claude Code cleans up by itself. */
const FORGETS = new Set<Session["runtime"]>(["codex", "agy", "dsh"]);

/** Items read or deleted before the event loop is let go: a few ms. */
const BATCH = 500;
const ATTACHMENT_ID_LENGTH = "att-".length + 36;
const breathe = () => new Promise<void>((r) => setImmediate(r));

/**
 * 设置 → 数据管理 (2026-10-14): lists what is archived and deletes it for good. Only archived things can go, with
 * everything that belongs only to them (Store.purge); nothing live may hang on them (a restored fork of a deleted
 * session, a restored task of a deleted project). Files in projects are never touched, the CLIs' own records only with
 * RetentionSettings.records (forgetRecords).
 *
 * R4-15 (2026-12-08): each picture read the whole database once, 2 s each on the user's 879 MB, and the Host answered
 * nobody meanwhile. Now the items go a batch at a time, then the rest in one transaction, then one pass looks for all the
 * pictures. What is still to do is in kv (core/purging.ts): a Host that ends half way goes on at its next start. Only
 * pictures of what was deleted are ever removed, and only when nothing mentions them.
 */
export class DataFeature extends Feature<"attachments" | "projects"> {
  archived(): ArchivedEntry[] {
    const going = purging(this.store);
    const workspaces = this.store.listWorkspaces();
    const topics = this.store.listTopics();
    const tasks = this.store.listTasks();
    const sessions = this.store.listSessions();
    const wsName = (id: Id) => {
      const w = workspaces.find((x) => x.id === id);
      return w && !isCommon(w) ? `项目 ${w.name}` : "";
    };
    const topicName = (id: Id | null) => (id ? `专题 ${topics.find((x) => x.id === id)?.title ?? ""}` : "");
    const out: ArchivedEntry[] = [];
    for (const w of workspaces) if (w.archivedAt && !isCommon(w)) out.push({ kind: "workspace", id: w.id, title: w.name, context: w.path, archivedAt: w.archivedAt });
    for (const t of topics) if (t.archivedAt) out.push({ kind: "topic", id: t.id, title: t.title, context: "", archivedAt: t.archivedAt });
    for (const t of tasks) {
      if (!t.archivedAt) continue;
      // Shown under its project or topic while that one is archived too: deleting that takes it.
      if (workspaces.find((w) => w.id === t.workspaceId)?.archivedAt || (t.topicId && topics.find((x) => x.id === t.topicId)?.archivedAt)) continue;
      out.push({ kind: "task", id: t.id, title: t.title, context: [wsName(t.workspaceId), topicName(t.topicId)].filter(Boolean).join(" · "), archivedAt: t.archivedAt });
    }
    const squads = readSquads(this.store);
    for (const s of sessions) {
      if (!s.archivedAt) continue;
      const parent = s.parentId ? sessions.find((x) => x.id === s.parentId) : null;
      if (parent?.archivedAt) continue;
      const task = s.taskId ? tasks.find((x) => x.id === s.taskId) : null;
      const topic = s.topicId ? topics.find((x) => x.id === s.topicId) : null;
      if (task?.archivedAt || topic?.archivedAt || workspaces.find((w) => w.id === s.workspaceId)?.archivedAt) continue;
      out.push({ kind: "session", id: s.id, title: s.title || "会话", context: task ? `任务 ${task.title}` : topic ? `专题 ${topic.title}` : s.squadId ? `小队 ${squads.find((q) => q.id === s.squadId)?.name ?? ""}`.trim() : "", archivedAt: s.archivedAt });
    }
    return out.filter((e) => !going.has(e.id)).sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
  }

  async preview(kind: unknown, id: unknown): Promise<PurgeSummary> {
    const { k, set } = this.resolve(kind, id);
    let items = 0;
    const attachments = new Set<string>();
    for (const s of set.sessionIds) {
      for (let seq: number | null = 0; seq !== null; ) {
        const batch = this.store.itemBatch(s, seq, BATCH);
        items += batch.count;
        for (const att of batch.attachmentIds) attachments.add(att);
        seq = batch.last;
        await breathe();
      }
    }
    return this.summary(k, String(id), set, items, attachments.size, this.recordsOf(set).length);
  }

  /** Answers once it is gone; its pictures follow (settled). */
  async purge(kind: unknown, id: unknown): Promise<PurgeSummary> {
    const { k, set } = this.resolve(kind, id);
    this.update((w) => w.sets.push(set));
    const { items, attachments, records } = await this.inTurn(() => this.take(set));
    void this.inTurn(() => this.sweep());
    if (records) this.forgetRecords();
    return this.summary(k, String(id), set, items, attachments, records);
  }

  /** At the Host's start: what the last one was still deleting. */
  resume(): void {
    const { sets, attachmentIds } = this.work();
    for (const set of sets) void this.inTurn(() => this.take(set)).catch((err: unknown) => this.log(`data: could not finish deleting ${set.title}: ${String(err)}`));
    if (sets.length || attachmentIds.length) void this.inTurn(() => this.sweep());
  }

  /** Once nothing is being deleted any more (tests). */
  async settled(): Promise<void> {
    await this.last;
    await this.forgetting;
  }

  private last: Promise<unknown> = Promise.resolve();
  /** One deletion at a time. */
  private inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.last.then(fn);
    this.last = run.catch(() => undefined);
    return run;
  }

  private work(): PurgeWork {
    return JSON.parse(this.store.getKv(PURGING_KEY)?.value ?? '{"sets":[],"attachmentIds":[]}') as PurgeWork;
  }

  private update(change: (w: PurgeWork) => void): void {
    const w = this.work();
    change(w);
    if (!w.records?.length) delete w.records;
    if (w.sets.length || w.attachmentIds.length || w.records) this.store.setKv(PURGING_KEY, JSON.stringify(w));
    else this.store.deleteKv(PURGING_KEY);
  }

  private async take(set: PurgeSet): Promise<{ items: number; attachments: number; records: number }> {
    let items = 0;
    const attachments = new Set<string>();
    for (const s of set.sessionIds) {
      for (let more = true; more; ) {
        this.store.transaction(() => {
          const batch = this.store.itemBatch(s, 0, BATCH);
          more = batch.last !== null;
          if (batch.last === null) return;
          this.store.deleteItemsThrough(s, batch.last);
          items += batch.count;
          for (const att of batch.attachmentIds) attachments.add(att);
          if (batch.attachmentIds.length) this.update((w) => (w.attachmentIds = [...new Set([...w.attachmentIds, ...batch.attachmentIds])]));
        });
        await breathe();
      }
    }
    const records = this.recordsOf(set);
    this.store.transaction(() => {
      this.store.purge(set);
      this.update((w) => {
        w.sets = w.sets.filter((x) => JSON.stringify(x) !== JSON.stringify(set));
        w.records = [...(w.records ?? []), ...records];
      });
    });
    for (const ws of set.workspaceIds) this.f.projects.dropHints(ws);
    this.publish({ type: "data.purged", workspaceIds: set.workspaceIds, topicIds: set.topicIds, taskIds: set.taskIds, sessionIds: set.sessionIds });
    return { items, attachments: attachments.size, records: records.length };
  }

  /** The CLIs' records that go with these sessions, the newest first: Codex keeps a thread another was forked from. */
  private recordsOf(set: PurgeSet): CliRecord[] {
    if (!readRetention(this.store).records) return [];
    return set.sessionIds
      .flatMap((id) => this.store.getSession(id) ?? [])
      .filter((s) => FORGETS.has(s.runtime) && s.runtimeRef)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((s) => ({ runtime: s.runtime, ref: s.runtimeRef!, profileId: s.profileId }));
  }

  private forgetting: Promise<void> = Promise.resolve();
  /** Has the CLIs delete the records still to go; what cannot go now waits for the next deletion or 保留时间's next look. */
  forgetRecords(): Promise<void> {
    this.forgetting = this.forgetting.then(() => this.forget()).catch((err: unknown) => this.log(`data: records of deleted sessions: ${String(err)}`));
    return this.forgetting;
  }

  private async forget(): Promise<void> {
    const down = new Map<string, string>();
    let gone = 0;
    let kept = 0;
    for (const r of this.work().records ?? []) {
      // Another session of Studio has it still (none should): not ours to delete.
      const ours = !this.store.findSessionByRuntimeRef(r.runtime, r.ref);
      let done = true;
      if (ours && !down.has(r.runtime)) {
        try {
          await this.runtime.forget?.(r);
          gone++;
        } catch (err) {
          done = false;
          if (!(err instanceof RecordInUse)) down.set(r.runtime, String(err));
        }
      } else if (ours) done = false;
      if (!done) kept++;
      // One that failed goes last, so that it does not hold the others back next time.
      this.update((w) => (w.records = [...(w.records ?? []).filter((x) => x.runtime !== r.runtime || x.ref !== r.ref), ...(done ? [] : [r])]));
    }
    if (gone || down.size) this.log(`data: deleted ${gone} records at Codex, agy or DSH; ${kept} wait${down.size ? ` (${[...down].map(([k, v]) => `${k}: ${v}`).join("; ")})` : ""}`);
  }

  /** Removes the deleted conversations' pictures and files that nothing mentions any more. */
  private async sweep(): Promise<void> {
    try {
      const due = this.work().attachmentIds;
      const unused = new Set(due);
      for (let row: number | null = 0; row !== null && unused.size; ) {
        const batch = this.store.attachmentsInItems(row, BATCH);
        for (const att of batch.attachmentIds) unused.delete(att);
        row = batch.last;
        await breathe();
      }
      if (unused.size) for (const att of this.store.attachmentsElsewhere(PURGING_KEY)) unused.delete(att);
      // Power lost after this must not bring the conversation back without its pictures (R4-18).
      if (unused.size) this.store.flush();
      const dir = this.f.attachments.dir();
      // `<id>.json`, `<id>.png`, and `<id>-<name>` (a file from a paired device; until R4-15 only its .json went).
      for (const name of unused.size && existsSync(dir) ? readdirSync(dir) : []) if (unused.has(name.slice(0, ATTACHMENT_ID_LENGTH))) await rm(join(dir, name), { force: true });
      this.update((w) => (w.attachmentIds = w.attachmentIds.filter((att) => !due.includes(att))));
    } catch (err) {
      this.log(`data: attachments of what was deleted stay until the next start: ${String(err)}`);
    }
  }

  private summary(kind: DataKind, id: Id, set: PurgeSet, items: number, attachments: number, records: number): PurgeSummary {
    return { kind, id, title: set.title, workspaces: set.workspaceIds.length, topics: set.topicIds.length, tasks: set.taskIds.length, sessions: set.sessionIds.length, items, attachments, records };
  }

  /** The ids a deletion takes, after checking it is archived and nothing live depends on it. */
  private resolve(kind: unknown, id: unknown): { k: DataKind; set: PurgeSet } {
    if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) throw new HostError("bad_request", "kind must be workspace, topic, task or session");
    if (typeof id !== "string" || !id) throw new HostError("bad_request", "id is required");
    const k = kind as DataKind;
    if (purging(this.store).has(id)) throw new HostError("conflict", PURGING_NOTE);
    const sessions = this.store.listSessions();
    const tasks = this.store.listTasks();
    let set: PurgeSet;
    if (k === "session") {
      const s = this.requireSession(id);
      if (!s.archivedAt) throw new HostError("conflict", "只能彻底删除已归档的会话");
      const owner = sessions.filter((x) => sameOwner(x, s));
      set = { title: s.title || "会话", workspaceIds: [], topicIds: [], taskIds: [], sessionIds: collectSubtreeIds(owner, s.id) };
    } else if (k === "task") {
      const t = this.requireTask(id);
      if (!t.archivedAt) throw new HostError("conflict", "只能彻底删除已归档的任务");
      set = { title: t.title, workspaceIds: [], topicIds: [], taskIds: [t.id], sessionIds: sessions.filter((x) => x.taskId === t.id).map((x) => x.id) };
    } else if (k === "topic") {
      const tp = this.requireTopic(id);
      if (!tp.archivedAt) throw new HostError("conflict", "只能彻底删除已归档的专题");
      const taskIds = tasks.filter((t) => t.topicId === tp.id).map((t) => t.id);
      set = { title: tp.title, workspaceIds: [], topicIds: [tp.id], taskIds, sessionIds: sessions.filter((x) => x.topicId === tp.id || (x.taskId && taskIds.includes(x.taskId))).map((x) => x.id) };
    } else {
      const ws = this.requireWorkspace(id);
      if (isCommon(ws)) throw new HostError("conflict", "公共目录不能删除");
      if (!ws.archivedAt) throw new HostError("conflict", "只能彻底删除已归档的项目");
      const taskIds = tasks.filter((t) => t.workspaceId === ws.id).map((t) => t.id);
      set = { title: ws.name, workspaceIds: [ws.id], topicIds: [], taskIds, sessionIds: sessions.filter((x) => x.workspaceId === ws.id || (x.taskId && taskIds.includes(x.taskId))).map((x) => x.id) };
    }
    this.checkNothingLive(set, sessions, tasks);
    return { k, set };
  }

  private checkNothingLive(set: PurgeSet, sessions: readonly Session[], tasks: readonly { id: Id; title: string; archivedAt: string | null }[]): void {
    const ids = new Set(set.sessionIds);
    const live = sessions.find((s) => ids.has(s.id) && !s.archivedAt);
    if (live) throw new HostError("conflict", `会话「${live.title || "会话"}」还没归档，先归档它`);
    const liveTask = tasks.find((t) => set.taskIds.includes(t.id) && !t.archivedAt);
    if (liveTask) throw new HostError("conflict", `任务「${liveTask.title}」还没归档，先归档它`);
    const child = sessions.find((s) => !ids.has(s.id) && s.parentId && ids.has(s.parentId));
    if (child) throw new HostError("conflict", `会话「${child.title || "会话"}」是从要删除的会话分出来的，先删除或移走它`);
  }
}
