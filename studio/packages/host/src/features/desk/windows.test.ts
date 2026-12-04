import { mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HostEvent, ModelProfile, Session, Workspace } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { amoToolsFor } from "../../mcp/tools.js";
import { listedNames } from "../../mcp/amo-mcp.js";
import { textOf } from "../../mcp/tool-kit.js";
import { askWindows, readHtmlAnywhere, windowAck } from "./windows.js";
import { writeSquads } from "../../core/squads.js";

// 工作台窗口 (R3-6, 2026-12-03, plans/done/desk-windows.md): an HTML file anywhere on this computer, read-only, for a window
// to show; and (第 3 批) the `window` tool group: a session asks, the workbench acks.

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-deskwin-"));
});
afterEach(async () => {
  await removeTempDir(root);
});

describe("desk windows: HTML anywhere", () => {
  it("reads an absolute .html; nothing again while its mtime is the one the window has", () => {
    const file = join(root, "报告", "周报.HTML");
    mkdirSync(join(root, "报告"));
    writeFileSync(file, "<title>周报</title><p>hi</p>");
    const first = readHtmlAnywhere(file);
    expect(first.text).toContain("<p>hi</p>");
    expect(first.mtime).toBe(statSync(file).mtimeMs);
    expect(readHtmlAnywhere(file, String(first.mtime)).text).toBeNull();
    expect(readHtmlAnywhere(file, "123").text).toContain("hi");
  });

  it("refuses what is not an absolute path to an HTML file that is there and not too big", () => {
    writeFileSync(join(root, "a.txt"), "x");
    writeFileSync(join(root, "big.html"), "x".repeat(2 * 1024 * 1024 + 1));
    expect(() => readHtmlAnywhere("a.html")).toThrow("绝对路径");
    expect(() => readHtmlAnywhere(join(root, "a.txt"))).toThrow(".html");
    expect(() => readHtmlAnywhere(join(root, "gone.html"))).toThrow("这个文件不在了");
    expect(() => readHtmlAnywhere(join(root, "big.html"))).toThrow("太大");
    expect(() => readHtmlAnywhere(undefined)).toThrow("path");
  });
});

describe("desk windows: the window tool group", () => {
  const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];
  let store: Store;
  let servers: FakeServers;
  let service: HostService;
  let alpha: Workspace;
  let caller: Session;
  let asked: Extract<HostEvent, { type: "desk.window" }>[];
  /** What the workbench answers each desk.window (null: no workbench, no ack). */
  let answer: ((e: Extract<HostEvent, { type: "desk.window" }>) => { ok: boolean; value?: unknown; error?: string }) | null;

  beforeEach(() => {
    process.env.AMO_STUDIO_DESK_DIR = join(root, "AMO 工作台");
    store = new Store(join(root, "studio.db"));
    servers = new FakeServers(PROFILES);
    service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
    mkdirSync(join(root, "alpha", "out"), { recursive: true });
    writeFileSync(join(root, "alpha", "out", "report.html"), "<p>周报</p>");
    alpha = store.addWorkspace({ path: join(root, "alpha"), name: "alpha" });
    const task = store.createTask({ title: "周报", workspaceId: alpha.id });
    caller = store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "p-ds", workspaceId: alpha.id, title: "写周报", status: "idle", writer: "workbench", runtimeRef: null });
    asked = [];
    answer = (e) => ({ ok: true, value: e.op === "list" ? [] : { id: "report", reused: false, opened: true } });
    service.on("event", (e: HostEvent) => {
      if (e.type !== "desk.window") return;
      asked.push(e);
      const a = answer?.(e);
      if (a) setTimeout(() => windowAck({ request: e.request, ...a }), 5);
    });
    service.config.updateSettings({ experimentalFeatures: ["desk"] });
  });
  afterEach(async () => {
    service.desk.close();
    delete process.env.AMO_STUDIO_DESK_DIR;
    await servers.close();
    store.close();
  });

  const tool = (name: string) => amoToolsFor(service, { sessionId: caller.id }).find((t) => t.name === name)!;
  const run = async (name: string, args: Record<string, unknown>) => {
    const r = await tool(name).run(args);
    return { error: !!r.isError, text: textOf(r.content[0]!) };
  };

  it("window_open: the path from the caller's project, told to the workbench, answered with what it acked", async () => {
    const r = await run("window_open", { path: "out/report.html", id: "report", pin: true, controls: ["pin"], focus: true });
    expect(r.error).toBe(false);
    expect(JSON.parse(r.text)).toEqual({ id: "report", reused: false, opened: true });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ op: "open", focus: true, by: { session: caller.id, name: "写周报" }, spec: { id: "report", path: join(root, "alpha", "out", "report.html"), pin: true, controls: ["pin"] } });
    expect(asked[0]!.spec).not.toHaveProperty("focus");
    // A session's conversation; window_list and window_close go the same way.
    expect((await run("window_open", { session: caller.id })).error).toBe(false);
    expect(asked[1]!.spec).toEqual({ session: caller.id });
    expect(JSON.parse((await run("window_list", {})).text)).toEqual({ windows: [] });
    await run("window_close", { id: "report" });
    expect(asked.map((e) => e.op)).toEqual(["open", "open", "list", "close"]);
    expect(asked[3]!.id).toBe("report");
  });

  it("trust (R3-17): only the 调度 and a 领队 give it; anyone else is refused before the workbench is asked", async () => {
    const r = await run("window_open", { path: "out/report.html", trust: true });
    expect(r.error).toBe(true);
    expect(r.text).toContain("只有调度、领队能给窗口 trust");
    expect(asked).toEqual([]);
    // Without it, the window opens as before (its page gets the restricted amo, the workbench's part).
    await run("window_open", { path: "out/report.html" });
    expect(asked[0]!.spec).not.toHaveProperty("trust");

    // The 调度: a session of the 工作台主控 task.
    const info = await service.desk.setup();
    const deskTask = store.createTask({ title: "工作台主控", workspaceId: info.workspaceId! });
    const dispatch = store.createSession({ taskId: deskTask.id, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "p-ds", workspaceId: info.workspaceId!, title: "调度", status: "idle", writer: "workbench", runtimeRef: null });
    service.desk.markTask({ taskId: deskTask.id });
    const path = join(root, "alpha", "out", "report.html");
    const asDispatch = await amoToolsFor(service, { sessionId: dispatch.id }).find((t) => t.name === "window_open")!.run({ path, trust: true });
    expect(asDispatch.isError).toBeFalsy();
    expect(asked.at(-1)!.spec).toMatchObject({ path, trust: true });
    // A 小队's 领队 (the caller made one), and not once its 小队 ended.
    expect(service.desk.mayTrustWindows(caller.id)).toBe(false);
    const squad = { id: "sq-1", name: "AMO 维护", template: "小队模板/AMO 维护.md", mode: "semi" as const, grants: [], groups: [], leadSessionId: caller.id, leadText: "", memberText: {}, area: null, reports: "", createdAt: new Date().toISOString(), endedAt: null };
    writeSquads(store, [squad]);
    expect(service.desk.mayTrustWindows(caller.id)).toBe(true);
    expect((await run("window_open", { path: "out/report.html", trust: true })).error).toBe(false);
    expect(asked.at(-1)!.spec).toMatchObject({ trust: true });
    writeSquads(store, [{ ...squad, endedAt: new Date().toISOString() }]);
    expect(service.desk.mayTrustWindows(caller.id)).toBe(false);
  });

  it("says the shell's refusal, and that nothing showed when no workbench acks within the wait", async () => {
    answer = () => ({ ok: false, error: "窗口开得太多了（最多 12 个）" });
    expect(await run("window_open", { path: join(root, "alpha", "out", "report.html") })).toEqual({ error: true, text: "窗口开得太多了（最多 12 个）" });
    answer = null;
    await expect(askWindows(service, caller.id, "list", {}, 50)).rejects.toThrow("AMO 界面没开着，窗口没弹出来");
    // A late ack is ignored.
    expect(windowAck({ request: asked.at(-1)!.request, ok: true })).toBeNull();
  });

  it("refuses before asking: not an HTML there, no such session, an archived one, both or neither, 工作台 off", async () => {
    writeFileSync(join(root, "alpha", "notes.txt"), "x");
    expect((await run("window_open", { path: "notes.txt" })).text).toContain(".html");
    expect((await run("window_open", { path: "out/gone.html" })).text).toContain("这个文件不在了");
    expect((await run("window_open", { session: "s-nope" })).text).toContain("没有这个会话");
    const old = store.createSession({ taskId: caller.taskId, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "p-ds", workspaceId: alpha.id, title: "旧的", status: "idle", writer: "workbench", runtimeRef: null });
    store.archiveSubtree(old.id);
    expect((await run("window_open", { session: old.id })).text).toContain("这个会话归档了：旧的");
    expect((await run("window_open", {})).text).toContain("只给一个");
    expect((await run("window_open", { path: "out/report.html", session: caller.id })).text).toContain("只给一个");
    service.config.updateSettings({ experimentalFeatures: [] });
    expect((await run("window_open", { path: "out/report.html" })).text).toContain("测试功能「工作台」没开");
    expect((await run("window_list", {})).text).toContain("测试功能「工作台」没开");
    expect(asked).toEqual([]);
  });

  it("is listed to nobody until loaded with amo_tools", async () => {
    expect(listedNames(service, caller.id)).not.toContain("window_open");
    await tool("amo_tools").run({ load: ["window"] });
    expect(listedNames(service, caller.id)).toEqual(expect.arrayContaining(["window_open", "window_close", "window_list"]));
  });
});
