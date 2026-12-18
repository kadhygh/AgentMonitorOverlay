import { forwardRef, useEffect, useState, type KeyboardEvent } from "react";
import type { FindHit } from "./model.js";
import { Ago, FolderIcon, SourceView, SquadIcon, StateMark } from "./parts.js";
import { markParts, searchTokens } from "../shell/search.js";

// 快速找 at the top of the left column (R6-32, the user 12-18): Ctrl K, by name or number; the results take the column's
// place, each with where it comes from; ↑ ↓ choose, Enter opens, Esc clears.

export const NavFindBox = forwardRef<HTMLInputElement, { query: string; onQuery(q: string): void; onKey(e: KeyboardEvent<HTMLInputElement>): void; onNew(): void }>(function NavFindBox({ query, onQuery, onKey, onNew }, ref) {
  return (
    <div className="sb-find">
      <label className={query ? "sb-find-box on" : "sb-find-box"}>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" />
          <path d="M10.5 10.5 14 14" />
        </svg>
        <input ref={ref} type="search" value={query} placeholder="快速找" aria-label="快速找：小队、任务、项目、会话" title="按名字或编号找小队、任务、项目、会话（Ctrl K）" onChange={(e) => onQuery(e.target.value)} onKeyDown={onKey} data-testid="nav-find" />
        {!query && <kbd aria-hidden="true">Ctrl K</kbd>}
      </label>
      <button type="button" className="sb-ib" onClick={onNew} aria-label="新任务" title="新任务（Ctrl Shift N）" data-testid="nav-new-task">
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3 13h2.6l7-7a1.5 1.5 0 0 0-2.1-2.1l-7 7V13z" />
          <path d="m9.6 4.9 2 2" />
        </svg>
      </button>
    </div>
  );
});

const KIND_WORD: Record<FindHit["kind"], string> = { session: "会话", task: "任务", squad: "小队", project: "项目" };

export function NavFindResults({ query, hits, active, onActive, onOpen }: { query: string; hits: readonly FindHit[]; active: number; onActive(i: number): void; onOpen(hit: FindHit): void }) {
  const tokens = searchTokens(query);
  const groups = { work: hits.filter((h) => h.kind === "session" || h.kind === "task"), squad: hits.filter((h) => h.kind === "squad"), project: hits.filter((h) => h.kind === "project") };
  const ordered = [...groups.work, ...groups.squad, ...groups.project];
  const mark = (text: string) => markParts(text, tokens).map((p, k) => (p.hit ? <mark key={k}>{p.text}</mark> : <span key={k}>{p.text}</span>));
  const row = (h: FindHit) => {
    const i = ordered.indexOf(h);
    return (
      <button key={h.key} type="button" role="option" aria-selected={i === active} className={h.archived ? "nav-row sb-two sb-hit archived" : "nav-row sb-two sb-hit"} data-index={i} data-kind={h.kind} onMouseEnter={() => onActive(i)} onClick={() => onOpen(h)} data-testid="nav-find-row" title={`${KIND_WORD[h.kind]}：${h.title}`}>
        {h.kind === "squad" ? <SquadIcon /> : h.kind === "project" ? <FolderIcon /> : <StateMark mark={h.mark} />}
        <span className="sb-tt">
          <span className="sb-l1">
            <span className="name">{mark(h.title)}</span>
          </span>
          <span className="sb-l2">
            {h.kind === "session" || h.kind === "task" ? <SourceView source={h.source} /> : <span className="sb-src">{KIND_WORD[h.kind]}</span>}
            <span className="sb-why">{h.kind === "task" ? "· 任务" : h.kind === "session" && h.source.kind !== "squad" && h.owner && h.owner !== h.title ? `· ${h.owner}` : ""}</span>
            {(h.kind === "session" || h.kind === "task") && (h.archived ? <span className="sb-tm">已归档</span> : <Ago at={h.updatedAt} />)}
          </span>
        </span>
      </button>
    );
  };
  return (
    <div className="sb-results" role="listbox" aria-label="快速找的结果" data-testid="nav-find-results">
      <div className="sb-sub">会话和任务 · {groups.work.length}</div>
      {groups.work.map(row)}
      {groups.squad.length > 0 && <div className="sb-sub">小队 · {groups.squad.length}</div>}
      {groups.squad.map(row)}
      {groups.project.length > 0 && <div className="sb-sub">项目 · {groups.project.length}</div>}
      {groups.project.map(row)}
      {!hits.length && <div className="sb-quiet">没有找到「{query.trim()}」</div>}
      <div className="sb-hint">回车打开选中的一条，↑ ↓ 换一条，Esc 退出。</div>
    </div>
  );
}

/** The order the results are drawn in (work, then 小队, then projects), for ↑ ↓ and Enter. */
export const findOrder = (hits: readonly FindHit[]): FindHit[] => [...hits.filter((h) => h.kind === "session" || h.kind === "task"), ...hits.filter((h) => h.kind === "squad"), ...hits.filter((h) => h.kind === "project")];

/** ↑ ↓ Enter Esc in the box. */
export function useFindKeys(hits: readonly FindHit[], onOpen: (hit: FindHit) => void, onClear: () => void): { active: number; setActive(i: number): void; onKey(e: KeyboardEvent<HTMLInputElement>): void } {
  const [active, setActive] = useState(0);
  const ordered = findOrder(hits);
  useEffect(() => setActive(0), [hits.map((h) => h.key).join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    active,
    setActive,
    onKey(e) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive(Math.min(active + 1, Math.max(ordered.length - 1, 0)));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive(Math.max(active - 1, 0));
      } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
        e.preventDefault();
        const hit = ordered[active];
        if (hit) onOpen(hit);
      } else if (e.key === "Escape") {
        e.preventDefault();
        onClear();
      }
    },
  };
}
