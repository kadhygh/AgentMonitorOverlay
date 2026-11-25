import { expect, test } from "@playwright/test";
import type { StateSnapshot, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// 先问 (2026-11-25, plans/mail-release.md): a switch of the session — messages from other sessions wait for the person —
// offered where a session is made (新任务, the quick bar, 新会话), switched later in its ⋯ menu, marked on its head and row.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("先问: ticked when a session is made, marked on it, switched in its menu", async () => {
  test.setTimeout(180_000);
  studio = await launchStudio();
  const { page } = studio;
  await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("掉落表") });
  const sessions = async () => (await studio!.api<StateSnapshot>("GET", "/api/state")).sessions;
  const asking = async (title: string) => (await sessions()).find((s) => s.title === title)?.askFirst ?? false;

  // 新任务: not ticked unless the person ticks it.
  await page.getByRole("button", { name: "+ 新任务" }).click();
  const box = page.getByTestId("draft-ask-first");
  await expect(box).not.toBeChecked();
  await page.getByText("先问：别的会话发来的留言先给我看").click();
  await expect(box).toBeChecked();
  await page.getByLabel("第一句话").fill("整理掉落表");
  await screenshot(studio.app, "studio", "ask-first-new-task", page);
  await page.getByLabel("第一句话").press("Enter");
  await expect(page.locator(".page-head")).toContainText("整理掉落表", { timeout: 60_000 });
  await expect.poll(async () => (await sessions()).map((s) => !!s.askFirst), { timeout: 30_000 }).toEqual([true]);
  await expect(page.getByTestId("head-ask-first")).toHaveText("先问");

  // 新会话: its own box, not ticked.
  await page.getByTestId("new-session-toggle").click();
  const dialog = page.getByTestId("new-session-dialog");
  await expect(dialog.getByTestId("new-session-ask-first")).not.toBeChecked();
  await dialog.getByTestId("new-session-title").fill("查掉落日志");
  await dialog.getByTestId("new-session-ask-first").check();
  await dialog.getByTestId("new-session-ask-first").scrollIntoViewIfNeeded();
  await screenshot(studio.app, "studio", "ask-first-new-session", page);
  await dialog.getByRole("button", { name: "开始新会话" }).click();
  await expect(dialog).toHaveCount(0, { timeout: 60_000 });
  await expect.poll(() => asking("查掉落日志"), { timeout: 30_000 }).toBe(true);
  await expect(page.getByTestId("session-ask-chip")).toHaveCount(2);

  // The menu switches it off and on; the marks follow.
  await page.getByTestId("session-more").click();
  const item = page.getByTestId("session-ask-first");
  await expect(item).toHaveAttribute("aria-checked", "true");
  await screenshot(studio.app, "studio", "ask-first-session-menu", page);
  await item.click();
  await expect.poll(() => asking("查掉落日志")).toBe(false);
  await expect(page.getByTestId("head-ask-first")).toHaveCount(0);
  await expect(page.getByTestId("session-ask-chip")).toHaveCount(1);
  await page.getByTestId("session-more").click();
  await expect(item).toHaveAttribute("aria-checked", "false");
  await item.click();
  await expect.poll(() => asking("查掉落日志")).toBe(true);
  await expect(page.getByTestId("head-ask-first")).toHaveText("先问");

  // The quick bar writes the same draft and shows the same box (cleared once the task was made).
  await page.getByTestId("back").click();
  await page.keyboard.press("Control+n");
  const quick = page.getByRole("dialog", { name: "快速新任务" });
  await expect(quick.getByTestId("quick-ask-first")).not.toBeChecked();
  await quick.getByTestId("quick-ask-first").check();
  await screenshot(studio.app, "studio", "ask-first-quick-start", page);
});
