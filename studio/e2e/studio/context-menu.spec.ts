import { expect, test } from "@playwright/test";
import type { Annotation, Bookmark, Session, Task, Topic, Workspace } from "@amo-studio/protocol";
import { selectAndRelease, selectAndRightClick } from "../support/selection.js";
import { confirmBookmarkNote, launchStudio, screenshot, type Studio } from "../support/studio.js";

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

async function openMarkdownReply(s: Studio) {
  const ws = await s.api<Workspace>("POST", "/api/workspaces", { path: s.workspace("alpha") });
  const topic = await s.api<Topic>("POST", "/api/topics", { title: "掉落" });
  const created = await s.api<{ task: Task; session: Session }>("POST", "/api/tasks", {
    title: "审阅",
    workspaceId: ws.id,
    topicId: topic.id,
    firstSession: { profileId: "codex-mock", text: "[[markdown]]" },
  });
  await s.page.getByTestId("task-card").first().click();
  const reply = s.page.getByTestId("msg-agent").last();
  await expect(reply.locator("table.md-table")).toBeVisible({ timeout: 30_000 });
  return { reply, session: created.session, topic };
}

// 2026-10-19: what was the right-click menu on selected text (添加批注 / 引用到输入框 / 复制) is the bar that comes up
// with the selection. 2026-12-02 (the user): the bar's 引用 goes (和批注重复了), and its 书签 too — 批注 / 复制 — a right
// click on the selection offering 加书签 instead (右键菜单在选中的行可以加书签 / 选中弹出也把书签去掉，改为只有右键); with
// nothing selected, no menu.
test("selection bar: annotate, copy; a right click on the selection bookmarks it", async () => {
  studio = await launchStudio();
  const { page } = studio;
  const { reply, session, topic } = await openMarkdownReply(studio);
  const bar = page.getByTestId("selection-bar");
  const menu = page.getByTestId("selection-menu");

  // 批注: the bubble by the selection shows the quote; saving stores it with its source range and context.
  await selectAndRelease(reply, "发现 3 张表");
  await expect(bar.getByRole("button")).toHaveText(["批注", "复制"]);
  await screenshot(studio.app, "stage-2", "S2-03-context-menu", page);
  await screenshot(studio.app, "studio", "chat-selection-bar", page);
  await bar.getByRole("button", { name: "批注" }).click();
  await expect(bar).toHaveCount(0);
  const draft = page.getByTestId("annotation-bubble");
  await expect(draft).toContainText("发现 3 张表");
  await draft.getByLabel("批注内容").fill("这里应该说明是哪三张");
  await draft.getByRole("button", { name: "保存" }).click();
  await expect(draft).toHaveCount(0);
  const [saved] = await studio.api<Annotation[]>("GET", `/api/sessions/${session.id}/annotations`);
  expect(saved).toMatchObject({ quote: "发现 3 张表", note: "这里应该说明是哪三张", sentAt: null });
  const item = (await studio.api<Array<{ id: string; type: string; markdown?: string }>>("GET", `/api/sessions/${session.id}/items`)).find((i) => i.id === saved!.itemId)!;
  expect(item.markdown!.slice(saved!.start, saved!.end)).toBe("发现 **3** 张表");

  // 复制: the bar stays and says so a moment.
  await selectAndRelease(reply, "Boss_Lv20");
  await page.getByTestId("selection-copy").click();
  // Test mode records copies instead of overwriting the user's clipboard.
  await expect.poll(() => studio!.app.evaluate(() => (globalThis as { __amoCopied?: string[] }).__amoCopied?.at(-1))).toBe("Boss_Lv20");
  await expect(page.getByTestId("selection-copy")).toHaveText("已复制");
  await expect(page.getByTestId("selection-copy")).toHaveText("复制");

  // A right click with nothing selected: no menu.
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  const box = (await reply.locator("table.md-table").boundingBox())!;
  await page.mouse.click(box.x + 10, box.y + 10, { button: "right" });
  await expect(menu).toHaveCount(0);

  // A right click on the selection: 加书签 (the bar goes), then 书签说明 and the notice.
  await selectAndRightClick(page, reply, "先修正概率");
  await expect(menu.getByRole("menuitem")).toHaveText(["加书签B"]);
  await expect(bar).toHaveCount(0);
  await screenshot(studio.app, "studio", "chat-selection-menu", page);
  await menu.getByRole("menuitem", { name: "加书签" }).click();
  await expect(menu).toHaveCount(0);
  await confirmBookmarkNote(page, "先改概率");
  await expect(page.getByTestId("toast")).toContainText("书签添加成功：已加到「掉落」");
  const marks = await studio.api<Bookmark[]>("GET", `/api/bookmarks?topic=${topic.id}`);
  expect(marks).toHaveLength(1);
  expect(marks[0]).toMatchObject({ kind: "chat", sessionId: session.id, quote: "先修正概率", note: "先改概率" });
  expect(await page.evaluate(() => window.getSelection()?.isCollapsed)).toBe(true);
});
