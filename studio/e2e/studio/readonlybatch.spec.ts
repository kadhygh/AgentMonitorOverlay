import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchStudio, screenshot, turnOver } from "../support/studio.js";

test("Codex 只读合批: off by default, opt in and back out", async () => {
  const studio = await launchStudio();
  try {
    const { page, app } = studio;
    await page.getByRole("button", { name: "设置" }).click();
    const dialog = page.getByRole("dialog", { name: "设置" });
    await dialog.getByRole("tablist", { name: "测试功能" }).getByRole("tab", { name: "总览" }).click();
    await dialog.getByTestId("experimental-readonly-batch-open").click();
    const toggle = dialog.getByTestId("experimental-detail").getByTestId("experimental-readonly-batch");
    const saved = async () => (await studio.api<{ experimentalFeatures: string[] }>("GET", "/api/settings")).experimentalFeatures;
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect.poll(saved).toEqual(["readonly-batch"]);
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
      await screenshot(app, "studio", `readonly-batch-${theme}`, page);
    }
    await toggle.uncheck();
    await expect.poll(saved).toEqual([]);
  } finally {
    await studio.close();
  }
});

test("Codex 只读合批: the real app-server asks before reading; an ask rule stops the entire batch", async () => {
  const studio = await launchStudio();
  try {
    const { page } = studio;
    const path = studio.workspace("batch");
    const ws = await studio.api<{ id: string }>("POST", "/api/workspaces", { path });
    const file = join(path, "notes.txt");
    writeFileSync(file, "sample=before");
    await studio.api("PUT", "/api/settings", { experimentalFeatures: ["readonly-batch"] });
    await studio.api("POST", "/api/permissions/rules", { rules: [{ effect: "allow", kind: "prefix", text: "rg", project: null }, { effect: "allow", kind: "read", text: path, project: null }] });
    const text = `[[mcp: readonly_batch ${JSON.stringify({ commands: [{ kind: "read", path: "notes.txt", startLine: 2, endLine: 2 }, { kind: "search", path: "notes.txt", query: "sample" }, { kind: "files", path: "." }] })}]]`;
    const { session } = await studio.api<{ session: { id: string } }>("POST", "/api/tasks", { title: "合批审批", workspaceId: ws.id, firstSession: { profileId: "codex-mock", text, options: { permission: "ask" } } });
    await page.getByTestId("task-card").filter({ hasText: "合批审批" }).click();
    const card = page.locator('[data-testid="approval"][data-state="pending"]');
    await expect(card).toContainText("readonly_batch", { timeout: 30000 });
    writeFileSync(file, "sample=after\nrange=after");
    await card.getByRole("button", { name: "批准" }).click();
    // The mock's chat reply echoes only the first 200 characters of the tool output.
    await turnOver(studio, session.id, 1);
    const output = () => studio.mock!.requests.at(-1)?.lastTool?.output;
    expect(output()).toContain("sample=after");
    expect(output()).toContain("range=after");
    await studio.api("POST", "/api/permissions/rules", { rules: [{ effect: "ask", kind: "prefix", text: "rg --no-config --files", project: null }] });
    await studio.api("POST", `/api/sessions/${session.id}/messages`, { text });
    await expect(card).toContainText("readonly_batch", { timeout: 30000 });
    await card.getByRole("button", { name: "批准" }).click();
    await turnOver(studio, session.id, 2);
    expect(output()).toContain("整批未执行");
    expect(output()).not.toContain("sample=after");
    expect(output()).not.toContain("range=after");
  } finally {
    await studio.close();
  }
});
