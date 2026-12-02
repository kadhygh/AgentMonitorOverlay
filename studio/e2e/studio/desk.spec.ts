/// <reference lib="dom" />
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { DeskInfo, Session, StateSnapshot, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// 工作台 (设置 → 测试功能 → 工作台, 2026-12-02, plans/desk.md): one for the whole of AMO. Its 主控 is made in the new-task
// page's 「工作台」 tab, works in the 工作台 folder (git, AGENTS.md, page.html), is pinned and marked in the task list, and
// is listed the desk_* tools (making tasks and sessions in other projects without asking). The page runs in a sandboxed
// frame with window.amo: read / write / list / say / open, and hears when files and AMO change.

let studio: Studio | undefined;

async function darkShot(page: Page, shoot: () => Promise<unknown>): Promise<void> {
  const before = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await shoot();
  await page.evaluate((t) => (t === null ? document.documentElement.removeAttribute("data-theme") : document.documentElement.setAttribute("data-theme", t)), before);
}

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("工作台: off by default; its 主控 made in the new-task tab; the page's window.amo; the 主控 hands work to another project", async () => {
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const folder = join(root, "AMO 工作台");
  studio = await launchStudio({ root, env: { AMO_STUDIO_DESK_DIR: folder } });
  const { page, app } = studio;
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const state = () => studio!.api<StateSnapshot>("GET", "/api/state");

  // Off: no entry, no tab on the new-task page, and the Host refuses.
  await expect(page.getByTestId("scope-all")).toBeVisible();
  await expect(page.getByTestId("nav-desk")).toHaveCount(0);
  const refused = await studio.api<{ error?: { message: string } }>("POST", "/api/desk/setup").catch((err: Error) => ({ error: { message: err.message } }));
  expect(JSON.stringify(refused)).toContain("工作台没有打开");

  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  const entry = page.getByTestId("nav-desk");
  await expect(entry).toHaveText("工作台");
  await entry.click();
  await expect(page.getByTestId("desk-empty")).toContainText(folder);
  await page.getByTestId("desk-new").click();

  // The new-task page in its 「工作台」 tab: the folder instead of topic and project.
  await expect(page.getByTestId("draft-side-desk")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("draft-desk-where")).toContainText(folder);
  await expect(page.getByRole("group", { name: "项目" })).toHaveCount(0);
  await page.getByRole("group", { name: "模型" }).getByTestId("model-tile").filter({ hasText: "Mock 模型" }).click();
  await page.getByLabel("第一句话").fill("你好，先看看工作台");
  await screenshot(app, "studio", "desk-new-tab", page);
  await page.getByTestId("draft-start").click();

  // The 工作台 page: the 主控's page in its frame, its conversation beside it.
  await expect(page.getByTestId("desk-page")).toBeVisible({ timeout: 30_000 });
  const info = await studio.api<DeskInfo>("GET", "/api/desk");
  expect(info).toMatchObject({ folder, ready: true });
  const deskTask = (await state()).tasks.find((t) => t.id === info.taskId)!;
  expect(deskTask).toMatchObject({ title: "工作台主控", workspaceId: info.workspaceId });
  const lead = (await state()).sessions.find((s) => s.taskId === deskTask.id)!;
  await expect(page.getByTestId("desk-lead").getByTestId("msg-user").first()).toContainText("你好，先看看工作台");
  const frame = page.frameLocator('[data-testid="desk-frame"]');
  // The first page is blank but for one faint line: the 主控 writes the rest (the user 12-02: 可以是个空白的页面).
  await expect(frame.locator("#hint")).toHaveText("工作台还是空的。对主控说你想在这里放什么。");
  await screenshot(app, "studio", "desk-page", page);
  // The page's colours follow Studio's 深浅色.
  await darkShot(page, async () => {
    await page.waitForTimeout(200);
    await screenshot(app, "studio", "desk-page-dark", page);
  });

  // A page of the 主控's own: window.amo reads, writes and lists; it hears files change; the page reloads when page.html does.
  const own = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<h1 id="t">我的工作台</h1><p id="read"></p><p id="files"></p><p id="list"></p><p id="amo">0</p><p id="net"></p>
<button id="open">打开</button>
<script>
  (async () => {
    await amo.write("AMO维护/README.md", "# AMO维护的规则");
    document.getElementById("read").textContent = await amo.read("AMO维护/README.md");
    document.getElementById("list").textContent = (await amo.list("")).filter((e) => e.dir).map((e) => e.name).join(",");
    try { await amo.read("../outside.txt"); } catch (e) { document.getElementById("read").dataset.refused = e.message; }
    fetch("https://example.com/").then(() => { document.getElementById("net").textContent = "外网通了"; }, () => { document.getElementById("net").textContent = "外网不通"; });
  })();
  amo.on("files", (paths) => { document.getElementById("files").textContent = paths.join(","); });
  amo.on("amo", () => { const el = document.getElementById("amo"); el.textContent = String(Number(el.textContent) + 1); });
  document.getElementById("open").onclick = () => amo.open(${JSON.stringify(deskTask.id)});
</script></body></html>`;
  await studio.api("PUT", "/api/desk/file", { path: "page.html", text: own });
  await expect(frame.locator("#t")).toHaveText("我的工作台");
  await expect(frame.locator("#read")).toHaveText("# AMO维护的规则");
  await expect(frame.locator("#read")).toHaveAttribute("data-refused", /不在工作台文件夹里/);
  await expect(frame.locator("#list")).toContainText("AMO维护");
  await expect(frame.locator("#list")).toContainText("_amo");
  await expect(frame.locator("#net")).toHaveText("外网不通");
  await studio.api("PUT", "/api/desk/file", { path: "AMO维护/记录.json", text: "{}" });
  await expect(frame.locator("#files")).toContainText("AMO维护/记录.json");

  // The 主控 hands work to another project (desk_task_create: no approval), the page hears AMO change.
  await page.getByTestId("desk-lead").getByLabel("输入消息").fill(`[[mcp: desk_task_create ${JSON.stringify({ project: "alpha", title: "加金币掉落", text: "先读掉落表", report: false })}]]`);
  await page.getByTestId("desk-lead").getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(async () => (await state()).tasks.find((t) => t.title === "加金币掉落")?.workspaceId, { timeout: 30_000 }).toBe(alpha.id);
  // The task comes first, then its session; startPeer records startedBy once the session has started.
  const startedBy = async () => {
    const now = await state();
    const task = now.tasks.find((t) => t.title === "加金币掉落")!;
    return now.sessions.find((s) => s.taskId === task.id)?.startedBy;
  };
  await expect.poll(startedBy, { timeout: 15_000 }).toBe(lead.id);
  await expect.poll(async () => Number(await frame.locator("#amo").textContent()), { timeout: 15_000 }).toBeGreaterThan(0);
  // A session of another project is not listed the desk tools: its call is refused.
  await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "普通任务", workspaceId: alpha.id, firstSession: { profileId: "codex-mock", text: `[[mcp: desk_task_create ${JSON.stringify({ project: "alpha", title: "不该建出来" })}]]` } });
  await page.waitForTimeout(3000);
  expect((await state()).tasks.some((t) => t.title === "不该建出来")).toBe(false);

  // 「对主控说」 from the page goes into the 主控's session, marked as from the page.
  await studio.api("PUT", "/api/desk/file", { path: "page.html", text: `<!doctype html><html><head></head><body><button id="say">说</button><script>document.getElementById("say").onclick = () => amo.say("加一块待办区域");</script></body></html>` });
  await frame.locator("#say").click();
  await expect(page.getByTestId("desk-lead").getByTestId("msg-user").filter({ hasText: "【来自工作台页面】加一块待办区域" })).toHaveCount(1, { timeout: 15_000 });

  // The task list: the 主控 pinned and marked 工作台; a click opens the 工作台 page.
  await studio.api("PUT", "/api/desk/file", { path: "page.html", text: own });
  await expect(frame.locator("#t")).toHaveText("我的工作台");
  await page.locator(".view-tabs").getByRole("button", { name: "列表", exact: true }).click();
  const row = page.locator(`[data-testid="list-row"][data-task-id="${deskTask.id}"]`);
  await expect(row.locator('.amo-mark[data-mark="desk"]')).toHaveText("工作台");
  await expect(row.getByTestId("list-pin")).toHaveAttribute("aria-pressed", "true");
  await screenshot(app, "studio", "desk-list", page);
  await row.locator(".tl-main, .tl-gmain").first().click();
  await expect(page.getByTestId("desk-page")).toBeVisible();

  // The tab says there is one already.
  await page.getByRole("button", { name: "+ 新任务" }).click();
  await page.getByTestId("draft-side-desk").click();
  await expect(page.getByTestId("draft-desk-exists")).toContainText("工作台主控");
  await expect(page.getByTestId("draft-start")).toBeDisabled();

  // Off again: the entry and the tab go, the folder and the task stay.
  await studio.api("PUT", "/api/settings", { experimentalFeatures: [] });
  await expect(page.getByTestId("nav-desk")).toHaveCount(0);
  await expect(page.getByTestId("draft-side-desk")).toHaveCount(0);
  expect((await state()).tasks.find((t) => t.id === deskTask.id)?.archivedAt).toBeFalsy();
});
