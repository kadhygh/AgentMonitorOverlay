import { useEffect, useState } from "react";
import { readStoredJson, writeStoredJson } from "./stored.js";
import type { HostLink } from "../host/client.js";
import { useSettings } from "../settings/useSettings.js";

// Topics stay local. Once the old project pins are copied to the Host, pickers use the sidebar's project order. Pins
// come first wherever they are picked: the new-task chips, @ and # while typing, @ tasks in a conversation.

export type PinKind = "topic" | "project";
export interface Pins {
  topic: readonly string[];
  project: readonly string[];
}

const KEY = "amo.pins";
const EVENT = "amo:pins";

function read(): Pins {
  const p = readStoredJson(KEY) as Partial<Pins> | null | undefined;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return { topic: list(p?.topic), project: list(p?.project) };
}

export function togglePin(kind: "topic", id: string): void {
  const pins = read();
  const list = pins[kind].includes(id) ? pins[kind].filter((x) => x !== id) : [...pins[kind], id];
  writeStoredJson(KEY, { ...pins, [kind]: list });
  window.dispatchEvent(new Event(EVENT));
}

export function usePins(link: HostLink): Pins & { legacyProjects: readonly string[]; has(kind: PinKind, id: string): boolean } {
  const [pins, setPins] = useState<Pins>(read);
  useEffect(() => {
    const refresh = () => setPins(read());
    const onStorage = (e: StorageEvent) => e.key === KEY && refresh();
    window.addEventListener(EVENT, refresh);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(EVENT, refresh);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  const settings = useSettings(link);
  const project = settings?.navPins?.filter((p) => p.kind === "project").map((p) => p.id) ?? pins.project;
  return { topic: pins.topic, project, legacyProjects: pins.project, has: (kind, id) => (kind === "project" ? project : pins.topic).includes(id) };
}

/** Pinned first (in pin order), the rest after in their own order. */
export function pinnedFirst<T>(items: readonly T[], pinned: readonly string[], id: (item: T) => string): T[] {
  const rank = (x: T) => {
    const i = pinned.indexOf(id(x));
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  return items.map((x, i) => ({ x, i })).sort((a, b) => rank(a.x) - rank(b.x) || a.i - b.i).map((e) => e.x);
}
