import { describe, expect, it } from "vitest";
import type { SessionItem } from "@amo-studio/protocol";
import { typedText, unansweredPrompt } from "./takeBack.js";

const base = { sessionId: "s", createdAt: "2026-10-28T00:00:00.000Z" };
let n = 0;
const item = (x: Record<string, unknown>) => ({ ...base, id: `i${n++}`, ...x }) as SessionItem;

describe("停止 right after sending", () => {
  it("gives the message back while nothing has answered it, thinking aside", () => {
    const sent = item({ type: "user", text: "改一下掉落表" });
    expect(unansweredPrompt([sent])).toBe("改一下掉落表");
    expect(unansweredPrompt([item({ type: "turn", turnId: "t", state: "running", startedAt: base.createdAt }), sent, item({ type: "reasoning", text: "…" }), item({ type: "agent", markdown: "", streaming: true })])).toBe("改一下掉落表");
  });

  it("keeps it once a reply, a tool call or a question came back, or with no message at all", () => {
    const sent = item({ type: "user", text: "改一下掉落表" });
    expect(unansweredPrompt([sent, item({ type: "agent", markdown: "好" })])).toBeNull();
    expect(unansweredPrompt([sent, item({ type: "tool", name: "Bash", summary: "ls", status: "running" })])).toBeNull();
    expect(unansweredPrompt([sent, item({ type: "question", state: "pending" })])).toBeNull();
    expect(unansweredPrompt([item({ type: "agent", markdown: "你好" })])).toBeNull();
    expect(unansweredPrompt([])).toBeNull();
  });

  it("does not hand the person a message an agent or Studio put in (2026-11-15)", () => {
    expect(unansweredPrompt([item({ type: "user", text: "【中转回复】\n\n张三：可以", origin: { kind: "team", from: "张三" } })])).toBeNull();
    expect(unansweredPrompt([item({ type: "user", text: "【你开的会话「数表」（s-1）这一轮做完了】\n3 张" })])).toBeNull();
    expect(unansweredPrompt([item({ type: "user", text: "看看问题页", origin: { kind: "duty", from: "问题页值守" } })])).toBeNull();
  });

  it("leaves a message still waiting where it is: it goes to the model after the stop anyway (立即发送, 2026-11-02)", () => {
    expect(unansweredPrompt([item({ type: "agent", markdown: "在改" }), item({ type: "user", text: "顺便看下日志", delivery: "waiting" })])).toBeNull();
    expect(unansweredPrompt([item({ type: "user", text: "没送到的", delivery: "unsent" })])).toBe("没送到的");
  });
});

describe("撤回 a waiting message (R3-5, 2026-12-03)", () => {
  it("gives the composer what the person wrote, without the blocks put behind it", () => {
    expect(typedText("改一下掉落表")).toBe("改一下掉落表");
    expect(typedText("看看这个\n\n引用文件：\n- docs/a.md")).toBe("看看这个");
    expect(typedText("问 @整理\n\n提到的任务：\n- @整理：任务「整理」（task-1）")).toBe("问 @整理");
  });

  it("停止 afterwards looks past it: its words are in the composer already", () => {
    const sent = item({ type: "user", text: "先做这个" });
    const taken = item({ type: "user", text: "打错了", delivery: "withdrawn" });
    expect(unansweredPrompt([sent, taken])).toBe("先做这个");
  });
});
