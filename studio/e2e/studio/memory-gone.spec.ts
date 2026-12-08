import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { StateSnapshot, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// R4-16 (2026-12-08): Claude Code deleted the record of a session not touched for 30 days. The person is asked before a
// message starts an empty conversation; cancelled, their words are still in the composer.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("a message to a Claude session whose record was deleted asks first", async () => {
  studio = await launchStudio();
  const { page } = studio;
  await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  await page.getByRole("button", { name: "+ 新任务" }).click();
  await page.getByRole("group", { name: "项目" }).getByRole("button", { name: "alpha" }).click();
  await page.getByRole("group", { name: "模型" }).getByTestId("model-tile").filter({ hasText: "Mock Claude" }).click();
  await page.getByLabel("第一句话").fill("很久以前聊的");
  await page.getByLabel("第一句话").press("Enter");
  await expect(page.getByTestId("msg-agent").last()).toContainText("MOCK: 很久以前聊的", { timeout: 60_000 });
  const session = (await studio.api<StateSnapshot>("GET", "/api/state")).sessions[0]!;
  await expect.poll(async () => (await studio!.api<StateSnapshot>("GET", "/api/state")).sessions[0]!.status).toBe("idle");
  // Archiving closes its process, as 30 days do.
  await studio.api("POST", `/api/sessions/${session.id}/archive`);
  await studio.api("POST", `/api/sessions/${session.id}/unarchive`);
  const projects = join(studio.dataDir, "claude-home", "projects");
  await expect
    .poll(() => {
      for (const dir of readdirSync(projects)) rmSync(join(projects, dir, `${session.runtimeRef}.jsonl`), { force: true });
      return readdirSync(projects).some((dir) => readdirSync(join(projects, dir)).includes(`${session.runtimeRef}.jsonl`));
    })
    .toBe(false);

  const composer = page.getByLabel("输入消息");
  const ask = page.getByTestId("start-over-confirm");
  await composer.fill("接着上次的做");
  await composer.press("Enter");
  await expect(ask).toContainText("Claude 那边的记录已被清理，模型不记得上面的对话。");
  await expect(composer).toHaveValue("接着上次的做");
  await screenshot(studio.app, "memory-gone", "memory-gone-01-ask", page);
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await screenshot(studio.app, "memory-gone", "memory-gone-02-ask-dark", page);
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  await ask.getByRole("button", { name: "取消" }).click();
  await expect(ask).toHaveCount(0);
  await expect(composer).toHaveValue("接着上次的做");
  await expect(page.getByTestId("msg-user")).toHaveCount(1);

  await composer.press("Enter");
  await ask.getByTestId("confirm-action").click();
  await expect(page.getByTestId("msg-agent").last()).toContainText("MOCK: 接着上次的做", { timeout: 60_000 });
  await expect(composer).toHaveValue("");
  await expect(page.getByText("从这里重新开始：Claude 那边没有上面的对话了")).toBeVisible();
  await expect(page.getByTestId("msg-user").last()).not.toContainText("你看不到之前的内容");
  await screenshot(studio.app, "memory-gone", "memory-gone-03-started-over", page);
});
