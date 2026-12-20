import { useStoredIds } from "../lib/storedIds.js";
import { MARK_WORD, failed, shortAgo, tally, type Mark, type ProjectRow, type Source } from "./model.js";

export function StateMark({ mark }: { mark: Mark }) {
  if (mark === "idle") return null;
  return (
    <span className={failed(mark) ? "sb-st sb-error" : "sb-st"} role="img" aria-label={MARK_WORD[mark]} data-mark={mark}>
      {mark === "run" ? <i className="sb-spin" /> : mark === "done" ? <i className="sb-unread" /> : MARK_WORD[mark]}
    </span>
  );
}

export function TallyView({ rows }: { rows: readonly ProjectRow[] }) {
  const counts = tally(rows);
  if (!counts.length) return null;
  const words = counts.map(({ mark, count }) => `${count} ${MARK_WORD[mark]}`).join("，");
  const first = counts.find((x) => x.mark !== "run");
  return (
    <span className="sb-sum" title={words} aria-label={words} data-testid="nav-tally">
      {counts.some((x) => x.mark === "run") && <i className="sb-spin" />}
      {first && <span className={failed(first.mark) ? "sb-error" : undefined}>{first.count} {MARK_WORD[first.mark]}</span>}
    </span>
  );
}

/** A 小队, drawn the same everywhere in the left column (the user 12-18: one icon for all, not the name's first character). */
export function SquadIcon({ size = 14 }: { size?: number }) {
  return (
    <svg className="nav-kind sb-squad" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="4" r="2.2" />
      <circle cx="3.6" cy="12" r="1.8" />
      <circle cx="12.4" cy="12" r="1.8" />
      <path d="M7 6 4.4 10.3M9 6l2.6 4.3" />
    </svg>
  );
}

export function FolderIcon() {
  return (
    <svg className="nav-kind" width="12" height="12" viewBox="0 0 14 14" aria-hidden="true">
      <path d="M1.5 3.5h3.8l1.2 1.3h6v6.7h-11z" />
    </svg>
  );
}

/** Where a row comes from: its 小队 or its project. */
export function SourceView({ source }: { source: Source }) {
  if (!source.name) return null;
  return (
    <span className="sb-src" title={source.kind === "squad" ? `小队「${source.name}」` : source.kind === "project" ? `项目「${source.name}」` : source.name}>
      {source.kind === "squad" ? <SquadIcon size={11} /> : <FolderIcon />}
      <span>{source.name}</span>
    </span>
  );
}

export function Ago({ at }: { at: string }) {
  return (
    <span className="sb-tm" title={new Date(at).toLocaleString()}>
      {shortAgo(at)}
    </span>
  );
}

/** The ▸ / ▾ of a row that opens. */
export function Chevron({ open, label, onClick, testId }: { open: boolean; label: string; onClick(): void; testId?: string }) {
  return (
    <button type="button" className="sb-chev" aria-expanded={open} aria-label={open ? `收起${label}` : `展开${label}`} title={open ? "收起" : "展开"} onClick={onClick} data-testid={testId}>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <path d="M3.5 2 6.5 5 3.5 8" />
      </svg>
    </button>
  );
}

/**
 * The first time, use the section's default. Remember manual changes on this computer.
 */
export function useNavFolds(): { isOpen(id: string, defaultOpen: boolean): boolean; toggle(id: string, defaultOpen: boolean): void } {
  const open = useStoredIds("amo.navOpen");
  const shut = useStoredIds("amo.navShut");
  const isOpen = (id: string, defaultOpen: boolean) => (open.has(id) ? true : shut.has(id) ? false : defaultOpen);
  return {
    isOpen,
    toggle(id, defaultOpen) {
      const [put, take] = isOpen(id, defaultOpen) ? [shut, open] : [open, shut];
      if (take.has(id)) take.toggle(id);
      if (!put.has(id)) put.toggle(id);
    },
  };
}
