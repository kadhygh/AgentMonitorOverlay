import { expect, test } from "@playwright/test";
import type { MailMessage, Session, StateSnapshot, Task, Topic, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// 等你放行 (2026-11-25, plans/mail-release.md): messages go into the recipient's conversation by themselves; two kinds
// wait for the person — the session says 先问, or there is no session to go into — and are let in or dropped on the
// task page's side column or in Focus. The 「待我处理」 page and tab, the side column's 事项 lines and Focus's
// 「待我处理 N 条」 row were taken away the same day (the user 11-25: 有要看的就还在 relay 里看).

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("等你放行: 先问 and 没有会话 let in or dropped on the task page and in Focus; no 待我处理 page", async () => {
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
  // Straight into 掉落表's session.
  await studio.api("POST", "/api/tasks", { title: "数值", workspaceId: ws.id, topicId: topic.id, firstSession: { profileId: "codex-mock", text: send({ toSessionId: y.session.id, text: "数值表改好了，掉落率按新表读" }) } });
  await expect.poll(() => waits(y.task.id), { timeout: 60_000 }).toEqual(["mail:forwarded"]);
  // Now 掉落表's session asks first; and 音效 is only filed, with no session.
  await studio.api("PATCH", `/api/sessions/${y.session.id}`, { askFirst: true });
  const z = await studio.api<{ task: Task }>("POST", "/api/tasks", { title: "音效", workspaceId: ws.id, firstMessage: "先列一份要补的音效清单" });
  const art = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "美术外包", workspaceId: ws.id, firstSession: { profileId: "codex-mock", text: send({ toTaskId: y.task.id, text: "图标下周才到，先用占位图" }) } });
  await expect.poll(() => waits(y.task.id), { timeout: 60_000 }).toEqual(["mail:ask", "mail:forwarded"]);
  await studio.api("POST", `/api/sessions/${art.session.id}/messages`, { text: send({ toTaskId: z.task.id, text: "开箱动画定稿了，音效可以配了" }) });
  await expect.poll(() => waits(z.task.id), { timeout: 60_000 }).toEqual(["mail:ask"]);

  // No 待我处理 tab in the top bar.
  await expect(page.locator(".view-tabs").getByRole("button", { name: /^看板/ })).toBeVisible();
  await expect(page.locator(".view-tabs")).not.toContainText("待我处理");

  // The task page's side column: only the one waiting for this task, no 事项 lines.
  await page.getByTestId("task-card").filter({ hasText: "掉落表" }).click();
  await expect(page.getByTestId("thread")).toContainText("数值表改好了", { timeout: 60_000 });
  const panel = page.getByRole("region", { name: "等你放行" });
  const card = panel.getByTestId("mail-card");
  await expect(card).toContainText("图标下周才到，先用占位图");
  await expect(card).toContainText("来自 美术外包");
  await expect(panel.getByTestId("mail-count")).toHaveText("1");
  await expect(card.getByRole("button", { name: "送进去", exact: true })).toBeVisible();
  await expect(page.getByTestId("pending-line")).toHaveCount(0);
  await expect(page.getByTestId("pending-open-all")).toHaveCount(0);
  await screenshot(studio.app, "studio", "mail-release-task-panel", page);

  // The task's first session is its 任务主控 (the session menu says so).
  await page.getByTestId("session-more").click();
  await expect(page.getByTestId("session-task-lead")).toHaveText("✓ 任务主控");
  await screenshot(studio.app, "studio", "task-lead-menu", page);
  await page.keyboard.press("Escape");

  // Focus: one entry each, saying why it waits; no 「待我处理」 row; they count in 需要你.
  await page.locator(".view-tabs").getByRole("button", { name: /^看板/ }).click();
  const opened = studio.app.waitForEvent("window");
  await page.getByRole("button", { name: /^Focus/ }).click();
  const focus = await opened;
  const entries = focus.getByTestId("focus-mail-ask");
  await expect(entries).toHaveCount(2, { timeout: 30_000 });
  await expect(entries.filter({ hasText: "图标下周才到" })).toContainText("对方设了先问");
  await expect(entries.filter({ hasText: "开箱动画定稿了" })).toContainText("没有会话可送");
  await expect(entries.filter({ hasText: "开箱动画定稿了" }).getByTestId("focus-mail-send")).toHaveText("开一个会话送进去");
  await expect(focus.getByTestId("focus-pending")).toHaveCount(0);
  await expect(focus.getByTestId("focus-needs")).toContainText("需要你");
  await screenshot(studio.app, "studio", "mail-release-focus", focus, "focus");

  // The entry's row opens the task it is for.
  await entries.filter({ hasText: "图标下周才到" }).locator(".focus-row").click();
  await expect(page.getByTestId("thread")).toContainText("数值表改好了", { timeout: 30_000 });
  await expect(card).toContainText("图标下周才到");

  // 开一个会话送进去 from Focus: a session in 音效 takes it; the sentence filed with the task waits in its composer.
  await entries.filter({ hasText: "开箱动画定稿了" }).getByTestId("focus-mail-send").click();
  await expect(entries).toHaveCount(1);
  await expect.poll(async () => (await mail(z.task.id)).map((m) => m.state), { timeout: 30_000 }).toEqual(["forwarded"]);
  const after = await state();
  expect(after.sessions.filter((s) => s.taskId === z.task.id).map((s) => s.profileId)).toEqual(["codex-mock"]);
  expect(after.tasks.find((t) => t.id === z.task.id)!.firstMessage || "").toBe("");

  // The other one let in from the task page: the column goes, and Focus's entry with it.
  await card.getByRole("button", { name: "送进去", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(entries).toHaveCount(0);
  await expect.poll(async () => (await mail(y.task.id)).filter((m) => m.state === "forwarded").length, { timeout: 30_000 }).toBe(2);

  // And one dropped in Focus: it never goes in.
  await studio.api("POST", `/api/sessions/${art.session.id}/messages`, { text: send({ toTaskId: y.task.id, text: "占位图的链接发错了，忽略" }) });
  await expect(entries).toHaveCount(1, { timeout: 60_000 });
  await entries.getByTestId("focus-mail-drop").click();
  await expect(entries).toHaveCount(0);
  await expect.poll(async () => (await mail(y.task.id)).filter((m) => m.state === "dismissed").length).toBe(1);
});
