import { useState } from "react";
import type { Session, SquadView } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { ContextMenu } from "../lib/ContextMenu.js";
import { readStored, writeStored } from "../lib/stored.js";
import { useStuckAcks } from "./ack.js";
import { personName, squadNow, squadWords } from "./model.js";
import { useTracked } from "../focus/pins.js";
import { SQUAD_NAME_MAX, TrackedMark } from "./parts.js";
import { NameField } from "../task/EditableName.js";
import { busyTally, squadRow, type SquadRowNow } from "../sidebar/model.js";
import { Ago, Chevron, SquadIcon, StateMark, TallyView } from "../sidebar/parts.js";

const FOLD_KEY = "amo.navSquadsFolded";

/**
 * 「小队」 in the left column, under 最近 (R6-32, 2026-12-18, the user: 小队一律用统一的小队图标): a row each with how many of it
 * run, wait and are stuck; open, its 领队 and the 队员 at work or waiting, each opening its conversation, the quiet ones
 * folded into 「空闲 N · 交接了 M」. Open by itself while something in it runs, waits or is stuck, else as the person left
 * it (`isOpen`). The name still opens the 小队's page. The section folded keeps the 小队 that want the person.
 */
export function NavSquads({ link, squads, sessions, current, currentSession, isOpen, toggle, onOpen, onOpenSession, onNew, onRename }: {
  link: HostLink;
  squads: readonly SquadView[];
  sessions: readonly Session[];
  /** The 小队 in front. */
  current: string | null;
  /** The conversation in front. */
  currentSession: string | null;
  isOpen(id: string, busy: boolean): boolean;
  toggle(id: string, busy: boolean): void;
  onOpen(squadId: string): void;
  onOpenSession(squadId: string, sessionId: string): void;
  onNew(): void;
  onRename(squadId: string, name: string): void;
}) {
  const acked = useStuckAcks();
  const tracking = useTracked(link);
  const [folded, setFolded] = useState(() => readStored(FOLD_KEY) === "1");
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const all = squads.map((q) => squadRow(squadNow(q, sessions, acked)));
  const shown = folded ? all.filter((r) => r.now.needs.length || r.now.squad.id === current || r.now.squad.id === renaming) : all;
  const member = (r: SquadRowNow, { x, mark }: SquadRowNow["shown"][number]) => {
    const name = personName(x.p);
    return (
      <button key={x.p.sessionId} type="button" className="nav-row sb-one sb-deep" aria-current={x.p.sessionId === currentSession} onClick={() => onOpenSession(r.now.squad.id, x.p.sessionId)} title={[name.main, name.small].filter(Boolean).join("\n")} data-testid="nav-squad-member" data-session-id={x.p.sessionId}>
        <StateMark mark={mark} />
        <span className="name">{x.p.role === "lead" ? `领队${name.main && name.main !== "领队" ? ` · ${name.main}` : ""}` : name.main}</span>
        {x.s && <Ago at={x.at} />}
      </button>
    );
  };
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
          <span className="nav-total">{all.length}</span>
        </button>
        <span className="nav-rule" aria-hidden="true" />
        <button type="button" className="nav-add" onClick={onNew} aria-label="起小队" title="起小队" data-testid="nav-squad-new">
          +
        </button>
      </div>
      {shown.map((r) => {
        const n = r.now;
        const busy = busyTally(r.tally);
        const open = isOpen(`q:${n.squad.id}`, busy);
        const restOpen = isOpen(`qr:${n.squad.id}`, false);
        return n.squad.id === renaming ? (
          <NameField key={n.squad.id} className="nav-rename" value={n.squad.name} label="小队名" maxLength={SQUAD_NAME_MAX} onSave={(name) => onRename(n.squad.id, name)} onClose={() => setRenaming(null)} />
        ) : (
          <div key={n.squad.id} className="sb-group" data-testid="nav-squad-group" data-squad={n.squad.id}>
            <div className="nav-item sb-line">
              <Chevron open={open} label={`小队「${n.squad.name}」`} onClick={() => toggle(`q:${n.squad.id}`, busy)} testId="nav-squad-chev" />
              <button
                type="button"
                className="nav-row sb-grp"
                aria-current={n.squad.id === current && !currentSession}
                onClick={() => onOpen(n.squad.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ id: n.squad.id, x: e.clientX, y: e.clientY });
                }}
                title={[n.squad.name, squadWords(n).map((w) => w.text).join(" · "), "点名字打开小队页"].join("\n")}
                data-testid="nav-squad"
                data-squad={n.squad.id}
              >
                <SquadIcon />
                <span className="name">{n.squad.name}</span>
                {n.people.some((x) => x.s && tracking.has(x.s)) && <TrackedMark title={`追踪着：${n.people.filter((x) => x.s && tracking.has(x.s)).map((x) => personName(x.p).main).join("、")}`} />}
                {n.needs.length > 0 && (
                  <span className="sb-sr" data-testid="nav-squad-needs">
                    {n.needs.length} 个会话要你处理
                  </span>
                )}
                <TallyView tally={r.tally} quiet="空闲" />
              </button>
            </div>
            {open && (
              <div className="sb-under">
                {r.shown.map((p) => member(r, p))}
                {r.rest.length > 0 && (
                  <button type="button" className="nav-more sb-more" aria-expanded={restOpen} onClick={() => toggle(`qr:${n.squad.id}`, false)} data-testid="nav-squad-rest">
                    {restOpen ? "收起" : [r.idle ? `空闲 ${r.idle}` : "", r.handed ? `交接了 ${r.handed}` : ""].filter(Boolean).join(" · ")}
                  </button>
                )}
                {restOpen && r.rest.map((p) => member(r, p))}
                {!r.shown.length && !r.rest.length && <div className="sb-quiet sb-indent">还没有队员</div>}
              </div>
            )}
          </div>
        );
      })}
      {menu && (
        <ContextMenu at={menu} label="小队" onClose={() => setMenu(null)}>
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
