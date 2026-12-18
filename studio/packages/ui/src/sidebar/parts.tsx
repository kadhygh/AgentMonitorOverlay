import type { ReactNode } from "react";
import { useStoredIds } from "../lib/storedIds.js";
import { MARK_WORD, shortAgo, type Mark, type Source, type Tally } from "./model.js";

// 左栏 (R6-32) pieces several of its blocks draw: a row's mark, the counts at the end of a 小队's or a project's row, where
// a row comes from, and which of them are open.

const GLYPH: Record<Exclude<Mark, "run">, string> = { wait: "◆", bad: "!", done: "✓", queued: "◐", idle: "○" };

/** Before a row's name (the user 12-18: 在跑转圈，◆ 等你，! 卡住或出错，✓ 做完，◐ 排着，○ 空闲 — not by colour alone). */
export function StateMark({ mark, small = false }: { mark: Mark; small?: boolean }) {
  return (
    <span className={`sb-st sb-st-${mark}${small ? " small" : ""}`} title={MARK_WORD[mark]} role="img" aria-label={MARK_WORD[mark]} data-mark={mark}>
      {mark === "run" ? <i className="sb-spin" aria-hidden="true" /> : GLYPH[mark]}
    </span>
  );
}

/** 「⟳3 ◆1 !1 ✓1」 at the end of a row; `quiet` when there is nothing to count. */
export function TallyView({ tally, quiet }: { tally: Tally; quiet?: ReactNode }) {
  const words = [tally.run ? `${tally.run} 在跑` : "", tally.wait ? `${tally.wait} 等你` : "", tally.bad ? `${tally.bad} 卡住或出错` : "", tally.done ? `${tally.done} 做完待看` : ""].filter(Boolean).join("，");
  if (!words) return quiet ? <span className="sb-sum quiet">{quiet}</span> : null;
  return (
    <span className="sb-sum" title={words} aria-label={words} data-testid="nav-tally">
      {tally.run > 0 && (
        <span className="r">
          <i className="sb-spin small" aria-hidden="true" />
          {tally.run}
        </span>
      )}
      {tally.wait > 0 && <span className="w">◆{tally.wait}</span>}
      {tally.bad > 0 && <span className="b">!{tally.bad}</span>}
      {tally.done > 0 && <span className="k">✓{tally.done}</span>}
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
 * Which 小队, projects and task heads are open (the user 12-18): open by themselves while something in them runs, waits or
 * is stuck; once the person opened or closed one by hand, as they left it. Per machine.
 */
export function useNavFolds(): { isOpen(id: string, busy: boolean): boolean; toggle(id: string, busy: boolean): void } {
  const open = useStoredIds("amo.navOpen");
  const shut = useStoredIds("amo.navShut");
  const isOpen = (id: string, busy: boolean) => (open.has(id) ? true : shut.has(id) ? false : busy);
  return {
    isOpen,
    toggle(id, busy) {
      const [put, take] = isOpen(id, busy) ? [shut, open] : [open, shut];
      if (take.has(id)) take.toggle(id);
      if (!put.has(id)) put.toggle(id);
    },
  };
}
