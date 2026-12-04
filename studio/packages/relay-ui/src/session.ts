import { useEffect, useState, useSyncExternalStore } from "react";
import { shell } from "./env.js";
import { DEFAULT_SETTINGS, RelayClient, RelayClientError, TICK_MS, type BoardLock, type BoardOpRecord, type BoardPresence, type CoworkClientFrame, type CoworkDelivery, type CoworkDraft, type CoworkEvent, type CoworkListItem, type Matter, type PendingList, type Receipt, type Member, type Message, type RelayEvent, type TaskView, type TeamSettings, type ThreadView, type Transfer } from "./shared.js";

// One login: the client with its key, the thread list, the people, the team's tasks and settings, kept current by /ws (reconnecting, and
// reloading what it missed). Views subscribe; a thread view also hears each new message. The service ticks every
// TICK_MS; nothing heard for longer than DEAD_MS counts as gone (a machine asleep, the network down) even when the socket
// never closed. `client` is the newest client build the service hands out (it pushes new ones).

export interface Identity {
  server: string;
  name: string;
  role: string;
  key: string;
  service: string;
  /** Signed in with AMO 平台's account (2026-10-29): it follows the platform, and logging out is done there. */
  platform?: boolean;
}

export type Connection = "connecting" | "online" | "offline";

const DEAD_MS = TICK_MS * 2 + 5000;

interface State {
  threads: ThreadView[];
  members: Member[];
  tasks: TaskView[];
  settings: TeamSettings;
  connection: Connection;
  /** When it went offline; null while connected. */
  offlineSince: number | null;
  /** The next reconnect, while offline. */
  retryAt: number | null;
  client: string | null;
  /** 传文件 (2026-11-23): this computer, from a desktop shell that has 传文件; null in a browser or an older shell. */
  device: { id: string; name: string } | null;
  /** My sends and the ones to me, newest first (only with a device). */
  transfers: Transfer[];
  /** false: the service is from before 传文件 (it answers 404). */
  transfersOk: boolean;
  /** The list has come from the service at least once. */
  transfersLoaded: boolean;
  /** 协作 (2026-11-23, cowork-protocol.ts): the ones I am in, latest first. */
  coworks: CoworkListItem[];
  /** false: the service is from before 协作 (404). */
  coworksOk: boolean;
  /** Per cowork: its events (已定的事 among them) and the deliveries (每条消息的去向). */
  coworkData: Record<string, CoworkData>;
  /** 待我处理 per cowork (2026-11-25, GET /api/cowork/pending, kept by the /ws `pending` push): the 「要你看」 lists. */
  pending: Record<string, PendingList>;
  /** false: the service is from before 事项 (no /api/cowork/pending): 待处理 falls back to @-s and 子会话. */
  pendingOk: boolean;
  /** Messages in a 协作 (its 群聊 or a 子会话) that @ me and I have not read: 待处理's 「@我」. */
  mentions: Message[];
  /** The lists (threads, 协作) have come from the service at least once: what is not in them now, I cannot see. */
  loaded: boolean;
}

export interface CoworkData {
  events: CoworkEvent[];
  deliveries: CoworkDelivery[];
  /** My AIs' drafts kept from before 2026-11-24 (no new ones are made): mine to send or drop once. */
  drafts?: CoworkDraft[];
}
/** A change to a message already loaded: withdrawn, rewritten, superseded (the whole message) or a receipt that moved. */
export type MessagePatch = { threadId: string; seq: number; message?: Message; receipt?: Receipt };
export type BoardPush = { type: "board"; ops: BoardOpRecord[] } | { type: "board-lock"; card: string; lock: BoardLock | null } | { type: "board-presence"; presence: BoardPresence[] };

/** A 协作's 群聊 (kind cowork) or one of its 子会话 (a request with coworkId): they belong on the 协作 page. */
export const coworkOf = (t: { kind: string; id: string; request?: { coworkId?: string | null } }): string | null => (t.kind === "cowork" ? t.id : (t.request?.coworkId ?? null));
export const EMPTY_COWORK_DATA: CoworkData = { events: [], deliveries: [] };
/** A message as a patch leaves it. */
export function patchMessage(m: Message, p: MessagePatch): Message {
  if (p.message) return p.message;
  if (!p.receipt) return m;
  const list = m.receipts ?? [];
  return { ...m, receipts: list.some((r) => r.party === p.receipt!.party) ? list.map((r) => (r.party === p.receipt!.party ? p.receipt! : r)) : [...list, p.receipt] };
}
const upsert = <T extends { id: string | number }>(list: T[], x: T) => (list.some((y) => y.id === x.id) ? list.map((y) => (y.id === x.id ? x : y)) : [...list, x]);

export class Session {
  readonly client: RelayClient;
  private state: State = { threads: [], members: [], tasks: [], settings: DEFAULT_SETTINGS, connection: "connecting", offlineSince: null, retryAt: null, client: null, device: null, transfers: [], transfersOk: true, transfersLoaded: false, coworks: [], coworksOk: true, coworkData: {}, pending: {}, pendingOk: true, mentions: [], loaded: false };
  private listeners = new Set<() => void>();
  private messageListeners = new Set<(m: Message) => void>();
  private patchListeners = new Set<(p: MessagePatch) => void>();
  private noteListeners = new Set<(fileId: string) => void>();
  private transferListeners = new Set<(t: Transfer) => void>();
  private boardListeners = new Set<(coworkId: string, p: BoardPush) => void>();
  private ws: WebSocket | null = null;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private deadTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  /** The socket has opened since start (the list is loaded again then). */
  private opened = false;
  /** Loads of the list going on: the threads events touched meanwhile. */
  private touched = new Set<Set<string>>();
  /** The thread on screen: its messages count as read while the window has focus. */
  openThread: string | null = null;

  /** `device`: this computer, when known already (tests); otherwise the desktop shell is asked at start. */
  constructor(
    readonly me: Identity,
    device?: { id: string; name: string },
  ) {
    this.client = new RelayClient(me.server, me.key);
    if (device) this.state = { ...this.state, device };
  }

  get snapshot(): State {
    return this.state;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Notes on a file changed (someone wrote or removed one). */
  onNotes(listener: (fileId: string) => void): () => void {
    this.noteListeners.add(listener);
    return () => this.noteListeners.delete(listener);
  }

  /** A send changed (pushed by the service). */
  onTransfer(listener: (t: Transfer) => void): () => void {
    this.transferListeners.add(listener);
    return () => this.transferListeners.delete(listener);
  }

  /** A send as the service has it now (after an answer of mine, or one the engine fetched). */
  putTransfer(t: Transfer): void {
    const rest = this.state.transfers.filter((x) => x.id !== t.id);
    this.set({ transfers: [t, ...rest].sort((a, b) => b.createdAt - a.createdAt) });
  }

  /** A 协作's board changed (operations, a text lock, who is looking). */
  onBoard(listener: (coworkId: string, p: BoardPush) => void): () => void {
    this.boardListeners.add(listener);
    return () => this.boardListeners.delete(listener);
  }

  /** What I show on an open board, over the socket (dropped while offline: it is repeated). */
  sendFrame(f: CoworkClientFrame): void {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(f));
  }

  /** A cowork as the service has it now (after a change of mine), keeping what I have not read. */
  putCowork(c: CoworkListItem | Omit<CoworkListItem, "unread" | "readSeq">): void {
    const old = this.state.coworks.find((x) => x.id === c.id);
    const item: CoworkListItem = { unread: old?.unread ?? 0, readSeq: old?.readSeq ?? 0, ...c };
    this.set({ coworks: [item, ...this.state.coworks.filter((x) => x.id !== c.id)].sort((a, b) => b.updatedAt - a.updatedAt) });
  }

  /** A cowork's events and deliveries, loaded (again) from the service. */
  async loadCowork(id: string): Promise<void> {
    const d = await this.client.cowork(id);
    this.putCowork(d.cowork);
    this.set({ coworkData: { ...this.state.coworkData, [id]: { events: d.events, deliveries: d.deliveries, drafts: d.drafts ?? [] } } });
  }

  /** A 事项 as the service has it now (pushed, or the answer to a change of mine): into its cowork's list. */
  putMatter(coworkId: string, m: Matter): void {
    const c = this.state.coworks.find((x) => x.id === coworkId);
    if (!c) return;
    const old = c.matters?.find((x) => x.id === m.id);
    if (old && old.version > m.version) return;
    this.putCowork({ ...c, matters: [...(c.matters ?? []).filter((x) => x.id !== m.id), m].sort((a, b) => a.no - b.no) });
  }

  /** 待我处理: mine in one cowork (or all of them), from the service. */
  async loadPending(coworkId?: string): Promise<void> {
    const me = `person:${this.me.name}`;
    try {
      const r = await this.client.coworkPending(coworkId ? { coworkId } : {});
      const mine = Object.fromEntries(r.lists.filter((l) => l.party === me).map((l) => [l.coworkId, { party: l.party, items: l.items, version: l.version, ...(l.byAgent ? { byAgent: l.byAgent } : {}) } as PendingList]));
      this.set({ pending: coworkId ? { ...this.state.pending, [coworkId]: mine[coworkId] ?? { party: me as PendingList["party"], items: [], version: 0 } } : mine, pendingOk: true });
    } catch (err) {
      if (err instanceof RelayClientError && err.status === 404) this.set({ pendingOk: false });
    }
  }

  /** A message changed (withdrawn, rewritten, superseded, a receipt): the open lists put it in place. */
  onMessagePatch(listener: (p: MessagePatch) => void): () => void {
    this.patchListeners.add(listener);
    return () => this.patchListeners.delete(listener);
  }
  patchMessage(p: MessagePatch): void {
    for (const l of this.patchListeners) l(p);
  }

  putDelivery(d: CoworkDelivery): void {
    this.patchData(d.coworkId, (x) => ({ ...x, deliveries: upsert(x.deliveries, d) }));
  }

  putEvent(e: CoworkEvent): void {
    this.patchData(e.coworkId, (x) => ({ ...x, events: upsert(x.events, e) }));
  }

  private patchData(id: string, f: (d: CoworkData) => CoworkData): void {
    this.set({ coworkData: { ...this.state.coworkData, [id]: f(this.state.coworkData[id] ?? EMPTY_COWORK_DATA) } });
  }

  private async reloadCoworks(threads: ThreadView[]): Promise<void> {
    let list: CoworkListItem[];
    try {
      list = await this.client.coworks();
    } catch (err) {
      if (err instanceof RelayClientError && err.status === 404) this.set({ coworksOk: false });
      return;
    }
    this.set({ coworks: list, coworksOk: true });
    void this.loadPending();
    // Events and deliveries of the open ones (a small team: a few), and what @-ed me while I was away.
    const data: Record<string, CoworkData> = {};
    await Promise.all(
      list
        .filter((c) => !c.endedAt)
        .map((c) =>
          this.client.cowork(c.id).then(
            (d) => void (data[c.id] = { events: d.events, deliveries: d.deliveries, drafts: d.drafts ?? [] }),
            () => undefined,
          ),
        ),
    );
    const me = this.me.name;
    const unread = threads.filter((t) => coworkOf(t) && t.unread > 0);
    const found = await Promise.all(unread.map((t) => this.client.messages(t.id, t.readSeq).then((r) => r.messages.filter((m) => m.author !== me && m.mentions?.includes(me)), () => [] as Message[])));
    this.set({ coworkData: { ...this.state.coworkData, ...data }, mentions: found.flat() });
  }

  onMessage(listener: (m: Message) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  private set(patch: Partial<State>): void {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  async start(): Promise<void> {
    this.closed = false;
    // The list now, for the first screen, and once more when the socket opens (2026-11-05): a session asked between the
    // list's answer and the socket's opening was lost until the next reload. What the socket brings while a load is on
    // its way is kept (see reload).
    this.opened = false;
    // 传文件: the /ws connection says which device this is, so others can send to it.
    if (shell?.transfer && !this.state.device) {
      const d = await shell.transfer.device().catch(() => null);
      if (d) this.set({ device: { id: d.id, name: d.name } });
    }
    this.connect();
    await this.reload();
  }

  stop(): void {
    this.closed = true;
    this.clearTimers();
    this.ws?.close();
  }

  /** Offline: try now instead of waiting for the next attempt. */
  reconnectNow(): void {
    if (this.closed || this.state.connection === "online") return;
    this.clearTimers();
    this.ws?.close();
    this.connect();
  }

  private clearTimers(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.deadTimer) clearTimeout(this.deadTimer);
    this.retryTimer = this.deadTimer = null;
  }

  /** Heard from the service: it is alive for another DEAD_MS. */
  private alive(ws: WebSocket): void {
    if (this.deadTimer) clearTimeout(this.deadTimer);
    this.deadTimer = setTimeout(() => ws.close(), DEAD_MS);
  }

  async reload(): Promise<void> {
    const touched = new Set<string>();
    this.touched.add(touched);
    try {
      const [threads, members, tasks, settings] = await Promise.all([this.client.threads(), this.client.members(), this.client.tasks(), this.client.settings()]);
      // Threads the socket brought or changed while the list was on its way are as new as the list, or newer.
      const now = new Map(this.state.threads.map((t) => [t.id, t]));
      const listed = new Set(threads.map((t) => t.id));
      const merged = threads.map((t) => (touched.has(t.id) ? (now.get(t.id) ?? t) : t));
      const added = [...touched].filter((id) => !listed.has(id)).flatMap((id) => (now.has(id) ? [now.get(id)!] : []));
      this.set({ threads: [...added, ...merged], members, tasks, settings });
      await this.reloadCoworks(this.state.threads);
      if (!this.state.loaded) this.set({ loaded: true });
      if (this.state.device) await this.reloadTransfers();
    } finally {
      this.touched.delete(touched);
    }
  }

  async reloadTransfers(): Promise<void> {
    try {
      this.set({ transfers: await this.client.transfers(), transfersOk: true, transfersLoaded: true });
    } catch (err) {
      if (err instanceof RelayClientError && err.status === 404) this.set({ transfersOk: false });
    }
  }

  private connect(): void {
    if (this.closed) return;
    const d = this.state.device;
    const url = `${this.me.server.replace(/^http/, "ws")}/ws?key=${encodeURIComponent(this.me.key)}${d ? `&device=${encodeURIComponent(d.id)}&deviceName=${encodeURIComponent(d.name)}` : ""}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      const missed = this.retry > 0 || !this.opened;
      this.opened = true;
      this.retry = 0;
      this.alive(ws);
      this.set({ connection: "online", offlineSince: null, retryAt: null });
      if (missed) void this.reload().catch(() => undefined);
    };
    ws.onmessage = (e) => {
      this.alive(ws);
      this.handle(JSON.parse(String(e.data)) as RelayEvent);
    };
    ws.onclose = () => {
      if (this.closed || this.ws !== ws) return;
      this.clearTimers();
      this.retry++;
      const delay = Math.min(15_000, 1000 * 2 ** Math.min(this.retry - 1, 4));
      this.set({ connection: "offline", offlineSince: this.state.offlineSince ?? Date.now(), retryAt: Date.now() + delay });
      this.retryTimer = setTimeout(() => this.connect(), delay);
    };
  }

  private handle(e: RelayEvent): void {
    const id = e.type === "thread" || e.type === "message" || e.type === "updated" ? e.thread.id : e.type === "archived" || e.type === "read" ? e.threadId : null;
    if (id) for (const t of this.touched) t.add(id);
    if (e.type === "hello" || e.type === "client") this.set({ client: e.type === "hello" ? e.client : e.version });
    else if (e.type === "members") this.set({ members: e.members });
    else if (e.type === "thread") this.adopt({ ...e.thread, unread: 0, readSeq: 0, last: null, archived: false });
    else if (e.type === "archived") this.patchThread(e.threadId, { archived: e.archived });
    else if (e.type === "updated") this.patchThread(e.thread.id, e.thread);
    else if (e.type === "settings") this.set({ settings: e.settings });
    else if (e.type === "left") this.set({ threads: this.state.threads.filter((t) => t.id !== e.threadId) });
    else if (e.type === "notes") for (const l of this.noteListeners) l(e.fileId);
    else if (e.type === "cowork") this.putCowork(e.cowork);
    else if (e.type === "cowork-left") this.set({ coworks: this.state.coworks.filter((c) => c.id !== e.coworkId) });
    else if (e.type === "cowork-agent") {
      const c = this.state.coworks.find((x) => x.id === e.coworkId);
      if (c) this.putCowork({ ...c, agents: c.agents.some((a) => a.mark === e.agent.mark) ? c.agents.map((a) => (a.mark === e.agent.mark ? e.agent : a)) : [...c.agents, e.agent] });
    } else if (e.type === "cowork-event") this.putEvent(e.event);
    else if (e.type === "cowork-delivery") this.putDelivery(e.delivery);
    // (drafts went with 「AI 发起 @ 和提问」 on 2026-11-24: a push from an older service is dropped)
    else if (e.type === "matter") this.putMatter(e.coworkId, e.matter);
    else if (e.type === "receipts") for (const c of e.changed) this.patchMessage({ threadId: c.threadId, seq: c.seq, receipt: c.receipt });
    else if (e.type === "message-changed") this.patchMessage({ threadId: e.message.threadId, seq: e.message.seq, message: e.message });
    else if (e.type === "pending") {
      if (e.party === `person:${this.me.name}` && this.state.pending[e.coworkId]?.version !== e.version) void this.loadPending(e.coworkId);
    }
    else if (e.type === "board") for (const l of this.boardListeners) l(e.coworkId, { type: "board", ops: e.ops });
    else if (e.type === "board-lock") for (const l of this.boardListeners) l(e.coworkId, { type: "board-lock", card: e.card, lock: e.lock });
    else if (e.type === "board-presence") for (const l of this.boardListeners) l(e.coworkId, { type: "board-presence", presence: e.presence });
    else if (e.type === "transfer") {
      this.putTransfer(e.transfer);
      for (const l of this.transferListeners) l(e.transfer);
    }
    else if (e.type === "task") {
      // Handed to me just now: new to me until I open it.
      const old = this.state.tasks.find((t) => t.id === e.task.id);
      const h = e.task.handoff;
      const unseen = h && h.eventId !== old?.handoff?.eventId ? h.to === this.me.name && h.by !== this.me.name : (old?.unseen ?? false);
      this.set({ tasks: [{ ...e.task, unseen }, ...this.state.tasks.filter((t) => t.id !== e.task.id)] });
    }
    else if (e.type === "read") {
      this.set({ threads: this.state.threads.map((t) => (t.id === e.threadId ? { ...t, readSeq: e.readSeq, unread: 0 } : t)), mentions: this.state.mentions.filter((m) => m.threadId !== e.threadId || m.seq > e.readSeq) });
    } else if (e.type === "message") {
      const mine = e.message.author === this.me.name;
      const old = this.state.threads.find((t) => t.id === e.thread.id);
      const view: ThreadView = {
        ...e.thread,
        last: e.message,
        readSeq: mine ? e.message.seq : (old?.readSeq ?? 0),
        unread: mine ? 0 : (old?.unread ?? 0) + 1,
        archived: false,
      };
      // @-ed in a 协作 (待处理's 「@我」), until I read it.
      const cw = coworkOf(e.thread);
      const atMe = !mine && !!cw && !!e.message.mentions?.includes(this.me.name);
      this.set({ threads: [view, ...this.state.threads.filter((t) => t.id !== e.thread.id)], ...(atMe ? { mentions: [...this.state.mentions, e.message] } : {}) });
      // The cowork's row moves up with its 群聊 or a 子会话.
      const c = cw ? this.state.coworks.find((x) => x.id === cw) : null;
      if (c) this.putCowork({ ...c, updatedAt: Math.max(c.updatedAt, e.message.createdAt) });
      for (const l of this.messageListeners) l(e.message);
    }
  }

  /** Marks the thread read up to its last message (local first, then the service). */
  markRead(threadId: string): void {
    const t = this.state.threads.find((x) => x.id === threadId);
    if (!t || (t.unread === 0 && t.readSeq >= t.lastSeq)) return;
    this.set({ threads: this.state.threads.map((x) => (x.id === threadId ? { ...x, unread: 0, readSeq: x.lastSeq } : x)), mentions: this.state.mentions.filter((m) => m.threadId !== threadId) });
    void this.client.read(threadId).catch(() => undefined);
  }

  private patchThread(id: string, patch: Partial<ThreadView>): void {
    this.set({ threads: this.state.threads.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
  }

  /** Archive (or bring back) in my list: here at once, then the service; put back if it refuses. */
  async archive(id: string, archived: boolean): Promise<void> {
    const before = this.state.threads.find((t) => t.id === id)?.archived ?? false;
    this.patchThread(id, { archived });
    try {
      await this.client.archive(id, archived);
    } catch (err) {
      this.patchThread(id, { archived: before });
      throw err;
    }
  }

  /** A thread the list does not have yet (a new direct chat or topic): put it in. */
  /** Opened a task: a hand-over to me is seen (here at once, then the service). */
  seeTask(id: string): void {
    const t = this.state.tasks.find((x) => x.id === id);
    if (!t?.unseen) return;
    this.set({ tasks: this.state.tasks.map((x) => (x.id === id ? { ...x, unseen: false } : x)) });
    void this.client.seenTask(id).catch(() => undefined);
  }

  adopt(view: ThreadView): void {
    if (this.state.threads.some((t) => t.id === view.id)) return;
    this.set({ threads: [view, ...this.state.threads] });
  }
}

export function useSession(session: Session): State {
  return useSyncExternalStore(session.subscribe, () => session.snapshot);
}

/** Re-renders every minute, for "3 分钟前". */
export function useMinuteTick(): void {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
}
