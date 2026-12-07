import type { FilterChip, Session, Workspace } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { useSessionLatest } from "../board/sessionLatest.js";
import { factsMatch, hasFilter, type FilterWorld, type TaskFacts } from "../shell/filter.js";
import { relativeTime } from "../lib/status.js";
import { useStoredIds } from "../lib/storedIds.js";
import { isActive, isWorking, personName, splitPeople, STAND_LABEL, type Person, type SquadNow } from "./model.js";
import { doingText, PersonName, SquadWords, StandWord, useNow } from "./parts.js";

// 小队 in the task list (R4-2, 2026-12-07, plans/squad-view.md 第 3 批): one block each, under 钉住. A 小队's sessions still in
// tasks are in both places: the tasks stay in the list as they are.

/** Squads folded in the list, per machine. */
const FOLD_KEY = "amo.listSquadsFolded";
/** Rows of a 小队 when the quiet 队员 are many; those at work or waiting always show. */
const MAX_ROWS = 6;

/** A 小队's session as the filter box looks at a task: its 小队's name, 事项 and title; its project; how it stands. */
function factsOf(x: Person, now: SquadNow, world: FilterWorld): TaskFacts {
  const ws: Workspace | undefined = x.s ? world.workspaces.find((w) => w.id === x.s!.workspaceId) : undefined;
  const groups = ws ? world.projectGroups.filter((g) => g.workspaceIds.includes(ws.id)) : [];
  const { main, small } = personName(x.p);
  return {
    task: { workspaceId: ws?.id ?? "", topicId: null },
    status: x.needs ? "waiting" : isWorking(x) ? "running" : "idle",
    title: `小队 ${now.squad.name} ${main} ${small}`.toLowerCase(),
    sessions: [],
    project: (x.p.project ?? "").toLowerCase(),
    path: (x.p.folder ?? "").replace(/\\/g, "/").toLowerCase(),
    groups: groups.map((g) => g.name.toLowerCase()),
    topic: "",
    groupIds: groups.map((g) => g.id),
  };
}

/** The 小队 the filter leaves, each with the sessions found (all of them without a filter). */
export function filterSquads(squads: readonly SquadNow[], world: FilterWorld, chips: readonly FilterChip[], text: string): Array<{ now: SquadNow; found: Person[] }> {
  const all = !hasFilter(chips, text);
  return squads.map((now) => ({ now, found: all ? now.people : now.people.filter((x) => factsMatch(factsOf(x, now, world), chips, text)) })).filter((q) => all || q.found.length > 0);
}

export function ListSquads({ link, squads, asked, filtering, onOpen }: { link: HostLink; /** parts.tsx askedBy. */ asked: ReadonlyMap<string, string>; squads: ReadonlyArray<{ now: SquadNow; found: Person[] }>; filtering: boolean; onOpen(squadId: string, sessionId?: string): void }) {
  const folds = useStoredIds(FOLD_KEY);
  const clock = useNow();
  const blocks = squads.map(({ now, found }) => {
    const open = filtering || !folds.has(now.squad.id);
    const split = filtering ? { shown: found, rest: [] } : splitPeople(now.people, clock, { max: MAX_ROWS });
    return { now, open, shown: open ? split.shown : now.needs, rest: open ? split.rest : [] };
  });
  const latest = useSessionLatest(link, blocks.flatMap((b) => b.shown.flatMap((x): Session[] => (x.s ? [x.s] : []))));
  if (!blocks.length) return null;
  return (
    <div className="tl-tier" data-testid="tier-squads">
      <div className="tl-tier-head">
        <span className="tl-tier-fold">
          <span className="tl-chev" />
          <span className="tl-tier-name">小队</span>
          <span className="tl-tier-count">{blocks.length}</span>
        </span>
        <span className="tl-tier-rule" />
      </div>
      {blocks.map(({ now, open, shown, rest }) => (
        <section key={now.squad.id} className="tl-squad" aria-label={`小队「${now.squad.name}」`} data-testid="list-squad" data-squad={now.squad.id} data-open={open}>
          <div className="tl-squad-head">
            <button type="button" className="tl-squad-fold" aria-expanded={open} disabled={filtering} onClick={() => folds.toggle(now.squad.id)} title={filtering ? "筛选时都展开" : open ? "折叠：只留要你处理的" : "展开"} data-testid="list-squad-fold">
              <span className="tl-chev" aria-hidden="true">
                {open ? "▾" : "▸"}
              </span>
              <span className="tl-squad-name">{now.squad.name}</span>
              <SquadWords now={now} />
            </button>
            <span className="spacer" />
            <button type="button" className="link-btn primary" onClick={() => onOpen(now.squad.id)} data-testid="list-squad-open">
              小队页 ›
            </button>
          </div>
          {shown.map((x) => (
            <button key={x.p.sessionId} type="button" className="tl-squad-row" style={{ paddingLeft: 12 + Math.min(x.depth, 3) * 18 }} onClick={() => onOpen(now.squad.id, x.p.sessionId)} title="在小队页打开这个会话" data-testid="list-squad-row" data-session={x.p.sessionId} data-state={x.stand}>
              <StandWord x={x} word={false} />
              <PersonName p={x.p} />
              <span className="tl-squad-doing">
                <span className={isActive(x) ? "tl-squad-state on" : "tl-squad-state"} data-needs={x.needs || undefined}>
                  {STAND_LABEL[x.stand]}
                </span>
                {doingText(x, latest.get(x.p.sessionId), clock, asked)}
              </span>
              <span className="tl-time" title={new Date(x.at).toLocaleString()}>
                {relativeTime(x.at)}
              </span>
            </button>
          ))}
          {rest.length > 0 && (
            <button type="button" className="tl-more tl-squad-more" onClick={() => onOpen(now.squad.id)} title="在小队页看全部" data-testid="list-squad-rest">
              还有 {rest.length} 个歇着的（{rest.map((x) => personName(x.p).main).join("、")}）
            </button>
          )}
        </section>
      ))}
    </div>
  );
}
