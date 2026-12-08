import { capabilitiesOf, type Session } from "@amo-studio/protocol";

// What a session's menu and composer offer as its runtime allows (R4-35, protocol/runtime-capabilities.ts).

type Shown = Pick<Session, "runtime" | "kind" | "archivedAt" | "writer">;

/** The ⋯ menu. `forkRuntime`: the runtime it really runs on (a copy's, as the computer it runs on says). */
export function menuCan(session: Shown, forkRuntime: Session["runtime"] | undefined): { fork: boolean; noFork: string | null; terminal: "shared" | "handoff" | null } {
  const sub = session.kind === "sub";
  const forks = capabilitiesOf(forkRuntime);
  const own = capabilitiesOf(session.runtime);
  return {
    // One that cannot be branched at all shows it greyed (2026-11-10, the user: 灰掉就行); a Claude subagent has no conversation of its own.
    // A copy's (2026-11-12) is made on the computer it runs on; its subagents and delegated sessions follow their parent there.
    fork: !session.archivedAt && !(sub && (session.runtime === "remote" || (!forks.noFork && !forks.subagentsTalk))),
    noFork: forks.noFork,
    terminal: !session.archivedAt && session.writer !== "terminal-handoff" && !(sub && !own.subagentsTalk) ? own.terminal : null,
  };
}

/** The composer, while a turn runs and for a subagent. */
export function composerCan(session: Pick<Session, "runtime" | "kind"> | null | undefined): { quietSub: boolean; queues: boolean; waitsForTurn: boolean; compact: boolean } {
  const can = capabilitiesOf(session?.runtime);
  return { quietSub: session?.kind === "sub" && !can.subagentsTalk, queues: can.whileRunning !== "steer", waitsForTurn: can.whileRunning === "turn", compact: can.compact };
}
