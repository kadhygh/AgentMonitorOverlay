import { useMemo, useState, type ReactNode } from "react";
import { nameLine, originBody, originLabel, originWord, type MessageOrigin } from "@amo-studio/protocol";
import { Markdown } from "../lib/markdown.js";
import { IconChevronDown, IconChevronRight } from "./icons.js";
import { originBrief } from "./originBrief.js";
import { useOriginWho } from "./originWho.js";
import { OpenInRelay, useRelayAvailable } from "../teamrelay/TeamRelay.js";

// 交流框架 (2026-11-15, plans/collab-framework.md): a message an agent or Studio put into the session — a sub-session's
// report, a 中转 reply, the 主控's word, a forwarded 留言, 值守 — is not the person's, so it is not drawn as their bubble.
// It is a folded row across the conversation: who it is from, two or three lines of what it says, the whole text on a
// click. The person skims past it; the model has read all of it either way.

const STATE_MARK: Record<NonNullable<MessageOrigin["state"]>, string> = { done: "✓", stopped: "○", failed: "!" };

/** `itemId`: on the row as data-row-id, for the 事项 list's click (not data-item-id: that is a reply, which takes 批注). */
export function OriginMessage({ itemId, origin, body, children }: { itemId: string; origin: MessageOrigin; body: string; children?: ReactNode }) {
  // What another session opened this one with is its assignment, at the top of the conversation: shown in full.
  const [open, setOpen] = useState(origin.kind === "start");
  // What the person reads folded: without the lines Studio wrote for the model over and under it (R5-8).
  const shown = originBody(origin, body);
  const brief = useMemo(() => originBrief(origin, shown), [origin, shown]);
  const length = shown.trim().length;
  const who = useOriginWho();
  const from = origin.sessionId && who ? who.name(origin.sessionId) : null;
  const answer = origin.via === "answer";
  const cardTo = origin.card?.item && who ? who.byItem(origin.card.item) : null;
  const toggle = () => setOpen((v) => !v);
  const mark = origin.state && <span className={`msg-origin-mark ${origin.state}`}>{STATE_MARK[origin.state]}</span>;
  const note = length > 0 && <span className="msg-origin-note">{length.toLocaleString("en-US")} 字</span>;
  const go = (id: string, name: string) => (
    <button
      type="button"
      className="msg-origin-who"
      title={`打开「${name}」的对话`}
      onClick={(e) => {
        e.stopPropagation();
        who?.open(id);
      }}
      data-testid="msg-origin-who"
    >
      {name} ›
    </button>
  );
  return (
    // Also a msg-user-row: what tells a turn's inputs from its work by that class (TurnStartHint, the margins) still does.
    <div className="msg-user-row msg-origin-row">
      <div className={`msg-origin${open ? " open" : ""}`} data-testid="msg-origin" data-kind={origin.kind} data-state={origin.state} data-row-id={itemId} data-from={origin.sessionId} data-via={origin.via}>
        {(from && origin.kind !== "relay") || answer ? (
          // 是哪个队员 (R5-8, 2026-12-09, the user chose A: the name in the row's head, a click on it goes there): the row
          // still folds on a click anywhere else in its head, and on its arrow. A 传话 keeps its words: they name whose 主控.
          <div className="msg-origin-head" title={open ? "收起" : "展开看全文"} onClick={toggle}>
            <button
              type="button"
              className="msg-origin-fold"
              aria-expanded={open}
              aria-label={open ? "收起" : "展开看全文"}
              data-testid="msg-origin-toggle"
              onClick={(e) => {
                e.stopPropagation();
                toggle();
              }}
            >
              {open ? <IconChevronDown /> : <IconChevronRight />}
            </button>
            {mark}
            {answer ? (
              <>
                <span className="msg-origin-label" title={origin.card?.question}>
                  你的回答
                  {origin.card && <span className="msg-origin-what"> · 「{origin.card.question}」</span>}
                </span>
                {origin.card?.item && (
                  <>
                    <span className="msg-origin-what">· 关于</span>
                    {cardTo ? go(cardTo, nameLine(origin.card.item)) : <span className="msg-origin-what">{nameLine(origin.card.item)}</span>}
                  </>
                )}
              </>
            ) : (
              <>
                {from!.member && <span className="msg-origin-tag">队员</span>}
                {go(origin.sessionId!, from!.name)}
                <span className="msg-origin-label msg-origin-word">{originWord(origin)}</span>
              </>
            )}
            {note}
          </div>
        ) : (
          <button type="button" className="msg-origin-head" aria-expanded={open} data-testid="msg-origin-toggle" title={open ? "收起" : "展开看全文"} onClick={toggle}>
            {open ? <IconChevronDown /> : <IconChevronRight />}
            {mark}
            <span className="msg-origin-label">{originLabel(origin)}</span>
            {note}
          </button>
        )}
        {open ? (
          <div className="msg-origin-body" data-testid="msg-origin-body">
            <Markdown source={body.trim()} />
            {origin.kind === "cowork" && origin.threadIds?.[0] && <CoworkRelayLink threadId={origin.threadIds[0]} />}
          </div>
        ) : (
          brief && (
            <div className="msg-origin-brief" data-testid="msg-origin-brief" onClick={() => setOpen(true)}>
              {brief}
            </div>
          )
        )}
      </div>
      {children}
    </div>
  );
}

/** 协作 (2026-11-23): where it was said, in the AMO 中转 client (the whole 协作 is seen there, the user 11-23). */
function CoworkRelayLink({ threadId }: { threadId: string }) {
  const relay = useRelayAvailable();
  if (!relay) return null;
  return (
    <div className="msg-origin-actions">
      <OpenInRelay threadId={threadId} title="在 AMO 中转里打开协作里的这段对话" />
    </div>
  );
}
