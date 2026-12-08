/// <reference lib="dom" />
import type { Locator, Page } from "@playwright/test";

/** Selects `text` inside `scope` (first match, may span inline elements) and right-clicks on the selection (scrolled into view first: a real click needs it on screen). */
export async function selectAndRightClick(page: Page, scope: Locator, text: string): Promise<void> {
  // The menu closes on a scroll, and the end of a turn scrolls the conversation: its row first, then past that scroll
  // (R4-18: the reply shows sooner since a commit no longer waits for the disk, and the click came before the end).
  await page.getByTestId("turn-fork").first().waitFor();
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r())))));
  const box = await select(scope, text, true);
  await page.mouse.click(box.x, box.y, { button: "right" });
}

/** Selects `text` as a mouse drag would end: the selection, then the button released over it (the bar appears). */
export async function selectAndRelease(scope: Locator, text: string): Promise<void> {
  await select(scope, text);
  await scope.evaluate((root) => {
    const r = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
    root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: r.right, clientY: r.bottom }));
  });
}

async function select(scope: Locator, text: string, inView = false): Promise<{ x: number; y: number }> {
  return scope.evaluate(async (root, [wanted, inView]) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let all = "";
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      nodes.push(n as Text);
      all += (n as Text).data;
    }
    const at = all.indexOf(wanted);
    if (at < 0) throw new Error(`text not found: ${wanted}`);
    // A start offset at a node boundary belongs to the next node; an end offset to the previous one.
    const locate = (offset: number, isEnd: boolean) => {
      let pos = 0;
      for (const n of nodes) {
        if (isEnd ? offset <= pos + n.data.length : offset < pos + n.data.length) return { node: n, offset: offset - pos };
        pos += n.data.length;
      }
      const last = nodes.at(-1)!;
      return { node: last, offset: last.data.length };
    };
    const s = locate(at, false);
    const e = locate(at + wanted.length, true);
    const range = document.createRange();
    range.setStart(s.node, s.offset);
    range.setEnd(e.node, e.offset);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    const off = (b: DOMRect) => b.top < 0 || b.bottom > window.innerHeight;
    if (inView && off(range.getBoundingClientRect())) {
      (s.node.parentElement ?? root).scrollIntoView({ block: "center" });
      // Past the scroll events: a menu opened by the click closes on a scroll.
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    }
    const r = range.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, [text, inView] as const);
}
