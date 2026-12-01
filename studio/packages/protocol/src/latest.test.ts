import { describe, expect, it } from "vitest";
import type { SessionItem } from "./entities.js";
import { firstLine, sessionLatest } from "./latest.js";

// 任务列表 · 会话在前 (2026-12-01): the words after a session's title in the list.

let seq = 0;
const base = () => ({ id: `i${++seq}`, sessionId: "s1", seq, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" });
const user = (text: string) => ({ ...base(), type: "user", text }) as unknown as SessionItem;
const agent = (markdown: string, streaming = false) => ({ ...base(), type: "agent", markdown, streaming }) as unknown as SessionItem;
const tool = (summary: string, status: string) => ({ ...base(), type: "tool", name: "Bash", summary, status }) as unknown as SessionItem;
const approval = (summary: string, state = "pending") => ({ ...base(), type: "approval", approvalId: "a", kind: "command", summary, state }) as unknown as SessionItem;
const question = (q: string, state = "pending") => ({ ...base(), type: "question", source: "claude-ask", state, questions: [{ id: q, question: q, options: [] }] }) as unknown as SessionItem;

describe("sessionLatest", () => {
  it("says what the session waits for first, then what it does, then how its last reply begins", () => {
    expect(sessionLatest({ status: "awaiting-approval" }, [user("跑一下测试"), approval("npx playwright test e2e/studio/task-list.spec.ts")])).toEqual({ kind: "approve", text: "npx playwright test e2e/studio/task-list.spec.ts" });
    expect(sessionLatest({ status: "awaiting-answer" }, [user("改掉率"), question("3 号箱掉率要改成 8% 吗？")])).toEqual({ kind: "ask", text: "3 号箱掉率要改成 8% 吗？" });
    expect(sessionLatest({ status: "running" }, [user("查一下"), agent("先看配置。"), tool("读 config/drop/box_03.json", "running")])).toEqual({ kind: "running", text: "读 config/drop/box_03.json" });
    // Running, nothing of this turn yet: not the last turn's reply.
    expect(sessionLatest({ status: "running" }, [agent("上一轮的回复"), user("再查")])).toEqual({ kind: "running", text: "在跑" });
    expect(sessionLatest({ status: "idle" }, [user("导出"), agent("## 导出好了\n\n**out/drop.csv**，共 312 行"), approval("old", "accepted")])).toEqual({ kind: "reply", text: "导出好了" });
    expect(sessionLatest({ status: "idle" }, [agent("旧的"), user("你好")])).toEqual({ kind: "user", text: "你好" });
    expect(sessionLatest({ status: "idle" }, [])).toEqual({ kind: "none", text: "" });
  });

  it("takes the first line with words, without its Markdown, cut long", () => {
    expect(firstLine("\n```\n- **改好了**：见 [说明](a.md)")).toBe("改好了：见 说明");
    expect(firstLine("> 引用\n正文")).toBe("引用");
    expect(Array.from(firstLine("字".repeat(300))).length).toBe(201);
  });
});
