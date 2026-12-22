import { useCallback, useMemo, useRef, type ReactNode } from "react";
import { capabilitiesOf, projectWorkspaces, REMOTE_FORK_SINCE, REMOTE_KINDS, REMOTE_SEND_NOW_SINCE, REMOTE_WITHDRAW_SINCE, type ApprovalDecision, type DecisionRequest, type ModelProfile, type Session, type SquadView, type StudioSettings, type SubsessionSetup, type Task, type Topic, type Workspace } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { useSessionItems } from "../host/useSessionItems.js";
import { useAnnotations } from "../review/useAnnotations.js";
import { useAnnotationRefs } from "../review/annotationRefs.js";
import { shortModel } from "../lib/profiles.js";
import { sessionModelName, useProfileChoices } from "../lib/choices.js";
import { experimentalOn } from "../lib/features.js";
import { showToast } from "../lib/toast.js";
import { bookmarkPassage } from "../marks/open.js";
import { BookmarkCancelled } from "../marks/NotePrompt.js";
import { FileLinks, type PreviewTarget } from "../files/FileLinks.js";
import type { DeliveryAction } from "../chat/Transcript.js";
import type { CopyStatus } from "../remote/remote.js";
import { mainSessionId } from "../viewer/owner.js";
import { useNotices } from "../collab/DecisionPanel.js";
import { Notices } from "../collab/Notices.js";
import { LeadDock } from "../squads/LeadDock.js";
import { noticeAbout, noticesFor, squadOfSession } from "../squads/model.js";
import { originWho, OriginWhoContext } from "../chat/originWho.js";
import { useLeadTalk } from "../squads/LeadFeed.js";
import { readRecap, useBeingThere, useRecaps } from "../squads/leadHere.js";
import { RecapCard } from "../squads/LeadWords.js";
import { Thread } from "./Thread.js";
import { useStartOver } from "./useStartOver.js";
import type { ReadPlace } from "./readPlace.js";

// One session's conversation and composer with everything they do wired (2026-11-16, split out of TaskPage.tsx): the
// task page's conversation, and the one in a window of its own (PopThread.tsx), are the same thing — sending,
// approving, 立即发送, 分支, annotating, bookmarking, a remote task's copy — so they share this, not a copy of it.

/** The session's rows, its annotations (a plan's left out: they go with the plan window's 要修改) and which the next message refers to. */
export function useSessionData(link: HostLink, sessionId: string | null) {
  const { items } = useSessionItems(link, sessionId);
  const allAnnotations = useAnnotations(link, sessionId);
  // A plan's annotations are the plan window's: they go with its 要修改, not from here (2026-11-09).
  // By the plans' ids, not the rows: the same list while a reply streams (R4-5: a new one draws every turn again).
  const planIds = useMemo(() => items.flatMap((i) => (i.type === "question" && i.source === "plan-review" ? [i.id] : [])).join("|"), [items]);
  const annotations = useMemo(() => {
    const plans = new Set(planIds ? planIds.split("|") : []);
    return plans.size ? allAnnotations.filter((a) => !plans.has(a.itemId)) : allAnnotations;
  }, [allAnnotations, planIds]);
  const annotationRefs = useAnnotationRefs(sessionId, annotations);
  return { items, annotations, annotationRefs };
}

export type SessionData = ReturnType<typeof useSessionData>;

/** The runtime a session really runs on: a copy's, as the computer it runs on says (远程分支, 2026-11-12). */
export function sessionRuntime(task: Task | null, s: Session | null): Session["runtime"] | undefined {
  return s?.runtime === "remote" ? task?.remote?.profiles.find((p) => p.id === s.profileId)?.runtime : s?.runtime;
}

/** Why 分支 is greyed on a copy whose computer runs an older Studio (it does not fork from here). */
export function forkOffOf(task: Task | null, copy: CopyStatus | null): string | undefined {
  return copy && !task?.remote?.fork ? `${copy.name} 上的 Studio 要更新到 ${REMOTE_FORK_SINCE} 或更新的版本，才能从这台电脑开分支` : undefined;
}

/** Whether the session can be branched from here (远程分支 2026-11-12: a copy's on the computer it runs on, as its runtime there allows). */
export function canFork(task: Task | null, copy: CopyStatus | null, session: Session | null): boolean {
  const can = capabilitiesOf(sessionRuntime(task, session));
  return !!session && !session.archivedAt && !can.noFork && !(session.kind === "sub" && !can.subagentsTalk) && !!session.runtimeRef && (copy ? session.kind !== "sub" && copy.state !== "revoked" : session.runtime !== "remote");
}

interface SessionThreadProps {
  link: HostLink;
  /** null: a session without a task (a 小队's, R3-25, plans/squad-view.md). */
  task: Task | null;
  session: Session | null;
  sessions: readonly Session[];
  tasks: readonly Task[];
  workspaces: readonly Workspace[];
  topics: readonly Topic[];
  profiles: readonly ModelProfile[];
  settings: StudioSettings | null | undefined;
  /** 远程: the task is a copy of one another computer granted this one. */
  copy: CopyStatus | null;
  data: SessionData;
  /** Open decisions (all of them; this session's are picked here). */
  decisions: readonly DecisionRequest[];
  /** StateSnapshot.squads: a 领队's conversation has its 小队's questions and 卡住 over the composer (R4-14). */
  squads?: readonly SquadView[] | undefined;
  /** To another session of the 小队, where `onJump` stays within a task. */
  onSquadJump?(squadId: string, sessionId: string): void;
  busy: boolean;
  /** Runs a Host call; its failure is shown (and `busy` is the caller's while it runs). */
  run<T>(fn: () => Promise<T>): Promise<void>;
  onError(text: string): void;
  /** Another session named in the conversation (a sub-session's row, its report). */
  onJump(sessionId: string): void;
  /** 分支 from a turn: the caller asks from which turn and what the new session is (ForkDialog). */
  onForkTurn(sessionId: string, turnId: string): void;
  /** 在侧栏预览 a file named in the conversation. */
  onPreview(target: PreviewTarget): void;
  /** Over the conversation, in its place (the 白板); the composer stays under it. */
  cover?: ReactNode;
  /** The conversation is a small window of its own (the 会话弹窗): the annotation bubble keeps itself in sight. */
  shortView?: boolean;
  initialScroll?: ReadPlace;
  atPassage?: boolean;
}

export function SessionThread({ link, task, session, sessions, tasks, workspaces, topics, profiles, settings, copy, data, decisions, squads, onSquadJump, busy, run, onError, onJump, onForkTurn, onPreview, cover, shortView = false, initialScroll, atPassage = false }: SessionThreadProps) {
  const { items, annotations, annotationRefs } = data;
  const notices = useNotices(link);
  const profile = (id: string) => profiles.find((p) => p.id === id);
  // The model by name ("GPT-6.1 Sol", "Opus 5.5"), also when it is the profile's default.
  const { choices } = useProfileChoices(link, session?.profileId, true);
  const modelText = session ? sessionModelName(choices, session.options) : null;
  const forkRuntime = sessionRuntime(task, session);
  const forkOff = forkOffOf(task, copy);
  // 立即发送 likewise (2026-11-12): before, its command never got through the relay; an older one never heard it.
  const sendNowOff = copy && !task?.remote?.sendNow ? `${copy.name} 上的 Studio 要更新到 ${REMOTE_SEND_NOW_SINCE} 或更新的版本，才能从这台电脑立即发送` : undefined;
  // 撤回 a waiting message (R3-5, 2026-12-03): not Codex — the user 12-03: its message goes to app-server at once
  // (turn/steer) and cannot be recalled, so leave it as it is.
  const canWithdraw = forkRuntime !== undefined && capabilitiesOf(forkRuntime).withdraw;
  const withdrawOff = copy && !task?.remote?.kinds?.includes(REMOTE_KINDS.withdrawWaiting) ? `${copy.name} 上的 Studio 要更新到 ${REMOTE_WITHDRAW_SINCE} 或更新的版本，才能从这台电脑撤回消息` : undefined;
  const forkSessionId = canFork(task, copy, session) ? session!.id : null;
  const forkCall = useRef(onForkTurn);
  forkCall.current = onForkTurn;
  const forkTurn = useCallback((turnId: string) => forkSessionId && forkCall.current(forkSessionId, turnId), [forkSessionId]);

  /** A save from the annotation bubble: true once stored, else the error as a notice (the bubble keeps the draft). */
  async function annotationCall(fn: () => Promise<unknown>): Promise<boolean> {
    try {
      await fn();
      return true;
    } catch (err) {
      onError(err instanceof HostApiError ? err.message : String(err));
      return false;
    }
  }
  const approve = (approvalId: string, decision: ApprovalDecision) => (session ? run(() => call(link, "POST /api/approvals/:approvalId", { approvalId }, { sessionId: session.id, decision })) : Promise.resolve());
  const { orStartOver, dialog: startOverDialog } = useStartOver();
  async function send(text: string, attachments: string[], now = false, subsessions: SubsessionSetup[] = [], asking?: () => void): Promise<boolean> {
    if (!session) return false;
    try {
      const referred = annotationRefs.list.map((a) => a.id);
      const sent = await orStartOver((over) => call(link, "POST /api/sessions/:id/messages", { id: session.id }, { ...over, text, ...(attachments.length ? { attachments } : {}), ...(referred.length ? { annotations: referred } : {}), ...(now ? { now: true } : {}), ...(subsessions.length ? { subsessions } : {}) }), asking);
      if (!sent) return false;
      annotationRefs.sent();
      // Back at work with the 领队: its 小结 is read.
      if (led) readRecap(led.lead.sessionId);
      return true;
    } catch (err) {
      onError(err instanceof HostApiError ? err.message : String(err));
      return false;
    }
  }
  /** 立即发送 a waiting message, 重新发送 one never read (2026-11-02), 撤回 a waiting one (R3-5; true once taken back). */
  const deliver = (itemId: string, action: DeliveryAction): Promise<boolean> | void => {
    if (!session) return;
    const id = session.id;
    if (action === "withdraw")
      return call(link, "POST /api/sessions/:id/items/:itemId/withdraw", { id, itemId }).then(
        () => true,
        (err: unknown) => (onError(err instanceof HostApiError ? err.message : String(err)), false),
      );
    void run(async () => {
      if (action === "now") await orStartOver((over) => call(link, "POST /api/sessions/:id/items/:itemId/send-now", { id, itemId }, over));
      else await orStartOver((over) => call(link, "POST /api/sessions/:id/items/:itemId/resend", { id, itemId }, over));
    });
  };
  const bookmark = (anchor: Parameters<typeof bookmarkPassage>[2]) => {
    if (!session) return;
    bookmarkPassage(link, session.id, anchor)
      .then((r) => {
        const where = topics.find((t) => t.id === r.mark.topicId)?.title ?? "未归专题";
        showToast({ text: r.created ? `书签添加成功：已加到「${where}」` : `这段已经在「${where}」的书签里` });
      })
      .catch((err: unknown) => {
        if (!(err instanceof BookmarkCancelled)) onError(`加书签失败：${err instanceof HostApiError ? err.message : String(err)}`);
      });
  };

  const led = session && !copy ? squads?.find((q) => q.lead.sessionId === session.id) : undefined;
  const leadTalk = useLeadTalk(led, session, sessions, items);
  // R6-8 (the user 12-14): a 领队's @ sets up the model of a 队员; anyone else in a 小队 (its 队员, what they opened) sets up a sub-session.
  const squadRole = led ? "lead" : session && !copy && (session.squadId || squadOfSession(squads, session.id, sessions)) ? "member" : null;
  useBeingThere(led ? led.lead.sessionId : null, led?.lead.told?.map((t) => t.at).join("|") ?? "");
  const recap = useRecaps(link, led ? [led] : []).get(led?.id ?? "");
  const squadJump = (id: string) => (led && onSquadJump ? onSquadJump(led.id, id) : onJump(id));
  // Who a message another session put in is from, and the way to it (R5-8): a 小队's on its page, any other where it lives.
  const who = useMemo(
    () =>
      originWho(sessions, squads, (id) => {
        const squadId = squadOfSession(squads, id);
        if (squadId && onSquadJump) onSquadJump(squadId, id);
        else onJump(id);
      }),
    [sessions, squads, onSquadJump, onJump],
  );
  return (
    <OriginWhoContext.Provider value={who}>
    <FileLinks link={link} workspaceId={session?.workspaceId ?? task?.workspaceId ?? ""} sessionId={session?.id ?? null} windowSession={session ? mainSessionId(sessions, session.id) : null} onPreview={onPreview} onError={onError} {...(copy && task ? { remoteTask: task.id } : {})}>
      <Thread
        link={link}
        {...(copy ? { remote: { blocked: copy.blocked, revoked: copy.state === "revoked" } } : {})}
        presets={settings?.presets ?? []}
        session={session}
        {...(task?.firstMessage ? { firstMessage: task.firstMessage } : {})}
        {...(session && profile(session.profileId) ? { profile: profile(session.profileId)! } : {})}
        profiles={profiles}
        subsessionNotes={settings?.subsessionNotes ?? []}
        tasks={tasks}
        sessions={sessions}
        // A remote task runs on the other computer: this one's projects mean nothing there.
        {...(copy ? {} : { projects: projectWorkspaces(workspaces) })}
        items={items}
        model={modelText ?? shortModel(session ? profile(session.profileId) : undefined)}
        busy={busy}
        onApprove={(item, decision) => void approve(item.approvalId, decision)}
        onJump={onJump}
        onSend={send}
        orStartOver={orStartOver}
        onInterrupt={() => session && void run(() => call(link, "POST /api/sessions/:id/interrupt", { id: session.id }))}
        onDelivery={deliver}
        canWithdraw={canWithdraw}
        {...(sendNowOff ? { sendNowOff } : {})}
        {...(withdrawOff ? { withdrawOff } : {})}
        typingHold={experimentalOn(settings?.experimentalFeatures, "typing-hold")}
        reviewProgress={experimentalOn(settings?.experimentalFeatures, "review-progress")}
        {...(cover ? { cover } : {})}
        shortView={shortView}
        {...(forkRuntime ? { forkRuntime } : {})}
        {...(forkSessionId ? { onFork: forkTurn, ...(forkOff ? { forkOff } : {}) } : {})}
        onSaveAnnotation={(anchor, note) => annotationCall(() => call(link, "POST /api/sessions/:id/annotations", { id: session!.id }, { ...anchor, note }))}
        onEditAnnotation={(id, note) => annotationCall(() => call(link, "PATCH /api/annotations/:id", { id }, { note }))}
        onDeleteAnnotation={(id) => void run(() => call(link, "DELETE /api/annotations/:id", { id }))}
        onBookmark={bookmark}
        {...(initialScroll !== undefined ? { initialScroll } : {})}
        atPassage={atPassage}
        onError={onError}
        annotations={annotations}
        annotationRefs={annotationRefs}
        decisions={session ? decisions.filter((d) => d.sessionId === session.id) : []}
        notices={session && <Notices key={session.id} link={link} notices={noticesFor(session.id, led, sessions, notices)} {...(led ? { about: (d) => noticeAbout(d, led) } : {})} />}
        squadRole={squadRole}
        {...(led ? { askDock: <LeadDock key={led.id} link={link} squad={led} sessions={sessions} decisions={decisions} onJump={squadJump} />, leadTalk, onSquadJump: squadJump, afterChat: recap && <RecapCard got={recap} squad={led} sessions={sessions} decisions={decisions} /> } : {})}
      />
      {startOverDialog}
    </FileLinks>
    </OriginWhoContext.Provider>
  );
}
