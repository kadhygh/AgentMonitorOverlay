/// <reference lib="dom" />
import { expect, test } from "@playwright/test";
import type { Session, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// 全景和脉络拿掉了 (2026-12-10, R5-23; 原样在标签 archive/panorama-tracks, docs/archive/panorama-tracks.md): no entry of them is
// left in the left column, the task page, or 设置 → 测试功能, and the Host no longer takes their ids.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("全景 and 脉络 are gone: no entry in the left column, above the conversation or in 测试功能; their ids are refused", async () => {
  studio = await launchStudio();
  const { page } = studio;
  // Every 测试功能 that is left (the 工作台 needs its folder: left out here), in the light theme.
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["whiteboard", "review-progress", "typing-hold"] });
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const { task } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "什么入口都没有了", workspaceId: ws.id, firstSession: { profileId: "claude-mock", text: "开始" } });
  await expect.poll(async () => (await studio!.api<{ sessions: Session[] }>("GET", "/api/state")).sessions.filter((s) => s.taskId === task.id).every((s) => s.status === "idle"), { timeout: 60_000 }).toBe(true);
  await page.getByTestId("task-card").first().click();
  await expect(page.getByTestId("msg-agent")).toHaveCount(1, { timeout: 30_000 });

  await expect(page.getByTestId("nav-panorama")).toHaveCount(0);
  await expect(page.getByTestId("nav-desk")).toHaveCount(0);
  // The row above the conversation: 对话 | 白板, nothing of 脉络 (no switch, no 「脉络会话」 tick, no 侧栏 事项清单).
  await expect(page.getByTestId("board-switch").getByRole("tab")).toHaveText(["对话", "白板"]);
  await expect(page.getByTestId("tower-on")).toHaveCount(0);
  await expect(page.getByTestId("matters-panel")).toHaveCount(0);
  await expect(page.getByText("全景", { exact: true })).toHaveCount(0);
  await expect(page.getByText("脉络", { exact: true })).toHaveCount(0);
  await screenshot(studio.app, "studio", "panorama-tracks-gone", page);

  // 设置 → 测试功能 lists only what is left, and the Host refuses the removed ids (one still stored is dropped when read).
  for (const id of ["panorama", "tracks"]) await expect(studio.api("PUT", "/api/settings", { experimentalFeatures: [id] })).rejects.toThrow();
  const settings = await studio.api<{ experimentalFeatures: string[] }>("GET", "/api/settings");
  expect(settings.experimentalFeatures).toEqual(["whiteboard", "typing-hold", "review-progress"]);
});
