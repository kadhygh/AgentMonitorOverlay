import type { Id, Timestamp } from "./entities.js";

// 工作台 (desk, 2026-12-02, plans/desk.md; the user: 我们加一个工作台的功能……工作台本体是个 html。允许 ai 随便修改显示、增加各种
// 功能和绑定……同时这也可以让 amo 提供了一套数据中间层): one for the whole of AMO, behind 设置 → 测试功能 「工作台」. It is a
// folder on this computer (`desk` in Studio's data folder unless the person picked another; R3-1, 12-02): the page (page.html), the rules (AGENTS.md,
// README.md), the areas' documents and records — read and written by every session with its own file tools — and
// `_amo/`, the Host's snapshot of AMO for them (12-02: 「先只用提示词」, no MCP to read or write it). Its 工作台主控 is
// one task whose sessions run in that folder.

/** The Host's own files in the folder: rewritten as AMO changes, read only for everyone else, not in its git history. */
export const DESK_SNAPSHOT_DIR = "_amo";
/** The page the workbench shows. */
export const DESK_PAGE = "page.html";
/** Largest file the page may read or write through Studio. */
export const DESK_FILE_MAX = 2 * 1024 * 1024;

export interface DeskInfo {
  /** Where the folder is (or will be made). */
  folder: string;
  /** Where it is when the person picked none. */
  defaultFolder: string;
  /** Whether the folder has been set up (its git, its first files). */
  ready: boolean;
  /** The project the folder is registered as (the 工作台 task's sessions run there). */
  workspaceId: Id | null;
  /** The 工作台主控 task, once made. */
  taskId: Id | null;
  /** PUT /api/desk only, when the folder was moved (or another 工作台 taken up): what happened. */
  moved?: DeskMove;
}

/**
 * 工作台搬家 (R3-1, 2026-12-02): the folder moved whole (its git history with it), or — `adopted` — the new place was a
 * 工作台 already and is used as it is. The sessions that ran in the old folder are archived (they cannot go on from
 * another one); the 主控 task goes on in a new session.
 */
export interface DeskMove {
  from: string;
  to: string;
  /** The new place was a 工作台 already: used, nothing moved, the old folder left where it is. */
  adopted: boolean;
  /** The sessions archived (they ran in the old folder). */
  archived: Id[];
  /** The 主控 task's new session (on the model of its latest one), told where the 工作台 is now. */
  sessionId: Id | null;
  /** Copied onto another drive but the original could not be removed: it is still here (the person may delete it). */
  leftover: string | null;
}

/**
 * What _amo/ holds, by file name ("projects.json", "tasks.json", "sessions.json", "squads.json"), each as its file
 * (R3-21 B, the user 12-05: 和 _amo/ 下的文件一模一样): a page's amo.data. The formats are _amo/'s: fields are only added.
 */
export type DeskData = Record<string, unknown>;

export interface DeskFile {
  /** Relative to the folder, with forward slashes. */
  path: string;
  text: string;
  /** Last change, ms since 1970. */
  mtime: number;
}

export interface DeskEntry {
  name: string;
  /** Relative to the folder. */
  path: string;
  dir: boolean;
  size: number;
  mtime: number;
}

/**
 * The page's side of the bridge (window.amo in the iframe): asks go up as { amo: "desk", id, op, … } and come back
 * as { amo: "desk", id, ok, value | error }; changes come down as { amo: "desk", event }.
 */
export type DeskBridgeOp =
  | { op: "read"; path: string }
  | { op: "write"; path: string; text: string }
  | { op: "list"; dir?: string }
  | { op: "say"; text: string }
  | { op: "open"; taskId: Id; sessionId?: Id };

export type DeskBridgeEvent =
  /** Files of the folder changed (not the Host's snapshot). */
  | { event: "files"; paths: string[] }
  /** AMO changed (tasks, sessions, projects): the snapshot in _amo/ is being rewritten. */
  | { event: "amo" };

// ---- 工作台服务 (R3-21 C, 2026-12-07, plans/done/desk-components.md「第 3 步」) --------------------------------------------

/** 服务/<name>/service.json in the 工作台 folder: a local server the Host runs for the page. */
export const DESK_SERVICE_DIR = "服务";
export const DESK_SERVICE_FILE = "service.json";

/** blocked: waits for the person's approval, its port is taken, or its service.json cannot be used (`error` says which). */
export type DeskServiceState = "stopped" | "starting" | "running" | "unhealthy" | "crashed" | "blocked";

export interface DeskService {
  /** Its folder's name, and its id. */
  name: string;
  title: string;
  brief: string;
  state: DeskServiceState;
  error: string | null;
  /** What is wrong with its service.json: it cannot be started, nor approved. */
  problem: string | null;
  port: number | null;
  /** Where a page reaches it: never a port written by hand (第 4 步: a remote one is reached through AMO). */
  url: string | null;
  /** AMO's for this run (AMO_SERVICE_TOKEN in its environment). Only in answers to AMO's own UI, never in an event. */
  token?: string;
  /** 第 4 步: remote services and where one was installed from; now always local and "". */
  where: "local";
  from: string;
  /** The person allowed it (once, by its name). */
  approved: boolean;
  autostart: boolean;
  command: string;
  cwd: string;
  /** AMO's log of its output, in the data folder. */
  log: string;
}

export interface DeskServiceLog {
  path: string;
  lines: string[];
}

// ---- 小队 (R3-4 第一批, 2026-12-03, plans/desk-squads.md) ------------------------------------------------------------
// The user 12-03: 调度 (the 工作台主控) / 领队 (leads one direction, across projects) / 队员 (the sessions it sends off);
// a 领队 and its 队员 are a 小队. 小队是干活的思路，不是写死的权限框: what a 领队 may do is ticked per 小队 (grants).

/** 三档介入 (the user 12-03: 手动 / 半自动 / 自动), as ids in files and the API; SQUAD_MODE_LABEL for people. */
export const SQUAD_MODES = ["manual", "semi", "auto"] as const;
export type SquadMode = (typeof SQUAD_MODES)[number];
export const SQUAD_MODE_LABEL: Record<SquadMode, string> = { manual: "手动", semi: "半自动", auto: "自动" };

/** What a 领队 may be given: one desk_* tool each (A2). The 调度 has all of them. */
export const DESK_CAPABILITIES = ["task_create", "session_start", "message", "session_archive", "task_archive"] as const;
export type DeskCapability = (typeof DESK_CAPABILITIES)[number];
export const DESK_CAPABILITY_LABEL: Record<DeskCapability, string> = { task_create: "建任务", session_start: "开会话", message: "传话", session_archive: "归档会话", task_archive: "归档任务" };
export const DESK_CAPABILITY_TOOL: Record<DeskCapability, string> = { task_create: "desk_task_create", session_start: "desk_session_start", message: "desk_message", session_archive: "desk_session_archive", task_archive: "desk_task_archive" };

/**
 * When a session that reports back wakes the one it reports to (A3): each turn (as before), only at a handoff
 * (handoff_submit) or when stuck, or never (the turns are still written to _amo/reports/ for a 小队's sessions).
 */
export const REPORT_WHEN = ["each", "handoff", "none"] as const;
export type ReportWhen = (typeof REPORT_WHEN)[number];

/** The 工作台's folder of 小队模板 (one Markdown file each); _amo/reports/ under DESK_SNAPSHOT_DIR. */
export const SQUAD_TEMPLATE_DIR = "小队模板";
export const DESK_REPORTS_DIR = "reports";
/** The 调度's own 队员 (sessions it started with desk_*): listed as a 小队 of this id in _amo/squads.json and reports/. */
export const DISPATCH_SQUAD = "desk";

/** A 小队模板 as read from its file (`error`: why it cannot be used; the rest then as far as it was read). */
export interface SquadTemplateInfo {
  /** Relative to the 工作台 folder, e.g. 小队模板/AMO 维护.md. */
  file: string;
  name: string;
  brief: string;
  error: string | null;
  /** What its 领队 is given by default, and its 队员's default 档 (R3-4 第二批: the 起小队 dialogs start from them). */
  tools?: DeskCapability[];
  mode?: SquadMode;
}

/**
 * 起小队 by the person (R3-4 第二批, POST /api/desk/squads): a session already there made the 领队 (`sessionId`; told with
 * `text` when given, else with its next message; it stays in its task), or a new one working in a project (`workspaceId` +
 * `session`, its first message required), which belongs to the 小队 and to no task (R3-25, 2026-12-07).
 */
export interface SquadStartInput {
  template: string;
  name?: string;
  grants?: DeskCapability[];
  mode?: SquadMode;
  sessionId?: Id;
  text?: string;
  workspaceId?: Id;
  session?: import("./api.js").NewSessionInput;
  /** 小队背景 (R5-27): what this 小队 is for, in the 领队's card only. */
  background?: string;
}

// ---- 小队背景 and 队员角色预设 (R5-27, 2026-12-13, plans/squad-plan.md「用户定的」1、2) -------------------------------

/**
 * 小队背景 (the user 12-13: 起小队时写一段背景…之后能改; 只放进领队的角色卡): written by the person or the 调度. 人定的: what
 * the person said of how they want things, in their own words (领队沟通规矩 7) — lines the 领队 adds (desk_squad_update's
 * decided), the person and the 调度 may rewrite.
 */
export const SQUAD_BACKGROUND_MAX = 2000;
export const SQUAD_DECIDED_MAX = 300;
/**
 * How many 人定的 lines the 领队's card carries, the newest. All of them are kept (R6-21, 2026-12-16: when only the newest
 * 30 were stored, what the person had decided rolled away); the card says how many there are and where the rest is.
 */
export const SQUAD_DECIDED_IN_CARD = 30;
export interface SquadDecided {
  at: Timestamp;
  text: string;
}

/**
 * 队员角色预设 (the user 12-13: 执行、审查、复验、调查各一份固定的短卡，领队派活时选一个，再写这件事): one of these per 队员, its
 * card's short text in host core/squads.ts. Absent on a 队员 from before (and when its 领队 named none): no such line.
 */
export const MEMBER_ROLES = ["execute", "review", "verify", "investigate"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];
export const MEMBER_ROLE_LABEL: Record<MemberRole, string> = { execute: "执行", review: "审查", verify: "复验", investigate: "调查" };

// ---- 进度摘要 (R5-27, plans/squad-plan.md「用户定的」5) ---------------------------------------------------------------

/**
 * What a 小队 did since a time, counted by code (the user 12-13: 纯代码算，不经过模型): what the Host adds to the person's
 * message to the 领队 (since it was last told), and what 小结 shows the person (since they were last there) — both from
 * recapOf, so the two say the same. The plan engine (not built yet) is to add its steps and 待你验收 here.
 */
export interface SquadDigest {
  since: Timestamp;
  /** Handed over: each 事项 once. */
  done: SquadRecapLine[];
  /** Stuck at its last word since (handoff_submit stuck, a turn failed or at a usage limit), each 队员 once. */
  stuck: SquadRecapLine[];
  /** 队员 that came to the 领队 with something, each once. */
  asked: SquadRecapLine[];
  /** Questions of the 小队 to the person not answered now (not since: still open). */
  open: number;
  /** The plan engine's, once there: 事项 waiting for the person to accept them, steps done and stuck. Absent: no plan. */
  toAccept?: number;
  steps?: { done: number; stuck: number };
}

/** The names a digest line lists of a kind, at most. */
const DIGEST_NAMES = 3;

/** A digest in a line (「做完 3 件（a、b、c）；1 个卡住（d）…」), or null when nothing happened and nothing is open. */
export function digestText(d: SquadDigest): string | null {
  const names = (list: readonly SquadRecapLine[]) => {
    const shown = list.slice(-DIGEST_NAMES).map((l) => l.name);
    return `（${shown.join("、")}${list.length > shown.length ? " 等" : ""}）`;
  };
  const parts = [
    d.steps && d.steps.done ? `做完 ${d.steps.done} 步` : "",
    d.done.length ? `交接 ${d.done.length} 件${names(d.done)}` : "",
    d.toAccept ? `${d.toAccept} 个事项待验收` : "",
    d.steps && d.steps.stuck ? `${d.steps.stuck} 步卡住` : "",
    d.stuck.length ? `${d.stuck.length} 个队员卡住${names(d.stuck)}` : "",
    d.asked.length ? `${d.asked.length} 个队员来问过你${names(d.asked)}` : "",
  ].filter(Boolean);
  const open = d.open ? `现在 ${d.open} 个问题在等人回答` : "";
  if (!parts.length && !open) return null;
  return [parts.join("，"), open].filter(Boolean).join("；");
}

/** What a 队员's opener or 领队 told it, whole, from that session's own rows (小队动态, R4-14). */
export interface SquadGiven {
  id: Id;
  at: Timestamp;
  text: string;
}

/**
 * 领队告诉你 (R4-14 第 3 步, desk_tell): what the 领队 wants the person to know, a card in their chat. One per 事项 (`key`: its
 * number, or the whole name without one): told again it changes, and moves down only when the person has spoken since.
 */
export interface SquadTold {
  key: string;
  item: string;
  text: string;
  at: Timestamp;
  /** Where it stands in the conversation. */
  placedAt: Timestamp;
  /** What it said before, oldest first. */
  before: Array<{ at: Timestamp; text: string }>;
  /**
   * The 队员 on this 事项 (R5-20, 2026-12-09), by id — the user: 按代码记的 id 跳，不按名字跳 (a 队员 is renamed): those the
   * 领队 named (desk_tell's sessions), else those whose 事项 had its number when it was told. Absent: a card from before,
   * found the same way when shown.
   */
  sessions?: Id[];
  /** As the views show it (not kept): those of `sessions` still there, with the title they have now. */
  who?: SquadToldWho[];
}

/** A 队员 of a 领队告诉你 card (R5-20): its name is its title now; its folder's project is where the card's files and commits are. */
export interface SquadToldWho {
  sessionId: Id;
  title: string;
  archived: boolean;
  workspaceId: Id;
}

/** The last the 领队 said in the chat (not to its 队员's messages): what Focus shows of it. `at` "": nothing yet. */
export interface LeadChat {
  at: Timestamp | "";
  text: string;
}

/** 小结: what a 小队 did while the person was away from its 领队, from its reports and the 领队's rows, without a model. */
export interface SquadRecap {
  /** Handed over, each 事项 once. */
  done: SquadRecapLine[];
  /** Came to the 领队 with something, each 队员 once. */
  asked: SquadRecapLine[];
  /** Stuck at its last word in that time, each 队员 once (R5-27; absent from a Host before). */
  stuck?: SquadRecapLine[];
}
export interface SquadRecapLine {
  sessionId: Id;
  name: string;
  at: Timestamp;
  text: string;
}

/** Which 小队 a question came from (DecisionRequest.squad, A4): copied when asked, so the card stays right afterwards; an open one follows a 改名 (R4-6). */
export interface DecisionSquad {
  /** The 小队's id, or DISPATCH_SQUAD for the 调度's own 队员. */
  id: Id;
  name: string;
  /** The 队员's 哪件事, or its task's title. */
  item: string | null;
  role: "领队" | "队员";
}

/**
 * How a 小队's session stands (R3-25, 2026-12-07, plans/squad-view.md): finer than its status — the first that holds, in
 * this order. `stuck`: its last turn failed or hit a usage limit, or it said so at its last handoff; `background`: its turn
 * is over and a command it started still runs; `handed`: it handed over in its last turn.
 */
export const SQUAD_STATES = ["approval", "asking", "running", "stuck", "background", "handed", "idle"] as const;
export type SquadState = (typeof SQUAD_STATES)[number];
export const SQUAD_STATE_LABEL: Record<SquadState, string> = { approval: "等你批准", asking: "在问你", running: "在跑", stuck: "卡住", background: "等后台", handed: "交接了", idle: "空闲" };

/** One piece of work a 队员 was given (事项), the last being the one it is on; `handoffAt`: when it handed it over. */
export interface SquadItem {
  item: string;
  since: string;
  handoffAt?: string;
}

/** A session of a 小队, as the panel lists it and the state carries it (archived ones are not in it). */
export interface SquadSession {
  sessionId: Id;
  title: string;
  /** sub: a session a 队员 (or such a one) opened. */
  role: "lead" | "member" | "sub";
  /** Who opened it, when that is a session of this list; null: the 领队 itself, or it stands on its own. */
  parentId: Id | null;
  mode: SquadMode | null;
  /** The 事项 it is on; null: none was named. */
  item: string | null;
  items: SquadItem[];
  /** 队员角色预设 (R5-27); absent: none named. */
  preset?: MemberRole;
  state: SquadState;
  /** With `stuck`: where, in a line or two (R4-14); absent when nothing was said. */
  stuck?: string;
  /** What else of it waits for the person, whatever its state (R4-32); absent: nothing. */
  waits?: SquadWait[];
  /** The commands it left running (its last turn over or not), oldest first. */
  background: Array<{ command: string; description: string | null; startedAt: string }>;
  /** Where it works. */
  folder: string | null;
  project: string | null;
  taskId: Id | null;
}

/** relay: a message it wants to send through 中转; mail: one for it that waits to be let in (先问). `text`: in a line. */
export interface SquadWait {
  kind: "relay" | "mail";
  text: string;
}

/** A 小队 as the 工作台's 小队 panel and GET /api/desk/squads show it. */
export interface SquadView {
  id: Id;
  name: string;
  template: string;
  mode: SquadMode;
  grants: DeskCapability[];
  lead: { sessionId: Id; title: string; taskId: Id | null; task: string | null; project: string | null; archived: boolean; /** R4-14. */ told?: SquadTold[]; chat?: LeadChat };
  members: number;
  /** Its 领队, 队员 and what they opened, each followed by its own; archived ones left out. */
  sessions: SquadSession[];
  createdAt: string;
  /** The topic it was put into (R5-10, 2026-12-09); absent: none (or that topic was deleted). */
  topic?: SquadTopic;
  /** 小队背景 and 人定的 (R5-27); absent: none written. */
  background?: string;
  decided?: SquadDecided[];
}

/** A 小队's topic (R5-10): its card is on that topic's canvas; `archived`: the topic is, its sessions do not read it meanwhile. */
export interface SquadTopic {
  id: Id;
  title: string;
  archived: boolean;
}

/** A 小队 put away (归档; those 解散 before 2026-12-07 too). */
export interface ArchivedSquad {
  id: Id;
  name: string;
  archivedAt: string;
  /** How many sessions come back with it. */
  sessions: number;
  /** R5-10: the topic it is in; its card stays there, greyed. */
  topic?: SquadTopic;
}

export interface DeskSquads {
  squads: SquadView[];
  /** The newest first. */
  archived: ArchivedSquad[];
  templates: SquadTemplateInfo[];
}
