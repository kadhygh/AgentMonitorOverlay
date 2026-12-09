import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { agentOf, agyAsk, ownBrainFile, subagentFolder } from "./rule-ask.js";

// 审批规则 (R5-3): agy's requests as a real agy 1.5.23 sent them (out/r5-3-probe, 2026-12-09), and its own brain folder.

const RUN = { name: "run_command", kind: "execute", args: { CommandLine: "git diff", WaitMsBeforeAsync: 5000 }, rawInput: { CommandLine: "git diff", WaitMsBeforeAsync: 5000, toolSummary: "x" } };
const READ = { name: "read_file", kind: "read", args: { Path: "G:/a/b.md" }, rawInput: { Path: "G:/a/b.md" }, locations: [{ path: "G:/a/b.md" }] };

describe("agyAsk", () => {
  it("reads a command and a file read", () => {
    expect(agyAsk(RUN, undefined)).toEqual({ kind: "command", text: "git diff" });
    expect(agyAsk(READ, undefined)).toEqual({ kind: "read", path: "G:/a/b.md" });
    expect(agyAsk({ rawInput: RUN.rawInput }, { name: "run_command", kind: "execute" })).toEqual({ kind: "command", text: "git diff" });
  });

  it.each([
    ["another tool", { ...RUN, name: "run_workflow" }],
    ["another kind", { ...RUN, kind: "other" }],
    ["no kind", { ...RUN, kind: undefined }],
    ["args and input differ", { ...RUN, args: { CommandLine: "git log" } }],
    ["a working folder of its own", { ...RUN, rawInput: { ...RUN.rawInput, Cwd: "C:/" } }],
    ["no text", { ...RUN, rawInput: { CommandLine: 1 } }],
    ["a read with another location", { ...READ, locations: [{ path: "G:/a/c.md" }] }],
    ["a read with args that differ", { ...READ, args: { Path: "G:/x" } }],
  ])("leaves %s to the person", (_, request) => expect(agyAsk(request as never, undefined)).toBeNull());

  // run_workflow as agy 1.5.27 describes it; Script was what a real one sent for a workflow written on the spot (12-09).
  const FLOW = { name: "run_workflow", kind: "other", args: { Description: "d", ScriptPath: "G:/n/scripts/run_batch_workflow.py", Args: { a: 1 } }, rawInput: { Description: "d", ScriptPath: "G:/n/scripts/run_batch_workflow.py", Args: { a: 1 } } };
  it("reads run_workflow of a script file, its Cwd with it; anything else in it is left to the person", () => {
    expect(agyAsk(FLOW, undefined)).toEqual({ kind: "workflow", path: "G:/n/scripts/run_batch_workflow.py" });
    const there = { ...FLOW.rawInput, Cwd: "G:/n", WaitMsBeforeAsync: 0 };
    expect(agyAsk({ ...FLOW, args: there, rawInput: there }, undefined)).toEqual({ kind: "workflow", path: "G:/n/scripts/run_batch_workflow.py", cwd: "G:/n" });
    for (const input of [
      { Description: "d", Script: "await agent('x')" },
      { ...FLOW.rawInput, Script: "await agent('x')" },
      { ...FLOW.rawInput, Interpreter: "x" },
      { ...FLOW.rawInput, ScriptPath: 1 },
      { ...FLOW.rawInput, Cwd: 1 },
      // Args are the script's `args` dict: anything but a JSON object is not that (the re-review of 2026-12-09).
      { ...FLOW.rawInput, Args: "--chapter 1 & calc" },
      { ...FLOW.rawInput, Args: ["a", "b"] },
      { ...FLOW.rawInput, Args: null },
    ])
      expect(agyAsk({ ...FLOW, args: undefined, rawInput: input } as never, undefined)).toBeNull();
    expect(agyAsk({ ...FLOW, args: { ...FLOW.args, ScriptPath: "G:/n/other.py" } }, undefined)).toBeNull();
    expect(agyAsk({ ...FLOW, args: { ...FLOW.args, Args: { a: 2 } } }, undefined)).toBeNull();
    // What an object holds is data: shell characters in it are the script's to read.
    const data = { ...FLOW.rawInput, Args: { note: 'a & b | "c" %PATH%' } };
    expect(agyAsk({ ...FLOW, args: data, rawInput: data }, undefined)).toEqual({ kind: "workflow", path: "G:/n/scripts/run_batch_workflow.py" });
    expect(agyAsk({ ...FLOW, kind: "execute" }, undefined)).toBeNull();
  });

  it("R5-9: reads where invoke_subagent's agent runs from agy's own output in the parent's transcript", () => {
    const A = "27b93cc1-8f64-4344-9888-3c2007c7e97a";
    const made = (id: string, uris: unknown) =>
      JSON.stringify({ step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", content: `Created At: x\nCompleted At: x\nCreated the following subagent:\n${JSON.stringify({ conversationId: id, logAbsoluteUri: "file:///x", workspaceUris: uris }, null, 2)}\nThe subagent will send you a message when it has completed its task or requires guidance.` });
    const call = JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", tool_calls: [{ name: "invoke_subagent", args: { Prompt: `"say ${A}"` } }] });
    const at = process.platform === "win32" ? "C:\\work\\book" : "/work/book";
    const uri = process.platform === "win32" ? "file:///C:/work/book" : "file:///work/book";
    expect(subagentFolder([call, made(A, [uri])].join("\n"), A)).toBe(at);
    // Another agent's, the model's own words naming the id, a list that is not one, a line that is not JSON: not it.
    expect(subagentFolder([call, made("76c3205d-8ee6-4ad8-bed9-901aac46dee0", [uri])].join("\n"), A)).toBeNull();
    expect(subagentFolder(JSON.stringify({ type: "PLANNER_RESPONSE", content: `Created the following subagent:\n{\n  "conversationId": "${A}",\n  "workspaceUris": ["${uri}"]\n}` }), A)).toBeNull();
    expect(subagentFolder([call, made(A, uri)].join("\n"), A)).toBeNull();
    // The same words printed by a command (the output of run_command, not of invoke_subagent), or with no call before.
    const echo = JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", tool_calls: [{ name: "run_command", args: {} }] });
    expect(subagentFolder([echo, made(A, [uri])].join("\n"), A)).toBeNull();
    expect(subagentFolder(made(A, [uri]), A)).toBeNull();
    // Two calls, two outputs: the second agent is the second call's.
    const two = JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", tool_calls: [{ name: "invoke_subagent" }, { name: "invoke_subagent" }] });
    expect(subagentFolder([two, made("76c3205d-8ee6-4ad8-bed9-901aac46dee0", [uri]), made(A, [uri])].join("\n"), A)).toBe(at);
    expect(subagentFolder(`{"type":"GENERIC","content":"Created the following subagent:\\n{ ${A}`, A)).toBeNull();
    expect(subagentFolder(made(A, [uri]), "../x")).toBeNull();
  });

  it("tells a sub-agent's request by its toolCallId", () => {
    expect(agentOf("27b93cc1-8f64-4344-9888-3c2007c7e97a:call_13649611414271717023")).toBe("27b93cc1-8f64-4344-9888-3c2007c7e97a");
    expect(agentOf("call_12329433059172576093")).toBeUndefined();
    expect(agentOf(undefined)).toBeUndefined();
  });

  it("leaves it to the person when the call said before was another one", () => {
    expect(agyAsk({ rawInput: RUN.rawInput }, { name: "read_file", kind: "read" })).toBeNull();
    expect(agyAsk(RUN, { name: "run_command", kind: "edit" })).toBeNull();
  });
});

describe("ownBrainFile", () => {
  const root = mkdtempSync(join(tmpdir(), "amo-agy-brain-"));
  afterAll(() => removeTempDir(root));
  const gemini = join(root, ".gemini");
  const mine = join(gemini, "antigravity-cli", "brain", "conv-1");
  const other = join(gemini, "antigravity-cli", "brain", "conv-2");
  for (const d of [mine, other]) mkdirSync(d, { recursive: true });
  writeFileSync(join(mine, "draft.md"), "x");
  writeFileSync(join(other, "draft.md"), "x");
  writeFileSync(join(gemini, "oauth_creds.json"), "{}");
  symlinkSync(gemini, join(mine, "up"), "junction");

  it("is its own conversation's files only, by where they really are", () => {
    expect(ownBrainFile(join(mine, "draft.md"), gemini, "conv-1")).toBe(true);
    expect(ownBrainFile(`${mine}/../conv-2/draft.md`, gemini, "conv-1")).toBe(false);
    expect(ownBrainFile(join(other, "draft.md"), gemini, "conv-1")).toBe(false);
    expect(ownBrainFile(join(mine, "..", "..", "..", "oauth_creds.json"), gemini, "conv-1")).toBe(false);
    expect(ownBrainFile(join(mine, "up", "oauth_creds.json"), gemini, "conv-1")).toBe(false);
    expect(ownBrainFile(join(mine, "gone.md"), gemini, "conv-1")).toBe(false);
    expect(ownBrainFile(mine, gemini, "conv-1")).toBe(false);
    expect(ownBrainFile(join(mine, "draft.md"), gemini, "../brain/conv-1")).toBe(false);
  });

  it("follows an added account's linked brain folder to the same place", () => {
    const added = join(root, "accounts", "a1", ".gemini", "antigravity-cli");
    mkdirSync(added, { recursive: true });
    symlinkSync(join(gemini, "antigravity-cli", "brain"), join(added, "brain"), "junction");
    expect(ownBrainFile(join(added, "brain", "conv-1", "draft.md"), join(root, "accounts", "a1", ".gemini"), "conv-1")).toBe(true);
    expect(ownBrainFile(join(mine, "draft.md"), join(root, "accounts", "a1", ".gemini"), "conv-1")).toBe(true);
  });
});
