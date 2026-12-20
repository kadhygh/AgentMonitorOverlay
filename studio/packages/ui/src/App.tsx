import { useEffect, useLayoutEffect, useState, useRef } from "react";
import { OPEN_SETTINGS_EVENT } from "./mcp/shared.js";
import { attentionKey, attentionView, remoteHeldTasks, type AttentionMap, type Session } from "@amo-studio/protocol";
import type { Scope } from "./board/Board.js";
import { ScopeNav } from "./board/ScopeNav.js";
import { useHostState } from "./host/useHostState.js";
import type { Passage } from "./host/client.js";
import { QuickStart } from "./newtask/QuickStart.js";
import { CoworkHandoffs } from "./teamrelay/Cowork.js";
import { CoworkStarts } from "./teamrelay/CoworkStart.js";
import { needsPerson, taskSessions, taskStatus } from "./lib/status.js";
import { useUnreadMail } from "./collab/useInbox.js";
import { useOpenDecisions } from "./collab/DecisionPanel.js";
import { liveDecisions } from "./lib/decisions.js";
import { onGoSession } from "./lib/goSession.js";
import { useChecklist } from "./collab/ChecklistPanel.js";
import { usePendingProposals } from "./planning/ProposalsPanel.js";
import { useTodos } from "./planning/TodoTab.js";
import { SettingsDialog, type SettingsPage } from "./settings/SettingsDialog.js";
import { useSettings } from "./settings/useSettings.js";
import { DevUiBar } from "./settings/DevUi.js";
import { setQuickModels } from "./lib/recents.js";
import { TopBar, useFocusToggle, ViewBar } from "./shell/TopBar.js";
import { HOME, withOrigin, type View, type ViewContext, type ViewDef } from "./shell/views.js";
import { setListFilter, useListFilter } from "./board/listPrefs.js";
import { useDraftReport } from "./shell/draftReport.js";
import { scopeOfChips } from "./shell/filter.js";
import { readPlace, savePlace } from "./shell/lastPlace.js";
import { SearchBox } from "./shell/SearchBox.js";
import type { SearchHit } from "./shell/search.js";
import { VIEWS } from "./features.js";
import { experimentalOn, featureOn, FeaturesProvider } from "./lib/features.js";
import { openMarks, useMarksShortcut } from "./marks/open.js";
import { navHistory, useNavHistory } from "./shell/navHistory.js";
import type { MarksTarget } from "./marks/logic.js";
import { openReview } from "./gitreview/open.js";
import { openViewer } from "./viewer/open.js";
import { mainSessionId } from "./viewer/owner.js";
import { remoteProjectPath } from "./remote/reviewer.js";
import { useAttention } from "./lib/attention.js";
import { onHostEvent } from "./host/events.js";
import { setDutyOpener, useDuty, useDutyWatch } from "./duty/duty.js";
import { DutyDialog } from "./duty/DutyDialog.js";
import { HostErrorToast, PaneBoundary } from "./lib/ErrorBoundary.js";
import { useMascotIcon } from "./focus/mascot.js";
import { useSessionSeen, withGrants } from "./lib/sessionSeen.js";
import { remoteButton, useRemote } from "./remote/remote.js";
import { useDesk } from "./desk/useDesk.js";
import { useDeskLead } from "./desk/LeadPop.js";
import { openSessionWindow, withoutTaskWaiting } from "./desk/windows/openSession.js";
import { useStuckAcks } from "./squads/ack.js";
import { isStuck, squadOfSession, squadsNow } from "./squads/model.js";
import { NavSquads } from "./squads/NavSquads.js";
import { renameSquad } from "./squads/parts.js";
import { useDeskWindows } from "./desk/windows/useDeskWindows.js";
import { useNavCollapsed } from "./sidebar/navFold.js";
import type { FindHit } from "./sidebar/model.js";
import { RemoteDialog } from "./remote/RemoteDialog.js";

// The shell: the Host connection, the scope and the view in front, the top bar and the left column. Pages come from
// the features (features.ts); the data several of them share is loaded here once.

/** Placeholder until the Host is connected (hooks run before the early return). */
const NO_LINK = { url: "", token: "" };

export function App() {
  const host = useHostState();
  // Where the workbench was left, again after a restart or reload (2026-10-15; shell/lastPlace).
  const [scope, setScope] = useState<Scope>(() => readPlace().scope);
  const [view, setShownView] = useState<View>(() => readPlace().view);
  useEffect(() => savePlace(view, scope), [view, scope]);
  // 后退 / 前进 (2026-10-19): every place shown is a step, except the one a step back or forward just restored.
  // Noted as it is drawn, not after: an Alt+← in between went back from the place before, so two steps (R4-10, 2026-12-08).
  const restoring = useRef(false);
  useLayoutEffect(() => {
    if (restoring.current) {
      restoring.current = false;
      return;
    }
    navHistory.visit({ view, scope });
  }, [view, scope]);
  const nav = useNavHistory();
  const go = (dir: -1 | 1) => {
    const tasks = host.kind === "ready" ? host.state.tasks : [];
    const place = navHistory.step(dir, (p) => p.view.kind !== "task" || tasks.some((t) => t.id === (p.view as { taskId: string }).taskId));
    if (!place) return;
    restoring.current = true;
    setScope(place.scope);
    // A task page opens again (nav), on that session, read to where it was.
    setShownView(place.view.kind === "task" ? { ...place.view, nav: Date.now(), ...(place.scroll !== undefined ? { scroll: place.scroll } : {}) } : place.view.kind === "squad" && place.scroll !== undefined ? { kind: "squad", squadId: place.view.squadId, ...(place.view.sessionId ? { sessionId: place.view.sessionId } : {}), scroll: place.scroll } : { ...place.view });
  };
  const goRef = useRef(go);
  goRef.current = go;
  // Alt+← / Alt+→, and the mouse's back and forward buttons, as in VS Code and a browser.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      e.preventDefault();
      goRef.current(e.key === "ArrowLeft" ? -1 : 1);
    };
    const onMouse = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      goRef.current(e.button === 3 ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouse);
    };
  }, []);
  // Pages that stay once opened (ViewDef.keep: 工作台, R3-21 A), by kind.
  const opened = useRef(new Set<View["kind"]>());
  // A task or new-task page remembers where it was opened from (stage 14), whoever opens it: its "←" goes back there.
  const setView = (next: View) => setShownView((current) => withOrigin(next, current));
  // 任务列表 (2026-12-01): the left column lights the project or topic the list's filter is down to (a single chip);
  // a click there sets the filter to that chip (onScope below). Not on the first render: the place left comes back as it was.
  const listFilter = useListFilter();
  // The home page last used (list or board): the left column and a page that is gone go back there.
  const lastHome = useRef<"list" | "board">(view.kind === "board" || ("back" in view && view.back?.kind === "board") ? "board" : "list");
  if (view.kind === "list" || view.kind === "board") lastHome.current = view.kind;
  const filterSeen = useRef(false);
  useEffect(() => {
    if (!filterSeen.current) {
      filterSeen.current = true;
      return;
    }
    const next = scopeOfChips(listFilter.chips, listFilter.text);
    setScope((cur) => (cur.kind === next.kind && (cur.kind === "all" || (next.kind !== "all" && cur.id === next.id)) ? cur : next));
  }, [listFilter]);
  const focus = useFocusToggle();
  // R6-32: while the left column is open its 快速找 is the search (Ctrl K); folded, the title bar's is back.
  const [navCollapsed] = useNavCollapsed();
  const stuckAcks = useStuckAcks();
  const unreadMail = useUnreadMail(host.kind === "ready" ? host.link : NO_LINK);
  const openDecisions = useOpenDecisions(host.kind === "ready" ? host.link : NO_LINK);
  const checklist = useChecklist(host.kind === "ready" ? host.link : NO_LINK);
  const proposals = usePendingProposals(host.kind === "ready" ? host.link : NO_LINK);
  const { todos } = useTodos(host.kind === "ready" ? host.link : NO_LINK);
  const settings = useSettings(host.kind === "ready" ? host.link : NO_LINK);
  // 工作台 (测试功能, 2026-12-02): the 主控弹窗 and its 「主控」 button, on every page once there is a 主控 (desk/LeadPop.tsx).
  const deskInfo = useDesk(host.kind === "ready" ? host.link : NO_LINK, host.kind === "ready" && experimentalOn(settings?.experimentalFeatures, "desk"));
  const deskTask = host.kind === "ready" && deskInfo?.taskId ? host.state.tasks.find((t) => t.id === deskInfo.taskId && !t.archivedAt) : undefined;
  // 工作台窗口 (R3-6): the pinned ones back after a restart; all gone when 工作台 is turned off; the ones sessions open (desk/windows/).
  useDeskWindows(host.kind === "ready" ? host.link : null, host.kind === "ready" && settings ? experimentalOn(settings.experimentalFeatures, "desk") : null, deskTask?.id);
  const deskLead = useDeskLead(host.kind === "ready" ? { link: host.link, state: host.state } : null, deskTask, (next) => setView(next));
  // 远程 (2026-10-29): the top bar's button — 「远程 · N 在线」, a dot while something waits.
  const remoteState = useRemote(host.kind === "ready" ? host.link : null);
  // 关注 (R6-37, lib/attention.ts): the top bar's 需要你 and what pops up here leave out 不打扰, and a task a device it is
  // granted to holds unless 追踪 or 我也关心.
  const attention = useAttention(host.kind === "ready" ? host.link : null);
  const attentionNow = useRef<AttentionMap>(attention.map);
  attentionNow.current = attention.map;
  // 值守 (2026-10-31): kept live for the top bar, its dialog and the marks on tasks and sessions.
  useDraftReport(host.kind === "ready" ? host.link : null);
  useDutyWatch(host.kind === "ready" ? host.link : null);
  const duty = useDuty();
  const [dutyOpen, setDutyOpen] = useState(false);
  useEffect(() => {
    setDutyOpener(() => setDutyOpen(true));
    return () => setDutyOpener(null);
  }, []);
  // Open, and on which page when something asked for one; `at` remounts it there.
  const [settingsOpen, setSettingsOpen] = useState<false | { page?: SettingsPage; at: number }>(false);
  // 设置 on a page asked for from deep inside (the composer's MCP tray: 管理 MCP…).
  useEffect(() => {
    const open = (e: Event) => setSettingsOpen({ page: (e as CustomEvent<SettingsPage>).detail, at: Date.now() });
    window.addEventListener(OPEN_SETTINGS_EVENT, open);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, open);
  }, []);
  // 远程 (2026-10-29 evening, the user): a dialog over whatever is in front, opened from the top bar or by Focus.
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);

  // Ctrl N: the quick bar from anywhere; Ctrl Shift N: the draft task page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "n") return;
      e.preventDefault();
      if (e.shiftKey) {
        setQuickOpen(false);
        setView({ kind: "new" });
      } else setQuickOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 书签 (2026-10-19; 文件标记 before): the topic in front — the task's, or the one the board is scoped to — and its project.
  const marksTarget = (): MarksTarget => {
    if (view.kind === "task" && host.kind === "ready") {
      const task = host.state.tasks.find((t) => t.id === view.taskId);
      return task ? { topicId: task.topicId ?? "none", workspaceId: task.workspaceId, taskId: task.id } : {};
    }
    if (scope.kind === "topic") return { topicId: scope.id };
    return scope.kind === "workspace" ? { workspaceId: scope.id } : {};
  };
  useMarksShortcut(marksTarget);
  // 外部打开 Review (2026-10-18): another tool asked the Host (POST /api/review/open); this window opens the review window.
  // An event replayed after a reconnect is not a new request.
  useEffect(
    () =>
      onHostEvent((e) => {
        if (e.type !== "review.open" || Date.now() - Date.parse(e.at) > 60_000) return;
        // 远程 Reviewer (2026-11-02): a turn the device a task is granted to started shows here only with 「我也关心」 ticked.
        if (!popsHere(attentionNow.current, sessionsNow.current, e.onlyIfAlsoMine, e.target.sessionId)) return;
        const remote = e.target.remote;
        // A session's AI asked (R4-20): its own window, not brought to the front. Another program, or amo-review without
        // a session: as before, one per project, in front.
        const own = e.target.sessionId ? { sessionId: mainSessionId(sessionsNow.current, e.target.sessionId), background: true } : {};
        if (remote && e.target.mode === "file" && e.target.file) {
          openViewer({ path: remoteProjectPath(e.target.file), remote, ...own, ...(e.target.line ? { line: e.target.line, ...(e.target.endLine ? { endLine: e.target.endLine } : {}) } : {}) });
          return;
        }
        if (e.target.mode === "file" && e.target.file) {
          openViewer({ path: e.target.file, workspaceId: e.target.workspaceId, line: e.target.line, endLine: e.target.endLine, ...own });
          return;
        }
        openReview({ ...e.target, ...own, nonce: `ext-${e.seq}` });
      }),
    [],
  );
  // 在 Studio 里打开 (2026-11-05, plans/done/relay-round-2026-11-05.md J1): AMO 中转 asked the Host to show the session that sent
  // one of its threads; the workbench goes there and comes forward, as Focus's 在工作台打开 does.
  useEffect(
    () =>
      onHostEvent((e) => {
        if (e.type !== "ui.open" || Date.now() - Date.parse(e.at) > 60_000) return;
        void window.amo?.openInWorkbench?.({ taskId: e.taskId, sessionId: e.sessionId });
      }),
    [],
  );
  // 查看包 (2026-10-23): an agent handed the person something to look at (view_open); its session's viewer window shows
  // it, without coming to the front (R4-20).
  useEffect(
    () =>
      onHostEvent((e) => {
        if (e.type !== "viewpack.open" || Date.now() - Date.parse(e.at) > 60_000) return;
        if (!popsHere(attentionNow.current, sessionsNow.current, e.onlyIfAlsoMine, e.sessionId)) return;
        openViewer({ path: "", pack: e.packId, background: true, ...(e.sessionId ? { sessionId: mainSessionId(sessionsNow.current, e.sessionId) } : {}), ...(e.itemId ? { item: e.itemId } : {}), ...(e.remote ? { remote: e.remote } : {}) });
      }),
    [],
  );

  // Where the window was when Focus asked it to go somewhere (2026-10-26: 「在工作台打开」 that seemed to do nothing).
  const viewNow = useRef(view);
  viewNow.current = view;
  const sessionsNow = useRef<readonly Session[]>([]);
  sessionsNow.current = host.kind === "ready" ? host.state.sessions : [];
  // 小队 (R4-2, 2026-12-07): a session of one opens on its 小队's page, from Focus, 「需要你」 and 搜索 alike; false when it
  // is in none (or 工作台 is off).
  const openInSquad = useRef((_sessionId: string, _passage?: Passage): boolean => false);
  openInSquad.current = (sessionId, passage) => {
    const squadId = squadOfSession(host.kind === "ready" ? host.state.squads : undefined, sessionId, sessionsNow.current);
    if (!squadId) return false;
    setView({ kind: "squad", squadId, sessionId, nav: Date.now(), ...(passage ? { passage } : {}) });
    return true;
  };
  useEffect(
    () =>
      // From Focus: a task (and session), or the board when no task is named (scheduler proposals).
      // From the bookmarks window too: a passage to scroll to and flash.
      window.amo?.onNavigate?.(({ taskId, sessionId, passage, topicId, calloutId, settings: settingsPage }) => {
        // 远程 (2026-10-29): Focus's 「去处理」 on a pairing or task request → the 远程 dialog (设置 → 远程 before it was its
        // own; the shell still asks with `settings: "remote"`).
        if (settingsPage === "remote") {
          setSettingsOpen(false);
          setRemoteOpen(true);
          return;
        }
        const was = viewNow.current;
        const modal = document.querySelector<HTMLElement>("[aria-modal='true'], .modal-backdrop");
        window.amo?.trace?.({
          where: "#main navigate",
          to: { taskId, sessionId: sessionId ?? null },
          from: was.kind === "task" ? { task: was.taskId, session: was.sessionId ?? null } : was.kind,
          modal: modal ? (modal.getAttribute("aria-label") ?? modal.querySelector("[aria-label]")?.getAttribute("aria-label") ?? modal.className) : null,
          visible: document.visibilityState,
        });
        // 画布审阅 (2026-10-27): a topic's canvas, a question on it opened.
        if (!taskId && topicId) {
          setScope({ kind: "topic", id: topicId });
          setView({ kind: "canvas", ...(calloutId ? { callout: calloutId } : {}), nav: Date.now() });
          return;
        }
        // Focus names a 小队's session without its task, also one that has one: its 小队's page.
        if (!taskId && sessionId && openInSquad.current(sessionId, passage)) return;
        // A session without a task (R3-25): its window, the workbench staying where it is. A topic's own: home, as before.
        const alone = !taskId && sessionId ? sessionsNow.current.find((s) => s.id === sessionId) : undefined;
        if (alone && !alone.topicId) return alone.taskId ? setView({ kind: "task", taskId: alone.taskId, sessionId: alone.id, nav: Date.now() }) : openSessionWindow(alone.id);
        setView(taskId ? { kind: "task", taskId, ...(sessionId ? { sessionId } : {}), ...(sessionId && passage ? { passage } : {}), nav: Date.now() } : HOME);
      }),
    [],
  );
  // A session named in a conversation (R5-8: a 队员's message, a card's work): its 小队's page, its task, or its window.
  // The left column's rows open their conversation the same way (R6-32).
  const openSession = (sessionId: string) => {
    if (openInSquad.current(sessionId)) return;
    const s = sessionsNow.current.find((x) => x.id === sessionId);
    if (s?.taskId) setView({ kind: "task", taskId: s.taskId, sessionId: s.id, nav: Date.now() });
    else if (s?.topicId) {
      setScope({ kind: "topic", id: s.topicId });
      setView({ kind: "canvas" });
    } else if (s) openSessionWindow(s.id);
  };
  const openSessionRef = useRef(openSession);
  openSessionRef.current = openSession;
  useEffect(
    () =>
      onGoSession((sessionId) => {
        if (openInSquad.current(sessionId)) return;
        const s = sessionsNow.current.find((x) => x.id === sessionId);
        if (s?.taskId) setView({ kind: "task", taskId: s.taskId, sessionId: s.id, nav: Date.now() });
        else if (s && !s.topicId) openSessionWindow(s.id);
      }),
    [],
  );

  // A place come back to that is gone (a deleted task, an archived topic or project): the board, everything in scope.
  const ready = host.kind === "ready" ? host.state : null;
  // 「AMO 娘」 (2026-10-26): while she is the 桌宠, the top-left icon and the window's are hers (focus/mascot.ts).
  const seenHere = useSessionSeen();
  const seen = ready ? withGrants(seenHere, ready.tasks, ready.sessions) : seenHere;
  const mascot = useMascotIcon(ready?.sessions ?? null, seen);
  useEffect(() => window.amo?.setAppIcon?.(mascot?.file ?? null), [mascot?.file]);
  useEffect(() => {
    if (!ready) return;
    if (view.kind === "task" && !ready.tasks.some((t) => t.id === view.taskId)) setShownView(HOME);
    const gone =
      (scope.kind === "topic" && !ready.topics.some((t) => t.id === scope.id && !t.archivedAt)) ||
      (scope.kind === "workspace" && !ready.workspaces.some((w) => w.id === scope.id && !w.archivedAt));
    if (gone) setScope({ kind: "all" });
  }, [ready, view, scope]);

  if (host.kind !== "ready") {
    return (
      <div className="app">
        <TopBar onView={() => undefined} needs={0} scopeName="" focus={focus} />
        <ViewBar views={VIEWS.filter((d) => !d.experimental)} view={view} scope={scope} onView={() => undefined} onNew={() => undefined} search={<SearchBox state={null} onOpen={() => undefined} disabled />} disabled />
        <div className="placeholder" data-testid="host-status">
          {host.kind === "connecting" ? "正在连接 Host…" : `未连接：${host.reason}`}
        </div>
      </div>
    );
  }

  const { state, link, live } = host;
  const disabled = settings?.disabledFeatures ?? [];
  // 设置 → 模型 → 快速选择, for every model row of this window.
  setQuickModels(settings?.quickModels);
  // 测试功能 (2026-11-01): their tabs and pages are there only while turned on; until the settings arrive, none are.
  const experimental = settings?.experimentalFeatures ?? [];
  // 设置 → 任务 → 显示看板 (2026-12-01): the board's tab and page go while it is off.
  const views = VIEWS.filter((d) => featureOn(disabled, d.feature) && experimentalOn(experimental, d.experimental) && (d.kind !== "board" || settings?.showBoard !== false));
  const planning = featureOn(disabled, "planning");
  const decisionsByTask = new Map<string, number>();
  for (const d of liveDecisions(openDecisions, state.sessions)) if (d.taskId) decisionsByTask.set(d.taskId, (decisionsByTask.get(d.taskId) ?? 0) + 1);
  // A task needs the person when a session waits for approval or review, or an agent asked for a decision.
  // Pending scheduler proposals wait for the person too (one each: they are not tasks yet).
  // A session without a task (a 小队's, R3-25) is on no list: counted by itself.
  // With its 卡住 ones (R4-2) and those with a message to send or let in (R4-32), as its 小队 counts them.
  // 关注 (R6-37): not 不打扰, nor a task a device holds without 追踪 or 我也关心 (as Focus counts).
  const att = attentionView(attention.map, remoteHeldTasks(remoteState), state.sessions);
  const asksNow = withoutTaskWaiting(state.sessions, openDecisions).filter(att.here);
  const aloneNeeds = squadsNow(state, stuckAcks).flatMap((q) => q.needs.flatMap((x) => ((isStuck(x) || x.wait) && x.s && !x.s.taskId && att.here(x.s) ? [x.s] : [])));
  const aloneWaiting = [...asksNow, ...aloneNeeds.filter((s) => !asksNow.includes(s))];
  const otherNeeds =
    state.tasks.filter((t) => !t.archivedAt && att.here({ id: t.id, taskId: t.id })).filter((t) => needsPerson(taskStatus(taskSessions(t, state.sessions))) || decisionsByTask.has(t.id)).length +
    (planning ? proposals.length : 0);
  const needs = aloneWaiting.length + otherNeeds;
  // The list shows what waits in the tasks and, with their 小队, in those (R4-2). Only 小队 wait: the first one's page. One
  // in neither has its window.
  const onNeeds = () => {
    const lost = aloneWaiting.find((s) => !squadOfSession(state.squads, s.id));
    if (!lost && !otherNeeds && aloneWaiting[0] && openInSquad.current(aloneWaiting[0].id)) return;
    setView({ kind: "list" });
    if (lost) openSessionWindow(lost.id);
  };
  const scopeName =
    scope.kind === "topic" ? (state.topics.find((t) => t.id === scope.id)?.title ?? "") : scope.kind === "workspace" ? (state.workspaces.find((w) => w.id === scope.id)?.name ?? "") : "";
  const ctx: ViewContext = {
    link,
    state,
    scope,
    data: { unreadMail, openDecisions, decisionsByTask, checklist, proposals, todos },
    disabled,
    experimental,
    setView,
    front: true,
  };
  // A page of a feature that was just turned off falls back to the list.
  const shown: View = views.some((d) => d.kind === view.kind) ? view : HOME;
  // A task opened from a 小队's page counts as in it.
  const squadPlace = shown.kind === "squad" ? shown : "back" in shown && shown.back?.kind === "squad" ? shown.back : null;
  const squadInFront = squadPlace?.squadId ?? null;
  const def = views.find((d) => d.kind === shown.kind) as ViewDef<typeof shown.kind> | undefined;
  if (def?.keep) opened.current.add(shown.kind);
  // Turned off: gone for good, not back behind the others when turned on again.
  for (const kind of opened.current) if (!views.some((d) => d.kind === kind)) opened.current.delete(kind);
  // "+ 新任务" over a canvas works as the canvas's own: the task goes into that topic and "←" returns to the canvas.
  const liveTopics = state.topics.filter((t) => !t.archivedAt);
  const canvasTopic = shown.kind === "canvas" ? ((scope.kind === "topic" ? liveTopics.find((t) => t.id === scope.id) : undefined) ?? liveTopics[0]) : undefined;
  // 搜索: a task, a task's session, or a topic's own session (on that topic's canvas).
  const openHit = (hit: SearchHit) => {
    if (hit.kind === "task") setView({ kind: "task", taskId: hit.id, nav: Date.now() });
    else if (openInSquad.current(hit.id)) return;
    else if (hit.taskId) setView({ kind: "task", taskId: hit.taskId, sessionId: hit.id, nav: Date.now() });
    else if (hit.topicId) {
      setScope({ kind: "topic", id: hit.topicId });
      setView({ kind: "canvas" });
    } else openSessionWindow(hit.id);
  };

  // 左栏: the conversation in front, lit there.
  const currentSession = shown.kind === "task" || shown.kind === "squad" ? (shown.sessionId ?? null) : null;
  const pickScope = (s: typeof scope) => {
    setScope(s);
    // 任务列表 (2026-12-01): the filter becomes that one chip (全部任务 clears it); the board keeps the scope too.
    setListFilter(s.kind === "all" ? { chips: [], text: "" } : { chips: [{ kind: s.kind, value: s.id }], text: "" });
    setView(lastHome.current === "board" && views.some((d) => d.kind === "board") ? { kind: "board" } : HOME);
  };
  // 快速找 (R6-32): a task or session as 搜索 opens it, a 小队 its page, a project the list down to it.
  const openFound = (hit: FindHit) => {
    if (hit.kind === "squad") setView({ kind: "squad", squadId: hit.squadId, nav: Date.now() });
    else if (hit.kind === "project") pickScope({ kind: "workspace", id: hit.workspaceId });
    else openHit(hit);
  };

  return (
    <FeaturesProvider disabled={disabled}>
    <div className="app">
      <TopBar
        mark={mascot?.src}
        onView={setView}
        needs={needs}
        onNeeds={onNeeds}
        scopeName={scopeName}
        focus={focus}
        onMarks={() => openMarks(marksTarget())}
        nav={{ ...nav, go }}
        remote={{ ...remoteButton(remoteState), current: remoteOpen, open: () => setRemoteOpen(true) }}
        duty={{ on: duty?.items.filter((i) => i.enabled).length ?? 0, total: duty?.items.length ?? 0, running: (duty?.running.length ?? 0) > 0, open: () => setDutyOpen(true) }}
      />
      <DevUiBar link={link} dir={settings?.devUiDir ?? null} />
      <div className="body">
        <ScopeNav
          link={link}
          workspaces={state.workspaces}
          topics={state.topics}
          tasks={state.tasks}
          sessions={state.sessions}
          squadViews={views.some((d) => d.kind === "squad") ? state.squads : undefined}
          decisions={openDecisions}
          seen={seen}
          currentTask={shown.kind === "task" ? shown.taskId : null}
          onOpenSession={(id) => openSessionRef.current(id)}
          onOpenTask={(taskId) => setView({ kind: "task", taskId, nav: Date.now() })}
          onOpenHit={openFound}
          onNewTask={() => setView(canvasTopic ? { kind: "new", topicId: canvasTopic.id, back: { kind: "canvas" } } : { kind: "new" })}
          scope={scope}
          live={live}
          onScope={pickScope}
          onSettings={() => setSettingsOpen({ at: Date.now() })}
          // 工作台 (2026-12-02): from the left column, not a tab; a task opened from it counts as in it.
          desk={views.some((d) => d.kind === "desk") ? { current: shown.kind === "desk" || ("back" in shown && shown.back?.kind === "desk"), open: () => setView({ kind: "desk" }) } : undefined}
          squads={
            state.squads && views.some((d) => d.kind === "squad")
              ? {
                  current: squadInFront !== null,
                  section: (folds, marks, view, attention) => (
                    <NavSquads
                      attention={attention}
                      view={view}
                      marks={marks}
                      squads={state.squads ?? []}
                      sessions={state.sessions}
                      current={squadInFront}
                      currentSession={currentSession}
                      isOpen={folds.isOpen}
                      toggle={folds.toggle}
                      onOpen={(squadId) => setView({ kind: "squad", squadId })}
                      onOpenSession={(squadId, sessionId) => setView({ kind: "squad", squadId, sessionId, nav: Date.now() })}
                      onNew={() => setView({ kind: "new", squad: true })}
                      onRename={(id, name) => renameSquad(link, id, name)}
                    />
                  ),
                }
              : undefined
          }
        />
        <div className="main-col">
          <ViewBar
            views={views}
            view={shown}
            scope={scope}
            onView={setView}
            onNew={() => setView(canvasTopic ? { kind: "new", topicId: canvasTopic.id, back: { kind: "canvas" } } : { kind: "new" })}
            // On the list its own box filters; the jump search folds to 「Ctrl K 跳转」 (2026-12-01).
            search={navCollapsed ? <SearchBox state={state} onOpen={openHit} compact={shown.kind === "list"} /> : null}
            lead={deskLead.button}
            data={ctx.data}
          />
          {/* A page that fails to render says so; the title bar, the left column and the sessions carry on. */}
          <div className="main-stack">
            {!def?.keep && (
              <main className="main">
                <PaneBoundary resetKey={JSON.stringify(shown)}>{def?.render(shown as never, ctx)}</PaneBoundary>
              </main>
            )}
            {/* The same element in front and behind (a new one would load its frame again). */}
            {views
              .filter((d) => d.keep && opened.current.has(d.kind))
              .map((d) => {
                const front = d.kind === shown.kind;
                return (
                  <div key={d.kind} className="main kept" data-front={front} {...(front ? { role: "main" } : { "aria-hidden": true })}>
                    <PaneBoundary resetKey={String(front)}>{d.render((front ? shown : { kind: d.kind }) as never, { ...ctx, front })}</PaneBoundary>
                  </div>
                );
              })}
          </div>
        </div>
      </div>
      <HostErrorToast />
      {deskLead.pop}
      {settingsOpen && (
        <SettingsDialog
          key={settingsOpen.at}
          link={link}
          state={state}
          settings={settings}
          {...(settingsOpen.page ? { page: settingsOpen.page } : {})}
          onClose={() => setSettingsOpen(false)}
          onOpenRemote={() => {
            setSettingsOpen(false);
            setRemoteOpen(true);
          }}
        />
      )}
      {dutyOpen && (
        <DutyDialog
          link={link}
          state={state}
          onClose={() => setDutyOpen(false)}
          onOpenTask={(taskId, sessionId) => {
            setDutyOpen(false);
            setView({ kind: "task", taskId, ...(sessionId ? { sessionId } : {}), nav: Date.now() });
          }}
          onSettings={() => {
            setDutyOpen(false);
            setSettingsOpen({ page: "duty", at: Date.now() });
          }}
        />
      )}
      {remoteOpen && (
        <RemoteDialog
          link={link}
          tasks={state.tasks}
          profiles={state.profiles}
          workspaces={state.workspaces}
          topics={state.topics}
          onClose={() => setRemoteOpen(false)}
          onOpenTask={(taskId) => {
            setRemoteOpen(false);
            setView({ kind: "task", taskId, nav: Date.now() });
          }}
          // 远程创建 (2026-10-29): the new-task page in 「在别的设备上」.
          onNewTaskOn={(peer) => {
            setRemoteOpen(false);
            setView({ kind: "new", remote: peer });
          }}
        />
      )}
      {/* 转到我的会话 (2026-11-23): a 子会话 the 中转 client handed to Studio here asks which session takes it. */}
      <CoworkHandoffs link={link} tasks={state.tasks} sessions={state.sessions} workspaces={state.workspaces} topics={state.topics} profiles={state.profiles} />
      {/* 从对话里拉起协作 (2026-11-26): an AI's cowork_start opens the 开启协作 window; while one waits, a line with 打开. */}
      <CoworkStarts link={link} world={{ tasks: state.tasks, sessions: state.sessions, workspaces: state.workspaces, topics: state.topics }} profiles={state.profiles} />
      {quickOpen && (
        <QuickStart
          link={link}
          workspaces={state.workspaces}
          topics={state.topics}
          tasks={state.tasks}
          sessions={state.sessions}
          profiles={state.profiles}
          onClose={() => setQuickOpen(false)}
          onExpand={() => {
            setQuickOpen(false);
            setView({ kind: "new" });
          }}
          onCreated={(task, session) => {
            setQuickOpen(false);
            // A task only filed leaves the person where they were.
            if (session) setView({ kind: "task", taskId: task.id, sessionId: session.id, created: true });
          }}
        />
      )}
    </div>
    </FeaturesProvider>
  );
}

/**
 * 关注 (R6-37): whether a 查看包 or Review an agent opened pops up here — not for a 不打扰 task or session; a turn the device
 * a task is granted to started (`onlyIfAlsoMine`, Host remote/grants.ts openRoute) only with 我也关心 or 追踪.
 */
function popsHere(map: AttentionMap, sessions: readonly Session[], onlyIfAlsoMine: string | undefined, sessionId: string | undefined): boolean {
  const s = sessionId ? sessions.find((x) => x.id === sessionId) : undefined;
  const key = s ? attentionKey(s, new Map(sessions.map((x) => [x.id, x]))) : onlyIfAlsoMine;
  if (key && map[key] === "quiet") return false;
  if (!onlyIfAlsoMine) return true;
  const level = map[onlyIfAlsoMine];
  return level === "also" || level === "track";
}
