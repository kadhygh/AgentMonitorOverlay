// AMO Studio — e2e of 关注 (R6-37, 2026-12-19, plans/attention.md; the user: 勾选之后，我就不会再「等你」和「focus」里面，以及在
// 「在动按时间」里面看到了).
import { expect, test, type Page } from "@playwright/test";
import type { Session, StateSnapshot, StudioSettings, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// A task waiting for an approval: in 最近's 等你, in Focus and in the top bar's 需要你. 不打扰 from the session bar's 关注
// takes it out of all three, folds it into one line under 最近 and marks its row under the project; a right-click there
// brings it back.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

async function openFocus(s: Studio): Promise<Page> {
  const opened = s.app.waitForEvent("window");
  await s.page.getByRole("button", { name: /^Focus/ }).click();
  const focus = await opened;
  await expect(focus.getByTestId("focus-needs")).toHaveText("没有待处理", { timeout: 30_000 });
  return focus;
}

const dark = async (page: Page, shoot: () => Promise<unknown>) => {
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await page.waitForTimeout(200);
  await shoot();
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
};

test("关注: 不打扰 leaves 最近, Focus and 需要你, stays under its project; 追踪 and the old localStorage move over", async () => {
  test.setTimeout(180_000);
  // An older Studio's 追踪 and 我也关心 in localStorage are moved to the Host once (the ids are made up: dropped, but written).
  studio = await launchStudio({ home: "list" });
  const { page, app } = studio;
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 820));
  const settings = () => studio!.api<StudioSettings>("GET", "/api/settings");
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const nav = page.locator("nav.scope-nav");
  const focus = await openFocus(studio);

  const { task, session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "掉落表校验", workspaceId: ws.id, firstSession: { profileId: "codex-mock", text: "[[shell: cmd /c echo quiet-approval]]" } });
  await expect.poll(async () => (await studio!.api<StateSnapshot>("GET", "/api/state")).sessions.find((s) => s.id === session.id)?.status, { timeout: 30_000 }).toBe("awaiting-approval");
  const waitingRow = nav.locator(`[data-testid="nav-waiting"][data-session-id="${session.id}"]`);
  await expect(waitingRow).toBeVisible({ timeout: 15_000 });
  await expect(focus.getByTestId("focus-entry")).toContainText("待批准");
  await expect(page.getByTestId("needs-you")).toBeVisible();

  // The session bar's 关注: 追踪 / 正常 / 不打扰.
  await waitingRow.click();
  const button = page.getByTestId("thread-head").getByTestId("session-track");
  await expect(button).toHaveText("关注");
  await button.click();
  await expect(page.getByTestId("attention-menu")).toBeVisible();
  await expect(page.getByTestId("attention-normal")).toHaveAttribute("aria-checked", "true");
  await screenshot(app, "studio", "R6-37-attention-menu", page);
  await page.getByTestId("attention-quiet").click();
  await expect(button).toHaveText("不打扰");
  await expect.poll(async () => (await settings()).attention).toEqual({ [task.id]: "quiet" });

  // Gone from 等你, Focus and 需要你; one line under 最近 says so; its row under the project stays, marked.
  await expect(waitingRow).toHaveCount(0);
  await expect(nav.getByTestId("nav-waiting-none")).toBeVisible();
  await expect(focus.getByTestId("focus-entry")).toHaveCount(0);
  await expect(focus.getByTestId("focus-needs")).toHaveText("没有待处理");
  await expect(page.getByTestId("needs-you")).toHaveCount(0);
  const line = nav.getByTestId("nav-hidden-more");
  await expect(line).toHaveText("不打扰 1 件 · 1 件在等你 ▸");
  await expect(nav.locator(`[data-testid="nav-session"][data-session-id="${session.id}"]`).getByTestId("quiet-mark")).toBeVisible();
  await line.click();
  const hidden = nav.locator(`[data-testid="nav-hidden"][data-session-id="${session.id}"]`);
  await expect(hidden).toBeVisible();
  await screenshot(app, "studio", "R6-37-quiet-sidebar", page);
  await dark(page, () => screenshot(app, "studio", "R6-37-quiet-sidebar-dark", page));

  // A right-click on a row: the same menu; 正常 brings it back everywhere.
  await hidden.click({ button: "right" });
  await expect(page.getByTestId("attention-quiet")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("attention-normal").click();
  await expect(waitingRow).toBeVisible();
  await expect(focus.getByTestId("focus-entry")).toContainText("待批准");
  await expect(line).toHaveCount(0);
  await expect(button).toHaveText("关注");

  // 追踪 from the left column: on top in Focus, ◎ on its row.
  await waitingRow.click({ button: "right" });
  await page.getByTestId("attention-track").click();
  await expect(focus.getByTestId("focus-pinned")).toContainText("掉落表校验");
  await expect(waitingRow.getByTestId("squad-tracked")).toBeVisible();
  await expect(button).toHaveText("追踪中");
  await expect.poll(async () => (await settings()).attention).toEqual({ [task.id]: "track" });
});

test("关注: an older Studio's 追踪 and 我也关心 (localStorage) move to the Host once", async () => {
  studio = await launchStudio({ home: "list" });
  const { page } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const { task: a } = await studio.api<{ task: Task }>("POST", "/api/tasks", { title: "追踪过的", workspaceId: ws.id });
  const { task: b } = await studio.api<{ task: Task }>("POST", "/api/tasks", { title: "关心过的", workspaceId: ws.id });
  await page.evaluate(
    ([x, y]) => {
      localStorage.setItem("amo.focusPinned", JSON.stringify([x]));
      localStorage.setItem("amo.focusAlsoMine", JSON.stringify([y]));
    },
    [a.id, b.id],
  );
  await page.reload();
  const attention = async () => (await studio!.api<StudioSettings>("GET", "/api/settings")).attention;
  await expect.poll(attention, { timeout: 15_000 }).toEqual({ [a.id]: "track", [b.id]: "also" });
  // Once: what localStorage says later is not read again.
  await page.evaluate((y) => localStorage.setItem("amo.focusPinned", JSON.stringify([y])), b.id);
  await page.reload();
  await expect(page.getByTestId("nav-recent")).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await attention()).toEqual({ [a.id]: "track", [b.id]: "also" });
});
