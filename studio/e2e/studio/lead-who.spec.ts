// AMO Studio — e2e of who a message in a 领队's conversation is from (R5-8, 2026-12-09).
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { DeskInfo, DeskSquads, Session, SessionItem, StateSnapshot, Task, Workspace } from "@amo-studio/protocol";
import { selectAndRelease } from "../support/selection.js";
import { clickClosing, launchStudio, screenshot, turnOver, type Studio } from "../support/studio.js";

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

const dark = async (page: Page, shoot: () => Promise<unknown>) => {
  const before = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await page.waitForTimeout(200);
  await shoot();
  await page.evaluate((t) => (t === null ? document.documentElement.removeAttribute("data-theme") : document.documentElement.setAttribute("data-theme", t)), before);
};

/** A Studio with 工作台 on and a 小队 whose 领队 is in no task, and what drives it: the mock's models call the tools they are told to. */
async function withSquad() {
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const s = (studio = await launchStudio({ root, home: "list", env: { AMO_STUDIO_DESK_DIR: join(root, "AMO 工作台") } }));
  const alpha = await s.api<Workspace>("POST", "/api/workspaces", { path: s.workspace("alpha") });
  await s.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  const info = await s.api<DeskInfo>("POST", "/api/desk/setup");
  const { task: deskTask } = await s.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "工作台主控", workspaceId: info.workspaceId, firstSession: { profileId: "codex-mock", text: "你好" } });
  await s.api("POST", "/api/desk/task", { taskId: deskTask.id });
  const { squad, session: lead } = await s.api<{ squad: { id: string }; session: Session }>("POST", "/api/desk/squads", { template: "AMO 维护", workspaceId: alpha.id, session: { profileId: "codex-mock", text: "管 AMO 的维护" } });
  const session = async (id: string) => (await s.api<StateSnapshot>("GET", "/api/state")).sessions.find((x) => x.id === id)!;
  const idle = (id: string) => expect.poll(async () => (await session(id)).status, { timeout: 45_000 }).toBe("idle");
  const people = async () => (await s.api<DeskSquads>("GET", "/api/desk/squads")).squads.find((q) => q.id === squad.id)!.sessions;
  const who = async (item: string) => (await people()).find((p) => p.item === item)!;
  const send = (id: string, text: string) => s.api("POST", `/api/sessions/${id}/messages`, { text });
  const items = async (id: string) => await s.api<SessionItem[]>("GET", `/api/sessions/${id}/items`);
  const texts = async (id: string) => (await items(id)).flatMap((i) => (i.type === "user" ? [i.text] : []));
  const tool = async (id: string, name: string, args: Record<string, unknown>) => {
    await idle(id);
    await send(id, `[[mcp: ${name} ${JSON.stringify(args)}]]`);
  };
  const member = async (item: string, text: string, more: Record<string, unknown> = {}) => {
    await tool(lead.id, "desk_session_start", { text, item, title: `${item.split(" ")[0]} 的会话`, ...more });
    await expect.poll(async () => !!(await who(item)), { timeout: 45_000 }).toBe(true);
    return (await who(item)).sessionId;
  };
  return { s, squad, lead, alpha, idle, who, send, items, texts, tool, member };
}

test("领队的对话: whose a 队员's message is, and the card an answer was to, with a way to the 队员", async () => {
  test.setTimeout(300_000);
  const { s, squad, lead, idle, tool, member, texts } = await withSquad();
  const { page, app } = s;
  const squadPage = page.getByTestId("squad-page");
  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).getByText("AMO 维护").first().click();
  await expect(squadPage.getByTestId("msg-agent").last()).toContainText("MOCK", { timeout: 60_000 });
  const r1 = await member("R1 · 列表的筛选", "先看看");
  const r2 = await member("R2 · 旧数据迁移", "先看看");
  await idle(r1);
  await idle(r2);
  const thread = squadPage.getByTestId("thread");
  const dock = squadPage.getByTestId("lead-dock");

  // The 领队's card names a 队员's work: open, that name opens the 队员.
  await tool(lead.id, "decision_request", { question: "R1 先修列表还是筛选？", options: ["列表", "筛选"], recommend: "筛选", item: "R1 · 列表的筛选" });
  await expect(dock.getByTestId("lead-ask")).toHaveCount(1, { timeout: 30_000 });
  await expect(dock.getByTestId("lead-ask-who")).toHaveText("R1 · 列表的筛选 ›");
  await idle(lead.id);
  await dock.getByTestId("lead-opt").last().click();
  await expect.poll(async () => (await texts(lead.id)).some((t) => t.includes("我的决定：筛选")), { timeout: 30_000 }).toBe(true);
  // The answer in the chat: whose card, about which work; what the model read is as it was.
  const answer = thread.locator('[data-testid="msg-origin"][data-via="answer"]');
  await expect(answer).toContainText("你的回答 · 「R1 先修列表还是筛选？」", { timeout: 30_000 });
  await expect(answer.getByTestId("msg-origin-who")).toHaveText("R1 · 列表的筛选 ›");
  await expect(answer.getByTestId("msg-origin-brief")).not.toContainText("【回答");
  expect((await texts(lead.id)).find((t) => t.includes("我的决定：筛选"))).toMatch(/^【回答 #\d+ · 事项 \d+「.*】来自我（人）：/);
  await idle(lead.id);

  await tool(r1, "mailbox_send", { toSessionId: lead.id, text: "列表改完了，筛选要不要连旧的一起改？" });
  await expect.poll(async () => (await texts(lead.id)).some((t) => t.includes("筛选要不要连旧的")), { timeout: 30_000 }).toBe(true);
  await idle(lead.id);
  await tool(r2, "handoff_submit", { summary: "迁移脚本写好了，旧数据转了 3 万行。" });
  await expect.poll(async () => (await texts(lead.id)).some((t) => t.includes("3 万行")), { timeout: 30_000 }).toBe(true);
  await idle(lead.id);
  // A 队员's own card: its name opens it too.
  await tool(r2, "decision_request", { question: "旧表要不要留一个月再删？", options: ["留", "不留"], recommend: "留" });
  await expect(dock.getByTestId("lead-ask")).toHaveCount(1, { timeout: 30_000 });
  await expect(dock.getByTestId("lead-ask-who")).toHaveText("R2 · 旧数据迁移 ›");
  await screenshot(app, "studio", "lead-who-chat", page);
  await dark(page, () => screenshot(app, "studio", "lead-who-chat-dark", page));

  // 全部按时间看: each 队员's message under its name, as the 小队 names it, with what kind it is and its number.
  const feed = squadPage.getByTestId("lead-feed");
  await feed.getByTestId("lead-feed-all").click();
  const mail = thread.locator(`[data-testid="msg-origin"][data-from="${r1}"]`);
  await expect(mail).toContainText("队员");
  await expect(mail.getByTestId("msg-origin-who")).toHaveText("R1 · 列表的筛选 ›");
  await expect(mail).toContainText(/留言 #\d+/);
  await expect(mail.getByTestId("msg-origin-brief")).toHaveText("列表改完了，筛选要不要连旧的一起改？");
  const report = thread.locator(`[data-testid="msg-origin"][data-from="${r2}"]`);
  await expect(report.getByTestId("msg-origin-who")).toHaveText("R2 · 旧数据迁移 ›");
  await expect(report).toContainText(/结果 #\d+/);
  await expect(report.getByTestId("msg-origin-brief")).not.toContainText("【结果");
  await expect(report.getByTestId("msg-origin-brief")).not.toContainText("session_send");
  await report.scrollIntoViewIfNeeded();
  await screenshot(app, "studio", "lead-who-all", page);
  await dark(page, () => screenshot(app, "studio", "lead-who-all-dark", page));
  // The whole text still has what the model read.
  await report.getByTestId("msg-origin-toggle").click();
  await expect(report.getByTestId("msg-origin-body")).toContainText("【结果 #");

  // Its name goes to the 队员, on the 小队's page.
  await mail.getByTestId("msg-origin-who").click();
  await expect(squadPage.getByTestId("thread-head")).toContainText("R1 · 列表的筛选");

  // A 队员's card answered: the 领队 is not woken, and its 小队动态 row has it.
  await squadPage.getByTestId("squad-row").first().click();
  const told = (await texts(lead.id)).length;
  await dock.getByTestId("lead-opt").first().click();
  await expect.poll(async () => (await texts(r2)).some((t) => t.includes("我的决定：留")), { timeout: 30_000 }).toBe(true);
  expect((await texts(lead.id)).length).toBe(told);
  await feed.getByTestId("lead-feed-toggle").click();
  const row = feed.getByTestId("lead-feed-row").filter({ hasText: "R2 · 旧数据迁移" });
  await row.locator(".lead-feed-head").click();
  await expect(row.locator('[data-kind="answered"]')).toContainText("你回答了它的问题");
  await expect(row.locator('[data-kind="answered"]')).toContainText("旧表要不要留一个月再删？");
  await expect(row.locator('[data-kind="wrote"]').first()).toContainText(/R2 · 旧数据迁移 结果 #\d+/);
  await screenshot(app, "studio", "lead-who-feed", page);
  await dark(page, () => screenshot(app, "studio", "lead-who-feed-dark", page));
});
