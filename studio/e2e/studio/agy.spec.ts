import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { AgyStatus, Session, StateSnapshot, Task, Workspace } from "@amo-studio/protocol";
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
  await dialog.getByRole("tab", { name: "总览" }).click();
  await dialog.getByTestId("experimental-agy").check();
  await expect.poll(profiles).toContain("agy-gemini");

  // Its page links to its channel in 模型.
  await dialog.getByRole("tab", { name: "Gemini" }).click();
  await dialog.getByTestId("experimental-agy-models").click();
  await expect(dialog.getByRole("tab", { name: "模型" })).toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByTestId("auto-compact-agy")).toBeVisible();
  const section = dialog.getByTestId("agy-section");
  await expect(section.getByTestId("agy-exe")).toContainText("test");
  await section.getByTestId("account-more").click();
  await page.getByTestId("account-menu").getByRole("menuitem", { name: "检查" }).click();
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

// Gemini 多账号 (2026-12-01, plans/agy.md): 添加账号 signs it in (the stand-in's sign-in needs no browser), 切换,
// and an account Google will not serve (Verify your account): its own words, Google's page, 重新登录 / 登出. The stand-in
// keeps each added account's sign-in in its own --gemini-dir, as agy does with AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1.
test("Gemini (Antigravity): accounts — add, switch, an account Google will not serve", async () => {
  studio = await launchStudio({ agy: true });
  const { page } = studio;
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["agy"] });
  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.locator('[data-testid="channel-nav"][data-id="agy-gemini"]').click();
  const section = dialog.getByTestId("agy-section");
  const rows = section.getByTestId("agy-account");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("和终端共用");

  await section.getByTestId("agy-account-add").click();
  await section.getByTestId("agy-account-label").fill("工作号");
  await section.getByTestId("agy-account-add-go").click();
  await expect(rows).toHaveCount(2);
  const work = rows.filter({ hasText: "工作号" });
  await expect(work).toContainText("✓ 已登录", { timeout: 30_000 });
  await expect(work.getByTestId("account-state")).toContainText("✓");
  await work.getByTestId("agy-account-switch").click();
  await expect(work).toHaveAttribute("data-current", "1");
  await expect(work).toContainText("当前");

  // Google stops serving the account: 检查 finds it (no browser), with agy's words and what to do.
  const status = await studio.api<AgyStatus>("GET", "/api/agy");
  const dir = status.accounts.find((a) => a.label === "工作号")!.dir;
  writeFileSync(join(dir, "fake-agy-ineligible"), "");
  await work.getByTestId("account-more").click();
  await page.getByTestId("account-menu").getByRole("menuitem", { name: "检查" }).click();
  await expect(work).toContainText("账号用不了 Gemini", { timeout: 30_000 });
  const trouble = work.getByTestId("agy-account-trouble");
  await expect(trouble).toContainText("not eligible for Antigravity");
  await expect(trouble).toContainText("重新登录");
  await expect(trouble).toContainText("登出");
  await expect(work.getByTestId("agy-account-login")).toHaveText("重新登录");
  await work.getByTestId("account-more").click();
  await expect(page.getByTestId("account-menu").getByRole("menuitem")).toHaveText(["检查", "改名", "登出"]);
  await screenshot(studio.app, "studio", "agy-accounts", page);
  expect(existsSync(join(dir, "fake-agy-browser-opened"))).toBe(false);
});

// Gemini 子 agent (2026-12-01, the user #781: 和现有的子 agent 工作流一样): a background workflow's agents, read from agy's
// own files (the stand-in writes them where agy 1.5.20 does), shown as Claude's subagents: a row each beside the
// 后台工作流 row with 查看, child rows in the session list, 「子 agent +N」 at the turn's foot.
test("Gemini (Antigravity): a background workflow's agents as subagents", async () => {
  studio = await launchStudio({ agy: true, env: { FAKE_AGY_AGENTS_MS: "4000" } });
  const { page } = studio;
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["agy"] });
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "Gemini 工作流", workspaceId: ws.id, firstSession: { profileId: "agy-gemini", text: "[[workflow-agents]]" } });
  await page.getByTestId("task-card").filter({ hasText: "Gemini 工作流" }).click();
  const subs = page.getByTestId("msg-subagent");
  await expect(subs).toHaveCount(2, { timeout: 30_000 });
  await expect(page.locator('[data-testid="session-row"][data-kind="sub"]')).toHaveCount(2);
  await screenshot(studio.app, "studio", "agy-workflow-agents-running", page);

  await expect(page.getByRole("button", { name: "发送" })).toBeVisible({ timeout: 30_000 });
  await expect(subs.filter({ hasText: "Echo alpha" }).getByTestId("subagent-status")).toHaveText("✓ 已完成");
  await expect(subs.filter({ hasText: "Echo beta" }).getByTestId("subagent-usage")).toContainText("用量");
  await expect(page.getByTestId("turn-subs-usage").last()).toContainText("子 agent +");
  await screenshot(studio.app, "studio", "agy-workflow-agents", page);

  await subs.filter({ hasText: "Echo alpha" }).getByRole("button", { name: "查看" }).click();
  await expect(page.getByTestId("thread-head")).toContainText("Echo alpha");
  await expect(page.getByTestId("msg-agent").filter({ hasText: "Alpha" })).toBeVisible();
  // It takes no message of its own (R4-36: the composer took one, and the Host refused it).
  await expect(page.getByLabel("输入消息")).toHaveAttribute("placeholder", "子 agent 不能单独接收消息，请在父会话里继续。");
  await screenshot(studio.app, "studio", "agy-workflow-agent-child", page);
});
