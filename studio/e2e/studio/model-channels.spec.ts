import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import type { ModelChannel, ModelProfile, Session, StateSnapshot, StudioSettings, Task, Workspace } from "@amo-studio/protocol";
import { listenInStudioRange } from "@amo-studio/testkit";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// 设置 → 模型 → 渠道 (2026-10-15): the person's own third-party Codex and Claude endpoints, run against the mocks; the
// balance through CC Switch's 通用 template; 「隐藏」 takes a channel out of the pickers. S18 (2026-10-18): the page is a
// list of channels (支持的渠道 / 第三方, added as a Codex or a Claude scheme) beside the chosen one's page.

let studio: Studio | undefined;

/** A test's own little HTTP server (a relay's model listing), closed after it. */
let server: Server | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
  server?.close();
  server = undefined;
});

test("a third-party Codex channel: added in 设置 with its balance, runs a session, hidden from the pickers", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });

  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  await expect(dialog.getByTestId("channel-nav")).not.toHaveCount(0);

  await dialog.getByTestId("channel-add-codex").click();
  const form = page.getByTestId("channel-dialog");
  await form.getByTestId("channel-kind-codex").click();
  await form.getByTestId("channel-label").fill("中转 GPT");
  await form.getByTestId("channel-url").fill(studio.mock!.baseUrl);
  await form.getByTestId("channel-key").fill("mock-channel-key");
  await form.getByTestId("channel-model").fill("mock-model");
  await form.getByTestId("balance-general").click();
  await form.getByTestId("balance-test").click();
  await expect(form.getByTestId("balance-test-result")).toHaveText("余额 $12.50");
  await screenshot(app, "stage-14", "S14-H-channel-dialog", page);
  await form.getByTestId("channel-save").click();
  await expect(form).toHaveCount(0);

  // The new channel's page opens, and it is listed under 第三方 as a Codex one.
  const card = dialog.getByTestId("channel-page");
  await expect(card.getByTestId("channel-title")).toHaveText("中转 GPT");
  await expect(card).toContainText("Key 已保存");
  await expect(card).toContainText("Codex 方案");
  await expect(card.getByTestId("channel-balance")).toHaveText("余额 $12.50");
  const [channel] = await studio.api<ModelChannel[]>("GET", "/api/channels");
  const nav = dialog.locator(`[data-testid="channel-nav"][data-id="${channel!.id}"]`);
  await expect(nav).toHaveAttribute("aria-current", "page");
  await expect(nav).toContainText("Codex 方案");
  await screenshot(app, "stage-18", "S18-models-third-party", page);

  expect(channel).toMatchObject({ kind: "codex", label: "中转 GPT", model: "mock-model", keySaved: true, balance: { template: "general" } });
  // The key never comes back from the Host.
  expect(JSON.stringify(channel)).not.toContain("mock-channel-key");

  // It runs a session like any other model.
  const { session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "走中转", workspaceId: ws.id, firstSession: { profileId: channel!.id, text: "hello relay" } });
  expect(session.profileId).toBe(channel!.id);
  await page.keyboard.press("Escape");
  await page.getByTestId("task-card").filter({ hasText: "走中转" }).click();
  await expect(page.getByTestId("msg-agent").last()).toContainText("MOCK: hello relay", { timeout: 60_000 });
  await expect(page.getByTestId("thread-head")).toContainText("中转 GPT");

  // Hidden: gone from the new-task tiles and the drawer, still the label of its session.
  await page.getByRole("button", { name: "设置" }).click();
  await dialog.getByRole("tab", { name: "模型" }).click();
  await nav.click();
  await card.getByTestId("channel-hidden").check();
  await expect(nav).toHaveClass(/hidden/);
  await expect(nav).toContainText("已隐藏");
  const state = await studio.api<StateSnapshot>("GET", "/api/state");
  expect(state.profiles.find((p: ModelProfile) => p.id === channel!.id)!.hidden).toBe(true);
  // A channel a session uses cannot be deleted.
  await card.getByTestId("channel-remove").click();
  await card.getByTestId("channel-remove-confirm").click();
  await expect(dialog.getByTestId("credential-message")).toContainText("有 1 个会话用这个渠道");
  await page.keyboard.press("Escape");

  await page.getByTestId("back").click();
  await page.getByRole("button", { name: "+ 新任务" }).click();
  await expect(page.getByRole("group", { name: "模型" })).not.toContainText("中转 GPT");
  await page.getByTestId("all-models").click();
  await expect(page.getByTestId("model-drawer")).not.toContainText("中转 GPT");
});

test("a third-party Claude channel runs Claude Code against its address; the last visible channel cannot be hidden", async () => {
  studio = await launchStudio();
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("beta") });
  const channel = await studio.api<ModelChannel>("POST", "/api/channels", { kind: "claude", label: "中转 Claude", baseUrl: studio.claudeMock!.baseUrl, model: "mock-claude", key: "mock-key" });
  expect(channel).toMatchObject({ kind: "claude", claudeAuth: "bearer", keySaved: true });
  await studio.api("POST", "/api/tasks", { title: "走 Claude 中转", workspaceId: ws.id, firstSession: { profileId: channel.id, text: "hello claude relay" } });
  await studio.page.getByTestId("task-card").filter({ hasText: "走 Claude 中转" }).click();
  await expect(studio.page.getByTestId("msg-agent").last()).toContainText("MOCK: hello claude relay", { timeout: 60_000 });

  const state = await studio.api<StateSnapshot>("GET", "/api/state");
  const others = state.profiles.filter((p) => p.id !== channel.id);
  for (const p of others) await studio.api("PUT", `/api/profiles/${p.id}/hidden`, { hidden: true });
  await expect(studio.api("PUT", `/api/profiles/${channel.id}/hidden`, { hidden: true })).rejects.toThrow(/至少要留一个/);
});

test("设置 → 额度: which accounts show at the bottom of the left column (Focus shows none since 2026-10-29)", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const channel = await studio.api<ModelChannel>("POST", "/api/channels", { kind: "codex", label: "中转 GPT", baseUrl: studio.mock!.baseUrl, key: "mock-channel-key", balance: { template: "general" } });
  const footer = page.locator(".usage-toggle");
  await expect(footer).toContainText("中转 GPT $12.50");

  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "额度" }).click();
  const row = dialog.locator(`[data-testid="quota-row"][data-id="${channel.id}"]`);
  await expect(row).toContainText("余额 · 余额 $12.50");
  await expect(row.getByTestId("quota-footer")).toBeChecked();
  await expect(row.getByTestId("quota-focus")).toHaveCount(0);
  await row.getByTestId("quota-footer").click();
  await expect(row.getByTestId("quota-footer")).not.toBeChecked();
  await screenshot(app, "stage-14", "S14-H-quota", page);
  const settings = await studio.api<StudioSettings>("GET", "/api/settings");
  expect(settings.quotaDisplay[channel.id]).toMatchObject({ footer: false });
  await page.keyboard.press("Escape");
  await expect(footer).not.toContainText("中转 GPT");
});

test("设置 → 模型 → 快速选择: the automatic row, dragged into the person's own order (2026-10-18)", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  // Recent picks naming Mock Claude's default model by id and by "default": one model, so one row.
  await page.evaluate(() => localStorage.setItem("amo.recentModels", JSON.stringify([{ profileId: "claude-mock", model: "mock-claude" }, { profileId: "claude-mock", model: null }])));
  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.getByTestId("models-nav-quick").click();
  const section = dialog.getByRole("region", { name: "快速选择" });
  const rows = section.getByTestId("quick-row");
  const names = () => rows.locator(".channel-sub");
  await expect(section.getByTestId("quick-auto")).toBeVisible();
  await expect(names()).toHaveText(["Mock Claude", "Mock 模型", "Claude"]);
  const quick = async () => (await studio!.api<StudioSettings>("GET", "/api/settings")).quickModels;
  expect(await quick()).toEqual([]);

  // A drag keeps the row as the person's own.
  await rows.nth(2).dragTo(rows.nth(0), { targetPosition: { x: 20, y: 2 } });
  await expect(names()).toHaveText(["Claude", "Mock Claude", "Mock 模型"]);
  await expect(section.getByTestId("quick-auto")).toHaveCount(0);
  await expect.poll(quick).toEqual([{ profileId: "claude-subscription", model: null }, { profileId: "claude-mock", model: null }, { profileId: "codex-mock", model: null }]);
  // The keyboard way, a removal, an addition.
  await rows.nth(0).focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(names()).toHaveText(["Mock Claude", "Claude", "Mock 模型"]);
  await rows.nth(2).getByTestId("quick-remove").click();
  await expect(rows).toHaveCount(2);
  await section.getByTestId("quick-profile").selectOption({ label: "Mock Claude" });
  await expect(section.getByTestId("quick-model").locator("option")).toHaveCount(2);
  await section.getByTestId("quick-model").selectOption("mock-claude-b");
  await section.getByTestId("quick-add").click();
  await expect(rows).toHaveCount(3);
  await expect.poll(quick).toEqual([{ profileId: "claude-mock", model: null }, { profileId: "claude-subscription", model: null }, { profileId: "claude-mock", model: "mock-claude-b" }]);
  await screenshot(app, "stage-18", "S18-quick-models", page);
  await page.keyboard.press("Escape");

  // The new-task page shows them in that order; the model the draft has now (Mock 模型) always shows, in the last place.
  await page.getByRole("button", { name: "+ 新任务" }).click();
  const tiles = page.getByRole("group", { name: "模型" }).getByRole("button").filter({ hasNotText: "全部型号" });
  await expect(tiles).toHaveCount(3);
  await expect(tiles.nth(0)).toHaveAttribute("title", /^Mock Claude/);
  await expect(tiles.nth(1)).toHaveAttribute("title", /^Claude/);
  await expect(tiles.nth(2)).toHaveAttribute("title", /^Mock 模型/);
  await tiles.nth(0).click();
  await page.keyboard.press("Alt+3");
  await expect(tiles.nth(2)).toHaveAttribute("title", /mock-claude-b|Mock Claude B/i);
});

test("设置 → 模型 → a channel's 自动压缩点: 272k by default, its own value, the CLI's, or back to the default (S18)", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const own = async () => (await studio!.api<StudioSettings>("GET", "/api/settings")).autoCompactProfiles["codex-mock"];
  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.locator('[data-testid="channel-nav"][data-id="codex-mock"]').click();
  const section = dialog.getByRole("region", { name: "自动压缩点" });
  const input = section.getByTestId("auto-compact-input");
  await expect(input).toHaveValue("272");
  await expect(section.getByTestId("auto-compact-shared-tag")).toBeVisible();
  await input.fill("200");
  await input.press("Enter");
  await expect(section.getByRole("status")).toContainText("200k");
  await expect.poll(own).toBe(200_000);
  await expect(section.getByTestId("auto-compact-shared-tag")).toHaveCount(0);
  await input.fill("10");
  await section.getByTestId("auto-compact-save").click();
  await expect(section.getByRole("alert")).toContainText("50 到 1000");
  await input.fill("200");
  await section.scrollIntoViewIfNeeded();
  await screenshot(app, "stage-18", "S18-models-channel", page);
  await section.getByTestId("auto-compact-cli").click();
  await expect(section.getByTestId("auto-compact-off")).toBeVisible();
  await expect.poll(own).toBe("cli");

  // Another channel keeps the default.
  await dialog.locator('[data-testid="channel-nav"][data-id="claude-mock"]').click();
  await expect(dialog.getByRole("region", { name: "自动压缩点" }).getByTestId("auto-compact-input")).toHaveValue("272");

  await dialog.locator('[data-testid="channel-nav"][data-id="codex-mock"]').click();
  await section.getByTestId("auto-compact-shared").click();
  await expect(section.getByTestId("auto-compact-input")).toHaveValue("272");
  await expect(section.getByTestId("auto-compact-shared-tag")).toBeVisible();
  await expect.poll(own).toBeUndefined();
});

test("a third-party DeepSeek channel run by DSH: its address, its own key and the site's model names reach DSH (2026-10-19)", async () => {
  // The relay's model listing (GET /v1/models), as Sub2API answers it; only this key may read it.
  const relay = createServer((req, res) => {
    const ok = req.url === "/v1/models" && req.headers.authorization === "Bearer sk-relay-ds";
    res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
    res.end(JSON.stringify(ok ? { object: "list", data: [{ id: "deepseek/deepseek-v4.1-flash" }, { id: "deepseek/deepseek-v4-pro" }, { id: "deepseek/deepseek-ocr" }] } : { error: "no" }));
  });
  server = relay;
  await listenInStudioRange(relay);
  const relayUrl = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  studio = await launchStudio({ dsh: true });
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });

  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.getByTestId("channel-add-dsh").click();
  const form = page.getByTestId("channel-dialog");
  await expect(form.getByTestId("channel-kind-dsh")).toHaveAttribute("aria-checked", "true");
  await form.getByTestId("channel-label").fill("中转 DeepSeek");
  await form.getByTestId("channel-url").fill(relayUrl);
  await form.getByTestId("channel-key").fill("sk-relay-ds");
  // 从网址读取: the site's names to click in; the first clicked is the default.
  await form.getByTestId("channel-models-read").click();
  const site = form.getByTestId("channel-site-models");
  await expect(site.getByRole("button")).toHaveText(["deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4-pro", "deepseek/deepseek-ocr"]);
  await site.getByRole("button", { name: "deepseek/deepseek-v4-pro" }).click();
  await site.getByRole("button", { name: "deepseek/deepseek-v4.1-flash" }).click();
  await expect(form.getByTestId("channel-models")).toHaveValue("deepseek/deepseek-v4-pro\ndeepseek/deepseek-v4.1-flash");
  await screenshot(app, "stage-18", "S18-dsh-channel", page);
  // 能看图 (2026-11-11): the relay's own name for V4.1-Flash is not known to take pictures until it is lit; a typed-in
  // deepseek-flash (DSH's own name for it) comes lit.
  const images = form.getByTestId("channel-image-models").getByRole("button");
  await expect(images).toHaveText(["deepseek/deepseek-v4-pro", "deepseek/deepseek-v4.1-flash"]);
  await images.filter({ hasText: "deepseek/deepseek-v4.1-flash" }).click();
  await expect(images.filter({ hasText: "deepseek/deepseek-v4.1-flash" })).toHaveAttribute("aria-pressed", "true");
  await expect(images.filter({ hasText: "deepseek/deepseek-v4.1-flash" })).toHaveText("✓ deepseek/deepseek-v4.1-flash");
  await form.getByTestId("channel-models").fill("deepseek/deepseek-v4-pro\ndeepseek/deepseek-v4.1-flash\ndeepseek-flash");
  await expect(images).toHaveText(["deepseek/deepseek-v4-pro", "✓ deepseek/deepseek-v4.1-flash", "✓ deepseek-flash"]);
  await screenshot(app, "studio", "dsh-channel-image-models", page);
  await form.getByTestId("channel-models").fill("deepseek/deepseek-v4-pro\ndeepseek/deepseek-v4.1-flash");
  await form.getByTestId("channel-save").click();
  await expect(form).toHaveCount(0);
  const card = dialog.getByTestId("channel-page");
  await expect(card.getByTestId("channel-title")).toHaveText("中转 DeepSeek");
  await expect(card).toContainText("DSH 方案");
  const channel = (await studio.api<ModelChannel[]>("GET", "/api/channels")).find((c) => c.kind === "dsh")!;
  expect(channel).toMatchObject({ label: "中转 DeepSeek", baseUrl: relayUrl, model: null, models: ["deepseek/deepseek-v4-pro", "deepseek/deepseek-v4.1-flash"], imageModels: ["deepseek/deepseek-v4.1-flash"], keySaved: true });
  expect(JSON.stringify(channel)).not.toContain("sk-relay-ds");

  // A session on it: DSH starts with the channel's address, key and model.
  await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "走中转 DeepSeek", workspaceId: ws.id, firstSession: { profileId: channel.id, text: "[[endpoint]]" } });
  await page.keyboard.press("Escape");
  await page.getByTestId("task-card").filter({ hasText: "走中转 DeepSeek" }).click();
  await expect(page.getByTestId("msg-agent").last()).toHaveText(`ENDPOINT base=${relayUrl} key=sk-relay-ds model=["deepseek-official","deepseek/deepseek-v4-pro"]`, { timeout: 60_000 });
  await expect(page.getByTestId("thread-head")).toContainText("中转 DeepSeek");

  // The channel's model list changes (10-22): the conversation's models and 型号顺序和默认 follow without a reload.
  const tray = page.getByTestId("options-tray").getByRole("group", { name: "型号" }).locator(".mtile-main");
  await page.getByTestId("switch-model").click();
  await expect(tray).toHaveText(["deepseek/deepseek-v4-pro", "deepseek/deepseek-v4.1-flash"]);
  await page.getByTestId("switch-model").click();
  await studio.api("PATCH", `/api/channels/${channel.id}`, { models: ["deepseek/deepseek-v4.1-flash", "deepseek/deepseek-ocr"] });
  await page.getByTestId("switch-model").click();
  // The session still runs the one that left the list: named so, not shown as another (R6-41, 2026-12-22).
  await expect(tray).toHaveText(["deepseek/deepseek-v4.1-flash", "deepseek/deepseek-ocr", "deepseek/deepseek-v4-pro（列表里没有了）"]);
  await page.getByTestId("switch-model").click();
  await page.getByRole("button", { name: "设置" }).click();
  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.locator(`[data-testid="channel-nav"][data-id="${channel.id}"]`).click();
  const rows = dialog.getByRole("region", { name: "型号顺序和默认" }).getByTestId("model-order-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveAccessibleName("deepseek/deepseek-v4.1-flash，第 1 个，默认");
  await expect(rows.last()).toHaveAccessibleName("deepseek/deepseek-ocr，第 2 个");
});

test("a Codex channel's models with the efforts they really take, over a site catalog that gives only 「不思考」 (R6-10)", async () => {
  // The relay's catalog for Codex (GET /models?client_version=…), as Sub2API answered it on 2026-12-14: gpt-6.3-astra
  // with only "none". Only this key may read it.
  const level = (effort: string) => ({ effort, description: effort });
  // Sub2API gives every model the same model_messages; only the first has it here, the other borrows it (channel-catalog.ts).
  const model_messages = { instructions_template: "You are Codex, a coding agent." };
  const catalog = [
    { slug: "gpt-6-astra", display_name: "gpt-6-astra", default_reasoning_level: "medium", supported_reasoning_levels: ["low", "medium", "high"].map(level), shell_type: "unified_exec", visibility: "list", supported_in_api: true, priority: 1, context_window: 272000, input_modalities: ["text"], model_messages },
    { slug: "gpt-6.3-astra", display_name: "gpt-6.3-astra", default_reasoning_level: "none", supported_reasoning_levels: [level("none")], shell_type: "unified_exec", visibility: "list", supported_in_api: true, priority: 2, context_window: 272000, input_modalities: ["text"] },
  ];
  const asked: string[] = [];
  const relay = createServer((req, res) => {
    asked.push(req.url ?? "");
    const ok = /^\/models\?client_version=\d+\.\d+\.\d+/.test(req.url ?? "") && req.headers.authorization === "Bearer sk-relay-fast";
    res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
    res.end(JSON.stringify(ok ? { models: catalog } : { error: "no" }));
  });
  server = relay;
  await listenInStudioRange(relay);
  const relayUrl = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  studio = await launchStudio();
  const { page, app } = studio;

  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.getByTestId("channel-add-codex").click();
  const form = page.getByTestId("channel-dialog");
  await form.getByTestId("channel-kind-codex").click();
  await form.getByTestId("channel-label").fill("GPT-Fast");
  await form.getByTestId("channel-url").fill(relayUrl);
  await form.getByTestId("channel-key").fill("sk-relay-fast");
  await form.getByTestId("channel-model").fill("gpt-6.3-astra");
  // 从网址读型号: the catalog's models, the one with only 「不思考」 marked; clicking it adds a row with the usual four.
  const efforts = form.getByTestId("channel-efforts");
  await efforts.getByTestId("channel-efforts-read").click();
  const site = efforts.getByTestId("channel-efforts-site").getByRole("button");
  await expect(site).toHaveText(["gpt-6-astra", "! gpt-6.3-astra"]);
  await site.filter({ hasText: "gpt-6.3-astra" }).click();
  const row = efforts.getByTestId("channel-effort-row");
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("channel-effort-model")).toHaveValue("gpt-6.3-astra");
  await expect(row).toContainText("目录里：只有「不思考」");
  const lit = async () => (await row.locator('.channel-effort-levels .chip[aria-pressed="true"]').allTextContents()).join(" ");
  await expect.poll(lit).toBe("低 中 高 超高");
  await row.getByTestId("channel-effort-low").click();
  await row.getByTestId("channel-effort-max").click();
  await row.getByTestId("channel-effort-default").selectOption("high");
  // R6-11: the row's Fast tick.
  await row.getByTestId("channel-effort-fast").click();
  await expect(row.getByTestId("channel-effort-fast")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(lit).toBe("中 高 超高 最高");
  await efforts.scrollIntoViewIfNeeded();
  await screenshot(app, "settings", "channel-efforts", page);
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await screenshot(app, "settings", "channel-efforts-dark", page);
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  const catalogAsks = () => asked.filter((u) => u.startsWith("/models?client_version=")).length;
  const askedBeforeSave = catalogAsks();
  await form.getByTestId("channel-save").click();
  await expect(form).toHaveCount(0);

  const channel = (await studio.api<ModelChannel[]>("GET", "/api/channels")).find((c) => c.label === "GPT-Fast")!;
  expect(channel.modelEfforts).toEqual([{ model: "gpt-6.3-astra", efforts: ["medium", "high", "xhigh", "max"], defaultEffort: "high", fast: true }]);
  // Its Codex starts with its own catalog (asked of the site when it starts, which 设置 may already have made it do):
  // the site's models, gpt-6.3-astra with the efforts given.
  const choices = await studio.api<{ models: Array<{ id: string; efforts: string[]; defaultEffort?: string; fast?: { tier: string } }> }>("GET", `/api/profiles/${channel.id}/choices`);
  expect(catalogAsks()).toBeGreaterThan(askedBeforeSave);
  expect(choices.models.find((m) => m.id === "gpt-6.3-astra")).toMatchObject({ efforts: ["medium", "high", "xhigh", "max"], defaultEffort: "high", fast: { tier: "priority" } });
  expect(choices.models.find((m) => m.id === "gpt-6-astra")).toMatchObject({ efforts: ["low", "medium", "high"] });
  expect(choices.models.find((m) => m.id === "gpt-6-astra")!.fast).toBeUndefined();

  // Editing again shows the row as saved; taking it away leaves the channel as before.
  await dialog.getByTestId("channel-edit").click();
  await expect(form.getByTestId("channel-effort-row").getByTestId("channel-effort-model")).toHaveValue("gpt-6.3-astra");
  await form.getByTestId("channel-effort-row").getByRole("button", { name: "去掉 gpt-6.3-astra" }).click();
  await form.getByTestId("channel-save").click();
  await expect(form).toHaveCount(0);
  expect((await studio.api<ModelChannel[]>("GET", "/api/channels")).find((c) => c.id === channel.id)!.modelEfforts).toEqual([]);
});

test("without a Claude Code client the Claude channels are unavailable, and 设置 says why (2026-10-24)", async () => {
  // The portable build ships no Claude Code; a path that does not exist stands for a machine without one.
  studio = await launchStudio({ env: { AMO_STUDIO_CLAUDE: "C:/amo-e2e/no-claude-code/claude.exe" } });
  const { page, app } = studio;
  await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const state = await studio.api<StateSnapshot>("GET", "/api/state");
  expect(state.profiles.find((p) => p.id === "claude-mock")!.unavailable).toMatch(/没有找到 Claude Code/);
  expect(state.profiles.find((p) => p.id === "codex-mock")!.unavailable).toBeUndefined();

  // 设置 → 模型: the channel is marked, its page says what is missing and how to install it.
  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  const nav = dialog.locator('[data-testid="channel-nav"][data-id="claude-mock"]');
  await expect(nav).toContainText("不可用");
  await nav.click();
  const card = dialog.getByTestId("channel-page");
  const section = card.getByTestId("claude-code-section");
  await expect(section).toHaveAttribute("data-found", "0");
  await expect(section.getByTestId("claude-code-state")).toHaveText("没有找到");
  await expect(section).toContainText("irm https://claude.ai/install.ps1 | iex");
  await section.getByTestId("claude-code-check").click();
  await expect(section).toContainText("还是没有找到");
  await screenshot(app, "stage-18", "S18-claude-code-missing", page);
  await page.keyboard.press("Escape");

  // Not offered for a new task.
  await page.getByRole("button", { name: "+ 新任务" }).click();
  const tiles = page.getByRole("group", { name: "模型" }).getByTestId("model-tile");
  await expect(tiles.filter({ hasText: "Mock 模型" })).not.toHaveCount(0);
  await expect(tiles.filter({ hasText: "Mock Claude" })).toHaveCount(0);
});

test("a Claude channel's page names the Claude Code its sessions run on", async () => {
  studio = await launchStudio();
  const { page } = studio;
  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.locator('[data-testid="channel-nav"][data-id="claude-mock"]').click();
  const section = dialog.getByTestId("channel-page").getByTestId("claude-code-section");
  await expect(section).toHaveAttribute("data-found", "1");
  // A source checkout: the SDK's own copy.
  await expect(section.getByTestId("claude-code-state")).toContainText(/SDK 附带的（源码运行） · 版本 \d+\.\d+\.\d+/);
  await expect(dialog.getByTestId("channel-unavailable")).toHaveCount(0);
});

// 问题 #14 (2026-11-03): hiding the model a form has picked moves it to the default at once (it used to keep the one it
// opened with), and Claude 订阅's page says where its requests go as the person's Claude Code setup has it.
test("hiding the picked model moves 新建任务 to the default; Claude 订阅 shows its request address", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  await page.getByRole("button", { name: "+ 新任务" }).click();
  const tiles = page.getByRole("group", { name: "模型" }).getByTestId("model-tile");
  await expect(tiles.filter({ hasText: "Mock 模型" })).toHaveAttribute("aria-pressed", "true");

  // The Host reads the person's real ~/.claude here, so the page gets a stand-in answer.
  await page.route("**/api/profiles/claude-subscription/endpoint", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        url: "https://relay.example.com/claude",
        from: String.raw`C:\Users\me\.claude\settings.json 的 env.ANTHROPIC_BASE_URL`,
        model: "kimi-k3",
        modelFrom: String.raw`C:\Users\me\.claude\settings.json 的 env.ANTHROPIC_MODEL`,
        note: "项目自己的 .claude/settings.json 或 settings.local.json 另设了的，那个项目里以项目的为准",
        readAt: new Date().toISOString(),
      }),
    }),
  );
  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.locator('[data-testid="channel-nav"][data-id="claude-subscription"]').click();
  const endpoint = dialog.getByTestId("channel-page").getByTestId("channel-endpoint");
  await expect(endpoint.getByTestId("channel-endpoint-url").first()).toHaveText("https://relay.example.com/claude");
  await expect(endpoint).toContainText("kimi-k3");
  await screenshot(app, "studio", "issue-14-claude-endpoint", page);
  // The models Studio routes itself have no such row (their address is in the line under the name).
  await dialog.locator('[data-testid="channel-nav"][data-id="claude-mock"]').click();
  await expect(dialog.getByTestId("channel-page")).toHaveAttribute("data-id", "claude-mock");
  await expect(dialog.getByTestId("channel-endpoint")).toHaveCount(0);

  await dialog.locator('[data-testid="channel-nav"][data-id="codex-mock"]').click();
  await dialog.getByTestId("channel-page").getByTestId("channel-hidden").check();
  await expect(dialog.locator('[data-testid="channel-nav"][data-id="codex-mock"]')).toContainText("已隐藏");
  await page.keyboard.press("Escape");
  await expect(tiles.filter({ hasText: "Mock 模型" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "模型" }).locator('[data-testid="model-tile"][aria-pressed="true"]')).toHaveCount(1);
});

// R5-11 (2026-12-09): a friend's 「添加」 answered with the whole PowerShell command line and 「CredWrite failed: 8」. Now a
// key over the Credential Manager's 2560 bytes is refused before saving, saying how long it is; a failure of the store
// itself is one sentence, PowerShell's words folded under 详情, the key in neither.
test("a key too long for the Credential Manager is refused in words; a store failure keeps PowerShell's text under 详情", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "模型" }).click();
  await dialog.getByTestId("channel-add-claude").click();
  const form = page.getByTestId("channel-dialog");
  await form.getByTestId("channel-label").fill("长 Key 的中转");
  await form.getByTestId("channel-url").fill("https://relay.example.com/claude");
  await form.getByTestId("channel-key").fill(`sk-${"x".repeat(2997)}`);
  await form.getByTestId("channel-save").click();
  const error = form.getByTestId("channel-error");
  await expect(error).toHaveText("Key 太长了，存不进 Windows 凭据管理器：一条最多 2560 字节，你粘进来的有 3000 字节。常见原因是粘进了整段配置或多行，这里只要 Key 本身。");
  await expect(error.locator("details")).toHaveCount(0);
  expect(await studio.api<ModelChannel[]>("GET", "/api/channels")).toEqual([]);

  // The store's own failure, as the friend's Windows gave it (the Host here has no such failure to give).
  const detail = 'Command failed: powershell -NoLogo -NoProfile -NonInteractive -Command -\n使用"2"个参数调用"Write"时发生异常:"CredWrite failed: 8"';
  await page.route("**/api/channels", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "Windows 凭据管理器没存进去（错误码 8）。可以再试一次；还不行，把「详情」里的原文发给我们。", detail } }) })
      : route.fallback(),
  );
  await form.getByTestId("channel-key").fill("sk-short");
  await form.getByTestId("channel-save").click();
  await expect(error).toContainText("Windows 凭据管理器没存进去（错误码 8）");
  await expect(error.locator("details pre")).not.toBeVisible();
  await error.locator("details summary").click();
  await expect(error.locator("details pre")).toHaveText(detail);
  await screenshot(app, "studio", "channel-save-error", page);
});
