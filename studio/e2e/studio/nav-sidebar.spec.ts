// AMO Studio — R6-38, plans/done/sidebar-codex.md.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { DeskInfo, DeskSquads, Session, SquadSession, SquadView, StateSnapshot, StudioSettings, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";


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

test("左栏 A 版: one task per row, squad counts and one spinner, lead and latest conversation, search dialog", async () => {
  test.setTimeout(300_000);
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  studio = await launchStudio({ root, home: "list", env: { AMO_STUDIO_DESK_DIR: join(root, "AMO 工作台") } });
  const { page, app } = studio;
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 940));
  const state = () => studio!.api<StateSnapshot>("GET", "/api/state");
  const statusOf = async (id: string) => (await state()).sessions.find((s) => s.id === id)?.status;
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("project_mining") });
  const beta = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("BlockIsland") });
  // A turn that runs for minutes: a long command under 完全访问 (it does not stop to ask).
  const LONG = "[[shell: ping -n 900 127.0.0.1]]";
  const FULL = { permission: "full-auto" };
  const task = (title: string, workspaceId: string, text: string) => studio!.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title, workspaceId, firstSession: { profileId: "codex-mock", text, ...(text === LONG ? { options: FULL } : {}) } });
  const nav = page.locator("nav.scope-nav");

  const { session: run } = await task("R1 · 界面运行时加载", alpha.id, LONG);
  await expect.poll(() => statusOf(run.id), { timeout: 30_000 }).toBe("running");
  const row = (id: string) => nav.locator(`[data-testid="nav-task"][data-task-id="${id}"]`);
  await expect(row(run.taskId!).locator(".sb-spin")).toHaveCount(1);
  await expect(nav.getByTestId("nav-recent")).toHaveCount(0);
  expect((await nav.boundingBox())!.width).toBe(260);
  // While the column is open 快速找 is the search: none in the title bar.
  await expect(page.getByTestId("search-input")).toHaveCount(0);
  await expect(page.getByTestId("search-hint")).toHaveCount(0);

  // A 小队 with a 半自动 队员 stuck and an 自动档 one stuck (its 领队's, R6-33: not 等你).
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const { squad, session: leadSession } = await studio.api<{ squad: SquadView; session: Session }>("POST", "/api/desk/squads", { template: "AMO 维护", name: "AMO 维护 · 第 6 轮", workspaceId: alpha.id, session: { profileId: "codex-mock", title: "AMO 维护 · 第 6 轮 · 领队", text: "管 AMO 的维护" } });
  const lead = leadSession.id;
  const people = async () => (await studio!.api<DeskSquads>("GET", "/api/desk/squads")).squads.find((q) => q.id === squad.id)!.sessions;
  const who = async (item: string) => (await people()).find((s) => s.item === item);
  const send = (id: string, text: string) => studio!.api("POST", `/api/sessions/${id}/messages`, { text });
  const member = async (item: string, mode: "semi" | "auto", handoff: { summary: string; stuck?: boolean } | null, until: SquadSession["state"], text = "") => {
    await expect.poll(() => statusOf(lead), { timeout: 30_000 }).toBe("idle");
    await send(lead, `[[mcp: desk_session_start ${JSON.stringify({ text: "先看看", item, title: `${item.split(" ")[0]} 的会话`, mode })}]]`);
    await expect.poll(async () => (await who(item))?.state, { timeout: 45_000 }).toBe("idle");
    if (until === "idle") return;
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
  // R6-39: a large squad. Ten finished automatic members stay in the tooltip without inflating the review count.
  for (let i = 1; i <= 10; i++) await member(`S${i} · 维护检查`, "auto", null, "idle");
  await member("R6-22 · 检查配置", "auto", null, "running", LONG);
  await expect.poll(() => statusOf(lead)).toBe("idle");
  await send(lead, '[[mcp: decision_request {"question":"先处理哪项？","options":["列表","筛选"]}]]');
  await expect.poll(async () => (await people()).find((x) => x.sessionId === lead)?.state, { timeout: 30_000 }).toBe("asking");
  const i8 = (await who("I8 · 整套复验"))!.sessionId;
  const a2 = (await who("A2 · 自动卡住"))!.sessionId;

  for (const title of ["资源命名规范", "地图编辑器整理", "批量改表"]) await studio.api("POST", "/api/tasks", { title, workspaceId: alpha.id });
  const { task: muted } = await studio.api<{ task: Task }>("POST", "/api/tasks", { title: "掉落表校验", workspaceId: alpha.id });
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

  const approval = row(ap.taskId!);
  await expect(approval).toContainText("待批准");
  await expect(row(failed.taskId!)).toContainText("出错");
  await expect(row(done.taskId!).locator(".sb-unread")).toHaveCount(1);
  await expect(row(two.id)).toHaveCount(1);
  await expect(row(two.id)).toHaveAttribute("data-nav-session", second.id);
  await expect(row(two.id)).toHaveAttribute("title", /2 段对话.*\n最后更新/);
  await expect(row(two.id).locator(".sb-spin")).toHaveCount(1);

  const group = nav.locator(`[data-testid="nav-squad-group"][data-squad="${squad.id}"]`);
  const squadButton = group.getByTestId("nav-squad");
  const counts = squadButton.getByTestId("nav-squad-needs");
  await expect(squadButton.locator(".sb-spin")).toHaveCount(1);
  await expect(squadButton.getByTestId("nav-squad-dots")).toHaveCount(0);
  await expect(squadButton).toHaveAttribute("title", /I8 · 整套复验.*e2e 端口被占/);
  await expect(squadButton).toHaveAttribute("title", /S10 · 维护检查/);
  await expect.poll(async () => ((await squadButton.getAttribute("title"))?.match(/最后更新/g) ?? []).length).toBe(14);
  await expect(counts.locator(".sb-counts")).toHaveText("1 待决策 1 待审核");
  await expect(counts.locator(".sb-counts")).toBeVisible();
  await expect(counts.locator(".sb-total")).toBeHidden();
  await squadButton.click();
  const leadRow = group.getByTestId("nav-squad-lead");
  await expect(leadRow.locator(".name")).toHaveText("领队");
  await expect(leadRow).toHaveAttribute("data-session-id", lead);
  await expect(group.locator(".sb-under .nav-row")).toHaveCount(1);
  for (const id of [i8, a2]) await expect(nav.locator(`[data-nav-session="${id}"]`)).toHaveCount(0);

  await studio.api("PUT", "/api/settings", { pinnedTasks: [run.taskId], attention: { [run.taskId!]: "track", [muted.id]: "quiet" } });
  await expect(nav.getByTestId("nav-pinned-rows")).toContainText("R1 · 界面运行时加载");
  await expect(row(run.taskId!)).toHaveCount(1);
  await expect(row(muted.id).getByTestId("quiet-mark")).toBeVisible();
  await expect(nav.getByTestId("nav-project-more")).toHaveText("显示更多");
  const { task: common } = await studio.api<{ task: Task }>("POST", "/api/tasks", { title: "你好" });
  await expect(nav.getByTestId("nav-common-rows")).toContainText("你好");
  await expect(nav.locator(".nav-top .nav-row")).toHaveText(["新任务", "搜索Ctrl K", "全部任务", "工作台", "专题"]);
  await expect.poll(() => nav.locator(".nav-scroll > section").evaluateAll((sections) => sections.map((el) => el.getAttribute("aria-label")))).toEqual(["置顶", "小队", "项目", "对话"]);
  await page.mouse.move(800, 400);
  await screenshot(app, "studio", "sidebar-r639-light", page);
  await dark(page, () => screenshot(app, "studio", "sidebar-r639-dark", page));

  const project = nav.getByTestId("nav-project").filter({ has: page.getByTestId("scope-ws-project_mining") });
  await project.getByTestId("nav-project-chev").click();
  await expect(project.getByTestId("nav-tally")).toContainText("1 待批准");
  await expect(project.getByTestId("nav-tally").locator(".sb-spin")).toHaveCount(1);
  await project.getByTestId("nav-project-chev").click();
  await approval.click();
  await expect(page.getByTestId("task-title")).toContainText("T20 · 私服转连风险评估");
  await expect(approval).toHaveAttribute("aria-current", "true");
  await leadRow.click();
  await expect(page.getByTestId("squad-page").getByTestId("thread-head")).toContainText("领队");
  await row(two.id).click();
  await expect(page.getByTestId("task-title")).toContainText("新风格探索");
  await expect(page.locator(`[data-testid="session-row"][data-session-id="${second.id}"]`)).toHaveAttribute("aria-current", "true");
  await row(common.id).click();
  await expect(page.getByTestId("task-title")).toHaveText("你好");

  await nav.getByTestId("scope-all").click();
  await expect(page.getByTestId("task-list")).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1000, 720));
  const handle = page.getByRole("separator", { name: "调整左栏宽度" });
  const b = (await handle.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + 200);
  await page.mouse.down();
  await page.mouse.move(b.x - 100, b.y + 200, { steps: 5 });
  await page.mouse.up();
  await page.mouse.move(800, 400);
  await expect.poll(async () => (await nav.boundingBox())!.width).toBe(180);
  await nav.locator(".nav-scroll").evaluate((el) => el.scrollTo(0, 0));
  expect(await nav.locator(".nav-scroll, .nav-bottom").evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth))).toBe(true);
  expect(await nav.getByTestId("host-status").evaluate((el) => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1)).toBe(true);
  // A status must not borrow the chat approval card's padding or cover the adjacent task.
  expect(await nav.locator(".sb-one .sb-st").evaluateAll((marks) => marks.every((mark) => {
    const box = mark.getBoundingClientRect();
    const row = mark.parentElement!.getBoundingClientRect();
    return box.top >= row.top && box.bottom <= row.bottom && box.right <= row.right;
  }))).toBe(true);
  await expect(counts.locator(".sb-counts")).toBeHidden();
  await expect(counts.locator(".sb-total")).toBeVisible();
  await expect(counts.locator(".sb-total")).toHaveText("2 等你");
  await expect(squadButton.locator(".sb-spin")).toHaveCount(1);
  expect(await squadButton.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
  await screenshot(app, "studio", "sidebar-r639-narrow", page);
  await handle.dblclick();

  await page.keyboard.press("Control+k");
  const find = page.getByTestId("nav-find");
  await expect(find).toBeFocused();
  await find.fill("R1");
  const hits = page.getByTestId("nav-find-row");
  await expect(hits.first()).toContainText("R1 · 界面运行时加载");
  await expect(hits.first()).toContainText("project_mining");
  await expect(nav.getByTestId("nav-pinned-rows")).toBeVisible();
  await screenshot(app, "studio", "sidebar-r638-search", page);
  await find.press("Enter");
  await expect(page.getByTestId("task-title")).toContainText("R1 · 界面运行时加载");
  await expect(find).toHaveCount(0);
  await nav.getByTestId("nav-search").click();
  await find.fill("I8");
  await expect(hits.first()).toContainText("AMO 维护 · 第 6 轮");
  await find.fill("第 6 轮");
  await page.locator('[data-testid="nav-find-row"][data-kind="squad"]').click();
  await expect(page.getByTestId("squad-page")).toBeVisible();
  await page.keyboard.press("Control+k");
  await find.fill("xyz");
  await expect(page.getByTestId("nav-find-results")).toContainText("没有找到「xyz」");
  await find.press("Escape");
  await expect(find).toHaveCount(0);
  await nav.getByTestId("nav-collapse").click();
  await page.keyboard.press("Control+k");
  await expect(page.getByTestId("search-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByTestId("nav-expand").click();
});

test("左栏 A 版: 显示更多, hover actions, pin, rename and archive", async () => {
  studio = await launchStudio({ home: "list" });
  const { page } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  for (let i = 1; i <= 7; i++) await studio.api("POST", "/api/tasks", { title: `项目任务 ${i}`, workspaceId: ws.id });
  const nav = page.locator("nav.scope-nav");
  const rows = nav.getByTestId("nav-task");
  const more = nav.getByTestId("nav-project-more");
  await expect(more).toHaveText("显示更多");
  await expect(rows).toHaveCount(5);
  await more.click();
  await expect(rows).toHaveCount(7);
  const first = rows.filter({ hasText: "项目任务 1" });
  await first.hover();
  await first.locator("..").getByTestId("nav-more").click();
  await expect(page.getByRole("menuitem", { name: "复制编号" })).toBeVisible();
  await screenshot(studio.app, "studio", "sidebar-r638-menu", page);
  await page.getByTestId("nav-task-pin").click();
  await expect(nav.getByTestId("nav-pinned-rows")).toContainText("项目任务 1");
  await expect(rows).toHaveCount(7);
  await first.click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名" }).click();
  const field = nav.getByRole("textbox", { name: "任务名" });
  await field.fill("新名字");
  await field.press("Enter");
  const renamed = rows.filter({ hasText: "新名字" });
  await renamed.click({ button: "right" });
  await expect(page.getByTestId("nav-task-pin")).toHaveText("取消置顶");
  await page.getByTestId("nav-task-pin").click();
  await expect(nav.getByTestId("nav-pinned-rows")).toHaveCount(0);
  await renamed.hover();
  await renamed.locator("..").getByTestId("nav-archive").click();
  await page.getByTestId("nav-archive-confirm").getByTestId("confirm-action").click();
  await expect(renamed).toHaveCount(0);
  await expect(rows).toHaveCount(6);
});

test("R6-40: mixed sidebar pins keep their order and open their own pages without duplicate children", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  studio = await launchStudio({ root, home: "list", env: { AMO_STUDIO_DESK_DIR: join(root, "AMO 工作台") } });
  const { page, app } = studio;
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 890));
  const settings = () => studio!.api<StudioSettings>("GET", "/api/settings");
  const state = () => studio!.api<StateSnapshot>("GET", "/api/state");
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("project_mining") });
  const { task } = await studio.api<{ task: Task }>("POST", "/api/tasks", { title: "核对新手引导", workspaceId: ws.id });
  await studio.api("POST", "/api/tasks", { title: "检查地图资源", workspaceId: ws.id });
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const { squad, session } = await studio.api<{ squad: SquadView; session: Session }>("POST", "/api/desk/squads", {
    template: "AMO 维护", name: "战斗体验", workspaceId: ws.id, session: { profileId: "codex-mock", title: "梳理工程", text: "先看一下" },
  });
  await expect.poll(async () => (await state()).sessions.find((s) => s.id === session.id)?.status, { timeout: 30_000 }).toBe("idle");
  await studio.api("POST", `/api/sessions/${session.id}/messages`, { text: '[[mcp: desk_session_start {"title":"伤害公式","item":"伤害公式","text":"检查伤害","mode":"semi"}]]' });
  const member = async () => (await state()).squads?.find((q) => q.id === squad.id)?.sessions.find((p) => p.role === "member");
  await expect.poll(async () => (await member())?.state, { timeout: 30_000 }).toBe("idle");
  const id = (await member())!.sessionId;
  const nav = page.locator("nav.scope-nav");
  const pinned = nav.getByTestId("nav-pinned");
  const taskRow = nav.locator(`[data-testid="nav-task"][data-task-id="${task.id}"]`);
  const project = nav.getByTestId("scope-ws-project_mining");
  const team = nav.getByTestId("nav-squad");
  const lead = nav.getByTestId("nav-squad-lead");
  const pin = page.getByTestId("nav-pin-item");
  const order = () => pinned.locator(":scope > [data-pin]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-pin")));
  const t = `task:${task.id}`, p = `project:${ws.id}`, q = `squad:${squad.id}`, m = `session:${id}`, l = `session:${session.id}`;
  await taskRow.click({ button: "right" });
  await page.getByTestId("nav-task-pin").click();
  await expect.poll(order).toEqual([t]);
  await expect.poll(async () => (await settings()).pinnedTasks).toContain(task.id);
  await expect(nav.getByRole("region", { name: "项目" })).not.toContainText(task.title);
  await project.hover();
  await project.locator("..").getByTestId("nav-project-more-btn").click();
  await pin.click();
  await expect.poll(order).toEqual([t, p]);
  await expect(project).toHaveCount(1);
  await expect(taskRow).toHaveCount(1);
  await expect(pinned.getByTestId("nav-project")).toContainText("检查地图资源");
  await expect(pinned.getByTestId("nav-project")).not.toContainText(task.title);
  await team.click({ button: "right" });
  await pin.click();
  await expect.poll(order).toEqual([t, p, q]);
  await expect(nav.getByTestId("nav-squads").getByTestId("nav-squad")).toHaveCount(0);
  await team.click();
  await lead.click();
  const treeRow = page.locator(`[data-testid="squad-row"][data-session="${id}"]`);
  await treeRow.hover();
  await treeRow.locator("..").getByTestId("squad-tree-menu").click();
  await pin.click();
  await expect.poll(order).toEqual([t, p, q, m]);
  const memberRow = pinned.getByTestId("nav-squad-session");
  await expect(memberRow).toContainText("伤害公式");
  await expect(memberRow).toContainText(squad.name);
  await memberRow.click();
  await expect(treeRow).toHaveAttribute("aria-current", "true");
  await lead.click({ button: "right" });
  await pin.click();
  await expect.poll(order).toEqual([t, p, q, m, l]);
  await expect(lead).toHaveCount(1);
  await expect(team.locator("../..").getByTestId("nav-squad-lead")).toHaveCount(0);
  await lead.click();
  await expect(page.locator(`[data-testid="squad-row"][data-session="${session.id}"]`)).toHaveAttribute("aria-current", "true");

  await team.dragTo(taskRow, { targetPosition: { x: 30, y: 4 } });
  await expect.poll(order).toEqual([q, t, p, m, l]);
  await memberRow.dragTo(project, { targetPosition: { x: 30, y: 4 } });
  await expect.poll(order).toEqual([q, t, m, p, l]);
  await page.reload();
  await expect.poll(order).toEqual([q, t, m, p, l]);
  await page.mouse.move(850, 300);
  await screenshot(app, "studio", "sidebar-r640-light", page);
  await dark(page, () => screenshot(app, "studio", "sidebar-r640-dark", page));

  await lead.click({ button: "right" });
  await expect(pin).toHaveText("取消置顶");
  await pin.click();
  await expect.poll(order).toEqual([q, t, m, p]);
  await expect(pinned.getByTestId("nav-squad-group").getByTestId("nav-squad-lead")).toHaveCount(1);
  await treeRow.click({ button: "right" });
  await expect(pin).toHaveText("取消置顶");
  await pin.click();
  await expect.poll(order).toEqual([q, t, p]);
  await team.hover();
  await pinned.getByTestId("nav-squad-more").click();
  await pin.click();
  await expect.poll(order).toEqual([t, p]);
  await expect(nav.getByTestId("nav-squads")).toContainText(squad.name);
  await project.click({ button: "right" });
  await pin.click();
  await expect.poll(order).toEqual([t]);
  await expect(nav.getByRole("region", { name: "项目" })).toContainText(ws.name);

  await taskRow.click({ button: "right" });
  await page.getByTestId("attention-track").click();
  await expect.poll(async () => (await settings()).attention?.[task.id]).toBe("track");
  await taskRow.click({ button: "right" });
  await page.getByTestId("nav-task-pin").click();
  await expect(pinned).toHaveCount(0);
  await expect(taskRow.getByTestId("squad-tracked")).toBeVisible();
  await expect(page.getByTestId("toast").last()).toContainText("已从置顶移走，仍在追踪（Focus 照旧置顶）");
  expect((await settings()).attention?.[task.id]).toBe("track");
  await page.reload();
  await expect(nav.getByRole("region", { name: "项目" }).getByTestId("squad-tracked")).toBeVisible();
  await expect(pinned).toHaveCount(0);

  // A tracked squad conversation can leave the sidebar without leaving Focus. Archiving drops all related pins.
  await lead.click({ button: "right" });
  await page.getByTestId("attention-track").click();
  await expect.poll(order).toEqual([l]);
  await lead.click({ button: "right" });
  await pin.click();
  await expect(nav.getByTestId("nav-squads").getByTestId("squad-tracked")).toBeVisible();
  expect((await settings()).attention?.[session.id]).toBe("track");
  await team.click({ button: "right" });
  await pin.click();
  await expect.poll(order).toEqual([q]);
  await lead.click({ button: "right" });
  await pin.click();
  await expect.poll(order).toEqual([q, l]);
  await studio.api("PATCH", `/api/desk/squads/${squad.id}`, { end: true });
  await expect(pinned).toHaveCount(0);
  await studio.api("PATCH", `/api/desk/squads/${squad.id}`, { end: false });
  await expect(team).toBeVisible();
  await expect(pinned).toHaveCount(0);
  expect((await settings()).navPins).toEqual([]);
});
