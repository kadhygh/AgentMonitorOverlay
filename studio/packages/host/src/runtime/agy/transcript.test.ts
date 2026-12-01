import { describe, expect, it } from "vitest";
import { BACKGROUND_WORKFLOW, describeAcpTool } from "./transcript.js";

// agy's background tools by their own names (1.5.20, 2026-12-01; run_workflow seen on this machine, manage_task's
// arguments as its tool schema names them).
describe("describeAcpTool, agy's background tools", () => {
  it("names run_workflow by its description, else its script's file", () => {
    expect(describeAcpTool({ name: "run_workflow", kind: "other", title: "Run run_workflow", rawInput: { Description: "probe", Script: "phase('x')" } }, undefined)).toMatchObject({ name: BACKGROUND_WORKFLOW, kind: "other", summary: "probe" });
    expect(describeAcpTool({ kind: "other", title: "Run run_workflow", rawInput: { ScriptPath: "C:/w/flows/review.py" } }, undefined)).toMatchObject({ name: BACKGROUND_WORKFLOW, summary: "review.py" });
    expect(describeAcpTool({ name: "run_workflow", rawInput: {} }, undefined).summary).toBe("运行工作流脚本");
  });

  it("says what manage_task does to which task", () => {
    expect(describeAcpTool({ name: "manage_task", rawInput: { Action: "kill", TaskId: "conv-1/task-7" } }, undefined)).toMatchObject({ name: "后台任务", summary: "停止 task-7" });
    expect(describeAcpTool({ title: "Run manage_task", rawInput: { Action: "list" } }, undefined).summary).toBe("列出");
    expect(describeAcpTool({ name: "manage_task" }, undefined).summary).toBe("管理后台任务");
  });
});
