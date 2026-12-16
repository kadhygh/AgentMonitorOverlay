// AMO Studio — e2e of the 小队界面 (R4-2, 2026-12-07, plans/squad-view.md 第 3 批).
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { CanvasDoc, DeskInfo, DeskSquads, Session, SquadSession, SquadView, StateSnapshot, Task, Topic, Workspace } from "@amo-studio/protocol";
import { clickClosing, launchStudio, screenshot, type Studio } from "../support/studio.js";

// A 小队 with a 领队 of its own and 队员 in every state the mock can make (等你批准, 在问你, 卡住, 交接了, 在跑, 空闲), and one
// led from a task (as those before R3-25): the left column, the 小队页, the list, Focus, 「需要你」 and 搜索 say the same and
// all open the 小队页.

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

test("小队界面: nothing of it with 工作台 off; on, the left column, the 小队页, the list, Focus, 需要你 and 搜索 show who does what and what waits", async () => {
  test.setTimeout(300_000);
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  studio = await launchStudio({ root, home: "list", env: { AMO_STUDIO_DESK_DIR: join(root, "AMO 工作台") } });
  const { page, app } = studio;
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const { session: old } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "老的维护任务", workspaceId: alpha.id, firstSession: { profileId: "codex-mock", text: "你好" } });

  // Off: no 小队 in the left column nor the list. Turned on: there at once, with none yet.
  await expect(page.getByTestId("list-row")).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByTestId("nav-squads")).toHaveCount(0);
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  await expect(page.getByTestId("nav-squads")).toBeVisible();
  await expect(page.getByTestId("tier-squads")).toHaveCount(0);
  const info = await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const { task: deskTask } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "工作台主控", workspaceId: info.workspaceId, firstSession: { profileId: "codex-mock", text: "你好" } });
  await studio.api("POST", "/api/desk/task", { taskId: deskTask.id });
  await page.getByTestId("nav-squads-none").click();
  await expect(page.getByTestId("squad-none")).toContainText("还没有小队");
  await screenshot(app, "studio", "squad-page-none", page);

  // 起一个小队: the new-task page with 「小队」 picked; the 小队's page opens on its 领队, who has no 队员 yet.
  await page.getByTestId("squad-new").click();
  await expect(page.getByTestId("draft-squad-none")).toHaveAttribute("aria-pressed", "false");
  await page.locator('[data-testid="draft-squad-template"][data-name="AMO 维护"]').click();
  await page.getByRole("group", { name: "项目" }).getByRole("button", { name: "alpha" }).click();
  await page.getByRole("group", { name: "模型" }).getByTestId("model-tile").filter({ hasText: "Mock 模型" }).click();
  await page.getByLabel("第一句话").fill("管 AMO 的维护");
  await page.getByTestId("draft-start").click();
  const squadPage = page.getByTestId("squad-page");
  await expect(squadPage).toBeVisible({ timeout: 60_000 });
  await expect(squadPage).toContainText("还没有队员");
  await expect(squadPage.getByTestId("msg-agent").last()).toContainText("MOCK", { timeout: 60_000 });
  await screenshot(app, "studio", "squad-page-lead-only", page);

  const squads = async () => (await studio!.api<DeskSquads>("GET", "/api/desk/squads")).squads;
  const squad = (await squads())[0]!;
  const lead = squad.lead.sessionId;
  const people = async () => (await squads()).find((q) => q.id === squad.id)!.sessions;
  const who = async (item: string) => (await people()).find((s) => s.item === item);
  const stateOf = async (item: string) => (await who(item))?.state;
  const send = (id: string, text: string) => studio!.api("POST", `/api/sessions/${id}/messages`, { text });
  const leadIdle = () => expect.poll(async () => (await studio!.api<StateSnapshot>("GET", "/api/state")).sessions.find((s) => s.id === lead)!.status, { timeout: 30_000 }).toBe("idle");
  const member = async (item: string, text: string, until: SquadSession["state"], more: { model?: string } = {}) => {
    await leadIdle();
    await send(lead, `[[mcp: desk_session_start ${JSON.stringify({ text, item, title: `${item.split(" ")[0]} 的会话`, ...more })}]]`);
    await expect.poll(() => stateOf(item), { timeout: 45_000 }).toBe(until);
  };
  await member("R1 · 发版说明", "看看发版说明", "idle");
  await send((await who("R1 · 发版说明"))!.sessionId, '[[mcp: handoff_submit {"summary":"写完了"}]]');
  await expect.poll(() => stateOf("R1 · 发版说明"), { timeout: 30_000 }).toBe("handed");
  await member("R2 · 打包前检查", "[[shell: cmd /c echo squad]]", "approval");
  await member("R3 · 列表的筛选要不要按小队分", "先看看", "idle");
  await send((await who("R3 · 列表的筛选要不要按小队分"))!.sessionId, '[[mcp: decision_request {"question":"先修列表还是筛选？","options":["列表","筛选"]}]]');
  await expect.poll(() => stateOf("R3 · 列表的筛选要不要按小队分"), { timeout: 30_000 }).toBe("asking");
  await member("R4 · 旧数据迁移", "先看看", "idle");
  await send((await who("R4 · 旧数据迁移"))!.sessionId, '[[mcp: handoff_submit {"summary":"缺一份备份，做不下去","stuck":true}]]');
  await expect.poll(() => stateOf("R4 · 旧数据迁移"), { timeout: 30_000 }).toBe("stuck");
  // Many: the rest only there.
  // R5-17: R5 opens a subagent (the Claude mock does), R11 gets a fork: they hang under them, not as 队员.
  for (let n = 5; n <= 12; n++) await member(`R${n} · 小修 ${n}`, "修一下", "idle", n === 5 ? { model: "claude-mock" } : {});
  const r5 = (await who("R5 · 小修 5"))!.sessionId;
  const r11 = (await who("R11 · 小修 11"))!.sessionId;
  // Its first message opens with the 小队's words, which the mock does not read a spawn from.
  await send(r5, "[[spawn: helper: say hi]]");
  await expect.poll(async () => (await studio!.api<StateSnapshot>("GET", "/api/state")).sessions.some((s) => s.kind === "sub" && s.parentId === r5 && s.status === "completed"), { timeout: 60_000 }).toBe(true);
  // A fork of the 小队's own session is the 小队's too (the Host lists it once it reads the 小队 again): under R11 either way.
  const fork = await studio.api<Session>("POST", `/api/sessions/${r11}/fork`, { as: "sub", title: "R11 · 换个做法" });
  // The 领队 was woken by the two handoffs and is done with them.
  await leadIdle();

  // The left column and the page: 3 want the person (批准, 提问, 卡住), over the tree.
  const navRow = page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`);
  await expect(navRow.getByTestId("nav-squad-needs")).toHaveText("! 3", { timeout: 15_000 });
  await expect(page.getByTestId("needs-you")).toHaveText("需要你 3");
  const needs = squadPage.getByTestId("squad-need");
  await expect(needs).toHaveCount(3);
  await expect(needs.filter({ hasText: "R3" })).toContainText("先修列表还是筛选？");
  await expect(squadPage.locator(`[data-testid="squad-row"]:not([data-session="${fork.id}"])`)).toHaveCount(13);
  await expect(squadPage.getByTestId("squad-row").first()).toHaveAttribute("data-role", "lead");
  // 做法 A (R5-17): the task page's rows; a 队员 a 委派会话 under its 领队, what it opened folded under 「▸ N」 when done.
  await expect(squadPage.locator(`[data-testid="squad-row"][data-session="${r5}"]`)).toHaveAttribute("data-kind", "delegated");
  await expect(squadPage.getByTestId("squad-extra-row")).toHaveCount(0);
  await expect(squadPage.locator(`[data-testid="squad-fold"][data-session="${r5}"]`)).toHaveText("▸ 1");
  await squadPage.locator(`[data-testid="squad-fold"][data-session="${r5}"]`).click();
  await squadPage.locator(`[data-testid="squad-fold"][data-session="${r11}"]`).click();
  await expect(squadPage.locator('[data-testid="squad-extra-row"][data-kind="sub"]')).toContainText("helper");
  await expect(squadPage.locator(`[data-session="${fork.id}"][data-kind="fork"]`)).toContainText("R11 · 换个做法");
  // Picked, its conversation opens here and the words under the tree say what it is.
  await squadPage.locator('[data-testid="squad-extra-row"][data-kind="sub"]').click();
  await expect(squadPage.getByTestId("thread-head")).toContainText("helper");
  await expect(squadPage.getByTestId("squad-detail")).toContainText("子 agent");
  await expect(squadPage.getByTestId("squad-detail")).toContainText("由「R5 · 小修 5」开的");
  await screenshot(app, "studio", "squad-page-tree", page);
  await dark(page, () => screenshot(app, "studio", "squad-page-tree-dark", page));
  await squadPage.locator(`[data-testid="squad-row"][data-session="${lead}"]`).click();
  // Gone again, so the list below counts as before.
  await studio.api("POST", `/api/sessions/${fork.id}/archive`);
  await expect(squadPage.locator(`[data-session="${fork.id}"]`)).toHaveCount(0);
  await send((await who("R12 · 小修 12"))!.sessionId, "[[wait]]");
  await expect(squadPage.locator('[data-testid="squad-row"][data-state="running"]')).toContainText("R12 · 小修 12", { timeout: 15_000 });
  await screenshot(app, "studio", "squad-page", page);
  await dark(page, () => screenshot(app, "studio", "squad-page-dark", page));

  // Approved right there; the one selected is R2's conversation.
  await needs.filter({ hasText: "R2" }).click();
  await expect(squadPage.getByTestId("thread-head")).toContainText("R2 · 打包前检查");
  await squadPage.getByTestId("squad-details-toggle").click();
  await expect(squadPage.getByTestId("squad-details")).toContainText("Semi");
  await expect(squadPage.getByTestId("squad-item")).toContainText("R2 · 打包前检查");
  await screenshot(app, "studio", "squad-page-member", page);
  await squadPage.getByRole("button", { name: "批准", exact: true }).first().click();
  await expect(needs).toHaveCount(2, { timeout: 30_000 });
  await squadPage.getByLabel("输入消息").fill("接着查");
  await squadPage.getByRole("button", { name: "发送", exact: true }).click();
  await expect(squadPage.getByText("MOCK: 接着查").first()).toBeVisible({ timeout: 30_000 });

  // Its own window still opens.
  const opening = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=_session-") });
  await squadPage.getByTestId("session-more").click();
  await page.getByTestId("squad-window").click();
  const win = await opening;
  await expect(win.getByTestId("desk-win-title")).toHaveText("R2 的会话");
  await clickClosing(win, win.getByTestId("desk-win-close"));

  // Narrow: the list or the conversation.
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes("#"))!;
    w.setMinimumSize(400, 400);
    w.setSize(820, 720);
  });
  await expect(squadPage.getByTestId("squad-list")).toBeHidden();
  await screenshot(app, "studio", "squad-page-narrow-thread", page);
  await squadPage.getByTestId("squad-to-list").click();
  await expect(squadPage.getByTestId("squad-list")).toBeVisible();
  await expect(squadPage.getByTestId("thread-head")).toBeHidden();
  await screenshot(app, "studio", "squad-page-narrow-list", page);
  await page.getByRole("button", { name: "列表", exact: true }).click();
  await screenshot(app, "studio", "squad-list-narrow", page);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes("#"))!.setSize(1280, 820));

  // One led from a task: its 领队 is in the 小队 and its task stays in the list.
  await studio.api("POST", "/api/desk/squads", { template: squad.template, name: "老小队", sessionId: old.id });
  const blocks = page.getByTestId("list-squad");
  await expect(blocks).toHaveCount(2, { timeout: 15_000 });
  await expect(page.getByTestId("list-row").filter({ hasText: "老的维护任务" })).toHaveCount(1);
  const block = page.locator(`[data-testid="list-squad"][data-squad="${squad.id}"]`);
  await expect(block.getByTestId("list-squad-row")).toHaveCount(6);
  await expect(block.getByTestId("list-squad-rest")).toContainText("还有 7 个");
  await screenshot(app, "studio", "squad-list", page);
  await dark(page, () => screenshot(app, "studio", "squad-list-dark", page));
  // Folded it keeps what wants the person; the filter finds its sessions.
  await block.getByTestId("list-squad-fold").click();
  await expect(block.getByTestId("list-squad-row")).toHaveCount(2);
  await page.getByLabel("筛选任务").fill("旧数据");
  await expect(page.getByTestId("list-squad-row")).toHaveCount(1);
  await page.getByLabel("筛选任务").fill("");
  await page.keyboard.press("Escape");

  // Focus: a block; 卡住 and the question are out while it is folded, who runs when it is opened.
  const focusOpening = app.waitForEvent("window", { predicate: (w) => w.url().endsWith("#focus") });
  await page.getByTestId("focus-toggle").click();
  const focus = await focusOpening;
  const fb = focus.locator(`[data-testid="focus-squad"][data-squad="${squad.id}"]`);
  await expect(fb).toContainText("2 要你");
  await expect(fb.getByTestId("focus-decision")).toContainText("先修列表还是筛选？");
  await expect(fb.getByTestId("focus-squad-stuck")).toContainText("R4 · 旧数据迁移");
  await send((await who("R11 · 小修 11"))!.sessionId, "[[wait]]");
  await expect(fb).toContainText("在跑", { timeout: 15_000 });
  await expect(fb.getByTestId("focus-squad-row")).toHaveCount(0);
  await screenshot(app, "studio", "squad-focus", focus, "focus");
  await fb.getByTestId("focus-squad-fold").click();
  await expect(fb.getByTestId("focus-squad-row").filter({ hasText: "R11 · 小修 11" })).toHaveCount(1);
  await screenshot(app, "studio", "squad-focus-open", focus, "focus");
  await dark(focus, () => screenshot(app, "studio", "squad-focus-dark", focus, "focus"));
  // From Focus: the 小队's page, on that session. 知道了 takes it off the count everywhere.
  await fb.getByTestId("focus-squad-stuck").getByRole("button", { name: /R4/ }).click();
  await expect(squadPage.getByTestId("thread-head")).toContainText("R4 · 旧数据迁移");
  await fb.getByTestId("focus-squad-ack").click();
  await expect(needs).toHaveCount(1);
  await expect(navRow.getByTestId("nav-squad-needs")).toHaveText("! 1");
  await expect(squadPage.locator('[data-testid="squad-row"][data-state="stuck"]')).toHaveCount(1);

  // 「需要你」 (only the 小队 waits) and 搜索 open it there too; the question is answered there.
  await page.getByRole("button", { name: "列表", exact: true }).click();
  await page.getByTestId("needs-you").click();
  await expect(squadPage.getByTestId("thread-head")).toContainText("R3 · 列表的筛选");
  const ask = squadPage.getByTestId("question-card");
  await ask.getByRole("radio", { name: /列表/ }).first().click();
  await ask.getByRole("button", { name: "提交", exact: true }).click();
  await expect(needs).toHaveCount(0, { timeout: 15_000 });
  await page.keyboard.press("Control+k");
  await page.getByTestId("search-input").fill("R7 的会话");
  await page.getByTestId("search-row").first().click();
  await expect(squadPage.getByTestId("thread-head")).toContainText("R7 · 小修 7");

  // A 队员 done with is archived from its ⋯; the 小队 whole from its head, and back.
  await squadPage.getByTestId("session-more").click();
  await page.getByTestId("session-archive").click();
  await expect(squadPage.getByTestId("squad-row")).toHaveCount(12, { timeout: 15_000 });
  await expect.poll(async () => (await people()).every((s) => s.state !== "running"), { timeout: 30_000 }).toBe(true);
  await squadPage.getByTestId("squad-end").click();
  await expect(squadPage).toContainText("小队自己的 12 个会话一起归档");
  await squadPage.getByTestId("squad-end-go").click();
  await expect(page.getByTestId("squad-none")).toContainText("归档了", { timeout: 15_000 });
  await expect(navRow).toHaveCount(0, { timeout: 15_000 });
  await screenshot(app, "studio", "squad-page-archived", page);
  await page.getByTestId("squad-restore").click();
  // R11 comes back with what is under it, the fork archived before too (as a task's session does).
  await expect(squadPage.locator(`[data-testid="squad-row"]:not([data-session="${fork.id}"])`)).toHaveCount(12, { timeout: 15_000 });
  await expect(navRow).toHaveCount(1);

  // Off again: gone, the list in front.
  await studio.api("PUT", "/api/settings", { experimentalFeatures: [] });
  await expect(page.getByTestId("task-list")).toBeVisible();
  await expect(page.getByTestId("nav-squads")).toHaveCount(0);
  await expect(page.getByTestId("list-squad")).toHaveCount(0);
});

test("小队改名 (R4-6): in its page's head and from the left column's menu; every place says the new name, the other 小队 of the old name keeps its own", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  studio = await launchStudio({ root, home: "list", env: { AMO_STUDIO_DESK_DIR: join(root, "AMO 工作台") } });
  const { page, app } = studio;
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  const info = await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const start = (text: string) => studio!.api<{ squad: SquadView; session: Session }>("POST", "/api/desk/squads", { template: "AMO 维护", workspaceId: alpha.id, session: { profileId: "codex-mock", text } });
  const { squad, session: lead } = await start('[[mcp: decision_request {"question":"先修列表还是筛选？","options":["列表","筛选"]}]]');
  const { squad: twin } = await start("你好");
  const nav = (id: string) => page.locator(`[data-testid="nav-squad"][data-squad="${id}"]`);
  const block = page.locator(`[data-testid="list-squad"][data-squad="${squad.id}"]`);
  const title = page.getByTestId("squad-title");
  const field = page.getByRole("textbox", { name: "小队名" });
  await expect(nav(twin.id)).toContainText("AMO 维护", { timeout: 30_000 });
  await expect(nav(squad.id).getByTestId("nav-squad-needs")).toBeVisible({ timeout: 30_000 });
  const focusOpening = app.waitForEvent("window", { predicate: (w) => w.url().endsWith("#focus") });
  await page.getByTestId("focus-toggle").click();
  const focus = await focusOpening;
  const fb = focus.locator(`[data-testid="focus-squad"][data-squad="${squad.id}"]`);
  await expect(fb.getByTestId("focus-decision")).toContainText("小队「AMO 维护」的领队");

  // The head: Esc and an empty name change nothing, Enter saves.
  await nav(squad.id).click();
  for (const [text, key] of [["不要这个", "Escape"], ["  ", "Enter"]] as const) {
    await title.getByRole("button").click();
    await field.fill(text);
    await field.press(key);
    await expect(title).toHaveText("AMO 维护");
  }
  await title.getByRole("button").click();
  await screenshot(app, "studio", "squad-rename-head", page);
  await dark(page, () => screenshot(app, "studio", "squad-rename-head-dark", page));
  await field.fill("维护第 5 轮");
  await field.press("Enter");
  await expect(title).toHaveText("维护第 5 轮");
  await expect(nav(squad.id)).toContainText("维护第 5 轮");
  await expect(nav(twin.id)).toContainText("AMO 维护");
  await expect(fb.locator(".focus-squad-name")).toHaveText("维护第 5 轮");
  await expect(fb.getByTestId("focus-decision")).toContainText("小队「维护第 5 轮」的领队");
  const named = () => Object.fromEntries((JSON.parse(readFileSync(join(info.folder, "_amo", "squads.json"), "utf8")) as DeskSquads).squads.map((q) => [q.id, q.name]));
  expect(named()).toEqual({ [squad.id]: "维护第 5 轮", [twin.id]: "AMO 维护" });
  await page.getByTestId("squad-tools").click();
  await expect(page.locator(`[data-testid="desk-squad"][data-squad="${squad.id}"] .desk-squad-name`)).toHaveText("维护第 5 轮");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.getByTestId("search-input").fill("第 5 轮");
  await expect(page.getByTestId("search-row")).toHaveCount(1);
  await expect(page.getByTestId("search-row")).toContainText("小队「维护第 5 轮」");
  await page.keyboard.press("Escape");

  // The left column's menu, with the list in front.
  await page.getByRole("navigation", { name: "视图" }).getByRole("button", { name: "列表" }).click();
  await expect(block).toContainText("维护第 5 轮");
  const rename = async () => {
    await nav(squad.id).click({ button: "right" });
    await page.getByTestId("nav-squad-rename").click();
    await expect(field).toBeFocused();
  };
  await nav(squad.id).click({ button: "right" });
  await screenshot(app, "studio", "squad-rename-menu", page);
  await page.keyboard.press("Escape");
  await rename();
  await screenshot(app, "studio", "squad-rename-nav", page);
  await dark(page, () => screenshot(app, "studio", "squad-rename-nav-dark", page));
  await field.fill("不要这个");
  await field.press("Escape");
  await expect(nav(squad.id)).toContainText("维护第 5 轮");
  await rename();
  await field.fill("维护第 6 轮");
  await field.press("Enter");
  await expect(nav(squad.id)).toContainText("维护第 6 轮");
  await expect(block).toContainText("维护第 6 轮");

  // Still so after a reload; its 领队 keeps its title.
  await page.reload();
  await expect(nav(squad.id)).toContainText("维护第 6 轮", { timeout: 30_000 });
  await expect(nav(twin.id)).toContainText("AMO 维护");
  expect((await studio.api<StateSnapshot>("GET", "/api/state")).sessions.find((s) => s.id === lead.id)!.title).toBe(lead.title);
});

test("小队加到专题 (R5-10): picked on its page, its card on the topic's canvas opens it; taken out from the card's menu", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  studio = await launchStudio({ root, home: "list", env: { AMO_STUDIO_DESK_DIR: join(root, "AMO 工作台") } });
  const { page, app } = studio;
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const topic = await studio.api<Topic>("POST", "/api/topics", { title: "掉落表" });
  await studio.api<Topic>("POST", "/api/topics", { title: "别的专题" });
  const { squad } = await studio.api<{ squad: SquadView; session: Session }>("POST", "/api/desk/squads", { template: "AMO 维护", workspaceId: alpha.id, session: { profileId: "codex-mock", text: "你好" } });
  const squadTopic = async () => (await studio!.api<DeskSquads>("GET", "/api/desk/squads")).squads.find((q) => q.id === squad.id)?.topic;
  const squadCards = async () => (await studio!.api<CanvasDoc>("GET", `/api/topics/${topic.id}/canvas`)).nodes.filter((n) => n.kind === "squad");

  // On its page: 加到专题… lists the live topics; picked, the head says where it is.
  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).click({ timeout: 30_000 });
  const button = page.getByTestId("squad-topic");
  await expect(button).toHaveText("加到专题…");
  await button.click();
  const dialog = page.getByTestId("squad-topic-dialog");
  await expect(dialog.getByTestId("squad-topic-pick")).toHaveText(["掉落表", "别的专题"]);
  await screenshot(app, "studio", "squad-topic-pick", page);
  await dark(page, () => screenshot(app, "studio", "squad-topic-pick-dark", page));
  await dialog.locator(`[data-testid="squad-topic-pick"][data-topic="${topic.id}"]`).click();
  await expect(dialog).toHaveCount(0);
  await expect(button).toHaveText("专题「掉落表」");
  await expect.poll(squadTopic).toEqual({ id: topic.id, title: "掉落表", archived: false });
  await expect.poll(async () => (await squadCards()).length).toBe(1);
  await button.click();
  await expect(dialog.locator('[aria-current="true"]')).toContainText("✓ 现在在这里");
  await page.keyboard.press("Escape");

  // The topic's canvas: its card, with its 领队 and 队员; a double-click opens its page.
  await page.getByRole("button", { name: "画布", exact: true }).click();
  await page.getByRole("button", { name: "复位" }).click();
  const card = page.getByTestId("canvas-squad");
  await expect(card).toContainText("AMO 维护");
  await expect(card.getByTestId("canvas-squad-lead")).toContainText("领队");
  await expect(card.getByTestId("canvas-squad-members")).toContainText("还没有队员");
  await card.click();
  await expect(page.getByTestId("canvas-squad-detail")).toContainText("不是专题的主控");
  await screenshot(app, "studio", "squad-topic-canvas", page);
  await dark(page, () => screenshot(app, "studio", "squad-topic-canvas-dark", page));
  // Delete does not take it off: it is the 小队's place in the topic.
  await page.keyboard.press("Escape");
  await card.click();
  await page.keyboard.press("Delete");
  await expect(card).toHaveCount(1);
  await card.dblclick();
  await expect(page.getByTestId("squad-page")).toHaveAttribute("data-squad", squad.id);

  // 移出专题 from the card's menu: the card goes, the page offers 加到专题 again.
  await page.getByRole("button", { name: "画布", exact: true }).click();
  await card.click({ button: "right" });
  await page.getByTestId("menu-squad-leave").click();
  await expect(card).toHaveCount(0);
  await expect.poll(squadTopic).toBeUndefined();
  expect(await squadCards()).toEqual([]);
  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).click();
  await expect(button).toHaveText("加到专题…");
});

test("小队背景 (R5-27): seen and changed on its page, 人定的 one a line; the 领队's card has it, its 队员's not", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  studio = await launchStudio({ root, home: "list", env: { AMO_STUDIO_DESK_DIR: join(root, "AMO 工作台") } });
  const { page, app } = studio;
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const { squad, session } = await studio.api<{ squad: SquadView; session: Session }>("POST", "/api/desk/squads", { template: "AMO 维护", workspaceId: alpha.id, background: "日常的 AMO 维护，主要是 bug 修复和新功能开发", session: { profileId: "codex-mock", text: "你好" } });
  expect(squad.background).toBe("日常的 AMO 维护，主要是 bug 修复和新功能开发");
  const view = async () => (await studio!.api<DeskSquads>("GET", "/api/desk/squads")).squads.find((q) => q.id === squad.id)!;

  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).click({ timeout: 30_000 });
  const button = page.getByTestId("squad-background");
  await expect(button).toHaveText("背景");
  await expect(button).toHaveAttribute("title", /日常的 AMO 维护/);
  await button.click();
  const dialog = page.getByTestId("squad-background-dialog");
  await expect(dialog.getByTestId("squad-background-text")).toHaveValue("日常的 AMO 维护，主要是 bug 修复和新功能开发");
  await dialog.getByTestId("squad-background-decided").fill("token 就叫 token，不要换说法\nexe 要是独立窗口");
  await screenshot(app, "studio", "squad-background", page);
  await dark(page, () => screenshot(app, "studio", "squad-background-dark", page));
  await dialog.getByTestId("squad-background-save").click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await view()).decided?.map((d) => d.text)).toEqual(["token 就叫 token，不要换说法", "exe 要是独立窗口"]);
  await expect(button).toHaveAttribute("title", /人定的 2 条/);
  // One more is written down while the dialog is open (R6-25): saving it keeps that one, and still drops the line deleted here.
  await button.click();
  await expect(dialog.getByTestId("squad-background-decided")).toHaveValue("token 就叫 token，不要换说法\nexe 要是独立窗口");
  await studio.api("PATCH", `/api/desk/squads/${squad.id}`, { decided: ["token 就叫 token，不要换说法", "exe 要是独立窗口", "弹窗要能用 Esc 关"] });
  await dialog.getByTestId("squad-background-decided").fill("token 就叫 token，不要换说法");
  await dialog.getByTestId("squad-background-save").click();
  await expect(dialog).toHaveCount(0);
  expect((await view()).decided?.map((d) => d.text)).toEqual(["token 就叫 token，不要换说法", "弹窗要能用 Esc 关"]);
  // Cleared: the button asks for one again.
  await button.click();
  await expect(dialog.getByTestId("squad-background-decided")).toHaveValue("token 就叫 token，不要换说法\n弹窗要能用 Esc 关");
  await dialog.getByTestId("squad-background-text").fill("");
  await dialog.getByTestId("squad-background-decided").fill("");
  await dialog.getByTestId("squad-background-save").click();
  await expect(button).toHaveText("写背景…");
  expect((await view()).background).toBeUndefined();
  expect(session.squadId).toBe(squad.id);
});

test("小队里的 @ (R6-8): the 领队's composer sets up a 队员 (派队员…) that desk_session_start takes; a 队员's offers 开子会话…", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  studio = await launchStudio({ root, home: "list", env: { AMO_STUDIO_DESK_DIR: join(root, "AMO 工作台") } });
  const { page, app } = studio;
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const { squad, session: lead } = await studio.api<{ squad: SquadView; session: Session }>("POST", "/api/desk/squads", { template: "AMO 维护", workspaceId: alpha.id, session: { profileId: "codex-mock", text: "你好" } });
  // 12-07 on, the 领队 is in no task: before R6-8 its composer had no 开子会话… at all.
  expect(lead.taskId).toBeNull();
  const items = async (id: string) => (await studio!.api<Array<{ type: string; text?: string }>>("GET", `/api/sessions/${id}/items`)).filter((i) => i.type === "user");
  const idle = (id: string) => expect.poll(async () => (await studio!.api<StateSnapshot>("GET", "/api/state")).sessions.find((s) => s.id === id)!.status, { timeout: 30_000 }).toBe("idle");
  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).click({ timeout: 30_000 });
  const squadPage = page.getByTestId("squad-page");
  await expect(squadPage.getByTestId("msg-agent").last()).toContainText("MOCK", { timeout: 60_000 });
  await idle(lead.id);

  const composer = squadPage.getByLabel("输入消息");
  const suggest = page.getByTestId("suggest");
  await composer.pressSequentially("这轮派 @");
  await expect(suggest.getByRole("option", { name: /派队员…/ })).toBeVisible();
  await expect(suggest.getByRole("option", { name: /开子会话…/ })).toHaveCount(0);
  await suggest.getByRole("option", { name: /派队员…/ }).click();
  const dialog = page.getByTestId("subsession-dialog");
  await expect(dialog.locator(".modal-title")).toHaveText("派队员");
  await dialog.getByTestId("subsession-extra").fill("只改 ui 包");
  await expect(dialog.getByTestId("subsession-preview")).toContainText(/@队员·.+·默认强度$/);
  await screenshot(app, "studio", "squad-mention-dialog", page);
  await dark(page, () => screenshot(app, "studio", "squad-mention-dialog-dark", page));
  await dialog.getByTestId("subsession-ok").click();
  await expect(dialog).toHaveCount(0);
  await expect(composer).toHaveValue(/^这轮派 @队员·.+·默认强度 $/);
  const tag = (await composer.inputValue()).slice("这轮派 @".length).trim();
  // The mock 领队 does what the message says: desk_session_start with the setup's name.
  await composer.fill(`${await composer.inputValue()}[[mcp: desk_session_start ${JSON.stringify({ text: "改列表", item: "R1 · 列表", setup: tag })}]]`);
  const posted = page.waitForRequest((r) => r.method() === "POST" && r.url().includes(`/api/sessions/${lead.id}/messages`));
  await composer.press("Enter");
  expect((await posted).postDataJSON().subsessions).toEqual([{ name: tag, profileId: "codex-mock", model: null, extra: "只改 ui 包" }]);
  await expect.poll(async () => (await items(lead.id)).at(-1)?.text ?? "", { timeout: 15_000 }).toContain(tag);
  const sent = (await items(lead.id)).at(-1)!.text!;
  expect(sent).toContain('队员的设定（人设好的队员：派队员时用 AMO 的 desk_session_start 带 setup: "名字"');
  expect(sent).toContain(`- @${tag}：desk_session_start 带 setup: "${tag}"`);
  const bubble = squadPage.getByTestId("msg-user").last();
  await expect(bubble.getByTestId("msg-mention")).toHaveText([`@${tag}`]);
  await expect(bubble.getByTestId("msg-mention-brief")).toHaveText("AMO：已附上队员设定");
  // The 队员 it sent out has the person's words for it.
  const member = async () => (await studio!.api<DeskSquads>("GET", "/api/desk/squads")).squads.find((q) => q.id === squad.id)!.sessions.find((s) => s.item === "R1 · 列表");
  await expect.poll(async () => (await member())?.role, { timeout: 45_000 }).toBe("member");
  const memberId = (await member())!.sessionId;
  await expect.poll(async () => (await items(memberId))[0]?.text ?? "", { timeout: 15_000 }).toContain(`改列表\n\n【人对这个队员补充的话（@${tag}）】\n只改 ui 包`);
  await screenshot(app, "studio", "squad-mention-sent", page);
  await dark(page, () => screenshot(app, "studio", "squad-mention-sent-dark", page));

  // A 队员's composer: 开子会话…, for its own sub-session.
  await idle(memberId);
  await squadPage.locator(`[data-testid="squad-row"][data-session="${memberId}"]`).click();
  await composer.pressSequentially("@");
  await expect(suggest.getByRole("option", { name: /开子会话…/ })).toBeVisible();
  await expect(suggest.getByRole("option", { name: /派队员…/ })).toHaveCount(0);
});

test("左栏的顺序 (R5-10): 专题、小队、项目 by default; 设置 → 任务 moves them, every window follows", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  studio = await launchStudio({ root, home: "list", env: { AMO_STUDIO_DESK_DIR: join(root, "AMO 工作台") } });
  const { page, app } = studio;
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  await studio.api<Topic>("POST", "/api/topics", { title: "掉落表" });
  const sections = page.locator(".nav-scroll > .nav-section-box");
  // Without 工作台 there is no 小队 block.
  await expect.poll(() => sections.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))).toEqual(["专题", "项目"]);
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  await studio.api<DeskInfo>("POST", "/api/desk/setup");
  await studio.api<{ squad: SquadView; session: Session }>("POST", "/api/desk/squads", { template: "AMO 维护", workspaceId: alpha.id, session: { profileId: "codex-mock", text: "你好" } });
  await expect.poll(() => sections.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label"))), { timeout: 30_000 }).toEqual(["专题", "小队", "项目"]);
  await expect(page.getByTestId("nav-squad")).toHaveCount(1, { timeout: 30_000 });

  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("dialog", { name: "设置" }).getByRole("tab", { name: "任务", exact: true }).click();
  const rows = page.getByTestId("nav-sections-row");
  await expect(rows.locator(".settings-label")).toHaveText(["专题", "小队", "项目"]);
  await expect(rows.first().getByTestId("nav-sections-up")).toBeDisabled();
  await page.getByRole("button", { name: "小队上移" }).click();
  await expect(rows.locator(".settings-label")).toHaveText(["小队", "专题", "项目"]);
  await page.getByRole("button", { name: "项目上移" }).click();
  await expect(rows.locator(".settings-label")).toHaveText(["小队", "项目", "专题"]);
  await expect.poll(async () => (await studio!.api<{ navSections: string[] }>("GET", "/api/settings")).navSections).toEqual(["squad", "project", "topic"]);
  await screenshot(app, "studio", "nav-sections-settings", page);
  await dark(page, () => screenshot(app, "studio", "nav-sections-settings-dark", page));
  await page.keyboard.press("Escape");
  await expect.poll(() => sections.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))).toEqual(["小队", "项目", "专题"]);
  await screenshot(app, "studio", "nav-sections-left", page);
  // Kept by the Host: so after a reload.
  await page.reload();
  await expect.poll(() => sections.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label"))), { timeout: 30_000 }).toEqual(["小队", "项目", "专题"]);
});
