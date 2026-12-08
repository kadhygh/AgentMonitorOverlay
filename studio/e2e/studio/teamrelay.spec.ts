import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import type { DeskInfo, DeskSquads, Session, SessionItem, StateSnapshot, Task, TeamSend, Workspace } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { launchStudio, screenshot, studioRoot, type Studio } from "../support/studio.js";

// 会话里用中转 (2026-10-30, plans/done/relay-in-sessions.md): a session asks someone on the team through AMO 中转; the person
// confirms it (Focus, the task page); it goes as them (AI 代发); the other person replies in 中转 and the reply comes back
// into the session by itself. Against a relay service started here on a free port — never the team server — with an
// AMO_HOME logged in as the AMO platform would.

const relay = (await import(pathToFileURL(join(studioRoot, "packages", "relay", "dist", "index.js")).href)) as typeof import("../../packages/relay/src/index.js");
const account = (await import(pathToFileURL(join(studioRoot, "packages", "account", "dist", "index.js")).href)) as typeof import("../../packages/account/src/index.js");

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

test("会话里用中转: the session asks 程序老李, the person sends it, the reply comes back into the session (2026-10-30)", async () => {
  test.setTimeout(180_000);
  root = mkdtempSync(join(tmpdir(), "amo-teamrelay-e2e-"));
  store = new relay.RelayStore(join(root, "relay", "relay.db"));
  server = await relay.startRelayServer({ store, filesDir: join(root, "relay", "files"), host: "127.0.0.1", port: 0, name: "测试组" });
  const plannerKey = store.register("策划小王", "pw-aaaa").key;
  const coderKey = store.register("程序老李", "pw-bbbb").key;
  const coder = new relay.RelayClient(server.url, coderKey);
  const home = join(root, "home");
  await account.saveAccount({ server: server.url, name: "策划小王", key: plannerKey }, { env: { AMO_HOME: home } });

  studio = await launchStudio({ env: { AMO_HOME: home } });
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const ask = { to: "程序老李", title: "背包上限存哪", body: "打算把上限写死在客户端常量里，每升 10 级 +5 格。", questions: [{ text: "上限放哪", options: ["客户端常量", "服务端配置表"] }] };
  const { session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", {
    title: "背包扩容",
    workspaceId: ws.id,
    // No session has 中转 by default (AMO MCP 瘦身, 2026-11-26): it loads it, as the instructions say, then asks.
    firstSession: { profileId: "claude-mock", text: `[[mcp: amo_tools {"load":["team"]}]]` },
  });
  await expect.poll(async () => (await studio!.api<SessionItem[]>("GET", `/api/sessions/${session.id}/items`)).filter((i) => i.type === "agent" && !i.streaming).length, { timeout: 60_000 }).toBe(1);
  await studio.api("POST", `/api/sessions/${session.id}/messages`, { text: `[[mcp: team_ask ${JSON.stringify(ask)}]]` });
  await expect.poll(async () => (await studio!.api<TeamSend[]>("GET", "/api/teamrelay/sends")).map((s) => s.state), { timeout: 60_000 }).toEqual(["pending"]);
  // Nothing went out before the person said so.
  expect(await coder.threads()).toEqual([]);

  // Focus shows it, answerable in place.
  const opened = app.waitForEvent("window");
  await page.getByRole("button", { name: /^Focus/ }).click();
  const focus = await opened;
  await expect(focus.getByTestId("focus-teamsend")).toContainText("AI 想找 程序老李 确认", { timeout: 30_000 });
  await expect(focus.getByTestId("focus-teamsend")).toContainText("背包扩容");

  // The task's page too, with what it says and asks; 发送 sends it as the person, marked as their AI's.
  await page.getByTestId("task-card").filter({ hasText: "背包扩容" }).click();
  const banner = page.getByTestId("teamsend-banner");
  await expect(banner.getByTestId("teamsend-card")).toContainText("上限放哪（客户端常量 / 服务端配置表）");
  await screenshot(app, "teamrelay", "T1-confirm", page);
  await banner.getByTestId("teamsend-send").click();
  await expect(banner.getByTestId("teamsend-card")).toHaveCount(0);
  await expect(focus.getByTestId("focus-teamsend")).toHaveCount(0);
  await expect.poll(async () => (await coder.threads()).length).toBe(1);
  const [thread] = await coder.threads();
  expect(thread!.request).toMatchObject({ from: "策划小王", to: "程序老李", byAi: true });
  expect(thread!.last?.via).toMatchObject({ kind: "ai", client: "AMO Studio" });

  // Whom it waits on: on the task's page and its card.
  await expect(banner.getByTestId("team-wait")).toContainText("等 程序老李 回复（中转）");
  // 在中转里打开 (2026-11-05): starts the relay client with --open-thread (recorded here, nothing started).
  await screenshot(app, "teamrelay", "T1b-waiting-open-in-relay", page);
  await banner.getByTestId("team-wait").getByTestId("open-in-relay").click();
  await expect.poll(() => app.evaluate(() => (globalThis as { __amoRelayOpened?: Array<{ threadId: string }> }).__amoRelayOpened?.map((o) => o.threadId))).toEqual([thread!.id]);

  // A second ask the coder takes on without replying (已接手). Two lines about 中转 fold to one (2026-11-09: they piled up
  // above the conversation); 知道了 puts the taken one away, on the page and the card.
  const ask2 = { to: "程序老李", title: "背包图标尺寸", body: "图标按 64×64 出。", questions: [{ text: "尺寸行不行", options: ["行", "不行"] }] };
  // Another session of the task, without 中转 either: once, through amo_tools' call (team_ask needs no approval).
  await studio.api("POST", `/api/tasks/${session.taskId}/sessions`, { profileId: "claude-mock", text: `[[mcp: amo_tools ${JSON.stringify({ call: "team_ask", args: ask2 })}]]` });
  await expect(banner.getByTestId("teamsend-card")).toContainText("背包图标尺寸", { timeout: 60_000 });
  await banner.getByTestId("teamsend-send").click();
  await expect.poll(async () => (await coder.threads()).length).toBe(2);
  const second = (await coder.threads()).find((t) => t.id !== thread!.id)!;
  await coder.session(second.id, "take");
  await expect.poll(async () => (await studio!.api<Array<{ threadId: string; takenAt: number | null }>>("GET", "/api/teamrelay/threads")).find((t) => t.threadId === second.id)?.takenAt ?? null, { timeout: 30_000 }).not.toBeNull();
  await expect(banner.getByTestId("team-fold")).toHaveText("还有 1 条中转 ▾", { timeout: 30_000 });
  await expect(banner.getByTestId("team-wait")).toHaveCount(1);
  await expect(banner.getByTestId("team-taken")).toHaveCount(0);
  await screenshot(app, "teamrelay", "T1c-folded", page);
  await banner.getByTestId("team-fold").click();
  await expect(banner.getByTestId("team-taken")).toContainText("✓ 程序老李 已接手「背包图标尺寸」，不用回复");
  await screenshot(app, "teamrelay", "T1d-unfolded", page);
  await banner.getByTestId("team-taken-dismiss").click();
  await expect(banner.getByTestId("team-taken")).toHaveCount(0);
  await expect(banner.getByTestId("team-fold")).toHaveCount(0);
  await page.getByRole("button", { name: /返回看板|看板/ }).first().click();
  await expect(page.getByTestId("task-card").filter({ hasText: "背包扩容" }).getByTestId("card-team-wait")).toContainText("等 程序老李 回复（中转）");
  await expect(page.getByTestId("task-card").filter({ hasText: "背包扩容" })).not.toContainText("已接手");
  await screenshot(app, "teamrelay", "T2-card-waiting", page);

  // The coder replies in 中转 with a screenshot attached: it comes into the session by itself, a new turn, with the
  // session's files listed (2026-11-13).
  const png = readFileSync(join(studioRoot, "packages", "app", "assets", "icon.png"));
  const shot = await coder.upload({ threadId: thread!.id }, "配置表截图.png", png, "image/png");
  await coder.send(thread!.id, { kind: "reply", answers: [{ questionId: "q1", choice: "服务端配置表" }], body: "运营会调上限。", verdict: "change" });
  await page.getByTestId("task-card").filter({ hasText: "背包扩容" }).click();
  const transcript = page.getByTestId("thread");
  // 2026-11-15 (交流框架): a folded row saying who answered; the whole reply on a click.
  const reply = transcript.getByTestId("msg-origin").filter({ hasText: "程序老李 回复（中转）" });
  await expect(reply).toBeVisible({ timeout: 60_000 });
  await expect(reply.getByTestId("msg-origin-brief")).toContainText("运营会调上限。");
  await reply.scrollIntoViewIfNeeded();
  await screenshot(app, "teamrelay", "T3a-reply-folded", page);
  await reply.getByTestId("msg-origin-toggle").click();
  await expect(transcript).toContainText("上限放哪");
  await expect(transcript).toContainText("服务端配置表");
  await expect(transcript).toContainText("会话里的文件（1 个，1 个是你上次发言之后发来的");
  await expect(transcript).toContainText(`配置表截图.png v1 · image/png`);
  await expect(page.getByTestId("teamsend-banner")).toHaveCount(0);
  expect((await coder.threads()).find((t) => t.id === thread!.id)!.request!.pickedAt).not.toBeNull();
  await screenshot(app, "teamrelay", "T3-reply-back", page);
  expect(session.id).toBeTruthy();

  // The agent takes the screenshot off 中转 (team_file_get): into Studio's data folder, the same bytes.
  await studio.api("POST", `/api/sessions/${session.id}/messages`, { text: `[[mcp: team_file_get ${JSON.stringify({ threadId: thread!.id, fileId: shot.id })}]]` });
  await expect(transcript).toContainText("MOCK-MCP: 已取下：配置表截图.png v1", { timeout: 60_000 });
  const saved = join(studio.dataDir, "attachments", "team", shot.id, "配置表截图.png");
  expect(readFileSync(saved).equals(png)).toBe(true);
  await screenshot(app, "teamrelay", "T3b-file-got", page);

  // 设置 → 功能 → 中转 (2026-10-30): asks can go without the person's 发送; off by default.
  await page.getByRole("button", { name: "设置" }).first().click();
  const settings = page.getByRole("dialog", { name: "设置" });
  await settings.getByRole("tab", { name: "功能", exact: true }).click();
  const auto = settings.getByTestId("team-auto-send");
  await expect(auto).not.toBeChecked();
  await auto.check();
  await expect.poll(async () => (await studio!.api<{ teamAutoSend: boolean }>("GET", "/api/settings")).teamAutoSend).toBe(true);
  await screenshot(app, "teamrelay", "T4-auto-send-setting", page);
});

test("小队页 (R4-32): a 队员 asks someone through 中转 and is sent a 留言; both are dealt with over its conversation, and its 领队's composer names it", async () => {
  test.setTimeout(240_000);
  root = mkdtempSync(join(tmpdir(), "amo-teamrelay-e2e-"));
  store = new relay.RelayStore(join(root, "relay", "relay.db"));
  server = await relay.startRelayServer({ store, filesDir: join(root, "relay", "files"), host: "127.0.0.1", port: 0, name: "测试组" });
  const plannerKey = store.register("策划小王", "pw-aaaa").key;
  const coder = new relay.RelayClient(server.url, store.register("程序老李", "pw-bbbb").key);
  const home = join(root, "home");
  await account.saveAccount({ server: server.url, name: "策划小王", key: plannerKey }, { env: { AMO_HOME: home } });
  const s = (studio = await launchStudio({ home: "list", env: { AMO_HOME: home, AMO_STUDIO_DESK_DIR: join(root, "AMO 工作台") } }));
  const { page, app } = s;
  const alpha = await s.api<Workspace>("POST", "/api/workspaces", { path: s.workspace("alpha") });
  await s.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  const info = await s.api<DeskInfo>("POST", "/api/desk/setup");
  const { task } = await s.api<{ task: Task }>("POST", "/api/tasks", { title: "工作台主控", workspaceId: info.workspaceId, firstSession: { profileId: "codex-mock", text: "你好" } });
  await s.api("POST", "/api/desk/task", { taskId: task.id });
  const { squad, session: lead } = await s.api<{ squad: { id: string }; session: Session }>("POST", "/api/desk/squads", { template: "AMO 维护", workspaceId: alpha.id, session: { profileId: "codex-mock", text: "管 AMO 的维护" } });
  const idle = (id: string) => expect.poll(async () => (await s.api<StateSnapshot>("GET", "/api/state")).sessions.find((x) => x.id === id)!.status, { timeout: 45_000 }).toBe("idle");
  const say = async (id: string, text: string) => {
    await idle(id);
    await s.api("POST", `/api/sessions/${id}/messages`, { text });
  };
  const member = async () => (await s.api<DeskSquads>("GET", "/api/desk/squads")).squads.find((q) => q.id === squad.id)!.sessions.find((p) => p.item === "R1 · 背包扩容")?.sessionId;
  await say(lead.id, `[[mcp: desk_session_start ${JSON.stringify({ text: "先看看", item: "R1 · 背包扩容", title: "背包" })}]]`);
  await expect.poll(async () => !!(await member()), { timeout: 45_000 }).toBe(true);
  const r1 = (await member())!;
  const ask = { to: "程序老李", title: "背包上限存哪", body: "打算把上限写死在客户端常量里，每升 10 级 +5 格。", questions: [{ text: "上限放哪", options: ["客户端常量", "服务端配置表"] }] };
  await say(r1, `[[mcp: amo_tools ${JSON.stringify({ call: "team_ask", args: ask })}]]`);

  // Over the 领队's composer: who waits and with what; among 「要你做的」, the left column's count and 「需要你」.
  await page.locator(`[data-testid="nav-squad"][data-squad="${squad.id}"]`).getByText("AMO 维护").first().click();
  const squadPage = page.getByTestId("squad-page");
  const row = squadPage.getByTestId("lead-dock").locator('[data-wait="relay"]');
  await expect(row).toContainText("R1 · 背包扩容", { timeout: 60_000 });
  await expect(row).toContainText("想用中转找 程序老李：背包上限存哪");
  const need = squadPage.getByTestId("squad-need");
  await expect(need).toContainText("等你点头");
  await expect(page.getByRole("button", { name: /需要你/ }).first()).toContainText("1");
  await expect(squadPage.getByTestId("teamsend-card")).toHaveCount(0);
  await screenshot(app, "studio", "squad-relay-lead", page);

  // 去看: the same card as on the task page, over its conversation; 发送 sends it.
  await row.getByTestId("lead-ask-go").click();
  const card = squadPage.getByTestId("teamsend-card");
  await expect(card).toContainText("上限放哪（客户端常量 / 服务端配置表）");
  expect(await coder.threads()).toEqual([]);
  await screenshot(app, "studio", "squad-relay", page);
  await card.getByTestId("teamsend-send").click();
  await expect(card).toHaveCount(0);
  await expect.poll(async () => (await coder.threads()).length).toBe(1);
  expect((await coder.threads())[0]!.request).toMatchObject({ from: "策划小王", to: "程序老李", byAi: true });
  await expect(squadPage.getByTestId("team-wait")).toContainText("等 程序老李 回复（中转）");
  await expect(need).toHaveCount(0, { timeout: 15_000 });

  // A 留言 for a session that says 先问, without a task: let in from the same place.
  await s.api("PATCH", `/api/sessions/${r1}`, { askFirst: true });
  const other = await s.api<{ session: Session }>("POST", "/api/tasks", { title: "别的任务", workspaceId: alpha.id, firstSession: { profileId: "codex-mock", text: `[[mcp: mailbox_send ${JSON.stringify({ toSessionId: r1, text: "图标改成 64×64 了" })}]]` } });
  expect(other.session.id).toBeTruthy();
  const held = squadPage.getByTestId("pop-held");
  await expect(held).toContainText("图标改成 64×64 了", { timeout: 60_000 });
  await expect(need).toContainText("等你放行", { timeout: 15_000 });
  await screenshot(app, "studio", "squad-held", page);
  await held.getByRole("button", { name: "送进去" }).click();
  await expect(held).toHaveCount(0);
  await expect(squadPage.getByTestId("thread")).toContainText("图标改成 64×64 了", { timeout: 60_000 });
  await expect(need).toHaveCount(0, { timeout: 15_000 });
});
