import { describe, expect, it } from "vitest";
import { RUNTIME_CAPABILITIES, type SessionItem } from "@amo-studio/protocol";
import { forkTurns } from "../features/sessions/fork.js";
import { AgyRuntime } from "./agy/agy-runtime.js";
import { ClaudeRuntime } from "./claude/claude-runtime.js";
import { CodexRuntime } from "./codex/codex-runtime.js";
import { DshRuntime } from "./dsh/dsh-runtime.js";

// R4-35: what protocol/runtime-capabilities.ts says a runtime can do, against what its class has.
const CLASSES = { codex: CodexRuntime, claude: ClaudeRuntime, dsh: DshRuntime, agy: AgyRuntime } as const;
const turn = (seq: number, id: string): SessionItem => ({ id, sessionId: "s", seq, createdAt: "2026-12-08T10:00:00.000Z", type: "turn", turnId: id, startedAt: "2026-12-08T10:00:00.000Z", endedAt: "2026-12-08T10:01:00.000Z", state: "completed" });

describe.each(Object.keys(CLASSES) as Array<keyof typeof CLASSES>)("what %s says it can do (R4-35)", (name) => {
  const can = RUNTIME_CAPABILITIES[name];
  const has = (method: string) => typeof (CLASSES[name].prototype as unknown as Record<string, unknown>)[method] === "function";

  it("its class has the method for it, and none for what it cannot", () => {
    expect({ withdraw: has("withdraw"), compact: has("runCommand"), handoff: has("handoff"), resumeOutside: has("checkResume") }).toEqual({ withdraw: can.withdraw, compact: can.compact, handoff: can.terminal === "handoff", resumeOutside: can.resumeOutside });
  });

  it("which turns can be branched from, and why not", () => {
    // Neither turn has a fork point recorded.
    const turns = forkTurns([turn(1, "t1"), turn(2, "t2")], name);
    expect(turns.map((t) => t.forkable)).toEqual({ codex: [true, true], claude: [false, true], dsh: [false, false], agy: [false, false] }[name]);
    if (can.noFork) expect(turns.map((t) => t.why)).toEqual([can.noFork, can.noFork]);
  });
});
