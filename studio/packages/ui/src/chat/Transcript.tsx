import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Annotation, ApprovalDecision, Session, SessionItem, TurnDecode, TurnUsage } from "@amo-studio/protocol";
import { capabilitiesOf, inTurn, messageOrigin, splitAnnotationRefs, splitRoleUpdate, whoSaid, withoutFrames } from "@amo-studio/protocol";
import { OriginMessage } from "./OriginMessage.js";
import { RuleOffer } from "./ApprovalRules.js";
import { Markdown } from "../lib/markdown.js";
import { copyText } from "../host/client.js";
import { IconCheck, IconChevronDown, IconChevronRight, IconCopy, IconEdit, IconFork, IconTerminal, IconSparkle } from "./icons.js";
import { ProcessGroup, Shimmer, MemberRow } from "./ProcessRows.js";
import { buildTranscript, clock, foldable, formatDuration, formatTokens, keepUnchanged, outputSpeed, segmentMembers, shownUsage, turnLabel, waitsForBackground, windowStart, type AgentItem, type ApprovalItem, type Row, type Segment, type TurnItem } from "./turns.js";
import type { TranscriptView } from "./prefs.js";
import { MessageFiles, MessageImages } from "../attach/MessageAttachments.js";
import { splitFileRefItems } from "../attach/refs.js";
import { mentionSpans, splitMentionRefs } from "../attach/mentions.js";

/** The line under a message whose @ names were explained to the model (2026-11-05: sub-session setups named too; R6-8: a 领队's 队员 setups). */
function mentionBrief(blocks: string): string {
  const kinds = ["项目", "任务", "会话"].filter((k) => blocks.includes(`提到的${k}：`));
  const setups = [blocks.includes("子会话的设定（") || blocks.includes("子会话的开法（") ? "子会话设定" : "", blocks.includes("队员的设定（") ? "队员设定" : ""].filter(Boolean).join("、");
  if (!kinds.length && setups) return `AMO：已附上${setups}`;
  return `AMO：已附上提到的${kinds.join("、") || "任务、会话"}说明${setups ? `和${setups}` : ""}`;
}
import { TurnChanges } from "../files/ChangedFiles.js";
import { QuestionRecord } from "./questions/QuestionRecord.js";
import { CommandRecord, CompactionRow, NoticeRow } from "./cli/CliRows.js";
import { RowBoundary } from "../lib/ErrorBoundary.js";
import { pinScroll } from "../lib/scrollPin.js";
import { ReadMarks, ReviewContext, type ReviewView } from "./ReviewProgress.js";
import { reviewKey } from "./reviewLogic.js";

// The conversation, one turn after another (DSH ui-chat): the person's bubble, the work (folded once the turn is
// done), the answer, and a footer with copy, time and token usage. A running turn ends with a live status line.

/** Asks the transcript to unfold whatever hides an item (e.g. to locate an annotation). */
export const REVEAL_ITEM_EVENT = "amo:reveal-item";

interface TranscriptProps {
  session: Session | null;
  items: readonly SessionItem[];
  annotations: readonly Annotation[];
  model: string;
  busy: boolean;
  view: TranscriptView;
  onApprove(item: ApprovalItem, decision: ApprovalDecision): void;
  onJump(sessionId: string): void;
  /** A turn the drawn window must include (the place 后退 goes back to). */
  keepTurn?: string;
  /**
   * 立即发送 a message still waiting, or 重新发送 one never read (2026-11-02), or 撤回 a waiting one of the person's
   * (R3-5, 2026-12-03); absent: no buttons (read only).
   */
  onDelivery?(itemId: string, action: DeliveryAction): Promise<boolean> | void;
  /** 撤回 is offered under the person's waiting messages (R3-5): not in a Codex session (turn/steer, cannot be recalled). */
  canWithdraw?: boolean;
  /** 撤回 greyed, and why: a remote task whose computer's Studio is too old to take it from this one. */
  withdrawOff?: string;
  /**
   * 立即发送 was asked and the turn has not given way yet (2026-11-03, 问题 #16: the turn can take a while to stop, and
   * the row still read 「等待送达 · 立即发送」 as if the send had not gone): waiting messages say it is being interrupted.
   */
  givingWay?: boolean;
  /**
   * A DSH session whose subagents still run (2026-11-06): DSH's turn ends only once they have, so a message waits for
   * them; the row says so.
   */
  waitsForSubagents?: boolean;
  /** 分支 from a finished turn (2026-11-10): the icon beside 复制 under each turn; absent where the session cannot be forked. */
  onFork?(turnId: string): void;
  /**
   * 远程分支 (2026-11-12): a remote task's copy says which CLI runs it on the other computer (Claude: only turns with a
   * fork point), and `forkOff` why its icon is greyed (that computer's Studio is too old to fork for this one).
   */
  forkRuntime?: Session["runtime"];
  forkOff?: string;
  /** 立即发送 greyed, and why (2026-11-12): a remote task whose computer's Studio is too old to take it from this one. */
  sendNowOff?: string;
  /** 审阅进度 (测试功能; 第二版 2026-11-16): each reply's line at its right. Absent: nothing of it is drawn. */
  review?: ReviewView;
  /** The turn that runs is not among `items` (a 领队 dealing with its 队员, R4-14): what the running line says instead. */
  elsewhere?: string;
}

export type DeliveryAction = "now" | "resend" | "withdraw";

/** A message of the person's → how many of a 领队's 队员's the model read with it (R4-14, squads/leadTalk): shown as a number, whole in 小队动态. */
export const AlsoReadContext = createContext<ReadonlyMap<string, number> | null>(null);

/** Notices drawn as something else, by their id (a 领队's 领队告诉你 cards, R4-14). */
export const DrawnAsContext = createContext<ReadonlyMap<string, ReactNode> | null>(null);

/** onDelivery for the person's messages, however deep in the turns they are drawn. */
const DeliveryContext = createContext<{ onDelivery: TranscriptProps["onDelivery"]; givingWay: boolean; waitsForSubagents: boolean; sendNowOff?: string; idle?: boolean; canWithdraw?: boolean; withdrawOff?: string }>({ onDelivery: undefined, givingWay: false, waitsForSubagents: false });
/**
 * onFork for each turn's footer. `needsPoint`: a Claude turn from before fork points (none recorded) can only be forked
 * when it is the latest (plans/done/session-fork.md), so the older ones show no button.
 */
const ForkContext = createContext<{ onFork: TranscriptProps["onFork"]; needsPoint: boolean; off?: string }>({ onFork: undefined, needsPoint: false });

/** Drawn again only when what it shows changes (2026-10-20: every key typed in the composer drew the whole conversation). */
export const Transcript = memo(TranscriptBody);

function TranscriptBody(props: TranscriptProps) {
  const needsPoint = capabilitiesOf(props.forkRuntime ?? props.session?.runtime).forkNeedsPoint;
  const fork = useMemo(() => ({ onFork: props.onFork, needsPoint, ...(props.forkOff ? { off: props.forkOff } : {}) }), [props.onFork, needsPoint, props.forkOff]);
  return (
    <ForkContext.Provider value={fork}>
      <TranscriptInner {...props} />
    </ForkContext.Provider>
  );
}

function TranscriptInner({ session, items, annotations, model, busy, view, onApprove, onJump, keepTurn, onDelivery, givingWay = false, waitsForSubagents = false, sendNowOff, canWithdraw = false, withdrawOff, review, elsewhere }: TranscriptProps) {
  // No turn runs (2026-11-15): a held message then waits for the person — they stopped the session or are writing in it.
  const idle = !!session && !inTurn(session.status);
  const delivery = useMemo(() => ({ onDelivery, givingWay, waitsForSubagents, idle, canWithdraw, ...(sendNowOff ? { sendNowOff } : {}), ...(withdrawOff ? { withdrawOff } : {}) }), [onDelivery, givingWay, waitsForSubagents, idle, canWithdraw, sendNowOff, withdrawOff]);
  const sessionRunning = session?.status === "running" || session?.status === "awaiting-approval" || session?.status === "awaiting-answer";
  const built = useRef<Segment[]>([]);
  const segments = useMemo(() => (built.current = keepUnchanged(built.current, buildTranscript(items, sessionRunning))), [items, sessionRunning]);
  const reviewCtx = review ?? null;
  // Turns the person unfolded or folded, against how finished turns start: folded, except in 详细 (2026-11-04, the
  // user: the replies in between and the work's headings are what is read there) — 完全展开 does not fold at all.
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setToggled(new Set()), [session?.id, view]);
  const startsOpen = view === "detailed";
  const startsOpenRef = useRef(startsOpen);
  startsOpenRef.current = startsOpen;

  // The drawn window: from the turn keyed `key` on (null: all of them), worked out once per session and view; new
  // turns come after it. 完全展开 draws every turn's work, so it holds fewer turns.
  const unfoldedWork = view === "verbose" || view === "detailed";
  // A 领队's chat and 全部按时间看 (R4-14) each have their own: one that begins at a turn the other does not have would draw all.
  const chatOnly = elsewhere !== undefined;
  const [from, setFrom] = useState<{ session: string | undefined; view: TranscriptView; chatOnly: boolean; key: string | null } | null>(null);
  const settled = !!from && from.session === session?.id && from.view === view && from.chatOnly === chatOnly && (from.key === null || !chatOnly || segments.some((s) => s.key === from.key));
  const startAt = (index: number) => segments[index]?.key ?? null;
  const fromKey = settled ? from.key : startAt(windowStart(segments, unfoldedWork, segments.length, undefined, keepTurn));
  const start = fromKey === null ? 0 : Math.max(0, segments.findIndex((s) => s.key === fromKey));
  useEffect(() => {
    if (!settled && segments.length) setFrom({ session: session?.id, view, chatOnly, key: fromKey });
  }, [settled, segments.length, session?.id, view, chatOnly, fromKey]);

  // 显示更早的: the turn that was first stays where it was on screen (the browser does not anchor at the very top).
  const earlierRef = useRef<HTMLButtonElement>(null);
  const keepInPlace = useRef<{ el: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    const kept = keepInPlace.current;
    keepInPlace.current = null;
    const scroller = kept && scrollerOf(kept.el);
    if (kept && scroller) pinScroll(scroller, () => kept.el.getBoundingClientRect().top - kept.top);
  }, [start]);
  const showEarlier = () => {
    const first = earlierRef.current?.nextElementSibling;
    if (first instanceof HTMLElement) keepInPlace.current = { el: first, top: first.getBoundingClientRect().top };
    setFrom({ session: session?.id, view, chatOnly, key: startAt(windowStart(segments, unfoldedWork, start)) });
  };

  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    const reveal = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const index = segmentsRef.current.findIndex((s) => s.rows.some((r) => (r.kind === "item" ? r.item.id === id : r.members.some((m) => m.id === id))) || s.answer?.id === id || s.inputs.some((i) => i.id === id) || s.tail.some((i) => i.id === id));
      const seg = segmentsRef.current[index];
      if (!seg) return;
      setToggled((cur) => {
        const next = new Set(cur);
        if (startsOpenRef.current) next.delete(seg.key);
        else next.add(seg.key);
        return next;
      });
      // Earlier than the window: drawn from there on.
      if (index < startRef.current) setFrom((cur) => (cur ? { ...cur, key: seg.key } : cur));
    };
    window.addEventListener(REVEAL_ITEM_EVENT, reveal);
    return () => window.removeEventListener(REVEAL_ITEM_EVENT, reveal);
  }, []);

  // What every turn is given stays the same between two pieces of a streaming reply, so only the turn that changed is
  // drawn again (R4-5: TurnView and RowView are memo; what else a turn shows comes through the contexts).
  const highlights = useCallback((id: string) => annotations.filter((a) => a.itemId === id && !a.sentAt), [annotations]);
  const calls = useRef({ onApprove, onJump });
  calls.current = { onApprove, onJump };
  const approve = useCallback<TranscriptProps["onApprove"]>((item, decision) => calls.current.onApprove(item, decision), []);
  const jump = useCallback((id: string) => calls.current.onJump(id), []);
  const toggle = useCallback(
    (key: string) =>
      setToggled((cur) => {
        const next = new Set(cur);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
    [],
  );
  const last = segments.at(-1);
  const runningTurn = last?.running ? last.turn : null;

  return (
    <DeliveryContext.Provider value={delivery}>
    <ReviewContext.Provider value={reviewCtx}>
      {start > 0 && (
        <button ref={earlierRef} type="button" className="turn-earlier" data-testid="turn-earlier" onClick={showEarlier}>
          显示更早的对话（还有 {start} 轮）
        </button>
      )}
      {segments.slice(start).map((seg, i) => (
        // One turn that cannot be drawn shows a line saying so; the turns around it stay.
        <RowBoundary key={seg.key} what="这一轮">
        <TurnView
          seg={seg}
          latest={start + i === segments.length - 1}
          recent={start + i >= segments.length - RECENT_TURNS}
          view={view}
          model={model}
          busy={busy}
          unfolded={toggled.has(seg.key) !== startsOpen}
          onToggle={toggle}
          highlights={highlights}
          onApprove={approve}
          onJump={jump}
        />
        </RowBoundary>
      ))}
      {sessionRunning && (
        <RunningStatus
          turn={runningTurn}
          {...(elsewhere && !runningTurn ? { elsewhere } : {})}
          compacting={!!last?.running && [...segmentMembers(last), ...last.tail].some((i) => i.type === "compaction" && i.state === "running")}
          background={!!last?.running && waitsForBackground([...segmentMembers(last), ...last.tail])}
          awaiting={session?.status === "awaiting-answer" ? "等你回答" : session?.status === "awaiting-approval" ? "等待你的确认" : null}
        />
      )}
    </ReviewContext.Provider>
    </DeliveryContext.Provider>
  );
}

/** The last turns, always drawn (chat.css: the ones before skip drawing while off screen). 问题 #17 (2026-11-04): this was
 *  "the last two children" in CSS, and while a turn runs its running line is one of them, so the reply on screen as a
 *  message went out was switched to skipping at that very moment and could stay blank until the next reply came. */
const RECENT_TURNS = 3;

/** The element that scrolls `el`. */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if (y === "auto" || y === "scroll") return p;
  }
  return null;
}

const TurnView = memo(function TurnView({
  seg,
  latest,
  recent,
  view,
  model,
  busy,
  unfolded,
  onToggle,
  highlights,
  onApprove,
  onJump,
}: {
  seg: Segment;
  latest: boolean;
  recent: boolean;
  view: TranscriptView;
  model: string;
  busy: boolean;
  unfolded: boolean;
  onToggle(key: string): void;
  highlights(id: string): Annotation[];
  onApprove: TranscriptProps["onApprove"];
  onJump(id: string): void;
}) {
  const canFold = foldable(seg) && view !== "verbose";
  const folded = canFold && !unfolded;
  const finished = !seg.running;
  const flat = view === "verbose" || (view === "detailed" && seg.running);
  // 审阅进度: a finished round's reply has the line at its right (ReadMarks).
  const reading = !!useContext(ReviewContext) && reviewKey(seg) !== null;
  return (
    <section className="turn" data-testid="turn" data-key={seg.key} data-recent={recent || undefined} data-running={seg.running || undefined} data-folded={folded || undefined}>
      {seg.inputs.map((item) => (item.type === "user" ? <UserBubble key={item.id} item={item} /> : null))}
      {finished && seg.rows.length > 0 && (
        <button
          type="button"
          className={`turn-fold${canFold ? "" : " static"}${seg.turn?.state === "failed" ? " failed" : seg.turn?.state === "interrupted" ? " stopped" : ""}`}
          data-testid="turn-fold"
          aria-expanded={canFold ? !folded : undefined}
          onClick={() => canFold && onToggle(seg.key)}
          tabIndex={canFold ? 0 : -1}
        >
          <span className="turn-fold-label">{turnLabel(seg.turn)}</span>
          {canFold && <span className="turn-fold-chev" aria-hidden="true">{folded ? <IconChevronRight /> : <IconChevronDown />}</span>}
        </button>
      )}
      {!folded && seg.rows.length > 0 && (
        <div className="turn-work">
          {seg.rows.map((row) => (
            <RowBoundary key={row.key}>
              <RowView row={row} view={view} flat={flat} busy={busy} highlights={highlights} onApprove={onApprove} onJump={onJump} />
            </RowBoundary>
          ))}
        </div>
      )}
      {/* What the person answered stays in sight when the turn's work folds away (like their messages). */}
      {folded &&
        seg.rows.map((row) =>
          row.kind === "item" && row.item.type === "question" ? (
            <QuestionRecord key={row.key} item={row.item} />
          ) : row.kind === "item" && row.item.type === "compaction" ? (
            <CompactionRow key={row.key} item={row.item} />
          ) : null,
        )}
      {seg.answer && <AgentReply item={seg.answer} highlights={highlights(seg.answer.id)} reading={reading} />}
      {finished && <TurnChanges items={segmentMembers(seg)} />}
      {seg.tail.map((item) => (
        <RowBoundary key={item.id}>
          <StandaloneItem item={item} busy={busy} highlights={highlights} onApprove={onApprove} />
        </RowBoundary>
      ))}
      {finished && seg.answer && !seg.answer.streaming && (
        <TurnFooter
          answer={seg.answer}
          turnId={seg.turn?.turnId}
          forkable={latest || !!seg.turn?.forkPoint}
          usage={shownUsage(seg.turn)}
          speed={outputSpeed(seg.turn ?? undefined)}
          basis={seg.turn?.decode?.basis}
          subs={subagentsUsage(segmentMembers(seg))}
          endedAt={seg.turn?.endedAt}
          model={model}
          always={latest}
        />
      )}
    </section>
  );
});

const RowView = memo(function RowView({
  row,
  view,
  flat,
  busy,
  highlights,
  onApprove,
  onJump,
}: {
  row: Row;
  view: TranscriptView;
  flat: boolean;
  busy: boolean;
  highlights(id: string): Annotation[];
  onApprove: TranscriptProps["onApprove"];
  onJump(id: string): void;
}) {
  if (row.kind === "group") {
    // A single thought needs no header of its own.
    if (row.members.length === 1 && row.members[0]!.type === "reasoning") return <MemberRow item={row.members[0]!} view={view} onJump={onJump} />;
    return <ProcessGroup members={row.members} closed={row.closed} view={view} flat={flat || (view === "detailed" && !row.closed)} onJump={onJump} />;
  }
  return <StandaloneItem item={row.item} busy={busy} highlights={highlights} onApprove={onApprove} />;
});

function StandaloneItem({ item, busy, highlights, onApprove }: { item: SessionItem; busy: boolean; highlights(id: string): Annotation[]; onApprove: TranscriptProps["onApprove"] }) {
  const drawnAs = useContext(DrawnAsContext);
  switch (item.type) {
    case "user":
      return <UserBubble item={item} />;
    case "agent":
      return <AgentReply item={item} highlights={highlights(item.id)} />;
    case "approval":
      return <ApprovalCard item={item} busy={busy} onApprove={onApprove} />;
    case "question":
      return <QuestionRecord item={item} />;
    case "error":
      return (
        <div className="msg-error" role="alert" data-testid="msg-error">
          <span className="state-dot error" aria-hidden="true" />
          <span className="msg-error-title">本轮运行失败</span>
          <span className="msg-error-text">{item.message}</span>
        </div>
      );
    case "notice":
      return drawnAs?.get(item.id) ?? <NoticeRow item={item} />;
    case "compaction":
      return <CompactionRow item={item} />;
    case "command":
      return <CommandRecord item={item} />;
    default:
      return null;
  }
}

/**
 * The person's message: images first, then the annotations it referred to (批注N tags, 2026-10-15), the text, then the
 * files it referenced (both read back from the text), and a small 「AMO 更新」 tag when the Host told the session what
 * changed about its task (2026-10-17; the tag shows the lines on hover).
 */
function UserBubble({ item }: { item: Extract<SessionItem, { type: "user" }> }) {
  const { text: sent, update } = splitRoleUpdate(item.text);
  const also = useContext(AlsoReadContext)?.get(item.id);
  // From an agent or from Studio, not the person (2026-11-15, 交流框架): a folded row instead of their bubble.
  const from = messageOrigin({ text: sent, origin: item.origin });
  if (from)
    return (
      <OriginMessage itemId={item.id} origin={from.origin} body={from.body}>
        {item.delivery && <DeliveryLine itemId={item.id} delivery={item.delivery} withPerson={item.withPerson === true} own={false} />}
      </OriginMessage>
    );
  // A 值守 session's first message is drawn as a bubble too: without the frame around what its check found (R4-34).
  const { text: own, refs: annotations } = splitAnnotationRefs(whoSaid(item) === "other" ? withoutFrames(sent) : sent);
  const { text: withRefs, refs } = splitFileRefItems(own);
  // Its @ names (快速提交 among them) coloured as in the composer; what the message told the model of them on hover.
  const { text, names, commit, blocks } = splitMentionRefs(withRefs);
  return (
    // data-row-id: a round of 脉络的楼 starts at its message; picking the round's card scrolls here (2026-11-16, 会话弹窗).
    <div className="msg-user-row" data-row-id={item.id}>
      <div className="msg-user" data-testid="msg-user">
        {item.images?.length ? <MessageImages images={item.images} itemId={item.id} /> : null}
        {annotations.length > 0 && (
          <span className="msg-anno-refs">
            {annotations.map((r) => (
              <span key={r.n} className="anno-ref sent" title={`「${r.quote}」\n${r.note}`} data-testid="msg-annotation-ref">
                批注{r.n}
              </span>
            ))}
          </span>
        )}
        {text && (
          <span className="msg-text">
            {names.size
              ? mentionSpans(text, [...names.keys()]).map((part, i) =>
                  part.mention ? (
                    <span key={i} className="mention-token" title={names.get(part.text.slice(1))} data-testid="msg-mention">
                      {part.text}
                    </span>
                  ) : (
                    part.text
                  ),
                )
              : text}
          </span>
        )}
        <MessageFiles files={refs} />
        {blocks && (
          <span className={commit ? "msg-role-update quick-commit" : "msg-role-update"} title={blocks} data-testid="msg-mention-brief">
            {commit ? `快速提交 · ${commit.push ? "提交、合并并推送" : "提交、合并，不推送"}` : mentionBrief(blocks)}
          </span>
        )}
        {update && (
          <span className="msg-role-update" title={update} data-testid="msg-role-update">
            AMO 更新：已告诉它任务的变化
          </span>
        )}
      </div>
      {item.delivery && <DeliveryLine itemId={item.id} delivery={item.delivery} withPerson={item.withPerson === true} own />}
      {also && (
        <span className="msg-also" title="这一轮领队同时读了队员发来的这些，全文在上面的「小队动态」" data-testid="msg-also">
          同时送进去 {also} 条队员的消息
        </span>
      )}
    </div>
  );
}

/**
 * 立即发送 (2026-11-02): a message sent while the model worked and not read yet (Claude: after its next tool call or at
 * the turn's end; Codex: at its next step), or one whose process went before reading it.
 */
function DeliveryLine({ itemId, delivery, withPerson, own }: { itemId: string; delivery: NonNullable<Extract<SessionItem, { type: "user" }>["delivery"]>; withPerson: boolean; own: boolean }) {
  const { onDelivery, givingWay, waitsForSubagents, sendNowOff, idle, canWithdraw, withdrawOff } = useContext(DeliveryContext);
  const [asked, setAsked] = useState<DeliveryAction | null>(null);
  useEffect(() => setAsked(null), [delivery]);
  // 撤回 (2026-11-25, 本机的事项): the sender took it back while it was still queued; the model never read it. The
  // person's own (R3-5, 2026-12-03): they took it back from under 等待送达.
  if (delivery === "withdrawn")
    return (
      <div className="msg-delivery withdrawn" data-testid="msg-delivery" data-delivery="withdrawn">
        <span className="msg-delivery-state" title={own ? "你在模型读到之前撤回了这条，模型不会读到它；文字已放回输入框" : "发它的会话在它送进去之前撤回了，模型没有读到这条"}>
          {own ? "× 已撤回（模型没读到）" : "× 已撤回（发的一方收回了，没送进会话）"}
        </span>
      </div>
    );
  // `held` (2026-11-04): from an agent or from Studio (中转回复, 值守, 传话…), in the session's inbox until its turn is over;
  // 立即发送 puts it in now, as a waiting message's does.
  const held = delivery === "held";
  // 打字时不插队 (2026-11-15): held though no turn runs — the person stopped the session, or is writing in its composer.
  const forPerson = held && !!idle;
  const waiting = delivery === "waiting" || held;
  // 问题 #16: once 立即发送 is under way (this button, or Ctrl+Enter in the composer) the row says so until it is read.
  const interrupting = delivery === "waiting" && (asked === "now" || givingWay);
  const forSubagents = delivery === "waiting" && waitsForSubagents;
  // 2026-11-08: went in right behind the person's message after a pause; read next by itself, so no 立即发送 (it would
  // cut off the person's own turn). Ctrl+Enter in the composer still makes the turn give way.
  const behindPerson = delivery === "waiting" && withPerson && !interrupting && !forSubagents;
  const title = interrupting
    ? "正在让模型停下当前这一步，停下后马上读到这条（它手上的命令或输出可能要几秒才收得住）"
    : behindPerson
      ? "你停下会话期间转来的消息，已经随你刚发的消息一起送进去了（排在它后面），模型接下来会读到，不用再点"
      : forPerson
        ? "这条先不送进去，等你发出下一条消息时排在它后面一起送：你停下了这个会话；或者开着测试功能里的「打字时不插队」、最近 5 分钟在它的输入框里写过东西（那样的话输入框 5 分钟没动也会自己送进去）。想现在送就点「立即发送」"
        : held
        ? "这条是 AMO 替别处转来的（中转回复、值守、传话、子会话的回报…）：等会话这一轮做完再送进去，不打断它；Studio 重启了也会接着送"
        : forSubagents
          ? "DSH 要等它开的子 agent 都跑完，这一轮才结束，这条要等那时才送到。「立即发送」会打断这一轮。不想等的话，让它用 AMO 的子会话（session_start）开子 agent"
          : waiting
            ? "模型还没读到这条：工具调用后或这一轮结束时读到"
            : "这条消息没送进会话（会话的进程没了，或者送的时候出错了），模型没读到它";
  return (
    <div className={`msg-delivery ${delivery}${interrupting ? " interrupting" : ""}`} data-testid="msg-delivery" data-delivery={interrupting ? "interrupting" : behindPerson ? "behind-person" : delivery}>
      <span className="msg-delivery-state" title={title}>
        {interrupting ? "◐ 正在打断当前这一步，停下后马上发出…" : behindPerson ? "◐ 已随你刚发的消息一起送进去，模型接下来会读到" : held ? (asked ? "◐ 正在送进去…" : forPerson ? "◐ 等你发出下一条消息时一起送进去" : "◐ 等这一轮结束后送进去") : forSubagents ? "◐ 等子 agent 跑完后送到" : waiting ? "◐ 等待送达" : "! 没送到"}
      </span>
      {onDelivery && !interrupting && !behindPerson && (
        <button
          type="button"
          className="msg-delivery-btn"
          data-testid={waiting ? "send-now" : "resend"}
          disabled={!!asked || (waiting && !!sendNowOff)}
          title={waiting && sendNowOff ? sendNowOff : forPerson ? "不等了，现在就送进去：模型会马上开始读这条" : held ? "不等这一轮结束，现在就送进去：会打断当前这一步，让模型马上读到这条" : waiting ? "打断当前这一步，让模型马上读到这条（Ctrl+Enter 发送也是这样）" : "把这条消息再发一次"}
          onClick={() => {
            const action = waiting ? "now" : "resend";
            setAsked(action);
            onDelivery(itemId, action);
          }}
        >
          {waiting ? "立即发送" : asked ? "正在发送…" : "重新发送"}
        </button>
      )}
      {/* 撤回 (R3-5, 2026-12-03, the user: 敲错了能拿回来): the person's own, still waiting; the text goes back to the composer. */}
      {onDelivery && own && canWithdraw && delivery === "waiting" && !interrupting && !behindPerson && (
        <button
          type="button"
          className="msg-delivery-btn"
          data-testid="withdraw-waiting"
          disabled={!!asked || !!withdrawOff}
          title={withdrawOff ?? "模型还没读到这条：撤回后它不会读到，文字放回输入框，改好再发"}
          onClick={() => {
            setAsked("withdraw");
            // Not taken back (refused, or the Host could not be reached): the button is there again.
            void onDelivery(itemId, "withdraw")?.then((ok) => !ok && setAsked(null));
          }}
        >
          {asked === "withdraw" ? "正在撤回…" : "撤回"}
        </button>
      )}
      {onDelivery && waiting && sendNowOff && !interrupting && !behindPerson && (
        <span className="msg-delivery-off" data-testid="send-now-off">
          {sendNowOff}
        </span>
      )}
    </div>
  );
}

/** `reading`: 审阅进度's marks are drawn over and beside it (ReadMarks, after the Markdown so they do not move it). */
function AgentReply({ item, highlights, reading = false }: { item: AgentItem; highlights: readonly Annotation[]; reading?: boolean }) {
  return (
    <div className="msg-agent" data-testid="msg-agent" data-item-id={item.id} data-item-type="agent" data-streaming={item.streaming || undefined} data-reading={reading || undefined}>
      {item.markdown ? <Markdown source={item.markdown} highlights={highlights} /> : null}
      {item.streaming && <span className="stream-caret" aria-label="生成中" />}
      {reading && <ReadMarks item={item} />}
    </div>
  );
}

const APPROVAL_TITLE: Record<ApprovalItem["kind"], string> = { command: "请求执行命令", fileChange: "请求修改文件", permissions: "请求更多权限" };

function ApprovalCard({ item, busy, onApprove }: { item: ApprovalItem; busy: boolean; onApprove: TranscriptProps["onApprove"] }) {
  const Icon = item.kind === "command" ? IconTerminal : item.kind === "fileChange" ? IconEdit : IconSparkle;
  return (
    <div className="approval pending" data-testid="approval" data-state={item.state} data-row-id={item.id}>
      <div className="approval-head">
        <Icon />
        <span className="approval-title">{APPROVAL_TITLE[item.kind]}</span>
        <span className="approval-wait">等待你的确认</span>
      </div>
      <code className="approval-detail">{item.summary}</code>
      {item.detail && <span className="approval-cwd">{item.detail}</span>}
      <div className="approval-actions">
        <button type="button" className="btn-attention" disabled={busy} onClick={() => onApprove(item, "accept")}>
          批准
        </button>
        <button type="button" className="btn-outline-attention" disabled={busy} onClick={() => onApprove(item, "decline")}>
          拒绝
        </button>
      </div>
      <RuleOffer item={item} busy={busy} />
    </div>
  );
}

// ---- footer -----------------------------------------------------------------------------------------------------

/** What the turn's Claude subagents spent (each one's row carries its total), null when it started none that counted. */
export function subagentsUsage(items: readonly SessionItem[]): SubsUsage | null {
  const rows = items.flatMap((i) => (i.type === "subagent" && i.usage ? [i.usage] : []));
  if (!rows.length) return null;
  return rows.reduce((t, u) => ({ count: t.count + 1, input: t.input + u.input, cachedInput: t.cachedInput + u.cachedInput, output: t.output + u.output }), { count: 0, input: 0, cachedInput: 0, output: 0 });
}

type SubsUsage = { count: number; input: number; cachedInput: number; output: number };

/** The speed's explanation: generation only, or (a Claude subagent's, 2026-10-27) from each request on. */
const SPEED_TITLE = "输出 token ÷ 生成用时：每次模型调用从第一个输出 token 到结束（不含等首个 token、命令、工具和等你确认的时间，和 DSH 一样）";
const APPROX_SPEED_TITLE = "子 agent 的速度是估算：输出 token ÷ 每次调用从发出请求到写完的时间（含等第一个 token 的时间，Studio 拿不到子 agent 的逐字输出），所以比主会话的生成速度偏低，不能直接比";
const AGY_SPEED_TITLE = "Gemini 的速度：输出 token ÷ 这一轮每次模型调用从发出请求到最后一段输出的时间，取自 agy 自己记的会话记录（含等第一个 token 的时间，agy 不逐字推送），所以比 Claude / DSH 主会话的生成速度偏低，不能直接比";
// Gemini's "chunks" estimate is not shown any more (turns.ts outputSpeed, 2026-12-01); "agy" from agy's own record (12-03).
const speedTitle = (basis: TurnDecode["basis"]) => (basis === "request" ? APPROX_SPEED_TITLE : basis === "agy" ? AGY_SPEED_TITLE : SPEED_TITLE);

function TurnFooter({ answer, turnId, forkable, usage, speed, basis, subs, endedAt, model, always }: { answer: AgentItem; turnId?: string; forkable: boolean; usage?: TurnUsage; speed: number | null; basis: TurnDecode["basis"]; subs: SubsUsage | null; endedAt?: string; model: string; always: boolean }) {
  const [copied, setCopied] = useState(false);
  const fork = useContext(ForkContext);
  const onFork = fork.onFork && (forkable || !fork.needsPoint) ? fork.onFork : undefined;
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <div className="turn-foot" data-reveal={always ? "always" : "hover"} data-testid="turn-foot">
      <button
        type="button"
        className="icon-btn"
        aria-label={copied ? "已复制" : "复制回复"}
        title={copied ? "已复制" : "复制回复"}
        onClick={() => void copyText(answer.markdown).then(() => setCopied(true))}
      >
        {copied ? <IconCheck /> : <IconCopy />}
      </button>
      {onFork && turnId && (
        <button type="button" className="icon-btn" aria-label="从这一轮分支" title={fork.off ?? "从这一轮分支：新会话带上到这一轮为止的对话，原会话不受影响"} disabled={!!fork.off} onClick={() => onFork(turnId)} data-testid="turn-fork">
          <IconFork />
        </button>
      )}
      <span className="turn-foot-time">{clock(endedAt ?? answer.createdAt)}</span>
      {usage && <UsageButton usage={usage} speed={speed} basis={basis} subs={subs} model={model} />}
      {speed !== null && (
        <span className="turn-foot-speed" title={speedTitle(basis)} data-testid="turn-speed">
          {basis ? "约 " : ""}
          {speed} tok/s
        </span>
      )}
      {subs && (
        <span className="turn-foot-speed" title={`这一轮的 ${subs.count} 个子 agent 另外用了 ${formatTokens(subs.input + subs.output)}（输入 ${n(subs.input)}、输出 ${n(subs.output)}），不在左边的「用量」里`} data-testid="turn-subs-usage">
          子 agent +{formatTokens(subs.input + subs.output)}
        </span>
      )}
    </div>
  );
}

const n = (v: number) => v.toLocaleString("en-US");

function UsageButton({ usage, speed, basis, subs = null, model }: { usage: TurnUsage; speed: number | null; basis?: TurnDecode["basis"]; subs?: SubsUsage | null; model: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", close);
    window.addEventListener("mousedown", close);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("mousedown", close);
    };
  }, [open]);
  const hit = usage.input ? Math.round((usage.cachedInput / usage.input) * 100) : null;
  return (
    <span className="usage" ref={box}>
      <button type="button" className="usage-pill" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        用量 {formatTokens(usage.input + usage.output)}
      </button>
      {open && (
        <div className="usage-panel" role="dialog" aria-label="本轮用量">
          <div className="usage-title">本轮用量</div>
          <dl>
            <dt>模型</dt>
            <dd>{model}</dd>
            {hit !== null && (
              <>
                <dt>缓存命中</dt>
                <dd>{hit}%</dd>
              </>
            )}
            <dt>未缓存输入</dt>
            <dd>{n(usage.input - usage.cachedInput)} tok</dd>
            <dt>缓存读取</dt>
            <dd>{n(usage.cachedInput)} tok</dd>
            <dt>输出</dt>
            <dd>
              {n(usage.output)} tok{usage.reasoning ? `（其中推理 ${n(usage.reasoning)}）` : ""}
            </dd>
            {speed !== null && (
              <>
                <dt>输出速度</dt>
                <dd title={speedTitle(basis)}>{basis === "request" || basis === "agy" ? `约 ${speed} tok/s（含等待，估算）` : `${speed} tok/s`}</dd>
              </>
            )}
            {subs && (
              <>
                <dt>子 agent（{subs.count} 个）</dt>
                <dd data-testid="usage-subs">
                  输入 {n(subs.input)} · 输出 {n(subs.output)} tok
                </dd>
                <dt>连同子 agent</dt>
                <dd>{formatTokens(usage.input + usage.output + subs.input + subs.output)}</dd>
              </>
            )}
            {usage.context !== undefined && (
              <>
                <dt>上下文</dt>
                <dd>
                  {formatTokens(usage.context)}
                  {usage.contextWindow ? ` / ${formatTokens(usage.contextWindow)} · ${Math.round((usage.context / usage.contextWindow) * 100)}%` : " tok"}
                </dd>
              </>
            )}
          </dl>
        </div>
      )}
    </span>
  );
}

// ---- running status ---------------------------------------------------------------------------------------------

/**
 * The live line at the bottom while the session works: the robot, the elapsed time and (once known) the speed.
 * `awaiting`: what the session waits for from the person ("等待你的确认", "等你回答"), or null while it works. While the
 * CLI retries a model request or compacts the context, the line says so instead (stage 12, S12-E).
 */
function RunningStatus({ turn, awaiting, compacting, background = false, elsewhere }: { turn: TurnItem | null; awaiting: string | null; compacting: boolean; background?: boolean; elsewhere?: string }) {
  const startedAt = turn?.startedAt;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const start = startedAt ? Date.parse(startedAt) : NaN;
  const speed = outputSpeed(turn ?? undefined);
  const retry = turn?.retry;
  const label = awaiting
    ? awaiting
    : elsewhere
    ? elsewhere
    : retry
      ? `正在重试 ${retry.attempt}${retry.max ? `/${retry.max}` : ""} · ${retry.reason}`
      : compacting
        ? "正在压缩上下文…"
        : background && Number.isFinite(start)
          ? `在等后台工作流，用时 ${formatDuration(Math.max(1000, now - start))} ···`
        : Number.isFinite(start)
      ? `正在工作，用时 ${formatDuration(Math.max(1000, now - start))}${speed !== null ? ` · ${speed} tok/s` : ""} ···`
      : "正在工作";
  return (
    <div className="run-status" data-testid="run-status" data-retrying={retry ? "" : undefined}>
      <span className="sr-only" role="status" aria-live="polite">
        {awaiting ?? "正在工作"}
      </span>
      <img className={`run-bot${awaiting ? " waiting" : ""}`} src="./icon.svg" alt="" aria-hidden="true" />
      <Shimmer active={!awaiting} className="run-text">
        {label}
      </Shimmer>
    </div>
  );
}
