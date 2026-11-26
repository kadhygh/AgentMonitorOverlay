import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { relativeTime } from "../lib/status.js";
import type { Found, SessionRow, TaskRow } from "./rows.js";

// 通用的选会话 (2026-11-26): the 「列表 + 搜索框」 every picker here uses (the user, 11-25 on 拉进协作: 选择协作和会话时用列表
// + 搜索框; 11-26: 应该能像搜索栏一样找到对话，或者说是贴对话的 ID). A box over a list; what is typed narrows the list, and a
// pasted reference the find function recognises is picked at once, with a line saying what it was taken as. ↑ / ↓ in
// the box move the pick through what is shown.

export function SearchList<R extends { id: string }>({
  rows,
  find,
  value,
  onPick,
  renderRow,
  label,
  placeholder,
  testId,
  empty,
  limit = 30,
  disabled = false,
  autoFocus = false,
  isOff,
}: {
  rows: readonly R[];
  find(rows: readonly R[], query: string): Found<R>;
  value: string;
  onPick(id: string): void;
  renderRow(row: R): ReactNode;
  /** The list's name for the screen reader. */
  label: string;
  placeholder: string;
  /** `<testId>-search`, `<testId>-row` (data-id: the row's id), `<testId>-note`. */
  testId: string;
  /** Said when there is nothing to list at all. */
  empty: string;
  limit?: number;
  disabled?: boolean;
  autoFocus?: boolean;
  /** A row shown but not to be picked (greyed): why, or null. */
  isOff?(row: R): string | null;
}) {
  const [query, setQuery] = useState("");
  const found = useMemo(() => find(rows, query), [find, rows, query]);
  useEffect(() => {
    if (found.picked && found.picked !== value) onPick(found.picked);
  }, [found.picked]); // eslint-disable-line react-hooks/exhaustive-deps
  // The picked row stays in sight past the limit.
  const head = found.rows.slice(0, limit);
  const pickedRow = found.rows.find((r) => r.id === value);
  const shown = pickedRow && !head.includes(pickedRow) ? [...head, pickedRow] : head;
  const more = found.rows.length - shown.length;
  const pickable = shown.filter((r) => !isOff?.(r));

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if (!pickable.length) return;
    e.preventDefault();
    const at = pickable.findIndex((r) => r.id === value);
    const next = e.key === "ArrowDown" ? Math.min(pickable.length - 1, at + 1) : Math.max(0, at < 0 ? 0 : at - 1);
    onPick(pickable[next]!.id);
  };

  return (
    <div className="spick-search">
      <input
        className="fork-input"
        type="search"
        value={query}
        placeholder={placeholder}
        aria-label={`搜索：${label}`}
        disabled={disabled}
        autoFocus={autoFocus}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKey}
        data-testid={`${testId}-search`}
      />
      {found.note && (
        <span className={`spick-note${found.picked ? " ok" : ""}`} role="status" data-testid={`${testId}-note`}>
          {found.picked ? "✓ " : "! "}
          {found.note}
        </span>
      )}
      <div className="spick-list" role="listbox" aria-label={label}>
        {shown.map((r) => {
          const off = isOff?.(r) ?? null;
          return (
            <button key={r.id} type="button" role="option" aria-selected={r.id === value} aria-disabled={!!off || undefined} disabled={disabled || !!off} title={off ?? undefined} className={`spick-row${r.id === value ? " on" : ""}${off ? " off" : ""}`} onClick={() => onPick(r.id)} data-testid={`${testId}-row`} data-id={r.id}>
              {renderRow(r)}
              {off && <span className="spick-off">{off}</span>}
            </button>
          );
        })}
        {!found.rows.length && <span className="settings-hint spick-empty">{rows.length ? (found.note ? "" : "没找到：换个词，或贴会话引用、任务编号") : empty}</span>}
        {more > 0 && <span className="settings-hint spick-more">还有 {more} 个没列出：输入字缩小范围</span>}
      </div>
    </div>
  );
}

/** A session in a list: its name, then where it is and when it last moved. */
export function SessionRowView({ row }: { row: SessionRow }) {
  return (
    <>
      <span className="spick-main">{row.name}</span>
      <span className="spick-sub">{[`任务「${row.taskTitle}」`, row.project, row.topic && `专题「${row.topic}」`, relativeTime(row.updatedAt)].filter(Boolean).join(" · ")}</span>
    </>
  );
}

export function TaskRowView({ row }: { row: TaskRow }) {
  return (
    <>
      <span className="spick-main">{row.title}</span>
      <span className="spick-sub">{[row.project, row.topic && `专题「${row.topic}」`, relativeTime(row.updatedAt)].filter(Boolean).join(" · ")}</span>
    </>
  );
}
