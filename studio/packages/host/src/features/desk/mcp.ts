import { z } from "zod";
import { DESK_CAPABILITIES, MEMBER_ROLES, REPORT_WHEN, SQUAD_DECIDED_IN_CARD } from "@amo-studio/protocol";
import { startingLead } from "../../core/squads.js";
import { leadTools } from "./squads.js";
import { write, writeAsync, type AmoTool, type ToolContext } from "../../mcp/tool-kit.js";

const startFields = {
  text: z.string().describe("its first message: enough to work on its own; name the 工作台 files it should read or write by their absolute paths"),
  model: z.string().optional().describe("a model's name or id from amo_whoami (default yours), or '<that name>/<one of its models>'"),
  effort: z.string().optional(),
  // R6-8 (the user 12-14: 对于队长来说，应该是指定队员用的模型): the person's 「@队员·模型·强度」 reaches the 队员 as session_start's setup does.
  setup: z.string().optional().describe("when the person's message names a 队员 they set up (「@队员·模型·强度」, its line under 队员的设定 gives the name), pass that name: the model, effort, Fast, permission and the person's own words for it come from there and win over yours; you still write text"),
  fast: z.boolean().optional().describe("true for the model's Fast speed where it has one (Claude's is billed as extra usage: only when the person asked)"),
  permission: z.enum(["read-only", "write", "full"]).optional().describe("yours when left out; never wider than yours"),
  mode: z.enum(["manual", "semi", "auto"]).optional().describe("its 档 (小队): manual 手动 — the person works with it directly, it tells you only at a handoff or when stuck; semi 半自动 — it asks the person itself (decision_request), tells you at a handoff or when stuck; auto 自动 — it asks you, not the person. Whichever 档, it wakes you only at a handoff or when stuck (report: each for every turn). Default: your 小队's (the 调度's: auto)"),
  item: z.string().optional().describe("which piece of work, short (e.g. 'R5-3 · 列表筛选'): shown with its reports"),
  report: z.union([z.boolean(), z.enum(REPORT_WHEN)]).optional().describe("when its turns wake you: each, handoff (only handoff_submit or stuck), none (true = each, false = none). Default: handoff, whatever the mode"),
  role: z.enum(MEMBER_ROLES).optional().describe("小队: its 角色预设, a short fixed card in its role card — execute 执行, review 审查 (reads, does not change), verify 复验 (runs the checks you name, answers only what it ran, the key numbers, passed or not), investigate 调查"),
};

const role = startFields.role;

const capability = z.enum(DESK_CAPABILITIES);

/**
 * 工作台's desk_* tools (2026-12-02, plans/desk.md; the user, 12-01: 跨任务不用每次同意 / 还要有能够创建 archive task 和
 * session 的功能). The 调度 (the 工作台主控's sessions) is listed all of them; since R3-4 (2026-12-03, plans/desk-squads.md)
 * a 小队's 领队 is listed those its 小队 was given (desk/service.ts toolsFor), and only the 调度 starts and changes 小队.
 * Nobody else sees them, and nobody while 设置 → 测试功能 「工作台」 is off (12-01: 担心里面的工具内容太多，会抢占 mcp 的大小).
 */
export function deskTools({ service, caller, starting }: ToolContext): AmoTool[] {
  if (!service.desk.enabled()) return [];
  // One about to start is listed a new 领队's, or none (R5-6: it was listed all of them until it had its id).
  const listed = caller ? service.desk.toolsFor(caller.sessionId) : starting ? leadTools(startingLead(starting)) : null;
  const tools: AmoTool[] = [
    {
      name: "desk_task_create",
      title: "工作台：建任务",
      description:
        "调度, or a 领队 given it: make a task in a project (project: its name, id or folder — _amo/projects.json lists them; not the 工作台's own), with an optional description; with text, a session starts in it at once (as desk_session_start). Runs without the person's approval: decide first whether the work needs a new task or fits one already open (_amo/tasks.json).",
      inputSchema: { project: z.string(), title: z.string(), description: z.string().optional(), sessionTitle: z.string().optional(), ...startFields, text: startFields.text.optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) => writeAsync(caller, (c) => service.desk.createTask(c.sessionId, args)),
    },
    {
      name: "desk_session_start",
      title: "工作台：在任务里开会话",
      description:
        "调度, or a 领队 given it: start a session — your 队员. A 领队 leaves taskId out: it is your 小队's own, in no task, working in your folder unless workspace says another. With taskId (from _amo/tasks.json; the 调度 always gives one) it is that task's. Its 档 (mode) decides how it goes and when it wakes you; each of its turns is written to your reports in _amo/reports/ either way. workspace: another project's folder to work in (a worktree, the duty folder…), the session staying the task's — so a round's work stays in one task (yours, for a 领队) rather than a task per folder; its first message says which folder. Look at _amo/sessions.json first: another session may already work in that project's folder.",
      inputSchema: {
        taskId: z.string().optional(),
        title: z.string().optional(),
        workspace: z.string().optional().describe("a registered project (its name, id or folder — _amo/projects.json lists them) to work in instead of the task's own; it stays a session of the 小队 (or of taskId's task). Default: your own folder (with taskId: the task's project)"),
        ...startFields,
      },
      readOnly: false,
      autoApprove: true,
      run: (args) => writeAsync(caller, (c) => service.desk.startSession(c.sessionId, args)),
    },
    {
      name: "desk_message",
      title: "工作台：传话",
      description: "调度, or a 领队 given it: a message into a session (sessionId) or a task's latest main session (taskId). It goes in at once, or once its turn is over; it is marked as from you and tells it how to answer you. item: when it gives one of your 队员 its next piece of work, which one.",
      inputSchema: { taskId: z.string().optional(), sessionId: z.string().optional(), text: z.string(), item: z.string().optional(), role: role.describe("with item: the 角色预设 for this next piece of work (as desk_session_start's)") },
      readOnly: false,
      autoApprove: true,
      run: (args) => writeAsync(caller, (c) => service.desk.message(c.sessionId, args)),
    },
    {
      name: "desk_session_archive",
      title: "工作台：归档会话",
      description: "调度, or a 领队 given it: archive a session of any task when its work is done (the person can unarchive it). One still in a turn is refused; stop: true stops it first. Or under (a session id) instead of sessionId: the finished subagents and delegated sessions below it, still for olderThanDays (default 3, 0 = any); branches, 小队 members and any at work stay; answers a count.",
      inputSchema: { sessionId: z.string().optional(), under: z.string().optional(), olderThanDays: z.number().optional(), stop: z.boolean().optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) => writeAsync(caller, async (c) => (args.under !== undefined ? service.retention.under.byTool(c.sessionId, args, () => service.desk.underScope(c.sessionId)) : service.desk.archiveSession(c.sessionId, args))),
    },
    {
      name: "desk_task_archive",
      title: "工作台：归档任务",
      description: "调度, or a 领队 given it: archive a task when its work is done (the person can unarchive it). Refused while its sessions run; stop: true stops them first. Never the 工作台 task itself, nor your own.",
      inputSchema: { taskId: z.string(), stop: z.boolean().optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) => writeAsync(caller, (c) => service.desk.archiveTask(c.sessionId, args)),
    },
    {
      name: "desk_tell",
      title: "小队：告诉人",
      description:
        "领队 only: a card in the person's chat with you (「领队告诉你」, also in Focus) for what they must know; your replies to your 队员's reports are not in that chat. One card per item (which work, e.g. 'R5-3 · 列表筛选'; the same number is the same card): told again, it changes. The card shows the 队员 on that item, and the person opens them from it: sessions (optional) are their session ids; left out, they are found by the item's number in your 队员's items (sessions: [] for none). Commit ids and file paths (absolute, or from the project's root) in text open on a click, in that 队员's project. A question: decision_request.",
      inputSchema: { item: z.string(), text: z.string(), sessions: z.array(z.string()).optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        write(caller, (c) => {
          const { item, changed } = service.desk.tell(c.sessionId, args);
          return { item, note: changed ? "The card of this item now says this." : "Shown to the person; do not repeat it in your replies." };
        }),
    },
    {
      name: "desk_squad_start",
      title: "工作台：起小队",
      description:
        "调度 only: start a 小队 from a 小队模板 (template: its name or file in the 工作台's 小队模板/). Its 领队 is a new session working in a project (project: its name, id or folder), the 小队's own and in no task, with text as its first message; or a session already there (sessionId: it becomes the 领队, told so with text or a default line). grants: what the 领队 may do (task_create, session_start, message, session_archive, task_archive; default the template's). The 领队 gets its role in its card; the person talks to it directly.",
      inputSchema: {
        template: z.string(),
        name: z.string().optional(),
        sessionId: z.string().optional(),
        project: z.string().optional(),
        text: z.string().optional(),
        sessionTitle: z.string().optional(),
        model: z.string().optional(),
        effort: z.string().optional(),
        permission: z.enum(["read-only", "write", "full"]).optional(),
        grants: z.array(capability).optional(),
        mode: z.enum(["manual", "semi", "auto"]).optional().describe("its 队员's default 档 (default the template's)"),
        background: z.string().optional().describe("小队背景: what this 小队 is for, in its 领队's card only (e.g. 日常的 AMO 维护：bug 修复和新功能)"),
      },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        writeAsync(caller, async (c) => {
          const { squad, session } = await service.desk.startSquad(c.sessionId, args);
          return { squad: { id: squad.id, name: squad.name, grants: squad.grants, mode: squad.mode, reports: squad.reports }, session: { id: session.id, title: session.title, taskId: session.taskId } };
        }),
    },
    {
      name: "desk_squad_update",
      title: "工作台：改小队",
      description:
        "调度: change a 小队 (squadId from _amo/squads.json; its name does when only one has it): grant / revoke capabilities of its 领队 (or grants: the whole set), name (what it is called, nothing else changes), mode (its 队员's default 档), lead (another session as its 领队), background (小队背景, \"\" clears it), decided (a line added to 人定的: the person's decisions, kept for good; the 领队's card shows the newest, _amo/squads.json has all), end: true (归档: the sessions it owns are archived with it and its 领队's capabilities go; refused while one of its sessions runs), end: false (恢复: they come back). Each change is written to its reports and shown in the 小队 panel; the 领队 is told with its next message. A 领队: only decided, on its own 小队 — the person's words of a preference or position, as they said it.",
      inputSchema: {
        squadId: z.string(),
        grant: z.array(capability).optional(),
        revoke: z.array(capability).optional(),
        grants: z.array(capability).optional(),
        name: z.string().optional(),
        mode: z.enum(["manual", "semi", "auto"]).optional(),
        lead: z.string().optional(),
        end: z.boolean().optional(),
        background: z.string().optional(),
        decided: z.string().optional(),
      },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        writeAsync(caller, async (c) => {
          const s = await service.desk.updateSquad(c.sessionId, args.squadId, args);
          return { id: s.id, name: s.name, grants: s.grants, mode: s.mode, lead: s.leadSessionId, ended: !!s.endedAt, ...(s.background ? { background: s.background } : {}), ...(s.decided?.length ? { decided: s.decided.slice(-SQUAD_DECIDED_IN_CARD), ...(s.decided.length > SQUAD_DECIDED_IN_CARD ? { decidedTotal: s.decided.length } : {}) } : {}) };
        }),
    },
  ];
  return listed ? tools.filter((t) => listed.has(t.name)) : tools;
}

export const DESK_TOOLS = ["desk_task_create", "desk_session_start", "desk_message", "desk_session_archive", "desk_task_archive", "desk_tell", "desk_squad_start", "desk_squad_update"] as const;
