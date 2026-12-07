import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { MIGRATIONS } from "@amo-studio/host";
import { MOCK_MODEL_CATALOG, removeTempDir, startMockModel, type MockModelServer } from "@amo-studio/testkit";
import { programLaunch } from "../support/packed.js";
import { studioRoot, withoutDataDir } from "../support/studio.js";

// 升级数据前先备份, as the person sees it (R3-25, 2026-12-07, plans/squad-view.md): Studio started on data 0.9.118 left
// (database version 29, made here). With a file where backups\ should be nothing is upgraded and the 启动窗口 says why;
// the file gone, 重试 backs up, upgrades and opens the workbench. The window is brought with AMO_STUDIO_TEST_START_WINDOW.

const AT = "2026-10-01T00:00:00.000Z";
let app: ElectronApplication | undefined;
let root = "";
let mock: MockModelServer | undefined;

test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  await mock?.close();
  mock = undefined;
  if (root) removeTempDir(root);
});

function version29(file: string, folder: string): void {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys = OFF; CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  MIGRATIONS.slice(0, 29).forEach((m, i) => {
    db.exec(typeof m === "string" ? m : m.sql);
    db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(i + 1, AT);
  });
  db.prepare("INSERT INTO workspaces (id, name, path, created_at) VALUES ('ws', 'alpha', ?, ?)").run(folder, AT);
  db.prepare("INSERT INTO tasks (id, title, workspace_id, column_name, created_at, updated_at) VALUES ('t', '升级前的任务', 'ws', 'doing', ?, ?)").run(AT, AT);
  db.close();
}

const versionOf = (file: string): number => {
  const db = new DatabaseSync(file);
  const { v } = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number };
  db.close();
  return v;
};

/** The 启动窗口 as it is on screen, in the system's light and dark. */
async function shoot(a: ElectronApplication, page: Page, name: string): Promise<void> {
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(400);
    const png = await a.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("data:"))!.webContents.capturePage()).toPNG().toString("base64"));
    const dir = join(studioRoot, "screenshots", "studio");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${name}-${theme}.png`), Buffer.from(png, "base64"));
  }
}

test("older data: no backup, no upgrade, said in the 启动窗口; then 重试 backs up, upgrades and opens the workbench", async () => {
  test.setTimeout(120_000);
  // A long data folder, as people have.
  root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const dataDir = join(root, "某个很长的文件夹名字 AMO Studio 的数据", "studio-data");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(root, "alpha"));
  const db = join(dataDir, "studio.db");
  version29(db, join(root, "alpha"));
  const backups = join(dataDir, "backups");
  writeFileSync(backups, "a file in the way");

  // The mock as the only model, so this computer's own keys are not read (the balance in the left bar).
  mock = await startMockModel();
  const codexHome = join(root, "codex-home");
  mkdirSync(codexHome);
  writeFileSync(join(codexHome, "config.toml"), "[features]\nplugins = false\n");
  app = await _electron.launch({
    ...programLaunch("app", join(studioRoot, "packages", "app", "dist", "main.js")),
    env: {
      ...withoutDataDir(process.env),
      AMO_STUDIO_TEST: "1",
      AMO_STUDIO_TEST_START_WINDOW: "1",
      // Long enough to see the step (the upgrade of this little database takes no time).
      AMO_STUDIO_TEST_HOLD_START: "upgrade:5000",
      AMO_STUDIO_TEST_PROVIDER_URL: mock.baseUrl,
      AMO_STUDIO_TEST_CATALOG: MOCK_MODEL_CATALOG,
      AMO_STUDIO_TEST_CODEX_HOME: codexHome,
      AMO_STUDIO_DSH_DESKTOP: "",
      AMO_STUDIO_DATA_DIR: dataDir,
      AMO_STUDIO_PORT: "0",
      AMO_HOME: join(root, "amo-home"),
      AMO_LOCAL_HOME: join(root, "amo-local"),
    },
  });
  const start = await app.firstWindow();
  const failed = start.getByRole("alert");
  await expect(failed).toContainText("备份没做成，所以没有升级，数据还是原来的样子", { timeout: 40_000 });
  await expect(failed).toContainText(backups);
  // Nothing runs out of the window, and the buttons are in it.
  const fits = await start.evaluate(() => {
    const box = document.querySelector(".fail")!;
    const retry = document.getElementById("retry")!.getBoundingClientRect();
    return { across: document.documentElement.scrollWidth <= innerWidth && box.scrollWidth <= box.clientWidth, whole: box.scrollHeight <= box.clientHeight, retry: retry.bottom <= innerHeight && retry.right <= innerWidth };
  });
  await shoot(app, start, "upgrade-backup-failed");
  expect(fits).toEqual({ across: true, whole: true, retry: true });
  expect(versionOf(db)).toBe(29);

  rmSync(backups);
  const opening = app.waitForEvent("window", { timeout: 60_000 });
  await start.locator("#retry").click();
  await expect(start.locator("#main")).toContainText("备份并升级数据", { timeout: 20_000 });
  await shoot(app, start, "upgrade-backup-step");
  const page = await opening;
  // Not touched for days: in the list's folded 更早.
  await page.getByRole("button", { name: /^更早/ }).click({ timeout: 30_000 });
  await expect(page.getByText("升级前的任务").first()).toBeVisible({ timeout: 30_000 });
  expect(existsSync(join(backups, "怎么退回旧版.txt"))).toBe(true);
  const [made] = readdirSync(backups).filter((n) => n.endsWith(".db"));
  expect(made).toMatch(/^studio-before-.+-db29-/);
  expect(versionOf(join(backups, made!))).toBe(29);
});
