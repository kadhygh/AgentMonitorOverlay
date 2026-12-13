// AMO Studio — e2e of the 工作台's 小队面板 (R3-4 第一批, 2026-12-03, plans/desk-squads.md).
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { DecisionRequest, DeskInfo, DeskSquads, Session, StateSnapshot, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// The 调度 (the 工作台主控's session) starts a 小队 with desk_squad_start, making a session already there its 领队. The
// panel is kept the least (the user, 批注 10): which 小队 there are, what each 领队 may call (ticked here), 归档 and 恢复,
// its 队员 (R3-25, 2026-12-07: name, how it stands, a click opens it on the 小队's page) and a broken 小队模板 in red; the reports
// are the 工作台 page's to draw, from _amo/.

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

test("工作台 小队: the 调度 makes a session the 领队; the panel ticks its tools, 归档 and 恢复, shows a broken template in red", async () => {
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

  // 归档…: asked once more, then among the archived; its 领队 is in a task and stays. 恢复 gives it back what it had.
  await card.getByTestId("desk-squad-end").click();
  await expect(card).toContainText("会话都在别的任务里，不动");
  await card.getByTestId("desk-squad-end-go").click();
  await expect(dialog.getByTestId("desk-squads-none")).toBeVisible({ timeout: 10_000 });
  await expect(open).toHaveText(/^小队/);
  await expect(open).not.toContainText("1");
  await dialog.getByTestId("desk-squads-archived").locator("summary").click();
  await dialog.getByTestId("desk-squad-restore").click();
  await expect(card).toHaveCount(1, { timeout: 10_000 });
  await expect.poll(async () => (await squads()).squads[0]?.grants, { timeout: 10_000 }).toEqual(["task_create", "session_start"]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

// 人起小队 (R3-4 第二批, 2026-12-04): the person starts them too — 设为领队… on the session shown, 起小队… for a new one, and
// the new-task page's 「小队」 row. A new 领队 is the 小队's own, in no task (R3-25, 2026-12-07). A question from a 小队 says whose it is (A4).
test("工作台 小队: the person makes a 领队 from the session menu, starts one from the task page and the new-task page, in no task; its question says which 小队; the panel lists its 队员", async () => {
  test.setTimeout(240_000);
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const folder = join(root, "AMO 工作台");
  studio = await launchStudio({ root, env: { AMO_STUDIO_DESK_DIR: folder } });
  const { page, app } = studio;
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  const info = await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const { task: deskTask } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "工作台主控", workspaceId: info.workspaceId, firstSession: { profileId: "codex-mock", text: "你好" } });
  await studio.api("POST", "/api/desk/task", { taskId: deskTask.id });
  const squads = () => studio!.api<DeskSquads>("GET", "/api/desk/squads");

  // 设为领队…: on the session shown; the template's tools ticked; nothing sent until the person writes.
  const { session: first } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "alpha 的活", workspaceId: alpha.id, firstSession: { profileId: "codex-mock", text: "你好" } });
  await page.getByTestId("task-card").filter({ hasText: "alpha 的活" }).click();
  await expect(page.getByTestId("msg-agent").last()).toContainText("MOCK", { timeout: 60_000 });
  await page.getByTestId("session-more").click();
  await expect(page.getByTestId("session-squad-lead")).toBeVisible();
  await expect(page.getByTestId("session-squad-start")).toBeVisible();
  await screenshot(app, "studio", "desk-squad-menu", page);
  await page.getByTestId("session-squad-lead").click();
  const lead = page.getByTestId("squad-lead-dialog");
  await lead.locator('[data-testid="squad-start-template"][data-name="AMO 维护"]').check();
  for (const c of ["task_create", "session_start", "message", "session_archive", "task_archive"]) await expect(lead.getByTestId(`squad-start-grant-${c}`)).toBeChecked();
  for (const c of ["task_create", "session_archive", "task_archive"]) await lead.getByTestId(`squad-start-grant-${c}`).uncheck();
  await screenshot(app, "studio", "desk-squad-lead-dialog", page);
  await darkShot(page, async () => {
    await page.waitForTimeout(200);
    await screenshot(app, "studio", "desk-squad-lead-dialog-dark", page);
  });
  await lead.getByTestId("squad-lead-go").click();
  await expect(lead).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator(".toast").filter({ hasText: "已设为小队「AMO 维护」的领队" })).toBeVisible();
  await expect.poll(async () => (await squads()).squads.map((q) => [q.name, q.lead.sessionId, q.grants]), { timeout: 15_000 }).toEqual([["AMO 维护", first.id, ["session_start", "message"]]]);
  // Shown again: it leads one already.
  await page.getByTestId("session-more").click();
  await page.getByTestId("session-squad-lead").click();
  await expect(lead.getByTestId("squad-lead-already")).toContainText("小队「AMO 维护」的领队");
  await page.keyboard.press("Escape");

  // Its next message carries the card; it asks, and the card says from which 小队 (A4).
  await studio.api("POST", `/api/sessions/${first.id}/messages`, { text: '[[mcp: decision_request {"question":"先修列表还是筛选？","options":["列表","筛选"]}]]' });
  await expect.poll(async () => (await studio!.api<DecisionRequest[]>("GET", "/api/decisions?state=open")).map((d) => d.squad?.name), { timeout: 60_000 }).toEqual(["AMO 维护"]);
  // Over the 领队's composer, not a popup (R4-14).
  const ask = page.getByTestId("lead-ask");
  await expect(ask).toContainText("alpha 的活");
  await expect(page.getByTestId("question-popup")).toHaveCount(0);
  await screenshot(app, "studio", "desk-squad-decision", page);
  await darkShot(page, async () => {
    await page.waitForTimeout(200);
    await screenshot(app, "studio", "desk-squad-decision-dark", page);
  });
  await ask.getByTestId("lead-opt").first().click();
  await expect(ask).toHaveCount(0);
  const squadId = (await squads()).squads[0]!.id;
  const reportDir = join(folder, "_amo", "reports", squadId);
  const lines = () => (existsSync(reportDir) ? readdirSync(reportDir).flatMap((n) => readFileSync(join(reportDir, n), "utf8").trim().split("\n")).map((l) => JSON.parse(l) as { type: string }) : []);
  await expect.poll(() => lines().map((l) => l.type).filter((t) => t === "asked" || t === "answered"), { timeout: 15_000 }).toEqual(["asked", "answered"]);

  // 起小队…: a new session in this task's project, its 领队, opened on the 小队's page; the first message is required.
  await page.getByTestId("session-more").click();
  await page.getByTestId("session-squad-start").click();
  const start = page.getByTestId("squad-start-dialog");
  await start.locator('[data-testid="squad-start-template"][data-name="通用小队"]').check();
  await expect(start.getByTestId("squad-start-go")).toBeDisabled();
  await start.getByTestId("new-session-text").fill("把 alpha 的待办理一遍");
  await start.getByTestId("squad-start-name").fill("待办小队");
  // R5-27: its background, for the 领队's card.
  await start.getByTestId("squad-start-background").fill("alpha 的日常待办：理清、排优先级");
  await screenshot(app, "studio", "desk-squad-start-dialog", page);
  await darkShot(page, async () => {
    await page.waitForTimeout(200);
    await screenshot(app, "studio", "desk-squad-start-dialog-dark", page);
  });
  await start.getByTestId("squad-start-go").click();
  await expect(start).toHaveCount(0, { timeout: 60_000 });
  await expect.poll(async () => (await squads()).squads.map((q) => q.name), { timeout: 15_000 }).toEqual(["AMO 维护", "待办小队"]);
  const made = (await squads()).squads.find((q) => q.name === "待办小队")!;
  expect(made.lead).toMatchObject({ title: "把 alpha 的待办理一遍", taskId: null, project: "alpha" });
  expect(made.background).toBe("alpha 的日常待办：理清、排优先级");
  // Its page, on the 领队 (R4-2; its window before).
  const side = page.getByTestId("thread-head");
  await expect(side).toContainText("把 alpha 的待办理一遍", { timeout: 15_000 });

  // The new-task page's 「小队」 row: 不起 by default; a template picked starts a 小队 and no task.
  await page.getByRole("button", { name: "+ 新任务" }).click();
  await expect(page.getByTestId("draft-squad-none")).toHaveAttribute("aria-pressed", "true");
  await page.locator('[data-testid="draft-squad-template"][data-name="通用小队"]').click();
  await expect(page.getByTestId("draft-squad-grant-session_start")).toBeVisible();
  await page.getByRole("group", { name: "项目" }).getByRole("button", { name: "alpha" }).click();
  await page.getByRole("group", { name: "模型" }).getByTestId("model-tile").filter({ hasText: "Mock 模型" }).click();
  await page.getByLabel("第一句话").fill("盯一下 alpha 的发版");
  await page.getByTestId("draft-squad-background").fill("alpha 的发版");
  await screenshot(app, "studio", "desk-squad-new-task", page);
  await darkShot(page, async () => {
    await page.waitForTimeout(200);
    await screenshot(app, "studio", "desk-squad-new-task-dark", page);
  });
  const tasksBefore = (await studio.api<StateSnapshot>("GET", "/api/state")).tasks.length;
  await page.getByTestId("draft-start").click();
  await expect(side).toContainText("盯一下 alpha 的发版", { timeout: 60_000 });
  await expect.poll(async () => (await squads()).squads.length, { timeout: 15_000 }).toBe(3);
  const third = (await squads()).squads.find((q) => q.lead.title === "盯一下 alpha 的发版")!;
  expect(third).toMatchObject({ name: "通用小队", lead: { project: "alpha", taskId: null }, background: "alpha 的发版" });
  expect((await studio.api<StateSnapshot>("GET", "/api/state")).tasks).toHaveLength(tasksBefore);

  // Its 领队 sends two off without a task: listed in the panel by their 事项, as they stand; one waits for an approval.
  const say = (text: string) => studio!.api("POST", `/api/sessions/${third.lead.sessionId}/messages`, { text });
  const mine = async () => (await squads()).squads.find((q) => q.id === third.id)!.sessions;
  const leadState = async () => (await mine()).find((s) => s.role === "lead")!.state;
  await expect.poll(leadState, { timeout: 30_000 }).toBe("idle");
  await say(`[[mcp: desk_session_start ${JSON.stringify({ text: "看看发版说明", item: "R1 · 发版说明", permission: "read-only" })}]]`);
  await expect.poll(async () => (await mine()).length, { timeout: 30_000 }).toBe(2);
  await expect.poll(leadState, { timeout: 30_000 }).toBe("idle");
  await say(`[[mcp: desk_session_start ${JSON.stringify({ text: "[[shell: cmd /c echo squad]]", item: "R2 · 打包前检查" })}]]`);
  await expect.poll(async () => (await mine()).map((s) => [s.role, s.item, s.state, s.taskId]), { timeout: 30_000 }).toEqual([
    ["lead", null, "idle", null],
    ["member", "R1 · 发版说明", "idle", null],
    ["member", "R2 · 打包前检查", "approval", null],
  ]);
  await page.getByTestId("nav-desk").click();
  await page.getByTestId("desk-squads-open").click();
  const card = page.getByTestId("desk-squads-dialog").locator(`[data-testid="desk-squad"][data-squad="${third.id}"]`);
  const rows = card.getByTestId("desk-squad-member");
  await expect(rows).toHaveText(["R1 · 发版说明空闲", "R2 · 打包前检查等你批准"], { timeout: 15_000 });
  await card.scrollIntoViewIfNeeded();
  await screenshot(app, "studio", "desk-squad-members", page);
  await darkShot(page, async () => {
    await page.waitForTimeout(200);
    await screenshot(app, "studio", "desk-squad-members-dark", page);
  });
  // Not while one of them waits; a click opens it on the 小队's page, approved there, then the 小队 is archived with its own, and comes back.
  await card.getByTestId("desk-squad-end").click();
  await expect(card).toContainText("小队自己的 3 个会话一起归档");
  await card.getByTestId("desk-squad-end-go").click();
  await expect(page.getByTestId("desk-squads-error")).toContainText("还有 1 个会话在跑或在等你");
  await rows.nth(1).click();
  await expect(side).toContainText("R2 · 打包前检查");
  await page.getByTestId("squad-page").getByRole("button", { name: "批准", exact: true }).first().click();
  await expect(page.locator('[data-testid="squad-row"][data-session]').filter({ hasText: "R2" })).toHaveAttribute("data-state", "idle", { timeout: 30_000 });
  await page.getByTestId("nav-desk").click();
  await page.getByTestId("desk-squads-open").click();
  await expect(rows.nth(1)).toHaveAttribute("data-state", "idle", { timeout: 15_000 });
  await card.getByTestId("desk-squad-end").click();
  await card.getByTestId("desk-squad-end-go").click();
  await expect(card).toHaveCount(0, { timeout: 15_000 });
  const archived = page.getByTestId("desk-squads-archived");
  await archived.locator("summary").click();
  await expect(archived).toContainText("3 个会话一起恢复");
  await screenshot(app, "studio", "desk-squad-archived", page);
  expect((await studio.api<StateSnapshot>("GET", "/api/state")).sessions.filter((s) => s.squadId === third.id && !s.archivedAt)).toHaveLength(0);
  await archived.getByTestId("desk-squad-restore").click();
  await expect(rows).toHaveCount(2, { timeout: 15_000 });
});
