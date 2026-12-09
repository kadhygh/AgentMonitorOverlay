import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { AgentPlaces, agentOf, agyAsk, ownBrainFile, subagentFolder } from "./rule-ask.js";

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

  it("R5-9: reads where a sub-agent runs from agy's own record of it (subagents/<id>.json)", () => {
    const A = "27b93cc1-8f64-4344-9888-3c2007c7e97a";
    const at = process.platform === "win32" ? "C:\\work\\book" : "/work/book";
    const uri = process.platform === "win32" ? "file:///C:/work/book" : "file:///work/book";
    // As agy 1.5.27 wrote one (2026-12-09).
    const record = (more: Record<string, unknown> = {}) => JSON.stringify({ conversationId: A, subagentDescriptor: { typeName: "self", role: "x" }, state: "SUBAGENT_STATE_ALIVE", spawnStepIndex: 2, workspaceUris: [uri], ...more });
    expect(subagentFolder(record(), A)).toBe(at);
    // Another agent's record, no folder, a list that is not one, not a file, not JSON, an id that is no id: not it.
    expect(subagentFolder(record(), "76c3205d-8ee6-4ad8-bed9-901aac46dee0")).toBeNull();
    for (const more of [{ workspaceUris: [] }, { workspaceUris: uri }, { workspaceUris: undefined }, { workspaceUris: ["https://x/y"] }, { workspaceUris: [1] }, { conversationId: undefined }])
      expect(subagentFolder(record(more), A), JSON.stringify(more)).toBeNull();
    expect(subagentFolder("{", A)).toBeNull();
    expect(subagentFolder("null", A)).toBeNull();
    expect(subagentFolder(record(), "../x")).toBeNull();
  });

  it("R5-9: keeps what was found of a sub-agent; no record only for a while (the re-review #1451)", async () => {
    let now = 0;
    const places = new AgentPlaces(30_000, () => now);
    let looks = 0;
    const look = (answer: boolean | null) => async () => (looks++, answer);
    expect(await places.get("c:a", look(null))).toBe(false);
    now += 29_000;
    expect(await places.get("c:a", look(true))).toBe(false);
    expect(looks).toBe(1);
    now += 2_000;
    expect(await places.get("c:a", look(true))).toBe(true);
    now += 10 * 3_600_000;
    expect(await places.get("c:a", look(false))).toBe(true);
    expect(await places.get("c:b", look(false))).toBe(false);
    expect(await places.get("c:b", look(true))).toBe(false);
    expect(looks).toBe(3);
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
