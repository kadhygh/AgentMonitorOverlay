import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { programLaunch } from "../support/packed.js";

// 协作 11-27 (plans/cowork.md「11-27 用下来要改的」第 2、3 条). One person (程序老李, who started the 协作) in the desktop
// client against a real service in this process; the AIs are RelayClient. 第 3 条 first, as 「关卡设计」 went: 小王's AI posts
// 16 「进度：…」 after 老李's word — not his to handle —, one AI @-s him and one 知会s him: 要你看 2, the
// list row's number opens it, 「都看过了」 clears both. The 群聊's run past half: 「还剩 N 条」, a click starts it again (a line
// says who). 第 2 条: 30 in a row between 小王's and 小周's AIs — a banner over the 群聊 naming them, 老李 called as the
// starter, the AIs marked in 成员, 「[AI 暂停了]」 on the list; 让 AI 继续. Then in a 事项: the card on the board marked, the
// row over the 群聊, the banner in its window, the list's number going straight to it, 看一下再说 (a line stays), 让 AI 继续
// putting its status back. Last, an ended 协作 has no number. Light and dark. Needs `npm run relay:release` first.

const studio = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const built = join(process.env.AMO_RELAY_E2E_RELEASE ?? join(studio, "release", "relay"), "client");
const shots = join(studio, "screenshots", "relay");
const relay = (await import(pathToFileURL(join(studio, "packages", "relay", "dist", "index.js")).href)) as typeof import("../../packages/relay/src/index.js");

let root: string;
let store: InstanceType<typeof relay.RelayStore>;
let server: Awaited<ReturnType<typeof relay.startRelayServer>>;
const apps: ElectronApplication[] = [];
const pageErrors: string[] = [];

test.beforeAll(async () => {
  test.skip(!existsSync(join(built, "manifest.json")), "run npm run relay:release first");
  root = mkdtempSync(join(tmpdir(), "relay-e2e-cowork-streak-"));
  cpSync(built, join(root, "public", "client"), { recursive: true });
  store = new relay.RelayStore(join(root, "server", "relay.db"));
  server = await relay.startRelayServer({ store, publicDir: join(root, "public"), filesDir: join(root, "files"), transfersDir: join(root, "transfers"), host: "127.0.0.1", port: 0, name: "战斗组", clientWatchMs: 300, transferFreeBytes: async () => 100 * 1024 ** 3 });
  mkdirSync(shots, { recursive: true });
});

test.afterAll(async () => {
  for (const a of apps) await a.close().catch(() => undefined);
  await server?.close();
  store?.close();
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

async function launch(who: string, pc: string): Promise<{ app: ElectronApplication; page: Page }> {
  const home = join(root, pc);
  const launched = programLaunch("relay-app", join(studio, "packages", "relay-app", "dist", "main.js"));
  const app = await _electron.launch({ executablePath: launched.executablePath, args: [...launched.args, "--server", server.url], env: { ...process.env, AMO_RELAY_HOME: home, AMO_HOME: join(home, "amo-home"), AMO_STUDIO_HOME: join(home, "studio-home"), AMO_RELAY_TEST: "1", COMPUTERNAME: pc } });
  apps.push(app);
  const page = await app.firstWindow();
  page.on("pageerror", (e) => pageErrors.push(`${who}: ${e.stack ?? e.message}`));
  await expect(page.getByRole("button", { name: "没有账号？注册一个" })).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("名字").fill(who);
  await page.getByLabel("密码", { exact: true }).fill("pw-1234");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.locator(".rail")).toBeVisible();
  return { app, page };
}

async function shot(app: ElectronApplication, name: string): Promise<void> {
  await new Promise((r) => setTimeout(r, 300));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(shots, `${name}.png`), Buffer.from(png, "base64"));
}
const size = (app: ElectronApplication, w: number, h: number) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!), [w, h]);
const theme = (page: Page, t: "light" | "dark") => page.evaluate((t) => (document.documentElement.dataset.theme = t), t);
async function noSideOverflow(page: Page): Promise<void> {
  const over = await page.evaluate(() =>
    [...document.querySelectorAll(".rail, .list-pane, .list-row, .page-head, .side-panel, .cw-dock, .cw-sub-head, .cw-openline, .bd-bar, .bd-drawer-head, .cw-lookpanel, .cw-streak, .cw-streak-left, .cw-streak-rows")]
      .filter((e) => (e as HTMLElement).offsetParent && e.scrollWidth > e.clientWidth + 1)
      .map((e) => `${e.className}: ${e.scrollWidth} > ${e.clientWidth}`),
  );
  expect(over).toEqual([]);
}
const mwin = (page: Page, title: string) => page.locator(`.float-win[aria-label^="事项 "][aria-label$="：${title}"]`);

test("协作 11-27: 进度 not called for, 要你看 jumps and 都看过了, 还剩 N 条, the stop's banner and whose AIs, 让 AI 继续, 看一下再说, ended has no number", async () => {
  test.setTimeout(300_000);
  store.register("程序老李", "pw-1234", "程序");
  store.register("策划小王", "pw-1234", "策划");
  store.register("美术小周", "pw-1234", "美术");
  const li = new relay.RelayClient(server.url, store.login("程序老李", "pw-1234").key);
  const wang = new relay.RelayClient(server.url, store.login("策划小王", "pw-1234").key);
  const zhou = new relay.RelayClient(server.url, store.login("美术小周", "pw-1234").key);
  const wangLead = "studio:d_wang:s-lead";
  const zhouLead = "studio:d_zhou:s-lead";
  const via = (conv: string) => ({ kind: "ai", client: "AMO Studio", conv }) as const;

  const cw = await li.createCowork({ title: "关卡设计", goal: "第 3 关的关卡表和机关。", members: ["策划小王", "美术小周"] });
  await wang.joinCoworkAgent(cw.id, wangLead, "关卡主控", { role: "lead" });
  await zhou.joinCoworkAgent(cw.id, zhouLead, "美术主控", { role: "lead" });
  // ---- 第 3 条, as 「关卡设计」 went: 老李's word, then 小王's AI's 「进度：…」 (plain posts, no @ or reply); one @ of him, one 知会.
  await li.postCowork(cw.id, { body: "按第 3 版关卡表推进，进度在群里说一声。" });
  for (let i = 1; i <= 16; i++) await wang.postCowork(cw.id, { body: `进度：第 ${i} 段摆好了`, via: via(wangLead) });
  await zhou.postCowork(cw.id, { body: "@程序老李 机关的碰撞体积你那边定一下？", mentions: ["程序老李"], via: via(zhouLead) });
  await wang.postCowork(cw.id, { body: "第 3 段的怪物数量从 6 改成了 5，跟你说一声。", notice: ["程序老李"], via: via(wangLead) });
  expect((await li.coworkPending({ coworkId: cw.id })).lists[0]!.items.map((i) => i.kind).sort()).toEqual(["mention", "notice"]);

  const { app, page: A } = await launch("程序老李", "LAOLI-PC");
  await size(app, 1280, 800);
  await theme(A, "light");
  await A.locator(".rail-item", { hasText: "协作" }).click();
  const row = A.locator(".cowork-row", { hasText: "关卡设计" });
  await expect(row).toContainText("[要你看 2]");
  // The row's number and the icon's are that 2 (要你看), nothing else.
  await expect(row.locator(".badge")).toHaveText("2");
  await expect(A.locator(".rail-item", { hasText: "协作" }).locator(".badge")).toHaveText("2");
  await shot(app, "S01-list-look-2");
  // The row's number opens what is mine there: 要你看 with the two (not the 16 进度).
  await row.locator(".cw-row-jump").click();
  const look = A.locator(".cw-lookpanel");
  await expect(look).toBeVisible();
  await expect(look.locator(".cw-lookrow")).toHaveCount(2);
  await expect(look.locator(".cw-lookrow").first()).toContainText("怪物数量从 6 改成了 5");
  await expect(look.locator(".cw-lookrow").nth(1)).toContainText("碰撞体积");
  // The 群聊's run is 18 (past half): 还剩 12 条.
  await expect(A.locator(".cw-streak-left")).toContainText("AI 之间连续 18 条没人说话");
  await expect(A.locator(".cw-streak-left .cw-streak-num")).toHaveText("还剩 12 条");
  await noSideOverflow(A);
  await shot(app, "S02-look-progress-not-counted");
  await theme(A, "dark");
  await shot(app, "S02-look-progress-not-counted-dark");
  await theme(A, "light");
  // A row jumps to its message; 都看过了 takes both.
  await look.locator(".cw-lookrow", { hasText: "碰撞体积" }).locator(".cw-lookrow-main").click();
  await expect(A.locator(".msg", { hasText: "碰撞体积" })).toBeInViewport();
  await A.locator(".cowork-view .page-head .cw-look-btn").click();
  await look.getByRole("button", { name: "都看过了" }).click();
  await expect(A.locator(".cowork-view .page-head .cw-look-btn")).toHaveText("要你看 0");
  await expect(row).not.toContainText("要你看");
  await A.locator(".cw-lookpanel").getByRole("button", { name: "收起" }).click();
  // 还剩 12 条: a click starts the count again, a line says who.
  await A.locator(".cw-streak-left .cw-streak-num").click();
  await expect(A.locator(".cw-streak-left")).toHaveCount(0);
  await expect(A.locator(".cw-messages .event", { hasText: "让 AI 继续了" }).last()).toContainText("程序老李 让 AI 继续了：AI 之间的来回从这里重新数，再最多 30 条（清零时已经 18 条）");
  await shot(app, "S03-remaining-cleared");

  // ---- 第 2 条: 30 in a row between 小王's and 小周's AIs in the 群聊.
  for (let i = 0; i < 30; i++) await (i % 2 ? zhou : wang).postCowork(cw.id, { body: `第 ${i + 1} 条（AI 之间）`, agentMentions: [i % 2 ? wangLead : zhouLead], via: via(i % 2 ? zhouLead : wangLead) });
  const banner = A.locator(".cw-streak[role=alert]");
  await expect(banner).toContainText("AI 之间连续 30 条没人说话，已暂停");
  await expect(banner.locator(".cw-streak-ai")).toHaveText(["! 策划小王 的 AI · 关卡主控", "! 美术小周 的 AI · 美术主控"]);
  await expect(banner).toContainText("叫了 策划小王、美术小周、你 来看");
  await expect(banner.getByRole("button", { name: "看一下再说" })).toBeVisible();
  await expect(A.locator(".cowork-view .page-head .cw-look-btn")).toHaveText("要你看 1");
  await expect(row).toContainText("[AI 暂停了]");
  if (!(await A.locator(".cw-info").count())) await A.locator(".cowork-view .page-head").getByRole("button", { name: "信息栏" }).click();
  await expect(A.locator(".cw-info .cw-person.agent.paused")).toHaveCount(2);
  await expect(A.locator(".cw-info .cw-person.agent.paused").first()).toContainText("! 暂停了");
  await noSideOverflow(A);
  await shot(app, "S04-chat-paused-banner");
  await theme(A, "dark");
  await shot(app, "S04-chat-paused-banner-dark");
  await theme(A, "light");
  await A.locator(".cw-info").getByRole("button", { name: "收起信息栏" }).first().click();
  // 让 AI 继续: the banner goes, a line says who, the last message wakes whom it @-ed.
  await banner.getByRole("button", { name: "让 AI 继续" }).click();
  await expect(A.locator(".cw-streak")).toHaveCount(0);
  await expect(A.locator(".cw-messages .event", { hasText: "让 AI 继续了" }).last()).toHaveText(/程序老李 让 AI 继续了：AI 之间的来回从这里重新数，再最多 30 条 ·/);
  await expect(A.locator(".cowork-view .page-head .cw-look-btn")).toHaveText("要你看 0");
  await expect(row).not.toContainText("AI 暂停了");
  expect((await wang.coworkInbox("studio:d_wang", { waitMs: 0 })).items.map((i) => i.message.body)).toContain("第 30 条（AI 之间）");

  // ---- in a 事项: 小王's AI opens it, the two AIs go on to 30 there.
  const m = (await wang.openMatter(cw.id, { title: "第 3 关的机关", body: "机关的触发顺序怎么排？", via: via(wangLead) })).matter;
  for (let i = 2; i <= 30; i++) await (i % 2 ? wang : zhou).postCowork(cw.id, { threadId: m.id, body: `机关第 ${i} 条`, via: via(i % 2 ? wangLead : zhouLead) });
  await expect(A.locator(".cw-streak-rows .cw-streak-row", { hasText: "第 3 关的机关" })).toContainText("策划小王 的 AI · 关卡主控、美术小周 的 AI · 美术主控");
  await shot(app, "S05-chat-matter-paused-row");
  // The board's card is marked.
  await A.locator(".cowork-view .page-head").getByRole("tab", { name: "板" }).click();
  const card = A.locator(".bd-page .bd-card.k-matter", { hasText: "第 3 关的机关" });
  await expect(card).toHaveClass(/paused/);
  await expect(card.locator(".bd-paused")).toContainText("! AI 暂停了");
  await expect(card.locator(".bd-look-tag")).toHaveText(/^要你看 · /);
  await noSideOverflow(A);
  await shot(app, "S06-board-card-paused");
  await theme(A, "dark");
  await shot(app, "S06-board-card-paused-dark");
  await theme(A, "light");
  await A.locator(".cowork-view .page-head").getByRole("tab", { name: "群聊" }).click();
  // The list's number goes straight to it when it is the one thing: its window, the banner over its talk.
  await A.locator(".rail-item", { hasText: "待处理" }).click();
  await A.locator(".rail-item", { hasText: "协作" }).click();
  await A.locator(".cowork-row", { hasText: "关卡设计" }).locator(".cw-row-jump").click();
  const w = mwin(A, "第 3 关的机关");
  await expect(w.locator(".cw-streak[role=alert]")).toContainText("AI 之间连续 30 条没人说话，已暂停");
  await expect(w.locator(".cw-matter-line")).toContainText("! AI 之间连续 30 条没人说话，已暂停 · 等");
  await shot(app, "S07-matter-window-banner");
  // 看一下再说: off my 要你看, a line stays for me.
  await w.getByRole("button", { name: "看一下再说" }).click();
  await expect(w.locator(".cw-streak.slim")).toContainText("AI 暂停了");
  await expect(A.locator(".cowork-view .page-head .cw-look-btn")).toHaveText("要你看 0");
  await shot(app, "S08-matter-put-away");
  // 让 AI 继续 from that line: 在做 again, the line in the 事项 and in the 群聊.
  await w.locator(".cw-streak.slim").getByRole("button", { name: "让 AI 继续" }).click();
  await expect(w.locator(".cw-streak")).toHaveCount(0);
  await expect(w.locator(".cw-matter-line .cw-state")).toHaveText("◐ 在做");
  await expect(w.locator(".cw-matter-talk .event", { hasText: "让 AI 继续了（事项 1「第 3 关的机关」）" })).toBeVisible();
  await w.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(A.locator(".cw-streak-rows")).toHaveCount(0);
  // 「关卡设计」's number as it was (the old one summed the unread past my read mark over every thread): the AIs go on in the
  // 事项 I closed — unread for me there, nothing of mine — and neither the row nor the icon shows a number.
  for (let i = 1; i <= 3; i++) await (i % 2 ? wang : zhou).postCowork(cw.id, { threadId: m.id, body: `机关后续 ${i}`, via: via(i % 2 ? wangLead : zhouLead) });
  await expect.poll(async () => (await li.threads()).find((t) => t.id === m.id)?.unread ?? -1).toBe(3);
  await expect(A.locator(".cowork-row", { hasText: "关卡设计" }).locator(".badge")).toHaveCount(0);
  await expect(A.locator(".rail-item", { hasText: "协作" }).locator(".badge")).toHaveCount(0);

  // ---- an ended 协作 has no number, whatever was left in it.
  await zhou.postCowork(cw.id, { body: "@程序老李 结束前再看一眼？", mentions: ["程序老李"], via: via(zhouLead) });
  await expect(A.locator(".cowork-view .page-head .cw-look-btn")).toHaveText("要你看 1");
  await li.updateCowork(cw.id, { ended: true });
  await expect(A.locator(".cowork-view .page-crumb")).toHaveText("已结束的协作");
  await expect(A.locator(".cowork-view .page-head .cw-look-btn")).toHaveText("要你看 0");
  const ended = A.locator(".cowork-row", { hasText: "关卡设计" });
  await expect(ended).toContainText("已结束");
  await expect(ended.locator(".badge")).toHaveCount(0);
  await expect(A.locator(".rail-item", { hasText: "协作" }).locator(".badge")).toHaveCount(0);
  await shot(app, "S09-ended-no-number");
  expect(pageErrors).toEqual([]);
});

// R3-14 (2026-12-04, plans/cowork-attention.md, the user: 「大部分情况我都和我这边的 agent 处理完了」): what my own AI dealt
// with is not mine to look at — an @ it answered (replyTo), one it marked 处理了, an @ in a 事项 it then spoke in. Folded
// under 要你看 as 「你的 AI 处理了 N 条（近 3 天）」, not counted; a 知会 to me is still mine. Light and dark.
test("协作 12-04: what my AI dealt with leaves 要你看 and folds under it; a 知会 stays", async () => {
  test.setTimeout(180_000);
  store.register("程序阿杰", "pw-1234", "程序");
  store.register("策划阿敏", "pw-1234", "策划");
  const jie = new relay.RelayClient(server.url, store.login("程序阿杰", "pw-1234").key);
  const min = new relay.RelayClient(server.url, store.login("策划阿敏", "pw-1234").key);
  const jieLead = "studio:d_jie:s-lead";
  const minLead = "studio:d_min:s-lead";
  const via = (conv: string) => ({ kind: "ai", client: "AMO Studio", conv }) as const;
  const cw = await jie.createCowork({ title: "机关碰撞", goal: "第 4 关的机关碰撞体积。", members: ["策划阿敏"] });
  await jie.joinCoworkAgent(cw.id, jieLead, "碰撞代码", { role: "lead" });
  await min.joinCoworkAgent(cw.id, minLead, "关卡文档", { role: "lead" });
  const a1 = await min.postCowork(cw.id, { body: "@程序阿杰 滚石的碰撞半径用多少？", mentions: ["程序阿杰"], via: via(minLead) });
  const a2 = await min.postCowork(cw.id, { body: "@程序阿杰 尖刺要不要算掉血？", mentions: ["程序阿杰"], via: via(minLead) });
  await min.postCowork(cw.id, { body: "第 4 关的机关数量从 5 个改成 4 个，跟你说一声。", notice: ["程序阿杰"], via: via(minLead) });
  const m = (await min.openMatter(cw.id, { title: "摆锤的判定", body: "摆锤按扇形判定", via: via(minLead) })).matter;
  await min.postCowork(cw.id, { threadId: m.id, body: "@程序阿杰 摆锤扇形是 60 度还是 90 度？", mentions: ["程序阿杰"], via: via(minLead) });
  expect((await jie.coworkPending({ coworkId: cw.id })).lists[0]!.items.map((i) => i.kind).sort()).toEqual(["mention", "mention", "mention", "notice", "waiting"]);
  // 阿杰 settles them with his AI in Studio; it answers one, marks one, speaks in the 事项.
  await jie.postCowork(cw.id, { body: "滚石半径 0.6 米（阿杰定的）", replyTo: a1.message!.seq, basis: { kind: "confirmed", person: "程序阿杰", at: Date.now() }, via: via(jieLead) });
  await jie.markCowork(cw.id, { mark: "handled", seqs: [a2.message!.seq], via: via(jieLead) });
  await jie.postCowork(cw.id, { threadId: m.id, body: "按 90 度做（阿杰定的）", basis: { kind: "confirmed", person: "程序阿杰", at: Date.now() }, via: via(jieLead) });
  expect((await jie.coworkPending({ coworkId: cw.id })).lists[0]!.items.map((i) => i.kind)).toEqual(["notice"]);

  const { app, page: A } = await launch("程序阿杰", "AJIE-PC");
  await size(app, 1280, 800);
  await theme(A, "light");
  await A.locator(".rail-item", { hasText: "协作" }).click();
  const row = A.locator(".cowork-row", { hasText: "机关碰撞" });
  await expect(row).toContainText("[要你看 1]");
  await expect(row).not.toContainText("[@我]");
  // (One item: the row's number would open it directly; the panel is the head's 要你看.)
  await row.click();
  await A.locator(".cowork-view .page-head .cw-look-btn").click();
  const look = A.locator(".cw-lookpanel");
  await expect(look.locator(".cw-lookrow:not(.agent)")).toHaveCount(1);
  await expect(look.locator(".cw-lookrow.notice")).toContainText("机关数量从 5 个改成 4 个");
  // The fold: closed at first, not counted.
  const fold = look.locator(".cw-lookpanel-agent");
  await expect(fold.locator("summary")).toHaveText("你的 AI 处理了 3 条（近 3 天）");
  await expect(A.locator(".cowork-view .page-head .cw-look-btn")).toHaveText("要你看 1");
  await expect(fold.locator(".cw-lookrow.agent").first()).toBeHidden();
  await fold.locator("summary").click();
  await expect(fold.locator(".cw-lookrow.agent")).toHaveCount(3);
  await expect(fold.locator(".cw-lookrow.agent", { hasText: "滚石的碰撞半径" })).toContainText("群聊 · @ 你");
  await expect(fold.locator(".cw-lookrow.agent", { hasText: "滚石的碰撞半径" })).toContainText("处理");
  await expect(fold.locator(".cw-lookrow.agent", { hasText: "摆锤扇形" })).toContainText("事项 1 · @ 你");
  await noSideOverflow(A);
  await shot(app, "S10-look-agent-handled");
  await theme(A, "dark");
  await shot(app, "S10-look-agent-handled-dark");
  await theme(A, "light");
  // A row opens where it was: the 群聊 message.
  await fold.locator(".cw-lookrow.agent", { hasText: "滚石的碰撞半径" }).click();
  await expect(A.locator(`.msg[data-seq="${a1.message!.seq}"]`)).toBeInViewport();
  // The 事项 no longer waits on 阿杰: his AI answered.
  expect((await jie.cowork(cw.id)).cowork.matters!.find((x) => x.id === m.id)!.waitingOn).toEqual([]);
  expect(pageErrors).toEqual([]);
});

// R3-19 (2026-12-04): asked a question, my AI answered the asker there first — the 事项 waits on the asker now, and the
// question read 「叫你来看」 with no 「在问你」 row and no answer box. It is 等你回答 until I answer it. Light and dark.
test("协作 12-04: a question to me stays 等你回答 after my AI answered the asker in it", async () => {
  test.setTimeout(180_000);
  store.register("程序阿强", "pw-1234", "程序");
  store.register("策划阿芳", "pw-1234", "策划");
  const qiang = new relay.RelayClient(server.url, store.login("程序阿强", "pw-1234").key);
  const fang = new relay.RelayClient(server.url, store.login("策划阿芳", "pw-1234").key);
  const qiangLead = "studio:d_qiang:s-lead";
  const fangLead = "studio:d_fang:s-lead";
  const via = (conv: string) => ({ kind: "ai", client: "AMO Studio", conv }) as const;
  const cw = await qiang.createCowork({ title: "宝箱掉落", goal: "第 2 关宝箱的掉落表。", members: ["策划阿芳"] });
  await qiang.joinCoworkAgent(cw.id, qiangLead, "掉落代码", { role: "lead" });
  await fang.joinCoworkAgent(cw.id, fangLead, "掉落文档", { role: "lead" });
  const q = await qiang.askCowork(cw.id, { to: "策划阿芳", title: "金宝箱掉几件", body: "掉落表里金宝箱没写件数。", question: true, questions: [{ text: "金宝箱掉几件", options: ["2 件", "3 件"], recommend: "3 件" }], via: via(qiangLead) });
  // 阿芳's AI answers the asker first (what it knows, not her word): the 事项 waits on 阿强's AI now.
  await fang.postCowork(cw.id, { threadId: q.thread!.id, body: "文档里银宝箱是 2 件，金的我去问阿芳", replyTo: q.message!.seq, via: via(fangLead) });
  expect((await fang.cowork(cw.id)).cowork.matters!.find((x) => x.id === q.thread!.id)).toMatchObject({ status: "waiting", waitingOn: [`agent:${qiangLead}`] });

  const { app, page: F } = await launch("策划阿芳", "AFANG-PC");
  await size(app, 1280, 800);
  await theme(F, "light");
  await F.locator(".rail-item", { hasText: "协作" }).click();
  await F.locator(".cowork-row", { hasText: "宝箱掉落" }).click();
  await expect(F.locator(".cowork-view .head-title")).toHaveText("宝箱掉落");
  const strip = F.locator(".cw-askstrip");
  await expect(strip.locator(".cw-askrow")).toHaveCount(1);
  await expect(strip.locator(".cw-askrow")).toContainText("等你回答");
  await expect(strip.locator(".cw-askrow")).toContainText("金宝箱掉几件");
  await expect(F.locator(".cowork-view .page-head .cw-look-btn")).toHaveText("要你看 1");
  await F.locator(".cowork-view .page-head .cw-look-btn").click();
  await expect(F.locator(".cw-lookpanel .cw-lookrow .cw-look")).toHaveText(["等你回答"]);
  await F.locator(".cowork-view .page-head .cw-look-btn").click();
  await strip.getByRole("button", { name: "回答" }).click();
  const w = mwin(F, "金宝箱掉几件");
  const box = w.getByRole("region", { name: "等你回答" });
  await expect(box.locator(".cw-confirm-head")).toContainText("程序阿强的主控 问你");
  await expect(w.locator(".cw-matter-talk")).toContainText("金的我去问阿芳");
  await noSideOverflow(F);
  await shot(app, "S11-question-after-my-ai");
  await theme(F, "dark");
  await shot(app, "S11-question-after-my-ai-dark");
  await theme(F, "light");
  // She answers: it goes.
  await box.getByRole("radio", { name: /3 件/ }).click();
  await box.getByRole("button", { name: "回答", exact: true }).click();
  await expect(strip).toHaveCount(0);
  await expect(F.locator(".cowork-view .page-head .cw-look-btn")).toHaveText("要你看 0");
  expect(pageErrors).toEqual([]);
});
