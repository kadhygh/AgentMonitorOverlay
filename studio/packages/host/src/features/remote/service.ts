import { extname, isAbsolute } from "node:path";
import { PREVIEW_IMAGE_TYPES, REMOTE_KINDS, REMOTE_PICK_MODEL_SINCE, REMOTE_TASK_FOLDER, type ForkRequest, type ForkTurn, type HostEvent, type Id, type ModelProfile, type NewSessionInput, type PromptTemplate, type RemoteConnection, type RemoteIncomingRequest, type RemoteOutgoingRequest, type RemotePeer, type RemoteAcceptInput, type RemoteCatalog, type RemoteChoices, type RemoteCreateAnswer, type RemoteCreateResult, type RemoteFetchedFile, type RemoteListAnswer, type RemoteMcpList, type RemoteOnlineDevices, type RemotePingResult, type RemotePush, type RemoteState, type Session, type Task, type MessageSender } from "@amo-studio/protocol";
import { serverLabel, type Account, type Device } from "@amo-studio/account";
import type { DeviceEvent, DeviceRef, OnlineDevice, PairRequest, PeerView } from "@amo-studio/relay";
import { HostError } from "../../core/shared.js";
import type { TeamLinkOptions } from "../../core/teamlink.js";
import { FileReply, type Route } from "../../http/route.js";
import { underTaskFolder } from "./files.js";
import { Feature, type FeatureHost } from "../../core/feature.js";
import { Backoff, CommandError, CommandLog, DeviceLink, type RelayFrameIn } from "./link.js";
import { RemoteGrants, type Answer, type RemoteContext, type SessionKind } from "./grants.js";
import { mcpChoices, pickOf, RemoteCopies } from "./copies.js";
import { TaskAsks, TaskRequests } from "./requests.js";
import { RemoteCreates } from "./create.js";
import { sendAlong, UploadInbox } from "./uploads.js";
import { RemoteUsageCopies, RemoteUsageSender } from "./usage.js";
import { decisionPage } from "./decisions.js";
import { squadPage } from "./squads.js";

// 远程, step 1 (plans/done/remote-session.md, 2026-10-29): this computer as a device on the team server — the AMO platform's
// login and device.json, read by the Host's team link (core/teamlink.ts since 2026-11-05) — and the devices paired with
// it. The Host connects out when there is a login (link.ts), takes pairing requests, and answers a 「测试连接」 ping from
// a paired device.
// The pairs' record is here, in the Host's data (kv `remote.pairs`, by account + device id): for pairs this computer
// allowed ("owner") it is the one that counts — after a reconnect the server's copy is brought in line with it; pairs
// another device allowed ("guest") come from the server, which is how an approval made while this one was away
// arrives. Step 2 (2026-10-29): tasks granted to paired devices (grants.ts, this computer as A) and the copies of tasks
// granted to this one (copies.ts, as B) go over the same channel.

const PAIRS_KEY = "remote.pairs";
/** Unpairings the server has not heard of yet (it was not reachable): sent first thing after the next connect. */
const UNPAIRS_KEY = "remote.unpairs";
/**
 * 2026-10-30 (the user: 远程默认关闭，手动开启后才开；未登录时关闭且无法开启): the account (server + name) the person
 * turned remote on for. Absent, or another account logged in now: off — this computer does not connect as a device.
 */
const ENABLED_KEY = "remote.enabled";

interface StoredPair {
  account: string;
  device: string;
  name: string;
  role: "owner" | "guest";
  pairedAt: string;
  /** R6-17，用户 2026-12-15：只给同账号，逐台开，默认关。绑定登录服务器，不随 shareWith 复制。 */
  decisionServer?: string;
}

/** With the team link's options: remote starts the link with them when nothing started it yet (tests). */
export interface RemoteOptions extends TeamLinkOptions {
  heartbeatMs?: number;
  deadMs?: number;
  backoff?: Backoff;
  /** 测试连接's wait for the answer (default 10 s). */
  pingTimeoutMs?: number;
  /** 远程额度: how often A looks whether its cached quota changed (default 10 s). */
  usagePollMs?: number;
}

/**
 * The features remote and its parts (the context's host: grants, copies, views, uploads…) use: what A answers about a
 * granted task reads the Review, packs, files and templates there, and starts or sends into its sessions.
 */
export type RemoteUses = "attachments" | "channels" | "chatFiles" | "config" | "gitReview" | "mcp" | "openIn" | "promptTemplates" | "sessions" | "tasks" | "viewPacks";

const iso = (ms: number) => new Date(ms).toISOString();
const same = (a: DeviceRef, b: DeviceRef) => a.account === b.account && a.device === b.device;

export class RemoteFeature extends Feature<RemoteUses> {
  private opts: RemoteOptions | null = null;
  /** The login this feature last connected for (a new key, server or name connects again). */
  private seen: Account | null = null;
  /** Remote started the team link itself (nothing had: tests), so it stops it too. */
  private ownsTeam = false;
  private link: DeviceLink | null = null;
  private incoming: PairRequest[] = [];
  private outgoing: PairRequest[] = [];
  /** What the server last said about each peer: online, and when it was last seen. */
  private presence = new Map<string, { online: boolean; lastSeen: number | null }>();
  private readonly answered = new CommandLog<{ kind: string; body: unknown }>();
  /** Commands being answered: the same id again waits for that answer instead of running twice. */
  private readonly inflight = new Map<string, Promise<Answer>>();
  /**
   * Session commands other features answer for a paired device (2026-11-15, first for 脉络's rt.tracks, gone with it in R5-23). They
   * register here instead of this feature calling them: a feature that already reaches sessions through 中转, with
   * sessions reaching this one, would close a ring from here (feature-deps.test.ts).
   */
  private readonly sessionKinds = new Map<string, SessionKind>();
  private readonly context: RemoteContext = {
    host: this.host,
    sessionKinds: this.sessionKinds,
    link: () => this.link,
    deviceName: () => this.device?.name ?? "授权的电脑",
    ownAccount: () => this.account?.name ?? null,
    inbox: () => this.inbox,
    peer: (ref, role) => {
      const p = this.pairs().find((x) => same(x, ref) && (!role || x.role === role));
      if (!p) return null;
      const pr = this.presence.get(`${ref.account}\n${ref.device}`);
      return { name: p.name, online: this.link?.state === "online" && !!pr?.online };
    },
    ownerPeers: () => this.pairs().filter((p) => p.role === "owner").map((p) => ({ account: p.account, device: p.device })),
    changed: () => this.changed(),
  };
  /** As A (2026-10-29 evening): pictures and files paired devices send along. */
  readonly inbox = new UploadInbox(this.context);
  /** Step 2 as A: the tasks this computer granted. */
  readonly grants = new RemoteGrants(this.context);
  /** Step 2 as B: the copies of tasks granted to this computer. */
  readonly copies = new RemoteCopies(this.context);
  /** Step 4 as A: tasks paired devices ask this computer to run. */
  readonly taskRequests = new TaskRequests(this.context, this.grants);
  /** Step 4 as B: tasks this computer asked paired devices to run. */
  /** 远程创建 as A (2026-10-29): what paired devices may pick creating a task here, and creating it. */
  readonly creates = new RemoteCreates(this.context, this.grants, this.taskRequests);
  /** 远程额度 (2026-11-06): as A, this computer's cached quota to its own account's devices; as B, what they pushed. */
  private readonly usageOut = new RemoteUsageSender(this.context, this.grants);
  readonly usage = new RemoteUsageCopies();
  readonly asks = new TaskAsks(this.context, (peer, kind, body, timeoutMs, offline) => this.copies.ask(peer, kind, body, timeoutMs, offline));

  /** R6-17（2026-12-15）：collab 已经通过 sessions 依赖 remote，由 Host 接上回调，避免循环依赖。 */
  onDecision?: (body: Record<string, unknown>) => { ok: true };
  squadSource?: { enabled: () => boolean; views: () => import("@amo-studio/protocol").SquadView[] };

  constructor(host: FeatureHost<RemoteUses>) {
    super(host);
    // 撤回 (R3-5, 2026-12-03): a device takes back a waiting message of the person's in a granted task's session. Said
    // here, not by the sessions feature: it is made before this one, and this one reaches it already.
    this.answerSession(REMOTE_KINDS.withdrawWaiting, async (sessionId, body) => (await this.f.sessions.withdrawWaiting(sessionId, body.itemId), { ok: true }), () => true);
  }

  private readonly onHostEvent = (e: HostEvent) => {
    try {
      this.grants.onHostEvent(e);
      this.creates.onHostEvent(e);
      if (e.type === "decision.upserted") {
        for (const p of this.pairs()) if (this.sharesDecisions(p)) this.grants.push(p, { type: "decisions", on: true });
      }
      if (e.type === "settings.updated" || (e.type === "desk.changed" && e.paths.includes("_amo/squads.json"))) this.squadsChanged();
    } catch (err) {
      console.log(`remote: ${String(err)}`);
    }
  };

  /**
   * Starts remote (host-process.ts with the Host's own environment); without it the page says remote is off. The team
   * link is started with the same options when nothing started it yet (tests start remote alone), and then stopped with
   * remote.
   */
  start(options: RemoteOptions = {}): void {
    if (this.opts) return;
    this.opts = options;
    this.seen = null;
    this.copies.onList = (peer, list) => this.asks.sync(peer, list.requests);
    // The catch-up progress (读条, 2026-11-01): only the state, not what paired devices may pick (changed() announces that).
    this.copies.onProgress = () => this.host.emit("event", { type: "remote.updated", remote: this.state(), seq: this.store.lastEventSeq() });
    this.usage.onChange = this.copies.onProgress;
    this.usageOut.start(options.usagePollMs);
    this.ownsTeam = !this.teamLink.started;
    this.teamLink.start(options);
    // Files fetched for copies that are gone (step 3).
    this.copies.files.sweep();
    this.copies.views.sweep();
    this.teamLink.on("account", this.onAccount);
    this.teamLink.on("device", this.onDevice);
    // The link read account.json before remote started: act on what it read (otherwise its first read tells).
    if (this.teamLink.loaded) this.onAccount();
    this.host.on("event", this.onHostEvent);
  }

  stop(): void {
    this.host.off("event", this.onHostEvent);
    this.teamLink.off("account", this.onAccount);
    this.teamLink.off("device", this.onDevice);
    this.creates.stop();
    this.usageOut.stop();
    this.link?.stop();
    this.link = null;
    this.opts = null;
    this.seen = null;
    if (this.ownsTeam) this.teamLink.stop();
    this.ownsTeam = false;
    this.incoming = [];
    this.outgoing = [];
    this.presence.clear();
  }

  /** The platform's login, while remote is started (stopped: none, as before the team link was its own). */
  private get account(): Account | null {
    return this.opts ? this.teamLink.account : null;
  }
  private get device(): Device | null {
    return this.teamLink.device;
  }

  // ---- what the team link read (the platform may change account.json or device.json while Studio runs)

  private readonly onAccount = (): void => {
    if (!this.opts) return;
    const a = this.teamLink.account;
    const before = this.seen;
    this.seen = a;
    if (!a) {
      this.link?.stop();
      this.link = null;
      this.incoming = [];
      this.outgoing = [];
    } else if (!before || before.server !== a.server || before.name !== a.name || before.key !== a.key || !this.link) {
      this.connect();
    }
    this.changed();
  };

  private readonly onDevice = (d: Device, { idChanged }: { idChanged: boolean }): void => {
    if (!this.opts) return;
    if (idChanged) this.connect();
    else this.link?.send({ type: "name", name: d.name });
    this.changed();
  };

  private connect(): void {
    this.link?.stop();
    this.link = null;
    this.presence.clear();
    const a = this.account;
    const d = this.device;
    if (!a || !d || !this.opts) return;
    if (!this.enabled()) {
      this.incoming = [];
      this.outgoing = [];
      return;
    }
    const link = new DeviceLink({
      server: a.server,
      key: a.key,
      device: d,
      ...(this.opts.heartbeatMs ? { heartbeatMs: this.opts.heartbeatMs } : {}),
      ...(this.opts.deadMs ? { deadMs: this.opts.deadMs } : {}),
      ...(this.opts.backoff ? { backoff: this.opts.backoff } : {}),
    });
    this.link = link;
    link.on("state", (s) => {
      if (this.link !== link) return;
      if (s !== "online") this.presence.clear();
      this.changed();
    });
    link.on("event", (e) => {
      if (this.link === link) void this.onEvent(e).catch((err: unknown) => console.log(`remote: ${String(err)}`));
    });
    link.start();
  }

  // ---- the server's events

  private async onEvent(e: DeviceEvent): Promise<void> {
    switch (e.type) {
      case "hello":
        // Everything again after a (re)connect: pairs, requests, who is online (what changed meanwhile left no event).
        await this.sync();
        // And the copies of what paired devices granted this computer (step 2): checked again from A, each of them.
        for (const p of this.pairs()) if (p.role === "guest" && this.presence.get(`${p.account}\n${p.device}`)?.online) void this.copies.syncPeer(p);
        return;
      case "pair-request":
        this.incoming = [...this.incoming.filter((r) => r.id !== e.request.id), e.request];
        break;
      case "pair-request-closed":
        this.incoming = this.incoming.filter((r) => r.id !== e.requestId);
        break;
      case "pair-answered":
        await this.sync();
        return;
      case "unpaired":
        this.savePairs(this.pairs().filter((p) => !same(p, e.peer)));
        break;
      case "presence": {
        const key = `${e.peer.account}\n${e.peer.device}`;
        const wasOnline = !!this.presence.get(key)?.online;
        this.presence.set(key, { online: e.online, lastSeen: e.online ? Date.now() : e.ago === null ? null : Date.now() - e.ago });
        const pairs = this.pairs();
        if (pairs.some((p) => same(p, e.peer) && p.name !== e.peer.name)) {
          this.savePairs(pairs.map((p) => (same(p, e.peer) ? { ...p, name: e.peer.name } : p)));
          this.grants.rename(e.peer, e.peer.name);
          this.copies.rename(e.peer, e.peer.name);
        }
        // A device that granted this computer tasks is back: what it did meanwhile comes over (step 2).
        if (e.online && !wasOnline && pairs.some((p) => same(p, e.peer) && p.role === "guest")) void this.copies.syncPeer(e.peer);
        break;
      }
      case "relay":
        this.onFrame(e);
        return;
      default:
        return;
    }
    this.changed();
  }

  /**
   * A frame from a paired device: 测试连接's ping, a command about a task granted to it (step 2, answered once per id:
   * the same id again gets the same answer, also while the first is still being worked out), or what a device that
   * granted this computer a task pushes (no answer).
   */
  private onFrame(f: RelayFrameIn): void {
    // An answer that came after its wait ended: nothing waits for it, and answering it would start an endless echo.
    if (f.re) return;
    if (f.kind === REMOTE_KINDS.push) {
      if (!this.pairs().some((p) => same(p, f.from) && p.role === "guest")) return;
      const push = f.body as RemotePush | null;
      if (push && push.type === "request") this.asks.apply(f.from, push.request);
      // 2026-10-30: the new-task page showing that device takes it as it is (ui/src/newtask/RemoteDraft.tsx).
      else if (push && push.type === "catalog") {
        const key = `${f.from.account}\n${f.from.device}`;
        // What it lets this computer pick changed: its model lists say so (`locked`), so they are asked before shown again.
        if (this.catalogPick.has(key) && this.catalogPick.get(key) !== push.catalog.pickModel) this.copies.modelLists.clear();
        this.catalogPick.set(key, push.catalog.pickModel);
        this.host.emit("event", { type: "remote.catalog", account: f.from.account, device: f.from.device, catalog: push.catalog, seq: this.store.lastEventSeq() });
      }
      // 远程额度 (2026-11-06): what that device has read of its quota.
      else if (push && push.type === "usage") this.usage.receive(f.from, push);
      else this.copies.apply(f.from, f.body);
      return;
    }
    const reply = (answer: Answer) => this.link?.send({ type: "relay", to: f.from, id: `r_${f.id}`.slice(0, 64), kind: answer.kind, re: f.id, body: answer.body });
    // R6-17（2026-12-15）：在命令去重之前重查授权，待答卡的内容不进重放记录。
    if (f.kind === REMOTE_KINDS.decisions || f.kind === REMOTE_KINDS.decisionAnswer || f.kind === REMOTE_KINDS.squads) {
      if (!this.decisionShare(f.from)) return void reply({ kind: "error", body: { code: "read_only", message: "这台电脑没有向你开放小队和决策卡" } });
      if (f.kind !== REMOTE_KINDS.decisionAnswer) return void this.answerFrame(f).then(reply);
    }
    const before = this.answered.get(f.from, f.id);
    if (before) return void reply(before);
    const key = `${f.from.account}\n${f.from.device}\n${f.id}`;
    const running = this.inflight.get(key);
    if (running) return void running.then(reply);
    const work = this.answerFrame(f).then((answer) => {
      this.answered.remember(f.from, f.id, answer);
      this.inflight.delete(key);
      return answer;
    });
    this.inflight.set(key, work);
    void work.then(reply);
  }

  private async answerFrame(f: RelayFrameIn): Promise<Answer> {
    // The server forwards between devices it has as paired; this computer's own list has the last word.
    if (!this.pairs().some((p) => same(p, f.from))) return { kind: "error", body: { code: "not_paired", message: "对方那边已经没有这个配对了" } };
    if (f.kind === "ping") return { kind: "pong", body: { at: Date.now() } };
    // 远程额度: a device asking for its list or a task (back, restarted, or a new copy) hears the quota again.
    if (f.kind === REMOTE_KINDS.list || f.kind === REMOTE_KINDS.task) this.usageOut.again(f.from);
    const body = f.body && typeof f.body === "object" ? (f.body as Record<string, unknown>) : {};
    const failed = (err: unknown): Answer =>
      err instanceof HostError ? { kind: "error", body: { code: err.code, message: err.message } } : { kind: "error", body: { code: "runtime_error", message: err instanceof Error ? err.message : String(err) } };
    const said = (run: () => unknown): Answer => {
      try {
        return { kind: REMOTE_KINDS.ok, body: run() };
      } catch (err) {
        return failed(err);
      }
    };
    if (f.kind === REMOTE_KINDS.decisions) return said(() => decisionPage(this.store, body.after));
    if (f.kind === REMOTE_KINDS.squads) return said(() => {
      if (!this.squadSource?.enabled()) throw new HostError("read_only", "这台电脑没有开启工作台");
      return squadPage(this.squadSource.views(), body);
    });
    if (f.kind === REMOTE_KINDS.decisionAnswer && this.onDecision) return said(() => this.onDecision!(body));
    // 远程创建 (2026-10-29): what the device may pick, and the task made here now.
    if (f.kind === REMOTE_KINDS.catalog) return said(() => this.creates.serveCatalog(f.from));
    if (f.kind === REMOTE_KINDS.createTemplates) return said(() => ({ templates: this.creates.templates(f.from, body.workspaceId) }));
    if (f.kind === REMOTE_KINDS.createMcp) return said(() => this.creates.mcp(f.from, body));
    // 远程选型号 (R6-35): without a task, the models for a task created here; with one, the grant's (grants.ts).
    if (f.kind === REMOTE_KINDS.choices && body.taskId === undefined) return this.creates.choices(f.from, body).then((c): Answer => ({ kind: REMOTE_KINDS.ok, body: c }), failed);
    if (f.kind === REMOTE_KINDS.upload) return said(() => this.inbox.receive(f.from, body));
    if (f.kind === REMOTE_KINDS.create) return this.creates.create(f.from, body).then((made): Answer => ({ kind: REMOTE_KINDS.ok, body: made }), failed);
    // Step 4: a request for a task, or taking one back.
    if (f.kind === REMOTE_KINDS.request) return said(() => ({ request: this.taskRequests.receive(f.from, body) }));
    if (f.kind === REMOTE_KINDS.withdraw) return said(() => (this.taskRequests.withdraw(f.from, body.requestId), { ok: true }));
    if (f.kind === REMOTE_KINDS.list) {
      const answer = await this.grants.serve(f.from, f.kind, f.body);
      if (answer.kind === REMOTE_KINDS.ok) {
        const list = answer.body as RemoteListAnswer;
        list.requests = this.taskRequests.of(f.from);
        list.decisionShare = this.decisionShare(f.from);
        list.squadShare = list.decisionShare && !!this.squadSource?.enabled();
      }
      return answer;
    }
    if (f.kind.startsWith("rt.")) return this.grants.serve(f.from, f.kind, f.body);
    return { kind: "error", body: { code: "unknown_kind", message: `对方的 Studio 不认识「${f.kind}」，可能版本不同` } };
  }

  /** Pairs and requests from the server, brought in line with this computer's record. */
  private async sync(): Promise<void> {
    const d = this.device;
    if (!d || !this.account) return;
    // Unpairings the server missed go first, so they do not come back as guest pairs below.
    const unpairs = this.pendingUnpairs();
    for (const u of unpairs) {
      try {
        await this.call("POST", "/api/devices/unpair", { device: d.id, peerAccount: u.account, peerDevice: u.device });
        this.setPendingUnpairs(this.pendingUnpairs().filter((x) => !same(x, u)));
      } catch {
        return;
      }
    }
    const [{ pairs: server }, requests] = await Promise.all([
      this.call<{ pairs: PeerView[] }>("GET", `/api/devices/pairs?device=${encodeURIComponent(d.id)}`),
      this.call<{ incoming: PairRequest[]; outgoing: PairRequest[] }>("GET", `/api/devices/pair?device=${encodeURIComponent(d.id)}`),
    ]);
    const local = this.pairs();
    const next: StoredPair[] = [];
    for (const p of local) {
      const there = server.find((s) => same(s.peer, p) && s.role === p.role);
      // Gone from the server: the other side ended it while this one was away.
      if (there) next.push({ ...p, name: there.peer.name });
    }
    for (const s of server) {
      if (next.some((p) => same(p, s.peer) && p.role === s.role)) continue;
      if (s.role === "guest") next.push({ account: s.peer.account, device: s.peer.device, name: s.peer.name, role: "guest", pairedAt: iso(s.pairedAt) });
      // An owner pair this computer has no record of (its data was reset, or the answer got lost): not allowed any more.
      else void this.call("POST", "/api/devices/unpair", { device: d.id, peerAccount: s.peer.account, peerDevice: s.peer.device }).catch(() => undefined);
    }
    this.savePairs(next);
    this.presence.clear();
    for (const s of server) this.presence.set(`${s.peer.account}\n${s.peer.device}`, { online: s.online, lastSeen: s.online ? Date.now() : s.ago === null ? null : Date.now() - s.ago });
    this.incoming = requests.incoming;
    // An allowed request is now a pair: put the answer away.
    this.outgoing = requests.outgoing.filter((r) => r.state !== "allowed");
    for (const r of requests.outgoing.filter((x) => x.state === "allowed")) void this.call("DELETE", `/api/devices/pair/${encodeURIComponent(r.id)}?device=${encodeURIComponent(d.id)}`).catch(() => undefined);
    this.changed();
  }

  // ---- the team server's HTTP side

  private async call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const a = this.account;
    if (!a) throw new HostError("bad_request", "在 AMO 平台里登录后才能用远程功能");
    let res: Response;
    try {
      res = await fetch(`${a.server}${path}`, {
        method,
        headers: { authorization: `Bearer ${a.key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new HostError("runtime_error", `连不上团队服务器 ${serverLabel(a.server)}`);
    }
    const data = (await res.json().catch(() => null)) as { message?: unknown } | null;
    if (!res.ok) {
      if (res.status === 404 && !data?.message) throw new HostError("runtime_error", "团队服务器上的中转服务还没有更新，不支持远程会话");
      const message = typeof data?.message === "string" && data.message ? data.message : `团队服务器回了 ${res.status}`;
      throw new HostError(res.status < 500 ? (res.status === 404 ? "not_found" : res.status === 409 ? "conflict" : "bad_request") : "runtime_error", message);
    }
    return data as T;
  }

  private named() {
    const d = this.device;
    if (!d) throw new HostError("runtime_error", "这台电脑还没有设备编号（device.json 写不进去）");
    return { device: d.id, deviceName: d.name };
  }

  // ---- what the remote page (顶栏「远程」) and Focus do

  pairs(): StoredPair[] {
    const raw = this.store.getKv(PAIRS_KEY)?.value;
    try {
      const list = raw ? (JSON.parse(raw) as StoredPair[]) : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  /** A pairing that ends takes its grants with it (this computer as A) and revokes its copies (as B). */
  private savePairs(list: StoredPair[]): void {
    const before = this.pairs();
    this.store.setKv(PAIRS_KEY, JSON.stringify(list));
    for (const p of before) {
      if (list.some((x) => same(x, p) && x.role === p.role)) continue;
      if (p.role === "owner") {
        this.grants.dropPeer(p);
        this.taskRequests.dropPeer(p);
        // Paired again later, it starts unticked.
        if (this.usageOut.shared().some((d) => same(d, p))) this.usageOut.setShared(p, false);
      } else {
        this.copies.revokePeer(p, "配对已解除");
        this.usage.forget(p);
        this.asks.dropPeer(p);
      }
    }
  }

  private pendingUnpairs(): DeviceRef[] {
    try {
      const v = JSON.parse(this.store.getKv(UNPAIRS_KEY)?.value ?? "[]") as DeviceRef[];
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  private setPendingUnpairs(list: DeviceRef[]): void {
    this.store.setKv(UNPAIRS_KEY, JSON.stringify(list));
  }

  // ---- 2026-10-30: the switch

  /** Remote is on for the account logged in now. */
  enabled(): boolean {
    const a = this.account;
    if (!a) return false;
    try {
      const v = JSON.parse(this.store.getKv(ENABLED_KEY)?.value ?? "null") as { server?: unknown; name?: unknown } | null;
      return !!v && v.server === a.server && v.name === a.name;
    } catch {
      return false;
    }
  }

  /** Turns remote on (needs the platform's login; waits for a read of account.json under way) or off. */
  async setEnabled(on: boolean): Promise<RemoteState> {
    if (!this.opts) throw new HostError("bad_request", "这个 Host 没有开远程功能");
    await this.teamLink.settled();
    if (on) {
      const a = this.account;
      if (!a) throw new HostError("bad_request", "在 AMO 平台里登录后才能打开远程功能");
      this.store.setKv(ENABLED_KEY, JSON.stringify({ server: a.server, name: a.name }));
      if (!this.link) this.connect();
    } else {
      this.store.setKv(ENABLED_KEY, "null");
      this.link?.stop();
      this.link = null;
      this.incoming = [];
      this.outgoing = [];
      this.presence.clear();
    }
    this.changed();
    return this.state();
  }

  state(): RemoteState {
    // Not started (the Reviewer, tests): nothing of %APPDATA%\AMO is read.
    const started = !!this.opts;
    const info = this.account;
    const link = this.link;
    const enabled = this.enabled();
    const connection: RemoteConnection = !started
      ? { state: "off", message: null, retryAt: null, since: null }
      : !this.account
        ? { state: "no-account", message: null, retryAt: null, since: null }
        : !enabled
          ? { state: "disabled", message: null, retryAt: null, since: null }
          : link
          ? { state: link.state, message: link.message, retryAt: link.retryAt ? iso(link.retryAt) : null, since: link.since ? iso(link.since) : null }
          : { state: "connecting", message: null, retryAt: null, since: null };
    const online = connection.state === "online";
    const peers: RemotePeer[] = this.pairs().map((p) => {
      const pr = this.presence.get(`${p.account}\n${p.device}`);
      const { decisionServer, ...peer } = p;
      return { ...peer, ...(decisionServer && this.sharesDecisions(p) ? { decisionShare: true } : {}), online: online ? (pr?.online ?? false) : null, lastSeen: pr?.lastSeen ? iso(pr.lastSeen) : null };
    });
    const incoming: RemoteIncomingRequest[] = this.incoming.map((r) => ({ id: r.id, account: r.from.account, device: r.from.device, name: r.from.name, createdAt: iso(r.createdAt), expiresAt: iso(r.expiresAt) }));
    const outgoing: RemoteOutgoingRequest[] = this.outgoing.map((r) => ({ id: r.id, to: r.to, ...(r.toDevice ? { toDevice: { device: r.toDevice.device, name: r.toDevice.name } } : {}), state: r.state === "refused" ? "refused" : "pending", answeredBy: r.answeredBy?.name ?? null, createdAt: iso(r.createdAt), expiresAt: iso(r.expiresAt) }));
    return {
      enabled,
      device: this.device,
      account: info ? { server: info.server, name: info.name } : null,
      connection,
      peers,
      incoming,
      outgoing,
      grants: this.grants.list(),
      allowed: this.grants.allowed(),
      taskRequests: this.taskRequests.pending(),
      asks: this.asks.list(),
      allowedProjects: this.creates.allowedProjects(),
      security: this.creates.security(),
      syncing: this.copies.syncState(),
      usage: this.usage.list(),
      usageShare: this.usageOut.shared(),
    };
  }

  private changed(): void {
    // Not kept in the event log: windows read GET /api/remote when they open (like item.delta, emitted as it is).
    this.host.emit("event", { type: "remote.updated", remote: this.state(), seq: this.store.lastEventSeq() });
    // 远程设置, this computer's name, a device back online: what paired devices may pick here may have changed too.
    this.creates.announce();
  }

  private requireStarted(): void {
    if (!this.opts) throw new HostError("bad_request", "这个 Host 没有开远程功能");
    if (!this.account) throw new HostError("bad_request", "在 AMO 平台里登录后才能用远程功能");
    if (!this.enabled()) throw new HostError("bad_request", "远程功能没有打开：在顶栏的「远程」里打开");
  }

  rename(name: string): RemoteState {
    if (!this.opts) throw new HostError("bad_request", "这个 Host 没有开远程功能");
    const device = this.teamLink.rename(name);
    this.link?.send({ type: "name", name: device.name });
    this.changed();
    return this.state();
  }

  /** Asks an account to pair — or (`device`, the pair dialog) only that device of it, picked from its online devices. */
  async requestPair(accountValue: string, device?: string): Promise<RemoteState> {
    this.requireStarted();
    const to = accountValue.trim();
    if (!to) throw new HostError("bad_request", "先填对方的账号名");
    const { request } = await this.call<{ request: PairRequest }>("POST", "/api/devices/pair", { ...this.named(), to, ...(device ? { toDevice: device } : {}) });
    // One request per account and device asked (an older team server leaves toDevice out: per account).
    const target = (r: PairRequest) => `${r.to}\n${r.toDevice?.device ?? ""}`;
    this.outgoing = [...this.outgoing.filter((r) => r.id !== request.id && target(r) !== target(request)), request];
    this.changed();
    return this.state();
  }

  /**
   * The pair dialog (2026-10-29): this account's other devices connected to the team server now. An older relay service
   * has no such list: `supported: false`, and the dialog offers pairing by account name only.
   */
  async onlineDevices(): Promise<RemoteOnlineDevices> {
    this.requireStarted();
    if (this.link?.state !== "online") throw new HostError("runtime_error", "这台电脑没有连上团队服务器，列不出在线的设备");
    const d = this.named();
    try {
      const { devices } = await this.call<{ devices: OnlineDevice[] }>("GET", `/api/devices/online?device=${encodeURIComponent(d.device)}`);
      return { devices: devices.map((x) => ({ device: x.device, name: x.name, since: iso(x.since) })), supported: true };
    } catch (err) {
      if (err instanceof HostError && err.code === "not_found") return { devices: [], supported: false };
      throw err;
    }
  }

  async answer(id: string, allow: boolean): Promise<RemoteState> {
    this.requireStarted();
    try {
      const r = await this.call<{ request: PairRequest; pair: PeerView | null }>("POST", `/api/devices/pair/${encodeURIComponent(id)}/answer`, { ...this.named(), allow });
      if (allow && r.pair) {
        const p = r.pair;
        this.savePairs([...this.pairs().filter((x) => !(same(x, p.peer) && x.role === "owner")), { account: p.peer.account, device: p.peer.device, name: p.peer.name, role: "owner", pairedAt: iso(p.pairedAt) }]);
        this.presence.set(`${p.peer.account}\n${p.peer.device}`, { online: p.online, lastSeen: p.online ? Date.now() : p.ago === null ? null : Date.now() - p.ago });
        // One more of the own account's devices (2026-10-31): it sees the tasks the others were granted.
        this.grants.shareWith(p.peer);
      }
    } finally {
      // Answered here, elsewhere, or gone: either way it is no longer waiting on this computer.
      this.incoming = this.incoming.filter((r) => r.id !== id);
      this.changed();
    }
    return this.state();
  }

  async dismiss(id: string): Promise<RemoteState> {
    this.requireStarted();
    const d = this.named();
    try {
      await this.call("DELETE", `/api/devices/pair/${encodeURIComponent(id)}?device=${encodeURIComponent(d.device)}`);
    } catch (err) {
      if (!(err instanceof HostError && err.code === "not_found")) throw err;
    }
    this.outgoing = this.outgoing.filter((r) => r.id !== id);
    this.changed();
    return this.state();
  }

  /** Ends the pairing: forgotten here at once (this computer decides), the server and the peer told now or after the next connect. */
  async unpair(peer: DeviceRef): Promise<RemoteState> {
    this.requireStarted();
    const d = this.named();
    this.savePairs(this.pairs().filter((p) => !same(p, peer)));
    this.presence.delete(`${peer.account}\n${peer.device}`);
    try {
      await this.call("POST", "/api/devices/unpair", { device: d.device, peerAccount: peer.account, peerDevice: peer.device });
    } catch {
      this.setPendingUnpairs([...this.pendingUnpairs().filter((x) => !same(x, peer)), { account: peer.account, device: peer.device }]);
    }
    this.changed();
    return this.state();
  }

  /** 测试连接: ping → pong through the server; how long it took, or why it did not come back. */
  async ping(peer: DeviceRef): Promise<RemotePingResult> {
    this.requireStarted();
    if (!this.pairs().some((p) => same(p, peer))) throw new HostError("not_found", "没有和这台设备配对");
    const link = this.link;
    if (!link || link.state !== "online") return { ok: false, ms: null, message: "这台电脑没有连上团队服务器" };
    const t0 = performance.now();
    try {
      const answer = await link.request(peer, "ping", { at: Date.now() }, this.opts?.pingTimeoutMs ?? 10_000);
      const ms = Math.max(1, Math.round(performance.now() - t0));
      if (answer.kind === "pong") return { ok: true, ms, message: `对方在线，往返 ${ms} 毫秒` };
      const why = (answer.body as { message?: unknown } | undefined)?.message;
      return { ok: false, ms, message: typeof why === "string" ? why : "对方回了一个错误" };
    } catch (err) {
      if (err instanceof CommandError) return { ok: false, ms: null, message: err.code === "offline" ? "对方现在不在线" : err.code === "not_paired" ? "服务器上已经没有这对配对" : err.message };
      throw err;
    }
  }

  reconnect(): RemoteState {
    if (this.opts && !this.account) void this.teamLink.reload();
    else if (!this.enabled()) return this.state();
    else if (this.link && this.link.state !== "online" && this.link.state !== "connecting") {
      this.link.retryNow();
    }
    return this.state();
  }

  // ---- step 2: granting tasks (this computer as A)

  grant(taskId: Id, peer: DeviceRef): RemoteState {
    this.requireStarted();
    this.grants.grant(taskId, peer);
    return this.state();
  }

  revoke(taskId: Id, peer: DeviceRef): RemoteState {
    if (!this.grants.revoke(taskId, peer, "授权已收回")) throw new HostError("not_found", "这个任务没有授权给这台设备");
    return this.state();
  }

  setAllowed(body: unknown): RemoteState {
    this.grants.setAllowed(body);
    return this.state();
  }

  setAllowedProjects(body: unknown): RemoteState {
    this.creates.setAllowedProjects(body);
    return this.state();
  }

  setSecurity(body: unknown): RemoteState {
    this.creates.setSecurity(body);
    return this.state();
  }

  /**
   * 远程额度 (2026-11-06, the user): whether a paired device of another account sees this computer's quota on its
   * copies' pages (off by default; a device of this account always does). Off: it drops what it had at once.
   */
  setUsageShare(to: DeviceRef, on: boolean): RemoteState {
    const p = this.pairs().find((x) => same(x, to) && x.role === "owner");
    if (!p) throw new HostError("not_found", "没有和这台设备配对（要这台电脑允许过它）");
    if (this.account && p.account === this.account.name) throw new HostError("bad_request", "同一个账号的设备默认就能看额度，不用设置");
    this.usageOut.setShared(to, on);
    this.changed();
    return this.state();
  }

  private sharesDecisions(p: StoredPair): boolean {
    const a = this.account;
    return !!a && p.role === "owner" && p.account === a.name && p.decisionServer === a.server;
  }

  private decisionShare(peer: DeviceRef): boolean {
    return this.pairs().some((p) => same(p, peer) && this.sharesDecisions(p));
  }

  squadsChanged(): void {
    if (!this.link) return;
    for (const p of this.pairs()) if (this.sharesDecisions(p)) this.grants.push(p, { type: "squads", on: !!this.squadSource?.enabled() });
  }

  setDecisionShare(peer: DeviceRef, on: boolean): RemoteState {
    const account = this.account;
    if (!account || peer.account !== account.name) throw new HostError("bad_request", "只能给同账号的设备开放决策卡");
    const pairs = this.pairs();
    const p = pairs.find((x) => x.role === "owner" && same(x, peer));
    if (!p) throw new HostError("not_found", "这台电脑没有允许过该设备配对");
    if (on) p.decisionServer = account.server;
    else delete p.decisionServer;
    this.savePairs(pairs);
    this.grants.push(p, { type: "decisions", on });
    this.grants.push(p, { type: "squads", on: on && !!this.squadSource?.enabled() });
    this.changed();
    return this.state();
  }

  // ---- 远程创建 as B (plans/done/remote-page-and-new-task.md 4.1, 2026-10-29): the new-task page's 「在别的设备上」

  /** A device that allowed this computer, online now: who it is (for what is said). */
  private creatable(peer: DeviceRef): { name: string } {
    this.requireStarted();
    if (this.link?.state !== "online") throw new HostError("runtime_error", "这台电脑没有连上团队服务器，回来后再试");
    const p = this.context.peer(peer, "guest");
    if (!p) throw new HostError("bad_request", "只能在允许了这台电脑配对的设备上建任务（在顶栏的「远程」里配对）");
    if (!p.online) throw new HostError("runtime_error", `${p.name} 不在线：要它开着 Studio、连上团队服务器才能在它上面建任务`);
    return p;
  }

  /** What the device lets this computer pick (its topics, allowed projects and models). */
  async catalog(peer: DeviceRef): Promise<RemoteCatalog> {
    const p = this.creatable(peer);
    const c = await this.copies.ask<RemoteCatalog>(peer, REMOTE_KINDS.catalog, {}, 30_000, `${p.name} 不在线`);
    this.catalogPick.set(`${peer.account}\n${peer.device}`, c.pickModel);
    return c;
  }

  /** 远程选型号 (R6-35): whether each device's last catalog took a model picked here (an older one says nothing). */
  private readonly catalogPick = new Map<string, RemoteCatalog["pickModel"]>();

  /** 远程选型号 (R6-35): the models of one of the device's channels (A's id) for a task created there. */
  async catalogChoices(peer: DeviceRef, profileId: Id): Promise<RemoteChoices> {
    const p = this.creatable(peer);
    // Its own key: asked without a task, A answers for 远端允许的模型 only.
    return this.copies.modelLists.get(`catalog\n${peer.account}\n${peer.device}\n${profileId}`, () => this.copies.ask<RemoteChoices>(peer, REMOTE_KINDS.choices, { profileId }, 30_000, `${p.name} 不在线`));
  }

  /** The device's templates for a task created there in that project (null: the common folder); 问题 #1. */
  async catalogTemplates(peer: DeviceRef, workspaceId: Id | null): Promise<PromptTemplate[]> {
    const p = this.creatable(peer);
    const answer = await this.copies.ask<{ templates?: PromptTemplate[] }>(peer, REMOTE_KINDS.createTemplates, { workspaceId }, 30_000, `${p.name} 不在线`);
    return Array.isArray(answer.templates) ? answer.templates : [];
  }

  /** 远程选 MCP (2026-11-17): the device's MCP servers for a task created there in that project on that model (A's ids). */
  async catalogMcp(peer: DeviceRef, workspaceId: Id | null, profileId: Id): Promise<RemoteMcpList> {
    const p = this.creatable(peer);
    return this.copies.ask<RemoteMcpList>(peer, REMOTE_KINDS.createMcp, { workspaceId, profileId }, 30_000, `${p.name} 不在线`);
  }

  /**
   * Creates a task on the device (granted to this computer, its session started there) and answers once the copy is
   * here — it comes with the grant; asked for directly when it has not come after a while — or says it follows.
   */
  async create(peer: DeviceRef, body: Record<string, unknown>): Promise<RemoteCreateResult> {
    const p = this.creatable(peer);
    // Pictures and files go first (2026-10-29 evening); A writes the 引用文件 block again with its own paths.
    const images = Array.isArray(body.attachments) && body.attachments.length ? this.host.sessions.images(body.attachments as Id[]) : [];
    const along = await sendAlong((pr, kind, b, ms, off) => this.copies.ask(pr, kind, b, ms, off), peer, p.name, typeof body.text === "string" ? body.text : "", images);
    // 远程选型号 (R6-35): never quietly left out — an older device would start on its default while this one said otherwise.
    const pick = pickOf(body.pick && typeof body.pick === "object" ? (body.pick as NewSessionInput["options"]) : undefined);
    if (pick) {
      const key = `${peer.account}\n${peer.device}`;
      if (!this.catalogPick.has(key)) await this.catalog(peer);
      const on = this.catalogPick.get(key);
      if (on !== "on") throw new HostError("bad_request", on === "off" ? `${p.name} 的远程设置没有允许这台电脑选型号和思考强度` : `${p.name} 上的 Studio 版本旧，不能从这台电脑选型号和思考强度：要更新到 ${REMOTE_PICK_MODEL_SINCE} 或更新的版本`);
    }
    const ask = { title: typeof body.title === "string" ? body.title : "", text: along.text, topicId: body.topicId ?? null, workspaceId: body.workspaceId ?? null, profileId: body.profileId, ...(along.uploads.length ? { uploads: along.uploads } : {}), ...(mcpChoices(body.mcp) ? { mcp: mcpChoices(body.mcp) } : {}), ...(pick ? { pick } : {}) };
    // Starting the session takes longest (as rt.start).
    const made = await this.copies.ask<RemoteCreateAnswer>(peer, REMOTE_KINDS.create, ask, 90_000, `${p.name} 不在线，任务没建`);
    // 安全 (2026-10-29): it waits for a yes there — kept with this computer's requests (撤回 there too).
    if (made.waiting || !made.taskId) {
      if (made.waiting) this.asks.apply(peer, made.waiting);
      return { ...made, taskId: null, copied: false };
    }
    const taskId = made.taskId;
    const here = () => !!this.store.getTask(taskId)?.remote;
    const end = Date.now() + 5000;
    while (!here() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    if (!here()) await this.copies.syncTask(peer, taskId).catch(() => undefined);
    return { ...made, copied: here() };
  }

  // ---- step 4: requests for tasks

  /** As B: asks a device that allowed this computer to run a task (while it is online). */
  async sendAsk(peer: DeviceRef, title: unknown, text: unknown): Promise<RemoteState> {
    this.requireStarted();
    if (this.link?.state !== "online") throw new HostError("runtime_error", "这台电脑没有连上团队服务器，请求发不出去");
    await this.asks.send(peer, title, text);
    return this.state();
  }

  /** As B: takes a request back, or puts an answer away. */
  async withdrawAsk(id: string): Promise<RemoteState> {
    this.requireStarted();
    await this.asks.withdraw(id);
    return this.state();
  }

  /** As A: allows a request — the task made, granted, its session started. */
  async acceptRequest(id: string, input: unknown): Promise<RemoteState> {
    this.requireStarted();
    await this.taskRequests.accept(id, (input ?? {}) as RemoteAcceptInput);
    return this.state();
  }

  /** As A: refuses a request. */
  refuseRequest(id: string, reason: unknown): RemoteState {
    this.requireStarted();
    this.taskRequests.refuse(id, reason);
    return this.state();
  }

  // ---- step 2: copies of granted tasks (this computer as B)

  /** The models copies run on, as hidden profiles of this Host (only their names are used). */
  copyProfiles(): ModelProfile[] {
    return this.copies.profiles();
  }

  startCopySession(task: Task, input: NewSessionInput, by?: MessageSender): Promise<Session> {
    return this.copies.start(task, input, by);
  }

  /**
   * As A: `kind` (an rt.… name of protocol's REMOTE_KINDS) about a session of a granted task is answered by `handle`,
   * after the grant is checked; `write` tells the asks that change the session (refused once it is archived). B hears
   * of it with the task (RemoteTaskSnapshot.kinds).
   */
  answerSession(kind: string, handle: SessionKind["handle"], write: SessionKind["write"] = () => false): void {
    this.sessionKinds.set(kind, { handle, write });
  }

  /** As B: the same ask about a copy's session, sent to the computer it runs on. `old`: what to say when that one does not answer it. */
  askCopy<T>(sessionId: Id, kind: string, body: Record<string, unknown>, old: (name: string) => string): Promise<T> {
    return this.copies.askSession<T>(sessionId, kind, body, old);
  }

  /** 远程分支 (2026-11-12): a copy's session is forked on the computer it runs on. */
  forkCopyTurns(sessionId: Id): Promise<ForkTurn[]> {
    return this.copies.forkTurns(sessionId);
  }

  forkCopy(sessionId: Id, body: ForkRequest): Promise<Session> {
    return this.copies.fork(sessionId, body);
  }

  /** 拖拽排序 (2026-11-17): a copy's sessions are put in order on the computer the task runs on. */
  orderCopy(task: Task, order: Id[]): Promise<Session[]> {
    return this.copies.order(task, order);
  }

  renameCopy(task: Task, title: string): Promise<Task> {
    return this.copies.renameTask(task, title);
  }

  dropCopy(task: Task): void {
    this.copies.drop(task);
  }

  /** Step 3: a file of a remote task's copy, fetched from the computer it runs on and kept here. */
  async fetchFile(taskId: Id, path: string, cwd?: string, fetchId?: string): Promise<RemoteFetchedFile> {
    if (!this.store.getTask(taskId)?.remote) throw new HostError("not_found", "这不是远程任务");
    return this.copies.files.fetch(taskId, path, cwd, fetchId);
  }

  /**
   * 远程 Reviewer (plans/done/remote-reviewer.md, 2026-11-02): what a remote task's Reviewer window asks its Host for, under
   * /api/remote/view/<task>/<the route it would ask>. Reads go to the computer the task runs on (rt.view; kept here);
   * a picture by rt.file as any remote file; tools of this computer (VS Code, Explorer) are not offered.
   */
  async view(taskId: Id, method: string, path: string, query: URLSearchParams, body: unknown): Promise<unknown> {
    const task = this.store.getTask(taskId);
    if (!task?.remote) throw new HostError("not_found", "这不是远程任务");
    if (method === "GET" && path === "/api/fs/raw") {
      const p = query.get("path") ?? "";
      const f = await this.copies.files.fetch(taskId, underTaskFolder(p) !== null || isAbsolute(p) ? p : `${REMOTE_TASK_FOLDER}/${p.replace(/\\/g, "/")}`);
      const mime = PREVIEW_IMAGE_TYPES[extname(f.path).toLowerCase()];
      if (!mime) throw new HostError("bad_request", "only images are served");
      return new FileReply(f.path, mime, { fresh: true, whole: true });
    }
    if (method === "GET" && path === "/api/open-in/apps") return { vscode: false };
    // Comments stay on this computer (step 3): written, copied and sent from the copy's own list.
    if (this.copies.comments.handles(method, path)) return this.copies.comments.answer(task, method, path, body);
    if (method !== "GET" && method !== "POST") throw new HostError("read_only", `这是 ${task.remote.name} 上的远程任务：这一项不能在这台电脑上做`);
    return this.copies.views.read(taskId, method, path, Object.fromEntries(query), body);
  }

  /** Step 3: an image a remote page loads (GET /api/remote/files/<key>/<rel>). */
  serveFile(key: string, rel: string): Promise<{ path: string; mime: string }> {
    return this.copies.files.serve(key, rel);
  }

  /**
   * What a copy takes from this computer's own API (B's Host refuses the rest, 「B 能看到什么」): reading it, a message,
   * an answer to an approval or question, 打断, a new session, a branch (2026-11-12), renaming the task or a session and
   * archiving or restoring a session (on A), and archiving the task (which deletes the copy). Changing the task's column, topic or 说明, a session's model, a terminal… are
   * A's to do. Each route that a copy takes says so where it is declared (`remoteCopy`, http/route.ts; 2026-11-05, it
   * was a list here that every new route had to be added to); a write to a task or session that does not say is refused.
   */
  guardRoute(route: Pick<Route, "method" | "path" | "remoteCopy">, params: Record<string, string>): void {
    const id = params.id;
    if (!id || route.method === "GET" || route.remoteCopy) return;
    const task = route.path.startsWith("/api/tasks/:id") ? this.store.getTask(id) : route.path.startsWith("/api/sessions/:id") ? this.sessionTask(id) : undefined;
    if (!task?.remote) return;
    throw new HostError("read_only", `这是 ${task.remote.name} 上的远程任务：这一项要在那台电脑上操作`);
  }

  private sessionTask(sessionId: Id): Task | undefined {
    const s = this.store.getSession(sessionId);
    return s?.taskId ? this.store.getTask(s.taskId) : undefined;
  }
}
