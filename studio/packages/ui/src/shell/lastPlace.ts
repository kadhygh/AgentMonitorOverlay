import type { Scope } from "../board/Board.js";
import type { View } from "./views.js";
import { readStoredJson, writeStoredJson } from "../lib/stored.js";

// Where the workbench was left (2026-10-15): the page (board, canvas, new task, or a task) and the left column's scope,
// and per task the session last looked at. A restart or reload comes back there. Kept in this window profile's storage.

const PLACE_KEY = "amo.lastPlace";
const SESSIONS_KEY = "amo.lastSessions";
const MAX_SESSIONS = 100;

type Back = { kind: "list" } | { kind: "board" } | { kind: "canvas" } | { kind: "panorama" } | { kind: "desk" };
type SavedView = { kind: "list" } | { kind: "board" } | { kind: "canvas" } | { kind: "panorama" } | { kind: "desk" } | { kind: "new" } | { kind: "squad"; squadId: string } | { kind: "task"; taskId: string; back?: Back };

const isBack = (v: unknown): v is Back => !!v && typeof v === "object" && ((v as Back).kind === "list" || (v as Back).kind === "board" || (v as Back).kind === "canvas" || (v as Back).kind === "panorama" || (v as Back).kind === "desk");

const readJson = readStoredJson;
const writeJson = writeStoredJson;

function scopeOf(v: unknown): Scope {
  const s = v as { kind?: unknown; id?: unknown } | null;
  if (s && (s.kind === "topic" || s.kind === "workspace") && typeof s.id === "string") return { kind: s.kind, id: s.id };
  return { kind: "all" };
}

function lastSessions(): Record<string, string> {
  const v = readJson(SESSIONS_KEY);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {};
}

/** The place to open at: the page last left (a task with the session last looked at in it) and the scope. */
export function readPlace(): { view: View; scope: Scope } {
  const p = readJson(PLACE_KEY) as { view?: SavedView; scope?: unknown } | null | undefined;
  const scope = scopeOf(p?.scope);
  const v = p?.view;
  if (v?.kind === "task" && typeof v.taskId === "string") {
    const sessionId = lastSessions()[v.taskId];
    return { view: { kind: "task", taskId: v.taskId, ...(typeof sessionId === "string" ? { sessionId } : {}), ...(isBack(v.back) ? { back: v.back } : {}) }, scope };
  }
  if (v?.kind === "board" || v?.kind === "canvas" || v?.kind === "panorama" || v?.kind === "desk" || v?.kind === "new") return { view: { kind: v.kind }, scope };
  if (v?.kind === "squad" && typeof v.squadId === "string") return { view: { kind: "squad", squadId: v.squadId }, scope };
  // 任务列表 (2026-12-01) is the home page.
  return { view: { kind: "list" }, scope };
}

/** Keeps the page and scope in front (other pages come back as the list). */
export function savePlace(view: View, scope: Scope): void {
  const saved: SavedView =
    view.kind === "task"
      ? { kind: "task", taskId: view.taskId, ...(isBack(view.back) ? { back: { kind: view.back.kind } } : {}) }
      : view.kind === "board" || view.kind === "canvas" || view.kind === "panorama" || view.kind === "desk" || view.kind === "new"
        ? { kind: view.kind }
        : view.kind === "squad"
          ? { kind: "squad", squadId: view.squadId }
          : { kind: "list" };
  writeJson(PLACE_KEY, { view: saved, scope });
}

/** The session looked at in a task; the most recent tasks only. */
export function rememberSession(taskId: string, sessionId: string): void {
  const all = lastSessions();
  if (all[taskId] === sessionId) return;
  delete all[taskId];
  const kept = Object.entries(all).slice(-(MAX_SESSIONS - 1));
  writeJson(SESSIONS_KEY, Object.fromEntries([...kept, [taskId, sessionId]]));
}
