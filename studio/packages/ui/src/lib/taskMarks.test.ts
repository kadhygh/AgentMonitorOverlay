import { describe, expect, it } from "vitest";
import type { DutyItem, Task } from "@amo-studio/protocol";
import { TASK_MARKS, taskMarks } from "./taskMarks.js";

// 任务标记 (2026-12-01): one list decides which marks a task shows and in what order; several at once.

const task = (extra: Partial<Task> = {}): Task => ({ id: "task_1", title: "任务", workspaceId: "ws", topicId: null, column: "doing", createdAt: "", updatedAt: "", archivedAt: null, ...extra });
const remote = (state: "active" | "revoked" = "active"): Task["remote"] => ({ account: "杨博番", device: "d_a", name: "杨博番的电脑", state, profiles: [], allowed: [], grantedAt: "" });
const duty = { id: "duty_1", title: "问题页值守", enabled: true } as DutyItem;
const ids = (f: Parameters<typeof taskMarks>[0]) => taskMarks(f).map((m) => m.id);

describe("task marks", () => {
  it("an ordinary task has none", () => {
    expect(ids({ task: task(), duty: [] })).toEqual([]);
  });

  it("shows several, always in the list's order", () => {
    expect(ids({ task: task({ lead: true }), duty: [] })).toEqual(["lead"]);
    expect(ids({ task: task({ lead: true, remote: remote() }), duty: [] })).toEqual(["lead", "remote"]);
    expect(ids({ task: task({ remote: remote(), lead: true }), duty: [duty] })).toEqual(["lead", "remote", "duty"]);
    expect(TASK_MARKS.map((m) => m.id)).toEqual(["desk", "lead", "remote", "duty"]);
  });

  it("远程 carries its computer, says where it runs, and greys while it cannot be reached", () => {
    const m = TASK_MARKS.find((x) => x.id === "remote")!;
    const f = { task: task({ remote: remote() }), duty: [] };
    expect(m.detail?.(f)).toBe("杨博番的电脑");
    expect(m.title(f)).toContain("在「杨博番的电脑」上运行");
    expect(m.off?.(f)).toBe(false);
    expect(m.off?.({ ...f, copy: { state: "offline", name: "杨博番的电脑", label: "杨博番的电脑 离线", blocked: "" } })).toBe(true);
    expect(m.title({ ...f, copy: { state: "offline", name: "杨博番的电脑", label: "杨博番的电脑 离线", blocked: "" } })).toContain("现在：杨博番的电脑 离线");
    expect(m.off?.({ task: task({ remote: remote("revoked") }), duty: [] })).toBe(true);
  });

  it("工作台 (测试功能, 2026-12-02) only where the place says the task is the 工作台主控's, first", () => {
    expect(ids({ task: task({ lead: true }), duty: [], desk: true })).toEqual(["desk", "lead"]);
    expect(ids({ task: task(), duty: [], desk: false })).toEqual([]);
  });

  it("值守 names its items on hover", () => {
    const m = TASK_MARKS.find((x) => x.id === "duty")!;
    expect(m.title({ task: task(), duty: [duty] })).toContain("问题页值守");
  });
});
