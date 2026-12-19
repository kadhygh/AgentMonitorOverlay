import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { AccountUsage, RemoteState, Task } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { launchStudio, screenshot, studioRoot, type Studio } from "../support/studio.js";

// 远程额度 (2026-11-06, the user: 远程任务的说明里，被控端追踪了这个模型的额度就直接显示被控端的信息). Two Studios on this
// machine, both logged in with the same account (the person's two computers), paired through a relay service started
// here. A runs the task on the Claude subscription (a stand-in for the local Claude Code login, whose quota the mock
// answers: 5 小时 37%, 每周 12%) and has read its quota once; B's task page shows A's numbers beside the model folded,
// and the windows with whose they are and how old open — B never asks for them.

const relay = (await import(pathToFileURL(join(studioRoot, "packages", "relay", "dist", "index.js")).href)) as typeof import("../../packages/relay/src/index.js");
const account = (await import(pathToFileURL(join(studioRoot, "packages", "account", "dist", "index.js")).href)) as typeof import("../../packages/account/src/index.js");

let root = "";
let store: InstanceType<typeof relay.RelayStore> | undefined;
let server: Awaited<ReturnType<typeof relay.startRelayServer>> | undefined;
const studios: Studio[] = [];

test.afterEach(async () => {
  for (const s of studios.splice(0)) await s.close().catch(() => undefined);
  await server?.close();
  store?.close();
  server = undefined;
  store = undefined;
  if (root) removeTempDir(root);
  root = "";
});

async function home(name: string, key: string, device: string): Promise<string> {
  const dir = join(root, `home-${device}`);
  await account.saveAccount({ server: server!.url, name, key }, { env: { AMO_HOME: dir } });
  account.setDeviceName(device, { env: { AMO_HOME: dir } });
  return dir;
}

const theme = (page: Page, which: "light" | "dark") => page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), which);

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

test("B's task page shows the quota A has read for the task's model, folded and open", async () => {
  test.setTimeout(240_000);
  root = mkdtempSync(join(tmpdir(), "amo-remote-usage-e2e-"));
  store = new relay.RelayStore(join(root, "relay", "relay.db"));
  server = await relay.startRelayServer({ store, host: "127.0.0.1", port: 0, name: "测试组" });
  const key = store.register("我", "pw-aaaa").key;

  // A: signed in to Claude Code (the stand-in), so the subscription can read its quota as Claude Code's /usage does.
  const mine = join(root, "my-claude");
  mkdirSync(mine, { recursive: true });
  writeFileSync(join(mine, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat01-e2e-local", refreshToken: "sk-ant-ort01-e2e-local", expiresAt: Date.now() + 365 * 24 * 3600_000, scopes: ["user:inference", "user:profile"], subscriptionType: "max" } }));
  const a = await launchStudio({ env: { AMO_HOME: await home("我", key, "A 台式机"), CLAUDE_CONFIG_DIR: mine } });
  studios.push(a);
  const b = await launchStudio({ env: { AMO_HOME: await home("我", key, "B 笔记本") } });
  studios.push(b);
  await Promise.all([a, b].map((x) => x.api("PUT", "/api/remote/enabled", { enabled: true })));
  const aState = await until(() => a.api<RemoteState>("GET", "/api/remote"), (s) => s.connection.state === "online", "A online");
  await until(() => b.api<RemoteState>("GET", "/api/remote"), (s) => s.connection.state === "online", "B online");

  // B asks A (the same account's other computer) to pair; A allows.
  await b.api("POST", "/api/remote/pair", { account: "我", device: aState.device!.id });
  const asked = await until(() => a.api<RemoteState>("GET", "/api/remote"), (s) => s.incoming.length === 1, "A sees the request");
  await a.api("POST", `/api/remote/requests/${asked.incoming[0]!.id}/answer`, { allow: true });
  await until(() => b.api<RemoteState>("GET", "/api/remote"), (s) => s.peers[0]?.online === true, "B sees A online");
  const bDevice = (await b.api<RemoteState>("GET", "/api/remote")).device!.id;

  // A: a task on the Claude subscription, and its quota read once on A (as its own 额度 panel does).
  const ws = await a.api<{ id: string }>("POST", "/api/workspaces", { path: a.workspace("alpha") });
  const { task } = await a.api<{ task: Task }>("POST", "/api/tasks", { title: "远程看额度", workspaceId: ws.id, firstSession: { profileId: "claude-subscription", text: "hello" } });
  const read = await a.api<AccountUsage[]>("GET", "/api/usage?refresh=1");
  expect(read.find((u) => u.profileId === "claude-subscription")).toMatchObject({ windows: [{ label: "5 小时", usedPercent: 37 }, { label: "每周", usedPercent: 12 }, { label: "Fable 每周", usedPercent: 48, model: "Fable" }] });
  await a.api("POST", "/api/remote/grants", { taskId: task.id, account: "我", device: bDevice });

  // B: the numbers came with no asking; the task page shows them.
  await until(() => b.api<RemoteState>("GET", "/api/remote"), (s) => (s.usage?.[0]?.usage.length ?? 0) > 0, "B has A's quota");
  await b.page.getByTestId("task-card").filter({ hasText: "远程看额度" }).click();
  const banner = b.page.getByTestId("remote-banner");
  await expect(banner).toHaveAttribute("data-state", "online");
  // Folded: one line, the model with its most used window.
  if ((await banner.getByTestId("remote-banner-toggle").getAttribute("aria-expanded")) === "true") await banner.getByTestId("remote-banner-toggle").click();
  // Folded (the user, 2026-11-06: 5 小时和周限额都要显示，用进度条): every window, a small bar and the share used.
  const wins = banner.getByTestId("remote-banner-quota").getByTestId("remote-banner-win");
  // Fable 每周 too (R6-35, the user 2026-12-19: 其他电脑上的额度显示，Claude 里面 fable 的额度也加上).
  await expect(wins).toHaveCount(3);
  await expect(wins.nth(0)).toHaveText(/^5 小时\s*37%$/);
  await expect(wins.nth(1)).toHaveText(/^每周\s*12%$/);
  await expect(wins.nth(2)).toHaveText(/^Fable 每周\s*48%$/);
  await expect(wins.nth(0).locator(".usage-bar")).toBeVisible();
  await expect(wins.nth(0).locator(".usage-bar > span")).toHaveAttribute("style", /width: 37%/);
  await expect(wins.nth(0)).toHaveAttribute("title", /A 台式机 上的数据：5 小时已用 37%，剩 63%，1h 3\dm 后重置/);
  await expect(banner.getByTestId("remote-banner-watch")).toContainText("Claude");
  await expect(banner.getByTestId("remote-banner-usage")).toHaveCount(0);
  await screenshot(b.app, "studio", "remote-usage-folded", b.page);
  await theme(b.page, "dark");
  await b.page.waitForTimeout(200);
  await screenshot(b.app, "studio", "remote-usage-folded-dark", b.page);
  await theme(b.page, "light");

  // Open: every window, what is left and when it resets, whose numbers and how old.
  await banner.getByTestId("remote-banner-toggle").click();
  const open = banner.getByTestId("remote-banner-usage");
  const windows = open.getByTestId("usage-window");
  await expect(windows).toHaveCount(3);
  await expect(windows.nth(0)).toContainText("5 小时");
  await expect(windows.nth(0)).toContainText("剩 63%");
  await expect(windows.nth(1)).toContainText("剩 88%");
  await expect(windows.nth(2)).toContainText("Fable 每周");
  await expect(windows.nth(2)).toContainText("剩 52%");
  await expect(open).toContainText(/A 台式机 上的数据 · (刚刚|\d+ 分钟前)更新/);
  await screenshot(b.app, "studio", "remote-usage-open", b.page);
  await theme(b.page, "dark");
  await b.page.waitForTimeout(200);
  await screenshot(b.app, "studio", "remote-usage-open-dark", b.page);
  await theme(b.page, "light");
  // Folded again for the next copy (remembered).
  await banner.getByTestId("remote-banner-toggle").click();

  // A narrow window: the bars go, the percentages stay on one line, and nothing spills out of the banner.
  await b.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1000, 760));
  await expect(wins.nth(0).locator(".usage-bar")).toBeHidden();
  await expect(wins.nth(0)).toContainText("37%");
  const head = await banner.getByTestId("remote-banner-toggle").boundingBox();
  expect(head!.height).toBeLessThan(40);
  await screenshot(b.app, "studio", "remote-usage-narrow", b.page);
  await banner.getByTestId("remote-banner-toggle").click();
  await screenshot(b.app, "studio", "remote-usage-narrow-open", b.page);
  await banner.getByTestId("remote-banner-toggle").click();

  // Another account's device (the user, 2026-11-06: 别的账号的设备默认看不到，A 上打开开关才推). C pairs with A and is
  // granted the task: nothing of A's quota until A ticks 「让它看我的模型额度」 on C's card; unticked, it is gone on C.
  const otherKey = store.register("同事", "pw-cccc").key;
  const c = await launchStudio({ env: { AMO_HOME: await home("同事", otherKey, "C 同事的电脑") } });
  studios.push(c);
  await c.api("PUT", "/api/remote/enabled", { enabled: true });
  const cDevice = (await until(() => c.api<RemoteState>("GET", "/api/remote"), (s) => s.connection.state === "online", "C online")).device!.id;
  await c.api("POST", "/api/remote/pair", { account: "我", device: aState.device!.id });
  const askedC = await until(() => a.api<RemoteState>("GET", "/api/remote"), (s) => s.incoming.length === 1, "A sees C's request");
  await a.api("POST", `/api/remote/requests/${askedC.incoming[0]!.id}/answer`, { allow: true });
  await until(() => c.api<RemoteState>("GET", "/api/remote"), (s) => s.peers[0]?.online === true, "C sees A online");
  await a.api("POST", "/api/remote/grants", { taskId: task.id, account: "同事", device: cDevice });
  await until(() => c.api<{ tasks: Task[] }>("GET", "/api/state"), (s) => s.tasks.some((t) => t.id === task.id), "C's copy");

  // A's 远程 dialog: B's card ticked and fixed (same account), C's not ticked.
  await a.page.getByTestId("topbar-remote").click();
  const dialog = a.page.getByRole("dialog", { name: "远程", exact: true });
  const cardB = dialog.getByTestId("remote-peer").filter({ hasText: "B 笔记本" });
  const cardC = dialog.getByTestId("remote-peer").filter({ hasText: "C 同事的电脑" });
  await expect(cardB.getByTestId("remote-usage-share")).toContainText("同一个账号，默认能看");
  await expect(cardB.getByTestId("remote-usage-share-box")).toBeChecked();
  await expect(cardB.getByTestId("remote-usage-share-box")).toBeDisabled();
  await expect(cardC.getByTestId("remote-usage-share")).toContainText("它的远程任务页上会显示这台电脑已经读到的 Claude / GPT 额度和渠道余额");
  await expect(cardC.getByTestId("remote-usage-share-box")).not.toBeChecked();
  const decisions = cardB.getByTestId("remote-decision-share");
  await expect(decisions).toHaveAccessibleName(/查看小队、回答所有决策卡/);
  await expect(cardC.getByTestId("remote-decision-share")).toHaveCount(0);
  await expect(decisions).not.toBeChecked();
  // A click and then the wait: the box follows A's answer (controlled), and check() / uncheck() look right after the
  // click — they failed when the answer took a moment (R6-35, 2026-12-19, twice in a row on a busy machine).
  await decisions.click();
  await expect(decisions).toBeChecked();
  await expect.poll(async () => (await a.api<RemoteState>("GET", "/api/remote")).peers.find((p) => p.account === "我" && p.role === "owner")?.decisionShare).toBe(true);
  await cardC.scrollIntoViewIfNeeded();
  await screenshot(a.app, "studio", "remote-usage-share", a.page);
  await theme(a.page, "dark");
  await a.page.waitForTimeout(200);
  await screenshot(a.app, "studio", "remote-usage-share-dark", a.page);
  await theme(a.page, "light");
  await decisions.click();
  await expect(decisions).not.toBeChecked();
  await new Promise((r) => setTimeout(r, 500));
  expect((await c.api<RemoteState>("GET", "/api/remote")).usage ?? []).toEqual([]);

  // Ticked: C has it, and its task page shows it.
  await cardC.getByTestId("remote-usage-share-box").click();
  await expect(cardC.getByTestId("remote-usage-share-box")).toBeChecked();
  await expect(dialog.getByTestId("remote-message")).toContainText("C 同事的电脑 的远程任务页上会显示这台电脑的额度");
  await until(() => c.api<RemoteState>("GET", "/api/remote"), (s) => (s.usage?.[0]?.usage.length ?? 0) > 0, "C has A's quota");
  await c.page.getByTestId("task-card").filter({ hasText: "远程看额度" }).click();
  await expect(c.page.getByTestId("remote-banner").getByTestId("remote-banner-win")).toHaveCount(3);

  // Unticked: gone on C at once.
  await cardC.getByTestId("remote-usage-share-box").click();
  await expect(cardC.getByTestId("remote-usage-share-box")).not.toBeChecked();
  await until(() => c.api<RemoteState>("GET", "/api/remote"), (s) => (s.usage ?? []).length === 0, "C cleared");
  await expect(c.page.getByTestId("remote-banner").getByTestId("remote-banner-quota")).toHaveCount(0);
});
