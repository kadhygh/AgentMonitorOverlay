import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { Session, Task, ViewOpenResult, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// R4-20 (2026-12-08): each session has a viewer and a Git Review window of its own, named after it. What the person opens
// comes to the front, what an AI opens does not (test windows never take the focus: what the shell would have done is
// read from __amoArrivals). A comment being written is not taken away by what an AI opens meanwhile.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=AMO Test", "-c", "user.email=amo@test.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", windowsHide: true }).trim();

async function nextWindow(app: ElectronApplication, act: () => Promise<unknown>): Promise<Page> {
  const opened = app.waitForEvent("window");
  await act();
  const win = await opened;
  await win.waitForLoadState("domcontentloaded");
  return win;
}

type Arrived = { id: number; show: string; flash: boolean };
const arrivals = (app: ElectronApplication) => app.evaluate(() => (globalThis as { __amoArrivals?: unknown[] }).__amoArrivals ?? []) as Promise<Arrived[]>;
const viewers = (app: ElectronApplication) => app.windows().filter((w) => w.url().includes("#viewer"));
const reviews = (app: ElectronApplication) => app.windows().filter((w) => w.url().includes("#review"));
/** Opened by the person, as a click in a page does. */
const open = (page: Page, how: "openViewer" | "openReview", target: Record<string, unknown>) => page.evaluate(([h, t]) => (window as unknown as { amo: Record<string, (t: unknown) => Promise<void>> }).amo[h as string]!(t), [how, target] as const);

const FIRST = "R4-20 · 每个会话一个查看器窗口，名字很长很长";
const SECOND = "调掉落概率";

async function setup(s: Studio) {
  const dir = s.workspace("game");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "core.autocrlf", "false");
  writeFileSync(join(dir, "drop.lua"), "local rate = 0.1\nlocal boss = 'Lv10'\nreturn { rate = rate, boss = boss }\n");
  writeFileSync(join(dir, "notes.md"), "# 掉落\n\n先改概率。看 [代码](drop.lua)。\n");
  writeFileSync(join(dir, "shop.lua"), "return { price = 5 }\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "base");
  writeFileSync(join(dir, "drop.lua"), "local rate = 0.25\nlocal boss = 'Lv10'\nreturn { rate = rate, boss = boss }\n");
  const ws = await s.api<Workspace>("POST", "/api/workspaces", { path: dir });
  const start = async (title: string) => {
    const { session } = await s.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title, workspaceId: ws.id, firstSession: { profileId: "codex-mock" } });
    await s.api("PATCH", `/api/sessions/${session.id}`, { title });
    return session;
  };
  return { dir, ws, one: await start(FIRST), two: await start(SECOND) };
}

async function shots(app: ElectronApplication, win: Page, name: string, kind: "viewer" | "review" = "viewer") {
  for (const theme of ["light", "dark"] as const) {
    await win.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await screenshot(app, "viewer-sessions", `${name}-${theme}`, win, kind);
  }
  await win.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
}

/** The head shows the name in full and the start of the session's; nothing is wider than the window. */
async function expectHead(win: Page, name: string) {
  const cut = (e: Element) => {
    const r = document.createRange();
    r.selectNodeContents(e);
    // A hair short is an ellipsis already; scrollWidth is whole pixels.
    return r.getBoundingClientRect().width - e.getBoundingClientRect().width;
  };
  await expect.poll(() => win.locator(name).evaluate(cut)).toBeLessThan(0.01);
  expect(await win.getByTestId("window-session").evaluate((e) => e.clientWidth)).toBeGreaterThanOrEqual(72);
  await expect.poll(() => win.evaluate(() => [document.documentElement, document.body, ...document.querySelectorAll("#root, #root > *, .titlebar")].filter((e) => e.scrollWidth > e.clientWidth).map((e) => `${e.tagName}.${e.className} ${e.scrollWidth} > ${e.clientWidth}`))).toEqual([]);
}

/** The window as narrow as it goes. */
async function narrow(app: ElectronApplication, win: Page) {
  await app.evaluate(({ BrowserWindow }, url) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL() === url)!;
    w.setSize(w.getMinimumSize()[0]!, 700);
    // Its head measures again once it is narrow (shorter buttons); as narrow as it goes then.
    return new Promise<void>((r) => setTimeout(() => (w.setSize(w.getMinimumSize()[0]!, 700), setTimeout(r, 300)), 300));
  }, win.url());
}

test("two sessions each have a viewer; links stay in their window, 锁定 makes another, 关掉其他查看器 leaves the pinned and the half-written", async () => {
  studio = await launchStudio();
  const s = studio;
  const { app, page } = s;
  const { ws, one, two } = await setup(s);
  const pack = (session: Session, title: string, path: string) => s.api<ViewOpenResult>("POST", "/api/viewpacks", { sessionId: session.id, title, items: [{ kind: "file", path }] });

  // Two AIs, one after the other: two windows, each with its own.
  const a = await nextWindow(app, () => pack(one, "第一个会话给的", "drop.lua"));
  const b = await nextWindow(app, () => pack(two, "第二个会话给的", "notes.md"));
  await expect(a.getByTestId("viewpack-title")).toHaveText("第一个会话给的");
  await expect(b.getByTestId("viewpack-title")).toHaveText("第二个会话给的");
  await expect(a.getByTestId("window-session")).toHaveText(FIRST);
  await expect(b.getByTestId("window-session")).toHaveText(SECOND);
  await expect(a).toHaveTitle("R4-20 · 每个会话一个查看… · 第一个会话给的 · 查看包");
  await expect(b).toHaveTitle(`${SECOND} · 第二个会话给的 · 查看包`);
  expect((await arrivals(app)).map((x) => [x.show, x.flash])).toEqual([["aside", true], ["aside", true]]);
  await shots(app, a, "pack");

  // The person opens a file from the first session: its window, in front. The second's is as it was.
  await open(page, "openViewer", { path: "drop.lua", workspaceId: ws.id, sessionId: one.id });
  await expect(a.getByTestId("viewer-name")).toHaveText("drop.lua");
  await expect(a).toHaveTitle("R4-20 · 每个会话一个查看… · drop.lua · 查看器");
  await expect(b.getByTestId("viewpack-title")).toHaveText("第二个会话给的");
  expect((await arrivals(app)).at(-1)).toMatchObject({ show: "front", flash: false });
  await expect(a.locator('[data-line="new:1"]')).toBeVisible();
  await expectHead(a, ".vw-name");
  await shots(app, a, "file");
  await narrow(app, a);
  await expectHead(a, ".vw-name");
  await shots(app, a, "file-narrow");

  // A link in the second's Markdown: the same window.
  await b.getByTestId("viewer-md").getByRole("link", { name: "代码" }).click();
  await expect(b.getByTestId("viewer-name")).toHaveText("drop.lua");
  await expect(b.getByTestId("window-session")).toHaveText(SECOND);
  expect(viewers(app)).toHaveLength(2);

  // What no session opened (书签) shares one window; it names no session.
  const shared = await nextWindow(app, () => open(page, "openViewer", { path: "shop.lua", workspaceId: ws.id }));
  await expect(shared).toHaveTitle("shop.lua · 查看器");
  await expect(shared.getByTestId("window-session")).toHaveCount(0);
  await open(page, "openViewer", { path: "notes.md", workspaceId: ws.id });
  await expect(shared.getByTestId("viewer-name")).toHaveText("notes.md");

  // 锁定 the second's: a link followed there goes to a new window of the same session.
  await b.getByTestId("viewer-back").click();
  await expect(b.getByTestId("viewpack-title")).toBeVisible();
  await b.getByTestId("viewer-pin").click();
  await expect(b.getByTestId("viewer-pin")).toHaveText("已锁定");
  const c = await nextWindow(app, () => b.getByTestId("viewer-md").getByRole("link", { name: "代码" }).click());
  await expect(c.getByTestId("viewer-name")).toHaveText("drop.lua");
  await expect(c.getByTestId("window-session")).toHaveText(SECOND);
  await expect(b.getByTestId("viewpack-title")).toHaveText("第二个会话给的");

  // 关掉其他查看器, from the first's: the shared one goes; the pinned one stays, and the one with a half-written comment.
  await c.locator('[data-line="new:2"] [data-testid="add-comment"]').click();
  await c.getByTestId("comment-draft").locator("textarea").fill("还没写完");
  const review = await nextWindow(app, () => open(page, "openReview", { workspaceId: ws.id, sessionId: one.id }));
  await a.getByTestId("viewer-more").click();
  const item = a.getByTestId("viewer-more-menu").getByRole("menuitem");
  await expect(item).toHaveText("关掉其他查看器（2 个）");
  await shots(app, a, "close-others");
  const gone = shared.waitForEvent("close");
  await item.click();
  await gone;
  await expect(a.locator(".toast")).toContainText("关掉了 1 个查看器；另外 1 个里有没保存或没复制的批注，没关");
  expect(viewers(app)).toHaveLength(3);
  expect(review.isClosed()).toBe(false);
  await expect(c.getByTestId("comment-draft").locator("textarea")).toHaveValue("还没写完");
});

test("what an AI opens while a comment is being written waits for a click; the comment is there again on the way back", async () => {
  studio = await launchStudio();
  const s = studio;
  const { app, page } = s;
  const { ws, one } = await setup(s);
  const win = await nextWindow(app, () => open(page, "openViewer", { path: "drop.lua", workspaceId: ws.id, sessionId: one.id }));
  const draft = win.getByTestId("comment-draft").locator("textarea");
  await win.locator('[data-line="new:2"] [data-testid="add-comment"]').click();
  await draft.fill("boss 等级也要改");

  const pack = (items: unknown[]) => s.api<ViewOpenResult>("POST", "/api/viewpacks", { sessionId: one.id, title: "新的", items });
  await pack([{ kind: "file", path: "notes.md" }]);
  const bar = win.getByTestId("viewer-offer");
  await expect(bar).toContainText("AI 打开了新的查看包");
  await expect(draft).toHaveValue("boss 等级也要改");
  expect((await arrivals(app)).at(-1)).toMatchObject({ show: "leave", flash: true });
  expect(viewers(app)).toHaveLength(1);
  await shots(app, win, "offer");
  await win.getByTestId("viewer-offer-open").click();
  await expect(win.getByTestId("viewpack-title")).toHaveText("新的");
  await expect(bar).toHaveCount(0);

  // A passage being commented in the pack; the agent adds to the pack: the same.
  await win.getByTestId("viewer-md").evaluate((md) => {
    const text = [...md.querySelectorAll("p")].find((p) => p.textContent!.includes("先改概率"))!.firstChild!;
    const r = document.createRange();
    r.setStart(text, 0);
    r.setEnd(text, 4);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
    const box = r.getBoundingClientRect();
    text.parentElement!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: box.right, clientY: box.bottom }));
  });
  await win.getByTestId("passage-add").click();
  await draft.fill("先改哪个");
  await pack([{ kind: "proposal", path: "drop.lua", proposed: "local rate = 0.3\n" }]);
  await expect(bar).toBeVisible();
  await expect(draft).toHaveValue("先改哪个");
  await win.getByTestId("viewer-offer-open").click();
  await expect(win.getByTestId("viewpack-proposal")).toBeVisible();
  // Back at the file, its box is open with what was written.
  await win.getByTestId("viewpack-entry").first().click();
  await expect(draft).toHaveValue("先改哪个");

  // A 改动预览's comments, kept in this window only, are there again after a look at something else.
  await win.getByTestId("viewpack-entry").nth(1).click();
  await win.locator('[data-line="new:1"] [data-testid="add-comment"]').click();
  await draft.fill("0.3 太高");
  await draft.press("Control+Enter");
  await expect(win.getByTestId("viewpack-send")).toContainText("1 条批注");
  await win.getByTestId("viewpack-entry").first().click();
  await win.getByTestId("viewpack-entry").nth(1).click();
  await expect(win.getByTestId("viewpack-send")).toContainText("1 条批注");

  // Back to the file first shown (the pack was opened twice): the box on line 2 is open again.
  await win.locator("body").press("Alt+ArrowLeft");
  // The pack comes back at its first file, with the cursor in the half-written comment; Alt+← is the page's, not the box's.
  await expect(draft).toBeFocused();
  await draft.evaluate((e) => e.blur());
  await win.locator("body").press("Alt+ArrowLeft");
  await expect(win.getByTestId("viewer-name")).toHaveText("drop.lua");
  await expect(draft).toHaveValue("boss 等级也要改");
});

test("Git Review has a window per session and project; a commit's is the session's too", async () => {
  studio = await launchStudio();
  const s = studio;
  const { app, page } = s;
  const { ws, one, two } = await setup(s);
  const a = await nextWindow(app, () => open(page, "openReview", { workspaceId: ws.id, sessionId: one.id }));
  const b = await nextWindow(app, () => s.api("POST", "/api/review/open", { workspaceId: ws.id, sessionId: two.id }));
  await expect(a.getByTestId("window-session")).toHaveText(FIRST);
  await expect(b.getByTestId("window-session")).toHaveText(SECOND);
  await expect(b).toHaveTitle(`${SECOND} · Git Review · game`);
  expect((await arrivals(app)).map((x) => x.show)).toEqual(["front", "aside"]);
  await expectHead(a, ".gr-project");
  await shots(app, a, "review", "review");
  await narrow(app, a);
  await expectHead(a, ".gr-project");
  await shots(app, a, "review-narrow", "review");

  // The second's AI again, a comment half written there: it stays until clicked.
  await b.locator('[data-line="new:1"] [data-testid="add-comment"]').click();
  await b.getByTestId("comment-draft").locator("textarea").fill("为什么是 0.25");
  await s.api("POST", "/api/review/open", { workspaceId: ws.id, sessionId: two.id });
  await expect(b.getByTestId("viewer-offer")).toContainText("AI 又打开了这个项目的改动");
  await expect(b.getByTestId("comment-draft").locator("textarea")).toHaveValue("为什么是 0.25");
  expect(reviews(app)).toHaveLength(2);

  // 查看文件 there opens that session's viewer; a commit of its history, that session's commit window.
  const viewer = await nextWindow(app, () => b.getByTestId("review-open-viewer").click());
  await expect(viewer.getByTestId("window-session")).toHaveText(SECOND);
  const sha = git(ws.path, "rev-parse", "HEAD");
  const commit = await nextWindow(app, () => open(page, "openReview", { workspaceId: ws.id, commit: sha, sessionId: two.id }));
  await expect(commit.getByTestId("window-session")).toHaveText(SECOND);
  await expect(commit).toHaveTitle(new RegExp(`^${SECOND} · 提交 ${sha.slice(0, 7)} · base · game$`));
});
