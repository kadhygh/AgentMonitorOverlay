// AMO Studio — e2e of the 工作台's 小队面板 (R3-4 第一批, 2026-12-03, plans/desk-squads.md).
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { DeskInfo, DeskSquads, Session, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// The 调度 (the 工作台主控's session) starts a 小队 with desk_squad_start, making a session already there its 领队. The
// panel is kept the least (the user, 批注 10): which 小队 there are, what each 领队 may call (ticked here), 解散, and a
// broken 小队模板 in red; the 队员 and their reports are the 工作台 page's to draw, from _amo/squads.json.

let studio: Studio | undefined;

async function darkShot(page: Page, shoot: () => Promise<unknown>): Promise<void> {
  const before = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await shoot();
  await page.evaluate((t) => (t === null ? document.documentElement.removeAttribute("data-theme") : document.documentElement.setAttribute("data-theme", t)), before);
}

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("工作台 小队: the 调度 makes a session the 领队; the panel ticks its tools, 解散, shows a broken template in red", async () => {
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const folder = join(root, "AMO 工作台");
  studio = await launchStudio({ root, env: { AMO_STUDIO_DESK_DIR: folder } });
  const { page, app } = studio;
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });

  // The 工作台 and its 主控 (as the new-task page's 「工作台」 tab makes them: newTask.ts).
  const info = await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const { task: deskTask, session: dispatch } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "工作台主控", workspaceId: info.workspaceId, firstSession: { profileId: "codex-mock", text: "你好" } });
  await studio.api("POST", "/api/desk/task", { taskId: deskTask.id });
  // The two templates it starts with, and one the person broke.
  expect(existsSync(join(folder, "小队模板", "通用小队.md")) && existsSync(join(folder, "小队模板", "AMO 维护.md"))).toBe(true);
  await studio.api("PUT", "/api/desk/file", { path: "小队模板/坏的.md", text: "---\nname: 坏的\nmode: 很快\n---\n\n领队的话\n" });

  // A session already there becomes the 领队.
  const { session: lead } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "AMO 维护", workspaceId: alpha.id, firstSession: { profileId: "codex-mock", text: "你好" } });
  await studio.api("POST", `/api/sessions/${dispatch.id}/messages`, { text: `[[mcp: desk_squad_start ${JSON.stringify({ template: "AMO 维护", sessionId: lead.id, grants: ["session_start", "message"], text: "接着管 AMO 维护" })}]]` });
  const squads = () => studio!.api<DeskSquads>("GET", "/api/desk/squads");
  await expect.poll(async () => (await squads()).squads.length, { timeout: 30_000 }).toBe(1);
  const squad = (await squads()).squads[0]!;
  expect(squad).toMatchObject({ name: "AMO 维护", grants: ["session_start", "message"], lead: { sessionId: lead.id, task: "AMO 维护", project: "alpha" } });

  // _amo/squads.json: what the 工作台 page draws from (plans/desk-squads.md「对外接口」).
  const squadsJson = join(folder, "_amo", "squads.json");
  await expect.poll(() => (existsSync(squadsJson) ? (JSON.parse(readFileSync(squadsJson, "utf8")) as { squads: Array<{ id: string }> }).squads.map((s) => s.id) : []), { timeout: 15_000 }).toEqual([squad.id]);
  const written = JSON.parse(readFileSync(squadsJson, "utf8")) as { version: number; squads: Array<Record<string, unknown>>; templates: Array<{ name: string; error: string | null }> };
  expect(written.version).toBe(1);
  expect(written.squads[0]).toMatchObject({ name: "AMO 维护", template: "小队模板/AMO 维护.md", grants: ["session_start", "message"], lead: { sessionId: lead.id, taskId: lead.taskId, project: "alpha" }, members: [] });
  expect(written.templates.find((t) => t.name === "坏的")?.error).toBeTruthy();

  // The panel: 「小队 1」 with a mark for the broken template.
  await page.getByTestId("nav-desk").click();
  await expect(page.getByTestId("desk-page")).toBeVisible({ timeout: 30_000 });
  const open = page.getByTestId("desk-squads-open");
  await expect(open).toContainText("小队 1");
  await expect(open.locator(".desk-squads-bad")).toBeVisible();
  await open.click();
  const dialog = page.getByTestId("desk-squads-dialog");
  const card = dialog.getByTestId("desk-squad");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("AMO 维护");
  await expect(card.getByTestId("desk-squad-lead")).toHaveText(squad.lead.title);
  await expect(card.getByTestId("desk-squad-grant-session_start")).toBeChecked();
  await expect(card.getByTestId("desk-squad-grant-message")).toBeChecked();
  await expect(card.getByTestId("desk-squad-grant-task_create")).not.toBeChecked();
  const bad = dialog.locator('[data-testid="desk-squad-template"][data-bad="true"]');
  await expect(bad).toHaveCount(1);
  await expect(bad).toContainText("坏的");
  await expect(bad).toContainText("mode 只能是");
  await screenshot(app, "studio", "desk-squads", page);
  await darkShot(page, async () => {
    await page.waitForTimeout(200);
    await screenshot(app, "studio", "desk-squads-dark", page);
  });

  // Ticked here: the 领队 may call it now; the change is written to the 小队's reports.
  await card.getByTestId("desk-squad-grant-task_create").check();
  await expect.poll(async () => (await squads()).squads[0]?.grants, { timeout: 10_000 }).toEqual(["task_create", "session_start", "message"]);
  await expect(card.getByTestId("desk-squad-grant-task_create")).toBeChecked();
  await card.getByTestId("desk-squad-grant-message").uncheck();
  await expect.poll(async () => (await squads()).squads[0]?.grants, { timeout: 10_000 }).toEqual(["task_create", "session_start"]);
  const reportDir = join(folder, "_amo", "reports", squad.id);
  const grants = () =>
    existsSync(reportDir)
      ? readdirSync(reportDir)
          .flatMap((n) => readFileSync(join(reportDir, n), "utf8").trim().split("\n"))
          .map((l) => JSON.parse(l) as { type: string; by?: string })
          .filter((l) => l.type === "grant")
      : [];
  await expect.poll(() => grants().map((l) => l.by)).toEqual(["person", "person"]);

  // 解散…: asked once more, then gone from the panel (its records stay in _amo/reports/).
  await card.getByTestId("desk-squad-end").click();
  await expect(card).toContainText("领队的派活工具会收回");
  await card.getByTestId("desk-squad-end-go").click();
  await expect(dialog.getByTestId("desk-squads-none")).toBeVisible({ timeout: 10_000 });
  await expect(open).toHaveText(/^小队/);
  await expect(open).not.toContainText("1");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
