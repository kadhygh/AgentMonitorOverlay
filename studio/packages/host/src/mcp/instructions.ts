// What agents are told about AMO besides their role card (features/guide/role.ts). Apart from tools.ts since R3-30: the
// sessions feature writes it into a message, and tools.ts imports every feature.

/**
 * What every agent is told about AMO (stage 16, the stage 15 design): with the session's role card. Claude gets it
 * in its system prompt and the card as its server's instructions (R3-28: it cuts those at 4096 characters), Codex both as
 * its thread's developer instructions (R3-30), DSH and agy both as the server's instructions.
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
export function amoInstructions(service: { readonly config: { shellHelp(): boolean } }): string {
  return service.config.shellHelp() ? `${AMO_MCP_INSTRUCTIONS}\n\n${SHELL_HELP_INSTRUCTIONS}` : AMO_MCP_INSTRUCTIONS;
}

/**
 * The server's instructions for a Codex thread (R3-30), which has the general part in its developer instructions. Codex
 * 0.173 shows the model the first 250 characters of them, as what the mcp__amo tools are for, and repeats the whole after
 * each tool's description the model looks up (ALL_TOOLS: 22 tools, 3689 characters each time).
 */
export const CODEX_MCP_INSTRUCTIONS =
  "AMO Studio, the workbench you run in: your task and role, other tasks and sessions, messages to them, questions and reviews for the person, topics and canvas, the team. How to use it is in your developer instructions.";
