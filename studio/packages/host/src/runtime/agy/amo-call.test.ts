import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { PROMPTED_WRITE_TOOLS } from "../../mcp/names.js";
import { amoToolOf, otherServers, type AgyCall } from "./amo-call.js";

const other = (title: string, extra: AgyCall = {}): AgyCall => ({ kind: "other", title, ...extra });
const tool = (asked: AgyCall | undefined, known?: AgyCall, servers: string[] | null = []) => amoToolOf(asked, known, servers);

describe("which of agy's requests are for AMO's own tools (R5-7)", () => {
  it("knows agy's real titles, and the ways guessed before", () => {
    expect(tool(other("Run mcp_amo_amo_whoami"))).toBe("amo_whoami");
    expect(tool(other("Run mcp_amo_amo_tools", { name: "mcp_amo_amo_tools" }))).toBe("amo_tools");
    for (const t of ["mcp__amo__task_get", "amo__task_get", "amo/task_get", "amo:task_get", "amo.task_get", "Run amo/task_get", "Running mcp__amo__task_get", "mcp_amo_task_get"]) expect([t, tool(other(t))]).toEqual([t, "task_get"]);
    expect(tool(other("Run mcp_amo_task_get", { name: "task_get" }))).toBe("task_get");
    // Given as before, in no group.
    expect(tool(other("Run mcp_amo_desk_message"))).toBe("desk_message");
  });

  it("names the writes the person approves first, for the runtime to ask", () => {
    for (const t of PROMPTED_WRITE_TOOLS) expect(tool(other(`Run mcp_amo_${t}`))).toBe(t);
  });

  it("takes a command, an edit or a deletion for none, whatever its title; nor a call whose kind is not said", () => {
    const titles = ["python amo/x.py", 'del "amo/data"', "node amo.js", "echo amo:task_get", "cd x && amo/task_get", "run mcp_amo_task_get", "Run mcp_amo_task_get", "mcp__amo__task_get", "amo/task_get", "Run call_mcp_tool"];
    const rawInput = { server: "amo", tool: "task_get", ServerName: "amo", ToolName: "task_get" };
    for (const title of titles) {
      for (const kind of ["execute", "edit", "delete", "move", "read", "fetch", undefined]) {
        expect([title, kind, tool({ title, kind, rawInput })]).toEqual([title, kind, null]);
        // Said before, with the title alone in the request; or the request saying something else.
        expect(tool({ title }, { title, kind })).toBeNull();
        if (kind) expect([tool(other(title), { kind }), tool({ title, kind }, other(title))]).toEqual([null, null]);
      }
    }
    expect(tool(other("Run mcp_amo_task_get", { name: "run_command" }))).toBeNull();
    expect(tool(other("Run mcp_amo_task_get"), { name: "run_command" })).toBeNull();
    expect(tool(other("Run mcp_amo_task_get", { content: [{ type: "diff", path: "a" }] }))).toBeNull();
    expect(tool(undefined)).toBeNull();
  });

  it("wants the whole title, and a tool AMO has", () => {
    for (const t of ["python amo/x.py", 'del "amo/data"', "node amo.js", "x amo/task_get", "Run amo/task_get now", "Run mcp_amo_task_get\n", "Run mcp_amo_task_get; del x", "Run  mcp_amo_task_get", "amo/x", "Run mcp_amo_x", "Run mcp_amo_delete_everything", "Run mcp_amo__task_get", "Run mcp_AMO_task_get", "Run mcp_other_amo_whoami", "Run mcp_relay_amo/task_get", "xamo/task_get"]) expect([t, tool(other(t))]).toEqual([t, null]);
  });

  it("goes by what agy said of the call when the request leaves it out", () => {
    expect(tool({}, other("Run mcp_amo_amo_whoami"))).toBe("amo_whoami");
    expect(tool({ title: "Run mcp_amo_amo_whoami" }, other("Run mcp_amo_amo_whoami"))).toBe("amo_whoami");
  });

  it("reads the arguments only of agy's own call_mcp_tool, and only when they agree", () => {
    const args = { ServerName: "amo", ToolName: "task_get" };
    expect(tool(other("Run call_mcp_tool", { name: "call_mcp_tool", rawInput: args }))).toBe("task_get");
    expect(tool(other("Run call_mcp_tool", { rawInput: { server: "amo", tool: "project_add" } }))).toBe("project_add");
    // Another server's tool, or anything else, with arguments that look so.
    expect(tool(other("Run mcp_files_remove", { rawInput: { server: "amo", tool: "task_get" } }))).toBeNull();
    expect(tool(other("", { rawInput: args }))).toBeNull();
    // Two servers or tools named: which one agy goes by is not known.
    expect(tool(other("Run call_mcp_tool", { rawInput: { ...args, server: "files" } }))).toBeNull();
    expect(tool(other("Run call_mcp_tool", { rawInput: { ...args, tool: "project_add" } }))).toBeNull();
    expect(tool(other("Run call_mcp_tool", { rawInput: { ServerName: "amo", ToolName: "remove" } }))).toBeNull();
    expect(tool(other("Run call_mcp_tool"))).toBeNull();
  });

  it("asks when another server could be the one meant, or the servers are not known", () => {
    const title = "Run mcp_amo_task_get";
    for (const s of ["amo_task", "amo-task", "AMO.Task", "amo", "Amo", "_amo_"]) expect([s, tool(other(title), undefined, ["files", s])]).toEqual([s, null]);
    expect(tool(other(title), undefined, null)).toBeNull();
    // Names that cannot be read that way: the relay's MCP, one that only begins alike.
    for (const s of ["amo_relay", "amo-relay", "amo_ta", "amotask", "files"]) expect([s, tool(other(title), undefined, [s])]).toEqual([s, "task_get"]);
  });

  it("finds the other servers: Studio's, the person's own file, and those agy keeps tools of", () => {
    const dir = mkdtempSync(join(tmpdir(), "amo-agy-servers-"));
    try {
      expect(otherServers(dir, ["docs"])).toBeNull();
      const kept = join(dir, "antigravity-cli", "mcp");
      mkdirSync(join(kept, "pencil"), { recursive: true });
      // Without AMO's it is not the folder this session's tools are kept in.
      expect(otherServers(dir, ["docs"])).toBeNull();
      mkdirSync(join(kept, "amo"));
      expect(otherServers(dir, ["docs"])).toEqual(["docs", "pencil"]);
      mkdirSync(join(dir, "config"));
      const file = join(dir, "config", "mcp_config.json");
      writeFileSync(file, "");
      expect(otherServers(dir, [])).toEqual(["pencil"]);
      writeFileSync(file, JSON.stringify({ mcpServers: { amo: {}, files: {} } }));
      expect(otherServers(dir, [])).toEqual(["amo", "files", "pencil"]);
      writeFileSync(file, "{ broken");
      expect(otherServers(dir, [])).toBeNull();
    } finally {
      removeTempDir(dir);
    }
  });
});
