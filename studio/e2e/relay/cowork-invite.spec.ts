import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { listenInStudioRange } from "@amo-studio/testkit";
import { programLaunch } from "../support/packed.js";

// 从对话里拉起协作, the other side (2026-11-26, plans/cowork.md「从对话里拉起协作」第 4 条): 策划小王 started a 协作 from his
// Studio conversation and invited 程序老李 with a word for him. 老李's client shows the invite on the 协作 page — who
// brought him in, why, the goal, what he is wanted for — with 「让我的主控接手」 (to his Studio, the same road as 在我的
// Studio 里开这一方的主控: studio:<设备>:cowork-lead-<协作>) and 「先不」 (put away on this computer; the 协作 goes on). The
// card goes once his side has a 主控. Light and dark. Needs `npm run relay:release` first (release/relay/client).

const studio = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const built = join(process.env.AMO_RELAY_E2E_RELEASE ?? join(studio, "release", "relay"), "client");
const shots = join(studio, "screenshots", "relay");
const relay = (await import(pathToFileURL(join(studio, "packages", "relay", "dist", "index.js")).href)) as typeof import("../../packages/relay/src/index.js");

let root: string;
let store: InstanceType<typeof relay.RelayStore>;
let server: Awaited<ReturnType<typeof relay.startRelayServer>>;
const apps: ElectronApplication[] = [];
const pageErrors: string[] = [];
let fakeHost: Server | null = null;

test.beforeAll(async () => {
  test.skip(!existsSync(join(built, "manifest.json")), "run npm run relay:release first");
  root = mkdtempSync(join(tmpdir(), "relay-e2e-invite-"));
  cpSync(built, join(root, "public", "client"), { recursive: true });
  store = new relay.RelayStore(join(root, "server", "relay.db"));
  server = await relay.startRelayServer({ store, publicDir: join(root, "public"), filesDir: join(root, "files"), transfersDir: join(root, "transfers"), host: "127.0.0.1", port: 0, name: "战斗组", clientWatchMs: 300, transferFreeBytes: async () => 100 * 1024 ** 3 });
  mkdirSync(shots, { recursive: true });
});

test.afterAll(async () => {
  for (const a of apps) await a.close().catch(() => undefined);
  fakeHost?.close();
  await server?.close();
  store?.close();
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

async function launch(who: string, pc: string, extraEnv: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page }> {
  const home = join(root, pc);
  const launched = programLaunch("relay-app", join(studio, "packages", "relay-app", "dist", "main.js"));
  const app = await _electron.launch({ executablePath: launched.executablePath, args: [...launched.args, "--server", server.url], env: { ...process.env, AMO_RELAY_HOME: home, AMO_HOME: join(home, "amo-home"), AMO_STUDIO_HOME: join(home, "studio-home"), AMO_RELAY_TEST: "1", COMPUTERNAME: pc, ...extraEnv } });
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

const theme = (page: Page, t: "light" | "dark") => page.evaluate((t) => (document.documentElement.dataset.theme = t), t);

test("邀请: 「X 拉你进了协作」 with the word for me; 让我的主控接手 asks my Studio; 先不 puts it away; gone once my side has a 主控", async () => {
  test.setTimeout(180_000);
  store.register("程序老李", "pw-1234", "程序 · 战斗");
  store.register("策划小王", "pw-1234", "策划");
  // 老李's computer has a Studio (as far as his client can tell: host.json and host-token, /api/health and /api/ui/open
  // answered here — never the person's own Studio).
  const DEVICE = "d_abcdef0123456789abcdef02";
  const studioData = join(root, "li-studio-data");
  mkdirSync(studioData, { recursive: true });
  const opened: string[] = [];
  fakeHost = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url === "/api/health") return res.end(JSON.stringify({ ok: true, pid: 1, running: 0, version: "dev" }));
      if (req.url === "/api/ui/open" && req.method === "POST") return (opened.push(body), res.end(JSON.stringify({ ok: true })));
      res.statusCode = 404;
      res.end("{}");
    });
  });
  const hostPort = await listenInStudioRange(fakeHost);
  writeFileSync(join(studioData, "host.json"), JSON.stringify({ url: `http://127.0.0.1:${hostPort}`, port: hostPort, pid: 1 }));
  writeFileSync(join(studioData, "host-token"), "tok-e2e");
  mkdirSync(join(root, "LAOLI-PC", "amo-home"), { recursive: true });
  writeFileSync(join(root, "LAOLI-PC", "amo-home", "device.json"), JSON.stringify({ id: DEVICE, name: "LAOLI-PC" }));

  // 小王's Studio made it from his conversation (cowork_start → 开启协作): with the invite, and his 主控 in.
  const wang = new relay.RelayClient(server.url, store.login("策划小王", "pw-1234").key);
  const cw = await wang.createCowork({ title: "冰冻改版", goal: "冰冻做成可配：持续时间、能不能挡子弹都进表。", repo: "game", branch: "design/freeze", members: ["程序老李"], invites: [{ to: "程序老李", text: "先看一下冰冻现在怎么实现的，挡子弹要改哪些地方", why: "管战斗和碰撞" }] });
  await wang.joinCoworkAgent(cw.id, "studio:d_wang:s-lead", "冰冻改版 · 主控", { role: "lead" });

  const li = await launch("程序老李", "LAOLI-PC", { AMO_STUDIO_DATA_DIR: studioData });
  const A = li.page;
  await li.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 800));
  await theme(A, "light");
  await A.locator(".rail-item", { hasText: "协作" }).click();
  await A.locator(".cowork-row", { hasText: "冰冻改版" }).click();
  const card = A.getByTestId("cw-invite");
  await expect(card).toContainText("策划小王 拉你进了协作「冰冻改版」");
  await expect(card).toContainText("为什么是你：管战斗和碰撞");
  await expect(card).toContainText("冰冻做成可配");
  await expect(card.locator(".cw-invite-text")).toHaveText("先看一下冰冻现在怎么实现的，挡子弹要改哪些地方");
  await expect(card.getByTestId("cw-invite-take")).toBeEnabled({ timeout: 15_000 });
  await shot(li.app, "C20-invite");
  await theme(A, "dark");
  await shot(li.app, "C20-invite-dark");
  await theme(A, "light");

  // 让我的主控接手: to his Studio, the 主控 road.
  await card.getByTestId("cw-invite-take").click();
  await expect.poll(() => opened.at(-1)).toBe(JSON.stringify({ sessionId: `cowork-lead-${cw.id}` }));
  await expect(A.locator(".toast")).toContainText("已交给 Studio");
  // 先不: put away on this computer (it stays away after a reload); the 协作 goes on.
  await card.getByTestId("cw-invite-later").click();
  await expect(card).toHaveCount(0);
  await A.reload();
  await expect(A.locator(".rail")).toBeVisible({ timeout: 30_000 });
  await A.locator(".rail-item", { hasText: "协作" }).click();
  await A.locator(".cowork-row", { hasText: "冰冻改版" }).click();
  await expect(A.locator(".cowork-view .head-title")).toHaveText("冰冻改版");
  await expect(A.getByTestId("cw-invite")).toHaveCount(0);
  // On another computer of his (another storage) it is still there, until his side has a 主控.
  await A.evaluate(() => localStorage.removeItem("amo-relay.cowork.invite-later"));
  await A.reload();
  await expect(A.locator(".rail")).toBeVisible({ timeout: 30_000 });
  await A.locator(".rail-item", { hasText: "协作" }).click();
  await A.locator(".cowork-row", { hasText: "冰冻改版" }).click();
  await expect(A.getByTestId("cw-invite")).toBeVisible();
  const liStudio = new relay.RelayClient(server.url, store.login("程序老李", "pw-1234").key);
  await liStudio.joinCoworkAgent(cw.id, `studio:${DEVICE}:s-lead`, "冰冻 · 主控", { role: "lead" });
  await expect(A.getByTestId("cw-invite")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});
