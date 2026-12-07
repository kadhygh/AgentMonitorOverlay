import type { ReactNode } from "react";
import { relativeTime } from "../lib/status.js";
import { ackStuck } from "../squads/ack.js";
import { personName, squadWords, STAND_LABEL, stuckKey, type Person, type SquadNow } from "../squads/model.js";
import { StatusWord } from "./StatusWord.js";

/** A 小队 with something going on, and the parts of Focus that are its. */
export interface FocusSquadBlock {
  now: SquadNow;
  /** At work now: listed when opened. */
  working: Person[];
  /** 卡住 without an entry of its own in Focus (handed over stuck, or reporting to its 领队). */
  stuck: Person[];
}

/**
 * 小队 in Focus (R4-2, 2026-12-07, plans/squad-view.md 第 3 批): one block each. Folded its head says how many run and how
 * many want the person; what wants them is always out (`children`: the entries and question cards, as elsewhere in
 * Focus), under the rest, so those starting and stopping do not move its buttons.
 */
export function FocusSquad({ block, open, onToggle, onOpen, goTo, children }: { block: FocusSquadBlock; open: boolean; onToggle(): void; /** Its page. */ onOpen(): void; goTo(x: Person): void; children?: ReactNode }) {
  const { now, working, stuck } = block;
  return (
    <div className="focus-group focus-squad" data-testid="focus-squad" data-squad={now.squad.id} data-open={open}>
      <div className="focus-squad-head">
        <button type="button" className="focus-squad-fold" aria-expanded={open} disabled={!working.length} onClick={onToggle} title={!working.length ? "现在没有在跑的" : open ? "收起在跑的" : "展开在跑的"} data-testid="focus-squad-fold">
          <span className="focus-squad-chev" aria-hidden="true">
            {working.length ? (open ? "▾" : "▸") : ""}
          </span>
          <span className="focus-squad-name">{now.squad.name}</span>
          <span className="focus-squad-words">
            {squadWords(now, true).map((w) => (
              <span key={w.text} className={`focus-st ${w.tone}`}>
                {w.text}
              </span>
            ))}
          </span>
        </button>
        <button type="button" className="focus-btn focus-squad-open" onClick={onOpen} title="在工作台打开小队页" data-testid="focus-squad-page">
          小队页
        </button>
      </div>
      {open && working.length > 0 && (
        <div className="focus-subs">
          {working.map((x) => (
            <button key={x.p.sessionId} type="button" className="focus-sub-row" onClick={() => goTo(x)} title={`${STAND_LABEL[x.stand]}，在小队页打开`} data-testid="focus-squad-row" data-session={x.p.sessionId}>
              <StatusWord tone="run" word={x.stand === "running" ? "在跑" : "等后台"} />
              <span className="focus-sub-name">{x.p.role === "lead" ? `领队 · ${personName(x.p).main}` : personName(x.p).main}</span>
              <span className="focus-time">{relativeTime(x.at)}</span>
            </button>
          ))}
        </div>
      )}
      {stuck.map((x) => (
        <div key={x.p.sessionId} className="focus-entry" data-tone="bad" data-testid="focus-squad-stuck">
          <div className="focus-row-line">
            <button type="button" className="focus-row" onClick={() => goTo(x)} title="在小队页打开">
              <StatusWord tone="bad" word="卡住" />
              <span className="focus-row-text">
                <span className="focus-title">{personName(x.p).main}</span>
              </span>
              <span className="focus-time">{relativeTime(x.at)}</span>
            </button>
            <button type="button" className="focus-subs-toggle" onClick={() => ackStuck(stuckKey(x))} title="不算在要你处理的里了；它再卡住时会再出现" data-testid="focus-squad-ack">
              知道了
            </button>
          </div>
        </div>
      ))}
      {children}
    </div>
  );
}
