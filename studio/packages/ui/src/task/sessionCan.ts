import { capabilitiesOf, type RuntimeCapabilities, type Session } from "@amo-studio/protocol";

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

/**
 * The composer, while a turn runs and for a subagent. `runsOn`: the runtime it really runs on, as menuCan's forkRuntime
 * (R4-36: a copy's composer said 插话 whatever ran there). `reads` null: not known (an older Studio there does not say).
 */
export function composerCan(session: Pick<Session, "runtime" | "kind"> | null | undefined, runsOn: Session["runtime"] | undefined = session?.runtime): { quietSub: boolean; reads: RuntimeCapabilities["whileRunning"]; compact: boolean } {
  const can = capabilitiesOf(session?.runtime);
  return { quietSub: session?.kind === "sub" && !can.subagentsTalk, reads: capabilitiesOf(runsOn).whileRunning, compact: can.compact };
}

/** What the composer says while a turn runs, by when the model reads what is sent. Not known: words true of them all. */
export function runningWords(reads: RuntimeCapabilities["whileRunning"]): { placeholder: string; send: string; hint: string } {
  switch (reads) {
    case "steer":
      return { placeholder: "回复生成中，输入的内容会作为插话发出", send: "插话", hint: "发送会插入到当前回合" };
    case "step":
      return { placeholder: "回复生成中，发出的内容会在下一次工具调用后或本轮结束后被读到", send: "排队", hint: "工具调用后或本轮结束后读到" };
    case "turn":
      return { placeholder: "回复生成中，发出的内容会在这一轮结束后发给它", send: "排队", hint: "本轮结束后发出" };
    default:
      return { placeholder: "回复生成中，发出的内容最晚在这一轮结束后被读到", send: "发送", hint: "最晚本轮结束后读到" };
  }
}
