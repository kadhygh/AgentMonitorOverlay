// AMO Studio — e2e of Focus and the 自动档 队员 (R6-33, 2026-12-18; the user: focus 现在也要调整一下，auto 的队员完成不需要提示).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { DeskInfo, DeskSquads, Session, SquadSession, SquadView, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// One 小队 with 队员 of two 档, each handing over and each handing over stuck: Focus tells the person of the 半自动 ones (the
// 小结 row 「你不在的时候：做完 N」, 卡住 as a row of its own and in the count), and of the 自动档 ones says only in the 小队's head
// how many are stuck — their 领队 was woken for them.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

const dark = async (page: Page, shoot: () => Promise<unknown>) => {
  const before = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await page.waitForTimeout(200);
  await shoot();
  await page.evaluate((t) => (t === null ? document.documentElement.removeAttribute("data-theme") : document.documentElement.setAttribute("data-theme", t)), before);
};

test("Focus: an 自动档 队员 that finishes or gets stuck does not ring; a 半自动 one does", async () => {
  test.setTimeout(300_000);
  const root = mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  studio = await launchStudio({ root, home: "list", env: { AMO_STUDIO_DESK_DIR: join(root, "AMO 工作台") } });
  const { page, app } = studio;
  const alpha = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
  await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  await studio.api<DeskInfo>("POST", "/api/desk/setup");
  const { squad, session: leadSession } = await studio.api<{ squad: SquadView; session: Session }>("POST", "/api/desk/squads", { template: "AMO 维护", name: "维护第 6 轮", workspaceId: alpha.id, session: { profileId: "codex-mock", text: "管 AMO 的维护" } });
  const lead = leadSession.id;
  const people = async () => (await studio!.api<DeskSquads>("GET", "/api/desk/squads")).squads.find((q) => q.id === squad.id)!.sessions;
  const who = async (item: string) => (await people()).find((s) => s.item === item);
  const stateOf = async (item: string) => (await who(item))?.state;
  const send = (id: string, text: string) => studio!.api("POST", `/api/sessions/${id}/messages`, { text });
  const leadIdle = () => expect.poll(async () => (await studio!.api<{ sessions: Session[] }>("GET", "/api/state")).sessions.find((s) => s.id === lead)!.status, { timeout: 30_000 }).toBe("idle");
  const member = async (item: string, mode: "semi" | "auto", handoff: { summary: string; stuck?: boolean }, until: SquadSession["state"]) => {
    await leadIdle();
    await send(lead, `[[mcp: desk_session_start ${JSON.stringify({ text: "先看看", item, title: `${item.split(" ")[0]} 的会话`, mode })}]]`);
    await expect.poll(() => stateOf(item), { timeout: 45_000 }).toBe("idle");
    await send((await who(item))!.sessionId, `[[mcp: handoff_submit ${JSON.stringify(handoff)}]]`);
    await expect.poll(() => stateOf(item), { timeout: 30_000 }).toBe(until);
  };

  // Focus first, so what ends afterwards is new to it.
  const opening = app.waitForEvent("window", { predicate: (w) => w.url().endsWith("#focus") });
  await page.getByTestId("focus-toggle").click();
  const focus = await opening;

  // The person has been away from the 领队 for a while: 小结 is of what happened since.
  await focus.evaluate((id) => {
    localStorage.setItem("amo.leadHere", JSON.stringify({ [id]: { at: new Date(Date.now() - 30 * 60_000).toISOString() } }));
    window.dispatchEvent(new Event("amo:lead-here"));
  }, lead);

  // The 自动档 ones first, then the 半自动 ones: when those show, anything the others would have shown is there too.
  await member("A1 · 自动做完", "auto", { summary: "写完了" }, "handed");
  await member("A2 · 自动卡住", "auto", { summary: "缺一份备份，做不下去", stuck: true }, "stuck");
  await member("S1 · 半自动做完", "semi", { summary: "写完了" }, "handed");
  await member("S2 · 半自动卡住", "semi", { summary: "缺一份备份，做不下去", stuck: true }, "stuck");

  const block = focus.locator(`[data-testid="focus-squad"][data-squad="${squad.id}"]`);
  await expect(block.getByTestId("focus-squad-stuck")).toContainText("S2 · 半自动卡住", { timeout: 30_000 });
  // 小结 has the 半自动's work, not the 自动档's.
  const recap = block.getByTestId("focus-lead-words").locator("button.focus-row");
  await expect(recap).toHaveAttribute("title", /S1 · 半自动做完/, { timeout: 30_000 });
  await expect(recap).not.toHaveAttribute("title", /A1/);
  await expect(recap).not.toHaveAttribute("title", /A2/);
  await expect(block.getByTestId("focus-recap")).toContainText("你不在的时候：做完");
  // No 卡住 entry for the 自动档's; the head says there is one stuck, quietly, and counts only the 半自动's.
  await expect(block.getByTestId("focus-squad-stuck").filter({ hasText: "A2" })).toHaveCount(0);
  await expect(block.getByTestId("focus-squad-stuck")).toHaveCount(1);
  await expect(block.getByTestId("focus-squad-quiet")).toHaveText("1 卡住");
  // 2 要你: the 半自动 one and the 领队 (the mock's stopped on the stuck one's words); the 自动档's would make 3.
  await expect(block.locator(".focus-squad-words")).toContainText("2 要你");
  await expect(focus.getByTestId("focus-entry").filter({ hasText: /A1|A2/ })).toHaveCount(0);
  await screenshot(app, "studio", "focus-auto-quiet", focus, "focus");
  await dark(focus, () => screenshot(app, "studio", "focus-auto-quiet-dark", focus, "focus"));

  // 知道了 on the 半自动 one leaves the quiet word where it was.
  await block.getByTestId("focus-squad-ack").click();
  await expect(block.getByTestId("focus-squad-stuck")).toHaveCount(0);
  await expect(block.getByTestId("focus-squad-quiet")).toHaveText("1 卡住");
});
