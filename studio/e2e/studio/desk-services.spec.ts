/// <reference lib="dom" />
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Frame } from "@playwright/test";
import type { DeskInfo, DeskService, Session, Task } from "@amo-studio/protocol";
import { listenInStudioRange } from "@amo-studio/testkit";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// 工作台服务 (R3-21 D, 2026-12-07, plans/done/desk-components.md): the page starts a service of a few lines with amo.services,
// the person allows it in AMO's dialog (once per service), the page reaches it with the url and token it is given; the
// 工作台's head has 「服务 1/2」 and its panel.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

const SERVER = `
import { createServer } from "node:http";
console.log("服务起来了：" + (process.argv[2] ?? "第一版"));
createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url !== "/health" && !req.url.endsWith("?token=" + process.env.AMO_SERVICE_TOKEN)) res.statusCode = 403;
  res.end(res.statusCode === 403 ? "要口令" : process.argv[2] ?? "第一版");
}).listen(Number(process.env.AMO_SERVICE_PORT), "127.0.0.1");
`;
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>工作台</title></head><body><h1>工作台</h1><button id="go">启动数据服务</button><p id="out">…</p>
<script>
window.heard = [];
function show(t) { document.getElementById("out").textContent = t; }
amo.on("services", function (list) {
  var s = list.filter(function (x) { return x.name === "data"; })[0];
  window.heard.push(s.state);
  if (s.state === "running") fetch(s.url + "/all?token=" + s.token).then(function (r) { return r.text(); }).then(function (t) { show("拿到：" + t); });
  if (s.state === "stopped") show("停着");
});
document.getElementById("go").onclick = function () { amo.services.start("data").catch(function (e) { show("没起来：" + e.message); }); };
</script></body></html>`;

async function deskFrame(): Promise<Frame> {
  const handle = await studio!.page.getByTestId("desk-frame").elementHandle();
  return (await handle!.contentFrame())!;
}

async function darkShot(name: string): Promise<void> {
  const { page, app } = studio!;
  await screenshot(app, "studio", name, page);
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await screenshot(app, "studio", `${name}-dark`, page);
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
}

test("工作台服务: the page starts one, the person allows it once in AMO's dialog; 「服务 1/2」 and its panel start, stop, show the log and set 自动启动", async () => {
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const folder = join(root, "AMO 工作台");
  studio = await launchStudio({ root, env: { AMO_STUDIO_DESK_DIR: folder } });
  const { page } = studio;
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  const info = await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const { task } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "工作台主控", workspaceId: info.workspaceId, firstSession: { profileId: "codex-mock", text: "你好" } });
  await studio.api("POST", "/api/desk/task", { taskId: task.id });
  await studio.api("PUT", "/api/desk/file", { path: "page.html", text: PAGE });

  await page.getByTestId("nav-desk").click();
  await expect(page.frameLocator('[data-testid="desk-frame"]').locator("#go")).toBeVisible();
  // No services: no button.
  await expect(page.getByTestId("desk-squads-open")).toBeVisible();
  await expect(page.getByTestId("desk-services-open")).toHaveCount(0);

  // A port free now, for the service.
  const hold = createServer();
  const port = await listenInStudioRange(hold);
  await new Promise((r) => hold.close(r));
  const def = (name: string, more: Record<string, unknown>) => {
    mkdirSync(join(folder, "服务", name), { recursive: true });
    writeFileSync(join(folder, "服务", name, "server.mjs"), SERVER);
    writeFileSync(join(folder, "服务", name, "service.json"), JSON.stringify({ schema: 1, name, ...more }, null, 2));
  };
  const data = { title: "工作台数据服务", brief: "把看板要的数据拼好放在内存里，页面一次取走", port, health: "/health" };
  def("data", { ...data, command: "node server.mjs" });
  def("watch", { title: "盯打包机", brief: "每分钟看一次打包机", command: "node watch.mjs", autostart: true });
  const button = page.getByTestId("desk-services-open");
  await expect(button).toContainText("服务 0/2");
  await expect(page.getByTestId("desk-services-bad")).toBeVisible();

  // From the page: AMO asks, outside the frame. Refused, then allowed.
  const f = await deskFrame();
  const ask = page.getByTestId("desk-service-approval");
  await f.locator("#go").click();
  await expect(ask).toContainText("node server.mjs");
  await expect(ask).toContainText(join(folder, "服务", "data"));
  await expect(ask).toContainText(String(port));
  await expect(page.getByTestId("desk-service-approval-yes")).toBeEnabled();
  await darkShot("desk-service-approval");
  await page.getByTestId("desk-service-approval-no").click();
  await expect(f.locator("#out")).toHaveText("没起来：你没有允许启动「工作台数据服务」");
  await expect(ask).toHaveCount(0);
  await f.locator("#go").click();
  await page.getByTestId("desk-service-approval-yes").click();
  await expect(f.locator("#out")).toHaveText("拿到：第一版");
  await expect(button).toContainText("服务 1/2");

  // The panel.
  await button.click();
  const row = page.locator('[data-testid="desk-service"][data-service="data"]');
  const other = page.locator('[data-testid="desk-service"][data-service="watch"]');
  await expect(row.getByTestId("desk-service-state")).toHaveText("✓ 运行中");
  await expect(other.getByTestId("desk-service-state")).toHaveText("! 等你批准");
  await expect(other.getByTestId("desk-service-allow")).toBeEnabled();
  await row.getByTestId("desk-service-log-open").click();
  await expect(row.getByTestId("desk-service-log")).toContainText("服务起来了：第一版");
  await darkShot("desk-services");
  await row.getByTestId("desk-service-autostart").click();
  await expect(row.getByTestId("desk-service-autostart")).toBeChecked();
  expect(JSON.parse(readFileSync(join(folder, "服务", "data", "service.json"), "utf8"))).toEqual({ schema: 1, name: "data", ...data, command: "node server.mjs", autostart: true });
  await row.getByTestId("desk-service-stop").click();
  await expect(row.getByTestId("desk-service-state")).toHaveText("○ 停着");
  await page.keyboard.press("Escape");
  await expect(f.locator("#out")).toHaveText("停着");
  expect(await f.evaluate(() => (window as unknown as { heard: string[] }).heard)).toEqual(expect.arrayContaining(["starting", "running", "stopped"]));

  // Its command changed: not asked again (C2).
  def("data", { ...data, command: "node server.mjs 第二版" });
  await expect.poll(async () => (await studio!.api<DeskService[]>("GET", "/api/desk/services")).find((s) => s.name === "data")?.command).toBe("node server.mjs 第二版");
  await f.locator("#go").click();
  await expect(f.locator("#out")).toHaveText("拿到：第二版");
  await expect(ask).toHaveCount(0);
});
