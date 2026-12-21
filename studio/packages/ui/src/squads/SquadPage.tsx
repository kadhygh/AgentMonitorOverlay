import { useNavPins } from "../sidebar/navPins.js";
import { useEffect, useRef, useState } from "react";
import { inTurn, MEMBER_ROLE_LABEL, SQUAD_MODE_LABEL, type ArchivedSquad, type Session } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { useSessionLatest } from "../board/sessionLatest.js";
import { SquadsDialog, useSquads } from "../desk/SquadsPanel.js";
import { openSessionWindow } from "../desk/windows/openSession.js";
import { useDragWidth } from "../lib/dragWidth.js";
import { relativeTime } from "../lib/status.js";
import { showToast } from "../lib/toast.js";
import type { View, ViewContext } from "../shell/views.js";
import { useTracked } from "../focus/pins.js";
import { controlOf } from "../lib/attention.js";
import { EditableName } from "../task/EditableName.js";
import { PopThread } from "../task/PopThread.js";
import { SideToggle, useSideShown } from "../task/SessionSide.js";
import { TreeState } from "../task/SessionTree.js";
import { ackStuck, useStuckAcks } from "./ack.js";
import { ModeButton } from "./ModeButton.js";
import { SquadTopicButton } from "./SquadTopic.js";
import { SquadBackgroundButton } from "./SquadBackground.js";
import { extraPerson, isStuck, lasted, pathTo, personName, splitPeople, squadNow, squadOfSession, squadTree, stuckKey, type Person, type SquadNode } from "./model.js";
import { askedBy, doingText, PersonName, renameSquad, SQUAD_NAME_MAX, SquadWords, StandWord, useNow } from "./parts.js";
import { SquadDetail, SquadTreeLevel, useSquadFolds } from "./SquadTree.js";

// 小队页 (R4-2, 2026-12-07, plans/squad-view.md 第 3 批; the user: 按 调度 → 领队 → 队员 → 子会话 的层级看, 一眼看清谁在做什么、
// 什么要他处理): on the left what waits for the person, then the 领队, its 队员 and what they opened; on the right the
// conversation of the one picked (the 领队 unless another was), worked in as on the task page. In a narrow page one of the
// two shows at a time. The 工作台 page keeps what differs per 小队 (事项看板, 目录占用).

const errorText = (err: unknown) => (err instanceof HostApiError ? err.message : String(err));
const fail = (err: unknown) => showToast({ text: errorText(err), error: true });

export function SquadPage({ view, ctx }: { view: Extract<View, { kind: "squad" }>; ctx: ViewContext }) {
  const { link, state, setView } = ctx;
  const acked = useStuckAcks();
  const tracking = useTracked(link);
  const nav = useNavPins(link);
  const [data, setData] = useSquads(link);
  const clock = useNow();
  const col = useDragWidth("amo.squadWidth", 350, 260, 600);
  // In a narrow page: the list, or the conversation (opened on a session: that one).
  const [pane, setPane] = useState<"list" | "thread">(view.sessionId ? "thread" : "list");
  // Sent here for a session (Focus, 「需要你」, 搜索, the list) with the page open already.
  useEffect(() => {
    if (view.nav) setPane(view.sessionId ? "thread" : "list");
  }, [view.nav]); // eslint-disable-line react-hooks/exhaustive-deps
  // The right column (R4-28): of the session picked; with it open the list gives way earlier (squads.css).
  const [side, setSide] = useSideShown("amo.squadSidebar");
  const [unsent, setUnsent] = useState(0);
  const [openRest, setOpenRest] = useState(false);
  const [details, setDetails] = useState(false);
  const [ending, setEnding] = useState(false);
  const [tools, setTools] = useState(false);
  const [busy, setBusy] = useState(false);

  // Archived or restored just now: the answer is here before the state has it.
  const archived = data?.archived.find((q) => q.id === view.squadId);
  const squad = archived ? undefined : (state.squads?.find((q) => q.id === view.squadId) ?? data?.squads.find((q) => q.id === view.squadId));
  const now = squad ? squadNow(squad, state.sessions, acked, tracking.has) : null;
  // A subagent or fork under one of them (R5-17) opens here like them.
  const extraOf = (id: string | undefined): Person | null => {
    if (!now || !id) return null;
    for (const [parentId, list] of now.extra) {
      const s = list.find((x) => x.id === id);
      if (s) return extraPerson(s, parentId, 0);
    }
    return null;
  };
  const picked = now ? (now.people.find((x) => x.p.sessionId === view.sessionId) ?? extraOf(view.sessionId) ?? now.lead ?? now.people[0] ?? null) : null;
  const latest = useSessionLatest(link, now ? [...now.people, ...(picked && !now.people.includes(picked) ? [picked] : [])].flatMap((x) => (x.s ? [x.s] : [])) : []);
  const folds = useSquadFolds();
  // The one picked (from Focus, search, a link) inside a folded row: the way to it opens, as in the task page's list.
  const way = useRef<SquadNode[] | null>(null);
  useEffect(() => {
    for (const n of way.current ?? []) if (!folds.isOpen(n)) folds.toggle(n);
  }, [view.sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  const asked = askedBy(ctx.data.openDecisions);

  async function setEnd(id: string, end: boolean) {
    setBusy(true);
    try {
      setData(await call(link, "PATCH /api/desk/squads/:id", { id }, { end }));
      setEnding(false);
      if (!end) setView({ kind: "squad", squadId: id });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }
  const newSquad = () => setView({ kind: "new", squad: true });

  if (!squad || !now) {
    if (!data) return <div className="placeholder">正在读取小队…</div>;
    return (
      <section className="squad-none" data-testid="squad-none" aria-label="小队">
        {archived ? (
          <>
            <h2>小队「{archived.name}」归档了</h2>
            <p>{archived.sessions ? `它自己的 ${archived.sessions} 个会话一起归档了，恢复时一起回来。` : "它的会话都在别的任务里，没有动。"}</p>
            <button type="button" className="btn-primary" disabled={busy} onClick={() => void setEnd(archived.id, false)} data-testid="squad-restore">
              恢复
            </button>
          </>
        ) : (
          <>
            <h2>{state.squads?.length ? "这个小队不在了" : "还没有小队"}</h2>
            <p>一个小队是一个领队和它派出去的队员，围着一个方向一件件做事。</p>
            <button type="button" className="btn-primary" onClick={newSquad} data-testid="squad-new">
              起一个小队
            </button>
          </>
        )}
        <Archived list={data.archived.filter((q) => q.id !== archived?.id)} busy={busy} open onRestore={(id) => void setEnd(id, false)} />
      </section>
    );
  }

  const pick = (sessionId: string) => {
    setPane("thread");
    if (sessionId !== picked?.p.sessionId) setView({ kind: "squad", squadId: squad.id, sessionId });
  };
  /** Another session: in a 小队 its page, else its task, else its window. */
  const goTo = (s: Pick<Session, "id" | "taskId" | "topicId" | "squadId">) => {
    const to = squadOfSession(state.squads, s.id, state.sessions) ?? s.squadId;
    if (to) {
      setPane("thread");
      setView({ kind: "squad", squadId: to, sessionId: s.id });
    } else if (s.taskId) setView({ kind: "task", taskId: s.taskId, sessionId: s.id, nav: Date.now() });
    else if (!s.topicId) openSessionWindow(s.id);
  };
  const { shown, rest } = splitPeople(now.people, clock, { keep: (x) => x === picked || (!!x.s && tracking.has(x.s)) });
  const toList = (
    <button type="button" className="btn-ghost small squad-to-list" onClick={() => setPane("list")} data-testid="squad-to-list">
      ‹ 队员
    </button>
  );
  const own = now.people.filter((x) => !x.p.taskId).length;
  const doing = (x: Person) => doingText(x, latest.get(x.p.sessionId), clock, asked);
  // The tree (R5-17): those listed, and those resting once opened; the one picked and the way to it are shown.
  const tree = squadTree(shown, now.extra);
  const restTree = squadTree(rest, now.extra);
  way.current = picked ? (pathTo(tree, picked.p.sessionId) ?? pathTo(restTree, picked.p.sessionId)) : null;
  const up = way.current?.at(-1) ?? null;
  const pickedNode = way.current && picked ? ((up?.kids ?? [...tree, ...restTree]).find((n) => n.id === picked.p.sessionId) ?? null) : null;
  const answered = data?.squads.find((q) => q.id === squad.id) ?? squad;
  const level = (nodes: SquadNode[], depth: number) => <SquadTreeLevel link={link} nodes={nodes} depth={depth} picked={picked?.p.sessionId ?? null} folds={folds} tracked={tracking.has} tip={doing} onPick={pick} />;

  return (
    <section className="squad-page" aria-label={`小队「${squad.name}」`} data-testid="squad-page" data-squad={squad.id} data-pane={pane} data-side={(side && !!picked?.s) || undefined}>
      <div className="page-head squad-head">
        {/* 改名 (R4-6, 2026-12-08), as a task's. An archived one is not: 恢复 it first. */}
        <h1 className="squad-title" title={`模板 ${squad.template}`} data-testid="squad-title">
          <EditableName value={squad.name} placeholder="未命名小队" label="小队名" maxLength={SQUAD_NAME_MAX} onSave={(name) => renameSquad(link, squad.id, name)} />
        </h1>
        <SquadWords now={now} />
        <span className="spacer" />
        {ending ? (
          <>
            <span className="settings-hint">{own ? `小队自己的 ${own} 个会话一起归档，以后能恢复` : "会话都在别的任务里，不动；以后能恢复"}</span>
            <button type="button" className="btn-ghost small" disabled={busy} onClick={() => setEnding(false)}>
              取消
            </button>
            <button type="button" className="btn-danger small" disabled={busy} onClick={() => void setEnd(squad.id, true)} data-testid="squad-end-go">
              归档
            </button>
          </>
        ) : (
          <>
            {/* R5-10, R5-27: the answer to 加到专题 and to the background is here before the state has it (answered). */}
            <SquadTopicButton link={link} squadId={squad.id} name={squad.name} topic={answered.topic} topics={state.topics} onData={setData} />
            <SquadBackgroundButton link={link} squadId={squad.id} name={squad.name} background={answered.background} decided={answered.decided} onData={setData} />
            <button type="button" className="btn-ghost small" onClick={() => setTools(true)} title="领队能用哪些派活工具、小队模板" data-testid="squad-tools">
              能力…
            </button>
            <button type="button" className="btn-ghost small soft-danger" onClick={() => setEnding(true)} title="这个方向结束了：小队和它自己的会话一起归档，以后能恢复" data-testid="squad-end">
              归档…
            </button>
          </>
        )}
      </div>
      <div className="squad-body">
        <div className="squad-list" style={{ width: col.width }} data-testid="squad-list">
          {now.needs.length > 0 && (
            <section className="squad-needs" aria-label="要你做的" data-testid="squad-needs">
              <h3>要你做的 {now.needs.length}</h3>
              {now.needs.map((x) => (
                <div key={x.p.sessionId} className="squad-need">
                  <button type="button" onClick={() => pick(x.p.sessionId)} data-testid="squad-need" data-session={x.p.sessionId}>
                    <span className="squad-need-top">
                      <StandWord x={x} />
                      <span className="squad-need-name">{personName(x.p).main}</span>
                      <span className="sq-time">{relativeTime(x.at)}</span>
                    </span>
                    <span className="squad-need-what">{doingText(x, latest.get(x.p.sessionId), clock, asked)}</span>
                  </button>
                  {isStuck(x) && (
                    <button type="button" className="link-btn boxed" onClick={() => ackStuck(stuckKey(x))} title="不算在「要你做的」里了；它再卡住时会再出现" data-testid="squad-ack">
                      知道了
                    </button>
                  )}
                </div>
              ))}
            </section>
          )}
          <div className="squad-tree" role="tree" aria-label="领队和队员" data-testid="squad-tree">
            {level(tree, 0)}
          </div>
          {now.people.length > 0 && now.people.every((x) => x.p.role === "lead") && <p className="squad-hint">还没有队员。跟领队说要做什么，它会派队员去做。</p>}
          {!now.lead && <p className="squad-hint">领队的会话已经归档。</p>}
          {rest.length > 0 && (
            <>
              <button type="button" className="squad-more" aria-expanded={openRest} onClick={() => setOpenRest(!openRest)} data-testid="squad-rest">
                {openRest ? "▾" : "▸"} 歇着的 {rest.length} 个（半天没动静）
              </button>
              {openRest && (
                <div className="squad-tree" role="tree" aria-label="歇着的">
                  {level(restTree, 1)}
                </div>
              )}
            </>
          )}
          {pickedNode && picked && <SquadDetail node={pickedNode} parent={up} doing={doing(picked)} mode={[picked.p.mode ? `档位 ${SQUAD_MODE_LABEL[picked.p.mode]}` : "", picked.p.preset ? `角色 ${MEMBER_ROLE_LABEL[picked.p.preset]}` : ""].filter(Boolean).join(" · ") || null} />}
          <span className="spacer" />
          <Archived list={data?.archived ?? []} busy={busy} onRestore={(id) => void setEnd(id, false)} />
        </div>
        {col.handle("小队名单的宽度")}
        <div className="squad-side">
          {picked && !picked.s && (
            <div className="thread-head compact">
              {toList}
              <PersonName p={picked.p} />
            </div>
          )}
          <div className="squad-thread thread-col">
            {picked?.s ? (
              <PopThread
                key={picked.s.id}
                link={link}
                state={state}
                task={state.tasks.find((t) => t.id === picked.s!.taskId) ?? null}
                session={picked.s}
                onJump={(id) => {
                  const to = state.sessions.find((s) => s.id === id);
                  if (to) goTo(to);
                }}
                onForked={goTo}
                passage={view.sessionId === picked.p.sessionId ? view.passage : undefined}
                restoreScroll={view.scroll}
                side={{ open: side, onCount: setUnsent }}
                head={{
                  compact: true,
                  attention: controlOf(tracking.attention, picked.s),
                  trackWhat: picked.s.taskId ? "它的任务" : "这个会话",
                  before: (
                    <>
                      {toList}
                      {picked.p.role === "lead" && <span className="sq-tag">领队</span>}
                      {personName(picked.p).small && (
                        <span className="squad-head-item" title={personName(picked.p).main}>
                          {personName(picked.p).main}
                        </span>
                      )}
                    </>
                  ),
                  after: (
                    <>
                      {/* A subagent or fork under them (R5-17) says how it stands as in the task page's list. */}
                      {now.people.includes(picked) ? <StandWord x={picked} /> : <TreeState status={picked.s.status} />}
                      <ModeButton link={link} p={picked.p} />
                    </>
                  ),
                  actions: (
                    <>
                      <button type="button" className="btn-ghost small" aria-expanded={details} onClick={() => setDetails(!details)} title="做过的事项、档位、所在目录、在跑的后台命令" data-testid="squad-details-toggle">
                        详情 {details ? "▴" : "▾"}
                      </button>
                      <SideToggle
                        on={side}
                        count={unsent}
                        what={picked.p.taskId ? "批注，和它任务的进度、清单" : "这个会话的批注，发过的也在"}
                        onToggle={(on) => {
                          setSide(on);
                          setPane("thread");
                        }}
                      />
                    </>
                  ),
                  menu: [
                    { label: nav.has({ kind: "session", id: picked.p.sessionId }) ? "取消置顶" : "置顶", title: "在左栏置顶这个会话", testId: "squad-session-pin", run: () => nav.toggle({ kind: "session", id: picked.p.sessionId }, picked.p.taskId ?? picked.p.sessionId) },
                    { label: "在单独的窗口打开", title: "在单独的窗口里打开这个对话", testId: "squad-window", run: () => openSessionWindow(picked.p.sessionId) },
                    ...(picked.p.taskId ? [{ label: "打开任务页", title: "这个会话还在一个任务里：打开那个任务", testId: "squad-task", run: () => setView({ kind: "task", taskId: picked.p.taskId!, sessionId: picked.p.sessionId, nav: Date.now() }) }] : []),
                  ],
                  ...(picked.p.role === "lead" ? { archiveOff: "领队不能单独归档：它跟着小队走，用小队页右上角的「归档…」" } : inTurn(picked.s.status) ? { archiveOff: "这一轮还没结束，停下来才能归档" } : {}),
                  under: details && <Details link={link} x={picked} clock={clock} />,
                }}
              />
            ) : (
              <div className="placeholder">{picked ? "正在读取会话…" : "这个小队现在没有会话。"}</div>
            )}
          </div>
        </div>
      </div>
      {tools && (
        <SquadsDialog
          link={link}
          data={data}
          onData={setData}
          onOpen={(squadId, sessionId) => {
            setTools(false);
            setPane("thread");
            setView({ kind: "squad", squadId, sessionId });
          }}
          onClose={() => setTools(false)}
        />
      )}
    </section>
  );
}

function Archived({ list, busy, open = false, onRestore }: { list: readonly ArchivedSquad[]; busy: boolean; open?: boolean; onRestore(id: string): void }) {
  if (!list.length) return null;
  return (
    <details className="desk-squads-archived squad-archived" open={open || undefined} data-testid="squad-archived">
      <summary>已归档的小队 {list.length}</summary>
      <ul>
        {list.map((q) => (
          <li key={q.id} data-squad={q.id}>
            <span className="squad-archived-name" title={q.name}>
              {q.name}
            </span>
            <span className="desk-squads-tnote">{new Date(q.archivedAt).toLocaleDateString("zh-CN")}</span>
            <span className="spacer" />
            <button type="button" className="btn-ghost small" disabled={busy} onClick={() => onRestore(q.id)} data-testid="squad-archived-restore">
              恢复
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** What is only looked up now and then: 做过的事项, 档位, 目录, the commands still running. */
function Details({ link, x, clock }: { link: HostLink; x: Person; clock: number }) {
  const { p } = x;
  const at = (iso: string) => new Date(iso).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <dl className="squad-details" data-testid="squad-details">
      {p.mode && p.role === "member" && (
        <>
          <dt>档位</dt>
          <dd>
            <ModeButton link={link} p={p} />
          </dd>
        </>
      )}
      <dt>目录</dt>
      <dd>
        <code>{p.folder ?? "不知道"}</code>
      </dd>
      <dt>后台命令</dt>
      <dd>
        {p.background.length
          ? p.background.map((b) => (
              <div key={b.startedAt + b.command}>
                {b.description && `${b.description} · `}
                <code>{b.command}</code> · 跑了 {lasted(b.startedAt, clock)}
              </div>
            ))
          : "没有在跑的"}
      </dd>
      {p.role !== "lead" && (
        <>
          <dt>事项</dt>
          <dd>
            {p.items.length
              ? [...p.items].reverse().map((i, n) => (
                  <div key={i.since} data-testid="squad-item">
                    {i.handoffAt ? "✓" : n === 0 ? "●" : "○"} {i.item}
                    <span className="sq-time">
                      {at(i.since)} 开始{i.handoffAt ? `，${at(i.handoffAt)} 交接` : ""}
                    </span>
                  </div>
                ))
              : "没有记事项"}
          </dd>
        </>
      )}
    </dl>
  );
}
