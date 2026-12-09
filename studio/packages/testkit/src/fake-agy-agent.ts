// A scripted ACP agent standing in for `agy acp` (Antigravity CLI, 2026-11-24, plans/agy.md): the surface agy 1.5.16
// showed (spikes/gemini/a01.log) — auth methods, a model list whose ids carry the thinking level
// (`gemini-3.8-flash-high`), the options model / thought_level / mode, `--dangerously-skip-permissions` — driven by
// markers in the prompt text. Run as a process: `node fake-agy-agent.js acp [--dangerously-skip-permissions]`.
//   (plain text)        thought "想一想", then the reply "MOCK-AGY: <text>"
//   [[env]]             the reply tells the mode, whether permissions are skipped, the model, the thinking level, the
//                       updater switch and whether a GEMINI_/GOOGLE_ variable reached it
//   [[ask: CMD]]        a command that asks first (unless skipped): allowed → it runs, rejected → it fails
//   [[read: PATH]]      reading PATH as agy asks for a file outside the project ({brain}: $FAKE_AGY_BRAIN/<session id>)
//   [[sub-read: PATH]]  the same asked by a sub-agent that gives the session's id as its own
//   [[run-workflow: P]] run_workflow of the script file P (ScriptPath, Args that differ every time): asks first
//   [[sub-asks: CMD]]   two sub-agents ask at once for `CMD 1` and `CMD 2` (toolCallId `<agent id>:call_…`)
//   [[sub-asks@inherit: CMD]] / [[sub-asks@branch: CMD]]  the same, started by invoke_subagent: the parent's transcript
//                       says they run in the session's folder, or in a clone beside it
//   [[edit: PATH]]      an edit of PATH: asks in mode default, runs unasked in accept-edits or when skipped; refused in plan
//   [[slow]]            a long command that ends only when cancelled
//   [[mcp-list]]        the reply names the MCP servers the session was given (session/new or resume)
//   [[mcp: TOOL]]       asks to run AMO's TOOL as agy would (title "Run mcp_amo_TOOL"); the reply says whether it was allowed
//   [[context: N]]      the usage update says N tokens in use
//   [[fail]]            the prompt fails
//   [[usage]]           the prompt's answer carries the turn's tokens (ACP draft end-turn-token-usage; USAGE below)
//   [[chunks]]          the reply comes in 4 chunks, 150 ms apart
//   [[quota]]           the quota ran out: agy says so in the reply (QUOTA below) and ends the turn as a refusal
//   [[quota-error]]     the quota ran out: the prompt fails with QUOTA's words
//   [[tool-quota]]      a tool (generate_image) fails with QUOTA's words; the reply tells of it and the turn ends as usual
//   [[refuse]]          a refusal that is not about the quota
//   [[usage-agy]]       the answer carries the tokens a real agy 1.5.20 gave (USAGE_AGY: total = input + output + cache reads)
//   [[calls]]           the turn's two model calls written into the conversation's record as agy does (recordCalls)
//   [[quota-line]]      the quota ran out as agy 1.5.20 says it (QUOTA_LINE): one more reply chunk "\n⚠ Individual quota
//                       reached. … Resets in 3h46m35s.\n", then end_turn without usage
//   [[workflow]]        agy's run_workflow as 1.5.20 sends it (name, args, title "Run run_workflow", no output), completed
//                       at once, then the reply "Started … in the background"
//   [[workflow-wait]]   as [[workflow]], then the turn waits (for the workflow) until cancelled
//   [[workflow-cut]]    run_workflow starts and gets no end before the turn's end_turn
//   [[workflow-agents]] as [[workflow]], and its two agents written where agy 1.5.20 keeps them (workflowAgents below):
//                       running for a while (their conversations name the parent), then done; the reply gives the output
//   [[workflow-later]]  the same, but the turn ends at once and the agents go on after it
//   [[who]]             replies `who=<the account's folder, or default>` (which account the process runs on, R4-9)
//   [[verify]]          the prompt fails with agy's 403 "Verify your account to continue" (an account Google will not serve)
//   [[verify-line]]     the same said as a ⚠ reply line, then end_turn
// initialize's _meta says antigravity.tier: true (a capability, as agy 1.5.16 does); FAKE_AGY_TIER=<name> makes
// session/new and resume name the plan in _meta.antigravity.tier.
// $FAKE_AGY_HOME (default the working folder) keeps the sessions (another process can resume them) and the sign-in;
// FAKE_AGY_NEEDS_LOGIN=1 makes session/new refuse ("Authentication required") until `authenticate` was called.
// Print mode, `node fake-agy-agent.js -p /usage` (2026-11-26): the windows as agy 1.5.16 printed them (usageLines), or
// $FAKE_AGY_HOME/fake-agy-usage.txt when it is there; `usage --json` (2026-12-03) the same as agy 1.5.23's JSON
// (usageJson); each run of either adds a line to $FAKE_AGY_HOME/fake-agy-usage-runs;
// FAKE_AGY_USAGE_FAIL=1 fails without reading the quota (not about the sign-in: that one is modelled below).
// Gemini 多账号 (2026-12-01): an account is where its sign-in lives — `--gemini-dir <dir>` (acp), or, with
// AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 and no --gemini-dir (print mode), $USERPROFILE/.gemini; else $FAKE_AGY_HOME (the
// default account). A file-token account always needs a sign-in (as the real agy's does). `logout` takes it away. In
// the account's folder: `fake-agy-ineligible` makes it an account Google will not serve (prompts fail with agy's 403,
// /usage says it is not eligible and waits for a sign-in); a signed-in session/new or authenticate writes the account's
// email (FAKE_AGY_EMAIL, default fake@example.com) into antigravity-cli/log as agy does. /usage on a signed-out account
// prints agy's "Authentication required…" and would open the browser: it runs `rundll32` only when the first one on PATH
// is Studio's do-nothing .bat, else it writes `fake-agy-browser-opened` (what a real agy would have opened), then waits.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

interface McpServer {
  type?: string;
  name: string;
  url?: string;
}
interface Stored {
  cwd: string;
  model: string;
  thought: string;
  mode: string;
  turns: number;
}
interface Active {
  id: string;
  mcp: McpServer[];
  cancel: (() => void) | null;
}

const home = process.env.FAKE_AGY_HOME ?? process.cwd();
const file = join(home, "fake-agy-sessions.json");
const geminiDirAt = process.argv.indexOf("--gemini-dir");
const fileTokens = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === "1";
/** The account's own folder (its sign-in, its /usage files); sessions stay in $FAKE_AGY_HOME, as the linked records do. */
const account = geminiDirAt >= 0 ? process.argv[geminiDirAt + 1]! : fileTokens && process.env.USERPROFILE ? join(process.env.USERPROFILE, ".gemini") : home;
const signedInFile = join(account, "fake-agy-signed-in");
const needsLogin = process.env.FAKE_AGY_NEEDS_LOGIN === "1" || fileTokens;
const signedIn = () => !needsLogin || existsSync(signedInFile);
const ineligible = () => existsSync(join(account, "fake-agy-ineligible"));
/** agy's own words for an account it will not serve (11-24, its log), with Google's page to verify it. */
const VERIFY = "PERMISSION_DENIED (code 403): Verify your account to continue. https://accounts.google.com/v3/signin/continue?plt=fake&flowName=GlifWebSignIn";
/** An added account's own (its folder's name), or what `fake-agy-email` in the account's folder says. */
const email = () => {
  const own = join(account, "fake-agy-email");
  if (existsSync(own)) return readFileSync(own, "utf8").trim();
  return process.env.FAKE_AGY_EMAIL ?? (account === home ? "fake@example.com" : `${basename(dirname(account))}@example.com`);
};
function logEmail(): void {
  const dir = join(account, "antigravity-cli", "log");
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, `acp-server-fake-${process.pid}.log`), `I1201 server_oauth.go:226] OAuth: authenticated successfully as ${email()}\n`);
}
/** agy keeps each server's tools in a folder of its name (seen on a real machine; plans/agy.md). */
function keepTools(servers: unknown): McpServer[] {
  const list = (servers as McpServer[] | undefined) ?? [];
  for (const s of list) mkdirSync(join(account, "antigravity-cli", "mcp", s.name), { recursive: true });
  return list;
}
const skip = process.argv.includes("--dangerously-skip-permissions");

const MODELS = [
  { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
  { value: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (Thinking)" },
  { value: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
];
const LEVELS = ["low", "medium", "high"];
const AVAILABLE = [
  ...LEVELS.map((l) => ({ modelId: `gemini-3.8-flash-${l}`, name: `Gemini 3.8 Flash (${l})` })),
  { modelId: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (Thinking)" },
  { modelId: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
];
/** [[usage]]'s tokens: total = input (with the cache reads) + output + thought, as Gemini's API counts them. */
const USAGE = { totalTokens: 12500, inputTokens: 12000, outputTokens: 300, thoughtTokens: 200, cachedReadTokens: 8000 };
/** [[usage-agy]]: what a real agy 1.5.20 answered (2026-12-01, a run_workflow turn): 30305 = 14506 + 577 + 15222. */
const USAGE_AGY = { inputTokens: 14506, outputTokens: 577, cachedReadTokens: 15222, cachedWriteTokens: 0, thoughtTokens: 459, totalTokens: 30305 };
/** [[quota-line]]: agy 1.5.20's own chunk when the quota ran out (this machine, 2026-12-01), word for word. */
const QUOTA_LINE = "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h46m35s.\n";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** What a real agy said when a model's quota ran out (ybf, 11-25, 事项 5 #414); the delay counts down on each retry. */
const QUOTA = "transport error (ResourceExhausted, HTTP 429): You have exhausted your capacity on this model. Your quota will reset after 4h24m40s.: RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 4h24m40s.";
function tierMeta() {
  return process.env.FAKE_AGY_TIER ? { _meta: { antigravity: { tier: { id: "g1-pro-tier", name: process.env.FAKE_AGY_TIER } } } } : {};
}

const MODES = [
  { value: "default", name: "Default" },
  { value: "accept-edits", name: "Accept edits" },
  { value: "plan", name: "Plan" },
];

function load(): Record<string, Stored> {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, Stored>) : {};
  } catch {
    return {};
  }
}
function save(all: Record<string, Stored>): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(file, JSON.stringify(all, null, 2));
}
function hasLevels(model: string): boolean {
  return model.startsWith("gemini");
}
function configOptions(s: Stored) {
  return [
    { id: "model", name: "Model", category: "model", type: "select", currentValue: s.model, options: MODELS },
    ...(hasLevels(s.model) ? [{ id: "thought_level", name: "Thinking Level", category: "thought_level", type: "select", currentValue: s.thought, options: LEVELS.map((v) => ({ value: v, name: v })) }] : []),
    { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: s.mode, options: MODES },
  ];
}
function setup(s: Stored) {
  return { configOptions: configOptions(s), models: { availableModels: AVAILABLE, currentModelId: hasLevels(s.model) ? `${s.model}-${s.thought}` : s.model } };
}

const active = new Map<string, Active>();
let nextId = 1;
const waiting = new Map<number, (result: unknown) => void>();

function send(msg: unknown): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}
function update(sessionId: string, u: Record<string, unknown>): void {
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } });
}
function ask(method: string, params: unknown): Promise<unknown> {
  const id = nextId++;
  send({ jsonrpc: "2.0", id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}
class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

const PERMISSION_OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];

/** Asks Studio; true when it chose the allow option. */
async function permitted(sessionId: string, toolCall: Record<string, unknown>): Promise<boolean> {
  const r = (await ask("session/request_permission", { sessionId, toolCall, options: PERMISSION_OPTIONS })) as { outcome?: { outcome?: string; optionId?: string } };
  return r?.outcome?.outcome === "selected" && r.outcome.optionId === "allow";
}

async function prompt(params: { sessionId: string; prompt: Array<{ type: string; text?: string }> }): Promise<unknown> {
  const a = active.get(params.sessionId);
  if (!a) throw new RpcError(-32602, "Invalid params: unknown session");
  const all = load();
  const s = all[a.id]!;
  s.turns++;
  save(all);
  const text = params.prompt.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n");
  const reply = (t: string) => update(a.id, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } });
  const usage = (used: number) => update(a.id, { sessionUpdate: "usage_update", used, size: 1048576 });

  if (text.includes("[[fail]]")) throw new RpcError(-32603, "Internal error: fake agy failed");
  if (ineligible() || text.includes("[[verify]]")) throw new RpcError(-32603, `generating and executing: transport error (PermissionDenied, HTTP 403): ${VERIFY}`);
  if (text.includes("[[verify-line]]")) {
    reply(`\n⚠ Your current account is not eligible for Antigravity. Verify your account to continue. ${VERIFY.split(" ").pop()}\n`);
    return { stopReason: "end_turn" };
  }
  if (text.includes("[[quota-error]]")) throw new RpcError(-32603, QUOTA);
  update(a.id, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "想一想" } });

  if (text.includes("[[env]]")) {
    const leaked = Object.keys(process.env).filter((k) => /^(GEMINI_|GOOGLE_)/i.test(k));
    reply(`mode=${s.mode} skip=${skip} model=${s.model} thought=${s.thought} update=${process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? "-"} leaked=${leaked.join(",") || "none"}`);
  } else if (text.includes("[[who]]")) {
    reply(`who=${geminiDirAt > 0 ? basename(dirname(process.argv[geminiDirAt + 1]!)) : "default"}`);
  } else if (text.includes("[[mcp-list]]")) {
    reply(`mcp=${a.mcp.map((m) => `${m.name}:${m.type ?? "stdio"}`).join(",") || "none"}`);
  } else if (/\[\[ask: (.+?)\]\]/.test(text)) {
    const cmd = /\[\[ask: (.+?)\]\]/.exec(text)![1]!;
    // As agy 1.5.23 asks for a command (2026-12-09, R5-3).
    const call = { toolCallId: randomUUID(), name: "run_command", args: { CommandLine: cmd, WaitMsBeforeAsync: 5000, toolSummary: "fake" }, title: cmd, kind: "execute", status: "pending", rawInput: { CommandLine: cmd, WaitMsBeforeAsync: 5000, toolSummary: "fake" } };
    update(a.id, { sessionUpdate: "tool_call", ...call });
    const ok = skip || (await permitted(a.id, call));
    update(a.id, { sessionUpdate: "tool_call_update", toolCallId: call.toolCallId, status: ok ? "completed" : "failed", content: [{ type: "content", content: { type: "text", text: ok ? `ran ${cmd}` : "rejected" } }] });
    reply(ok ? `MOCK-AGY: ran ${cmd}` : "MOCK-AGY: not allowed");
    if (text.includes("[[then-quota]]")) {
      reply(QUOTA_LINE);
      return { stopReason: "end_turn" };
    }
  } else if (/\[\[(sub-)?read: (.+?)\]\]/.test(text)) {
    // As agy 1.5.23 asks to read a file outside the project (2026-12-09, R5-3); a path with {brain} reads this
    // conversation's own folder under $FAKE_AGY_HOME's antigravity-cli/brain. sub-read: a sub-agent asks it, with the
    // parent's conversation id as its own (toolCallId `<id>:call_…`).
    const [, sub, said] = /\[\[(sub-)?read: (.+?)\]\]/.exec(text)!;
    const path = said!.replace("{brain}", join(process.env.FAKE_AGY_BRAIN ?? "", a.id).replace(/\\/g, "/"));
    const call = { toolCallId: sub ? `${a.id}:call_1` : randomUUID(), name: "read_file", args: { Path: path }, title: `File ${path}`, kind: "read", status: "pending", locations: [{ path }], rawInput: { Path: path } };
    update(a.id, { sessionUpdate: "tool_call", ...call });
    const ok = skip || (await permitted(a.id, call));
    update(a.id, { sessionUpdate: "tool_call_update", toolCallId: call.toolCallId, status: ok ? "completed" : "failed" });
    reply(ok ? `MOCK-AGY: read ${path}` : "MOCK-AGY: read refused");
  } else if (/\[\[run-workflow: (.+?)\]\]/.test(text)) {
    // run_workflow of a script file, as agy 1.5.27 describes the tool (R5-3, 2026-12-09); the args differ every time.
    const path = /\[\[run-workflow: (.+?)\]\]/.exec(text)![1]!;
    const input = { Description: "fake workflow", ScriptPath: path, Args: { chapter: randomUUID().slice(0, 4) } };
    const call = { toolCallId: randomUUID(), name: "run_workflow", args: input, title: "Run run_workflow", kind: "other", status: "pending", rawInput: input };
    update(a.id, { sessionUpdate: "tool_call", ...call });
    const ok = skip || (await permitted(a.id, call));
    update(a.id, { sessionUpdate: "tool_call_update", toolCallId: call.toolCallId, status: ok ? "completed" : "failed" });
    reply(ok ? "MOCK-AGY: workflow started" : "MOCK-AGY: workflow not allowed");
  } else if (/\[\[sub-asks(@\w+)?: (.+?)\]\]/.test(text)) {
    // Two sub-agents ask for CMD at the same time, on the parent session, as agy 1.5.23 did (toolCallId `<agent id>:call_…`,
    // no tool_call before it on the parent); the reply says what each got. @inherit / @branch: started by invoke_subagent,
    // written into the parent's transcript under $FAKE_AGY_BRAIN as agy 1.5.27 does (2026-12-09, R5-9): the call, then
    // per agent "Created the following subagent: {conversationId, logAbsoluteUri, workspaceUris}" — the session's folder,
    // or a clone beside it. Without: as a workflow's agent, of which nothing is written there.
    const [, how, cmd] = /\[\[sub-asks(@\w+)?: (.+?)\]\]/.exec(text)!;
    const agents = [randomUUID(), randomUUID()];
    if (how) {
      const file = join(process.env.FAKE_AGY_BRAIN ?? join(home, "brain"), a.id, ".system_generated", "logs", "transcript.jsonl");
      mkdirSync(dirname(file), { recursive: true });
      const where = how === "@inherit" ? s.cwd : join(s.cwd, "..", "branch-clone");
      const calls = agents.map((_, i) => ({ name: "invoke_subagent", args: { Prompt: JSON.stringify(`run ${cmd}`), Role: JSON.stringify(`Agent ${i}`), TypeName: '"self"', ...(how === "@inherit" ? {} : { Workspace: '"branch"' }) } }));
      appendFileSync(file, `${JSON.stringify({ step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", tool_calls: calls })}\n`);
      for (const [i, agent] of agents.entries()) {
        const made = { conversationId: agent, logAbsoluteUri: `file:///${join(dirname(file), agent).replace(/\\/g, "/")}`, workspaceUris: [`file:///${where.replace(/\\/g, "/")}`] };
        const content = `Created At: x\nCompleted At: x\nCreated the following subagent:\n${JSON.stringify(made, null, 2)}\nThe subagent will send you a message when it has completed its task or requires guidance.`;
        appendFileSync(file, `${JSON.stringify({ step_index: 2 + i, source: "MODEL", type: "GENERIC", status: "DONE", content })}\n`);
      }
    }
    const got = await Promise.all(
      agents.map((agent, i) => permitted(a.id, { toolCallId: `${agent}:call_${i + 1}`, name: "run_command", args: { CommandLine: `${cmd} ${i + 1}` }, title: cmd, kind: "execute", status: "pending", rawInput: { CommandLine: `${cmd} ${i + 1}` } })),
    );
    reply(`MOCK-AGY: sub-agents ${got.map((ok) => (ok ? "ran" : "refused")).join(" ")}`);
  } else if (/\[\[edit: (.+?)\]\]/.test(text)) {
    const path = /\[\[edit: (.+?)\]\]/.exec(text)![1]!;
    if (s.mode === "plan") {
      reply("MOCK-AGY: plan mode, no edits");
    } else {
      const call = { toolCallId: randomUUID(), title: `Edit ${path}`, kind: "edit", status: "pending", content: [{ type: "diff", path, oldText: "a\n", newText: "b\n" }] };
      update(a.id, { sessionUpdate: "tool_call", ...call });
      const ok = skip || s.mode === "accept-edits" || (await permitted(a.id, call));
      update(a.id, { sessionUpdate: "tool_call_update", toolCallId: call.toolCallId, status: ok ? "completed" : "failed" });
      reply(ok ? `MOCK-AGY: edited ${path}` : "MOCK-AGY: edit rejected");
    }
  } else if (/\[\[mcp: (\w+)\]\]/.test(text)) {
    const tool = /\[\[mcp: (\w+)\]\]/.exec(text)![1]!;
    const call = { toolCallId: randomUUID(), name: `mcp_amo_${tool}`, title: `Run mcp_amo_${tool}`, kind: "other", status: "pending", rawInput: {} };
    update(a.id, { sessionUpdate: "tool_call", ...call });
    const ok = skip || (await permitted(a.id, call));
    update(a.id, { sessionUpdate: "tool_call_update", toolCallId: call.toolCallId, status: ok ? "completed" : "failed" });
    reply(`MOCK-AGY: ${tool} ${ok ? "allowed" : "rejected"}`);
  } else if (text.includes("[[quota]]")) {
    reply(`error: ${QUOTA}`);
    return { stopReason: "refusal" };
  } else if (text.includes("[[tool-quota]]")) {
    const call = { toolCallId: randomUUID(), title: "generate_image", kind: "other", status: "in_progress", rawInput: { prompt: "a cat" } };
    update(a.id, { sessionUpdate: "tool_call", ...call });
    update(a.id, { sessionUpdate: "tool_call_update", toolCallId: call.toolCallId, status: "failed", content: [{ type: "content", content: { type: "text", text: `error generating image: ${QUOTA}` } }] });
    reply("MOCK-AGY: generate_image failed: RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model.");
  } else if (text.includes("[[quota-line]]")) {
    reply("MOCK-AGY: 开始");
    reply(QUOTA_LINE);
    return { stopReason: "end_turn" };
  } else if (text.includes("[[workflow")) {
    // agy 1.5.20's tool_call / tool_call_update for run_workflow (probe 2026-12-01): its own name and args beside ACP's fields.
    const args = { Description: "probe", Script: 'phase("Echo")\nr = await parallel(["alpha", "beta"], lambda w: agent(f"Echo {w}", schema={"type": "string"}))\nprint(r)' };
    const call = { toolCallId: `call_${Date.now()}`, name: "run_workflow", args, kind: "other", title: "Run run_workflow", rawInput: args };
    update(a.id, { sessionUpdate: "tool_call", ...call, status: "in_progress" });
    if (!text.includes("[[workflow-cut]]")) update(a.id, { sessionUpdate: "tool_call_update", ...call, status: "completed" });
    reply("Started the `probe` workflow in the background; waiting for it to finish.");
    if (text.includes("[[workflow-agents]]")) {
      await workflowAgents(a.id);
      reply("`['Alpha', 'Beta']`");
    }
    if (text.includes("[[workflow-later]]")) void workflowAgents(a.id);
    if (text.includes("[[workflow-wait]]")) {
      await new Promise<void>((resolve) => {
        a.cancel = resolve;
      });
      a.cancel = null;
      return { stopReason: "cancelled" };
    }
  } else if (text.includes("[[refuse]]")) {
    reply("MOCK-AGY: no");
    return { stopReason: "refusal" };
  } else if (text.includes("[[chunks]]")) {
    const parts = ["MOCK-AGY: ", "分", "几段", "推送"];
    for (const [i, part] of parts.entries()) {
      if (i) await sleep(150);
      reply(part);
    }
  } else if (text.includes("[[slow]]")) {
    const call = { toolCallId: randomUUID(), title: "sleep", kind: "execute", status: "in_progress", rawInput: { command: "sleep 600" } };
    update(a.id, { sessionUpdate: "tool_call", ...call });
    await new Promise<void>((resolve) => {
      a.cancel = resolve;
    });
    a.cancel = null;
    update(a.id, { sessionUpdate: "tool_call_update", toolCallId: call.toolCallId, status: "failed" });
    return { stopReason: "cancelled" };
  } else {
    reply(`MOCK-AGY: ${text}`);
  }
  const ctx = /\[\[context: (\d+)\]\]/.exec(text);
  usage(ctx ? Number(ctx[1]) : 1000 * s.turns);
  if (text.includes("[[calls]]")) recordCalls(a.id, CALLS);
  return { stopReason: "end_turn", ...(text.includes("[[usage]]") ? { usage: USAGE } : text.includes("[[usage-agy]]") ? { usage: USAGE_AGY } : {}) };
}

/** [[calls]]: two model calls — 300 tokens in 2 s + 1 s, 900 in 1.5 s + 5.5 s: 1200 tokens over 10 s, 120 tok/s. */
const CALLS = [
  { output: 300, waitMs: 2_000, streamMs: 1_000 },
  { output: 900, waitMs: 1_500, streamMs: 5_500 },
];

/** A protobuf varint. */
function pbVarint(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}
const pbNumber = (field: number, n: number) => [...pbVarint(field * 8), ...pbVarint(n)];
const pbMessage = (field: number, body: number[]) => [...pbVarint(field * 8 + 2), ...pbVarint(body.length), ...body];
const pbDuration = (field: number, ms: number) => pbMessage(field, [...pbNumber(1, Math.floor(ms / 1000)), ...pbNumber(2, (ms % 1000) * 1_000_000)]);

/**
 * The turn's model calls in the conversation's own record, as agy writes them (2026-12-03, Host runtime/agy/speed.ts):
 * $FAKE_AGY_HOME/antigravity-cli/conversations/<session>.db, gen_metadata, one row per call, `data` a protobuf whose
 * field 1 holds the tokens (4: {3 output, 9 thinking, 10 text}), the wait for the first chunk (11) and the time from the
 * first chunk to the last (12), each a Duration {1 seconds, 2 nanos}.
 */
function recordCalls(sessionId: string, calls: ReadonlyArray<{ output: number; waitMs: number; streamMs: number }>): void {
  const dir = join(home, "antigravity-cli", "conversations");
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, `${sessionId}.db`));
  db.exec("CREATE TABLE IF NOT EXISTS gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx))");
  let idx = ((db.prepare("SELECT max(idx) AS last FROM gen_metadata").get() as { last: number | null }).last ?? -1) + 1;
  for (const c of calls) {
    const tokens = pbMessage(4, [...pbNumber(1, 1532), ...pbNumber(3, c.output), ...pbNumber(9, Math.floor(c.output / 3)), ...pbNumber(10, c.output - Math.floor(c.output / 3))]);
    const call = pbMessage(1, [...tokens, ...pbDuration(11, c.waitMs), ...pbDuration(12, c.streamMs)]);
    db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(idx++, Buffer.from(call));
  }
  db.close();
}

async function handle(method: string, params: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true } },
        authMethods: [
          { id: "oauth-personal", name: "Sign in with Google" },
          { id: "gemini-api-key", name: "Gemini API Key" },
        ],
        agentInfo: { name: "fake-agy", version: "1.5.16" },
        _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
      };
    case "authenticate":
      mkdirSync(account, { recursive: true });
      appendFileSync(join(account, "fake-agy-authenticate-runs"), "run\n");
      writeFileSync(signedInFile, String(params.methodId ?? ""));
      logEmail();
      return {};
    case "logout":
      rmSync(signedInFile, { force: true });
      appendFileSync(join(account, "fake-agy-logout-runs"), "run\n");
      return {};
    case "session/new": {
      if (!signedIn()) throw new RpcError(-32000, "Authentication required");
      logEmail();
      const id = randomUUID();
      const all = load();
      all[id] = { cwd: String(params.cwd), model: "gemini-3.8-flash", thought: "high", mode: "default", turns: 0 };
      save(all);
      active.set(id, { id, mcp: keepTools(params.mcpServers), cancel: null });
      return { sessionId: id, ...setup(all[id]!), ...tierMeta() };
    }
    case "session/resume": {
      if (!signedIn()) throw new RpcError(-32000, "Authentication required");
      const id = String(params.sessionId);
      const all = load();
      if (!all[id]) throw new RpcError(-32602, `Invalid params: session not found: ${id}`);
      active.set(id, { id, mcp: keepTools(params.mcpServers), cancel: null });
      return { ...setup(all[id]!), ...tierMeta() };
    }
    case "session/close":
      active.delete(String(params.sessionId));
      return {};
    case "session/set_config_option": {
      const all = load();
      const s = all[String(params.sessionId)];
      if (!s) throw new RpcError(-32602, "Invalid params: unknown session");
      const value = String(params.value);
      if (params.configId === "model") {
        if (!MODELS.some((m) => m.value === value)) throw new RpcError(-32602, `Invalid params: model ${value} is not offered`);
        s.model = value;
      } else if (params.configId === "thought_level") {
        if (!hasLevels(s.model) || !LEVELS.includes(value)) throw new RpcError(-32602, `Invalid params: thought_level ${value}`);
        s.thought = value;
      } else if (params.configId === "mode") {
        if (!MODES.some((m) => m.value === value)) throw new RpcError(-32602, `Invalid params: mode ${value}`);
        s.mode = value;
      } else throw new RpcError(-32602, `Invalid params: unknown option ${String(params.configId)}`);
      save(all);
      return { configOptions: configOptions(s) };
    }
    case "session/prompt":
      return prompt(params as never);
    default:
      throw new RpcError(-32601, `Method not found: ${method}`);
  }
}

let buffer = "";
/**
 * What a real agy 1.5.16 printed for `-p /usage` (11-26; 1970: a window not started yet). The reset times are ahead of
 * now as a real reading's are (2026-12-03: 左下角 shows a window whose reset went by as reset, not its old numbers).
 */
function usageLines(): string {
  const ahead = (ms: number) => new Date(Date.now() + ms).toISOString().replace(/\.\d+Z$/, "Z");
  return [
    `Gemini Models\tWeekly Limit Remaining\t98%\t${ahead(6 * 86_400_000 + 3_600_000)}`,
    `Gemini Models\tFive Hour Limit Remaining\t91%\t${ahead(3 * 3_600_000)}`,
    "Claude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z",
    "Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z",
  ].join("\n");
}

/** What agy does to open the sign-in page (`rundll32 url.dll,FileProtocolHandler`, found on PATH): here only Studio's do-nothing .bat runs. */
function openBrowser(url: string): void {
  const dirs = (process.env.PATH ?? process.env.Path ?? "").split(";").filter(Boolean);
  for (const d of dirs) {
    const hit = [".com", ".exe", ".bat", ".cmd"].map((e) => join(d, `rundll32${e}`)).find((p) => existsSync(p));
    if (!hit) continue;
    if (hit.toLowerCase().endsWith(".bat")) spawnSync("cmd.exe", ["/d", "/c", hit, "url.dll,FileProtocolHandler", url], { windowsHide: true });
    else {
      mkdirSync(account, { recursive: true });
      appendFileSync(join(account, "fake-agy-browser-opened"), `${url}\n`);
    }
    return;
  }
}

/**
 * `agy usage --json` (agy 1.5.22 on; its shape as this machine's 1.5.23 printed it, 2026-12-03): the same windows as
 * `lines`, in groups of buckets with agy's own ids and window words, the fraction left and the reset time.
 */
function usageJson(lines: string): string {
  const groups = new Map<string, Array<Record<string, unknown>>>();
  for (const line of lines.split(/\r?\n/)) {
    const [group, name, left, reset] = line.split("\t");
    if (!group || !name || !left || !reset) continue;
    const prefix = /gemini/i.test(group) ? "gemini" : "3p";
    const window = /five hour/i.test(name) ? "5h" : /week/i.test(name) ? "weekly" : name;
    const bucket = { id: `${prefix}-${window}`, name, window, remaining_fraction: Number.parseFloat(left) / 100, reset_time: reset.trim() };
    groups.set(group, [...(groups.get(group) ?? []), bucket]);
  }
  return JSON.stringify({ conversation_id: "", status: "SUCCESS", response: `${lines}\n`, command: { name: "usage", data: { groups: [...groups].map(([name, buckets]) => ({ name, buckets })) } } });
}

const printAt = process.argv.indexOf("-p");
// `agy usage [--json]`: the same as `-p /usage` (sign-in, failure, the windows), the answer as JSON with --json.
const usageCmd = process.argv[2] === "usage";
const usageAsJson = usageCmd && process.argv.includes("--json");
if (printAt >= 0 || usageCmd) {
  const prompt = usageCmd ? "/usage" : (process.argv[printAt + 1] ?? "");
  if (prompt === "/usage") {
    mkdirSync(home, { recursive: true });
    appendFileSync(join(home, "fake-agy-usage-runs"), usageCmd ? "run usage\n" : "run -p\n");
  }
  if (prompt !== "/usage") {
    writeSync(1, `MOCK-AGY: ${prompt}\n`);
    process.exit(0);
  } else if (ineligible() || !signedIn()) {
    // agy 1.5.20 (12-01): the words, then the browser, then a 60 s wait for the sign-in.
    if (ineligible()) writeSync(2, "Your current account is not eligible for Antigravity. Verify your account to continue.\n\nAlternatively, try signing in with another personal Google account.\n");
    writeSync(2, "Authentication required. Please visit the URL to log in:\n  https://accounts.google.com/o/oauth2/auth?client_id=fake\n\nWaiting for authentication (timeout 60s)...\n");
    openBrowser("https://accounts.google.com/o/oauth2/auth?client_id=fake");
    setTimeout(() => process.exit(1), 60_000);
  } else if (process.env.FAKE_AGY_USAGE_FAIL === "1") {
    writeSync(2, "Failed to retrieve user quota summary: fake agy could not read it.\n");
    process.exit(1);
  } else {
    const custom = join(home, "fake-agy-usage.txt");
    const lines = existsSync(custom) ? readFileSync(custom, "utf8").trim() : usageLines();
    writeSync(1, `${usageAsJson ? usageJson(lines) : lines}\n`);
    process.exit(0);
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let nl: number;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };
    if (msg.method === undefined && msg.id !== undefined) {
      waiting.get(msg.id)?.(msg.result);
      waiting.delete(msg.id);
    } else if (msg.method === "session/cancel") {
      active.get(String(msg.params?.sessionId))?.cancel?.();
    } else if (msg.method !== undefined && msg.id !== undefined) {
      const id = msg.id;
      handle(msg.method, msg.params ?? {}).then(
        (result) => send({ jsonrpc: "2.0", id, result }),
        (err: unknown) => send({ jsonrpc: "2.0", id, error: { code: err instanceof RpcError ? err.code : -32603, message: String((err as Error).message ?? err) } }),
      );
    }
  }
});
// Print mode waiting for a sign-in has no stdin of its own to end it.
if (printAt < 0 && !usageCmd) process.stdin.on("end", () => process.exit(0));

/**
 * [[workflow-agents]]: a run_workflow's two agents as agy 1.5.20 keeps them (this machine, 2026-12-01, the real run of
 * 14:40), under $FAKE_AGY_HOME/antigravity-cli: the parent's transcript names the task, each agent's conversation
 * (conversations/<id>.db, gen_metadata naming the parent as root_cascade_id does) and its steps
 * (brain/<id>/.system_generated/logs/transcript.jsonl); once they end, the workflow's log (tasks/task-2.log) lists them.
 * FAKE_AGY_AGENTS_MS: how long they stay running (default 1500).
 */
async function workflowAgents(parent: string): Promise<void> {
  const root = join(home, "antigravity-cli");
  const brain = (id: string) => join(root, "brain", id, ".system_generated");
  const at = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const line = (file: string, step: object) => {
    mkdirSync(join(file, ".."), { recursive: true });
    appendFileSync(file, `${JSON.stringify(step)}\n`);
  };
  line(join(brain(parent), "logs", "transcript.jsonl"), { step_index: 2, source: "MODEL", type: "GENERIC", status: "RUNNING", created_at: at(), content: `Created At: x\nTool is running as a background task with task id: ${parent}/task-2\nTask Description: probe` });
  const log = join(brain(parent), "tasks", "task-2.log");
  mkdirSync(join(log, ".."), { recursive: true });
  writeFileSync(log, "- [phase] Echo\n");
  mkdirSync(join(root, "conversations"), { recursive: true });
  const agents = ["alpha", "beta"].map((w) => ({ w, id: randomUUID() }));
  for (const { w, id } of agents) {
    const db = new DatabaseSync(join(root, "conversations", `${id}.db`));
    db.exec("CREATE TABLE gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx))");
    db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (0, ?)").run(Buffer.concat([Buffer.from([0x0a, 0x24]), Buffer.from(id), Buffer.from([0x92, 0x01, 0x24]), Buffer.from(parent)]));
    db.close();
    const file = join(brain(id), "logs", "transcript.jsonl");
    line(file, { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: at(), content: `<USER_REQUEST>\nRead the file ${w}.txt in the working directory, then call finish with its first word.\n\nWhen you are done, call the finish tool with your result.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: x.\n</ADDITIONAL_METADATA>` });
    line(file, { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at(), model: "gemini-3.5-flash-lite", input_tokens: 15061, cache_read_tokens: 0, output_tokens: 143, thinking: `Let's call read_file on ${w}.txt.`, tool_calls: [{ name: "read_file", args: { Path: JSON.stringify(join(process.cwd(), `${w}.txt`)) } }] });
  }
  await sleep(Number(process.env.FAKE_AGY_AGENTS_MS ?? 1500));
  for (const { w, id } of agents) {
    const word = w === "alpha" ? "Alpha" : "Beta";
    const file = join(brain(id), "logs", "transcript.jsonl");
    line(file, { step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", created_at: at(), content: `Created At: x\nCompleted At: x\nShowing lines 1-1 of 1\n1: ${word} is the first word here.` });
    line(file, { step_index: 3, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at(), model: "gemini-3.5-flash-lite", input_tokens: 3172, cache_read_tokens: 12124, output_tokens: 53, thinking: `The first word is ${word}.`, tool_calls: [{ name: "finish", args: { result: JSON.stringify(word) } }] });
    line(file, { step_index: 4, source: "MODEL", type: "GENERIC", status: "DONE", created_at: at(), content: "Created At: x\nTask is complete. Summarize what you did and do not call any more tools." });
    appendFileSync(log, `- [agent:self] Echo ${w}: done (${id}): "${word}"\n`);
  }
  appendFileSync(log, "Output:\n['Alpha', 'Beta']\n");
  await sleep(300);
}
