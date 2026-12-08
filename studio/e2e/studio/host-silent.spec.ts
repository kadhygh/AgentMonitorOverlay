import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { removeTempDir } from "@amo-studio/testkit";
import { programLaunch } from "../support/packed.js";
import { launchStudio, studioRoot, withoutDataDir, type Studio } from "../support/studio.js";

// R4-11 (2026-12-08): a Host that runs but does not answer. A colleague's Studio could not be opened again: each start
// found the old Host's process and waited for it. The 启动窗口 now says how the Host stands and, after the long wait, lets
// the person end it (asked twice); never a process that cannot be told to be the Host. With Studio open the same window
// comes up.

let root = "";
let app: ElectronApplication | undefined;
let studio: Studio | undefined;
let silent: ChildProcess | undefined;

test.afterEach(async () => {
  await studio?.close();
  await app?.close().catch(() => undefined);
  silent?.kill();
  studio = app = silent = undefined;
  if (root) removeTempDir(root);
  root = "";
});

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A data dir whose lock names a process that answers nothing: started as Studio starts its Host, or as anything else. */
async function silentHost(as: "host" | "other"): Promise<{ dataDir: string; pid: number }> {
  root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const dataDir = join(root, "data");
  const dir = join(root, as, "dist");
  mkdirSync(dataDir);
  mkdirSync(dir, { recursive: true });
  const script = join(dir, "bin.js");
  writeFileSync(script, 'process.stdout.write("up"); setInterval(() => {}, 1000);\n');
  silent = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  await new Promise((r) => silent!.stdout!.once("data", r));
  writeFileSync(join(dataDir, "host.lock"), String(silent.pid));
  return { dataDir, pid: silent.pid! };
}

const open = (dataDir: string) =>
  _electron.launch({
    ...programLaunch("app", join(studioRoot, "packages", "app", "dist", "main.js")),
    env: {
      ...withoutDataDir(process.env),
      AMO_STUDIO_TEST: "1",
      AMO_STUDIO_TEST_START_WINDOW: "1",
      AMO_STUDIO_START_SLOW_MS: "1500",
      AMO_STUDIO_START_STALL_MS: "6000",
      AMO_STUDIO_DSH_DESKTOP: "",
      AMO_STUDIO_DATA_DIR: dataDir,
      AMO_STUDIO_PORT: "0",
      // No model is used; nothing of this computer's is read for one.
      AMO_STUDIO_TEST_PROVIDER_URL: "http://127.0.0.1:9",
      AMO_HOME: join(root, "amo-home"),
      AMO_LOCAL_HOME: join(root, "amo-local"),
    },
  });

async function shoot(a: ElectronApplication, page: Page, name: string): Promise<void> {
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(400);
    const png = await a.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("data:"))!.webContents.capturePage()).toPNG().toString("base64"));
    mkdirSync(join(studioRoot, "screenshots", "studio"), { recursive: true });
    writeFileSync(join(studioRoot, "screenshots", "studio", `${name}-${theme}.png`), Buffer.from(png, "base64"));
  }
}

test("a start that finds a silent Host: how it stands, then 结束后台并重新启动, asked twice, opens the workbench", async () => {
  test.setTimeout(120_000);
  const { dataDir, pid } = await silentHost("host");
  app = await open(dataDir);
  const start = await app.firstWindow();
  // First only that it is slow, and how the Host stands: nothing to end it with yet.
  await expect(start.locator("#host")).toContainText(`后台在运行，但没有反应（进程 ${pid}`, { timeout: 30_000 });
  await expect(start.locator(".slow")).toContainText("可能正忙");
  await expect(start.locator("#end")).toHaveCount(0);
  await expect(start.locator("#end")).toBeVisible({ timeout: 30_000 });
  await shoot(app, start, "host-silent-start");
  await start.locator("#end").click();
  await expect(start.locator(".sure")).toContainText("会打断正在跑的会话");
  await shoot(app, start, "host-silent-sure");
  await start.locator("#no").click();
  await expect(start.locator("#end")).toBeVisible();
  expect(alive(pid)).toBe(true);
  const opening = app.waitForEvent("window", { timeout: 60_000 });
  await start.locator("#end").click();
  await start.locator("#yes").click();
  const page = await opening;
  await expect(page.locator(".view-tabs")).toBeVisible({ timeout: 30_000 });
  expect(alive(pid)).toBe(false);
  const { pid: next } = JSON.parse(readFileSync(join(dataDir, "host.json"), "utf8")) as { pid: number };
  expect(Number(readFileSync(join(dataDir, "host.lock"), "utf8"))).toBe(next);
});

test("a process that cannot be told to be the Host is not ended: the window says to restart the computer", async () => {
  test.setTimeout(90_000);
  const { dataDir, pid } = await silentHost("other");
  app = await open(dataDir);
  const start = await app.firstWindow();
  await expect(start.locator("#wait")).toBeVisible({ timeout: 30_000 });
  await expect(start.locator("#host")).toContainText("请重启电脑再打开 Studio");
  await expect(start.locator("#end")).toHaveCount(0);
  await shoot(app, start, "host-silent-unsure");
  expect(alive(pid)).toBe(true);
});

test("the Host stops answering while Studio is open: the window comes up; ended there, it is started again", async () => {
  test.setTimeout(120_000);
  studio = await launchStudio({ env: { AMO_STUDIO_KEEPALIVE_MS: "400", AMO_STUDIO_START_STALL_MS: "3000", AMO_STUDIO_TEST_SILENT_WINDOW: "1" } });
  const host = () => (JSON.parse(readFileSync(join(studio!.dataDir, "host.json"), "utf8")) as { pid: number }).pid;
  const before = host();
  // Held as a busy Host is: its process there, answering nothing.
  execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -Namespace T -Name P -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h);'; $p = Get-Process -Id ${before}; [void][T.P]::NtSuspendProcess($p.Handle)`], { windowsHide: true });
  // Not the next window to come: Focus may open just then.
  const asking = () => studio!.app.windows().find((w) => w.url().startsWith("data:"));
  await expect.poll(() => !!asking(), { timeout: 60_000 }).toBe(true);
  const win = asking()!;
  await expect(win.locator(".head")).toHaveText("AMO Studio 的后台没有反应", { timeout: 15_000 });
  await expect(win.locator("#host")).toContainText(`进程 ${before}`, { timeout: 30_000 });
  await shoot(studio.app, win, "host-silent-open");
  await win.locator("#end").click();
  await win.locator("#yes").click();
  await expect(studio.page.getByTestId("host-error")).toContainText("已自动重新启动", { timeout: 40_000 });
  expect(host()).not.toBe(before);
  expect(win.isClosed()).toBe(true);
});
