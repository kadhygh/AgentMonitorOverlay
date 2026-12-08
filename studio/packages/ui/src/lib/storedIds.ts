import { useCallback, useEffect, useRef, useState } from "react";
import { readStoredJson, writeStoredJson } from "./stored.js";

// A list of ids kept per machine in localStorage, followed across windows: what Focus pins and opens (2026-10-21), the
// sessions folded in a task's session tree (10-22).

export function readIds(key: string): string[] {
  const list = readStoredJson(key);
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
}

/** The same list elsewhere in this window (a storage event only reaches the others). */
const CHANGED = "amo:stored-ids";

/** A list of ids kept under `key`: whether one is in it, and putting it in or taking it out (first-come order). */
export function useStoredIds(key: string): { ids: readonly string[]; has(id: string): boolean; toggle(id: string): void; keepOnly(live: ReadonlySet<string>): void } {
  const [ids, setIds] = useState<string[]>(() => readIds(key));
  const now = useRef(ids);
  useEffect(() => {
    const take = (next: string[]) => {
      now.current = next;
      setIds(next);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === key || e.key === null) take(readIds(key));
    };
    const onChanged = (e: Event) => {
      const to = (e as CustomEvent<{ key: string; ids: string[] }>).detail;
      if (to.key === key) take(to.ids);
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(CHANGED, onChanged);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(CHANGED, onChanged);
    };
  }, [key]);
  const update = useCallback(
    (f: (cur: string[]) => string[]) => {
      const cur = now.current;
      const next = f(cur);
      if (next.length === cur.length && next.every((x, i) => x === cur[i])) return;
      writeStoredJson(key, next);
      window.dispatchEvent(new CustomEvent(CHANGED, { detail: { key, ids: next } }));
    },
    [key],
  );
  return {
    ids,
    has: (id) => ids.includes(id),
    toggle: (id) => update((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id])),
    keepOnly: (live) => update((cur) => cur.filter((x) => live.has(x))),
  };
}
