import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { AccountUsage, AgyStatus, ClaudeAccountsState, Session, Task, Workspace, Topic, StateSnapshot, StudioSettings } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// 设置: the theme (dark, light, or following the system; remembered, shared with Focus), the common space, and how the
// Claude subscription signs in (the person's own Claude Code login; the token mode is gone since 2026-10-27).

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

const bg = (page: import("@playwright/test").Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test("light theme from the settings dialog, remembered and shared with Focus", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const topic = await studio.api<Topic>("POST", "/api/topics", { title: "画布" });
  const { task } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "导入重试", workspaceId: ws.id, topicId: topic.id, firstSession: { profileId: "codex-mock", text: "[[markdown]]" } });
  await studio.api("PUT", `/api/tasks/${task.id}/canvas`, { onCanvas: true }); // shown on the canvas (S11-A: not automatic)

  // Explicit dark first (the test machine's own theme must not decide the result).
  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("radio", { name: "深色" }).click();
  expect(await bg(page)).toBe("rgb(17, 19, 22)");
  await dialog.getByRole("radio", { name: "浅色" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await bg(page)).toBe("rgb(239, 237, 232)");
  await screenshot(app, "settings", "settings-dialog-light", page);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // The light theme across the main views.
  await screenshot(app, "settings", "board-light", page);
  await page.getByTestId("task-card").filter({ hasText: "导入重试" }).click();
  await expect(page.getByTestId("msg-agent").last().locator("table")).toBeVisible({ timeout: 60_000 });
  await screenshot(app, "settings", "task-light", page);
  await page.getByRole("button", { name: "画布", exact: true }).click();
  await expect(page.getByTestId("canvas-card")).toHaveCount(1);
  await screenshot(app, "settings", "canvas-light", page);

  // Focus opens in the same theme; a change in the workbench reaches it.
  await page.getByRole("button", { name: /^Focus/ }).click();
  const focus = await app.waitForEvent("window");
  await expect(focus.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "设置" }).click();
  await dialog.getByRole("radio", { name: "深色" }).click();
  await expect(focus.locator("html")).toHaveAttribute("data-theme", "dark");

  // Remembered across a reload.
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "设置" }).click();
  await dialog.getByRole("radio", { name: "跟随系统" }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /.+/);
});

test("界面大小 zooms every window, Focus too (its window grows with it), and is remembered", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const dpr = (p: import("@playwright/test").Page) => p.evaluate(() => window.devicePixelRatio);
  await page.getByRole("button", { name: /^Focus/ }).click();
  const focus = await app.waitForEvent("window");
  const focusSize = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith("#focus"))?.getSize());
  expect(await focusSize()).toEqual([380, 560]);

  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("radio", { name: "较大 125%" }).click();
  await expect.poll(() => dpr(page)).toBe(1.25);
  await expect.poll(() => dpr(focus)).toBe(1.25);
  expect(await focusSize()).toEqual([475, 700]);
  await expect(dialog.getByRole("radio", { name: "较大 125%" })).toHaveAttribute("aria-checked", "true");
  await screenshot(app, "stage-14", "S14-R-ui-scale", page);

  // Remembered: a reloaded page comes back at the same size.
  await page.reload();
  await expect.poll(() => dpr(page)).toBe(1.25);
  await page.getByRole("button", { name: "设置" }).click();
  await dialog.getByRole("radio", { name: "标准 100%" }).click();
  await expect.poll(() => dpr(page)).toBe(1);
  expect(await focusSize()).toEqual([380, 560]);
});

test("the common folder: where work without a project runs, moved in settings", async () => {
  studio = await launchStudio();
  const { page } = studio;
  await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const elsewhere = join(studio.root, "elsewhere");

  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "项目与目录" }).click();
  // By default it sits in the data folder.
  await expect(dialog.getByRole("textbox", { name: "公共目录" })).toHaveValue(/common$/);
  await dialog.getByRole("textbox", { name: "公共目录" }).fill(elsewhere);
  await dialog.getByRole("region", { name: "公共目录" }).getByRole("button", { name: "保存" }).click();
  await expect(dialog.getByTestId("settings-message")).toHaveText(`公共目录：${elsewhere}`);
  await page.keyboard.press("Escape");
  // It is not a project: the left column lists only alpha.
  await expect(page.locator('[data-testid^="scope-ws-"]')).toHaveCount(1);

  // A task filed without a project runs there.
  await page.getByRole("button", { name: "+ 新任务" }).click();
  await page.getByLabel("第一句话").fill("随手记一件事");
  await page.getByRole("button", { name: "放进待办" }).click();
  const { commonWorkspace } = await studio.api<StudioSettings>("GET", "/api/settings");
  expect(commonWorkspace.path).toBe(elsewhere);
  const state = await studio.api<StateSnapshot>("GET", "/api/state");
  expect(state.tasks.find((t) => t.title === "随手记一件事")?.workspaceId).toBe(commonWorkspace.id);
});

test("设置 → 模型: the Claude subscription signs in through Claude Code itself, with nothing to paste; API keys show on their channel's page (2026-10-27)", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.locator('[data-testid="channel-nav"][data-id="claude-subscription"]').click();
  await expect(dialog.getByTestId("claude-accounts")).toBeVisible();
  await expect(dialog.getByRole("radio", { name: /令牌/ })).toHaveCount(0);
  await expect(dialog.locator('[data-testid="credential"][data-id="claude-subscription"]')).toHaveCount(0);
  await expect(dialog.getByTestId("claude-login-notes")).toContainText("对话记录");
  // Studio stores no Claude.ai token any more: the Host refuses one.
  await expect(studio.api("PUT", "/api/credentials/claude-subscription", { secret: "sk-ant-oat01-e2e" })).rejects.toThrow(/cannot be changed from Studio/);
  // API keys stored elsewhere are shown on their channel's page, never editable here.
  await dialog.locator('[data-testid="channel-nav"][data-id="codex-mock"]').click();
  await expect(dialog.locator('[data-testid="channel-page"][data-id="codex-mock"]')).toContainText("Key 已保存（旧 AMO 设置里的）");
  await expect(dialog.locator('[data-testid="credential"][data-id="mock"]')).toHaveCount(0);
  await screenshot(app, "settings", "settings-credentials", page);
});

test("the Claude subscription on the local Claude Code login: found in 设置, then sessions run without a token", async ({}, info) => {
  // A stand-in for the person's ~/.claude (their CLAUDE_CONFIG_DIR), signed in: the real one is never touched.
  const mine = join(info.outputDir, "my-claude");
  mkdirSync(mine, { recursive: true });
  const expiresAt = Date.now() + 365 * 24 * 3600_000;
  writeFileSync(join(mine, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat01-e2e-local", refreshToken: "sk-ant-ort01-e2e-local", expiresAt, scopes: ["user:inference", "user:profile"], subscriptionType: "max" } }));
  studio = await launchStudio({ env: { CLAUDE_CONFIG_DIR: mine } });
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });

  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.locator('[data-testid="channel-nav"][data-id="claude-subscription"]').click();
  // The local login is found (the stand-in here); there is nothing to choose and no token row.
  const own = dialog.locator('[data-testid="claude-account"][data-id="default"]');
  await expect(own).toContainText("已登录");
  await expect(own).toHaveAttribute("data-current", "1");
  await expect(own).toContainText("和终端共用");
  await expect(own.getByTitle(mine, { exact: true })).toBeVisible();
  await expect(dialog.locator('[data-testid="credential"][data-id="claude-subscription"]')).toHaveCount(0);
  await screenshot(app, "stage-12", "S12-I-models-page", page);
  await page.keyboard.press("Escape");

  // No token saved, and a Claude session runs; its transcript is in that config dir, not Studio's.
  await studio.api("POST", "/api/tasks", { title: "本机登录", workspaceId: ws.id, firstSession: { profileId: "claude-subscription", text: "hello mine" } });
  await page.getByTestId("task-card").first().click();
  await expect(page.getByTestId("msg-agent").last()).toContainText("MOCK: hello mine", { timeout: 60_000 });
  expect(existsSync(join(mine, "projects"))).toBe(true);
  expect(readdirSync(join(mine, "projects")).length).toBeGreaterThan(0);
  expect(existsSync(join(studio.dataDir, "claude-home", "projects"))).toBe(false);

  // The local login can read the account's quota (as Claude Code's /usage): what is left and when it resets.
  await page.getByTestId("host-status").click();
  const windows = page.getByTestId("usage-account").getByTestId("usage-window");
  await expect(windows.nth(0)).toContainText("5 小时");
  await expect(windows.nth(0)).toContainText("剩 63%");
  await expect(windows.nth(0).getByTestId("usage-reset")).toHaveText(/^1h 3[45]m$/);
  await expect(windows.nth(1)).toContainText("剩 88%");
  await expect(windows.nth(1).getByTestId("usage-reset")).toHaveText(/^3d 2h [56]m$/);
  await screenshot(app, "stage-12", "S12-J-claude-usage", page);
  await page.getByTestId("host-status").click();
});

test("Claude 多账号: a second account in 设置, the accounts at the bottom left (额度栏 A), and switching while a session runs (R4-9)", async ({}, info) => {
  const mine = join(info.outputDir, "my-claude");
  mkdirSync(mine, { recursive: true });
  const expiresAt = Date.now() + 365 * 24 * 3600_000;
  const login = (token: string, plan: string) => JSON.stringify({ claudeAiOauth: { accessToken: token, refreshToken: `${token}-r`, expiresAt, scopes: ["user:inference", "user:profile"], subscriptionType: plan } });
  writeFileSync(join(mine, ".credentials.json"), login("sk-ant-oat01-e2e-local", "max"));
  studio = await launchStudio({ env: { CLAUDE_CONFIG_DIR: mine } });
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });

  // A second account (signed in here as `claude auth login` would: a test run opens no browser).
  const added = await studio.api<ClaudeAccountsState>("POST", "/api/claude-accounts", { label: "工作号", signIn: false });
  const work = added.accounts.find((a) => a.label === "工作号")!;
  writeFileSync(join(work.dir, ".credentials.json"), login("sk-ant-oat01-e2e-local-work", "pro"));
  // Its name at Claude, as `claude auth login` leaves it in the dir's .claude.json (2026-11-13: shown under 工作号).
  writeFileSync(join(work.dir, ".claude.json"), JSON.stringify({ oauthAccount: { displayName: "Sam", emailAddress: "sam@example.com", planDisplayName: "Pro" } }));
  // Its records are the default account's.
  expect(lstatSync(join(work.dir, "projects")).isSymbolicLink()).toBe(true);

  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.locator('[data-testid="channel-nav"][data-id="claude-subscription"]').click();
  await expect(dialog.getByTestId("claude-account")).toHaveCount(2);
  const workRow = dialog.locator(`[data-testid="claude-account"][data-id="${work.id}"]`);
  await expect(workRow).toContainText("已登录");
  await expect(workRow.getByTestId("claude-account-switch")).toBeEnabled();
  await screenshot(app, "settings", "claude-accounts", page);
  await page.keyboard.press("Escape");

  // A session on the default account, at work. Folded, the subscription shows as one account does, plus 「2 个账号」.
  await studio.api("POST", "/api/tasks", { title: "多账号", workspaceId: ws.id, firstSession: { profileId: "claude-subscription", text: "[[slow]] hello mine" } });
  await page.getByTestId("host-status").click();
  const current = page.locator('[data-testid="usage-account"][data-current="1"]');
  const sub = page.locator('[data-testid="usage-sub"][data-profile="claude-subscription"]');
  await expect(current).toContainText("剩 63%");
  await expect(page.getByTestId("usage-peak")).toHaveText("Claude 剩 63%");
  await expect(sub.getByTestId("usage-sub-toggle")).toHaveText("2 个账号 ▸");
  await expect(page.getByTestId("usage-opt")).toHaveCount(0);
  await expect(sub.getByTestId("usage-sub-who")).toHaveCount(0);
  await screenshot(app, "settings", "claude-accounts-usage-folded", page);
  // Open: the one in use named on top, a row for each account, the one in use marked.
  await sub.getByTestId("usage-sub-toggle").click();
  await expect(sub.getByTestId("usage-sub-who")).toContainText("当前");
  const other = page.locator(`[data-testid="usage-opt"][data-account="${work.id}"]`);
  await expect(page.getByTestId("usage-opt")).toHaveCount(2);
  await expect(page.locator('[data-testid="usage-opt"][data-current="1"]')).toContainText("当前");
  await expect(other).toContainText("工作号");
  await expect(other).toContainText("切换");
  await expect(other).toHaveAttribute("title", /工作号 · Sam · sam@example\.com · Pro/);
  // A model's own weekly limit (the mock's Fable 每周) only once 设置 → 额度 turns it on.
  await expect(current.getByTestId("usage-window")).toHaveCount(2);
  await page.getByRole("button", { name: "设置" }).click();
  await dialog.getByRole("tab", { name: "额度" }).click();
  const fable = dialog.locator('[data-testid="quota-row"][data-id="claude-subscription"]').getByTestId("quota-model-weekly");
  await expect(fable).not.toBeChecked();
  await expect(dialog.locator('[data-testid="quota-row"][data-id="claude-subscription"]')).toContainText("Fable 每周");
  await screenshot(app, "settings", "quota-fable-switch", page);
  await fable.click();
  await expect(fable).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(current.getByTestId("usage-window")).toHaveCount(3);
  await expect(current.getByTestId("usage-window").nth(2)).toContainText("Fable 每周");
  await expect(current.getByTestId("usage-window").nth(2)).toContainText("剩 52%");
  await expect(page.getByTestId("usage-peak")).toHaveText("Claude 剩 52%");
  await screenshot(app, "settings", "claude-accounts-usage-fable", page);

  // 切换 while the session works: at once; the session finishes its turn on the old account, said so, then nothing is.
  await other.click();
  await expect(current).toHaveAttribute("data-account", work.id, { timeout: 5_000 });
  await expect(sub.getByTestId("usage-staying")).toHaveText("◐ 1 个会话还在「本机账号」上，这一轮做完就换过来");
  await screenshot(app, "settings", "claude-accounts-usage-busy", page);
  await page.getByTestId("task-card").first().click();
  await expect(page.getByTestId("msg-agent").last()).toContainText("slow slow", { timeout: 60_000 });
  await expect(sub.getByTestId("usage-staying")).toHaveCount(0, { timeout: 60_000 });
  await expect.poll(async () => (await studio!.api<StudioSettings>("GET", "/api/settings")).claudeAccounts.current).toBe(work.id);
  await screenshot(app, "settings", "claude-accounts-usage", page);
  // R4-9: switched somewhere else (设置, another window), 左下角 follows at once, and a window starting again never names
  // the account in use when its numbers were kept.
  const inUse = page.locator('[data-testid="usage-account"][data-current="1"]');
  await studio.api("PUT", "/api/claude-accounts/current", { id: "default" });
  await expect(inUse).toHaveAttribute("data-account", "default", { timeout: 2_000 });
  await expect(inUse).toHaveCount(1);
  await page.evaluate((id) => {
    const kept = JSON.parse(localStorage.getItem("amo.usage") ?? "[]") as AccountUsage[];
    localStorage.setItem("amo.usage", JSON.stringify(kept.map((u) => (u.account ? { ...u, account: { ...u.account, current: u.account.id === id } } : u))));
  }, work.id);
  await page.addInitScript(() => {
    const seen = new Set<string>();
    (window as unknown as { seenInUse: Set<string> }).seenInUse = seen;
    new MutationObserver(() => document.querySelectorAll('[data-testid="usage-account"][data-current="1"]').forEach((e) => seen.add(e.getAttribute("data-account") ?? ""))).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await page.reload();
  await expect(inUse).toHaveAttribute("data-account", "default");
  expect(await page.evaluate(() => [...(window as unknown as { seenInUse: Set<string> }).seenInUse])).toEqual(["default"]);
  await studio.api("PUT", "/api/claude-accounts/current", { id: work.id });
  await expect(inUse).toHaveAttribute("data-account", work.id, { timeout: 2_000 });
  // Folded again: kept over a reload.
  await sub.getByTestId("usage-sub-toggle").click();
  await expect(page.getByTestId("usage-opt")).toHaveCount(0);
  await page.reload();
  await expect(sub).toHaveAttribute("data-open", "0");
  await expect(current).toHaveAttribute("data-account", work.id);

  // Signed out (its login gone): not switched to, the row leads to 设置 → 模型 → Claude.
  await studio.api("PUT", "/api/claude-accounts/current", { id: "default" });
  rmSync(join(work.dir, ".credentials.json"));
  await sub.getByTestId("usage-sub-toggle").click();
  await page.getByTestId("usage-list").getByRole("button", { name: "刷新" }).click();
  await expect(other).toContainText("! 没登录");
  await other.click();
  await expect(dialog.locator(`[data-testid="claude-account"][data-id="${work.id}"]`).getByTestId("claude-account-login")).toHaveText("登录");
  await expect(dialog.locator('[data-testid="claude-account"][data-id="default"]')).toHaveAttribute("data-current", "1");
  await page.keyboard.press("Escape");

  // Signed in as the same account as the terminal's: one account, so 左下角 shows as with a single one; 设置 lists both sign-ins.
  const same = JSON.stringify({ oauthAccount: { accountUuid: "u-1", displayName: "Mei", emailAddress: "mei@example.com", planDisplayName: "Max" } });
  writeFileSync(join(work.dir, ".credentials.json"), login("sk-ant-oat01-e2e-local-work", "max"));
  writeFileSync(join(work.dir, ".claude.json"), same);
  const own = JSON.parse(readFileSync(join(mine, ".claude.json"), "utf8")) as Record<string, unknown>;
  writeFileSync(join(mine, ".claude.json"), JSON.stringify({ ...own, ...(JSON.parse(same) as object) }));
  await page.getByTestId("usage-list").getByRole("button", { name: "刷新" }).click();
  await expect(page.getByTestId("usage-sub")).toHaveCount(0);
  await expect(page.getByTestId("usage-account").first()).toContainText("剩 63%");
  await page.getByRole("button", { name: "设置" }).click();
  await dialog.getByRole("tab", { name: "模型" }).click();
  await expect(dialog.getByTestId("claude-account")).toHaveCount(1);
  await expect(dialog.getByTestId("account-signin")).toHaveCount(2);
  await expect(dialog.locator('[data-testid="account-signin"][data-id="default"]')).toContainText("正在用这一份");
  await dialog.locator(`[data-testid="account-signin"][data-id="${work.id}"]`).getByTestId("account-more").click();
  await expect(page.getByTestId("account-menu").getByRole("menuitem")).toHaveText(["改用这一份", "重新登录", "改名", "删除"]);
  await screenshot(app, "settings", "claude-accounts-same", page);
  await page.keyboard.press("Escape");
});

// R4-9, the user: 多账号可折叠，折叠后就和平时单账号的显示一样，但是可以展开. Claude and Gemini each by themselves.
test("多账号: Claude and Gemini fold each by themselves, in a narrow column too (额度栏 A)", async ({}, info) => {
  const mine = join(info.outputDir, "my-claude");
  mkdirSync(mine, { recursive: true });
  const login = (token: string) => JSON.stringify({ claudeAiOauth: { accessToken: token, refreshToken: `${token}-r`, expiresAt: Date.now() + 365 * 24 * 3600_000, scopes: ["user:inference", "user:profile"], subscriptionType: "max" } });
  writeFileSync(join(mine, ".credentials.json"), login("sk-ant-oat01-e2e-local"));
  studio = await launchStudio({ env: { CLAUDE_CONFIG_DIR: mine }, agy: true });
  const { page, app } = studio;
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["agy"] });
  await page.getByTestId("host-status").click();
  const claude = page.locator('[data-testid="usage-sub"][data-profile="claude-subscription"]');
  const gemini = page.locator('[data-testid="usage-sub"][data-profile="agy-gemini"]');
  await expect(page.getByTestId("usage-list")).toContainText("剩 91%", { timeout: 30_000 });
  const windowsOf = (n: number) => page.getByTestId("usage-account").nth(n).locator(".usage-acct-body").evaluate((e) => e.getBoundingClientRect().height);
  const before = await windowsOf(0);
  await screenshot(app, "settings", "accounts-one", page);

  for (const label of ["工作号", "上海工作室共用的备用订阅账号（二组）"]) {
    const added = await studio.api<ClaudeAccountsState>("POST", "/api/claude-accounts", { label, signIn: false });
    const dir = added.accounts.find((a) => a.label === label)!.dir;
    writeFileSync(join(dir, ".credentials.json"), login(`sk-ant-oat01-e2e-${added.accounts.length}`));
  }
  const g = await studio.api<AgyStatus>("POST", "/api/agy/accounts", { label: "Gemini 工作号", signIn: false });
  await studio.api("POST", `/api/agy/accounts/${g.accounts.find((a) => !a.isDefault)!.id}/login`, {});
  await expect(claude.getByTestId("usage-sub-toggle")).toHaveText("3 个账号 ▸");
  await expect(gemini.getByTestId("usage-sub-toggle")).toHaveText("2 个账号 ▸");
  // Folded, no taller than with one account.
  expect(await windowsOf(0)).toBe(before);
  await expect.poll(async () => (await studio!.api<AgyStatus>("GET", "/api/agy")).accounts.every((a) => a.login?.state !== "running")).toBe(true);
  await page.getByTestId("usage-list").getByRole("button", { name: "刷新" }).click();
  await expect(page.getByTestId("usage-list").getByRole("button", { name: "刷新" })).toBeVisible({ timeout: 30_000 });
  await screenshot(app, "settings", "accounts-folded", page);
  await claude.getByTestId("usage-sub-toggle").click();
  await expect(claude.getByTestId("usage-opt")).toHaveCount(3);
  await expect(gemini.getByTestId("usage-opt")).toHaveCount(0);
  await screenshot(app, "settings", "accounts-open", page);
  await page.reload();
  await expect(claude).toHaveAttribute("data-open", "1");
  await expect(gemini).toHaveAttribute("data-open", "0");
  await gemini.getByTestId("usage-sub-toggle").click();
  await gemini.getByTestId("usage-opt").filter({ hasText: "Gemini 工作号" }).click();
  await expect(gemini.getByTestId("usage-sub-who")).toContainText("Gemini 工作号");
  await expect(claude.locator('[data-testid="usage-opt"][data-current="1"]')).toHaveAttribute("data-account", "default");
  await expect(page.getByTestId("usage-list").getByRole("button", { name: "刷新" })).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await screenshot(app, "settings", "accounts-open-dark", page);
  // The narrowest left column: every row still on one line.
  const nav = page.locator(".nav-footer");
  await nav.evaluate((e) => ((e as HTMLElement).style.width = "180px"));
  for (const h of await page.getByTestId("usage-opt").evaluateAll((l) => l.map((e) => e.scrollHeight))) expect(h).toBeLessThanOrEqual(27);
  await screenshot(app, "settings", "accounts-narrow-dark", page);
  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.locator('[data-testid="channel-nav"][data-id="agy-gemini"]').click();
  await expect(dialog.getByTestId("agy-account")).toHaveCount(2);
  await screenshot(app, "settings", "accounts-settings-gemini-dark", page);
});

test("设置 in groups (R4-10): the arrows go through them all; 测试功能 lists the ones that are on, and one turned off on its own page stays in front", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  const tabs = (group: string) => dialog.getByRole("tablist", { name: group, exact: true }).getByRole("tab");
  await expect(dialog.getByRole("tablist")).toHaveCount(4);
  await expect(tabs("常用")).toHaveText(["界面", "任务", "项目与目录", "便签"]);
  await expect(tabs("模型")).toHaveText(["模型", "子会话", "额度", "统计"]);
  await expect(tabs("扩展与维护")).toHaveText(["功能", "MCP", "审批规则", "值守", "数据管理", "维护"]);
  await expect(tabs("测试功能")).toHaveText(["总览"]);

  // From one group into the next, and round from the first to the last.
  await tabs("常用").filter({ hasText: "便签" }).click();
  await page.keyboard.press("ArrowDown");
  await expect(tabs("模型").first()).toBeFocused();
  await expect(tabs("模型").first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowUp");
  await expect(tabs("常用").last()).toBeFocused();
  await tabs("常用").first().click();
  await page.keyboard.press("ArrowUp");
  await expect(tabs("测试功能").first()).toBeFocused();
  await expect(dialog.getByRole("region", { name: "测试功能" })).toBeVisible();

  // One that is off is read about from 总览, without a tab of its own; turned on there it gets one, turned off it stays in front.
  const detail = dialog.getByTestId("experimental-detail");
  const kept = async () => (await studio!.api<{ experimentalFeatures: string[] }>("GET", "/api/settings")).experimentalFeatures;
  await dialog.getByTestId("experimental-whiteboard-open").click();
  await expect(detail).toContainText("只在上面写批注");
  await expect(tabs("测试功能")).toHaveText(["总览"]);
  await expect(tabs("测试功能").first()).toHaveAttribute("aria-selected", "true");
  await detail.getByTestId("experimental-whiteboard").check();
  await expect(tabs("测试功能")).toHaveText(["总览", "白板"]);
  await expect(tabs("测试功能").last()).toHaveAttribute("aria-selected", "true");
  await expect.poll(kept).toEqual(["whiteboard"]);
  await detail.getByTestId("experimental-whiteboard").uncheck();
  await expect(tabs("测试功能")).toHaveText(["总览"]);
  await expect.poll(kept).toEqual([]);
  await expect(detail).toContainText("只在上面写批注");
  await detail.getByTestId("experimental-back").click();
  await expect(detail).toHaveCount(0);

  // All on: the order agreed, whatever the order they were turned on in; light, dark, and the smallest window.
  for (const id of ["panorama", "desk", "agy", "tracks", "review-progress", "whiteboard"]) {
    await dialog.getByTestId(`experimental-${id}`).check();
    await expect(dialog.getByTestId(`experimental-${id}`)).toBeEnabled();
  }
  await expect(tabs("测试功能")).toHaveText(["总览", "脉络", "白板", "审阅进度", "Gemini", "工作台", "全景"]);
  const shot = async (name: string) => {
    for (const theme of ["light", "dark"]) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await page.waitForTimeout(200);
      await screenshot(app, "settings", `groups-${name}${theme === "dark" ? "-dark" : ""}`, page);
    }
  };
  await shot("overview");
  await tabs("测试功能").filter({ hasText: "工作台" }).click();
  await expect(detail.getByTestId("desk-folder-path")).toBeVisible();
  await shot("desk");
  await tabs("测试功能").filter({ hasText: "脉络" }).click();
  await shot("tracks");
  await page.evaluate(() => localStorage.setItem("amo.settings.size", JSON.stringify({ w: 640, h: 420 })));
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "设置" }).click();
  // Opened on the page it was on: its tab is scrolled to; the first one is reached with the arrows.
  await expect(tabs("测试功能").filter({ hasText: "脉络" })).toBeInViewport({ ratio: 1 });
  await expect(tabs("常用").first()).not.toBeInViewport();
  await shot("small");
  await tabs("测试功能").last().click();
  await page.keyboard.press("ArrowDown");
  await expect(tabs("常用").first()).toBeFocused();
  await expect(tabs("常用").first()).toBeInViewport({ ratio: 1 });
  await shot("small-top");
});
