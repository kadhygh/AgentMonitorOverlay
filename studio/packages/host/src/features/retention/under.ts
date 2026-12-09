import { inTurn, underChosen, underOld, UNDER_DAYS_DEFAULT, UNDER_HOLDS, type Id, type Session, type UnderArchived, type UnderEntry, type UnderHold, type UnderReport } from "@amo-studio/protocol";
import type { FeatureHost } from "../../core/feature.js";
import { startedPeer } from "../../core/owner.js";
import { notPurging } from "../../core/purging.js";
import { HostError, isRemoteCopy } from "../../core/shared.js";
import { openedForPersonBy } from "../sessions/service.js";
import type { SessionUse } from "./service.js";

// 归档做完的子会话 (R5-4, 2026-12-09, plans/done/archive-subsessions.md): what hangs under one session, why some of it stays,
// and a batch of it archived or restored at once. Which of it goes: protocol/archive-under.ts.

const idList = (v: unknown): Id[] => {
  if (!Array.isArray(v) || !v.length || v.some((id) => typeof id !== "string")) throw new HostError("bad_request", "ids must be a list of session ids");
  return [...new Set(v as Id[])];
};

export class UnderArchive {
  constructor(
    private readonly host: FeatureHost,
    private readonly o: { inUse(all: readonly Session[]): ReadonlyMap<Id, SessionUse>; now(): number },
  ) {}

  private get store() {
    return this.host.store;
  }

  /**
   * Everything not archived under a session, each before what hangs under it: its branches and subagents, and the
   * sessions it started (beside it, or in its 小队), and theirs. `by`: the session asking, and what it may archive.
   */
  entries(rootId: Id, by?: { from: Id; may(s: Session): boolean }): UnderEntry[] {
    const root = this.store.getSession(rootId);
    if (!root) throw new HostError("not_found", `没有会话 ${rootId}`);
    if (isRemoteCopy(root)) throw new HostError("bad_request", "远程任务的会话在它自己的电脑上归档");
    if (root.archivedAt) throw new HostError("read_only", `会话「${root.title || root.id}」已归档`);
    const live = this.store.listSessions().filter((s) => !s.archivedAt);
    const under = new Map<Id, Session[]>();
    for (const s of live) {
      const up = s.parentId ?? s.startedBy;
      if (up) under.set(up, [...(under.get(up) ?? []), s]);
    }
    const inUse = this.o.inUse(live);
    const above = by ? this.above(by.from) : new Set<Id>();
    const out: UnderEntry[] = [];
    const seen = new Set<Id>([root.id]);
    /** Adds what is under `s`; answers whether any of it is held, and the last time any of it moved. */
    const walk = (s: Session, parent: Id | null): { held: boolean; at: string } => {
      let held = false;
      let at = "";
      for (const k of under.get(s.id) ?? []) {
        if (seen.has(k.id)) continue;
        seen.add(k.id);
        // One started in another task is not listed here, but at work it keeps the one that started it.
        if (!k.parentId && !startedPeer(s, k)) {
          held ||= inTurn(k.status);
          continue;
        }
        const use = inUse.get(k.id);
        const e: UnderEntry = { id: k.id, parent, title: k.title, kind: k.kind, status: k.status, at: k.endedAt ?? k.updatedAt, hold: above.has(k.id) ? "caller" : by && !by.may(k) ? "scope" : this.hold(k, use), keep: k.kind === "fork" ? "fork" : use === "member" && k.kind !== "sub" ? "member" : null };
        out.push(e);
        const rest = walk(k, k.id);
        if (rest.held) e.hold ??= "below";
        if (rest.at > e.at) e.at = rest.at;
        held ||= !!e.hold;
        if (e.at > at) at = e.at;
      }
      return { held, at };
    };
    walk(root, null);
    return out;
  }

  private hold(s: Session, use: SessionUse | undefined): UnderHold | null {
    if (s.status === "running") return "running";
    if (inTurn(s.status) || s.status === "awaiting-review") return "waiting";
    if (s.wake?.loop || s.wake?.limit) return "wake";
    if (s.writer === "terminal-handoff" || s.writer === "terminal-shared") return "terminal";
    if (use && use !== "member") return use;
    // Closing its process would stop them. A subagent has none of its own.
    if (s.kind !== "sub" && this.store.findItems(s.id, "background", { state: "running" }, { limit: 1 }).length) return "background";
    return null;
  }

  /** The session asking and those it came from. */
  private above(id: Id): Set<Id> {
    const out = new Set<Id>();
    for (let at: Id | null = id; at && !out.has(at); ) {
      out.add(at);
      const s = this.store.getSession(at);
      at = s?.parentId ?? s?.startedBy ?? openedForPersonBy(this.store, at);
    }
    return out;
  }

  async archive(rootId: Id, input: { ids?: unknown; days?: unknown }): Promise<UnderArchived> {
    const ids = new Set(idList(input.ids));
    const days = input.days === null ? null : daysOf(input.days);
    const entries = this.entries(rootId);
    const chosen = underChosen(entries, days, this.o.now(), new Map(entries.map((e) => [e.id, ids.has(e.id)])));
    const done = await this.set(entries.filter((e) => chosen.has(e.id)).map((e) => e.id), true);
    return { ids: done, skipped: ids.size - done.length };
  }

  /** session_archive and desk_session_archive with `under`: what the window ticks by itself. `scope`: what the caller may archive. */
  async byTool(from: Id, input: { under?: unknown; olderThanDays?: unknown; sessionId?: unknown; stop?: unknown }, scope: (under: Id) => (s: Session) => boolean): Promise<UnderReport> {
    if (typeof input.under !== "string" || !input.under) throw new HostError("bad_request", "under must be a session id");
    if (input.sessionId !== undefined || input.stop !== undefined) throw new HostError("bad_request", "under 一次归档一批，不能和 sessionId、stop 一起用：在跑的会留着");
    const days = input.olderThanDays === undefined ? UNDER_DAYS_DEFAULT : daysOf(input.olderThanDays);
    const entries = this.entries(input.under, { from, may: scope(input.under) });
    const now = this.o.now();
    const chosen = underChosen(entries, days, now);
    const reasons: Record<string, number> = {};
    for (const e of entries) {
      if (chosen.has(e.id)) continue;
      const why = e.hold ? UNDER_HOLDS[e.hold] : !underOld(e, days, now) ? `${days} 天内动过` : e.keep === "fork" ? "分支" : e.keep === "member" ? "小队的队员" : "下面有会话留着";
      reasons[why] = (reasons[why] ?? 0) + 1;
    }
    const done = await this.set([...chosen], true);
    return { archived: done.length, skipped: entries.length - done.length, reasons };
  }

  async restore(input: unknown): Promise<{ restored: number }> {
    const ids = idList(input);
    const all = new Set(ids);
    for (const id of ids) {
      const s = this.store.getSession(id);
      if (!s) throw new HostError("not_found", `没有会话 ${id}`);
      if (isRemoteCopy(s)) throw new HostError("bad_request", "远程任务的会话在它自己的电脑上恢复");
      notPurging(this.store, id);
      if (s.taskId && this.store.getTask(s.taskId)?.archivedAt) throw new HostError("read_only", "任务已归档：先恢复任务");
      const parent = s.parentId && !all.has(s.parentId) ? this.store.getSession(s.parentId) : undefined;
      if (parent?.archivedAt) throw new HostError("conflict", `它们上面的会话「${parent.title || parent.id}」也归档了：先恢复它`);
    }
    return { restored: (await this.set(ids, false)).length };
  }

  /** In one commit with its events (each on its own would wait for the disk), then what their runtimes have open. */
  private async set(ids: readonly Id[], archived: boolean): Promise<Id[]> {
    if (!ids.length) return [];
    const changed = this.store.transaction(() => {
      const list = this.store.setArchived(ids, archived);
      for (const session of list) this.host.publish({ type: "session.upserted", session });
      return list;
    });
    await (archived ? this.host.runtime.putAway(changed) : this.host.runtime.takeBack(changed));
    return changed.map((s) => s.id);
  }
}

function daysOf(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new HostError("bad_request", "days must be a number, 0 or more");
  return v;
}
