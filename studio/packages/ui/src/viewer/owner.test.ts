import { describe, expect, it } from "vitest";
import type { Session, SquadView } from "@amo-studio/protocol";
import { fromAi } from "./offer.js";
import { mainSessionId, sessionHere, sessionLabel, windowTitle } from "./owner.js";

const session = (id: string, over: Partial<Session> = {}) => ({ id, kind: "main", parentId: null, title: id, ...over }) as Session;

describe("whose window it is", () => {
  it("a subagent's is its main session's; a branch has its own", () => {
    const all = [session("main"), session("sub", { kind: "sub", parentId: "main" }), session("deep", { kind: "sub", parentId: "sub" }), session("branch", { kind: "fork" as Session["kind"], parentId: "main" })];
    expect(mainSessionId(all, "main")).toBe("main");
    expect(mainSessionId(all, "sub")).toBe("main");
    expect(mainSessionId(all, "deep")).toBe("main");
    expect(mainSessionId(all, "branch")).toBe("branch");
    expect(mainSessionId(all, "unknown")).toBe("unknown");
    const loop = [session("a", { kind: "sub", parentId: "b" }), session("b", { kind: "sub", parentId: "a" })];
    expect(mainSessionId(loop, "a")).toBe("a");
  });

  it("is named by the session's title, a 队员's by its 事项", () => {
    const squads = [{ sessions: [{ sessionId: "m", item: "R4-20 · 查看器窗口", title: "队员" }, { sessionId: "lead", item: null, title: "领队" }] }] as unknown as SquadView[];
    const sessions = [session("m", { title: "队员" }), session("lead", { title: "领队" }), session("x", { title: "第一行\n第二行" }), session("new", { title: "" })];
    expect(sessionLabel({ sessions, squads }, "m")).toBe("R4-20 · 查看器窗口");
    expect(sessionLabel({ sessions }, "m")).toBe("队员");
    expect(sessionLabel({ sessions, squads }, "lead")).toBe("领队");
    expect(sessionLabel({ sessions, squads }, "x")).toBe("第一行");
    expect(sessionLabel({ sessions, squads }, "new")).toBe("未命名会话");
    expect(sessionLabel({ sessions, squads }, "gone")).toBeNull();
    expect(sessionLabel({ sessions, squads }, null)).toBeNull();
  });

  it("stands first in the window's title, cut so that the file still fits", () => {
    expect(windowTitle(null, "a.md · 查看器")).toBe("a.md · 查看器");
    expect(windowTitle("掉落表", "a.md · 查看器")).toBe("掉落表 · a.md · 查看器");
    expect(windowTitle("一二三四五六七八九十一二三四五六七八", "a.md")).toBe("一二三四五六七八九十一二三四五六… · a.md");
  });

  it("is read from a viewer's or Git Review's address only", () => {
    expect(sessionHere("#viewer?path=a&session=s-1&n=2")).toBe("s-1");
    expect(sessionHere("#review?workspace=w&session=s-1")).toBe("s-1");
    expect(sessionHere("#viewer?path=a")).toBeNull();
    expect(sessionHere("#round?session=s-1")).toBeNull();
    expect(sessionHere("")).toBeNull();
  });
});

describe("fromAi", () => {
  it("tells an AI's open, and takes the mark off the address", () => {
    expect(fromAi("#viewer?path=a&bg=1&n=2")).toEqual({ ai: true, hash: "#viewer?path=a&n=2" });
    expect(fromAi("#review?workspace=w&bg=1")).toEqual({ ai: true, hash: "#review?workspace=w" });
    expect(fromAi("#viewer?path=a%26bg%3D1&n=2").ai).toBe(false);
  });
});
