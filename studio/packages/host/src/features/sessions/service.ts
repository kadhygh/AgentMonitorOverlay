import { resolve } from "node:path";
import { capabilitiesOf, experimentalEnabled, inTurn, LATEST_ITEMS, messageOrigin, parseSlashCommand, REMOTE_KINDS, REMOTE_WITHDRAW_SINCE, REPORT_WHEN, type Matter, type ReportWhen, sessionLatest, type SessionLatest, isCommon, sessionParty, titleFrom, type ModelOption, type SubsessionNote, type SubsessionSetup, type Workspace, asyncAnswerText, composeAnnotationRefs, composeRoleUpdate, formContent, type Attachment, type SessionOptions, type ProfileChoices, type ApprovalDecision, type ForkRequest, type ForkTurn, type Id, type QuestionAnswer, type QuestionReply, type Session, type SessionItem, type TerminalAttach } from "@amo-studio/protocol";
import type { SendMode, SendOptions } from "../../runtime/runtime.js";
import type { TerminalHandle } from "../../terminal/launcher.js";
import { HostError, isRemoteCopy, optionValue, boundedText, REPORT_WHEN_KEY, TERMINAL_TOKEN_ENV } from "../../core/shared.js";
import { notPurging } from "../../core/purging.js";
import { Feature } from "../../core/feature.js";
import { startedPeer } from "../../core/owner.js";
import { acpCardDue, branchCardDue, roleUpdate, threadCardDue, wholeCardDue } from "../../core/role.js";
import { memberOfLead, personTyped, readSquads } from "../../core/squads.js";
import { COMPACTED_LINE, coworkCompaction } from "../../core/cowork.js";
import { roleCard } from "../guide/role.js";
import { amoInstructions } from "../../mcp/instructions.js";
import { whiteboardHint, readWhiteboard } from "../../core/whiteboard.js";
import { readReviewProgress, reviewProgressHint } from "../../core/reviewprogress.js";
import { coworkHint } from "../../core/cowork.js";
import { fillDefaults, readModelPrefs } from "../../core/model-prefs.js";
import { SessionInbox } from "./inbox.js";
import { readSetups, rememberSetups } from "./setups.js";
import { forkTurns, itemsThrough } from "./fork.js";
import { newId, type SessionItemInput, type Store } from "../../store/store.js";
import { FOR_PERSON_KEY } from "../collab/matters.js";
import { HANDOFF_ONLY, isGroup, TOOL_GROUPS } from "../../mcp/groups.js";
import { PERSON } from "../../runtime/runtime.js";

/** Options with some changed (model, effort, permission: a value, or null / "" back to the default; fast: a boolean or null). */
function patchOptions(base: SessionOptions, patch: unknown): SessionOptions {
  const p = patch && typeof patch === "object" ? (patch as Record<string, unknown>) : {};
  const next: SessionOptions = { ...base };
  for (const key of ["model", "effort", "permission"] as const) {
    if (!(key in p)) continue;
    const value = optionValue(p[key], key);
    if (value) next[key] = value;
    else delete next[key];
  }
  if ("fast" in p) {
    if (typeof p.fast === "boolean") next.fast = p.fast;
    else if (p.fast === null) delete next.fast;
    else throw new HostError("bad_request", "fast must be true, false or null");
  }
  return next;
}

/** session_start's `tools`: group ids, each checked (undefined: none named). */
function peerGroups(v: unknown): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((g) => typeof g !== "string")) throw new HostError("bad_request", 'tools 要写成组名的数组，例如 ["tasks"]');
  const unknown = v.filter((g) => !isGroup(g));
  if (unknown.length) throw new HostError("bad_request", `没有这样的工具组：${unknown.join("、")}。组：${TOOL_GROUPS.map((g) => `${g.id}（${g.name}）`).join("、")}`);
  return [...new Set(v as string[])];
}

/** Before a session's whole card in a message (R3-28; Codex and DSH since R3-30), and before AMO's general part with it. */
const WHOLE_CARD_LINE = "这是你完整的角色卡，不一定有变化：开场时可能只给了你开头一段，或者给的是旧的，压缩也可能把它丢了。和之前看到的不一样时，以这份为准：";
const GENERAL_LINE = "这是 AMO Studio 的完整说明（开场时 Codex 只给了你开头一句，压缩也可能把它丢了），后面是你完整的角色卡，不一定有变化。和之前看到的不一样时，以这份为准：";

/** Most images one message can carry. */
const MAX_MESSAGE_IMAGES = 10;
/** A message from the person still on its way after this long is written to host.log (sendMessage). */
export const SLOW_SEND_MS = 5000;
/** A session in the middle of a turn: archiving it (closing its process) would cut the turn off (session_archive). */
const busy = (s: Session) => inTurn(s.status);

/** session_start's report: true / false as before (each / none), or one of REPORT_WHEN. */
export function reportWhenOf(v: unknown): ReportWhen | null {
  if (v === undefined || v === null || v === "") return null;
  if (v === true) return "each";
  if (v === false) return "none";
  const w = REPORT_WHEN.find((r) => r === v);
  if (!w) throw new HostError("bad_request", `report must be true, false or one of: ${REPORT_WHEN.join(", ")}`);
  return w;
}

/** Sessions: conversation, approvals, branches, archive, names and options, terminals. */
export class SessionsFeature extends Feature<"attachments" | "collab" | "config" | "mcp" | "remote" | "review" | "tasks"> {
  /** Messages from agents and from Studio: held until the session is free (inbox.ts). */
  readonly inbox = new SessionInbox(this.host, this);

  /** Terminals that hold a Claude session (handoff); closing one gives the session back. */
  private readonly handoffs = new Map<Id, TerminalHandle>();

  /** One reclaim at a time per session, or the terminal's additions would be imported twice. */
  private readonly reclaiming = new Map<Id, Promise<Session>>();

  /** Renames a session in its own runtime (the stored title follows the runtime's name). */
  renameSession(sessionId: Id, titleIn: unknown): Promise<Session> {
    const s = this.requireSession(sessionId);
    if (s.archivedAt) throw new HostError("read_only", "archived sessions cannot be renamed");
    const title = boundedText(titleIn, "title", 100);
    return this.wrap(() => this.runtime.rename(sessionId, title));
  }

  /**
   * 先问 (2026-11-25, plans/mail-release.md): messages from other sessions wait for the person instead of going in by
   * themselves (localmail.ts deliveryMode). Only new ones: those already queued or waiting stay as they are.
   */
  setAskFirst(sessionId: Id, on: unknown): Session {
    const s = this.requireSession(sessionId);
    if (typeof on !== "boolean") throw new HostError("bad_request", "askFirst must be true or false");
    if (s.archivedAt) throw new HostError("read_only", "archived sessions cannot be changed");
    if (!!s.askFirst === on) return s;
    const next = this.store.setSessionAskFirst(sessionId, on);
    this.publish({ type: "session.upserted", session: next });
    return next;
  }

  /** Changes some of the session's options; null (or "") clears one back to the profile's default. */
  updateSessionOptions(sessionId: Id, patch: unknown): Promise<Session> {
    const s = this.store.getSession(sessionId);
    if (!s) throw new HostError("not_found", `session ${sessionId} not found`);
    const next = patchOptions(s.options, patch);
    return this.wrap(() => this.runtime.setOptions(sessionId, next));
  }

  /** 任务列表 · 会话在前 (2026-12-01): each session's row words from its last items (protocol latest.ts). */
  latest(ids: unknown): Record<Id, SessionLatest> {
    if (!Array.isArray(ids) || ids.length > 200 || ids.some((id) => typeof id !== "string")) throw new HostError("bad_request", "ids must be at most 200 session ids");
    const out: Record<Id, SessionLatest> = {};
    for (const id of ids as Id[]) {
      const s = this.store.getSession(id);
      if (s) out[id] = sessionLatest(s, this.store.listLastItems(id, LATEST_ITEMS));
    }
    return out;
  }

  /**
   * `tail`: only the last that many (0: all), and the questions and approvals still waiting from before them. `beforeSeq`
   * (2026-12-08, scrolling up a long conversation: plans/later/remote-machine.md): only items before that seq, with `tail` the
   * last that many of those and nothing besides (who scrolls up has the waiting ones already). With `afterSeq` too: the
   * items between the two. Without `beforeSeq`, `tail` goes by itself and `afterSeq` does not count, as it always did.
   */
  items(sessionId: Id, afterSeq = 0, tail = 0, beforeSeq?: number): SessionItem[] {
    this.requireSession(sessionId);
    if (this.forking.has(sessionId)) return [];
    if (beforeSeq !== undefined) return this.store.listItemsBefore(sessionId, beforeSeq, afterSeq, tail > 0 ? tail : -1);
    if (tail <= 0) return this.store.listItems(sessionId, afterSeq);
    const last = this.store.listLastItems(sessionId, tail);
    const from = last[0]?.seq ?? Infinity;
    return [...this.store.listPendingItems(sessionId).filter((i) => i.seq < from), ...last];
  }

  /**
   * `attachments`: ids of uploaded images to send along. `annotations`: annotations of this session the message refers
   * to (批注1…), written after the text (composeAnnotationRefs) and marked sent. With either, the text may be empty.
   * When the session's place in AMO changed since it was last told (its task joined a topic, was referenced on another
   * canvas, became a 主控…), a short note of what changed goes last (composeRoleUpdate).
   */
  async sendMessage(sessionId: Id, text: string, attachments: readonly Id[] = [], annotations: readonly Id[] = [], options: SendOptions = {}): Promise<{ mode: SendMode }> {
    this.requireSession(sessionId);
    await this.forking.get(sessionId);
    const referenced = annotations.length ? this.f.review.referencedAnnotations(sessionId, annotations) : null;
    if (referenced) {
      const result = await this.sendMessage(sessionId, composeAnnotationRefs(text ?? "", referenced.refs), attachments, [], options);
      referenced.markSent();
      return result;
    }
    const images = this.images(attachments);
    if (!text?.trim() && !images.length) throw new HostError("bad_request", "text is required");
    const role = this.roleUpdate(sessionId, text);
    // 白板 (2026-11-16): its AI is told what the board is (once, and after each compaction), and the notes the person pinned since.
    const board = experimentalEnabled(this.f.config.experimentalFeatures(), "whiteboard") ? whiteboardHint(this.store, sessionId) : null;
    // 审阅进度 (2026-11-16): the blocks the person newly marked 「!」, and how far they read the last reply when only partly.
    const reading = experimentalEnabled(this.f.config.experimentalFeatures(), "review-progress") ? reviewProgressHint(this.store, sessionId) : null;
    // 协作 (2026-11-23): that it was brought into one, and 「协作里有 N 条新的」 (core/cowork.ts).
    const cowork = coworkHint(this.store, sessionId);
    // 背景更新 (2026-11-25): what the session that opened this one forPerson added since, with the person's next message.
    const background = this.f.collab.matters.backgroundHint(sessionId);
    // The person's own words (R5-27): what features this one does not know add to them (a 小队's progress for its 领队).
    const forPerson = options.by?.kind === "person" ? this.personHintsFor(sessionId, text) : [];
    const update = {
      lines: [...role.lines, ...(board?.lines ?? []), ...(reading?.lines ?? []), ...(cowork?.lines ?? []), ...(background?.lines ?? []), ...forPerson.flatMap((h) => h.lines)],
      told: () => {
        role.told();
        for (const h of forPerson) h.told();
        background?.told();
        cowork?.told();
        if (reading?.lines.length) {
          reading.told();
          this.publish({ type: "reviewprogress.changed", sessionId, replies: readReviewProgress(this.store, sessionId).replies });
        }
        if (!board?.lines.length) return;
        board.told();
        // The notes are 「已发给 AI」 now: the workbench reads the board again.
        const now = readWhiteboard(this.store, sessionId);
        this.publish({ type: "whiteboard.changed", sessionId, on: now.on, rev: now.rev, seenRev: now.seenRev });
      },
    };
    // 2026-11-05: a message the person sent right after 停止 (a DSH session) never came back and left no trace; the
    // composer had already cleared it. One that fails, or is still on its way after SLOW_SEND_MS, is written to host.log.
    const started = Date.now();
    const runtime = this.store.getSession(sessionId)?.runtime ?? "?";
    const slow = setTimeout(() => this.log(`${sessionId} (${runtime}): a message from the person is still on its way after ${SLOW_SEND_MS} ms`), SLOW_SEND_MS);
    slow.unref?.();
    let result: { mode: SendMode };
    try {
      result = await this.wrap(() => this.runtime.sendMessage(sessionId, composeRoleUpdate(text ?? "", update.lines), images, options));
    } catch (err) {
      this.log(`${sessionId} (${runtime}): a message from the person failed after ${Date.now() - started} ms: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    } finally {
      clearTimeout(slow);
    }
    if (Date.now() - started >= SLOW_SEND_MS) this.log(`${sessionId} (${runtime}): the message went in after ${Date.now() - started} ms (${result.mode})`);
    update.told();
    // The person wrote: what the inbox held since they stopped the session goes in with it (inbox.ts, pause).
    this.inbox.resume(sessionId);
    return result;
  }

  /**
   * What other features add to the person's own messages (R5-27, 2026-12-13: the 工作台's 进度摘要 for a 小队's 领队) — they
   * depend on this one, so they register here rather than this one calling them. Not with a Claude `/` command.
   */
  private readonly personHints: Array<(sessionId: Id) => { lines: string[]; told: () => void } | null> = [];
  addPersonHint(hint: (sessionId: Id) => { lines: string[]; told: () => void } | null): void {
    this.personHints.push(hint);
  }
  private personHintsFor(sessionId: Id, text: string): Array<{ lines: string[]; told: () => void }> {
    const s = this.store.getSession(sessionId);
    if (!s || (s.runtime === "claude" && parseSlashCommand(text))) return [];
    return this.personHints.flatMap((hint) => {
      try {
        const got = hint(sessionId);
        return got ? [got] : [];
      } catch (err) {
        this.log(`${sessionId}: a hint for the person's message failed: ${err instanceof Error ? err.message : String(err)}`);
        return [];
      }
    });
  }

  /** 立即发送 (2026-11-02): a message still waiting is read by the model now (see SessionRuntimeApi.sendNow). */
  async sendNow(sessionId: Id, itemId: Id, options: SendOptions = {}): Promise<void> {
    const s = this.requireSession(sessionId);
    const item = this.store.getItem(itemId);
    // One held in the inbox (2026-11-04): it goes now, and the running turn gives way to it. A copy's held row is held
    // in A's inbox (2026-11-12): A's sendNow does that there, as for a waiting one.
    if (s.runtime !== "remote" && item?.type === "user" && item.sessionId === sessionId && item.delivery === "held") return this.inbox.sendNow(sessionId, itemId, options);
    const rt = this.runtime;
    if (!rt.sendNow) throw new HostError("bad_request", "this Host cannot send a waiting message now");
    await this.wrap(() => rt.sendNow!(sessionId, itemId, options));
  }

  /**
   * 撤回 (R3-5, 2026-12-03, the user: 敲错了能拿回来): a message of the person's still waiting is taken back before the
   * model reads it (SessionRuntimeApi.withdraw); its row says 已撤回. A copy's is taken back on A (rt.withdraw-waiting).
   */
  async withdrawWaiting(sessionId: Id, itemIdIn: unknown): Promise<void> {
    const s = this.requireSession(sessionId);
    if (typeof itemIdIn !== "string" || !itemIdIn) throw new HostError("bad_request", "itemId is required");
    const itemId = itemIdIn;
    if (s.runtime === "remote") {
      await this.f.remote.askCopy(sessionId, REMOTE_KINDS.withdrawWaiting, { itemId }, (name) => `${name} 上的 Studio 要更新到 ${REMOTE_WITHDRAW_SINCE} 或更新的版本，才能从这台电脑撤回消息`);
      return;
    }
    if (s.archivedAt) throw new HostError("read_only", "archived sessions cannot be changed");
    const item = this.store.getItem(itemId);
    if (item?.type !== "user" || item.sessionId !== sessionId) throw new HostError("not_found", `message ${itemId} not found`);
    if (item.delivery === "withdrawn") return;
    // Only the person's own: what an agent or Studio put in is withdrawn by its sender (mailbox_send, session_send).
    if (messageOrigin(item)) throw new HostError("bad_request", "这条不是你发的，由发它的一方撤回");
    const already = "模型已经读到这条了，撤不回：要改口就再发一条";
    if (item.delivery !== "waiting") throw new HostError("conflict", already);
    const rt = this.runtime;
    if (!rt.withdraw) throw new HostError("bad_request", "this Host cannot take a message back");
    if (!(await this.wrap(() => rt.withdraw!(sessionId, itemId)))) throw new HostError("conflict", already);
  }

  /** 重新发送 a message its process never read, with the pictures it had (those still kept here). */
  async resend(sessionId: Id, itemId: Id, options: SendOptions = {}): Promise<{ mode: SendMode }> {
    this.requireSession(sessionId);
    const item = this.store.getItem(itemId);
    if (item?.type !== "user" || item.sessionId !== sessionId) throw new HostError("not_found", `message ${itemId} not found`);
    const images = (item.images ?? []).flatMap((i) => {
      if (!i.id) return [];
      try {
        return [this.f.attachments.get(i.id)];
      } catch {
        return [];
      }
    });
    const rt = this.runtime;
    if (!rt.resend) throw new HostError("bad_request", "this Host cannot send a message again");
    const result = await this.wrap(() => rt.resend!(sessionId, itemId, images, options));
    if (options.startOver) this.inbox.resume(sessionId);
    return result;
  }

  /** The uploaded images a message carries, checked: known ids, at most MAX_MESSAGE_IMAGES. */
  images(attachments: readonly Id[]): Attachment[] {
    if (!Array.isArray(attachments)) throw new HostError("bad_request", "attachments must be a list of ids");
    if (attachments.length > MAX_MESSAGE_IMAGES) throw new HostError("bad_request", `at most ${MAX_MESSAGE_IMAGES} images per message`);
    return [...new Set(attachments)].map((id) => {
      try {
        return this.f.attachments.get(String(id));
      } catch {
        throw new HostError("bad_request", `attachment ${id} not found`);
      }
    });
  }

  /** A message with what changed about the session's role written after it (composeRoleUpdate). */
  withRole(text: string, lines: string[]): string {
    return composeRoleUpdate(text, lines);
  }

  /**
   * What changed about the session's role since it was last told; nothing for one that cannot hear it, or with a Claude
   * `/` command (`text`: what is written after one is the command's, R3-28): the message after it tells.
   */
  roleUpdate(sessionId: Id, text = ""): { lines: string[]; told: () => void } {
    const none = { lines: [], told: () => undefined };
    const s = this.store.getSession(sessionId);
    // A copy of a remote session (远程 step 2): its own computer tells it what changed there.
    if (!s || s.kind === "sub" || s.archivedAt || isRemoteCopy(s)) return none;
    if (s.runtime === "claude" && parseSlashCommand(text)) return none;
    try {
      const changed = roleUpdate(this.host, sessionId);
      // R3-28: a session without its whole card (core/role.ts) gets that instead of what changed in it.
      const whole = this.wholeCard(s);
      const role = whole ? { lines: [], told: whole.told } : changed;
      // After a compaction, in a 协作 (plans/collab-agent-spec.md §6): the whole card it has now, and to read the 协作 again.
      const compacted = coworkCompaction(this.store, sessionId);
      if (!compacted) return whole ? { lines: [whole.text], told: whole.told } : role;
      return {
        lines: [...role.lines, ...(whole?.general ? [whole.general] : []), `${COMPACTED_LINE}\n\n${roleCard(this.host, sessionId)}`],
        told: () => {
          role.told();
          compacted.told();
        },
      };
    } catch {
      return none;
    }
  }

  /** The whole card a session's next message must carry (core/role.ts), a Codex one's with AMO's general part when it lacks that. */
  private wholeCard(s: Session): { text: string; general: string; told: () => void } | null {
    const card = s.runtime === "claude" || s.runtime === "codex" || s.runtime === "dsh" ? roleCard(this.host, s.id) : "";
    if (!card) return null;
    if (s.runtime === "codex") {
      const due = threadCardDue(this.host, s.id);
      const general = due?.general ? amoInstructions(this.f) : "";
      return due && { text: general ? `${GENERAL_LINE}\n\n${general}\n\n${card}` : `${WHOLE_CARD_LINE}\n\n${card}`, general, told: due.told };
    }
    const due = s.runtime === "claude" ? wholeCardDue(this.host, s.id, card) : acpCardDue(this.host, s.id);
    return due && { text: `${WHOLE_CARD_LINE}\n\n${card}`, general: "", told: due.told };
  }

  /** A new Claude or DSH session's first message: with its whole card when that is too long for its instructions (R3-28, R3-30). */
  withWholeCard(sessionId: Id, text: string): { text: string; told: () => void } {
    const s = this.store.getSession(sessionId);
    const whole = !s || (s.runtime === "claude" && parseSlashCommand(text)) ? null : this.wholeCard(s);
    return whole ? { text: this.withRole(text, [whole.text]), told: whole.told } : { text, told: () => undefined };
  }

  /** 测试功能 「打字时不插队」 is on (2026-11-15, the user: 先去掉，等我体验一段时间 — off by default; inbox.ts, typed). */
  typingHoldOn(): boolean {
    return experimentalEnabled(this.f.config.experimentalFeatures(), "typing-hold");
  }

  /** 停止, the person's (here or from another device): the inbox holds what comes until they write again (2026-11-04, the user). */
  async interrupt(sessionId: Id): Promise<void> {
    this.requireSession(sessionId);
    this.inbox.pause(sessionId);
    await this.wrap(() => this.runtime.interrupt(sessionId));
  }

  /** Stage 15: `{ stopLoop: true }` stops the session's loop; `{ autoContinue }` switches going on after a usage limit. */
  setWakeChoice(sessionId: Id, body: unknown): Promise<Session> {
    const s = this.requireSession(sessionId);
    if (s.archivedAt) throw new HostError("read_only", "archived sessions have no loop");
    const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const choice: { stopLoop?: boolean; autoContinue?: boolean } = {};
    if (b.stopLoop === true) choice.stopLoop = true;
    else if (typeof b.autoContinue === "boolean") choice.autoContinue = b.autoContinue;
    else throw new HostError("bad_request", "stopLoop: true or autoContinue: boolean is required");
    if (!this.runtime.setWakeChoice) throw new HostError("bad_request", "this Host has no loop");
    return this.wrap(() => this.runtime.setWakeChoice!(sessionId, choice));
  }

  /** 分支弹窗: the session's turns and which of them can be forked through. */
  forkTurns(sessionId: Id): ForkTurn[] | Promise<ForkTurn[]> {
    const s = this.requireSession(sessionId);
    // A remote task's copy (远程分支, 2026-11-12): the computer it runs on knows its runtime and fork points.
    if (s.runtime === "remote") return this.f.remote.forkCopyTurns(s.id);
    return forkTurns(this.store.listItems(s.id), s.runtime).map(({ forkPoint: _point, ...t }) => t);
  }

  /**
   * 分支 (2026-11-10, plans/done/session-fork.md): a new session from this one's conversation through a turn (the latest
   * finished one by default) — under it (`as: "sub"`) or beside it (`peer`), with its own title and the copied options
   * changed as asked. It starts with the conversation's items up to there, as the model remembers it.
   */
  async fork(sessionId: Id, body: unknown = {}): Promise<Session> {
    const s = this.requireSession(sessionId);
    if (s.archivedAt) throw new HostError("read_only", "archived sessions cannot be forked");
    // 远程分支 (2026-11-12): a copy's branch is made where the task runs; its copy comes back here (RemoteCopies.fork).
    if (s.runtime === "remote") return this.f.remote.forkCopy(s.id, (body && typeof body === "object" ? body : {}) as ForkRequest);
    const can = capabilitiesOf(s.runtime);
    if (can.noFork) throw new HostError("bad_request", can.noFork);
    const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const profileId = typeof b.profileId === "string" && b.profileId ? b.profileId : undefined;
    if (profileId && this.requireProfile(profileId).runtime !== s.runtime) throw new HostError("bad_request", "分支只能用同一个渠道的模型");
    if (b.as !== undefined && b.as !== "sub" && b.as !== "peer") throw new HostError("bad_request", "as 要写 sub（子会话）或 peer（平级会话）");
    const items = this.store.listItems(s.id);
    const turns = forkTurns(items, s.runtime);
    const pick = typeof b.turnId === "string" && b.turnId ? turns.find((t) => t.turnId === b.turnId) : [...turns].reverse().find((t) => t.state !== "running");
    if (b.turnId && !pick) throw new HostError("not_found", "这个会话里没有这一轮");
    if (pick && !pick.forkable) throw new HostError("bad_request", pick.why ?? "这一轮不能分支");
    const title = b.title === undefined || b.title === null || b.title === "" ? `${s.title || "会话"} · ${pick ? `第 ${pick.n} 轮分支` : "分支"}` : boundedText(b.title, "title", 100);
    const asked = b.options && typeof b.options === "object" ? (b.options as Record<string, unknown>) : {};
    const options = patchOptions(s.options, asked);
    const mcp = this.f.mcp.chooseFor(s.workspaceId, s.taskId, s.runtime, asked.mcp, s.options.mcp ?? {});
    if (mcp) options.mcp = mcp;
    const through = pick ? { turnId: pick.turnId, ...(can.forkNeedsPoint && pick.forkPoint ? { forkPoint: pick.forkPoint } : {}) } : undefined;
    const child = await this.wrap(() => this.runtime.fork(s.id, { ...(profileId ? { profileId } : {}), ...(through ? { through } : {}), title, peer: b.as === "peer", options }));
    if (s.runtime === "claude") branchCardDue(this.host, child.id);
    // Its conversation in Studio: what the model remembers (the copied transcript or thread), ending where it was cut.
    // The windows told once (items.reloaded: one may have the new session open already). R4-11, 2026-12-08: one by one, each with two commits that wait for the disk, 5500 items held the Host 28 s on an SSD; a
    // colleague's Host did not answer for minutes. A device the task is granted to sees the notice's seq leave a gap and
    // asks for the rest (RemoteCopies.apply).
    const copied = itemsThrough(items, pick?.turnId).map((it) => {
      const { seq: _seq, ...rest } = it;
      return { ...rest, id: newId("i"), sessionId: child.id } as SessionItemInput;
    });
    const filled = this.fillFork(child.id, copied);
    this.forking.set(child.id, filled);
    try {
      await filled;
    } catch (err) {
      this.dropForks([child.id]);
      throw err;
    } finally {
      this.forking.delete(child.id);
      this.store.setKv(FORKING_KEY, JSON.stringify([...this.forking.keys()]));
    }
    if (copied.length) this.publish({ type: "items.reloaded", sessionId: child.id });
    const from = s.title || "会话";
    this.host.appendItem({ type: "notice", level: "info", message: pick ? `从「${from}」第 ${pick.n} 轮分出：上面是原会话到这一轮为止的对话，原会话不受影响。` : `从「${from}」分出，原会话不受影响。`, id: newId("i"), sessionId: child.id, createdAt: new Date().toISOString() } as SessionItemInput);
    const session = pick ? this.store.setSessionForkOf(child.id, { sessionId: s.id, turn: pick.n }) : this.store.getSession(child.id)!;
    this.publish({ type: "session.upserted", session });
    return session;
  }

  /** Branches whose conversation is still being copied in: messages to them wait, and their items are not shown. */
  private readonly forking = new Map<Id, Promise<void>>();

  /**
   * The branch's items, a thousand at a time with the event loop let go between (50 000 in one go held it 3 s). All or
   * nothing to the person: FORKING_KEY names it until it is whole, and one left half by a Host that ended is removed at
   * the next start (watchReports).
   */
  private async fillFork(sessionId: Id, items: readonly SessionItemInput[]): Promise<void> {
    this.store.setKv(FORKING_KEY, JSON.stringify([...this.forking.keys(), sessionId]));
    for (let i = 0; i < items.length; i += 1000) {
      if (i) await new Promise((r) => setImmediate(r));
      this.store.appendItems(sessionId, items.slice(i, i + 1000));
    }
  }

  /** Branches that did not get their whole conversation: gone, as if they had never been made. */
  private dropForks(ids: readonly Id[]): void {
    const sessionIds = ids.filter((id) => this.store.getSession(id));
    if (!sessionIds.length) return;
    this.store.purge({ sessionIds, taskIds: [], topicIds: [], workspaceIds: [] });
    this.publish({ type: "data.purged", workspaceIds: [], topicIds: [], taskIds: [], sessionIds });
  }

  async archive(sessionId: Id): Promise<Session[]> {
    this.requireSession(sessionId);
    return this.wrap(() => this.runtime.archive(sessionId));
  }

  async unarchive(sessionId: Id): Promise<Session[]> {
    this.requireSession(sessionId);
    notPurging(this.store, sessionId);
    return this.wrap(() => this.runtime.unarchive(sessionId));
  }

  async respondApproval(sessionId: Id, approvalId: string, decision: ApprovalDecision): Promise<void> {
    this.requireSession(sessionId);
    if (decision !== "accept" && decision !== "decline") throw new HostError("bad_request", `unknown decision ${String(decision)}`);
    await this.wrap(() => this.runtime.respondApproval(sessionId, approvalId, decision), "conflict");
  }

  /**
   * Answers a pending question item. The reply is checked against the item (its source, its questions, its form)
   * before the runtime sends it on.
   */
  async answerQuestion(sessionId: Id, itemId: Id, body: unknown): Promise<void> {
    this.requireSession(sessionId);
    const item = this.store.getItem(itemId);
    if (!item || item.sessionId !== sessionId || item.type !== "question") throw new HostError("not_found", `question ${itemId} not found`);
    if (item.state !== "pending") throw new HostError("conflict", `question ${itemId} is no longer pending (${item.state})`);
    const reply = questionReply(body);
    const fits =
      reply.action === "dismiss" ||
      (reply.action === "answer" && (item.source === "claude-ask" || item.source === "codex-input" || item.source === "codex-async")) ||
      (reply.action === "submit" && item.source === "mcp-form") ||
      ((reply.action === "approve" || reply.action === "revise") && item.source === "plan-review");
    if (!fits) throw new HostError("bad_request", `a ${item.source} question cannot take "${reply.action}"`);
    if (reply.action === "submit") {
      const checked = formContent(item.form ?? [], reply.values);
      if ("error" in checked) throw new HostError("bad_request", checked.error);
    }
    // 要修改 from the plan window (2026-11-09): the plan's annotations go after the person's words, as a message refers
    // to them from the composer, and count as sent once Claude has the revision.
    const referenced = reply.action === "revise" && reply.annotations?.length ? this.f.review.referencedAnnotations(sessionId, reply.annotations) : null;
    if (reply.action === "revise" && referenced) reply.feedback = composeAnnotationRefs(reply.feedback, referenced.refs);
    if (reply.action === "revise" && !reply.feedback.trim()) throw new HostError("bad_request", "feedback is required");
    await this.wrap(() => this.runtime.answerQuestion(sessionId, itemId, reply), "conflict");
    referenced?.markSent();
    // Codex's async questions: the answer is the person's next message (the turn did not wait for it).
    if (item.source === "codex-async" && reply.action === "answer") await this.sendMessage(sessionId, asyncAnswerText(item.questions ?? [], reply.answers), [], [], { by: PERSON });
  }

  /**
   * Codex: opens the real TUI on the same app-server (`codex --remote … resume`). Both sides keep writing, so the
   * session becomes "terminal-shared". With `launch: false` only the command is returned (tests, copy to clipboard).
   */
  async terminal(sessionId: Id, launch: boolean): Promise<TerminalAttach> {
    const s = this.requireSession(sessionId);
    if (s.archivedAt) throw new HostError("read_only", "archived sessions cannot be opened in a terminal");
    if (capabilitiesOf(s.runtime).terminal === "handoff") return this.handToTerminal(s, launch);
    const info = await this.wrap(() => this.runtime.attachInfo(sessionId));
    const command = `codex --remote ${info.url} --remote-auth-token-env ${TERMINAL_TOKEN_ENV} resume ${info.threadId}`;
    if (launch) {
      if (!this.options.launcher) throw new HostError("bad_request", "no terminal launcher configured");
      const ws = this.store.getWorkspace(s.workspaceId);
      this.options.launcher.launch({
        command,
        cwd: ws?.path ?? process.cwd(),
        env: { [TERMINAL_TOKEN_ENV]: info.token },
        title: `AMO Studio · ${s.title || "会话"}`,
      });
      this.runtime.setWriter(sessionId, "terminal-shared");
    }
    return { command, envVar: TERMINAL_TOKEN_ENV, launched: launch };
  }

  /**
   * Claude: `claude --resume` in a terminal holds the session alone (two writers would lose turns), so Studio turns
   * read-only and takes the session back when the terminal closes — or at once with "立即收回", which closes it.
   */
  private async handToTerminal(s: Session, launch: boolean): Promise<TerminalAttach> {
    if (!launch) throw new HostError("bad_request", "a Claude session can only be handed to a terminal directly");
    if (s.kind === "sub") throw new HostError("read_only", "a Claude subagent cannot be opened in a terminal");
    const launcher = this.options.launcher;
    if (!launcher) throw new HostError("bad_request", "no terminal launcher configured");
    if (!this.runtime.handoff) throw new HostError("bad_request", "this Host cannot hand Claude sessions to a terminal");
    const plan = await this.wrap(() => this.runtime.handoff!(s.id), "conflict");
    let handle: TerminalHandle | undefined;
    try {
      // The complete environment: nothing Claude-related from the Host's own environment leaks into the terminal.
      handle = launcher.launch({ command: plan.command, cwd: plan.cwd, env: plan.env, envMode: "replace", track: true, title: `AMO Studio · ${s.title || "Claude 会话"}` });
    } catch (err) {
      await this.reclaim(s.id).catch(() => undefined);
      throw err;
    }
    if (handle) {
      this.handoffs.set(s.id, handle);
      handle.onExit(() => {
        if (this.handoffs.get(s.id) !== handle) return;
        this.handoffs.delete(s.id);
        void this.reclaim(s.id).catch(() => undefined);
      });
    }
    return { command: plan.command, envVar: null, launched: true };
  }

  /**
   * Back to workbench-only writing: after closing a Codex TUI, or taking a Claude handoff back (closing its terminal
   * if it is still open, then importing what it added).
   */
  async reclaim(sessionId: Id): Promise<Session> {
    const s = this.requireSession(sessionId);
    if (s.archivedAt) throw new HostError("read_only", "archived sessions cannot be reclaimed");
    const pending = this.reclaiming.get(sessionId);
    if (pending) return pending;
    const run = (async () => {
      const handle = this.handoffs.get(sessionId);
      if (handle?.running) {
        this.handoffs.delete(sessionId);
        const exited = new Promise<void>((r) => handle.onExit(r));
        handle.kill();
        // The terminal's Claude process must be gone before Studio starts its own for the same session id.
        await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
      }
      return this.wrap(() => (this.runtime.reclaim ? this.runtime.reclaim(sessionId) : Promise.resolve(this.runtime.setWriter(sessionId, "workbench"))));
    })();
    this.reclaiming.set(sessionId, run);
    try {
      return await run;
    } finally {
      this.reclaiming.delete(sessionId);
    }
  }

  /**
   * 开会话 (session_start, 2026-10-22): a session of a task starts another main session in the same task, at once (the
   * person chose not to be asked: they watch the task, and can stop it). The model is the caller's unless named. With
   * `report`, each of the new session's turns that ends goes back into the caller's conversation (watchReports).
   * 2026-10-22 (the person's wish, after a task in the common space sent its sessions into the wrong folder):
   * `workspace` runs it in another project (by name, id or path) while it stays the task's; `permission` (read-only /
   * write / full) picks its runtime's matching permission instead of the model's default.
   */
  /**
   * `into` (工作台, 2026-12-02, plans/desk.md): another task to start it in — only the 工作台主控 asks for that
   * (features/desk, which checks the caller); its result comes back the same way. Or a 小队 (R3-25, 2026-12-07): a session
   * in no task, the 小队's own; what such a session starts is that 小队's too.
   */
  async startPeer(fromSessionId: Id, input: { text?: unknown; model?: unknown; title?: unknown; report?: unknown; workspace?: unknown; permission?: unknown; effort?: unknown; forPerson?: unknown; setup?: unknown; fast?: unknown; mcp?: unknown; matter?: unknown; tools?: unknown }, into?: Id | { squadId: Id }, opener = "工作台主控"): Promise<Session> {
    const from = this.requireSession(fromSessionId);
    if (from.kind === "sub") throw new HostError("bad_request", "子 agent 不能开 AMO 会话：交给你的主会话来开。");
    if (from.topicId) throw new HostError("bad_request", "你是专题会话，没有自己的任务：开任务要用 task_plan_propose 提案。");
    const squadId = typeof into === "object" ? into.squadId : into ? undefined : from.squadId;
    const taskId = squadId ? null : typeof into === "string" ? into : from.taskId;
    // 自由 session (the user 12-07): nobody opens one, people or AI — so one does not open more of them.
    if (!squadId && !taskId) throw new HostError("bad_request", "你不在任何任务或小队里，不能开会话。");
    if (squadId && readSquads(this.store).some((q) => q.id === squadId && q.endedAt)) throw new HostError("read_only", "这个小队已归档，不能再开会话");
    const task = taskId ? this.requireTask(taskId) : null;
    const scopeId = task?.id ?? squadId!;
    const across = !!into && (typeof into === "object" || into !== from.taskId);
    const beside = task ? "本任务的会话" : "小队里的会话";
    const peer = task ? "同一任务里的另一个会话" : "同一小队里的另一个会话";
    // Where it works when not told: its task's project; in a 小队, where the one opening it works.
    const homeId = task?.workspaceId ?? from.workspaceId;
    if (task?.archivedAt) throw new HostError("read_only", "这个任务已归档，不能再开会话");
    const text = boundedText(input.text, "text", 20_000);
    const title = input.title === undefined || input.title === null || input.title === "" ? null : boundedText(input.title, "title", 100);
    if (input.fast !== undefined && input.fast !== null && typeof input.fast !== "boolean") throw new HostError("bad_request", "fast must be true or false");
    if (input.effort !== undefined && input.effort !== null && input.effort !== "" && typeof input.effort !== "string") throw new HostError("bad_request", "effort must be text, e.g. high");
    // 子会话设定 (2026-11-05): what the person set up with @ 开子会话… wins over what the agent writes.
    const setup = this.setupOf(from.id, input.setup);
    let picked: { profileId: Id; model?: string } = setup
      ? { profileId: this.requireProfile(setup.profileId).id, ...(setup.model ? { model: setup.model } : {}) }
      : typeof input.model === "string" && input.model.trim()
        ? await this.modelByRef(input.model.trim())
        : { profileId: from.profileId };
    // For the person (2026-10-26: 「本 task 里另起一个 session，我来处理」 came out as one hung under its starter, which
    // Focus leaves to the starter): a session of the task like one they opened, not reporting back.
    const forPerson = input.forPerson === true;
    const when = reportWhenOf(input.report);
    // R3-4 (2026-12-03): a 手动 队员 is the person's session that still tells its 领队 when it hands over or is stuck.
    if (forPerson && when === "each") throw new HostError("bad_request", "forPerson 的会话是给人自己推进的，结果不回到你这里：去掉 report（要交接或卡住时告诉你，用 report: \"handoff\"）");
    // 2026-11-25 (the user 11-24: 主控和执行): its result comes back by default — as messages of the 委派事项.
    const report = forPerson ? when === "handoff" : when !== "none";
    const onHandoff = report && when === "handoff";
    const matters = this.f.collab.matters;
    const given = input.matter !== undefined && input.matter !== null && input.matter !== "";
    if (given && forPerson) throw new HostError("bad_request", "forPerson 的会话是给人自己推进的，不进你的事项：去掉 matter");
    const existing = given ? matters.resolve(input.matter, from) : null;
    const workspace = input.workspace === undefined || input.workspace === null || input.workspace === "" ? this.requireLiveWorkspace(homeId) : this.workspaceByRef(input.workspace);
    // 远程 (step 2, 「授权范围」): a task granted to a paired device keeps its sessions in its own project and on the
    // models allowed for remote use (another one is swapped for the default allowed one, and the new session told).
    const remote = task ? this.f.remote.grants.limitDelegation(task.id, { profileId: picked.profileId, elsewhere: workspace.id !== homeId }) : null;
    if (remote?.note) picked = { profileId: remote.profileId };
    const profileId = picked.profileId;
    // 设置 → 子会话's defaults for this model (2026-11-05, the user's choice): used for what the agent leaves out.
    const defaults = remote?.note ? null : this.noteDefaults(profileId, picked.model ?? null);
    let options: SessionOptions | undefined = picked.model ? { model: picked.model } : undefined;
    if (remote?.permission) options = { ...options, permission: remote.permission };
    else {
      const asked = setup?.permission ?? (input.permission === undefined || input.permission === null || input.permission === "" ? undefined : input.permission);
      const want = asked ?? defaults?.permission;
      let level: PermissionLevel | null = null;
      if (want !== undefined) {
        level = PERMISSION_LEVELS.find((l) => l === want) ?? null;
        if (!level) throw new HostError("bad_request", `permission must be one of: ${PERMISSION_LEVELS.join(", ")}`);
      }
      // The person's own choice (a setup, or their default where the agent named none) is not held to the caller's.
      const personChose = !!setup?.permission || (asked === undefined && !!defaults?.permission);
      const permission = await this.peerPermission(from, profileId, level, personChose);
      if (permission) options = { ...options, permission };
    }
    if (!remote?.note) {
      const effort = setup?.effort ?? (typeof input.effort === "string" && input.effort.trim() ? input.effort.trim() : undefined);
      if (effort) options = { ...options, effort: await this.effortFor(profileId, picked.model, effort) };
      else if (defaults?.effort) {
        // A default the model's list no longer has is passed over.
        const fallback = await this.effortFor(profileId, picked.model, defaults.effort).catch(() => null);
        if (fallback) options = { ...options, effort: fallback };
      }
      const agentFast = typeof input.fast === "boolean" ? input.fast : undefined;
      const fast = setup?.fast ?? agentFast ?? defaults?.fast;
      if (fast !== undefined) {
        const runs = await this.modelOption(profileId, picked.model);
        if (runs?.fast) options = { ...options, fast };
        else if (fast && setup?.fast === undefined && agentFast === true) throw new HostError("bad_request", `${this.requireProfile(profileId).label}（${runs?.label ?? picked.model ?? "默认型号"}）没有 Fast：去掉 fast 再开`);
      }
    }
    // Checked alone: startSession puts the task's latest choices under it.
    const mcp = this.f.mcp.chooseFor(workspace.id, task?.id ?? null, this.requireProfile(profileId).runtime, input.mcp, {});
    if (mcp) options = { ...options, mcp };
    // AMO MCP 瘦身 (plans/mcp-size.md, 2026-11-26): a session sent off to do a piece of work gets the groups named (only
    // those every session has when none are); one for the person gets what any session gets, the groups named on top.
    const groups = peerGroups(input.tools);
    if (!forPerson) options = { ...options, tools: { only: [...(groups ?? []), ...(onHandoff ? [HANDOFF_ONLY] : [])] } };
    else if (groups?.length) options = { ...options, tools: { add: groups } };
    const elsewhere = !!task && workspace.id !== homeId;
    // The 委派事项 (本机的事项, 2026-11-25): opened before the session starts, so its first message can name it.
    const matter = forPerson && !report ? null : (existing ?? matters.open({ scopeId, kind: "delegate", title: title ?? titleFrom(text, "派活"), owner: sessionParty(from.id) }));
    const matterLine = matter ? `你在做它的「事项 ${matter.no}」（${matter.title}）。` : "";
    const message = [
      forPerson ? `【${across ? opener : beside}「${from.title || "未命名会话"}」应人的要求开启：人会在这里和你一起推进】` : across ? `【由${opener}「${from.title || "未命名会话"}」开启】` : `【由${beside}「${from.title || "未命名会话"}」开启】`,
      ...(elsewhere ? [`（你在项目「${isCommon(workspace) ? "公共目录" : workspace.name}」的文件夹 ${workspace.path} 里工作，和任务本身的项目不同。）`] : []),
      ...(remote?.note ? [remote.note] : []),
      text,
      // A 领队's 「@队员·…」 (R6-8) is for a 队员 it sends out, not a sub-session.
      ...(setup?.extra ? ["", `【人对这个${setup.name.startsWith("队员·") ? "队员" : "子会话"}补充的话（@${setup.name}）】`, setup.extra] : []),
      "",
      forPerson
        ? `（这个会话是${across ? opener : peer}（${from.id}）替人通过 AMO Studio 开的，之后听人的。${onHandoff ? `做完用 handoff_submit 交接、卡住了用 handoff_submit 带 stuck: true，它会收到；出错停下、碰到额度上限时也会告诉它。` : ""}要告诉那个会话什么，用 mailbox_send 给会话 ${from.id}。）`
        : onHandoff
          ? `（这个会话是${across ? opener : peer}（${from.id}）通过 AMO Studio 开的，${matterLine}它不是每轮都收你的回复：做完用 handoff_submit 交接（做了什么、怎么验证的、还剩什么），卡住了用 handoff_submit 带 stuck: true 写清卡在哪，它这时才会收到；出错停下、碰到额度上限时 Studio 也会告诉它。中途要问它或告诉它什么，用 mailbox_send 带 matter: "${matter!.id}"。）`
          : report
            ? `（这个会话是${across ? opener : peer}（${from.id}）通过 AMO Studio 开的，${matterLine}每一轮做完后，你最后的回复会自动转给它（被人停下或出错时也会告诉它），不用另外留言；中途要问它或告诉它什么，用 mailbox_send 带 matter: "${matter!.id}"，会自动送到它那里。）`
            : `（这个会话是${across ? opener : peer}（${from.id}）通过 AMO Studio 开的，${matterLine}要告诉它什么，用 mailbox_send 带 matter: "${matter!.id}"，会自动送到它那里。）`,
      // Claude's read-only is plan mode (2026-11-09): its prompt ends with ExitPlanMode, which Studio declines in a
      // session opened this way (ClaudeAsks) — said up front so the result is not written twice.
      ...(!forPerson && options?.permission === PERMISSIONS.claude["read-only"] ? ["（你是以只读方式开的，用的是 Claude 的计划模式。这里没有人审批计划：做完直接把结果写成最后的回复，不要调用 ExitPlanMode。）"] : []),
    ].join("\n");
    // The title goes in at the start (2026-11-25): renamed only afterwards, a runtime naming an untitled session after
    // its first message as it sends it (Codex) could do so after the rename — the 11-25 run's 执行 kept 「【由本任务的会话…」.
    let started: Session;
    try {
      started = await this.f.tasks.startSession({ taskId, topicId: null, ...(squadId ? { squadId } : {}) }, workspace, { profileId, text: message, ...(title ? { title } : {}), ...(options ? { options } : {}) }, { kind: "session", sessionId: from.id });
    } catch (err) {
      if (matter && !existing) matters.close(matter.id, sessionParty(from.id), "会话没开起来");
      throw err;
    }
    // 委派 (10-22): the session list shows it under the caller; otherwise it is a main session like any other. One for
    // the person stands on its own, beside the caller (and its 背景更新 go in with the person's next message).
    if (!forPerson) this.store.setSessionStartedBy(started.id, from.id);
    else this.store.setKv(FOR_PERSON_KEY + started.id, from.id);
    if (matter) {
      const bound = matters.update(matter.id, { bindSession: started.id, waitingOn: [sessionParty(started.id)], status: "doing" }, sessionParty(from.id));
      matters.record({ from, to: { kind: "session", sessionId: started.id }, text, via: "start", matter: bound, mode: "none", delivered: { sessionId: started.id } });
    }
    if (onHandoff) this.store.setKv(REPORT_WHEN_KEY + started.id, "handoff");
    const session = report ? this.store.setSessionReportTo(started.id, from.id) : this.store.getSession(started.id)!;
    this.publish({ type: "session.upserted", session });
    const named = title ? await this.renameSession(session.id, title).catch(() => session) : session;
    // A quick turn may have ended before the session was marked.
    if (report) this.checkReport(this.requireSession(named.id));
    return named;
  }

  /**
   * 收会话 (session_archive, 2026-11-01, 问题 #6 — the person took the suggestions): a session archives one it started
   * with session_start (startedBy is the caller; one opened forPerson has none, so it stays the person's), unasked, as
   * the session list's 归档 does — branches and subagents with it, and it can be unarchived there. One still in a turn
   * is refused unless `stop` is true: archiving closes its process and would cut the turn off.
   */
  /**
   * session_rename (2026-11-11, the user: 最好能直接修改 session 的名字…给 AMO 补一个接口，让 AI 能够改 session 和 task 的名字):
   * the caller itself (no sessionId), or a session it started with session_start — the same ones it may archive.
   */
  async renamePeer(fromSessionId: Id, input: { sessionId?: unknown; title?: unknown }): Promise<Session> {
    const from = this.requireSession(fromSessionId);
    const id = input.sessionId === undefined || input.sessionId === null || input.sessionId === "" ? from.id : input.sessionId;
    if (typeof id !== "string") throw new HostError("bad_request", "sessionId must be a string");
    const title = boundedText(input.title, "title", 100);
    if (id !== from.id) {
      const s = this.store.getSession(id);
      if (!s || !startedPeer(from, s)) throw new HostError("bad_request", `会话 ${id} 不是你用 session_start 开的，不能改名：只能改你自己，或你自己开的会话（人开的、别的会话开的、forPerson 开给人的都不行）。`);
    }
    return this.renameSession(id, title);
  }

  /**
   * The sessions session_archive may take. A 小队's 领队 archives its own 队员 too, those it opened for the person among them
   * (R3-4 第二批 c: the AMO 维护 领队 could only ask the person to).
   */
  private mayArchive(from: Session, s: Session): boolean {
    return startedPeer(from, s) || memberOfLead(this.store, s.id, from.id);
  }

  /**
   * session_archive's `under` (R5-4): the caller itself or a session it may archive, and which of what hangs there the
   * batch may take — its own subagents and branches, the sessions it may archive, and what goes with those.
   */
  underScope(fromSessionId: Id, under: string): (s: Session) => boolean {
    const from = this.requireSession(fromSessionId);
    const root = this.store.getSession(under);
    if (!root || (root.id !== from.id && !this.mayArchive(from, root))) throw new HostError("bad_request", `会话 ${under} 不是你用 session_start 开的，不能归档它下面的：under 只能是你自己（${from.id}），或你自己开的会话。`);
    return (s) => {
      for (let x: Session | undefined = s; x; x = x.parentId ? this.store.getSession(x.parentId) : undefined) if (x.id === from.id || this.mayArchive(from, x)) return true;
      return false;
    };
  }

  async archivePeer(fromSessionId: Id, input: { sessionId?: unknown; stop?: unknown }): Promise<Session[]> {
    const from = this.requireSession(fromSessionId);
    if (typeof input.sessionId !== "string" || !input.sessionId) throw new HostError("bad_request", "sessionId is required");
    if (input.sessionId === from.id) throw new HostError("bad_request", "不能归档你自己：只能归档你用 session_start 开的会话。");
    const s = this.store.getSession(input.sessionId);
    if (!s || !this.mayArchive(from, s)) throw new HostError("bad_request", `会话 ${input.sessionId} 不是你用 session_start 开的，不能归档：只能归档你自己开的会话，或者你是小队领队时你小队的队员（人开的、别的会话开的、forPerson 开给人的都不行）。`);
    if (s.archivedAt) throw new HostError("bad_request", `会话 ${s.id} 已经归档了`);
    if (busy(s) && input.stop !== true) throw new HostError("conflict", `会话「${s.title || s.id}」还在跑（${s.status}），归档会打断它这一轮：等它做完再归档，或者带 stop: true 停掉它再归档。`);
    if (busy(s)) await this.interrupt(s.id).catch(() => undefined);
    return this.archive(s.id);
  }

  /**
   * 续发 (session_send, 2026-11-01 — a session running a staged test asked for it: 交付 → 复核 → 发下一阶段 without the
   * person relaying each stage): a session sends another message into one it started with session_start (the same
   * sessions session_archive may take), unasked, marked as from it. One in a turn — running, or waiting on the person —
   * gets it once that turn is over (the session's inbox, 2026-11-04: shown there meanwhile, kept across a restart);
   * several waiting go in together. With report, the turn's report reaches the caller first.
   */
  async sendPeer(fromSessionId: Id, input: { sessionId?: unknown; text?: unknown; withdraw?: unknown; edit?: unknown }): Promise<{ session: Session; delivered: boolean; waiting: number; seq?: number; background?: boolean; withdrawn?: boolean; edited?: boolean }> {
    const from = this.requireSession(fromSessionId);
    const matters = this.f.collab.matters;
    const given = (v: unknown) => v !== undefined && v !== null && v !== "";
    // 撤回 / 改写 (2026-11-25): one of the caller's messages still queued.
    if (given(input.withdraw) || given(input.edit)) {
      const m = given(input.withdraw) ? matters.withdraw(input.withdraw, from) : matters.rewrite(input.edit, input.text, from);
      const to = m.to.kind === "session" ? this.requireSession(m.to.sessionId) : from;
      return { session: to, delivered: false, waiting: this.inbox.held(to.id).length, ...(m.seq ? { seq: m.seq } : {}), ...(given(input.withdraw) ? { withdrawn: true } : { edited: true }) };
    }
    if (typeof input.sessionId !== "string" || !input.sessionId) throw new HostError("bad_request", "sessionId is required");
    if (input.sessionId === from.id) throw new HostError("bad_request", "不能发给你自己：只能发给你用 session_start 开的会话。");
    const s = this.store.getSession(input.sessionId);
    const text = boundedText(input.text, "text", 20_000);
    // 背景更新 (2026-11-25, the user 11-24): to one opened forPerson, it goes in with the person's next message, marked.
    if (s && !s.archivedAt && matters.openedForPersonBy(s.id) === from.id) {
      const m = matters.record({ from, to: { kind: "session", sessionId: s.id }, text, via: "background", open: { kind: "notice", title: titleFrom(text, "背景更新") }, mode: "background" }).mail;
      return { session: s, delivered: false, waiting: 0, ...(m.seq ? { seq: m.seq } : {}), background: true };
    }
    if (!s || !startedPeer(from, s)) throw new HostError("bad_request", `会话 ${input.sessionId} 不是你用 session_start 开的，不能往里发：只能发给你自己开的会话，或你 forPerson 开给人的（那样发的是背景更新，随人的下一条消息带进去）。`);
    if (s.archivedAt) throw new HostError("bad_request", `会话 ${s.id} 已经归档了：要接着做就用 session_start 开个新的。`);
    const delegated = matters.delegateOf(s.id, from.id) ?? matters.open({ scopeId: matters.scopeOf(from), kind: "delegate", title: s.title || titleFrom(text, "派活"), owner: sessionParty(from.id), sessions: [s.id] });
    const matter = matters.update(delegated.id, { waitingOn: [sessionParty(s.id)] }, sessionParty(from.id));
    const m = await matters.post({ from, to: { kind: "session", sessionId: s.id }, text, via: "send", matter, mode: "auto", origin: { kind: "send", from: from.title || "未命名会话", sessionId: from.id } });
    const delivered = m.receipts?.[0]?.state !== "queued";
    return { session: this.requireSession(s.id), delivered, waiting: this.inbox.held(s.id).length, ...(m.seq ? { seq: m.seq } : {}) };
  }

  /**
   * An agent's effort (session_start, task_plan_propose; 2026-10-26): checked against the model the new session will
   * run (`chosen`, else the person's default in 设置 → 模型, else the CLI's), as its CLI names them; unchecked when the
   * list cannot be had.
   */
  /**
   * 开会话's permission (2026-10-29, the person's decision after a session started with `write` asked them about every
   * read-only command): left out, the new session keeps the caller's own (on the same CLI; on another, that CLI's
   * default); and it is never wider than the caller's — a level that would be is refused, a default that would be is
   * brought down to the caller's level.
   */
  private async peerPermission(from: Session, profileId: Id, level: PermissionLevel | null, personChose = false): Promise<string | undefined> {
    const runtime = this.requireProfile(profileId).runtime;
    if (!isPeerRuntime(runtime)) return undefined;
    const choices = await this.f.config.choices(profileId).catch(() => null);
    if (personChose && level) return peerPermission(null, runtime, level, choices);
    const callerPermission = isPeerRuntime(from.runtime) ? from.options.permission || (await this.f.config.choices(from.profileId).catch(() => null))?.defaultPermission || "" : "";
    const caller = isPeerRuntime(from.runtime) && callerPermission ? { runtime: from.runtime, permission: callerPermission } : null;
    return peerPermission(caller, runtime, level, choices);
  }

  /**
   * A session an agent sets up for later (duty_save, 2026-10-31): model, permission and effort as session_start takes
   * them; the permission left out is the caller's own (an unattended session that asks would wait for nobody).
   */
  async optionsFor(fromSessionId: Id, input: { model?: unknown; permission?: unknown; effort?: unknown }): Promise<{ profileId: Id; options: SessionOptions }> {
    const from = this.requireSession(fromSessionId);
    const picked: { profileId: Id; model?: string } = typeof input.model === "string" && input.model.trim() ? await this.modelByRef(input.model.trim()) : { profileId: from.profileId };
    let options: SessionOptions = picked.model ? { model: picked.model } : {};
    let level: PermissionLevel | null = null;
    if (input.permission !== undefined && input.permission !== null && input.permission !== "") {
      level = PERMISSION_LEVELS.find((l) => l === input.permission) ?? null;
      if (!level) throw new HostError("bad_request", `permission must be one of: ${PERMISSION_LEVELS.join(", ")}`);
    }
    const permission = await this.peerPermission(from, picked.profileId, level);
    if (permission) options = { ...options, permission };
    if (typeof input.effort === "string" && input.effort.trim()) options = { ...options, effort: await this.effortFor(picked.profileId, picked.model, input.effort.trim()) };
    return { profileId: picked.profileId, options };
  }

  /** session_start's `setup`: the 子会话设定 of that name sent to the caller (null when none is asked for). */
  private setupOf(fromId: Id, name: unknown): SubsessionSetup | null {
    if (name === undefined || name === null || name === "") return null;
    if (typeof name !== "string") throw new HostError("bad_request", "setup must be the name of a 子会话设定, e.g. 子会话·Opus·high");
    const want = name.trim().replace(/^@/, "");
    const all = readSetups(this.store, fromId);
    const hit = all.find((s) => s.name === want);
    if (hit) return hit;
    throw new HostError(
      "bad_request",
      all.length
        ? `没有叫「${want}」的子会话设定。人发给你的有：${all.map((s) => `「${s.name}」`).join("、")}`
        : `没有叫「${want}」的子会话设定：人还没在发给你的消息里 @ 过子会话。去掉 setup，自己用 model、effort 开。`,
    );
  }

  /**
   * 设置 → 子会话's defaults for a model as a sub-session: its own entry's (the account's entry is the default model's
   * own), else the account's fast and permission (an effort only fits the list of the model it was set for).
   */
  private noteDefaults(profileId: Id, model: string | null): Pick<SubsessionNote, "effort" | "fast" | "permission"> {
    const notes = this.f.config.subsessionNotes().filter((n) => n.profileId === profileId);
    const own = notes.find((n) => (n.model ?? null) === model);
    const account = notes.find((n) => n.model === null);
    const fast = own?.fast ?? account?.fast;
    const permission = own?.permission ?? account?.permission;
    return { ...(own?.effort ? { effort: own.effort } : {}), ...(fast !== undefined ? { fast } : {}), ...(permission ? { permission } : {}) };
  }

  /** The model a session of `profileId` would run (the chosen one, else the profile's default), as its CLI lists it. */
  private async modelOption(profileId: Id, chosen: string | undefined): Promise<ModelOption | undefined> {
    const choices = await this.f.config.choices(profileId).catch(() => null);
    if (!choices?.models.length) return undefined;
    const model = chosen ?? fillDefaults({}, choices, readModelPrefs(this.store)[profileId]).model;
    return choices.models.find((m) => m.id === model) ?? choices.models.find((m) => m.isDefault) ?? choices.models[0];
  }

  /** Keeps 子会话设定 sent with a message to this session (POST /api/sessions/:id/messages, a task's first session). */
  rememberSetups(sessionId: Id, setups: readonly SubsessionSetup[]): void {
    this.requireSession(sessionId);
    for (const s of setups) this.requireProfile(s.profileId);
    rememberSetups(this.store, sessionId, setups);
  }

  async effortFor(profileId: Id, chosen: string | undefined, want: string): Promise<string> {
    const choices = await this.f.config.choices(profileId).catch(() => null);
    if (!choices?.models.length) return want;
    const model = chosen ?? fillDefaults({}, choices, readModelPrefs(this.store)[profileId]).model;
    const runs = choices.models.find((m) => m.id === model) ?? choices.models.find((m) => m.isDefault) ?? choices.models[0]!;
    const name = `${this.requireProfile(profileId).label}（${runs.label}）`;
    if (!runs.efforts.length) throw new HostError("bad_request", `${name} 没有思考强度可选，去掉 effort 再开`);
    const hit = runs.efforts.find((e) => e.toLowerCase() === want.toLowerCase());
    if (!hit) throw new HostError("bad_request", `${name} 的 effort 只能是：${runs.efforts.join(", ")}`);
    return hit;
  }

  /**
   * An agent's model (session_start, task_plan_propose; 2026-10-26: 「@ 开子会话」 picks a model of an account, not only
   * the account): a model profile as amo_whoami names it; or "<profile>/<model>", one of that profile's models by id or
   * name; or a model's id or name in any profile's list (the first profile that has it).
   */
  async modelByRef(ref: string): Promise<{ profileId: Id; model?: string }> {
    try {
      return { profileId: this.host.profileByRef(ref).id };
    } catch (err) {
      const slash = ref.indexOf("/");
      const named = slash > 0 ? this.profiles.find((p) => !p.hidden && [p.id, p.label].some((x) => x.toLowerCase() === ref.slice(0, slash).trim().toLowerCase())) : undefined;
      const want = (named ? ref.slice(slash + 1) : ref).trim().toLowerCase();
      for (const p of named ? [named] : this.profiles.filter((x) => !x.hidden)) {
        const choices = await this.f.config.choices(p.id).catch(() => null);
        const m = choices?.models.find((x) => x.id.toLowerCase() === want || x.label.toLowerCase() === want);
        if (m) return m.isDefault ? { profileId: p.id } : { profileId: p.id, model: m.id };
      }
      if (named) throw new HostError("bad_request", `${named.label} 没有型号 ${ref.slice(slash + 1).trim()}`);
      throw err;
    }
  }

  /** A live project (or the common space) by id, name or folder path, as project_context lists them. */
  workspaceByRef(ref: unknown): Workspace {
    if (typeof ref !== "string") throw new HostError("bad_request", "workspace must be a project's name, id or path");
    const want = ref.trim();
    const norm = (p: string) => resolve(p).replace(/[\\/]+$/, "").toLowerCase();
    const live = this.store.listWorkspaces().filter((w) => !w.archivedAt);
    const found = live.find((w) => w.id === want) ?? live.find((w) => w.name.toLowerCase() === want.toLowerCase()) ?? live.find((w) => norm(w.path) === norm(want));
    if (!found) throw new HostError("bad_request", `project ${want} not found; choose one of: ${live.filter((w) => !isCommon(w)).map((w) => w.name).join(", ")}`);
    return found;
  }

  /**
   * session_start's report (2026-10-22, after a session stopped by the person reported a half answer as done and its
   * real end went unreported): each turn of the session that ends is told to the one that started it, once — done
   * (its last reply, or only a line when it already left that session mail during the turn), stopped by the person
   * (no answer yet; the turn that finishes the work reports it), or failed (its error). A turn waiting for the person
   * has not ended. Which turn was told last is kept, so a restart neither repeats nor loses one.
   */
  watchReports(): void {
    this.dropForks(JSON.parse(this.store.getKv(FORKING_KEY)?.value ?? "[]") as Id[]);
    this.store.deleteKv(FORKING_KEY);
    this.host.on("event", (e) => {
      if (e.type !== "session.upserted") return;
      if (e.session.reportTo) this.checkReport(e.session);
    });
    // The inbox (session_send's messages among them) after the reports: the caller hears of the turn first.
    this.inbox.watch();
  }

  private checkReport(s: Session): void {
    // A copy of a remote session (远程 step 2) is reported where it runs, never again from here.
    if (isRemoteCopy(s)) return;
    if (!s.reportTo || s.archivedAt || !(s.status === "idle" || s.status === "completed" || s.status === "interrupted" || s.status === "error")) return;
    const [turn] = this.store.findItems(s.id, "turn", {}, { newest: true, limit: 1 });
    if (!turn || turn.type !== "turn" || turn.state === "running") return;
    const key = `report-turn:${s.id}`;
    if (this.store.getKv(key)?.value === turn.id) return;
    this.store.setKv(key, turn.id);
    // 叫醒条件 (R3-4 A3): one that reports only at a handoff wakes its caller for a turn only when stuck — an error, or a
    // usage limit it now waits on; its handoff comes through reportHandoff. Stopped by the person: they are on it.
    if (this.reportWhen(s.id) === "handoff" && !this.stuck(s, turn)) return;
    const to = s.reportTo;
    // 2026-11-25: the turn's result is a message of the 委派事项 (本机的事项) — 「内容同上」 only when what the session sent
    // there during the turn already holds its last reply (turnResult) — into the caller's inbox (2026-11-04): it goes in
    // once the caller is free.
    const matters = this.f.collab.matters;
    const matter = matters.delegateOf(s.id, to) ?? null;
    const text = matters.turnResult(s, turn, to, matter?.id);
    if (matter && turn.state !== "interrupted") matters.update(matter.id, { waitingOn: [] }, sessionParty(s.id));
    const origin = { kind: "report" as const, from: s.title || "未命名会话", sessionId: s.id, state: turn.state === "interrupted" ? ("stopped" as const) : turn.state === "failed" ? ("failed" as const) : ("done" as const) };
    this.postReport(s, to, text, matter, origin);
  }

  /**
   * What the person said to it directly since it last woke its caller (R3-4 第二批 a: the AMO 维护 领队 stopped a 队员 that
   * was following the person's own words, which it had not seen). Its own messages: a user item with no origin (not
   * another session's, not a report), not its first message (its starter's). The newest few, each on one line. By the
   * items' order (seq), not their times: a runtime may store a message after its turn.
   */
  private personSince(s: Session): string {
    const key = REPORT_PERSON_KEY + s.id;
    const marked = this.store.getKv(key)?.value;
    const after = marked !== undefined ? Number(marked) || 0 : this.personToldBefore(s);
    const users = this.store.findItems(s.id, "user", {}, { after });
    const first = this.store.findItems(s.id, "user", {}, { limit: 1 })[0]?.id;
    const last = users.at(-1);
    if (last) this.store.setKv(key, String(last.seq));
    const said = users.flatMap((u) => {
      const text = u.id !== first ? personTyped(u) : null;
      return text ? [{ createdAt: u.createdAt, text }] : [];
    });
    if (!said.length) return "";
    const shown = said.slice(-PERSON_SHOWN);
    const when = (iso: string) => {
      const d = new Date(iso);
      return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    };
    const line = (t: string) => {
      const one = t.trim().replace(/\s*\n\s*/g, " / ");
      return one.length > PERSON_LINE_MAX ? `${one.slice(0, PERSON_LINE_MAX)}…` : one;
    };
    return [
      "",
      "",
      `【这段时间人直接对它说过的话（${said.length} 条）：它照这些做的，不算越权】`,
      ...(said.length > shown.length ? [`（前面还有 ${said.length - shown.length} 条，见它的对话）`] : []),
      ...shown.map((u) => `- ${when(u.createdAt)}：${line(u.text)}`),
    ].join("\n");
  }

  /**
   * Where personSince starts for a session with no mark yet: after its last report to its caller, or from its start when
   * it never reported. R3-22 (2026-12-05): the mark came with R3-4 第二批, and the first report of a session started
   * before then carried every word since its start — the AMO 维护 领队 got 「12-03 21:07：先修 main.ts:613…」 with a report
   * of 12-04, said a day before, long dealt with. By the times here: a report has no item of the session to count by.
   */
  private personToldBefore(s: Session): number {
    const last = this.store
      .listMailFrom(s.id)
      .filter((m) => m.via === "report" && m.to.kind === "session" && m.to.sessionId === s.reportTo)
      .at(-1);
    if (!last) return 0;
    return this.store.findItems(s.id, "user").filter((u) => u.createdAt <= last.createdAt).at(-1)?.seq ?? 0;
  }

  /** How a session started with session_start wakes its caller (REPORT_WHEN_KEY): each turn, or only at a handoff or when stuck. */
  reportWhen(sessionId: Id): ReportWhen {
    return reportWhenFor(this.store, sessionId);
  }

  /** A turn that ended stuck (R3-4 A3): an error, or a usage limit the session now waits on. */
  stuck(s: Session, turn: Extract<SessionItem, { type: "turn" }>): boolean {
    return turn.state === "failed" || !!s.wake?.limit;
  }

  /**
   * handoff_submit by a session that reports back (R3-4 A3): its caller hears of it now — the handoff in full, or that it
   * is stuck and why. One reporting each turn says it in its turn's report anyway: told only when stuck.
   */
  reportHandoff(sessionId: Id, summary: string, stuck: boolean): boolean {
    const s = this.store.getSession(sessionId);
    if (!s?.reportTo || s.archivedAt || isRemoteCopy(s)) return false;
    if (this.reportWhen(s.id) !== "handoff" && !stuck) return false;
    const matters = this.f.collab.matters;
    const matter = matters.delegateOf(s.id, s.reportTo) ?? null;
    const text = stuck ? `卡住了：\n\n${summary}` : `交接了（handoff_submit）：\n\n${summary}`;
    this.postReport(s, s.reportTo, text, matter, { kind: "report" as const, from: s.title || "未命名会话", sessionId: s.id, state: stuck ? ("failed" as const) : ("done" as const) });
    return true;
  }

  private postReport(s: Session, to: Id, textIn: string, matter: Matter | null, origin: { kind: "report"; from: string; sessionId: Id; state: "done" | "stopped" | "failed" }): void {
    const matters = this.f.collab.matters;
    const text = textIn + this.personSince(s);
    matters.post({ from: s, to: { kind: "session", sessionId: to }, text, via: "report", matter, open: { kind: "delegate", title: s.title || "派活" }, mode: "auto", origin }).catch(() => {
      // The caller is gone or archived: the report is still kept in the 委派事项 (only recorded: nowhere to put it in).
      try {
        this.f.collab.sendMail(s.id, { kind: "session", sessionId: to }, text, { via: "report", hold: true, ...(matter ? { matter: matter.id } : {}) });
      } catch {
        // Nowhere to report to.
      }
    });
  }
}

/** Since when the person's own messages to a session were told to its caller (personSince). */
const REPORT_PERSON_KEY = "report-person:";
/** Branches being made (fillFork): a JSON list of session ids. */
const FORKING_KEY = "sessions.forking";

/**
 * From now on (a session joining a 小队, R3-22): what the person said to it before is not told to its caller. 设为领队
 * takes in sessions it opened before; words said to them then were between the person and that session.
 */
export function personToldFromNow(store: Pick<Store, "findItems" | "setKv">, sessionId: Id): void {
  const [last] = store.findItems(sessionId, "user", {}, { newest: true, limit: 1 });
  if (last) store.setKv(REPORT_PERSON_KEY + sessionId, String(last.seq));
}
/** How many of them, and how much of each, a report carries. */
const PERSON_SHOWN = 8;
const PERSON_LINE_MAX = 600;

/** The session that opened this one for the person (session_start forPerson), which then has no startedBy. */
export const openedForPersonBy = (store: { getKv(key: string): { value: string } | undefined }, sessionId: Id): Id | null => store.getKv(FOR_PERSON_KEY + sessionId)?.value || null;

/** The wake rule a session was started with (REPORT_WHEN_KEY). */
export const reportWhenFor = (store: { getKv(key: string): { value: string } | undefined }, sessionId: Id): ReportWhen => (store.getKv(REPORT_WHEN_KEY + sessionId)?.value === "handoff" ? "handoff" : "each");

/** session_start's permission levels, as each runtime's own permission option. */
const PERMISSION_LEVELS = ["read-only", "write", "full"] as const;
type PermissionLevel = (typeof PERMISSION_LEVELS)[number];
type PeerRuntime = Exclude<Session["runtime"], "remote">;
const PERMISSIONS: Record<PeerRuntime, Record<PermissionLevel, string>> = {
  codex: { "read-only": "read-only", write: "workspace-write", full: "full-auto" },
  // write = 帮我审批 (10-29): 自动接受编辑 asked about every command, read-only ones too — narrower than the caller's
  // 帮我审批 and than Codex's and DSH's write, which run commands in their folder without asking.
  claude: { "read-only": "plan", write: "auto", full: "bypassPermissions" },
  dsh: { "read-only": "read-only", write: "workspace-write", full: "full-access" },
  agy: { "read-only": "plan", write: "accept-edits", full: "full-access" },
};
/** Each runtime's permission options, narrowest first (for 「不比开它的会话宽」 on the same CLI). */
const PERMISSION_ORDER: Record<PeerRuntime, string[]> = {
  codex: ["read-only", "ask", "workspace-write", "auto-review", "on-request", "full-auto"],
  claude: ["plan", "default", "acceptEdits", "auto", "bypassPermissions"],
  dsh: ["read-only", "workspace-write", "full-access"],
  agy: ["plan", "accept-edits", "full-access"],
};

function isPeerRuntime(runtime: string): runtime is PeerRuntime {
  return runtime in PERMISSIONS;
}

/** The level a permission amounts to across CLIs: 0 read-only, 1 write (anything between), 2 full. */
function permissionLevel(runtime: PeerRuntime, permission: string): number {
  return permission === PERMISSIONS[runtime]["read-only"] ? 0 : permission === PERMISSIONS[runtime].full ? 2 : 1;
}

/** Whether `permission` (of `runtime`) lets a session do more than the caller's: by order on the same CLI, by level across. */
function widerPermission(runtime: PeerRuntime, permission: string, callerRuntime: PeerRuntime, callerPermission: string): boolean {
  if (runtime === callerRuntime) {
    const order = PERMISSION_ORDER[runtime];
    const [a, b] = [order.indexOf(permission), order.indexOf(callerPermission)];
    if (a >= 0 && b >= 0) return a > b;
  }
  return permissionLevel(runtime, permission) > permissionLevel(callerRuntime, callerPermission);
}

/** 开会话's permission for a session of `runtime` (see SessionService.peerPermission); undefined = the model's default. */
export function peerPermission(caller: { runtime: PeerRuntime; permission: string } | null, runtime: PeerRuntime, level: PermissionLevel | null, choices: Pick<ProfileChoices, "permissions" | "defaultPermission"> | null): string | undefined {
  const usable = (id: string) => !choices || choices.permissions.some((p) => p.id === id && !p.unavailable);
  const forLevel = (l: PermissionLevel) => {
    const id = PERMISSIONS[runtime][l];
    // 帮我审批 needs Anthropic's classifier: a Claude Code session on another endpoint (GLM…) gets 自动接受编辑.
    return usable(id) ? id : runtime === "claude" && l === "write" ? "acceptEdits" : id;
  };
  if (level) {
    const permission = forLevel(level);
    if (caller && widerPermission(runtime, permission, caller.runtime, caller.permission)) {
      const allowed = PERMISSION_LEVELS.filter((l) => !widerPermission(runtime, forLevel(l), caller.runtime, caller.permission));
      throw new HostError("bad_request", `你自己的权限是 ${caller.permission}，开的会话不能比你宽：permission ${allowed.length ? `用 ${allowed.join(" 或 ")}，或者` : ""}不填（沿用你的）`);
    }
    return permission;
  }
  if (!caller) return undefined;
  if (caller.runtime === runtime) return caller.permission;
  const fallback = choices?.defaultPermission;
  if (!fallback || !widerPermission(runtime, fallback, caller.runtime, caller.permission)) return undefined;
  return forLevel(PERMISSION_LEVELS[permissionLevel(caller.runtime, caller.permission)]!);
}

/** How much of the new session's reply a report carries. */
const REPORT_MAX = 4000;

/** Checks the shape of a question reply (the answers' sizes are bounded: they go to the model as they are). */
function questionReply(body: unknown): QuestionReply {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  switch (b.action) {
    case "dismiss": {
      // 不答了 (2026-11-27): an optional reason, for the agent.
      const reason = typeof b.reason === "string" ? b.reason.trim().slice(0, 500) : "";
      return reason ? { action: "dismiss", reason } : { action: "dismiss" };
    }
    case "approve":
      return { action: b.action };
    case "revise": {
      const annotations = Array.isArray(b.annotations) ? b.annotations.filter((a): a is string => typeof a === "string") : [];
      // With annotations the words may be empty (checked again once they are put together).
      const feedback = annotations.length && !(typeof b.feedback === "string" && b.feedback.trim()) ? "" : boundedText(b.feedback, "feedback", 20_000);
      return { action: "revise", feedback, ...(annotations.length ? { annotations } : {}) };
    }
    case "submit":
      if (!b.values || typeof b.values !== "object" || Array.isArray(b.values)) throw new HostError("bad_request", "values must be an object");
      return { action: "submit", values: b.values as Record<string, unknown> };
    case "answer": {
      if (!Array.isArray(b.answers)) throw new HostError("bad_request", "answers must be a list");
      const answers: QuestionAnswer[] = b.answers.map((a: unknown) => {
        const x = a && typeof a === "object" ? (a as Record<string, unknown>) : {};
        if (typeof x.id !== "string") throw new HostError("bad_request", "every answer needs the id of its question");
        const selected = Array.isArray(x.selected) ? x.selected.filter((l): l is string => typeof l === "string") : [];
        const other = typeof x.other === "string" ? x.other : undefined;
        if (other && other.length > 20_000) throw new HostError("bad_request", "an answer is too long");
        return { id: x.id, selected, ...(other !== undefined ? { other } : {}), ...(x.skipped === true ? { skipped: true } : {}) };
      });
      return { action: "answer", answers };
    }
    default:
      throw new HostError("bad_request", `unknown action ${String(b.action)}`);
  }
}
