import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

// Comment text not saved yet (S14-A): a new comment being written, or a saved one being edited. It lives here, not
// in the comment box, so it survives what redraws the box elsewhere: 只看改动 / 完整文件, 单栏 / 左右对照, the
// viewer's 文件 / 改动 (the rows move to other chunks, and React makes new boxes). Kept for the window's life.

const texts = new Map<string, string>();
const listeners = new Set<() => void>();

function changed() {
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** A new comment's box: one per project, file and line (`side:line`). */
export const newDraftKey = (workspaceId: string, path: string, rowKey: string) => `new\u0000${workspaceId}\u0000${path}\u0000${rowKey}`;
/** A saved comment being edited. */
export const editDraftKey = (commentId: string) => `edit\u0000${commentId}`;

export const draftText = (key: string): string | undefined => texts.get(key);

export function setDraftText(key: string, text: string): void {
  if (texts.get(key) === text) return;
  texts.set(key, text);
  changed();
}

export function dropDraft(key: string): void {
  if (texts.delete(key)) changed();
}

/** Whether a saved comment is being edited (its box stays open wherever it is drawn again). */
export function useEditing(commentId: string): boolean {
  const key = editDraftKey(commentId);
  const has = useCallback(() => texts.has(key), [key]);
  return useSyncExternalStore(subscribe, has, has);
}

// Comments under way (R4-20, 2026-12-08). Switching the window to another file, or reading the same one again, took the
// open box with it: its text was still here, but nothing said on which line or passage.

/** Where a comment is being written, by file. */
const places = new Map<string, unknown>();

/**
 * Where a new comment is being written in a file (a row, a passage), kept for when the file is shown again in this
 * window. A box left empty is not opened again. `textKey`: where its text is kept.
 */
export function useDraftPlace<T>(key: string, textKey: (at: T) => string): [T | null, (at: T | null) => void] {
  const [at, setAt] = useState<T | null>(() => {
    const kept = places.get(key) as T | undefined;
    return kept !== undefined && draftText(textKey(kept))?.trim() ? kept : null;
  });
  const set = (next: T | null) => {
    if (next === null) places.delete(key);
    else places.set(key, next);
    setAt(next);
  };
  return [at, set];
}

/** Comments that are only in this window until copied (改动预览), by item: not lost when the window shows something else. */
const loose = new Map<string, readonly unknown[]>();

export function useLooseNotes<T>(key: string): [readonly T[], (change: (cur: readonly T[]) => readonly T[]) => void] {
  const read = () => (loose.get(key) as readonly T[] | undefined) ?? [];
  const [list, setList] = useState<readonly T[]>(read);
  const set = (change: (cur: readonly T[]) => readonly T[]) => {
    const next = change(read());
    if (next.length) loose.set(key, next);
    else loose.delete(key);
    setList(next);
    changed();
  };
  return [list, set];
}

/** The views on show with a comment under way. */
const writing = new Set<symbol>();

/** Says that a comment is under way in this view: a new one's box is open, or one of `shown` (ids) is being edited. */
export function useWriting(open: boolean, shown: readonly string[] = []): void {
  const editing = () => shown.some((id) => texts.has(editDraftKey(id)));
  const on = useSyncExternalStore(subscribe, editing, editing) || open;
  useEffect(() => {
    if (!on) return;
    const id = Symbol("writing");
    writing.add(id);
    changed();
    return () => {
      writing.delete(id);
      changed();
    };
  }, [on]);
}

/** A comment is under way in what the window shows: an AI does not change it now. */
export const isWriting = (): boolean => writing.size > 0;

/** Anything that would be lost with this window, on show or not. */
export const hasNotes = (): boolean => writing.size > 0 || loose.size > 0 || [...texts.values()].some((t) => t.trim() !== "");

/** Tells the shell whether closing this window would lose comments (关掉其他查看器 leaves it then). */
export function useNotesReport(): void {
  const on = useSyncExternalStore(subscribe, hasNotes, hasNotes);
  useEffect(() => window.amo?.viewerNotes?.(on), [on]);
}
