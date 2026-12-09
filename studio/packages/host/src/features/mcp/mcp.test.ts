import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCP_SECRET_MASK, type ModelProfile } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { CredentialError, StaticCredentialReader } from "../../runtime/credentials.js";
import { codexServerSpec } from "../../runtime/profiles.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { expandVars, projectServers, userServers } from "./local.js";

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];

let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;
let secrets: Record<string, string>;
let claudeDir: string;
let configFile: string;
let project: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-mcp-"));
  claudeDir = join(root, "claude");
  configFile = join(claudeDir, ".claude.json");
  project = join(root, "Alpha");
  mkdirSync(claudeDir);
  mkdirSync(join(project, ".claude"), { recursive: true });
  // The person's own Claude Code config: a user-level server, the relay's MCP, this project's own entry (keyed as
  // Claude Code writes it: forward slashes), and a .mcp.json with one approved and one not.
  writeFileSync(
    configFile,
    JSON.stringify({
      mcpServers: { figma: { type: "http", url: "https://mcp.figma.com/mcp" }, "amo-relay": { command: "node", args: ["relay.mjs"] }, amo: { command: "x" } },
      projects: { [project.replaceAll("\\", "/")]: { mcpServers: { "pixso-desktop": { type: "http", url: "http://127.0.0.1:3667/mcp" } }, enabledMcpjsonServers: ["shared-ok"] } },
    }),
  );
  writeFileSync(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { "shared-ok": { command: "npx", args: ["ok"] }, "shared-new": { command: "npx", args: ["${HOME_TOOL:-tool}"], env: { KEY: "${MCP_TEST_KEY}" } } } }));
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  secrets = {};
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { credentials: new StaticCredentialReader(secrets), localClaudeHome: claudeDir, claudeConfigFile: configFile });
});

afterEach(async () => {
  await servers.close();
  store.close();
  removeTempDir(root);
});

const names = (entries: Array<{ name: string; on: boolean }>) => Object.fromEntries(entries.map((e) => [e.name, e.on]));

describe("the person's Claude Code config", () => {
  it("reads user, local and project servers, with Claude Code's approvals", () => {
    expect(userServers(configFile).map((s) => s.name)).toEqual(["figma", "amo-relay"]);
    const own = projectServers(configFile, claudeDir, project);
    expect(own.map((s) => [s.name, s.source, s.approved])).toEqual([
      ["pixso-desktop", "local", undefined],
      ["shared-ok", "project", true],
      ["shared-new", "project", null],
    ]);
    // A project folder written with backslashes and another case is the same entry.
    expect(projectServers(configFile, claudeDir, project.toUpperCase()).map((s) => s.name)).toContain("pixso-desktop");
    expect(userServers(join(root, "missing.json"))).toEqual([]);
  });

  it("expands ${VAR} and ${VAR:-default} as Claude Code does in .mcp.json", () => {
    const spec = projectServers(configFile, claudeDir, project).find((s) => s.name === "shared-new")!.spec;
    expect(expandVars(spec, { MCP_TEST_KEY: "k1" })).toEqual({ type: "stdio", command: "npx", args: ["tool"], env: { KEY: "k1" } });
  });
});

describe("MCP 设置", () => {
  it("lists the global level: Studio's, the person's user servers; amo-relay off by default, amo never", () => {
    const state = service.mcp.state();
    expect(state.loadLocal).toBe(true);
    expect(names(state.entries)).toEqual({ figma: true, "amo-relay": false });
    expect(state.entries.find((e) => e.name === "amo-relay")?.note).toContain("team_ask");
  });

  it("keeps Studio's servers with their secrets in the credential store, masked when shown", () => {
    const s = service.mcp.create({ name: "img", spec: { command: "npx", args: ["-y", "img-mcp"], env: { IMG_KEY: "sk-1", EMPTY: "" } } });
    expect(s.spec.env).toEqual({ IMG_KEY: MCP_SECRET_MASK, EMPTY: "" });
    expect(JSON.parse(secrets[`mcp-${s.id}`]!)).toEqual({ env: { IMG_KEY: "sk-1", EMPTY: "" } });
    expect(store.getKv("mcp:servers")?.value).not.toContain("sk-1");
    // Sending the mask back keeps the stored value; a new value replaces it.
    service.mcp.update(s.id, { spec: { command: "npx", args: ["-y", "img-mcp"], env: { IMG_KEY: MCP_SECRET_MASK, EMPTY: "e" } } });
    expect(JSON.parse(secrets[`mcp-${s.id}`]!)).toEqual({ env: { IMG_KEY: "sk-1", EMPTY: "e" } });
    expect(() => service.mcp.create({ name: "img", spec: { command: "x" } })).toThrow("已经有");
    expect(() => service.mcp.create({ name: "amo", spec: { command: "x" } })).toThrow("Studio 自己");
    expect(() => service.mcp.create({ name: "bad name", spec: { command: "x" } })).toThrow("名字");
    expect(() => service.mcp.create({ name: "nourl", spec: { type: "http" } })).toThrow("url");
    service.mcp.remove(s.id);
    expect(secrets[`mcp-${s.id}`]).toBeUndefined();
    expect(service.mcp.state().servers).toEqual([]);
  });

  // R5-13 (2026-12-09): a Windows whose Credential Manager refused the write had the secrets put into the data folder in
  // plain text, unasked. Now only a machine without one (not Windows) keeps them there; any other failure is said.
  it("says why the secrets could not be saved and keeps nothing, unless there is no Credential Manager at all", () => {
    const s = service.mcp.create({ name: "img", spec: { command: "npx", env: { IMG_KEY: "sk-1" } } });
    let write = vi.spyOn(StaticCredentialReader.prototype, "write");
    try {
      write.mockImplementation(() => {
        throw new CredentialError("refused", "Windows 凭据管理器没存进去（错误码 8）。可以再试一次；还不行，把「详情」里的原文发给我们。", 'CredWrite failed: 8');
      });
      expect(() => service.mcp.create({ name: "img2", spec: { command: "npx", env: { IMG_KEY: "sk-plain" } } })).toThrow(expect.objectContaining({ code: "internal", message: "没保存：Windows 凭据管理器没存进去（错误码 8）。可以再试一次；还不行，把「详情」里的原文发给我们。", detail: "CredWrite failed: 8" }));
      expect(() => service.mcp.update(s.id, { spec: { command: "npx", env: { IMG_KEY: "sk-plain" } } })).toThrow("错误码 8");
      expect(store.getKv("mcp:servers")?.value).not.toContain("sk-plain");
      expect(service.mcp.state().servers.map((x) => x.name)).toEqual(["img"]);
      expect(JSON.parse(secrets[`mcp-${s.id}`]!)).toEqual({ env: { IMG_KEY: "sk-1" } });
      write.mockRestore();
      // Too long for one entry: how long, before anything changes.
      expect(() => service.mcp.update(s.id, { spec: { command: "npx", env: { IMG_KEY: "k".repeat(2600) } } })).toThrow(/没保存：这个 MCP 的环境变量和请求头的值连同名字有 26\d\d 字节，Windows 凭据管理器一条最多存 2560 字节/);
      expect(JSON.parse(secrets[`mcp-${s.id}`]!)).toEqual({ env: { IMG_KEY: "sk-1" } });
      // No Credential Manager here (not Windows): kept with the server, as before.
      write = vi.spyOn(StaticCredentialReader.prototype, "write").mockImplementation(() => {
        throw new CredentialError("unavailable", "the Credential Manager is only available on Windows");
      });
      const elsewhere = service.mcp.create({ name: "img3", spec: { command: "npx", env: { IMG_KEY: "sk-3" } } });
      expect(store.getKv("mcp:servers")?.value).toContain("sk-3");
      expect(elsewhere.spec.env).toEqual({ IMG_KEY: MCP_SECRET_MASK });
    } finally {
      write.mockRestore();
    }
  });

  // R5-13: what an older Studio left in plain text goes into the Credential Manager once it takes it; checked by reading
  // it back before the plain copy goes; one that will not go stays (and the page says so); the log names no secret.
  it("moves secrets an older Studio left in plain text into the credential store, and says which would not go", () => {
    const lines: string[] = [];
    service.on("log", (line) => lines.push(line));
    const plainServer = (id: string, name: string, value: string) => ({ id, name, spec: { type: "stdio", command: "npx", env: { KEY: "" } }, on: true, note: "", by: "person", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", secrets: { env: { KEY: value } } });
    const write = vi.spyOn(StaticCredentialReader.prototype, "write");
    try {
      // Nothing left in plain text: nothing written, nothing logged.
      service.mcp.start();
      expect(write).not.toHaveBeenCalled();
      expect(lines).toEqual([]);

      store.setKv("mcp:servers", JSON.stringify([plainServer("mcp-a", "a", "sk-plain-a"), plainServer("mcp-b", "b", "k".repeat(2600))]));
      write.mockImplementationOnce(() => {
        throw new CredentialError("refused", "Windows 凭据管理器没存进去（错误码 8）。可以再试一次；还不行，把「详情」里的原文发给我们。", "CredWrite failed: 8");
      });
      service.mcp.start();
      // a: refused; b: too long. Both stay, and say why.
      expect(store.getKv("mcp:servers")?.value).toContain("sk-plain-a");
      const [a, b] = service.mcp.state().servers;
      expect(a!.plainSecrets).toEqual({ message: "这个 MCP 的密钥还以明文存在 Studio 的数据目录里，挪进 Windows 凭据管理器没成功：Windows 凭据管理器没存进去（错误码 8）。可以再试一次；还不行，把「详情」里的原文发给我们。删掉这个 MCP 就不留明文了。", detail: "CredWrite failed: 8" });
      expect(b!.plainSecrets?.message).toMatch(/连同名字有 26\d\d 字节，超过了 Windows 凭据管理器一条最多 2560 字节。删掉这个 MCP 就不留明文了。$/);
      expect(a!.spec.env).toEqual({ KEY: MCP_SECRET_MASK });
      expect(lines.at(-1)).toBe("MCP：明文存着的密钥挪进凭据管理器（Host 启动）：2 个，挪好 0 个；mcp-a 没挪成（refused，错误码 8）；mcp-b 没挪成（too_long）");

      // Saving an MCP (the store takes it now): a goes in; b is still too long.
      service.mcp.create({ name: "c", spec: { command: "npx" } });
      expect(JSON.parse(secrets["mcp-mcp-a"]!)).toEqual({ env: { KEY: "sk-plain-a" } });
      expect(store.getKv("mcp:servers")?.value).not.toContain("sk-plain-a");
      const after = service.mcp.state().servers;
      expect(after.find((s) => s.name === "a")!.plainSecrets).toBeUndefined();
      expect(after.find((s) => s.name === "b")!.plainSecrets).toBeDefined();
      expect(lines.at(-1)).toBe("MCP：明文存着的密钥挪进凭据管理器（保存了 MCP）：2 个，挪好 1 个；mcp-a 挪好了；mcp-b 没挪成（too_long）");
      expect(lines.join("\n")).not.toContain("sk-plain");
      // The server a still works from the store.
      expect(service.mcp.state().servers.find((s) => s.name === "a")!.spec.env).toEqual({ KEY: MCP_SECRET_MASK });
    } finally {
      write.mockRestore();
    }
  });

  it("keeps the plain copy when what the store gives back is not what went in", () => {
    store.setKv("mcp:servers", JSON.stringify([{ id: "mcp-a", name: "a", spec: { type: "stdio", command: "npx", env: { KEY: "" } }, on: true, note: "", by: "person", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", secrets: { env: { KEY: "sk-plain-a" } } }]));
    const read = vi.spyOn(StaticCredentialReader.prototype, "read").mockReturnValue(null);
    try {
      service.mcp.start();
    } finally {
      read.mockRestore();
    }
    expect(store.getKv("mcp:servers")?.value).toContain("sk-plain-a");
    expect(service.mcp.state().servers[0]!.plainSecrets).toMatchObject({ message: expect.stringContaining("读回来的和写进去的不一样"), detail: "读回 没有这一条，写入 28 字节" });
  });

  it("resolves global → project → session, and the task's next session inherits", async () => {
    const ws = store.addWorkspace({ name: "Alpha", path: project });
    const p0 = service.mcp.project(ws.id);
    expect(names(p0.entries)).toEqual({ "pixso-desktop": true, "shared-ok": true, "shared-new": false, figma: true, "amo-relay": false });
    expect(p0.entries.find((e) => e.name === "shared-new")?.note).toContain("还没批准");
    service.mcp.setGlobal({ choices: { figma: false } });
    const p1 = service.mcp.setProject(ws.id, { choices: { figma: true, "shared-new": true } });
    expect(p1.entries.find((e) => e.name === "figma")).toMatchObject({ on: true, inherited: false, choice: true });

    const task = store.createTask({ workspaceId: ws.id, title: "t" });
    const session = await service.tasks.startSession({ taskId: task.id, topicId: null }, ws, { profileId: "p-ds" });
    // Codex: no per-session choices (its app-server is shared).
    await expect(service.mcp.setSession(session.id, { choices: { figma: false } })).rejects.toThrow("Codex");

    // A DSH session (made in the store; this test has no DSH): choices on the session itself.
    const dsh = store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", runtime: "dsh", profileId: "p-ds", workspaceId: ws.id, title: "", status: "idle", runtimeRef: null, writer: "workbench" } as never);
    // The runtimes store the options (this test's Codex runtime does not know a DSH session).
    service.runtime.setOptions = async (id, options) => store.updateSession(id, { options });
    const after = await service.mcp.setSession(dsh.id, { choices: { figma: false, "pixso-desktop": false } });
    expect(names(after.entries)).toMatchObject({ figma: false, "pixso-desktop": false, "shared-new": true });
    expect(store.getSession(dsh.id)?.options.mcp).toEqual({ figma: false, "pixso-desktop": false });
    expect(service.mcp.inherited(task.id)).toEqual({ figma: false, "pixso-desktop": false });
    // null follows the level above again.
    await service.mcp.setSession(dsh.id, { choices: { "pixso-desktop": null } });
    expect(store.getSession(dsh.id)?.options.mcp).toEqual({ figma: false });
  });

  it("lets the agent that opens a session name its MCP servers, over what the task's sessions had (session_start's mcp, 2026-11-09)", async () => {
    const ws = store.addWorkspace({ name: "Alpha", path: project });
    const task = store.createTask({ workspaceId: ws.id, title: "t" });
    const dsh = store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", runtime: "dsh", profileId: "p-ds", workspaceId: ws.id, title: "", status: "idle", runtimeRef: null, writer: "workbench" } as never);
    service.runtime.setOptions = async (id, options) => store.updateSession(id, { options });
    await service.mcp.setSession(dsh.id, { choices: { figma: false, "pixso-desktop": false } });
    expect(service.mcp.chooseFor(ws.id, task.id, "dsh", undefined)).toBeUndefined();
    expect(service.mcp.chooseFor(ws.id, task.id, "dsh", { figma: true })).toEqual({ figma: true, "pixso-desktop": false });
    expect(() => service.mcp.chooseFor(ws.id, task.id, "dsh", { playwright: true })).toThrow("没有这个 MCP：playwright。这个项目能用的：pixso-desktop、shared-ok、shared-new、figma、amo-relay");
    expect(() => service.mcp.chooseFor(ws.id, task.id, "dsh", { amo: false })).toThrow("每个会话都带着");
    expect(() => service.mcp.chooseFor(ws.id, task.id, "dsh", { figma: "on" })).toThrow("true 或 false");
    expect(() => service.mcp.chooseFor(ws.id, task.id, "codex", { figma: true })).toThrow("Codex");
  });

  it("works out what each runtime starts with", () => {
    const ws = store.addWorkspace({ name: "Alpha", path: project });
    const img = service.mcp.create({ name: "img", spec: { command: "npx", env: { IMG_KEY: "sk-1" } } });
    service.mcp.setProject(ws.id, { choices: { "shared-new": true, figma: false } });
    // Claude in the person's own dir: their servers load natively; off ones are denied, .mcp.json ones approved.
    const native = service.mcp.launch({ workspaceId: ws.id }, true);
    expect(native.strict).toBe(false);
    expect(native.explicit).toEqual({ img: { type: "stdio", command: "npx", env: { IMG_KEY: "sk-1" } } });
    // 「claude.ai Claude Docs」 (off by default, 2026-11-26) is denied before any Claude session reported it.
    expect(native.deny.sort()).toEqual(["amo-relay", "claude.ai Claude Docs", "figma"]);
    expect(native.enableJson.sort()).toEqual(["shared-new", "shared-ok"]);
    // Elsewhere (DSH, another account's dir): everything that is on, passed explicitly; strict.
    const explicit = service.mcp.launch({ workspaceId: ws.id, mcp: { img: false } }, false);
    expect(explicit.strict).toBe(true);
    expect(Object.keys(explicit.explicit).sort()).toEqual(["pixso-desktop", "shared-new", "shared-ok"]);
    // 加载本机 off: only Studio's, strict even natively.
    service.mcp.setGlobal({ loadLocal: false });
    expect(service.mcp.launch({ workspaceId: ws.id }, true)).toEqual({ explicit: { img: { type: "stdio", command: "npx", env: { IMG_KEY: "sk-1" } } }, deny: [], enableJson: [], strict: true });
    expect(service.mcp.state().entries.map((e) => e.name)).toEqual(["img"]);
    // Codex: Studio's servers that are on globally.
    expect(Object.keys(service.mcp.codexServers())).toEqual(["img"]);
    service.mcp.update(img.id, { on: false });
    expect(service.mcp.codexServers()).toEqual({});
  });

  it("keeps the statuses Claude sessions report and lists servers only seen there", () => {
    service.mcp.noteStatus("s1", [
      { name: "figma", status: "needs-auth", source: "user" },
      { name: "plugin:github", status: "connected", source: "plugin" },
      { name: "amo", status: "connected", source: "sdk" },
      { name: "claude.ai Claude Docs", status: "connected", source: "claudeai" },
    ]);
    const entries = service.mcp.state().entries;
    expect(entries.find((e) => e.name === "figma")?.status?.status).toBe("needs-auth");
    expect(entries.find((e) => e.name === "plugin:github")).toMatchObject({ source: "seen", on: true });
    expect(entries.some((e) => e.name === "amo")).toBe(false);
    // The claude.ai docs connector (2026-11-26): off unless turned on, and a Claude session in the person's own config
    // dir is started with it denied.
    expect(entries.find((e) => e.name === "claude.ai Claude Docs")).toMatchObject({ source: "seen", on: false });
    expect(entries.find((e) => e.name === "claude.ai Claude Docs")?.note).toContain("默认不启用");
    const ws = store.addWorkspace({ name: "Alpha", path: project });
    expect(service.mcp.launch({ workspaceId: ws.id }, true).deny).toContain("claude.ai Claude Docs");
    service.mcp.setGlobal({ choices: { "claude.ai Claude Docs": true } });
    expect(service.mcp.launch({ workspaceId: ws.id }, true).deny).not.toContain("claude.ai Claude Docs");
  });

  it("denies a server that is off by default before any Claude session reported it, unless a choice turns it on (2026-11-26)", () => {
    const ws = store.addWorkspace({ name: "Alpha", path: project });
    expect(service.mcp.state().entries.some((e) => e.name === "claude.ai Claude Docs")).toBe(false);
    expect(service.mcp.launch({ workspaceId: ws.id }, true).deny).toContain("claude.ai Claude Docs");
    // Not in a process that is given only what Studio passes.
    expect(service.mcp.launch({ workspaceId: ws.id }, false).deny).toEqual([]);
    expect(service.mcp.launch({ workspaceId: ws.id, mcp: { "claude.ai Claude Docs": true } }, true).deny).not.toContain("claude.ai Claude Docs");
  });
});

describe("Codex gets Studio's servers when its app-server starts", () => {
  it("passes them by -c, secrets in the env and kept from the agent's commands", () => {
    const spec = codexServerSpec(PROFILES[0]!, PROFILES, new StaticCredentialReader({}), {
      providers: { "amo-ds": { name: "DS", baseUrl: "http://x", wireApi: "responses", envKey: "DS_KEY" } } as never,
      extraMcp: { img: { type: "stdio", command: "npx", args: ["-y", "img"], env: { IMG_KEY: "sk-1", PATH: "C:/bin" } }, web: { type: "http", url: "https://w/mcp", headers: { Authorization: "Bearer t" } }, old: { type: "sse", url: "https://s" } },
      baseEnv: { PATH: "C:/Windows" },
    });
    const args = spec.configArgs.join(" ");
    expect(args).toContain('mcp_servers.img.command="npx"');
    expect(args).toContain('mcp_servers.img.args=["-y","img"]');
    expect(args).toContain('mcp_servers.img.env_vars=["IMG_KEY"]');
    expect(args).toContain('mcp_servers.img.env.PATH="C:/bin"');
    expect(args).toContain('mcp_servers.web.env_http_headers={"Authorization"="AMO_STUDIO_MCP_H0"}');
    expect(args).not.toContain("sk-1");
    expect(args).not.toContain("Bearer t");
    expect(args).not.toContain("mcp_servers.old");
    expect(spec.env).toMatchObject({ IMG_KEY: "sk-1", AMO_STUDIO_MCP_H0: "Bearer t" });
    expect(args).toMatch(/shell_environment_policy\.exclude=\[[^\]]*"IMG_KEY"[^\]]*\]/);
    expect(args).toMatch(/shell_environment_policy\.exclude=\[[^\]]*"AMO_STUDIO_MCP_H0"[^\]]*\]/);
  });
});
