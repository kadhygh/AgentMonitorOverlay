import { mkdirSync, mkdtempSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { agentDbsOf, agentSteps, agentTool, agentUsage, loggedAgents, promptText } from "./workflow-agents.js";

// agy 1.5.20's files of the real workflow of 2026-12-01 14:40 (this machine; parent d47504c9…, agents ae93a43d…, 75f67192…).

const PARENT = "d47504c9-1b58-45d3-ad1b-2b9a78d6791e";
const BETA = "75f67192-cc6e-46a1-8365-0fda2c6de277";

describe("a workflow's log", () => {
  it("lists each agent that ended: its role, how, its conversation and its result", () => {
    const log = `- [phase] Echo\n- [agent:self] Echo alpha: done (ae93a43d-37e5-40e5-99b2-52c30cb0eb8f): "Alpha"\n- [agent:self] Echo beta: done (${BETA}): "Beta"\nOutput:\n['Alpha', 'Beta']\n`;
    expect(loggedAgents(log)).toEqual([
      { id: "ae93a43d-37e5-40e5-99b2-52c30cb0eb8f", role: "Echo alpha", state: "completed", result: "Alpha" },
      { id: BETA, role: "Echo beta", state: "completed", result: "Beta" },
    ]);
  });

  it("reads a role with a colon in it, and words other than done", () => {
    expect(loggedAgents(`- [agent:self] Review: part 1: failed (${BETA})`)).toEqual([{ id: BETA, role: "Review: part 1", state: "error", result: null }]);
    expect(loggedAgents(`- [agent:x] A: cancelled (${BETA})`)[0]?.state).toBe("interrupted");
    expect(loggedAgents("- [phase] Echo\nOutput:\n")).toEqual([]);
  });
});

describe("an agent's transcript", () => {
  const lines = [
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: "2026-12-01T06:40:23Z", content: "<USER_REQUEST>\nRead the file beta.txt in the working directory, then call finish with its first word.\n\nWhen you are done, call the finish tool with your result.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-01T14:40:23+08:00.\n</ADDITIONAL_METADATA>" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", model: "gemini-3.5-flash-lite", input_tokens: 15061, cache_read_tokens: 0, output_tokens: 143, thinking: "Let's call read_file.", tool_calls: [{ name: "read_file", args: { Path: '"C:\\\\w\\\\beta.txt"' } }] },
    { step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", content: "Created At: x\nCompleted At: x\nShowing lines 1-1 of 1\n1: Beta is the first word here." },
    { step_index: 3, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", model: "gemini-3.5-flash-lite", input_tokens: 3172, cache_read_tokens: 12124, output_tokens: 53, tool_calls: [{ name: "finish", args: { result: '"Beta"' } }] },
  ];
  const text = lines.map((l) => JSON.stringify(l)).join("\n");

  it("parses its steps, stopping at a line still being written", () => {
    expect(agentSteps(text).map((s) => s.type)).toEqual(["USER_INPUT", "PLANNER_RESPONSE", "GENERIC", "PLANNER_RESPONSE"]);
    expect(agentSteps(`${text}\n{"step_index":4,"ty`)).toHaveLength(4);
  });

  it("counts its tokens as Studio does: input with the cache reads", () => {
    expect(agentUsage(agentSteps(text))).toEqual({ input: 15061 + 3172 + 12124, cachedInput: 12124, output: 196, reasoning: 0, context: 3172 + 12124 + 53 });
    expect(agentUsage(agentSteps(lines.slice(0, 1).map((l) => JSON.stringify(l)).join("\n")))).toBeNull();
  });

  it("shows its prompt without agy's wrapping", () => {
    expect(promptText(lines[0]!.content!)).toBe("Read the file beta.txt in the working directory, then call finish with its first word.\n\nWhen you are done, call the finish tool with your result.");
  });

  it("reads agy's own tool names loosely", () => {
    expect(agentTool("read_file", { Path: "C:\\w\\beta.txt" }, "C:\\w")).toMatchObject({ name: "read_file", kind: "read" });
    expect(agentTool("run_command", { CommandLine: "git status" })).toMatchObject({ name: "shell", kind: "command", summary: "git status" });
    expect(agentTool("grep_search", { Query: "TODO" })).toMatchObject({ kind: "search", summary: "TODO" });
    expect(agentTool("something_new", {})).toMatchObject({ kind: "other", summary: "something_new" });
  });
});

describe("agents still running", () => {
  let root = "";
  afterEach(() => root && removeTempDir(root));

  function conversation(dir: string, id: string, data: Buffer | null): void {
    const db = new DatabaseSync(join(dir, `${id}.db`));
    db.exec("CREATE TABLE gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx))");
    if (data) db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (0, ?)").run(data);
    db.close();
  }

  it("are the conversations changed since the workflow started whose gen_metadata names the parent", () => {
    root = mkdtempSync(join(tmpdir(), "amo-studio-test-agy-agents-"));
    const dir = join(root, "conversations");
    mkdirSync(dir);
    const other = "11111111-2222-3333-4444-555555555555";
    const old = "99999999-2222-3333-4444-555555555555";
    conversation(dir, BETA, Buffer.concat([Buffer.from([0x0a, 0x24]), Buffer.from(BETA), Buffer.from([0x92, 0x01, 0x24]), Buffer.from(PARENT)]));
    conversation(dir, other, Buffer.from("no parent here"));
    conversation(dir, old, Buffer.from(PARENT));
    conversation(dir, PARENT, Buffer.from(PARENT));
    const since = Date.now() - 60_000;
    utimesSync(join(dir, `${old}.db`), new Date(since - 60_000), new Date(since - 60_000));
    expect(agentDbsOf(dir, PARENT, since, new Set())).toEqual([BETA]);
    expect(agentDbsOf(dir, PARENT, since, new Set([BETA]))).toEqual([]);
    expect(agentDbsOf(join(root, "none"), PARENT, since, new Set())).toEqual([]);
  });
});
