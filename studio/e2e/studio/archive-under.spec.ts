import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { Session, StateSnapshot, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// 归档做完的子会话 (R5-4, plans/done/archive-subsessions.md): a session still in use with two hundred old ones under it.

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

const DAY = 86_400_000;
/** Waits until it is painted too: a picture taken at once had the colours from before. */
const theme = async (page: Page, which: "light" | "dark") => {
  await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), which);
  await page.waitForTimeout(400);
};

/** Rows under `parent`, copied from it: the columns given differ. */
function seed(db: DatabaseSync, parent: string, rows: Array<Record<string, string | null>>): void {
  const base = db.prepare("SELECT * FROM sessions WHERE id = ?").get(parent) as Record<string, string | number | null>;
  const cols = Object.keys(base);
  const insert = db.prepare(`INSERT INTO sessions (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
  db.exec("BEGIN");
  for (const r of rows) {
    const row: Record<string, string | number | null> = { ...base, id: `s-${randomUUID()}`, parent_id: parent, kind: "sub", status: "completed", runtime_ref: null, rank: null, ...r };
    insert.run(...cols.map((c) => row[c]!));
  }
  db.exec("COMMIT");
}

test("a session's old sub-sessions are archived together, and come back together", async () => {
  test.setTimeout(120_000);
  studio = await launchStudio();
  const { root } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("novel") });
  const { task, session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "小蝴蝶整理", workspaceId: ws.id, firstSession: { profileId: "codex-mock", text: "开始" } });
  await expect.poll(async () => (await studio!.api<StateSnapshot>("GET", "/api/state")).sessions[0]!.status).toBe("idle");
  await studio.close({ keepData: true });

  const at = (days: number, n = 0) => new Date(Date.now() - days * DAY - n * 60_000).toISOString();
  const moved = (iso: string) => ({ created_at: iso, updated_at: iso, ended_at: iso });
  const db = new DatabaseSync(join(root, "data", "studio.db"));
  seed(db, session.id, [
    ...Array.from({ length: 190 }, (_, i) => ({ title: `V2手术 Vol${1 + Math.floor(i / 35)} Ch${i * 4 + 1}-${i * 4 + 4}`, ...moved(at(4 + (i % 5), i)), ...(i % 23 === 7 ? { status: "error" } : {}) })),
    ...Array.from({ length: 13 }, (_, i) => ({ title: `校对 ${i + 1}`, ...moved(at(1, i * 60)) })),
    { title: "换一种开头", kind: "fork", status: "idle", ...moved(at(6)) },
    { title: "整理全书时间线", kind: "main", parent_id: null, started_by: session.id, status: "idle", ...moved(at(5)) },
    { title: "以前单独归档的", ...moved(at(9)), archived_at: at(8), writer: "archived" },
  ]);
  db.close();

  studio = await launchStudio({ root });
  const { page } = studio;
  await page.getByTestId("task-card").filter({ hasText: task.title }).click();
  const rows = page.getByTestId("session-row");
  await expect(rows).toHaveCount(206);
  const live = async () => (await studio!.api<StateSnapshot>("GET", "/api/state")).sessions.filter((s) => !s.archivedAt).length;

  // ⋯ has it too; a row with nothing under it only 归档会话.
  await rows.first().click();
  await page.getByTestId("session-more").click();
  await expect(page.getByTestId("session-archive-under")).toBeVisible();
  await page.keyboard.press("Escape");
  await rows.nth(1).click({ button: "right" });
  await expect(page.getByTestId("session-row-archive")).toBeVisible();
  await expect(page.getByTestId("session-row-archive-under")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await rows.nth(1).click();
  await rows.first().click({ button: "right" });
  await screenshot(studio.app, "studio", "archive-under-menu", page);
  await page.getByTestId("session-row-archive-under").click();
  const box = page.getByTestId("archive-under");
  // 190 subagents and the 委派会话 ticked, the branch not; the days start folded.
  await expect(page.getByTestId("under-count")).toHaveText("能归档 192 个，勾了 191 个");
  await expect(page.getByTestId("under-row")).toHaveCount(0);
  await screenshot(studio.app, "studio", "archive-under", page);
  await theme(page, "dark");
  await page.getByTestId("under-fold").click();
  await expect(page.getByTestId("under-row")).toHaveCount(192);
  await screenshot(studio.app, "studio", "archive-under-long-dark", page);
  await theme(page, "light");
  await screenshot(studio.app, "studio", "archive-under-long", page);
  await page.getByTestId("under-age-14").click();
  await expect(page.getByTestId("under-empty")).toContainText("没有可以归档的子会话。现在有 205 个：205 个在 14 天内动过。");
  await screenshot(studio.app, "studio", "archive-under-empty", page);
  await page.getByTestId("under-empty-next").click();
  await page.getByTestId("under-age-3").click();
  await page.getByTestId("under-fold").click();
  await page.getByTestId("under-row").filter({ hasText: "整理全书时间线" }).getByRole("checkbox").uncheck();
  await page.getByTestId("under-archive").click();
  await expect(page.getByTestId("under-done")).toContainText("已归档 190 个子会话，还留着 15 个。");
  await expect(rows).toHaveCount(16);
  await page.getByTestId("under-undo").click();
  await expect(rows).toHaveCount(206);
  expect(await live()).toBe(206);

  // Again, then from 已归档: one row for the batch; the one archived before stays.
  await expect(page.getByTestId("under-count")).toHaveText("能归档 192 个，勾了 191 个");
  await page.getByTestId("under-archive").click();
  await screenshot(studio.app, "studio", "archive-under-done", page);
  await page.getByTestId("under-close").click();
  await expect(box).toHaveCount(0);
  await expect(rows).toHaveCount(15);
  // The one in front went along: the session above it is in front now.
  await expect(rows.first()).toHaveAttribute("aria-current", "true");
  await page.getByTestId("archived-toggle").click();
  await expect(page.getByTestId("archived-batch")).toContainText("一起归档了 191 个");
  await expect(page.getByTestId("archived-row")).toHaveCount(1);
  await screenshot(studio.app, "studio", "archive-under-batch", page);
  await theme(page, "dark");
  await screenshot(studio.app, "studio", "archive-under-batch-dark", page);
  await page.getByTestId("archived-batch-restore").click();
  await expect(rows).toHaveCount(206);
  await expect(page.getByTestId("archived-batch")).toHaveCount(0);
  await expect(page.getByTestId("archived-row")).toHaveCount(1);
});
