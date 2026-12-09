import { useState } from "react";
import type { Session, SquadView } from "@amo-studio/protocol";
import { ContextMenu } from "../lib/ContextMenu.js";
import { readStored, writeStored } from "../lib/stored.js";
import { useStuckAcks } from "./ack.js";
import { personName, squadNow, squadWords } from "./model.js";
import { useTracked } from "../focus/pins.js";
import { SQUAD_NAME_MAX, TrackedMark } from "./parts.js";
import { NameField } from "../task/EditableName.js";
import type { NavSectionDrag } from "../board/ScopeNav.js";

const FOLD_KEY = "amo.navSquadsFolded";

/**
 * 「小队」 in the left column, between 专题 and 项目 unless the person moved it (R5-10: `drag`, the left column's): each with
 * how many of it wait for the person. Folded it keeps those, and the one in front.
 */
export function NavSquads({ squads, sessions, current, onOpen, onNew, onRename, drag }: { drag?: NavSectionDrag; squads: readonly SquadView[]; sessions: readonly Session[]; /** The 小队 in front. */ current: string | null; onOpen(squadId: string): void; onNew(): void; onRename(squadId: string, name: string): void }) {
  const acked = useStuckAcks();
  const tracking = useTracked();
  const [folded, setFolded] = useState(() => readStored(FOLD_KEY) === "1");
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const all = squads.map((q) => squadNow(q, sessions, acked));
  const shown = folded ? all.filter((n) => n.needs.length || n.squad.id === current || n.squad.id === renaming) : all;
  return (
    <section className="nav-section-box" aria-label="小队" data-testid="nav-squads" {...drag?.box}>
      <div className="nav-head" {...drag?.head}>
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
      {shown.map((n) =>
        n.squad.id === renaming ? (
          <NameField key={n.squad.id} className="nav-rename" value={n.squad.name} label="小队名" maxLength={SQUAD_NAME_MAX} onSave={(name) => onRename(n.squad.id, name)} onClose={() => setRenaming(null)} />
        ) : (
          <div key={n.squad.id} className="nav-item">
            <button
              type="button"
              className="nav-row"
              aria-current={n.squad.id === current}
              onClick={() => onOpen(n.squad.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ id: n.squad.id, x: e.clientX, y: e.clientY });
              }}
              title={[n.squad.name, squadWords(n).map((w) => w.text).join(" · ")].join("\n")}
              data-testid="nav-squad"
              data-squad={n.squad.id}
            >
              <svg className="nav-kind" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="8" cy="4" r="2.2" />
                <circle cx="3.6" cy="12" r="1.8" />
                <circle cx="12.4" cy="12" r="1.8" />
                <path d="M7 6 4.4 10.3M9 6l2.6 4.3" />
              </svg>
              <span className="name">{n.squad.name}</span>
              {n.people.some((x) => x.s && tracking.has(x.s)) && <TrackedMark title={`追踪着：${n.people.filter((x) => x.s && tracking.has(x.s)).map((x) => personName(x.p).main).join("、")}`} />}
              {n.needs.length > 0 && (
                <span className="nav-asking" title={`${n.needs.length} 个会话要你处理`} data-testid="nav-squad-needs">
                  ! {n.needs.length}
                </span>
              )}
              <span className="count">{n.people.filter((x) => x.p.role === "member").length}</span>
            </button>
          </div>
        ),
      )}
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
