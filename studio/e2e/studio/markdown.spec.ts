import { expect, test } from "@playwright/test";
import type { Session, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("renders tables, nested lists, code with copy, and opens links outside the app", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", {
    title: "渲染检查",
    workspaceId: ws.id,
    firstSession: { profileId: "codex-mock", text: "[[markdown]]" },
  });
  await page.getByTestId("task-card").first().click();

  const reply = page.getByTestId("msg-agent").last();
  await expect(reply.locator("table.md-table")).toBeVisible({ timeout: 30_000 });
  await expect(reply.locator("table.md-table th")).toHaveText(["表", "概率和"]);
  await expect(reply.locator("table.md-table tbody tr")).toHaveCount(2);
  await expect(reply.locator("ol.md-list > li")).toHaveCount(2);
  await expect(reply.locator("ol.md-list > li").first().locator("ul.md-list > li")).toHaveCount(2);
  // 2026-10-30: a blank line and an indented paragraph inside item 1 keep one list (it came out as 1, 1 before).
  await expect(reply.locator("ol.md-list > li").first().locator(".md-li-after")).toHaveText("改完先自己核一遍。");
  await expect(reply.locator("ol.md-list > li").nth(1)).toContainText("再跑一次");
  await expect(reply.locator(".md-code-head")).toContainText("csharp");
  await expect(reply.locator(".md-pre")).toHaveText("DropTable.Normalize(table);");

  // Every rendered block carries its range in the reply's markdown source.
  const ranges = await reply.locator("[data-src-start]").evaluateAll((els) => els.map((e) => [Number(e.getAttribute("data-src-start")), Number(e.getAttribute("data-src-end"))]));
  expect(ranges.length).toBeGreaterThanOrEqual(5);
  for (let i = 1; i < ranges.length; i++) expect(ranges[i]![0]).toBeGreaterThan(ranges[i - 1]![1]!);

  await reply.getByRole("button", { name: "复制" }).click();
  await expect(reply.getByRole("button", { name: "已复制" })).toBeVisible();
  expect(await app.evaluate(() => (globalThis as { __amoCopied?: string[] }).__amoCopied)).toEqual(["DropTable.Normalize(table);"]);

  // Test mode records the URL instead of opening the system browser.
  await reply.getByRole("link", { name: "掉落表规范" }).click();
  await expect.poll(() => app.evaluate(() => (globalThis as { __amoOpenedUrls?: string[] }).__amoOpenedUrls ?? [])).toEqual(["https://example.com/drop-tables"]);
  await screenshot(app, "stage-2", "S2-01-markdown", page);
});

test("a code block of four backticks keeps its own fences, headings and lists (R6-26)", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const inner = ["# 派活", "## 范围", "- 只改列表页", "- 不动导出", "", "跑完这两条再交接：", "```bash", "npm run typecheck", "npm run e2e:related -- --run", "```", "1. 回报提交号"].join("\n");
  // The mock model says the message back.
  await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", {
    title: "四个反引号",
    workspaceId: ws.id,
    firstSession: { profileId: "codex-mock", text: `可以这样派给队员：\n\n\`\`\`\`text\n${inner}\n\`\`\`\`\n\n块外面的字还是正文。` },
  });
  await page.getByTestId("task-card").first().click();

  const reply = page.getByTestId("msg-agent").last();
  await expect(reply.locator(".md-pre")).toHaveText(inner, { timeout: 30_000, useInnerText: true });
  await expect(reply.locator(".md-codeblock")).toHaveCount(1);
  await expect(reply.locator(".md-code-head")).toContainText("text");
  await expect(reply.locator(".md-h, .md-list")).toHaveCount(0);
  await expect(reply.locator("p.md-p").last()).toContainText("块外面的字还是正文。");
  await screenshot(app, "studio", "markdown-four-backticks", page);
});

test("Ctrl+F finds text in the conversation", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", {
    title: "查找检查",
    workspaceId: ws.id,
    firstSession: { profileId: "codex-mock", text: "[[markdown]]" },
  });
  await page.getByTestId("task-card").first().click();
  await expect(page.getByTestId("msg-agent").last().locator("table.md-table")).toBeVisible({ timeout: 30_000 });

  await page.keyboard.press("Control+f");
  const bar = page.getByTestId("find-bar");
  await expect(bar).toBeVisible();
  await expect(page.getByTestId("find-input")).toBeFocused();
  await page.getByTestId("find-input").fill("droptable");
  await expect(page.getByTestId("find-count")).toHaveText(/^第 1 \/ 共 \d+ 个$/);
  const total = Number((await page.getByTestId("find-count").textContent())!.match(/共 (\d+)/)![1]);
  expect(total).toBeGreaterThanOrEqual(1);
  await page.getByTestId("find-case").click();
  await expect(page.getByTestId("find-count")).toHaveText("无结果");
  await page.getByTestId("find-input").fill("DropTable");
  await expect(page.getByTestId("find-count")).toHaveText(`第 1 / 共 ${total} 个`);
  await screenshot(app, "stage-18", "S18-session-find", page);
  await page.getByTestId("find-input").press("Escape");
  await expect(bar).toHaveCount(0);
});
