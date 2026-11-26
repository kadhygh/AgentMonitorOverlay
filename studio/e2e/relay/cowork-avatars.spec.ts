import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { _electron, expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { programLaunch } from "../support/packed.js";

// 头像 11-26 (the user: 「xxx 的 AI 现在图标都是一样的……不同人，如果没设置过头像，那么同一个对话里他们头像会用不同的配色来展示
// 区别。然后 AI 要有专属的头像，并且有位置可以放主人的角标」). One 协作 with three people — 程序老李 and 策划小王 without a
// picture, 美术小周 with one — and an AI of each. In the desktop client (程序老李): the two without a picture have different
// colours, and each keeps it in the member list, the 群聊, @ and the 板; every AI has the robot face on its owner's colour
// with its owner in the corner (小周's picture in 小周's AI's); hover 「X 的 AI · 会话名」. A group chat of the same people
// shares colours out the same way. Light and dark. Needs `npm run relay:release` first (release/relay/client).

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
  root = mkdtempSync(join(tmpdir(), "relay-e2e-cowork-avatars-"));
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
const bg = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);

/** A 16×16 PNG of one colour, as a data: URL (a picture the service takes). */
function solidPng(r: number, g: number, b: number): string {
  const chunk = (type: string, data: Buffer) => {
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(16, 0);
  ihdr.writeUInt32BE(16, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: 16 }, () => [r, g, b]).flat())]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: 16 }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

test("头像 11-26: people without a picture differ in colour within a 协作 and keep it; an AI has its own face with its owner in the corner", async () => {
  test.setTimeout(180_000);
  store.register("程序老李", "pw-1234", "程序");
  store.register("策划小王", "pw-1234", "策划");
  store.register("美术小周", "pw-1234", "美术");
  const li = new relay.RelayClient(server.url, store.login("程序老李", "pw-1234").key);
  const wang = new relay.RelayClient(server.url, store.login("策划小王", "pw-1234").key);
  const zhou = new relay.RelayClient(server.url, store.login("美术小周", "pw-1234").key);
  await zhou.setProfile({ avatar: solidPng(40, 150, 200) });
  const liLead = "studio:d_li:s-lead";
  const wangLead = "studio:d_wang:s-lead";
  const zhouLead = "studio:d_zhou:s-lead";
  const via = (conv: string) => ({ kind: "ai", client: "AMO Studio", conv }) as const;

  const cw = await li.createCowork({ title: "射速曲线", goal: "射速曲线调到策划要的手感。", members: ["策划小王", "美术小周"] });
  await li.joinCoworkAgent(cw.id, liLead, "射速主控", { role: "lead" });
  await wang.joinCoworkAgent(cw.id, wangLead, "手感测试", { role: "lead" });
  await zhou.joinCoworkAgent(cw.id, zhouLead, "特效排期", { role: "lead" });
  await wang.postCowork(cw.id, { body: "曲线第二版我试过了，前三发太快。" });
  await wang.postCowork(cw.id, { body: "进度：手感测试跑完一轮，记录贴在板上了。", via: via(wangLead) });
  await zhou.postCowork(cw.id, { body: "进度：特效跟着射速走，等曲线定了再排。", via: via(zhouLead) });
  await li.postCowork(cw.id, { body: "进度：曲线第三版推了，前三发放慢 15%。", via: via(liLead) });
  await zhou.postCowork(cw.id, { body: "第三版我这边看着没问题。" });

  const { app, page: A } = await launch("程序老李", "LAOLI-PC");
  await size(app, 1280, 800);
  await theme(A, "light");
  await A.locator(".rail-item", { hasText: "协作" }).click();
  await A.locator(".list-pane").getByText("射速曲线").first().click();
  await expect(A.locator(".msg", { hasText: "第三版我这边看着没问题" })).toBeVisible();

  // ---- people: the two without a picture in different colours, the same in the member list and in the 群聊
  const person = (n: string) => A.locator(`.cw-person[data-person="${n}"] .avatar`);
  await expect(person("程序老李")).toHaveText("程");
  await expect(person("策划小王")).toHaveText("策");
  await expect(A.locator('.cw-person[data-person="美术小周"] img.avatar')).toBeVisible();
  const liColor = await bg(person("程序老李"));
  const wangColor = await bg(person("策划小王"));
  expect(liColor).not.toBe(wangColor);
  const wangMsg = A.locator(".msg", { hasText: "前三发太快" }).locator('.msg-av [data-av="策划小王"]');
  await expect(wangMsg).toHaveText("策");
  expect(await bg(wangMsg)).toBe(wangColor);

  // ---- AIs: the robot face (not an initial), on the owner's colour, the owner in the corner; hover says whose and which
  const aiMsg = (text: string) => A.locator(".msg", { hasText: text }).locator(".msg-av .ai-av");
  const wangAi = aiMsg("手感测试跑完一轮");
  await expect(wangAi).toHaveAttribute("data-owner", "策划小王");
  await expect(wangAi).toHaveAttribute("title", "策划小王 的 AI · 手感测试");
  await expect(wangAi.locator("svg.ai-bot")).toBeVisible();
  await expect(wangAi.locator(".ai-owner")).toHaveText("策");
  expect(await bg(wangAi)).toBe(wangColor);
  expect(await bg(wangAi.locator(".ai-owner"))).toBe(wangColor);
  const liAi = aiMsg("曲线第三版推了");
  await expect(liAi.locator(".ai-owner")).toHaveText("程");
  expect(await bg(liAi)).toBe(liColor);
  // (an owner with a picture: the picture in the corner)
  const zhouAi = aiMsg("特效跟着射速走");
  await expect(zhouAi.locator("img.ai-owner")).toBeVisible();
  await expect(zhouAi).toHaveAttribute("title", "美术小周 的 AI · 特效排期");
  // the corner is inside the face's bottom-right
  const face = (await wangAi.boundingBox())!;
  const corner = (await wangAi.locator(".ai-owner").boundingBox())!;
  expect(corner.x + corner.width).toBeGreaterThan(face.x + face.width * 0.9);
  expect(corner.y + corner.height).toBeGreaterThan(face.y + face.height * 0.9);
  expect(corner.width).toBeLessThan(face.width * 0.7);
  // the member list's AIs too
  const agentRow = A.locator(`.cw-person.agent[data-agent="${wangLead}"] .ai-av`);
  await expect(agentRow.locator(".ai-owner")).toHaveText("策");
  expect(await bg(agentRow)).toBe(wangColor);
  await expect(A.locator(".cw-person.agent .ai-av")).toHaveCount(3);
  await shot(app, "AV01-cowork-faces");
  await theme(A, "dark");
  await shot(app, "AV01-cowork-faces-dark");
  await theme(A, "light");

  // ---- @: people and AIs with the same faces
  const box = A.locator(".cw-compose textarea");
  await box.fill("@");
  await expect(A.locator(".cw-atlist")).toBeVisible();
  expect(await bg(A.locator(".cw-at", { hasText: "策划小王" }).first().locator('[data-av="策划小王"]'))).toBe(wangColor);
  const atAi = A.locator(`.cw-at[data-agent="${wangLead}"] .ai-av`);
  await expect(atAi.locator(".ai-owner")).toHaveText("策");
  expect(await bg(atAi)).toBe(wangColor);
  await shot(app, "AV02-at-list");
  await theme(A, "dark");
  await shot(app, "AV02-at-list-dark");
  await theme(A, "light");
  await box.fill("");

  // ---- the 板: who is looking, in the same colour
  await A.getByRole("tab", { name: "板" }).click();
  const viewer = A.locator('.bd-viewers [data-av="程序老李"]');
  await expect(viewer).toBeVisible();
  expect(await bg(viewer)).toBe(liColor);
  await A.getByRole("tab", { name: "群聊" }).click();

  // ---- a group chat of the three: shared out the same way, two without a picture differ
  const group = await li.direct("策划小王");
  await li.addMembers(group.id, ["美术小周"]);
  await li.rename(group.id, "射速小群");
  await wang.send(group.id, { kind: "text", body: "群里也说一声：第三版可以。" });
  await A.locator(".rail-item", { hasText: "聊天" }).click();
  await A.locator(".list-pane").getByText("射速小群").first().click();
  const faces = A.locator(".page-head .faces");
  await expect(faces.locator('[data-av="策划小王"]')).toBeVisible();
  const gLi = await bg(faces.locator('[data-av="程序老李"]'));
  const gWang = await bg(faces.locator('[data-av="策划小王"]'));
  expect(gLi).not.toBe(gWang);
  expect(await bg(A.locator(".msg", { hasText: "第三版可以" }).locator('[data-av="策划小王"]'))).toBe(gWang);
  await shot(app, "AV03-group-chat");

  expect(pageErrors).toEqual([]);
});
