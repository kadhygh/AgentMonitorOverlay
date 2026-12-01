import { expect, test } from "@playwright/test";
import type { Session, StateSnapshot, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// Gemini on Antigravity (2026-11-24, plans/agy.md): a 测试功能, off by default. Its sessions run a scripted stand-in
// for `agy acp` (testkit fake-agy-agent.ts): 设置 → 模型 → Antigravity (检查, the models besides Gemini), and a session
// with an approval card, no fork and no terminal.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("Gemini (Antigravity): turned on in 测试功能, 设置's page, a session with an approval, no fork or terminal", async () => {
  // The stand-in names a plan at session/new, as agy is taken to once it has one (2026-11-25, 事项 6).
  studio = await launchStudio({ agy: true, env: { FAKE_AGY_TIER: "Google AI Pro" } });
  const { page } = studio;
  const profiles = async () => (await studio!.api<StateSnapshot>("GET", "/api/state")).profiles.map((p) => p.id);
  expect(await profiles()).not.toContain("agy-gemini");

  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "测试功能" }).click();
  await dialog.getByTestId("experimental-agy").check();
  await expect.poll(profiles).toContain("agy-gemini");

  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.locator('[data-testid="channel-nav"][data-id="agy-gemini"]').click();
  await expect(dialog.getByTestId("auto-compact-agy")).toBeVisible();
  const section = dialog.getByTestId("agy-section");
  await expect(section.getByTestId("agy-exe")).toContainText("test");
  await section.getByTestId("agy-check").click();
  await expect(section.getByTestId("agy-check-result")).toContainText("可用 · ACP 1", { timeout: 30_000 });
  await expect(section.getByTestId("agy-tier")).toContainText("Google AI Pro");
  // Gemini only, until another model is ticked here.
  const claude = section.getByTestId("agy-model-claude-sonnet-4-6").getByRole("checkbox");
  await expect(claude).not.toBeChecked();
  await screenshot(studio.app, "studio", "agy-settings", page);
  await claude.click();
  await expect(claude).toBeChecked();
  await page.keyboard.press("Escape");

  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const { session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "Gemini 推进", workspaceId: ws.id, firstSession: { profileId: "agy-gemini", text: "[[ask: dir]]" } });
  expect(session.runtime).toBe("agy");
  await page.getByTestId("task-card").filter({ hasText: "Gemini 推进" }).click();
  await expect(page.getByTestId("thread-head")).toContainText("Gemini");
  const card = page.getByTestId("approval").first();
  await expect(card).toContainText("dir", { timeout: 30_000 });
  await screenshot(studio.app, "studio", "agy-approval", page);
  await card.getByRole("button", { name: "批准" }).click();
  await expect(page.getByTestId("msg-agent").filter({ hasText: "MOCK-AGY: ran dir" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "发送" })).toBeVisible({ timeout: 30_000 });

  await expect(page.getByTestId("turn-fork")).toHaveCount(0);
  await page.getByTestId("session-more").click();
  await expect(page.getByTestId("session-fork")).toBeDisabled();
  await expect(page.getByTestId("session-terminal")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await screenshot(studio.app, "studio", "agy-session", page);

  // A turn agy gives no tokens for shows no 「用量 0」; one it gives them for shows them (a real agy 1.5.20's), and no
  // speed (2026-12-01: agy sends a reply in a few big pieces, the estimate was wrong by far).
  const foot = page.getByTestId("turn-foot").last();
  await expect(foot).toBeVisible();
  await expect(foot.getByRole("button", { name: /^用量/ })).toHaveCount(0);
  await expect(foot.getByTestId("turn-speed")).toHaveCount(0);
  await studio.api("POST", `/api/sessions/${session.id}/messages`, { text: "[[usage-agy]] 用量" });
  await expect(page.getByTestId("msg-agent").filter({ hasText: "MOCK-AGY: [[usage-agy]] 用量" })).toBeVisible({ timeout: 30_000 });
  const usageFoot = page.getByTestId("turn-foot").last();
  await expect(usageFoot.getByRole("button", { name: /^用量 [0-9]/ })).toBeVisible({ timeout: 30_000 });
  await expect(usageFoot.getByTestId("turn-speed")).toHaveCount(0);
  await usageFoot.getByRole("button", { name: /^用量 [0-9]/ }).click();
  const panel = page.getByRole("dialog", { name: "本轮用量" });
  await expect(panel).toContainText("其中推理 459");
  await screenshot(studio.app, "studio", "agy-turn-usage", page);
  await page.keyboard.press("Escape");

  // agy's run_workflow (方案 A, 2026-12-01): said as a background workflow that only started; while the turn waits for
  // it, the running line says so (the agents inside run in agy, out of sight).
  await studio.api("POST", `/api/sessions/${session.id}/messages`, { text: "[[workflow-wait]]" });
  await expect(page.getByTestId("run-status")).toContainText("在等后台工作流", { timeout: 30_000 });
  const wf = page.getByTestId("tool").filter({ hasText: "后台工作流" }).last();
  await expect(wf).toContainText("probe");
  await expect(wf.getByTestId("tool-progress")).toContainText("「完成」只表示启动了");
  await screenshot(studio.app, "studio", "agy-workflow-waiting", page);
  await studio.api("POST", `/api/sessions/${session.id}/interrupt`);
  await expect(page.getByRole("button", { name: "发送" })).toBeVisible({ timeout: 30_000 });

  // agy's own ⚠ line when the quota ran out (1.5.20): a notice, and the session waits for the reset as a Claude one does.
  await studio.api("POST", `/api/sessions/${session.id}/messages`, { text: "[[quota-line]]" });
  await expect(page.getByTestId("msg-notice").last()).toContainText("Gemini 额度用完了", { timeout: 30_000 });
  await expect(page.getByTestId("msg-notice").last()).toContainText("Resets in 3h46m35s");
  const bar = page.getByTestId("wake-bar");
  await expect(bar).toHaveAttribute("data-kind", "limit");
  await expect(bar).toContainText("额度用完");
  await expect(bar.getByRole("checkbox", { name: "恢复后自动继续" })).toBeChecked();
  await expect(page.getByTestId("session-wake")).toContainText("等额度");
  await screenshot(studio.app, "studio", "agy-quota-wait", page);
});

// 2026-11-26 (the user: 「gemini的额度追踪接上来吗」): 左下角 reads agy's own `agy -p /usage` (the stand-in prints what a
// real agy 1.5.16 did: Gemini 98% of the week and 91% of the 5 hours left).
test("Gemini (Antigravity): 左下角 shows Gemini's 5-hour and weekly windows from agy's /usage", async () => {
  studio = await launchStudio({ agy: true });
  const { page } = studio;
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["agy"] });
  await page.locator(".usage-toggle").click();
  const list = page.getByTestId("usage-list");
  await expect(list).toContainText("5 小时剩 91%", { timeout: 30_000 });
  await expect(list).toContainText("每周剩 98%");
  await expect(list).not.toContainText("Claude/GPT");
  await screenshot(studio.app, "studio", "agy-usage-footer", page);
  // Claude or GPT turned on in 设置: their own windows too (not started yet: no reset time).
  await studio.api("PUT", "/api/agy", { extraModels: ["claude-sonnet-4-6"] });
  await list.getByRole("button", { name: "刷新" }).click();
  await expect(list).toContainText("Claude/GPT 5 小时剩 100%");
  await screenshot(studio.app, "studio", "agy-usage-footer-others", page);
});
