import { useEffect, useState } from "react";
import { readStored, writeStored } from "../lib/stored.js";

/** The left column folded to a strip (2026-10-14), remembered per window. */
const KEY = "amo.navCollapsed";
const CHANGED = "amo:nav-collapsed";

/**
 * Whether the left column is folded, for it and for the shell (R6-32): while it is open its 快速找 takes Ctrl K and the
 * title bar's 搜索 is not drawn; folded, that one is back.
 */
export function useNavCollapsed(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => readStored(KEY) === "1");
  useEffect(() => {
    const take = () => setOn(readStored(KEY) === "1");
    window.addEventListener(CHANGED, take);
    return () => window.removeEventListener(CHANGED, take);
  }, []);
  return [
    on,
    (next) => {
      writeStored(KEY, next ? "1" : "0");
      window.dispatchEvent(new Event(CHANGED));
    },
  ];
}
