import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { removeTempDir } from "@amo-studio/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fitMcp, mcpSkippedNotice, resolveStdioCommand } from "./mcp-launch.js";

// A stdio MCP server's command for an ACP agent (2026-12-16, R6-30): DSH refuses a whole session for `npx`.
describe("resolveStdioCommand", () => {
  let root: string;
  const win = process.platform === "win32";
  const exe = (name: string) => (win ? `${name}.cmd` : name);
  const put = (...parts: string[]) => {
    const file = join(root, ...parts);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "");
    return file;
  };
  const same = (got: string | null, want: string) => expect(win ? got?.toLowerCase() : got).toBe(win ? want.toLowerCase() : want);
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "amo-mcp-cmd-"));
  });
  afterEach(() => removeTempDir(root));

  it("looks a name up on PATH, in PATH order", () => {
    const first = put("a", exe("npx"));
    put("b", exe("npx"));
    same(resolveStdioCommand("npx", root, { PATH: [join(root, "none"), join(root, "a"), join(root, "b")].join(delimiter) }), first);
  });

  it("is null for a program that is not there, a folder of that name, and no command at all", () => {
    mkdirSync(join(root, "a", exe("npx")), { recursive: true });
    expect(resolveStdioCommand("npx", root, { PATH: join(root, "a") })).toBeNull();
    expect(resolveStdioCommand("uvx", root, { PATH: join(root, "a") })).toBeNull();
    expect(resolveStdioCommand("", root, { PATH: join(root, "a") })).toBeNull();
  });

  it("does not look for a name in the session's folder", () => {
    put(exe("npx"));
    expect(resolveStdioCommand("npx", root, { PATH: join(root, "none") })).toBeNull();
  });

  it("uses the server's own PATH before the agent's", () => {
    put("a", exe("tool"));
    const own = put("b", exe("tool"));
    same(resolveStdioCommand("tool", root, { PATH: join(root, "a") }, { PATH: join(root, "b") }), own);
  });

  it("takes a relative path from the session's folder and leaves an absolute one alone", () => {
    const local = put("tools", exe("srv"));
    same(resolveStdioCommand("./tools/srv", root, {}), win ? local : join(root, "tools", "srv"));
    const absolute = join(root, "not-even-there");
    expect(resolveStdioCommand(absolute, root, {})).toBe(absolute);
  });

  it.runIf(win)("on Windows: PATHEXT, `Path` in any case, and not npm's extensionless sh script", () => {
    put("node", "npx");
    const cmd = put("node", "npx.cmd");
    const env = { Path: join(root, "node"), PATHEXT: ".COM;.EXE;.BAT;.CMD" };
    same(resolveStdioCommand("npx", root, env), cmd);
    same(resolveStdioCommand("npx.cmd", root, env), cmd);
    const real = put("node", "node.exe");
    same(resolveStdioCommand("node", root, env), real);
    same(resolveStdioCommand("tools\\srv", root, env) ?? "null", "null");
  });

  it.runIf(!win)("elsewhere: the name as it is", () => {
    const file = put("bin", "npx");
    expect(resolveStdioCommand("npx", root, { PATH: join(root, "bin") })).toBe(file);
  });

  it("fitMcp: the resolved command goes to the agent, a missing one is left out and said", () => {
    const file = put("a", exe("npx"));
    const fit = fitMcp(
      [
        ["img", { type: "stdio", command: "npx", args: ["-y", "img-mcp"], env: { K: "v" } }],
        ["gone", { type: "stdio", command: "uvx" }],
        ["blank", { type: "stdio" }],
        ["web", { type: "http", url: "https://w/mcp" }],
        ["old", { type: "sse", url: "https://s" }],
      ],
      { http: true, sse: false },
      root,
      { PATH: join(root, "a") },
    );
    expect(fit.list.map((s) => s.name)).toEqual(["img", "web"]);
    same(String(fit.list[0]!.command), file);
    expect(fit.list[0]).toMatchObject({ args: ["-y", "img-mcp"], env: [{ name: "K", value: "v" }] });
    expect(fit.skipped).toEqual([{ name: "gone", type: "stdio", missing: "uvx" }, { name: "blank", type: "stdio", missing: "" }, { name: "old", type: "sse" }]);
    const said = mcpSkippedNotice(fit.skipped, "DeepSeek").split("\n");
    expect(said).toEqual([
      expect.stringContaining("old（SSE 连接）。DeepSeek 不支持这种连接方式"),
      expect.stringContaining("gone（找不到命令 uvx）、blank（没写命令）。这台电脑上没找到要启动它的程序"),
    ]);
  });
});
