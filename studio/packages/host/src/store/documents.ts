import type { DatabaseSync } from "node:sqlite";
import type { PermissionRule, PermissionRuleRef, ViewPack, Annotation, CanvasCallout, CanvasDoc, ChatMark, ChecklistItem, DecisionRequest, FileMark, GitReviewComment, Id, MailMessage, Matter, ScheduleProposal, Relay, TaskNote, TaskPlan, TodoItem, TopicDoc } from "@amo-studio/protocol";
import { str, type Row } from "./rows.js";

/** One answered request (R5-3): the whole command, who approved it and by which rules. */
export interface PermissionLogEntry {
  sessionId: Id;
  at: string;
  kind: "command" | "read" | "workflow";
  text: string;
  /** A sub-agent's request: its id (the rules counted were its parent session's). */
  agent?: string;
  state: string;
  by: "rule" | "person";
  rules: PermissionRuleRef[];
}

/**
 * The features' document tables (stage 16 split out of store.ts): each row keeps the whole entity as JSON in `body`,
 * with the columns it is looked up by beside it. Store extends this; callers keep using `store.putAnnotation(…)`.
 */
export abstract class DocumentStore {
  abstract readonly db: DatabaseSync;

  // 审批规则 (R5-3)

  putPermissionRule(r: PermissionRule): void {
    this.db.prepare("INSERT INTO permission_rules (id, body, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body").run(r.id, JSON.stringify(r), r.createdAt);
  }

  listPermissionRules(): PermissionRule[] {
    return (this.db.prepare("SELECT body FROM permission_rules ORDER BY created_at, rowid").all() as Row[]).map((r) => JSON.parse(str(r.body)) as PermissionRule);
  }

  deletePermissionRule(id: Id): void {
    this.db.prepare("DELETE FROM permission_rules WHERE id = ?").run(id);
  }

  /** Adds an entry and drops those from before `keepFrom`. */
  addPermissionLog(e: PermissionLogEntry, keepFrom: string): void {
    this.db.prepare("DELETE FROM permission_log WHERE at < ?").run(keepFrom);
    this.db.prepare("INSERT INTO permission_log (session_id, at, body) VALUES (?, ?, ?)").run(e.sessionId, e.at, JSON.stringify(e));
  }

  listPermissionLog(): PermissionLogEntry[] {
    return (this.db.prepare("SELECT body FROM permission_log ORDER BY id").all() as Row[]).map((r) => JSON.parse(str(r.body)) as PermissionLogEntry);
  }

  // 查看包 (2026-10-23)

  putViewPack(p: ViewPack): void {
    this.db
      .prepare("INSERT INTO view_packs (id, session_id, workspace_id, updated_at, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, body = excluded.body")
      .run(p.id, p.sessionId, p.workspaceId, p.updatedAt, JSON.stringify(p));
  }

  getViewPack(id: Id): ViewPack | undefined {
    const r = this.db.prepare("SELECT body FROM view_packs WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as ViewPack);
  }

  /** A session's packs, newest first. */
  listViewPacks(sessionId: Id, limit = 50): ViewPack[] {
    return (this.db.prepare("SELECT body FROM view_packs WHERE session_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?").all(sessionId, limit) as Row[]).map((r) => JSON.parse(str(r.body)) as ViewPack);
  }

  // Topics' documents (stage 16)

  putTopicDoc(d: TopicDoc): void {
    this.db
      .prepare("INSERT INTO topic_docs (id, topic_id, created_at, body) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body")
      .run(d.id, d.topicId, d.createdAt, JSON.stringify(d));
  }

  getTopicDoc(id: Id): TopicDoc | undefined {
    const r = this.db.prepare("SELECT body FROM topic_docs WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as TopicDoc);
  }

  listTopicDocs(topicId: Id): TopicDoc[] {
    return (this.db.prepare("SELECT body FROM topic_docs WHERE topic_id = ? ORDER BY created_at, id").all(topicId) as Row[]).map((r) => JSON.parse(str(r.body)) as TopicDoc);
  }

  deleteTopicDoc(id: Id): void {
    this.db.prepare("DELETE FROM topic_docs WHERE id = ?").run(id);
  }

  // 主控's proposals (stage 16)

  putTaskPlan(p: TaskPlan): void {
    this.db
      .prepare("INSERT INTO task_plans (id, state, created_at, body) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, body = excluded.body")
      .run(p.id, p.state, p.createdAt, JSON.stringify(p));
  }

  getTaskPlan(id: Id): TaskPlan | undefined {
    const r = this.db.prepare("SELECT body FROM task_plans WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as TaskPlan);
  }

  listTaskPlans(): TaskPlan[] {
    return (this.db.prepare("SELECT body FROM task_plans ORDER BY created_at, id").all() as Row[]).map((r) => JSON.parse(str(r.body)) as TaskPlan);
  }

  // 传话 (stage 16)

  putRelay(r: Relay): void {
    this.db
      .prepare("INSERT INTO relays (id, state, created_at, body) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, body = excluded.body")
      .run(r.id, r.state, r.createdAt, JSON.stringify(r));
  }

  getRelay(id: Id): Relay | undefined {
    const r = this.db.prepare("SELECT body FROM relays WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as Relay);
  }

  listRelays(): Relay[] {
    return (this.db.prepare("SELECT body FROM relays ORDER BY created_at, id").all() as Row[]).map((r) => JSON.parse(str(r.body)) as Relay);
  }

  // Annotations, canvas and todos: structure only in stage 1, UI comes later.

  putAnnotation(a: Annotation): void {
    this.db
      .prepare("INSERT INTO annotations (id, session_id, item_id, body, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body")
      .run(a.id, a.sessionId, a.itemId, JSON.stringify(a), a.createdAt);
  }

  getAnnotation(id: Id): Annotation | undefined {
    const r = this.db.prepare("SELECT body FROM annotations WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as Annotation);
  }

  deleteAnnotation(id: Id): void {
    this.db.prepare("DELETE FROM annotations WHERE id = ?").run(id);
  }

  listAnnotations(sessionId: Id): Annotation[] {
    return (this.db.prepare("SELECT body FROM annotations WHERE session_id = ? ORDER BY created_at, id").all(sessionId) as Row[]).map(
      (r) => JSON.parse(str(r.body)) as Annotation,
    );
  }

  // Git Review line comments (S11-D)

  putReviewComment(c: GitReviewComment): void {
    this.db
      .prepare(
        "INSERT INTO review_comments (id, workspace_id, path, state, created_at, body) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, body = excluded.body",
      )
      .run(c.id, c.workspaceId, c.path, c.state, c.createdAt, JSON.stringify(c));
  }

  getReviewComment(id: Id): GitReviewComment | undefined {
    const r = this.db.prepare("SELECT body FROM review_comments WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as GitReviewComment);
  }

  listReviewComments(workspaceId: Id): GitReviewComment[] {
    return (this.db.prepare("SELECT body FROM review_comments WHERE workspace_id = ? ORDER BY created_at, id").all(workspaceId) as Row[]).map(
      (r) => JSON.parse(str(r.body)) as GitReviewComment,
    );
  }

  deleteReviewComment(id: Id): void {
    this.db.prepare("DELETE FROM review_comments WHERE id = ?").run(id);
  }

  // File marks (S12-D)

  putFileMark(m: FileMark): void {
    this.db
      .prepare(
        "INSERT INTO file_marks (id, workspace_id, topic_id, path, position, created_at, body) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET workspace_id = excluded.workspace_id, topic_id = excluded.topic_id, path = excluded.path, position = excluded.position, body = excluded.body",
      )
      .run(m.id, m.workspaceId, m.topicId ?? null, m.path, m.order, m.createdAt, JSON.stringify(m));
  }

  getFileMark(id: Id): FileMark | undefined {
    const r = this.db.prepare("SELECT body FROM file_marks WHERE id = ?").get(id) as Row | undefined;
    return r && fileMark(r);
  }

  /** All marks (`undefined`), a project's, or those outside every project (`null`); in their order. */
  listFileMarks(workspaceId?: Id | null): FileMark[] {
    const rows =
      workspaceId === undefined
        ? this.db.prepare("SELECT body FROM file_marks ORDER BY position, created_at DESC, id").all()
        : workspaceId === null
          ? this.db.prepare("SELECT body FROM file_marks WHERE workspace_id IS NULL ORDER BY position, created_at DESC, id").all()
          : this.db.prepare("SELECT body FROM file_marks WHERE workspace_id = ? ORDER BY position, created_at DESC, id").all(workspaceId);
    return (rows as Row[]).map(fileMark);
  }

  deleteFileMark(id: Id): void {
    this.db.prepare("DELETE FROM file_marks WHERE id = ?").run(id);
  }

  // Bookmarked passages of conversations (2026-10-19). The body keeps what was marked; where the session is now is
  // read when they are listed.

  putChatMark(m: ChatMark): void {
    const { taskId: _t, workspaceId: _w, sessionTitle: _s, exists: _e, ...kept } = m;
    this.db
      .prepare(
        "INSERT INTO chat_marks (id, topic_id, session_id, position, created_at, body) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET topic_id = excluded.topic_id, position = excluded.position, body = excluded.body",
      )
      .run(m.id, m.topicId, m.sessionId, m.order, m.createdAt, JSON.stringify(kept));
  }

  getChatMark(id: Id): ChatMark | undefined {
    const r = this.db.prepare("SELECT body FROM chat_marks WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as ChatMark);
  }

  listChatMarks(): ChatMark[] {
    return (this.db.prepare("SELECT body FROM chat_marks ORDER BY position, created_at DESC, id").all() as Row[]).map((r) => JSON.parse(str(r.body)) as ChatMark);
  }

  deleteChatMark(id: Id): void {
    this.db.prepare("DELETE FROM chat_marks WHERE id = ?").run(id);
  }

  // 画布审阅 (2026-10-27)

  putCallout(c: CanvasCallout): void {
    this.db
      .prepare("INSERT INTO canvas_callouts (id, topic_id, state, created_at, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, body = excluded.body")
      .run(c.id, c.topicId, c.state, c.createdAt, JSON.stringify(c));
  }

  getCallout(id: Id): CanvasCallout | undefined {
    const r = this.db.prepare("SELECT body FROM canvas_callouts WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as CanvasCallout);
  }

  /** A topic's bubbles still out (open or answered), oldest first, then the `closed` most recently made closed ones. */
  listCallouts(topicId: Id, closed = 0): CanvasCallout[] {
    const out = this.db.prepare("SELECT body FROM canvas_callouts WHERE topic_id = ? AND state != 'closed' ORDER BY created_at, id").all(topicId) as Row[];
    const done = closed ? (this.db.prepare("SELECT body FROM canvas_callouts WHERE topic_id = ? AND state = 'closed' ORDER BY created_at DESC, id DESC LIMIT ?").all(topicId, closed) as Row[]) : [];
    return [...out, ...done].map((r) => JSON.parse(str(r.body)) as CanvasCallout);
  }

  /** Open questions per topic: how many, and the oldest. */
  waitingQuestions(): Record<Id, { count: number; first: { id: Id; text: string; createdAt: string } }> {
    const out: Record<Id, { count: number; first: { id: Id; text: string; createdAt: string } }> = {};
    for (const r of this.db.prepare("SELECT topic_id, body FROM canvas_callouts WHERE state = 'open' ORDER BY created_at, id").all() as Row[]) {
      const c = JSON.parse(str(r.body)) as CanvasCallout;
      if (c.kind !== "question") continue;
      const topic = str(r.topic_id);
      const seen = out[topic];
      if (seen) seen.count++;
      else out[topic] = { count: 1, first: { id: c.id, text: c.text, createdAt: c.createdAt } };
    }
    return out;
  }

  putCanvas(doc: CanvasDoc): void {
    this.db
      .prepare("INSERT INTO canvas_docs (id, body, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at")
      .run(doc.id, JSON.stringify(doc), doc.updatedAt);
  }

  getCanvas(id: Id): CanvasDoc | undefined {
    const r = this.db.prepare("SELECT body FROM canvas_docs WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as CanvasDoc);
  }

  deleteCanvas(id: Id): void {
    this.db.prepare("DELETE FROM canvas_docs WHERE id = ?").run(id);
  }

  putTodo(todo: TodoItem): void {
    this.db
      .prepare("INSERT INTO todos (id, body, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body")
      .run(todo.id, JSON.stringify(todo), todo.createdAt);
  }

  getTodo(id: Id): TodoItem | undefined {
    const r = this.db.prepare("SELECT body FROM todos WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as TodoItem);
  }

  deleteTodo(id: Id): void {
    this.db.prepare("DELETE FROM todos WHERE id = ?").run(id);
  }

  listTodos(): TodoItem[] {
    return (this.db.prepare("SELECT body FROM todos ORDER BY created_at, id").all() as Row[]).map((r) => JSON.parse(str(r.body)) as TodoItem);
  }

  // Collaboration (stage 5)

  addTaskNote(note: TaskNote): void {
    this.db.prepare("INSERT INTO task_notes (id, task_id, session_id, body, created_at) VALUES (?, ?, ?, ?, ?)").run(note.id, note.taskId, note.sessionId, JSON.stringify(note), note.createdAt);
  }

  listTaskNotes(taskId: Id): TaskNote[] {
    return (this.db.prepare("SELECT body FROM task_notes WHERE task_id = ? ORDER BY created_at, id").all(taskId) as Row[]).map((r) => JSON.parse(str(r.body)) as TaskNote);
  }

  /** What one session wrote, with or without a task (R3-25). */
  listSessionNotes(sessionId: Id): TaskNote[] {
    return (this.db.prepare("SELECT body FROM task_notes WHERE session_id = ? ORDER BY created_at, id").all(sessionId) as Row[]).map((r) => JSON.parse(str(r.body)) as TaskNote);
  }

  putProposal(p: ScheduleProposal): void {
    this.db
      .prepare("INSERT INTO proposals (id, todo_id, state, body, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, body = excluded.body")
      .run(p.id, p.todoId, p.state, JSON.stringify(p), p.createdAt);
  }

  getProposal(id: Id): ScheduleProposal | undefined {
    const r = this.db.prepare("SELECT body FROM proposals WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as ScheduleProposal);
  }

  listProposals(filter: { state?: ScheduleProposal["state"]; todoId?: Id } = {}): ScheduleProposal[] {
    const where: string[] = [];
    const args: string[] = [];
    if (filter.state) (where.push("state = ?"), args.push(filter.state));
    if (filter.todoId) (where.push("todo_id = ?"), args.push(filter.todoId));
    const sql = `SELECT body FROM proposals${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at, id`;
    return (this.db.prepare(sql).all(...args) as Row[]).map((r) => JSON.parse(str(r.body)) as ScheduleProposal);
  }

  putChecklistItem(item: ChecklistItem): void {
    this.db
      .prepare("INSERT INTO checklist_items (id, task_id, position, body) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body")
      .run(item.id, item.taskId, item.position, JSON.stringify(item));
  }

  getChecklistItem(id: Id): ChecklistItem | undefined {
    const r = this.db.prepare("SELECT body FROM checklist_items WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as ChecklistItem);
  }

  listChecklist(taskId?: Id): ChecklistItem[] {
    const rows = taskId
      ? this.db.prepare("SELECT body FROM checklist_items WHERE task_id = ? ORDER BY position").all(taskId)
      : this.db.prepare("SELECT body FROM checklist_items ORDER BY task_id, position").all();
    return (rows as Row[]).map((r) => JSON.parse(str(r.body)) as ChecklistItem);
  }

  putMail(m: MailMessage): void {
    this.db
      .prepare(
        "INSERT INTO mail (id, to_session, to_task, to_topic, state, body, created_at, seq, matter, from_session) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET to_session = excluded.to_session, to_task = excluded.to_task, to_topic = excluded.to_topic, state = excluded.state, body = excluded.body, seq = excluded.seq, matter = excluded.matter",
      )
      .run(
        m.id,
        m.to.kind === "session" ? m.to.sessionId : null,
        m.to.kind === "task" ? m.to.taskId : null,
        m.to.kind === "topic" ? m.to.topicId : null,
        m.state,
        JSON.stringify(m),
        m.createdAt,
        m.seq ?? null,
        m.matter ?? null,
        m.fromSessionId,
      );
  }

  // 本机的事项 (2026-11-25, protocol/src/localmail.ts)

  /** The next 「#seq」 of a local message (one numbering for the Host). */
  nextMailSeq(): number {
    const r = this.db.prepare("SELECT MAX(seq) AS n FROM mail").get() as Row | undefined;
    return Number(r?.n ?? 0) + 1;
  }

  getMailBySeq(seq: number): MailMessage | undefined {
    const r = this.db.prepare("SELECT body FROM mail WHERE seq = ?").get(seq) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as MailMessage);
  }

  /** A 事项's messages, oldest first. */
  listMailInMatter(matterId: Id): MailMessage[] {
    return (this.db.prepare("SELECT body FROM mail WHERE matter = ? ORDER BY seq, created_at").all(matterId) as Row[]).map((r) => JSON.parse(str(r.body)) as MailMessage);
  }

  /** What a session sent (its 留言, session_send, 传话…), oldest first; `since`: created at or after. */
  listMailFrom(sessionId: Id, since?: string): MailMessage[] {
    const rows = since
      ? this.db.prepare("SELECT body FROM mail WHERE from_session = ? AND created_at >= ? ORDER BY created_at, id").all(sessionId, since)
      : this.db.prepare("SELECT body FROM mail WHERE from_session = ? ORDER BY created_at, id").all(sessionId);
    return (rows as Row[]).map((r) => JSON.parse(str(r.body)) as MailMessage);
  }

  /** Mail without a 「#seq」 (from before 2026-11-25), oldest first. */
  listMailWithoutSeq(): MailMessage[] {
    return (this.db.prepare("SELECT body FROM mail WHERE seq IS NULL ORDER BY created_at, id").all() as Row[]).map((r) => JSON.parse(str(r.body)) as MailMessage);
  }

  putMatter(m: Matter): void {
    this.db
      .prepare("INSERT INTO matters (id, scope_id, no, status, updated_at, body) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at, body = excluded.body")
      .run(m.id, m.scopeId, m.no, m.status, m.updatedAt, JSON.stringify(m));
  }

  getMatter(id: Id): Matter | undefined {
    const r = this.db.prepare("SELECT body FROM matters WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as Matter);
  }

  getMatterByNo(scopeId: Id, no: number): Matter | undefined {
    const r = this.db.prepare("SELECT body FROM matters WHERE scope_id = ? AND no = ?").get(scopeId, no) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as Matter);
  }

  nextMatterNo(scopeId: Id): number {
    const r = this.db.prepare("SELECT MAX(no) AS n FROM matters WHERE scope_id = ?").get(scopeId) as Row | undefined;
    return Number(r?.n ?? 0) + 1;
  }

  /** 事项, newest change first: of one scope (a task, or a topic's own sessions), or all; `open`: not closed. */
  listMatters(filter: { scopeId?: Id; open?: boolean } = {}): Matter[] {
    const where: string[] = [];
    const args: string[] = [];
    if (filter.scopeId) (where.push("scope_id = ?"), args.push(filter.scopeId));
    if (filter.open) where.push("status <> 'closed'");
    const sql = `SELECT body FROM matters${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC, id`;
    return (this.db.prepare(sql).all(...args) as Row[]).map((r) => JSON.parse(str(r.body)) as Matter);
  }

  getMail(id: Id): MailMessage | undefined {
    const r = this.db.prepare("SELECT body FROM mail WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as MailMessage);
  }

  /** Mail for a session, task and/or topic (any matches), optionally only in some states; oldest first. */
  listMail(filter: { sessionId?: Id; taskId?: Id; topicId?: Id; states?: readonly MailMessage["state"][] } = {}): MailMessage[] {
    const where: string[] = [];
    const args: string[] = [];
    const to: string[] = [];
    if (filter.sessionId) (to.push("to_session = ?"), args.push(filter.sessionId));
    if (filter.taskId) (to.push("to_task = ?"), args.push(filter.taskId));
    if (filter.topicId) (to.push("to_topic = ?"), args.push(filter.topicId));
    if (to.length) where.push(`(${to.join(" OR ")})`);
    if (filter.states?.length) (where.push(`state IN (${filter.states.map(() => "?").join(", ")})`), args.push(...filter.states));
    const sql = `SELECT body FROM mail${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at, id`;
    return (this.db.prepare(sql).all(...args) as Row[]).map((r) => JSON.parse(str(r.body)) as MailMessage);
  }

  putDecision(d: DecisionRequest): void {
    this.db
      .prepare("INSERT INTO decisions (id, session_id, task_id, state, body, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, body = excluded.body")
      .run(d.id, d.sessionId, d.taskId, d.state, JSON.stringify(d), d.createdAt);
  }

  getDecision(id: Id): DecisionRequest | undefined {
    const r = this.db.prepare("SELECT body FROM decisions WHERE id = ?").get(id) as Row | undefined;
    return r && (JSON.parse(str(r.body)) as DecisionRequest);
  }

  /** `sessionId` (R5-8): one session's, as 小队动态 shows what a 队员 asked the person. */
  listDecisions(filter: { state?: DecisionRequest["state"]; sessionId?: Id } = {}): DecisionRequest[] {
    const where = [...(filter.state ? ["state = ?"] : []), ...(filter.sessionId ? ["session_id = ?"] : [])];
    const rows = this.db.prepare(`SELECT body FROM decisions${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at, id`).all(...[filter.state, filter.sessionId].filter((v): v is string => !!v));
    return (rows as Row[]).map((r) => JSON.parse(str(r.body)) as DecisionRequest);
  }
}

/** A file mark from before 书签 has no kind or topic. */
function fileMark(r: Row): FileMark {
  const m = JSON.parse(str(r.body)) as FileMark;
  return { ...m, kind: "file", topicId: m.topicId ?? null };
}
