import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Id, ToolKind, TurnUsage } from "@amo-studio/protocol";
import type { RuntimeCore } from "../runtime.js";
import { formatInput, head, shortPath, tail } from "../items.js";

// The agents of agy's background workflows as Studio's subagents (Gemini 子 agent, 2026-12-01, the user #781: 「应该和现有
// 的子 agent 工作流一样」). agy says nothing of them over ACP (plans/agy.md「本机 agy 1.5.20 查到的」): `run_workflow`
// starts a script whose agents each run as a hidden conversation of agy's own. agy keeps them in files Studio can read
// (agy 1.5.20, this machine, the real workflow of 12-01 14:40), none of them documented:
//   - <.gemini>/antigravity-cli/brain/<parent>/.system_generated/tasks/task-N.log: the workflow's log, one line per agent
//     that ended: `- [agent:self] Echo beta: done (75f67192-…): "Beta"` (role, how it ended, its conversation);
//   - <.gemini>/antigravity-cli/brain/<agent>/.system_generated/logs/transcript.jsonl: the agent's steps — its prompt
//     (USER_INPUT), each model call (PLANNER_RESPONSE: model, input_tokens, cache_read_tokens, output_tokens, thinking,
//     content, tool_calls) and each tool's output (GENERIC);
//   - <.gemini>/antigravity-cli/conversations/<agent>.db (SQLite): its gen_metadata rows name the conversation that
//     started the workflow (root_cascade_id), from its first model call — how an agent still running is found before the
//     log lists it. Only whether a row holds the parent's id is asked (no protobuf is read).
// Each agent becomes a child session (kind "sub", as Claude's) with its steps as rows and its tokens as a usage turn; a
// subagent row in the parent carries its total (the turn's 「子 agent +N」, Focus's ▸ N). A file that is not there or
// not as expected is skipped quietly: the 后台工作流 row stays what it was (the user: 读不到就安静退回).

/** One agent line of a workflow's task log. */
export interface LoggedAgent {
  id: string;
  role: string;
  state: AgentState;
  result: string | null;
}
export type AgentState = "running" | "completed" | "error" | "interrupted";

const AGENT_LINE = /^- \[agent:[^\]]*\] (.+): ([\w-]+) \(([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)(?::\s*(.*))?\s*$/;

/** The agents a workflow's log lists (task-N.log); one per id, the last line wins. */
export function loggedAgents(text: string): LoggedAgent[] {
  const out = new Map<string, LoggedAgent>();
  for (const line of text.split(/\r?\n/)) {
    const m = AGENT_LINE.exec(line);
    if (!m) continue;
    out.set(m[3]!, { id: m[3]!, role: m[1]!.trim(), state: agentState(m[2]!), result: m[4] ? unquote(m[4]) : null });
  }
  return [...out.values()];
}

/** agy's word for how an agent ended ("done" seen; the others guessed from the usual words). */
function agentState(word: string): AgentState {
  const w = word.toLowerCase();
  if (/^(done|completed?|finished|succeeded|success|ok)$/.test(w)) return "completed";
  if (/fail|error/.test(w)) return "error";
  if (/cancel|kill|stop|abort/.test(w)) return "interrupted";
  return "running";
}

function unquote(s: string): string {
  const t = s.trim();
  if (t.startsWith('"') && t.endsWith('"')) {
    try {
      return String(JSON.parse(t));
    } catch {
      return t.slice(1, -1);
    }
  }
  return t;
}

/** One line of an agent's transcript.jsonl (the fields Studio uses). */
export interface AgentStep {
  step_index: number;
  type: string;
  status?: string;
  created_at?: string;
  model?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  thinking?: string;
  content?: string;
  tool_calls?: Array<{ name?: string; args?: Record<string, unknown> }>;
}

export function agentSteps(text: string): AgentStep[] {
  const out: AgentStep[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const s = JSON.parse(line) as AgentStep;
      if (typeof s.step_index === "number" && typeof s.type === "string") out.push(s);
    } catch {
      // A line still being written: the next read has it whole.
      break;
    }
  }
  return out;
}

/** An agent's tokens over its model calls: input with the cache reads (agy's input_tokens leaves them out), as Studio counts. */
export function agentUsage(steps: readonly AgentStep[]): TurnUsage | null {
  let input = 0;
  let cached = 0;
  let output = 0;
  let last = 0;
  let any = false;
  for (const s of steps) {
    if (s.type !== "PLANNER_RESPONSE") continue;
    const i = num(s.input_tokens);
    const c = num(s.cache_read_tokens);
    const o = num(s.output_tokens);
    if (!i && !c && !o) continue;
    any = true;
    input += i + c;
    cached += c;
    output += o;
    last = i + c + o;
  }
  return any ? { input, cachedInput: cached, output, reasoning: 0, context: last } : null;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** The agent's prompt without agy's wrapping (<USER_REQUEST>…</USER_REQUEST>, <ADDITIONAL_METADATA>…). */
export function promptText(content: string): string {
  const m = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(content);
  return (m ? m[1]! : content.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, "")).trim();
}

/** A tool's output without agy's "Created At / Completed At" lines. */
function toolText(content: string): string {
  return content
    .split(/\r?\n/)
    .filter((l) => !/^(Created|Completed) At: /.test(l))
    .join("\n")
    .trim();
}

/** agy's arguments come as JSON text each ("\"C:\\\\x\""): read back where they parse. */
function argsOf(args: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    if (typeof v !== "string") {
      out[k] = v;
      continue;
    }
    try {
      out[k] = JSON.parse(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** A tool call of an agent as a row: agy's own tool names (read_file, run_command, …), read loosely. */
export function agentTool(name: string, args: Record<string, unknown>, cwd?: string): { name: string; kind: ToolKind; summary: string; input?: string } {
  const path = str(args.Path) || str(args.AbsolutePath) || str(args.TargetFile) || str(args.path) || str(args.file_path) || str(args.DirectoryPath) || str(args.SearchPath);
  const shown = path ? shortPath(path, cwd) : "";
  const input = formatInput(args);
  const withInput = input ? { input } : {};
  const n = name.toLowerCase();
  if (/command|shell|terminal/.test(n)) {
    const command = str(args.CommandLine) || str(args.command) || str(args.Command);
    return { name: "shell", kind: "command", summary: command || name, ...(command ? { input: head(command) } : withInput) };
  }
  if (/grep|search|find/.test(n)) return { name, kind: "search", summary: [str(args.Query) || str(args.Pattern) || str(args.query), shown].filter(Boolean).join(" · ") || name, ...withInput };
  if (/list_dir|list/.test(n)) return { name, kind: "list", summary: shown || name, ...withInput };
  if (/read|view/.test(n)) return { name, kind: "read", summary: shown || name, ...withInput };
  if (/write|replace|edit|create_file|delete/.test(n)) return { name, kind: "edit", summary: shown || name, ...withInput };
  if (/url|web|browse/.test(n)) return { name, kind: "web", summary: str(args.Url) || str(args.url) || str(args.Query) || name, ...withInput };
  return { name, kind: "other", summary: shown || name, ...withInput };
}

/** The agents' conversations that name `parentId` in their gen_metadata, among the .db files changed since `since`. */
export function agentDbsOf(conversations: string, parentId: string, since: number, skip: ReadonlySet<string>): string[] {
  if (!existsSync(conversations)) return [];
  const out: string[] = [];
  const needle = Buffer.from(parentId, "utf8");
  for (const name of readdirSync(conversations)) {
    if (!name.endsWith(".db")) continue;
    const id = name.slice(0, -3);
    if (id === parentId || skip.has(id) || !/^[0-9a-f-]{36}$/.test(id)) continue;
    const file = join(conversations, name);
    try {
      if (statSync(file).mtimeMs < since) continue;
    } catch {
      continue;
    }
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(file, { readOnly: true, timeout: 200 });
      const row = db.prepare("SELECT 1 AS hit FROM gen_metadata WHERE instr(data, ?) > 0 LIMIT 1").get(needle);
      if (row) out.push(id);
    } catch {
      // Not agy's layout (another version), or locked: this one is not listed.
    } finally {
      try {
        db?.close();
      } catch {
        // already closed
      }
    }
  }
  return out;
}

interface Known {
  childId: Id;
  /** The parent's subagent row. */
  rowId: Id | null;
  /** The child's usage turn. */
  turnId: Id | null;
  /** Steps of its transcript already shown. */
  shown: number;
  /** Tool rows waiting for their output (in the order called). */
  pending: Id[];
  state: AgentState;
  role: string | null;
}

interface Watch {
  sessionId: Id;
  parentRef: string;
  since: number;
  agents: Map<string, Known>;
  timer: ReturnType<typeof setInterval> | null;
  /** The last poll that found something new (ms): polling stops a while after the turn when nothing moves. */
  moved: number;
  failed: boolean;
}

export interface WorkflowAgentsOptions {
  core: RuntimeCore;
  /** agy's data folder the sessions' records are in (the default account's .gemini; added accounts link theirs to it). */
  geminiDir: () => string;
  /** Whether the session's turn is still going. */
  inTurn: (sessionId: Id) => boolean;
  /** What a new subagent row in the parent carries to sit in the running turn. */
  turnRef: (sessionId: Id) => { turnId?: string };
  /** A subagent row was added to the parent: the reply after it starts a row of its own (not joined to the one above). */
  rowAdded?: (sessionId: Id) => void;
  pollMs?: number;
}

/**
 * After the turn, polling goes on while an agent still runs (a long model call writes nothing for minutes), and gives up
 * after this long with nothing new: the agent shows running until its process ends (ended reads once more then).
 */
const QUIET_MS = 30 * 60_000;
/** After the turn with no agent running: a last read or two, then polling stops. */
const SETTLE_MS = 2_000;

export class AgyWorkflowAgents {
  private readonly watches = new Map<Id, Watch>();

  constructor(private readonly o: WorkflowAgentsOptions) {}

  /** A run_workflow call in the session: its agents are looked for from now on (again if already watching). */
  watch(sessionId: Id, parentRef: string): void {
    const w = this.watches.get(sessionId);
    const now = this.o.core.now().getTime();
    if (w) {
      w.moved = now;
      if (!w.timer) w.timer = this.timer(sessionId);
      return;
    }
    // Agents started a little before Studio saw the call still count (clock and write order).
    this.watches.set(sessionId, { sessionId, parentRef, since: now - 5_000, agents: new Map(), timer: this.timer(sessionId), moved: now, failed: false });
  }

  private timer(sessionId: Id): ReturnType<typeof setInterval> {
    const t = setInterval(() => this.poll(sessionId), this.o.pollMs ?? 2_000);
    t.unref?.();
    return t;
  }

  /** Reads agy's files once for the session's agents; stops polling when the turn is over and nothing moves. */
  poll(sessionId: Id): void {
    const w = this.watches.get(sessionId);
    if (!w) return;
    let moved = false;
    try {
      moved = this.read(w);
      if (w.failed) w.failed = false;
    } catch (err) {
      // 读不到就安静退回 (the user 12-01): logged once, the 后台工作流 row stays.
      if (!w.failed) this.o.core.log(`agy workflow agents of ${sessionId}: ${err instanceof Error ? err.message : String(err)}`);
      w.failed = true;
    }
    const now = this.o.core.now().getTime();
    if (moved) w.moved = now;
    const running = [...w.agents.values()].some((a) => a.state === "running");
    if (!this.o.inTurn(sessionId) && now - w.moved > (running ? QUIET_MS : SETTLE_MS)) this.pause(w);
  }

  /** A background workflow of the session may still be running (its agents are looked for or at work). */
  busy(sessionId: Id): boolean {
    return !!this.watches.get(sessionId)?.timer;
  }

  private pause(w: Watch): void {
    if (w.timer) clearInterval(w.timer);
    w.timer = null;
  }

  /** The session's agy process ended: one last read, and agents still running stopped with it. */
  ended(sessionId: Id): void {
    const w = this.watches.get(sessionId);
    if (!w) return;
    this.poll(sessionId);
    this.pause(w);
    for (const a of w.agents.values()) if (a.state === "running") this.settle(a, "interrupted");
    this.watches.delete(sessionId);
  }

  shutdown(): void {
    for (const w of this.watches.values()) this.pause(w);
    this.watches.clear();
  }

  private read(w: Watch): boolean {
    const root = join(this.o.geminiDir(), "antigravity-cli");
    const brain = join(root, "brain");
    let moved = false;
    // Agents the workflow logs list (ended ones, with their role), then agents still running (their conversations).
    const logged = new Map<string, LoggedAgent>();
    const tasks = join(brain, w.parentRef, ".system_generated", "tasks");
    if (existsSync(tasks)) {
      for (const name of readdirSync(tasks)) {
        if (!/^task-\d+\.log$/.test(name)) continue;
        const file = join(tasks, name);
        if (statSync(file).mtimeMs < w.since) continue;
        for (const a of loggedAgents(readFileSync(file, "utf8"))) logged.set(a.id, a);
      }
    }
    const found = new Set<string>([...logged.keys(), ...agentDbsOf(join(root, "conversations"), w.parentRef, w.since, new Set([...w.agents.keys(), ...logged.keys()]))]);
    for (const id of found) {
      let a = w.agents.get(id);
      if (!a) {
        a = this.adopt(w, id, logged.get(id)?.role ?? null);
        moved = true;
      }
      if (this.readSteps(a, join(brain, id, ".system_generated", "logs", "transcript.jsonl"))) moved = true;
      const log = logged.get(id);
      if (log) {
        if (log.role && a.role !== log.role) {
          a.role = log.role;
          this.o.core.updateSession(a.childId, { title: log.role });
          if (a.rowId) this.o.core.updateItem(a.rowId, (it) => (it.type === "subagent" ? { ...it, summary: log.role } : it));
        }
        if (log.state !== "running" && a.state === "running") {
          this.settle(a, log.state);
          moved = true;
        }
      }
    }
    return moved;
  }

  /** An agent seen for the first time: its child session (found again after a restart by its runtimeRef) and the parent's row. */
  private adopt(w: Watch, agentId: string, role: string | null): Known {
    const core = this.o.core;
    const parent = core.requireSession(w.sessionId);
    const ref = `${w.parentRef}/agent/${agentId}`;
    const existing = core.store.findSessionByRuntimeRef("agy", ref);
    if (existing && existing.parentId === parent.id) {
      const row = core.store.findItems(parent.id, "subagent", { childSessionId: existing.id }, { limit: 1 })[0];
      const turn = core.store.findItems(existing.id, "turn", {}, { newest: true, limit: 1 })[0];
      // Its rows were shown by an earlier Host: only what came after is added (counted from its stored steps).
      const known: Known = { childId: existing.id, rowId: row?.id ?? null, turnId: turn?.id ?? null, shown: storedSteps(core, existing.id), pending: [], state: existing.status === "running" ? "running" : "completed", role: existing.title || role };
      w.agents.set(agentId, known);
      return known;
    }
    const child = core.createSession({
      taskId: parent.taskId,
      topicId: parent.topicId,
      parentId: parent.id,
      kind: "sub",
      profileId: parent.profileId,
      workspaceId: parent.workspaceId,
      title: role ?? "子 agent",
      runtimeRef: ref,
      options: parent.options,
    });
    core.setStatus(child.id, "running");
    const row = core.appendItem(w.sessionId, { type: "subagent", childSessionId: child.id, summary: role ?? "子 agent" }, { method: "agy/workflow-agent", itemId: agentId, ...this.o.turnRef(w.sessionId) });
    this.o.rowAdded?.(w.sessionId);
    const known: Known = { childId: child.id, rowId: row.id, turnId: null, shown: 0, pending: [], state: "running", role };
    w.agents.set(agentId, known);
    return known;
  }

  /** New steps of the agent's transcript as rows of its child session, and its tokens. */
  private readSteps(a: Known, file: string): boolean {
    if (!existsSync(file)) return false;
    const steps = agentSteps(readFileSync(file, "utf8"));
    if (steps.length <= a.shown) return false;
    const core = this.o.core;
    const ws = core.store.getSession(a.childId)?.workspaceId;
    const cwd = ws ? core.store.getWorkspace(ws)?.path : undefined;
    for (const s of steps.slice(a.shown)) {
      const raw = { method: `agy/agent/${s.type}`, itemId: `step-${s.step_index}` };
      if (s.type === "USER_INPUT" && s.content) {
        const text = promptText(s.content);
        core.appendItem(a.childId, { type: "user", text }, raw);
        // An agent found before the log names it: its prompt's first line names it meanwhile.
        if (!a.role) {
          const first = text.split(/\r?\n/)[0]!;
          const title = first.length > 60 ? `${first.slice(0, 59)}…` : first;
          core.updateSession(a.childId, { title });
          if (a.rowId) core.updateItem(a.rowId, (it) => (it.type === "subagent" ? { ...it, summary: title } : it));
        }
      } else if (s.type === "PLANNER_RESPONSE") {
        if (s.thinking) core.appendItem(a.childId, { type: "reasoning", text: s.thinking, streaming: false }, raw);
        if (s.content) core.appendItem(a.childId, { type: "agent", markdown: s.content, streaming: false }, raw);
        for (const call of s.tool_calls ?? []) {
          const args = argsOf(call.args);
          // `finish` hands the agent's result back: its answer, kept as a reply (as Claude's SubagentHandback).
          if (call.name === "finish") {
            const result = args.result === undefined ? "" : typeof args.result === "string" ? args.result : (formatInput(args.result) ?? "");
            if (result) core.appendItem(a.childId, { type: "agent", markdown: result, streaming: false }, { ...raw, method: "agy/agent/finish" });
            a.pending.push("");
            continue;
          }
          const fields = agentTool(call.name ?? "tool", args, cwd);
          const item = core.appendItem(a.childId, { type: "tool", ...fields, status: "running" }, raw);
          a.pending.push(item.id);
        }
      } else if (s.type === "GENERIC") {
        const itemId = a.pending.shift();
        if (itemId) {
          const out = s.content ? toolText(s.content) : "";
          core.updateItem(itemId, (it) => (it.type === "tool" && it.status === "running" ? { ...it, status: s.status === "ERROR" || s.status === "FAILED" ? "failed" : "completed", ...(out ? { detail: tail(out) } : {}) } : it));
        }
      }
    }
    a.shown = steps.length;
    const usage = agentUsage(steps);
    if (usage) {
      if (!a.turnId) {
        const started = steps[0]?.created_at ?? core.now().toISOString();
        a.turnId = core.appendItem(a.childId, { type: "turn", turnId: `agy-agent-${a.childId}`, state: a.state === "running" ? "running" : a.state === "error" ? "failed" : a.state, startedAt: started }, { method: "agy/agent/usage" }).id;
      }
      const model = [...steps].reverse().find((s) => s.model)?.model;
      core.updateItem(a.turnId, (it) => (it.type === "turn" ? { ...it, usage } : it));
      if (a.rowId) core.updateItem(a.rowId, (it) => (it.type === "subagent" ? { ...it, usage } : it));
      if (model) {
        const s = core.store.getSession(a.childId);
        if (s && s.options?.model !== model) core.updateSession(a.childId, { options: { ...(s.options ?? {}), model } });
      }
    }
    return true;
  }

  private settle(a: Known, state: AgentState): void {
    a.state = state;
    const core = this.o.core;
    core.setStatus(a.childId, state === "running" ? "running" : state);
    for (const id of a.pending) if (id) core.updateItem(id, (it) => (it.type === "tool" && it.status === "running" ? { ...it, status: state === "completed" ? "completed" : "failed" } : it));
    a.pending = [];
    if (a.turnId) {
      const turnState = state === "error" ? "failed" : state === "running" ? "running" : state;
      core.updateItem(a.turnId, (it) => (it.type === "turn" && it.state === "running" ? { ...it, state: turnState, endedAt: core.now().toISOString() } : it));
    }
  }
}

/** How many of an agent's steps an earlier Host showed (each row keeps its step in raw.itemId). */
function storedSteps(core: RuntimeCore, childId: Id): number {
  let max = -1;
  for (const type of ["user", "reasoning", "agent", "tool"] as const) {
    for (const it of core.store.findItems(childId, type)) {
      const m = /^step-(\d+)$/.exec(it.raw?.itemId ?? "");
      if (m) max = Math.max(max, Number(m[1]));
    }
  }
  return max + 1;
}
