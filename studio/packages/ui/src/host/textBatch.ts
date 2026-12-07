import type { HostEvent } from "@amo-studio/protocol";

type TextDelta = Extract<HostEvent, { type: "item.delta" }>;

/** A streaming reply's text reaches the page at most this often. */
export const TEXT_BATCH_MS = 50;

/**
 * The pieces of streaming text joined for up to TEXT_BATCH_MS, then given on in one go, by item (R4-5, 2026-12-08,
 * plans/long-conversation.md: each piece drawn on its own filled the window's thread at 130 a second). The first after a
 * pause goes on at once. The caller flushes before it handles anything else, so nothing overtakes the text.
 *
 * A window hidden or minimised has its timers slowed to one a second or less: each piece looks at the clock itself, so
 * while text comes it goes on as in a window in sight.
 */
export function textBatch(give: (text: ReadonlyMap<string, string>) => void) {
  let waiting = new Map<string, string>();
  let given = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drop = () => {
    clearTimeout(timer);
    timer = undefined;
    waiting = new Map();
  };
  const flush = () => {
    const text = waiting;
    drop();
    if (!text.size) return;
    given = performance.now();
    give(text);
  };
  return {
    add(e: TextDelta) {
      waiting.set(e.itemId, (waiting.get(e.itemId) ?? "") + e.append);
      const left = given + TEXT_BATCH_MS - performance.now();
      if (left <= 0) flush();
      else timer ??= setTimeout(flush, left);
    },
    flush,
    /** Forgets what waits (another session is shown). */
    drop,
  };
}
