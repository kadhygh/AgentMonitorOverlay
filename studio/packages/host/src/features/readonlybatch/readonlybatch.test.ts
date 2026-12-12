import { linkSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelProfile } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { amoToolsFor } from "../../mcp/tools.js";
import { PROMPTED_WRITE_TOOLS } from "../../mcp/names.js";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { describeTool } from "../../runtime/codex/describe.js";
import { firstOnPath } from "@amo-studio/locate";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { commandFor, readOnlyBatchInput, runReadOnlyBatch, type ReadOnlyBatchCommand } from "./service.js";

const PROFILES: ModelProfile[] = [
  { id: "codex", label: "Codex", runtime: "codex", provider: "x", model: "m" },
  { id: "claude", label: "Claude", runtime: "claude", provider: "x", model: "m" },
];
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "amo-readonly-batch-"));
  cleanups.push(() => removeTempDir(root));
  const projectPath = join(root, "project");
  mkdirSync(projectPath);
  const store = new Store(join(root, "studio.db"));
  const servers = new FakeServers(PROFILES);
  const service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  const workspace = service.projects.addWorkspace({ path: projectPath });
  cleanups.push(async () => {
    await servers.close();
    store.close();
  });
  const session = (runtime: "codex" | "claude" | "remote" | "dsh", permission?: string) => store.createSession({
    taskId: null,
    topicId: null,
    parentId: null,
    kind: "main",
    runtime,
    profileId: runtime === "claude" ? "claude" : "codex",
    workspaceId: workspace.id,
    title: "s",
    status: "idle",
    writer: "workbench",
    runtimeRef: null,
    options: permission ? { permission } : {},
  });
  return { root, projectPath, store, service, session };
}

describe("Codex read-only batch", () => {
  it.runIf(process.platform === "win32")("is off by default and appears only for writable local Codex sessions with a prompted MCP approval", async () => {
    const { service, session } = setup();
    const codex = session("codex");
    const claude = session("claude");
    const readOnly = session("codex", "read-only");
    const plan = session("codex", "plan");
    expect(amoToolsFor(service, { sessionId: codex.id }).some((tool) => tool.name === "readonly_batch")).toBe(false);

    service.config.updateSettings({ experimentalFeatures: ["readonly-batch"] });
    const codexTool = amoToolsFor(service, { sessionId: codex.id }).find((tool) => tool.name === "readonly_batch");
    expect(codexTool).toMatchObject({ readOnly: true, autoApprove: false });
    expect(PROMPTED_WRITE_TOOLS).toContain("readonly_batch");
    for (const caller of [null, { sessionId: session("remote").id }, { sessionId: session("dsh").id }]) expect(amoToolsFor(service, caller).some((t) => t.name === "readonly_batch")).toBe(false);
    for (const permission of ["read-only", "plan", "write"]) expect(amoToolsFor(service, null, { ...codex, permission }).some((t) => t.name === "readonly_batch")).toBe(permission === "write");
    expect(amoToolsFor(service, { sessionId: claude.id }).some((tool) => tool.name === "readonly_batch")).toBe(false);
    expect(amoToolsFor(service, { sessionId: readOnly.id }).some((tool) => tool.name === "readonly_batch")).toBe(false);
    expect(amoToolsFor(service, { sessionId: plan.id }).some((tool) => tool.name === "readonly_batch")).toBe(false);
    service.config.updateSettings({ experimentalFeatures: [] });
    expect(await codexTool!.run({ commands: [{ kind: "files", path: "." }] })).toMatchObject({ content: [{ text: expect.stringContaining("native") }] });
  });

  it("uses only fixed argv and requires every command to pass rules before starting any process", async () => {
    const { projectPath, service, session } = setup();
    writeFileSync(join(projectPath, "a.md"), "alpha");
    writeFileSync(join(projectPath, "b.md"), "beta");
    const commands: ReadOnlyBatchCommand[] = [
      { kind: "search", path: "a.md", query: "alpha" },
      { kind: "files", path: "." },
    ];
    const checked: string[] = [];
    const runOne = vi.fn();
    const result = await runReadOnlyBatch({
      sessionId: "session-test",
      root: projectPath,
      commands,
      executable: "rg.exe",
      preview: (ask) => {
        checked.push(ask.text);
        return checked.length === 1 ? [{ id: "rule", label: "rg …" }] : null;
      },
      runOne,
    });
    expect(result.status).toBe("native");
    expect(checked).toHaveLength(2);
    expect(checked[0]).toContain("--no-config --fixed-strings --line-number --max-count 100 -e 'alpha' -- '");
    expect(checked[1]).toContain("rg --no-config --files -- '");
    expect(runOne).not.toHaveBeenCalled();
    const caller = session("codex");
    const project = service.permissions.state().projects.find((p) => p.paths.includes(projectPath))!.key;
    await service.permissions.create({ rules: [{ effect: "allow", kind: "prefix", text: "rg", project }] });
    const actualVerdict = service.permissions.preview({ sessionId: caller.id, approvalId: "argv-check", kind: "command", text: checked[0]!, shell: null, cwd: projectPath });
    expect(actualVerdict).toEqual([{ id: expect.any(String), label: "rg …" }]);
    await service.permissions.create({ rules: [{ effect: "ask", kind: "prefix", text: "rg --no-config --files", project }] });
    expect(await runReadOnlyBatch({ sessionId: caller.id, root: projectPath, commands, executable: "rg.exe", preview: (a) => service.permissions.preview(a), runOne })).toMatchObject({ status: "native" });
    expect(runOne).not.toHaveBeenCalled();
    expect(readOnlyBatchInput.safeParse({ commands: [{ kind: "git", path: "." }] }).success).toBe(false);
    expect(commandFor(commands[0]!, "G:\\project\\a.md").args).toEqual([
      "--no-config", "--fixed-strings", "--line-number", "--max-count", "100", "-e", "alpha", "--", "G:\\project\\a.md",
    ]);
    expect(readOnlyBatchInput.safeParse({ commands: [...commands, ...commands, ...commands] }).success).toBe(false);
    expect(readOnlyBatchInput.safeParse({ commands: [{ kind: "search", path: "a.md", query: "x", shell: "cmd" }] }).success).toBe(false);
  });

  it("executes in order under the 64 KiB total and 16 KiB per-item output caps and reports cancellation", async () => {
    const { projectPath } = setup();
    for (const name of ["a.md", "b.md", "c.md", "d.md"]) writeFileSync(join(projectPath, name), name);
    const commands: ReadOnlyBatchCommand[] = ["a.md", "b.md", "c.md", "d.md"].map((path) => ({ kind: "search", path, query: "md" }));
    const order: string[] = [];
    const byteCaps: number[] = [];
    const runOne = vi.fn(async (_exe: string, args: string[], _cwd: string, _signal: AbortSignal | undefined, maxBytes: number) => {
      order.push(args.at(-1)!);
      byteCaps.push(maxBytes);
      return { output: "ok", truncated: false, exitCode: 0 };
    });
    const result = await runReadOnlyBatch({
      sessionId: "session-test",
      root: projectPath,
      commands,
      executable: "rg.exe",
      preview: () => [{ id: "rule", label: "rg …" }],
      runOne,
    });
    expect(result.status).toBe("completed");
    expect(order).toEqual(commands.map((command) => join(projectPath, command.path)));
    expect(runOne).toHaveBeenCalledTimes(4);
    expect(byteCaps).toEqual([16 * 1024, 16 * 1024, 16 * 1024, 16 * 1024]);

    const abort = new AbortController();
    const cancelledOrder: string[] = [];
    const cancelRun = vi.fn(async (_exe: string, args: string[]) => {
      cancelledOrder.push(args.at(-1)!);
      abort.abort();
      return { output: "ok", truncated: false, exitCode: 0 };
    });
    const cancelled = await runReadOnlyBatch({
      sessionId: "session-test",
      root: projectPath,
      commands,
      executable: "rg.exe",
      preview: () => [{ id: "rule", label: "rg …" }],
      signal: abort.signal,
      runOne: cancelRun,
    });
    expect(cancelled.status).toBe("interrupted");
    expect(cancelledOrder).toHaveLength(1);
    if (cancelled.status === "interrupted") expect(cancelled.reason).toContain("不要重跑");
  });

  it("reads whole files or line ranges only after the ordinary read rule allows them, with bounded in-memory output", async () => {
    const { projectPath } = setup();
    const path = join(projectPath, "notes.md");
    writeFileSync(path, "first\nsecond\nthird\n");
    const preview = vi.fn((ask) => ask.kind === "read" && ask.text === path ? [{ id: "read-rule", label: "read …" }] : null);
    const runOne = vi.fn();
    const range = await runReadOnlyBatch({ sessionId: "s", root: projectPath, commands: [{ kind: "read", path: "notes.md", startLine: 2, endLine: 3 }], executable: null, preview, runOne });
    expect(range).toMatchObject({ status: "completed", results: [{ output: "second\nthird", truncated: false }] });
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ kind: "read", text: path }));
    expect(runOne).not.toHaveBeenCalled();
    expect(readdirSync(projectPath)).toEqual(["notes.md"]);

    const denied = await runReadOnlyBatch({ sessionId: "s", root: projectPath, commands: [{ kind: "read", path: "notes.md" }], executable: null, preview: () => null });
    expect(denied).toMatchObject({ status: "native", reason: expect.stringContaining("整批未执行") });
    expect(readOnlyBatchInput.safeParse({ commands: [{ kind: "read", path: "notes.md", startLine: 4 }] }).success).toBe(false);
    expect(readOnlyBatchInput.safeParse({ commands: [{ kind: "read", path: "notes.md", startLine: 5, endLine: 2 }] }).success).toBe(false);

    writeFileSync(path, "a\n" + "字".repeat(20 * 1024));
    const truncated = await runReadOnlyBatch({ sessionId: "s", root: projectPath, commands: [{ kind: "read", path: "notes.md" }], executable: null, preview: () => [{ id: "read-rule", label: "read …" }] });
    expect(truncated).toMatchObject({ status: "completed", results: [{ truncated: true }] });
    if (truncated.status === "completed") {
      expect(truncated.results[0]!.continuation).toContain("请用 Codex 原生读取工具");
      expect(truncated.results[0]!.continuation).toContain("16382");
      expect(truncated.results[0]!.continuation).toContain("第 2 行");
      expect(truncated.results[0]!.output).not.toContain("�");
      expect(Buffer.byteLength(truncated.results[0]!.output)).toBeLessThanOrEqual(16 * 1024);
    }
    expect(readdirSync(projectPath)).toEqual(["notes.md"]);
  });

  it("does not treat an rg approval as a read rule and reads four files without a subprocess", async () => {
    const { service, projectPath, session } = setup();
    const sessionId = session("codex").id;
    const commands = ["a", "b", "c", "d"].map((name) => ({ kind: "read" as const, path: `${name}.txt` }));
    for (const c of commands) writeFileSync(join(projectPath, c.path), c.path);
    const runOne = vi.fn();
    const input = { sessionId, root: projectPath, commands, executable: null, preview: service.permissions.preview.bind(service.permissions), runOne };
    await service.permissions.create({ rules: [{ effect: "allow", kind: "prefix", text: "rg", project: null }] });
    expect(await runReadOnlyBatch(input)).toMatchObject({ status: "native" });
    await service.permissions.create({ rules: [{ effect: "allow", kind: "read", text: projectPath, project: null }] });
    expect(await runReadOnlyBatch(input)).toMatchObject({ status: "completed", results: commands.map(({ path }) => ({ output: path })) });
    writeFileSync(join(projectPath, "a.txt"), "a".repeat(20000) + "\r\n中间\r\n尾行");
    expect(await runReadOnlyBatch({ ...input, commands: [{ kind: "read", path: "a.txt", startLine: 2, endLine: 2 }] })).toMatchObject({ results: [{ output: "中间" }] });
    linkSync(join(projectPath, "a.txt"), join(projectPath, "alias.txt"));
    expect(await runReadOnlyBatch(input)).toMatchObject({ status: "native" });
    expect(runOne).not.toHaveBeenCalled();
  });

  it("rejects hidden, sensitive, traversal and repository metadata paths before preflight", async () => {
    const { projectPath } = setup();
    mkdirSync(join(projectPath, ".git"));
    mkdirSync(join(projectPath, ".codex"));
    for (const name of [".env", ".codex/config.toml", ".git/config", "../outside.txt", "private.key", "notes.md"]) writeFileSync(join(projectPath, name), "safe");
    for (const name of [".env", ".codex/config.toml", ".git/config", "../outside.txt", "private.key", "NUL", ".", "notes.md"]) {
      const preview = vi.fn(() => [{ id: "rule", label: "rg …" }]);
      const runOne = vi.fn(async () => ({ output: "ok", truncated: false, exitCode: 0 }));
      const result = await runReadOnlyBatch({
        sessionId: "session-test",
        root: projectPath,
        commands: [{ kind: "search", path: name, query: "x" }],
        executable: "rg.exe",
        preview,
        runOne,
      });
      if (name === "notes.md") {
        expect(result.status).toBe("completed");
        expect(preview).toHaveBeenCalledOnce();
        expect(runOne).toHaveBeenCalledOnce();
      } else {
        expect(result.status).toBe("native");
        expect(await runReadOnlyBatch({ sessionId: "s", root: projectPath, commands: [{ kind: "read", path: name }], executable: null, preview })).toMatchObject({ status: "native" });
        expect(preview).not.toHaveBeenCalled();
        expect(runOne).not.toHaveBeenCalled();
      }
    }
  });

  it("omits the tool's arguments and results from the persisted Codex row", () => {
    const call = { type: "mcpToolCall", id: "t", server: "amo", tool: "readonly_batch", arguments: { query: "marker" }, result: { content: [{ type: "text", text: "marker" }] } };
    expect(JSON.stringify(describeTool(call))).not.toContain("marker");
    expect(JSON.stringify(describeTool({ ...call, tool: "task_get" }))).toContain("marker");
  });

  const rg = firstOnPath(["rg.exe"]);
  it.runIf(!!rg)("runs real rg, caps UTF-8 without a spill file, and returns no-match separately", async () => {
    const { projectPath } = setup();
    writeFileSync(join(projectPath, "notes.md"), "字".repeat(8000));
    const batch = await runReadOnlyBatch({ sessionId: "s", root: projectPath, commands: ["字", "missing"].map((query) => ({ kind: "search", path: "notes.md", query })), executable: rg, preview: () => [{ id: "p", label: "rg" }] });
    expect(batch).toMatchObject({ status: "completed", results: [{ truncated: true }, { exitCode: 1, output: "" }] });
    if (batch.status === "completed") {
      expect(Buffer.byteLength(batch.results[0]!.output)).toBeLessThanOrEqual(16 * 1024);
      expect(batch.results[0]!.output).not.toContain("�");
    }
    expect(readdirSync(projectPath)).toEqual(["notes.md"]);
  });
});
