import { useState, type MouseEvent } from "react";
import { QuietMark } from "../lib/AttentionMenu.js";
import { TrackedMark } from "../squads/parts.js";
import { MOVING_SHOWN, WAITING_SHOWN, tierOf, type Recent, type RecentItem, type WaitTag } from "./model.js";
import { Ago, SourceView, StateMark } from "./parts.js";

// 「最近」 at the top of the left column (R6-32, the user 12-18): 等你 by priority, then 在动 by time; each row opens its
// conversation.

/** A row of 最近 (and of the quick find): its mark, its name (and tag) over where it comes from, why and when. */
export function TwoLineRow({ item, current, onOpen, onMenu, testId }: { item: Pick<RecentItem, "sessionId" | "title" | "source" | "mark" | "tag" | "why" | "at" | "pinned" | "task" | "tracked" | "hidden">; current: boolean; onOpen(): void; /** A right-click: 关注 (R6-37). */ onMenu?(e: MouseEvent): void; testId: string }) {
  return (
    <button type="button" className={item.hidden ? "nav-row sb-two sb-hidden" : "nav-row sb-two"} aria-current={current} onClick={onOpen} onContextMenu={onMenu ? (e) => { e.preventDefault(); onMenu(e); } : undefined} title={[item.title, item.source.name, item.task, item.why].filter(Boolean).join("\n")} data-testid={testId} data-session-id={item.sessionId} {...(item.tag ? { "data-tag": item.tag } : {})}>
      <StateMark mark={item.mark} />
      <span className="sb-tt">
        <span className="sb-l1">
          <span className="name">{item.title}</span>
          {item.pinned && <span className="sb-pin" title="钉住的任务" aria-label="钉住" />}
          {item.tracked && <TrackedMark />}
          {item.hidden === "quiet" && <QuietMark />}
          {item.tag && <span className={`sb-tag sb-tag-${item.mark}`}>{item.tag}</span>}
        </span>
        <span className="sb-l2">
          <SourceView source={item.source} />
          <span className="sb-why">{[item.task, item.why].filter(Boolean).map((x) => `· ${x}`).join(" ")}</span>
          <Ago at={item.at} />
        </span>
      </span>
    </button>
  );
}

/** 「还有 1 件（交接待看）」: what kinds are folded. */
function restWords(rest: readonly RecentItem[]): string {
  const tags = [...new Set(rest.map((x) => x.tag).filter((t): t is WaitTag => !!t))];
  return tags.length ? `（${tags.join("、")}）` : "";
}

/** 「不打扰 2 · 交给别的设备 1 · 1 件在等你」 (R6-37). */
export function hiddenWords(hidden: readonly RecentItem[]): string {
  const quiet = hidden.filter((x) => x.hidden === "quiet").length;
  const handed = hidden.length - quiet;
  const waits = hidden.filter((x) => x.tag && tierOf(x.tag) <= 2).length;
  return [quiet && `不打扰 ${quiet} 件`, handed && `交给别的设备 ${handed} 件`, waits && `${waits} 件在等你`].filter(Boolean).join(" · ");
}

export function NavRecent({ recent, current, onOpen, onMenu }: { recent: Recent; current: string | null; onOpen(sessionId: string): void; /** A row's right-click: 关注 (R6-37). */ onMenu?(sessionId: string, e: MouseEvent): void }) {
  const [allWaiting, setAllWaiting] = useState(false);
  const [allMoving, setAllMoving] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const { waiting, moving, hidden } = recent;
  const menuOf = (id: string) => (onMenu ? (e: MouseEvent) => onMenu(id, e) : undefined);
  const pinned = moving.filter((x) => x.pinned || x.tracked).length;
  const waitShown = allWaiting ? waiting : waiting.slice(0, WAITING_SHOWN);
  const moveShown = allMoving ? moving : moving.slice(0, pinned + MOVING_SHOWN);
  return (
    <section className="nav-section-box sb-recent" aria-label="最近" data-testid="nav-recent">
      <div className="nav-head">
        <span className="nav-fold sb-head">最近</span>
        <span className="nav-rule" aria-hidden="true" />
        {waiting.length > 0 && (
          <span className="sb-tag sb-tag-wait" data-testid="nav-waiting-count">
            等你 {waiting.length}
          </span>
        )}
      </div>
      {waiting.length ? (
        <>
          <div className="sb-sub">等你 · 按优先级</div>
          {waitShown.map((x) => (
            <TwoLineRow key={x.key} item={x} current={x.sessionId === current} onOpen={() => onOpen(x.sessionId)} onMenu={menuOf(x.sessionId)} testId="nav-waiting" />
          ))}
          {waiting.length > WAITING_SHOWN && (
            <button type="button" className="nav-more sb-more" onClick={() => setAllWaiting(!allWaiting)} data-testid="nav-waiting-more">
              {allWaiting ? "收起" : `还有 ${waiting.length - WAITING_SHOWN} 件${restWords(waiting.slice(WAITING_SHOWN))}`}
            </button>
          )}
        </>
      ) : (
        <div className="sb-quiet" data-testid="nav-waiting-none">
          <span className="sb-st sb-st-done" aria-hidden="true">
            ✓
          </span>
          没有等你确认的事
        </div>
      )}
      {moving.length > 0 && (
        <>
          <div className="sb-sub">在动 · 按时间</div>
          {moveShown.map((x) => (
            <TwoLineRow key={x.key} item={x} current={x.sessionId === current} onOpen={() => onOpen(x.sessionId)} onMenu={menuOf(x.sessionId)} testId="nav-moving" />
          ))}
          {moving.length > pinned + MOVING_SHOWN && (
            <button type="button" className="nav-more sb-more" onClick={() => setAllMoving(!allMoving)} data-testid="nav-moving-more">
              {allMoving ? "收起" : `还有 ${moving.length - moveShown.length} 件`}
            </button>
          )}
        </>
      )}
      {/* 不打扰 and what another device holds (R6-37, the user 12-19): one quiet line, opened on a click. */}
      {hidden.length > 0 && (
        <>
          <button type="button" className="nav-more sb-more sb-hidden-line" aria-expanded={showHidden} onClick={() => setShowHidden(!showHidden)} title="这些不在「等你」和「在动」里提醒：不打扰的，和授权给别的设备、它在线时由它看的。点开看；右键一行改关注" data-testid="nav-hidden-more">
            {`${hiddenWords(hidden)} ${showHidden ? "▾" : "▸"}`}
          </button>
          {showHidden && hidden.map((x) => <TwoLineRow key={`h:${x.key}`} item={x} current={x.sessionId === current} onOpen={() => onOpen(x.sessionId)} onMenu={menuOf(x.sessionId)} testId="nav-hidden" />)}
        </>
      )}
    </section>
  );
}
