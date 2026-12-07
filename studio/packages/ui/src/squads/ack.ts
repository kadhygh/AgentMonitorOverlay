import { useEffect, useState } from "react";
import { readStoredJson, writeStoredJson } from "../lib/stored.js";

// 「知道了」 on a 小队's session that is 卡住 (R4-2, 2026-12-07): it stays 卡住 but is no longer counted as 要你 — its 领队 may
// have dealt with it another way, and the number would stay for good. Kept per machine (model.ts stuckKey: that one
// stop), followed by every window and every part of one (the left column, the list, the page).

const KEY = "amo.squadStuckAck";
const EVENT = "amo:squad-ack";
const MAX = 200;

function read(): ReadonlySet<string> {
  const v = readStoredJson(KEY);
  return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
}

export function ackStuck(key: string): void {
  writeStoredJson(KEY, [...new Set([...read(), key])].slice(-MAX));
  window.dispatchEvent(new Event(EVENT));
}

export function useStuckAcks(): ReadonlySet<string> {
  const [keys, setKeys] = useState(read);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY || e.key === null) setKeys(read());
    };
    const onLocal = () => setKeys(read());
    window.addEventListener("storage", onStorage);
    window.addEventListener(EVENT, onLocal);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(EVENT, onLocal);
    };
  }, []);
  return keys;
}
