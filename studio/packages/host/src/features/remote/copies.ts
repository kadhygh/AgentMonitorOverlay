import { REMOTE_FORK_SINCE, REMOTE_KINDS, REMOTE_MCP_SINCE, REMOTE_ORDER_SINCE, REMOTE_PICK_MODEL_SINCE, REMOTE_SESSION_TITLE_SINCE, REMOTE_SEND_NOW_SINCE, parseRemoteProfileId, remoteProfileId, type ApprovalDecision, type Attachment, type ForkRequest, type ForkTurn, type Id, type McpApply, type McpChoices, type McpSessionState, type ModelProfile, type NewSessionInput, type ProfileChoices, type RemoteChoices, type RemoteModelPick, type PromptTemplate, type QuestionReply, type RemoteItemsAnswer, type RemoteForkAsk, type RemoteListAnswer, type RemoteMcpList, type RemoteProfileView, type RemotePush, type RemoteSyncing, type RemoteTaskSnapshot, type Session, type SessionItem, type Task, type TaskRemote, type MessageSender } from "@amo-studio/protocol";
import type { DeviceRef } from "@amo-studio/relay";
import type { SendMode, SendOptions } from "../../runtime/runtime.js";
import { HostError } from "../../core/shared.js";
import type { HostErrorCode } from "@amo-studio/protocol";
import type { HostEventInput } from "../../store/store.js";
import { CommandError } from "./link.js";
import type { RemoteContext } from "./grants.js";
import { RemoteFiles } from "./files.js";
import { RemoteViews } from "./views.js";
import { RemoteComments } from "./comments.js";
import { sendAlong } from "./uploads.js";
import { CopyImages } from "./copy-images.js";

// 远程, step 2 on B (plans/done/remote-session.md, 2026-10-29): this computer's copies of the tasks paired devices granted
// it. A copy is an ordinary task of this Host (in the common space, Task.remote saying where it runs) with sessions whose
// runtime is "remote", under A's own ids: the board, the task page, the conversation and Focus show it like any other.
// A is the original: what B does to it goes there as a command, and what A has comes back — pushed as it happens, and
// asked for again (by each session's seq, from its oldest unfinished item) whenever A or this computer reconnects.
// Nothing is sent again on its own: a command without an answer is「结果未确认」until the copy is checked again.

const DISMISSED_KEY = "remote.dismissed";

const same = (a: DeviceRef, b: DeviceRef) => a.account === b.account && a.device === b.device;
const peerOf = (t: Task): DeviceRef => ({ account: t.remote!.account, device: t.remote!.device });

/** How long a command may take before its result counts as unconfirmed. Starting a session takes longest. */
const COMMAND_MS = 30_000;
const START_MS = 90_000;
/**
 * Catching up a session with more items than this (or more than one page) writes them quietly and then tells the
 * windows once (items.reloaded) — 2026-11-01, the user: after hours away the board lagged and an open conversation
 * 「疯狂闪」 while thousands of item.appended came one by one. A few missed items still come one by one.
 */
const LIVE_ITEMS = 20;
/** Only a catch-up longer than this shows (读条): a quick one would just flash. */
const SHOW_SYNC_MS = 1000;
/** Tasks asked for at once when a device comes back. */
const TASKS_AT_ONCE = 3;

interface Progress extends RemoteSyncing {
  shown: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

export class RemoteCopies {
  private readonly fetching = new Set<Id>();
  private readonly again = new Set<Id>();
  private readonly syncing = new Map<string, Promise<void>>();

  /** Step 3: the files fetched from A for the copies (thrown away with a copy). */
  readonly files: RemoteFiles;
  /** 远程 Reviewer (2026-11-02): the Reviewer's reads from A, kept (thrown away with a copy). */
  readonly views: RemoteViews;
  /** 远程 Reviewer 的批注 (2026-11-02): this computer's comments on the copies (deleted with a copy). */
  readonly comments: RemoteComments;
  /** The pictures in the copies' conversations, as this computer's own attachments (2026-10-30). */
  readonly images: CopyImages;
  /** Step 4: what A's list says besides its grants (this computer's requests to it). */
  onList: ((peer: DeviceRef, list: RemoteListAnswer) => void) | null = null;
  /** The catch-up progress (syncState()) changed: the remote state is told again. */
  onProgress: (() => void) | null = null;
  private readonly progress = new Map<string, Progress>();
  /** 远程选型号 (R6-35): A's model lists by this computer's id of the channel, kept a few minutes (every picker asks). */
  private readonly modelLists = new Map<Id, { at: number; list: RemoteChoices }>();

  constructor(private readonly ctx: RemoteContext) {
    this.files = new RemoteFiles(ctx, (peer, kind, body, timeoutMs, offline) => this.ask(peer, kind, body, timeoutMs, offline));
    this.views = new RemoteViews(ctx, (peer, kind, body, timeoutMs, offline) => this.ask(peer, kind, body, timeoutMs, offline));
    this.images = new CopyImages(ctx, this.files, (item) => this.putItem(item));
    this.comments = new RemoteComments(() => ctx.host);
  }

  private get store() {
    return this.ctx.host.store;
  }

  private publish(e: HostEventInput): void {
    this.ctx.host.publish(e);
  }

  /** This computer's copies (of one device, or all), archived ones too. */
  copies(peer?: DeviceRef): Task[] {
    return this.store.listTasks().filter((t) => t.remote && (!peer || same(t.remote, peer)));
  }

  /** The models copies show, as profiles of this Host: hidden from every picker, there for the names. */
  profiles(): ModelProfile[] {
    const seen = new Map<Id, ModelProfile>();
    for (const t of this.copies()) for (const p of t.remote!.profiles) if (!seen.has(p.id)) seen.set(p.id, { id: p.id, label: p.label, runtime: "remote", provider: null, model: null, hidden: true });
    return [...seen.values()];
  }

  private profilesChanged(before: string): void {
    if (this.profilesStamp() === before) return;
    // What A lets this computer pick may have changed with them (R6-35): its lists are asked again.
    this.modelLists.clear();
    this.publish({ type: "profiles.updated", profiles: this.ctx.host.allProfiles() });
  }
  /** The models' names, and whether each device takes a model picked here (R6-35: the pickers ask again when it changes). */
  private profilesStamp = () => JSON.stringify([this.profiles().map((p) => [p.id, p.label]), this.copies().map((t) => [t.id, t.remote!.pickModel ?? ""])]);

  // ---- asking A

  /** A command to A and its answer; `offline`: what to say when A is not online (default: about sending). */
  async ask<T>(peer: DeviceRef, kind: string, body: unknown, timeoutMs = COMMAND_MS, offline?: string): Promise<T> {
    const name = this.ctx.peer(peer)?.name ?? peer.account;
    const link = this.ctx.link();
    if (!link || link.state !== "online") throw new HostError("runtime_error", "这台电脑没有连上团队服务器，回来后再试");
    let f;
    try {
      f = await link.request(peer, kind, body, timeoutMs);
    } catch (err) {
      if (!(err instanceof CommandError)) throw err;
      if (err.code === "offline") throw new HostError("runtime_error", offline ?? `${name} 离线，回来后再发`);
      if (err.code === "not_paired") throw new HostError("read_only", `已经不和 ${name} 配对了`);
      if (err.code === "unconfirmed" || err.code === "timeout") throw new HostError("runtime_error", `结果未确认：连接断了或 ${name} 没有及时回音。重连后核对（不会自动重发）`);
      throw new HostError("runtime_error", err.message);
    }
    if (f.kind === "error") {
      const e = (f.body ?? {}) as { code?: string; message?: string };
      // A command A's Studio does not know yet (远程创建's rt.catalog / rt.create, 2026-10-29): say what to do.
      if (e.code === "unknown_kind") throw new HostError("runtime_error", `${name} 上的 Studio 版本太旧，先在那台电脑上更新`);
      const code: HostErrorCode = e.code === "not_found" || e.code === "bad_request" || e.code === "conflict" || e.code === "read_only" || e.code === "memory_gone" ? e.code : "runtime_error";
      throw new HostError(code, e.message ?? `${name} 回了一个错误`);
    }
    return f.body as T;
  }

  // ---- bringing copies up to date

  /** The devices whose tasks are being caught up on, once that has taken a moment (RemoteState.syncing). */
  syncState(): RemoteSyncing[] {
    return [...this.progress.values()].filter((p) => p.shown).map(({ account, device, name, done, total, taskId }) => ({ account, device, name, done, total, taskId }));
  }

  private setProgress(key: string, next: Partial<RemoteSyncing> | null): void {
    const p = this.progress.get(key);
    if (!p) return;
    if (!next) {
      if (p.timer) clearTimeout(p.timer);
      this.progress.delete(key);
      if (p.shown) this.onProgress?.();
      return;
    }
    Object.assign(p, next);
    if (p.shown) this.onProgress?.();
  }

  /**
   * Everything granted by one device, again: new grants, grants taken back, every session's missed items. 2026-11-01:
   * first every task and its sessions (a few at a time; the board is right at once), then the items, task by task,
   * with the progress shown (RemoteState.syncing) when it takes more than a moment.
   */
  syncPeer(peer: DeviceRef): Promise<void> {
    const key = `${peer.account}\n${peer.device}`;
    const running = this.syncing.get(key);
    if (running) return running;
    const failed = (err: unknown) => this.ctx.host.emit("event", { type: "host.error", message: `远程任务同步失败：${err instanceof Error ? err.message : String(err)}`, seq: this.store.lastEventSeq() });
    const run = (async () => {
      let list: RemoteListAnswer;
      try {
        list = await this.ask<RemoteListAnswer>(peer, REMOTE_KINDS.list, {});
      } catch {
        // Not reachable now: nothing changes; the next reconnect asks again.
        return;
      }
      this.onList?.(peer, list);
      const granted = new Map(list.tasks.map((t) => [t.taskId, t.grantedAt]));
      for (const t of this.copies(peer)) if (t.remote!.state === "active" && !t.archivedAt && !granted.has(t.id)) this.revokeCopy(t.id, "授权已收回");
      const todo: Id[] = [];
      for (const [taskId, grantedAt] of granted) {
        // Put away here while A was away (or from before A knew rt.drop): A hears it now.
        if (this.dismissed(peer, taskId, grantedAt)) this.tellDropped(peer, taskId);
        else todo.push(taskId);
      }
      if (!todo.length) return;
      const p: Progress = { account: peer.account, device: peer.device, name: this.ctx.peer(peer)?.name ?? peer.account, done: 0, total: todo.length, taskId: null, shown: false, timer: null };
      p.timer = setTimeout(() => {
        p.timer = null;
        if (this.progress.get(key) !== p) return;
        p.shown = true;
        this.onProgress?.();
      }, SHOW_SYNC_MS);
      p.timer.unref?.();
      this.progress.set(key, p);
      // 1: the tasks and their sessions.
      const sessions = new Map<Id, Id[]>();
      const queue = [...todo];
      const worker = async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
          const taskId = id;
          await this.syncTask(peer, taskId, false).then((ids) => void (ids && sessions.set(taskId, ids)), failed);
        }
      };
      await Promise.all(Array.from({ length: Math.min(TASKS_AT_ONCE, todo.length) }, worker));
      // 2: what each session missed, task by task.
      for (const taskId of todo) {
        this.setProgress(key, { taskId });
        for (const sid of sessions.get(taskId) ?? []) await this.catchUp(peer, sid).catch(failed);
        this.setProgress(key, { done: p.done + 1 });
      }
    })().finally(() => {
      this.syncing.delete(key);
      this.setProgress(key, null);
    });
    this.syncing.set(key, run);
    return run;
  }

  /**
   * One granted task: its copy made or brought up to date, with its sessions — and their items, unless `items` is
   * false (syncPeer catches them up after every task is in). The ids of its sessions; null when it is not kept here.
   */
  async syncTask(peer: DeviceRef, taskId: Id, items = true): Promise<Id[] | null> {
    const snap = await this.ask<RemoteTaskSnapshot>(peer, REMOTE_KINDS.task, { taskId });
    if (this.dismissed(peer, taskId, snap.grantedAt)) return null;
    const existing = this.store.getTask(taskId);
    // A task of this computer's own under the same id: never overwritten (ids are random; this should not happen).
    if (existing && (!existing.remote || !same(existing.remote, peer))) return null;
    const before = this.profilesStamp();
    const remote: TaskRemote = {
      account: peer.account,
      device: peer.device,
      name: this.ctx.peer(peer)?.name ?? existing?.remote?.name ?? peer.account,
      state: "active",
      profiles: snap.profiles.map((p) => copyProfile(peer, p)),
      allowed: snap.allowed.map((p) => remoteProfileId(peer.device, p)),
      grantedAt: snap.grantedAt,
      // 远程分支 (2026-11-12): an older A does not fork for this computer; the task page greys 分支 and says to update it.
      ...(snap.fork ? { fork: true } : {}),
      // 立即发送 (2026-11-12): an older A never got it (the relay refused its name); the button says to update A.
      ...(snap.sendNow ? { sendNow: true } : {}),
      // 2026-11-17: the files sent along in its conversation, and its MCP servers to pick from (an older A has neither).
      ...(snap.attachedFiles ? { attachedFiles: true } : {}),
      ...(snap.sessionTitle ? { sessionTitle: true } : {}),
      ...(snap.mcp ? { mcp: true } : {}),
      // 拖拽排序 (2026-11-17): an older A neither reorders nor sends ranks; the list says to update it.
      ...(snap.order ? { order: true } : {}),
      // 远程选型号 (R6-35): an older A says nothing and would ignore a model picked here.
      ...(snap.pickModel === "on" || snap.pickModel === "off" ? { pickModel: snap.pickModel } : {}),
      // What A's other features answer about a session (2026-11-15; since R5-23 only rt.withdraw-waiting); an older A says nothing.
      ...(Array.isArray(snap.kinds) && snap.kinds.length ? { kinds: snap.kinds.filter((k) => typeof k === "string") } : {}),
      // Where A names its projects (2026-11-09; an older A does not: what was heard before stays).
      ...projectsOf(snap.task.project !== undefined ? snap.task.project : existing?.remote?.project, snap.sessionProjects ?? existing?.remote?.sessionProjects),
    };
    let task: Task;
    if (!existing) {
      task = this.store.createTask({ id: taskId, title: snap.task.title, workspaceId: this.ctx.host.commonWorkspace().id, column: snap.task.column, remote });
      if (snap.task.description) task = this.store.updateTask(taskId, { description: snap.task.description });
    } else {
      task = this.store.updateTask(taskId, { title: snap.task.title, column: snap.task.column, description: snap.task.description ?? "", remote });
    }
    this.publish({ type: "task.upserted", task });
    this.profilesChanged(before);
    // Parents first (a fork or subagent points at its parent).
    const pending = [...snap.sessions];
    for (let guard = 0; pending.length && guard < 1000; guard++) {
      const i = pending.findIndex((s) => !s.parentId || !!this.store.getSession(s.parentId));
      if (i < 0) break;
      this.putSession(peer, pending.splice(i, 1)[0]!);
    }
    if (items) for (const s of snap.sessions) await this.catchUp(peer, s.id);
    return snap.sessions.map((s) => s.id);
  }

  /** A's session as this computer keeps it. */
  private putSession(peer: DeviceRef, s: Session): Session {
    const copy: Session = {
      ...s,
      runtime: "remote",
      profileId: remoteProfileId(peer.device, s.profileId),
      workspaceId: this.ctx.host.commonWorkspace().id,
      runtimeRef: s.runtimeRef ? `${peer.device}:${s.runtimeRef}` : null,
    };
    const stored = this.store.putRemoteSession(copy);
    this.publish({ type: "session.upserted", session: stored });
    return stored;
  }

  /** Where to ask a session's items from: after the last one, or before the oldest still under way (it may have changed). */
  private catchUpFrom(sessionId: Id): number {
    const last = this.store.lastItemSeq(sessionId);
    const open = this.store.listUnfinishedItems(sessionId);
    return open.length ? Math.min(last, open[0]!.seq - 1) : last;
  }

  /** The items of a session A has and this computer has not (or had while they were still under way). */
  async catchUp(peer: DeviceRef, sessionId: Id): Promise<void> {
    if (this.fetching.has(sessionId)) {
      this.again.add(sessionId);
      return;
    }
    this.fetching.add(sessionId);
    try {
      do {
        this.again.delete(sessionId);
        let since = this.catchUpFrom(sessionId);
        let quiet = false;
        try {
          for (;;) {
            const r = await this.ask<RemoteItemsAnswer>(peer, REMOTE_KINDS.items, { sessionId, since });
            // Many: written quietly, the windows told once at the end (LIVE_ITEMS).
            if (!quiet && (r.more || r.items.length > LIVE_ITEMS)) quiet = true;
            // A page is one commit (R4-18): one each held this computer 1.0–1.5 s a page.
            this.store.transaction(() => {
              for (const item of r.items) this.putItem(item, quiet);
            });
            if (!r.more || !r.items.length) break;
            since = r.items[r.items.length - 1]!.seq;
          }
        } finally {
          // Also when a page failed half way: what was written shows.
          if (quiet) this.publish({ type: "items.reloaded", sessionId });
        }
      } while (this.again.has(sessionId));
    } finally {
      this.fetching.delete(sessionId);
    }
  }

  /** `quiet`: stored only; the windows are told by items.reloaded when the catch-up ends. */
  private putItem(item: SessionItem, quiet = false): void {
    const taskId = this.store.getSession(item.sessionId)?.taskId;
    this.store.transaction(() => {
      const { item: stored, added, cut } = this.store.putRemoteItem(taskId ? this.images.localize(taskId, item) : item);
      if (quiet) return;
      if (cut) this.publish({ type: "items.reloaded", sessionId: item.sessionId });
      else this.publish({ type: added ? "item.appended" : "item.updated", item: stored });
    });
  }

  /** The copy of a session of `peer`'s, while its task is still granted. */
  private liveCopy(peer: DeviceRef, sessionId: Id): Session | null {
    const s = this.store.getSession(sessionId);
    if (!s || s.runtime !== "remote" || !s.taskId) return null;
    const t = this.store.getTask(s.taskId);
    return t?.remote && same(t.remote, peer) && t.remote.state === "active" && !t.archivedAt ? s : null;
  }

  /** What A pushed. Anything that cannot be placed (a gap in seq, a session not seen yet) makes B ask for it. */
  apply(peer: DeviceRef, body: unknown): void {
    const p = body as RemotePush;
    if (!p || typeof p !== "object" || typeof p.type !== "string") return;
    const later = (fn: () => Promise<unknown>) => void fn().catch(() => undefined);
    switch (p.type) {
      case "granted":
        if (!this.dismissed(peer, p.taskId, p.grantedAt)) later(() => this.syncTask(peer, p.taskId));
        return;
      case "revoked": {
        const t = this.store.getTask(p.taskId);
        if (t?.remote && same(t.remote, peer)) this.revokeCopy(t.id, p.reason || "授权已收回");
        return;
      }
      case "task": {
        const t = this.store.getTask(p.task.id);
        if (!t?.remote || !same(t.remote, peer)) return void later(() => this.syncTask(peer, p.task.id));
        if (t.remote.state !== "active" || t.archivedAt) return;
        const before = this.profilesStamp();
        const { fork: _fork, sendNow: _sendNow, attachedFiles: _files, mcp: _mcp, sessionTitle: _title, order: _order, pickModel: _pick, ...kept } = t.remote;
        const remote: TaskRemote = { ...kept, profiles: p.profiles.map((x) => copyProfile(peer, x)), allowed: p.allowed.map((x) => remoteProfileId(peer.device, x)), ...(p.task.project !== undefined ? { project: p.task.project } : {}), ...(p.fork ? { fork: true } : {}), ...(p.sendNow ? { sendNow: true } : {}), ...(p.attachedFiles ? { attachedFiles: true } : {}), ...(p.mcp ? { mcp: true } : {}), ...(p.sessionTitle ? { sessionTitle: true } : {}), ...(p.order ? { order: true } : {}), ...(p.pickModel === "on" || p.pickModel === "off" ? { pickModel: p.pickModel } : {}) };
        this.publish({ type: "task.upserted", task: this.store.updateTask(t.id, { title: p.task.title, column: p.task.column, description: p.task.description ?? "", remote }) });
        this.profilesChanged(before);
        return;
      }
      case "session": {
        const taskId = p.session.taskId;
        const t = taskId ? this.store.getTask(taskId) : undefined;
        if (!t?.remote || !same(t.remote, peer) || t.remote.state !== "active" || t.archivedAt) return;
        // A session on a model the copy does not name yet, or whose parent is not here: the whole task again.
        const known = t.remote.profiles.some((x) => x.id === remoteProfileId(peer.device, p.session.profileId));
        if (!known || (p.session.parentId && !this.store.getSession(p.session.parentId))) return void later(() => this.syncTask(peer, t.id));
        // The session's project, kept with the task (a copy's own workspace is this computer's common folder).
        if (p.project !== undefined && t.remote.sessionProjects?.[p.session.id] !== p.project) {
          const remote: TaskRemote = { ...t.remote, sessionProjects: { ...t.remote.sessionProjects, [p.session.id]: p.project } };
          this.publish({ type: "task.upserted", task: this.store.updateTask(t.id, { remote }) });
        }
        this.putSession(peer, p.session);
        return;
      }
      case "item": {
        const s = this.liveCopy(peer, p.item.sessionId);
        if (!s) return;
        const last = this.store.lastItemSeq(s.id);
        // One not known at a seq already here: A went on from before its last commits (putRemoteItem's `cut`).
        if (this.store.getItem(p.item.id) || p.item.seq <= last + 1) this.putItem(p.item);
        else later(() => this.catchUp(peer, s.id));
        return;
      }
      case "open": {
        // 远程 Reviewer (2026-11-02): an agent of the task opened a 查看包 or a Review for the person in a turn this
        // computer started — shown here (A tells only the device whose turn it was).
        const t = this.store.getTask(p.taskId);
        if (!t?.remote || !same(t.remote, peer) || t.remote.state !== "active" || t.archivedAt) return;
        const at = new Date().toISOString();
        if (typeof p.packId === "string") this.publish({ type: "viewpack.open", packId: p.packId, at, ...(typeof p.itemId === "string" ? { itemId: p.itemId } : {}), ...(typeof p.sessionId === "string" ? { sessionId: p.sessionId } : {}), remote: t.id });
        else if (p.review && typeof p.review.workspaceId === "string") this.publish({ type: "review.open", target: { ...p.review, remote: t.id }, at });
        return;
      }
      case "delta":
        if (this.liveCopy(peer, p.sessionId) && this.store.getItem(p.itemId)) this.ctx.host.emit("event", { type: "item.delta", sessionId: p.sessionId, itemId: p.itemId, append: p.append, seq: this.store.lastEventSeq() });
        return;
      default:
        return;
    }
  }

  revokeCopy(taskId: Id, reason: string): void {
    const t = this.store.getTask(taskId);
    if (!t?.remote || t.remote.state === "revoked") return;
    this.publish({ type: "task.upserted", task: this.store.updateTask(taskId, { remote: { ...t.remote, state: "revoked", reason } }) });
  }

  /** The pairing ended: every copy of that device's is revoked (readable until archived). */
  revokePeer(peer: DeviceRef, reason: string): void {
    for (const t of this.copies(peer)) this.revokeCopy(t.id, reason);
  }

  /** Keeps the names the devices go by now. */
  rename(peer: DeviceRef, name: string): void {
    for (const t of this.copies(peer)) if (t.remote!.name !== name) this.publish({ type: "task.upserted", task: this.store.updateTask(t.id, { remote: { ...t.remote!, name } }) });
  }

  // ---- archiving a copy: it goes from this computer (the task stays on A)

  private dismissedList(): string[] {
    try {
      const v = JSON.parse(this.store.getKv(DISMISSED_KEY)?.value ?? "[]") as string[];
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  private dismissed(peer: DeviceRef, taskId: Id, grantedAt: string): boolean {
    return this.dismissedList().includes(`${peer.account}\n${peer.device}\n${taskId}\n${grantedAt}`);
  }

  /**
   * 归档 on a copy (2026-10-29): the copy and everything of it is deleted here. While the grant lasts, that grant is
   * remembered as put away, so the next sync does not bring it back; a new grant from A does.
   */
  drop(task: Task): void {
    const r = task.remote;
    if (!r) return;
    if (r.state === "active") {
      this.store.setKv(DISMISSED_KEY, JSON.stringify([...this.dismissedList(), `${r.account}\n${r.device}\n${task.id}\n${r.grantedAt}`].slice(-500)));
      // A hears it and ends the grant, so it stops sending what happens in the task; away now, it hears at the next sync.
      this.tellDropped(peerOf(task), task.id);
    }
    const before = this.profilesStamp();
    const sessionIds = this.store.listSessions({ taskId: task.id }).map((s) => s.id);
    this.store.purge({ sessionIds, taskIds: [task.id], topicIds: [], workspaceIds: [] });
    this.publish({ type: "data.purged", workspaceIds: [], topicIds: [], taskIds: [task.id], sessionIds });
    this.profilesChanged(before);
    // The files fetched for it go too (plans/done/remote-session.md: 归档时一起清掉).
    this.files.drop(task.id);
    this.views.drop(task.id);
    this.comments.drop(task.id);
    this.images.drop(task.id);
  }

  private tellDropped(peer: DeviceRef, taskId: Id): void {
    void this.ask(peer, REMOTE_KINDS.drop, { taskId }).catch(() => undefined);
  }

  // ---- what the person does in a copy, sent to A

  /** The copy's task and device, checked to be usable now. */
  private target(sessionId: Id): { task: Task; peer: DeviceRef } {
    const s = this.store.getSession(sessionId);
    const task = s?.taskId ? this.store.getTask(s.taskId) : undefined;
    if (!s || !task?.remote) throw new HostError("not_found", `session ${sessionId} not found`);
    if (task.remote.state !== "active") throw new HostError("read_only", `授权已收回：${task.remote.reason ?? ""}`.replace(/：$/, ""));
    return { task, peer: peerOf(task) };
  }

  /** A message, its pictures and files sent first (2026-10-29 evening: they were refused before). */
  async send(sessionId: Id, text: string, images: readonly Attachment[], options: SendOptions = {}): Promise<{ mode: SendMode }> {
    const { peer } = this.target(sessionId);
    const along = await sendAlong((p, k, b, ms, off) => this.ask(p, k, b, ms, off), peer, this.ctx.peer(peer)?.name ?? peer.account, text, images);
    // A's copy of the message names its own attachments: this computer's go in their place (copy-images.ts).
    this.images.sent(sessionId, images.map((a) => a.id));
    try {
      return await this.ask<{ mode: SendMode }>(peer, REMOTE_KINDS.send, { sessionId, text: along.text, ...(along.uploads.length ? { uploads: along.uploads } : {}), ...(options.now ? { now: true } : {}), ...(options.startOver ? { startOver: true } : {}), ...notPerson(options.by) });
    } catch (err) {
      this.images.failed(sessionId);
      throw err;
    }
  }

  async approve(sessionId: Id, approvalId: string, decision: ApprovalDecision): Promise<void> {
    const { peer } = this.target(sessionId);
    await this.ask(peer, REMOTE_KINDS.approve, { sessionId, approvalId, decision });
  }

  async answer(sessionId: Id, itemId: Id, reply: QuestionReply): Promise<void> {
    const { peer } = this.target(sessionId);
    await this.ask(peer, REMOTE_KINDS.answer, { sessionId, itemId, reply });
  }

  async interrupt(sessionId: Id): Promise<void> {
    const { peer } = this.target(sessionId);
    await this.ask(peer, REMOTE_KINDS.interrupt, { sessionId });
  }

  /** 立即发送 (2026-11-02): a waiting message of the session, on A; the item's change comes back with A's push. */
  async sendNow(sessionId: Id, itemId: Id, options: { startOver?: boolean } = {}): Promise<void> {
    const { task, peer } = this.target(sessionId);
    // Said here, before anything goes (2026-11-12): an older A would never hear it.
    if (!task.remote?.sendNow) throw new HostError("bad_request", `${task.remote?.name ?? "那台电脑"} 上的 Studio 要更新到 ${REMOTE_SEND_NOW_SINCE} 或更新的版本，才能从这台电脑立即发送`);
    await this.ask(peer, REMOTE_KINDS.sendNow, { sessionId, itemId, ...(options.startOver ? { startOver: true } : {}) });
  }

  /** 重新发送 (2026-11-02): A sends its own copy of the message again (with the pictures A keeps). */
  async resend(sessionId: Id, itemId: Id, options: { startOver?: boolean } = {}): Promise<{ mode: SendMode }> {
    const { peer } = this.target(sessionId);
    return this.ask<{ mode: SendMode }>(peer, REMOTE_KINDS.resend, { sessionId, itemId, ...(options.startOver ? { startOver: true } : {}) });
  }

  /**
   * 改名 (2026-10-30, the user could not rename a remote task or its sessions): renamed on A; the name is put on the copy
   * at once too, A's push (task / session) brings the same.
   */
  async renameSession(sessionId: Id, title: string): Promise<Session> {
    const { peer } = this.target(sessionId);
    await this.ask(peer, REMOTE_KINDS.rename, { sessionId, title });
    const stored = this.store.updateSession(sessionId, { title });
    this.publish({ type: "session.upserted", session: stored });
    return stored;
  }

  /**
   * 归档 / 恢复 one session (2026-10-30, the user had no 归档 in a remote task): done on A, whose pushes of the sessions
   * it changed come before its answer on the same link.
   */
  async archive(sessionId: Id, archived: boolean): Promise<Session[]> {
    const { task, peer } = this.target(sessionId);
    await this.ask(peer, REMOTE_KINDS.archive, { sessionId, archived });
    return this.store.listSessions({ taskId: task.id }).filter((s) => !!s.archivedAt === archived);
  }

  /** The templates the task's own computer offers for it; an older one does not know the ask. */
  async templates(task: Task): Promise<PromptTemplate[]> {
    if (!task.remote) throw new HostError("not_found", `task ${task.id} not found`);
    if (task.remote.state !== "active") throw new HostError("read_only", `授权已收回：${task.remote.reason ?? ""}`.replace(/：$/, ""));
    const answer = await this.ask<{ templates?: PromptTemplate[] }>(peerOf(task), REMOTE_KINDS.templates, { taskId: task.id });
    return Array.isArray(answer.templates) ? answer.templates : [];
  }

  async renameTask(task: Task, title: string): Promise<Task> {
    if (!task.remote) throw new HostError("not_found", `task ${task.id} not found`);
    if (task.remote.state !== "active") throw new HostError("read_only", `授权已收回：${task.remote.reason ?? ""}`.replace(/：$/, ""));
    await this.ask(peerOf(task), REMOTE_KINDS.rename, { taskId: task.id, title });
    const stored = this.store.updateTask(task.id, { title });
    this.publish({ type: "task.upserted", task: stored });
    return stored;
  }

  /**
   * 分支 dialog's turns of a copy's session (远程分支, 2026-11-12): A's list, as only A knows which can be forked (the
   * session's runtime, Claude's fork points). An older A does not know the ask.
   */
  async forkTurns(sessionId: Id): Promise<ForkTurn[]> {
    const { task, peer } = this.target(sessionId);
    this.canFork(task);
    const answer = await this.ask<{ turns?: ForkTurn[] }>(peer, REMOTE_KINDS.forkTurns, { sessionId });
    return Array.isArray(answer.turns) ? answer.turns : [];
  }

  /**
   * 分支 of a copy's session (远程分支, 2026-11-12, the user: 远控模式下也能开分支): made on A, where its model runs; its
   * copy is kept here at once (A's pushes of it and of its items come too) and is driven from here like the others.
   */
  async fork(sessionId: Id, body: ForkRequest): Promise<Session> {
    const { task, peer } = this.target(sessionId);
    this.canFork(task);
    // The model and its settings are the session's; its MCP (2026-11-17) may be picked from A's list.
    const { mcp: asked, ...rest } = body.options ?? {};
    if (body.profileId || Object.keys(rest).length) throw new HostError("bad_request", "远程任务的分支用原会话的模型和设置，不能在这台电脑上改");
    const mcp = mcpChoices(asked);
    if (mcp) this.canMcp(task);
    const ask: RemoteForkAsk = { sessionId, ...(body.turnId ? { turnId: body.turnId } : {}), ...(body.as ? { as: body.as } : {}), ...(body.title ? { title: body.title } : {}), ...(mcp ? { mcp } : {}) };
    const { session } = await this.ask<{ session: Session }>(peer, REMOTE_KINDS.fork, ask, START_MS);
    const copy = this.store.getSession(session.id) ?? this.putSession(peer, session);
    void this.catchUp(peer, session.id).catch(() => undefined);
    return copy;
  }

  /**
   * A session command another feature of A answers (RemoteFeature.askCopy, 2026-11-15). `old`: what to say
   * when A does not have it (an older Studio there), said here before anything goes.
   */
  askSession<T>(sessionId: Id, kind: string, body: Record<string, unknown>, old: (name: string) => string): Promise<T> {
    const { task, peer } = this.target(sessionId);
    if (!task.remote?.kinds?.includes(kind)) throw new HostError("bad_request", old(task.remote?.name ?? "那台电脑"));
    return this.ask<T>(peer, kind, { ...body, sessionId });
  }

  /** 远程选 MCP (2026-11-17): an older A has no list to pick from (and would start the session without the choice). */
  private canMcp(task: Task): void {
    if (!task.remote?.mcp) throw new HostError("bad_request", `${task.remote?.name ?? "那台电脑"} 上的 Studio 要更新到 ${REMOTE_MCP_SINCE} 或更新的版本，才能在这台电脑上选它的 MCP`);
  }

  /** A's MCP servers a new session of the copy would have on the model (this computer's id of it). */
  async taskMcp(task: Task, profileId: Id): Promise<RemoteMcpList> {
    const r = task.remote;
    if (!r) throw new HostError("not_found", "这不是远程任务");
    if (r.state !== "active") throw new HostError("read_only", "授权已收回");
    this.canMcp(task);
    const ref = parseRemoteProfileId(profileId);
    if (!ref || ref.device !== r.device || !r.allowed.includes(profileId)) throw new HostError("bad_request", `这个模型不在 ${r.name} 允许远程使用的模型里`);
    return this.ask<RemoteMcpList>(peerOf(task), REMOTE_KINDS.mcp, { taskId: task.id, profileId: ref.profileId });
  }

  /** A copy's session's MCP, as A has it (the composer's MCP, 分支). */
  async sessionMcp(sessionId: Id): Promise<McpSessionState> {
    const { task, peer } = this.target(sessionId);
    this.canMcp(task);
    return sessionMcpState(sessionId, await this.ask<RemoteMcpList>(peer, REMOTE_KINDS.mcp, { sessionId }));
  }

  /** A copy's session's MCP choices changed here: changed on A, as A's composer would. */
  async setSessionMcp(sessionId: Id, body: unknown): Promise<McpSessionState & { apply: McpApply }> {
    const { task, peer } = this.target(sessionId);
    this.canMcp(task);
    const choices = (body && typeof body === "object" ? (body as { choices?: unknown }).choices : undefined) as McpChoices | undefined;
    if (!choices || typeof choices !== "object" || Array.isArray(choices)) throw new HostError("bad_request", "choices must be an object of server names");
    const list = await this.ask<RemoteMcpList>(peer, REMOTE_KINDS.mcpSet, { sessionId, choices });
    return { ...sessionMcpState(sessionId, list), apply: list.apply ?? "next-message" };
  }

  private canFork(task: Task): void {
    if (!task.remote?.fork) throw new HostError("bad_request", `${task.remote?.name ?? "那台电脑"} 上的 Studio 要更新到 ${REMOTE_FORK_SINCE} 或更新的版本，才能从这台电脑开分支`);
  }

  /**
   * 拖拽排序 (2026-11-17, the user: 远端也做): the order is set on A, as A's own list would set it; A's pushes of the
   * sessions whose place changed come before its answer on the same link, so the copy has them when this returns.
   */
  async order(task: Task, order: Id[]): Promise<Session[]> {
    const r = task.remote!;
    if (r.state !== "active") throw new HostError("read_only", "授权已收回，不能再调整会话顺序");
    if (!r.order) throw new HostError("bad_request", `${r.name} 上的 Studio 要更新到 ${REMOTE_ORDER_SINCE} 或更新的版本，才能从这台电脑调整会话的顺序`);
    const before = new Map(this.store.listSessions({ taskId: task.id }).map((s) => [s.id, s.rank]));
    await this.ask(peerOf(task), REMOTE_KINDS.order, { taskId: task.id, order });
    return this.store.listSessions({ taskId: task.id }).filter((s) => s.rank !== before.get(s.id));
  }

  /** 新会话 in a copy: on A, on a model A allows (the first message goes with it); the copy of it comes back. */
  async start(task: Task, input: NewSessionInput, by?: MessageSender): Promise<Session> {
    const r = task.remote!;
    if (r.state !== "active") throw new HostError("read_only", "授权已收回，不能再开会话");
    const ref = parseRemoteProfileId(input.profileId);
    if (!ref || ref.device !== r.device || !r.allowed.includes(input.profileId)) throw new HostError("bad_request", `这个模型不在 ${r.name} 允许远程使用的模型里`);
    const peer = peerOf(task);
    // 远程选 MCP (2026-11-17): the new session's MCP as picked here from A's list (A takes only its own names).
    const mcp = mcpChoices(input.options?.mcp);
    if (mcp) this.canMcp(task);
    // Its name (新会话 dialog, 2026-11-17): an older A would name it itself, so it is not sent there.
    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (title && !r.sessionTitle) throw new HostError("bad_request", `${r.name} 上的 Studio 要更新到 ${REMOTE_SESSION_TITLE_SINCE} 或更新的版本，才能从这台电脑给新会话起名`);
    // 远程选型号 (R6-35): the model, effort and Fast picked here — never quietly left out for an older A, which would
    // start the session on its default while this computer says otherwise.
    const pick = pickOf(input.options);
    if (pick) this.canPick(task);
    const images = input.attachments?.length ? this.ctx.host.sessions.images(input.attachments) : [];
    const along = await sendAlong((p, k, b, ms, off) => this.ask(p, k, b, ms, off), peer, r.name, input.text ?? "", images);
    const { session } = await this.ask<{ session: Session }>(peer, REMOTE_KINDS.start, { taskId: task.id, profileId: ref.profileId, ...(along.text.trim() ? { text: along.text } : {}), ...(along.uploads.length ? { uploads: along.uploads } : {}), ...(mcp ? { mcp } : {}), ...(title ? { title } : {}), ...(pick ? { pick } : {}), ...notPerson(by) }, START_MS);
    const copy = this.store.getSession(session.id) ?? this.putSession(peer, session);
    void this.catchUp(peer, session.id).catch(() => undefined);
    return copy;
  }

  // ---- 远程选型号 (R6-35, 2026-12-19, the user: 那边能直接拿到具体的细节，比如说选 Haiku 还是 Sonnet)

  /** Why the model, effort and Fast cannot be picked here for the copy's sessions; undefined: they can. */
  pickLocked(task: Task): string | undefined {
    const r = task.remote;
    if (!r) return "这不是远程任务";
    if (!r.pickModel) return `${r.name} 上的 Studio 版本旧，不能从这台电脑选型号和思考强度：要更新到 ${REMOTE_PICK_MODEL_SINCE} 或更新的版本（会话按那台电脑的默认型号跑）`;
    if (r.pickModel === "off") return `${r.name} 的远程设置没有允许这台电脑选型号和思考强度（会话按那台电脑的默认型号跑）`;
    return undefined;
  }

  private canPick(task: Task): void {
    const locked = this.pickLocked(task);
    if (locked) throw new HostError("bad_request", locked);
  }

  /**
   * A's models of one of its channels (this computer's id of it), as GET /api/profiles/:id/choices answers for a copy:
   * asked of A for a copy that names the channel (its sessions run on it, or A allows it), kept a few minutes. An older
   * A has no list: none, with why (`locked`). No permissions: those are A's 远程设置's.
   */
  async choices(profileId: Id): Promise<ProfileChoices> {
    const ref = parseRemoteProfileId(profileId);
    const none = (locked?: string): ProfileChoices => ({ profileId, models: [], permissions: [], defaultPermission: "", source: "builtin", ...(locked ? { locked } : {}) });
    if (!ref) return none();
    const tasks = this.copies().filter((t) => t.remote!.device === ref.device && !t.archivedAt && (t.remote!.profiles.some((p) => p.id === profileId) || t.remote!.allowed.includes(profileId)));
    const task = tasks.find((t) => t.remote!.state === "active" && t.remote!.pickModel) ?? tasks.find((t) => t.remote!.state === "active");
    if (!task) return none();
    const old = !task.remote!.pickModel ? this.pickLocked(task) : undefined;
    if (old) return none(old);
    const kept = this.modelLists.get(profileId);
    let list = kept && Date.now() - kept.at < MODEL_LIST_MS ? kept.list : null;
    if (!list) {
      list = await this.ask<RemoteChoices>(peerOf(task), REMOTE_KINDS.choices, { taskId: task.id, profileId: ref.profileId }, COMMAND_MS, `${task.remote!.name} 不在线，读不到它的型号`);
      this.modelLists.set(profileId, { at: Date.now(), list });
    }
    const locked = this.pickLocked(task) ?? (typeof list.locked === "string" ? list.locked : undefined);
    return { profileId, models: Array.isArray(list.models) ? list.models : [], permissions: [], defaultPermission: "", source: list.source === "cli" ? "cli" : "builtin", ...(locked ? { locked } : {}) };
  }

  /**
   * A copy's session's model, effort or Fast changed here (its session head): changed on A, as A's head would — never
   * the channel, never the permissions (A's 远程设置's; one the head sends unchanged is left out).
   */
  async setOptions(sessionId: Id, body: unknown): Promise<Session> {
    const { task, peer } = this.target(sessionId);
    this.canPick(task);
    const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const s = this.store.getSession(sessionId)!;
    if ("permission" in b && (b.permission ?? undefined) !== s.options.permission) throw new HostError("bad_request", `权限按 ${task.remote!.name} 的远程设置，不能从这台电脑改`);
    const ask: Record<string, unknown> = { sessionId };
    for (const k of ["model", "effort", "fast"] as const) if (k in b) ask[k] = b[k] ?? null;
    if (Object.keys(ask).length === 1) throw new HostError("bad_request", "要改的是型号、思考强度或 Fast");
    const { session } = await this.ask<{ session: Session }>(peer, REMOTE_KINDS.options, ask);
    return this.putSession(peer, session);
  }
}

/** How long A's model list of a channel is kept here before it is asked again. */
const MODEL_LIST_MS = 5 * 60_000;

/** The model, effort and Fast of a new session's options (R6-35); undefined when none is picked. */
export function pickOf(options: NewSessionInput["options"] | undefined): RemoteModelPick | undefined {
  if (!options) return undefined;
  const pick: RemoteModelPick = { ...(typeof options.model === "string" && options.model ? { model: options.model } : {}), ...(typeof options.effort === "string" && options.effort ? { effort: options.effort } : {}), ...(typeof options.fast === "boolean" ? { fast: options.fast } : {}) };
  return Object.keys(pick).length ? pick : undefined;
}

/** `by` for A (R4-27): only when it is not the person's word, which A takes a message without it for. */
const notPerson = (by: MessageSender | undefined) => (by && by.kind !== "person" ? { by } : {});

/** MCP choices as asked here (`{name: true | false}`), undefined when none; anything else is refused. */
export function mcpChoices(v: unknown): Record<string, boolean> | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v) || Object.values(v).some((x) => typeof x !== "boolean")) throw new HostError("bad_request", "mcp 要写成 {\"名字\": true 或 false}");
  return Object.keys(v).length ? (v as Record<string, boolean>) : undefined;
}

/** A's answer about a copy's session as this computer's composer reads a session's MCP (no command or address: summary empty). */
function sessionMcpState(sessionId: Id, list: RemoteMcpList): McpSessionState {
  const entries = (Array.isArray(list.entries) ? list.entries : []).map((e) => ({ name: e.name, source: e.source, summary: "", on: e.on, inherited: e.inherited ?? e.on, ...(e.choice !== undefined ? { choice: e.choice } : {}), ...(e.note ? { note: e.note } : {}) }));
  return { sessionId, runtime: "remote", loadLocal: true, entries, perSession: list.perSession !== false, live: false, ...(typeof list.locked === "string" && list.locked ? { locked: list.locked } : {}) };
}

/** One of A's models as this computer names it, with A's runtime where A said (2026-11-12). */
function copyProfile(peer: DeviceRef, p: RemoteProfileView): TaskRemote["profiles"][number] {
  return { id: remoteProfileId(peer.device, p.id), label: p.label, ...(p.runtime ? { runtime: p.runtime } : {}) };
}

/** TaskRemote's project fields, only those A said. */
function projectsOf(project: string | null | undefined, sessionProjects: Record<Id, string | null> | undefined): Pick<TaskRemote, "project" | "sessionProjects"> {
  return { ...(project !== undefined ? { project } : {}), ...(sessionProjects ? { sessionProjects } : {}) };
}
