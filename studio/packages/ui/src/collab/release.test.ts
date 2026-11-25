import { describe, expect, it, vi } from "vitest";
import { exampleSessions, exampleTasks, type MailMessage, type ModelProfile, type Session, type Task } from "@amo-studio/protocol";
import { letIn, mailTarget, releaseOf, type ReleaseState } from "./release.js";
import * as client from "../host/client.js";

// 等放行的留言 (2026-11-25, plans/mail-release.md): which of the two cases it is (the session says 先问, or there is none),
// where 送进去 puts it, and what 「开一个会话送进去」 does.

const session = (over: Partial<Session>): Session => ({ ...exampleSessions[0]!, id: "s", taskId: "t1", topicId: null, kind: "main", archivedAt: null, writer: "workbench", profileId: "p-a", updatedAt: "2026-11-25T00:00:00Z", ...over });
const task = (over: Partial<Task> = {}): Task => ({ ...exampleTasks[0]!, id: "t1", ...over });
const profile = (id: string, over: Partial<ModelProfile> = {}): ModelProfile => ({ id, label: id.toUpperCase(), runtime: "claude", ...over }) as ModelProfile;
const mail = (to: MailMessage["to"], over: Partial<MailMessage> = {}): MailMessage => ({ id: "m1", fromSessionId: "s-from", fromTaskId: "t2", fromTopicId: null, to, text: "接口改好了", state: "unread", createdAt: "2026-11-25T00:00:00Z", handledAt: null, ask: true, ...over });
const toTask = { kind: "task", taskId: "t1" } as const;
const state = (over: Partial<ReleaseState> = {}): ReleaseState => ({ sessions: [], tasks: [task()], profiles: [profile("p-a"), profile("p-b")], ...over });

describe("mailTarget", () => {
  it("is a task's latest main session that is not archived or in a terminal; a topic's own, not its tasks'", () => {
    const sessions = [
      session({ id: "old", updatedAt: "2026-11-20T00:00:00Z" }),
      session({ id: "new", updatedAt: "2026-11-24T00:00:00Z" }),
      session({ id: "put", updatedAt: "2026-11-25T00:00:00Z", archivedAt: "2026-11-25T00:00:00Z" }),
      session({ id: "term", updatedAt: "2026-11-25T00:00:00Z", writer: "terminal-handoff" }),
      session({ id: "agent", updatedAt: "2026-11-25T00:00:00Z", kind: "sub" }),
      session({ id: "topic-task", topicId: "tp", updatedAt: "2026-11-26T00:00:00Z", taskId: "t9" }),
      session({ id: "topic-own", topicId: "tp", taskId: null }),
    ];
    expect(mailTarget(sessions, toTask)?.id).toBe("new");
    expect(mailTarget(sessions, { kind: "topic", topicId: "tp" })?.id).toBe("topic-own");
    expect(mailTarget(sessions, { kind: "session", sessionId: "old" })?.id).toBe("old");
    expect(mailTarget(sessions, { kind: "session", sessionId: "put" })).toBeNull();
  });
});

describe("releaseOf", () => {
  it("says the session asks first, or that it was held when it no longer does, or that it did not go in", () => {
    const asking = state({ sessions: [session({ id: "a", askFirst: true })] });
    expect(releaseOf(asking, mail(toTask))).toMatchObject({ why: "对方设了先问", button: "送进去", target: { id: "a" } });
    const open = state({ sessions: [session({ id: "a" })] });
    expect(releaseOf(open, mail(toTask))).toMatchObject({ why: "发来时要你放行", button: "送进去" });
    expect(releaseOf(open, mail(toTask, { ask: false }))).toMatchObject({ why: "没有自己送进对话", button: "送进去" });
  });

  it("takes the session in front on the task page", () => {
    const two = state({ sessions: [session({ id: "front", updatedAt: "2026-11-01T00:00:00Z" }), session({ id: "latest", askFirst: true })] });
    expect(releaseOf(two, mail(toTask), "front").target?.id).toBe("front");
    expect(releaseOf(two, mail(toTask)).target?.id).toBe("latest");
  });

  it("with no session: opens one on the sender's model, or the default one", () => {
    const from = session({ id: "s-from", taskId: "t2", profileId: "p-b" });
    expect(releaseOf(state({ sessions: [from] }), mail(toTask))).toMatchObject({ why: "没有会话可送", button: "开一个会话送进去", opens: { profile: { id: "p-b" } } });
    const hidden = state({ sessions: [from], profiles: [profile("p-a"), profile("p-b", { hidden: true })] });
    expect(releaseOf(hidden, mail(toTask)).opens?.profile?.id).toBe("p-a");
  });

  it("a 传话 with no session is delivered: the Host opens one", () => {
    expect(releaseOf(state({ profiles: [] }), mail(toTask, { relayId: "r1" }))).toMatchObject({ button: "开一个会话送进去", opens: { profile: null } });
  });

  it("can only be dropped for a copy of another computer's task, or with no model", () => {
    const copy = state({ tasks: [task({ remote: { name: "A 台式机" } as Task["remote"] })] });
    expect(releaseOf(copy, mail(toTask)).button).toBeNull();
    expect(releaseOf(state({ profiles: [] }), mail(toTask)).button).toBeNull();
  });
});

describe("letIn", () => {
  const link = { url: "http://x", token: "t" };
  const calls = () => {
    const seen: unknown[][] = [];
    vi.spyOn(client, "call").mockImplementation((async (_link: unknown, route: string, params: unknown, body: unknown) => {
      seen.push([route, params, body]);
      return { id: "s-new" };
    }) as typeof client.call);
    return seen;
  };

  it("forwards to the session there is, and to a new one when there is none", async () => {
    const seen = calls();
    await letIn(link, state({ sessions: [session({ id: "a", askFirst: true })] }), mail(toTask));
    expect(seen).toEqual([["POST /api/mail/:id/forward", { id: "m1" }, {}]]);
    seen.length = 0;
    await letIn(link, state(), mail(toTask));
    expect(seen).toEqual([
      ["POST /api/tasks/:id/sessions", { id: "t1" }, { profileId: "p-a" }],
      ["POST /api/mail/:id/forward", { id: "m1" }, { sessionId: "s-new" }],
    ]);
    seen.length = 0;
    await letIn(link, state(), mail({ kind: "topic", topicId: "tp" }));
    expect(seen[0]).toEqual(["POST /api/topics/:id/sessions", { id: "tp" }, { profileId: "p-a" }]);
    vi.restoreAllMocks();
  });

  it("delivers a 传话 through its relay", async () => {
    const seen = calls();
    await letIn(link, state(), mail(toTask, { relayId: "r1" }));
    expect(seen).toEqual([["POST /api/relays/:id/deliver", { id: "r1" }, undefined]]);
    vi.restoreAllMocks();
  });
});
