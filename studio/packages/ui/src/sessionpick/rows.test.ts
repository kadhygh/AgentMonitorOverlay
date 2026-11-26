import { describe, expect, it } from "vitest";
import type { Session, Task, Topic, Workspace } from "@amo-studio/protocol";
import { findSessions, findTasks, sessionRows, taskRows, type PickWorld } from "./rows.js";

// 通用的选会话 (2026-11-26): what the pickers list, and what a search box finds — words, or a pasted reference.

const ws = (id: string, name: string, builtin?: "common") => ({ id, name, path: `G:\\${name}`, archivedAt: null, ...(builtin ? { builtin } : {}) }) as unknown as Workspace;
const task = (id: string, title: string, workspaceId: string, topicId: string | null, updatedAt: string, more: Partial<Task> = {}) => ({ id, title, workspaceId, topicId, updatedAt, archivedAt: null, ...more }) as unknown as Task;
const session = (id: string, taskId: string, title: string, updatedAt: string, more: Partial<Session> = {}) => ({ id, taskId, title, updatedAt, kind: "main", runtime: "claude", writer: "idle", archivedAt: null, ...more }) as unknown as Session;

const world: PickWorld = {
  workspaces: [ws("w1", "game"), ws("w2", "tools"), ws("wc", "公共", "common")],
  topics: [{ id: "p1", title: "射速专题" } as unknown as Topic],
  tasks: [
    task("task-11111111", "射速文档", "w1", "p1", "2026-11-26T01:00:00Z"),
    task("task-22222222", "打包脚本", "w2", null, "2026-11-26T03:00:00Z"),
    task("task-33333333", "旧任务", "w1", null, "2026-11-20T00:00:00Z", { archivedAt: "2026-11-21T00:00:00Z" }),
    task("task-44444444", "远程的", "w1", null, "2026-11-26T04:00:00Z", { remote: { name: "B" } as never }),
    task("task-55555555", "随手记", "wc", null, "2026-11-26T05:00:00Z"),
  ],
  sessions: [
    session("s-aaaaaaaa", "task-11111111", "Gemini 测试主控\n你先开一个协作", "2026-11-26T02:00:00Z"),
    session("s-bbbbbbbb", "task-11111111", "", "2026-11-26T01:30:00Z"),
    session("s-cccccccc", "task-22222222", "改打包", "2026-11-26T03:00:00Z"),
    session("s-dddddddd", "task-22222222", "子 agent", "2026-11-26T06:00:00Z", { kind: "sub" }),
    session("s-eeeeeeee", "task-33333333", "归档任务里的", "2026-11-26T06:00:00Z"),
    session("s-ffffffff", "task-44444444", "远程", "2026-11-26T06:00:00Z", { runtime: "remote" }),
    session("s-gggggggg", "task-22222222", "归档的会话", "2026-11-26T06:00:00Z", { archivedAt: "2026-11-26T06:00:00Z" }),
  ],
};

describe("选会话：列哪些、搜得到哪些", () => {
  const rows = sessionRows(world);

  it("lists main sessions and branches of live local tasks, newest first, names as one line", () => {
    expect(rows.map((r) => r.id)).toEqual(["s-cccccccc", "s-aaaaaaaa", "s-bbbbbbbb"]);
    expect(rows[1]).toMatchObject({ name: "Gemini 测试主控", taskTitle: "射速文档", project: "game", topic: "射速专题" });
    expect(rows[2]!.name).toBe("未命名会话");
  });

  it("words find by 任务名、会话名、项目、专题, every word", () => {
    expect(findSessions(rows, "射速").rows.map((r) => r.id)).toEqual(["s-aaaaaaaa", "s-bbbbbbbb"]);
    expect(findSessions(rows, "gemini").rows.map((r) => r.id)).toEqual(["s-aaaaaaaa"]);
    expect(findSessions(rows, "tools").rows.map((r) => r.id)).toEqual(["s-cccccccc"]);
    expect(findSessions(rows, "射速专题 主控").rows.map((r) => r.id)).toEqual(["s-aaaaaaaa"]);
    expect(findSessions(rows, "  ").rows).toHaveLength(3);
    expect(findSessions(rows, "没有的词").rows).toEqual([]);
  });

  it("a pasted 复制会话引用, its mark, a bare id: that session, picked", () => {
    const line = "Studio 会话「Gemini 测试主控」 studio:d_1:s-aaaaaaaa（任务 task-11111111）";
    expect(findSessions(rows, line)).toMatchObject({ picked: "s-aaaaaaaa", note: "认出了会话引用：「射速文档」里的「Gemini 测试主控」" });
    expect(findSessions(rows, "studio:d_9:s-cccccccc").picked).toBe("s-cccccccc");
    expect(findSessions(rows, "s-bbbbbbbb").rows.map((r) => r.id)).toEqual(["s-bbbbbbbb"]);
    // One that cannot be picked here says why.
    expect(findSessions(rows, "studio:d_1:s-dddddddd")).toMatchObject({ rows: [], picked: null });
    expect(findSessions(rows, "studio:d_1:s-dddddddd").note).toContain("这台电脑上没有能选的会话 s-dddddddd");
  });

  it("a task's number: its sessions, the newest picked", () => {
    expect(findSessions(rows, "任务「射速文档」 task-11111111")).toMatchObject({ picked: "s-aaaaaaaa" });
    expect(findSessions(rows, "task-11111111").rows.map((r) => r.id)).toEqual(["s-aaaaaaaa", "s-bbbbbbbb"]);
    expect(findSessions(rows, "task-11111111").note).toContain("共 2 个");
    expect(findSessions(rows, "task-33333333").rows).toEqual([]);
  });
});

describe("建在哪：已有任务", () => {
  const rows = taskRows(world);

  it("lists live local tasks in a project, newest first", () => {
    expect(rows.map((r) => r.id)).toEqual(["task-22222222", "task-11111111"]);
  });

  it("searches by name, project, topic; a task number or a session reference picks the task", () => {
    expect(findTasks(rows, "game 射速").rows.map((r) => r.id)).toEqual(["task-11111111"]);
    expect(findTasks(rows, "task-22222222")).toMatchObject({ picked: "task-22222222", note: "认出了任务编号：「打包脚本」" });
    expect(findTasks(rows, "studio:d_1:s-aaaaaaaa", world.sessions)).toMatchObject({ picked: "task-11111111" });
    expect(findTasks(rows, "task-55555555").rows).toEqual([]);
  });
});
