import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { listenInStudioRange, removeTempDir, startFakePlatformServer, type FakePlatformServer } from "@amo-studio/testkit";
import { programLaunch } from "../support/packed.js";
import { screenshot, studioRoot } from "../support/studio.js";

// 后台 (R4-12, 2026-12-08): AMO 平台 on a data dir whose Host is made up — a process that answers nothing, started as
// Studio starts its Host or as something else, or a small server that answers. Everything under a temp folder.

let root = "";
let data = "";
let app: ElectronApplication | undefined;
let silent: ChildProcess | undefined;
let health: Server | undefined;
let server: FakePlatformServer | undefined;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-platform-host-"));
  data = join(root, "data");
  mkdirSync(join(root, "roaming"));
  mkdirSync(data);
  writeFileSync(join(root, "roaming", "platform.json"), JSON.stringify({ studioDataDir: data }));
});
test.afterEach(async () => {
  await app?.close();
  silent?.kill();
  await new Promise<void>((r) => (health ? (health.closeAllConnections(), health.close(() => r())) : r()));
  await server?.close();
  app = silent = health = server = undefined;
  removeTempDir(root);
});

async function launch(): Promise<Page> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(CLAUDE|ANTHROPIC_|AMO_)/.test(k)) env[k] = v;
  const p = programLaunch("platform", join(studioRoot, "packages", "platform", "dist", "main.js"));
  app = await _electron.launch({
    executablePath: p.executablePath,
    args: p.args,
    env: { ...env, AMO_PLATFORM_TEST: "1", AMO_PLATFORM_TEST_SILENT_MS: "4000", AMO_HOME: join(root, "roaming"), AMO_LOCAL_HOME: join(root, "local"), AMO_NOTES_HOME: join(root, "notes"), AMO_RELAY_HOME: join(root, "relay"), AMO_REVIEWER_HOME: join(root, "reviewer"), AMO_FAKE_TOOL_MARK: join(root, "launched") },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  return page;
}

/** A process that answers nothing, named by host.lock. */
async function silentHost(as: "host" | "other"): Promise<number> {
  const dir = join(root, as, "dist");
  mkdirSync(dir, { recursive: true });
  const script = join(dir, "bin.js");
  writeFileSync(script, 'process.stdout.write("up"); setInterval(() => {}, 1000);\n');
  silent = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  await new Promise((r) => silent!.stdout!.once("data", r));
  writeFileSync(join(data, "host.lock"), String(silent.pid));
  return silent.pid!;
}
/** It came to listen once, where nobody answers now. */
const listened = (pid: number) => writeFileSync(join(data, "host.json"), JSON.stringify({ url: "http://127.0.0.1:9", port: 9, pid, startedAt: new Date().toISOString() }));
const alive = () => silent!.exitCode === null && silent!.signalCode === null;

const state = (page: Page) => page.getByTestId("pf-host-state");
const button = (page: Page, name: string) => page.getByTestId("pf-host").getByRole("button", { name });
const openFromLogin = (page: Page) => page.getByTestId("pf-login-host").click();

async function shoot(page: Page, name: string): Promise<void> {
  // Playwright pretends a light system unless told not to.
  await page.emulateMedia({ colorScheme: null });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => (globalThis as unknown as { amoPlatform: { call(m: string, a: unknown[]): Promise<unknown> } }).amoPlatform.call("setTheme", [t]), theme);
    await page.waitForTimeout(400);
    await screenshot(app!, "platform", `${name}-${theme}`, page);
  }
}

test("a silent Host: seen on the card; 强制结束 asks again, ends it; the stale lock is cleared; Studio opens", async () => {
  server = await startFakePlatformServer({ users: { 小王: "secret" } });
  server.publish("studio", "0.9.1", { "run.cmd": '@echo off\r\necho studio %*>"%AMO_FAKE_TOOL_MARK%.studio"\r\n' }, { name: "AMO Studio", exe: "run.cmd", notes: "- x" });
  const page = await launch();
  const form = page.getByRole("form", { name: "登录" });
  await form.getByLabel("服务器地址").fill(server.url.replace("http://", ""));
  await form.getByLabel("名字").fill("小王");
  await form.getByLabel("密码").fill("secret");
  await form.getByRole("button", { name: "登录" }).click();
  const card = page.getByTestId("tool-studio");
  await card.getByRole("button", { name: "安装" }).click();
  await expect(page.getByTestId("tool-studio-result")).toContainText("已装好 0.9.1");
  await expect(page.getByTestId("tool-studio-host")).toHaveText("○ 后台没在运行");
  await expect(page.getByTestId("tool-studio-trouble")).toHaveCount(0);

  const pid = await silentHost("host");
  listened(pid);
  // The card asks every 10 s.
  await expect(page.getByTestId("tool-studio-host")).toHaveText(/^! 后台没有反应（从 /, { timeout: 40_000 });
  await shoot(page, "P60-host-card-silent");
  await page.getByTestId("tool-studio-trouble").click();
  await expect(state(page)).toHaveText(/^! 后台没有反应/);
  await expect(page.getByTestId("pf-host-facts")).toContainText(String(pid));
  await expect(page.getByTestId("pf-host-sessions")).toHaveText("不知道");
  const ask = page.getByRole("group", { name: "强制结束后台" });
  await button(page, "强制结束…").click();
  await expect(ask).toContainText("有几个在跑不知道");
  await shoot(page, "P61-host-silent-sure");
  await ask.getByRole("button", { name: "取消" }).click();
  await expect(ask).toHaveCount(0);
  expect(alive()).toBe(true);
  await button(page, "强制结束…").click();
  await ask.getByRole("button", { name: "确定结束" }).click();
  await expect(page.getByTestId("pf-host-result")).toContainText(`已结束后台（进程 ${pid}）`, { timeout: 30_000 });
  expect(alive()).toBe(false);

  await expect(state(page)).toHaveText("○ 后台没在运行");
  await shoot(page, "P62-host-stale-lock");
  await button(page, "清掉失效的锁").click();
  await expect(page.getByTestId("pf-host-result")).toContainText("已清掉失效的锁");
  expect(existsSync(join(data, "host.lock"))).toBe(false);
  await expect(button(page, "清掉失效的锁")).toHaveCount(0);
  await button(page, "打开 Studio").click();
  await expect.poll(() => existsSync(join(root, "launched.studio"))).toBe(true);
  // Also in the card's 「⋯」.
  await page.getByTestId("pf-host-back").click();
  await card.getByRole("button", { name: "更多操作" }).click();
  await card.getByRole("menuitem", { name: /^后台…/ }).click();
  await expect(page.getByRole("heading", { name: "Studio 后台" })).toBeVisible();
});

test("without a login: a process that cannot be told to be the Host is not ended; a pid another program has; an upgrade is let be", async () => {
  const pid = await silentHost("other");
  listened(pid);
  const page = await launch();
  await openFromLogin(page);
  await expect(state(page)).toContainText(`核对不了进程 ${pid}`, { timeout: 20_000 });
  await expect(button(page, "强制结束…")).toBeDisabled();
  await expect(button(page, "清掉失效的锁")).toHaveCount(0);
  // Not through the page either.
  const r = await page.evaluate((p) => (globalThis as unknown as { amoPlatform: { call(m: string, a: unknown[]): Promise<{ ok: boolean }> } }).amoPlatform.call("endStudioHost", [p]), pid);
  expect(r.ok).toBe(false);
  expect(alive()).toBe(true);
  await shoot(page, "P63-host-unsure");

  // The lock of hours ago, its pid another program's since.
  const old = new Date(Date.now() - 3600_000);
  writeFileSync(join(data, "host.json"), "{}");
  utimesSync(join(data, "host.lock"), old, old);
  await expect(state(page)).toContainText(`进程号 ${pid} 现在是别的程序`, { timeout: 30_000 });
  await expect(button(page, "清掉失效的锁")).toBeEnabled();
  silent!.kill();

  const next = await silentHost("host");
  const at = new Date(Date.now() - 600_000).toLocaleString("sv-SE");
  writeFileSync(join(data, "host.log"), `${at} AMO Studio Host 0.9.120 starting (pid ${next}, Node 24, data: x)\n${at} Host start: 备份并升级数据 (upgrade, +1.00 s)\n`);
  await expect(state(page)).toHaveText("◐ 后台正在启动：备份并升级数据", { timeout: 30_000 });
  await expect(button(page, "强制结束…")).toBeDisabled();
  await expect(page.getByTestId("pf-host")).toContainText("所以不能强制结束");
  await shoot(page, "P64-host-upgrading");
  expect(alive()).toBe(true);
});

test("a Host that answers: its facts, 停止 refused with sessions at work; 打包日志 lists, saves, and holds no token, email or user name", async () => {
  let stops = 0;
  health = createServer((req, res) => {
    const stop = req.url === "/api/shutdown";
    if (stop) stops++;
    res.writeHead(stop ? 409 : 200, { "content-type": "application/json" }).end(JSON.stringify({ ok: !stop, pid: process.pid, running: 2, version: "0.9.120" }));
  });
  const port = await listenInStudioRange(health);
  writeFileSync(join(data, "host.json"), JSON.stringify({ url: `http://127.0.0.1:${port}`, port, pid: process.pid, startedAt: new Date().toISOString() }));
  writeFileSync(join(data, "host-token"), "host-secret-1");
  writeFileSync(join(data, "mcp-token"), "mcp-secret-2");
  writeFileSync(join(data, "studio.db"), "CONVERSATION");
  const user = basename(homedir());
  writeFileSync(join(data, "host.log"), `2026-12-08 10:00:00 quota of default (some.one@example.com) C:\\Users\\${user}\\x host-secret-1 Bearer mcp-secret-2\n`);
  const page = await launch();
  await openFromLogin(page);
  await expect(state(page)).toHaveText("✓ 后台正常");
  await expect(page.getByTestId("pf-host-sessions")).toHaveText("2");
  await expect(page.getByTestId("pf-host-facts")).toContainText("0.9.120");
  await expect(button(page, "强制结束…")).toHaveCount(0);
  await button(page, "停止").click();
  await expect(page.getByTestId("pf-host-result")).toContainText("2 个会话进行中，没有停止");
  expect(stops).toBe(1);

  const pack = page.getByTestId("pf-logpack");
  await pack.getByRole("button", { name: "打包日志…" }).click();
  await expect(page.getByTestId("pf-logpack-files").getByRole("listitem")).toHaveCount(4, { timeout: 30_000 });
  await pack.getByRole("button", { name: "选位置并保存…" }).scrollIntoViewIfNeeded();
  await shoot(page, "P65-host-logpack");
  // Not picked: the list stays.
  await pack.getByRole("button", { name: "选位置并保存…" }).click();
  await expect(page.getByTestId("pf-logpack-result")).toHaveCount(0);
  const file = join(root, "logs.zip");
  await app!.evaluate((_e, f) => void ((globalThis as { __platformPicks?: string[] }).__platformPicks = [f]), file);
  await pack.getByRole("button", { name: "选位置并保存…" }).click();
  await expect(page.getByTestId("pf-logpack-result")).toContainText("已保存到");
  expect(await app!.evaluate(() => (globalThis as { __platformOpened?: string[] }).__platformOpened)).toEqual([file]);

  const out = join(root, "out");
  mkdirSync(out);
  execFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", file, "-C", out]);
  expect(readdirSync(out).sort()).toEqual(["host.log", "platform.log", "records.txt", "system.txt"]);
  const all = readdirSync(out).map((f) => readFileSync(join(out, f), "utf8")).join("\n");
  expect(all).toContain("〈邮箱〉");
  expect(all).toContain("进行中的会话 2");
  expect(all).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}|secret-[12]|CONVERSATION/i);
  expect(all.toLowerCase().split(/[^a-z0-9]+/)).not.toContain(user.toLowerCase());
});
