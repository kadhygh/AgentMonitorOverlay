import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import type { Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// 设置 → 数据管理 → 保留时间 (R4-19, 2026-12-08): off at first; what goes is listed before it is saved; Claude's
// settings.json (a stand-in) gets its one value; the task list says what was archived, with 撤销.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("保留时间: lists what goes before saving, archives and deletes it, writes Claude's days; 撤销 in the list", async ({}, info) => {
  // Never the person's own ~/.claude.
  const mine = join(info.outputDir, "my-claude");
  mkdirSync(mine, { recursive: true });
  const file = join(mine, "settings.json");
  writeFileSync(file, '{\n  "model": "opus"\n}\n');
  studio = await launchStudio({ env: { CLAUDE_CONFIG_DIR: mine } });
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const make = async (title: string) => (await studio!.api<{ task: Task }>("POST", "/api/tasks", { title, workspaceId: ws.id })).task.id;
  const [idle, gone] = [await make("很久没动的任务"), await make("归档很久的任务")];
  await make("今天的任务");
  await studio.api("POST", `/api/tasks/${gone}/archive`);
  const db = new DatabaseSync(join(studio.dataDir, "studio.db"));
  const ago = new Date(Date.now() - 100 * 86_400_000).toISOString();
  db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(ago, idle);
  db.prepare("UPDATE tasks SET archived_at = ? WHERE id = ?").run(ago, gone);
  db.close();

  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "数据管理" }).click();
  const box = dialog.getByTestId("retention");
  for (const id of ["archive", "claude", "remove", "records"]) await expect(box.getByTestId(`retention-${id}`)).not.toBeChecked();
  await expect(box.getByTestId("retention-claude-now")).toContainText("Claude 那边现在是 30 天（默认）");
  await expect(box.getByTestId("retention-save")).toBeDisabled();
  await screenshot(app, "studio", "retention-off", page);

  for (const id of ["archive", "claude", "remove", "records"]) await box.getByTestId(`retention-${id}`).check();
  await box.getByTestId("retention-keepDays").fill("");
  await expect(box.getByTestId("retention-message")).toContainText("天数要填");
  await expect(box.getByTestId("retention-save")).toBeDisabled();
  await box.getByTestId("retention-keepDays").fill("20");
  await box.getByTestId("retention-save").click();
  const sure = page.getByTestId("retention-confirm");
  await expect(sure).toContainText("现在归档 1 个任务");
  await expect(sure).toContainText("从 30 天改成 20 天");
  await expect(sure).toContainText("比现在短");
  await expect(sure).toContainText("现在彻底删除 1 个任务、0 个会话");
  await expect(sure).toContainText("它们在 Codex、Gemini、DeepSeek 那边的记录也一起删");
  await sure.getByTestId("retention-archive-names").locator("summary").click();
  await sure.getByTestId("retention-remove-names").locator("summary").click();
  await expect(sure.getByTestId("retention-archive-names")).toContainText("很久没动的任务");
  await expect(sure.getByTestId("retention-remove-names")).toContainText("归档很久的任务");
  await screenshot(app, "studio", "retention-confirm-light", page);
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await screenshot(app, "studio", "retention-confirm-dark", page);

  // 取消: nothing saved, nothing written.
  await sure.getByRole("button", { name: "取消" }).click();
  expect(readFileSync(file, "utf8")).toBe('{\n  "model": "opus"\n}\n');
  expect((await studio.api<{ settings: { remove: boolean } }>("GET", "/api/retention")).settings.remove).toBe(false);

  await box.getByTestId("retention-save").click();
  await sure.getByTestId("confirm-action").click();
  await expect(box.getByTestId("retention-message")).toContainText("已保存，正在后台归档 1 个任务、删除 1 项");
  expect(readFileSync(file, "utf8")).toBe('{\n  "model": "opus",\n  "cleanupPeriodDays": 20\n}\n');
  const rows = dialog.getByTestId("data-row");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("很久没动的任务");
  await screenshot(app, "studio", "retention-saved-dark", page);

  // Changed elsewhere: shown, not changed back.
  writeFileSync(file, '{ "cleanupPeriodDays": 7 }');
  await dialog.getByRole("tab", { name: "模型", exact: true }).click();
  await dialog.getByRole("tab", { name: "数据管理" }).click();
  await expect(box.getByTestId("retention-claude-now")).toContainText("Claude 那边现在是 7 天，和这里不一样");
  expect(readFileSync(file, "utf8")).toBe('{ "cleanupPeriodDays": 7 }');
  await page.keyboard.press("Escape");

  await page.getByRole("navigation", { name: "视图" }).getByRole("button", { name: "列表" }).click();
  const bar = page.getByTestId("auto-archived-bar");
  await expect(bar).toContainText("自动归档了 1 个任务");
  await screenshot(app, "studio", "retention-undo-dark", page);
  await bar.getByTestId("auto-archived-undo").click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByText("很久没动的任务").first()).toBeVisible();
});
