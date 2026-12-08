import type { Annotation } from "@amo-studio/protocol";
import { REVEAL_ITEM_EVENT } from "../chat/Transcript.js";
import { showToast } from "../lib/toast.js";
import { flashAnnotation, scrollToBox } from "../review/highlights.js";
import { flash } from "./ReplyNav.js";

/**
 * Scrolls to the annotated text of a reply and flashes it (its block, where highlights are not available). One in a
 * folded turn, or in a 领队's turn with a 队员 (shown in 全部按时间看 only), is brought out first and looked for again once
 * it has rendered, `tries` times at most; a reply that is gone is said so.
 */
export function locateAnnotation(a: Annotation, tries = 8): void {
  const reply = document.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(a.itemId)}"]`);
  if (reply && flashAnnotation(a.id)) return;
  if (!reply) {
    if (tries <= 0) return showToast("找不到这段原文，可能已经不在这个对话里了");
    window.dispatchEvent(new CustomEvent(REVEAL_ITEM_EVENT, { detail: a.itemId }));
    requestAnimationFrame(() => requestAnimationFrame(() => locateAnnotation(a, tries - 1)));
    return;
  }
  const blocks = [...reply.querySelectorAll<HTMLElement>("[data-src-start]")];
  const target =
    blocks.find((b) => Number(b.dataset.srcStart) < a.end && Number(b.dataset.srcEnd) > a.start) ??
    blocks.find((b) => b.textContent?.includes(a.quote)) ??
    reply;
  scrollToBox(target, () => target.getBoundingClientRect());
  flash(target);
}
