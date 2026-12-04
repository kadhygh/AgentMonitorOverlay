// AMO 中转 (Relay, 2026-10-26, plans/done/relay.md): what the relay service, its clients (the tray program, the MCP) and
// later the UI share. A small team on one LAN; people talk to each other directly, and an AI session can send a
// person a 「请求」 (body + questions) that they answer one by one. Everything is kept on the service.

import type { GateKind, MessageBasis, Receipt } from "@amo-studio/protocol/matters";
import type { CoworkRelayEvent } from "./cowork-protocol.js";
import type { Transfer } from "./transfer-protocol.js";

export const RELAY_APP = "amo-relay";
export const RELAY_VERSION = "0.7.26";
export const RELAY_DEFAULT_PORT = 47120;

export interface Member {
  /** The account name: unique, what everything refers to. */
  name: string;
  /** What they like to be called, shown first (the name after it, faintly); empty when unset. */
  nick: string;
  /** A small picture (data: URL); null = the initial on a colour. */
  avatar: string | null;
  /** What they do, shown to people and to AIs choosing whom to ask, e.g. 「程序 · 战斗」. */
  role: string;
  online: boolean;
  /** ms since epoch; 0 = never seen since the service started. */
  lastSeen: number;
  /** 账号类型, set on the admin page (2026-11-23). Missing from a service before it: 正式. */
  kind?: AccountKind;
  /** Turned off on the admin page: cannot log in; their messages stay. Missing from a service before 2026-11-23. */
  disabled?: boolean;
}

/**
 * 账号类型 (2026-11-23, the user: 服务器后台可以设置账号类型，比如测试账号。然后停用和测试账号不在聊天列表里显示): what the
 * admin page offers, in its order. `listed`: shown where people are listed and picked (聊天列表, 选人, @, 协作拉人); a kind
 * that is not is still seen by accounts of the same kind (test accounts pick each other to test with). Add a kind here.
 */
export const ACCOUNT_KINDS = {
  normal: { label: "正式", listed: true },
  test: { label: "测试", listed: false },
} as const;
export type AccountKind = keyof typeof ACCOUNT_KINDS;
export const DEFAULT_ACCOUNT_KIND: AccountKind = "normal";
export const isAccountKind = (v: unknown): v is AccountKind => typeof v === "string" && Object.prototype.hasOwnProperty.call(ACCOUNT_KINDS, v);

/**
 * Whether `m` is shown to `viewer` where people are listed and picked: not when turned off, nor of a kind that is not
 * listed (unless the viewer is of that kind too). A kind this build does not know (a newer service) is shown. Their
 * messages in chats and coworks they were in are shown all the same; 成员 keeps them in a folded part at its foot.
 */
export function isListed(m: Pick<Member, "kind" | "disabled">, viewer?: Pick<Member, "kind"> | null): boolean {
  if (m.disabled) return false;
  const kind = m.kind ?? DEFAULT_ACCOUNT_KIND;
  return !isAccountKind(kind) || ACCOUNT_KINDS[kind].listed || (viewer?.kind ?? DEFAULT_ACCOUNT_KIND) === kind;
}

/** The others `me` is shown where people are listed and picked (isListed): `members` is everyone, me among them. */
export function listedOthers<T extends Pick<Member, "name" | "kind" | "disabled">>(members: T[], me: string): T[] {
  const viewer = members.find((m) => m.name === me);
  return members.filter((m) => m.name !== me && isListed(m, viewer));
}

/** The names `me` is not shown (isListed): left out of who is in a chat, as listed; their messages stay. */
export function unlistedNames(members: Array<Pick<Member, "name" | "kind" | "disabled">>, me: string): Set<string> {
  const viewer = members.find((m) => m.name === me);
  return new Set(members.filter((m) => m.name !== me && !isListed(m, viewer)).map((m) => m.name));
}

/**
 * A chat's title as `me` sees it (2026-11-23, the user agreed): a group never renamed has the names of its people when it
 * became one (RelayStore.addMembers: 「策划小王、程序老李、测试小赵」); those `me` is not shown (unlistedNames) are left
 * out. A title is taken for such a one when it is two or more account names joined by 「、」 (the service keeps no mark of
 * a rename); when every name would go, it stays as it is. Any other title, and other kinds of chat, as they are.
 */
export function chatTitleFor(thread: Pick<Thread, "kind" | "title">, members: Array<Pick<Member, "name" | "kind" | "disabled">>, me: string): string {
  if (thread.kind !== "group") return thread.title;
  const parts = thread.title.split("、");
  const known = new Set(members.map((m) => m.name));
  if (parts.length < 2 || !parts.every((p) => known.has(p))) return thread.title;
  const hidden = unlistedNames(members, me);
  const kept = parts.filter((p) => !hidden.has(p));
  return kept.length ? kept.join("、") : thread.title;
}

/** direct: the one plain chat per pair; topic: more chats between the same two, each about one thing; group: three or
 * more (a direct chat or topic becomes one when someone is @-ed into it, its history with it); cowork: a 协作's 群聊
 * (2026-11-23, cowork-protocol.ts). */
export type ThreadKind = "direct" | "topic" | "group" | "request" | "cowork";
export type Verdict = "agree" | "change" | "question";
export const VERDICT_LABEL: Record<Verdict, string> = { agree: "同意", change: "需要改", question: "有疑问" };

export interface Question {
  id: string;
  /** The question card's first line (2026-11-26, plans/cowork.md「给人的问题卡片」): what they are to decide, in one sentence. */
  text: string;
  /** Choices to pick from; the person can still write their own answer. */
  options?: string[];
  /** The asker's recommendation: one of the options (a card shows it marked 「推荐」). */
  recommend?: string;
  /** 不答会怎样: what happens if they leave it (what the asker goes on with). */
  ifNoAnswer?: string;
  /** Background and evidence, folded away on the card until they open it. */
  detail?: string;
}

/** A question as asked (its id given by the service when left out). */
export type NewQuestion = Omit<Question, "id"> & { id?: string };

export interface Answer {
  questionId: string;
  /** One of the question's options, when they picked one. */
  choice?: string;
  text?: string;
}

/**
 * Who wrote a message: the person, or an AI on their behalf (the client is the MCP client's name, e.g. claude-code).
 * `conv` (2026-10-30, plans/done/relay-in-sessions.md): which AI conversation of theirs — `relay inbox` takes back only what
 * that conversation sent, and Studio sends each reply back into the session that asked.
 */
export type Via = { kind: "person" } | { kind: "ai"; client?: string; conv?: string };

/** event: a session's state changed (标记完成, 接手, …), written by whoever did it; its body says what happened. */
export type MessageKind = "text" | "request" | "reply" | "event";

export interface Message {
  id: string;
  threadId: string;
  /** The service's global order; also the cursor for reads and waits. */
  seq: number;
  author: string;
  via: Via;
  kind: MessageKind;
  /** Markdown. For a reply, the free text next to the answers. */
  body: string;
  questions?: Question[];
  answers?: Answer[];
  verdict?: Verdict;
  /** The people @-ed in a chat message. */
  mentions?: string[];
  /** Notes on files that came with a reply (copied in when it was sent). */
  notes?: ReplyNote[];
  /** 协作 (cowork-protocol.ts): the agents @-ed (their marks). */
  agentMentions?: string[];
  /** 协作: the seq of the message this one answers (an agent's reply quotes it). */
  replyTo?: number;
  /** 协作: an event in the 群聊 that stands for this 子会话 (thread id): the client shows the 子会话's card in its place. */
  session?: string;
  /** 协作: an agent's draft its owner sent (`edited`: after changing it). */
  approvedBy?: string;
  edited?: boolean;
  /** 协作的事项 (2026-11-24, protocol/matters.ts MatterMessageFields): the 事项 it is in, one receipt per recipient,
   * 撤回 / 原地改 / 被 #x 取代. Missing on a service from before them and outside 协作. */
  matter?: string | null;
  receipts?: Receipt[];
  withdrawnAt?: number;
  editedAt?: number;
  supersededBy?: number;
  /** 2026-11-25: an answer's 来源, a 知会 (people to look), commits reported pushed, a verification reported. */
  basis?: MessageBasis;
  notice?: string[];
  commits?: string[];
  verify?: { passed: boolean; how?: string };
  /** The 「事项 N 关了」 line (MatterMessageFields `closed`). */
  closed?: boolean;
  /** 2026-11-26: a person's word on a 闸门, recorded by their AI (MatterMessageFields `gate`). */
  gate?: GateKind;
  /** 不答了 (2026-11-27, COWORK_RETRACT_VERSION): a reply that answers none of the questions — its body says so, with the
   * person's reason if they gave one. */
  declined?: true;
  createdAt: number;
}

/** A session (stage 2a, plans/done/relay-tasks.md): open = with the person asked, returned = back with the one who asked. */
export type SessionState = "open" | "returned" | "done";

/** What the people in a session can do to it besides writing. */
export type SessionAction = "done" | "reopen" | "handle" | "toAi" | "handoff" | "take";

/** A request thread is a session: someone (or their AI) asks a person to handle one thing. */
export interface RequestState {
  from: string;
  to: string;
  /** answered once the person replied; a later reply updates the verdict. */
  status: "open" | "answered";
  verdict: Verdict | null;
  /** The request message's seq. */
  requestSeq: number;
  state: SessionState;
  /** Who acts next; null when done. */
  waitingOn: string | null;
  /** The request was sent by the asker's AI (MCP or command line). */
  byAi: boolean;
  /** The team task it belongs to (stage 2b); null for a session of its own. */
  taskId: string | null;
  /** Who handles the asking side: the AI that sent it, or the person (after 我来处理, or when they sent it). */
  handler: "ai" | "person";
  /** The person asked must reply: they cannot mark it done (all sessions from an AI). */
  needsReply: boolean;
  /** When it last came back to the asking side. */
  returnedAt: number | null;
  /** When the asking side's AI fetched it after that; null while it has not. */
  pickedAt: number | null;
  /** The message whose questions wait for answers (the request, or a follow-up with questions); null after a plain
   * follow-up, which is answered in words. */
  askSeq: number | null;
  /** The AI conversation on the asking side that last wrote with a mark (Via.conv); null when none did. */
  conv: string | null;
  /**
   * 已接手，不用回复 (2026-11-05, the user): the person asked took it on without replying, which closed it (state done).
   * null when it was not closed that way (or was reopened since).
   */
  takenAt: number | null;
  /** With takenAt: their note goes to the asking AI (it runs once more). Off unless ticked — most sessions an AI sent
   * after finishing a round (a review asked for) need nothing more said back (the user, 2026-11-05). */
  tellAi: boolean;
  /** 协作的子会话 (2026-11-23, cowork-protocol.ts): the cowork it is in — every member of it is in this thread too. Missing
   * or null for a session of its own. Studio's teamrelay leaves these to the cowork's deliveries. */
  coworkId?: string | null;
  /** 协作的子会话: what was settled (结论). */
  conclusion?: string | null;
}

/**
 * The asking side's AI has something to take: the session came back to it, or was taken on with a note for it — and it
 * has not fetched that yet. Studio's Host, `relay inbox` and `relay_inbox` all go by this.
 */
export function dueForAi(r: RequestState, me: string): boolean {
  if (r.from !== me || r.handler !== "ai" || r.pickedAt !== null) return false;
  return (r.state === "returned" && r.waitingOn === me) || (r.state === "done" && r.takenAt !== null && r.tellAi);
}

export interface Thread {
  id: string;
  kind: ThreadKind;
  /** A request's or topic's title; empty for the direct chat (the other person's name is the title there). */
  title: string;
  members: string[];
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  lastSeq: number;
  request?: RequestState;
}

/** A thread as one member sees it. */
export interface ThreadView extends Thread {
  unread: number;
  readSeq: number;
  last: Message | null;
  /** Put away by this member (their list only); a new message brings it back. */
  archived: boolean;
}

export interface NewRequest {
  to: string;
  title: string;
  body: string;
  /** Default true; always true from an AI. */
  needsReply?: boolean;
  /** Under this team task. */
  taskId?: string;
  /** Files it takes along (ids of the task's or the asker's files). */
  files?: string[];
  questions?: NewQuestion[];
  via?: Via;
}

export interface NewMessage {
  kind?: "text" | "reply";
  /** In a session, hand it to the other side with this message: the asker asks again (继续追问), the person asked
   * returns it without a form reply. A reply always hands it back. */
  pass?: boolean;
  /** With the asker's pass: a new round of questions to answer one by one (the earlier ones are done). */
  questions?: NewQuestion[];
  body?: string;
  answers?: Answer[];
  verdict?: Verdict;
  /** With a reply: ids of the replier's notes to send along. */
  notes?: string[];
  /** In a chat: who is @-ed (they must be in it; bring others in first with addMembers). */
  mentions?: string[];
  /** 协作 (CoworkPost.declined, 2026-11-27): a reply answering none of the questions — 不答了, `body` the reason. */
  declined?: boolean;
  via?: Via;
}

/** Pushed over /ws to the members it concerns. */
// ---- team tasks (stage 2b, plans/done/relay-tasks.md): a task is always in someone's hands and moves on by 流转.

export const TASK_STATUSES = ["待处理", "开发中", "已完成", "已搁置"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
/** Only these may be archived (归档 is one click on their cards). */
export const ARCHIVABLE: readonly TaskStatus[] = ["已完成", "已搁置"];

export type TaskEventKind = "created" | "edited" | "status" | "transfer" | "archived" | "unarchived" | "session" | "decision" | "file";

/** One line of a task's 记录. A decision is what a session's reply settled (answers and verdict). */
export interface TaskEvent {
  id: number;
  taskId: string;
  at: number;
  actor: string;
  via: Via;
  kind: TaskEventKind;
  text: string;
  data?: { to?: string; from?: string; status?: TaskStatus; reason?: string; threadId?: string; fileId?: string };
}

/** A session under a task as everyone on the team sees it; its messages are for its two people. */
export interface TaskSession {
  id: string;
  title: string;
  from: string;
  to: string;
  byAi: boolean;
  state: SessionState;
  waitingOn: string | null;
  updatedAt: number;
}

export interface Task {
  id: string;
  title: string;
  /** Markdown. */
  description: string;
  status: TaskStatus;
  /** Who has it now. */
  holder: string;
  creator: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  sessions: TaskSession[];
  /** The latest version of each file. */
  files: RelayFile[];
  /** The last time it was handed to someone (流转, or made for someone else). */
  handoff: { eventId: number; from: string; to: string; by: string; at: number; status: TaskStatus; reason: string } | null;
}

/** A task as one member sees it: `unseen` = handed to me and I have not opened it since. */
export interface TaskView extends Task {
  unseen: boolean;
}

export interface NewTask {
  title: string;
  description?: string;
  holder?: string;
  status?: TaskStatus;
  via?: Via;
}

/** Shared by the team, edited by anyone: the flow AIs are told, 流程速查's keywords, when an AI counts as slow. */
export interface TeamSettings {
  flow: string;
  /** The team's flow document (an HTML or Markdown file anyone uploads a new version of); the service fills it in. */
  flowDoc?: RelayFile | null;
  /** Whether the flow document runs its own scripts when opened (its 复制提示词 buttons need them). */
  flowScripts: boolean;
  /** 推进方式 and other phrases to copy. */
  keywords: string[];
  aiLateMinutes: number;
  aiStuckMinutes: number;
}

export const DEFAULT_SETTINGS: TeamSettings = {
  flow: `1. 策划新建团队任务，写 designdoc 并上传到任务。
2. 把「复制任务提示词」贴给 AI 初审；需要程序确认的，AI 用 relay_session_open 在任务下发会话给程序，问题里带上「推进方式」三选一。
3. 程序在待处理里回复并返回，或者接手任务。
4. 策划的 AI 用 relay_session_get 取回复，按选定的推进方式继续；完成后用 relay_task_transfer 流转给程序终审（状态：待处理）。
5. 程序终审通过后把任务标为已完成，并归档。`,
  keywords: ["策划在主分支直接推进", "策划拉独立分支，完成后程序合并", "程序接手开发"],
  aiLateMinutes: 10,
  aiStuckMinutes: 30,
  flowScripts: true,
};

// ---- files and notes (stages 2c, 2d)

export const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** A file in a task (the team sees it) or in a session (its two people do); a new upload of the same name in the same
 * place is its next version. */
export interface RelayFile {
  id: string;
  name: string;
  version: number;
  /** How many versions there are of this name in this place. */
  versions: number;
  size: number;
  type: string;
  sha256: string;
  by: string;
  at: number;
  taskId: string | null;
  threadId: string | null;
  /** A file of the team's rather than of a task or a session: "flow" for the flow document. */
  slot: string | null;
  /** Notes on this version. */
  notes: number;
}

/** A passage of a file (its words, and some of the text before and after to find it again) and what someone thinks. */
export interface FileNote {
  id: string;
  fileId: string;
  /** The version it was written on. */
  version: number;
  author: string;
  quote: string;
  prefix: string;
  suffix: string;
  body: string;
  at: number;
}

export interface ReplyNote {
  noteId: string;
  fileId: string;
  file: string;
  version: number;
  author: string;
  quote: string;
  body: string;
}

/** The service's /ws tick: a client that hears nothing for a while knows it is gone. */
export const TICK_MS = 20_000;

export type RelayEvent =
  | { type: "hello"; me: string; client: string | null }
  | { type: "message"; thread: Thread; message: Message }
  | { type: "members"; members: Member[] }
  | { type: "read"; threadId: string; readSeq: number }
  /** A new thread with no message yet (a topic): to its members. */
  | { type: "thread"; thread: Thread }
  /** A team task changed (made, edited, handed over, a session under it moved): to everyone. */
  | { type: "task"; task: Task }
  /** The team's settings changed: to everyone. */
  | { type: "settings"; settings: TeamSettings }
  /** Notes on a file changed: to whoever can see the file. */
  | { type: "notes"; fileId: string }
  /** I am no longer in this thread (left a group): to my devices. */
  | { type: "left"; threadId: string }
  /** A thread changed without a message (a session fetched by an AI): to its members. */
  | { type: "updated"; thread: Thread }
  /** This member archived or brought back a thread (their other devices follow). */
  | { type: "archived"; threadId: string; archived: boolean }
  /** A new client build was published: clients update themselves. */
  | { type: "client"; version: string | null }
  /** Every TICK_MS, so a client notices a service that went away without closing (a sleeping machine, the network). */
  | { type: "tick" }
  /** 传文件 (2026-11-23): a send changed (made, answered, a piece uploaded, saved, cancelled, expired): to its sender and
   * every target account. */
  | { type: "transfer"; transfer: Transfer }
  /** 协作 (2026-11-23): see cowork-protocol.ts. */
  | CoworkRelayEvent;

export interface Health {
  app: typeof RELAY_APP;
  version: string;
  name: string;
  /** Registering takes the invite passphrase. */
  invite: boolean;
  /** The client content's version the service hands out; null = none. */
  client: string | null;
  /** The desktop program the service hands out (downloads/AMO-Relay-win.zip): a client running another build can
   * update itself to it (更新桌面程序). Null = none. */
  shell?: ShellBuild | null;
  /** The devices channel (devices-protocol.ts, remote sessions): its version; missing on a service from before it. */
  devices?: number;
  /** 协作's calls (cowork-protocol.ts COWORK_VERSION); missing on a service from before them. */
  cowork?: number;
}

export interface ShellBuild {
  build: string;
  size: number;
  sha256: string;
}

/** client/manifest.json: the client content the desktop client downloads and keeps (its hot update). */
export interface ClientManifest {
  version: string;
  builtAt: number;
  /** The oldest desktop shell this content runs in; an older shell has to be downloaded again. */
  minShell: number;
  files: Array<{ path: string; size: number; sha256: string }>;
}
