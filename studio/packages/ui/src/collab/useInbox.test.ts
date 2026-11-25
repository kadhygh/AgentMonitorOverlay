import { describe, expect, it } from "vitest";
import { exampleSessions, exampleTasks, type HostEvent, type MailMessage } from "@amo-studio/protocol";
import { mailByTask, touchesPending } from "./useInbox.js";

// 2026-11-25: a card counted mail for a session that was archived, which the task page shows nowhere.
describe("mailByTask", () => {
  const live = { ...exampleSessions[0]!, id: "s-live", taskId: "t1", archivedAt: null };
  const put = { ...exampleSessions[0]!, id: "s-put", taskId: "t1", archivedAt: "2026-11-25T00:00:00Z" };
  const mail = (to: MailMessage["to"], over: Partial<MailMessage> = {}): MailMessage => ({ id: "m", fromSessionId: "s-other", fromTaskId: null, fromTopicId: null, to, text: "x", state: "unread", createdAt: "2026-11-25T00:00:00Z", handledAt: null, ...over });

  it("counts a task's mail and its live sessions'; not an archived or missing session's, nor the person's own", () => {
    const counts = mailByTask(
      [
        mail({ kind: "task", taskId: "t1" }),
        mail({ kind: "session", sessionId: "s-live" }),
        mail({ kind: "session", sessionId: "s-put" }),
        mail({ kind: "session", sessionId: "s-gone" }),
        mail({ kind: "session", sessionId: "s-live" }, { fromSessionId: null }),
      ],
      [live, put],
    );
    expect([...counts]).toEqual([["t1", 2]]);
  });
});

// The messages waiting to be let in leave out those whose recipient is archived (host features/collab/matters.ts pendingView): the task page and Focus read
// the list again after what can archive or restore one.
describe("touchesPending", () => {
  const session = (over: Partial<(typeof exampleSessions)[number]>): HostEvent => ({ seq: 1, type: "session.upserted", session: { ...exampleSessions[0]!, ...over } });

  it("reads again when a task changes, or a session that is not in a turn (archived, restored)", () => {
    expect(touchesPending({ seq: 1, type: "task.upserted", task: exampleTasks[0]! })).toBe(true);
    expect(touchesPending(session({ status: "idle", archivedAt: "2026-11-25T00:00:00Z" }))).toBe(true);
    expect(touchesPending(session({ status: "idle", archivedAt: null }))).toBe(true);
  });

  it("not for every update of a running session", () => {
    expect(touchesPending(session({ status: "running" }))).toBe(false);
    expect(touchesPending({ seq: 1, type: "item.delta", sessionId: "s", itemId: "i", append: "x" })).toBe(false);
  });
});
