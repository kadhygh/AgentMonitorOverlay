import { inTurn, notCommand, sinceLine, type Id, type MessageOrigin, type Session, type SessionItem } from "@amo-studio/protocol";
import { newId, type SessionItemInput } from "../../store/store.js";
import { Feature, type FeatureHost } from "../../core/feature.js";
import type { SendOptions } from "../../runtime/runtime.js";
import type { SessionsFeature } from "./service.js";
import { HostError, isRemoteCopy } from "../../core/shared.js";
import { STUDIO } from "../../runtime/runtime.js";

// 会话收件箱 (2026-11-04, plans/done/message-delivery.md): messages from agents and from Studio itself — a 中转 reply, 值守
// going on in a session, 传话 (task_message), a forwarded mail, session_send, session_start's report — go into the
// conversation at once as a row `delivery: "held"` (「等这一轮结束后送进去」) and are sent once the session is free: not in
// a turn, not waiting on the person, not handed to a terminal. Before, each place called sendMessage as the person's
// messages do: steered into a Codex turn mid-step, queued in memory only for DSH (and lost on an error), and a 中转
// reply that could not go in was lost after the relay had marked it taken. Only session_send waited, in its own kv.
//
// The row is the message (the store keeps it); kv `sessions.inbox` lists the sessions that have some, so a Host
// restart goes on sending. One that cannot go in becomes 没送到 with a line saying why (重新发送 tries again); an
// archived session's become 没送到 too. A copy of a remote session is not held here: its rows are the other computer's.

const INBOX_KEY = "sessions.inbox";
/** session_send's queue before the inbox (2026-11-01..11-04): session id → texts. Moved into the inbox at start. */
const PEER_QUEUE_KEY = "sessions.peer-queue";
/** How long the next held message waits for the turn the first one started to show (see deliver). */
const TURN_SEEN_MS = 3000;
/** The notice that what is held waits because the model lost the conversation (forgot). */
const FORGOTTEN = "inbox/memory-gone";
/**
 * 打字时不插队 (2026-11-15, plans/collab-framework.md): how long after the person last touched a session's composer what
 * comes for it is still held. Long enough to write a careful answer, short enough that a box left with half a line
 * does not keep a reply out for the afternoon. Behind 设置 → 测试功能 → 打字时不插队 (off by default; the user,
 * 2026-11-15, the day it shipped: 「这个可以先去掉，等我体验一段时间」).
 */
export const TYPING_HOLD_MS = 5 * 60_000;
/** How sinceLine begins (protocol/src/localmail.ts): a row that has it already is not noted again. */
const SINCE_MARK = "（这条发出于";

export class SessionInbox extends Feature {
  constructor(
    host: FeatureHost,
    /** The feature the inbox is part of (it sends through it). */
    private readonly sessions: SessionsFeature,
  ) {
    super(host);
  }

  private known: Set<Id> | null = null;
  /** One delivery at a time per session; `again`: something came meanwhile, look once more after it. */
  private readonly flushing = new Map<Id, Promise<void>>();
  private readonly again = new Set<Id>();
  /** Of `again`: the look once more is the person's message ending a pause (withTurn), not to be lost behind a running delivery. */
  private readonly againWithTurn = new Set<Id>();
  /**
   * Sessions the person stopped (2026-11-04, the user): what is held waits for their next message, and goes in with it,
   * or for 立即发送 — a session stopped on purpose is not started again by a reply arriving. Until the Host restarts.
   */
  private readonly paused = new Set<Id>();
  /**
   * Paused because the model would remember nothing of the conversation (R4-16, 2026-12-08): why. Nobody is there to ask,
   * so nothing starts an empty conversation by itself: the rows stay held, the session shows 出错 (the list, Focus, its
   * 小队's 领队), and they go in with the person's next message, as after 停止. A Host that starts finds out again.
   */
  private readonly forgotten = new Map<Id, string>();
  /** Paused sessions already told so in a notice. */
  private readonly told = new Set<Id>();
  /**
   * Sessions whose composer the person is writing in (see TYPING_HOLD_MS): what is held waits for the message they are
   * writing and goes in behind it — a reply arriving does not start a turn under their hands. The timer lets it in
   * once the box has been still that long. In memory only: after a Host restart nobody is typing yet.
   */
  private readonly typing = new Map<Id, ReturnType<typeof setTimeout>>();
  /** How long a touched composer holds the inbox; a test shortens it. */
  typingHoldMs = TYPING_HOLD_MS;
  /**
   * Told each time a held row went into its session (本机的事项, 2026-11-25: the message's receipt becomes 送到). The
   * collab feature listens (features/collab/matters.ts).
   */
  readonly sent = new Set<(sessionId: Id, itemId: Id) => void>();

  private tellSent(sessionId: Id, itemId: Id): void {
    for (const f of this.sent) {
      try {
        f(sessionId, itemId);
      } catch (err) {
        this.log(`inbox: a listener failed for ${itemId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /**
   * 撤回 (2026-11-25): a held row its sender takes back before it went in — it stays in the conversation marked
   * 「已撤回」 and is never sent. False when it is no longer held (it went in: too late).
   */
  withdraw(sessionId: Id, itemId: Id): boolean {
    const it = this.store.getItem(itemId);
    if (it?.type !== "user" || it.sessionId !== sessionId || it.delivery !== "held") return false;
    this.host.replaceItem({ ...it, delivery: "withdrawn" });
    if (!this.held(sessionId).length) this.forget(sessionId);
    return true;
  }

  /** 改写 (2026-11-25): a held row gets its new text before it goes in. False when it is no longer held. */
  rewrite(sessionId: Id, itemId: Id, text: string): boolean {
    const it = this.store.getItem(itemId);
    if (it?.type !== "user" || it.sessionId !== sessionId || it.delivery !== "held") return false;
    this.host.replaceItem({ ...it, text });
    return true;
  }

  /** 停止 by the person: hold what comes until they write again. */
  pause(sessionId: Id): void {
    this.paused.add(sessionId);
    this.told.delete(sessionId);
    if (this.held(sessionId).length) this.tellPaused(sessionId);
  }

  /** The person wrote again: what is held goes in now, with their message (queued or steered as theirs would be). */
  resume(sessionId: Id): void {
    const typed = this.stopTyping(sessionId);
    this.forgotten.delete(sessionId);
    if (!this.paused.delete(sessionId) && !typed) return;
    this.told.delete(sessionId);
    void this.flush(sessionId, true).catch(() => undefined);
  }

  /**
   * The composer of `sessionId` was touched (`active`), or emptied by hand (not `active`: nothing is being written any
   * more, what is held goes in as usual). The UI says so at most once a minute while the person types.
   */
  typed(sessionId: Id, active: boolean): void {
    const s = this.store.getSession(sessionId);
    if (!s || isRemoteCopy(s)) return;
    const was = this.stopTyping(sessionId);
    // Off unless the person turned it on (设置 → 测试功能 → 打字时不插队; the user, 2026-11-15: 这个可以先去掉).
    if (active && this.sessions.typingHoldOn()) {
      const timer = setTimeout(() => {
        this.typing.delete(sessionId);
        void this.flush(sessionId).catch(() => undefined);
      }, this.typingHoldMs);
      timer.unref?.();
      this.typing.set(sessionId, timer);
    } else if (was) void this.flush(sessionId).catch(() => undefined);
  }

  private stopTyping(sessionId: Id): boolean {
    const timer = this.typing.get(sessionId);
    if (!timer) return false;
    clearTimeout(timer);
    this.typing.delete(sessionId);
    return true;
  }

  /** Why what is held here waits for the person, when the model lost the conversation (for who sent it). */
  waitsForPerson(sessionId: Id): string | null {
    return this.forgotten.get(sessionId) ?? null;
  }

  private forgot(s: Session, why: string): void {
    this.paused.add(s.id);
    this.told.add(s.id);
    this.forgotten.set(s.id, why);
    this.log(`inbox: ${s.id} waits for the person: ${why}`);
    // Said once, however often the Host starts before they come.
    const [said] = this.store.findItems(s.id, "notice", { "raw.method": FORGOTTEN }, { newest: true, limit: 1 });
    const [turn] = this.store.findItems(s.id, "turn", {}, { newest: true, limit: 1 });
    if (!said || (turn && turn.seq > said.seq)) {
      const message = `${why}别处发来的消息先留在这里，没有送进去。要送，就发一条消息，或者点它旁边的「立即发送」：Studio 会先问你。`;
      this.host.appendItem(this.row(s, { type: "notice", level: "warning", message }, FORGOTTEN));
    }
    if (s.status !== "error") this.publish({ type: "session.upserted", session: this.store.updateSession(s.id, { status: "error" }) });
  }

  private tellPaused(sessionId: Id): void {
    const s = this.store.getSession(sessionId);
    if (!s || this.told.has(sessionId)) return;
    this.told.add(sessionId);
    const message = "你停下了这个会话：别的会话、中转、值守发来的消息先不送进去，等你发下一条消息时，排在它后面一起送进去；想现在送就点它旁边的「立即发送」。";
    this.host.appendItem(this.row(s, { type: "notice", level: "info", message }, "inbox/paused"));
  }

  /**
   * A message from an agent or from Studio into `sessionId`: shown at once, sent now when the session is free, else
   * when it is. `delivered`: it went in now; `waiting`: how many of the session's are still held. `origin` (2026-11-15,
   * plans/collab-framework.md): who it is from, kept on the row — the conversation shows it as theirs, not the person's.
   */
  async put(sessionId: Id, words: string, origin?: MessageOrigin): Promise<{ delivered: boolean; waiting: number; itemId?: Id }> {
    // Never a `/` command (R4-34), except a 值守 item's prompt: the person wrote that one.
    const text = origin?.kind === "duty" ? words : notCommand(words);
    const s = this.requireSession(sessionId);
    if (s.archivedAt || s.writer === "archived") throw new HostError("read_only", "这个会话已归档，不能再往里发消息");
    if (s.kind === "sub") throw new HostError("read_only", "子 agent 不能单独接收消息");
    if (!text.trim()) throw new HostError("bad_request", "text is required");
    if (isRemoteCopy(s)) {
      // Its row is made on A, without this origin: A is told it is not the person's (R4-27).
      await this.sessions.sendMessage(sessionId, text, [], [], { by: origin?.sessionId ? { kind: "session", sessionId: origin.sessionId } : STUDIO });
      return { delivered: true, waiting: 0 };
    }
    const role = this.sessions.roleUpdate(sessionId, text);
    const item = this.append(s, this.sessions.withRole(text, role.lines), origin);
    role.told();
    this.remember(sessionId);
    if (this.paused.has(sessionId)) this.tellPaused(sessionId);
    await this.flush(sessionId);
    const now = this.store.getItem(item.id);
    return { delivered: !(now?.type === "user" && now.delivery === "held"), waiting: this.held(sessionId).length, itemId: item.id };
  }

  /** 立即发送 on a held row: it goes now — into the running turn as the person's would, which then gives way to it. */
  async sendNow(sessionId: Id, itemId: Id, options: SendOptions = {}): Promise<void> {
    const item = this.store.getItem(itemId);
    if (item?.type !== "user" || item.sessionId !== sessionId || item.delivery !== "held") return;
    const rt = this.runtime;
    if (!rt.resend) throw new HostError("bad_request", "this Host cannot send a held message");
    this.noteSince(sessionId, item);
    await this.wrap(() => rt.resend!(sessionId, itemId, [], { ...options, now: true }));
    this.tellSent(sessionId, itemId);
    if (options.startOver) this.resume(sessionId);
  }

  /**
   * 「发出于 HH:MM，之后你又做了…」 (2026-11-25, the user 11-24): a message from another session or from Studio that waited
   * while this session went on working says so as it goes in — when it was sent, how many turns ran since, and how the
   * last reply began — so the model does not take an old word for a new one. Only once (a retry keeps the line).
   */
  private noteSince(sessionId: Id, item: SessionItem): void {
    if (item.type !== "user" || !item.origin || item.text.includes(SINCE_MARK)) return;
    // Turns that ended after it was sent: the one running then (it went on without this message) and any after.
    const turns = this.store.findItems(sessionId, "turn", {}).filter((t) => t.type === "turn" && t.state !== "running" && (t.endedAt ? t.endedAt > item.createdAt : t.seq > item.seq)).length;
    const [last] = this.store.findItems(sessionId, "agent", {}, { newest: true, limit: 1 });
    const reply = last?.type === "agent" && last.createdAt > item.createdAt ? last.markdown : null;
    const line = sinceLine(item.createdAt, turns, reply);
    if (!line) return;
    this.host.replaceItem({ ...item, text: [item.text.trimEnd(), "", line].join("\n") });
  }

  /** Watches sessions get free; sends what the last Host left held, and moves session_send's old queue in. */
  watch(): void {
    this.migratePeerQueue();
    this.host.on("event", (e) => {
      if (e.type === "session.upserted" && this.ids().has(e.session.id)) void this.flush(e.session.id).catch(() => undefined);
    });
    for (const id of this.ids()) void this.flush(id).catch(() => undefined);
  }

  /** The person stopped it and has not written since (协作 counts its agent 等主人 then, 2026-11-23). */
  isPaused(sessionId: Id): boolean {
    return this.paused.has(sessionId);
  }

  /** The session's held rows, oldest first. */
  held(sessionId: Id): SessionItem[] {
    return this.store.findItems(sessionId, "user", { delivery: "held" });
  }

  /** `withTurn`: also into a turn already running (the person's message that ended a pause). */
  flush(sessionId: Id, withTurn = false): Promise<void> {
    const running = this.flushing.get(sessionId);
    if (running) {
      this.again.add(sessionId);
      if (withTurn) this.againWithTurn.add(sessionId);
      return running;
    }
    const p = this.deliver(sessionId, withTurn).finally(() => {
      this.flushing.delete(sessionId);
      const turn = this.againWithTurn.delete(sessionId);
      if (this.again.delete(sessionId)) void this.flush(sessionId, turn).catch(() => undefined);
    });
    this.flushing.set(sessionId, p);
    return p;
  }

  private async deliver(sessionId: Id, withTurn = false): Promise<void> {
    const s = this.store.getSession(sessionId);
    const held = s ? this.held(sessionId) : [];
    if (!s || !held.length) return this.forget(sessionId);
    if (s.archivedAt || s.writer === "archived") {
      for (const it of held) this.mark(it.id, "unsent");
      return this.forget(sessionId);
    }
    if (this.paused.has(sessionId)) return;
    // The person is writing here: with their message (resume), or once the box has been still (typed's timer).
    if (this.typing.has(sessionId) && !withTurn) return;
    if (!free(s) && !(withTurn && s.status === "running" && writable(s))) return;
    // Behind the person's message (2026-11-08): marked so the row says it goes in by itself (see `withPerson`). Not by
    // status: a Codex session shows `running` only once turn/started comes back, after the person's send has returned.
    const behindPerson = withTurn;
    const rt = this.runtime;
    // The first starts a turn; the others follow it at once (queued at the CLI, steered in, or DSH's next turn) — once
    // the turn is seen to run: Codex tells it (turn/started) only after its turn/start, and a second turn/start before
    // that would not be a steer.
    let before: number | null = null;
    for (const it of held) {
      const current = this.store.getItem(it.id);
      if (current?.type !== "user" || current.delivery !== "held") continue;
      if (before !== null) await this.turnSeen(sessionId, before);
      before = current.seq;
      try {
        if (!rt.resend) throw new Error("this Host cannot send a held message");
        // Set before sending: the runtime keeps the item's other fields when it changes its delivery.
        if (behindPerson) this.host.replaceItem({ ...current, withPerson: true });
        this.noteSince(sessionId, this.store.getItem(it.id) ?? current);
        await rt.resend(sessionId, it.id, []);
        this.tellSent(sessionId, it.id);
      } catch (err) {
        if ((err as { code?: string }).code === "memory_gone") return this.forgot(s, (err as Error).message.split("\n")[0]!);
        this.mark(it.id, "unsent");
        const why = err instanceof Error ? err.message : String(err);
        this.host.appendItem(this.row(s, { type: "notice", level: "warning", message: `这条消息没能送进会话：${why}。可以点它下面的「重新发送」再试。` }, "inbox/failed"));
      }
    }
    if (!this.held(sessionId).length) this.forget(sessionId);
  }

  /**
   * Until the turn the message at `afterSeq` started shows: the session in a turn, or a turn row after the message (a
   * short turn may be over already) — or TURN_SEEN_MS passed (none started).
   */
  private async turnSeen(sessionId: Id, afterSeq: number): Promise<void> {
    const end = Date.now() + TURN_SEEN_MS;
    while (Date.now() < end) {
      const s = this.store.getSession(sessionId);
      if (!s || inTurn(s.status)) return;
      const [turn] = this.store.findItems(sessionId, "turn", {}, { newest: true, limit: 1 });
      if (turn && turn.seq > afterSeq) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  private append(s: Session, text: string, origin?: MessageOrigin): SessionItem {
    return this.host.appendItem(this.row(s, { type: "user", text, delivery: "held", ...(origin ? { origin } : {}) }, "user/inbox"));
  }

  /** A row of Studio's own in the session; in the turn running now, if one is (the transcript groups rows by turn). */
  private row(s: Session, body: Record<string, unknown>, method: string): SessionItemInput {
    const [turn] = this.store.findItems(s.id, "turn", { state: "running" }, { newest: true, limit: 1 });
    const turnId = turn?.type === "turn" ? turn.turnId : undefined;
    return { ...body, id: newId("i"), sessionId: s.id, createdAt: new Date().toISOString(), raw: { runtime: s.runtime, method, ...(turnId ? { turnId } : {}) } } as SessionItemInput;
  }

  private mark(itemId: Id, delivery: "unsent"): void {
    const it = this.store.getItem(itemId);
    if (it?.type !== "user" || it.delivery !== "held") return;
    this.host.replaceItem({ ...it, delivery });
  }

  private ids(): Set<Id> {
    if (!this.known) {
      try {
        const list = JSON.parse(this.store.getKv(INBOX_KEY)?.value ?? "[]") as unknown;
        this.known = new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : []);
      } catch {
        this.known = new Set();
      }
    }
    return this.known;
  }

  /** The sessions with messages still waiting to go in. */
  waiting(): Id[] {
    return [...this.ids()];
  }

  private remember(sessionId: Id): void {
    const ids = this.ids();
    if (ids.has(sessionId)) return;
    ids.add(sessionId);
    this.store.setKv(INBOX_KEY, JSON.stringify([...ids]));
  }

  private forget(sessionId: Id): void {
    const ids = this.ids();
    if (!ids.delete(sessionId)) return;
    this.store.setKv(INBOX_KEY, JSON.stringify([...ids]));
  }

  /** session_send's own queue (kv `sessions.peer-queue`), left by a Host before the inbox: its texts become held rows. */
  private migratePeerQueue(): void {
    const kv = this.store.getKv(PEER_QUEUE_KEY);
    if (!kv?.value) return;
    let queue: Record<Id, string[]> = {};
    try {
      queue = JSON.parse(kv.value) as Record<Id, string[]>;
    } catch {
      // Unreadable: nothing to move.
    }
    for (const [sessionId, texts] of Object.entries(queue)) {
      const s = this.store.getSession(sessionId);
      if (!s || s.archivedAt || !Array.isArray(texts)) continue;
      for (const text of texts) if (typeof text === "string" && text.trim()) this.append(s, text);
      this.remember(sessionId);
    }
    this.store.setKv(PEER_QUEUE_KEY, "");
  }
}

/** Free for a message of an agent's: not in a turn or waiting on the person, and Studio may write to it. */
function free(s: Session): boolean {
  return !inTurn(s.status) && writable(s);
}

function writable(s: Session): boolean {
  return s.writer === "workbench" || s.writer === "terminal-shared";
}
