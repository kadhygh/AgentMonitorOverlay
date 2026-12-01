import { expect, test } from "@playwright/test";
import type { Session, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// 任务列表 (2026-12-01, plans/done/task-list.md): the home page instead of the board — tasks by latest activity in tiers,
// one Everything-style filter box with chips and 快捷标签, closing tasks from the list, the 归档助手, the archived panel
// finding sessions, 设置 → 任务 (显示看板, 自动命名) and the session ⋯'s 自动命名.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

const DAY = 86_400_000;

async function setup(s: Studio) {
  const { page } = s;
  await expect(page.getByTestId("host-status")).toHaveText("Host 运行中");
  const game = (await s.api<Workspace>("POST", "/api/workspaces", { path: s.workspace("survivor_io") })) as Workspace;
  const tools = (await s.api<Workspace>("POST", "/api/workspaces", { path: s.workspace("Block") })) as Workspace;
  await s.api("PUT", "/api/settings", { projectGroups: [{ name: "游戏", description: "", workspaceIds: [game.id, tools.id] }] });
  const waiting = await s.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "校验掉落表", workspaceId: game.id, firstSession: { profileId: "codex-mock", text: "[[shell: cmd /c echo check]]" } });
  const quiet = await s.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "热更排查", workspaceId: game.id, firstSession: { profileId: "codex-mock", text: "看一下正式桶" } });
  const todo = await s.api<{ task: Task }>("POST", "/api/tasks", { title: "砖块关卡数值", workspaceId: tools.id });
  const common = await s.api<{ task: Task }>("POST", "/api/tasks", { title: "随手问一句" });
  return { game, tools, waiting, quiet, todo, common };
}

test("the task list: tiers, marks, the filter box, quick tags, pins, archiving with undo", async () => {
  studio = await launchStudio({ home: "list" });
  const { page } = studio;
  const t = await setup(studio);
  const tabs = page.locator(".view-tabs").getByRole("button");
  await expect(tabs).toHaveText(["列表", "看板", "画布"]);
  await expect(tabs.first()).toHaveAttribute("aria-current", "page");
  // On the list, the jump search is a hint; Ctrl K still opens it.
  await expect(page.getByTestId("search-hint")).toBeVisible();
  await page.keyboard.press("Control+K");
  await expect(page.getByTestId("search-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  const list = page.getByTestId("task-list");
  const rows = list.getByTestId("list-row");
  await expect(rows).toHaveCount(4);
  await expect(list.getByTestId("tier-today").getByTestId("list-row")).toHaveCount(4);
  await expect(list.locator(`[data-task-id="${t.waiting.task.id}"]`)).toHaveAttribute("data-status", "waiting", { timeout: 30_000 });
  await expect(list.locator(`[data-task-id="${t.quiet.task.id}"]`)).toHaveAttribute("data-status", "idle", { timeout: 30_000 });
  await expect(list.locator(`[data-task-id="${t.todo.task.id}"]`)).toHaveAttribute("data-status", "todo");
  await expect(page.getByTestId("filter-waiting")).toHaveText("! 等你 1");
  // Sessions first (plans/done/task-list-sessions.md): the session's title leads, its latest words follow.
  const waitingRow = list.locator(`[data-task-id="${t.waiting.task.id}"]`);
  await expect(waitingRow.getByTestId("list-session")).toHaveAttribute("data-session-id", t.waiting.session.id);
  await expect(waitingRow.getByTestId("list-latest")).toContainText("等你批准：", { timeout: 30_000 });
  // 任务标记 (2026-12-01): several side by side before the name, in one order (主控, then 值守); none on an ordinary task.
  await studio.api("PATCH", `/api/tasks/${t.quiet.task.id}`, { lead: true });
  await studio.api("POST", "/api/duty/items", { title: "早上看正式桶", enabled: true, schedule: { every: 3600 }, action: { kind: "session", profileId: "codex-mock", prompt: "看一眼", taskId: t.quiet.task.id } });
  const quietMarks = list.locator(`[data-task-id="${t.quiet.task.id}"]`).getByTestId("task-marks").getByTestId(/^mark-/);
  await expect(quietMarks).toHaveText(["主控", "值守"]);
  await expect(quietMarks.last()).toHaveAttribute("title", /早上看正式桶/);
  await expect(list.locator(`[data-task-id="${t.todo.task.id}"]`).getByTestId("task-marks")).toHaveCount(0);
  await screenshot(studio.app, "studio", "TL1-list", page);
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await screenshot(studio.app, "studio", "TL1-list-dark", page);
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));

  // Typing filters at once: words AND, | OR, ! NOT, a path matches the project's folder.
  const input = page.getByTestId("task-filter-input");
  await input.fill("关卡|热更");
  await expect(rows).toHaveCount(2);
  await input.fill("游戏 !热更");
  await expect(rows).toHaveCount(2);
  await input.fill(`${studio.workspace("Block").replace(/\\/g, "/")}`);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("砖块关卡数值");
  // A session name finds its task, and says which session.
  await input.fill("正式桶");
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByTestId("list-session")).toContainText("看一下正式桶");

  // A suggestion turns the word into a chip; the left column lights the project; Backspace takes the chip off.
  await input.fill("surv");
  await expect(page.getByTestId("task-filter-hints")).toContainText("survivor_io");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("filter-chip")).toHaveText(/项目：survivor_io/);
  await expect(input).toHaveValue("");
  await expect(rows).toHaveCount(2);
  await expect(page.getByTestId("scope-ws-survivor_io")).toHaveAttribute("aria-current", "true");
  await screenshot(studio.app, "studio", "TL2-chip", page);
  await page.getByTestId("task-filter-help").click();
  await expect(page.getByTestId("task-filter-help-pop")).toContainText("t:无");
  await screenshot(studio.app, "studio", "TL3-help", page);
  await page.getByTestId("task-filter-help").click();
  await input.focus();
  await page.keyboard.press("Backspace");
  await expect(page.getByTestId("filter-chip")).toHaveCount(0);
  await expect(rows).toHaveCount(4);

  // The left column sets the filter to that one chip; 全部任务 clears it.
  await page.getByTestId("scope-ws-Block").click();
  await expect(page.getByTestId("filter-chip")).toHaveText(/项目：Block/);
  await expect(rows).toHaveCount(1);
  await page.getByTestId("scope-all").click();
  await expect(page.getByTestId("filter-chip")).toHaveCount(0);

  // 存为标签, applied and taken off with a click, deleted with 撤销.
  // 待办: never had a session (the common-space one too).
  await input.fill("s:等你|待办");
  await expect(rows).toHaveCount(3);
  await page.getByTestId("filter-save").click();
  await expect(page.getByTestId("filter-save-name")).toHaveValue("s:等你|待办");
  await page.getByTestId("filter-save-name").fill("要处理");
  await page.getByTestId("filter-save-ok").click();
  await expect(page.getByTestId("filter-saved")).toContainText("要处理");
  const tag = page.getByTestId("quick-tag").filter({ hasText: "要处理" });
  await expect(tag).toHaveClass(/lit/);
  await page.getByTestId("task-filter-clear").click();
  await expect(rows).toHaveCount(4);
  await tag.getByRole("button", { name: "要处理", exact: true }).click();
  await expect(input).toHaveValue("s:等你|待办");
  await expect(rows).toHaveCount(3);
  await screenshot(studio.app, "studio", "TL4-quick-tag", page);
  await tag.getByRole("button", { name: "要处理", exact: true }).click();
  await expect(rows).toHaveCount(4);
  await tag.hover();
  await tag.getByTestId("quick-tag-delete").click();
  await expect(page.getByTestId("quick-tag")).toHaveCount(0);
  await page.getByTestId("quick-tag-undo").click();
  await expect(page.getByTestId("quick-tag")).toHaveCount(1);

  // 钉住 puts a task in its own tier on top.
  const todoRow = list.locator(`[data-task-id="${t.todo.task.id}"]`);
  await todoRow.hover();
  await todoRow.getByTestId("list-pin").click();
  await expect(list.getByTestId("tier-pinned").getByTestId("list-row")).toHaveCount(1);

  // Several ticked (Ctrl click) and archived at once; 撤销 brings them back.
  await list.locator(`[data-task-id="${t.common.task.id}"] .tl-main`).click({ modifiers: ["Control"] });
  await list.locator(`[data-task-id="${t.quiet.task.id}"] .tl-main`).click({ modifiers: ["Control"] });
  await expect(page.getByTestId("list-selection")).toContainText("已选 2 个");
  await screenshot(studio.app, "studio", "TL5-selection", page);
  await page.getByTestId("list-archive-selected").click();
  await expect(rows).toHaveCount(2);
  await expect(page.getByTestId("list-undo-bar")).toContainText("已归档 2 个任务");
  await page.getByTestId("list-undo").click();
  await expect(rows).toHaveCount(4);

  // The archived panel finds a task by a session's name and opens that session.
  await list.locator(`[data-task-id="${t.quiet.task.id}"]`).hover();
  await list.locator(`[data-task-id="${t.quiet.task.id}"]`).getByTestId("list-archive").click();
  await expect(rows).toHaveCount(3);
  await page.getByTestId("archived-open").click();
  await page.getByTestId("archived-filter").fill("正式桶");
  await expect(page.getByTestId("archived-session")).toContainText("看一下正式桶");
  await screenshot(studio.app, "studio", "TL6-archived", page);
  await page.getByTestId("archived-session").click();
  await expect(page.getByTestId("session-archived-banner").or(page.getByText("已归档 · 只读").first())).toBeVisible();
  await page.locator(".view-tabs").getByRole("button", { name: "列表", exact: true }).click();
  await expect(rows).toHaveCount(3);
});

test("更早 folds, 整理… opens the 归档助手; 设置 hides the board and sets up 自动命名", async () => {
  studio = await launchStudio({ home: "list" });
  const { page } = studio;
  const t = await setup(studio);
  await expect(page.getByTestId("list-row")).toHaveCount(4);
  await studio.api("PUT", "/api/settings", { pinnedTasks: [t.todo.task.id] });
  // Twenty days later (the page's clock): everything not pinned is 更早, folded, and past the helper's 14 days.
  await page.clock.setFixedTime(new Date(Date.now() + 20 * DAY));
  await page.getByTestId("task-filter-input").fill("x");
  await page.getByTestId("task-filter-clear").click();
  const older = page.getByTestId("tier-older");
  await expect(older.locator(".tl-tier-fold")).toHaveAttribute("aria-expanded", "false");
  await expect(older.locator(".tl-tier-count")).toHaveText("3");
  await screenshot(studio.app, "studio", "TL7-older-folded", page);

  await older.getByTestId("list-tidy").click();
  const helper = page.getByTestId("archive-helper");
  await expect(helper.getByTestId("helper-row")).toHaveCount(4, { timeout: 30_000 });
  // Pinned and waiting: listed, not ticked.
  await expect(helper.locator(`[data-task-id="${t.todo.task.id}"] input`)).not.toBeChecked();
  await expect(helper.locator(`[data-task-id="${t.waiting.task.id}"] input`)).not.toBeChecked();
  await expect(helper.locator(`[data-task-id="${t.common.task.id}"] input`)).toBeChecked();
  await expect(helper.getByTestId("helper-archive")).toHaveText("归档选中的 2 个");
  await screenshot(studio.app, "studio", "TL8-archive-helper", page);
  await helper.getByTestId("helper-filter-input").fill("p:survivor");
  await expect(helper.getByTestId("helper-row")).toHaveCount(2);
  await expect(helper.getByTestId("helper-archive")).toHaveText("归档选中的 1 个");
  await helper.getByTestId("helper-archive").click();
  await expect(helper.getByTestId("helper-done")).toContainText("已归档 1 个任务");
  await helper.getByTestId("helper-undo").click();
  await expect(helper.getByTestId("helper-done")).toHaveCount(0);
  await helper.getByRole("button", { name: "关闭" }).click();
  await page.clock.setFixedTime(new Date());

  // 设置 → 任务: 显示看板 off takes the tab away; 自动命名 needs a channel.
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("dialog", { name: "设置" }).getByRole("tab", { name: "任务", exact: true }).click();
  // No channel with a key: this computer's Claude Code and Codex are still there.
  const namer = page.getByTestId("auto-title-channel");
  await expect(namer.locator("option")).toHaveText(["不用（不自动命名）", "本机 Claude Code", "本机 Codex"]);
  await namer.selectOption({ label: "本机 Codex" });
  await expect(page.getByTestId("auto-title-local-note")).toContainText("codex exec");
  await namer.selectOption({ label: "不用（不自动命名）" });
  await expect(page.getByTestId("auto-title-local-note")).toHaveCount(0);
  await page.getByTestId("settings-show-board").uncheck();
  await expect(page.locator(".view-tabs").getByRole("button")).toHaveText(["列表", "画布"]);
  await screenshot(studio.app, "studio", "TL9-settings-tasks", page);
  await page.keyboard.press("Escape");

  // The session's ⋯: 自动命名 greyed, saying where to choose the model.
  await page.getByTestId("list-row").filter({ hasText: "校验掉落表" }).locator(".tl-main").click();
  await page.getByTestId("session-more").click();
  await expect(page.getByTestId("session-auto-title")).toBeDisabled();
  await expect(page.getByTestId("session-auto-title-off")).toContainText("设置 → 任务 → 自动命名");
});

test("a task with several sessions: a thin head, its sessions under it, past three folded", async () => {
  studio = await launchStudio({ home: "list" });
  const { page } = studio;
  const t = await setup(studio);
  for (const text of ["第二个", "第三个", "第四个", "第五个"]) await studio.api<Session>("POST", `/api/tasks/${t.quiet.task.id}/sessions`, { profileId: "codex-mock", text });
  const group = page.getByTestId("task-list").locator(`[data-task-id="${t.quiet.task.id}"]`);
  await expect(group.locator(".tl-ghead")).toContainText("热更排查");
  await expect(group.locator(".tl-ghead")).toContainText("5 个会话");
  await expect(group.getByTestId("list-session")).toHaveCount(3);
  await expect(group.getByTestId("list-more-sessions")).toContainText("还有 2 个会话");
  // Each session row says how its last reply begins.
  await expect(group.getByTestId("list-latest").first()).toContainText("AI：", { timeout: 30_000 });
  await screenshot(studio.app, "studio", "TL10-session-group", page);
  // Dark, and a wide window: the list stops at 1480px and stands in the middle.
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await screenshot(studio.app, "studio", "TL10-session-group-dark", page);
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  await studio.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible())!.setSize(2200, 900));
  await expect.poll(async () => (await page.getByTestId("task-list").locator(".tl-body").boundingBox())?.width).toBeLessThanOrEqual(1480);
  await screenshot(studio.app, "studio", "TL11-wide", page);
  // By the last reply, newest first (2026-12-02, the user: 按照回复的顺序走), not the task page's order: once all five have
  // answered, the task's first session answers again and comes to the top.
  const quietSessions = async () => (await studio!.api<{ sessions: Session[] }>("GET", "/api/state")).sessions.filter((s) => s.taskId === t.quiet.task.id);
  await expect.poll(async () => (await quietSessions()).every((s) => s.endedAt), { timeout: 30_000 }).toBe(true);
  const firstEnded = (await quietSessions()).find((s) => s.id === t.quiet.session.id)!.endedAt;
  await studio.api("POST", `/api/sessions/${t.quiet.session.id}/messages`, { text: "再看一下" });
  await expect.poll(async () => (await quietSessions()).find((s) => s.id === t.quiet.session.id)!.endedAt, { timeout: 30_000 }).not.toBe(firstEnded);
  await expect(group.getByTestId("list-session").first()).toHaveAttribute("data-session-id", t.quiet.session.id);
  await group.getByTestId("list-more-sessions").click();
  await expect(group.getByTestId("list-session")).toHaveCount(5);
  // A session row opens that session.
  await group.getByTestId("list-session").filter({ hasText: "看一下正式桶" }).click();
  await expect(page.getByTestId("thread")).toContainText("看一下正式桶");
  await expect(page.getByTestId("thread")).not.toContainText("第五个");
});
