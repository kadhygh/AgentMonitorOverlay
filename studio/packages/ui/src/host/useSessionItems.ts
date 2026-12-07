import { useEffect, useState } from "react";
import type { HostEvent, SessionItem } from "@amo-studio/protocol";
import { call, type HostLink } from "./client.js";
import { onHostEvent, onHostReconnect } from "./events.js";
import { textBatch } from "./textBatch.js";

// Items of one session, kept live from the Host event bus. While an agent message streams, the stored markdown stays
// empty and deltas accumulate here; the final text arrives with item.updated.

export function applyItemEvent(items: readonly SessionItem[], e: HostEvent, sessionId: string): readonly SessionItem[] {
  switch (e.type) {
    case "item.appended":
      if (e.item.sessionId !== sessionId || items.some((i) => i.id === e.item.id)) return items;
      return [...items, e.item].sort((a, b) => a.seq - b.seq);
    case "item.updated":
      if (e.item.sessionId !== sessionId) return items;
      return items.map((i) => (i.id === e.item.id ? e.item : i));
    case "item.delta":
      return e.sessionId === sessionId ? applyText(items, new Map([[e.itemId, e.append]])) : items;
    default:
      return items;
  }
}

/** Streaming text added to its rows, by item id; the same list when none of them takes any. */
export function applyText(items: readonly SessionItem[], text: ReadonlyMap<string, string>): readonly SessionItem[] {
  let changed = false;
  const next = items.map((i) => {
    const append = text.get(i.id);
    if (append === undefined) return i;
    let grown: SessionItem | undefined;
    if (i.type === "agent" && i.streaming) grown = { ...i, markdown: i.markdown + append };
    else if (i.type === "reasoning" && i.streaming) grown = { ...i, text: i.text + append };
    // A running command's output; the full output arrives with the item's update when it ends.
    else if (i.type === "tool" && i.status === "running") grown = { ...i, detail: (i.detail ?? "") + append };
    if (!grown) return i;
    changed = true;
    return grown;
  });
  return changed ? next : items;
}

/** A session's events turned into changes of its rows: streaming text joined (textBatch.ts), and let out before anything else is handled. */
export function itemFeed(sessionId: string, change: (next: (items: readonly SessionItem[]) => readonly SessionItem[]) => void) {
  const text = textBatch((t) => change((items) => applyText(items, t)));
  return {
    take(e: HostEvent) {
      if (e.type === "item.delta") {
        if (e.sessionId === sessionId) text.add(e);
        return;
      }
      const rows = e.type === "item.appended" || e.type === "item.updated";
      // What happens in other sessions does not cut this one's text short.
      if (rows ? e.item.sessionId !== sessionId : e.type === "session.upserted" && e.session.id !== sessionId) return;
      text.flush();
      if (rows) change((items) => applyItemEvent(items, e, sessionId));
    },
    flush: text.flush,
    stop: text.drop,
  };
}

/** `tail`: only the last that many items, and those that come after (Focus: a session's latest, 2026-10-24). */
export function useSessionItems(link: HostLink, sessionId: string | null, tail?: number) {
  const [items, setItems] = useState<readonly SessionItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setItems([]);
    setError(null);
    if (!sessionId) return;
    let cancelled = false;
    // Subscribe before loading so nothing between the fetch and the subscription is lost.
    const buffered: HostEvent[] = [];
    let loaded = false;
    const feed = itemFeed(sessionId, setItems);
    // What is read now has the text that waits in it, or after it in `buffered`: it must not be added later.
    const reload = () => {
      feed.flush();
      loaded = false;
      void load();
    };
    const offEvent = onHostEvent((e) => {
      // A remote copy caught up many items at once (2026-11-01): read them again, in one go.
      if (e.type === "items.reloaded") {
        if (e.sessionId === sessionId) reload();
        return;
      }
      if (!loaded) buffered.push(e);
      else feed.take(e);
    });
    // Only the latest read counts (a reload can overlap the one before it).
    let reads = 0;
    const load = () => {
      const read = ++reads;
      return call(link, "GET /api/sessions/:id/items", { id: sessionId }, undefined, tail ? { tail: String(tail) } : undefined)
        .then((fetched) => {
          if (cancelled || read !== reads) return;
          let next: readonly SessionItem[] = fetched;
          for (const e of buffered.splice(0)) next = applyItemEvent(next, e, sessionId);
          loaded = true;
          setItems(next);
        })
        .catch((err: unknown) => !cancelled && read === reads && setError(err instanceof Error ? err.message : String(err)));
    };
    const offReconnect = onHostReconnect(reload);
    void load();
    return () => {
      cancelled = true;
      feed.stop();
      offEvent();
      offReconnect();
    };
  }, [link, sessionId, tail]);

  return { items, error };
}
