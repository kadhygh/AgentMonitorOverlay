import { taskLeadIn, type Id, type Session, type Task, type Topic } from "@amo-studio/protocol";
import type { Store } from "../store/store.js";
import { coworkCards } from "./cowork.js";
import { MEMBER_TASK_LEAD, squadCard, squadPlace, squadStamp, squadTopicOf } from "./squads.js";
import { MCP_SESSION_PREFIX } from "../store/kv-keys.js";

// Who a session is in AMO — 主控, 执行, a topic's own session or a branch — and what it was last told of it: the judgment
// several features make (relays, task plans, the inbox's role updates), here since 2026-11-06 (plans/host-structure.md
// 8c) so they do not reach into the guide feature for it. The card's text (roleCard) stays in features/guide/role.ts.

/** All the role needs of the Host: its store. */
export type RoleHost = { readonly store: Store };

export type AmoRole = "lead" | "worker" | "topic" | "fork";

/** What a role is worked out from: a stored session, or one about to start (its thread is told before it exists). */
export type RoleSubject = Pick<Session, "taskId" | "topicId" | "kind" | "workspaceId" | "runtime"> & Partial<Pick<Session, "id" | "title" | "squadId">>;

export interface RoleFacts {
  sessionId: Id | null;
  role: AmoRole;
  session: RoleSubject;
  task: Task | null;
  topic: Topic | null;
  /** Other topics whose canvases show the task as a reference card. */
  refTopics: Topic[];
  /** 任务主控 (2026-11-25): this session is its task's 主控 (taskLeadOf). */
  taskLead: boolean;
  /** The topic its 小队 is in (R5-10), when not its own: it reads it, it is not its 主控. */
  squadTopic: Topic | null;
}

/**
 * 任务主控 (2026-11-25, plans/collab-agent-spec.md §1, plans/collab-framework.md「主控是一个角色，三级范围」): the session
 * the person picked (Task.leadSessionId), else the first main session the person opened in the task — one no other
 * session started (`startedBy`), not archived. Its 执行会话 (session_start) report to it; the patrol (features/pending)
 * wakes it for what waits on it. null: the task has no such session.
 */
export function taskLeadOf(store: Store, taskId: Id): Id | null {
  return taskLeadIn(store.getTask(taskId), store.listSessions({ taskId }));
}

/** The 任务主控's card (plans/collab-agent-spec.md §1「任务主控」, its wording). */
export function taskLeadCard(task: Pick<Task, "title">): string {
  const name = task.title.split("\n").map((l) => l.trim()).find(Boolean) ?? "未命名任务";
  return `你是任务「${name}」的**主控**。你开的会话是执行会话：它们每一轮的结果自动回到你这里（作为那件委派事项的消息）；要补充或改口，用 \`session_send\`（还没送到时可以撤回、改写）。别的任务、别的会话给你的消息会自动进来，回话用 \`replyTo\` 回到原来那条线。和人聊定了设计、人要拉团队里别的人（程序、美术）一起做时，用 \`amo_tools\` 加载 coworkstart，调 \`cowork_start\` 拉起 AMO 中转上的协作（弹窗由人确认、选人，不用在对话里再问）。`;
}

/** What the session is: 主控 (its task is marked so, or it is a topic's own session), 执行, or a branch of one. */
export function roleFacts(host: RoleHost, sessionId: Id): RoleFacts {
  const session = host.store.getSession(sessionId);
  if (!session) throw new Error(`session ${sessionId} not found`);
  return subjectFacts(host, session);
}

/** The same for a session about to start (the role card of a thread told before it exists). */
export function subjectFacts(host: RoleHost, session: RoleSubject): RoleFacts {
  const task = session.taskId ? (host.store.getTask(session.taskId) ?? null) : null;
  const topicId = session.topicId ?? task?.topicId ?? null;
  const topic = topicId ? (host.store.getTopic(topicId) ?? null) : null;
  // In no task and no topic (a 小队's session, or one without an owner; R3-25): it does its work as a task's does.
  const role: AmoRole = !task && session.topicId ? "topic" : session.kind === "fork" ? "fork" : task?.lead ? "lead" : "worker";
  // A session about to start is the 任务主控 when the task has none yet (its first one; one session_start opens has a lead).
  const lead = task && session.kind === "main" ? taskLeadOf(host.store, task.id) : null;
  const taskLead = !!task && session.kind === "main" && (session.id ? lead === session.id : lead === null);
  const inSquad = session.id ? squadTopicOf(host.store, session.id) : null;
  const squadTopic = inSquad && inSquad.id !== topic?.id ? inSquad : null;
  return { sessionId: session.id ?? null, role, session, task, topic, refTopics: task ? refTopics(host, task).filter((t) => t.id !== squadTopic?.id) : [], taskLead, squadTopic };
}

/** The topics, other than its own, whose canvases show the task as a reference card. */
export function refTopics(host: RoleHost, task: Task): Topic[] {
  return host.store.listTopics().filter((t) => t.id !== task.topicId && !!host.store.getCanvas(t.id)?.nodes.some((n) => n.kind === "ref" && n.taskId === task.id));
}

/** Whether the session coordinates `topicId`: a 主控 task's session there, or the topic's own session. */
export function leadsTopic(host: RoleHost, sessionId: Id, topicId: Id): boolean {
  const f = roleFacts(host, sessionId);
  return f.topic?.id === topicId && (f.role === "lead" || f.role === "topic");
}
export const ROLE_NAME: Record<AmoRole, string> = { lead: "主控", worker: "执行", topic: "专题会话", fork: "分支" };

export const ROLE_DUTY: Record<AmoRole, string> = {
  lead:
    "你是主控：负责协调这个专题（不在专题里时是这个项目）的任务。把大的工作拆成平级的任务，给任务写说明（task_describe）；人让你用画布展开时，照 amo_guide 的 lead 一节在画布上排好分组和依赖（canvas_*），人没说就不动画布，把计划和决定写进专题文档（topic_doc_write）。具体的活交给各个任务的会话去做，让人可以直接和每个任务对话，要它们马上知道的用 task_message 传话；不要把重活都放进自己的子 agent 里。Studio 不替你建分支、不合并，人说开才开、说合才合。",
  worker:
    "你是执行：专注做好自己的任务。平时不用主动记进度：人让你记时用 task_note_add，一段工作要交给别的会话或人接手时用 handoff_submit。需要主控或别的任务知道的事用 mailbox_send；需要人拍板用 decision_request；本任务里要并行做一部分、或换个干净的上下文，可以用 session_start 再开一个会话。不要去改别的任务的内容。",
  topic: "你是专题会话：从专题的角度看全局、回答人的问题，和主控一样可以写专题文档、给任务写说明；人让你整理画布时再整理画布、标颜色。",
  fork: "你是某个会话的分支：在原会话的基础上试另一条路，原会话不受影响。身份和原任务相同。",
};


const oneLine = (s: string, max: number) => s.replace(/\s+/g, " ").slice(0, max);

// ---- what the session was last told -------------------------------------------------------------------------------

/** The parts of the card whose change the session hears about. */
interface RoleStamp {
  role: AmoRole;
  topic: { id: Id; title: string } | null;
  refs: Array<{ id: Id; title: string }>;
  description: string;
  /**
   * Its role in each 协作 (2026-11-25, 中转迭代讨论: 「role-stamp 把协作角色也算进去」): 「主控」「执行（事项 3）」「未分角色」.
   * Absent in stamps from before: counted as in none, so a session already in one hears its card once.
   */
  cowork?: Array<{ id: string; title: string; role: string }>;
  /** 任务主控 (2026-11-25). Absent in stamps from before: counted as not, so the task's 主控 hears its card once. */
  taskLead?: boolean;
  /** 小队 (R3-4, 2026-12-03): its 小队 part of the card, hashed (core/squads.ts); absent or "": in none. */
  squad?: string;
  /** The topic its 小队 is in (R5-10); absent: none. */
  squadTopic?: { id: Id; title: string } | null;
}

const stampKey = (sessionId: Id) => `role-stamp:${sessionId}`;

function stampOf(host: RoleHost, f: RoleFacts): RoleStamp {
  return {
    role: f.role,
    topic: f.topic ? { id: f.topic.id, title: f.topic.title } : null,
    refs: f.refTopics.map((t) => ({ id: t.id, title: t.title })),
    description: f.task?.description ?? "",
    cowork: f.sessionId ? coworkCards(host.store, f.sessionId).map((c) => ({ id: c.coworkId, title: c.title, role: c.role })) : [],
    taskLead: f.taskLead,
    squad: f.sessionId ? squadStamp(host.store, f.sessionId) : "",
    squadTopic: f.squadTopic ? { id: f.squadTopic.id, title: f.squadTopic.title } : null,
  };
}

/** Notes that the session now knows its card (it was just given it: instructions, or an update). */
export function recordRole(host: RoleHost, sessionId: Id): void {
  host.store.setKv(stampKey(sessionId), JSON.stringify(stampOf(host, roleFacts(host, sessionId))));
}

/**
 * The session was given its 协作 cards some other way (session_start with matter: in its first message), so its next
 * message does not tell them again. Without a stamp yet it is told with its instructions (which carry them).
 */
export function noteCoworkKnown(host: RoleHost, sessionId: Id): void {
  const raw = host.store.getKv(stampKey(sessionId))?.value;
  if (!raw) return;
  try {
    const stamp = JSON.parse(raw) as RoleStamp;
    host.store.setKv(stampKey(sessionId), JSON.stringify({ ...stamp, cowork: stampOf(host, roleFacts(host, sessionId)).cowork }));
  } catch {
    // A stamp it cannot read is replaced when the session is next told.
  }
}

/**
 * The session wrote its own task's 说明 (task_describe): it knows the new one, so its next message does not tell it
 * again (2026-10-22: it read as a change made by someone else). Other changes it was not told yet stay to tell.
 */
export function noteOwnDescription(host: RoleHost, sessionId: Id): void {
  const raw = host.store.getKv(stampKey(sessionId))?.value;
  if (!raw) return;
  try {
    const stamp = JSON.parse(raw) as RoleStamp;
    host.store.setKv(stampKey(sessionId), JSON.stringify({ ...stamp, description: stampOf(host, roleFacts(host, sessionId)).description }));
  } catch {
    // A stamp it cannot read is replaced when the session is next told.
  }
}

/**
 * A 领队 wrote 人定的 itself (R5-27, desk_squad_update decided): its card's 小队 part changed with it, and it is not sent the
 * whole part again for that. Other changes it was not told yet stay to tell.
 */
export function noteOwnSquadPart(host: RoleHost, sessionId: Id): void {
  const raw = host.store.getKv(stampKey(sessionId))?.value;
  if (!raw) return;
  try {
    const stamp = JSON.parse(raw) as RoleStamp;
    host.store.setKv(stampKey(sessionId), JSON.stringify({ ...stamp, squad: squadStamp(host.store, sessionId) }));
  } catch {
    // A stamp it cannot read is replaced when the session is next told.
  }
}

/**
 * What changed since the session was last told, one line each; `told()` once the message carrying them went out. A
 * session never told (one from before 2026-10-17, or a fork) is only noted: its card is what amo_whoami says — except its
 * 协作 roles, which it hears (拉进协作 is told this way, 2026-11-25).
 */
export function roleUpdate(host: RoleHost, sessionId: Id): { lines: string[]; told: () => void } {
  const raw = host.store.getKv(stampKey(sessionId))?.value;
  const now = stampOf(host, roleFacts(host, sessionId));
  let before: RoleStamp | null = null;
  try {
    before = raw ? (JSON.parse(raw) as RoleStamp) : null;
  } catch {
    before = null;
  }
  const lines = before ? changes(host, sessionId, before, now) : coworkChanges(host, sessionId, [], now.cowork ?? []);
  const told = () => {
    if (!before || lines.length) host.store.setKv(stampKey(sessionId), JSON.stringify(now));
  };
  return { lines, told };
}

// ---- the whole card, in a Claude session (R3-28, 2026-12-07) --------------------------------------------------------
// Claude Code keeps the first 4096 characters of an MCP server's instructions (379 of the 380 AMO sessions found in this
// computer's transcripts since 10-21 were cut, CLI 2.1.304 to 2.1.334). The general part took 3689 of them, so the card
// was cut after its first lines — and noted as told. Now the general part goes in the system prompt and the instructions
// are the card alone; a card still too long (what people write goes into it: templates, 协作 cards, 说明) goes whole with
// a message. The CLI shows a server's instructions once per conversation: not again when it is resumed, again after a
// compaction — then as the running process got them when it started.

/** How much of an MCP server's instructions Claude Code gives the model (characters). */
export const CLAUDE_INSTRUCTIONS_MAX = 4096;

const CUT_NOTE = "\n\n（角色卡太长，这里只有开头：完整的一份随消息给你，没看到就调 amo_whoami。）";

interface CardRecord {
  /** It has its whole card: the newest compaction's seq then (a later one may have dropped it). Absent: not yet. */
  whole?: number;
  /** What its last process (Codex: its thread, when last loaded) was started with: the card's stamp, and whether it was cut. */
  process?: { stamp: string; cut: boolean };
  /** Codex (R3-30): its conversation has AMO's general part — from its start, or told in a message later. */
  general?: "start" | "told";
}

const cardKey = (sessionId: Id) => `role-card:${sessionId}`;

function cardRecord(host: RoleHost, sessionId: Id): CardRecord | null {
  try {
    const v = JSON.parse(host.store.getKv(cardKey(sessionId))?.value ?? "null") as CardRecord | null;
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

const lastCompaction = (host: RoleHost, sessionId: Id): number => host.store.findItems(sessionId, "compaction", {}, { newest: true, limit: 1 })[0]?.seq ?? 0;

const processNow = (host: RoleHost, sessionId: Id, cut: boolean): NonNullable<CardRecord["process"]> => ({ stamp: JSON.stringify(stampOf(host, roleFacts(host, sessionId))), cut });

/** Compacted since it had its whole card, and what was shown again then was cut, older than what it was told, or nothing. */
const lostToCompaction = (host: RoleHost, sessionId: Id, rec: CardRecord): boolean =>
  rec.whole !== undefined && lastCompaction(host, sessionId) > rec.whole && (!rec.process || rec.process.cut || rec.process.stamp !== host.store.getKv(stampKey(sessionId))?.value);

/**
 * Its record before a new process is noted in it. What a compaction showed again is judged by the process it happened in:
 * one that lost the card is kept as due (R3-30: the new process's stamp would have hidden it).
 */
function beforeProcess(host: RoleHost, sessionId: Id): CardRecord | null {
  const rec = cardRecord(host, sessionId);
  if (!rec || !lostToCompaction(host, sessionId, rec)) return rec;
  const { whole: _, general, ...rest } = rec;
  return { ...rest, ...(general && rec.process ? { general } : {}) };
}

/** A Claude process starts: its card as instructions. `fresh`: a new conversation, which shows them to the model. */
export function cardInstructions(host: RoleHost, sessionId: Id, card: string, fresh: boolean): string {
  const cut = card.length > CLAUDE_INSTRUCTIONS_MAX;
  // A new conversation in a session that had one (R4-16, its record is gone) has none of what the old one was told.
  const before = fresh ? null : beforeProcess(host, sessionId);
  const stamped = !!host.store.getKv(stampKey(sessionId))?.value;
  // A copy of a conversation from outside Studio never had AMO: it is shown them too.
  const shown = fresh || (!before && !stamped);
  const next: CardRecord = { ...before, process: processNow(host, sessionId, cut) };
  if (shown && !cut) next.whole = lastCompaction(host, sessionId);
  host.store.setKv(cardKey(sessionId), JSON.stringify(next));
  // Resumed, what changed since it was told stays to tell: these instructions are not shown again.
  if (shown || !stamped) recordRole(host, sessionId);
  return cut ? card.slice(0, CLAUDE_INSTRUCTIONS_MAX - CUT_NOTE.length) + CUT_NOTE : card;
}

/**
 * Whether a Claude session's next message must carry its whole card: a card too long for the instructions; a session from
 * before R3-28, or a branch, whose conversation has only what was cut; after a compaction, when the instructions shown
 * again are cut or older than what it was told. `told()` once the message went out.
 */
export function wholeCardDue(host: RoleHost, sessionId: Id, card: string): { told: () => void } | null {
  const rec = cardRecord(host, sessionId);
  const compaction = lastCompaction(host, sessionId);
  let due: boolean;
  if (!rec) {
    // Nothing said in it yet: its instructions bring the card when it fits.
    const begun = !!host.store.getKv(stampKey(sessionId))?.value && host.store.lastItemSeq(sessionId) > 0;
    due = begun || card.length > CLAUDE_INSTRUCTIONS_MAX;
  } else if (rec.whole === undefined) due = true;
  else due = lostToCompaction(host, sessionId, rec);
  if (!due) {
    // Compacted, and shown what it was last told: what changes from here is told as usual.
    if (rec?.whole !== undefined && compaction > rec.whole) host.store.setKv(cardKey(sessionId), JSON.stringify({ ...rec, whole: compaction }));
    return null;
  }
  return {
    told: () => {
      host.store.setKv(cardKey(sessionId), JSON.stringify({ ...cardRecord(host, sessionId), whole: compaction }));
      recordRole(host, sessionId);
    },
  };
}

/** A branch of a Claude session: its conversation is a copy, with the card of the one it came from (or a cut one). */
export function branchCardDue(host: RoleHost, sessionId: Id): void {
  host.store.setKv(cardKey(sessionId), JSON.stringify({} satisfies CardRecord));
}

// ---- the same in a Codex session (R3-30, 2026-12-07) ----------------------------------------------------------------
// Codex keeps AMO's tools behind a search for the models it has now (supports_search_tool): of the server's instructions
// they see the first 250 characters — and the whole again after each tool's description they look up. So Codex threads get
// the general part with their card, as developer instructions, and the server's are one line (mcp/amo-mcp.ts). Tried with
// codex-cli 0.173.0 and the mock model: developer instructions are in the history from thread/start; a compaction writes
// them anew from what the thread was last loaded with, so a thread resumed without them lost them there; given at
// thread/resume or thread/fork they are only used at the next compaction, and not at all when the thread is loaded already.

/**
 * A Codex thread was loaded with the general part and the card as developer instructions: started with them, resumed, or
 * forked from the session `from` (`cut`: only up to an earlier turn).
 */
export function threadLoaded(host: RoleHost, sessionId: Id, how: "started" | "resumed" | { from: Id; cut: boolean }): void {
  const process = processNow(host, sessionId, false);
  let next: CardRecord;
  if (how === "started") next = { process, whole: lastCompaction(host, sessionId), general: "start" };
  else if (how === "resumed") next = { ...beforeProcess(host, sessionId), process };
  else {
    // A copy of the other's conversation: its general part is there too, its card is not this session's.
    const general = beforeProcess(host, how.from)?.general;
    next = { process, ...(general === "start" || (general && !how.cut) ? { general } : {}) };
  }
  host.store.setKv(cardKey(sessionId), JSON.stringify(next));
  if (how === "started") recordRole(host, sessionId);
}

/**
 * Whether a Codex session's next message must carry its whole card, and the general part with it: one from before R3-30
 * (it has AMO's MCP, but no record), a branch, or one whose thread was compacted without them or with an older card.
 */
export function threadCardDue(host: RoleHost, sessionId: Id): { general: boolean; told: () => void } | null {
  if (!host.store.getKv(MCP_SESSION_PREFIX + sessionId)) return null;
  const was = cardRecord(host, sessionId);
  const rec = beforeProcess(host, sessionId);
  const compaction = lastCompaction(host, sessionId);
  if (rec?.whole !== undefined) {
    if (compaction > rec.whole) host.store.setKv(cardKey(sessionId), JSON.stringify({ ...was, whole: compaction }));
    return null;
  }
  return {
    general: !rec?.general,
    told: () => {
      const now = cardRecord(host, sessionId);
      host.store.setKv(cardKey(sessionId), JSON.stringify({ ...now, whole: compaction, general: rec?.general ?? "told" } satisfies CardRecord));
      recordRole(host, sessionId);
    },
  };
}

// ---- and in a DSH session (R3-30) -------------------------------------------------------------------------------------
// DSH puts a server's instructions in its system prompt, whole, each time it connects — and does not connect to one whose
// instructions are over 32768 bytes (its mcp-client's maxInstructionBytes), so the session would have no AMO tools at all.

/** A DSH process connects to AMO's MCP: `cut`, its card did not fit and goes with a message. */
export function acpCarded(host: RoleHost, sessionId: Id, cut: boolean): void {
  const before = cardRecord(host, sessionId);
  if (cut) host.store.setKv(cardKey(sessionId), JSON.stringify({ ...before, process: processNow(host, sessionId, true) } satisfies CardRecord));
  else {
    if (before) host.store.deleteKv(cardKey(sessionId));
    recordRole(host, sessionId);
  }
}

/** Whether a DSH session's next message must carry its card: it did not fit, and no message since (or not since a compaction) had it. */
export function acpCardDue(host: RoleHost, sessionId: Id): { told: () => void } | null {
  const rec = cardRecord(host, sessionId);
  const compaction = lastCompaction(host, sessionId);
  if (!rec?.process?.cut || (rec.whole !== undefined && compaction <= rec.whole)) return null;
  return {
    told: () => {
      host.store.setKv(cardKey(sessionId), JSON.stringify({ ...cardRecord(host, sessionId), whole: compaction } satisfies CardRecord));
      recordRole(host, sessionId);
    },
  };
}

function changes(host: RoleHost, sessionId: Id, before: RoleStamp, now: RoleStamp): string[] {
  const lines: string[] = [];
  if (before.role !== now.role) lines.push(`你现在是「${ROLE_NAME[now.role]}」（之前是「${ROLE_NAME[before.role]}」）。${ROLE_DUTY[now.role]}`);
  if (now.topic && before.topic?.id !== now.topic.id) lines.push(`任务现在在专题「${now.topic.title}」（${now.topic.id}）里：那里的主控、其他任务和专题文档见 amo_whoami。`);
  else if (!now.topic && before.topic) lines.push(`任务已移出专题「${before.topic.title}」。`);
  for (const t of now.refs.filter((r) => !before.refs.some((b) => b.id === r.id))) {
    lines.push(`任务被引用到了专题「${t.title}」（${t.id}）的画布上：那个专题的主控可能会给你传话，它的专题文档用 topic_docs（topic 填这个专题）读。`);
  }
  for (const t of before.refs.filter((b) => !now.refs.some((r) => r.id === b.id) && b.id !== now.topic?.id)) lines.push(`任务不再在专题「${t.title}」的画布上。`);
  // A 小队's session is told why, and that its 小队 role stays (R3-4 第二批 d: 「你不再是这个任务的主控」 alone had the
  // AMO 维护 领队 think someone had changed its setup — a 队员 it opened for the person had become the task's first).
  const inSquad = !!squadCard(host.store, sessionId);
  if (now.taskLead && !before.taskLead) {
    const task = host.store.getSession(sessionId)?.taskId ? host.store.getTask(host.store.getSession(sessionId)!.taskId!) : undefined;
    // A 队员 is told only what it means for it (R3-16), not the 任务主控's card.
    const member = squadPlace(host.store, sessionId)?.role === "member";
    if (task) lines.push(`你现在是这个任务的主控${inSquad ? `（${task.leadSessionId === sessionId ? "小队的领队是它所在任务的主控，Studio 把你设成了这个任务的主控" : "没人指定时，任务主控是任务里最早由人开的、还没归档的会话"}）` : ""}。${member ? MEMBER_TASK_LEAD : taskLeadCard(task)}`);
  } else if (!now.taskLead && before.taskLead) {
    const s = host.store.getSession(sessionId);
    const lead = s?.taskId ? taskLeadOf(host.store, s.taskId) : null;
    const name = lead ? (host.store.getSession(lead)?.title || "会话").split("\n")[0] : null;
    const task = s?.taskId ? host.store.getTask(s.taskId) : undefined;
    const why = !lead ? "" : task?.leadSessionId === lead ? "它被设成了任务主控（人在会话菜单里设的，或者它是这里一个小队的领队）" : "没人指定时，任务主控是任务里最早由人开的、还没归档的会话（forPerson 开给人的会话也算人开的）";
    lines.push(
      inSquad
        ? `这个任务的主控换成了${name ? `会话「${name}」（${lead}）` : "别的会话"}${why ? `：${why}` : ""}。这只决定这个任务里执行会话的结果和别的任务的来信先交给谁；你在小队里的角色没变，照角色卡小队那一节做。`
        : `你不再是这个任务的主控${name ? `（现在是会话「${name}」，${lead}）` : ""}：执行会话的结果、别的任务的来信交给它。`,
    );
  }
  // 小队 (R3-4): made a 领队 or 队员, its grants or 档 changed, its template changed, or out of it — the whole part again.
  if ((before.squad ?? "") !== (now.squad ?? "")) {
    const card = squadCard(host.store, sessionId);
    lines.push(card ? `你在小队里的角色有变化，现在是这样（amo_whoami 随时可以再看）：\n\n${card}` :"你不在小队里了（小队归档了，或者你被移出了）：照人和派活的会话说的做。");
  }
  const was = before.squadTopic ?? null;
  const is = now.squadTopic ?? null;
  if (is && was?.id !== is.id) lines.push(`你所在的小队加进了专题「${is.title}」（${is.id}）：专题文档用 topic_docs、画布用 canvas_read 读（topic 填这个专题）。你不是这个专题的主控，不整理它的画布；要和专题的主控说话用 mailbox_send。`);
  else if (!is && was) lines.push(`你所在的小队不在专题「${was.title}」里了（移出了，或者专题归档了）。`);
  if (before.description !== now.description) lines.push(now.description ? `任务说明改成了：${oneLine(now.description, 600)}` : "任务说明删掉了。");
  lines.push(...coworkChanges(host, sessionId, before.cowork ?? [], now.cowork ?? []));
  return lines;
}

/** 协作 joined, left or whose role changed: with the whole card of the role it has now (plans/collab-agent-spec.md §1). */
function coworkChanges(host: RoleHost, sessionId: Id, before: NonNullable<RoleStamp["cowork"]>, now: NonNullable<RoleStamp["cowork"]>): string[] {
  const lines: string[] = [];
  const cards = coworkCards(host.store, sessionId);
  for (const c of now) {
    const was = before.find((b) => b.id === c.id);
    if (was && was.role === c.role) continue;
    const card = cards.find((x) => x.coworkId === c.id)?.card ?? "";
    lines.push(`${was ? `你在协作「${c.title}」（cowork:${c.id}）里的角色改成了「${c.role}」（之前是「${was.role}」）` : `你被拉进了协作「${c.title}」（cowork:${c.id}），角色是「${c.role}」`}。照下面的角色说明做：\n\n${card}`);
  }
  for (const b of before.filter((x) => !now.some((c) => c.id === x.id))) lines.push(`你已经不在协作「${b.title}」（cowork:${b.id}）里了：别再用 cowork_* 往那里写。`);
  return lines;
}
