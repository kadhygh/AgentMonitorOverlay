import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { Session, SessionItem, StateSnapshot, Task, Workspace } from "@amo-studio/protocol";
import { clickClosing, launchStudio, screenshot, type Studio } from "../support/studio.js";

// A session without a task (R3-25 第 1 批, 2026-12-07, plans/squad-view.md): nothing in the UI makes one, so the test
// takes one's task away in the database — and the mark of the last migration, so the second start upgrades the data
// as it does an older Studio's: backed up first, the step in the start's list.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

const sessionWin = (app: ElectronApplication, id: string) => app.windows().find((w) => w.url().endsWith(`#desk-win?id=_session-${id}`));
const dark = async (page: Page, shoot: () => Promise<unknown>) => {
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await shoot();
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
};

test("a session without a task: the upgrade backs up first; 需要你, Focus and 搜索 open its window, where it is worked in and archived", async () => {
  test.setTimeout(120_000);
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  studio = await launchStudio({ root });
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const { session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "原来的任务", workspaceId: alpha.id, firstSession: { profileId: "codex-mock", text: "看看列表", title: "改任务列表" } });
  const status = async () => (await studio!.api<StateSnapshot>("GET", "/api/state")).sessions.find((s) => s.id === session.id)?.status;
  // The first turn over: a session is idle before it begins, too.
  const items = async () => (await studio!.api<SessionItem[]>("GET", `/api/sessions/${session.id}/items`)).length;
  await expect.poll(async () => (await items()) >= 3 && (await status()), { timeout: 30_000 }).toBe("idle");
  const before = await items();
  const dataDir = studio.dataDir;
  await studio.close({ keepData: true });
  studio = undefined;
  const db = new DatabaseSync(join(dataDir, "studio.db"));
  db.prepare("UPDATE sessions SET task_id = NULL WHERE id = ?").run(session.id);
  const { v } = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number };
  db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(v);
  db.close();

  studio = await launchStudio({ root });
  const { app, page } = studio;
  const seen = await app.evaluate(() => (globalThis as { __amoStartWindow?: { seen: string[] } }).__amoStartWindow?.seen);
  expect(seen).toEqual(expect.arrayContaining(["database", "upgrade", "credentials"]));
  expect(readdirSync(join(dataDir, "backups")).filter((n) => n.endsWith(".db"))).toHaveLength(1);

  expect(await items()).toBe(before);

  // 搜索 finds it by its name and opens its window (the 工作台 is off: the window is AMO's own).
  let opening = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=_session-") });
  await page.keyboard.press("Control+k");
  await page.getByTestId("search-input").fill("改任务列表");
  await page.getByTestId("search-row").first().click();
  let win = await opening;
  await expect(win.getByTestId("desk-win-title")).toHaveText("改任务列表");
  await expect(win.getByTestId("desk-win-task")).toHaveCount(0);
  await expect(win.getByTestId("msg-user").first()).toContainText("看看列表");
  await win.getByLabel("输入消息").fill("接着改");
  await win.getByRole("button", { name: "发送", exact: true }).click();
  await expect(win.getByText("MOCK: 接着改").first()).toBeVisible({ timeout: 15_000 });
  await screenshot(app, "studio", "session-alone", win, "desk-win");
  await dark(win, () => screenshot(app, "studio", "session-alone-dark", win, "desk-win"));
  await clickClosing(win, win.getByTestId("desk-win-close"));
  await expect.poll(() => !!sessionWin(app, session.id)).toBe(false);

  // Waiting for an approval: counted in 「需要你」, which opens it; Focus has it under its own name and opens it too.
  await studio.api("POST", `/api/sessions/${session.id}/messages`, { text: "[[shell: cmd /c echo alone]]" });
  await expect.poll(status, { timeout: 30_000 }).toBe("awaiting-approval");
  await expect(page.getByTestId("needs-you")).toHaveText("需要你 1");
  opening = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=_session-") });
  await page.getByTestId("needs-you").click();
  win = await opening;
  await expect(win.getByTestId("approval").first()).toHaveAttribute("data-state", "pending");
  await expect(win.getByTestId("desk-win-archive")).toBeDisabled();
  await clickClosing(win, win.getByTestId("desk-win-close"));
  await expect.poll(() => !!sessionWin(app, session.id)).toBe(false);
  const focusOpening = app.waitForEvent("window", { predicate: (w) => w.url().endsWith("#focus") });
  await page.getByRole("button", { name: /^Focus/ }).click();
  const focus = await focusOpening;
  const entry = focus.getByTestId("focus-entry").first();
  await expect(entry).toContainText("改任务列表");
  await expect(entry).not.toContainText("未命名任务");
  await screenshot(app, "studio", "session-alone-focus", focus, "focus");
  opening = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=_session-") });
  await entry.getByRole("button", { name: "在工作台打开" }).click();
  win = await opening;
  await win.getByRole("button", { name: "批准", exact: true }).click();
  await expect.poll(status, { timeout: 30_000 }).toBe("idle");

  // 归档 here, as there is no task page; 恢复 takes it back.
  await win.getByTestId("desk-win-archive").click();
  await expect(win.getByTestId("desk-win-gone")).toContainText("这个会话归档了。");
  await screenshot(app, "studio", "session-alone-archived", win, "desk-win");
  await win.getByTestId("desk-win-unarchive").click();
  await expect(win.getByTestId("msg-user").first()).toContainText("看看列表");
});
