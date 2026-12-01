import { z } from "zod";
import { writeAsync, type AmoTool, type ToolContext } from "../../mcp/tool-kit.js";

const startFields = {
  text: z.string().describe("its first message: enough to work on its own; name the 工作台 files it should read or write by their absolute paths"),
  model: z.string().optional().describe("a model's name or id from amo_whoami (default yours), or '<that name>/<one of its models>'"),
  effort: z.string().optional(),
  permission: z.enum(["read-only", "write", "full"]).optional().describe("yours when left out; never wider than yours"),
  report: z.boolean().optional().describe("false: its turns do not report back to you (default true)"),
};

/**
 * 工作台主控's tools (2026-12-02, plans/desk.md; the user, 12-01: 跨任务不用每次同意 / 还要有能够创建 archive task 和 session
 * 的功能). Only a session of the 工作台 project sees them, and only while 设置 → 测试功能 「工作台」 is on — every other
 * session's tool list stays as it was (12-01: 担心里面的工具内容太多，会抢占 mcp 的大小). The calls check the caller is a
 * session of the 工作台主控 task (desk/service.ts lead).
 */
export function deskTools({ service, caller }: ToolContext): AmoTool[] {
  if (!service.desk.enabled()) return [];
  if (caller && !service.desk.listedFor(caller.sessionId)) return [];
  return [
    {
      name: "desk_task_create",
      title: "工作台：建任务",
      description:
        "工作台主控 only: make a task in a project (project: its name, id or folder — _amo/projects.json lists them; not the 工作台's own), with an optional description; with text, a session starts in it at once (as desk_session_start). Runs without the person's approval: decide first whether the work needs a new task or fits one already open (_amo/tasks.json).",
      inputSchema: { project: z.string(), title: z.string(), description: z.string().optional(), sessionTitle: z.string().optional(), ...startFields, text: startFields.text.optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) => writeAsync(caller, (c) => service.desk.createTask(c.sessionId, args)),
    },
    {
      name: "desk_session_start",
      title: "工作台：在任务里开会话",
      description:
        "工作台主控 only: start a session in any task (taskId from _amo/tasks.json). Each of its turns reports back to you as a message (report: false when not wanted). Look at _amo/sessions.json first: another session may already work in that project's folder.",
      inputSchema: { taskId: z.string(), title: z.string().optional(), ...startFields },
      readOnly: false,
      autoApprove: true,
      run: (args) => writeAsync(caller, (c) => service.desk.startSession(c.sessionId, args)),
    },
    {
      name: "desk_message",
      title: "工作台：传话",
      description: "工作台主控 only: a message into a session (sessionId) or a task's latest main session (taskId). It goes in at once, or once its turn is over; it is marked as from you and tells it how to answer you.",
      inputSchema: { taskId: z.string().optional(), sessionId: z.string().optional(), text: z.string() },
      readOnly: false,
      autoApprove: true,
      run: (args) => writeAsync(caller, (c) => service.desk.message(c.sessionId, args)),
    },
    {
      name: "desk_session_archive",
      title: "工作台：归档会话",
      description: "工作台主控 only: archive a session of any task when its work is done (the person can unarchive it). One still in a turn is refused; stop: true stops it first.",
      inputSchema: { sessionId: z.string(), stop: z.boolean().optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) => writeAsync(caller, (c) => service.desk.archiveSession(c.sessionId, args)),
    },
    {
      name: "desk_task_archive",
      title: "工作台：归档任务",
      description: "工作台主控 only: archive a task when its work is done (the person can unarchive it). Refused while its sessions run; stop: true stops them first. Never the 工作台 task itself.",
      inputSchema: { taskId: z.string(), stop: z.boolean().optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) => writeAsync(caller, (c) => service.desk.archiveTask(c.sessionId, args)),
    },
  ];
}

export const DESK_TOOLS = ["desk_task_create", "desk_session_start", "desk_message", "desk_session_archive", "desk_task_archive"] as const;
