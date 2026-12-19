import { useEffect, useMemo, useReducer } from "react";
import { attentionKey, type AttentionLevel, type AttentionMap, type Session } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { useSettings } from "../settings/useSettings.js";
import { readIds } from "./storedIds.js";
import { showToast } from "./toast.js";
import type { AttentionControl } from "./AttentionMenu.js";

// 关注 (R6-37, 2026-12-19, plans/attention.md): 追踪 / 正常 / 不打扰, and 我也关心 on a granted task, kept in the Host's
// settings (one copy per computer) and read by Focus, the left column, the top bar and the task page. Until then 追踪
// and 我也关心 were this computer's localStorage (the keys below): moved over once, then only read by an older Studio.

/** Focus 置顶 / 追踪 of a task (2026-10-21). */
export const OLD_PINNED_KEY = "amo.focusPinned";
/** 追踪 of a 小队's session (R4-30). */
export const OLD_TRACKED_KEY = "amo.focusTracked";
/** 我也关心 (2026-11-02). */
export const OLD_ALSO_MINE_KEY = "amo.focusAlsoMine";

/** This computer's older 追踪 and 我也关心 as levels (追踪 wins: it reminds here too). */
export function oldAttention(read: (key: string) => readonly string[] = readIds): Record<string, AttentionLevel> {
  const out: Record<string, AttentionLevel> = {};
  for (const id of read(OLD_ALSO_MINE_KEY)) out[id] = "also";
  for (const id of [...read(OLD_PINNED_KEY), ...read(OLD_TRACKED_KEY)]) out[id] = "track";
  return out;
}

const NO_LINK = { url: "", token: "" };
const EMPTY: AttentionMap = {};
/** One move at a time in this window (each window has its own settings copy and would try). */
let moving = false;
/**
 * What this window just set and the Host has not answered yet: shown at once (a tick that waits for the round trip
 * looks broken, and the menu would show the old level), dropped when the answer comes.
 */
let pending: Record<string, AttentionLevel | null> = {};
const pendingListeners = new Set<() => void>();
const setPending = (key: string, level: AttentionLevel | null | undefined) => {
  const next = { ...pending };
  if (level === undefined) delete next[key];
  else next[key] = level;
  pending = next;
  for (const f of pendingListeners) f();
};

type Target = Pick<Session, "id" | "taskId">;

export interface Attention {
  map: AttentionMap;
  /** The settings have arrived (before that every level reads 正常). */
  ready: boolean;
  level(s: Target): AttentionLevel | null;
  set(s: Target, level: AttentionLevel | null): void;
}

/** What the 关注 menu works on for `t`; `granted`: the devices its task is granted to (我也关心 is offered then). */
export function controlOf(attention: Attention, t: Target, granted: ReadonlyArray<{ name: string }> = []): AttentionControl {
  return { level: attention.level(t), set: (level) => attention.set(t, level), ...(t.taskId && granted.length ? { granted: granted.map((g) => g.name).join("、") } : {}) };
}

export function useAttention(link: HostLink | null): Attention {
  const settings = useSettings(link ?? NO_LINK);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    pendingListeners.add(bump);
    return () => void pendingListeners.delete(bump);
  }, []);
  const saved = settings?.attention ?? EMPTY;
  // The Host's settings caught up: what they say now is the truth.
  useEffect(() => {
    for (const [id, level] of Object.entries(pending)) if ((saved[id] ?? null) === level) setPending(id, undefined);
  }, [saved]);
  const waiting = pending;
  const map = useMemo<AttentionMap>(() => {
    if (!Object.keys(waiting).length) return saved;
    const out: Record<string, AttentionLevel> = { ...saved };
    for (const [id, level] of Object.entries(waiting)) {
      if (level === null) delete out[id];
      else out[id] = level;
    }
    return out;
  }, [saved, waiting]);
  const unset = !!settings && settings.attention === undefined;
  useEffect(() => {
    if (!link?.url || !unset || moving) return;
    const old = oldAttention();
    if (!Object.keys(old).length) return;
    moving = true;
    void call(link, "PUT /api/settings", {}, { attention: old })
      .catch(() => undefined)
      .finally(() => {
        moving = false;
      });
  }, [link?.url, unset]); // eslint-disable-line react-hooks/exhaustive-deps -- the link by its address
  return {
    map,
    ready: !!settings,
    level: (s) => map[attentionKey(s)] ?? null,
    set: (s, level) => {
      if (!link?.url) return;
      const key = attentionKey(s);
      setPending(key, level);
      // Dropped once the settings say so (above); after a failure, or if they never do, after a while.
      call(link, "PUT /api/settings", {}, { attention: { [key]: level } }).then(
        () => setTimeout(() => pending[key] === level && setPending(key, undefined), 5_000),
        (err: unknown) => {
          if (pending[key] === level) setPending(key, undefined);
          showToast(`关注没改成：${err instanceof Error ? err.message : String(err)}`);
        },
      );
    },
  };
}
