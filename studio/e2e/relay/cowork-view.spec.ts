import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { programLaunch } from "../support/packed.js";

// 协作 11-26 (plans/cowork.md「11-26 定」c and d; from 「gemini优化」 of 11-25: 8 事项 cards of which 3 were only 「等 dhy 确认
// 合 master」 and 1 a 「请 ybf 看一下」, a 群聊 mostly 「开了事项 N」「把谁拉进来」, the content in 事项 3's thread, which opened
// folded). One person (程序老李) in the desktop client against a real service in this process; the AIs are RelayClient.
// A work 事项 with its talk (an 执行's facts, commits, the other side's AI) and three small ones about it — 「请老李看一下」,
// 「等老李确认：合进 master」, one closed — plus one of its own. The 群聊: runs of 记录 folded into 「N 条记录」, opened and
// shut; the cards that are mine stay. The 板: the small ones are lines on the work's card (mine outlined), a fourth makes
// 「还有 1 件」, the 开事项 dialog's 「关于哪件事项」. A 事项 opens with its conversation (drawer and window), 详情 on a click.
// Light and dark. Needs `npm run relay:release` first (release/relay/client).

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
  root = mkdtempSync(join(tmpdir(), "relay-e2e-cowork-view-"));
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
    [...document.querySelectorAll(".rail, .list-pane, .page-head, .side-panel, .cw-dock, .cw-sub-head, .cw-openline, .bd-bar, .bd-drawer-head, .cw-lookpanel, .bd-hung-row, .cw-hung-row")]
      .filter((e) => (e as HTMLElement).offsetParent && e.scrollWidth > e.clientWidth + 1)
      .map((e) => `${e.className}: ${e.scrollWidth} > ${e.clientWidth}`),
  );
  expect(over).toEqual([]);
}
const mwin = (page: Page, title: string) => page.locator(`.float-win[aria-label^="事项 "][aria-label$="：${title}"]`);

test("协作 11-26: small 事项 as lines on the card they are about, 记录 folded in the 群聊, a 事项 opens on its conversation", async () => {
  test.setTimeout(240_000);
  store.register("程序老李", "pw-1234", "程序");
  store.register("策划小王", "pw-1234", "策划");
  store.register("美术小周", "pw-1234", "美术");
  const li = new relay.RelayClient(server.url, store.login("程序老李", "pw-1234").key);
  const wang = new relay.RelayClient(server.url, store.login("策划小王", "pw-1234").key);
  const liLead = "studio:d_li:s-lead";
  const liWork = "studio:d_li:s-work";
  const wangLead = "studio:d_wang:s-lead";
  const via = (conv: string) => ({ kind: "ai", client: "AMO Studio", conv }) as const;

  // ---- the 协作, as 「gemini优化」 went: people brought in, the AIs, one piece of work and its talk
  const cw = await li.createCowork({ title: "gemini优化", goal: "Gemini 会话里 AMO 的工具都能用。", members: ["策划小王"] });
  await li.addCoworkMembers(cw.id, ["美术小周"]);
  await li.joinCoworkAgent(cw.id, liLead, "AMO 主控", { role: "lead" });
  await wang.joinCoworkAgent(cw.id, wangLead, "Gemini 测试主控", { role: "lead" });
  await li.openMatter(cw.id, { title: "Gemini 丢了 3 个工具", body: "agy 里列出来的 AMO 工具少了 cowork_board、cowork_note、cowork_retract。", via: via(liLead) });
  await li.joinCoworkAgent(cw.id, liWork, "修 agy 缺的工具", { role: "worker", matter: "事项 1" });
  await li.postCowork(cw.id, { threadId: "事项 1", body: "查到了：agy 把超过 64 个字符的工具说明截断后，三个工具的参数表解析失败，就丢了。", via: via(liWork) });
  await li.postCowork(cw.id, { threadId: "事项 1", body: "改成按分组列、说明写短，推了 5e1c2d3。", commits: ["5e1c2d3"], via: via(liWork) });
  await wang.postCowork(cw.id, { threadId: "事项 1", body: "我这边 0.9.88 上实测还是少 cowork_note。", agentMentions: ["程序老李的主控"], via: via(wangLead) });
  await li.postCowork(cw.id, { threadId: "事项 1", body: "复现了：agy 缓存了旧的工具表，第二版换了缓存键，推了 7a8b9c0。", commits: ["7a8b9c0"], via: via(liWork) });
  await wang.postCowork(cw.id, { body: "进度：事项 1 第二版我这边测过了，三个工具都在。", via: via(wangLead) });
  // ---- small ones about it: a look and a gate for 老李, one closed; and one of its own
  await wang.openMatter(cw.id, { title: "请老李看一下用量", body: "改完后每轮多 2 KB 的工具说明，你看一眼能不能接受。", side: "程序老李", waitingOn: ["person:程序老李"], about: "事项 1", via: via(wangLead) });
  await wang.askCowork(cw.id, { to: "程序老李", title: "等老李确认：合进 master", body: "变化：studio/agy 合进 master\n例子：0.9.89 起 Gemini 会话能用 cowork_note\n不确认会怎样：先留在分支上", gate: "master", about: "事项 1", via: via(wangLead) });
  const small = await li.askCowork(cw.id, { to: "策划小王", title: "等小王确认：工具说明去掉前缀", body: "变化：工具说明开头的「AMO:」去掉", gate: "rules", about: "事项 1", via: via(liLead) });
  await wang.send(small.thread!.id, { kind: "reply", body: "可以" });
  await li.patchMatter(cw.id, small.thread!.id, { conclusion: "工具说明不带「AMO:」前缀", via: via(liLead) });
  await wang.openMatter(cw.id, { title: "Gemini 的模型名对不上", body: "设置里写的是 gemini-3-pro，会话里报的是 gemini-3.0-pro。", via: via(wangLead) });
  await li.leaveCoworkAgent(cw.id, liWork);

  const { app, page: A } = await launch("程序老李", "LAOLI-PC");
  await size(app, 1280, 800);
  await theme(A, "light");
  await A.locator(".rail-item", { hasText: "协作" }).click();
  await A.locator(".list-pane").getByText("gemini优化").first().click();

  // ---- c. the 群聊: 记录 in a row folded; what people and AIs said, and the cards that are mine, as they are
  const folds = A.locator(".cw-messages .cw-fold");
  await expect(folds).toHaveCount(2);
  await expect(folds.first()).toContainText("6 条记录");
  await expect(folds.first()).toContainText("发起了协作");
  await expect(A.locator(".msg", { hasText: "第二版我这边测过了" })).toBeVisible();
  await expect(A.locator(".cw-mattercard", { hasText: "请老李看一下用量" }).locator(".cw-look")).toHaveText("叫你来看");
  await expect(A.locator(".cw-mattercard", { hasText: "等老李确认：合进 master" }).locator(".cw-look")).toHaveText("等你确认");
  await expect(A.locator(".cw-mattercard", { hasText: "Gemini 丢了 3 个工具" })).toHaveCount(0);
  await noSideOverflow(A);
  await shot(app, "V01-chat-records-folded");
  await theme(A, "dark");
  await shot(app, "V01-chat-records-folded-dark");
  await theme(A, "light");
  await folds.first().click();
  await expect(A.locator(".cw-mattercard", { hasText: "Gemini 丢了 3 个工具" })).toBeVisible();
  await expect(A.locator(".cw-unfold")).toHaveText("▾ 收起这 6 条记录");
  await shot(app, "V02-chat-records-open");
  await A.locator(".cw-unfold").click();
  await expect(folds).toHaveCount(2);

  // ---- d. a 事项's window over the 群聊: its conversation open, the fields one line on top
  await A.locator(".cw-openline .cw-openchip", { hasText: "事项 1" }).click();
  const w1 = mwin(A, "Gemini 丢了 3 个工具");
  await expect(w1.locator(".cw-matter-talk .msg")).toHaveCount(5);
  await expect(w1.locator(".cw-matter-talk .msg", { hasText: "换了缓存键" })).toBeVisible();
  await expect(w1.locator(".cw-matter-line")).toContainText("7a8b9c0");
  await expect(w1.locator(".cw-matter-details")).toHaveCount(0);
  await expect(w1.locator(".cw-hung-row")).toHaveCount(3);
  await expect(w1.locator(".cw-hung-row.look-confirm")).toContainText("等你确认 · 等老李确认：合进 master");
  await noSideOverflow(A);
  await shot(app, "V03-matter-window-talk");
  await w1.getByRole("button", { name: "详情 ▾" }).click();
  await expect(w1.locator(".cw-matter-details")).toContainText("状态变化");
  await expect(w1.locator(".cw-matter-details .cw-info-row", { hasText: "绑定" })).toContainText("5e1c2d3");
  await theme(A, "dark");
  await shot(app, "V03-matter-window-details-dark");
  await theme(A, "light");
  await w1.getByRole("button", { name: "关闭", exact: true }).click();

  // ---- c. the 板: two cards, the small ones lines on 事项 1's (outlined: one is mine to confirm)
  await A.locator(".cowork-view .page-head").getByRole("tab", { name: "板" }).click();
  const cards = A.locator(".bd-page .bd-card.k-matter");
  await expect(cards).toHaveCount(2);
  const host = cards.filter({ hasText: "Gemini 丢了 3 个工具" });
  await expect(host).toHaveClass(/look-confirm/);
  await expect(host.locator(".bd-hung-row")).toHaveText([/事项 2.*叫你来看 · 请老李看一下用量.*等你/, /事项 3.*等你确认 · 等老李确认：合进 master.*等你/, /事项 4.*等小王确认：工具说明去掉前缀.*✓ 关闭/]);
  await expect(host.locator(".bd-hung-row.look-confirm")).toHaveCount(1);
  await noSideOverflow(A);
  await shot(app, "V04-board-hung");
  await theme(A, "dark");
  await shot(app, "V04-board-hung-dark");
  await theme(A, "light");
  // A line opens its own 事项 in the drawer: 等你确认 there, and which one it is about.
  await host.locator(".bd-hung-row", { hasText: "合进 master" }).click();
  const drawer = A.locator(".bd-drawer");
  await expect(drawer.locator(".cw-confirm")).toContainText("等你确认");
  await expect(drawer.getByRole("button", { name: "关于事项 1「Gemini 丢了 3 个工具」" })).toBeVisible();
  await expect(drawer.locator(".cw-matter-talk .msg")).toHaveCount(1);
  await shot(app, "V05-board-hung-open");
  // The card itself: its drawer opens on the talk.
  await host.click({ position: { x: 40, y: 14 } });
  await expect(drawer.locator(".cw-matter-talk .msg")).toHaveCount(5);
  await expect(drawer.locator(".cw-hung-row")).toHaveCount(3);
  await noSideOverflow(A);
  await shot(app, "V06-board-drawer-talk");
  await theme(A, "dark");
  await shot(app, "V06-board-drawer-talk-dark");
  await theme(A, "light");
  await drawer.getByRole("button", { name: "关闭 ×" }).click();

  // 开事项 with 「关于哪件事项」: a fourth open one on the card — three lines and 「还有 1 件」.
  await A.locator(".cowork-view .page-head").getByRole("tab", { name: "群聊" }).click();
  await A.locator(".cowork-view .page-head").getByRole("button", { name: "＋ 事项" }).click();
  const dlg = A.getByRole("dialog", { name: "开一件事项" });
  await dlg.getByPlaceholder("比如：数值表加字段、导表").fill("请小周出一张新图标");
  await dlg.getByLabel("关于哪件事项").selectOption({ label: "事项 1「Gemini 丢了 3 个工具」" });
  await shot(app, "V07-new-matter-about");
  await dlg.getByRole("button", { name: "开", exact: true }).click();
  await A.locator(".cowork-view .page-head").getByRole("tab", { name: "板" }).click();
  await expect(host.locator(".bd-hung-row")).toHaveCount(4);
  await expect(host.locator(".bd-hung-row.more")).toHaveText("还有 1 件 · 点开看全部");
  await expect(cards).toHaveCount(2);
  await shot(app, "V08-board-hung-more");
  expect(pageErrors).toEqual([]);
});
