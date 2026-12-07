import { z } from "zod";
import type { HostService } from "../service.js";
import { FEATURES } from "../features/index.js";
import type { Task } from "@amo-studio/protocol";
import { isRemoteCopy } from "../core/shared.js";
import { fail, toolContext, type AmoTool, type McpCaller } from "./tool-kit.js";
import { PROMPTED_WRITE_TOOLS } from "./names.js";
import { isGroup, listedIn, noteLoaded, sessionGroups, TOOL_GROUPS, type ToolGroup, type ToolsSubject } from "./groups.js";
import { slimSchema } from "./slim.js";

// The AMO MCP tools, defined once: the Host serves them over HTTP at /mcp (Codex sessions), and Claude sessions get the
// same tools in-process through the SDK, so no token has to reach the Claude CLI.
// Reading is open to every caller. Writing (stage 5) is scoped to the session behind the call: Claude's in-process
// server is bound to its session; a Codex thread carries its own token in a header (spikes/RESULTS.md section j).
// Each feature declares its tools (features/<name>/mcp.ts).

export type { AmoTool, McpCaller, ToolResult } from "./tool-kit.js";

export const AMO_MCP_NAME = "amo";
/**
 * What every agent is told about AMO (stage 16, the stage 15 design): the server's instructions, which both CLIs hand
 * to the model (Claude gets them in its system prompt, R3-28: it cuts a server's instructions at 4096 characters). The
 * role card is per session: Claude gets it as its server's instructions (each Claude session has its own server), Codex as its thread's developer instructions (its server cannot tell sessions apart when it starts).
 */
export const AMO_MCP_INSTRUCTIONS = [
  "AMO Studio: the workbench the person uses to run and watch AI work. Work is organised as projects (a folder, usually a git repository), tasks (one piece of work in one project, optionally in a topic; each has its own sessions, a board column, a description, progress notes and a handoff) and topics (专题: related tasks, possibly across projects, on one canvas with groups, dependencies, notes, colour marks, and the topic's own documents).",
  "A task the person marks as 主控 (lead) coordinates its topic: it splits the work into tasks, arranges the canvas, describes the tasks and writes the topic's documents, while the work itself happens in each task's own sessions, which the person talks to directly. Every other task's session does its own task (执行). The person decides when to branch and when to merge; Studio never does.",
  // 2026-10-22: an agent's xargs -P 12 burst and a grep -r over a big checkout made the person's desktop lag.
  "The person works on this same machine while you run, often with several agents and big game projects open, so keep your commands light: do not fan out many processes at once (xargs -P, parallel loops, more than a few background jobs), search with rg or git grep limited to the folders that matter instead of grep -r over a whole checkout or drive, and cap test runners' workers (for example vitest --maxWorkers=4, dotnet test -m:2) unless the person asks for speed.",
  "Your role card (who you are, your task, topic, its 主控 and documents) is given to you when the session starts; when you do not have it, or need the current one, call amo_whoami. amo_guide explains each part (tasks, topics, canvas, collab, lead, files). Writes that touch other tasks or the canvas's structure ask the person first; your own task's notes, descriptions and colour marks do not.",
  // 2026-10-30 (the user): agents do not reach for the canvas on their own; once the person asks (「用画布展开任务」,
  // 「放到画布上审阅」) they do it fully, as before. Reading it stays.
  "Use your topic's canvas when the person asks for it — e.g. to lay the work out on the canvas, or to put a review there — and then do it fully, in the way amo_guide describes (sections lead and canvas): split the work into tasks, arrange groups, dependencies and colours, describe each task; or lay review items out and pin remarks and questions. Without such a request leave the canvas as it is (reading it with canvas_read to understand the topic is fine), and reports and reviews go in your reply as usual.",
  "When the person wants to review a file or saved changes, use review_open: mode=file for its current content (optional line/endLine), mode=changes for its Git diff (optional base, commit or range). It opens the person's reviewer and defaults comments back to your session; it does not perform or approve a review. Save edits before reopening to show the latest content.",
  // 会话里用中转 (2026-10-30, plans/done/relay-in-sessions.md). One sentence since the MCP slimming (2026-11-26,
  // plans/mcp-size.md): team_ask's own description has the rules. No session is given the team group by default, so it
  // says how to get it.
  "When the work needs someone on the team other than the person you work for (a programmer to confirm an implementation or check a plan), ask them with team_ask (AMO 中转), in the team group: load it with amo_tools (load: [\"team\"]) first; task_message is for another task's session inside Studio.",
  // AMO MCP 瘦身 (2026-11-26): a session is listed only the groups its task, topic and role need.
  "AMO's tools come in groups and a session is given those its task, topic and role need (the role card lists them); amo_tools shows the others and loads a group or calls one of its tools once.",
].join("\n\n");

/**
 * 设置 → 功能 → 命令行适配 (2026-11-06, agent-env.ts has the survey): what goes wrong on Windows besides encoding — quotes
 * and heredocs (Claude's Bash, 158 times), backslashes lost on the way (Claude's Bash tool turned `\\` into `\` even in
 * single quotes and quoted heredocs, seen 2026-11-06; PowerShell's did not), and bash habits in PowerShell (Codex: `&&`
 * and heredocs in Windows PowerShell 5.1, 635 parse errors). Added to the instructions while the switch is on.
 */
export const SHELL_HELP_INSTRUCTIONS =
  "Commands on Windows: in Bash (Git Bash) write Windows paths with forward slashes (G:/PROJECT/...). Backslashes can be halved before bash sees them — `\\\\` in a path, regex or escape may arrive as `\\`, even inside single quotes or a quoted heredoc — so a script with backslashes, regexes or quotes inside quotes goes into a file (written with your file tool) and is run from there, not inline through node -e, python -c or a heredoc. In PowerShell use PowerShell syntax only (no heredocs, no head/tail/grep, no && in Windows PowerShell 5.1) and read and write text with -Encoding utf8. Python prints UTF-8 here (PYTHONUTF8=1 is set for you).";

/** The instructions as this Studio gives them: the shared part, plus the Windows command help while it is on. */
export function amoInstructions(service: HostService): string {
  return service.config.shellHelp() ? `${AMO_MCP_INSTRUCTIONS}\n\n${SHELL_HELP_INSTRUCTIONS}` : AMO_MCP_INSTRUCTIONS;
}

/** The features' tools for one caller, none of a feature turned off, without amo_tools. */
function featureTools(service: HostService, caller: McpCaller | null): AmoTool[] {
  const ctx = toolContext(service, caller);
  const off = new Set<string>(service.config.disabledFeatures());
  return FEATURES.filter((f) => !off.has(f.name)).flatMap((f) => f.tools?.(ctx) ?? []).map((t) => keepOffRemoteCopies(service, t));
}

/**
 * Every AMO tool for one caller (null: reading only), reading ones first: what a call is answered with, whatever the
 * session is listed (amo-mcp.ts, plans/mcp-size.md 2026-11-26).
 */
export function amoToolsFor(service: HostService, caller: McpCaller | null): AmoTool[] {
  const tools = [...featureTools(service, caller), toolLoader(service, caller)];
  return [...tools.filter((t) => t.readOnly), ...tools.filter((t) => !t.readOnly)];
}

/**
 * The groups a caller is listed (mcp/groups.ts): a session's, or those of the session a token was issued for while it
 * is still starting (McpIdentities.startingFor). null: every tool (no caller Studio can tell, as before).
 */
export function listedGroups(service: HostService, caller: McpCaller | null, starting: ToolsSubject | null = null): Set<string> | null {
  if (caller) {
    const s = service.store.getSession(caller.sessionId);
    return s ? sessionGroups(service, { ...s, tools: s.options?.tools }) : null;
  }
  return starting ? sessionGroups(service, starting) : null;
}

/** The tools a caller is listed: its groups' (and those given as before). */
export function listedTools(service: HostService, caller: McpCaller | null, starting: ToolsSubject | null = null): AmoTool[] {
  const groups = listedGroups(service, caller, starting);
  const all = amoToolsFor(service, caller);
  return groups ? all.filter((t) => listedIn(groups, t.name)) : all;
}

const firstSentence = (s: string): string => {
  const m = /^(.+?[.。!?])(\s|$)/s.exec(s);
  const one = (m?.[1] ?? s).replace(/\s+/g, " ");
  return one.length > 160 ? `${one.slice(0, 159)}…` : one;
};

/**
 * amo_tools (plans/mcp-size.md「amo_tools」, 2026-11-26; the user: 「让 session + amo 根据任务情况自己扩展加载工具」): the
 * groups a session was not listed, loading some for good, or one call of a tool it was not listed. Tried on the three
 * runtimes with the real models (11-26): Claude calls a loaded group's tools in the same turn (its server is changed in
 * place, tools/list_changed); Codex and DSH from the next turn (their list is changed before it, runtime/*), this one
 * through `call`. `call` runs only tools that need no approval: in the 11-26 probe gpt ran canvas_place (approved by
 * the person everywhere else) through it without being asked.
 */
const DSH_PROMPTED = (name: string): string =>
  `${name} 要人批准，DeepSeek 的会话没有它（它跑 MCP 工具不经批准）：请人在 Studio 里做，或交给别的模型的会话。`;

function toolLoader(service: HostService, caller: McpCaller | null): AmoTool {
  return {
    name: "amo_tools",
    title: "加载工具",
    description:
      "AMO tools come in groups; a session is given those its task, topic and role need. Without arguments: the groups this session has, and the others with their tools. load: group ids to add to this session for good (Claude: callable at once by their own names; other models from the next turn). call + args: run one tool of a group you do not have, once (args: its arguments) — only tools that need no approval; for one that does, load its group.",
    inputSchema: { load: z.array(z.string()).optional(), call: z.string().optional(), args: z.record(z.string(), z.unknown()).optional() },
    readOnly: false,
    autoApprove: true,
    run: async (args) => {
      if (!caller) return fail("这次调用没有 AMO 会话身份，没有可加载的工具组：所有工具都已列出。");
      const session = service.store.getSession(caller.sessionId);
      if (!session) return fail("找不到这个会话。");
      const groups = listedGroups(service, caller) ?? new Set<string>();
      const all = featureTools(service, caller);
      const dsh = session.runtime === "dsh";
      const prompted = new Set<string>(PROMPTED_WRITE_TOOLS);
      const offer = (g: ToolGroup) => all.filter((t) => g.tools.includes(t.name) && !(dsh && prompted.has(t.name)));
      if (typeof args.call === "string" && args.call) {
        const t = all.find((x) => x.name === args.call);
        if (!t) return fail(`没有 ${args.call} 这个工具（不带参数调 amo_tools 看有哪些）。`);
        const group = TOOL_GROUPS.find((g) => g.tools.includes(t.name));
        // DeepSeek is never given these (it runs MCP tools without asking, amo-mcp.ts): loading would not list them.
        if (dsh && prompted.has(t.name)) return fail(DSH_PROMPTED(t.name));
        if (!t.autoApprove || prompted.has(t.name)) return fail(group ? `${t.name} 要人批准，不能代调：先 load: ["${group.id}"]，${session.runtime === "claude" ? "然后直接调用它" : "下一轮直接调用它"}。` : `${t.name} 要人批准，不能代调：直接调用它。`);
        const parsed = z.object(t.inputSchema).safeParse(args.args ?? {});
        if (!parsed.success) return fail(`${t.name} 的参数不对：${parsed.error.message}\n它的参数：${JSON.stringify(slimSchema(z.toJSONSchema(z.object(t.inputSchema))))}`);
        return t.run(parsed.data as Record<string, unknown>);
      }
      if (Array.isArray(args.load) && args.load.length) {
        const asked = args.load.map(String);
        const unknown = asked.filter((g) => !isGroup(g));
        if (unknown.length) return fail(`没有这样的组：${unknown.join("、")}。组：${TOOL_GROUPS.map((g) => g.id).join("、")}。`);
        const fresh = asked.filter((g) => !groups.has(g));
        if (!fresh.length) return { content: [{ type: "text", text: `已经带着：${asked.join("、")}，直接调用它们的工具。` }] };
        // A group with nothing this session can be given (on DeepSeek: only tools that need approval; or its feature is
        // off) is not loaded: 「已加载（）」 would read as if it worked.
        const usable = TOOL_GROUPS.filter((g) => fresh.includes(g.id) && offer(g).length);
        const unusable = fresh.filter((id) => !usable.some((g) => g.id === id));
        const why = unusable.length
          ? dsh
            ? `${unusable.join("、")} 这组的工具都要人批准，DeepSeek 的会话没有它们（它跑 MCP 工具不经批准）：请人在 Studio 里做，或交给别的模型的会话。`
            : `${unusable.join("、")} 这组的工具现在都用不了（对应的功能关着）。`
          : "";
        if (!usable.length) return fail(why);
        noteLoaded(service, caller.sessionId, usable.map((g) => g.id));
        const loaded = usable.map((g) => g.id).join("、");
        const names = usable.flatMap((g) => offer(g).map((t) => t.name));
        const now = (await service.runtime.syncAmoTools?.(caller.sessionId)) === true;
        const text = now
          ? `已加载 ${loaded}，现在就可以直接调用：${names.join("、")}。`
          : `已加载 ${loaded}（${names.join("、")}）：从下一轮起直接调用。这一轮里要用，用 amo_tools 的 call 代调（要人批准的除外）。`;
        return { content: [{ type: "text", text: why ? `${text}\n${why}` : text }] };
      }
      const have = TOOL_GROUPS.filter((g) => groups.has(g.id));
      const lacking = TOOL_GROUPS.filter((g) => !groups.has(g.id) && offer(g).length);
      const lines = [`这个会话带着的组：${have.map((g) => `${g.name}（${g.id}）`).join("、")}。`];
      if (!lacking.length) lines.push("", "没有别的组了。");
      else {
        lines.push("", "没带的组（load: [\"id\"] 加载；call 代调一次）：");
        for (const g of lacking) lines.push("", `## ${g.id} ${g.name}：${g.brief}`, ...offer(g).map((t) => `- ${t.name}：${firstSentence(t.description)}`));
      }
      return { content: [{ type: "text", text: lines.join("\n") }] };
    },
  };
}

/**
 * The note under an approval card for an AMO tool call (AmoTool.approvalNote; 2026-11-18): from the tools of the
 * session that asks, so it reads what the call itself would see. Nothing for another server's tools, or when the note
 * cannot be made (a project that is not there: the call is refused with the reason anyway).
 */
export function amoApprovalNote(tools: readonly AmoTool[], toolName: string, args: Record<string, unknown>): string | undefined {
  const t = tools.find((x) => x.name === toolName);
  try {
    return t?.approvalNote?.(args);
  } catch {
    return undefined;
  }
}

/**
 * 远程 (2026-10-29): a copy of a task another computer granted this one (Task.remote, sessions running "remote") is that
 * computer's task — agents here neither read nor change it (no notes, 说明, mail, sessions, canvas). Any tool given the id
 * of such a task or of one of its sessions answers so; board_list leaves them out (read-model.ts).
 */
function keepOffRemoteCopies(service: HostService, tool: AmoTool): AmoTool {
  return {
    ...tool,
    run: (args) => {
      const copy = remoteCopyNamed(service, args);
      if (!copy?.remote) return tool.run(args);
      return fail(`「${copy.title || "未命名任务"}」是 ${copy.remote.name}（${copy.remote.account}）授权给这台电脑的远程任务，在那台电脑上运行：这里的 AMO 工具不读也不改它（只能由人在 Studio 里打开它操作）。`);
    },
  };
}

/** The remote copy whose id (a task's or a session's) is among a call's arguments, if any. */
export function remoteCopyNamed(service: HostService, args: unknown): Task | null {
  const ids = new Set<string>();
  const collect = (v: unknown, depth: number) => {
    if (typeof v === "string") {
      if (v.length <= 100) ids.add(v);
    } else if (depth < 2 && Array.isArray(v)) for (const x of v) collect(x, depth + 1);
    else if (depth < 2 && v && typeof v === "object") for (const x of Object.values(v)) collect(x, depth + 1);
  };
  collect(args, 0);
  for (const id of ids) {
    const task = service.store.getTask(id);
    if (task?.remote) return task;
    const session = task ? undefined : service.store.getSession(id);
    if (isRemoteCopy(session) && session?.taskId) {
      const owner = service.store.getTask(session.taskId);
      if (owner?.remote) return owner;
    }
  }
  return null;
}
