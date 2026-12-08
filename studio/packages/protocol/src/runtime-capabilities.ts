import type { SessionRuntime } from "./entities.js";

// 各模型能做什么 (R4-35, 2026-12-09, plans/t3code-review.md 第 4 项): what a session on each runtime can do. The Host and the
// pages ask this table, not the runtime's name; a new runtime writes its line here. Only what a page or the Host asks now.
// How a runtime words, stores or sets things up stays with its name (its own files, the settings pages).

export interface RuntimeCapabilities {
  /** Why its conversation cannot be branched, as shown; null: it can. */
  noFork: string | null;
  /** An earlier turn can only be branched from when its fork point was recorded (the latest always can). */
  forkNeedsPoint: boolean;
  /** A message sent while a turn runs: `steer` goes into the turn, `step` is read after a tool call or the turn, `turn` after the turn; null: not known. */
  whileRunning: "steer" | "step" | "turn" | null;
  /** A message still waiting can be taken back. */
  withdraw: boolean;
  /** Its subagents are conversations of their own: written to, branched, opened in a terminal. */
  subagentsTalk: boolean;
  /** 在终端打开: `shared` — both sides write; `handoff` — the terminal holds it alone, Studio reads only; null: none. */
  terminal: "shared" | "handoff" | null;
  /** The person can have the context compacted now. */
  compact: boolean;
  /** Fast can be switched in a session. */
  fast: boolean;
  /** 接续已有会话: a new session can go on from one started outside Studio. */
  resumeOutside: boolean;
}

export const RUNTIME_CAPABILITIES: Record<SessionRuntime, RuntimeCapabilities> = {
  codex: { noFork: null, forkNeedsPoint: false, whileRunning: "steer", withdraw: false, subagentsTalk: true, terminal: "shared", compact: true, fast: true, resumeOutside: false },
  claude: { noFork: null, forkNeedsPoint: true, whileRunning: "step", withdraw: true, subagentsTalk: false, terminal: "handoff", compact: true, fast: true, resumeOutside: true },
  dsh: { noFork: "DeepSeek 会话不能分支：DSH 不支持", forkNeedsPoint: false, whileRunning: "turn", withdraw: true, subagentsTalk: false, terminal: null, compact: false, fast: false, resumeOutside: false },
  agy: { noFork: "Gemini 会话不能分支：Antigravity 不支持", forkNeedsPoint: false, whileRunning: "turn", withdraw: true, subagentsTalk: false, terminal: null, compact: false, fast: false, resumeOutside: false },
  // A copy of another computer's session, asked by its own runtime: what this computer's pages offer on it. What the model
  // there can do is asked with the runtime that computer names (sessionRuntime in the UI).
  remote: { noFork: null, forkNeedsPoint: false, whileRunning: null, withdraw: true, subagentsTalk: true, terminal: null, compact: false, fast: false, resumeOutside: false },
};

/** `runtime` may be one this version does not know (a newer Studio on the other computer), or not known at all: as a copy. */
export function capabilitiesOf(runtime: SessionRuntime | undefined): RuntimeCapabilities {
  return (runtime && RUNTIME_CAPABILITIES[runtime]) ?? RUNTIME_CAPABILITIES.remote;
}
