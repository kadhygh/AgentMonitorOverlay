import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { REMOTE_PICK_MODEL_SINCE, type ModelChannel, type RemoteState, type Session, type StateSnapshot, type Task } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { launchStudio, screenshot, studioRoot, type Studio } from "../support/studio.js";

// 远程选型号 (R6-35, 2026-12-19, the user: 远程那边能直接拿到具体的细节，比如说选 Haiku 还是 Sonnet…在新开 session 里面选择
// 模型，也要能支持选择具体的渠道、模型类型，还有思考强度). Two Studios on this machine (each its own AMO_HOME and data, the
// mock models), paired through a relay service started here — never the team server. A grants a task on Mock Claude
// (its models: mock-claude, the default, and mock-claude-b — standing in for Opus and Haiku); B changes the running
// session's model on its head and starts a new session on a picked model and effort; A's 远程设置 has the switch;
// an older A makes B say so instead of leaving the pick out.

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

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

const theme = async (page: Page, which: "light" | "dark") => {
  await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), which);
  // The colours ease over: a screenshot right away catches them half way.
  await page.waitForTimeout(200);
};

/** A and B, paired through a relay on this machine: B asked, A allowed. */
async function pairedStudios(): Promise<{ a: Studio; b: Studio }> {
  root = mkdtempSync(join(tmpdir(), "amo-remote-model-pick-e2e-"));
  store = new relay.RelayStore(join(root, "relay", "relay.db"));
  server = await relay.startRelayServer({ store, host: "127.0.0.1", port: 0, name: "测试组" });
  const keyA = store.register("台式机的我", "pw-aaaa").key;
  const keyB = store.register("笔记本的我", "pw-bbbb").key;
  const home = async (name: string, key: string, device: string) => {
    const dir = join(root, `home-${name}`);
    await account.saveAccount({ server: server!.url, name, key }, { env: { AMO_HOME: dir } });
    account.setDeviceName(device, { env: { AMO_HOME: dir } });
    return dir;
  };
  const a = await launchStudio({ env: { AMO_HOME: await home("台式机的我", keyA, "A 台式机") } });
  studios.push(a);
  const b = await launchStudio({ env: { AMO_HOME: await home("笔记本的我", keyB, "B 笔记本") } });
  studios.push(b);
  await Promise.all([a, b].map((x) => x.api("PUT", "/api/remote/enabled", { enabled: true })));
  await until(() => b.api<RemoteState>("GET", "/api/remote"), (s) => s.connection.state === "online", "B online");
  await until(() => a.api<RemoteState>("GET", "/api/remote"), (s) => s.connection.state === "online", "A online");
  await b.api("POST", "/api/remote/pair", { account: "台式机的我" });
  const asked = await until(() => a.api<RemoteState>("GET", "/api/remote"), (s) => s.incoming.length === 1, "A sees the request");
  await a.api("POST", `/api/remote/requests/${asked.incoming[0]!.id}/answer`, { allow: true });
  await until(() => b.api<RemoteState>("GET", "/api/remote"), (s) => s.peers[0]?.online === true, "B sees A online");
  return { a, b };
}

const sessionOnA = (a: Studio, id: string) => a.api<StateSnapshot>("GET", "/api/state").then((s) => s.sessions.find((x) => x.id === id));

test("远程选型号: B changes a granted session's model on its head and starts a new session on a picked model and effort; A's 远程设置 has the switch; an older A makes B say so", async () => {
  test.setTimeout(300_000);
  const { a, b } = await pairedStudios();
  const bDevice = (await b.api<RemoteState>("GET", "/api/remote")).device!.id;
  await a.api("PUT", "/api/remote/allowed", { profiles: ["claude-mock", "codex-mock"], defaultProfile: "claude-mock", permission: null });
  const ws = await a.api<{ id: string }>("POST", "/api/workspaces", { path: a.workspace("远程选型号") });
  const { task, session } = await a.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "远程换型号", workspaceId: ws.id, firstSession: { profileId: "claude-mock", text: "第一句" } });
  await until(() => sessionOnA(a, session.id), (s) => !!s && s.status !== "running", "A's first turn done", 60_000);
  await a.api("POST", "/api/remote/grants", { taskId: task.id, account: "笔记本的我", device: bDevice });
  await until(() => b.api<StateSnapshot>("GET", "/api/state"), (s) => s.tasks.some((t) => t.id === task.id && t.remote?.pickModel === "on"), "B's copy says A takes a model");

  // B: the session head names A's model and lists A's others; picking one changes it on A.
  await b.page.getByTestId("task-card").filter({ hasText: "远程换型号" }).click();
  const head = b.page.getByTestId("switch-model");
  await expect(head).toBeEnabled({ timeout: 30_000 });
  await expect(head).toContainText("mock-claude");
  await head.click();
  const tray = b.page.getByTestId("options-tray");
  await expect(tray).toContainText("在 A 台式机 上换，用那边的额度");
  await expect(tray.getByRole("button", { name: "mock-claude-b" })).toBeVisible();
  await screenshot(b.app, "studio", "remote-pick-model-tray", b.page);
  await theme(b.page, "dark");
  await screenshot(b.app, "studio", "remote-pick-model-tray-dark", b.page);
  await theme(b.page, "light");
  await tray.getByRole("button", { name: "mock-claude-b" }).click();
  await expect.poll(async () => (await sessionOnA(a, session.id))?.options.model, { timeout: 30_000 }).toBe("mock-claude-b");
  await expect(b.page.getByTestId("options-note")).toContainText("型号换成「mock-claude-b」");
  // The effort too, on the head's bars.
  await b.page.getByTestId("session-options").getByTestId("effort").getByRole("button", { name: "低" }).click();
  await expect.poll(async () => (await sessionOnA(a, session.id))?.options.effort, { timeout: 30_000 }).toBe("low");
  // The permissions stay A's: the button only shows them.
  await expect(b.page.getByTestId("switch-permission")).toBeDisabled();
  await expect(b.page.getByTestId("switch-permission")).toHaveAttribute("title", "权限按 A 台式机 的远程设置，不能在这台电脑上改");

  // 新会话: the channel, then A's models of it with their efforts.
  await b.page.getByTestId("new-session-toggle").click();
  const form = b.page.getByTestId("new-session-dialog");
  await form.getByTestId("new-session-remote-model").filter({ hasText: "Mock Claude" }).click();
  const types = form.getByTestId("new-session-remote-type");
  await expect(types).toHaveText(["mock-claude", "mock-claude-b"], { timeout: 30_000 });
  await types.filter({ hasText: "mock-claude-b" }).click();
  await form.getByTestId("effort").getByRole("button", { name: "高", exact: true }).click();
  await form.getByTestId("new-session-title").fill("选了型号的会话");
  await screenshot(b.app, "studio", "remote-pick-model-new-session", b.page);
  await theme(b.page, "dark");
  await screenshot(b.app, "studio", "remote-pick-model-new-session-dark", b.page);
  await theme(b.page, "light");
  await form.getByTestId("remote-start").click();
  await expect(form).toHaveCount(0, { timeout: 60_000 });
  const started = await until(() => a.api<StateSnapshot>("GET", "/api/state"), (s) => s.sessions.some((x) => x.taskId === task.id && x.title === "选了型号的会话"), "the new session on A");
  expect(started.sessions.find((x) => x.title === "选了型号的会话")).toMatchObject({ profileId: "claude-mock", options: { model: "mock-claude-b", effort: "high" } });

  // A's 远程设置: the switch beside 允许控制端选 MCP, on by default.
  await a.page.getByTestId("topbar-remote").click();
  const aRemote = a.page.getByRole("dialog", { name: "远程", exact: true });
  await aRemote.getByTestId("remote-settings-open").click();
  const aSettings = a.page.getByRole("dialog", { name: "远程设置", exact: true });
  const pickSwitch = aSettings.getByTestId("remote-allowed").getByTestId("remote-allowed-pick-model");
  await expect(pickSwitch.locator("input")).toBeChecked();
  await expect(pickSwitch).toContainText("允许控制端选型号和思考强度");
  await pickSwitch.scrollIntoViewIfNeeded();
  await screenshot(a.app, "studio", "remote-allowed-pick-model", a.page);
  await a.page.keyboard.press("Escape");

  // An older Studio on A (its snapshot has no pickModel): B says so and never sends a pick. Made so by taking the mark
  // off B's copy (A says it again only with its next snapshot or task push).
  const db = new DatabaseSync(join(b.dataDir, "studio.db"));
  try {
    const row = db.prepare("SELECT remote FROM tasks WHERE id = ?").get(task.id) as { remote: string };
    const { pickModel: _pick, ...older } = JSON.parse(row.remote) as Record<string, unknown>;
    db.prepare("UPDATE tasks SET remote = ? WHERE id = ?").run(JSON.stringify(older), task.id);
  } finally {
    db.close();
  }
  await b.page.reload();
  await b.page.waitForLoadState("domcontentloaded");
  const card = b.page.getByTestId("task-card").filter({ hasText: "远程换型号" });
  if (await card.isVisible({ timeout: 10_000 }).catch(() => false)) await card.click();
  const old = `A 台式机 上的 Studio 版本旧，不能从这台电脑选型号和思考强度：要更新到 ${REMOTE_PICK_MODEL_SINCE}`;
  await b.page.getByTestId("new-session-toggle").click();
  const oldForm = b.page.getByTestId("new-session-dialog");
  await oldForm.getByTestId("new-session-remote-model").filter({ hasText: "Mock Claude" }).click();
  await expect(oldForm.getByTestId("remote-pick-locked")).toContainText(old, { timeout: 30_000 });
  await expect(oldForm.getByTestId("new-session-remote-type")).toHaveCount(0);
  await screenshot(b.app, "studio", "remote-pick-model-old-peer", b.page);
  await oldForm.getByRole("button", { name: "取消" }).click();
  await b.page.getByTestId("switch-model").click();
  await expect(b.page.getByTestId("options-tray").getByTestId("remote-pick-locked")).toContainText(old);
});

// R6-41 (2026-12-22, the user: 被控机已经有新模型更新了，但是控制机依然没有新模型): B's window asked a channel's list once for as
// long as it lived. A's channel gets another model here (its own list changes, as when its Claude Code updates).
test("A's model list changes: B's 新会话 and session head show it without a reload, what was picked stays", async () => {
  test.setTimeout(300_000);
  const { a, b } = await pairedStudios();
  const bDevice = (await b.api<RemoteState>("GET", "/api/remote")).device!.id;
  const channel = await a.api<ModelChannel>("POST", "/api/channels", { kind: "claude", label: "中转 Claude", baseUrl: a.claudeMock!.baseUrl, model: "opus-old", key: "mock-key" });
  await a.api("PUT", "/api/remote/allowed", { profiles: [channel.id], defaultProfile: channel.id, permission: null });
  const ws = await a.api<{ id: string }>("POST", "/api/workspaces", { path: a.workspace("远程新型号") });
  const { task, session } = await a.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "远程看新型号", workspaceId: ws.id, firstSession: { profileId: channel.id, text: "第一句", options: { model: "opus-old" } } });
  await until(() => sessionOnA(a, session.id), (s) => !!s && s.status !== "running", "A's first turn done", 60_000);
  await a.api("POST", "/api/remote/grants", { taskId: task.id, account: "笔记本的我", device: bDevice });
  await until(() => b.api<StateSnapshot>("GET", "/api/state"), (s) => s.tasks.some((t) => t.id === task.id && t.remote?.pickModel === "on"), "B's copy says A takes a model");
  await b.page.getByTestId("task-card").filter({ hasText: "远程看新型号" }).click();
  await b.page.evaluate(() => ((window as unknown as { notReloaded: boolean }).notReloaded = true));

  // B has the old list, and picks from it.
  await b.page.getByTestId("new-session-toggle").click();
  const form = b.page.getByTestId("new-session-dialog");
  const types = form.getByTestId("new-session-remote-type");
  await expect(types).toHaveText(["opus-old", "Opus", "Sonnet", "Fable", "Haiku"], { timeout: 30_000 });
  await types.filter({ hasText: "Sonnet" }).click();
  await form.getByTestId("effort").getByRole("button", { name: "高", exact: true }).click();

  // A's list changes: B's open dialog takes it by itself, the pick and its effort as they were.
  await a.api("PATCH", `/api/channels/${channel.id}`, { model: "opus-new" });
  await expect(types).toHaveText(["opus-new", "Opus", "Sonnet", "Fable", "Haiku"], { timeout: 40_000 });
  await expect(types.filter({ hasText: "Sonnet" })).toHaveAttribute("aria-pressed", "true");
  await expect(form.getByTestId("effort")).toContainText("高");
  await screenshot(b.app, "studio", "remote-new-model-session", b.page);

  // A picked model the next list has no more stays picked, and says so.
  await types.filter({ hasText: "opus-new" }).click();
  await a.api("PATCH", `/api/channels/${channel.id}`, { model: "opus-newer" });
  // The list is asked again when a picker opens: another one, over this dialog's session… the dialog opened again.
  await form.getByRole("button", { name: "取消" }).click();
  await b.page.getByTestId("switch-model").click();
  const tray = b.page.getByTestId("options-tray");
  await expect(tray.getByRole("button", { name: "opus-newer" })).toBeVisible({ timeout: 60_000 });
  // The session runs opus-old, which left the list: still named, not shown as the default.
  await expect(b.page.getByTestId("switch-model")).toContainText("opus-old");
  await expect(tray.getByTestId("gone-model")).toContainText("opus-old");
  await screenshot(b.app, "studio", "remote-new-model-tray", b.page);
  await theme(b.page, "dark");
  await screenshot(b.app, "studio", "remote-new-model-tray-dark", b.page);
  await theme(b.page, "light");
  expect(await b.page.evaluate(() => (window as unknown as { notReloaded?: boolean }).notReloaded)).toBe(true);
});
