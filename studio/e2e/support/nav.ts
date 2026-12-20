import type { Page } from "@playwright/test";

/** The name expands the squad. The context menu opens its page directly. */
export async function openSquad(page: Page, id: string) {
  await page.locator(`[data-testid="nav-squad"][data-squad="${id}"]`).click({ button: "right", timeout: 30_000 });
  await page.getByTestId("nav-squad-open").click();
}
