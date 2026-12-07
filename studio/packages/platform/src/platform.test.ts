import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Protector } from "@amo-studio/account";
import { listenInStudioRange, removeTempDir, standInPort, startFakePlatformServer, type FakePlatformServer } from "@amo-studio/testkit";
import { PlatformClient } from "./client.js";
import { planLaunch, type LaunchSpec } from "./launch.js";
import { trayMenu } from "./tray.js";
import { FOCUS_RECHECK_MS, Platform, type PlatformOptions } from "./platform.js";
import { channelFromArgs } from "./settings.js";
import { sessionCount, stopStudio, studioHealth, studioRestart, parseProcesses, runningProcesses, waitForExit, type ProcessInfo, type StudioStop } from "./system.js";

const fake: Protector = { protect: async (t) => Buffer.from(t).toString("base64"), unprotect: async (d) => Buffer.from(d, "base64").toString() };

let server: FakePlatformServer;
let root = "";
beforeAll(async () => {
  server = await startFakePlatformServer({ users: { 小王: "secret" } });
  server.publish("studio", "0.9.0", { "AMO Studio.exe": "studio 0.9.0", "resources/app.asar": "a" }, { name: "AMO Studio", exe: "AMO Studio.exe", notes: "- 第一版" });
  server.publish("reviewer", "0.9.0", { "AMO Reviewer.exe": "reviewer" }, { name: "AMO Reviewer", exe: "AMO Reviewer.exe" });
  server.publish("platform", "0.9.0", { "AMO Platform.exe": "p" }, { exe: "AMO Platform.exe" });
});
afterAll(() => server.close());
afterEach(() => root && removeTempDir(root));

function make(options: { argv?: string[]; running?: string[]; extra?: Partial<PlatformOptions> } = {}) {
  root = mkdtempSync(join(tmpdir(), "amo-platform-"));
  const env = { AMO_HOME: join(root, "roaming"), AMO_LOCAL_HOME: join(root, "local"), PATH: process.env.PATH, ELECTRON_RUN_AS_NODE: "1", AMO_STUDIO_DATA_DIR: "X:\\inherited" };
  const launched: LaunchSpec[] = [];
  const picks: string[] = [];
  const running = options.running ?? [];
  const platform = new Platform({
    env,
    argv: options.argv ?? [],
    version: "0.9.0",
    testMode: true,
    protector: fake,
    shell: { pickFolder: async () => picks.shift() ?? null, openPath: async () => undefined, setOpenAtLogin: () => undefined },
    runningPaths: async () => running,
    launch: async (spec) => void launched.push(spec),
    rootDrive: async () => "local",
    ...options.extra,
  });
  return { platform, env, launched, picks, running };
}

describe("Platform", () => {
  it("logs in, lists the channel's tools (not the platform itself), installs and opens; Studio only with its data dir", async () => {
    const { platform, launched, picks, env } = make();
    await platform.init();
    expect(platform.view().account).toBeNull();
    await platform.login(server.url, "小王", "wrong");
    expect(platform.view().loginError).toBe("名字或密码不对");
    await platform.login(server.url, "小王", "secret");
    const v = platform.view();
    expect(v.account).toEqual({ server: server.url, name: "小王" });
    expect(v.connection.state).toBe("online");
    expect(v.tools.map((t) => [t.id, t.available, t.installed])).toEqual([
      ["studio", "0.9.0", null],
      ["reviewer", "0.9.0", null],
    ]);
    expect(v.tools[0]!.notes).toBe("- 第一版");

    await platform.install("studio");
    expect(platform.view().tools[0]).toMatchObject({ installed: "0.9.0", task: null, result: { tone: "ok", text: "已装好 0.9.0" } });
    expect(platform.view().tools[1]!.hint).toContain("Studio 里已经带了");
    expect(platform.installedTools()).toEqual([{ id: "studio", name: "AMO Studio" }]);

    // No data dir yet: not started, and the page is told to go to 目录.
    expect(await platform.open("studio")).toMatchObject({ ok: false, reason: "need-studio-dir" });
    expect(launched).toEqual([]);
    // A data dir inside the installed programs is refused.
    picks.push(join(root, "local", "apps", "studio", "data"));
    await platform.pickStudioDataDir();
    expect(platform.view().dirs.studioData).toBeNull();
    expect(platform.view().tools[0]!.result?.text).toContain("不能放在工具的安装文件夹里");
    const data = join(root, "studio-data");
    picks.push(data);
    await platform.pickStudioDataDir();
    expect(platform.view().dirs.studioData).toBe(data);
    expect(JSON.parse(readFileSync(join(env.AMO_HOME, "platform.json"), "utf8"))).toMatchObject({ studioDataDir: data, server: server.url, lastName: "小王" });

    expect(await platform.open("studio")).toEqual({ ok: true });
    expect(launched[0]!.file).toMatch(/\\0\.9\.0\\AMO Studio\.exe$/);
    expect(launched[0]!.env.AMO_STUDIO_DATA_DIR).toBe(data);
    expect(launched[0]!.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it("asked again with an answer in hand: in the background (never 正在连接); coming forward asks the server only after a minute (2026-10-30)", async () => {
    const { platform } = make();
    await platform.init();
    await platform.login(server.url, "小王", "secret");
    const states: string[] = [];
    platform.onChange((v) => states.push(v.connection.state));
    const asked = () => server.requests.filter((r) => r.includes("/channels")).length;
    const before = asked();
    await platform.refresh();
    expect(asked()).toBe(before + 1);
    expect(states).not.toContain("checking");
    // Coming forward right after: what runs is read again, the server is not asked.
    await platform.refresh({ focus: true });
    expect(asked()).toBe(before + 1);
    expect(platform.view().connection.state).toBe("online");
    // A minute on, it is.
    (platform as unknown as { lastServerCheck: number }).lastServerCheck -= FOCUS_RECHECK_MS + 1;
    await platform.refresh({ focus: true });
    expect(asked()).toBe(before + 2);
    expect(states).not.toContain("checking");
  });

  it("an update while the tool runs is installed all the same and says it takes effect next time", async () => {
    const { platform, running } = make();
    await platform.init();
    await platform.login(server.url, "小王", "secret");
    await platform.install("reviewer");
    running.push(join(root, "local", "apps", "reviewer", "0.9.0", "AMO Reviewer.exe"));
    server.publish("reviewer", "0.9.1", { "AMO Reviewer.exe": "reviewer 2" }, { name: "AMO Reviewer", exe: "AMO Reviewer.exe", notes: "改了一点" });
    await platform.refresh();
    const r = platform.view().tools.find((t) => t.id === "reviewer")!;
    expect(r).toMatchObject({ installed: "0.9.0", available: "0.9.1", notes: "改了一点", running: true });
    await platform.install("reviewer");
    expect(platform.view().tools.find((t) => t.id === "reviewer")!).toMatchObject({ installed: "0.9.1", rollbackTo: "0.9.0", result: { text: "已更新到 0.9.1，AMO Reviewer 正在运行，下次打开生效" } });
    await platform.uninstall("reviewer");
    expect(platform.view().tools.find((t) => t.id === "reviewer")!.result).toEqual({ tone: "error", text: "AMO Reviewer 正在运行，先关掉它再卸载。" });
    server.setChannel("stable", "reviewer", "0.9.0");
  });

  it("更新记录: the channel's history with the versions here marked; before history only the notes known; offline what is installed (2026-11-06)", async () => {
    const { platform } = make();
    await platform.init();
    await platform.login(server.url, "小王", "secret");
    // Published before 2026-11-06: no history, only the notes of the versions this machine knows.
    server.publish("notes", "0.9.0", { "AMO Notes.exe": "n0" }, { name: "AMO Notes", exe: "AMO Notes.exe", notes: "- 零" });
    await platform.refresh();
    await platform.install("notes");
    server.publish("notes", "0.9.1", { "AMO Notes.exe": "n1" }, { name: "AMO Notes", exe: "AMO Notes.exe", notes: "- 一" });
    await platform.refresh();
    let log = await platform.changelog("notes");
    expect(log).toMatchObject({ tool: "notes", name: "AMO 便签", installed: "0.9.0", available: "0.9.1", running: null, channel: "stable", source: "partial", offline: false });
    expect(log.entries).toEqual([
      { version: "0.9.1", date: null, notes: "- 一", installed: false, available: true, coming: true },
      { version: "0.9.0", date: null, notes: "- 零", installed: true, available: false, coming: false },
    ]);
    // Published with history: every version up to the channel's, the ones between here and there to come.
    const history = (n: number) => [3, 2, 1, 0].filter((i) => i <= n).map((i) => ({ version: `0.9.${i}`, date: `2026-11-0${i + 1}`, notes: `- 第 ${i} 版` }));
    server.publish("notes", "0.9.3", { "AMO Notes.exe": "n3" }, { name: "AMO Notes", exe: "AMO Notes.exe", notes: "- 第 3 版", history: history(3) });
    await platform.refresh();
    log = await platform.changelog("notes");
    expect(log.source).toBe("full");
    expect(log.entries.map((e) => [e.version, e.date, e.installed, e.available, e.coming])).toEqual([
      ["0.9.3", "2026-11-04", false, true, true],
      ["0.9.2", "2026-11-03", false, false, true],
      ["0.9.1", "2026-11-02", false, false, true],
      ["0.9.0", "2026-11-01", true, false, false],
    ]);
    // Offline: what the installed versions' manifests carry (kept here), the channel's not asked.
    await platform.install("notes");
    server.revokeKeys();
    (platform as unknown as { connection: { state: string } }).connection.state = "offline";
    log = await platform.changelog("notes");
    expect(log).toMatchObject({ installed: "0.9.3", offline: true, source: "full" });
    expect(log.entries.map((e) => e.version)).toEqual(["0.9.3", "0.9.2", "0.9.1", "0.9.0"]);
    expect(log.entries.some((e) => e.coming)).toBe(false);
    // The platform's own: the version running when nothing is installed under apps\platform.
    expect(await platform.changelog("platform")).toMatchObject({ tool: "platform", name: "AMO 平台", installed: "0.9.0", running: null });
    await expect(platform.changelog("../studio")).rejects.toThrow(/没有这个工具/);
    server.setChannel("stable", "notes", null);
    server.setChannel("test", "notes", null);
  });

  it("registers: the server check, errors back to the form (not loginError), then logged in with the tools listed", async () => {
    const { platform, env } = make();
    await platform.init();
    expect(await platform.serverInfo(server.url.replace("http://", ""))).toEqual({ ok: true, name: "AMO 中转", invite: false });
    expect(await platform.serverInfo("127.0.0.1:1")).toMatchObject({ ok: false, message: expect.stringContaining("连不上 127.0.0.1:1") });
    expect(await platform.register({ server: server.url, name: "小王", password: "abcd", role: "" })).toEqual({ ok: false, code: "conflict", message: "名字「小王」已经有人用了" });
    expect(platform.view()).toMatchObject({ account: null, loginError: null, loggingIn: false });
    expect(await platform.register({ server: server.url, name: "小周", password: "abcd", role: "策划" })).toEqual({ ok: true });
    const v = platform.view();
    expect(v).toMatchObject({ account: { server: server.url, name: "小周" }, loginError: null, loggingIn: false, connection: { state: "online" } });
    expect(v.tools.map((t) => t.id)).toEqual(["studio", "reviewer"]);
    expect(JSON.parse(readFileSync(join(env.AMO_HOME, "platform.json"), "utf8"))).toMatchObject({ server: server.url, recentServers: [server.url], lastName: "小周" });
    expect(server.members()["小周"]).toEqual({ password: "abcd", role: "策划" });
  });

  it("账号: the profile comes with the login, 保存 changes it on the server, a refused change comes back to the page; logged out, it is gone", async () => {
    const { platform } = make();
    await platform.init();
    expect(platform.view().profile).toEqual({ state: "idle", data: null, message: null });
    expect(await platform.register({ server: server.url, name: "小吴", password: "abcd", role: "策划" })).toEqual({ ok: true });
    expect(platform.view().profile).toEqual({ state: "ready", data: { service: "AMO 中转", role: "策划", nick: "", avatar: null }, message: null });
    const png = "data:image/png;base64,iVBORw0KGgo=";
    expect(await platform.saveProfile({ nick: " 吴吴 ", avatar: png, role: "策划 · 数值" })).toEqual({ ok: true });
    expect(server.profile("小吴")).toEqual({ role: "策划 · 数值", nick: "吴吴", avatar: png });
    expect(platform.view().profile.data).toEqual({ service: "AMO 中转", role: "策划 · 数值", nick: "吴吴", avatar: png });
    expect(await platform.saveProfile({ nick: "x".repeat(40) })).toEqual({ ok: false, message: "昵称 太长（最多 32 字）" });
    expect(platform.view().account).not.toBeNull();
    // Someone changed it elsewhere: 账号 reads it again.
    await fetch(`${server.url}/api/login`, { method: "POST", body: JSON.stringify({ name: "小吴", password: "abcd" }) })
      .then((r) => r.json() as Promise<{ key: string }>)
      .then(({ key }) => fetch(`${server.url}/api/me`, { method: "PATCH", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ avatar: null }) }));
    await platform.loadProfile();
    expect(platform.view().profile.data?.avatar).toBeNull();
    await platform.logout();
    expect(platform.view().profile).toEqual({ state: "idle", data: null, message: null });
    expect(await platform.saveProfile({ nick: "a" })).toEqual({ ok: false, message: "还没登录" });
  });

  it("--channel test wins over the setting; a key the server no longer takes goes back to the login page", async () => {
    server.publish("studio", "0.9.5", { "AMO Studio.exe": "studio 0.9.5" }, { exe: "AMO Studio.exe", channel: "test" });
    const { platform } = make({ argv: ["electron", ".", "--channel", "test"] });
    await platform.init();
    await platform.login(server.url, "小王", "secret");
    expect(platform.view()).toMatchObject({ channel: "test", channelFromArgs: true });
    expect(platform.view().tools[0]!.available).toBe("0.9.5");
    await platform.setChannel("stable");
    expect(platform.view().channel).toBe("test");
    server.revokeKeys();
    await platform.refresh();
    expect(platform.view()).toMatchObject({ account: null, loginError: "登录已失效，请重新登录。" });
    server.setChannel("test", "studio", "0.9.0");
  });

  // Last in this group: the published relay stays on the fake server.
  it("AMO 中转 is a tool like the others (2026-10-28): listed after Studio, installed, opened with the team server's address", async () => {
    server.publish("relay", "0.9.0", { "AMO Relay.exe": "relay 0.9.0", "resources/app/package.json": "{}" }, { name: "AMO Relay", exe: "AMO Relay.exe", notes: "- 从平台发布" });
    const { platform, launched, running } = make();
    await platform.init();
    await platform.login(server.url, "小王", "secret");
    expect(platform.view().tools.map((t) => [t.id, t.name])).toEqual([
      ["studio", "AMO Studio"],
      ["relay", "AMO 中转"],
      ["reviewer", "AMO Reviewer（独立版）"],
    ]);
    const relay = () => platform.view().tools.find((t) => t.id === "relay")!;
    expect(relay()).toMatchObject({ available: "0.9.0", installed: null, notes: "- 从平台发布", hint: null });
    expect(relay().desc).toContain("桌面程序在这里更新");
    await platform.install("relay");
    expect(relay()).toMatchObject({ installed: "0.9.0", result: { tone: "ok", text: "已装好 0.9.0" } });
    expect(platform.installedTools()).toEqual([{ id: "relay", name: "AMO 中转" }]);
    expect(await platform.open("relay")).toEqual({ ok: true });
    expect(launched[0]!.file).toMatch(/\\relay\\0\.9\.0\\AMO Relay\.exe$/);
    expect(launched[0]!.args).toEqual(["--server", server.url, "--amo-tray=platform"]);
    expect(launched[0]!.env.AMO_STUDIO_DATA_DIR).toBeUndefined();
    // 关闭 (2026-10-29): the same exe, asked to quit; the tray has its part.
    expect(await platform.close("relay")).toEqual({ ok: true });
    expect(launched[1]!.args).toEqual(["--server", server.url, "--amo-tray=platform", "--amo-quit"]);
    // A running relay older than 0.9.2 does not know --amo-quit (it would only come to the front): said, not started.
    running.push(launched[0]!.file);
    expect(await platform.close("relay")).toMatchObject({ ok: false, message: expect.stringContaining("是 0.9.0 打开的，这个版本还不认识平台的「关闭」") });
    expect(launched).toHaveLength(2);
    running.length = 0;
    expect(trayMenu(platform.trayState()).map((i) => (i.kind === "separator" ? "—" : i.label))).toEqual(["AMO 中转", "打开中转", "退出中转", "—", "AMO 平台", "打开 AMO 平台", "退出平台"]);
    // 便签 with neither its own install nor Studio: nothing to start it with.
    expect(platform.notesAvailable()).toBe(false);
    expect(await platform.toggleNotes()).toMatchObject({ ok: false, reason: "not-installed" });
  });

  // 2026-11-04 (the user: 关闭 and 重启 slow): running.ts's layers — the tool's own running.json, what the platform
  // started — before asking Windows. Uses the relay published above.
  it("正在运行 and 关闭 go by what the tool says of itself and what the platform started; Windows only for the rest", async () => {
    let scans = 0;
    let list: ProcessInfo[] = [];
    let exited: (left: number[]) => void = () => undefined;
    const { platform, env } = make({
      extra: {
        processes: async () => (scans++, list),
        launch: async () => process.pid,
        waitForExit: () => new Promise<number[]>((r) => (exited = r)),
      },
    });
    const home = join(root, "relay-home");
    Object.assign(env, { AMO_RELAY_HOME: home });
    await platform.init();
    await platform.login(server.url, "小王", "secret");
    await platform.install("relay");
    const relay = () => platform.view().tools.find((t) => t.id === "relay")!;
    const dir = platform.installer.toolDir("relay");
    mkdirSync(home, { recursive: true });
    const say = (version: string) => writeFileSync(join(home, "running.json"), JSON.stringify({ pid: process.pid, exe: join(dir, version, "AMO Relay.exe") }));

    // Said by the relay itself: running, and 关闭 asks Windows nothing; 正在关闭… until the process is gone.
    say("0.9.5");
    await platform.refresh();
    expect(relay().running).toBe(true);
    scans = 0;
    expect(await platform.close("relay")).toEqual({ ok: true });
    expect(scans).toBe(0);
    expect(relay().result).toEqual({ tone: "busy", text: "正在关闭…" });
    rmSync(join(home, "running.json"));
    exited([]);
    await new Promise((r) => setTimeout(r, 20));
    expect(relay()).toMatchObject({ running: false, result: null });

    // An older relay it says of itself is refused as before, still without asking Windows.
    say("0.9.0");
    scans = 0;
    expect(await platform.close("relay")).toMatchObject({ ok: false, message: expect.stringContaining("是 0.9.0 打开的") });
    expect(scans).toBe(0);
    rmSync(join(home, "running.json"));

    // Started by the platform (layer 2): 正在运行 at once, remembered in launched.json.
    expect(await platform.open("relay")).toEqual({ ok: true });
    expect(relay().running).toBe(true);
    expect(JSON.parse(readFileSync(join(env.AMO_HOME, "launched.json"), "utf8")).relay).toEqual([{ pid: process.pid, exe: expect.stringMatching(/\\relay\\0\.9\.0\\AMO Relay\.exe$/) }]);
    // Its pid is another program's by now (R4-4, 2026-12-07; here this test's process): not running, and 关闭 does not
    // wait for that program. The program itself, also elevated (Windows tells no path then), counts; in the same list
    // from another folder it does not.
    const started = (JSON.parse(readFileSync(join(env.AMO_HOME, "launched.json"), "utf8")) as { relay: Array<{ exe: string }> }).relay[0]!.exe;
    for (const [name, path, runs] of [["node.exe", process.execPath, false], ["AMO Relay.exe", null, true], ["svchost.exe", null, false], ["AMO Relay.exe", started, true], ["AMO Relay.exe", join(root, "elsewhere", "AMO Relay.exe"), false]] as const) {
      list = [{ pid: process.pid, name, path, started: null }];
      await platform.refresh();
      expect([name, path, relay().running]).toEqual([name, path, runs]);
    }
    expect(await platform.close("relay")).toEqual({ ok: true });
    expect(relay().result).toBeNull();
    list = [];
    // A record outside the tool's folder (a relay unpacked by hand, Studio from the sources) does not count.
    writeFileSync(join(env.AMO_HOME, "launched.json"), "{}");
    writeFileSync(join(home, "running.json"), JSON.stringify({ pid: process.pid, exe: join(root, "elsewhere", "AMO Relay.exe") }));
    await platform.refresh();
    expect(relay().running).toBe(false);
  });
});

describe("launch and the machine", () => {
  it("the running processes: pid, name and path of each; one Windows tells no path of has none", async () => {
    expect(parseProcesses("4||System|\r\n812|2026-12-07T10:00:00.0000000Z|AMO 中转.exe|D:\\工具\\AMO 中转.exe\r\n\r\nnoise\r\n")).toEqual([{ pid: 4, name: "System", path: null, started: null }, { pid: 812, name: "AMO 中转.exe", path: "D:\\工具\\AMO 中转.exe", started: Date.parse("2026-12-07T10:00:00.000Z") }]);
    if (process.platform !== "win32") return;
    const own = (await runningProcesses()).find((p) => p.pid === process.pid);
    expect(own).toEqual({ pid: process.pid, name: "node.exe", path: expect.stringMatching(/\\node\.exe$/i), started: expect.any(Number) });
    expect(Math.abs(own!.started! - performance.timeOrigin)).toBeLessThan(10_000);
  }, 30_000);

  it("plans a start: the real version folder, Studio's data dir, the platform's own variables dropped", () => {
    root = mkdtempSync(join(tmpdir(), "amo-platform-launch-"));
    mkdirSync(join(root, "1.0.0"));
    writeFileSync(join(root, "1.0.0", "Tool.exe"), "");
    const entry = { dir: join(root, "1.0.0"), exe: "Tool.exe" };
    expect(planLaunch("studio", entry, { studioDataDir: null, env: {} })).toMatchObject({ ok: false, reason: "need-studio-dir" });
    expect(planLaunch("notes", undefined, { studioDataDir: null, env: {}, name: "AMO 便签" })).toMatchObject({ ok: false, message: "AMO 便签 还没装。" });
    expect(planLaunch("notes", { ...entry, exe: "Gone.exe" }, { studioDataDir: null, env: {} })).toMatchObject({ ok: false, reason: "not-installed" });
    const p = planLaunch("notes", entry, { studioDataDir: "D:\\d", env: { PATH: "x", AMO_PLATFORM_TEST: "1", CLAUDECODE: "1" } });
    // Every tool leaves the tray to the platform (2026-10-29); what the tray or a card asks comes after.
    expect(p).toMatchObject({ ok: true, spec: { file: join(root, "1.0.0", "Tool.exe"), cwd: join(root, "1.0.0"), args: ["--amo-tray=platform"], env: { PATH: "x" } } });
    expect(planLaunch("notes", entry, { studioDataDir: null, env: {}, args: ["--amo-quit"] })).toMatchObject({ ok: true, spec: { args: ["--amo-tray=platform", "--amo-quit"] } });
    // Only AMO 中转 is handed the server (it fills in its address the first time); without a login, nothing.
    expect(planLaunch("notes", entry, { studioDataDir: null, env: {}, server: "http://s:1" })).toMatchObject({ ok: true, spec: { args: ["--amo-tray=platform"] } });
    expect(planLaunch("relay", entry, { studioDataDir: null, env: {}, server: "http://s:1" })).toMatchObject({ ok: true, spec: { args: ["--server", "http://s:1", "--amo-tray=platform"] } });
    expect(planLaunch("relay", entry, { studioDataDir: null, env: {}, server: null })).toMatchObject({ ok: true, spec: { args: ["--amo-tray=platform"] } });
    expect(channelFromArgs(["--channel=test"])).toBe("test");
    expect(channelFromArgs(["--channel", "beta"])).toBeNull();
  });

  it("a service with no platform folder or nothing published (404) has no tools, not an error", async () => {
    const notFound = (async () => new Response(JSON.stringify({ error: "not_found", message: "还没有发布过" }), { status: 404 })) as unknown as typeof fetch;
    expect(await new PlatformClient("http://127.0.0.1:1", "k", notFound).channels()).toEqual({ stable: {}, test: {} });
  });

  it("a manifest cut short on the way is asked for once more, then said to be cut short — not 「不是 JSON 对象」 (2026-11-03)", async () => {
    const whole = JSON.stringify({ tool: "studio", version: "0.9.28", exe: "AMO Studio.exe", files: [{ path: "AMO Studio.exe", size: 3, sha256: "a".repeat(64) }] });
    const answers: string[] = [];
    const cut = (async () => {
      const body = answers.shift() ?? whole;
      return new Response(body, { status: 200, headers: { "content-length": String(Buffer.byteLength(whole)), "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const client = new PlatformClient("http://127.0.0.1:1", "k", cut);
    answers.push(whole.slice(0, 40));
    expect((await client.manifest("studio", "0.9.28")).files).toHaveLength(1);
    answers.push(whole.slice(0, 40), whole.slice(0, 60));
    await expect(client.manifest("studio", "0.9.28")).rejects.toMatchObject({ code: "unreachable", message: expect.stringContaining(`只读到 60 / ${Buffer.byteLength(whole)} 字节`) });
    // Whole but not a manifest: still the manifest's fault.
    const junk = (async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    await expect(new PlatformClient("http://127.0.0.1:1", "k", junk).manifest("studio", "0.9.28")).rejects.toThrow("不是 JSON 对象");
  });

  it("a download that breaks off is tried again from the start, twice; then it says why (2026-11-03)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "amo-platform-dl-"));
    try {
      let breaks = 0;
      const broken = () =>
        new ReadableStream<Uint8Array>({
          pull(c) {
            c.enqueue(new TextEncoder().encode("hal"));
            c.error(Object.assign(new TypeError("terminated"), { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) }));
          },
        });
      const server = (async () => (breaks-- > 0 ? new Response(broken()) : new Response("hello"))) as unknown as typeof fetch;
      const client = new PlatformClient("http://s", "k", server);
      const dest = join(dir, "f");
      let counted = 0;
      breaks = 2;
      await client.download("a".repeat(64), dest, (n) => (counted += n));
      // The bytes of the broken tries are taken back: the bar ends at the file's size, not past it.
      expect(readFileSync(dest, "utf8")).toBe("hello");
      expect(counted).toBe(5);
      breaks = 3;
      await expect(client.download("a".repeat(64), dest, () => {})).rejects.toMatchObject({ code: "unreachable", message: expect.stringContaining("中途断了（terminated：UND_ERR_SOCKET other side closed）") });
    } finally {
      removeTempDir(dir);
    }
  });

  it("what is shown of a version is its summary; a server without …/summary hands the manifest instead (2026-11-03)", async () => {
    const manifest = { tool: "studio", name: "AMO Studio", version: "0.9.29", builtAt: 5, exe: "AMO Studio.exe", notes: "- 新", files: [{ path: "AMO Studio.exe", size: 3, sha256: "a".repeat(64) }] };
    const asked: string[] = [];
    const server = (withSummary: boolean) =>
      (async (url: string) => {
        asked.push(new URL(url).pathname);
        if (url.endsWith("/summary")) return withSummary ? new Response(JSON.stringify({ ...manifest, files: undefined, fileCount: 1, size: 3 })) : new Response(JSON.stringify({ message: "没有这个接口" }), { status: 404 });
        return new Response(JSON.stringify(manifest));
      }) as unknown as typeof fetch;
    const shown = { tool: "studio", name: "AMO Studio", version: "0.9.29", builtAt: 5, exe: "AMO Studio.exe", notes: "- 新" };
    expect(await new PlatformClient("http://s", "k", server(true)).summary("studio", "0.9.29")).toEqual(shown);
    expect(asked).toEqual(["/api/platform/tools/studio/0.9.29/summary"]);
    asked.length = 0;
    expect(await new PlatformClient("http://s", "k", server(false)).summary("studio", "0.9.29")).toEqual(shown);
    expect(asked).toEqual(["/api/platform/tools/studio/0.9.29/summary", "/api/platform/tools/studio/0.9.29"]);
  });

  it("reads Studio's sessions from its Host, read only; no `running` field is unknown", async () => {
    let body: unknown = { ok: true, pid: 1 };
    let auth = "";
    const host = createServer((req, res) => {
      auth = req.headers.authorization ?? "";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
    const port = await listenInStudioRange(host);
    root = mkdtempSync(join(tmpdir(), "amo-platform-health-"));
    try {
      expect(await studioHealth(root)).toEqual({ hostUp: false, sessions: null, version: null });
      writeFileSync(join(root, "host.json"), JSON.stringify({ url: `http://127.0.0.1:${port}`, port, pid: 1 }));
      writeFileSync(join(root, "host-token"), "tok\n");
      expect(await studioHealth(root)).toEqual({ hostUp: true, sessions: null, version: null });
      expect(auth).toBe("Bearer tok");
      body = { ok: true, running: 2 };
      expect(await studioHealth(root)).toEqual({ hostUp: true, sessions: 2, version: null });
      // 2026-10-29: the version of the Studio that started the Host.
      body = { ok: true, running: 0, version: "0.9.4" };
      expect(await studioHealth(root)).toEqual({ hostUp: true, sessions: 0, version: "0.9.4" });
      expect(sessionCount([{}, {}, {}])).toBe(3);
      expect(sessionCount(true)).toBeNull();
    } finally {
      await new Promise<void>((r) => host.close(() => r()));
    }
  });

  it("重启 Studio is offered only when the running Host is older than the installed Studio, and not while sessions are at work (2026-10-29)", () => {
    const up = (version: string | null, sessions: number | null = 0) => ({ hostUp: true, sessions, version });
    expect(studioRestart(up("0.9.3"), "0.9.4")).toBe("ready");
    expect(studioRestart(up("0.9.3", 2), "0.9.4")).toBe("busy");
    // Sessions unknown (not expected with a version, both came 10-28/29) is not taken for busy; the Host refuses anyway.
    expect(studioRestart(up("0.9.3", null), "0.9.4")).toBe("ready");
    expect(studioRestart(up("0.9.4"), "0.9.4")).toBe("none");
    // Newer than installed (went back a version): not offered (the user's rule is "older").
    expect(studioRestart(up("0.9.5"), "0.9.4")).toBe("none");
    expect(studioRestart(up("dev"), "0.9.4")).toBe("none");
    expect(studioRestart(up(null), "0.9.4")).toBe("unsupported");
    expect(studioRestart({ hostUp: false, sessions: null, version: null }, "0.9.4")).toBe("none");
    expect(studioRestart(up("0.9.3"), null)).toBe("none");
  });

  it("stopStudio: POST /api/shutdown with the data dir's token and never `interrupt`; 409 says how many, 404 is an older Studio; the Host and shell pids to wait for (2026-10-29)", async () => {
    let reply: { status: number; body: unknown } = { status: 200, body: { ok: true, running: 0 } };
    const seen: Array<{ method: string; path: string; auth: string; body: string }> = [];
    const host = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        seen.push({ method: req.method ?? "", path: req.url ?? "", auth: req.headers.authorization ?? "", body });
        res.writeHead(reply.status, { "content-type": "application/json" });
        res.end(JSON.stringify(reply.body));
      });
    });
    const port = await listenInStudioRange(host);
    root = mkdtempSync(join(tmpdir(), "amo-platform-stop-"));
    try {
      expect(await stopStudio(root)).toMatchObject({ ok: false, reason: "not-running" });
      writeFileSync(join(root, "host.json"), JSON.stringify({ url: `http://127.0.0.1:${port}`, port, pid: 4242 }));
      expect(await stopStudio(root)).toMatchObject({ ok: false, reason: "failed", message: expect.stringContaining("host-token") });
      writeFileSync(join(root, "host-token"), "tok\n");
      writeFileSync(join(root, "shell.json"), JSON.stringify({ pid: 4343, version: "0.9.3" }));
      reply = { status: 409, body: { ok: false, running: 2, error: { code: "conflict", message: "2 个会话正在进行" } } };
      expect(await stopStudio(root)).toEqual({ ok: false, reason: "running", running: 2 });
      expect(seen.at(-1)).toEqual({ method: "POST", path: "/api/shutdown", auth: "Bearer tok", body: "{}" });
      reply = { status: 404, body: { error: { code: "not_found", message: "no route" } } };
      expect(await stopStudio(root)).toMatchObject({ ok: false, reason: "unsupported" });
      reply = { status: 200, body: { ok: true, running: 0 } };
      expect(await stopStudio(root)).toEqual({ ok: true, pids: [4242, 4343], host: 4242, shell: 4343 });
      expect(seen.every((r) => !r.body.includes("interrupt"))).toBe(true);
    } finally {
      await new Promise<void>((r) => host.close(() => r()));
    }
    let oneGone = false;
    setTimeout(() => (oneGone = true), 100);
    expect(await waitForExit([1, 2], 2000, (pid) => pid === 1 && !oneGone)).toEqual([]);
    expect(await waitForExit([3], 300, () => true)).toEqual([3]);
  });

  it("the Studio card: the Host's state and version; 重启 Studio — refused while sessions are at work, else the old one stops and the installed one opens (2026-10-29)", async () => {
    let health: Record<string, unknown> = { ok: true, pid: 4242, running: 0, version: "0.8.0" };
    // The Host is a stand-in (nothing listens there): its address answers from here, the team server's requests go out
    // for real. Its port must not be the fake team server's (2026-11-16): that one takes a random free port of
    // the spare range, and when it got its last one — this stand-in's fixed port until now — its own requests were answered from
    // here with the Host's health, so 登录 said 「这个地址上不是 AMO 的团队服务器」 and the tool list stayed empty. One run
    // in 50, and again on the retry (the server is started once for the file): 自动打包 of Studio 0.9.43 and 0.9.72.
    const hostPort = standInPort(server.url);
    const hostUrl = `http://127.0.0.1:${hostPort}`;
    const routed = ((url: string | URL, init?: RequestInit) =>
      String(url).startsWith(`${hostUrl}/`) ?Promise.resolve(new Response(JSON.stringify(health), { status: 200, headers: { "content-type": "application/json" } })) : fetch(url, init)) as typeof fetch;
    let stop: StudioStop = { ok: false, reason: "running", running: 1 };
    let left: number[] = [];
    const waited: Array<readonly number[]> = [];
    const killed: number[] = [];
    // While the restart waits: 打开 and 关闭 are refused (2026-11-05).
    let duringWait: Array<{ ok: boolean }> = [];
    // Who has the old shell's pid, as Windows says.
    let holder: ProcessInfo[] = [];
    const { platform, launched, picks, running } = make({
      extra: {
        fetch: routed,
        processes: async () => [...holder, ...running.map((path) => ({ pid: 0, name: basename(path), path, started: null }))],
        stopStudio: async () => stop,
        waitForExit: async (pids) => {
          waited.push(pids);
          if (!duringWait.length) duringWait = [await platform.open("studio"), await platform.close("studio")];
          return left.filter((p) => pids.includes(p));
        },
        killProcess: (pid) => {
          killed.push(pid);
          left = left.filter((p) => p !== pid);
        },
      },
    });
    await platform.init();
    await platform.login(server.url, "小王", "secret");
    await platform.install("studio");
    // 2026-11-05 自动打包（Studio 0.9.43）里这条两次都失败在下面的 card().studio 上（card() 是 undefined），单独跑、全量重跑都过：
    // 登录或取频道没成功时工具列表是空的。先把它们说出来，下次失败能看出是哪一步。
    // 2026-11-15 自动打包（Studio 0.9.72）里它又两次都失败了，但问题页只留错误的第一行，vitest 把对象缩成「{ …(4) }」，还是看不出是哪一步：
    // 把实际的值（连同连接和安装的提示）放进断言的说明里，它在第一行。
    // 2026-11-16 找到原因了（上面 hostPort 的说明：假团队服务器正好拿到 47999）；这条断言留着，别的原因再出现时照样能看出是哪一步。
    const before = platform.view();
    const studioTool = before.tools.find((t) => t.id === "studio");
    const seen = { loginError: before.loginError, connection: before.connection, tools: before.tools.map((t) => t.id), installed: studioTool?.installed, result: studioTool?.result ?? null };
    expect({ loginError: before.loginError, connection: before.connection.state, tools: before.tools.map((t) => t.id), installed: studioTool?.installed }, `登录、安装之后：${JSON.stringify(seen)}`).toEqual({ loginError: null, connection: "online", tools: expect.arrayContaining(["studio"]), installed: "0.9.0" });
    const card = () => platform.view().tools.find((t) => t.id === "studio")!;
    // No data dir: nothing to ask.
    expect(card().studio).toEqual({ hostUp: false, sessions: null, version: null, restart: "none", restarting: false });
    const data = join(root, "studio-data");
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "host.json"), JSON.stringify({ url: hostUrl, port: hostPort, pid: 4242 }));
    picks.push(data);
    await platform.pickStudioDataDir();
    expect(card().studio).toEqual({ hostUp: true, sessions: 0, version: "0.8.0", restart: "ready", restarting: false });
    health = { ...health, running: 2 };
    await platform.refreshStudio();
    expect(card().studio).toMatchObject({ sessions: 2, restart: "busy" });

    // The Host refuses (a session started meanwhile): said, nothing opened.
    await platform.restartStudio();
    expect(card().result).toEqual({ tone: "warn", text: "1 个会话进行中，没有重启。等它们停下后再重启 Studio。" });
    expect(launched).toEqual([]);
    // An older Host without the route.
    stop = { ok: false, reason: "unsupported", message: "这个后台是更早的 Studio 启动的，不能从这里关掉。" };
    await platform.restartStudio();
    expect(card().result).toMatchObject({ tone: "error", text: expect.stringContaining("任务管理器") });
    // Accepted, but the old shell does not end in time: the new one is not opened.
    stop = { ok: true, pids: [4242, 4343] };
    left = [4343];
    await platform.restartStudio();
    expect(waited.at(-1)).toEqual([4242, 4343]);
    expect(card().result).toMatchObject({ tone: "error", text: expect.stringContaining("旧的 Studio 还没退出（进程 4343") });
    expect(launched).toEqual([]);
    expect(duringWait).toEqual([
      { ok: false, reason: "failed", message: "正在重启 Studio，等它做完再试。" },
      { ok: false, reason: "failed", message: "正在重启 Studio，等它做完再试。" },
    ]);
    expect(killed).toEqual([]);
    // The Host is still stopping: it gets the rest of the minute, the shell is not ended while it runs.
    stop = { ok: true, pids: [4242, 4343], host: 4242, shell: 4343 };
    left = [4242, 4343];
    await platform.restartStudio();
    expect(waited.slice(-3)).toEqual([[4242, 4343], [4242], [4242, 4343]]);
    expect(killed).toEqual([]);
    expect(launched).toEqual([]);
    // Both ended: the installed Studio opens with its data dir.
    left = [];
    health = { ok: true, pid: 5000, running: 0, version: "0.9.0" };
    await platform.restartStudio();
    expect(card().result).toEqual({ tone: "ok", text: "已重启 Studio，现在是 0.9.0" });
    expect(launched).toHaveLength(1);
    expect(launched[0]!.file).toMatch(/\\0\.9\.0\\AMO Studio\.exe$/);
    expect(launched[0]!.env.AMO_STUDIO_DATA_DIR).toBe(data);
    expect(card().studio).toEqual({ hostUp: true, sessions: 0, version: "0.9.0", restart: "none", restarting: false });
    // 2026-11-05: the Host is gone, its shell hangs (windows closed, the process left): ended, and the new one opens.
    left = [4343];
    const oldExe = "D:\\apps\\studio\\0.8.0\\AMO Studio.exe";
    const at = Date.parse("2026-12-07T10:00:00.000Z");
    writeFileSync(join(data, "shell.json"), JSON.stringify({ pid: 4343, exe: oldExe, startedAt: new Date(at).toISOString() }));
    const oldShell: ProcessInfo = { pid: 4343, name: "AMO Studio.exe", path: oldExe, started: at - 1500 };
    holder = [oldShell];
    await platform.restartStudio();
    expect(killed).toEqual([4343]);
    expect(launched).toHaveLength(2);
    expect(card().result).toEqual({ tone: "ok", text: "已重启 Studio，现在是 0.9.0（旧的 Studio 关掉窗口后 10 秒没退出，平台把它结束了；会话在后台里，不受影响）" });
    // R4-4 (2026-12-07): the pid in a crashed shell's shell.json is another program's by now, or a later process of the
    // same Studio: not ended, the new one opens.
    for (const other of [{ ...oldShell, name: "notepad.exe", path: "C:\\Windows\\notepad.exe" }, { ...oldShell, started: at + 60_000 }]) {
      left = [4343];
      holder = [other];
      launched.length = 0;
      await platform.restartStudio();
      expect(killed).toEqual([4343]);
      expect(launched).toHaveLength(1);
      expect(card().result).toEqual({ tone: "ok", text: "已重启 Studio，现在是 0.9.0" });
    }
    // Not sure — Windows does not answer, tells no path or no time, another folder's Studio —: nothing is ended, and the
    // person is told.
    for (const unsure of [[], [{ ...oldShell, path: null }], [{ ...oldShell, started: null }], [{ ...oldShell, path: oldExe.replace("0.8.0", "0.7.0") }]]) {
      left = [4343];
      holder = unsure;
      await platform.restartStudio();
      expect(killed).toEqual([4343]);
      expect(launched).toHaveLength(1);
      expect(card().result).toMatchObject({ tone: "error", text: expect.stringContaining("旧的 Studio 还没退出（进程 4343") });
    }
    holder = [];
    // A Host too old to say its version.
    health = { ok: true, pid: 5000, running: 0 };
    await platform.refreshStudio();
    expect(card().studio).toMatchObject({ version: null, restart: "unsupported" });

    // 关闭 (2026-10-30): the version Studio says counts, not a helper left in an old folder (Claude Code's exe) or 便签
    // through an older Studio; a Studio that says nothing: only its own exe counts.
    const studioDir = dirname(launched[0]!.file);
    const old = join(dirname(studioDir), "0.8.0");
    running.push(join(old, "resources", "claude.exe"));
    health = { ok: true, pid: 5000, running: 0, version: "0.9.9" };
    expect(await platform.close("studio")).toEqual({ ok: true });
    expect(launched.at(-1)!.args).toContain("--amo-quit");
    health = { ok: true, pid: 5000, running: 0, version: "0.9.7" };
    expect(await platform.close("studio")).toMatchObject({ ok: false, message: expect.stringContaining("是 0.9.7 打开的") });
    health = { ok: true, pid: 5000, running: 0 };
    expect(await platform.close("studio")).toEqual({ ok: true });
    running.push(join(old, "AMO Studio.exe"));
    expect(await platform.close("studio")).toMatchObject({ ok: false, message: expect.stringContaining("是 0.8.0 打开的") });
  });
});
