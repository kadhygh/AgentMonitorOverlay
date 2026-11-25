import { expect, test } from "@playwright/test";
import type { MailMessage, Session, StateSnapshot, Task, Topic, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// 待我处理 (2026-11-25, 本机的事项, in place of the task page's 留言): messages go into the recipient's conversation by
// themselves and are 事项 the page shows until handled. Two kinds wait for the person (plans/mail-release.md): the session
// says 先问, or there is no session to go into. Each is let in or dropped on the page, the task's side panel or in Focus.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("待我处理: 先问 and 没有会话 let in or dropped, on the page and in Focus; a 事项 handled and folded away", async () => {
  test.setTimeout(180_000);
  studio = await launchStudio();
  const { page } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const topic = await studio.api<Topic>("POST", "/api/topics", { title: "掉落改版" });
  const y = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "掉落表", workspaceId: ws.id, topicId: topic.id, firstSession: { profileId: "claude-mock", text: "待命" } });
  const send = (args: Record<string, string>) => `[[mcp: mailbox_send ${JSON.stringify(args)}]]`;
  const state = () => studio!.api<StateSnapshot>("GET", "/api/state");
  const mail = (taskId: string) => studio!.api<MailMessage[]>("GET", `/api/mail?forTask=${taskId}`);
  const waits = async (taskId: string) => (await mail(taskId)).map((m) => `${m.via}:${m.ask ? "ask" : m.state}`).sort();
  // Straight into 掉落表's session, a 事项 with one message.
  await studio.api("POST", "/api/tasks", { title: "数值", workspaceId: ws.id, topicId: topic.id, firstSession: { profileId: "codex-mock", text: send({ toSessionId: y.session.id, text: "数值表改好了，掉落率按新表读" }) } });
  await expect.poll(() => waits(y.task.id), { timeout: 60_000 }).toEqual(["mail:forwarded"]);
  // Now 掉落表's session asks first; and 音效 is only filed, with no session.
  await studio.api("PATCH", `/api/sessions/${y.session.id}`, { askFirst: true });
  const z = await studio.api<{ task: Task }>("POST", "/api/tasks", { title: "音效", workspaceId: ws.id, firstMessage: "先列一份要补的音效清单" });
  const art = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "美术外包", workspaceId: ws.id, firstSession: { profileId: "codex-mock", text: send({ toTaskId: y.task.id, text: "图标下周才到，先用占位图" }) } });
  await expect.poll(() => waits(y.task.id), { timeout: 60_000 }).toEqual(["mail:ask", "mail:forwarded"]);
  await studio.api("POST", `/api/sessions/${art.session.id}/messages`, { text: send({ toTaskId: z.task.id, text: "开箱动画定稿了，音效可以配了" }) });
  await expect.poll(() => waits(z.task.id), { timeout: 60_000 }).toEqual(["mail:ask"]);
  await expect(page.getByTestId("thread")).toHaveCount(0);

  // The task page's side panel: the one waiting for this task, and the 事项.
  await page.getByTestId("task-card").filter({ hasText: "掉落表" }).click();
  await expect(page.getByTestId("thread")).toContainText("数值表改好了", { timeout: 60_000 });
  const card = page.getByTestId("mail-card");
  await expect(card).toContainText("图标下周才到，先用占位图");
  await expect(card).toContainText("来自 美术外包");
  await expect(card.getByRole("button", { name: "送进去", exact: true })).toBeVisible();
  await expect(page.getByTestId("pending-line")).toHaveCount(2);
  await screenshot(studio.app, "studio", "pending-task-panel", page);

  // The task's first session is its 任务主控 (the session menu says so).
  await page.getByTestId("session-more").click();
  await expect(page.getByTestId("session-task-lead")).toHaveText("✓ 任务主控");
  await screenshot(studio.app, "studio", "task-lead-menu", page);
  await page.keyboard.press("Escape");

  // The page, from 「全部 →」 (the tab counts what waits for the person): each says why it waits.
  await page.getByTestId("pending-open-all").click();
  const pending = page.getByTestId("pending-page");
  await expect(pending).toBeVisible();
  await expect(page.getByTestId("tab-count-pending")).toHaveText("2");
  const cards = pending.getByTestId("mail-card");
  await expect(cards).toHaveCount(2);
  const asked = cards.filter({ hasText: "图标下周才到" });
  const nowhere = cards.filter({ hasText: "开箱动画定稿了" });
  await expect(asked.getByTestId("mail-why")).toHaveText("对方设了先问");
  await expect(nowhere.getByTestId("mail-why")).toHaveText("没有会话可送");
  await expect(nowhere.getByRole("button", { name: "开一个会话送进去" })).toBeVisible();
  const threads = pending.getByTestId("pending-thread");
  await expect(threads.filter({ hasText: "数值表改好了" })).toContainText("事项 1");
  await expect(threads.filter({ hasText: "数值表改好了" })).toContainText(/送到|看过/);
  await expect(threads.filter({ hasText: "图标下周才到" })).toContainText("1 条等你放行");
  await screenshot(studio.app, "studio", "pending-page", page);

  // Focus: one entry each, not in the 待我处理 row as well; the entry opens the page (from wherever the workbench is).
  await page.locator(".view-tabs").getByRole("button", { name: /^看板/ }).click();
  const opened = studio.app.waitForEvent("window");
  await page.getByRole("button", { name: /^Focus/ }).click();
  const focus = await opened;
  const entries = focus.getByTestId("focus-mail-ask");
  await expect(entries).toHaveCount(2, { timeout: 30_000 });
  await expect(entries.filter({ hasText: "图标下周才到" })).toContainText("对方设了先问");
  await expect(entries.filter({ hasText: "开箱动画定稿了" }).getByTestId("focus-mail-send")).toHaveText("开一个会话送进去");
  await expect(focus.getByTestId("focus-pending")).toHaveCount(0);
  await screenshot(studio.app, "studio", "pending-focus", focus, "focus");
  await expect(pending).toHaveCount(0);
  await entries.filter({ hasText: "图标下周才到" }).locator(".focus-row").click();
  await expect(pending).toBeVisible();

  // 开一个会话送进去: a session in 音效 takes it; the sentence filed with the task waits in its composer.
  await nowhere.getByRole("button", { name: "开一个会话送进去" }).click();
  await expect(cards).toHaveCount(1);
  await expect.poll(async () => (await mail(z.task.id)).map((m) => m.state), { timeout: 30_000 }).toEqual(["forwarded"]);
  const after = await state();
  expect(after.sessions.filter((s) => s.taskId === z.task.id).map((s) => s.profileId)).toEqual(["codex-mock"]);
  expect(after.tasks.find((t) => t.id === z.task.id)!.firstMessage || "").toBe("");

  // Let the other one in from Focus.
  await entries.filter({ hasText: "图标下周才到" }).getByTestId("focus-mail-send").click();
  await expect(entries).toHaveCount(0);
  await expect(cards).toHaveCount(0);
  await expect(page.getByTestId("tab-count-pending")).toHaveCount(0);
  await expect.poll(async () => (await mail(y.task.id)).filter((m) => m.state === "forwarded").length, { timeout: 30_000 }).toBe(2);

  // And one dropped there: it never goes in, and its 事项 says so.
  await studio.api("POST", `/api/sessions/${art.session.id}/messages`, { text: send({ toTaskId: y.task.id, text: "占位图的链接发错了，忽略" }) });
  await expect(entries).toHaveCount(1, { timeout: 60_000 });
  await entries.getByTestId("focus-mail-drop").click();
  await expect(entries).toHaveCount(0);
  await expect.poll(async () => (await mail(y.task.id)).filter((m) => m.state === "dismissed").length).toBe(1);

  // Its 事项 now shows the message on its way (送到 / 看过 once the session read it).
  const later = threads.filter({ hasText: "图标下周才到" });
  await expect(later).toContainText(/送到|看过/, { timeout: 30_000 });
  await pending.getByTestId("pending-done-toggle").click();
  const dropped = threads.filter({ hasText: "占位图的链接发错了" });
  await dropped.getByRole("button", { expanded: false }).click();
  await expect(dropped.getByTestId("pending-msg")).toContainText("丢掉了");
  await dropped.getByTestId("pending-msg").scrollIntoViewIfNeeded();
  await screenshot(studio.app, "studio", "pending-page-sent", page);
  await pending.getByTestId("pending-done-toggle").click();

  // Marking a 事项's messages handled closes it when nobody is waited on any more; 关闭事项 closes one by hand.
  await threads.filter({ hasText: "数值表改好了" }).getByRole("button", { name: "都标成处理了" }).click();
  await expect(threads.filter({ hasText: "数值表改好了" })).toHaveCount(0);
});
