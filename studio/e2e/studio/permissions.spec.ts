import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import type { Session, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// 审批规则 (R5-3, plans/permissions.md): 「这类以后都允许…」 on a card saves a rule and approves; the next command of the
// kind goes through with a row that names the rule; 设置 → 审批规则 lists it by project and tries a command.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

const theme = (page: Page, which: "light" | "dark") => page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), which);

test("审批规则: saved from a card, used on the next command, listed in 设置", async () => {
  studio = await launchStudio({ dsh: true });
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const { session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "规则任务", workspaceId: ws.id, firstSession: { profileId: "dsh-mock", text: "[[ask: git status --short]]" } });
  await page.getByTestId("task-card").filter({ hasText: "规则任务" }).click();

  const card = page.locator('[data-testid="approval"][data-state="pending"]');
  await expect(card).toContainText("git status --short", { timeout: 30_000 });
  await card.getByTestId("rule-open").click();
  const offer = card.getByTestId("rule-offer");
  await expect(offer.getByTestId("rule-text")).toHaveValue("git status");
  await expect(offer.getByRole("combobox", { name: "项目" })).toHaveValue(/^dir:/);
  await screenshot(app, "studio", "permissions-card", page);
  await theme(page, "dark");
  await screenshot(app, "studio", "permissions-card-dark", page);
  await theme(page, "light");
  await offer.getByTestId("rule-save").click();
  await expect(page.getByTestId("msg-agent").last()).toContainText("DONE git status --short", { timeout: 30_000 });

  // The next one of the kind: no card, a row that says which rule let it through.
  await studio.api("POST", `/api/sessions/${session.id}/messages`, { text: "[[ask: git status -b]]" });
  await expect(page.getByTestId("msg-agent").last()).toContainText("DONE git status -b", { timeout: 30_000 });
  await expect(page.locator('[data-testid="approval"][data-state="pending"]')).toHaveCount(0);
  const row = page.locator('[data-testid="approval"][data-ruled]');
  await expect(row).toContainText("按你的规则放行");
  await row.getByRole("button", { name: /按你的规则放行/ }).click();
  await expect(row.getByTestId("rule-note")).toContainText("git status …");
  await screenshot(app, "studio", "permissions-row", page);

  // A command in 总是问我 cannot be saved: the card says why.
  await studio.api("POST", `/api/sessions/${session.id}/messages`, { text: "[[ask: Remove-Item notes.md]]" });
  await expect(card).toContainText("Remove-Item notes.md", { timeout: 30_000 });
  await card.getByTestId("rule-open").click();
  await expect(card.getByTestId("rule-offer")).toContainText("「总是问我」：删文件，存不成规则");
  await card.getByRole("button", { name: "拒绝" }).click();

  // 设置 → 审批规则: the project's rule, how often it was used, and 试一条命令.
  await page.getByRole("button", { name: "设置" }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "审批规则" }).click();
  await expect(dialog.getByTestId("rule-list")).toContainText("这里还没有规则");
  await dialog.getByRole("button", { name: /^alpha/ }).click();
  await expect(dialog.getByTestId("rule-line")).toContainText("git status …");
  await expect(dialog.getByTestId("rule-line")).toContainText("放行过 1 次");
  await dialog.getByTestId("rule-try-text").fill("git status && git log");
  await dialog.getByTestId("rule-try").click();
  await expect(dialog.getByTestId("rule-try-result")).toContainText("会问你：没有规则允许：git log");
  await dialog.getByTestId("rule-try-result").scrollIntoViewIfNeeded();
  await screenshot(app, "studio", "permissions-try", page);
  await dialog.getByRole("heading", { name: "审批规则" }).or(dialog.locator(".settings-heading", { hasText: "审批规则" })).first().scrollIntoViewIfNeeded();
  await screenshot(app, "studio", "permissions-settings", page);
  await theme(page, "dark");
  await screenshot(app, "studio", "permissions-settings-dark", page);
});

test("审批规则: Gemini's workflow script saved from its card; the next run goes through (R5-3)", async () => {
  studio = await launchStudio({ agy: true });
  const { page, app } = studio;
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["agy"] });
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("novel") });
  const flow = `${ws.path.replace(/\\/g, "/")}/scripts/run_batch_workflow.py`;
  mkdirSync(`${ws.path}/scripts`, { recursive: true });
  writeFileSync(flow, "log('x')\n");
  const { session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "工作流任务", workspaceId: ws.id, firstSession: { profileId: "agy-gemini", text: `[[run-workflow: ${flow}]]` } });
  await page.getByTestId("task-card").filter({ hasText: "工作流任务" }).click();

  const card = page.locator('[data-testid="approval"][data-state="pending"]');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText(`脚本：${flow}`);
  await card.getByTestId("rule-open").click();
  const offer = card.getByTestId("rule-offer");
  await expect(offer.getByTestId("rule-text")).toHaveValue(flow);
  await expect(offer).toContainText("这是 Gemini 的工作流脚本，AI 能改它");
  await screenshot(app, "studio", "permissions-workflow", page);
  await theme(page, "dark");
  await screenshot(app, "studio", "permissions-workflow-dark", page);
  await theme(page, "light");
  await offer.getByTestId("rule-save").click();
  await expect(page.getByTestId("msg-agent").last()).toContainText("MOCK-AGY: workflow started", { timeout: 30_000 });

  await studio.api("POST", `/api/sessions/${session.id}/messages`, { text: `[[run-workflow: ${flow}]]` });
  await expect(page.locator('[data-testid="approval"][data-ruled]')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('[data-testid="approval"][data-state="pending"]')).toHaveCount(0);
});
