import { useEffect, useState } from "react";
import type { FilterChip } from "@amo-studio/protocol";
import { readStoredJson, writeStoredJson } from "../lib/stored.js";
import type { Tier } from "../shell/filter.js";

// 任务列表 (2026-12-01, plans/done/task-list.md): the filter in front, shared by the list and the left column. The chips are
// kept per machine (a restart comes back with them); the typed text lasts as long as the window. Which tiers are
// folded and 按项目分组 are kept per machine too.

const CHIPS_KEY = "amo.taskListChips";
const FOLD_KEY = "amo.taskListFolded";
const GROUP_KEY = "amo.taskListGroupProjects";
const EVENT = "amo:task-list-filter";

export interface ListFilter {
  chips: FilterChip[];
  text: string;
}

const KINDS = new Set(["workspace", "group", "topic", "status"]);
function readChips(): FilterChip[] {
  const v = readStoredJson(CHIPS_KEY);
  if (!Array.isArray(v)) return [];
  return v.filter((c): c is FilterChip => !!c && KINDS.has((c as FilterChip).kind) && typeof (c as FilterChip).value === "string").map((c) => (c.neg ? { kind: c.kind, value: c.value, neg: true } : { kind: c.kind, value: c.value }));
}

let current: ListFilter = { chips: readChips(), text: "" };

export const listFilter = (): ListFilter => current;

/** Changes the filter (both parts unless only one is given) and tells every list and the left column. */
export function setListFilter(next: Partial<ListFilter>): void {
  current = { chips: next.chips ?? current.chips, text: next.text ?? current.text };
  if (next.chips) writeStoredJson(CHIPS_KEY, current.chips);
  window.dispatchEvent(new CustomEvent(EVENT));
}

export function useListFilter(): ListFilter {
  const [f, setF] = useState(current);
  useEffect(() => {
    const on = () => setF(current);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return f;
}

export type FoldKey = Tier | "pinned";
const FOLD_DEFAULT: Record<FoldKey, boolean> = { pinned: false, today: false, recent: false, older: true };

export function readFolds(): Record<FoldKey, boolean> {
  const v = readStoredJson(FOLD_KEY) as Partial<Record<FoldKey, unknown>> | undefined;
  const out = { ...FOLD_DEFAULT };
  for (const k of Object.keys(out) as FoldKey[]) if (typeof v?.[k] === "boolean") out[k] = v[k] as boolean;
  return out;
}

export function writeFolds(folds: Record<FoldKey, boolean>): void {
  writeStoredJson(FOLD_KEY, folds);
}

export const readGroupProjects = (): boolean => readStoredJson(GROUP_KEY) === true;
export const writeGroupProjects = (on: boolean): void => writeStoredJson(GROUP_KEY, on);
