import { describe, expect, it } from "vitest";
import type { Session, SessionStatus, Task } from "@amo-studio/protocol";
import { listSessions, replyAt } from "./TaskList.js";

// 任务列表 (2026-12-02, the user: task 里列出的多个 session，不必按照 task 自己的 session list 顺序来展示，而应该按照回复的
// 顺序走): a task's sessions in the list by their last reply, newest first; the task page's order (rank) does not count.

const task = { id: "task_1" } as Task;
const session = (id: string, extra: Partial<Session> & { status?: SessionStatus } = {}): Session =>
  ({ id, taskId: "task_1", kind: "main", archivedAt: null, status: "idle", createdAt: "2026-12-02T08:00:00Z", updatedAt: "2026-12-02T08:00:00Z", endedAt: null, ...extra }) as Session;
const ids = (list: Session[]) => list.map((s) => s.id);

describe("listSessions", () => {
  it("orders by the last reply (endedAt), not by updatedAt or the task page's rank", () => {
    const a = session("a", { rank: 0, endedAt: "2026-12-02T09:00:00Z", updatedAt: "2026-12-02T11:00:00Z" }); // renamed late
    const b = session("b", { rank: 1, endedAt: "2026-12-02T10:30:00Z", updatedAt: "2026-12-02T10:30:00Z" });
    const c = session("c", { rank: 2, endedAt: "2026-12-02T10:00:00Z", updatedAt: "2026-12-02T10:00:00Z" });
    expect(ids(listSessions(task, [a, b, c]))).toEqual(["b", "c", "a"]);
  });

  it("puts sessions in a turn first, newest first among them", () => {
    const done = session("done", { endedAt: "2026-12-02T10:59:00Z", updatedAt: "2026-12-02T10:59:00Z" });
    const running = session("running", { status: "running", endedAt: "2026-12-02T08:00:00Z", updatedAt: "2026-12-02T10:00:00Z" });
    const asking = session("asking", { status: "awaiting-approval", endedAt: null, updatedAt: "2026-12-02T10:10:00Z" });
    expect(ids(listSessions(task, [done, running, asking]))).toEqual(["asking", "running", "done"]);
  });

  it("the filter's hits still come first; archived, other tasks' and non-main sessions stay out", () => {
    const a = session("a", { endedAt: "2026-12-02T10:00:00Z" });
    const b = session("b", { endedAt: "2026-12-02T09:00:00Z" });
    const gone = session("gone", { archivedAt: "2026-12-02T09:30:00Z" });
    const fork = session("fork", { kind: "fork" } as Partial<Session>);
    const other = session("other", { taskId: "task_2" });
    expect(ids(listSessions(task, [a, b, gone, fork, other], [b]))).toEqual(["b", "a"]);
  });
});

describe("replyAt", () => {
  it("a turn never ended: when it was made; an older Host's (no endedAt): updatedAt", () => {
    expect(replyAt(session("new", { endedAt: null, updatedAt: "2026-12-02T09:00:00Z" }))).toBe("2026-12-02T08:00:00Z");
    expect(replyAt(session("old", { endedAt: undefined, updatedAt: "2026-12-02T09:00:00Z" }))).toBe("2026-12-02T09:00:00Z");
    expect(replyAt(session("run", { status: "running", endedAt: "2026-12-02T08:30:00Z", updatedAt: "2026-12-02T09:00:00Z" }))).toBe("2026-12-02T09:00:00Z");
  });
});
