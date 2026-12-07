/// <reference lib="dom" />
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import type { DeskInfo, Session, Task } from "@amo-studio/protocol";
import { clickClosing, launchStudio, screenshot, type Studio } from "../support/studio.js";

// 工作台窗口 (R3-6 第 1 批, 2026-12-03, plans/done/desk-windows.md): the 工作台 page opens windows of its own with
// amo.window.* — an HTML of the 工作台 folder or anywhere on this computer, in the same sandbox with the same amo. One
// window per id (same id = that window, shown with what this call gives); pin / top / controls not written are off /
// none; × always. The page going closes what it opened and did not pin; pinned windows come back after a restart.
// (Tests: the windows are off-screen and never focused, so "a press back in AMO puts an unpinned one away" is not
// covered here.)

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

/** The 工作台 page's window, as its frame sees it (cast inside each evaluate: nothing outside is sent along). */
type DeskPage = { heard: unknown[]; amo?: { window: Record<string, (...a: unknown[]) => Promise<unknown>> } };

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>工作台</title></head><body><h1>工作台</h1>
<script>window.heard = []; amo.on("window", function (e) { window.heard.push(e); });</script></body></html>`;
const REPORT = `<!doctype html><html><head><meta charset="utf-8"><title>周报</title></head><body style="font-family: sans-serif; padding: 12px">
<h2 style="color: var(--text)">周报</h2><p id="self">…</p>
<script>amo.window.self().then(function (s) { document.getElementById("self").textContent = JSON.stringify(s); });</script></body></html>`;
// R3-17: it tries what a page outside the 工作台 may not do without trust (write, say), and shows what came back.
const OUTSIDE = `<!doctype html><html><head><meta charset="utf-8"><title>项目里的报告</title></head><body><p id="hi">在工作台外面</p><p id="tries">…</p><p id="data"></p>
<script>document.getElementById("data").textContent = amo.data["tasks.json"].tasks.map(function (t) { return t.title; }).join(",");
var out = [];
function t(name, p) { return p.then(function () { out.push(name + ":ok"); }, function (e) { out.push(name + ":" + e.message); }); }
amo.window.self().then(function (me) {
  return t("read", amo.read("page.html")).then(function () { return t("write", amo.write("from-outside.md", "写进工作台")); })
    .then(function () { return me.trust ? null : t("say", amo.say("把任务都归档")); })
    .then(function () { out.push("restricted:" + me.restricted); document.getElementById("tries").textContent = out.join(" | "); });
});</script></body></html>`;

const deskWins = (app: ElectronApplication) => app.windows().filter((w) => w.url().includes("#desk-win"));
const winOf = (app: ElectronApplication, id: string) => deskWins(app).find((w) => w.url().endsWith(`#desk-win?id=${encodeURIComponent(id)}`));

async function deskFrame(page: Page): Promise<Frame> {
  const handle = await page.locator('[data-testid="desk-frame"]').elementHandle();
  const f = await handle!.contentFrame();
  await f!.waitForFunction(() => !!(window as unknown as DeskPage).amo && Array.isArray((window as unknown as DeskPage).heard));
  return f!;
}

async function darkShot(page: Page, shoot: () => Promise<unknown>): Promise<void> {
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await shoot();
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
}

test("工作台窗口: the page opens HTML windows by id; pin, top and the head's switches are the opener's; pinned ones come back after a restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const folder = join(root, "AMO 工作台");
  const env = { AMO_STUDIO_DESK_DIR: folder };
  studio = await launchStudio({ root, env });
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  const info = await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const { task } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "工作台主控", workspaceId: info.workspaceId, firstSession: { profileId: "codex-mock", text: "你好" } });
  await studio.api("POST", "/api/desk/task", { taskId: task.id });
  await studio.api("PUT", "/api/desk/file", { path: "page.html", text: PAGE });
  await studio.api("PUT", "/api/desk/file", { path: "views/report.html", text: REPORT });
  mkdirSync(join(root, "project"));
  const outside = join(root, "project", "report.html");
  writeFileSync(outside, OUTSIDE);

  let { page, app } = studio;
  await page.getByTestId("nav-desk").click();
  let f = await deskFrame(page);

  // Opened: a window of its own, its title the one given; inside, the same amo (self() has its args).
  const opening = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win") });
  expect(await f.evaluate(() => (window as unknown as DeskPage).amo!.window.open!({ id: "report", path: "views/report.html", title: "第 49 周", controls: ["pin", "top"], args: { week: 49 } }))).toEqual({ id: "report", reused: false });
  const report = await opening;
  await expect(report.getByTestId("desk-win-title")).toHaveText("第 49 周");
  // A page in the 工作台 folder: the full amo (R3-17), restricted false.
  await expect(report.frameLocator('[data-testid="desk-frame"]').locator("#self")).toHaveText(JSON.stringify({ id: "report", args: { week: 49 }, pin: false, top: false, trust: false, restricted: false }));
  await expect(report.getByTestId("desk-win-pin")).toHaveAttribute("aria-pressed", "false");
  await expect(report.getByTestId("desk-win-top")).toHaveAttribute("aria-pressed", "false");
  expect(await f.evaluate(() => (window as unknown as DeskPage).amo!.window.self!())).toEqual({ id: "page", restricted: false });

  // The same id again: that window, nothing more opened, with what this call gives (no title: the page's own).
  expect(await f.evaluate(() => (window as unknown as DeskPage).amo!.window.open!({ id: "report", path: "views/report.html", args: { week: 50 } }))).toEqual({ id: "report", reused: true });
  await expect(report.getByTestId("desk-win-title")).toHaveText("周报");
  await expect(report.frameLocator('[data-testid="desk-frame"]').locator("#self")).toContainText('"week":50');
  expect(deskWins(app)).toHaveLength(1);

  // Another id: a new window. An HTML outside the 工作台 (absolute path); no controls written: only ×.
  const second = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=ext") });
  expect(await f.evaluate((p) => (window as unknown as DeskPage).amo!.window.open!({ id: "ext", path: p }), outside)).toEqual({ id: "ext", reused: false });
  const ext = await second;
  await expect(ext.getByTestId("desk-win-title")).toHaveText("项目里的报告");
  await expect(ext.frameLocator('[data-testid="desk-frame"]').locator("#hi")).toHaveText("在工作台外面");
  await expect(ext.getByTestId("desk-win-pin")).toHaveCount(0);
  await expect(ext.getByTestId("desk-win-top")).toHaveCount(0);
  await expect(ext.getByTestId("desk-win-close")).toBeVisible();
  expect(await f.evaluate(() => (window as unknown as DeskPage).amo!.window.list!())).toEqual([
    { id: "report", kind: "html", path: "views/report.html", title: "", pin: false, top: false, opener: "page" },
    { id: "ext", kind: "html", path: outside, title: "", pin: false, top: false, opener: "page" },
  ]);

  // R3-17 (the user 12-04): outside the 工作台 and not given trust, the page reads but cannot write nor speak for the person.
  const tries = ext.frameLocator('[data-testid="desk-frame"]').locator("#tries");
  await expect(tries).toContainText("read:ok");
  await expect(tries).toContainText("write:这个窗口里的页面不在工作台文件夹里，不能改工作台的文件");
  await expect(tries).toContainText("say:这个窗口里的页面不在工作台文件夹里，不能替人对调度说话");
  await expect(tries).toContainText("restricted:true");
  // What it may read it also has at once: amo.data (R3-21 B).
  await expect(ext.frameLocator('[data-testid="desk-frame"]').locator("#data")).toHaveText("工作台主控");
  // The 工作台 page gives trust: the same file writes.
  const third = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=ext-trusted") });
  expect(await f.evaluate((p) => (window as unknown as DeskPage).amo!.window.open!({ id: "ext-trusted", path: p, trust: true }), outside)).toEqual({ id: "ext-trusted", reused: false });
  const trusted = await third;
  await expect(trusted.frameLocator('[data-testid="desk-frame"]').locator("#tries")).toHaveText("read:ok | write:ok | restricted:false");
  expect((await studio.api<{ text: string }>("GET", `/api/desk/file?path=${encodeURIComponent("from-outside.md")}`)).text).toBe("写进工作台");
  expect((await f.evaluate(() => (window as unknown as DeskPage).amo!.window.list!())) as Array<{ id: string; trust?: boolean }>).toContainEqual(expect.objectContaining({ id: "ext-trusted", trust: true }));
  await f.evaluate(() => (window as unknown as DeskPage).amo!.window.close!("ext-trusted"));
  await expect.poll(() => deskWins(app).length).toBe(2);

  // Refused, with words for the page: AMO's own ids, not HTML, a file not there.
  const refused = (spec: unknown) => f.evaluate((s) => (window as unknown as DeskPage).amo!.window.open!(s).then(() => "opened", (e: Error) => e.message), spec);
  expect(await refused({ id: "_lead", path: "views/report.html" })).toContain("下划线开头的 id 留给 AMO");
  expect(await refused({ id: "x", path: "page.js" })).toContain("只能开 .html");
  expect(await refused({ id: "x", path: "views/gone.html" })).toContain("工作台里没有 views/gone.html");
  expect(deskWins(app)).toHaveLength(2);

  // The person pins it in its head; the page hears; update() from the page sets 置顶.
  await report.getByTestId("desk-win-pin").click();
  await expect(report.getByTestId("desk-win-pin")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => f.evaluate(() => (window as unknown as DeskPage).heard)).toContainEqual(expect.objectContaining({ type: "changed", id: "report", pin: true, top: false }));
  await f.evaluate(() => (window as unknown as DeskPage).amo!.window.update!("report", { top: true }));
  await expect(report.getByTestId("desk-win-top")).toHaveAttribute("aria-pressed", "true");
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("#desk-win?id=report"))!.isAlwaysOnTop())).toBe(true);
  await f.evaluate(() => (window as unknown as DeskPage).amo!.window.update!("report", { top: false }));
  await expect(report.getByTestId("desk-win-top")).toHaveAttribute("aria-pressed", "false");
  await screenshot(app, "studio", "desk-windows-html", report, "desk-win");
  await darkShot(report, () => screenshot(app, "studio", "desk-windows-html-dark", report, "desk-win"));

  // The page goes (another page): what it opened and did not pin goes with it; the pinned one stays.
  await page.getByTestId("scope-all").click();
  await expect.poll(() => deskWins(app).length).toBe(1);
  expect(winOf(app, "report")).toBeTruthy();

  // Quitting: the pinned one is written down, in the data folder; started again, it comes back (not focused).
  await studio.close({ keepData: true });
  studio = undefined;
  const kept = JSON.parse(readFileSync(join(root, "data", "desk-windows.json"), "utf8")) as { version: number; open: Array<{ id: string; pin: boolean }> };
  expect(kept.version).toBe(1);
  expect(kept.open.map((s) => [s.id, s.pin])).toEqual([["report", true]]);
  studio = await launchStudio({ root, env });
  ({ page, app } = studio);
  await expect.poll(() => winOf(app, "report")?.url() ?? "", { timeout: 30_000 }).toContain("#desk-win?id=report");
  const back = winOf(app, "report")!;
  await expect(back.getByTestId("desk-win-pin")).toHaveAttribute("aria-pressed", "true");
  await expect(back.frameLocator('[data-testid="desk-frame"]').locator("#self")).toContainText('"pin":true');

  // The person's × lets it go: not back next time.
  await clickClosing(back, back.getByTestId("desk-win-close"));
  await expect.poll(() => deskWins(app).length).toBe(0);
  await expect.poll(() => (JSON.parse(readFileSync(join(root, "data", "desk-windows.json"), "utf8")) as { open: unknown[] }).open).toEqual([]);

  // 测试功能「工作台」 off: every window goes, the record stays.
  await page.getByTestId("nav-desk").click();
  f = await deskFrame(page);
  await f.evaluate(() => (window as unknown as DeskPage).amo!.window.open!({ id: "keep", path: "views/report.html", pin: true }));
  await expect.poll(() => deskWins(app).length).toBe(1);
  await studio.api("PUT", "/api/settings", { experimentalFeatures: [] });
  await expect.poll(() => deskWins(app).length).toBe(0);
  // (Written a moment after a change.)
  await expect.poll(() => (JSON.parse(readFileSync(join(root, "data", "desk-windows.json"), "utf8")) as { open: Array<{ id: string }> }).open.map((s) => s.id)).toEqual(["keep"]);
});

// R3-6 第 2 批: the 主控对话 is a 工作台窗口 of AMO's own (`_lead`, Ctrl J and 「主控」; the floating pop is only for
// when there is no shell, desk.spec.ts), and a page can show any session's conversation in a window (amo.window.open
// with session): the person works in it as on the task page; the page cannot reach into it.
test("工作台窗口: the 主控对话 as a window (Ctrl J, 「主控」, pinned back after a restart); a session's conversation opened by the page", async () => {
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const folder = join(root, "AMO 工作台");
  const env = { AMO_STUDIO_DESK_DIR: folder };
  studio = await launchStudio({ root, env });
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  const alpha = await studio.api<{ id: string }>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const info = await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const { task } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "工作台主控", workspaceId: info.workspaceId, firstSession: { profileId: "codex-mock", text: "你好，主控" } });
  await studio.api("POST", "/api/desk/task", { taskId: task.id });
  await studio.api("PUT", "/api/desk/file", { path: "page.html", text: PAGE });
  const { session: other } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "掉落表", workspaceId: alpha.id, firstSession: { profileId: "codex-mock", text: "看看掉落表" } });

  let { page, app } = studio;
  await page.getByTestId("nav-desk").click();
  await expect(page.getByTestId("desk-page")).toBeVisible();
  const toggle = page.getByTestId("desk-lead-toggle");
  const leadOpen = () => !!winOf(app, "_lead");
  // (Ctrl J is heard once the 主控 is known: its 「主控」 button shows then.)
  await expect(toggle).toBeVisible();

  // Ctrl J: the window, not the floating pop; the 主控's conversation in it, its own head.
  await page.keyboard.press("Control+j");
  await expect.poll(leadOpen).toBe(true);
  let lead = winOf(app, "_lead")!;
  await expect(page.getByTestId("desk-lead")).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(lead.getByTestId("msg-user").first()).toContainText("你好，主控");
  await expect(lead.locator('.amo-mark[data-mark="lead"]')).toHaveText("主控");
  await expect(lead.getByTestId("desk-lead-session")).toBeVisible();
  await expect(lead.getByTestId("desk-win-pin")).toHaveAttribute("aria-pressed", "false");
  await expect(lead.getByTestId("desk-win-top")).toHaveAttribute("aria-pressed", "false");
  await lead.getByLabel("输入消息").fill("从主控窗口说一句");
  await lead.getByRole("button", { name: "发送", exact: true }).click();
  await expect(lead.getByText("MOCK: 从主控窗口说一句").first()).toBeVisible({ timeout: 15_000 });
  await screenshot(app, "studio", "desk-windows-lead", lead, "desk-win");
  await darkShot(lead, () => screenshot(app, "studio", "desk-windows-lead-dark", lead, "desk-win"));
  // A page may not touch it.
  const f = await deskFrame(page);
  expect(await f.evaluate(() => (window as unknown as DeskPage).amo!.window.close!("_lead").then(() => "closed", (e: Error) => e.message))).toContain("AMO 自己的窗口");
  // Ctrl J again puts it away; 「主控」 brings it back; Esc (not pinned) puts it away.
  await page.keyboard.press("Control+j");
  await expect.poll(leadOpen).toBe(false);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect.poll(leadOpen).toBe(true);
  lead = winOf(app, "_lead")!;
  await expect(lead.getByTestId("desk-lead-session")).toBeVisible();
  // (The window is gone before the key comes up.)
  await lead.keyboard.press("Escape").catch(() => undefined);
  await expect.poll(leadOpen).toBe(false);

  // Pinned: back after a restart, still pinned (and remembered for the next Ctrl J).
  await toggle.click();
  await expect.poll(leadOpen).toBe(true);
  lead = winOf(app, "_lead")!;
  await lead.getByTestId("desk-win-pin").click();
  await expect(lead.getByTestId("desk-win-pin")).toHaveAttribute("aria-pressed", "true");
  await studio.close({ keepData: true });
  studio = undefined;
  studio = await launchStudio({ root, env });
  ({ page, app } = studio);
  await expect.poll(leadOpen, { timeout: 30_000 }).toBe(true);
  lead = winOf(app, "_lead")!;
  await expect(lead.getByTestId("desk-win-pin")).toHaveAttribute("aria-pressed", "true");
  await expect(lead.getByTestId("msg-user").first()).toContainText("你好，主控");
  await clickClosing(lead, lead.getByTestId("desk-win-close"));
  await expect.poll(leadOpen).toBe(false);

  // A session's conversation, opened by the page: its name, status, 任务页, only the switches given, ×.
  await page.getByTestId("nav-desk").click();
  const g = await deskFrame(page);
  const opening = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=session-") });
  expect(await g.evaluate((id) => (window as unknown as DeskPage).amo!.window.open!({ session: id, controls: ["pin"] }), other.id)).toEqual({ id: `session-${other.id}`, reused: false });
  const sw = await opening;
  await expect(sw.getByTestId("desk-win-title")).toHaveText(other.title || "掉落表");
  await expect(sw.getByTestId("desk-win-task")).toBeVisible();
  await expect(sw.getByTestId("desk-win-pin")).toBeVisible();
  await expect(sw.getByTestId("desk-win-top")).toHaveCount(0);
  await expect(sw.getByTestId("msg-user").first()).toContainText("看看掉落表");
  await sw.getByLabel("输入消息").fill("在会话窗口里说");
  await sw.getByRole("button", { name: "发送", exact: true }).click();
  await expect(sw.getByText("MOCK: 在会话窗口里说").first()).toBeVisible({ timeout: 15_000 });
  await screenshot(app, "studio", "desk-windows-session", sw, "desk-win");
  // Refused: a session not there, an archived one.
  const refused = (spec: unknown) => g.evaluate((s) => (window as unknown as DeskPage).amo!.window.open!(s).then(() => "opened", (e: Error) => e.message), spec);
  expect(await refused({ session: "s-nope" })).toContain("没有这个会话");
  const { session: old } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "旧的", workspaceId: alpha.id, firstSession: { profileId: "codex-mock", text: "旧" } });
  await studio.api("POST", `/api/sessions/${old.id}/archive`);
  await expect.poll(() => refused({ session: old.id })).toContain("归档了");
  await clickClosing(sw, sw.getByTestId("desk-win-close"));
  await expect.poll(() => deskWins(app).length).toBe(0);
});

// 第 3 批: amo.window.send / amo.on("message") between the page and its windows; the `window` tool group — a session
// loads it, opens a window with its name in the head (without the keyboard), lists and closes it. (No workbench to ack
// — 「AMO 界面没开着，窗口没弹出来」 — is the Host's unit test: here there always is one.)
test("工作台窗口: the page and its windows pass JSON; a session opens, lists and closes windows with the window tool group", async () => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const folder = join(root, "AMO 工作台");
  studio = await launchStudio({ root, env: { AMO_STUDIO_DESK_DIR: folder } });
  const { page, app } = studio;
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  const info = await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const { task } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "工作台主控", workspaceId: info.workspaceId, firstSession: { profileId: "codex-mock", text: "你好" } });
  await studio.api("POST", "/api/desk/task", { taskId: task.id });
  await studio.api("PUT", "/api/desk/file", { path: "page.html", text: PAGE.replace("</script>", 'amo.on("message", function (m) { window.heard.push(m); });</script>') });
  await studio.api("PUT", "/api/desk/file", { path: "views/talk.html", text: PAGE.replace("<h1>工作台</h1>", "<h1>对话框</h1>").replace("</script>", 'amo.on("message", function (m) { window.heard.push(m); });</script>') });
  await page.getByTestId("nav-desk").click();
  let f = await deskFrame(page);

  // Page → window and window → page, each with who sent it; a window not there, or not an HTML page, refused.
  const opening = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=talk") });
  await f.evaluate(() => (window as unknown as DeskPage).amo!.window.open!({ id: "talk", path: "views/talk.html", pin: true }));
  const talk = await opening;
  const tf = await deskFrame(talk);
  await f.evaluate(() => (window as unknown as DeskPage).amo!.window.send!("talk", { week: 49, done: ["周报"] }));
  await expect.poll(() => tf.evaluate(() => (window as unknown as DeskPage).heard.filter((e) => (e as { from?: string }).from))).toEqual([{ from: "page", data: { week: 49, done: ["周报"] } }]);
  await tf.evaluate(() => (window as unknown as DeskPage).amo!.window.send!("page", { ok: true }));
  await expect.poll(() => f.evaluate(() => (window as unknown as DeskPage).heard.filter((e) => (e as { from?: string }).from))).toEqual([{ from: "talk", data: { ok: true } }]);
  const sendErr = (fr: Frame, to: string) => fr.evaluate((t) => (window as unknown as DeskPage).amo!.window.send!(t, 1).then(() => "sent", (e: Error) => e.message), to);
  expect(await sendErr(f, "nope")).toContain("没有开着的窗口 nope");
  // The page gone (another page): a pinned window's send to it says so.
  await page.getByTestId("scope-all").click();
  await expect.poll(() => sendErr(tf, "page")).toContain("工作台页面没开着");
  await page.getByTestId("nav-desk").click();
  f = await deskFrame(page);
  await f.evaluate(() => (window as unknown as DeskPage).amo!.window.close!("talk"));
  await expect.poll(() => deskWins(app).length).toBe(0);

  // A session in a project loads the window group, then opens a page of its project (relative path) in front of the person.
  mkdirSync(join(root, "game", "out"), { recursive: true });
  writeFileSync(join(root, "game", "out", "weekly.html"), OUTSIDE);
  const ws = await studio.api<{ id: string }>("POST", "/api/workspaces", { path: join(root, "game") });
  const { session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "写周报", workspaceId: ws.id, firstSession: { profileId: "codex-mock", text: `[[mcp: amo_tools {"load":["window"]}]]` } });
  const replies = async () => (await studio!.api<Array<{ type: string; markdown?: string; streaming?: boolean }>>("GET", `/api/sessions/${session.id}/items`)).filter((i) => i.type === "agent" && !i.streaming).map((i) => i.markdown ?? "");
  // Each turn over before the next message (Codex lists a loaded group from its next turn; one sent while the turn
  // ends would join it).
  const settled = async (n: number) => {
    const running = (await studio!.api<{ sessions: Session[] }>("GET", "/api/state")).sessions.find((s) => s.id === session.id)!.status === "running";
    return !running && (await replies()).length === n;
  };
  await expect.poll(() => settled(1), { timeout: 60_000 }).toBe(true);
  // (The mock answers MOCK-MCP: and the start of the tool's output, its JSON quoted again.)
  const say = async (text: string, n: number) => {
    await studio!.api("POST", `/api/sessions/${session.id}/messages`, { text });
    await expect.poll(() => settled(n), { timeout: 60_000 }).toBe(true);
    return (await replies())[n - 1]!;
  };
  const shown = app.waitForEvent("window", { predicate: (w) => w.url().includes("#desk-win?id=weekly") });
  expect(await say(`[[mcp: window_open ${JSON.stringify({ id: "weekly", path: "out/weekly.html", controls: ["pin"] })}]]`, 2)).toMatch(/opened\W+true/);
  const weekly = await shown;
  await expect(weekly.frameLocator('[data-testid="desk-frame"]').locator("#hi")).toHaveText("在工作台外面");
  // Its name as it was when it opened the window.
  const by = (await studio.api<{ sessions: Session[] }>("GET", "/api/state")).sessions.find((s) => s.id === session.id)!.title || session.id;
  await expect(weekly.getByTestId("desk-win-by")).toHaveText(by);
  await expect(weekly.getByTestId("desk-win-pin")).toBeVisible();
  await screenshot(app, "studio", "desk-windows-by", weekly, "desk-win");
  // The page hears it opened, as any window; the list says who opened it.
  await expect.poll(() => f.evaluate(() => (window as unknown as DeskPage).amo!.window.list!())).toContainEqual(expect.objectContaining({ id: "weekly", opener: `session:${session.id}`, path: join(root, "game", "out", "weekly.html") }));
  expect(await say(`[[mcp: window_list]]`, 3)).toMatch(/id\W+weekly/);
  // AMO's own windows are not a session's to close; its own are.
  expect(await say(`[[mcp: window_close {"id":"_lead"}]]`, 4)).toContain("AMO 自己的窗口");
  expect(await say(`[[mcp: window_close {"id":"weekly"}]]`, 5)).toMatch(/closed\W+true/);
  await expect.poll(() => !!winOf(app, "weekly")).toBe(false);
});
