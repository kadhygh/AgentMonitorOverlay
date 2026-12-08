import { useEffect, useRef } from "react";
import type { ChatMark, FileMark } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import type { SelectionAnchor } from "../lib/selection.js";
import { baseName } from "../attach/refs.js";
import type { FileRef } from "../lib/openin.js";
import { showToast } from "../lib/toast.js";
import { findMark, marksHash, type MarksTarget } from "./logic.js";
import { askBookmarkNote, BookmarkCancelled } from "./NotePrompt.js";

// Opening the marks window (文件标记, S12-D; 书签 since 2026-10-19), its Ctrl+Shift+M key in the workbench, and
// bookmarking a file or a passage from elsewhere.

type MarksBridge = { openMarks?(target: MarksTarget): Promise<void> };

/** Opens (or brings forward) the one bookmarks window, showing `topicId` first; outside Electron, a new tab. */
export function openMarks(target: MarksTarget = {}): void {
  const bridge = window.amo as MarksBridge | undefined;
  if (bridge?.openMarks) void bridge.openMarks(target);
  else window.open(`${location.pathname}${location.search}${marksHash(target)}`, "_blank");
}

/** Ctrl+Shift+M in this window (not a global key): the bookmarks window, at the topic `current()` names. */
export function useMarksShortcut(current: () => MarksTarget): void {
  const ref = useRef(current);
  ref.current = current;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.key.toLowerCase() !== "m") return;
      e.preventDefault();
      openMarks(ref.current());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/**
 * Bookmarks a file (at `line` when given; under the topic of `sessionId`'s task) once the person has written its note
 * (书签说明, 2026-10-20); one already bookmarked comes back as it is, without asking.
 */
export async function addFileMark(link: HostLink, file: FileRef, line?: number | null, sessionId?: string | null): Promise<{ mark: FileMark; created: boolean }> {
  const known = findMark(await call(link, "GET /api/file-marks"), file, line);
  if (known) return { mark: known, created: false };
  const note = await askBookmarkNote(`${baseName(file.path)}${line ? `（第 ${line} 行）` : ""}`);
  if (note === null) throw new BookmarkCancelled();
  return call(link, "POST /api/file-marks", {}, { path: file.path, ...(file.workspaceId ? { workspaceId: file.workspaceId } : {}), ...(line ? { startLine: line } : {}), ...(sessionId ? { sessionId } : {}), ...(note ? { note } : {}) });
}

/** The notice after a bookmark was added. */
export const bookmarkAdded = (what: string) => showToast(`书签添加成功：${what}`);

/** Marks a file (from the file selector and the like); says whether it was new, or why it failed. */
export async function markFile(link: HostLink, path: string, sessionId?: string): Promise<{ ok: true; created: boolean } | { ok: false; error: string; cancelled?: true }> {
  try {
    const r = await addFileMark(link, { path }, null, sessionId);
    return { ok: true, created: r.created };
  } catch (err) {
    if (err instanceof BookmarkCancelled) return { ok: false, error: err.message, cancelled: true };
    return { ok: false, error: err instanceof HostApiError ? err.message : String(err) };
  }
}

/** Where the bookmarks window shows a bookmark: its topic first. */
export const markTarget = (m: { id: string; topicId: string | null }, edit = false): MarksTarget => ({ topicId: m.topicId ?? "none", markId: m.id, ...(edit ? { edit } : {}) });

/**
 * 书签 from a menu (stage 13, as the 书签 button): a file already bookmarked opens the window at it; otherwise it is
 * bookmarked with the note the person writes (at `line` when given; under the topic of `sessionId`'s task).
 */
export async function markOrShow(link: HostLink, file: FileRef, line?: number | null, sessionId?: string | null): Promise<void> {
  const r = await addFileMark(link, file, line, sessionId).catch((err: unknown) => {
    if (err instanceof BookmarkCancelled) return null;
    throw err;
  });
  if (!r) return;
  if (r.created) bookmarkAdded(baseName(file.path));
  else openMarks(markTarget(r.mark));
}

/**
 * Bookmarks a selected passage of a reply under the session's topic (2026-10-19), with the note the person writes; a
 * passage already bookmarked comes back as it is, without asking.
 */
export async function bookmarkPassage(link: HostLink, sessionId: string, anchor: SelectionAnchor): Promise<{ mark: ChatMark; created: boolean }> {
  const known = (await call(link, "GET /api/bookmarks")).find((m): m is ChatMark => m.kind === "chat" && m.itemId === anchor.itemId && m.start === anchor.start && m.end === anchor.end);
  if (known) return { mark: known, created: false };
  const quote = anchor.quote.replace(/\s+/g, " ").trim();
  const note = await askBookmarkNote(`「${quote.length > 60 ? `${quote.slice(0, 60)}…` : quote}」`);
  if (note === null) throw new BookmarkCancelled();
  return call(link, "POST /api/chat-marks", {}, { sessionId, itemId: anchor.itemId, start: anchor.start, end: anchor.end, quote: anchor.quote, prefix: anchor.prefix, suffix: anchor.suffix, ...(note ? { note } : {}) });
}

/** Opens the conversation a passage is in, in the workbench, scrolled to the passage and flashing it (no task: a 小队's, on its page). */
export function openPassage(m: ChatMark): void {
  void window.amo?.openInWorkbench?.({ ...(m.taskId ? { taskId: m.taskId } : {}), sessionId: m.sessionId, passage: { itemId: m.itemId, start: m.start, end: m.end, quote: m.quote } });
}

/** markFile, said in a line ("已标记 a.ts", "a.ts 已经标记过", or the error). */
export async function markFileMessage(link: HostLink, path: string, sessionId?: string): Promise<string> {
  const r = await markFile(link, path, sessionId);
  const name = baseName(path);
  return r.ok ? (r.created ? `书签添加成功：${name}` : `${name} 已经在书签里`) : r.cancelled ? `没有加书签：${name}` : `加书签失败：${r.error}`;
}
