import { useState, type MouseEvent } from "react";
import type { AttentionView, Session, SquadView } from "@amo-studio/protocol";
import { ContextMenu } from "../lib/ContextMenu.js";
import { AttentionMenu, QuietMark } from "../lib/AttentionMenu.js";
import { controlOf, type Attention } from "../lib/attention.js";
import { readStored, writeStored } from "../lib/stored.js";
import { useStuckAcks } from "./ack.js";
import { lookOf, personName, squadNow } from "./model.js";
import { SQUAD_NAME_MAX } from "./parts.js";
import { NameField } from "../task/EditableName.js";
import { failed, MARK_WORD, squadRow, waiting, type Marks } from "../sidebar/model.js";
import { Chevron, SquadIcon, StateMark } from "../sidebar/parts.js";

const FOLD_KEY = "amo.navSquadsFolded";

export function NavSquads({ attention, view, marks, squads, sessions, current, currentSession, isOpen, toggle, onOpen, onOpenSession, onNew, onRename }: {
  attention: Attention;
  view: AttentionView;
  marks: Marks;
  squads: readonly SquadView[];
  sessions: readonly Session[];
  /** The 小队 in front. */
  current: string | null;
  /** The conversation in front. */
  currentSession: string | null;
  isOpen(id: string, defaultOpen: boolean): boolean;
  toggle(id: string, defaultOpen: boolean): void;
  onOpen(squadId: string): void;
  onOpenSession(squadId: string, sessionId: string): void;
  onNew(): void;
  onRename(squadId: string, name: string): void;
}) {
  const acked = useStuckAcks();
  const [leadMenu, setLeadMenu] = useState<{ session: Session; x: number; y: number } | null>(null);
  const [folded, setFolded] = useState(() => readStored(FOLD_KEY) === "1");
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const all = squads.map((q) => squadRow(squadNow(q, sessions, acked), marks, view));
  const shown = folded ? all.filter((r) => r.needs || r.now.squad.id === current || r.now.squad.id === renaming) : all;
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
        <button type="button" className="nav-add" onClick={onNew} aria-label="起小队" title="起小队" data-testid="nav-squad-new">
          +
        </button>
      </div>
      {shown.map((r) => {
        const n = r.now;
        const { lead, members, needs } = r;
        const key = `q:${n.squad.id}`;
        const open = isOpen(key, false);
        const flip = () => toggle(key, false);
        const leadName = lead && personName(lead.x.p).main;
        const title = `领队 · ${leadName && leadName !== "领队" ? leadName : n.squad.lead.title || n.squad.name}`;
        const tip = members.map(({ x, mark, quiet, tracked }) => {
          const name = personName(x.p);
          const state = quiet ? "不打扰" : waiting(mark) && !x.wait ? MARK_WORD[mark] : lookOf(x).label;
          return [name.main, name.small, state, !quiet && x.p.stuck, tracked && "追踪中", `最后更新 ${new Date(x.s?.updatedAt ?? x.at).toLocaleString()}`].filter(Boolean).join(" · ");
        }).join("\n");
        const openLeadMenu = (e: MouseEvent) => {
          e.preventDefault();
          if (lead?.x.s) setLeadMenu({ session: lead.x.s, x: e.clientX, y: e.clientY });
        };
        return n.squad.id === renaming ? (
          <NameField key={n.squad.id} className="nav-rename" value={n.squad.name} label="小队名" maxLength={SQUAD_NAME_MAX} onSave={(name) => onRename(n.squad.id, name)} onClose={() => setRenaming(null)} />
        ) : (
          <div key={n.squad.id} className="sb-group" data-testid="nav-squad-group" data-squad={n.squad.id}>
            <div className="nav-item sb-line">
              <Chevron open={open} label={`小队「${n.squad.name}」`} onClick={flip} testId="nav-squad-chev" />
              <button
                type="button"
                className="nav-row sb-grp"
                aria-current={n.squad.id === current && !currentSession}
                aria-expanded={open}
                onClick={flip}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ id: n.squad.id, x: e.clientX, y: e.clientY });
                }}
                title={[n.squad.name, !open && lead && `领队 · ${lead.quiet ? "不打扰" : MARK_WORD[lead.mark]}`, tip].filter(Boolean).join("\n")}
                data-testid="nav-squad"
                data-squad={n.squad.id}
              >
                <SquadIcon />
                <span className="name">{n.squad.name}</span>
                {needs > 0 && <span className="sb-sr" data-testid="nav-squad-needs">{needs} 个会话要你处理</span>}
                {members.length > 0 && (
                  <span className="sb-dots" title={tip} aria-label={tip} data-testid="nav-squad-dots">
                    {members.map(({ x, mark }) => (
                      <i key={x.p.sessionId} data-mark={mark} aria-hidden="true">{failed(mark) ? "!" : waiting(mark) ? "◆" : ""}</i>
                    ))}
                  </span>
                )}
              </button>
            </div>
            {open && (
              <div className="sb-under">
                {lead ? (
                  <div className="sb-task" onContextMenu={openLeadMenu}>
                    <button type="button" className={lead.quiet ? "nav-row sb-one quiet" : "nav-row sb-one"} aria-current={lead.x.p.sessionId === currentSession} onClick={() => onOpenSession(n.squad.id, lead.x.p.sessionId)}
                      title={`${title}\n${lead.quiet ? "不打扰" : MARK_WORD[lead.mark]}${lead.tracked ? " · 追踪中" : ""}\n最后更新 ${new Date(lead.x.s?.updatedAt ?? lead.x.at).toLocaleString()}`} data-testid="nav-squad-lead" data-session-id={lead.x.p.sessionId}>
                      <span className="name">{title}</span>
                      {lead.quiet ? <QuietMark /> : <StateMark mark={lead.mark} />}
                    </button>
                    <div className="sb-acts"><button type="button" aria-label="关注领队" title="关注领队" onClick={openLeadMenu}>⋯</button></div>
                  </div>
                ) : <button type="button" className="nav-more" onClick={() => onOpen(n.squad.id)}>领队已归档，打开小队</button>}
              </div>
            )}
          </div>
        );
      })}
      {leadMenu && <AttentionMenu at={leadMenu} control={controlOf(attention, leadMenu.session)} what={leadMenu.session.taskId ? "这个任务" : "这个会话"} onClose={() => setLeadMenu(null)} />}
      {menu && (
        <ContextMenu at={menu} label="小队" onClose={() => setMenu(null)}>
          <button type="button" role="menuitem" onClick={() => { onOpen(menu.id); setMenu(null); }} data-testid="nav-squad-open">打开小队</button>
          <button
            type="button"
            role="menuitem"
            title="只改显示的名字；领队、队员和会话标题都不变"
            onClick={() => {
              setRenaming(menu.id);
              setMenu(null);
            }}
            data-testid="nav-squad-rename"
          >
            改名…
          </button>
        </ContextMenu>
      )}
      {!all.length && !folded && (
        // Where the archived ones are restored, too.
        <button type="button" className="nav-more" onClick={() => onOpen("")} data-testid="nav-squads-none">
          还没有小队
        </button>
      )}
    </section>
  );
}
