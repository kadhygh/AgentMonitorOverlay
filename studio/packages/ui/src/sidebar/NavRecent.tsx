import { useState } from "react";
import { MOVING_SHOWN, WAITING_SHOWN, type Recent, type RecentItem, type WaitTag } from "./model.js";
import { Ago, SourceView, StateMark } from "./parts.js";

// 「最近」 at the top of the left column (R6-32, the user 12-18): 等你 by priority, then 在动 by time; each row opens its
// conversation.

/** A row of 最近 (and of the quick find): its mark, its name (and tag) over where it comes from, why and when. */
export function TwoLineRow({ item, current, onOpen, testId }: { item: Pick<RecentItem, "sessionId" | "title" | "source" | "mark" | "tag" | "why" | "at" | "pinned" | "task">; current: boolean; onOpen(): void; testId: string }) {
  return (
    <button type="button" className="nav-row sb-two" aria-current={current} onClick={onOpen} title={[item.title, item.source.name, item.task, item.why].filter(Boolean).join("\n")} data-testid={testId} data-session-id={item.sessionId} {...(item.tag ? { "data-tag": item.tag } : {})}>
      <StateMark mark={item.mark} />
      <span className="sb-tt">
        <span className="sb-l1">
          <span className="name">{item.title}</span>
          {item.pinned && <span className="sb-pin" title="钉住的任务" aria-label="钉住" />}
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

export function NavRecent({ recent, current, onOpen }: { recent: Recent; current: string | null; onOpen(sessionId: string): void }) {
  const [allWaiting, setAllWaiting] = useState(false);
  const [allMoving, setAllMoving] = useState(false);
  const { waiting, moving } = recent;
  const pinned = moving.filter((x) => x.pinned).length;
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
            <TwoLineRow key={x.key} item={x} current={x.sessionId === current} onOpen={() => onOpen(x.sessionId)} testId="nav-waiting" />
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
            <TwoLineRow key={x.key} item={x} current={x.sessionId === current} onOpen={() => onOpen(x.sessionId)} testId="nav-moving" />
          ))}
          {moving.length > pinned + MOVING_SHOWN && (
            <button type="button" className="nav-more sb-more" onClick={() => setAllMoving(!allMoving)} data-testid="nav-moving-more">
              {allMoving ? "收起" : `还有 ${moving.length - moveShown.length} 件`}
            </button>
          )}
        </>
      )}
    </section>
  );
}
