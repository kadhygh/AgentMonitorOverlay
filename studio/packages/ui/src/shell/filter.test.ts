import { describe, expect, it } from "vitest";
import type { Session, Task } from "@amo-studio/protocol";
import { addChip, chipLabel, filterTasks, lastActivity, listStatus, parseQuery, sameFilter, scopeOfChips, suggest, tierOf, toggleChip, type FilterWorld } from "./filter.js";

const task = (id: string, title: string, over: Partial<Task> = {}): Task =>
  ({ id, title, workspaceId: "w1", topicId: null, column: "doing", createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z", archivedAt: null, ...over }) as Task;
const session = (id: string, title: string, over: Partial<Session> = {}): Session =>
  ({ id, title, taskId: "t1", topicId: null, parentId: null, kind: "main", status: "idle", workspaceId: "w1", archivedAt: null, updatedAt: "2026-11-01T00:00:00.000Z", ...over }) as Session;

const world: FilterWorld = {
  workspaces: [
    { id: "w1", name: "survivor_io", path: "G:\\PROJECT\\survivor_io", archivedAt: null },
    { id: "w2", name: "Block", path: "G:\\PROJECT\\Block", archivedAt: null },
    { id: "wc", name: "公共", path: "C:\\amo\\common", builtin: "common", archivedAt: null },
  ] as never,
  topics: [{ id: "tp", title: "热更", archivedAt: null }] as never,
  projectGroups: [{ id: "g1", name: "游戏", description: "", workspaceIds: ["w1", "w2"] }],
  tasks: [],
  sessions: [
    session("s1", "检查正式桶", { status: "running" }),
    session("s2", "看日志"),
    session("s3", "等批准", { taskId: "t3", status: "awaiting-approval" }),
    session("s4", "旧的", { taskId: "t4", archivedAt: "2026-11-02T00:00:00.000Z" }),
  ],
};
const tasks = [
  task("t1", "热更排查", { topicId: "tp" }),
  task("t2", "砖块关卡", { workspaceId: "w2" }),
  task("t3", "关卡数值", { workspaceId: "w2" }),
  task("t4", "随手问一句", { workspaceId: "wc" }),
];
world.tasks = tasks;
const ids = (chips: Parameters<typeof filterTasks>[2], text: string) => filterTasks(tasks, world, chips, text).map((h) => h.task.id);

describe("任务列表的筛选", () => {
  it("gives each task a mark: waiting, running, never started, stopped", () => {
    expect(tasks.map((t) => listStatus(t, world.sessions))).toEqual(["running", "todo", "waiting", "idle"]);
    expect(listStatus(tasks[0]!, world.sessions, 1)).toBe("waiting");
  });

  it("sorts by the latest of the task and its sessions, tiers by the calendar", () => {
    expect(lastActivity(task("t9", "x"), [session("a", "", { taskId: "t9", updatedAt: "2026-11-05T00:00:00.000Z" })])).toBe("2026-11-05T00:00:00.000Z");
    const now = new Date(2026, 11, 1, 9, 0);
    expect(tierOf(new Date(2026, 11, 1, 0, 1).toISOString(), now)).toBe("today");
    expect(tierOf(new Date(2026, 10, 30, 23, 59).toISOString(), now)).toBe("recent");
    expect(tierOf(new Date(2026, 10, 28, 0, 0).toISOString(), now)).toBe("recent");
    expect(tierOf(new Date(2026, 10, 27, 23, 0).toISOString(), now)).toBe("older");
  });

  it("reads the typed words", () => {
    expect(parseQuery(" 热更|关卡  !日志 p:block G:\\PROJECT ！s:在跑|等你 t: ")).toEqual([
      { field: "any", neg: false, alts: ["热更", "关卡"] },
      { field: "any", neg: true, alts: ["日志"] },
      { field: "project", neg: false, alts: ["block"] },
      { field: "path", neg: false, alts: ["g:\\project"] },
      { field: "status", neg: true, alts: ["在跑", "等你"], statuses: ["running", "waiting"] },
    ]);
  });

  it("finds by the task, its sessions, project, path, group and topic; every word, | either, ! not", () => {
    expect(ids([], "热更")).toEqual(["t1"]);
    expect(ids([], "关卡")).toEqual(["t2", "t3"]);
    expect(ids([], "关卡 数值")).toEqual(["t3"]);
    expect(ids([], "排查|砖块")).toEqual(["t1", "t2"]);
    expect(ids([], "游戏 !block")).toEqual(["t1"]);
    expect(ids([], "G:/project/BLOCK")).toEqual(["t2", "t3"]);
    expect(ids([], "c:\\amo")).toEqual(["t4"]);
    expect(ids([], "p:survivor")).toEqual(["t1"]);
    expect(ids([], "t:无 !p:公共")).toEqual(["t2", "t3", "t4"]);
    expect(ids([], "专题：热更")).toEqual(["t1"]);
    expect(ids([], "s:在跑|待办")).toEqual(["t1", "t2"]);
    expect(ids([], "s:乱写")).toEqual([]);
  });

  it("names the sessions found by their own name, not the ones of a task found by its title", () => {
    const hit = filterTasks(tasks, world, [], "日志");
    expect(hit.map((h) => [h.task.id, h.sessions.map((s) => s.id)])).toEqual([["t1", ["s2"]]]);
    expect(filterTasks(tasks, world, [], "热更")[0]!.sessions).toEqual([]);
    // An archived session is found too (the archived panel lists them under their task).
    expect(ids([], "旧的")).toEqual(["t4"]);
  });

  it("takes chips: either within a kind, all kinds, neg leaves out", () => {
    expect(ids([{ kind: "workspace", value: "w1" }, { kind: "workspace", value: "w2" }], "")).toEqual(["t1", "t2", "t3"]);
    expect(ids([{ kind: "group", value: "g1" }, { kind: "status", value: "waiting" }], "")).toEqual(["t3"]);
    expect(ids([{ kind: "topic", value: "none" }, { kind: "workspace", value: "w2", neg: true }], "")).toEqual(["t4"]);
    expect(ids([{ kind: "topic", value: "tp" }], "检查")).toEqual(["t1"]);
  });

  it("suggests projects with their path, groups, topics and statuses", () => {
    expect(suggest("bl", world).map((s) => [s.label, s.detail])).toEqual([["Block", "G:\\PROJECT\\Block"]]);
    expect(suggest("G:/PROJECT/s", world).map((s) => s.label)).toEqual(["survivor_io"]);
    expect(suggest("!游", world)[0]).toMatchObject({ chip: { kind: "group", value: "g1", neg: true } });
    expect(suggest("s:", world).map((s) => s.label)).toEqual(["● 在跑", "! 等你", "○ 停着", "◌ 待办"]);
    expect(suggest("热", world, [{ kind: "topic", value: "tp" }])).toEqual([]);
    // The common space is not a project to pick.
    expect(suggest("公共", world)).toEqual([]);
    expect(suggest("", world)).toEqual([]);
  });

  it("adds, flips and toggles chips, says them, and knows a filter of one place", () => {
    const one = addChip([], { kind: "workspace", value: "w1" });
    expect(addChip(one, { kind: "workspace", value: "w1", neg: true })).toEqual([{ kind: "workspace", value: "w1", neg: true }]);
    expect(toggleChip(toggleChip([], { kind: "status", value: "running" }), { kind: "status", value: "running" })).toEqual([]);
    expect(chipLabel({ kind: "status", value: "waiting" }, world)).toBe("状态：! 等你");
    expect(chipLabel({ kind: "workspace", value: "w2", neg: true }, world)).toBe("不要 项目：Block");
    expect(scopeOfChips(one, "")).toEqual({ kind: "workspace", id: "w1" });
    expect(scopeOfChips(one, "热更")).toEqual({ kind: "all" });
    expect(sameFilter({ chips: [{ kind: "status", value: "idle" }, ...one], text: " a  b" }, { chips: [...one, { kind: "status", value: "idle" }], text: "a b" })).toBe(true);
  });
});
