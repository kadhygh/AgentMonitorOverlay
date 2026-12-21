import { useState, type MouseEvent } from "react";
import { ContextMenu } from "../lib/ContextMenu.js";
import { useNavPins, PinItem } from "../sidebar/navPins.js";
import { nameLine, type Session } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { useStoredIds } from "../lib/storedIds.js";
import { relativeTime, SESSION_LOOK } from "../lib/status.js";
import { KIND_ICON } from "../task/SessionIcons.js";
import { TreeState } from "../task/SessionTree.js";
import { ModeButton } from "./ModeButton.js";
import { foldedUnder, lookOf, nodeNeeds, nodeRuns, nodesUnder, personName, treeOpen, type Person, type SquadNode } from "./model.js";
import { TrackedMark } from "./parts.js";

// 小队的树 (R5-17, 2026-12-09, plans/done/squad-view-tree.md, the user chose 做法 A: 照任务页的会话树): one line a session, as the
// task page's session list draws it (task.css .tree-*) — what it is, its 事项 or name, its state (a word when it needs the
// person, else a dot), 「▸ N」 over what hangs under it. Under the 队员 what they opened, their subagents and forks.

const OPEN_KEY = "amo.squadTreeOpen";
const SHUT_KEY = "amo.squadTreeShut";
/** Beyond this depth the rows stop moving right (the lines still show it), as in the task page's list. */
const MAX_INDENT = 4;

export type SquadFolds = { isOpen(n: SquadNode): boolean; toggle(n: SquadNode): void };

/** Opened or folded by the person, per machine (the 小队 page and the task list alike); else treeOpen's default. */
export function useSquadFolds(): SquadFolds {
  const open = useStoredIds(OPEN_KEY);
  const shut = useStoredIds(SHUT_KEY);
  const folds = { open: new Set(open.ids), shut: new Set(shut.ids) };
  const isOpen = (n: SquadNode) => treeOpen(n, folds);
  return {
    isOpen,
    toggle(n) {
      const [put, take] = isOpen(n) ? [shut, open] : [open, shut];
      if (take.has(n.id)) take.toggle(n.id);
      if (!put.has(n.id)) put.toggle(n.id);
    },
  };
}

/** The icon of a row: the 领队 a main session; a 队员 and what it opened 委派会话 (session_start); else the session's kind. */
export function iconOf(n: SquadNode): keyof typeof KIND_ICON {
  if (n.x?.p.role === "lead") return "main";
  if (n.s?.kind === "sub" || n.s?.kind === "fork") return n.s.kind;
  return n.x ? "delegated" : "main";
}

const ROLE: Record<string, string> = { lead: "领队", member: "队员", sub: "队员开的会话" };
/** What the row is, in words. */
export const roleWord = (n: SquadNode): string => (n.s?.kind === "sub" ? "子 agent" : n.s?.kind === "fork" ? "分支" : n.x ? ROLE[n.x.p.role]! : "会话");
/** How the row stands, in a word. */
const stateWord = (n: SquadNode): string | null => (n.x ? lookOf(n.x).label : n.s ? SESSION_LOOK[n.s.status].label : null);
/** The row's name: a person's 事项 (else its session's title), a session's title. */
export const nodeName = (n: SquadNode): string => (n.x ? personName(n.x.p).main : nameLine(n.s?.title ?? "", n.s?.kind === "sub" ? "子 agent" : "会话"));

/** A person's state as the task list shows a session's: a word when it needs the person or is stuck, else a dot. */
function PersonState({ x }: { x: Person }) {
  const { label, tone } = lookOf(x);
  if (x.needs || x.stand === "stuck")
    return (
      <span className="tree-badge" data-tone={tone}>
        {label}
      </span>
    );
  return <span className="tree-dot sq-dot" data-tone={tone} title={label} aria-label={label} />;
}

/** The 「▸ N」 of a row: what hangs under it, coloured when something there runs or wants the person while folded. */
function Fold({ node, under, folds }: { node: SquadNode; under: SquadNode[]; folds: SquadFolds }) {
  if (!under.length) return null;
  const open = folds.isOpen(node);
  const alert = !open && under.some(nodeNeeds);
  const run = !open && !alert && under.some(nodeRuns);
  const what = node.x?.p.role === "lead" ? "领队开的子 agent、分支" : "下面的会话、子 agent、分支";
  return (
    <button
      type="button"
      className="tree-fold"
      aria-expanded={open}
      aria-label={open ? `收起${what}（${under.length} 个）` : `展开${what}（${under.length} 个）`}
      title={open ? `收起${what}` : alert ? "下面有会话等你处理，展开看" : run ? "下面有会话在跑，展开看" : `展开${what}`}
      data-alert={alert || undefined}
      data-run={run || undefined}
      onClick={() => folds.toggle(node)}
      data-testid="squad-fold"
      data-session={node.id}
    >
      {open ? "▾" : "▸"} {under.length}
    </button>
  );
}

/**
 * One level of a 小队's tree. The 领队's 队员 always show: its 「▸ N」 is for the subagents and forks of its own only.
 * `tip`: the row's hover text beyond its name and state (a person's last words).
 */
export function SquadTreeLevel({ link, nodes, depth, picked, folds, tracked, tip, onPick }: { link: HostLink; nodes: readonly SquadNode[]; depth: number; picked: string | null; folds: SquadFolds; tracked(s: Session): boolean; tip(x: Person): string; onPick(id: string): void }) {
  const nav = useNavPins(link);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const openMenu = (e: MouseEvent, id: string) => {
    e.preventDefault();
    setMenu({ id, x: e.clientX, y: e.clientY });
  };
  return (
    <>
      {menu && <ContextMenu at={menu} label="小队会话" onClose={() => setMenu(null)}>
        <PinItem nav={nav} pin={{ kind: "session", id: menu.id }} attentionId={nodes.find((n) => n.id === menu.id)?.s?.taskId ?? menu.id} close={() => setMenu(null)} />
      </ContextMenu>}
      {nodes.map((n) => {
        const lead = n.x?.p.role === "lead";
        const own = lead ? n.kids.filter((k) => !k.x) : n.kids;
        const always = lead ? n.kids.filter((k) => k.x) : [];
        const under = foldedUnder(n);
        const open = folds.isOpen(n);
        const kids = [...always, ...(open ? own : [])];
        const x = n.x;
        const state = stateWord(n);
        const at = x ? x.at : (n.s?.updatedAt ?? "");
        const small = x ? personName(x.p).small : "";
        return (
          <div key={n.id} className="tree-node" role="none">
            <div className="tree-line">
              <button
                type="button"
                role="treeitem"
                className={depth > 0 ? "srow tree-row child" : "srow tree-row"}
                aria-current={n.id === picked}
                aria-level={depth + 1}
                title={[nodeName(n), small ? `会话「${small}」` : "", [roleWord(n), state, at ? relativeTime(at) : ""].filter(Boolean).join(" · "), x ? tip(x) : ""].filter(Boolean).join("\n")}
                onClick={() => onPick(n.id)}
                onContextMenu={(e) => openMenu(e, n.id)}
                data-testid={x ? "squad-row" : "squad-extra-row"}
                data-session={n.id}
                data-state={x ? x.stand : n.s?.status}
                data-role={x?.p.role}
                data-kind={iconOf(n)}
                data-depth={depth}
              >
                <span className="tree-icon">{KIND_ICON[iconOf(n)]}</span>
                <span className="srow-title">{nodeName(n)}</span>
                {lead && <span className="sq-tag">领队</span>}
                {n.s && tracked(n.s) && <TrackedMark />}
                {x ? <PersonState x={x} /> : n.s && <TreeState status={n.s.status} />}
              </button>
              <button type="button" className="sq-tree-menu" title="更多" aria-label="会话菜单" data-testid="squad-tree-menu" onClick={(e) => openMenu(e, n.id)}>⋯</button>
              {x && <ModeButton link={link} p={x.p} />}
              <Fold node={n} under={under} folds={folds} />
            </div>
            {kids.length > 0 && (
              <div className={depth + 1 >= MAX_INDENT ? "tree-children flat" : "tree-children"} role="group">
                <SquadTreeLevel link={link} nodes={kids} depth={depth + 1} picked={picked} folds={folds} tracked={tracked} tip={tip} onPick={onPick} />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

/** Under the tree: the one picked in words — what it is, 档位, state, who opened it, what it last said, what hangs under it. */
export function SquadDetail({ node, parent, doing, mode }: { node: SquadNode; parent: SquadNode | null; doing: string; mode: string | null }) {
  const under = nodesUnder(node).filter((k) => !k.x || k.x.p.role === "sub");
  const subs = under.filter((k) => k.s?.kind === "sub");
  const forks = under.filter((k) => k.s?.kind === "fork");
  const opened = under.filter((k) => k.x);
  const waiting = under.filter(nodeNeeds);
  const state = stateWord(node);
  const at = node.x ? node.x.at : (node.s?.updatedAt ?? "");
  const parts = [
    subs.length ? `${subs.length} 个子 agent${subs.some(nodeRuns) ? `（${subs.filter(nodeRuns).length} 个在跑）` : ""}` : "",
    forks.length ? `${forks.length} 个分支` : "",
    opened.length ? `${opened.length} 个子会话` : "",
    waiting.length ? `${waiting.length} 个等你处理` : "",
  ].filter(Boolean);
  const small = node.x ? personName(node.x.p).small : "";
  return (
    <div className="slist-detail squad-detail" data-testid="squad-detail" data-session={node.id}>
      <span className="slist-detail-title">{nodeName(node)}</span>
      <span>{[roleWord(node), mode, state, at ? relativeTime(at) : ""].filter(Boolean).join(" · ")}</span>
      {small && <span>会话「{small}」</span>}
      {parent && <span>由「{nodeName(parent)}」开的</span>}
      {doing && <span className="squad-detail-doing">{doing}</span>}
      {parts.length > 0 && <span>{parts.join(" · ")}</span>}
    </div>
  );
}
