import { expect, test } from "@playwright/test";
import type { CanvasDoc, Session, SessionItem, Task, Workspace, Topic } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// Managed sessions get the AMO MCP automatically: a Codex session (over HTTP with an MCP-only token) and a Claude
// session (in-process) each read the canvas and quote it in their reply. Mock models only.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("Codex and Claude sessions read the canvas through the AMO MCP", async () => {
  studio = await launchStudio();
  const { page } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const topic = await studio.api<Topic>("POST", "/api/topics", { title: "画布" });
  const canvas = await studio.api<CanvasDoc>("GET", `/api/topics/${topic.id}/canvas`);
  await studio.api("PUT", `/api/topics/${topic.id}/canvas`, { ...canvas, groups: [{ id: "g1", title: "掉落表", workspaceId: ws.id, rect: { x: 0, y: 0, w: 400, h: 300 } }] });

  for (const [profileId, title] of [
    ["codex-mock", "Codex 读画布"],
    ["claude-mock", "Claude 读画布"],
  ] as const) {
    await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", {
      title,
      workspaceId: ws.id, topicId: topic.id,
      firstSession: { profileId, text: "[[mcp: canvas_read]]" },
    });
    // Back to the board from the task before; the first time there is none (2026-12-01: a click waiting for a button
    // that never came, caught, cost 30 s a test).
    const back = page.getByRole("button", { name: "返回看板" });
    if (await back.isVisible()) await back.click();
    await page.getByTestId("task-card").filter({ hasText: title }).click();
    try {
      await expect(page.getByTestId("msg-agent").last()).toContainText("MOCK-MCP:", { timeout: 60_000 });
    } catch (err) {
      const tools = profileId === "codex-mock" ? studio.mock!.requests.at(-1)?.tools : studio.claudeMock!.requests.at(-1)?.tools;
      console.log(`${profileId} offered tools:`, JSON.stringify(tools));
      throw err;
    }
    await expect(page.getByTestId("msg-agent").last()).toContainText("分组「掉落表」（工作区 alpha）");
  }
  await screenshot(studio.app, "stage-4", "S4-07-mcp-canvas", page);
});

test("Codex and Claude sessions record progress on their own task through the AMO MCP", async () => {
  studio = await launchStudio();
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const topic = await studio.api<Topic>("POST", "/api/topics", { title: "画布" });
  for (const [profileId, title] of [
    ["codex-mock", "Codex 记进度"],
    ["claude-mock", "Claude 记进度"],
  ] as const) {
    const { task, session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", {
      title,
      workspaceId: ws.id, topicId: topic.id,
      firstSession: { profileId, text: `[[mcp: task_note_add {"text":"${title}：导入已改完"}]]` },
    });
    // Writing to its own task needs no approval; the note carries the session that wrote it.
    await expect
      .poll(async () => (await studio!.api<Array<{ sessionId: string | null; text: string }>>("GET", `/api/tasks/${task.id}/notes`)).map((n) => [n.sessionId, n.text]), { timeout: 60_000 })
      .toEqual([[session.id, `${title}：导入已改完`]]);
    const items = await studio.api<Array<{ type: string }>>("GET", `/api/sessions/${session.id}/items`);
    expect(items.some((i) => i.type === "approval")).toBe(false);
  }
});

test("canvas changes from Codex and Claude sessions wait for the person's approval", async () => {
  studio = await launchStudio();
  const { page } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const topic = await studio.api<Topic>("POST", "/api/topics", { title: "画布" });
  const groups = async () => (await studio!.api<CanvasDoc>("GET", `/api/topics/${topic.id}/canvas`)).groups.map((g) => g.title);
  for (const [profileId, title] of [
    ["codex-mock", "Codex 建的组"],
    ["claude-mock", "Claude 建的组"],
  ] as const) {
    // canvas_group_create needs the person's approval, so amo_tools does not call it for a session that lacks it: the
    // session loads 画布整理 first (AMO MCP 瘦身, 2026-11-26; Claude: at once, Codex: from its next turn).
    const { session } = await studio.api<{ session: Session }>("POST", "/api/tasks", {
      title,
      workspaceId: ws.id, topicId: topic.id,
      firstSession: { profileId, text: `[[mcp: amo_tools {"load":["canvas"]}]]` },
    });
    const replies = async () => (await studio!.api<SessionItem[]>("GET", `/api/sessions/${session.id}/items`)).filter((i) => i.type === "agent" && !i.streaming).length;
    await expect.poll(replies, { timeout: 60_000 }).toBe(1);
    await studio.api("POST", `/api/sessions/${session.id}/messages`, { text: `[[mcp: canvas_group_create {"title":"${title}"}]]` });
    const back = page.getByRole("button", { name: "返回看板" });
    if (await back.isVisible()) await back.click();
    await page.getByTestId("task-card").filter({ hasText: title }).click();
    // Codex asks through an MCP elicitation, Claude through canUseTool: both become the same approval card.
    const card = page.getByTestId("approval").last();
    await expect(card).toHaveAttribute("data-state", "pending", { timeout: 60_000 });
    await expect(card).toContainText("canvas_group_create");
    expect(await groups()).not.toContain(title);
    await card.getByRole("button", { name: "批准" }).click();
    await expect.poll(replies, { timeout: 60_000 }).toBe(2);
    await expect(page.getByTestId("msg-agent").last()).toContainText("MOCK-MCP:", { timeout: 60_000 });
    expect(await groups()).toContain(title);
  }
  await page.getByRole("button", { name: "画布", exact: true }).click();
  await expect(page.locator(".group-title", { hasText: "Claude 建的组" })).toBeVisible();
  await expect(page.locator(".group-title", { hasText: "Codex 建的组" })).toBeVisible();
  await screenshot(studio.app, "stage-5", "S5-05-canvas-writes", page);
});

test("an agent removing a project waits for the person, and the card says what goes with it (2026-11-18)", async () => {
  studio = await launchStudio();
  const { page } = studio;
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const beta = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("beta") });
  await studio.api("POST", "/api/tasks", { title: "掉落表", workspaceId: beta.id });
  // project_remove is in 项目管理, which no session has by default and amo_tools does not call (it needs approval): the
  // session loads it first (AMO MCP 瘦身, 2026-11-26; Claude: callable at once).
  const { session } = await studio.api<{ session: Session }>("POST", "/api/tasks", { title: "整理项目", workspaceId: alpha.id, firstSession: { profileId: "claude-mock", text: `[[mcp: amo_tools {"load":["projects"]}]]` } });
  const replies = async () => (await studio!.api<SessionItem[]>("GET", `/api/sessions/${session.id}/items`)).filter((i) => i.type === "agent" && !i.streaming).length;
  await expect.poll(replies, { timeout: 60_000 }).toBe(1);
  await studio.api("POST", `/api/sessions/${session.id}/messages`, { text: `[[mcp: project_remove {"workspace":"beta"}]]` });
  await page.getByTestId("task-card").filter({ hasText: "整理项目" }).click();
  // The note under the card comes from the tool (approvalNote), read before anything changes.
  const card = page.getByTestId("approval").last();
  await expect(card).toHaveAttribute("data-state", "pending", { timeout: 60_000 });
  await expect(card).toContainText("从 Studio 里移除项目「beta」");
  await expect(card).toContainText("它的 1 个任务（「掉落表」）和这些任务的会话一起归档");
  await screenshot(studio.app, "studio", "ai-project-remove-approval", page);
  await card.getByRole("button", { name: "拒绝" }).click();
  await expect.poll(replies, { timeout: 60_000 }).toBe(2);
  const state = await studio.api<{ workspaces: Workspace[] }>("GET", "/api/state");
  const kept = state.workspaces.find((w) => w.id === beta.id);
  expect(kept).toBeTruthy();
  expect(kept!.archivedAt ?? null).toBeNull();
});
