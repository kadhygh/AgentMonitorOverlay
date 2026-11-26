import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { CoworkJoin, Session, Task, Workspace } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { launchStudio, screenshot, studioRoot, type Studio } from "../support/studio.js";

// 协作 (2026-11-23, plans/cowork.md 第 4 步): the planner brings a Studio session into a 协作 the coder started on AMO 中转 (a
// relay service started here, never the team server); its line shows how its AI stands there; the coder @-s it and the
// message comes into the conversation folded as the 协作's, with 在中转里打开; the AI answers there with cowork_post; the
// coder asks the planner in a 子会话, which the 中转 client hands to Studio (转到我的会话) and a session here takes.

const relay = (await import(pathToFileURL(join(studioRoot, "packages", "relay", "dist", "index.js")).href)) as typeof import("../../packages/relay/src/index.js");
const account = (await import(pathToFileURL(join(studioRoot, "packages", "account", "dist", "index.js")).href)) as typeof import("../../packages/account/src/index.js");

/** The same view in the dark theme (2026-11-26: the pickers are checked in both), then back. */
async function darkShot(page: Page, shoot: () => Promise<unknown>): Promise<void> {
  const before = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await shoot();
  await page.evaluate((t) => (t === null ? document.documentElement.removeAttribute("data-theme") : document.documentElement.setAttribute("data-theme", t)), before);
}

const lastCopied = (app: ElectronApplication) => app.evaluate(() => (globalThis as { __amoCopied?: string[] }).__amoCopied?.at(-1));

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

test("协作: 拉进协作, the AI's state, an @ folded into the conversation, cowork_post, 转到我的会话 (2026-11-23)", async () => {
  test.setTimeout(240_000);
  root = mkdtempSync(join(tmpdir(), "amo-cowork-e2e-"));
  store = new relay.RelayStore(join(root, "relay", "relay.db"));
  server = await relay.startRelayServer({ store, filesDir: join(root, "relay", "files"), host: "127.0.0.1", port: 0, name: "测试组" });
  const plannerKey = store.register("策划小王", "pw-aaaa").key;
  const coderKey = store.register("程序老李", "pw-bbbb").key;
  const coder = new relay.RelayClient(server.url, coderKey);
  const home = join(root, "home");
  await account.saveAccount({ server: server.url, name: "策划小王", key: plannerKey }, { env: { AMO_HOME: home } });
  const c = await coder.createCowork({ title: "射速调整", goal: "把射速上限做成可配，策划能在表里调。", repo: "game", branch: "feat/rate", members: ["策划小王"] });

  // The 中转 client this computer has open (its running.json): the 协作 line starts it; test mode only records that.
  const relayHome = join(root, "relay-home");
  mkdirSync(relayHome, { recursive: true });
  const relayExe = join(relayHome, "AMO 中转.exe");
  writeFileSync(relayExe, "");
  writeFileSync(join(relayHome, "running.json"), JSON.stringify({ pid: 1, exe: relayExe, startedAt: new Date().toISOString() }));
  studio = await launchStudio({ env: { AMO_HOME: home, AMO_RELAY_HOME: relayHome } });
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const { task, session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "射速文档", workspaceId: ws.id, firstSession: { profileId: "claude-mock", title: "射速文档", text: "先读一下设计文档。" } });
  await page.getByTestId("task-card").filter({ hasText: "射速文档" }).click();
  const transcript = page.getByTestId("thread");
  await expect(transcript).toContainText("先读一下设计文档。", { timeout: 60_000 });

  // 拉进协作… from the session's 更多 menu: the 协作 the planner is in, the name it goes by there.
  await page.getByTestId("session-more").click();
  await page.getByTestId("session-cowork").click();
  const dialog = page.getByTestId("cowork-join-dialog");
  // 先选方式，再选内容 (2026-11-26, 「gemini优化」第 4 条): two ways first; this side has no 主控 yet and no 事项 is open.
  await expect(dialog.getByTestId("cowork-how-lead")).toContainText("1 个协作可以当");
  await expect(dialog.getByTestId("cowork-how-worker")).toContainText("协作里还没有你这一方开着的事项");
  await expect(dialog.getByTestId("cowork-choice-row")).toHaveCount(0);
  await expect(dialog.getByTestId("cowork-join")).toBeDisabled();
  await screenshot(app, "cowork", "C1a-join-how", page);
  await dialog.getByTestId("cowork-how-lead").click();
  // The only 协作 it can lead is picked; the box searches by title, people, repo, branch.
  const choice = dialog.getByTestId("cowork-choice-row");
  await expect(choice).toContainText("射速调整");
  await expect(choice).toContainText("把射速上限做成可配");
  await expect(choice).toHaveAttribute("aria-selected", "true");
  await dialog.getByTestId("cowork-choice-search").fill("不相干");
  await expect(choice).toHaveCount(0);
  await dialog.getByTestId("cowork-choice-search").fill("feat/rate");
  await expect(choice).toHaveCount(1);
  await expect(dialog.getByTestId("cowork-label")).toHaveValue("射速文档");
  await expect(dialog).toContainText("别人看到的是「策划小王 的 AI · 射速文档」");
  await expect(dialog.getByTestId("cowork-join")).toHaveText("当主控");
  await screenshot(app, "cowork", "C1-join-dialog", page);
  await darkShot(page, () => screenshot(app, "cowork", "C1-join-dialog-dark", page));
  await dialog.getByTestId("cowork-join").click();
  await expect(dialog).toHaveCount(0);
  const line = page.getByTestId("cowork-line");
  await expect(line).toContainText("「射速调整」");
  await expect(line.getByTestId("cowork-state")).toHaveText("✓ 待命", { timeout: 30_000 });
  await expect(line.getByTestId("cowork-role")).toHaveText("主控");
  const mark = (await studio.api<CoworkJoin[]>("GET", "/api/cowork/joined"))[0]!.mark;
  await expect.poll(async () => (await coder.cowork(c.id)).cowork.agents.map((a) => [a.name, a.state]), { timeout: 30_000 }).toEqual([["策划小王 的 AI · 射速文档", "idle"]]);
  await screenshot(app, "cowork", "C2-line", page);

  // Again: the 协作 it is already in is folded under 「显示已加入 / 已结束的」, greyed when shown.
  await page.getByTestId("session-more").click();
  await page.getByTestId("session-cowork").click();
  await dialog.getByTestId("cowork-how-lead").click();
  await expect(dialog.getByTestId("cowork-how-lead")).toContainText("没有还缺主控的协作");
  await expect(choice).toHaveCount(0);
  await dialog.getByTestId("cowork-show-rest").click();
  await expect(choice).toContainText("射速调整（已经在里面）");
  await expect(choice).toBeDisabled();
  await screenshot(app, "cowork", "C1b-join-folded", page);
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toHaveCount(0);

  // 复制会话引用 and 复制编号 (2026-11-23): the lines to paste to an AI, the session's with the mark the 协作 knows it by.
  await page.getByTestId("session-more").click();
  await expect(page.getByTestId("session-copy-ref")).toHaveText("复制会话引用");
  await screenshot(app, "cowork", "C7-session-menu", page);
  await page.getByTestId("session-copy-ref").click();
  await expect.poll(() => lastCopied(app)).toBe(`Studio 会话「射速文档」 ${mark}（任务 ${task.id}）`);
  await expect(page.getByTestId("copied-ref")).toContainText(`已复制会话引用：Studio 会话「射速文档」 ${mark}`);
  await screenshot(app, "cowork", "C8-copied-session-ref", page);
  await page.getByTestId("task-copy-ref").click();
  await expect.poll(() => lastCopied(app)).toBe(`任务「射速文档」 ${task.id}`);
  await expect(page.getByTestId("copied-ref").last()).toContainText(`已复制任务编号：任务「射速文档」 ${task.id}`);

  // The line opens the 协作 in the 中转 client: the Host starts the open one with --open=cowork:<id>.
  const opened = page.waitForResponse((r) => r.url().includes("/api/cowork/open-in-relay"));
  await line.getByTestId("cowork-open").hover();
  await screenshot(app, "cowork", "C9-line-hover", page);
  await line.getByTestId("cowork-open").click();
  expect(await (await opened).json()).toMatchObject({ exe: relayExe, from: "running.json", args: [`--open=cowork:${c.id}`], dryRun: true });
  await expect(page.getByTestId("cowork-opened")).toContainText("正在 AMO 中转里打开协作「射速调整」");

  // Words in the composer: 等主人 (and the 协作 sees it).
  await page.getByLabel("输入消息").fill("我想想");
  await expect(line.getByTestId("cowork-state")).toHaveText("! 等主人", { timeout: 30_000 });
  await expect.poll(async () => (await coder.cowork(c.id)).cowork.agents[0]!.state, { timeout: 30_000 }).toBe("owner");
  await page.getByLabel("输入消息").fill("");
  await expect(line.getByTestId("cowork-state")).toHaveText("✓ 待命", { timeout: 30_000 });

  // The coder @-s it: one folded row, the 协作's, with what was said; 在中转里打开 opens that thread in the client.
  await coder.postCowork(c.id, { kind: "text", body: "上限放配置表 config/rate.json 行吗？", agentMentions: [mark] });
  const row = transcript.getByTestId("msg-origin").filter({ hasText: "程序老李 在群聊里 @ 了你（协作「射速调整」）" });
  await expect(row).toBeVisible({ timeout: 60_000 });
  await expect(row.getByTestId("msg-origin-brief")).toContainText("上限放配置表 config/rate.json 行吗？");
  await expect(row.getByTestId("msg-origin-brief")).not.toContainText("AMO Studio 从协作");
  await expect.poll(async () => (await coder.cowork(c.id)).deliveries.map((d) => d.state), { timeout: 30_000 }).toEqual(["delivered"]);
  await screenshot(app, "cowork", "C3-mention-folded", page);
  await row.getByTestId("msg-origin-toggle").click();
  await expect(row.getByTestId("msg-origin-body")).toContainText("cowork_post");
  await row.getByTestId("open-in-relay").click();
  await expect.poll(() => app.evaluate(() => (globalThis as { __amoRelayOpened?: Array<{ threadId: string }> }).__amoRelayOpened?.map((o) => o.threadId))).toEqual([c.id]);
  await row.scrollIntoViewIfNeeded();
  await screenshot(app, "cowork", "C4-mention-open", page);

  // Its answer, as the planner's AI, in the 群聊.
  await expect(line.getByTestId("cowork-state")).toHaveText("✓ 待命", { timeout: 60_000 });
  await studio.api("POST", `/api/sessions/${session.id}/messages`, { text: `[[mcp: cowork_post ${JSON.stringify({ body: "行，就放 config/rate.json。" })}]]` });
  await expect(transcript).toContainText("MOCK-MCP: 已发出", { timeout: 60_000 });
  await expect.poll(async () => (await coder.coworkFeed(c.id)).messages.find((m) => m.body.startsWith("行，"))?.via, { timeout: 30_000 }).toMatchObject({ kind: "ai", conv: mark });
  await expect.poll(async () => (await coder.cowork(c.id)).deliveries.map((d) => d.state)).toEqual(["replied"]);

  // 转到我的会话: the coder asks the planner in a 子会话; the 中转 client on this computer hands it to Studio (through
  // POST /api/ui/open, as a client that knows only that route does); a session here takes it.
  // 通用的选会话 (2026-11-26): another session to pick from, named with a line break (shown as its first line).
  await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "打包脚本", workspaceId: ws.id, firstSession: { profileId: "claude-mock", title: "改打包\n顺手看看签名" } });
  const asked = await coder.askCowork(c.id, { to: "策划小王", title: "射速曲线", body: "线性还是指数？" });
  await studio.api("POST", "/api/ui/open", { sessionId: `cowork-to-${asked.thread!.id}` });
  const handoff = page.getByTestId("cowork-handoff-dialog");
  await expect(handoff).toContainText("协作「射速调整」的子会话「射速曲线」（程序老李 问 策划小王）", { timeout: 30_000 });
  // 已有的会话 first, the newest picked; searched by words, or a pasted 复制会话引用 picks its session.
  await expect(handoff.getByTestId("handoff-existing")).toBeChecked();
  const rows = handoff.getByTestId("handoff-session-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("改打包");
  await expect(rows.first()).not.toContainText("顺手看看签名");
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  const search = handoff.getByTestId("handoff-session-search");
  await search.fill("射速 alpha");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("任务「射速文档」");
  await search.fill(`Studio 会话「射速文档」 ${mark}（任务 ${task.id}）`);
  await expect(handoff.getByTestId("handoff-session-note")).toHaveText("✓ 认出了会话引用：「射速文档」里的「射速文档」");
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute("aria-selected", "true");
  await expect(rows).toHaveAttribute("data-id", session.id);
  await screenshot(app, "cowork", "C5-handoff", page);
  await darkShot(page, () => screenshot(app, "cowork", "C5-handoff-dark", page));
  await handoff.getByTestId("handoff-accept").click();
  await expect(handoff).toHaveCount(0);
  const handed = transcript.getByTestId("msg-origin").filter({ hasText: "策划小王 把子会话「射速曲线」转给你（协作「射速调整」）" });
  await expect(handed).toBeVisible({ timeout: 60_000 });
  await expect(handed.getByTestId("msg-origin-brief")).toContainText("线性还是指数？");
  await handed.scrollIntoViewIfNeeded();
  await screenshot(app, "cowork", "C6-handed", page);

  // The 事项「射速曲线」 waits on the planner. Since 2026-11-25 nothing of it shows to the person in Focus (the user: 有要看的
  // 就还在 relay 里看): the 「待我处理」 row is gone; the 主控 line below still counts it for the AI.
  const toggle = page.getByRole("button", { name: /^Focus/ });
  const focusOpened = app.waitForEvent("window");
  await toggle.click();
  const focus = await focusOpened;
  await expect(focus.getByTestId("focus-needs")).toBeVisible({ timeout: 30_000 });
  await expect(focus.getByTestId("focus-pending")).toHaveCount(0);
  await toggle.click();

  // 现在看一遍: the 主控's patrol, now.
  await line.getByTestId("cowork-patrol").click();
  await expect(page.getByTestId("cowork-patrolled")).toBeVisible();

  // 改角色: 主控, or 执行 of the open 事项.
  await line.getByTestId("cowork-role-change").click();
  const roleDialog = page.getByTestId("cowork-role-dialog");
  await expect(roleDialog.getByTestId("cowork-role-lead")).toBeChecked();
  await roleDialog.getByTestId("cowork-role-worker").check();
  await expect(roleDialog.getByTestId("cowork-role-matter")).toContainText("事项 1「射速曲线」");
  await screenshot(app, "cowork", "C11-role-dialog", page);
  await roleDialog.getByRole("button", { name: "取消" }).click();
  await expect(roleDialog).toHaveCount(0);

  // 退出.
  await line.getByTestId("cowork-leave").click();
  await expect(page.getByTestId("cowork-bar")).toHaveCount(0);
  await expect.poll(async () => (await coder.cowork(c.id)).cowork.agents).toEqual([]);

  // 拉进协作, 接一件事项当执行 (2026-11-26): 「协作 › 事项」 of this side's open 事项; 事项 1 is the coder's (he asked
  // in it), so it is folded under 「显示对方那一方的事项」.
  await page.getByTestId("session-more").click();
  await page.getByTestId("session-cowork").click();
  await expect(dialog.getByTestId("cowork-how-worker")).toContainText("协作里还没有你这一方开着的事项");
  await dialog.getByTestId("cowork-how-worker").click();
  const matterRow = dialog.getByTestId("cowork-matter-row");
  await expect(matterRow).toHaveCount(0);
  await dialog.getByTestId("cowork-show-rest").click();
  await expect(matterRow).toContainText("事项 1「射速曲线」");
  await expect(matterRow).toContainText("协作「射速调整」");
  await expect(matterRow).toContainText("程序老李 那一方的");
  await dialog.getByTestId("cowork-matter-search").fill("射速曲线");
  await matterRow.click();
  await expect(matterRow).toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByTestId("cowork-join")).toHaveText("接事项 1");
  await screenshot(app, "cowork", "C10-join-worker", page);
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toHaveCount(0);

  // 在我的 Studio 里开这一方的主控 (2026-11-24): the 中转 client asks through POST /api/ui/open; a session here takes it
  // and is given the 协作 (goal, 已定的事, 事项). A new one by default (2026-11-26): 建在哪 and 新会话那一套.
  await studio.api("POST", "/api/ui/open", { sessionId: `cowork-lead-${c.id}` });
  const leadAsk = page.getByTestId("cowork-handoff-dialog");
  await expect(leadAsk).toContainText("在 Studio 里开「射速调整」这一方的主控", { timeout: 30_000 });
  await expect(leadAsk.getByTestId("handoff-new")).toBeChecked();
  await expect(leadAsk.getByTestId("place-new-task")).toHaveAttribute("aria-pressed", "true");
  await expect(leadAsk.getByTestId("place-task-title")).toHaveAttribute("placeholder", "任务名：可不填，就叫「协作：射速调整」");
  await expect(leadAsk.getByTestId("new-session-title")).toHaveAttribute("placeholder", "可不填：就叫「射速调整 · 主控」");
  await screenshot(app, "cowork", "C12-lead-ask", page);
  await darkShot(page, () => screenshot(app, "cowork", "C12-lead-ask-dark", page));
  // Or in a task here: a pasted task number picks it.
  await leadAsk.getByTestId("place-in-task").click();
  await leadAsk.getByTestId("place-task-search").fill(`任务「射速文档」 ${task.id}`);
  await expect(leadAsk.getByTestId("place-task-note")).toHaveText("✓ 认出了任务编号：「射速文档」");
  await expect(leadAsk.getByTestId("place-task-row")).toHaveAttribute("aria-selected", "true");
  await screenshot(app, "cowork", "C12a-lead-in-task", page);
  await leadAsk.getByTestId("place-new-task").click();
  await leadAsk.getByTestId("handoff-existing").check();
  await leadAsk.getByTestId("handoff-session-search").fill(mark);
  await expect(leadAsk.getByTestId("handoff-session-row")).toHaveAttribute("data-id", session.id);
  await leadAsk.getByTestId("handoff-accept").click();
  await expect(leadAsk).toHaveCount(0);
  const leadMsg = transcript.getByTestId("msg-origin").filter({ hasText: "让你当这一方的主控" });
  await expect(leadMsg).toBeVisible({ timeout: 60_000 });
  await expect(line.getByTestId("cowork-role")).toHaveText("主控", { timeout: 30_000 });
  await leadMsg.getByTestId("msg-origin-toggle").click();
  await expect(leadMsg.getByTestId("msg-origin-body")).toContainText("把射速上限做成可配");
  await leadMsg.scrollIntoViewIfNeeded();
  await screenshot(app, "cowork", "C13-lead-landed", page);
  await line.getByTestId("cowork-leave").click();
  await expect(page.getByTestId("cowork-bar")).toHaveCount(0);

  // A new 主控 in a new task, its name and a word for it (2026-11-26): the word goes with the 协作, not as a turn of its own.
  await studio.api("POST", "/api/ui/open", { sessionId: `cowork-lead-${c.id}` });
  await expect(leadAsk.getByTestId("handoff-new")).toBeChecked({ timeout: 30_000 });
  await leadAsk.getByTestId("place-task-title").fill("射速主控");
  await leadAsk.getByTestId("new-session-text").fill("先把射速表的列对一遍");
  await leadAsk.getByTestId("handoff-accept").click();
  await expect(leadAsk).toHaveCount(0);
  await expect.poll(async () => (await studio!.api<{ tasks: Task[] }>("GET", "/api/state")).tasks.find((t) => t.title === "射速主控")?.workspaceId, { timeout: 30_000 }).toBe(ws.id);
  await expect.poll(async () => (await studio!.api<CoworkJoin[]>("GET", "/api/cowork/joined")).map((j) => [j.label, j.role]), { timeout: 30_000 }).toEqual([["主控", "lead"]]);
  const newLead = page.getByTestId("thread").getByTestId("msg-origin").filter({ hasText: "让你当这一方的主控" });
  await expect(newLead).toBeVisible({ timeout: 60_000 });
  await newLead.getByTestId("msg-origin-toggle").click();
  await expect(newLead.getByTestId("msg-origin-body")).toContainText("策划小王 另外交代：先把射速表的列对一遍");
  await screenshot(app, "cowork", "C13b-new-lead-landed", page);
});

// 2026-11-26 (plans/cowork.md「11-26 定」a b): a 主控 asking its own person at a 闸门 no longer opens a 「等人确认」 事项 in 中转
// (in 「gemini优化」 those kept pinging dhy while he had answered in Studio): it is the question card in the session; the
// person answers there and Studio records the answer in the 协作 (the 事项 it is about, the gate, confirmed by them). The
// merge gate's card lists this side's AI answers of its own judgement, which no longer ping the person one by one.
test("协作: a 闸门 to my own person is the question card in the session; its answer is recorded in the 协作; inferred answers ping nobody", async () => {
  test.setTimeout(240_000);
  root = mkdtempSync(join(tmpdir(), "amo-cowork-e2e-"));
  store = new relay.RelayStore(join(root, "relay", "relay.db"));
  server = await relay.startRelayServer({ store, filesDir: join(root, "relay", "files"), host: "127.0.0.1", port: 0, name: "测试组" });
  const plannerKey = store.register("策划小王", "pw-aaaa").key;
  const coderKey = store.register("程序老李", "pw-bbbb").key;
  const coder = new relay.RelayClient(server.url, coderKey);
  const planner = new relay.RelayClient(server.url, plannerKey);
  const home = join(root, "home");
  await account.saveAccount({ server: server.url, name: "策划小王", key: plannerKey }, { env: { AMO_HOME: home } });
  const c = await coder.createCowork({ title: "射速调整", goal: "把射速上限做成可配。", repo: "game", branch: "feat/rate", members: ["策划小王"] });
  studio = await launchStudio({ env: { AMO_HOME: home } });
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const { session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "射速文档", workspaceId: ws.id, firstSession: { profileId: "claude-mock", title: "射速文档", text: "先读一下设计文档。" } });
  await page.getByTestId("task-card").filter({ hasText: "射速文档" }).click();
  const transcript = page.getByTestId("thread");
  await expect(transcript).toContainText("先读一下设计文档。", { timeout: 60_000 });
  const joined = await studio.api<CoworkJoin>("POST", "/api/cowork/join", { sessionId: session.id, coworkId: c.id, role: "lead" });
  await expect(page.getByTestId("cowork-line").getByTestId("cowork-role")).toHaveText("主控", { timeout: 30_000 });
  const m = (await coder.openMatter(c.id, { title: "冰冻挡不挡", body: "冰冻的敌人挡不挡子弹？", waitingOn: [`agent:${joined.mark}`] })).matter;
  const mcp = async (tool: string, args: Record<string, unknown>, done: string) => {
    await expect(page.getByTestId("cowork-line").getByTestId("cowork-state")).toHaveText("✓ 待命", { timeout: 60_000 });
    await studio!.api("POST", `/api/sessions/${session.id}/messages`, { text: `[[mcp: ${tool} ${JSON.stringify(args)}]]` });
    await expect(transcript).toContainText(done, { timeout: 60_000 });
  };

  // Its own judgement, answering the coder's 事项: marked so, nobody asked to look.
  await mcp("cowork_post", { threadId: "事项 1", body: "我看挡：冰冻算实体", basis: "inferred" }, "MOCK-MCP: 已发出");
  await expect.poll(async () => (await coder.messages(m.id)).messages.some((x) => x.body === "我看挡：冰冻算实体"), { timeout: 30_000 }).toBe(true);
  const judged = (await coder.messages(m.id)).messages.find((x) => x.body === "我看挡：冰冻算实体")!;
  expect(judged.basis).toEqual({ kind: "inferred", person: "策划小王" });
  expect(judged.notice).toBeUndefined();
  expect((await planner.coworkPending({ coworkId: c.id })).lists.flatMap((l) => l.items)).toEqual([]);

  // The merge gate, asked of the planner: the question card here, with that answer listed; nothing opened in the 协作.
  await mcp("cowork_ask", { to: "策划小王", gate: "master", matter: "事项 1", title: "等策划小王确认：合进 master", body: "feat/rate 合进 master，射速上限读 config/rate.json。" }, "弹出了确认卡片");
  const card = page.getByTestId("question-popup").getByTestId("question-card");
  await expect(card).toContainText("等策划小王确认：合进 master", { timeout: 30_000 });
  await expect(card.locator(".qc-eyebrow")).toHaveText("协作「射速调整」· 推送或合并到 master");
  await expect(card.getByTestId("question-origin")).toHaveText("答了会记回协作的事项 1");
  await expect(card).toContainText(`#${judged.seq}（事项 1） 我看挡：冰冻算实体`);
  // The list is under the title as plain lines, not run into the bold title (2026-11-26).
  await expect(card.getByTestId("question-detail")).toContainText(`\n- #${judged.seq}（事项 1）`, { useInnerText: true });
  await expect(card.locator(".qc-title")).not.toContainText("我看挡");
  expect((await coder.cowork(c.id)).cowork.matters!.map((x) => x.kind)).toEqual(["work"]);
  expect((await planner.coworkPending({ coworkId: c.id })).lists.flatMap((l) => l.items)).toEqual([]);
  await screenshot(app, "cowork", "C14-gate-card", page);

  // Answered: back into the conversation, and recorded in 事项 1 as the planner's word on the gate.
  await card.getByRole("radio", { name: "确认", exact: true }).click();
  await card.getByRole("button", { name: "提交", exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(transcript).toContainText("针对协作「射速调整」的确认「等策划小王确认：合进 master」（推送或合并到 master），我的回答：确认", { timeout: 30_000 });
  await expect.poll(async () => (await coder.messages(m.id)).messages.find((x) => x.gate === "master")?.body ?? "", { timeout: 30_000 }).toContain("策划小王 在 Studio 会话里确认了：等策划小王确认：合进 master");
  const record = (await coder.messages(m.id)).messages.find((x) => x.gate === "master")!;
  expect(record.body).toContain("原话：确认");
  expect(record.basis).toMatchObject({ kind: "confirmed", person: "策划小王" });
  expect(record.via).toMatchObject({ kind: "ai", conv: joined.mark });
  await screenshot(app, "cowork", "C15-gate-answered", page);
});

// 2026-11-26 (plans/cowork.md「这一批怎么做」2 问人): a 主控 asks its own person without a 闸门 — several things on one
// card, each with its options, the one it recommends, 不答会怎样 and the background folded away; while the card is open the
// 事项 it is about shows 在等 the person himself (not pinged in 中转: he is asked here), and the answers, one per question,
// are recorded there as his word, which clears the wait.
test("协作: cowork_ask without a gate is a card of several questions for my own person; 在等 him until answered", async () => {
  test.setTimeout(240_000);
  root = mkdtempSync(join(tmpdir(), "amo-cowork-e2e-"));
  store = new relay.RelayStore(join(root, "relay", "relay.db"));
  server = await relay.startRelayServer({ store, filesDir: join(root, "relay", "files"), host: "127.0.0.1", port: 0, name: "测试组" });
  const plannerKey = store.register("策划小王", "pw-aaaa").key;
  const coderKey = store.register("程序老李", "pw-bbbb").key;
  const coder = new relay.RelayClient(server.url, coderKey);
  const planner = new relay.RelayClient(server.url, plannerKey);
  const home = join(root, "home");
  await account.saveAccount({ server: server.url, name: "策划小王", key: plannerKey }, { env: { AMO_HOME: home } });
  const c = await coder.createCowork({ title: "射速调整", goal: "把射速上限做成可配。", repo: "game", branch: "feat/rate", members: ["策划小王"] });
  studio = await launchStudio({ env: { AMO_HOME: home } });
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const { session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "射速文档", workspaceId: ws.id, firstSession: { profileId: "claude-mock", title: "射速文档", text: "先读一下设计文档。" } });
  await page.getByTestId("task-card").filter({ hasText: "射速文档" }).click();
  const transcript = page.getByTestId("thread");
  await expect(transcript).toContainText("先读一下设计文档。", { timeout: 60_000 });
  const joined = await studio.api<CoworkJoin>("POST", "/api/cowork/join", { sessionId: session.id, coworkId: c.id, role: "lead" });
  await expect(page.getByTestId("cowork-line").getByTestId("cowork-role")).toHaveText("主控", { timeout: 30_000 });
  const m = (await coder.openMatter(c.id, { title: "冰冻效果", body: "冰冻的敌人挡不挡子弹、冻几秒？", waitingOn: [`agent:${joined.mark}`] })).matter;
  const mcp = async (tool: string, args: Record<string, unknown>, done: string) => {
    await expect(page.getByTestId("cowork-line").getByTestId("cowork-state")).toHaveText("✓ 待命", { timeout: 60_000 });
    await studio!.api("POST", `/api/sessions/${session.id}/messages`, { text: `[[mcp: ${tool} ${JSON.stringify(args)}]]` });
    await expect(transcript).toContainText(done, { timeout: 60_000 });
  };
  const matter = async () => (await coder.cowork(c.id)).cowork.matters!.find((x) => x.id === m.id)!;

  await mcp(
    "cowork_ask",
    {
      to: "策划小王",
      matter: "事项 1",
      title: "冰冻的两件事",
      questions: [
        { text: "冰冻的敌人挡不挡子弹？", options: ["挡", "不挡"], recommend: "挡", ifNoAnswer: "先按挡做，以后改要动碰撞层", detail: "冰冻现在算实体，子弹打上去会停；不挡的话要给冰冻单开一层。" },
        { text: "冰冻持续几秒？", options: ["2 秒", "3 秒"] },
      ],
    },
    "弹出了问题卡片",
  );
  const card = page.getByTestId("question-popup").getByTestId("question-card");
  await expect(card).toContainText("冰冻的敌人挡不挡子弹？", { timeout: 30_000 });
  await expect(card.locator(".qc-eyebrow")).toHaveText("协作「射速调整」· 冰冻的两件事");
  await expect(card.getByTestId("question-origin")).toHaveText("答了会记回协作的事项 1");
  await expect(card.locator(".qc-progress")).toHaveText("1 / 2");
  await expect(card.getByRole("radio", { name: /^挡\s*推荐$/ })).toBeVisible();
  await expect(card.getByTestId("question-ifnot")).toHaveText("不答会怎样 先按挡做，以后改要动碰撞层");
  await expect(card.getByTestId("question-background")).toHaveCount(0);
  await card.getByRole("button", { name: "背景 ▾" }).click();
  await expect(card.getByTestId("question-background")).toHaveText("冰冻现在算实体，子弹打上去会停；不挡的话要给冰冻单开一层。");

  // While it is open: the 事项 waits on the planner himself, asked here, so 中转 does not list it for him.
  await expect.poll(async () => (await matter()).waitingWhy?.reason, { timeout: 30_000 }).toBe("studio");
  expect((await matter()).waitingOn).toContain("person:策划小王");
  expect((await planner.coworkPending({ coworkId: c.id })).lists.flatMap((l) => l.items)).toEqual([]);
  await screenshot(app, "cowork", "C21-ask-card", page);
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await screenshot(app, "cowork", "C21-ask-card-dark", page);
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));

  // One by an option (moves on by itself), the other in his own words.
  await card.getByRole("radio", { name: /^挡/ }).click();
  await expect(card.locator(".qc-progress")).toHaveText("2 / 2");
  await expect(card.getByTestId("question-ifnot")).toHaveCount(0);
  await card.getByPlaceholder("其他：写下你的答案").fill("2.5 秒，Boss 减半");
  await card.getByRole("button", { name: "提交", exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(transcript).toContainText("针对协作「射速调整」的提问「冰冻的两件事」（提问），我的回答：", { timeout: 30_000 });
  await expect(transcript).toContainText("冰冻持续几秒？：2.5 秒，Boss 减半");

  // Recorded in 事项 1 as his word, one line per question; the wait on him is gone.
  await expect.poll(async () => (await coder.messages(m.id)).messages.find((x) => x.body.startsWith("策划小王 在 Studio 会话里回答了"))?.body ?? "", { timeout: 30_000 }).toContain("1. 冰冻的敌人挡不挡子弹？ → 挡\n2. 冰冻持续几秒？ → 2.5 秒，Boss 减半");
  const record = (await coder.messages(m.id)).messages.find((x) => x.body.startsWith("策划小王 在 Studio 会话里回答了"))!;
  expect(record.body).toContain("冰冻的两件事（提问，");
  expect(record.basis).toMatchObject({ kind: "confirmed", person: "策划小王" });
  expect(record.gate).toBeUndefined();
  await expect.poll(async () => (await matter()).waitingOn.includes("person:策划小王"), { timeout: 30_000 }).toBe(false);
  expect((await matter()).waitingWhy?.reason).not.toBe("studio");
  await screenshot(app, "cowork", "C21-ask-answered", page);
});

// 2026-11-27 (plans/cowork.md「11-27 用下来要改的」1, the user: 「提问卡片允许 AI 撤回或者修改…或者给人家个按钮点击拒绝并且说出
// 缘由」): the 主控 changes its card (改过; what he wrote for a question still asked stays), he 不答了 with a reason (it comes
// back into the conversation and is recorded in the 事项, the wait gone), and another card it takes back (gone from the
// screen, a line in the 事项, the wait gone).
test("协作: my own person's card — the AI changes it (改过), he 不答了 with a reason, the AI takes another back", async () => {
  test.setTimeout(240_000);
  root = mkdtempSync(join(tmpdir(), "amo-cowork-e2e-"));
  store = new relay.RelayStore(join(root, "relay", "relay.db"));
  server = await relay.startRelayServer({ store, filesDir: join(root, "relay", "files"), host: "127.0.0.1", port: 0, name: "测试组" });
  const plannerKey = store.register("策划小王", "pw-aaaa").key;
  const coderKey = store.register("程序老李", "pw-bbbb").key;
  const coder = new relay.RelayClient(server.url, coderKey);
  const home = join(root, "home");
  await account.saveAccount({ server: server.url, name: "策划小王", key: plannerKey }, { env: { AMO_HOME: home } });
  const c = await coder.createCowork({ title: "射速调整", goal: "把射速上限做成可配。", repo: "game", branch: "feat/rate", members: ["策划小王"] });
  studio = await launchStudio({ env: { AMO_HOME: home } });
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const { session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "射速文档", workspaceId: ws.id, firstSession: { profileId: "claude-mock", title: "射速文档", text: "先读一下设计文档。" } });
  await page.getByTestId("task-card").filter({ hasText: "射速文档" }).click();
  const transcript = page.getByTestId("thread");
  await expect(transcript).toContainText("先读一下设计文档。", { timeout: 60_000 });
  const joined = await studio.api<CoworkJoin>("POST", "/api/cowork/join", { sessionId: session.id, coworkId: c.id, role: "lead" });
  await expect(page.getByTestId("cowork-line").getByTestId("cowork-role")).toHaveText("主控", { timeout: 30_000 });
  const m = (await coder.openMatter(c.id, { title: "冰冻效果", body: "冰冻的敌人挡不挡子弹、冻几秒？", waitingOn: [`agent:${joined.mark}`] })).matter;
  const mcp = async (tool: string, args: Record<string, unknown>, done: string) => {
    await expect(page.getByTestId("cowork-line").getByTestId("cowork-state")).toHaveText("✓ 待命", { timeout: 60_000 });
    await studio!.api("POST", `/api/sessions/${session.id}/messages`, { text: `[[mcp: ${tool} ${JSON.stringify(args)}]]` });
    await expect(transcript).toContainText(done, { timeout: 60_000 });
  };
  const matter = async () => (await coder.cowork(c.id)).cowork.matters!.find((x) => x.id === m.id)!;
  const open = () => studio!.api<Array<{ id: string; editedAt?: string }>>("GET", "/api/decisions?state=open");

  await mcp("cowork_ask", { to: "策划小王", matter: "事项 1", title: "冰冻的两件事", questions: [{ text: "冰冻的敌人挡不挡子弹？", options: ["挡", "不挡"] }, { text: "冰冻持续几秒？", options: ["2 秒", "3 秒"] }] }, "弹出了问题卡片");
  const card = page.getByTestId("question-popup").getByTestId("question-card");
  await expect(card).toContainText("冰冻的敌人挡不挡子弹？", { timeout: 30_000 });
  // He writes his answer to the second one, then the AI changes the first.
  await card.locator(".qc-pager").getByRole("button", { name: "下一题" }).click();
  await card.getByPlaceholder("其他：写下你的答案").fill("2.5 秒");
  const [d] = await open();
  await mcp("cowork_ask", { edit: d!.id, questions: [{ text: "冰冻的敌人被子弹打碎吗？", options: ["打碎", "不碎"] }, { text: "冰冻持续几秒？", options: ["2 秒", "3 秒"] }] }, "改好了给 策划小王 的卡片");
  // Still on the page he was on, what he wrote there kept; the changed question on the first page.
  await expect(card.getByTestId("question-edited")).toHaveText("改过", { timeout: 30_000 });
  await expect(card.getByRole("heading")).toHaveText("冰冻持续几秒？");
  await expect(card.getByPlaceholder("其他：写下你的答案")).toHaveValue("2.5 秒");
  await card.locator(".qc-pager").getByRole("button", { name: "上一题" }).click();
  await expect(card.getByRole("heading")).toHaveText("冰冻的敌人被子弹打碎吗？");
  expect((await open()).map((x) => [x.id, !!x.editedAt])).toEqual([[d!.id, true]]);
  await screenshot(app, "cowork", "C22-ask-edited", page);

  // 不答了 with a reason: into the conversation, recorded in 事项 1 as his word, the wait gone.
  await card.getByRole("button", { name: "不答了…" }).click();
  await card.getByLabel("不答的原因").fill("不归我定，问美术");
  await screenshot(app, "cowork", "C22-ask-decline", page);
  await darkShot(page, () => screenshot(app, "cowork", "C22-ask-decline-dark", page));
  await card.getByRole("button", { name: "确定不答" }).click();
  await expect(card).toHaveCount(0);
  await expect(transcript).toContainText("我没答：不归我定，问美术", { timeout: 30_000 });
  await expect.poll(async () => (await coder.messages(m.id)).messages.find((x) => x.body.startsWith("策划小王 在 Studio 会话里没答"))?.body ?? "", { timeout: 30_000 }).toMatch(/^策划小王 在 Studio 会话里没答：冰冻的两件事（提问，.+）\n原因：不归我定，问美术$/);
  await expect.poll(async () => (await matter()).waitingOn.includes("person:策划小王"), { timeout: 30_000 }).toBe(false);

  // Another card, taken back by the AI: gone from the screen, a line in 事项 1, the wait gone.
  await mcp("cowork_ask", { to: "策划小王", matter: "事项 1", title: "冰冻要不要音效", questions: [{ text: "冰冻要不要音效？", options: ["要", "不要"] }] }, "弹出了问题卡片");
  await expect(card).toContainText("冰冻要不要音效？", { timeout: 30_000 });
  await expect.poll(async () => (await matter()).waitingWhy?.reason, { timeout: 30_000 }).toBe("studio");
  const [d2] = await open();
  await mcp("cowork_ask", { withdraw: d2!.id }, "撤回了给 策划小王 的卡片");
  await expect(card).toHaveCount(0, { timeout: 30_000 });
  expect(await open()).toEqual([]);
  await expect.poll(async () => (await coder.messages(m.id)).messages.at(-1)?.body ?? "", { timeout: 30_000 }).toBe("撤回了在 Studio 里问 策划小王 的问题「冰冻要不要音效」");
  await expect.poll(async () => (await matter()).waitingOn.includes("person:策划小王"), { timeout: 30_000 }).toBe(false);
});
