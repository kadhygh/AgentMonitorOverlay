import { expect, test } from "@playwright/test";
import type { HostEvent, Session, SessionItem, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, longTurn, type Studio } from "../support/studio.js";

// While a reply streams only its own turn is drawn again, and its text comes in pieces of 50 ms (R4-5,
// plans/long-conversation.md): the turns before it still show what changes in them, and reading them is not disturbed.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("while a reply streams, an older turn still changes, folds and keeps its selection, and the place read stays", async () => {
  studio = await launchStudio({ transcriptView: "standard" });
  const { page } = studio;
  // The page's socket, to hand it an event as the Host would (the mock model changes nothing in a finished turn).
  await page.addInitScript(() => {
    const Real = window.WebSocket;
    window.WebSocket = class extends Real {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        (window as unknown as { hostSocket: WebSocket }).hostSocket = this;
      }
    };
  });
  const push = (event: HostEvent) => page.evaluate((data) => (window as unknown as { hostSocket: WebSocket }).hostSocket.dispatchEvent(new MessageEvent("message", { data })), JSON.stringify(event));

  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  const { session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "输出中", workspaceId: ws.id, firstSession: { profileId: "codex-mock", text: `[[think]] ${longTurn(1)}` } });
  await page.reload();
  await page.getByTestId("task-card").first().click();
  const old = page.getByTestId("turn").first();
  const fold = old.getByTestId("turn-fold");
  await expect(fold).toHaveAttribute("aria-expanded", "false", { timeout: 30_000 });

  await page.getByLabel("输入消息").fill("[[slow]] 第二轮");
  await page.getByLabel("输入消息").press("Enter");
  const reply = page.getByTestId("turn").nth(1).getByTestId("msg-agent");
  const words = async () => ((await reply.textContent()) ?? "").split("slow").length - 1;
  await expect(reply).toContainText("slow", { timeout: 30_000 });

  // Read further up, with a passage selected.
  const thread = page.getByTestId("thread");
  await thread.hover();
  await page.mouse.wheel(0, -3000);
  await expect.poll(() => thread.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeGreaterThan(300);
  const passage = old.getByTestId("msg-agent").locator("p").nth(5);
  await passage.evaluate((el) => window.getSelection()!.selectAllChildren(el));
  const selected = await passage.textContent();
  const top = await passage.evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const before = await words();
  await expect.poll(words).toBeGreaterThan(before + 3);
  expect(await page.evaluate(() => window.getSelection()!.toString().trim())).toBe(selected);
  expect(Math.abs((await passage.evaluate((el) => Math.round(el.getBoundingClientRect().top))) - top)).toBeLessThanOrEqual(1);

  // The old turn's work opens, and rows of it that change late are shown as they come.
  await fold.evaluate((el) => (el as HTMLElement).click());
  await expect(fold).toHaveAttribute("aria-expanded", "true");
  const items = await studio.api<SessionItem[]>("GET", `/api/sessions/${session.id}/items`);
  const thought = items.find((i) => i.type === "reasoning")!;
  const tool: SessionItem = { id: thought.id, sessionId: session.id, seq: thought.seq, createdAt: thought.createdAt, ...(thought.raw ? { raw: thought.raw } : {}), type: "tool", name: "shell", kind: "command", summary: "npm test", status: "completed" };
  await expect(old).not.toContainText("执行了命令");
  await push({ type: "item.updated", seq: 0, item: tool });
  await expect(old).toContainText("执行了命令");
  const answer = items.find((i) => i.type === "agent")!;
  await push({ type: "item.updated", seq: 0, item: { ...answer, markdown: "旧的一轮晚到的更新" } as SessionItem });
  await expect(old.getByTestId("msg-agent")).toHaveText("旧的一轮晚到的更新");
  await fold.evaluate((el) => (el as HTMLElement).click());
  await expect(old).not.toContainText("执行了命令");
  // All of that happened while the reply was still coming.
  await expect(page.getByTestId("turn").nth(1)).toHaveAttribute("data-running", "true");

  // Nothing of the reply is lost.
  await expect(page.getByTestId("turn").nth(1)).not.toHaveAttribute("data-running", "true", { timeout: 30_000 });
  expect(await words()).toBe(40);
});
