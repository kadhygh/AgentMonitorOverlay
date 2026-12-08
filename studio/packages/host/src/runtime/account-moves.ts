import type { AccountStaying } from "@amo-studio/protocol";

// 多账号 (R4-9, plans/multi-account.md): switching takes effect at once while sessions run (the user, 2026-12-08: 立刻换，跑着
// 的做完这一轮). A process keeps the account it was started on, so one at work stays on the old account until it can be
// closed without losing anything; the session's next message then starts one on the account in use.

/** How often processes left on another account are looked at: a background command's end starts no turn by itself. */
const LOOK_MS = 2_000;

export interface AccountMovesOptions {
  /** Closes the processes on another account that nothing is under way in. */
  move(): void;
  /** The sessions whose process is still on another account than the one in use. */
  staying(): AccountStaying[];
  /** That list changed. */
  changed(): void;
  log(line: string): void;
}

/** Looks after a runtime's processes left on another account: from a switch until none is left. */
export class AccountMoves {
  private timer: ReturnType<typeof setInterval> | null = null;
  private told = "[]";
  private stopped = false;

  constructor(private readonly o: AccountMovesOptions) {}

  /** Now, and again every LOOK_MS while some are left. Called on a switch and at a turn's end. */
  look(): void {
    if (this.stopped) return;
    let left: AccountStaying[];
    try {
      this.o.move();
      left = this.o.staying();
    } catch (err) {
      this.o.log(`account: looking after the processes on another account failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (left.length && !this.timer) {
      this.timer = setInterval(() => this.look(), LOOK_MS);
      this.timer.unref?.();
    } else if (!left.length) this.clear();
    const now = JSON.stringify(left);
    if (now === this.told) return;
    this.told = now;
    this.o.changed();
  }

  stop(): void {
    this.stopped = true;
    this.clear();
  }

  private clear(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** Why an account's sign-in cannot be taken away now (登出、重新登录、删除), or null. */
export function inUseText(sessions: number, what: string): string | null {
  return sessions ? `有 ${sessions} 个会话还在用这个账号，等${sessions > 1 ? "它们" : "它"}做完（或停止）再${what}` : null;
}
