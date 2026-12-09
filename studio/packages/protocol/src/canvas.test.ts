import { describe, expect, it } from "vitest";
import { canvasOutline, emptyCanvas, findCycle, pruneLinks, validateCanvas, wouldCycle } from "./canvas.js";
import type { CanvasDoc, Task, Topic } from "./entities.js";
import { exampleSessions, exampleTasks, exampleWorkspaces } from "./examples.js";

const TASKS = new Set(exampleTasks.map((t) => t.id));

function doc(over: Partial<CanvasDoc> = {}): CanvasDoc {
  return {
    ...emptyCanvas(),
    groups: [{ id: "g1", title: "导入", workspaceId: "ws-alpha", rect: { x: 0, y: 0, w: 400, h: 300 } }],
    nodes: [
      { id: "n1", kind: "task", taskId: "task-1", groupId: "g1", pos: { x: 20, y: 40 } },
      { id: "n2", kind: "note", text: "先问策划", groupId: "g1", pos: { x: 20, y: 160 } },
      { id: "n3", kind: "note", text: "零散想法", groupId: null, pos: { x: 600, y: 40 } },
    ],
    edges: [{ id: "e1", kind: "depends", from: "task-2", to: "task-1" }],
    ...over,
  };
}

describe("validateCanvas", () => {
  it("accepts a well-formed canvas", () => {
    expect(validateCanvas(doc(), TASKS)).toEqual([]);
  });

  it("reports missing references, duplicates and bad geometry", () => {
    const errors = validateCanvas(
      doc({
        groups: [{ id: "g1", title: "x", workspaceId: null, rect: { x: 0, y: 0, w: 0, h: 10 } }],
        nodes: [
          { id: "n1", kind: "task", taskId: "nope", groupId: "g-missing", pos: { x: 0, y: 0 } },
          { id: "n1", kind: "note", text: "dup id", groupId: null, pos: { x: Number.NaN, y: 0 } },
        ],
        edges: [{ id: "e1", kind: "depends", from: "task-1", to: "task-1" }],
      }),
      TASKS,
    );
    expect(errors.join("\n")).toMatch(/invalid rect/);
    expect(errors.join("\n")).toMatch(/missing task nope/);
    expect(errors.join("\n")).toMatch(/missing group g-missing/);
    expect(errors.join("\n")).toMatch(/duplicate id n1/);
    expect(errors.join("\n")).toMatch(/invalid position/);
    expect(errors.join("\n")).toMatch(/to itself/);
  });

  it("refuses a task placed twice and dependency cycles", () => {
    const twice = doc({ nodes: [...doc().nodes, { id: "n4", kind: "task", taskId: "task-1", groupId: null, pos: { x: 0, y: 0 } }] });
    expect(validateCanvas(twice, TASKS).join()).toMatch(/placed twice/);
    const cyclic = doc({ edges: [...doc().edges, { id: "e2", kind: "depends", from: "task-1", to: "task-2" }] });
    expect(validateCanvas(cyclic, TASKS).join()).toMatch(/cycle/);
  });

  it("keeps the size a card was dragged to, and refuses a broken one (2026-10-29)", () => {
    const sized = (size: unknown) => doc({ nodes: doc().nodes.map((n) => (n.id === "n2" ? ({ ...n, size } as typeof n) : n)) });
    expect(validateCanvas(sized({ w: 260, h: 140 }), TASKS)).toEqual([]);
    for (const bad of [{ w: 0, h: 50 }, { w: 100, h: Number.NaN }, { w: 100 }, null, { w: 100, h: 99999 }]) expect(validateCanvas(sized(bad), TASKS).join()).toMatch(/n2 has an invalid size/);
  });
});

describe("reference cards", () => {
  const ref = (id: string, taskId: string, groupId: string | null = null) => ({ id, kind: "ref" as const, taskId, groupId, pos: { x: 0, y: 400 } });

  it("may point at any task of another topic, even one that is gone, but not at this topic's own tasks", () => {
    const own = new Set(["task-1"]);
    expect(validateCanvas(doc({ nodes: [...doc().nodes, ref("r1", "task-2", "g1"), ref("r2", "gone-task")], edges: [] }), own)).toEqual([]);
    expect(validateCanvas(doc({ nodes: [...doc().nodes, ref("r1", "task-1")] }), own).join()).toMatch(/of this topic/);
    expect(validateCanvas(doc({ nodes: [ref("r1", "task-2"), ref("r2", "task-2")] }), own).join()).toMatch(/referenced twice/);
    expect(validateCanvas(doc({ nodes: [ref("r1", "")] }), own).join()).toMatch(/has no task/);
    expect(validateCanvas(doc({ nodes: [ref("r1", "task-2", "g-missing")] }), own).join()).toMatch(/missing group/);
  });

  it("lists references with their own topic and project, and says when the task is gone", () => {
    const topics: Topic[] = [{ id: "tp-b", title: "配置", workspaceIds: [], createdAt: "", updatedAt: "", archivedAt: null }];
    const all: Task[] = [
      exampleTasks[0]!,
      { ...exampleTasks[1]!, topicId: "tp-b" },
      { ...exampleTasks[1]!, id: "task-old", title: "旧任务", archivedAt: "2026-10-01T00:00:00.000Z" },
    ];
    const canvas = doc({ nodes: [...doc().nodes, ref("r1", "task-2", "g1"), ref("r2", "task-old"), ref("r3", "nope")], edges: [] });
    const { outline, json } = canvasOutline(canvas, [exampleTasks[0]!], exampleWorkspaces, exampleSessions, { tasks: all, topics });
    expect(json.groups[0]!.refs).toEqual([{ taskId: "task-2", title: "Align config keys", topic: "配置", workspace: "beta", column: "todo", status: null, gone: null }]);
    expect(json.ungrouped.refs.map((r) => [r.taskId, r.title, r.gone])).toEqual([
      ["task-old", "任务已归档", "archived"],
      ["nope", "任务不存在", "missing"],
    ]);
    // A reference is not one of the topic's tasks: not "unplaced", not in the group's tasks.
    expect(json.unplaced).toEqual([]);
    expect(json.groups[0]!.tasks.map((t) => t.id)).toEqual(["task-1"]);
    expect(outline).toContain("  - 引用：Align config keys（专题 配置 / 项目 beta · todo）");
    expect(outline).toContain("  - 引用：任务已归档（task-old）");
  });
});

describe("findCycle / wouldCycle", () => {
  it("finds the cycle path", () => {
    expect(findCycle([{ from: "a", to: "b" }, { from: "b", to: "c" }])).toBeNull();
    expect(findCycle([{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "a" }])).toEqual(["a", "b", "c", "a"]);
  });

  it("tells the UI whether a new dependency is allowed", () => {
    const edges = [{ from: "a", to: "b" }];
    expect(wouldCycle(edges, "b", "c")).toBe(false);
    expect(wouldCycle(edges, "b", "a")).toBe(true);
    expect(wouldCycle(edges, "a", "a")).toBe(true);
  });
});

describe("canvasOutline", () => {
  it("describes structure without coordinates", () => {
    const { outline, json } = canvasOutline(doc(), exampleTasks, exampleWorkspaces, exampleSessions);
    expect(json.groups).toEqual([
      {
        id: "g1",
        title: "导入",
        workspace: "alpha",
        tasks: [{ id: "task-1", title: "Add retry to the importer", column: "doing", status: "awaiting-approval", workspace: "alpha", dependsOn: ["task-2"] }],
        refs: [],
        notes: [{ id: "n2", text: "先问策划" }],
        items: [],
        squads: [],
      },
    ]);
    expect(json.ungrouped).toEqual({ tasks: [], refs: [], notes: [{ id: "n3", text: "零散想法" }], items: [], squads: [] });
    expect(json.unplaced.map((t) => [t.id, t.workspace])).toEqual([["task-2", "beta"]]);
    expect(json.dependencies).toEqual([{ from: "task-2", to: "task-1" }]);
    expect(outline).toContain("分组「导入」（工作区 alpha）");
    expect(outline).toContain("Add retry to the importer（doing · awaiting-approval · alpha）；依赖：Align config keys");
    expect(outline).toContain("便签：先问策划");
    expect(outline).toContain("还没放到画布上的任务");
    expect(JSON.stringify(json)).not.toMatch(/"x"|"pos"|"rect"/);
  });

  it("carries the tasks' descriptions and the colour marks (2026-10-17)", () => {
    const marked = doc();
    marked.groups[0]!.color = "blue";
    marked.nodes = marked.nodes.map((n) => (n.kind === "task" ? { ...n, color: "red" } : n.id === "n3" ? { ...n, color: "green" } : n));
    const tasks = exampleTasks.map((t) => (t.id === "task-1" ? { ...t, description: "导入失败时\n重试三次" } : t));
    const { outline, json } = canvasOutline(marked, tasks, exampleWorkspaces, exampleSessions);
    expect(json.groups[0]).toMatchObject({ color: "blue", tasks: [{ id: "task-1", color: "red", description: "导入失败时\n重试三次" }] });
    expect(json.ungrouped.notes).toEqual([{ id: "n3", text: "零散想法", color: "green" }]);
    expect(outline).toContain("【蓝】分组「导入」");
    expect(outline).toContain("- 【红】Add retry to the importer");
    expect(outline).toContain("说明：导入失败时 重试三次");
    expect(outline).toContain("【绿】便签：零散想法");
  });

  it("refuses a colour it does not know", () => {
    const bad = doc();
    (bad.nodes[0] as { color?: string }).color = "purple";
    expect(validateCanvas(bad, new Set(exampleTasks.map((t) => t.id)))).toEqual([expect.stringContaining("unknown colour purple")]);
  });
});

describe("连线 (2026-10-19)", () => {
  const line = (id: string, from: string, to: string, label?: string) => ({ id, from, fromSide: "right" as const, to, toSide: "left" as const, ...(label ? { label } : {}) });

  it("connects two cards on the canvas, side to side, with a short label", () => {
    expect(validateCanvas(doc({ links: [line("l1", "n1", "n3", "先问清楚"), line("l2", "n2", "n1")] }), TASKS)).toEqual([]);
    expect(validateCanvas(doc({ links: [line("l1", "n1", "gone")] }), TASKS).join()).toMatch(/two cards/);
    expect(validateCanvas(doc({ links: [line("l1", "n1", "n1")] }), TASKS).join()).toMatch(/itself/);
    expect(validateCanvas(doc({ links: [{ ...line("l1", "n1", "n2"), toSide: "middle" as never }] }), TASKS).join()).toMatch(/side/);
    expect(validateCanvas(doc({ links: [line("l1", "n1", "n2", "x".repeat(201))] }), TASKS).join()).toMatch(/label/);
    expect(validateCanvas(doc({ links: [line("n1", "n2", "n3")] }), TASKS).join()).toMatch(/duplicate id/);
    // Lines may go round (they are not dependencies).
    expect(validateCanvas(doc({ links: [line("l1", "n1", "n2"), line("l2", "n2", "n1")] }), TASKS)).toEqual([]);
  });

  it("drops lines whose card is gone", () => {
    const d = doc({ links: [line("l1", "n1", "n3"), line("l2", "n2", "gone")] });
    expect(pruneLinks(d).links!.map((l) => l.id)).toEqual(["l1"]);
    const kept = doc({ links: [line("l1", "n1", "n3")] });
    expect(pruneLinks(kept)).toBe(kept);
  });

  it("tells agents what each line joins and what it says", () => {
    const { outline, json } = canvasOutline(doc({ links: [line("l1", "n1", "n3", "先问清楚"), line("l2", "n2", "gone")] }), exampleTasks, exampleWorkspaces, exampleSessions);
    const title = exampleTasks.find((t) => t.id === "task-1")!.title;
    expect(json.links).toEqual([{ from: `「${title}」`, to: "便签「零散想法」", label: "先问清楚" }]);
    expect(outline).toContain(`连线\n  - 「${title}」 → 便签「零散想法」：先问清楚`);
  });
});

describe("小队卡片 (R5-10)", () => {
  const withSquad = (): CanvasDoc => ({ ...emptyCanvas("t"), nodes: [{ id: "s1", kind: "squad", squadId: "sq1", groupId: null, pos: { x: 0, y: 0 }, color: "blue" }] });
  it("takes one card of a 小队 that is in the topic", () => {
    expect(validateCanvas(withSquad(), TASKS, new Set(["sq1"]))).toEqual([]);
    expect(validateCanvas(withSquad(), TASKS).join()).toMatch(/not in this topic/);
    const twice = withSquad();
    twice.nodes.push({ ...twice.nodes[0]!, id: "s2" });
    expect(validateCanvas(twice, TASKS, new Set(["sq1"])).join()).toMatch(/placed twice/);
  });
  it("says what it is in the outline, and names it for lines and bubbles", () => {
    const doc = withSquad();
    doc.nodes.push({ id: "n9", kind: "note", text: "看这里", groupId: null, pos: { x: 0, y: 300 } });
    doc.links = [{ id: "l1", from: "s1", fromSide: "right", to: "n9", toSide: "left" }];
    const squads = [{ squadId: "sq1", name: "AMO 维护", lead: "领队", members: 2, archived: false }];
    const { outline, json } = canvasOutline(doc, [], [], [], { tasks: [], topics: [], squads });
    expect(json.ungrouped.squads).toEqual([{ ...squads[0], color: "blue" }]);
    expect(outline).toContain("【蓝】小队：AMO 维护（领队 领队 · 2 个队员；sq1）");
    expect(json.links).toEqual([{ from: "小队「AMO 维护」", to: "便签「看这里」" }]);
    expect(canvasOutline(doc, [], [], [], { tasks: [], topics: [], squads: [{ ...squads[0]!, archived: true }] }).outline).toContain("小队：AMO 维护（已归档；sq1）");
  });
});
