import { inTurn, LOCAL_PERSON, sessionParty, type Id, type LocalMessageVia, type MessageOrigin, type TaskNote, type MailMessage, type MailRecipient, type DecisionRequest, type DecisionCowork, type DecisionQuestion, type DecisionSquad, type ChecklistItem, type Session } from "@amo-studio/protocol";
import { newId } from "../../store/store.js";
import { LocalMatters } from "./matters.js";
import { LocalPendingSource } from "./pending-source.js";
import { HostError, boundedText, MAX_NOTE_CHARS, MAX_QUESTION_CHARS, MAX_OPTION_CHARS } from "../../core/shared.js";
import { Feature } from "../../core/feature.js";
import { squadTag } from "../../core/squads.js";

/** Collaboration (stage 5): notes and handoffs, mail, decision requests, checklists. */
export class CollabFeature extends Feature<"pending" | "sessions"> {
  /** 本机的事项和消息 (2026-11-25): every message here is one of a 事项's (matters.ts). */
  readonly matters = new LocalMatters(this.host);

  /**
   * 待我处理's local source (2026-11-25, source "local" of features/pending): registered once the 事项 are read, and told
   * whenever a message, a 事项 or a session's turn moves, or a task or topic changes (archived, its messages are not listed;
   * one without sessions says so by its own event only).
   */
  watchPending(): void {
    const source = new LocalPendingSource(this.matters, this.f.pending, {
      inbox: this.f.sessions.inbox,
      // 处理了 on a message waiting to be let in is 不送 (a 传话 is the person's to decide on its own card).
      dropAsk: (mail) => {
        if (!mail.relayId) this.updateMail(mail.id, { state: "dismissed" });
      },
    });
    this.f.pending.register(source);
    this.host.on("event", (e) => {
      if (e.type === "mail.upserted" || e.type === "matter.upserted" || e.type === "task.upserted" || e.type === "topic.upserted" || (e.type === "session.upserted" && (!inTurn(e.session.status) || e.session.archivedAt))) source.poke();
    });
  }

  taskNotes(taskId: Id): TaskNote[] {
    this.requireTask(taskId);
    return this.store.listTaskNotes(taskId);
  }

  /** A note on a task, by the person (`sessionId` null) or by a session of that task. */
  addTaskNote(taskId: Id, input: { text?: unknown; kind?: TaskNote["kind"] }, sessionId: Id | null = null): TaskNote {
    this.requireTask(taskId);
    const text = boundedText(input?.text, "text", MAX_NOTE_CHARS);
    if (sessionId && this.requireSession(sessionId).taskId !== taskId) throw new HostError("bad_request", "a session can only write to its own task (topic sessions have none; leave mail instead)");
    return this.keepNote(taskId, sessionId, input.kind, text);
  }

  /** A session's own note or handoff: on its task, or kept by the session alone when it is in none (a 小队's, R3-25). */
  addSessionNote(sessionId: Id, input: { text?: unknown; kind?: TaskNote["kind"] }): TaskNote {
    const s = this.requireSession(sessionId);
    if (s.taskId) return this.addTaskNote(s.taskId, input, sessionId);
    if (s.topicId) throw new HostError("bad_request", "你是专题会话，没有自己的任务：用 mailbox_send 给任务或它们的会话留言。");
    return this.keepNote(null, sessionId, input.kind, boundedText(input?.text, "text", MAX_NOTE_CHARS));
  }

  private keepNote(taskId: Id | null, sessionId: Id | null, kind: TaskNote["kind"] | undefined, text: string): TaskNote {
    const note: TaskNote = { id: newId("note"), taskId, sessionId, kind: kind === "handoff" ? "handoff" : "progress", text, createdAt: new Date().toISOString() };
    this.store.addTaskNote(note);
    this.publish({ type: "task.note.added", note });
    return note;
  }

  /**
   * Mail by recipient; `forTaskId` / `forTopicId`: everything left for that task or topic or for any of its own
   * sessions.
   */
  mail(filter: { sessionId?: Id; taskId?: Id; topicId?: Id; forTaskId?: Id; forTopicId?: Id; states?: MailMessage["state"][] } = {}): MailMessage[] {
    const { forTaskId, forTopicId, ...rest } = filter;
    if (!forTaskId && !forTopicId) return this.store.listMail(rest);
    const sessions = new Set(this.store.listSessions(forTaskId ? { taskId: forTaskId } : { topicId: forTopicId! }).map((s) => s.id));
    return this.store
      .listMail(rest.states ? { states: rest.states } : {})
      .filter((m) => (m.to.kind === "session" ? sessions.has(m.to.sessionId) : m.to.kind === "task" ? m.to.taskId === forTaskId : m.to.topicId === forTopicId));
  }

  /**
   * A message for a session, a task or a topic from the person (`fromSessionId` null: Studio's own notes, the person's
   * POST /api/mail) or from a session, as a message of a new 事项 (or of `matter`) with a 「#seq」 and a receipt. Since
   * 2026-11-25 (plans/mail-release.md: agents no longer read a mailbox of their own) it goes into the recipient's
   * conversation by itself (deliveryMode: unless the session says 先问, or there is none to go into — then it waits for
   * the person). `hold`: only recorded — the answer to a decision, which watchAnswers puts in once the turn is over.
   */
  sendMail(fromSessionId: Id | null, to: unknown, textIn: unknown, opts: { via?: LocalMessageVia; matter?: Id; hold?: boolean } = {}): MailMessage {
    const text = boundedText(textIn, "text", MAX_NOTE_CHARS);
    const recipient = this.validRecipient(to);
    const from = fromSessionId ? this.requireSession(fromSessionId) : null;
    if (from && recipient.kind === "session" && recipient.sessionId === from.id) throw new HostError("bad_request", "a session cannot leave mail for itself");
    const matter = opts.matter ? (this.matters.get(opts.matter) ?? null) : null;
    const { mail, mode, target } = this.matters.record({ from, to: recipient, text, via: opts.via ?? (from ? "mail" : "note"), matter, ...(opts.hold ? { mode: "none" as const } : {}) });
    if (mode === "auto" && target) void this.matters.putIn(mail, target.id).catch((err: unknown) => this.log(`${target.id}: a message could not go into the session: ${err instanceof Error ? err.message : String(err)}`));
    return mail;
  }

  /**
   * mailbox_send (2026-11-25): a message in a 事项 — `replyTo` answers a message (to its sender, in its 事项), `matter`
   * writes in a 事项 (to its other side), otherwise a new 事项 to the session, task or topic named. It goes in by the
   * rule (localmail.ts deliveryMode). `withdraw` / `edit`: 撤回 or 改写 one of the caller's still queued.
   */
  async sendFromSession(sessionId: Id, args: { toSessionId?: unknown; toTaskId?: unknown; toTopicId?: unknown; text?: unknown; replyTo?: unknown; matter?: unknown; withdraw?: unknown; edit?: unknown }): Promise<MailMessage> {
    const from = this.requireSession(sessionId);
    const given = (v: unknown) => v !== undefined && v !== null && v !== "";
    if (given(args.withdraw)) return this.matters.withdraw(args.withdraw, from);
    if (given(args.edit)) return this.matters.rewrite(args.edit, args.text, from);
    const text = boundedText(args.text, "text", MAX_NOTE_CHARS);
    const replied = given(args.replyTo) ? this.matters.bySeq(args.replyTo) : null;
    let matter = given(args.matter) ? this.matters.resolve(args.matter, from) : null;
    if (replied && !matter && replied.matter) matter = this.matters.get(replied.matter) ?? null;
    let to: MailRecipient | null =
      typeof args.toSessionId === "string" && args.toSessionId
        ? { kind: "session", sessionId: args.toSessionId }
        : typeof args.toTaskId === "string" && args.toTaskId
          ? { kind: "task", taskId: args.toTaskId }
          : typeof args.toTopicId === "string" && args.toTopicId
            ? { kind: "topic", topicId: args.toTopicId }
            : null;
    if (!to && replied) {
      if (!replied.fromSessionId) throw new HostError("bad_request", `#${replied.seq} 是人写的：要问人，用 decision_request`);
      to = { kind: "session", sessionId: replied.fromSessionId === from.id ? (replied.to.kind === "session" ? replied.to.sessionId : "") : replied.fromSessionId };
      if (to.kind === "session" && !to.sessionId) throw new HostError("bad_request", `#${replied.seq} 是你自己发的：用 toSessionId 说发给谁`);
    }
    if (!to && matter) {
      // The other side of the 事项: its owner when the caller is not, else its one other bound session.
      const owner = matter.owner.startsWith("agent:") ? matter.owner.slice(6) : null;
      const others = matter.bindings.sessions.filter((id) => id !== from.id);
      if (owner && owner !== from.id) to = { kind: "session", sessionId: owner };
      else if (others.length === 1) to = { kind: "session", sessionId: others[0]! };
      else throw new HostError("bad_request", `事项 ${matter.no} 里不止一方（或只有你）：用 toSessionId 说发给谁`);
    }
    if (!to) throw new HostError("bad_request", "给 toSessionId、toTaskId 或 toTopicId；回话用 replyTo（消息编号），在事项里说用 matter");
    return this.matters.post({ from, to: this.validRecipient(to), text, via: "mail", matter, ...(replied?.seq ? { replyTo: replied.seq } : {}) });
  }

  /** The person: 已读 / 不送 (dismissed), 撤回 (`withdraw`) or 改写 (`text`) of a message still queued. */
  updateMail(id: Id, body: { state?: unknown; withdraw?: unknown; text?: unknown }): MailMessage {
    const mail = this.requireMail(id);
    if (body.withdraw === true) return this.matters.withdraw(mail.seq, null);
    if (typeof body.text === "string") return this.matters.rewrite(mail.seq, body.text, null);
    const state = body.state;
    if (state !== "read" && state !== "dismissed") throw new HostError("bad_request", "state must be read or dismissed");
    if (state === "dismissed" && mail.via === "relay" && mail.relayId) throw new HostError("bad_request", "这是一条传话：用传话的「不送」");
    const next = this.setMailState(mail, state);
    if (state !== "dismissed") return next;
    // 不送 (the person drops what waited for them): done with, as a 事项's message.
    const done = this.saveMail({ ...this.matters.setReceipts(next, "handled", undefined, true), ask: false });
    if (mail.matter) this.matters.update(mail.matter, {}, LOCAL_PERSON);
    return done;
  }

  /**
   * The person puts a message into a conversation; it goes in as a user message, marked as coming from AMO mail —
   * through the session's inbox (2026-11-04): an agent's words, so once the session's turn is over (立即发送 on the row
   * sends it at once).
   */
  /**
   * The person puts a message into a conversation (送进会话); it goes in marked as coming from where it came from —
   * through the session's inbox (2026-11-04): an agent's words, so once the session's turn is over (立即发送 on the row
   * sends it at once). A message of a 事项 (2026-11-25) says its 「#seq」 and how to answer; one from before reads as it
   * always did. Mail to a task without a session named goes into the task's latest main session.
   */
  async forwardMail(id: Id, input: { sessionId?: unknown } = {}): Promise<MailMessage> {
    const mail = this.requireMail(id);
    if (mail.state === "forwarded") throw new HostError("conflict", "this message was already forwarded");
    if (mail.withdrawnAt !== undefined) throw new HostError("conflict", "这条已经被发的一方撤回了");
    if (mail.via === "relay" && mail.relayId) throw new HostError("bad_request", "这是一条传话：用传话的「送进去」");
    const named = typeof input.sessionId === "string" && input.sessionId ? input.sessionId : null;
    const target = mail.to.kind === "session" ? mail.to.sessionId : (named ?? this.matters.targetSession(mail.to)?.id ?? null);
    if (!target) throw new HostError("bad_request", "name the session to forward this message to");
    const session = this.requireSession(target);
    if (mail.to.kind === "task" && session.taskId !== mail.to.taskId) throw new HostError("bad_request", "that session is not part of the task the message was left for");
    if (mail.to.kind === "topic" && session.topicId !== mail.to.topicId) throw new HostError("bad_request", "that session is not one of the topic's own sessions");
    if (mail.matter) return this.matters.putIn(mail, target);
    const r = await this.f.sessions.inbox.put(target, this.mailAsMessage(mail), this.mailOrigin(mail));
    const next = this.setMailState(mail, "forwarded");
    return r.delivered ? this.matters.setReceipts(next, "delivered") : next;
  }

  decisions(filter: { state?: DecisionRequest["state"]; sessionId?: Id } = {}): DecisionRequest[] {
    return this.store.listDecisions(filter);
  }

  /**
   * `cowork`: a 协作 主控's question to its own person (teamrelay/cowork.ts ask, 2026-11-26). `questions`: a card of several
   * (DecisionRequest.questions; at most 10, the rest is the AI's to ask later).
   */
  requestDecisionFromSession(sessionId: Id, questionIn: unknown, optionsIn: unknown, cowork?: DecisionCowork, questionsIn?: DecisionQuestion[], itemIn?: string, notice = false): DecisionRequest {
    const s = this.requireSession(sessionId);
    // 小队 (R3-4 A4): which 小队 and 哪件事, copied now (the session may leave it before the person answers).
    const squad = onItem(squadTag(this.store, sessionId), itemIn);
    const d: DecisionRequest = { id: newId("dec"), sessionId, taskId: s.taskId, topicId: s.topicId, ...decisionCard(questionIn, optionsIn, questionsIn), state: "open", answer: null, createdAt: new Date().toISOString(), answeredAt: null, ...(notice ? { notice: true as const } : {}), ...(cowork ? { cowork } : {}), ...(squad ? { squad } : {}) };
    this.store.putDecision(d);
    this.publish({ type: "decision.upserted", decision: d });
    return d;
  }

  /**
   * A card of this session's that is still open (撤回 / 改, 2026-11-27, the user: 「提问卡片允许 AI 撤回或者修改」), or why not:
   * answered or declined, it cannot be taken back or changed — the AI asks again.
   */
  ownOpenDecision(sessionId: Id, idIn: unknown): DecisionRequest {
    const id = typeof idIn === "string" ? idIn.trim() : "";
    const d = id ? this.store.getDecision(id) : undefined;
    if (!d || d.sessionId !== sessionId) throw new HostError("not_found", `这个会话没有问过 ${id || "（没写编号）"} 这张卡片：写 decision_request 返回的 id（dec-…）`);
    if (d.state === "open") return d;
    const again = "情况变了就再问一张。";
    if (d.notice && d.state === "answered" && !d.answer) throw new HostError("conflict", `${d.id} 人已经点了「知道了」，撤不回也改不了。情况变了、人必须知道时再发一张。`);
    if (d.state === "answered") throw new HostError("conflict", `${d.id} 已经答了，撤不回也改不了（答案进你的对话）。${again}`);
    if (d.state === "declined") throw new HostError("conflict", `${d.id} 人已经不答了${d.declineReason ? `（${d.declineReason}）` : ""}。${again}`);
    throw new HostError("conflict", `${d.id} 已经撤回了。`);
  }

  /** 改 (2026-11-27): new question and options in place, the card marked 改过; the person's draft keeps what still fits (the card does). */
  editDecision(id: Id, questionIn: unknown, optionsIn: unknown, questionsIn?: DecisionQuestion[], cowork?: DecisionCowork, itemIn?: string): DecisionRequest {
    const d = this.store.getDecision(id);
    if (!d || d.state !== "open") throw new HostError("conflict", `decision ${id} is not open`);
    const card = decisionCard(questionIn, optionsIn, questionsIn);
    const next: DecisionRequest = { ...d, ...card, editedAt: new Date().toISOString(), ...(cowork ? { cowork } : {}), ...(d.squad ? { squad: onItem(d.squad, itemIn)! } : {}) };
    if (!card.questions) delete next.questions;
    this.store.putDecision(next);
    this.publish({ type: "decision.upserted", decision: next });
    return next;
  }

  /** Takes an open question off the person's screen (no answer goes back): the asking AI settled it another way, or took it back. */
  withdrawDecision(id: Id): DecisionRequest | null {
    const d = this.store.getDecision(id);
    if (!d || d.state !== "open") return null;
    const next: DecisionRequest = { ...d, state: "withdrawn", withdrawnAt: new Date().toISOString() };
    this.store.putDecision(next);
    this.publish({ type: "decision.upserted", decision: next });
    return next;
  }

  /**
   * 不答了 (2026-11-27, plans/cowork.md「11-27 用下来要改的」1, the user: 「给人家个按钮点击拒绝并且说出缘由」): the person answers
   * none of it, with a reason or not. It goes back to the AI as an answer would (a message once its turn is over); a 协作's
   * is recorded there too (cowork.ts recordDecision: 「X 没答：原因」 in the 事项, which stops waiting on them).
   */
  declineDecision(id: Id, reasonIn: unknown): DecisionRequest {
    const d = this.store.getDecision(id);
    if (!d) throw new HostError("not_found", `decision ${id} not found`);
    if (d.state !== "open") throw new HostError("conflict", d.state === "withdrawn" ? "这个问题已经收起了" : "this decision was already answered");
    const reason = typeof reasonIn === "string" ? reasonIn.trim().slice(0, 500) : "";
    // A window that does not know 知会 draws it as a question: its 不答了 is 知道了, with a reason it is what they wrote.
    if (d.notice) return reason ? this.answerDecision(id, reason) : this.seeNotice(id);
    const c = d.cowork;
    const why = reason ? `：${reason}` : "（没写原因）";
    const said = c
      ? `协作「${c.coworkTitle}」的${c.gate ? "确认" : "提问"}「${c.title}」（${c.gateLabel}），我没答${why}\n（Studio 会把这句记回协作的${c.matterNo ? `事项 ${c.matterNo}` : "群聊"}，你不用再发。情况变了就按现在的情况来，要我定的再问一张。）`
      : `你的问题「${d.question.split("\n")[0]}」我没答${why}`;
    const mail = this.sendMail(null, { kind: "session", sessionId: d.sessionId }, said, { via: "answer", hold: true });
    const next: DecisionRequest = { ...d, state: "declined", answeredAt: new Date().toISOString(), mailId: mail.id, ...(reason ? { declineReason: reason } : {}) };
    this.store.putDecision(next);
    this.publish({ type: "decision.upserted", decision: next });
    this.deliverAnswer(next);
    return next;
  }

  /**
   * 知道了 on a 知会 (R4-23, 2026-12-08): put away everywhere and kept as seen. No mail is made, so there is nothing to put
   * into the conversation now, after its turn, or by the next Host (watchAnswers goes by mailId).
   */
  seeNotice(id: Id): DecisionRequest {
    const d = this.store.getDecision(id);
    if (!d) throw new HostError("not_found", `decision ${id} not found`);
    if (!d.notice) throw new HostError("bad_request", "这是要回答的问题，不是知会");
    if (d.state !== "open") return d;
    const next: DecisionRequest = { ...d, state: "answered", answeredAt: new Date().toISOString() };
    this.store.putDecision(next);
    this.publish({ type: "decision.upserted", decision: next });
    return next;
  }

  /** Keeps what became of a 协作 question's answer there (DecisionCowork.recordedSeq); nothing else changes. */
  noteDecisionRecorded(id: Id, seq: number): void {
    const d = this.store.getDecision(id);
    if (d?.cowork) this.store.putDecision({ ...d, cowork: { ...d.cowork, recordedSeq: seq } });
  }

  /** A phone may still be showing the previous wording. Check and commit in the same turn. */
  respondToDecision(body: Record<string, unknown>): { ok: true } {
    const d = typeof body.id === "string" && this.store.getDecision(body.id);
    if (!d || d.state !== "open") throw new HostError("conflict", "这张卡已处理或已撤回");
    if (body.revision !== (d.editedAt ?? d.createdAt)) throw new HostError("conflict", "问题已修改，请看过新内容再答");
    if (body.action === "seen" && d.notice) this.seeNotice(d.id);
    else if (body.action === "decline" && !d.notice) this.declineDecision(d.id, body.reason);
    else if (body.action === "answer") {
      const answers = body.answers;
      if (!Array.isArray(answers) || answers.length !== (d.questions?.length || 1) || answers.some((a) => typeof a !== "string" || !a.trim() || a.length > MAX_QUESTION_CHARS)) {
        throw new HostError("bad_request", `请逐题回答，每题最多 ${MAX_QUESTION_CHARS} 字`);
      }
      this.answerDecision(d.id, answers[0], answers);
    } else throw new HostError("bad_request", "这张卡不支持该操作");
    return { ok: true };
  }

  answerDecision(id: Id, answerIn: unknown, answersIn?: unknown): DecisionRequest {
    const d = this.store.getDecision(id);
    if (!d) throw new HostError("not_found", `decision ${id} not found`);
    if (d.state !== "open") throw new HostError("conflict", d.state === "withdrawn" ? "这个问题已经收起了（AI 已经按你在对话里说的记下）" : "this decision was already answered");
    // A card of several (2026-11-26): an answer each, in order; the text answer is them numbered after their questions.
    const qs = d.questions ?? [];
    const answers = qs.length && Array.isArray(answersIn) ? qs.map((_, i) => (typeof answersIn[i] === "string" ? String(answersIn[i]).trim().slice(0, MAX_QUESTION_CHARS) : "")) : null;
    if (answers && answers.some((a) => !a)) throw new HostError("bad_request", `每个问题都要回答（${answers.map((a, i) => (a ? "" : `第 ${i + 1} 个`)).filter(Boolean).join("、")}还没答）`);
    const answer = answers ? (qs.length === 1 ? answers[0]! : answers.map((a, i) => `${i + 1}. ${qs[i]!.text.split("\n")[0]}：${a}`).join("\n")).slice(0, MAX_QUESTION_CHARS) : boundedText(answerIn, "answer", MAX_QUESTION_CHARS);
    // A 协作 gate's card repeats the whole question (the 推断回答 listed too): the answer names it by its title, and says Studio
    // records it in the 协作 itself (cowork.ts recordDecision) so the AI does not post it again.
    const c = d.cowork;
    const said = c ? `针对协作「${c.coworkTitle}」的${c.gate ? "确认" : "提问"}「${c.title}」（${c.gateLabel}），我的回答：${answers && answers.length > 1 ? "\n" : ""}${answer}\n（Studio 会把这句记回协作的${c.matterNo ? `事项 ${c.matterNo}` : "群聊"}，你不用再发一遍；是确认就照做，不是就按我说的改。）` : d.notice ? `你知会我的「${d.question.split("\n")[0]}」，我回一句：${answer}` : `针对你的问题「${d.question}」，我的决定：${answer}`;
    const mail = this.sendMail(null, { kind: "session", sessionId: d.sessionId }, said, { via: "answer", hold: true });
    const next: DecisionRequest = { ...d, state: "answered", answer, answeredAt: new Date().toISOString(), mailId: mail.id, ...(answers ? { answers } : {}) };
    this.store.putDecision(next);
    this.publish({ type: "decision.upserted", decision: next });
    this.deliverAnswer(next);
    return next;
  }

  /**
   * decision_request does not hold the turn, so the answer often comes after the turn ended — and then it sat in the
   * mailbox unread with nothing happening (2026-11-05, the user: "回复过慢，在会话结束之后才选完，则没有任何反应"; a
   * Codex session of 10-22 and a DSH one of 10-27 still had theirs unread). The answer waits while the turn runs and
   * goes into the conversation as a message once the session is out of its turn (the inbox: held while the session is
   * not free, see sessions/inbox.ts). Since 2026-11-25 that is the only way: mailbox_read, which could read it during
   * the turn, is gone (plans/mail-release.md).
   */
  watchAnswers(): void {
    this.host.on("event", (e) => {
      if (e.type === "session.upserted" && this.answersFor.has(e.session.id) && !inTurn(e.session.status)) this.forwardAnswers(e.session);
    });
    // Answers a Host before a restart had not handed on yet (a decision without mailId predates this: left as it was).
    for (const d of [...this.store.listDecisions({ state: "answered" }), ...this.store.listDecisions({ state: "declined" })]) if (d.mailId && this.store.getMail(d.mailId)?.state === "unread") this.deliverAnswer(d);
  }

  /** Sessions with an answered decision still to hand on: session id -> mail ids. */
  private readonly answersFor = new Map<Id, Set<Id>>();

  private deliverAnswer(d: DecisionRequest): void {
    const s = this.store.getSession(d.sessionId);
    // A subagent cannot take a message of its own, an archived session none: the answer stays mail, as before.
    if (!d.mailId || !s || s.archivedAt || s.kind === "sub") return;
    const ids = this.answersFor.get(s.id) ?? new Set<Id>();
    ids.add(d.mailId);
    this.answersFor.set(s.id, ids);
    if (!inTurn(s.status)) this.forwardAnswers(s);
  }

  private forwardAnswers(s: Session): void {
    const ids = this.answersFor.get(s.id);
    this.answersFor.delete(s.id);
    for (const id of ids ?? []) {
      if (this.store.getMail(id)?.state !== "unread") continue; // in already (the person sent it in, or a Host before 11-25's mailbox_read)
      void this.forwardMail(id).catch((err: unknown) => this.log(`${s.id}: the answer to a decision could not go into the session: ${err instanceof Error ? err.message : String(err)}`));
    }
  }

  /** Who a forwarded 留言 is from, as its row in the conversation says (2026-11-15, MessageOrigin). */
  private mailOrigin(mail: MailMessage): MessageOrigin {
    if (!mail.fromSessionId) return { kind: "mail", from: "我" };
    const from = this.store.getSession(mail.fromSessionId);
    return { kind: "mail", from: `会话「${from?.title || "会话"}」`, sessionId: mail.fromSessionId };
  }

  private mailAsMessage(mail: MailMessage): string {
    if (!mail.fromSessionId) return `[AMO 留言] 来自我：\n\n${mail.text}`;
    const from = this.store.getSession(mail.fromSessionId);
    if (mail.fromTopicId) {
      const topic = this.store.getTopic(mail.fromTopicId);
      return `[AMO 留言] 来自专题「${topic?.title || "未命名专题"}」的会话「${from?.title || "会话"}」：\n\n${mail.text}`;
    }
    const task = mail.fromTaskId ? this.store.getTask(mail.fromTaskId) : undefined;
    return `[AMO 留言] 来自任务「${task?.title || "未命名任务"}」的会话「${from?.title || "会话"}」：\n\n${mail.text}`;
  }

  private setMailState(mail: MailMessage, state: MailMessage["state"]): MailMessage {
    if (mail.state === state) return mail;
    return this.saveMail({ ...mail, state, handledAt: new Date().toISOString() });
  }

  private saveMail(mail: MailMessage): MailMessage {
    this.store.putMail(mail);
    this.publish({ type: "mail.upserted", mail });
    return mail;
  }

  private requireMail(id: Id): MailMessage {
    const m = this.store.getMail(id);
    if (!m) throw new HostError("not_found", `mail ${id} not found`);
    return m;
  }

  private validRecipient(to: unknown): MailRecipient {
    const r = to as Partial<{ kind: string; sessionId: string; taskId: string; topicId: string }> | null;
    if (r?.kind === "session" && typeof r.sessionId === "string") {
      this.requireSession(r.sessionId);
      return { kind: "session", sessionId: r.sessionId };
    }
    if (r?.kind === "task" && typeof r.taskId === "string") {
      this.requireTask(r.taskId);
      return { kind: "task", taskId: r.taskId };
    }
    if (r?.kind === "topic" && typeof r.topicId === "string") {
      this.requireTopic(r.topicId);
      return { kind: "topic", topicId: r.topicId };
    }
    throw new HostError("bad_request", "to must be { kind: \"session\", sessionId }, { kind: \"task\", taskId } or { kind: \"topic\", topicId }");
  }

  checklist(taskId?: Id): ChecklistItem[] {
    if (taskId) this.requireTask(taskId);
    return this.store.listChecklist(taskId);
  }

  /** Ticks or unticks a checklist step; a session may only tick its own task's steps. */
  setChecklistDone(id: Id, done: unknown, sessionId: Id | null = null): ChecklistItem {
    const item = this.store.getChecklistItem(id);
    if (!item) throw new HostError("not_found", `checklist item ${id} not found`);
    if (typeof done !== "boolean") throw new HostError("bad_request", "done must be true or false");
    if (sessionId && this.requireSession(sessionId).taskId !== item.taskId) throw new HostError("bad_request", "a session can only tick its own task's checklist");
    const next: ChecklistItem = { ...item, done, doneBySessionId: done ? sessionId : null, doneAt: done ? new Date().toISOString() : null };
    this.store.putChecklistItem(next);
    this.publish({ type: "checklist.upserted", item: next });
    return next;
  }
}

/** Which 事项 the card is about, when the asker names one (R4-14: a 领队 asks about many). */
const onItem = (squad: DecisionSquad | null, item: string | undefined): DecisionSquad | null => (squad && item?.trim() ? { ...squad, item: item.trim().slice(0, 120) } : squad);

/** A decision card's text: the question, its options, and a card of several's questions, each cut to size (at most 10). */
function decisionCard(questionIn: unknown, optionsIn: unknown, questionsIn?: DecisionQuestion[]): Pick<DecisionRequest, "question" | "options" | "questions"> {
  const question = boundedText(questionIn, "question", MAX_QUESTION_CHARS);
  const cut = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
  const optionsOf = (v: unknown) => (Array.isArray(v) ? v.filter((o): o is string => typeof o === "string" && !!o.trim()).map((o) => o.trim().slice(0, MAX_OPTION_CHARS)).slice(0, 6) : []);
  const options = optionsOf(optionsIn);
  const questions = (questionsIn ?? []).slice(0, 10).flatMap((q): DecisionQuestion[] => {
    const t = cut(q?.text, MAX_QUESTION_CHARS);
    if (!t) return [];
    const opts = optionsOf(q.options);
    const recommend = cut(q.recommend, MAX_OPTION_CHARS);
    const ifNoAnswer = cut(q.ifNoAnswer, 500);
    const detail = cut(q.detail, MAX_QUESTION_CHARS);
    return [{ text: t, ...(opts.length ? { options: opts } : {}), ...(recommend && opts.includes(recommend) ? { recommend } : {}), ...(ifNoAnswer ? { ifNoAnswer } : {}), ...(detail ? { detail } : {}) }];
  });
  return { question, options, ...(questions.length ? { questions } : {}) };
}
