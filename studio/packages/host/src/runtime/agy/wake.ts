import type { Id, Session } from "@amo-studio/protocol";
import type { Store } from "../../store/store.js";
import { LIMIT_CONTINUE_TEXT, WAKE_MIN_GAP_MS } from "../claude/wake.js";

// A Gemini session that stopped at a used-up quota goes on by itself after the reset (2026-12-01, the user: agy 撞额度
// 后没有像 Claude 那样到点自动继续). The same state as Claude's (session.wake.limit: the WakeBar, the session tree's
// 「等额度」, its 「恢复后自动继续」 switch), kept by Studio alone: agy has no timer of its own and no /loop, so there is
// no process to keep and no grace for the CLI to go on first (Claude's wake-control.ts has both).

/** After the reset time, how long Studio waits before it sends the message (agy's delay is counted from when it said it). */
export const AGY_LIMIT_GRACE_MS = 60_000;

export interface AgyWakeDeps {
  store: Store;
  now: () => Date;
  updateSession(id: Id, patch: { wake: Session["wake"] }): void;
  notice(sessionId: Id, message: string): void;
  /** A turn of the session is running: it goes on by itself, the timer waits for its end. */
  busy(sessionId: Id): boolean;
  /** Sends the message as the person would (a new turn). */
  send(sessionId: Id, text: string): Promise<unknown>;
  log(line: string): void;
}

export class AgyWake {
  private readonly timers = new Map<Id, ReturnType<typeof setTimeout>>();
  private shuttingDown = false;
  /** The person's 「恢复后自动继续」 per session, kept for the next limit too (on by default, as Claude's). */
  private readonly autoContinueChoice = new Map<Id, boolean>();
  /** When Studio last sent its message, per session: the next one waits WAKE_MIN_GAP_MS (a reset time that is off cannot make it spin). */
  private readonly lastStudioWake = new Map<Id, number>();

  constructor(private readonly deps: AgyWakeDeps) {}

  /** A turn stopped at a used-up quota: the session waits for `resetsAt` (null: not known, no going on by itself). */
  limitHit(sessionId: Id, resetsAt: string | null, message: string): void {
    const autoContinue = this.autoContinueChoice.get(sessionId) ?? true;
    this.set(sessionId, { limit: { resetsAt, message, autoContinue } });
    this.deps.log(`agy quota used up in ${sessionId}: resets ${resetsAt ?? "(unknown)"}, Studio continues: ${autoContinue}`);
  }

  /** A turn starts (the person's, or Studio's own): the wait is over. */
  turnStarted(sessionId: Id): void {
    if (this.deps.store.getSession(sessionId)?.wake) this.set(sessionId, null);
  }

  /** The person: switch going on after the reset, or (WakeBar's 停止) drop the wait. */
  setChoice(sessionId: Id, choice: { stopLoop?: boolean; autoContinue?: boolean }): Session {
    const session = this.deps.store.getSession(sessionId);
    if (!session) throw Object.assign(new Error(`session ${sessionId} not found`), { code: "not_found" });
    if (choice.stopLoop) this.set(sessionId, null);
    else if (typeof choice.autoContinue === "boolean") {
      this.autoContinueChoice.set(sessionId, choice.autoContinue);
      if (session.wake?.limit) this.set(sessionId, { limit: { ...session.wake.limit, autoContinue: choice.autoContinue } });
    }
    return this.deps.store.getSession(sessionId)!;
  }

  /** Studio's timer for the session's wait: replaced on every change; also at the Host's start for the waits it finds. */
  arm(sessionId: Id): void {
    const old = this.timers.get(sessionId);
    if (old) clearTimeout(old);
    this.timers.delete(sessionId);
    const session = this.deps.store.getSession(sessionId);
    if (!session || session.archivedAt || this.shuttingDown) return;
    const at = this.due(session);
    if (at === null) return;
    // setTimeout holds at most ~24.8 days; a later time is checked again then.
    const delay = Math.min(Math.max(0, at - this.deps.now().getTime()), 2 ** 31 - 1);
    const timer = setTimeout(() => {
      this.timers.delete(sessionId);
      void this.fire(sessionId, at);
    }, delay);
    timer.unref?.();
    this.timers.set(sessionId, timer);
  }

  shutdown(): void {
    this.shuttingDown = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  /** When Studio sends its message: the reset plus a grace, not sooner than WAKE_MIN_GAP_MS after its last one. */
  private due(session: Session): number | null {
    const limit = session.wake?.limit;
    if (!limit?.autoContinue || !limit.resetsAt) return null;
    const at = Date.parse(limit.resetsAt) + AGY_LIMIT_GRACE_MS;
    if (!Number.isFinite(at)) return null;
    const last = this.lastStudioWake.get(session.id);
    return last !== undefined ? Math.max(at, last + WAKE_MIN_GAP_MS) : at;
  }

  private async fire(sessionId: Id, plannedAt: number): Promise<void> {
    const session = this.deps.store.getSession(sessionId);
    if (!session || session.archivedAt || session.writer !== "workbench") return;
    const at = this.due(session);
    // Changed since, or not yet: armed again for what holds now.
    if (at === null || at !== plannedAt || at > this.deps.now().getTime()) return this.arm(sessionId);
    // A turn runs (the person went on first): its start cleared the wait already, or its end sets a new one.
    if (this.deps.busy(sessionId)) return;
    this.deps.log(`Studio continues ${sessionId} after its quota reset`);
    this.lastStudioWake.set(sessionId, this.deps.now().getTime());
    try {
      await this.deps.send(sessionId, LIMIT_CONTINUE_TEXT);
    } catch (err) {
      const why = (err instanceof Error ? err.message : String(err)).split("\n")[0];
      this.deps.log(`Studio could not continue ${sessionId}: ${why}`);
      this.deps.notice(sessionId, `Studio 没能自动继续这条会话：${why}`);
    }
  }

  private set(sessionId: Id, wake: Session["wake"]): void {
    const session = this.deps.store.getSession(sessionId);
    if (!session) return;
    const next = wake && (wake.loop || wake.limit) ? wake : null;
    if (JSON.stringify(session.wake ?? null) !== JSON.stringify(next)) this.deps.updateSession(sessionId, { wake: next });
    this.arm(sessionId);
  }
}
