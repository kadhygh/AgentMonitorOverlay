// AMO Studio — e2e of 领队对话分流 (R4-14, 2026-12-08, plans/done/lead-talk.md).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { DeskInfo, DeskSquads, Session, SessionItem, StateSnapshot, Task, Workspace } from "@amo-studio/protocol";
import { selectAndRelease } from "../support/selection.js";
import { clickClosing, launchStudio, screenshot, turnOver, type Studio } from "../support/studio.js";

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

/**
 * In view in its conversation; failing, the error also says where the conversation was scrolled and where `el` was (R6-7,
 * 2026-12-13: the lane failed at one of these once and nothing said why; plans/maintenance.md). Passing, nothing more.
 * A boxed step: the failure is put at the line that called it, not in here, so the record tells the two apart. Awaited in an
 * async function: Playwright drops the first frame of the step's (async) stack, which has to be this one.
 */
async function inView(page: Page, el: Locator, what: string) {
  await test.step(`${what}在视野里`, () => seen(page, el, what), { box: true });
}

async function seen(page: Page, el: Locator, what: string) {
  try {
    await expect(el).toBeInViewport();
  } catch (err) {
    const handle = await el.elementHandle({ timeout: 1_000 }).catch(() => null);
    const at = await page
      .evaluate((e) => {
        const thread = (e?.closest('[data-testid="thread"]') ?? document.querySelector('[data-testid="squad-page"] [data-testid="thread"]')) as HTMLElement | null;
        if (!thread) return "找不到对话框";
        const t = thread.getBoundingClientRect();
        const r = e?.getBoundingClientRect();
        const box = `对话框 scrollTop ${Math.round(thread.scrollTop)}、scrollHeight ${thread.scrollHeight}、clientHeight ${thread.clientHeight}（离底 ${Math.round(thread.scrollHeight - thread.scrollTop - thread.clientHeight)}），在窗口里 ${Math.round(t.top)}–${Math.round(t.bottom)}`;
        return `${box}；${r ? `它 ${Math.round(r.top)}–${Math.round(r.bottom)}（高 ${Math.round(r.height)}）` : "它不在页面上"}`;
      }, handle)
      .catch((e: Error) => `量不到：${e.message.split("\n")[0]}`);
    await handle?.dispose();
    if (err instanceof Error) {
      // Right under the first line: the flaky record and the lane keep the error's first lines.
      const said = `${what}：${at}`;
      const [first, ...rest] = err.message.split("\n");
      err.message = [first, said, ...rest].join("\n");
      if (err.stack?.startsWith(`${err.name}: ${first}`)) err.stack = err.stack.replace(first!, `${first}\n${said}`);
    }
    throw err;
  }
}

/** A Studio with 工作台 on and a 小队 whose 领队 is in no task, and what drives it: the mock's models call the tools they are told to. */
async function withSquad() {
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const s = (studio = await launchStudio({ root, home: "list", env: { AMO_STUDIO_DESK_DIR: join(root, "AMO 工作台") } }));
  const alpha = await s.api<Workspace>("POST", "/api/workspaces", { path: s.workspace("alpha") });
  await s.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  const info = await s.api<DeskInfo>("POST", "/api/desk/setup");
  const { task: deskTask } = await s.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "工作台主控", workspaceId: info.workspaceId, firstSession: { profileId: "codex-mock", text: "你好" } });
  await s.api("POST", "/api/desk/task", { taskId: deskTask.id });
  const { squad, session: lead } = await s.api<{ squad: { id: string }; session: Session }>("POST", "/api/desk/squads", { template: "AMO 维护", workspaceId: alpha.id, session: { profileId: "codex-mock", text: "管 AMO 的维护" } });
  const session = async (id: string) => (await s.api<StateSnapshot>("GET", "/api/state")).sessions.find((x) => x.id === id)!;
  const idle = (id: string) => expect.poll(async () => (await session(id)).status, { timeout: 45_000 }).toBe("idle");
  const people = async () => (await s.api<DeskSquads>("GET", "/api/desk/squads")).squads.find((q) => q.id === squad.id)!.sessions;
  const who = async (item: string) => (await people()).find((p) => p.item === item)!;
  const send = (id: string, text: string) => s.api("POST", `/api/sessions/${id}/messages`, { text });
  const items = async (id: string) => await s.api<SessionItem[]>("GET", `/api/sessions/${id}/items`);
  const texts = async (id: string) => (await items(id)).flatMap((i) => (i.type === "user" ? [i.text] : []));
  const tool = async (id: string, name: string, args: Record<string, unknown>) => {
    await idle(id);
    await send(id, `[[mcp: ${name} ${JSON.stringify(args)}]]`);
  };
  const member = async (item: string, text: string, more: Record<string, unknown> = {}) => {
    await tool(lead.id, "desk_session_start", { text, item, title: `${item.split(" ")[0]} 的会话`, ...more });
    await expect.poll(async () => !!(await who(item)), { timeout: 45_000 }).toBe(true);
    return (await who(item)).sessionId;
  };
  return { s, squad, lead, alpha, idle, who, send, items, texts, tool, member };
}

test("领队输入框上面: its questions and its 队员's as cards answered in place, 卡住 as a red line; a 队员's 档位 shown and changed", async () => {
  test.setTimeout(300_000);
  const { s, squad, lead, idle, who, send, items, texts, tool, member } = await withSquad();
  const { page, app } = s;
  const squadPage = page.getByTestId("squad-page");
  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).getByText("AMO 维护").first().click();
  await expect(squadPage.getByTestId("msg-agent").last()).toContainText("MOCK", { timeout: 60_000 });
  // Nothing asked: nothing there.
  const dock = squadPage.getByTestId("lead-dock");
  await expect(dock).toHaveCount(0);

  const r1 = await member("R1 · 列表的筛选", "先看看");
  const r2 = await member("R2 · 旧数据迁移", "先看看");
  await tool(lead.id, "decision_request", { question: "这一版今天发还是明天发？\n\n明天要开会，发了没人看着。", options: ["今天发", "明天发"], recommend: "明天发", background: "测试都过了。", item: "R9 · 发版" });

  // One question stands open, without taking the keys from the composer, and no popup covers the conversation.
  const asks = dock.getByTestId("lead-ask");
  await expect(asks).toHaveCount(1, { timeout: 30_000 });
  await expect(asks.first()).toContainText("R9 · 发版");
  await expect(asks.first()).toContainText("测试都过了。");
  await expect(asks.first().getByTestId("lead-opt")).toHaveText(["今天发", "明天发（建议）"]);
  await expect(squadPage.getByTestId("question-popup")).toHaveCount(0);
  await expect(squadPage.getByTestId("thread-decisions")).toHaveCount(0);
  expect(await page.evaluate(() => !!document.activeElement?.closest(".lead-dock"))).toBe(false);
  await screenshot(app, "studio", "lead-talk-one", page);

  // A 队员's own comes to the same place, marked; several are a row each. What is typed on one is kept.
  await asks.first().getByLabel("自己写回答").fill("下周一");
  await tool(r1, "decision_request", { question: "先修列表还是筛选？", options: ["列表", "筛选"], recommend: "筛选" });
  await tool(r2, "handoff_submit", { summary: "缺一份备份，做不下去", stuck: true });
  await expect(asks).toHaveCount(2, { timeout: 30_000 });
  await expect(dock.locator('[data-open="true"]')).toHaveCount(0);
  await expect(asks.filter({ hasText: "R1 · 列表的筛选" })).toContainText("队员");
  const stuck = dock.getByTestId("lead-stuck");
  await expect(stuck).toContainText("R2 · 旧数据迁移");
  await expect(stuck).toContainText("缺一份备份，做不下去");
  const r3 = await member("R3 · 导入器重试", "先看看", { model: "Mock Claude" });
  await idle(r3);
  await send(r3, "[[ask]] 加上重试");
  await expect(asks).toHaveCount(3, { timeout: 60_000 });
  await expect(asks.filter({ hasText: "R3 · 导入器重试" })).toContainText("导入失败时要怎么重试");
  await idle(lead.id);
  // Each once the turn before is over: right after a send the 领队 can still read as idle, and the next one would go into that turn.
  let replies = (await items(lead.id)).filter((i) => i.type === "agent" && !i.streaming).length;
  for (const n of [4, 5]) {
    await tool(lead.id, "decision_request", { question: `第 ${n} 件要不要一起做？`, options: ["做", "不做"], item: `R${n} · 小修` });
    await turnOver(s, lead.id, ++replies);
  }
  await expect(dock.getByTestId("lead-asks-fold")).toContainText("等你回答 5", { timeout: 30_000 });
  await expect(asks).toHaveCount(3);
  await screenshot(app, "studio", "lead-talk-many", page);
  await dark(page, () => screenshot(app, "studio", "lead-talk-many-dark", page));
  await dock.getByTestId("lead-asks-more").click();
  await expect(asks).toHaveCount(5);

  // Opened again: the draft is there. Its own window has the same.
  await asks.filter({ hasText: "R9" }).getByTestId("lead-ask-open").click();
  await expect(asks.filter({ hasText: "R9" }).getByLabel("自己写回答")).toHaveValue("下周一");
  const opening = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=_session-") });
  await squadPage.getByTestId("session-more").click();
  await page.getByTestId("squad-window").click();
  const win = await opening;
  await expect(win.getByTestId("lead-ask")).toHaveCount(3, { timeout: 30_000 });
  await win.getByTestId("lead-ask-open").filter({ hasText: "R9" }).click();
  await screenshot(app, "studio", "lead-talk-window", win, "desk-win");

  // By the suggestion, on the row: to the 队员 that asked, its 领队 not woken; gone in every window.
  const told = (await texts(lead.id)).length;
  await win.getByTestId("lead-ask").filter({ hasText: "先修列表还是筛选？" }).getByTestId("lead-ask-quick").click();
  await expect(asks).toHaveCount(4, { timeout: 15_000 });
  await expect(asks.filter({ hasText: "先修列表还是筛选？" })).toHaveCount(0);
  await expect.poll(async () => (await texts(r1)).at(-1), { timeout: 30_000 }).toContain("筛选");
  expect((await texts(lead.id)).length).toBe(told);
  await clickClosing(win, win.getByTestId("desk-win-close"));

  // Written, picked, declined with a reason.
  await asks.filter({ hasText: "R9" }).getByLabel("自己写回答").press("Enter");
  await expect(asks).toHaveCount(3, { timeout: 15_000 });
  await expect.poll(async () => (await texts(lead.id)).some((t) => t.includes("下周一")), { timeout: 30_000 }).toBe(true);
  await asks.filter({ hasText: "R4" }).getByTestId("lead-ask-open").click();
  await asks.filter({ hasText: "R4" }).getByTestId("lead-opt").first().click();
  await expect(asks).toHaveCount(2, { timeout: 15_000 });
  await asks.filter({ hasText: "R5" }).getByTestId("lead-ask-open").click();
  await asks.filter({ hasText: "R5" }).getByTestId("lead-decline").click();
  await asks.getByLabel("不答的原因").fill("以后再说");
  await asks.getByTestId("lead-decline-go").click();
  await expect(asks).toHaveCount(1, { timeout: 15_000 });
  await expect.poll(async () => (await texts(lead.id)).some((t) => t.includes("我没答：以后再说")), { timeout: 30_000 }).toBe(true);

  // Folded it is one line, also after leaving; a red line goes with 知道了, off 「要你做的」 too.
  await dock.getByTestId("lead-asks-fold").click();
  await expect(asks).toHaveCount(0);
  await page.getByRole("navigation", { name: "视图" }).getByRole("button", { name: "列表" }).click();
  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).getByText("AMO 维护").first().click();
  await expect(dock.getByTestId("lead-asks-fold")).toContainText("R3 · 导入器重试");
  await expect(asks).toHaveCount(0);
  await dock.getByTestId("lead-asks-fold").click();
  await stuck.getByTestId("lead-stuck-ack").click();
  await expect(stuck).toHaveCount(0);
  await expect(squadPage.getByTestId("squad-need").filter({ hasText: "R2" })).toHaveCount(0);

  // One that stopped to ask is answered in its own conversation.
  await asks.getByTestId("lead-ask-go").click();
  await expect(squadPage.getByTestId("thread-head")).toContainText("R3 · 导入器重试");
  await expect(squadPage.getByTestId("question-card")).toBeVisible();
  await squadPage.getByTestId("question-card").getByRole("button", { name: /不答了/ }).click();
  await page.keyboard.press("Enter");
  await idle(r3);

  // 档位: by each 队员's name; changed there, it counts at once and wakes nobody.
  // A row of the tree (R5-17): its line, without the rows under it.
  const line = (id: string) => squadPage.locator(".squad-tree .tree-line").filter({ has: page.locator(`[data-testid="squad-row"][data-session="${id}"]`) });
  const row = line(r1);
  await expect(row.getByTestId("squad-mode")).toHaveText("Semi");
  await expect(line(lead.id).getByTestId("squad-mode")).toHaveCount(0);
  await idle(lead.id);
  await idle(r1);
  const [leadTold, r1Told] = [(await texts(lead.id)).length, (await texts(r1)).length];
  await row.getByTestId("squad-mode").click();
  await screenshot(app, "studio", "lead-talk-mode", page);
  await page.getByTestId("squad-mode-menu").getByRole("menuitemradio", { name: /Auto/ }).click();
  await expect(row.getByTestId("squad-mode")).toHaveText("Auto", { timeout: 15_000 });
  expect((await who("R1 · 列表的筛选")).mode).toBe("auto");
  expect([(await texts(lead.id)).length, (await texts(r1)).length]).toEqual([leadTold, r1Told]);
  await expect(dock).toHaveCount(0);

  // Narrow, the 领队's conversation.
  await tool(lead.id, "decision_request", { question: "这个窗口窄了还看得清吗？", options: ["看得清", "看不清，把选项都换成一行一个，长的也要能看全"], recommend: "看得清", item: "R6 · 名字特别长的一件事，看看窄窗口里怎么显示" });
  await squadPage.getByTestId("squad-row").first().click();
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes("#"))!;
    w.setMinimumSize(400, 400);
    w.setSize(700, 720);
  });
  await expect(asks).toHaveCount(1, { timeout: 30_000 });
  await screenshot(app, "studio", "lead-talk-narrow", page);
});

test("小队动态: what a 队员 sends and the 领队's reply to it leave the chat for one line over it, whole when opened; 全部按时间看 has every turn", async () => {
  test.setTimeout(300_000);
  const { s, squad, lead, idle, send, texts, tool, member } = await withSquad();
  const { page, app } = s;
  const squadPage = page.getByTestId("squad-page");
  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).getByText("AMO 维护").first().click();
  await expect(squadPage.getByTestId("msg-agent").last()).toContainText("MOCK", { timeout: 60_000 });
  const thread = squadPage.getByTestId("thread");
  const feed = squadPage.getByTestId("lead-feed");
  await expect(feed).toHaveCount(0);

  // Its handoff wakes the 领队: that turn is not in the chat.
  const r1 = await member("R1 · 列表的筛选", "先看看列表的代码，再改筛选");
  await idle(lead.id);
  const told = (await texts(lead.id)).length;
  await tool(r1, "handoff_submit", { summary: "筛选做完了，测试都过。\n\n- 改了 3 个文件\n- 还差截图" });
  await expect.poll(async () => (await texts(lead.id)).length, { timeout: 30_000 }).toBe(told + 1);
  await idle(lead.id);
  // Its reply: before that the person's message would be read in the same turn.
  await expect(feed).toContainText("列表的筛选领队：MOCK", { timeout: 30_000 });
  await idle(lead.id);
  await expect(thread.getByTestId("msg-origin")).toHaveCount(0);
  await expect(thread.getByText("筛选做完了")).toHaveCount(0);
  const turns = await thread.getByTestId("turn").count();
  await send(lead.id, "现在怎么样了");
  await expect(thread.getByText("MOCK: 现在怎么样了").first()).toBeVisible({ timeout: 30_000 });
  await expect(thread.getByTestId("turn")).toHaveCount(turns + 1);
  await screenshot(app, "studio", "lead-talk-feed", page);

  // Opened: what it was told, what it sent, what the 领队 wrote, in full.
  await feed.getByTestId("lead-feed-toggle").click();
  await feed.getByTestId("lead-feed-row").getByText("R1 · 列表的筛选").click();
  const events = feed.getByTestId("lead-feed-event");
  await expect(events).toHaveCount(3, { timeout: 15_000 });
  expect(await events.evaluateAll((l) => l.map((e) => e.getAttribute("data-kind")))).toEqual(["given", "wrote", "reply"]);
  await expect(events.nth(0)).toContainText("先看看列表的代码，再改筛选");
  await expect(events.nth(0)).not.toContainText("你是队员");
  await expect(events.nth(1)).toContainText("还差截图");
  await screenshot(app, "studio", "lead-talk-feed-open", page);
  await dark(page, () => screenshot(app, "studio", "lead-talk-feed-open-dark", page));

  // Its turn in full: 全部按时间看, on that turn. Back: the chat alone, also after leaving.
  await feed.getByTestId("lead-feed-turn").click();
  await expect(feed.getByTestId("lead-feed-all")).toHaveAttribute("aria-pressed", "true");
  await expect(thread.getByTestId("msg-origin")).toHaveCount(1);
  await expect(thread.getByTestId("turn")).toHaveCount(turns + 2);
  await screenshot(app, "studio", "lead-talk-all", page);
  // Back to the chat alone: what is read stays in view, not the top of the conversation.
  await feed.getByTestId("lead-feed-all").click();
  await expect(thread.getByTestId("msg-origin")).toHaveCount(0);
  await expect(thread.getByText("MOCK: 现在怎么样了").first()).toBeInViewport();

  // It works for the person when a report comes: held, not in the chat. Stopped: it waits for the person, so it is. Their next
  // message takes it along, and says so.
  await send(lead.id, "[[wait]]");
  await expect(squadPage.getByTestId("run-status")).toBeVisible({ timeout: 15_000 });
  await tool(r1, "handoff_submit", { summary: "截图也补了" });
  await expect.poll(async () => (await texts(lead.id)).some((t) => t.includes("截图也补了")), { timeout: 30_000 }).toBe(true);
  await expect(feed).toContainText("截图也补了");
  await expect(thread.getByTestId("msg-origin")).toHaveCount(0);
  await s.api("POST", `/api/sessions/${lead.id}/interrupt`);
  await expect(thread.getByTestId("msg-origin")).toHaveCount(1, { timeout: 15_000 });
  await send(lead.id, "继续");
  await expect(thread.getByTestId("msg-also")).toHaveText("同时送进去 1 条队员的消息", { timeout: 30_000 });
  await idle(lead.id);
  await expect(thread.getByTestId("msg-origin")).toHaveCount(0);
  await screenshot(app, "studio", "lead-talk-mixed", page);

  // While it deals with one, the chat says so and where; its own window has the same line and the same chat.
  // (A long one: the report quotes what the person sent, cut short, or the mock would take the tool call in it for its own.)
  await tool(r1, "handoff_submit", { summary: `[[wait]] 又改了一处。${"这一段写得长一点，看看全文怎么排。".repeat(60)}` });
  await expect(squadPage.getByTestId("run-status")).toContainText("领队正在处理队员的消息", { timeout: 30_000 });
  await expect(feed).toContainText("领队正在处理…");
  await expect(thread.getByTestId("msg-origin")).toHaveCount(0);
  await screenshot(app, "studio", "lead-talk-feed-running", page);
  await idle(lead.id);
  const opening = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=_session-") });
  await squadPage.getByTestId("session-more").click();
  await page.getByTestId("squad-window").click();
  const win = await opening;
  await win.getByTestId("lead-feed-toggle").click({ timeout: 30_000 });
  await win.getByTestId("lead-feed-row").first().click();
  await expect(win.getByTestId("lead-feed-event").filter({ hasText: "又改了一处" }).first()).toBeInViewport();
  await expect(win.getByTestId("msg-origin")).toHaveCount(0);
  await screenshot(app, "studio", "lead-talk-feed-window", win, "desk-win");
  await clickClosing(win, win.getByTestId("desk-win-close"));

  // Narrow, opened.
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes("#"))!;
    w.setMinimumSize(400, 400);
    w.setSize(700, 720);
  });
  if (await squadPage.getByTestId("squad-list").isVisible()) await squadPage.getByTestId("squad-row").first().click();
  await feed.getByTestId("lead-feed-toggle").click();
  await screenshot(app, "studio", "lead-talk-feed-narrow", page);
});

test("领队告诉你 and 小结: a card per 事项 in the chat, what was done while the person was away; both in Focus until 知道了", async () => {
  test.setTimeout(300_000);
  const { s, squad, lead, idle, items, texts, tool: call, member } = await withSquad();
  /** Done before the next one goes in: two in one turn are one call of the mock's. */
  const tool = async (...args: Parameters<typeof call>) => {
    const replies = async () => (await items(args[0])).filter((i) => i.type === "agent").length;
    await idle(args[0]);
    const had = await replies();
    await call(...args);
    await expect.poll(replies, { timeout: 30_000 }).toBeGreaterThan(had);
    await idle(args[0]);
  };
  const { page, app } = s;
  const squadPage = page.getByTestId("squad-page");
  const toSquad = () => page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).getByText("AMO 维护").first().click();
  const toList = () => page.getByRole("navigation", { name: "视图" }).getByRole("button", { name: "列表" }).click();
  await toSquad();
  await expect(squadPage.getByTestId("msg-agent").last()).toContainText("MOCK", { timeout: 60_000 });
  const thread = squadPage.getByTestId("thread");
  const told = thread.getByTestId("lead-told");
  const recap = thread.getByTestId("lead-recap");
  const r1 = await member("R1 · 列表的筛选", "先看看列表的代码，再改筛选");
  await idle(lead.id);

  // One card per 事项, told again it changes; what it said before is in 小队动态.
  await tool(lead.id, "desk_tell", { item: "R6 · 备份", text: "11 月之前的备份**恢复不了**。现在的数据没事，正在修。" });
  await expect(told).toContainText("恢复不了", { timeout: 30_000 });
  await tool(lead.id, "desk_tell", { item: "R6 · 备份", text: "11 月之前的备份已经能恢复了，12 份都试过。" });
  await expect(told).toContainText("12 份都试过", { timeout: 30_000 });
  await expect(told).toHaveCount(1);
  await idle(lead.id);
  await inView(page, told, "领队告诉你的卡片");
  await screenshot(app, "studio", "lead-talk-told", page);
  await told.getByTestId("lead-told-before").click();
  const feed = squadPage.getByTestId("lead-feed");
  await expect(feed.getByTestId("lead-feed-event")).toHaveCount(2);
  await expect(feed.getByTestId("lead-feed-event").first()).toContainText("恢复不了");
  await page.keyboard.press("Escape");

  // Away for a while (its last sign of being there put back); meanwhile work is handed over and something told.
  await toList();
  const away = () =>
    page.evaluate((id) => {
      const all = JSON.parse(localStorage.getItem("amo.leadHere") ?? "{}") as Record<string, { at: string }>;
      if (!all[id]) return false;
      localStorage.setItem("amo.leadHere", JSON.stringify({ ...all, [id]: { at: new Date(Date.now() - 11 * 60_000).toISOString() } }));
      return true;
    }, lead.id);
  expect(await away()).toBe(true);
  const before = (await texts(lead.id)).length;
  await tool(r1, "handoff_submit", { summary: "筛选做完了，测试都过。\n\n- 改了 3 个文件" });
  await expect.poll(async () => (await texts(lead.id)).length, { timeout: 30_000 }).toBeGreaterThan(before);
  await idle(lead.id);
  await tool(lead.id, "desk_tell", { item: "R1 · 列表的筛选", text: "筛选能用了，更新后可以看。" });
  await idle(lead.id);
  await tool(lead.id, "decision_request", { question: "旧的筛选要不要留？", options: ["留", "不留"], recommend: "不留", item: "R1 · 列表的筛选" });
  await tool(lead.id, "decision_request", { question: "发不发测试版？", options: ["发", "不发"], item: "R7 · 测试版" });
  await idle(lead.id);

  const focusOpening = app.waitForEvent("window", { predicate: (w) => w.url().endsWith("#focus") });
  await page.getByTestId("focus-toggle").click();
  const focus = await focusOpening;
  const fb = focus.locator(`[data-testid="focus-squad"][data-squad="${squad.id}"]`);
  await expect(fb.getByTestId("focus-told").filter({ hasText: "筛选能用了" })).toHaveCount(1, { timeout: 30_000 });
  await expect(fb.getByTestId("focus-recap")).toContainText("做完 1");
  await expect(fb.getByTestId("focus-decision")).toHaveCount(1);
  await expect(fb.getByTestId("focus-asks-more")).toHaveText("还有 1 个问题");
  await screenshot(app, "studio", "lead-talk-focus", focus, "focus");
  await dark(focus, () => screenshot(app, "studio", "lead-talk-focus-dark", focus, "focus"));

  // Back: the 小结 at the end of the chat, a line opens its 事项; it stays until 知道了.
  await toSquad();
  await expect(recap).toContainText("做完 1", { timeout: 15_000 });
  await expect(recap).toContainText("R1 · 列表的筛选：筛选做完了，测试都过。");
  await expect(recap).toContainText("2 个问题等你回答");
  await expect(fb.getByTestId("focus-told")).toHaveCount(0);
  await inView(page, recap, "小结");
  await screenshot(app, "studio", "lead-talk-recap", page);
  await dark(page, () => screenshot(app, "studio", "lead-talk-recap-dark", page));
  await recap.getByTestId("lead-recap-line").click();
  await expect(feed.locator('[data-testid="lead-feed-row"][data-open]')).toContainText("R1 · 列表的筛选");
  await page.keyboard.press("Escape");
  const opening = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=_session-") });
  await squadPage.getByTestId("session-more").click();
  await page.getByTestId("squad-window").click();
  const win = await opening;
  await expect(win.getByTestId("lead-recap")).toContainText("做完 1", { timeout: 30_000 });
  await screenshot(app, "studio", "lead-talk-recap-window", win, "desk-win");
  await win.getByTestId("lead-recap-ack").click();
  await expect(recap).toHaveCount(0);
  await expect(fb.getByTestId("focus-lead-words")).toHaveCount(0);
  await clickClosing(win, win.getByTestId("desk-win-close"));

  // A message to the 领队 takes it too.
  await toList();
  await away();
  await toSquad();
  await expect(recap).toBeVisible({ timeout: 15_000 });
  const box = squadPage.getByPlaceholder(/继续推进这个会话/);
  await box.fill("好，接着做");
  await box.press("Enter");
  await expect(recap).toHaveCount(0, { timeout: 15_000 });
});

test("知会 (R4-23): over the 队员's and the 领队's composer and in Focus, below the questions and not counted; 知道了 sends nothing, a line written goes in", async () => {
  test.setTimeout(240_000);
  const { s, squad, lead, idle, texts, items, tool, member } = await withSquad();
  const { page, app } = s;
  const squadPage = page.getByTestId("squad-page");
  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).getByText("AMO 维护").first().click();
  await expect(squadPage.getByTestId("msg-agent").last()).toContainText("MOCK", { timeout: 60_000 });
  const r1 = await member("R1 · 列表的筛选", "先看看");
  const notices = squadPage.getByTestId("notices");
  const notice = notices.getByTestId("notice");
  await tool(r1, "decision_request", { notice: true, question: "旧的筛选接口这周五停用，名字还叫 filterLegacy 的两处调用我已经换掉了。要是你自己的脚本里还有用到它的地方，周五之前要改成新的写法，不然会报错。改法和以前一样，只是多传一个排序的参数，默认按时间排。", background: "换掉的两处：列表页、导出。" });
  await expect(notice).toHaveCount(1, { timeout: 30_000 });
  await idle(r1);
  await tool(r1, "decision_request", { notice: true, question: "测试数据挪到了 fixtures/list。" });
  await expect(notice).toHaveCount(2, { timeout: 30_000 });
  await expect(notice.first()).toContainText("R1 · 列表的筛选");
  await expect(squadPage.getByTestId("lead-dock")).toHaveCount(0);

  // A question stands over them, and is the only thing counted.
  await tool(lead.id, "decision_request", { question: "今天发还是明天发？", options: ["今天发", "明天发"], item: "R9 · 发版" });
  const dock = squadPage.getByTestId("lead-dock");
  await expect(dock.getByTestId("lead-asks-fold")).toContainText("等你回答 1", { timeout: 30_000 });
  expect((await dock.boundingBox())!.y).toBeLessThan((await notices.boundingBox())!.y);
  await screenshot(app, "studio", "notice-lead", page);
  await dark(page, () => screenshot(app, "studio", "notice-lead-dark", page));
  await dock.getByTestId("lead-opt").first().click();
  await expect(dock).toHaveCount(0);

  // Focus: a group of its own; nothing 需要你 for them.
  const focusOpening = app.waitForEvent("window", { predicate: (w) => w.url().endsWith("#focus") });
  await page.getByTestId("focus-toggle").click();
  const focus = await focusOpening;
  const rows = focus.getByTestId("focus-notice");
  await expect(rows).toHaveCount(2);
  await expect(focus.getByTestId("focus-decision")).toHaveCount(0);
  await screenshot(app, "studio", "notice-focus", focus, "focus");
  await dark(focus, () => screenshot(app, "studio", "notice-focus-dark", focus, "focus"));
  // Folded, the tile's number stays what needs the person; a dot says there is something to read.
  await focus.getByTestId("focus-compact").click();
  await expect(focus.getByTestId("focus-mini-dot")).toBeVisible();
  await screenshot(app, "studio", "notice-focus-tile", focus, "focus");
  await focus.getByTestId("focus-mini").click();

  // 知道了 in Focus: gone everywhere, and neither the 队员 nor the 领队 hears of it.
  await idle(r1);
  await idle(lead.id);
  const had = [(await items(r1)).length, (await texts(lead.id)).length];
  await rows.filter({ hasText: "fixtures/list" }).getByTestId("focus-notice-seen").click();
  await expect(rows).toHaveCount(1);
  await expect(notice).toHaveCount(1);
  await page.waitForTimeout(1500);
  expect([(await items(r1)).length, (await texts(lead.id)).length]).toEqual(had);

  // Its own window, narrow: the whole text opens, and what is written goes into its conversation.
  const opening = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=_session-") });
  await page.evaluate((id) => void (window as unknown as { amo: { openInWorkbench(x: unknown): Promise<unknown> } }).amo.openInWorkbench({ sessionId: id }), r1);
  await expect(squadPage.getByTestId("notice")).toHaveCount(1);
  await expect(squadPage.getByTestId("notice")).not.toContainText("R1 · 列表的筛选");
  await squadPage.getByTestId("session-more").click();
  await page.getByTestId("squad-window").click();
  const win = await opening;
  await win.setViewportSize({ width: 420, height: 640 }).catch(() => undefined);
  const own = win.getByTestId("notice");
  await expect(own).toHaveCount(1, { timeout: 30_000 });
  await screenshot(app, "studio", "notice-narrow", win, "desk-win");
  await own.getByTestId("notice-text").click();
  await expect(own).toContainText("换掉的两处：列表页、导出。");
  await own.getByTestId("notice-write").click();
  await own.getByLabel("回一句").fill("我的脚本里有一处，你一起改了");
  await expect(own.getByTestId("notice-seen")).toHaveCount(0);
  await screenshot(app, "studio", "notice-narrow-open", win, "desk-win");
  await dark(win, () => screenshot(app, "studio", "notice-narrow-open-dark", win, "desk-win"));
  await own.getByTestId("notice-send").click();
  await expect(own).toHaveCount(0);
  await expect.poll(async () => (await texts(r1)).at(-1), { timeout: 30_000 }).toContain("我回一句：我的脚本里有一处，你一起改了");
  await clickClosing(win, win.getByTestId("desk-win-close"));
});

test("侧栏 (R4-28): the 批注 of the session picked, sent ones too; one in a turn with a 队员 is gone to in 全部按时间看; a session's own window has it", async () => {
  test.setTimeout(240_000);
  const { s, squad, lead, idle, texts, items, tool, member } = await withSquad();
  const { page, app } = s;
  const squadPage = page.getByTestId("squad-page");
  const row = (id: string) => squadPage.locator(`[data-testid="squad-row"][data-session="${id}"]`);
  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).getByText("AMO 维护").first().click();
  const thread = squadPage.getByTestId("thread");
  await expect(thread.getByTestId("msg-agent").last()).toContainText("MOCK", { timeout: 60_000 });
  const r1 = await member("R1 · 列表的筛选", "先看看列表的代码");
  await idle(lead.id);
  const before = (await texts(lead.id)).length;
  await tool(r1, "handoff_submit", { summary: "筛选做完了" });
  await expect.poll(async () => (await texts(lead.id)).length, { timeout: 30_000 }).toBe(before + 1);
  await expect(squadPage.getByTestId("lead-feed")).toContainText("领队：MOCK", { timeout: 30_000 });
  await idle(lead.id);

  const annotate = async (quote: string, note: string) => {
    await selectAndRelease(thread.getByTestId("msg-agent").first(), quote);
    await page.getByTestId("selection-bar").getByRole("button", { name: "批注" }).click();
    await page.getByTestId("annotation-bubble").getByLabel("批注内容").fill(note);
    await page.getByTestId("annotation-bubble").getByLabel("批注内容").press("Control+Enter");
    await expect(page.getByTestId("annotation-bubble")).toHaveCount(0);
  };

  // Written with the column away: its button counts it, and the column opens with it. No task, so nothing of one.
  await annotate("MOCK", "领队这句再想想");
  const toggle = squadPage.getByTestId("sidebar-toggle");
  await expect(toggle).toHaveText(/侧栏\s*1/);
  await toggle.click();
  const panel = squadPage.getByRole("complementary", { name: "批注" });
  const cards = panel.getByTestId("annotation");
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("领队这句再想想");
  await expect(panel.getByRole("region", { name: "进度" })).toHaveCount(0);

  // The 队员's own: changed, pinned, and back.
  await row(r1).click();
  await expect(thread.getByTestId("msg-agent").first()).toContainText("MOCK", { timeout: 30_000 });
  await expect(cards).toHaveCount(0);
  await annotate("MOCK", "队员这句写具体");
  await expect(cards).toContainText("队员这句写具体");
  await cards.getByRole("button", { name: "编辑" }).click();
  await cards.getByLabel("修改批注").fill("队员这句写具体些");
  await cards.getByRole("button", { name: "保存" }).click();
  await expect(cards).toContainText("队员这句写具体些");
  await cards.getByTestId("annotation-pin").click();
  await expect(panel.locator(".anno-card.pinned")).toHaveCount(1);
  await row(lead.id).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("领队这句再想想");

  // Sent with the next message: still there, folded under 已发送, also after another session.
  await squadPage.locator("textarea").last().fill("看批注");
  await squadPage.locator("textarea").last().press("Enter");
  await expect(cards).toHaveCount(0, { timeout: 15_000 });
  await idle(lead.id);
  await row(r1).click();
  await expect(cards).toContainText("队员这句写具体些");
  await row(lead.id).click();
  await panel.getByRole("button", { name: /已发送 1/ }).click();
  await expect(panel.getByTestId("annotation-sent")).toContainText("领队这句再想想");
  await panel.getByTestId("annotation-sent").getByTitle("定位到原文").click();
  await expect(thread.locator(".md-flash")).toContainText("MOCK");

  // One on the 领队's reply to the 队员, which the chat does not have.
  const all = await items(lead.id);
  const report = all.findIndex((i) => i.type === "user" && i.text.includes("筛选做完了"));
  const reply = all.slice(report).find((i) => i.type === "agent")!;
  const source = reply.type === "agent" ? reply.markdown : "";
  await s.api("POST", `/api/sessions/${lead.id}/annotations`, { itemId: reply.id, start: source.indexOf("MOCK"), end: source.indexOf("MOCK") + 4, quote: "MOCK", note: "这轮的回复不对" });
  await expect(cards).toContainText("这轮的回复不对");
  await expect(thread.locator(`[data-item-id="${reply.id}"]`)).toHaveCount(0);
  await screenshot(app, "studio", "squad-side", page);
  await dark(page, () => screenshot(app, "studio", "squad-side-dark", page));
  await cards.getByTitle("定位到原文").click();
  await expect(squadPage.getByTestId("lead-feed-all")).toHaveAttribute("aria-pressed", "true");
  await expect(thread.locator(`[data-item-id="${reply.id}"]`)).toBeInViewport();

  // Its own window: the same column, over the conversation where both do not fit; remembered apart from the page's.
  const opening = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=_session-") });
  await squadPage.getByTestId("session-more").click();
  await page.getByTestId("squad-window").click();
  const win = await opening;
  await expect(win.getByTestId("sidebar-toggle")).toHaveText(/侧栏\s*1/, { timeout: 30_000 });
  await win.getByTestId("sidebar-toggle").click();
  await expect(win.getByTestId("annotation")).toContainText("这轮的回复不对");
  await win.getByTestId("annotation").getByTitle("定位到原文").click();
  await expect(win.locator(`[data-item-id="${reply.id}"]`)).toBeInViewport();
  await screenshot(app, "studio", "squad-side-window", win, "desk-win");
  await clickClosing(win, win.getByTestId("desk-win-close"));

  // Narrower.
  const size = (width: number) =>
    app.evaluate(({ BrowserWindow }, w) => {
      const main = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes("#"))!;
      main.setMinimumSize(400, 400);
      main.setSize(w, 760);
    }, width);
  for (const width of [1100, 1020, 960]) {
    await size(width);
    await expect(panel).toBeVisible();
    // The composer's last button is not pushed out.
    await expect.poll(() => squadPage.locator(".thread-col .composer-dock").evaluate((d) => d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().right <= innerWidth)).toBe(true);
    await screenshot(app, "studio", `squad-side-${width}`, page);
  }
  await size(700);
  await expect(panel).toBeVisible();
  await screenshot(app, "studio", "squad-side-narrow", page);

  // Its reply is gone: said so.
  await page.route("**/annotations", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const got = await route.fetch();
    const list = (await got.json()) as Array<Record<string, unknown>>;
    return route.fulfill({ response: got, json: list.map((a) => ({ ...a, itemId: "gone" })) });
  });
  await size(1300);
  await row(r1).click();
  await cards.getByTitle("定位到原文").click();
  await expect(page.getByText("找不到这段原文")).toBeVisible();
  // Put away: stays so.
  await toggle.click();
  await expect(panel).toHaveCount(0);
  await row(lead.id).click();
  await expect(panel).toHaveCount(0);
});

test("追踪 a 小队's session (R4-30): on top in Focus with its reply and a line to it, also while it rests; not in its 小队's block too, marked and first on the 小队页; gone once archived", async () => {
  test.setTimeout(240_000);
  const { s, squad, lead, idle, texts, tool, send, member } = await withSquad();
  const { page, app } = s;
  const squadPage = page.getByTestId("squad-page");
  const row = (id: string) => squadPage.locator(`[data-testid="squad-row"][data-session="${id}"]`);
  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).getByText("AMO 维护").first().click();
  await expect(squadPage.getByTestId("msg-agent").last()).toContainText("MOCK", { timeout: 60_000 });
  const r1 = await member("R1 · 列表的筛选", "先看看列表的代码");
  const r2 = await member("R2 · 旧数据迁移", "先看看");
  await idle(r1);
  await idle(r2);
  await idle(lead.id);
  const focusOpening = app.waitForEvent("window", { predicate: (w) => w.url().endsWith("#focus") });
  await page.getByTestId("focus-toggle").click();
  const focus = await focusOpening;
  const tracked = (id: string) => focus.locator(`[data-testid="focus-tracked"][data-session="${id}"]`);
  const block = focus.locator(`[data-testid="focus-squad"][data-squad="${squad.id}"]`);

  // The older 队员, from its bar: first after the 领队 in the list, marked there and in the left column.
  const order = () => squadPage.getByTestId("squad-row").evaluateAll((l) => l.map((e) => e.getAttribute("data-session")));
  await expect.poll(order).toEqual([lead.id, r2, r1]);
  await row(r1).click();
  // 关注 (R6-37): the bar's button opens 追踪 / 正常 / 不打扰.
  const track = squadPage.getByTestId("session-track");
  await track.click();
  await page.getByTestId("attention-track").click();
  await expect(track).toHaveText("追踪中");
  await expect.poll(order).toEqual([lead.id, r1, r2]);
  await expect(row(r1).getByTestId("squad-tracked")).toBeVisible();
  await expect(page.getByTestId("nav-squads").getByTestId("squad-tracked")).toHaveCount(1);
  await expect(tracked(r1)).toContainText("R1 · 列表的筛选", { timeout: 15_000 });
  await expect(tracked(r1)).toContainText("小队「AMO 维护」");
  await expect(tracked(r1).getByTestId("focus-snippet")).toContainText("MOCK");
  await screenshot(app, "studio", "squad-track-page", page);

  // Answered from Focus, which may take the keyboard only while its field has it.
  const focusable = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith("#focus"))!.isFocusable());
  expect(await focusable()).toBe(false);
  const field = tracked(r1).getByRole("textbox");
  await field.click();
  await expect.poll(focusable).toBe(true);
  await field.fill("筛选也按项目分");
  await field.press("Enter");
  await expect(field).toHaveValue("");
  await expect.poll(async () => (await texts(r1)).at(-1), { timeout: 30_000 }).toContain("筛选也按项目分");
  await expect(tracked(r1).getByTestId("focus-snippet")).toContainText("MOCK: 筛选也按项目分", { timeout: 30_000 });
  await field.press("Escape");
  await expect.poll(focusable).toBe(false);

  // At work: counted by its 小队's block and not listed there; another is pinned from there.
  await idle(r1);
  await send(r1, "[[wait]]");
  await send(r2, "[[wait]]");
  await expect(block).toContainText("2 在跑", { timeout: 30_000 });
  await block.getByTestId("focus-squad-fold").click();
  await expect(block.getByTestId("focus-squad-row")).toHaveCount(1);
  await block.getByTestId("focus-pin").click();
  await expect(tracked(r2)).toBeVisible();
  await expect(block.getByTestId("focus-squad-row")).toHaveCount(0);
  await expect(block).toContainText("2 在跑");
  await expect(row(r2).getByTestId("squad-tracked")).toBeVisible();
  await s.api("POST", `/api/sessions/${r1}/interrupt`);
  await s.api("POST", `/api/sessions/${r2}/interrupt`);

  // Its question, an approval, and 卡住: with it, nowhere else.
  await tool(r1, "decision_request", { question: "先修列表还是筛选？", options: ["列表", "筛选"] });
  await expect(tracked(r1).getByTestId("focus-decision")).toContainText("先修列表还是筛选？", { timeout: 30_000 });
  await expect(focus.getByTestId("focus-decision")).toHaveCount(1);
  await idle(r2);
  await send(r2, "[[shell: cmd /c echo hi]]");
  await expect(tracked(r2).getByRole("button", { name: "批准", exact: true })).toBeVisible({ timeout: 30_000 });
  await focus.waitForTimeout(400);
  await screenshot(app, "studio", "focus-tracked", focus, "focus");
  await dark(focus, () => screenshot(app, "studio", "focus-tracked-dark", focus, "focus"));
  await tracked(r2).getByRole("button", { name: "批准", exact: true }).click();
  await tracked(r1).getByRole("button", { name: "筛选", exact: true }).click();
  await expect(focus.getByTestId("focus-decision")).toHaveCount(0, { timeout: 15_000 });
  await expect.poll(async () => (await texts(r1)).at(-1), { timeout: 30_000 }).toContain("筛选");
  await tool(r2, "handoff_submit", { summary: "缺一份备份，做不下去", stuck: true });
  await expect(tracked(r2)).toContainText("缺一份备份，做不下去", { timeout: 30_000 });
  // (The mock 领队 does the tool call its report quotes: it may be 卡住 itself.)
  await expect(focus.getByTestId("focus-squad-stuck").filter({ hasText: "R2" })).toHaveCount(0);
  await tracked(r2).getByTestId("focus-squad-ack").click();
  await expect(tracked(r2).getByTestId("focus-squad-ack")).toHaveCount(0);

  // Folded to its line; a tile keeps what was typed.
  await tracked(r2).getByTestId("focus-tracked-fold").click();
  await expect(tracked(r2).getByTestId("focus-snippet")).toHaveCount(0);
  await field.click();
  await field.fill("写了一半");
  await focus.getByTestId("focus-compact").click();
  await expect(focus.getByTestId("focus-mini")).toBeVisible({ timeout: 15_000 });
  await screenshot(app, "studio", "focus-tracked-mini", focus, "focus");
  await focus.getByTestId("focus-mini").click();
  await expect(field).toHaveValue("写了一半");

  // The 领队: what it tells the person is with it, once.
  await row(lead.id).click();
  await track.click();
  await page.getByTestId("attention-track").click();
  await expect(tracked(lead.id)).toContainText("领队 · ");
  await page.getByRole("navigation", { name: "视图" }).getByRole("button", { name: "列表" }).click();
  await expect(squadPage).toHaveCount(0);
  await tool(lead.id, "desk_tell", { item: "R1 · 列表的筛选", text: "筛选能用了" });
  await expect(tracked(lead.id).getByTestId("focus-told")).toContainText("筛选能用了", { timeout: 30_000 });
  await expect(focus.getByTestId("focus-told")).toHaveCount(1);
  await focus.waitForTimeout(400);
  await screenshot(app, "studio", "focus-tracked-lead", focus, "focus");

  // Taken off; gone with the session.
  await tracked(lead.id).getByTestId("focus-pin").click();
  await expect(tracked(lead.id)).toHaveCount(0);
  await expect(block.getByTestId("focus-told")).toHaveCount(1);
  await idle(r1);
  await s.api("POST", `/api/sessions/${r1}/archive`);
  await expect(tracked(r1)).toHaveCount(0, { timeout: 15_000 });
  // Kept by the Host since R6-37 (关注), the archived one dropped.
  await expect.poll(async () => (await s.api<{ attention?: Record<string, string> }>("GET", "/api/settings")).attention).toEqual({ [r2]: "track" });
});

test("the task page's bar on the 小队页 (R4-32): rename, Review, 书签, 终端, 先问 for a session without a task; 书签 goes to its text, 后退 to where it was read", async () => {
  test.setTimeout(300_000);
  const { s, squad, lead, alpha, idle, who, send, items, member } = await withSquad();
  const { page, app } = s;
  execFileSync("git", ["init", "-q"], { cwd: alpha.path, windowsHide: true });
  const squadPage = page.getByTestId("squad-page");
  const long = Array.from({ length: 120 }, (_, i) => `第${i}句话用来把对话撑长。`).join("");
  const r1 = await member("R1 · 列表的筛选", long, { model: "Mock Claude" });
  await idle(r1);
  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).getByText("AMO 维护").first().click();
  const bar = squadPage.getByTestId("thread-head");
  const menu = page.getByTestId("session-menu");
  const more = () => bar.getByTestId("session-more").click();

  // The 领队 goes with its 小队; what goes by a task is not there.
  await expect(bar).toContainText("领队");
  await more();
  await expect(menu.getByTestId("session-archive-off")).toContainText("领队不能单独归档");
  await expect(menu.getByTestId("session-archive")).toHaveCount(0);
  await expect(menu.getByTestId("session-bind-todo")).toHaveCount(0);
  await expect(menu.getByTestId("session-task-lead")).toHaveCount(0);
  await expect(menu.getByTestId("squad-task")).toHaveCount(0);
  for (const id of ["squad-window", "session-fork", "session-explorer", "session-terminal", "session-marks", "session-cowork", "session-auto-title", "session-copy-ref", "session-ask-first", "session-copy-id"]) await expect(menu.getByTestId(id)).toBeVisible();
  await screenshot(app, "studio", "squad-bar-menu", page);
  await page.keyboard.press("Escape");

  // A 队员: its 事项 first, its own name after it, changed there.
  await squadPage.locator(`[data-testid="squad-row"][data-session="${r1}"]`).click();
  await expect(bar).toContainText("R1 · 列表的筛选");
  await expect(bar.getByTestId("squad-mode")).toHaveText("Semi");
  await screenshot(app, "studio", "squad-bar", page);
  await dark(page, () => screenshot(app, "studio", "squad-bar-dark", page));
  await bar.getByRole("button", { name: "R1 的会话" }).click();
  await bar.getByLabel("会话名").fill("筛选框");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await who("R1 · 列表的筛选")).title, { timeout: 15_000 }).toBe("筛选框");
  await more();
  await menu.getByTestId("session-ask-first").click();
  await expect(bar.getByTestId("head-ask-first")).toBeVisible();

  // Its folder's Git Review, its comments for it.
  const reviewing = app.waitForEvent("window", { predicate: (w) => w.url().includes("#review?") });
  await bar.getByTestId("session-review").click();
  expect((await reviewing).url()).toContain(`#review?workspace=${alpha.id}&session=${r1}`);

  // To a terminal (recorded in tests) and back.
  await more();
  await menu.getByTestId("session-terminal").click();
  const banner = squadPage.getByTestId("handoff-banner");
  await expect(banner).toContainText("工作台暂时只读");
  await screenshot(app, "studio", "squad-bar-terminal", page);
  await banner.getByRole("button", { name: "立即收回" }).click();
  await expect(banner).toHaveCount(0);

  // 后退: where it was read. 书签: the text itself, flashed.
  const thread = squadPage.getByTestId("thread");
  await expect(thread).toContainText("第119句");
  await thread.evaluate((el) => (el.scrollTop = 300));
  await expect.poll(() => thread.evaluate((el) => Math.round(el.scrollTop))).toBe(300);
  await page.waitForTimeout(400);
  await page.getByRole("button", { name: "列表", exact: true }).click();
  await expect(squadPage).toHaveCount(0);
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(bar).toContainText("R1 · 列表的筛选");
  await expect.poll(() => thread.evaluate((el) => Math.round(el.scrollTop))).toBe(300);
  const reply = (await items(r1)).find((i) => i.type === "agent")!;
  const quote = "第60句话";
  const at = (reply as Extract<SessionItem, { type: "agent" }>).markdown.indexOf(quote);
  await s.api("POST", "/api/chat-marks", { sessionId: r1, itemId: reply.id, start: at, end: at + quote.length, quote, prefix: "", suffix: "", note: "看这里" });
  await squadPage.locator(`[data-testid="squad-row"][data-session="${lead.id}"]`).click();
  await expect(bar).toContainText("领队");
  const opening = app.waitForEvent("window", { predicate: (w) => w.url().includes("#marks") });
  await more();
  await menu.getByTestId("session-marks").click();
  const marks = await opening;
  await marks.locator('[data-testid="mark-row"][data-kind="chat"]').getByTestId("mark-open-passage").click();
  await expect(bar).toContainText("R1 · 列表的筛选");
  await expect.poll(() => page.evaluate(() => [...((CSS as unknown as { highlights: Map<string, Iterable<Range>> }).highlights.get("amo-annotation-flash") ?? [])].map((r) => String(r)).join("|")), { timeout: 10_000 }).toContain(quote);
  // Asked for again with it in front: gone to again.
  await thread.evaluate((el) => (el.scrollTop = 0));
  await page.waitForTimeout(2500);
  await thread.evaluate((el) => (el.scrollTop = 0));
  await marks.locator('[data-testid="mark-row"][data-kind="chat"]').getByTestId("mark-open-passage").click();
  await expect.poll(() => thread.evaluate((el) => el.scrollTop)).toBeGreaterThan(50);

  // Narrow: the words go, the buttons stay in the bar.
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes("#"))!;
    w.setMinimumSize(400, 400);
    w.setSize(960, 720);
  });
  await page.waitForTimeout(300);
  await screenshot(app, "studio", "squad-bar-narrow", page);
  const box = await bar.evaluate((el) => ({ right: el.getBoundingClientRect().right, more: el.querySelector('[data-testid="session-more"]')!.getBoundingClientRect().right, height: el.getBoundingClientRect().height }));
  expect(box.more).toBeLessThanOrEqual(box.right);
  expect(box.height).toBeLessThan(50);

  // 从最新一轮分支 asks first.
  await send(r1, "好");
  await idle(r1);
  await more();
  await menu.getByTestId("session-fork").click();
  await expect(page.getByRole("dialog").last()).toContainText("分支");
  await page.keyboard.press("Escape");
});

test("领队告诉你 opens what it names (R5-20): its 队员 by id under their name now, a commit in Reviewer, a file in the viewer; a folder in Explorer, in the conversation too (R6-36)", async () => {
  test.setTimeout(300_000);
  const { s, squad, lead, alpha, idle, items, send, tool: call, member } = await withSquad();
  const tool = async (...args: Parameters<typeof call>) => {
    const replies = async () => (await items(args[0])).filter((i) => i.type === "agent").length;
    await idle(args[0]);
    const had = await replies();
    await call(...args);
    await expect.poll(replies, { timeout: 30_000 }).toBeGreaterThan(had);
    await idle(args[0]);
  };
  const { page, app } = s;
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.com", ...args], { cwd: alpha.path, windowsHide: true, encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(join(alpha.path, "docs"), { recursive: true });
  writeFileSync(join(alpha.path, "docs", "note.md"), "# 筛选\n\n改好了。\n");
  mkdirSync(join(alpha.path, "shots"), { recursive: true });
  writeFileSync(join(alpha.path, "shots", "a.txt"), "截图\n");
  git("add", "-A");
  git("commit", "-q", "-m", "筛选");
  // Whole: a short one may be all digits now and then.
  const sha = git("rev-parse", "HEAD");
  const squadPage = page.getByTestId("squad-page");
  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).getByText("AMO 维护").first().click();
  await expect(squadPage.getByTestId("msg-agent").last()).toContainText("MOCK", { timeout: 60_000 });
  const r1 = await member("R1 · 列表的筛选", "先看看");
  await idle(lead.id);

  // By the number: the words after it are another's.
  // A folder in code and one written bare (from its drive), what is not there left as written (R6-36).
  const shots = join(alpha.path, "shots");
  await tool(lead.id, "desk_tell", { item: "R1 · 筛选做完了", text: `合进去了，提交 ${sha}，改了 docs/note.md。截图在 \`shots/\`，也在 ${shots.replaceAll("\\", "/")}/ 里；gone/nope.md 和 G:/nowhere/ghost/ 没有。` });
  const told = squadPage.getByTestId("thread").getByTestId("lead-told");
  const person = told.getByTestId("lead-told-who");
  await expect(person).toHaveText("R1 的会话", { timeout: 30_000 });
  await expect(person).toHaveAttribute("data-session", r1);
  // Renamed: the card follows it.
  await s.api("PATCH", `/api/sessions/${r1}`, { title: "筛选框" });
  await expect(person).toHaveText("筛选框", { timeout: 15_000 });
  const commit = told.getByTestId("commit-link");
  await expect(commit).toHaveText(sha);
  const file = told.getByTestId("file-link").filter({ hasText: "docs/note.md" });
  await expect(file).toBeVisible({ timeout: 15_000 });
  const folders = told.getByTestId("folder-link");
  await expect(folders).toHaveCount(2);
  await expect(folders.first()).toHaveAttribute("data-path", shots);
  await expect(told).toContainText("gone/nope.md");
  await expect(told).toContainText("G:/nowhere/ghost/");
  await expect(told.locator("a", { hasText: /nope|ghost/ })).toHaveCount(0);
  await told.scrollIntoViewIfNeeded();
  await screenshot(app, "studio", "lead-told-links", page);
  await dark(page, () => screenshot(app, "studio", "lead-told-links-dark", page));

  const reviewing = app.waitForEvent("window", { predicate: (w) => w.url().includes("#review?") });
  await commit.click();
  expect((await reviewing).url()).toContain(`workspace=${alpha.id}&commit=${sha}`);
  const viewing = app.waitForEvent("window", { predicate: (w) => w.url().includes("#viewer") });
  await file.click();
  await viewing;

  // A folder opens in Explorer (recorded only in a test run).
  const opened = page.waitForResponse((r) => r.url().endsWith("/api/open-in") && r.request().method() === "POST");
  await folders.first().click();
  const res = await opened;
  expect(res.request().postDataJSON()).toMatchObject({ path: shots, app: "explorer" });
  expect(await res.json()).toMatchObject({ app: "explorer", dryRun: true });

  // The same in what the 领队 itself writes in the conversation: inline code, a bare file with its line, a bare commit.
  await idle(lead.id);
  await send(lead.id, `看 \`shots/\` 和 docs/note.md:3，提交 ${sha.slice(0, 8)}`);
  const reply = squadPage.getByTestId("thread").getByTestId("msg-agent").last();
  await expect(reply).toContainText("MOCK: 看", { timeout: 60_000 });
  await expect(reply.getByTestId("folder-link")).toHaveAttribute("data-path", shots, { timeout: 15_000 });
  await expect(reply.getByTestId("file-link")).toHaveAttribute("data-path", join(alpha.path, "docs", "note.md"));
  await expect(reply.getByTestId("commit-link")).toHaveAttribute("data-commit", sha.slice(0, 8));
  await reply.scrollIntoViewIfNeeded();
  await screenshot(app, "studio", "reply-path-links", page);

  // The 队员 on its 小队's page.
  await person.click();
  await expect(squadPage.getByTestId("thread-head")).toContainText("R1 · 列表的筛选", { timeout: 15_000 });
});
