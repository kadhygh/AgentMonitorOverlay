// AMO Studio — e2e of the left column (R6-32, 2026-12-18, plans/sidebar.md; the user: 列表太重……要能在左栏直接看到不同任务的状态).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { DeskInfo, DeskSquads, Session, SquadSession, SquadView, StateSnapshot, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// Tasks in two projects and a 小队, in every state the mock makes: 最近 lists 等你 by priority (审批 → 卡住、出错 → 做完) and
// 在动 by time, a running session spins wherever it is, a row opens its conversation, 快速找 finds by name or number.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

const dark = async (page: Page, shoot: () => Promise<unknown>) => {
  const before = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await page.waitForTimeout(200);
  await shoot();
  await page.evaluate((t) => (t === null ? document.documentElement.removeAttribute("data-theme") : document.documentElement.setAttribute("data-theme", t)), before);
};

test("左栏: 最近 by priority and time, marks that spin, a row opens its conversation, 快速找", async () => {
  test.setTimeout(300_000);
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  studio = await launchStudio({ root, home: "list", env: { AMO_STUDIO_DESK_DIR: join(root, "AMO 工作台") } });
  const { page, app } = studio;
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 860));
  const state = () => studio!.api<StateSnapshot>("GET", "/api/state");
  const statusOf = async (id: string) => (await state()).sessions.find((s) => s.id === id)?.status;
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("project_mining") });
  const beta = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("BlockIsland") });
  // A turn that runs for minutes: a long command under 完全访问 (it does not stop to ask).
  const LONG = "[[shell: ping -n 900 127.0.0.1]]";
  const FULL = { permission: "full-auto" };
  const task = (title: string, workspaceId: string, text: string) => studio!.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title, workspaceId, firstSession: { profileId: "codex-mock", text, ...(text === LONG ? { options: FULL } : {}) } });
  const nav = page.locator("nav.scope-nav");

  // Nothing waits yet: 「没有等你确认的事」, the running one spins in 在动 and under its project.
  const { session: run } = await task("R1 · 界面运行时加载", alpha.id, LONG);
  await expect.poll(() => statusOf(run.id), { timeout: 30_000 }).toBe("running");
  await expect(nav.getByTestId("nav-waiting-none")).toBeVisible({ timeout: 15_000 });
  const moving = nav.locator(`[data-testid="nav-moving"][data-session-id="${run.id}"]`);
  await expect(moving.locator(".sb-spin")).toHaveCount(1);
  await expect(nav.locator(`[data-testid="nav-session"][data-session-id="${run.id}"] [data-mark="run"]`)).toHaveCount(1);
  // While the column is open 快速找 is the search: none in the title bar.
  await expect(page.getByTestId("search-input")).toHaveCount(0);
  await expect(page.getByTestId("search-hint")).toHaveCount(0);

  // A 小队 with a 半自动 队员 stuck and an 自动档 one stuck (its 领队's, R6-33: not 等你).
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const { squad, session: leadSession } = await studio.api<{ squad: SquadView; session: Session }>("POST", "/api/desk/squads", { template: "AMO 维护", name: "AMO 维护 · 第 6 轮", workspaceId: alpha.id, session: { profileId: "codex-mock", text: "管 AMO 的维护" } });
  const lead = leadSession.id;
  const people = async () => (await studio!.api<DeskSquads>("GET", "/api/desk/squads")).squads.find((q) => q.id === squad.id)!.sessions;
  const who = async (item: string) => (await people()).find((s) => s.item === item);
  const send = (id: string, text: string) => studio!.api("POST", `/api/sessions/${id}/messages`, { text });
  const member = async (item: string, mode: "semi" | "auto", handoff: { summary: string; stuck?: boolean } | null, until: SquadSession["state"], text = "") => {
    await expect.poll(() => statusOf(lead), { timeout: 30_000 }).toBe("idle");
    await send(lead, `[[mcp: desk_session_start ${JSON.stringify({ text: "先看看", item, title: `${item.split(" ")[0]} 的会话`, mode })}]]`);
    await expect.poll(async () => (await who(item))?.state, { timeout: 45_000 }).toBe("idle");
    if (!handoff) {
      // Running for minutes: 完全访问, then the long command.
      const id = (await who(item))!.sessionId;
      await studio!.api("PATCH", `/api/sessions/${id}/options`, FULL);
      await send(id, text);
      await expect.poll(async () => (await who(item))?.state, { timeout: 30_000 }).toBe(until);
      return;
    }
    await send((await who(item))!.sessionId, `[[mcp: handoff_submit ${JSON.stringify(handoff)}]]`);
    await expect.poll(async () => (await who(item))?.state, { timeout: 30_000 }).toBe(until);
  };
  await member("I8 · 整套复验", "semi", { summary: "e2e 端口被占", stuck: true }, "stuck");
  await member("A2 · 自动卡住", "auto", { summary: "缺一份备份", stuck: true }, "stuck");
  await member("R6-21 · 小队数据三处小改", "semi", null, "running", LONG);
  const i8 = (await who("I8 · 整套复验"))!.sessionId;
  const a2 = (await who("A2 · 自动卡住"))!.sessionId;

  // Tasks: one waits for an approval, one failed, one finished, one with two sessions (one running).
  const { session: ap } = await task("T20 · 私服转连风险评估", alpha.id, "[[shell: cmd /c echo hi]]");
  const { session: failed } = await task("人机协作对话标题", beta.id, "[[retry:30]]");
  const { session: done } = await task("spine优化", beta.id, "你好");
  const { task: two } = await task("新风格探索", alpha.id, "你好");
  const second = await studio.api<Session>("POST", `/api/tasks/${two.id}/sessions`, { profileId: "codex-mock", text: LONG, options: FULL });
  await expect.poll(() => statusOf(ap.id), { timeout: 30_000 }).toBe("awaiting-approval");
  await expect.poll(() => statusOf(failed.id), { timeout: 90_000 }).toBe("error");
  await expect.poll(() => statusOf(done.id), { timeout: 30_000 }).toBe("idle");
  await expect.poll(() => statusOf(second.id), { timeout: 30_000 }).toBe("running");

  // 等你 by priority: 审批 first, then 卡住 and 出错, then 做完; not the 自动档's 卡住.
  const waiting = nav.getByTestId("nav-waiting");
  await expect(waiting.first()).toHaveAttribute("data-session-id", ap.id, { timeout: 15_000 });
  await expect(waiting.first()).toHaveAttribute("data-tag", "审批");
  await expect(nav.getByTestId("nav-waiting-count")).toBeVisible();
  await expect(nav.locator(`[data-testid="nav-waiting"][data-session-id="${a2}"]`)).toHaveCount(0);
  const tags = async () => {
    const more = nav.getByTestId("nav-waiting-more");
    if ((await more.count()) && (await more.textContent())?.startsWith("还有")) await more.click();
    return waiting.evaluateAll((rows) => rows.map((r) => `${r.getAttribute("data-session-id")}:${r.getAttribute("data-tag")}`));
  };
  const order = await tags();
  const at = (id: string) => order.findIndex((x) => x.startsWith(`${id}:`));
  expect(order[at(i8)]).toBe(`${i8}:卡住`);
  expect(order[at(failed.id)]).toBe(`${failed.id}:出错`);
  expect(order[at(done.id)]).toBe(`${done.id}:做完`);
  expect(at(ap.id)).toBeLessThan(at(i8));
  expect(Math.max(at(i8), at(failed.id))).toBeLessThan(at(done.id));
  // The 小队 is open by itself (a 队员 runs, one is stuck): its people with their marks; its sessions not under the project.
  const group = nav.locator(`[data-testid="nav-squad-group"][data-squad="${squad.id}"]`);
  await expect(group.locator(`[data-testid="nav-squad-member"][data-session-id="${i8}"] [data-mark="bad"]`)).toHaveCount(1);
  await expect(group.locator('[data-testid="nav-squad-member"] .sb-spin')).not.toHaveCount(0);
  await expect(nav.locator(`[data-testid="nav-session"][data-session-id="${i8}"]`)).toHaveCount(0);
  // The two-session task is a head with its sessions under it (open: one runs).
  const head = nav.locator(`[data-testid="nav-task-group"][data-task-id="${two.id}"]`);
  await expect(head.getByTestId("nav-session")).toHaveCount(2);
  await expect(head.locator(`[data-testid="nav-session"][data-session-id="${second.id}"] .sb-spin`)).toHaveCount(1);
  await nav.getByTestId("nav-waiting-more").click();
  await screenshot(app, "studio", "sidebar-waiting", page);
  await dark(page, () => screenshot(app, "studio", "sidebar-waiting-dark", page));

  // A row opens its conversation: 等你's approval, a 队员 (on its 小队's page), a project's session.
  await waiting.first().click();
  await expect(page.getByTestId("task-title")).toContainText("T20 · 私服转连风险评估");
  await expect(waiting.first()).toHaveAttribute("aria-current", "true");
  await group.locator(`[data-testid="nav-squad-member"][data-session-id="${i8}"]`).click();
  await expect(page.getByTestId("squad-page").getByTestId("thread-head")).toContainText("I8 · 整套复验");
  await nav.locator(`[data-testid="nav-session"][data-session-id="${second.id}"]`).click();
  await expect(page.getByTestId("task-title")).toContainText("新风格探索");

  // Narrow, over the list (全部任务 is down in the bottom row now).
  await nav.getByTestId("scope-all").click();
  await expect(page.getByTestId("task-list")).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1000, 720));
  await page.waitForTimeout(300);
  await screenshot(app, "studio", "sidebar-narrow", page);
  await dark(page, () => screenshot(app, "studio", "sidebar-narrow-dark", page));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 860));

  // 快速找: Ctrl K, by number; each with where it comes from; Enter opens the first, Esc clears.
  await page.keyboard.press("Control+k");
  const find = nav.getByTestId("nav-find");
  await expect(find).toBeFocused();
  await find.fill("R1");
  const hits = nav.getByTestId("nav-find-row");
  await expect(hits.first()).toContainText("R1 · 界面运行时加载");
  await expect(hits.first()).toContainText("project_mining");
  await expect(nav.getByTestId("nav-recent")).toHaveCount(0);
  await screenshot(app, "studio", "sidebar-find", page);
  await dark(page, () => screenshot(app, "studio", "sidebar-find-dark", page));
  await find.press("Enter");
  await expect(page.getByTestId("task-title")).toContainText("R1 · 界面运行时加载");
  await expect(find).toHaveValue("");
  await expect(nav.getByTestId("nav-recent")).toBeVisible();
  // A 队员 by its 事项; a 小队 by its name (its page).
  await page.keyboard.press("Control+k");
  await find.fill("I8");
  await expect(hits.first()).toContainText("AMO 维护 · 第 6 轮");
  await find.fill("第 6 轮");
  await nav.locator('[data-testid="nav-find-row"][data-kind="squad"]').click();
  await expect(page.getByTestId("squad-page")).toBeVisible();
  await find.fill("xyz");
  await expect(nav.getByTestId("nav-find-results")).toContainText("没有找到「xyz」");
  await find.press("Escape");
  await expect(find).toHaveValue("");

  // Folded, the column leaves Ctrl K to the title bar's 搜索.
  await nav.getByTestId("nav-collapse").click();
  await page.keyboard.press("Control+k");
  await expect(page.getByTestId("search-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByTestId("nav-expand").click();

  // 没有等你: what waited is put away — the 小队 ended, the tasks archived; the running one is still in 在动.
  const r621 = (await who("R6-21 · 小队数据三处小改"))!.sessionId;
  for (const id of [r621, ap.id, second.id]) await studio.api("POST", `/api/sessions/${id}/interrupt`).catch(() => undefined);
  await expect.poll(() => statusOf(ap.id), { timeout: 30_000 }).not.toBe("awaiting-approval");
  await studio.api("PATCH", `/api/desk/squads/${squad.id}`, { end: true });
  for (const id of [ap.taskId, failed.taskId, done.taskId, two.id]) await studio.api("POST", `/api/tasks/${id}/archive`);
  await expect(nav.getByTestId("nav-waiting-none")).toBeVisible({ timeout: 15_000 });
  await screenshot(app, "studio", "sidebar-quiet", page);
  await dark(page, () => screenshot(app, "studio", "sidebar-quiet-dark", page));
});
