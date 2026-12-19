import { randomBytes } from "node:crypto";
import { whoSaid, NO_REMOTE_ALLOWED, REMOTE_KINDS, isCommon, REMOTE_PERMISSIONS, RUNTIME_LABELS, type HostEvent, type Id, type McpEntry, type ModelProfile, type RemoteAllowed, type RemoteGrant, type RemoteItemsAnswer, type RemoteFileAsk, type RemoteMcpEntry, type RemoteMcpList, type RemoteChoices, type RemoteModelPick, type RemotePickModel, type RemotePermission, type RemoteProfileView, type RemotePush, type RemoteTaskSnapshot, type RemoteTaskView, type RemoteViewAsk, type ReviewOpenTarget, type Session, type SessionItem, type SessionOptions, type Task, type MessageSender } from "@amo-studio/protocol";
import type { DeviceRef } from "@amo-studio/relay";
import type { FeatureHost } from "../../core/feature.js";
import type { RemoteUses } from "./service.js";
import { HostError, boundedText } from "../../core/shared.js";
import type { DeviceLink } from "./link.js";
import { attachedFiles, itemForPeer, readRemoteFile, type FileRoots } from "./files.js";
import { claimedText, type UploadInbox } from "./uploads.js";
import { answerView, ViewAnswers } from "./views.js";
import { offerEntries } from "../mcp/service.js";
import { PERSON, STUDIO } from "../../runtime/runtime.js";

// 远程, step 2 on A (plans/done/remote-session.md, 2026-10-29): the tasks this computer granted to paired devices, what such
// a device may ask of them, and what A tells it unasked as they change. The grant is the whole task: every session in
// it, delegated sessions and subagents included (「授权范围」). Commands are checked against the grant one by one; a
// device reaches nothing else of this computer — no other task, project, setting or file.

const GRANTS_KEY = "remote.grants";
const ALLOWED_KEY = "remote.allowed";

/** What the remote parts need of the feature that holds the connection. */
export interface RemoteContext {
  host: FeatureHost<RemoteUses>;
  link(): DeviceLink | null;
  /** This computer's name, for what the other side reads. */
  deviceName(): string;
  /** The account this computer is logged in with (the platform's), null when none. */
  ownAccount(): string | null;
  /** Files paired devices send along (2026-10-29 evening). */
  inbox(): UploadInbox;
  /** A paired device's name and whether the server says it is online. */
  peer(ref: DeviceRef, role?: "owner" | "guest"): { name: string; online: boolean } | null;
  /** The devices this computer allowed to pair (the owner side). */
  ownerPeers(): DeviceRef[];
  changed(): void;
  /** Session commands other features answer (RemoteFeature.answerSession, 2026-11-15), by kind. */
  sessionKinds: ReadonlyMap<string, SessionKind>;
}

/** One of them: `write` says whether this ask changes the session (then an archived one is refused). */
export interface SessionKind {
  handle(sessionId: Id, body: Record<string, unknown>): unknown;
  write(body: Record<string, unknown>): boolean;
}

export type Answer = { kind: string; body: unknown };

const same = (a: DeviceRef, b: DeviceRef) => a.account === b.account && a.device === b.device;
const ok = (body: unknown): Answer => ({ kind: REMOTE_KINDS.ok, body });
/**
 * Whose word a device's message is (R4-27): the person's, unless the device says it is not. One from before says nothing:
 * then by how the text begins (what its sessions and its Studio put into a copy).
 */
export function senderOf(by: unknown, text: string): MessageSender {
  if (!by || typeof by !== "object") return whoSaid({ text }) === "other" ? STUDIO : PERSON;
  const b = by as { kind?: unknown; sessionId?: unknown };
  if (b.kind === "person") return PERSON;
  return b.kind === "session" || b.kind === "page" ? { kind: b.kind, ...(typeof b.sessionId === "string" ? { sessionId: b.sessionId } : {}) } : STUDIO;
}
const fail = (code: string, message: string): Answer => ({ kind: "error", body: { code, message } });
const id = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v || v.length > 200) throw new HostError("bad_request", `${name} 不对`);
  return v;
};

/** Biggest piece of items one answer carries (the server passes frames up to 1 MB). */
const ITEMS_BYTES = 600_000;
const ITEMS_MAX = 400;
/** Read so many at a time (R4-18): every page read all the rest of the conversation, 14.7 s in all for 20 000 items. */
const ITEMS_READ = 100;
/** An item bigger than this goes with its long texts cut. */
const ITEM_BYTES = 300_000;
const CUT = 40_000;

/** session_start's permission levels as each runtime's own permission option (as SessionsFeature.startPeer). */
export const PERMISSION_OF: Record<Exclude<ModelProfile["runtime"], "remote">, Record<RemotePermission, string>> = {
  codex: { "read-only": "read-only", write: "workspace-write", full: "full-auto" },
  claude: { "read-only": "plan", write: "acceptEdits", full: "bypassPermissions" },
  dsh: { "read-only": "read-only", write: "workspace-write", full: "full-access" },
  agy: { "read-only": "plan", write: "accept-edits", full: "full-access" },
};

/**
 * 远程选 MCP (2026-11-17): this computer's MCP servers as a paired device sees them — the name, where it comes from, its
 * note and whether it is on; never its command, address, env or headers (nor any key in them), nor a status's error.
 */
export function mcpForPeer(entries: readonly McpEntry[]): RemoteMcpEntry[] {
  return offerEntries(entries);
}

/** An item small enough for one frame: its long texts cut, saying so. */
export function fitItem(item: SessionItem): SessionItem {
  if (Buffer.byteLength(JSON.stringify(item)) <= ITEM_BYTES) return item;
  const cut = (s: unknown) => (typeof s === "string" && s.length > CUT ? `${s.slice(0, CUT)}\n…（太长，远程只传了前面一部分）` : s);
  const out = { ...item } as Record<string, unknown>;
  for (const k of ["markdown", "text", "detail", "input", "output", "summary", "message"]) if (k in out) out[k] = cut(out[k]);
  if (Array.isArray(out.files)) out.files = (out.files as Array<Record<string, unknown>>).map((f) => ({ ...f, diff: cut(f.diff) }));
  return out as unknown as SessionItem;
}

export class RemoteGrants {
  /** Which task a session is in (sessions never change task): items and deltas are looked up per event. */
  private readonly taskOf = new Map<Id, Id | null>();
  /** 远程 Reviewer (2026-11-02): big answers kept for their later pieces. */
  private readonly views = new ViewAnswers();
  /**
   * 远程 Reviewer step 2 (2026-11-02, the user: 谁发的消息引出了这一轮，就在谁那边弹): per session, the device whose
   * message started its turn — null for this computer. In memory only: after a restart a turn counts as this computer's.
   */
  private readonly turnBy = new Map<Id, DeviceRef | null>();
  /** A device's message on its way into a session (rt.send), or a device's first message of a task's new session. */
  private readonly sending = new Map<Id, DeviceRef>();

  constructor(private readonly ctx: RemoteContext) {}

  private get store() {
    return this.ctx.host.store;
  }

  /** Read once, then kept: every Host event (streamed text too) asks whether its task is granted. */
  private cache: RemoteGrant[] | null = null;

  list(): RemoteGrant[] {
    if (this.cache) return this.cache;
    try {
      const v = JSON.parse(this.store.getKv(GRANTS_KEY)?.value ?? "[]") as RemoteGrant[];
      this.cache = Array.isArray(v) ? v : [];
    } catch {
      this.cache = [];
    }
    return this.cache;
  }

  private save(list: RemoteGrant[]): void {
    this.store.setKv(GRANTS_KEY, JSON.stringify(list));
    this.cache = list;
  }

  /** The grants of a task (a task can be granted to more than one device). */
  of(taskId: Id): RemoteGrant[] {
    return this.list().filter((g) => g.taskId === taskId);
  }

  allowed(): RemoteAllowed {
    try {
      const v = JSON.parse(this.store.getKv(ALLOWED_KEY)?.value ?? "null") as RemoteAllowed | null;
      if (!v || typeof v !== "object" || !Array.isArray(v.profiles)) return NO_REMOTE_ALLOWED;
      return { profiles: v.profiles.filter((x) => typeof x === "string"), defaultProfile: typeof v.defaultProfile === "string" ? v.defaultProfile : null, permission: REMOTE_PERMISSIONS.includes(v.permission as RemotePermission) ? v.permission : null, ...(v.mcp === false ? { mcp: false } : {}), ...(v.pickModel === false ? { pickModel: false } : {}) };
    } catch {
      return NO_REMOTE_ALLOWED;
    }
  }

  setAllowed(input: unknown): RemoteAllowed {
    const b = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    if (!Array.isArray(b.profiles) || b.profiles.some((p) => typeof p !== "string")) throw new HostError("bad_request", "profiles 要是模型的列表");
    const profiles = [...new Set(b.profiles as string[])];
    for (const p of profiles) if (!this.ctx.host.profiles.some((x) => x.id === p)) throw new HostError("bad_request", `没有模型 ${p}`);
    const defaultProfile = b.defaultProfile === null || b.defaultProfile === undefined || b.defaultProfile === "" ? null : id(b.defaultProfile, "defaultProfile");
    if (defaultProfile && profiles.length && !profiles.includes(defaultProfile)) throw new HostError("bad_request", "默认的模型要在允许的里面");
    const permission = b.permission === null || b.permission === undefined || b.permission === "" ? null : (b.permission as RemotePermission);
    if (permission !== null && !REMOTE_PERMISSIONS.includes(permission)) throw new HostError("bad_request", `permission 只能是 ${REMOTE_PERMISSIONS.join(" / ")}`);
    if (b.mcp !== undefined && typeof b.mcp !== "boolean") throw new HostError("bad_request", "mcp 只能是 true 或 false");
    if (b.pickModel !== undefined && typeof b.pickModel !== "boolean") throw new HostError("bad_request", "pickModel 只能是 true 或 false");
    const next: RemoteAllowed = { profiles, defaultProfile, permission, ...(b.mcp === false ? { mcp: false } : {}), ...(b.pickModel === false ? { pickModel: false } : {}) };
    this.store.setKv(ALLOWED_KEY, JSON.stringify(next));
    // What granted tasks may start on changed: the devices hear it.
    this.pushTasks();
    this.ctx.changed();
    return next;
  }

  /** Every granted task again, as the devices see it (what new sessions may run on, the models' names). */
  private pushTasks(): void {
    for (const g of this.list()) {
      const task = this.store.getTask(g.taskId);
      if (task) this.push(g, this.taskPush(task));
    }
  }

  /**
   * A's profiles a session started from a paired device may run in this task: those of 远程设置 (the remote page), or (none chosen)
   * those the task's own sessions use. The default first.
   */
  /**
   * 允许控制端选 MCP (2026-11-17): why a paired device may not pick this computer's MCP, or undefined when it may. Checked
   * here on every choice a device sends, not only by its picker being greyed.
   */
  mcpLocked(): string | undefined {
    return this.allowed().mcp === false ? `${this.ctx.deviceName()} 的远程设置没有允许控制端选 MCP：会话按那台电脑默认的 MCP 开` : undefined;
  }

  /** The list's `locked`, when devices may not pick. */
  lockedNote(): { locked?: string } {
    const locked = this.mcpLocked();
    return locked ? { locked } : {};
  }

  /** A device's MCP choices: refused when 远程设置 does not allow them. */
  mcpAsked(v: unknown): unknown {
    const locked = this.mcpLocked();
    if (locked && v && typeof v === "object" && Object.keys(v).length) throw new HostError("bad_request", locked);
    return v;
  }

  /** 远程选型号 (R6-35): whether paired devices may pick a session's model, effort and Fast here (RemoteAllowed.pickModel). */
  pickModel(): RemotePickModel {
    return this.allowed().pickModel === false ? "off" : "on";
  }

  private pickLocked(): string | undefined {
    return this.pickModel() === "off" ? `${this.ctx.deviceName()} 的远程设置没有允许控制端选型号和思考强度：会话按那台电脑的默认型号和强度跑` : undefined;
  }

  /**
   * 远程选型号 (R6-35): one of this computer's channels' models as a device picks from them — this computer's own list
   * (设置 → 模型's order and defaults), without the permissions (those stay 远程设置's). The caller checked the channel.
   */
  async choicesOf(profileId: Id): Promise<RemoteChoices> {
    const c = await this.ctx.host.config.choices(profileId);
    const locked = this.pickLocked();
    return { models: c.models, source: c.source, ...(locked ? { locked } : {}) };
  }

  /**
   * The model, effort and Fast a device picked for a new session on a channel (rt.start, rt.create): each checked
   * against this computer's list for it — a model it has, an effort that model takes, Fast only where it has a fast
   * tier — and refused when 远程设置 does not allow picking. Nothing picked: {} (the channel's defaults, as before).
   */
  async pickFor(profileId: Id, raw: unknown): Promise<RemoteModelPick> {
    if (raw === undefined || raw === null) return {};
    if (typeof raw !== "object" || Array.isArray(raw)) throw new HostError("bad_request", "pick 要写成 {model, effort, fast}");
    const r = raw as Record<string, unknown>;
    const pick: RemoteModelPick = {};
    if (r.model !== undefined && r.model !== null) pick.model = id(r.model, "model");
    if (r.effort !== undefined && r.effort !== null) pick.effort = id(r.effort, "effort");
    if (r.fast !== undefined && r.fast !== null) {
      if (typeof r.fast !== "boolean") throw new HostError("bad_request", "fast 只能是 true 或 false");
      pick.fast = r.fast;
    }
    if (!Object.keys(pick).length) return {};
    await this.checkPick(profileId, pick);
    return pick;
  }

  /** What a session would run with checked against the channel's list (see pickFor); `model` absent: the channel's default. */
  private async checkPick(profileId: Id, pick: RemoteModelPick): Promise<void> {
    const locked = this.pickLocked();
    if (locked) throw new HostError("bad_request", locked);
    const { models } = await this.choicesOf(profileId);
    const model = pick.model ? models.find((m) => m.id === pick.model) : (models.find((m) => m.isDefault) ?? models[0]);
    if (pick.model && !model) throw new HostError("bad_request", `${this.labelOf(profileId)} 在 ${this.ctx.deviceName()} 上没有型号「${pick.model}」`);
    const name = model?.label ?? "默认型号";
    if (pick.effort && !(model?.efforts ?? []).includes(pick.effort)) throw new HostError("bad_request", `${name} 没有思考强度「${pick.effort}」`);
    if (pick.fast === true && !model?.fast) throw new HostError("bad_request", `${name} 没有 Fast 档`);
  }

  /**
   * rt.options (R6-35): a granted session's model, effort or Fast, changed as this computer's session head changes them
   * — on its own channel only (another channel is a new session, as here) and never its permissions. An effort the new
   * model does not take goes back to its default, as the session head does.
   */
  private async setSessionPick(s: Session, b: Record<string, unknown>): Promise<Session> {
    const keys = (["model", "effort", "fast"] as const).filter((k) => k in b);
    if (!keys.length) throw new HostError("bad_request", "要改的是 model、effort 或 fast");
    if ("permission" in b) throw new HostError("bad_request", `权限按 ${this.ctx.deviceName()} 的远程设置，不能从远程改`);
    const value = (k: "model" | "effort") => {
      const v = b[k];
      return v === null || v === "" ? undefined : id(v, k);
    };
    const next: RemoteModelPick = { ...(s.options.model ? { model: s.options.model } : {}), ...(s.options.effort ? { effort: s.options.effort } : {}), ...(s.options.fast !== undefined ? { fast: s.options.fast } : {}) };
    if ("model" in b) {
      const m = value("model");
      if (m) next.model = m;
      else delete next.model;
    }
    if ("effort" in b) {
      const e = value("effort");
      if (e) next.effort = e;
      else delete next.effort;
    }
    if ("fast" in b) {
      if (b.fast === null) delete next.fast;
      else if (typeof b.fast === "boolean") next.fast = b.fast;
      else throw new HostError("bad_request", "fast 只能是 true、false 或 null");
    }
    if ("model" in b && !("effort" in b) && next.effort) {
      const { models } = await this.choicesOf(s.profileId);
      const m = next.model ? models.find((x) => x.id === next.model) : (models.find((x) => x.isDefault) ?? models[0]);
      if (m && !m.efforts.includes(next.effort)) delete next.effort;
    }
    // Fast off is always fine (standard speed); only on needs a model with a fast tier (checkPick).
    await this.checkPick(s.profileId, next);
    const patch = { model: next.model ?? null, effort: next.effort ?? null, ...("fast" in b ? { fast: next.fast ?? null } : {}) };
    return this.ctx.host.sessions.updateSessionOptions(s.id, patch);
  }

  allowedFor(taskId: Id): Id[] {
    const cfg = this.allowed();
    const usable = (pid: Id) => {
      const p = this.ctx.host.profiles.find((x) => x.id === pid);
      return !!p && !p.unavailable;
    };
    const ids = cfg.profiles.length
      ? cfg.profiles.filter(usable)
      : [...new Set(this.store.listSessions({ taskId }).filter((s) => s.kind !== "sub" && s.runtime !== "remote").map((s) => s.profileId))].filter(usable);
    const first = cfg.defaultProfile && ids.includes(cfg.defaultProfile) ? cfg.defaultProfile : null;
    return first ? [first, ...ids.filter((x) => x !== first)] : ids;
  }

  /** Which CLI runs one of this computer's models (an unknown id: none, as Codex — nothing to pick per session). */
  runtimeOf(profileId: Id): string {
    return this.ctx.host.profiles.find((x) => x.id === profileId)?.runtime ?? "codex";
  }

  /** The permission a session started for a paired device gets, as its runtime names it; undefined: the model's default. */
  permissionFor(profileId: Id): string | undefined {
    const level = this.allowed().permission;
    const p = this.ctx.host.profiles.find((x) => x.id === profileId);
    return level && p && p.runtime !== "remote" ? PERMISSION_OF[p.runtime][level] : undefined;
  }

  /** A profile of this computer as the devices read it ("Codex · P"). */
  labelOf(pid: Id): string {
    const p = this.ctx.host.profiles.find((x) => x.id === pid);
    return p ? `${RUNTIME_LABELS[p.runtime]} · ${p.label}` : pid;
  }

  private profilesOf(taskId: Id, allowed: Id[]): RemoteProfileView[] {
    const ids = [...new Set([...this.store.listSessions({ taskId }).map((s) => s.profileId), ...allowed])];
    // Its runtime too (2026-11-12): the device greys 分支 on a DSH session's copy, as here.
    return ids.map((pid) => {
      const runtime = this.ctx.host.profiles.find((x) => x.id === pid)?.runtime;
      return { id: pid, label: this.labelOf(pid), ...(runtime && runtime !== "remote" ? { runtime } : {}) };
    });
  }

  private view(task: Task): RemoteTaskView {
    return { id: task.id, title: task.title, ...(task.description ? { description: task.description } : {}), column: task.column, createdAt: task.createdAt, updatedAt: task.updatedAt, project: this.projectName(task.workspaceId) };
  }

  /** A project as the device sees it (2026-11-09): its name, never its folder (the path has the user's name in it); null: the common folder. */
  private projectName(workspaceId: Id): string | null {
    const ws = this.store.getWorkspace(workspaceId);
    return ws && !isCommon(ws) ? ws.name : null;
  }

  private sessionPush(session: Session): RemotePush {
    return { type: "session", session, project: this.projectName(session.workspaceId) };
  }

  private taskPush(task: Task): RemotePush {
    const allowed = this.allowedFor(task.id);
    return { type: "task", task: this.view(task), profiles: this.profilesOf(task.id, allowed), allowed, fork: true, sendNow: true, attachedFiles: true, mcp: true, sessionTitle: true, order: true, pickModel: this.pickModel() };
  }

  // ---- granting (the remote page, the task page)

  /**
   * Granted to one of the own account's devices, the task is granted to all of them (2026-10-31, the user: a phone shows
   * what the desk computer drives on this one). Each keeps its own grant: one device archiving its copy, or a grant taken
   * back here, leaves the others'. Another account's devices are granted one by one, as before.
   */
  grant(taskId: Id, peer: DeviceRef): RemoteGrant {
    const g = this.grantOne(taskId, peer);
    for (const other of this.ownSiblings(peer)) this.grantOne(taskId, other);
    return g;
  }

  /** The other devices of this computer's own account it allowed to pair; none when `peer` is another account's. */
  private ownSiblings(peer: DeviceRef): DeviceRef[] {
    const own = this.ctx.ownAccount();
    if (!own || peer.account !== own) return [];
    return this.ctx.ownerPeers().filter((p) => p.account === own && !same(p, peer));
  }

  /** A device of the own account newly allowed to pair: what is granted to the account's other devices is granted to it too. */
  shareWith(peer: DeviceRef): void {
    const own = this.ctx.ownAccount();
    if (!own || peer.account !== own || !this.ctx.peer(peer, "owner")) return;
    const tasks = new Set(this.list().filter((g) => g.account === own && !same(g, peer)).map((g) => g.taskId));
    for (const taskId of tasks) {
      try {
        this.grantOne(taskId, peer);
      } catch (err) {
        // A task archived or gone since: nothing to share.
        if (!(err instanceof HostError)) throw err;
      }
    }
  }

  private grantOne(taskId: Id, peer: DeviceRef): RemoteGrant {
    const task = this.store.getTask(taskId);
    if (!task) throw new HostError("not_found", `没有任务 ${taskId}`);
    if (task.remote) throw new HostError("bad_request", "这是别的电脑授权给这台电脑的远程任务，不能再转授权");
    if (task.archivedAt) throw new HostError("read_only", "任务已归档，不能授权");
    const p = this.ctx.peer(peer, "owner");
    // Only a device this computer allowed to pair may reach it (the owner side, plans/done/remote-session.md「B 是谁」).
    if (!p) throw new HostError("bad_request", "只能授权给这台电脑允许配对的设备（在顶栏的「远程」里配对）");
    const list = this.list();
    const had = list.find((g) => g.taskId === taskId && same(g, peer));
    if (had) return had;
    const g: RemoteGrant = { taskId, account: peer.account, device: peer.device, name: p.name, grantedAt: new Date().toISOString() };
    this.save([...list, g]);
    this.push(g, { type: "granted", taskId, grantedAt: g.grantedAt });
    this.ctx.changed();
    return g;
  }

  revoke(taskId: Id, peer: DeviceRef, reason: string): boolean {
    const list = this.list();
    const g = list.find((x) => x.taskId === taskId && same(x, peer));
    if (!g) return false;
    this.save(list.filter((x) => x !== g));
    this.push(g, { type: "revoked", taskId, reason });
    this.ctx.changed();
    return true;
  }

  /** Every grant to a device (the pairing ended): gone without a word to it — it is no longer reachable. */
  dropPeer(peer: DeviceRef): RemoteGrant[] {
    const list = this.list();
    const gone = list.filter((g) => same(g, peer));
    if (gone.length) {
      this.save(list.filter((g) => !same(g, peer)));
      this.ctx.changed();
    }
    return gone;
  }

  /** Keeps the names the devices go by now. */
  rename(peer: DeviceRef, name: string): void {
    const list = this.list();
    if (list.some((g) => same(g, peer) && g.name !== name)) this.save(list.map((g) => (same(g, peer) ? { ...g, name } : g)));
  }

  // ---- what a device sends

  private grantFor(from: DeviceRef, taskId: Id): RemoteGrant {
    const g = this.list().find((x) => x.taskId === taskId && same(x, from));
    if (!g) throw new HostError("not_found", "这个任务没有授权给你（可能已经收回）");
    return g;
  }

  private sessionFor(from: DeviceRef, sessionId: Id, write: boolean) {
    const s = this.store.getSession(sessionId);
    if (!s?.taskId) throw new HostError("not_found", "这个会话不在授权的任务里");
    this.grantFor(from, s.taskId);
    if (write) {
      if (s.archivedAt) throw new HostError("read_only", "这个会话已经归档了");
      if (this.store.getTask(s.taskId)?.archivedAt) throw new HostError("read_only", "这个任务已经归档了");
    }
    return s;
  }

  snapshot(from: DeviceRef, taskId: Id): RemoteTaskSnapshot {
    const g = this.grantFor(from, taskId);
    const task = this.store.getTask(taskId);
    if (!task) throw new HostError("not_found", "任务已经不在了");
    const allowed = this.allowedFor(taskId);
    const sessions = this.store.listSessions({ taskId });
    const sessionProjects = Object.fromEntries(sessions.map((s) => [s.id, this.projectName(s.workspaceId)]));
    return { task: this.view(task), sessions, sessionProjects, profiles: this.profilesOf(taskId, allowed), allowed, grantedAt: g.grantedAt, fork: true, sendNow: true, kinds: [...this.ctx.sessionKinds.keys()], attachedFiles: true, mcp: true, sessionTitle: true, order: true, pickModel: this.pickModel() };
  }

  /** The task's folder on this computer (its project's, or the common folder), as the device's paths are named from it. */
  private taskRoot(taskId: Id | null): string | null {
    const task = taskId ? this.store.getTask(taskId) : undefined;
    return task ? (this.store.getWorkspace(task.workspaceId)?.path ?? null) : null;
  }

  /** Step 3: what a file request of a granted task may reach — its folder and the pictures sent in its conversations. */
  private fileRoots(taskId: Id): FileRoots {
    const root = this.taskRoot(taskId);
    if (!root) throw new HostError("not_found", "任务的文件夹不在了");
    return {
      root,
      attachments: this.ctx.host.attachments.dir(),
      attached: () => {
        const dir = this.ctx.host.attachments.dir();
        // Where each picture is now, by its attachment (the data folder may have moved since the item was written).
        const now = (id: Id): string | null => {
          try {
            return this.ctx.host.attachments.get(id).path;
          } catch {
            return null;
          }
        };
        return this.store.listSessions({ taskId }).flatMap((s) => attachedFiles(this.store.listItems(s.id), dir, now));
      },
      findByEnd: (written) => this.ctx.host.chatFiles.findByEnd(root, written),
    };
  }

  items(sessionId: Id, since: number): RemoteItemsAnswer {
    const out: SessionItem[] = [];
    let bytes = 0;
    const root = this.taskRoot(this.taskIdOf(sessionId));
    for (let from = since; ; ) {
      const read = this.store.listItems(sessionId, from, ITEMS_READ);
      for (const it of read) {
        const fitted = itemForPeer(fitItem(it), root);
        const n = Buffer.byteLength(JSON.stringify(fitted));
        if (out.length && (bytes + n > ITEMS_BYTES || out.length >= ITEMS_MAX)) return { items: out, more: true };
        out.push(fitted);
        bytes += n;
      }
      if (read.length < ITEMS_READ) return { items: out, more: false };
      from = read.at(-1)!.seq;
    }
  }

  /** One command from a paired device, answered (an error too: it is said, never thrown at the connection). */
  async serve(from: DeviceRef, kind: string, body: unknown): Promise<Answer> {
    const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const sessions = this.ctx.host.sessions;
    try {
      switch (kind) {
        case REMOTE_KINDS.list:
          return ok({ tasks: this.list().filter((g) => same(g, from)).map((g) => ({ taskId: g.taskId, grantedAt: g.grantedAt })) });
        case REMOTE_KINDS.task:
          return ok(this.snapshot(from, id(b.taskId, "taskId")));
        case REMOTE_KINDS.items: {
          const s = this.sessionFor(from, id(b.sessionId, "sessionId"), false);
          return ok(this.items(s.id, typeof b.since === "number" && b.since > 0 ? Math.floor(b.since) : 0));
        }
        case REMOTE_KINDS.send: {
          const s = this.sessionFor(from, id(b.sessionId, "sessionId"), true);
          // Pictures and files B sent first (rt.upload): this computer's attachments now; a DSH session takes no pictures.
          const claimed = this.ctx.inbox().claim(from, b.uploads, { noImages: s.runtime === "dsh" });
          const plain = claimed.images.length || claimed.files.length ? (typeof b.text === "string" ? b.text.slice(0, 100_000) : "") : boundedText(b.text, "text", 100_000);
          // Its user item (appended as it goes in) marks the turn as this device's (onHostEvent).
          this.sending.set(s.id, { account: from.account, device: from.device });
          try {
            return ok(await sessions.sendMessage(s.id, claimedText(plain, claimed), claimed.images.map((a) => a.id), [], { now: b.now === true, startOver: b.startOver === true, by: senderOf(b.by, plain) }));
          } catch (err) {
            this.sending.delete(s.id);
            this.ctx.inbox().drop(claimed);
            throw err;
          }
        }
        case REMOTE_KINDS.approve: {
          const s = this.sessionFor(from, id(b.sessionId, "sessionId"), true);
          try {
            await sessions.respondApproval(s.id, id(b.approvalId, "approvalId"), b.decision as never);
          } catch (err) {
            // First come, first served: the other side (or this computer) answered it already.
            if (err instanceof HostError && err.code === "conflict") throw new HostError("conflict", `这个审批已经处理过了（可能在 ${this.ctx.deviceName()} 上先点了）`);
            throw err;
          }
          return ok({ ok: true });
        }
        case REMOTE_KINDS.answer: {
          const s = this.sessionFor(from, id(b.sessionId, "sessionId"), true);
          await sessions.answerQuestion(s.id, id(b.itemId, "itemId"), b.reply);
          return ok({ ok: true });
        }
        case REMOTE_KINDS.sendNow: {
          const s = this.sessionFor(from, id(b.sessionId, "sessionId"), true);
          await sessions.sendNow(s.id, id(b.itemId, "itemId"), { startOver: b.startOver === true });
          // No new user item marks the turn (noteUser): the turn that now runs the message is this device's.
          this.markTurn(s.id, from);
          return ok({ ok: true });
        }
        case REMOTE_KINDS.resend: {
          const s = this.sessionFor(from, id(b.sessionId, "sessionId"), true);
          const sent = await sessions.resend(s.id, id(b.itemId, "itemId"), { startOver: b.startOver === true });
          this.markTurn(s.id, from);
          return ok(sent);
        }
        case REMOTE_KINDS.interrupt: {
          const s = this.sessionFor(from, id(b.sessionId, "sessionId"), false);
          await sessions.interrupt(s.id);
          return ok({ ok: true });
        }
        case REMOTE_KINDS.templates: {
          const taskId = id(b.taskId, "taskId");
          this.grantFor(from, taskId);
          const task = this.store.getTask(taskId);
          return ok({ templates: this.ctx.host.promptTemplates.list(task?.workspaceId ?? "") });
        }
        case REMOTE_KINDS.rename: {
          // The new name comes back to B with the task's or session's own push.
          if (typeof b.sessionId === "string") {
            const s = this.sessionFor(from, id(b.sessionId, "sessionId"), true);
            await sessions.renameSession(s.id, b.title);
          } else {
            const taskId = id(b.taskId, "taskId");
            this.grantFor(from, taskId);
            if (this.store.getTask(taskId)?.archivedAt) throw new HostError("read_only", "这个任务已经归档了");
            this.ctx.host.tasks.updateTask(taskId, { title: boundedText(b.title, "title", 200) });
          }
          return ok({ ok: true });
        }
        case REMOTE_KINDS.order: {
          // 拖拽排序 (2026-11-17): as here; the sessions whose place changed go to B with their own pushes, before this answer.
          const taskId = id(b.taskId, "taskId");
          this.grantFor(from, taskId);
          await this.ctx.host.tasks.orderSessions(taskId, b.order);
          return ok({ ok: true });
        }
        case REMOTE_KINDS.archive: {
          // The sessions archived (or restored) go to B with their own pushes.
          const s = this.sessionFor(from, id(b.sessionId, "sessionId"), false);
          if (this.store.getTask(s.taskId!)?.archivedAt) throw new HostError("read_only", "这个任务已经归档了");
          if (b.archived === false) await sessions.unarchive(s.id);
          else await sessions.archive(s.id);
          return ok({ ok: true });
        }
        case REMOTE_KINDS.start: {
          const taskId = id(b.taskId, "taskId");
          this.grantFor(from, taskId);
          const task = this.store.getTask(taskId);
          if (!task || task.archivedAt) throw new HostError("read_only", "这个任务已经归档了");
          const profileId = id(b.profileId, "profileId");
          if (!this.allowedFor(taskId).includes(profileId)) throw new HostError("bad_request", `${this.labelOf(profileId)} 不在 ${this.ctx.deviceName()} 允许远程使用的模型里`);
          const plain = typeof b.text === "string" && b.text.trim() ? boundedText(b.text, "text", 100_000) : "";
          const permission = this.permissionFor(profileId);
          // 远程选 MCP (2026-11-17): only names this computer offers the task's project (checked before the files are taken).
          const mcp = this.ctx.host.mcp.chooseFor(task.workspaceId, taskId, this.runtimeOf(profileId), this.mcpAsked(b.mcp), {});
          // Its name, as picked there (新会话 dialog, 2026-11-17).
          const title = typeof b.title === "string" && b.title.trim() ? boundedText(b.title, "title", 100).trim() : "";
          // 远程选型号 (R6-35): the model, effort and Fast picked there, checked against this computer's list.
          const pick = await this.pickFor(profileId, b.pick);
          const options: SessionOptions | undefined = permission || mcp || Object.keys(pick).length ? { ...pick, ...(permission ? { permission } : {}), ...(mcp ? { mcp } : {}) } : undefined;
          const claimed = this.ctx.inbox().claim(from, b.uploads, { noImages: this.ctx.host.profiles.find((p) => p.id === profileId)?.runtime === "dsh" });
          const text = claimedText(plain, claimed);
          try {
            if (text) this.sending.set(taskId, { account: from.account, device: from.device });
            const session = await this.ctx.host.tasks.addSession(taskId, { profileId, ...(title ? { title } : {}), ...(text ? { text } : {}), ...(claimed.images.length ? { attachments: claimed.images.map((a) => a.id) } : {}), ...(options ? { options } : {}) }, senderOf(b.by, plain));
            if (text) this.markTurn(session.id, from);
            return ok({ session: this.store.getSession(session.id) ?? session });
          } catch (err) {
            this.ctx.inbox().drop(claimed);
            throw err;
          }
        }
        case REMOTE_KINDS.choices: {
          // 远程选型号 (R6-35): a channel of the task's sessions or one it may start on (rt.choices without a task: create.ts).
          const taskId = id(b.taskId, "taskId");
          this.grantFor(from, taskId);
          const profileId = id(b.profileId, "profileId");
          const known = new Set([...this.store.listSessions({ taskId }).filter((s) => s.runtime !== "remote").map((s) => s.profileId), ...this.allowedFor(taskId)]);
          if (!known.has(profileId) || !this.ctx.host.profiles.some((p) => p.id === profileId)) throw new HostError("bad_request", `${this.labelOf(profileId)} 不是这个任务的会话用的模型，也不在 ${this.ctx.deviceName()} 允许远程使用的模型里`);
          return ok(await this.choicesOf(profileId));
        }
        case REMOTE_KINDS.options: {
          const s = this.sessionFor(from, id(b.sessionId, "sessionId"), true);
          if (!this.allowedFor(s.taskId!).includes(s.profileId)) throw new HostError("bad_request", `${this.labelOf(s.profileId)} 不在 ${this.ctx.deviceName()} 允许远程使用的模型里，不能从远程改它的型号`);
          const session = await this.setSessionPick(s, b);
          return ok({ session: this.store.getSession(session.id) ?? session });
        }
        case REMOTE_KINDS.forkTurns: {
          const s = this.sessionFor(from, id(b.sessionId, "sessionId"), false);
          return ok({ turns: sessions.forkTurns(s.id) });
        }
        case REMOTE_KINDS.fork: {
          // 远程分支 (2026-11-12, the user: 远控模式下也能开分支): made here as this computer's own 分支 is, on the
          // session's model — one 远端允许的模型 limits as a new session (rt.start), and under 远程权限上限 like it.
          const s = this.sessionFor(from, id(b.sessionId, "sessionId"), true);
          if (!this.allowedFor(s.taskId!).includes(s.profileId)) throw new HostError("bad_request", `${this.labelOf(s.profileId)} 不在 ${this.ctx.deviceName()} 允许远程使用的模型里，不能从远程分支`);
          const permission = this.permissionFor(s.profileId);
          this.mcpAsked(b.mcp);
          const forked = await sessions.fork(s.id, {
            ...(typeof b.turnId === "string" && b.turnId ? { turnId: b.turnId } : {}),
            ...(b.as === "sub" || b.as === "peer" ? { as: b.as } : {}),
            ...(typeof b.title === "string" && b.title.trim() ? { title: b.title } : {}),
            // The device's MCP choices (2026-11-17): sessions.fork takes only names the session's project offers.
            ...(permission || b.mcp !== undefined ? { options: { ...(permission ? { permission } : {}), ...(b.mcp !== undefined ? { mcp: b.mcp } : {}) } } : {}),
          });
          return ok({ session: this.store.getSession(forked.id) ?? forked });
        }
        case REMOTE_KINDS.mcp: {
          // 远程选 MCP (2026-11-17): a session's MCP (the composer's, 分支), or what a new session of the task would have.
          const mcp = this.ctx.host.mcp;
          if (typeof b.sessionId === "string") {
            const s = this.sessionFor(from, id(b.sessionId, "sessionId"), false);
            const state = await mcp.session(s.id);
            return ok({ entries: mcpForPeer(state.entries), perSession: state.perSession, ...this.lockedNote() } satisfies RemoteMcpList);
          }
          const taskId = id(b.taskId, "taskId");
          this.grantFor(from, taskId);
          const task = this.store.getTask(taskId);
          if (!task) throw new HostError("not_found", "任务已经不在了");
          const profileId = id(b.profileId, "profileId");
          if (!this.allowedFor(taskId).includes(profileId)) throw new HostError("bad_request", `${this.labelOf(profileId)} 不在 ${this.ctx.deviceName()} 允许远程使用的模型里`);
          const list = mcp.offered(task.workspaceId, taskId, this.runtimeOf(profileId));
          return ok({ entries: mcpForPeer(list.entries), perSession: list.perSession, ...this.lockedNote() } satisfies RemoteMcpList);
        }
        case REMOTE_KINDS.mcpSet: {
          const s = this.sessionFor(from, id(b.sessionId, "sessionId"), true);
          const choices = this.mcpAsked(b.choices) as Record<string, unknown> | undefined;
          if (!choices || typeof choices !== "object" || Array.isArray(choices) || Object.values(choices).some((v) => v !== null && typeof v !== "boolean")) throw new HostError("bad_request", "choices 要写成 {\"名字\": true、false 或 null}");
          // Only names of this computer's list for the session (2026-11-17): a device names nothing else here.
          const known = this.ctx.host.mcp.names(s.workspaceId);
          const unknown = Object.keys(choices).filter((n) => !known.includes(n));
          if (unknown.length) throw new HostError("bad_request", `${this.ctx.deviceName()} 上没有这个 MCP：${unknown.join("、")}`);
          const next = await this.ctx.host.mcp.setSession(s.id, { choices });
          return ok({ entries: mcpForPeer(next.entries), perSession: next.perSession, apply: next.apply } satisfies RemoteMcpList);
        }
        case REMOTE_KINDS.drop: {
          // B archived its copy (2026-10-29): the grant ends without a word back — B has put the task away.
          const taskId = id(b.taskId, "taskId");
          const list = this.list();
          const g = list.find((x) => x.taskId === taskId && same(x, from));
          if (g) {
            this.save(list.filter((x) => x !== g));
            this.ctx.changed();
          }
          return ok({ ok: true });
        }
        case REMOTE_KINDS.file: {
          const taskId = id(b.taskId, "taskId");
          this.grantFor(from, taskId);
          return ok(await readRemoteFile(this.fileRoots(taskId), b as unknown as RemoteFileAsk, this.ctx.deviceName()));
        }
        case REMOTE_KINDS.view: {
          // 远程 Reviewer (plans/done/remote-reviewer.md, 2026-11-02): a read of the task's 查看包 or Review, checked in views.ts.
          const taskId = id(b.taskId, "taskId");
          this.grantFor(from, taskId);
          const task = this.store.getTask(taskId);
          const root = this.taskRoot(taskId);
          if (!task || !root) throw new HostError("not_found", "任务的文件夹不在了");
          const ask = b as unknown as RemoteViewAsk;
          return ok(await this.views.serve(`${from.account}
${from.device}
${taskId}`, ask, () => answerView({ host: this.ctx.host, task, root }, ask)));
        }
        default: {
          // What another feature answers about a granted task's session (answerSession, 2026-11-15).
          const more = this.ctx.sessionKinds.get(kind);
          if (!more) return fail("unknown_kind", `${this.ctx.deviceName()} 的 Studio 不认识「${kind}」，可能版本不同`);
          const s = this.sessionFor(from, id(b.sessionId, "sessionId"), more.write(b));
          return ok(await more.handle(s.id, b));
        }
      }
    } catch (err) {
      // A Studio before R4-16 cannot ask its person, and only shows this.
      if (err instanceof HostError && err.code === "memory_gone") return fail(err.code, `${err.message}没有问的话，到 ${this.ctx.deviceName()} 上发，或者先更新你这边的 Studio。`);
      if (err instanceof HostError) return fail(err.code, err.message);
      return fail("runtime_error", err instanceof Error ? err.message : String(err));
    }
  }

  // ---- what A tells the devices unasked

  push(g: DeviceRef, body: RemotePush): void {
    const link = this.ctx.link();
    // Nobody to tell while the device is away: it asks for everything again when it is back.
    if (!link || link.state !== "online" || !this.ctx.peer(g)?.online) return;
    link.send({ type: "relay", to: { account: g.account, device: g.device }, id: `p_${randomBytes(8).toString("hex")}`, kind: REMOTE_KINDS.push, body });
  }

  private taskIdOf(sessionId: Id): Id | null {
    if (this.taskOf.has(sessionId)) return this.taskOf.get(sessionId)!;
    const t = this.store.getSession(sessionId)?.taskId ?? null;
    this.taskOf.set(sessionId, t);
    return t;
  }

  /** A change on this computer: the devices its task is granted to hear of it. */
  onHostEvent(e: HostEvent): void {
    const grants = this.list();
    if (!grants.length) return;
    const to = (taskId: Id | null) => (taskId ? grants.filter((g) => g.taskId === taskId) : []);
    switch (e.type) {
      case "task.upserted": {
        const gs = to(e.task.id);
        if (!gs.length) return;
        if (e.task.archivedAt) {
          for (const g of gs) this.revoke(g.taskId, g, `任务在 ${this.ctx.deviceName()} 上归档了`);
          return;
        }
        const body = this.taskPush(e.task);
        for (const g of gs) this.push(g, body);
        return;
      }
      case "session.upserted":
        this.taskOf.set(e.session.id, e.session.taskId);
        for (const g of to(e.session.taskId)) this.push(g, this.sessionPush(e.session));
        return;
      // A project renamed here: the granted tasks and sessions in it say its new name there.
      case "workspace.upserted":
        for (const taskId of new Set(grants.map((g) => g.taskId))) {
          const task = this.store.getTask(taskId);
          if (!task || task.archivedAt) continue;
          const gs = to(taskId);
          if (task.workspaceId === e.workspace.id) for (const g of gs) this.push(g, this.taskPush(task));
          for (const s of this.store.listSessions({ taskId })) if (s.workspaceId === e.workspace.id) for (const g of gs) this.push(g, this.sessionPush(s));
        }
        return;
      case "item.appended":
      case "item.updated": {
        // A message going in starts a turn: whose it is (a device's through rt.send, else this computer's).
        if (e.type === "item.appended" && e.item.type === "user") this.noteUser(e.item.sessionId);
        const taskId = this.taskIdOf(e.item.sessionId);
        const gs = to(taskId);
        if (!gs.length) return;
        const item = itemForPeer(fitItem(e.item), this.taskRoot(taskId));
        for (const g of gs) this.push(g, { type: "item", item });
        return;
      }
      case "item.delta":
        for (const g of to(this.taskIdOf(e.sessionId))) this.push(g, { type: "delta", sessionId: e.sessionId, itemId: e.itemId, append: e.append });
        return;
      case "data.purged":
        for (const g of grants.filter((x) => e.taskIds.includes(x.taskId))) this.revoke(g.taskId, g, `任务在 ${this.ctx.deviceName()} 上删除了`);
        return;
      // 2026-10-30: a channel added, renamed, removed or hidden here — the copies' model names and choices follow.
      case "profiles.updated":
        this.pushTasks();
        return;
      default:
        return;
    }
  }

  // ---- 远程 Reviewer step 2 (2026-11-02): where what an agent opens for the person shows

  /** The device whose message started the session's turn (its own, or its parent's: a delegated session); null: this computer. */
  turnOf(sessionId: Id): DeviceRef | null {
    let id: Id | null = sessionId;
    for (let hops = 0; id && hops < 20; hops++) {
      if (this.turnBy.has(id)) return this.turnBy.get(id)!;
      id = this.store.getSession(id)?.parentId ?? null;
    }
    return null;
  }

  /** A device's message started this session's turn (a new session or task it started with a first message). */
  markTurn(sessionId: Id, from: DeviceRef): void {
    this.turnBy.set(sessionId, { account: from.account, device: from.device });
  }

  /** A task's next new session starts with this device's message (startGrantedTask, rt.start). */
  expectFirst(taskId: Id, from: DeviceRef): void {
    this.sending.set(taskId, { account: from.account, device: from.device });
  }

  private noteUser(sessionId: Id): void {
    const by = this.sending.get(sessionId);
    if (by) {
      this.sending.delete(sessionId);
      this.turnBy.set(sessionId, by);
      return;
    }
    const taskId = this.taskIdOf(sessionId);
    const first = taskId ? this.sending.get(taskId) : undefined;
    if (first && taskId) {
      this.sending.delete(taskId);
      this.turnBy.set(sessionId, first);
      return;
    }
    this.turnBy.set(sessionId, null);
  }

  /**
   * view_open / review_open in a session (the user, 2026-11-02): which paired device hears of it, and whether it shows
   * here. Only for a granted task, and only what is of its own project (a device reads nothing else). The device whose
   * message started the turn gets it (`to`) when it is online — then this computer shows it only when the person here
   * ticked 「我也关心」 for the task (`here: "alsoMine"`, the same tick that keeps it in Focus). The turn this computer's,
   * or its device away: shown here as always, and no device hears of it (its conversation's rows still open it there).
   */
  openRoute(sessionId: Id | null, workspaceId: Id | null): { here: "always" | "alsoMine"; taskId: Id | null; to: RemoteGrant | null } {
    const session = sessionId ? this.store.getSession(sessionId) : undefined;
    const taskId = session?.taskId ?? null;
    const task = taskId ? this.store.getTask(taskId) : undefined;
    const gs = taskId ? this.of(taskId) : [];
    if (!task || !gs.length || !workspaceId || workspaceId !== task.workspaceId) return { here: "always", taskId, to: null };
    const link = this.ctx.link();
    const up = (g: RemoteGrant) => !!link && link.state === "online" && !!this.ctx.peer(g)?.online;
    const turn = this.turnOf(sessionId!);
    const starter = turn ? gs.find((g) => same(g, turn) && up(g)) : undefined;
    return starter ? { here: "alsoMine", taskId, to: starter } : { here: "always", taskId, to: null };
  }

  /** Whether what this session's agent opens now shows on a paired device (its turn's) — this computer needs no window. */
  showsElsewhere(sessionId: Id | null): boolean {
    const task = sessionId ? this.store.getTask(this.store.getSession(sessionId)?.taskId ?? "") : undefined;
    return !!task && !!this.openRoute(sessionId, task.workspaceId).to;
  }

  /** Tells the device `openRoute` named what was opened (a pack, or a Review of the task's project). */
  pushOpen(route: ReturnType<RemoteGrants["openRoute"]>, sessionId: Id, what: { packId: Id; itemId?: Id } | { review: ReviewOpenTarget }): void {
    if (route.taskId && route.to) this.push(route.to, { type: "open", taskId: route.taskId, sessionId, ...what });
  }

  /**
   * session_start in a granted task (「授权范围」, 2026-10-29): the new session stays in the task and so in the grant;
   * another project is refused for now, and a model outside what remote sessions may use becomes the default allowed
   * one (`note` says so in the new session). Null: the task is not granted, nothing changes.
   */
  limitDelegation(taskId: Id, input: { profileId: Id; elsewhere: boolean }): { profileId: Id; note: string | null; permission: string | undefined } | null {
    const gs = this.of(taskId);
    if (!gs.length) return null;
    const who = [...new Set(gs.map((g) => g.name))].join("、");
    if (input.elsewhere) throw new HostError("bad_request", `这个任务正授权给 ${who} 远程使用，暂时不能把会话开到别的项目：去掉 workspace，在任务自己的项目里开。`);
    const allowed = this.allowedFor(taskId);
    let profileId = input.profileId;
    let note: string | null = null;
    if (!allowed.includes(profileId)) {
      const fallback = allowed[0];
      if (!fallback) throw new HostError("bad_request", `这个任务正授权给 ${who} 远程使用，${this.labelOf(profileId)} 不在允许远程使用的模型里，也没有可以换的：请人在那台电脑顶栏的「远程」→「远程设置」里允许一个模型。`);
      note = `（这个任务正被 ${who} 远程使用，要的模型 ${this.labelOf(profileId)} 不在允许远程使用的模型里，换成了 ${this.labelOf(fallback)}。）`;
      profileId = fallback;
    }
    return { profileId, note, permission: this.permissionFor(profileId) };
  }
}
