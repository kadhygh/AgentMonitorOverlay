import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { CoworkJoin, Session, Task, Workspace } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { launchStudio, screenshot, studioRoot, type Studio } from "../support/studio.js";

// 从对话里拉起协作 (2026-11-26, plans/cowork.md「从对话里拉起协作」): the planner talks the design through with an AI; it loads
// the 协作 tools (amo_tools) and calls cowork_start; the 开启协作 window opens with its draft (title, goal, repository and
// branch, whom to bring in with why, the first sentence for them, this side's 主控 — a new session by default with the
// design summary); the planner changes some, searches the team, confirms: the 协作 is made with their account, the coder is
// in with the invite, a new 主控 joins and gets the summary; the AI is told what changed. Cancelled: nothing is made. The
// other side: the coder's invite and the 事项 waiting on him go into his 主控's first message (开这一方的主控).

const relay = (await import(pathToFileURL(join(studioRoot, "packages", "relay", "dist", "index.js")).href)) as typeof import("../../packages/relay/src/index.js");
const account = (await import(pathToFileURL(join(studioRoot, "packages", "account", "dist", "index.js")).href)) as typeof import("../../packages/account/src/index.js");

async function darkShot(page: Page, shoot: () => Promise<unknown>): Promise<void> {
  const before = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await shoot();
  await page.evaluate((t) => (t === null ? document.documentElement.removeAttribute("data-theme") : document.documentElement.setAttribute("data-theme", t)), before);
}

let root = "";
let store: InstanceType<typeof relay.RelayStore> | undefined;
let server: Awaited<ReturnType<typeof relay.startRelayServer>> | undefined;
let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close().catch(() => undefined);
  studio = undefined;
  await server?.close();
  store?.close();
  server = undefined;
  store = undefined;
  if (root) removeTempDir(root);
  root = "";
});

const DRAFT = {
  title: "冰冻改版",
  goal: "冰冻做成可配：持续时间、能不能挡子弹都进表。",
  repo: "game",
  branch: "design/freeze",
  people: [
    { name: "程序老李", why: "管战斗和碰撞" },
    { name: "美术小周", why: "冰冻特效" },
  ],
  invite: "先看一下冰冻现在怎么实现的，挡子弹要改哪些地方",
  leadBrief: "设计摘要：冰冻 3 秒，期间算实体、挡子弹；数值进 config/freeze.json。",
};

async function mcp(studio: Studio, page: Page, sessionId: string, tool: string, args: Record<string, unknown>, done: string): Promise<void> {
  await studio.api("POST", `/api/sessions/${sessionId}/messages`, { text: `[[mcp: ${tool} ${JSON.stringify(args)}]]` });
  await expect(page.getByTestId("thread")).toContainText(done, { timeout: 60_000 });
}

test("拉起协作: cowork_start opens the 开启协作 window prefilled; people searched and picked; 开启 makes it with a new 主控; 取消 makes nothing", async () => {
  test.setTimeout(240_000);
  root = mkdtempSync(join(tmpdir(), "amo-cstart-e2e-"));
  store = new relay.RelayStore(join(root, "relay", "relay.db"));
  server = await relay.startRelayServer({ store, filesDir: join(root, "relay", "files"), host: "127.0.0.1", port: 0, name: "测试组" });
  const plannerKey = store.register("策划小王", "pw-aaaa", "策划").key;
  const coderKey = store.register("程序老李", "pw-bbbb", "程序 · 战斗").key;
  const artistKey = store.register("美术小周", "pw-cccc", "美术").key;
  const coder = new relay.RelayClient(server.url, coderKey);
  const artist = new relay.RelayClient(server.url, artistKey);
  void plannerKey;
  const home = join(root, "home");
  await account.saveAccount({ server: server.url, name: "策划小王", key: plannerKey }, { env: { AMO_HOME: home } });
  studio = await launchStudio({ env: { AMO_HOME: home } });
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const { session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "冰冻设计", workspaceId: ws.id, firstSession: { profileId: "claude-mock", title: "冰冻设计", text: "冰冻的设计我们聊一下。" } });
  await page.getByTestId("task-card").filter({ hasText: "冰冻设计" }).click();
  await expect(page.getByTestId("thread")).toContainText("冰冻的设计我们聊一下。", { timeout: 60_000 });

  // The design is settled: the AI loads the group (not given by default) and starts it.
  await mcp(studio, page, session.id, "amo_tools", { load: ["coworkstart"] }, "MOCK-MCP");
  const opened = app.waitForEvent("window");
  await mcp(studio, page, session.id, "cowork_start", DRAFT, "弹出了「开启协作」窗口");
  const win = await opened;
  const form = win.getByTestId("cowork-start");
  await expect(form).toBeVisible({ timeout: 30_000 });
  await expect(win.getByTestId("cstart-title")).toHaveValue("冰冻改版");
  await expect(win.getByTestId("cstart-goal")).toHaveValue(DRAFT.goal);
  await expect(win.getByTestId("cstart-repo")).toHaveValue("game");
  await expect(win.getByTestId("cstart-branch")).toHaveValue("design/freeze");
  await expect(win.getByTestId("cstart-invite")).toHaveValue(DRAFT.invite);
  const person = (name: string) => win.locator(`[data-testid="cstart-person"][data-name="${name}"]`);
  await expect(person("程序老李").locator("input")).toBeChecked();
  await expect(person("程序老李").getByTestId("cstart-why")).toHaveText("AI 建议：管战斗和碰撞");
  await expect(person("美术小周").locator("input")).toBeChecked();
  // This side's 主控: a new session by default, its first sentence the design summary; 「就用现在这个会话」 offered.
  await expect(win.getByTestId("cstart-lead-new")).toBeChecked();
  await expect(win.getByTestId("cstart-lead-current")).toBeVisible();
  await expect(win.getByTestId("new-session-text")).toHaveValue(DRAFT.leadBrief);
  await expect(win.getByTestId("new-session-title")).toHaveValue("冰冻改版 · 主控");
  await screenshot(app, "cowork", "C20-start-window", win, "cowork-start");
  await darkShot(win, () => screenshot(app, "cowork", "C20-start-window-dark", win, "cowork-start"));

  // The search narrows the team; 美术小周 left out; the title changed.
  await win.getByTestId("cstart-people-search").fill("美术");
  await expect(win.getByTestId("cstart-person")).toHaveCount(1);
  await person("美术小周").locator("input").uncheck();
  await win.getByTestId("cstart-people-search").fill("");
  await expect(win.getByTestId("cstart-person")).toHaveCount(2);
  await win.getByTestId("cstart-title").fill("冰冻");
  await expect(win.locator(".cstart-actions")).toContainText("拉 1 个人");
  await screenshot(app, "cowork", "C21-start-picked", win, "cowork-start");
  const closed = win.waitForEvent("close");
  await win.getByTestId("cstart-confirm").click();
  await closed;

  // Made: with the planner's account, the coder in with the invite, the new 主控 as this side's.
  await expect.poll(async () => (await coder.coworks()).map((c) => c.title), { timeout: 30_000 }).toEqual(["冰冻"]);
  const made = (await coder.coworks())[0]!;
  expect(made).toMatchObject({ createdBy: "策划小王", members: ["策划小王", "程序老李"], repo: "game", branch: "design/freeze" });
  expect(made.invites).toMatchObject([{ to: "程序老李", from: "策划小王", text: DRAFT.invite, why: "管战斗和碰撞" }]);
  expect(await artist.coworks()).toEqual([]);
  await expect.poll(async () => (await studio!.api<CoworkJoin[]>("GET", "/api/cowork/joined")).map((j) => [j.coworkTitle, j.role, j.label]), { timeout: 30_000 }).toEqual([["冰冻", "lead", "冰冻改版 · 主控"]]);
  const joined = (await studio.api<CoworkJoin[]>("GET", "/api/cowork/joined"))[0]!;
  expect(joined.sessionId).not.toBe(session.id);
  expect((await studio.api<{ tasks: Task[] }>("GET", "/api/state")).tasks.some((t) => t.title === "协作：冰冻")).toBe(true);
  // The workbench went to the new 主控: its first message is the summary.
  const leadRow = page.getByTestId("thread").getByTestId("msg-origin").filter({ hasText: "开启了协作，让你当这一方的主控" });
  await expect(leadRow).toBeVisible({ timeout: 60_000 });
  await leadRow.getByTestId("msg-origin-toggle").click();
  await expect(leadRow.getByTestId("msg-origin-body")).toContainText(DRAFT.leadBrief);
  await leadRow.scrollIntoViewIfNeeded();
  await screenshot(app, "cowork", "C22-start-lead", page);

  // The AI that asked is told what was made and changed.
  await studio.api("POST", "/api/ui/open", { sessionId: session.id });
  const back = page.getByTestId("thread").getByTestId("msg-origin").filter({ hasText: "确认开启了协作" });
  await expect(back).toBeVisible({ timeout: 60_000 });
  await back.getByTestId("msg-origin-toggle").click();
  await expect(back.getByTestId("msg-origin-body")).toContainText("标题：「冰冻改版」→「冰冻」");
  await expect(back.getByTestId("msg-origin-body")).toContainText("没拉你建议的：美术小周");
  await back.scrollIntoViewIfNeeded();
  await screenshot(app, "cowork", "C23-start-told", page);

  // Again, cancelled: nothing is made, the AI is told.
  const opened2 = app.waitForEvent("window");
  await mcp(studio, page, session.id, "cowork_start", { ...DRAFT, title: "不开的协作" }, "弹出了「开启协作」窗口");
  const win2 = await opened2;
  await expect(win2.getByTestId("cstart-title")).toHaveValue("不开的协作", { timeout: 30_000 });
  const closed2 = win2.waitForEvent("close");
  await win2.getByTestId("cstart-cancel").click();
  await closed2;
  await expect(page.getByTestId("thread").getByTestId("msg-origin").filter({ hasText: "没有开启协作" })).toBeVisible({ timeout: 60_000 });
  expect((await coder.coworks()).map((c) => c.title)).toEqual(["冰冻"]);
  expect(await studio.api("GET", "/api/cowork/starts")).toEqual([]);
});

test("对方收到邀请: 开这一方的主控 shows the invite; the new 主控's first message has it and the 事项 waiting on the person", async () => {
  test.setTimeout(180_000);
  root = mkdtempSync(join(tmpdir(), "amo-cstart-e2e-"));
  store = new relay.RelayStore(join(root, "relay", "relay.db"));
  server = await relay.startRelayServer({ store, filesDir: join(root, "relay", "files"), host: "127.0.0.1", port: 0, name: "测试组" });
  const coderKey = store.register("程序老李", "pw-bbbb").key;
  const plannerKey = store.register("策划小王", "pw-aaaa").key;
  const planner = new relay.RelayClient(server.url, plannerKey);
  const home = join(root, "home");
  // This Studio is the coder's: the planner started the 协作 from their conversation and invited him.
  await account.saveAccount({ server: server.url, name: "程序老李", key: coderKey }, { env: { AMO_HOME: home } });
  const c = await planner.createCowork({ title: "冰冻", goal: "冰冻做成可配。", repo: "game", branch: "design/freeze", members: ["程序老李"], invites: [{ to: "程序老李", text: DRAFT.invite, why: "管战斗和碰撞" }] });
  await planner.openMatter(c.id, { title: "挡子弹要改哪", body: "冰冻挡子弹要改哪些地方？", side: "程序老李", waitingOn: [relay.personParty("程序老李")] });
  studio = await launchStudio({ env: { AMO_HOME: home } });
  const { page, app } = studio;
  await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  // 让我的主控接手 in his 中转 client: the same road as 在我的 Studio 里开这一方的主控.
  await studio.api("POST", "/api/ui/open", { sessionId: `cowork-lead-${c.id}` });
  const dialog = page.getByTestId("cowork-handoff-dialog");
  await expect(dialog.getByTestId("handoff-invite")).toContainText(`策划小王 拉你进来时说：${DRAFT.invite}`, { timeout: 30_000 });
  await expect(dialog.getByTestId("handoff-new")).toBeChecked();
  await expect(dialog).not.toContainText("正在读取");
  await screenshot(app, "cowork", "C24-invite-lead-ask", page);
  await darkShot(page, () => screenshot(app, "cowork", "C24-invite-lead-ask-dark", page));
  await dialog.getByTestId("handoff-accept").click();
  await expect(dialog).toHaveCount(0);
  const first = page.getByTestId("thread").getByTestId("msg-origin").filter({ hasText: "让你当这一方的主控" });
  await expect(first).toBeVisible({ timeout: 60_000 });
  await first.getByTestId("msg-origin-toggle").click();
  const body = first.getByTestId("msg-origin-body");
  await expect(body).toContainText(`策划小王 拉 程序老李 进来时说：${DRAFT.invite}`);
  await expect(body).toContainText("挂在 程序老李 名下、还开着的事项");
  await expect(body).toContainText("事项 1「挡子弹要改哪」");
  await first.scrollIntoViewIfNeeded();
  await screenshot(app, "cowork", "C25-invite-lead-landed", page);
  await expect.poll(async () => (await planner.cowork(c.id)).cowork.agents.map((a) => [a.owner, a.role]), { timeout: 30_000 }).toEqual([["程序老李", "lead"]]);
});

