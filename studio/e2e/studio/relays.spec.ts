import { expect, test } from "@playwright/test";
import type { Relay, Session, Task, Topic, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// Stage 16 (the stage 15 design, third part): 传话 — a 主控 asks Studio to say something in another task's session;
// the person confirms it (task page or Focus) when the session it goes into says 先问. 2026-11-25 (plans/mail-release.md):
// it goes in without asking by default; 先问 is the session's (the task's 「别的任务发来的先问我」 went).

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("传话: confirmed from the task page and Focus while the session says 先问, then straight in (stage 16, 11-25)", async () => {
  studio = await launchStudio();
  const { page } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const topic = await studio.api<Topic>("POST", "/api/topics", { title: "迁移" });
  const { task: target, session: targetSession } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", {
    title: "装甲车",
    workspaceId: ws.id,
    topicId: topic.id,
    firstSession: { profileId: "claude-mock", text: "开始迁移装甲车" },
  });
  const relayText = (text: string) => `[[mcp: task_message ${JSON.stringify({ taskId: target.id, text })}]]`;
  await studio.api("PATCH", `/api/sessions/${targetSession.id}`, { askFirst: true });
  const { session: leadSession } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", {
    title: "迁移主控",
    workspaceId: ws.id,
    topicId: topic.id,
    lead: true,
    firstSession: { profileId: "claude-mock", text: relayText("先迁数据表，界面等我通知") },
  });
  await expect.poll(async () => (await studio!.api<Relay[]>("GET", "/api/relays")).map((r) => r.state), { timeout: 60_000 }).toEqual(["pending"]);

  // Focus shows it, answerable in place.
  const opened = studio.app.waitForEvent("window");
  await page.getByRole("button", { name: /^Focus/ }).click();
  const focus = await opened;
  await expect(focus.getByTestId("focus-relay")).toContainText("主控「迁移主控」→「装甲车」", { timeout: 30_000 });

  // The target's page too: 发送 puts it into its session, marked as from the 主控.
  await page.getByTestId("task-card").filter({ hasText: "装甲车" }).click();
  const banner = page.getByTestId("relay-banner");
  await expect(banner).toContainText("先迁数据表，界面等我通知");
  await screenshot(studio.app, "stage-16", "S16-E-relay", page);
  await banner.getByTestId("relay-deliver").click();
  await expect(banner).toHaveCount(0);
  await expect(focus.getByTestId("focus-relay")).toHaveCount(0);
  const thread = page.getByTestId("thread");
  await expect(thread.getByTestId("msg-origin").first()).toContainText("主控「迁移主控」传话", { timeout: 30_000 });
  await expect.poll(async () => (await studio!.api<Relay[]>("GET", "/api/relays"))[0]).toMatchObject({ state: "delivered", sessionId: targetSession.id });

  // 先问 off (the session's switch in the UI comes with stage B): the next one goes straight in.
  await studio.api("PATCH", `/api/sessions/${targetSession.id}`, { askFirst: false });
  await expect.poll(async () => (await studio!.api<{ sessions: Session[] }>("GET", "/api/state")).sessions.find((s) => s.id === targetSession.id)?.askFirst ?? null).toBe(null);
  await studio.api("POST", `/api/sessions/${leadSession.id}/messages`, { text: relayText("计划改了：先做界面") });
  await expect(thread).toContainText("计划改了：先做界面", { timeout: 60_000 });
  await expect(page.getByTestId("relay-banner")).toHaveCount(0);
  expect((await studio.api<Relay[]>("GET", "/api/relays")).map((r) => r.state)).toEqual(["delivered", "delivered"]);
});
