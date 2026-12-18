/// <reference lib="dom" />
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { DeskInfo, Session, StateSnapshot, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// 工作台 (设置 → 测试功能 → 工作台, 2026-12-02, plans/desk.md): one for the whole of AMO. Its 主控 is made in the new-task
// page's 「工作台」 tab, works in the 工作台 folder (git, AGENTS.md, page.html), is pinned and marked in the task list, and
// is listed the desk_* tools (making tasks and sessions in other projects without asking). The page runs in a sandboxed
// frame with window.amo: read / write / list / say / open, and hears when files and AMO change. The 主控's conversation
// is the 主控弹窗 (12-02): 「主控」 beside 「+ 新任务」 or Ctrl J on any page; not pinned, Esc or a press outside puts it
// away; pinned, it stays across pages; the task page shows the same session.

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
  // The floating 主控弹窗: with Studio's shell, Ctrl J opens the 主控对话 window instead (R3-6 第 2 批, desk-windows.spec.ts);
  // the pop is kept for when there is no shell, and AMO_STUDIO_DESK_LEAD_POP=1 makes this shell act as if there were none.
  studio = await launchStudio({ root, env: { AMO_STUDIO_DESK_DIR: folder, AMO_STUDIO_DESK_LEAD_POP: "1" } });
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
  // R6-32: an icon in the left column's bottom row.
  await expect(entry).toHaveAttribute("aria-label", "工作台");
  await entry.click();
  await expect(page.getByTestId("desk-empty")).toContainText(folder);
  await page.getByTestId("desk-new").click();

  // The new-task page in its 「工作台」 tab: the folder instead of topic and project.
  await expect(page.getByTestId("draft-side-desk")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("draft-desk-where")).toContainText(folder);
  // R3-1: where it will be made, and 换位置… before it is (only remembered: nothing there to move yet).
  await page.getByTestId("draft-desk-where").getByTestId("desk-folder-change").click();
  const move = page.getByTestId("desk-move-dialog");
  await expect(move).toContainText("工作台还没建：只改位置");
  await expect(move.getByTestId("desk-move-go")).toHaveText("改位置");
  await expect(move.getByTestId("desk-move-go")).toBeDisabled();
  await move.getByRole("button", { name: "取消" }).click();
  await expect(move).toHaveCount(0);
  await expect(page.getByRole("group", { name: "项目" })).toHaveCount(0);
  await page.getByRole("group", { name: "模型" }).getByTestId("model-tile").filter({ hasText: "Mock 模型" }).click();
  await page.getByLabel("第一句话").fill("你好，先看看工作台");
  await screenshot(app, "studio", "desk-new-tab", page);
  await page.getByTestId("draft-start").click();

  // The 工作台 page: the 主控's page in its frame, the whole page; the 主控弹窗 opens over it once the 主控 is made.
  await expect(page.getByTestId("desk-page")).toBeVisible({ timeout: 30_000 });
  const pop = page.getByTestId("desk-lead");
  const toggle = page.getByTestId("desk-lead-toggle");
  const openPop = async () => {
    if (!(await pop.isVisible())) await toggle.click();
    await expect(pop).toBeVisible();
  };
  const info = await studio.api<DeskInfo>("GET", "/api/desk");
  expect(info).toMatchObject({ folder, ready: true });
  const deskTask = (await state()).tasks.find((t) => t.id === info.taskId)!;
  expect(deskTask).toMatchObject({ title: "工作台主控", workspaceId: info.workspaceId });
  const lead = (await state()).sessions.find((s) => s.taskId === deskTask.id)!;
  await expect(pop).toBeVisible();
  await expect(pop.getByTestId("msg-user").first()).toContainText("你好，先看看工作台");
  await expect(pop.getByTestId("desk-lead-session")).toBeVisible();
  const frame = page.frameLocator('[data-testid="desk-frame"]');
  // The first page is blank but for one faint line: the 主控 writes the rest (the user 12-02: 可以是个空白的页面).
  await expect(frame.locator("#hint")).toHaveText("工作台还是空的。对主控说你想在这里放什么。");
  await screenshot(app, "studio", "desk-page", page);
  // The page's colours follow Studio's 深浅色.
  await darkShot(page, async () => {
    await page.waitForTimeout(200);
    await screenshot(app, "studio", "desk-page-dark", page);
  });
  // Not pinned: Esc (from its composer too) puts it away, Ctrl J brings it back and puts it away, a press outside too.
  await pop.getByLabel("输入消息").focus();
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  await page.keyboard.press("Control+j");
  await expect(pop).toBeVisible();
  await page.keyboard.press("Control+j");
  await expect(pop).toHaveCount(0);
  await toggle.click();
  await expect(pop).toBeVisible();
  await page.getByTestId("desk-page").locator(".desk-folder").click();
  await expect(pop).toHaveCount(0);
  // Moved by its head and sized by an edge; where it was is kept for the next time.
  await toggle.click();
  const before = (await pop.boundingBox())!;
  const hb = (await pop.locator(".desk-lead-head").boundingBox())!;
  await page.mouse.move(hb.x + 30, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x - 170, hb.y + hb.height / 2 + 20, { steps: 4 });
  await page.mouse.up();
  const edge = (await pop.locator(".desk-lead-edge.s").boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2 - 60, { steps: 4 });
  await page.mouse.up();
  const moved = (await pop.boundingBox())!;
  expect(Math.round(moved.x)).toBe(Math.round(before.x - 200));
  expect(Math.round(moved.height)).toBe(Math.round(before.height - 60));
  await page.keyboard.press("Control+j");
  await expect(pop).toHaveCount(0);
  await page.keyboard.press("Control+j");
  await expect(pop).toBeVisible();
  expect(Math.round((await pop.boundingBox())!.x)).toBe(Math.round(moved.x));

  // A page of the 主控's own: window.amo reads, writes and lists; it hears files change; the page reloads when page.html does.
  const own = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<h1 id="t">我的工作台</h1><p id="read"></p><p id="files"></p><p id="list"></p><p id="amo">0</p><p id="net"></p><p id="first"></p><p id="data"></p>
<button id="open">打开</button>
<script>
  // amo.data (R3-21 B): there for the first script, then kept as AMO is; already new when "amo" is heard.
  const titles = () => amo.data["tasks.json"].tasks.map((t) => t.title).join(",");
  document.getElementById("first").textContent = titles();
  amo.on("data", (changed) => { if (changed["tasks.json"]) document.getElementById("data").textContent = titles(); });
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
  await expect(frame.locator("#first")).toHaveText("工作台主控");
  await studio.api("PUT", "/api/desk/file", { path: "AMO维护/记录.json", text: "{}" });
  await expect(frame.locator("#files")).toContainText("AMO维护/记录.json");

  // The 主控 hands work to another project (desk_task_create: no approval), the page hears AMO change.
  await openPop();
  await pop.getByLabel("输入消息").fill(`[[mcp: desk_task_create ${JSON.stringify({ project: "alpha", title: "加金币掉落", text: "先读掉落表", report: false })}]]`);
  await pop.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(async () => (await state()).tasks.find((t) => t.title === "加金币掉落")?.workspaceId, { timeout: 30_000 }).toBe(alpha.id);
  // The task comes first, then its session; startPeer records startedBy once the session has started.
  const startedBy = async () => {
    const now = await state();
    const task = now.tasks.find((t) => t.title === "加金币掉落")!;
    return now.sessions.find((s) => s.taskId === task.id)?.startedBy;
  };
  await expect.poll(startedBy, { timeout: 15_000 }).toBe(lead.id);
  await expect.poll(async () => Number(await frame.locator("#amo").textContent()), { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(frame.locator("#data")).toContainText("加金币掉落");
  // A session of another project is not listed the desk tools: its call is refused.
  await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "普通任务", workspaceId: alpha.id, firstSession: { profileId: "codex-mock", text: `[[mcp: desk_task_create ${JSON.stringify({ project: "alpha", title: "不该建出来" })}]]` } });
  await page.waitForTimeout(3000);
  expect((await state()).tasks.some((t) => t.title === "不该建出来")).toBe(false);

  // 「对主控说」 from the page goes into the 主控's session, marked as from the page.
  await studio.api("PUT", "/api/desk/file", { path: "page.html", text: `<!doctype html><html><head></head><body><button id="say">说</button><script>document.getElementById("say").onclick = () => amo.say("加一块待办区域");</script></body></html>` });
  await frame.locator("#say").click();
  await openPop();
  await expect(pop.getByTestId("msg-user").filter({ hasText: "【来自工作台页面】加一块待办区域" })).toHaveCount(1, { timeout: 15_000 });

  // The task list: the 主控 pinned and marked 工作台; a click opens the 工作台 page.
  await studio.api("PUT", "/api/desk/file", { path: "page.html", text: own });
  await expect(frame.locator("#t")).toHaveText("我的工作台");
  // Pinned: it stays when the page changes and when Esc is pressed.
  await openPop();
  await pop.getByTestId("desk-lead-pin").click();
  await expect(pop.getByTestId("desk-lead-pin")).toHaveAttribute("aria-pressed", "true");
  await page.locator(".view-tabs").getByRole("button", { name: "列表", exact: true }).click();
  await expect(pop).toBeVisible();
  const row = page.locator(`[data-testid="list-row"][data-task-id="${deskTask.id}"]`);
  await expect(row.locator('.amo-mark[data-mark="desk"]')).toHaveText("工作台");
  await expect(row.getByTestId("list-pin")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(pop).toBeVisible();
  await screenshot(app, "studio", "desk-list", page);
  await darkShot(page, async () => {
    await page.waitForTimeout(200);
    await screenshot(app, "studio", "desk-lead-pop-dark", page);
  });
  // The 主控 is a task as any: the list opens its task page — the same session as the 主控弹窗, both ways. (Its row's
  // left end: the pinned 主控弹窗 floats over the rest.)
  await row.locator(".tl-main, .tl-gmain").first().click({ position: { x: 40, y: 10 } });
  const taskPage = page.locator("section.taskpage");
  await expect(taskPage).toBeVisible();
  // Kept behind it (R3-21 A), not shown.
  await expect(page.getByTestId("desk-page")).toBeHidden();
  await expect(pop).toBeVisible();
  await taskPage.getByLabel("输入消息").fill("从任务页说一句");
  await taskPage.getByRole("button", { name: "发送", exact: true }).click();
  await expect(pop.getByTestId("msg-user").filter({ hasText: "从任务页说一句" })).toHaveCount(1, { timeout: 15_000 });
  await expect(pop.getByText("MOCK: 从任务页说一句").first()).toBeVisible({ timeout: 15_000 });
  await pop.getByLabel("输入消息").fill("从弹窗说一句");
  await pop.getByRole("button", { name: "发送", exact: true }).click();
  await expect(taskPage.getByTestId("msg-user").filter({ hasText: "从弹窗说一句" })).toHaveCount(1, { timeout: 15_000 });
  await expect(taskPage.getByText("MOCK: 从弹窗说一句").first()).toBeVisible({ timeout: 15_000 });
  await screenshot(app, "studio", "desk-lead-pop-taskpage", page);
  // × puts it away, pinned too.
  await pop.getByTestId("desk-lead-close").click();
  await expect(pop).toHaveCount(0);

  // R3-21 A (the user 12-05: 开过就一直留着): behind another page the 工作台 page goes on running at its size, and is back as it
  // was left — not read nor loaded again; it hears both; the keyboard is not left in it. page.html changed meanwhile: new.
  type Kept = { mark?: string; seen: unknown[]; sizes: number };
  const deskFrameOf = async () => (await (await page.getByTestId("desk-frame").elementHandle())!.contentFrame())!;
  await page.getByTestId("nav-desk").click();
  await studio.api("PUT", "/api/desk/file", { path: "page.html", text: `<!doctype html><html><head></head><body><button id="go">打开任务</button><div id="box" style="height:100px;overflow:auto"><div style="height:900px"></div></div><div style="height:4000px">长</div><script>window.seen = []; window.sizes = 0; amo.on("visible", (v) => seen.push(v)); addEventListener("resize", () => sizes++); document.getElementById("go").onclick = () => amo.open(${JSON.stringify(deskTask.id)});</script></body></html>` });
  await expect(frame.locator("#go")).toBeVisible();
  let kf = await deskFrameOf();
  await frame.locator("#go").focus();
  await kf.evaluate(() => {
    const w = window as unknown as Kept;
    w.mark = "同一页";
    document.getElementById("box")!.scrollTop = 300;
    scrollTo(0, 1200);
    // Pressed by script: a click of the test's would scroll the button into view.
    document.getElementById("go")!.click();
  });
  await expect(taskPage).toBeVisible();
  await expect(page.getByTestId("desk-page")).toBeHidden();
  await expect.poll(() => kf.evaluate(() => (window as unknown as Kept).seen)).toEqual([false]);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("IFRAME");
  const reads: string[] = [];
  page.on("request", (r) => r.url().includes("/api/desk/file") && reads.push(r.url()));
  await page.getByTestId("nav-desk").click();
  await expect(frame.locator("body")).toBeVisible();
  await expect.poll(() => kf.evaluate(() => (window as unknown as Kept).seen)).toEqual([false, true]);
  expect(await kf.evaluate(() => [(window as unknown as Kept).mark, scrollY, document.getElementById("box")!.scrollTop, (window as unknown as Kept).sizes])).toEqual(["同一页", 1200, 300, 0]);
  expect(reads).toEqual([]);
  // Changed while behind: loaded there, and told it is behind.
  await page.getByTestId("scope-all").click();
  await expect(page.getByTestId("desk-page")).toBeHidden();
  await studio.api("PUT", "/api/desk/file", { path: "page.html", text: `<!doctype html><html><head></head><body><p id="new">改过的</p><script>window.seen = []; amo.on("visible", (v) => seen.push(v));</script></body></html>` });
  await expect(frame.locator("#new")).toHaveText("改过的");
  kf = await deskFrameOf();
  await expect.poll(() => kf.evaluate(() => (window as unknown as Kept).seen)).toEqual([false]);

  // The tab says there is one already.
  await page.getByRole("button", { name: "+ 新任务" }).click();
  await page.getByTestId("draft-side-desk").click();
  await expect(page.getByTestId("draft-desk-exists")).toContainText("工作台主控");
  await expect(page.getByTestId("draft-start")).toBeDisabled();

  // 设置 → 测试功能 → 工作台: its folder; 换位置… moves it whole (R3-1). The 主控's session ran in the old folder:
  // archived, and the 主控 goes on in a new one, told where it is now.
  await page.getByRole("button", { name: "设置" }).click();
  const settings = page.getByRole("dialog", { name: "设置" });
  await settings.getByRole("tab", { name: "工作台" }).click();
  await expect(settings.getByTestId("desk-folder-path")).toHaveText(folder);
  await settings.getByTestId("desk-folder-row").scrollIntoViewIfNeeded();
  await screenshot(app, "studio", "desk-folder-settings", page);
  await settings.getByTestId("desk-folder-change").click();
  await expect(move).toContainText("换了位置接不上");
  const newFolder = join(root, "AMO-Desk");
  await move.getByTestId("desk-move-to").fill(newFolder);
  await expect(move.getByTestId("desk-move-go")).toHaveText("搬过去");
  await screenshot(app, "studio", "desk-move-dialog", page);
  await darkShot(page, async () => {
    await page.waitForTimeout(200);
    await screenshot(app, "studio", "desk-move-dialog-dark", page);
  });
  await move.getByTestId("desk-move-go").click();
  await expect(move).toHaveCount(0, { timeout: 30_000 });
  await expect(settings.getByTestId("desk-folder-path")).toHaveText(newFolder);
  await page.keyboard.press("Escape");
  const after = await studio.api<DeskInfo>("GET", "/api/desk");
  expect(after).toMatchObject({ folder: newFolder, ready: true, taskId: deskTask.id });
  expect(existsSync(join(newFolder, ".git")) && existsSync(join(newFolder, "page.html"))).toBe(true);
  expect(existsSync(folder)).toBe(false);
  expect((await state()).workspaces.find((w) => w.id === info.workspaceId)?.path).toBe(newFolder);
  expect((await state()).sessions.find((s) => s.id === lead.id)?.archivedAt).toBeTruthy();
  const next = (await state()).sessions.find((s) => s.taskId === deskTask.id && !s.archivedAt)!;
  expect(next.profileId).toBe(lead.profileId);
  await toggle.click();
  await expect(pop.getByTestId("msg-user").first()).toContainText("【工作台搬家】");
  await screenshot(app, "studio", "desk-moved-lead", page);
  await pop.getByTestId("desk-lead-close").click();

  // Off again: the entry, the tab, the 「主控」 button and Ctrl J go, the folder and the task stay.
  await studio.api("PUT", "/api/settings", { experimentalFeatures: [] });
  await expect(page.getByTestId("nav-desk")).toHaveCount(0);
  await expect(page.getByTestId("desk-page")).toHaveCount(0);
  await expect(page.getByTestId("draft-side-desk")).toHaveCount(0);
  await expect(toggle).toHaveCount(0);
  await page.keyboard.press("Control+j");
  await page.waitForTimeout(300);
  await expect(pop).toHaveCount(0);
  expect((await state()).tasks.find((t) => t.id === deskTask.id)?.archivedAt).toBeFalsy();
});
