import { useState, type MouseEvent, type ReactNode } from "react";
import { ContextMenu } from "../lib/ContextMenu.js";
import { AttentionItems, QuietMark } from "../lib/AttentionMenu.js";
import { controlOf, type Attention } from "../lib/attention.js";
import { readStored, writeStored } from "../lib/stored.js";
import { lookOf, personName } from "./model.js";
import { SQUAD_NAME_MAX, TrackedMark } from "./parts.js";
import { NameField } from "../task/EditableName.js";
import { leadTitle, MARK_WORD, waiting, type SquadRow } from "../sidebar/model.js";
import { Chevron, SquadIcon, StateMark, type useNavFolds } from "../sidebar/parts.js";
import { PinItem, type NavPins } from "../sidebar/navPins.js";

const FOLD_KEY = "amo.navSquadsFolded";

export interface SquadActions {
  current: string | null;
  currentSession: string | null;
  onOpen(squadId: string): void;
  onOpenSession(squadId: string, sessionId: string): void;
  onNew(): void;
  onRename(squadId: string, name: string): void;
}

interface RowProps {
  r: SquadRow;
  actions: SquadActions;
  attention: Attention;
  nav: NavPins;
}

export function NavSquads({ rows, actions, render, empty }: { rows: SquadRow[]; actions: SquadActions; render(r: SquadRow): ReactNode; empty: boolean }) {
  const [folded, setFolded] = useState(() => readStored(FOLD_KEY) === "1");
  const shown = folded ? rows.filter((r) => r.needs || r.now.squad.id === actions.current) : rows;
  return (
    <section className="nav-section-box" aria-label="小队" data-testid="nav-squads">
      <div className="nav-head">
        <button
          type="button"
          className="nav-fold"
          aria-expanded={!folded}
          onClick={() => {
            setFolded(!folded);
            writeStored(FOLD_KEY, folded ? "0" : "1");
          }}
          title={folded ? "展开" : "折叠：只留有事要你处理的"}
        >
          {folded && (
            <span className="nav-chev" aria-hidden="true">
              ▸
            </span>
          )}
          小队
        </button>
        <span className="nav-rule" aria-hidden="true" />
        <button type="button" className="nav-add" onClick={actions.onNew} aria-label="起小队" title="起小队" data-testid="nav-squad-new">
          +
        </button>
      </div>
      {shown.map(render)}
      {empty && !folded && <button type="button" className="nav-more" onClick={() => actions.onOpen("")} data-testid="nav-squads-none">还没有小队</button>}
    </section>
  );
}

export function NavSquadSession({ r, person, actions, nav, attention, pinned }: RowProps & { person: SquadRow["members"][number]; pinned: boolean }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const { x, mark, quiet, tracked } = person;
  const { squad } = r.now;
  const id = x.p.sessionId;
  const name = personName(x.p);
  const lead = x.p.role === "lead";
  const title = lead ? leadTitle(squad.name, name.main) : name.main;
  const showMenu = (e: MouseEvent) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY });
  };
  const close = () => setMenu(null);
  return (
    <div className="sb-task" onContextMenu={showMenu}>
      <button type="button" className={quiet ? "nav-row sb-one quiet" : "nav-row sb-one"} aria-current={id === actions.currentSession} onClick={() => actions.onOpenSession(squad.id, id)}
        title={[`小队「${squad.name}」`, title, name.small, quiet ? "不打扰" : MARK_WORD[mark], tracked && "追踪中", `最后更新 ${new Date(x.s?.updatedAt ?? x.at).toLocaleString()}`].filter(Boolean).join("\n")}
        data-testid={lead ? "nav-squad-lead" : "nav-squad-session"} data-session-id={id}>
        <span className="name">{title}</span>
        {pinned && <span className="sb-squad-name">{squad.name}</span>}
        {tracked && !pinned && <TrackedMark />}
        {quiet ? <QuietMark /> : <StateMark mark={mark} />}
      </button>
      <div className="sb-acts"><button type="button" aria-label="更多" title="更多" onClick={showMenu} data-testid="nav-session-more">⋯</button></div>
      {menu && (
        <ContextMenu at={menu} label="小队会话" onClose={close} className="attention-menu sb-menu">
          <PinItem nav={nav} pin={{ kind: "session", id }} attentionId={x.s?.taskId ?? id} close={close} />
          {x.s && <AttentionItems control={controlOf(attention, x.s)} what={x.s.taskId ? "这个任务" : "这个会话"} onDone={close} />}
        </ContextMenu>
      )}
    </div>
  );
}

export function NavSquad({ r, actions, nav, attention, folds, leadPinned }: RowProps & { folds: ReturnType<typeof useNavFolds>; leadPinned: boolean }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const { now: n, lead, members, needs, decisions, reviews, running } = r;
  const { id, name } = n.squad;
  const counts = [decisions && `${decisions} 待决策`, reviews && `${reviews} 待审核`].filter(Boolean).join("  ");
  const key = `q:${id}`;
  const open = !leadPinned && folds.isOpen(key, false);
  const flip = () => leadPinned ? actions.onOpen(id) : folds.toggle(key, false);
  const tip = members.map(({ x, mark, quiet, tracked }) => {
    const name = personName(x.p);
    const state = quiet ? "不打扰" : waiting(mark) && !x.wait ? MARK_WORD[mark] : lookOf(x).label;
    return [name.main, name.small, state, !quiet && x.p.stuck, tracked && "追踪中", `最后更新 ${new Date(x.s?.updatedAt ?? x.at).toLocaleString()}`].filter(Boolean).join(" · ");
  }).join("\n");
  const showMenu = (e: MouseEvent) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY });
  };
  const close = () => setMenu(null);
  if (renaming) return <NameField className="nav-rename" value={name} label="小队名" maxLength={SQUAD_NAME_MAX} onSave={(next) => actions.onRename(id, next)} onClose={() => setRenaming(false)} />;
  return (
    <div className="sb-group" data-testid="nav-squad-group" data-squad={id}>
      <div className="nav-item sb-line sb-options" onContextMenu={showMenu}>
        {leadPinned ? <span className="sb-chev-gap" /> : <Chevron open={open} label={`小队「${name}」`} onClick={flip} testId="nav-squad-chev" />}
        <button type="button" className="nav-row sb-grp sb-squad-row" aria-current={id === actions.current && !actions.currentSession}
          aria-expanded={leadPinned ? undefined : open} onClick={flip}
          title={[name, counts, leadPinned && "领队会话已单独置顶，点击打开小队", !open && lead && `领队 · ${lead.quiet ? "不打扰" : MARK_WORD[lead.mark]}`, tip].filter(Boolean).join("\n")}
          data-testid="nav-squad" data-squad={id}>
          <SquadIcon />
          <span className="name">{name}</span>
          {running && <i className="sb-spin" role="img" aria-label="队里有人在跑" />}
          {needs > 0 && (
            <span className="sb-sum" role="img" aria-label={counts} data-testid="nav-squad-needs">
              <span className="sb-counts">{counts}</span>
              {decisions > 0 && reviews > 0 && <span className="sb-total">{needs} 等你</span>}
            </span>
          )}
        </button>
        <button type="button" className="sb-more-btn" aria-label="小队菜单" title="更多" onClick={showMenu} data-testid="nav-squad-more">⋯</button>
      </div>
      {open && <div className="sb-under">
        {lead ? <NavSquadSession r={r} actions={actions} nav={nav} attention={attention} person={lead} pinned={false} />
          : <button type="button" className="nav-more" onClick={() => actions.onOpen(id)}>领队已归档，打开小队</button>}
      </div>}
      {menu && (
        <ContextMenu at={menu} label="小队" onClose={close}>
          <PinItem nav={nav} pin={{ kind: "squad", id }} close={close} />
          <button type="button" role="menuitem" onClick={() => { actions.onOpen(id); close(); }} data-testid="nav-squad-open">打开小队</button>
          <button type="button" role="menuitem" title="只改显示的名字，领队、队员和会话标题都不变" onClick={() => { setRenaming(true); close(); }} data-testid="nav-squad-rename">改名…</button>
        </ContextMenu>
      )}
    </div>
  );
}
