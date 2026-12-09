import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { realKey, within } from "../../features/permissions/project.js";
import { sensitive } from "../../features/permissions/match.js";
import type { AcpUpdate } from "./transcript.js";

// 审批规则 (R5-3): what an agy permission request asks for, read as 审批规则 read it. Shapes seen from a real agy 1.5.23 in
// 可写 (2026-12-09, plans/permissions.md): a command is `run_command`, kind `execute`, its text in rawInput.CommandLine
// (every command a new Windows PowerShell 5.1 in the session's folder); reading a file is `read_file`, kind `read`,
// rawInput.Path. Anything else, or the two said differently, is left to the person.
// run_workflow (kind `other`; agy 1.5.27's own description of it: Description, Script or ScriptPath, Cwd, Args,
// WaitMsBeforeAsync): only a script file (ScriptPath), the lead 2026-12-09 (the person's 19 runs were all saved files).
// Script written on the spot, both given, or anything else in the request: the person is asked.

export type AgyAsk = { kind: "command"; text: string } | { kind: "read"; path: string } | { kind: "workflow"; path: string; cwd?: string };

/** What run_workflow may hold beside the script's path: none of it changes which script runs. */
const WORKFLOW_FIELDS = new Set(["Description", "ScriptPath", "Cwd", "Args", "WaitMsBeforeAsync"]);

type Said = Pick<AcpUpdate, "name" | "kind" | "rawInput"> & { args?: unknown; locations?: Array<{ path?: string }> };

export function agyAsk(request: Said | undefined, earlier: Said | undefined): AgyAsk | null {
  if (!request) return null;
  const name = request.name ?? earlier?.name;
  const kind = request.kind ?? earlier?.kind;
  // The tool_call said before, and this request, have to be the same call.
  if (earlier && ((earlier.name && earlier.name !== name) || (earlier.kind && earlier.kind !== kind))) return null;
  const input = (request.rawInput ?? earlier?.rawInput) as Record<string, unknown> | undefined;
  const args = request.args as Record<string, unknown> | undefined;
  if (!input || typeof input !== "object") return null;
  if (name === "run_command" && kind === "execute") {
    const text = input.CommandLine;
    if (typeof text !== "string" || (args?.CommandLine !== undefined && args.CommandLine !== text) || input.Cwd !== undefined) return null;
    return { kind: "command", text };
  }
  if (name === "read_file" && kind === "read") {
    const path = input.Path;
    if (typeof path !== "string" || (args?.Path !== undefined && args.Path !== path)) return null;
    if ((request.locations ?? []).some((l) => l.path !== path)) return null;
    return { kind: "read", path };
  }
  if (name === "run_workflow" && kind === "other") {
    const path = input.ScriptPath;
    const cwd = input.Cwd;
    if (typeof path !== "string" || (cwd !== undefined && typeof cwd !== "string")) return null;
    if (Object.keys(input).some((k) => !WORKFLOW_FIELDS.has(k)) || (args && Object.keys(args).some((k) => !WORKFLOW_FIELDS.has(k)))) return null;
    if ((args?.ScriptPath !== undefined && args.ScriptPath !== path) || (args?.Cwd !== undefined && args.Cwd !== cwd)) return null;
    // Args reach the script as its `args` dict (agy's own run-workflow skill, 2026-12-09), not on a command line: a JSON
    // object is data whatever it holds. Anything else in Args (a string, a list) is not that: asked.
    const data = (v: unknown) => v === undefined || (typeof v === "object" && v !== null && !Array.isArray(v));
    if (!data(input.Args) || !data(args?.Args) || (args?.Args !== undefined && input.Args !== undefined && JSON.stringify(args.Args) !== JSON.stringify(input.Args))) return null;
    return { kind: "workflow", path, ...(cwd ? { cwd } : {}) };
  }
  return null;
}

/**
 * A sub-agent's request comes to its parent session with toolCallId `<agent id>:call_…` (seen 2026-12-09). It may run in
 * a folder of its own (agy 1.5.27's invoke_subagent takes Workspace "branch" or "share", and a workflow's agent()
 * workspace= the same) and its requests say no Cwd: where it runs is read from agy's own record (subagentFolder), else
 * it is not known (R5-9).
 */
export function agentOf(toolCallId: string | undefined): string | undefined {
  const m = /^(.+):call_[^:]*$/.exec(toolCallId ?? "");
  return m?.[1];
}

/**
 * Where a sub-agent runs, from agy's own record of it: brain/<parent>/.system_generated/subagents/<agent id>.json,
 * {conversationId, subagentDescriptor, state, spawnStepIndex, workspaceUris} (agy 1.5.27, this machine, 2026-12-09; the
 * lead's re-review #1451 asked for the call's id instead of the order of the parent's transcript: the transcript has no
 * ids, and this record is the agent's own). The first of its workspaceUris as a path; null when the record is not that
 * agent's or says it otherwise.
 */
export function subagentFolder(record: string, agent: string): string | null {
  if (!/^[\w-]+$/.test(agent)) return null;
  try {
    const made = JSON.parse(record) as { conversationId?: unknown; workspaceUris?: unknown };
    const uri = Array.isArray(made.workspaceUris) ? made.workspaceUris[0] : undefined;
    if (made.conversationId !== agent || typeof uri !== "string" || !uri.startsWith("file:")) return null;
    return fileURLToPath(uri);
  } catch {
    return null;
  }
}

/**
 * What was found of where each sub-agent runs (agy-runtime subagentHome): an answer is kept for the agent's later
 * requests; none (no record, as for a workflow's agent) for `missMs`, so that its requests do not each read and wait
 * again (the re-review #1451).
 */
export class AgentPlaces {
  private readonly known = new Map<string, { home: boolean; until: number }>();
  constructor(
    private readonly missMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  async get(key: string, look: () => Promise<boolean | null>): Promise<boolean> {
    const kept = this.known.get(key);
    if (kept && kept.until > this.now()) return kept.home;
    const home = await look();
    this.known.set(key, home === null ? { home: false, until: this.now() + this.missMs } : { home, until: Infinity });
    return home ?? false;
  }
}

/**
 * Gemini reading what it wrote for this conversation (its notes, drafts and pictures in brain/<conversation id>): let
 * through without a rule (the lead's brief, 2026-12-09). By the file's real place, so `..` and links do not lead out of
 * it, and the login files beside it in .gemini are not in it.
 */
export function ownBrainFile(path: string, geminiDir: string, conversationId: string): boolean {
  if (!/^[\w-]+$/.test(conversationId)) return false;
  const brain = realKey(join(geminiDir, "antigravity-cli", "brain", conversationId));
  const real = realKey(path);
  return !!brain && !!real && real !== brain && within(real, brain) && !sensitive(real.slice(brain.length));
}
