import { useState, type ReactNode } from "react";
import type { Session, SquadRecap, SquadTold, SquadView } from "@amo-studio/protocol";
import { relativeTime } from "../lib/status.js";
import { ackStuck } from "../squads/ack.js";
import { personName, squadWords, STAND_LABEL, stuckKey, type Person, type SquadNow } from "../squads/model.js";
import { PinButton, SubRows } from "./FocusWorking.js";
import { StatusWord } from "./StatusWord.js";

/** A 小队 with something going on, and the parts of Focus that are its. */
export interface FocusSquadBlock {
  now: SquadNow;
  /** At work now: listed when opened. */
  working: Person[];
  /** 卡住 without an entry of its own in Focus (handed over stuck, or reporting to its 领队). */
  stuck: Person[];
  /** 自动档's that are 卡住 (R6-33): its 领队 deals with it; only a quiet word in the head, no entry and no count. */
  quiet: Person[];
}

/**
 * 小队 in Focus (R4-2, 2026-12-07, plans/squad-view.md 第 3 批): one block each. Folded its head says how many run and how
 * many want the person; what wants them is always out (`children`: the entries and question cards, as elsewhere in
 * Focus), under the rest, so those starting and stopping do not move its buttons.
 */
export function FocusSquad({ block, open, onToggle, onOpen, goTo, goToSession, onPin, children }: { block: FocusSquadBlock; open: boolean; onToggle(): void; /** Its page. */ onOpen(): void; goTo(x: Person): void; /** A subagent under one of them (R5-17). */ goToSession(sessionId: string, taskId: string | null | undefined): void; /** 置顶 (追踪, R4-30). */ onPin(x: Person): void; children?: ReactNode }) {
  const { now, working, stuck } = block;
  // R5-17: what runs under each of them that is not of the 小队 (subagents, forks), as Focus shows a task's subagents.
  const running = (id: string): Session[] => (now.extra.get(id) ?? []).flatMap((s) => [...(s.status === "running" ? [s] : []), ...running(s.id)]);
  return (
    <div className="focus-group focus-squad" data-testid="focus-squad" data-squad={now.squad.id} data-open={open}>
      <div className="focus-squad-head">
        <button type="button" className="focus-squad-fold" aria-expanded={open} disabled={!working.length} onClick={onToggle} title={!working.length ? "现在没有在跑的" : open ? "收起在跑的" : "展开在跑的"} data-testid="focus-squad-fold">
          <span className="focus-squad-chev" aria-hidden="true">
            {working.length ? (open ? "▾" : "▸") : ""}
          </span>
          <span className="focus-squad-name">{now.squad.name}</span>
          <span className="focus-squad-words">
            {squadWords({ people: now.people, needs: now.needs.filter((x) => !block.quiet.includes(x)) }, true).map((w) => (
              <span key={w.text} className={`focus-st ${w.tone}`}>
                {w.text}
              </span>
            ))}
            {block.quiet.length > 0 && (
              <span className="focus-st rest" title="自动档的队员卡住了，已经叫了领队，不用你管；要看点「小队页」" data-testid="focus-squad-quiet">
                {block.quiet.length} 卡住
              </span>
            )}
          </span>
        </button>
        <button type="button" className="focus-btn focus-squad-open" onClick={onOpen} title="在工作台打开小队页" data-testid="focus-squad-page">
          小队页
        </button>
      </div>
      {open && working.length > 0 && (
        <div className="focus-subs">
          {working.map((x) => {
            const subs = running(x.p.sessionId);
            return (
              <div key={x.p.sessionId}>
                <div className="focus-row-line focus-squad-line">
                  <button type="button" className="focus-sub-row" onClick={() => goTo(x)} title={`${STAND_LABEL[x.stand]}，在小队页打开`} data-testid="focus-squad-row" data-session={x.p.sessionId}>
                    <StatusWord tone="run" word={x.stand === "running" ? "在跑" : x.stand === "subs" ? "等子 agent" : "等后台"} />
                    <span className="focus-sub-name">{x.p.role === "lead" ? `领队 · ${personName(x.p).main}` : personName(x.p).main}</span>
                    <span className="focus-time">{relativeTime(x.at)}</span>
                  </button>
                  <PinButton pinned={false} onToggle={() => onPin(x)} />
                </div>
                {subs.length > 0 && <SubRows subs={subs} goTo={goToSession} />}
              </div>
            );
          })}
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
            <PinButton pinned={false} onToggle={() => onPin(x)} />
          </div>
        </div>
      ))}
      {children}
    </div>
  );
}

/** What the 领队 told the person, and a line of 小结 (R4-14 第 3 步): 知道了 takes both, as being at its conversation does. */
export function FocusLeadWords({ squad, told, recap, onOpen, onAck }: { squad: SquadView; told: readonly (SquadTold & { id: string })[]; recap: SquadRecap | undefined; onOpen(): void; onAck(): void }) {
  if (!told.length && !recap) return null;
  const words = recap ? [recap.done.length ? `做完 ${recap.done.length}` : "", recap.asked.length ? `问过领队 ${recap.asked.length}` : ""].filter(Boolean).join(" · ") : "";
  return (
    <div className="focus-entry" data-tone={told.length ? "att" : "done"} data-testid="focus-lead-words" data-squad={squad.id}>
      {told.map((t) => (
        <button key={t.id} type="button" className="focus-told" onClick={onOpen} title="在工作台打开领队的对话" data-testid="focus-told">
          <b>领队告诉你 · {t.item}</b>
          <span>{t.text}</span>
        </button>
      ))}
      <div className="focus-row-line">
        <button type="button" className="focus-row" onClick={onOpen} title={recap ? [...recap.done, ...recap.asked].map((l) => `${l.name}：${l.text}`).join("\n") : "在工作台打开领队的对话"}>
          <span className="focus-row-text">
            <span className="focus-sub" data-testid="focus-recap">
              {words ? `你不在的时候：${words}` : "看领队的对话"}
            </span>
          </span>
        </button>
        <button type="button" className="focus-subs-toggle" onClick={onAck} data-testid="focus-lead-ack">
          知道了
        </button>
      </div>
    </div>
  );
}

/** A 小队's questions: the first, the rest behind 「还有 N 个」. */
export function FocusFew({ rows }: { rows: ReactNode[] }) {
  const [all, setAll] = useState(false);
  return (
    <>
      {all ? rows : rows.slice(0, 1)}
      {!all && rows.length > 1 && (
        <button type="button" className="focus-subs-toggle" onClick={() => setAll(true)} data-testid="focus-asks-more">
          还有 {rows.length - 1} 个问题
        </button>
      )}
    </>
  );
}
