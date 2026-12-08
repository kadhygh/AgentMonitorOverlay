import { describe, expect, it } from "vitest";
import type { Session, SessionRuntime, Task } from "@amo-studio/protocol";
import { composerCan, menuCan, runningWords } from "./sessionCan.js";
import { canFork } from "./SessionThread.js";

// R4-35 moved these from the runtime's name to what it says it can do, changing nothing the person sees: the conditions as
// they were written before (6d259962), against what the table gives, for every runtime.
const RUNTIMES: SessionRuntime[] = ["codex", "claude", "dsh", "agy", "remote"];
type Shown = Pick<Session, "runtime" | "kind" | "archivedAt" | "writer">;

const before = {
  fork: (s: Shown, runs?: SessionRuntime) => !s.archivedAt && !(s.runtime === "remote" && s.kind === "sub") && !(runs === "claude" && s.kind === "sub"),
  noFork: (runs?: SessionRuntime) => (runs === "dsh" ? "DeepSeek 会话不能分支：DSH 不支持" : runs === "agy" ? "Gemini 会话不能分支：Antigravity 不支持" : null),
  terminal: (s: Shown) =>
    !s.archivedAt && s.runtime !== "remote" && s.writer !== "terminal-handoff" && s.runtime !== "dsh" && s.runtime !== "agy" && !(s.runtime === "claude" && s.kind === "sub") ? (s.runtime === "claude" ? "handoff" : "shared") : null,
};

const sessions: Shown[] = RUNTIMES.flatMap((runtime) =>
  (["main", "sub"] as const).flatMap((kind) => [undefined, "2026-12-08T10:00:00.000Z"].flatMap((archivedAt) => (["workbench", "terminal-handoff"] as const).map((writer) => ({ runtime, kind, writer, ...(archivedAt ? { archivedAt } : {}) }) as Shown))),
);

describe("what a session's menu and composer offer (R4-35)", () => {
  it.each(RUNTIMES)("%s: the ⋯ menu as before", (runtime) => {
    for (const s of sessions.filter((x) => x.runtime === runtime)) {
      // A copy runs on what the other computer names, or that is not known.
      for (const runs of runtime === "remote" ? [...RUNTIMES, undefined] : [runtime]) {
        expect({ s, runs, ...menuCan(s, runs) }).toEqual({ s, runs, fork: before.fork(s, runs), noFork: before.noFork(runs), terminal: before.terminal(s) });
      }
    }
  });

  it.each(RUNTIMES)("%s: the composer", (runtime) => {
    for (const kind of ["main", "sub"] as const) {
      expect(composerCan({ runtime, kind })).toEqual({
        // agy's since R4-36: the Host refuses a message to one (AgyRuntime.writable).
        quietSub: (runtime === "claude" || runtime === "dsh" || runtime === "agy") && kind === "sub",
        reads: { codex: "steer", claude: "step", dsh: "turn", agy: "turn", remote: null }[runtime],
        compact: runtime !== "dsh" && runtime !== "agy" && runtime !== "remote",
      });
    }
  });

  it.each(RUNTIMES)("%s: the branch icon under each turn as before", (runtime) => {
    for (const s of sessions.filter((x) => x.runtime === runtime)) {
      for (const runs of runtime === "remote" ? [...RUNTIMES, undefined] : [runtime]) {
        const session = { ...s, profileId: "p", runtimeRef: "r" } as Session;
        const task = { remote: { profiles: runs ? [{ id: "p", runtime: runs }] : [] } } as unknown as Task;
        for (const copy of runtime === "remote" ? ([{ name: "B", state: "live" }, { name: "B", state: "revoked" }, null] as unknown as Array<Parameters<typeof canFork>[1]>) : [null]) {
          const was = !s.archivedAt && runs !== "dsh" && runs !== "agy" && !(runs === "claude" && s.kind === "sub") && (copy ? s.kind !== "sub" && copy.state !== "revoked" : runtime !== "remote");
          expect({ s, runs, copy, can: canFork(task, copy, session) }).toEqual({ s, runs, copy, can: was });
        }
      }
    }
  });

  it("a copy says when the model on the other computer reads it; what that is not known: words true of them all (R4-36)", () => {
    const copy = { runtime: "remote", kind: "main" } as const;
    expect((["codex", "claude", "dsh", "agy"] as const).map((runs) => runningWords(composerCan(copy, runs).reads).send)).toEqual(["插话", "排队", "排队", "排队"]);
    for (const runs of [undefined, "later" as SessionRuntime]) expect(runningWords(composerCan(copy, runs).reads)).toEqual({ placeholder: "回复生成中，发出的内容最晚在这一轮结束后被读到", send: "发送", hint: "最晚本轮结束后读到" });
    // Compacting stays with the computer it runs on.
    expect(composerCan(copy, "claude").compact).toBe(false);
  });
});
