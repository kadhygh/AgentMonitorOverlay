import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode, type SetStateAction } from "react";
import { ApprovalRulesContext, useApprovalRulesApi } from "../chat/ApprovalRules.js";
import { readSessionDraft, SESSION_DRAFTS_KEY, writeSessionDraft } from "./sessionDraft.js";
import type { Annotation, ApprovalDecision, DecisionRequest, ModelProfile, Session, SessionItem, SessionPreset, SlashCommand, SubsessionNote, SubsessionSetup, Task, Workspace } from "@amo-studio/protocol";
import { call, copyText, HostApiError, type HostLink } from "../host/client.js";
import { SessionOptionsBar } from "../chat/SessionOptionsBar.js";
import { readSelection, type SelectionAnchor } from "../lib/selection.js";
import { ReplyNav } from "./ReplyNav.js";
import { navHistory } from "../shell/navHistory.js";
import { FindBar } from "../gitreview/FindBar.js";
import { AlsoReadContext, DrawnAsContext, Transcript, type DeliveryAction } from "../chat/Transcript.js";
import { LeadFeed, type LeadTalkView } from "../squads/LeadFeed.js";
import { toldId } from "../squads/leadTalk.js";
import { ToldCard, toldWhoKey } from "../squads/LeadWords.js";
import { SubagentStatusContext } from "../chat/ProcessRows.js";
import { useScrollOnSend, useTranscriptView } from "../chat/prefs.js";
import { IconArrowDown, IconArrowUp, IconStop } from "../chat/icons.js";
import { sessionStats, type ApprovalItem } from "../chat/turns.js";
import { useAttachments } from "../attach/useAttachments.js";
import { AttachTray } from "../attach/AttachTray.js";
import { AttachLink } from "../attach/MessageAttachments.js";
import { IconPaperclip } from "../attach/icons.js";
import { withFileRefs } from "../attach/refs.js";
import { MentionBackdrop, MentionList, useComposerMentions } from "../attach/useMentions.js";
import { FileSelector } from "../attach/FileSelector.js";
import { SubSessionDialog } from "../attach/SubSessionDialog.js";
import { QuickCommitDialog } from "../attach/QuickCommitDialog.js";
import { PromptTemplateDialog, remoteTaskTemplates } from "../attach/PromptTemplateDialog.js";
import { markFileMessage } from "../marks/open.js";
import { QuestionCard } from "../chat/questions/QuestionCard.js";
import { DecisionPrompt, SessionDecisions } from "../collab/DecisionPanel.js";
import { PlanReviewBar, sendRevision } from "../chat/questions/PlanReview.js";
import { WakeBar } from "../chat/WakeBar.js";
import { ContextHint } from "../chat/ContextHint.js";
import { QuestionSeatContext } from "../chat/questions/QuestionRecord.js";
import { AnnotationBubble, contentRect, SelectionBar, type BubbleTarget, type ContentRect } from "../review/AnnotationBubble.js";
import { ActionMenu } from "../lib/ActionMenu.js";
import { annotationAt, annotationRect, flashAnnotation, highlightsSupported, useAnnotationHighlights } from "../review/highlights.js";
import { READ_HERE_EVENT } from "../lib/scrollPin.js";
import { checkDrawnAfterSend } from "../chat/drawnCheck.js";
import { keepInView, readPlaceOf, restoreReadPlace, staysInView, type ReadPlace } from "./readPlace.js";
import { typedText, unansweredPrompt } from "./takeBack.js";
import type { OrStartOver } from "./useStartOver.js";
import type { AnnotationRefs } from "../review/annotationRefs.js";
import { pendingQuestion } from "../chat/questions/flow.js";
import { SlashMenu, useSlashCommands } from "../chat/cli/SlashMenu.js";
import { useCoworkJoined } from "../teamrelay/Cowork.js";
import { BackgroundTasks, latestSuggestion, SuggestionChips } from "../chat/cli/ComposerExtras.js";
import { useChatSettings } from "../chat/cli/chatSettings.js";
import { openReview } from "../gitreview/open.js";
import { awaitsPerson, useMarkSessionSeen, useSessionSeen } from "../lib/sessionSeen.js";
import { cameFromFocus, forgetFocusJump } from "../lib/focusJump.js";
import { TurnStartHint, useTurnStartHint } from "./TurnStartHint.js";
import { useAnnotationMarks } from "./annotationMarks.js";
import { composerCan, runningWords } from "./sessionCan.js";
import { AnnotationRefChips, ComposerStats, composerPlaceholder } from "./ThreadParts.js";
import { useReviewProgress, type ReviewView } from "../chat/ReviewProgress.js";

/** Studio's /compact, as the 压缩 button runs it. */
const COMPACT: SlashCommand = { name: "compact", description: "", group: "studio" };
/** A draft is kept this long after typing stops. */
const DRAFT_SAVE_MS = 400;
/** A message on its way this long: the composer's hint says so; this long with no answer: its text comes back (send). */
const SEND_SLOW_MS = 3000;
const SEND_GIVE_UP_MS = 30_000;

interface ThreadProps {
  link: HostLink;
  session: Session | null;
  /** The task was filed with this sentence (放进待办): shown while it has no session; its first session starts with it. */
  firstMessage?: string;
  /** The session's model profile (its account mark and models). */
  profile?: ModelProfile;
  /** Every model profile: 开子会话… in the @ list picks one. */
  profiles?: readonly ModelProfile[];
  /** 设置 → 子会话: the person's notes on models as sub-sessions. */
  subsessionNotes?: readonly SubsessionNote[];
  /** Tasks the composer can @ (the message then says which AMO tasks they are). */
  tasks?: readonly Task[];
  /** Sessions the composer can @ (those of the same project or topic are offered). */
  sessions?: readonly Session[];
  /** Projects the composer can @ once something is typed (2026-10-29; the message then says which folder). */
  projects?: readonly Workspace[];
  /** 常用预设, shown as chips for sessions on the same profile. */
  presets: readonly SessionPreset[];
  items: readonly SessionItem[];
  /** Unsent annotations are highlighted in the replies they point at. */
  annotations: readonly Annotation[];
  /** The annotations the next message refers to (批注N tags in the composer, 2026-10-15). */
  annotationRefs?: AnnotationRefs;
  model: string;
  busy: boolean;
  onApprove(item: ApprovalItem, decision: ApprovalDecision): void;
  onJump(sessionId: string): void;
  /** `attachments`: ids of uploaded images sent along; `now`: 立即发送 (Ctrl+Enter while it works, 2026-11-02). */
  /** `subsessions`: the 子会话设定 the message names (2026-11-05). */
  /** `asking`: a question to the person came up before it can go (R4-16): they may take their time. */
  onSend(text: string, attachments: string[], now?: boolean, subsessions?: SubsessionSetup[], asking?: () => void): Promise<boolean>;
  orStartOver: OrStartOver;
  onInterrupt(): void;
  /** 立即发送 a waiting message / 重新发送 one never read / 撤回 a waiting one (the buttons under it); true once done. */
  onDelivery?(itemId: string, action: DeliveryAction): Promise<boolean> | void;
  /** 撤回 under the person's waiting messages (R3-5): not for Codex; greyed with `withdrawOff` on an older remote computer. */
  canWithdraw?: boolean;
  withdrawOff?: string;
  /** 分支 from a turn (the icon under its reply); absent where the session cannot be forked. */
  onFork?(turnId: string): void;
  /** The runtime it really runs on (a copy's, on the other computer; absent: not known); why a copy's 分支 is greyed (远程分支 2026-11-12, Transcript's). */
  forkRuntime?: Session["runtime"];
  forkOff?: string;
  /** 立即发送 greyed on a remote task's copy, and why (2026-11-12; Transcript's). */
  sendNowOff?: string;
  /** 测试功能 「打字时不插队」 is on (2026-11-15): the composer tells the Host when it is written in. */
  typingHold?: boolean;
  /** 测试功能 「审阅进度」 is on (第二版 2026-11-16): the line at each reply's right (读到这里, 「!」), and 复盘 over the conversation. */
  reviewProgress?: boolean;
  /** Shown over the conversation, in its place (脉络的楼, 2026-11-15); the composer stays under it. */
  cover?: ReactNode;
  /**
   * The composer is in a 会话弹窗 window of this session (2026-11-16, the user: 弹窗开启时，下面的输入栏先隐藏，且输入栏的内容也
   * 展示到弹窗里; a window of its own since 2026-11-16): a faint line in its place, `onShow` brings that window forward. The
   * draft goes there and comes back through storage (sessionDraft.ts), which both windows read.
   */
  composerAway?: { onShow(): void };
  /** A small window of its own (the 会话弹窗): the annotation bubble scrolls the conversation to be seen whole. */
  shortView?: boolean;
  /** Annotating in place (the bubble by the selection): resolve true once saved. */
  onSaveAnnotation(anchor: SelectionAnchor, note: string): Promise<boolean>;
  /** 书签 (2026-10-19): 加书签 on a right click on the selection (only there since 2026-12-02, no longer on the bar): the selected passage under the session's topic. */
  onBookmark?(anchor: SelectionAnchor): void;
  /** 后退 back to this session: where it had been read (readPlace), restored once its messages are in. */
  initialScroll?: ReadPlace;
  /** Opened at a bookmarked passage (书签): it scrolls there, so no hint about where the turn starts. */
  atPassage?: boolean;
  onEditAnnotation(id: string, note: string): Promise<boolean>;
  onDeleteAnnotation(id: string): void;
  /** A command or another action of the composer failed (stage 12, S12-E). */
  onError?(text: string): void;
  /** Open decisions of this session (AMO decision_request), answered in the question popup. */
  decisions?: readonly DecisionRequest[];
  /** Over the composer, with `decisions` among what it lists (a 领队's, squads/LeadDock): they do not pop up over the conversation then. */
  askDock?: ReactNode;
  /** Over the composer, after the questions: the 知会 (collab/Notices). */
  notices?: ReactNode;
  /** A 领队's: its 队员's turns are in 小队动态 over the conversation (squads/LeadFeed), unless 全部按时间看. */
  leadTalk?: LeadTalkView | null;
  onSquadJump?(sessionId: string): void;
  /** Under the last turn (a 领队's 小结, squads/LeadWords). */
  afterChat?: ReactNode;
  /**
   * 远程 (step 2): the session is a copy of one on another computer. `blocked`: why nothing can be sent or answered now
   * (that computer is away: the draft stays, the send button greys); `revoked`: the grant is gone, read only.
   */
  remote?: { blocked: string | null; revoked: boolean };
}


const NO_DECISIONS: readonly DecisionRequest[] = [];

/** Conversation of one session plus its composer. */
export function Thread({ link, orStartOver, presets, session, firstMessage, profile, profiles = [], subsessionNotes = [], tasks = [], sessions = [], projects, items, annotations, annotationRefs, model, busy, onApprove, onJump, onSend, onInterrupt, onDelivery, canWithdraw = false, withdrawOff, onFork, forkRuntime, forkOff, sendNowOff, typingHold = false, reviewProgress = false, cover, composerAway, shortView = false, onSaveAnnotation, onEditAnnotation, onDeleteAnnotation, onBookmark, initialScroll, atPassage = false, onError, decisions: asksHere = [], askDock, notices, leadTalk = null, onSquadJump, afterChat, remote }: ThreadProps) {
  const decisions = askDock ? NO_DECISIONS : asksHere;
  const split = leadTalk && !leadTalk.all ? leadTalk.talk : null;
  const told = leadTalk?.squad.lead.told;
  const toldCards = useMemo(() => new Map((told ?? []).map((t): [string, ReactNode] => [toldId(t), <ToldCard key={t.key} told={t} leadId={session?.id ?? ""} sessions={sessions} />])), [told?.map((t) => `${t.key} ${t.at} ${toldWhoKey(t, sessions)}`).join("|"), session?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- by content
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  // The composer's text, kept per session across switching and restarts (sessionDraft.ts).
  const sessionId = session?.id ?? null;
  const [held, setHeld] = useState(() => ({ id: sessionId, text: readSessionDraft(sessionId) }));
  const draft = held.id === sessionId ? held.text : readSessionDraft(sessionId);
  // Kept a moment after typing stops, not on every key (2026-10-20: each key read, sorted and wrote every session's
  // draft); written at once when the session changes or the page goes.
  const pendingDraft = useRef<{ id: string | null; text: string } | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flushDraft = useCallback(() => {
    clearTimeout(draftTimer.current);
    const p = pendingDraft.current;
    pendingDraft.current = null;
    if (p) writeSessionDraft(p.id, p.text);
  }, []);
  // 打字时不插队 (2026-11-15, plans/collab-framework.md; only with its 测试功能 switch on): the Host hears that this composer is being written in — at
  // most once a minute, its hold lasts five — and holds what agents send here until the person's message goes; emptied
  // by hand, it hears that too. Only keys count: a draft left from yesterday holds nothing.
  const typingSaid = useRef<{ id: string; at: number } | null>(null);
  const sayTyping = (text: string) => {
    if (!sessionId || !typingHold) return;
    const active = !!text.trim();
    const last = typingSaid.current?.id === sessionId ? typingSaid.current : null;
    if (active ? last && Date.now() - last.at < 60_000 : !last) return;
    typingSaid.current = active ? { id: sessionId, at: Date.now() } : null;
    void call(link, "POST /api/sessions/:id/typing", { id: sessionId }, { active }).catch(() => undefined);
  };
  // Sent (the box is empty again, and the Host let the held ones in with the message): the next key says it anew.
  useEffect(() => {
    if (!draft) typingSaid.current = null;
  }, [draft]);
  // 协作 (2026-11-23, teamrelay/cowork.ts): while this composer has words, the session's AI is 「等主人」 to its 协作 and what
  // they send it waits. Said when that changes and again every minute while it holds (the Host forgets it after three).
  const coworkJoined = useCoworkJoined(link);
  const inCowork = !!sessionId && coworkJoined.some((j) => j.sessionId === sessionId);
  const composerHasText = !!draft.trim();
  useEffect(() => {
    if (!inCowork || !sessionId) return;
    const say = () => void call(link, "POST /api/sessions/:id/composer", { id: sessionId }, { hasText: composerHasText }).catch(() => undefined);
    say();
    if (!composerHasText) return;
    const timer = setInterval(say, 60_000);
    return () => clearInterval(timer);
  }, [inCowork, sessionId, composerHasText, link]);
  useEffect(() => {
    window.addEventListener("pagehide", flushDraft);
    return () => {
      window.removeEventListener("pagehide", flushDraft);
      flushDraft();
    };
  }, [sessionId, flushDraft]);
  const setDraft = useCallback(
    (v: SetStateAction<string>) =>
      setHeld((h) => {
        const text = typeof v === "function" ? v(h.id === sessionId ? h.text : readSessionDraft(sessionId)) : v;
        pendingDraft.current = { id: sessionId, text };
        clearTimeout(draftTimer.current);
        draftTimer.current = setTimeout(flushDraft, DRAFT_SAVE_MS);
        return { id: sessionId, text };
      }),
    [sessionId, flushDraft],
  );
  // The same session's composer in another window (the 会话弹窗, 2026-11-16) wrote its draft: this one follows it, unless
  // something typed here is still waiting to be kept. Stepping aside for that window, what is here is kept at once.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if ((e.key !== SESSION_DRAFTS_KEY && e.key !== null) || !sessionId || pendingDraft.current) return;
      const text = readSessionDraft(sessionId);
      setHeld((h) => (h.id === sessionId && h.text === text ? h : { id: sessionId, text }));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [sessionId]);
  const away = !!composerAway;
  useEffect(() => {
    if (away) flushDraft();
  }, [away, flushDraft]);
  const view = useTranscriptView();
  const attach = useAttachments(link);
  // 找文件: the selector, opened with Ctrl+P or from the @ list (with what was typed after @).
  const [finding, setFinding] = useState<{ query: string } | null>(null);
  // How far the composer's text is scrolled, for the @ colour layer behind it.
  const [inputScroll, setInputScroll] = useState(0);
  const mentions = useComposerMentions({
    link,
    text: draft,
    setText: setDraft,
    tasks,
    sessions,
    current: session,
    onFile: (path) => attach.addFiles([path]),
    onFind: (query) => setFinding({ query }),
    onMark: (ref) => attach.addRefs([ref]),
    ...(projects ? { projects } : {}),
  });
  // `/` at the start: the command menu (stage 12, S12-E).
  const slash = useSlashCommands({ link, session, text: draft, setText: setDraft, onRun: (command, args) => void runCommand(command, args) });
  const chat = useChatSettings(link);
  const suggestion = useMemo(() => latestSuggestion(items), [items]);
  const compacting = useMemo(() => items.some((i) => i.type === "compaction" && i.state === "running"), [items]);
  const resetAttach = attach.reset;
  useEffect(() => resetAttach(), [session?.id, resetAttach]);
  useEffect(() => setFinding(null), [session?.id]);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  // A question the agent waits on opens as a card over the conversation (a second-level popup: the conversation and
  // the composer keep their place; a plan review sits above the composer instead). It can be folded to a strip, or
  // closed and opened again from its row in the conversation; "要修改" turns the composer into the feedback box.
  const asked = useMemo(() => pendingQuestion(items), [items]);
  const [hiddenCards, setHiddenCards] = useState<ReadonlySet<string>>(new Set());
  const [decisionId, setDecisionId] = useState<string | null>(null);
  const [revising, setRevising] = useState<string | null>(null);
  useEffect(() => {
    setHiddenCards(new Set());
    setDecisionId(null);
    setRevising(null);
  }, [session?.id]);
  const planReview = asked?.source === "plan-review" ? asked : null;
  const isRevising = !!planReview && revising === planReview.id;
  // 计划窗口 (2026-11-09, plans/done/plan-review-window.md): a plan is read, annotated and answered in its own window; a
  // session run on another computer, or a page without the app around it, keeps the plan card and the composer.
  const openPlan = useMemo(
    () => (sessionId && session?.runtime !== "remote" && window.amo?.openPlan ? (itemId?: string) => void window.amo?.openPlan?.({ sessionId, ...(itemId ? { itemId } : {}) }) : undefined),
    [sessionId, session?.runtime],
  );
  const seat = useMemo(
    () => ({
      ...(openPlan ? { openPlan } : {}),
      isOpen: (id: string) => asked?.id === id && asked.source !== "plan-review" && !hiddenCards.has(id),
      reopen: (id: string) =>
        setHiddenCards((cur) => {
          const next = new Set(cur);
          next.delete(id);
          return next;
        }),
    }),
    [asked, hiddenCards, openPlan],
  );
  const nativeQuestionOpen = !!asked && seat.isOpen(asked.id);
  const decision = decisions.find((d) => d.id === decisionId && !hiddenCards.has(d.id)) ?? decisions.find((d) => !hiddenCards.has(d.id));
  const hideCard = (id: string) => setHiddenCards((cur) => new Set(cur).add(id));
  const openDecision = (id: string) => {
    setDecisionId(id);
    setHiddenCards((cur) => {
      const next = new Set(cur);
      next.delete(id);
      if (asked) next.add(asked.id);
      return next;
    });
  };

  // Annotating in place: a bar by a fresh selection in a reply, then the bubble to write in (or to change a note, from
  // its highlighted passage).
  const [bar, setBar] = useState<{ anchor: SelectionAnchor; at: ContentRect } | null>(null);
  const [bubble, setBubble] = useState<BubbleTarget | null>(null);
  // A right click on selected text of a reply (2026-12-02, the user: 右键菜单在选中的行可以加书签): 加书签. The
  // only way to bookmark a passage (the same day the bar's 书签 went: 选中弹出也把书签去掉，改为只有右键).
  const [selMenu, setSelMenu] = useState<{ x: number; y: number; anchor: SelectionAnchor } | null>(null);
  useEffect(() => {
    setBar(null);
    setBubble(null);
    setSelMenu(null);
  }, [session?.id]);
  const selectionRect = (): ContentRect | null => {
    const sel = window.getSelection();
    const el = scroller.current;
    if (!el || !sel || sel.rangeCount === 0) return null;
    const r = sel.getRangeAt(0).getBoundingClientRect();
    return r.width || r.height ? contentRect(el, r) : null;
  };
  const inBubble = (t: EventTarget | null) => t instanceof Element && !!t.closest(".anno-bubble, .sel-bar");
  /** Whether a point (client coordinates) is on the selected text: on one of its lines, a few pixels' slack. */
  const onSelection = (x: number, y: number) => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
    return [...sel.getRangeAt(0).getClientRects()].some((r) => x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 2 && y <= r.bottom + 2);
  };

  const sources = new Map(items.filter((i) => i.type === "agent").map((i) => [i.id, (i as { markdown: string }).markdown]));
  // Painted: the unsent ones, and sent ones the next message refers to again; each gets its 批注N mark.
  const shownAnnotations = annotations.filter((a) => !a.sentAt || annotationRefs?.has(a.id));
  useAnnotationHighlights(scroller, shownAnnotations, sources);
  const marks = useAnnotationMarks(scroller, shownAnnotations, annotations);

  // Keep following the bottom while new output arrives, unless the person scrolled up to read. Content also grows
  // without new items (a group opening, a running command's output), so watch its size as well.
  const toBottom = () => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(toBottom, [items, leadTalk?.shown, !!afterChat, session?.status]);
  // 后退 back here: where it had been read, not the end; once the messages are in.
  const restoreTo = useRef(initialScroll);
  // …and the first "a new session: follow its end" below is not for this one.
  const keepRestored = useRef(initialScroll !== undefined);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (restoreTo.current === undefined || !el || !items.length) return;
    stick.current = false;
    restoreReadPlace(el, restoreTo.current);
    restoreTo.current = undefined;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
  }, [items]);
  // Between a 领队's chat and 全部按时间看: at the end it stays at the end, else what is read stays where it is.
  const switching = useRef<{ at: { key: string; top: number } | null } | null>(null);
  const leadView = leadTalk && {
    ...leadTalk,
    setAll: (all: boolean) => {
      const el = scroller.current;
      if (el && all !== leadTalk.all) switching.current = { at: stick.current ? null : staysInView(el, all ? null : leadTalk.talk.hidden) };
      leadTalk.setAll(all);
    },
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    const to = switching.current;
    switching.current = null;
    if (!el || !to || (to.at && keepInView(el, to.at))) return;
    stick.current = true;
    setAtBottom(true);
    toBottom();
  }, [leadTalk?.all]);
  // Where it is read, noted for 后退 once a frame while it scrolls.
  const noting = useRef(0);
  useEffect(() => () => cancelAnimationFrame(noting.current), []);
  // Scrolled to a passage or an annotation (scrollToBox): stop following the end at once.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const stay = () => {
      stick.current = false;
      setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
    };
    el.addEventListener(READ_HERE_EVENT, stay);
    return () => el.removeEventListener(READ_HERE_EVENT, stay);
  }, [session?.id]);
  useEffect(() => {
    const el = scroller.current?.firstElementChild;
    if (!el) return;
    const ro = new ResizeObserver(toBottom);
    ro.observe(el);
    return () => ro.disconnect();
  }, [session?.id]);
  useEffect(() => {
    // Not for a place gone back to (its reading place was just restored).
    if (keepRestored.current) {
      keepRestored.current = false;
      return;
    }
    stick.current = true;
    setAtBottom(true);
  }, [session?.id]);
  // 发送后跳到最新 (设置 → 界面): a message sent goes straight to the end, wherever the conversation was being read,
  // and the reply is followed. Right away, and once more after the cleared composer and the new message have laid
  // out (a scroll event in between would otherwise turn following off). Off: the reading place stays.
  const jumpOnSend = useScrollOnSend();
  const jumpToEnd = () => {
    if (scroller.current) checkDrawnAfterSend(scroller.current, session?.id);
    if (!jumpOnSend) return;
    const el = scroller.current;
    stick.current = true;
    setAtBottom(true);
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    requestAnimationFrame(() => {
      stick.current = true;
      el.scrollTop = el.scrollHeight;
    });
  };

  // A Claude subagent has no conversation of its own; it is followed from its parent session. So is a DSH one
  // (2026-11-06): Studio shows it from DSH's log; messages to it go through its parent (DSH's send_message).
  const can = composerCan(session, session?.runtime === "remote" ? forkRuntime : session?.runtime);
  const claudeSub = can.quietSub;
  // 远程 (step 2): a copy of another computer's session — its subagents follow their parent there too, a revoked one is
  // only read, and while that computer is away nothing goes out (what is typed stays).
  const isRemote = session?.runtime === "remote";
  // 审批规则 (R5-3): on this computer only; a copy's requests are answered by the rules of the computer it runs on.
  const approvalRules = useApprovalRulesApi(link, session?.id ?? null, isRemote);
  const remoteSub = isRemote && session.kind === "sub";
  const blocked = isRemote ? (remote?.blocked ?? null) : null;
  // The copy's own computer (远程选 MCP, 2026-11-17: the composer's MCP is that one's).
  const copyRemote = isRemote && session?.taskId ? tasks?.find((t) => t.id === session.taskId)?.remote : undefined;
  const readOnly = !session || claudeSub || remoteSub || !!remote?.revoked || session.writer === "archived" || session.writer === "terminal-handoff";
  // An archived session has no composer (stage 14): the task page's banner says so and restores it.
  const archived = !!session && (session.writer === "archived" || !!session.archivedAt);
  const generating = !!session && (session.status === "running" || session.status === "awaiting-approval" || session.status === "awaiting-answer");
  // Opened to deal with it (2026-10-21): it waited for the person or had ended unseen, judged as it opens, before
  // opening it counts as seeing it; or Focus just sent the person here for it. Not when it opens at a place of its own
  // (后退, a bookmarked passage).
  const seenData = useSessionSeen();
  // The ▸ rows' subagents, by session id (their status shows on the row).
  const waitsForSubagents = session?.runtime === "dsh" && sessions.some((s) => s.parentId === session.id && s.kind === "sub" && s.status === "running");
  const subagentStatus = useMemo(() => {
    const byId = new Map(sessions.filter((s) => s.kind === "sub").map((s) => [s.id, s.status]));
    return (id: string) => byId.get(id);
  }, [sessions]);
  const arrival = useRef<{ id: string | null; awaits: boolean }>({ id: null, awaits: false });
  if (session && arrival.current.id !== session.id) arrival.current = { id: session.id, awaits: initialScroll === undefined && !atPassage && (awaitsPerson(session, sessions, seenData) || (cameFromFocus(session.id) && session.status !== "running")) };
  useEffect(() => {
    if (sessionId) forgetFocusJump(sessionId);
  }, [sessionId]);
  const loaded = !!session && items.length > 0 && items[items.length - 1]!.sessionId === session.id;
  const turnStart = useTurnStartHint(scroller, sessionId, generating, arrival.current.id === sessionId && arrival.current.awaits, loaded);
  // Focus lists replies that ended while the person was elsewhere; looking at the session here clears them there.
  useMarkSessionSeen(session);
  // Codex steers the running turn at once; Claude reads it after the next tool call, or as the next turn; DSH only
  // after the turn (stage 17: one prompt at a time).
  const running = runningWords(can.reads);
  const placeholder = remoteSub
    ? "子 agent 不能单独接收消息，请在父会话里继续。"
    : blocked
      ? `${blocked}${readOnly ? "" : "（可以先写好）"}`
      : composerPlaceholder({ readOnly, claudeSub, isRevising, planReview: !!planReview, planWindow: !!openPlan, generating, running: running.placeholder });
  const stats = useMemo(() => sessionStats(items), [items]);
  const sendLabel = generating ? running.send : "发送";
  // 立即发送 (2026-11-02): Claude and Codex (a remote copy's computer says what it can); DSH waits for the turn's end.
  const sendsNow = generating && !readOnly && !planReview && !isRevising;
  // 问题 #16 (2026-11-03): 停止 and 立即发送 ask the model to stop, and it can take a few seconds to (a command or a reply
  // in flight); until the turn ends the composer and the waiting message say so, so it does not read as failed.
  const [haltAsked, setHaltAsked] = useState<{ sessionId: string; kind: "stop" | "now" } | null>(null);
  /** The session a message of the person's has been on its way to for SEND_SLOW_MS (send). */
  const [sending, setSending] = useState<string | null>(null);
  useEffect(() => {
    if (!generating) setHaltAsked(null);
  }, [generating]);
  const halting = generating && haltAsked && haltAsked.sessionId === session?.id ? haltAsked.kind : null;
  const askHalt = (kind: "stop" | "now") => session && setHaltAsked((cur) => (cur?.sessionId === session.id && cur.kind === "stop" ? cur : { sessionId: session.id, kind }));
  // Kept the same between keystrokes, as the Transcript is drawn again only when its props change (2026-10-20).
  const halt = useRef(askHalt);
  halt.current = askHalt;
  const itemsNow = useRef(items);
  itemsNow.current = items;
  const draftTo = useRef(setDraft);
  draftTo.current = setDraft;
  const deliver = useCallback(
    (itemId: string, action: DeliveryAction) => {
      if (action === "now") halt.current("now");
      const done = onDelivery?.(itemId, action);
      if (action !== "withdraw" || !done) return done;
      // 撤回 (R3-5, 2026-12-03, the user: 敲错了能拿回来): the words go back into the composer, ahead of what is there, as 停止's.
      const it = itemsNow.current.find((x) => x.id === itemId);
      const back = it?.type === "user" ? typedText(it.text) : "";
      return done.then((ok) => {
        if (ok && back) draftTo.current((d) => (d.trim() ? `${back}

${d}` : back));
        return ok;
      });
    },
    [onDelivery],
  );
  // Images must finish uploading (or be removed when they failed) before the message can go.
  const attachHold = attach.uploading ? "图片上传中…" : attach.failed ? "有图片上传失败，移除后再发送" : "";
  const referring = !isRevising && (annotationRefs?.list.length ?? 0) > 0;
  const canSend = !readOnly && !blocked && !attachHold && (!!draft.trim() || (!attach.empty && !isRevising) || referring);

  /** "要修改": text already typed goes at once; otherwise the composer collects it. */
  async function revise(feedback: string): Promise<boolean> {
    if (!session || !planReview) return false;
    const failed = await sendRevision(link, session.id, planReview.id, feedback);
    if (failed) return false;
    setRevising(null);
    return true;
  }

  /** Runs a `/` command: Studio's own here (open the Review window), the rest through the Host. */
  async function runCommand(command: SlashCommand, args: string, asking?: () => void): Promise<boolean> {
    if (!session) return false;
    if (command.local === "open-review") {
      openReview({ workspaceId: session.workspaceId, sessionId: session.id });
      return true;
    }
    jumpToEnd();
    try {
      return !!(await orStartOver((over) => call(link, "POST /api/sessions/:id/commands", { id: session.id }, { name: command.name, ...(args ? { args } : {}), ...over }), asking));
    } catch (err) {
      onError?.(err instanceof HostApiError ? err.message : String(err));
      return false;
    }
  }

  async function send(now = false) {
    const text = draft.trim();
    if (!canSend) return;
    // While the person is asked, their words are back in the composer; sent after all, they leave it.
    let asked = false;
    const asking = () => {
      asked = true;
      setDraft((d) => (d.trim() ? d : text));
    };
    const sentAfterAll = () => asked && setDraft((d) => (d === text ? "" : d));
    if (isRevising) {
      setDraft("");
      if (!(await revise(text))) setDraft((d) => (d.trim() ? d : text));
      return;
    }
    // A message that starts with a known command runs it; any other text (an unknown /name, a path) is a message.
    const command = text.startsWith("/") ? await slash.match(text) : null;
    if (command) {
      if (!attach.empty) {
        onError?.("命令不能带图片或文件，先移除它们再运行。");
        return;
      }
      setDraft("");
      if (await runCommand(command.command, command.args, asking)) sentAfterAll();
      else setDraft((d) => (d.trim() ? d : text));
      return;
    }
    // Clear at once so the next message can be typed while this one is on its way; put it back if sending failed
    // (and nothing new was typed meanwhile). Clearing after the request would wipe what was typed in between.
    setDraft("");
    const sent = attach.take();
    jumpToEnd();
    const setups = text ? mentions.setups(text) : [];
    const message = withFileRefs(text ? mentions.expand(text) : "", sent.refs);
    const ids = sent.images.flatMap((i) => (i.id ? [i.id] : []));
    const givesWay = now && sendsNow;
    if (givesWay) askHalt("now");
    // 2026-11-05: a message sent right after 停止 never came back — no row, no error, the composer already empty. Slow:
    // the hint says it is on its way; given up on: its text comes back into the composer, saying why.
    const sid = session?.id ?? "";
    let settled = false;
    let gaveUp = false;
    const slow = setTimeout(() => !settled && setSending(sid), SEND_SLOW_MS);
    const giveUp = setTimeout(() => {
      if (settled) return;
      gaveUp = true;
      setSending((cur) => (cur === sid ? null : cur));
      setDraft((d) => (d.trim() ? d : text));
      onError?.(`发出去 ${SEND_GIVE_UP_MS / 1000} 秒了，Host 还没回应：文字放回了输入框。先看一眼对话里有没有这条，没有再发。`);
    }, SEND_GIVE_UP_MS);
    const ok = await onSend(message, ids, givesWay, setups, () => {
      clearTimeout(slow);
      clearTimeout(giveUp);
      setSending((cur) => (cur === sid ? null : cur));
      asking();
    });
    settled = true;
    clearTimeout(slow);
    clearTimeout(giveUp);
    setSending((cur) => (cur === sid ? null : cur));
    if (ok) {
      attach.release(sent);
      sentAfterAll();
    } else {
      if (givesWay) setHaltAsked((cur) => (cur?.kind === "now" ? null : cur));
      if (!gaveUp) setDraft((d) => (d.trim() ? d : text));
      attach.restore(sent);
    }
  }

  /** 停止 before anything came back for the message (2026-10-28): it goes back into the composer, ahead of what is there. */
  function stop() {
    const back = unansweredPrompt(items);
    askHalt("stop");
    onInterrupt();
    if (back) setDraft((d) => (d.trim() ? `${back}

${d}` : back));
  }

  // Ctrl+P anywhere on the session's page opens the file selector, Ctrl+Shift+P 快速提交 (10-26) — not while another
  // dialog holds the keys.
  const askCommit = mentions.askCommit;
  useEffect(() => {
    // A remote session's files are on its own computer (step 3).
    if (readOnly || isRemote) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "p") return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      if (!e.shiftKey) return setFinding({ query: "" });
      const el = document.querySelector<HTMLTextAreaElement>(".chat-input textarea");
      askCommit(el && document.activeElement === el ? el.selectionStart : (el?.value.length ?? 0));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [readOnly, askCommit, isRemote]);

  // Files dragged in from Explorer (or anywhere) over the conversation or the composer. Into a remote session too since
  // 2026-10-29 evening: this computer's Host sends them to the computer it runs on before the message.
  const dropTarget = readOnly
    ? {}
    : {
        onDragOver: (e: DragEvent) => {
          if (attach.onDragOver(e)) setDragging(true);
        },
        onDragLeave: (e: DragEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        },
        onDrop: (e: DragEvent) => {
          setDragging(false);
          attach.onDrop(e);
        },
      };

  // 脉络的楼 (2026-11-16): the stage is `display: contents` without a cover, so the page lays out as it always did; with
  // one, it puts the building where the conversation was and the composer under it (the conversation hidden behind).
  // Always there, never added or taken away, so the building does not make the conversation's elements anew.
  const towerMode = cover ? "under" : undefined;

  // 审阅进度 (plans/review-progress.md, 测试功能; 第二版 2026-11-16): the Host's record of how far this session's replies
  // were read; each reply's line at its right is the Transcript's (ReadMarks). 复盘 was taken out on 2026-11-16 (the user: 现在的复盘我
  // 觉得可以删掉，因为本体已经有右侧的看到哪的线了). Nothing is
  // recorded by itself (the user: 也不要做自动标记完成).
  const progress = useReviewProgress(link, reviewProgress ? sessionId : null, reviewProgress, onError);
  const review = useMemo<ReviewView | undefined>(() => (reviewProgress && progress.loaded ? { replies: progress.replies, change: progress.change } : undefined), [reviewProgress, progress.loaded, progress.replies, progress.change]);
  return (
    <>
      <div className="thread-stage" data-tower={towerMode}>
      {cover && (
        <div className="thread-cover" data-testid="thread-cover">
          {cover}
        </div>
      )}
      <div className="thread-wrap" data-dragging={dragging || undefined} {...dropTarget}>
        <SessionDecisions decisions={decisions} openId={!readOnly && !nativeQuestionOpen ? decision?.id ?? null : null} onOpen={readOnly ? undefined : openDecision} />
        {leadView && <LeadFeed key={leadView.squad.lead.sessionId} link={link} view={leadView} sessions={sessions} onJump={onSquadJump ?? onJump} />}
        <ReplyNav scroller={scroller} itemCount={items.length} />
        {/* Ctrl+F finds in the conversation on the page (folded steps are not searched); not while the building covers it. */}
        <FindBar active={!!session && !cover} container={scroller} within=".thread-inner" />
        <div
          className="thread"
          data-testid="thread"
          data-view={view}
          data-reading={review ? "" : undefined}
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            stick.current = bottom;
            setAtBottom(bottom);
            if (session && !noting.current) {
              const id = session.id;
              noting.current = requestAnimationFrame(() => {
                noting.current = 0;
                navHistory.noteScroll(id, readPlaceOf(el));
              });
            }
          }}
          onMouseDown={(e) => {
            if (!inBubble(e.target)) setBar(null);
          }}
          onMouseUp={(e) => {
            if (inBubble(e.target) || e.button !== 0) return;
            // After the browser has settled the selection.
            requestAnimationFrame(() => {
              const anchor = readSelection(sources);
              const at = anchor && selectionRect();
              setBar(anchor && at && !bubble ? { anchor, at } : null);
            });
          }}
          onContextMenu={(e) => {
            // On the selected text of a reply only; anywhere else (or nothing selected) no menu, as before.
            if (!onBookmark || inBubble(e.target) || !onSelection(e.clientX, e.clientY)) return;
            const anchor = readSelection(sources);
            if (!anchor) return;
            e.preventDefault();
            setBar(null);
            setSelMenu({ x: e.clientX, y: e.clientY, anchor });
          }}
          onMouseMove={(e) => {
            // The highlighted text takes clicks (stage 13: only the quoted text is highlighted, not its block).
            if (!highlightsSupported()) return;
            const over = !inBubble(e.target) && annotationAt(e.clientX, e.clientY) !== null;
            e.currentTarget.style.cursor = over ? "pointer" : "";
          }}
          onClick={(e) => {
            // A highlighted passage opens its note (when nothing is being selected).
            if (inBubble(e.target) || !window.getSelection()?.isCollapsed) return;
            if (highlightsSupported()) {
              const id = annotationAt(e.clientX, e.clientY);
              const annotation = id ? annotations.find((a) => a.id === id && !a.sentAt) : undefined;
              const rect = id ? annotationRect(id) : null;
              if (annotation && rect && scroller.current) setBubble({ kind: "edit", annotation, at: contentRect(scroller.current, rect) });
              return;
            }
            const block = (e.target as Element).closest<HTMLElement>("[data-annotated]");
            const itemId = block?.closest<HTMLElement>("[data-item-id]")?.dataset.itemId;
            if (!block || !itemId || !scroller.current) return;
            const from = Number(block.dataset.srcStart);
            const to = Number(block.dataset.srcEnd);
            const annotation = annotations.find((a) => a.itemId === itemId && !a.sentAt && a.start < to && a.end > from);
            if (annotation) setBubble({ kind: "edit", annotation, at: contentRect(scroller.current, block.getBoundingClientRect()) });
          }}
        >
          {marks.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`anno-mark${annotationRefs?.has(m.id) ? " referred" : ""}`}
              style={{ top: m.top, left: m.left }}
              title={m.title}
              onClick={() => flashAnnotation(m.id)}
              data-testid="annotation-mark"
            >
              批注{m.n}
            </button>
          ))}
          <div className="thread-inner">
            {!session &&
              (firstMessage ? (
                <div className="thread-empty thread-first" data-testid="task-first-message">
                  <div>这个任务还没有会话。放进待办时写的第一句话在这里，在左侧新建一个会话，它会放进输入框，看过再发：</div>
                  <blockquote className="thread-first-text">{firstMessage}</blockquote>
                </div>
              ) : (
                <div className="thread-empty">这个任务还没有会话。在左侧新建一个会话即可开始。</div>
              ))}
            <AttachLink.Provider value={link}>
              <QuestionSeatContext.Provider value={seat}>
                {/* A remote session's approvals grey while its computer is away (or the grant is gone): they are checked again there. */}
                <ApprovalRulesContext.Provider value={approvalRules}>
                <SubagentStatusContext.Provider value={subagentStatus}>
                  <AlsoReadContext.Provider value={split?.also ?? null}>
                  <DrawnAsContext.Provider value={toldCards}>
                  <Transcript session={session} items={leadTalk?.shown ?? items} {...(split ? { elsewhere: "领队正在处理队员的消息，在上面的「小队动态」里" } : {})} annotations={annotations} model={model} busy={busy || !!blocked} view={view} onApprove={onApprove} onJump={onJump} keepTurn={switching.current?.at?.key ?? initialScroll?.key} {...(onDelivery && !readOnly && !blocked ? { onDelivery: deliver, canWithdraw, ...(sendNowOff ? { sendNowOff } : {}), ...(withdrawOff ? { withdrawOff } : {}) } : {})} givingWay={halting === "now"} waitsForSubagents={waitsForSubagents} {...(onFork && !readOnly && !blocked ? { onFork, ...(forkRuntime ? { forkRuntime } : {}), ...(forkOff ? { forkOff } : {}) } : {})} {...(review ? { review } : {})} />
                  </DrawnAsContext.Provider>
                  </AlsoReadContext.Provider>
                  {afterChat}
                </SubagentStatusContext.Provider>
                </ApprovalRulesContext.Provider>
              </QuestionSeatContext.Provider>
            </AttachLink.Provider>
          </div>
          {bar && !bubble && (
            <SelectionBar
              scroller={scroller}
              at={bar.at}
              onAnnotate={() => {
                setBubble({ kind: "new", anchor: bar.anchor, at: bar.at });
                setBar(null);
              }}
              onCopy={() => void copyText(bar.anchor.quote)}
            />
          )}
          {bubble && (
            <AnnotationBubble
              key={bubble.kind === "edit" ? bubble.annotation.id : `${bubble.anchor.itemId}:${bubble.anchor.start}`}
              scroller={scroller}
              target={bubble}
              keepInView={shortView}
              onSave={(note) => (bubble.kind === "edit" ? onEditAnnotation(bubble.annotation.id, note) : onSaveAnnotation(bubble.anchor, note))}
              {...(bubble.kind === "edit"
                ? {
                    onDelete: () => {
                      onDeleteAnnotation(bubble.annotation.id);
                      setBubble(null);
                    },
                  }
                : {})}
              onClose={() => {
                setBubble(null);
                window.getSelection()?.removeAllRanges();
              }}
            />
          )}
        </div>
        {selMenu && onBookmark && (
          <ActionMenu
            label="选中文字"
            at={selMenu}
            testId="selection-menu"
            onClose={() => setSelMenu(null)}
            groups={[
              [
                {
                  label: "加书签",
                  key: "B",
                  title: "把选中的这段加到这个专题的书签",
                  run: () => {
                    onBookmark(selMenu.anchor);
                    window.getSelection()?.removeAllRanges();
                  },
                },
              ],
            ]}
          />
        )}
        {turnStart.shown && <TurnStartHint raised={!atBottom} onJump={turnStart.jump} />}
        {!atBottom && (
          <button
            type="button"
            className="to-bottom"
            aria-label="回到底部"
            title="回到底部"
            onClick={() => {
              const el = scroller.current;
              if (!el) return;
              stick.current = true;
              setAtBottom(true);
              el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
            }}
          >
            <IconArrowDown />
          </button>
        )}
        {session && !readOnly && !blocked && (nativeQuestionOpen || decision) && (
          <div className="q-popup" data-testid="question-popup">
            {nativeQuestionOpen && asked ? <QuestionCard link={link} sessionId={session.id} item={asked} onClose={() => hideCard(asked.id)} /> : decision && <DecisionPrompt link={link} decision={decision} onClose={() => hideCard(decision.id)} />}
          </div>
        )}
      </div>
      {session && composerAway && (
        <div className="composer-dock composer-away" data-testid="composer-away">
          <span>输入栏在会话弹窗里</span>
          <button type="button" className="link-btn" onClick={composerAway.onShow} title="把开着这个会话的弹窗带到前面" data-testid="composer-away-show">
            切到弹窗
          </button>
        </div>
      )}
      {session && !composerAway && (
        <div className="composer-dock" {...dropTarget}>
          {planReview && !readOnly && (
            <PlanReviewBar
              link={link}
              sessionId={session.id}
              item={planReview}
              revising={isRevising}
              {...(openPlan ? { onOpen: () => openPlan(planReview.id) } : {})}
              onRevise={() => {
                const text = draft.trim();
                if (text) {
                  setDraft("");
                  void revise(text).then((ok) => !ok && setDraft((d) => (d.trim() ? d : text)));
                  return;
                }
                setRevising(planReview.id);
                requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".chat-input textarea")?.focus());
              }}
              onCancelRevise={() => setRevising(null)}
            />
          )}
          {!readOnly && askDock}
          {!readOnly && notices}
          <BackgroundTasks link={link} sessionId={session.id} items={items} readOnly={readOnly || isRemote} onError={(text) => onError?.(text)} />
          {!readOnly && !isRemote && <WakeBar link={link} session={session} />}
          {!readOnly && !isRemote && <ContextHint link={link} session={session} context={stats.context} items={items} busy={generating || compacting} onCompact={() => void runCommand(COMPACT, "")} />}
          {suggestion && chat.settings.promptSuggestions && !generating && !readOnly && !planReview && !draft.trim() && (
            <SuggestionChips
              text={suggestion}
              onPick={(text) => {
                setDraft(text);
                requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".chat-input textarea")?.focus());
              }}
            />
          )}
          {!archived && (
          <div className={`composer-card${readOnly ? " disabled" : ""}${dragging ? " dropping" : ""}`}>
            <AttachTray attach={attach} disabled={readOnly} />
            {annotationRefs && annotationRefs.list.length > 0 && !isRevising && <AnnotationRefChips refs={annotationRefs} annotations={annotations} />}
            <label className={mentions.names.length ? "chat-input marked" : "chat-input"}>
              <span className="sr-only">输入消息</span>
              <MentionBackdrop text={draft} names={mentions.names} scrollTop={inputScroll} />
              <textarea
                value={draft}
                onScroll={(e) => setInputScroll(e.currentTarget.scrollTop)}
                onChange={(e) => {
                  setDraft(e.target.value);
                  sayTyping(e.target.value);
                  mentions.track(e.target);
                  slash.track(e.target);
                }}
                onSelect={(e) => {
                  mentions.track(e.currentTarget);
                  slash.track(e.currentTarget);
                }}
                onPaste={readOnly ? undefined : attach.onPaste}
                disabled={readOnly}
                rows={2}
                placeholder={placeholder}
                onKeyDown={(e) => {
                  if (slash.onKeyDown(e)) return;
                  if (mentions.onKeyDown(e)) return;
                  if (isRevising && e.key === "Escape") {
                    e.preventDefault();
                    setRevising(null);
                    return;
                  }
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    // Ctrl+Enter while it works: 立即发送, as Claude Code's Send now (otherwise the same as Enter).
                    void send(e.ctrlKey || e.metaKey);
                  }
                }}
              />
            </label>
            <MentionList mentions={mentions} />
            <SlashMenu slash={slash} />
            <div className="chat-bar">
              <button
                type="button"
                className="round-btn attach"
                aria-label="添加图片或文件"
                title={isRemote ? "添加图片或文件（也可以粘贴截图或拖进来）：发送时一起传到那台电脑，每个最多 20 MB" : "添加图片或文件（也可以粘贴或拖进来）"}
                disabled={readOnly}
                onClick={() => picker.current?.click()}
              >
                <IconPaperclip />
              </button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                data-testid="attach-input"
                onChange={(e) => {
                  attach.addDropped([...(e.currentTarget.files ?? [])]);
                  e.currentTarget.value = "";
                }}
              />
              <SessionOptionsBar link={link} session={session} profile={profile} presets={presets} disabled={readOnly || isRemote} {...(isRemote && copyRemote ? { remote: { name: copyRemote.name, mcp: !!copyRemote.mcp, writable: !readOnly && !blocked && copyRemote.state === "active" } } : {})} />
              <span
                className="composer-hint"
                {...(blocked ? { "data-testid": "remote-blocked" } : {})}
                {...(sending && sending === session?.id && !blocked && !attachHold ? { title: `Host 还没回应这条消息；${SEND_GIVE_UP_MS / 1000} 秒内还没有，文字会放回输入框` } : halting && !blocked && !attachHold ? { title: "模型手上的命令或回复收住可能要几秒，这一轮结束前会一直显示" } : {})}
              >{blocked || attachHold || (sending && sending === session?.id ? "正在发送…" : "") || (halting === "stop" ? "正在停止…" : halting === "now" ? "正在打断，停下后马上发出…" : "") || (generating && !readOnly && !planReview ? `${sendsNow ? "" : "生成中："}${running.hint}${sendsNow ? " · Ctrl+Enter 立即发送" : ""}` : "")}</span>
              <span className="spacer" />
              {generating && !readOnly && !blocked && (
                <button
                  type="button"
                  className={`round-btn stop${halting === "stop" ? " stopping" : ""}`}
                  onClick={stop}
                  disabled={halting === "stop"}
                  aria-label={halting === "stop" ? "正在停止" : "打断"}
                  title={halting === "stop" ? "正在停止：等模型收住手上的这一步" : unansweredPrompt(items) ? "停止生成：还没有回复，刚发的消息放回输入框" : "停止生成"}
                >
                  <IconStop />
                </button>
              )}
              <button
                type="button"
                className="round-btn send"
                onClick={() => void send()}
                disabled={!canSend}
                aria-label={isRevising ? "发送修改意见" : sendLabel}
                title={isRevising ? "把修改意见发给 Claude" : generating ? `${running.send === "发送" ? "发送" : `${running.send}发送`}${sendsNow ? "（Ctrl+Enter 立即发送：打断当前这一步）" : ""}` : "发送消息"}
              >
                <IconArrowUp />
              </button>
            </div>
          </div>
          )}
          <ComposerStats stats={stats} canCompact={!readOnly && can.compact} busy={generating || compacting} compacting={compacting} onCompact={() => void runCommand(COMPACT, "")} />
        </div>
      )}
      </div>
      {finding && session && (
        <FileSelector
          link={link}
          workspaceId={session.workspaceId}
          initialQuery={finding.query}
          onPick={(path) => attach.addFiles([path])}
          onMark={(path) => markFileMessage(link, path, session?.id)}
          onClose={() => {
            setFinding(null);
            requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".chat-input textarea")?.focus());
          }}
        />
      )}
      {mentions.askingTemplate && (
        <PromptTemplateDialog
          link={link}
          workspaceId={session?.workspaceId ?? null}
          projects={projects ?? []}
          {...(isRemote && session.taskId ? { remote: remoteTaskTemplates(link, session.taskId, tasks.find((t) => t.id === session.taskId)?.remote?.name ?? "那台电脑") } : {})}
          onDone={(body) => {
            const caret = mentions.finishTemplate(body);
            requestAnimationFrame(() => {
              const el = document.querySelector<HTMLTextAreaElement>(".chat-input textarea");
              el?.focus();
              if (el && caret !== null) el.setSelectionRange(caret, caret);
            });
          }}
        />
      )}
      {mentions.askingCommit && (
        <QuickCommitDialog
          onDone={(push) => {
            const caret = mentions.finishCommit(push);
            requestAnimationFrame(() => {
              const el = document.querySelector<HTMLTextAreaElement>(".chat-input textarea");
              el?.focus();
              if (el && caret !== null) el.setSelectionRange(caret, caret);
            });
          }}
        />
      )}
      {mentions.askingSubsession && session && (
        <SubSessionDialog
          link={link}
          profiles={profiles}
          defaultPick={{ profileId: session.profileId, model: session.options.model ?? null }}
          notes={subsessionNotes}
          onDone={(spec) => {
            const caret = mentions.finishSubsession(spec);
            requestAnimationFrame(() => {
              const el = document.querySelector<HTMLTextAreaElement>(".chat-input textarea");
              el?.focus();
              if (el && caret !== null) el.setSelectionRange(caret, caret);
            });
          }}
        />
      )}
    </>
  );
}
