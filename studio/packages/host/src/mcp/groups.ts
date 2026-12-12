import type { Id, SessionTools } from "@amo-studio/protocol";
import { subjectFacts, type RoleHost, type RoleSubject } from "../core/role.js";
import { coworkCards } from "../core/cowork.js";
import { startingLead } from "../core/squads.js";
import { REPORT_WHEN_KEY } from "../core/shared.js";

// AMO MCP 瘦身, first batch (2026-11-26, plans/mcp-size.md「第一批的做法」): every AMO tool is in one group, and a session
// is listed only the groups its state gives it — worked out again before each message it gets, so 拉进协作, a task
// moving into a topic or becoming a 主控 needs no hook of its own. What it lacks it loads itself with amo_tools. A call
// is answered for every tool whatever was listed (amo-mcp.ts): a client still on an older list, or a model calling a
// name it read in amo_tools' answer, never meets 「工具不存在」.
// Grouped by tool name, not by feature: a feature's tools may go to different sessions (canvas_read reads, the other
// canvas tools arrange).

export interface ToolGroup {
  id: string;
  name: string;
  /** What it is for, one line (amo_tools lists it). */
  brief: string;
  tools: readonly string[];
}

export const TOOL_GROUPS: readonly ToolGroup[] = [
  { id: "base", name: "基础", brief: "身份、用法说明、加载别的工具组", tools: ["amo_whoami", "amo_guide", "amo_tools"] },
  { id: "ask", name: "提问", brief: "请人拍板", tools: ["decision_request"] },
  { id: "view", name: "查看", brief: "给人看文件、改动，读人标的书签", tools: ["view_open", "review_open", "list_file_marks"] },
  { id: "tasks", name: "任务", brief: "看板和任务：读、写说明、改名、进度、交接、清单", tools: ["task_get", "board_list", "project_context", "task_describe", "task_rename", "task_note_add", "handoff_submit", "checklist_check"] },
  { id: "sessions", name: "会话", brief: "在本任务里开会话、续发、看会话树、归档、改名", tools: ["session_start", "session_send", "session_tree", "session_archive", "session_rename"] },
  { id: "mail", name: "留言", brief: "给别的会话、任务、专题留言，标处理了", tools: ["mailbox_send", "mailbox_mark"] },
  { id: "topics", name: "专题", brief: "读专题、专题文档和画布", tools: ["topic_list", "topic_get", "topic_docs", "canvas_read"] },
  { id: "canvas", name: "画布整理", brief: "在专题画布上建分组、连依赖、放任务、标颜色（人要求时）", tools: ["canvas_group_create", "canvas_depend", "canvas_place", "canvas_color"] },
  { id: "canvasreview", name: "画布审阅", brief: "把审阅摆到画布上：条目、气泡、提问", tools: ["canvas_items_post", "canvas_item_update", "canvas_callout", "canvas_callout_close"] },
  { id: "lead", name: "主控", brief: "拆任务提案、给别的任务传话、写专题文档", tools: ["task_plan_propose", "task_message", "topic_doc_write"] },
  { id: "cowork", name: "协作", brief: "AMO 中转的协作：读、发言、标处理了、记事件、撤回", tools: ["cowork_read", "cowork_post", "cowork_mark", "cowork_note", "cowork_retract"] },
  { id: "coworklead", name: "协作主控", brief: "协作里开、改、关事项，要人拍板，白板", tools: ["cowork_matter", "cowork_ask", "cowork_board"] },
  // 从对话里拉起协作 (2026-11-26, plans/cowork.md): not given by default — loaded when the design is settled and the person
  // wants others in (the user: 这时 agent 加载协作的工具，由 agent 拉起协作).
  { id: "coworkstart", name: "拉起协作", brief: "设计聊定、要拉别人一起做时：弹窗让人确认开启协作、选人", tools: ["cowork_start"] },
  { id: "team", name: "中转", brief: "通过 AMO 中转问团队里的人", tools: ["team_members", "team_ask", "team_followup", "team_done", "team_session", "team_file_get", "team_sessions"] },
  { id: "issues", name: "问题页", brief: "团队服务器问题页上的问题（AMO 自己的问题）", tools: ["issue_list", "issue_get", "issue_reply", "issue_update", "issue_released"] },
  { id: "duty", name: "值守", brief: "值守项：看、加、改、关", tools: ["duty_list", "duty_save", "duty_stop"] },
  { id: "projects", name: "项目管理", brief: "注册、移除项目，项目分组", tools: ["project_add", "project_remove", "project_group_save", "project_group_delete"] },
  { id: "mcp", name: "MCP 设置", brief: "Studio 给会话的 MCP 服务器：看、加、改", tools: ["mcp_server_list", "mcp_server_save"] },
  { id: "templates", name: "提示词模板", brief: "人的提示词模板：看、存、删", tools: ["prompt_template_list", "prompt_template_save", "prompt_template_delete"] },
  // 工作台窗口 (R3-6 第 3 批, the user 12-03: 放一个工具组吧): listed to nobody by default, the 调度 and 领队 neither
  // (「平时的问题弹窗已经足够。都可以 amo_tools 加载」); behind 测试功能「工作台」 (features/desk/windows.ts).
  { id: "window", name: "窗口", brief: "给人弹独立窗口：HTML 或会话的对话，能钉住、置顶", tools: ["window_open", "window_close", "window_list"] },
];

/**
 * Tools in no group, given as before: their features already give them only where they belong (schedule_propose to the
 * scheduler's session, whiteboard_* to sessions with a 白板, desk_* to the 工作台's sessions, behind
 * 测试功能).
 */
export const GIVEN_AS_BEFORE: readonly string[] = ["schedule_propose", "whiteboard_read", "whiteboard_update", "whiteboard_view", "desk_task_create", "desk_session_start", "desk_message", "desk_session_archive", "desk_task_archive", "desk_tell", "desk_squad_start", "desk_squad_update", "readonly_batch"];

/**
 * Every session has these. mail too (2026-11-26, the 主控 of the slimming): a sub-session asks its starter with
 * mailbox_send, its starter marks the reports with mailbox_mark, a topic's sessions talk through it; only a session
 * outside any topic that never sent work off went without, not worth a 「got mail, now listed」 state for 2.2 KB.
 */
export const ALWAYS_GROUPS: readonly string[] = ["base", "ask", "view", "mail"];

/**
 * Not a group one loads: a session that reports back only at a handoff (session_start's and desk_session_start's report:
 * handoff) has handoff_submit without the rest of tasks (R3-28, 2026-12-07: its first message tells it to hand off with
 * it, and a 小队's 队员 had to call it through amo_tools). In SessionTools.only when it starts; one started before has
 * only its wake rule (REPORT_WHEN_KEY).
 */
export const HANDOFF_ONLY = "handoff";

const GROUP_OF = new Map(TOOL_GROUPS.flatMap((g) => g.tools.map((t) => [t, g.id] as const)));
export const groupOf = (tool: string): string | null => GROUP_OF.get(tool) ?? null;
export const isGroup = (id: string): boolean => TOOL_GROUPS.some((g) => g.id === id);

/** A session, or one about to start (McpIdentities.issue), as far as its tools go. */
export type ToolsSubject = RoleSubject & { tools?: SessionTools | undefined; permission?: string | undefined };

/**
 * The groups a session is listed. `only` replaces what its state gives (tasks, sessions; in a topic topics; a 主控
 * task's session and a topic's own canvas, canvasreview and lead); `add` goes on top. Whatever `only` says: a 协作
 * adds cowork (and coworklead unless it is an 执行 there), and what it loaded itself stays. A session about to start
 * has no 协作 or loads yet.
 */
export function sessionGroups(host: RoleHost, s: ToolsSubject): Set<string> {
  const out = new Set(ALWAYS_GROUPS);
  const want = s.tools;
  if (want?.only) for (const g of want.only) out.add(g);
  else {
    out.add("tasks").add("sessions");
    const f = subjectFacts(host, s);
    if (f.topic || f.refTopics.length || f.squadTopic) out.add("topics");
    if (f.role === "topic" || f.task?.lead) out.add("canvas").add("canvasreview").add("lead");
  }
  for (const g of [...(want?.add ?? []), ...(startingLead(s)?.groups ?? [])]) out.add(g);
  if (s.id) {
    const cards = coworkCards(host.store, s.id);
    if (cards.length) out.add("cowork");
    // 「主控」「未分角色」 open and close 事项; an 执行 (「执行（事项 3）」) may not (cowork.ts matter).
    if (cards.some((c) => !c.role.startsWith("执行"))) out.add("coworklead");
    for (const g of keptFor(host, s.id).loaded) out.add(g);
    if (want?.only && host.store.getKv(REPORT_WHEN_KEY + s.id)?.value === "handoff") out.add(HANDOFF_ONLY);
  }
  for (const g of out) if (!isGroup(g) && g !== HANDOFF_ONLY) out.delete(g);
  return out;
}

/** Whether a tool is listed for these groups. */
export const listedIn = (groups: ReadonlySet<string>, tool: string): boolean => {
  const g = groupOf(tool);
  if (tool === "handoff_submit" && groups.has(HANDOFF_ONLY)) return true;
  return g ? groups.has(g) : GIVEN_AS_BEFORE.includes(tool);
};

// ---- what a session added to its own tools -------------------------------------------------------------------------

interface Kept {
  /** Groups it loaded with amo_tools. */
  loaded: string[];
}

const toolsKey = (sessionId: Id) => `amo-tools:${sessionId}`;

function keptFor(host: RoleHost, sessionId: Id): Kept {
  try {
    const v = JSON.parse(host.store.getKv(toolsKey(sessionId))?.value ?? "{}") as Partial<Kept>;
    return { loaded: Array.isArray(v.loaded) ? v.loaded.filter((g): g is string => typeof g === "string") : [] };
  } catch {
    return { loaded: [] };
  }
}

function keep(host: RoleHost, sessionId: Id, next: Kept): void {
  host.store.setKv(toolsKey(sessionId), JSON.stringify(next));
}

/** amo_tools load: kept for the session's life. */
export function noteLoaded(host: RoleHost, sessionId: Id, groups: readonly string[]): void {
  const kept = keptFor(host, sessionId);
  keep(host, sessionId, { ...kept, loaded: [...new Set([...kept.loaded, ...groups])] });
}
