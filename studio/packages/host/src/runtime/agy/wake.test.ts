import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { Store } from "../../store/store.js";
import { LIMIT_CONTINUE_TEXT, WAKE_MIN_GAP_MS } from "../claude/wake.js";
import { AGY_LIMIT_GRACE_MS, AgyWake } from "./wake.js";

// A Gemini session at a used-up quota goes on by itself after the reset (2026-12-01): Studio's timer, on fake time.

let root: string;
let store: Store;
let session: Session;
let sent: Array<{ id: string; text: string; at: number }>;
let notices: string[];
let busy: boolean;
let sendFails: boolean;
let wake: AgyWake;

const T0 = new Date("2026-12-01T03:58:02.000Z");
const RESET = "2026-12-01T07:51:42.000Z";

beforeEach(() => {
  vi.useFakeTimers({ now: T0, toFake: ["setTimeout", "clearTimeout", "Date"] });
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-agy-wake-"));
  store = new Store(join(root, "studio.db"));
  const ws = store.addWorkspace({ path: root, name: "ws" });
  const task = store.createTask({ title: "小蝴蝶", workspaceId: ws.id });
  session = store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", runtime: "agy", profileId: "agy-gemini", workspaceId: ws.id, title: "小蝴蝶整理", status: "idle", writer: "workbench", runtimeRef: "agy-1" });
  sent = [];
  notices = [];
  busy = false;
  sendFails = false;
  wake = make();
});

afterEach(() => {
  wake.shutdown();
  vi.useRealTimers();
  store.close();
  removeTempDir(root);
});

function make(): AgyWake {
  return new AgyWake({
    store,
    now: () => new Date(),
    updateSession: (id, patch) => void store.updateSession(id, patch),
    notice: (_id, message) => void notices.push(message),
    busy: () => busy,
    send: async (id, text) => {
      if (sendFails) throw new Error("agy 还没有登录 Google 账号");
      sent.push({ id, text, at: Date.now() });
    },
    log: () => undefined,
  });
}

const wakeOf = () => store.getSession(session.id)!.wake;

describe("AgyWake", () => {
  it("waits for the reset, then sends Studio's message once, a minute after it", async () => {
    wake.limitHit(session.id, RESET, "Individual quota reached. … Resets in 3h53m40s.");
    expect(wakeOf()).toEqual({ limit: { resetsAt: RESET, message: "Individual quota reached. … Resets in 3h53m40s.", autoContinue: true } });
    await vi.advanceTimersByTimeAsync(Date.parse(RESET) - T0.getTime() + AGY_LIMIT_GRACE_MS - 1);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual([{ id: session.id, text: LIMIT_CONTINUE_TEXT, at: Date.parse(RESET) + AGY_LIMIT_GRACE_MS }]);
    // The turn Studio started clears the wait (as the runtime does on every turn's start).
    wake.turnStarted(session.id);
    expect(wakeOf()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(24 * 3600_000);
    expect(sent).toHaveLength(1);
  });

  it("does not go on when the person turned it off, nor without a reset time", async () => {
    wake.limitHit(session.id, RESET, "q");
    expect(wake.setChoice(session.id, { autoContinue: false }).wake?.limit?.autoContinue).toBe(false);
    await vi.advanceTimersByTimeAsync(5 * 3600_000);
    expect(sent).toEqual([]);
    // The choice is kept for the session's next limit, which has no time.
    wake.turnStarted(session.id);
    wake.limitHit(session.id, null, "q");
    expect(wakeOf()?.limit).toEqual({ resetsAt: null, message: "q", autoContinue: false });
    wake.setChoice(session.id, { autoContinue: true });
    await vi.advanceTimersByTimeAsync(24 * 3600_000);
    expect(sent).toEqual([]);
    // 停止: the wait is dropped.
    expect(wake.setChoice(session.id, { stopLoop: true }).wake).toBeUndefined();
  });

  it("leaves a session the person went on with alone, and does not spin when the quota runs out again", async () => {
    wake.limitHit(session.id, RESET, "q");
    busy = true;
    await vi.advanceTimersByTimeAsync(Date.parse(RESET) - T0.getTime() + AGY_LIMIT_GRACE_MS);
    expect(sent).toEqual([]);
    busy = false;
    // That turn ran out again with a reset already past (agy's delay off): Studio's next message waits WAKE_MIN_GAP_MS
    // after its last one.
    wake.limitHit(session.id, new Date(Date.now() - 1000).toISOString(), "q");
    await vi.advanceTimersByTimeAsync(AGY_LIMIT_GRACE_MS);
    expect(sent).toHaveLength(1);
    const first = sent[0]!.at;
    wake.turnStarted(session.id);
    wake.limitHit(session.id, new Date(Date.now() - 1000).toISOString(), "q");
    await vi.advanceTimersByTimeAsync(first + WAKE_MIN_GAP_MS - 1 - Date.now());
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.at - first).toBe(WAKE_MIN_GAP_MS);
  });

  it("is armed again for a wait it finds (a Host restart), skips an archived session, and says when it could not go on", async () => {
    wake.limitHit(session.id, RESET, "q");
    wake.shutdown();
    // A new Host: its runtime arms the waits it finds.
    wake = make();
    sendFails = true;
    wake.arm(session.id);
    await vi.advanceTimersByTimeAsync(Date.parse(RESET) - T0.getTime() + AGY_LIMIT_GRACE_MS);
    expect(notices).toEqual(["Studio 没能自动继续这条会话：agy 还没有登录 Google 账号"]);
    store.archiveSubtree(session.id);
    sendFails = false;
    wake.limitHit(session.id, new Date(Date.now() + 1000).toISOString(), "q");
    await vi.advanceTimersByTimeAsync(WAKE_MIN_GAP_MS + AGY_LIMIT_GRACE_MS);
    expect(sent).toEqual([]);
  });
});
