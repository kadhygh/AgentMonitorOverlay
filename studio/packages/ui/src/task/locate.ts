import { useEffect, useRef } from "react";
import type { Annotation, SessionItem } from "@amo-studio/protocol";
import { REVEAL_ITEM_EVENT } from "../chat/Transcript.js";
import type { Passage } from "../host/client.js";
import { showToast } from "../lib/toast.js";
import { annotationRange, flashAnnotation, flashRange, highlightsSupported, scrollToBox } from "../review/highlights.js";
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

/** Opened at a bookmarked passage (书签): scrolled to and flashed, once, when its reply has come in. */
export function usePassage(passage: Passage | null | undefined, items: readonly SessionItem[]): void {
  const shown = useRef<Passage | null>(null);
  useEffect(() => {
    if (!passage || shown.current === passage || !items.some((i) => i.id === passage.itemId)) return;
    shown.current = passage;
    requestAnimationFrame(() => locatePassage(passage, items, 8));
  }, [passage, items]);
}

/** Scrolls to a bookmarked passage and flashes just its text (its block, where highlights are not available). */
function locatePassage(p: Passage, items: readonly SessionItem[], tries: number): void {
  const reply = document.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(p.itemId)}"]`);
  if (!reply) {
    // In a folded turn: unfold it, then look again once it has rendered.
    if (tries <= 0) return;
    window.dispatchEvent(new CustomEvent(REVEAL_ITEM_EVENT, { detail: p.itemId }));
    requestAnimationFrame(() => requestAnimationFrame(() => locatePassage(p, items, tries - 1)));
    return;
  }
  const item = items.find((i) => i.id === p.itemId);
  const source = item?.type === "agent" ? item.markdown : null;
  const range = source !== null && highlightsSupported() ? annotationRange(reply, p, source) : null;
  if (range) return flashRange(range);
  const target = [...reply.querySelectorAll<HTMLElement>("[data-src-start]")].find((b) => Number(b.dataset.srcStart) < p.end && Number(b.dataset.srcEnd) > p.start) ?? reply;
  scrollToBox(target, () => target.getBoundingClientRect());
  flash(target);
}
