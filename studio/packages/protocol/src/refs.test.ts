import { describe, expect, it } from "vitest";
import { nameLine, pastedRef, refId, sessionRefText, taskRefText, titleFromText } from "./refs.js";

describe("通用的选会话 (2026-11-26): what a pasted line names; names as one line", () => {
  it("a 复制会话引用 line, its mark alone, a bare session id, a task's line or id", () => {
    expect(pastedRef("Studio 会话「射速文档」 studio:d_1a2b:s-99b524f2-aaaa（任务 task-dba55279-bbbb）")).toEqual({ sessionId: "s-99b524f2-aaaa", deviceId: "d_1a2b", taskId: "task-dba55279-bbbb" });
    expect(pastedRef(" studio:d_1:s-1234abcd ")).toEqual({ sessionId: "s-1234abcd", deviceId: "d_1" });
    expect(pastedRef("s-99b524f2-1c2d")).toEqual({ sessionId: "s-99b524f2-1c2d" });
    expect(pastedRef("任务「射速上限可配」 task-dba55279-0000")).toEqual({ taskId: "task-dba55279-0000" });
    expect(pastedRef("task-dba55279")).toEqual({ taskId: "task-dba55279" });
    // Words to search are not a reference; a name in 「」 naming one is not taken.
    expect(pastedRef("射速")).toBeNull();
    expect(pastedRef("s-")).toBeNull();
    expect(pastedRef("Studio 会话「studio:d:s-12345678」")).toBeNull();
  });

  it("a name made from a first message: its first line, cut; shown names keep one line", () => {
    expect(titleFromText("我现在要测试一下 amo中的gemini会话是不是能使用\n你先开一个协作…")).toBe("我现在要测试一下 amo中的gemini会话是不是能使用");
    expect(titleFromText("\n\n  先读   设计文档 \n第二行")).toBe("先读 设计文档");
    expect(titleFromText("字".repeat(80))).toBe(`${"字".repeat(59)}…`);
    expect(titleFromText(" \n ")).toBe("");
    expect(nameLine("Gemini 测试主控\n你先开一个协作")).toBe("Gemini 测试主控");
    expect(nameLine("", "新会话")).toBe("新会话");
    expect(nameLine(null, "会话")).toBe("会话");
  });
});

// 复制引用 (2026-11-23): the lines Studio copies, and the ids an AI takes out of those the 中转 client copies.

describe("复制引用", () => {
  it("Studio's lines: a session's with this computer's device and its task, a task's", () => {
    expect(sessionRefText("射速文档", "d_1a2b", "s-99b524f2", "task-dba55279")).toBe("Studio 会话「射速文档」 studio:d_1a2b:s-99b524f2（任务 task-dba55279）");
    expect(sessionRefText("  多行\n名字 ", "d_1", "s-1", null)).toBe("Studio 会话「多行 名字」 studio:d_1:s-1");
    expect(sessionRefText("", "d_1", "s-1", null)).toBe("Studio 会话「会话」 studio:d_1:s-1");
    expect(taskRefText("射速上限可配", "task-dba55279")).toBe("任务「射速上限可配」 task-dba55279");
  });

  it("the id in each of the 中转 client's lines, the prefixed id alone, or a bare id", () => {
    expect(refId("协作「射速调整」 cowork:t_977a117f", "cowork")).toBe("t_977a117f");
    const sub = "子会话「射速曲线」 thread:t_40e55527（协作 cowork:t_977a117f）";
    expect(refId(sub, "thread")).toBe("t_40e55527");
    expect(refId(sub, "cowork")).toBe("t_977a117f");
    expect(refId("#271（协作「射速调整」 cowork:t_977a117f）", "cowork")).toBe("t_977a117f");
    expect(refId("中转会话「图标尺寸」 thread:t_5", "thread")).toBe("t_5");
    expect(refId(" cowork:t_9 ", "cowork")).toBe("t_9");
    expect(refId("thread:t_9", "thread")).toBe("t_9");
    expect(refId("t_9", "thread")).toBe("t_9");
    // A title naming the other kind is not taken; a line without that kind is passed on as it is (the tool then says it is not found).
    expect(refId("协作「thread:x 的讨论」 cowork:t_1", "thread")).toBe("协作「thread:x 的讨论」 cowork:t_1");
    expect(refId("协作「cowork:x」 cowork:t_1", "cowork")).toBe("t_1");
  });
});
