import { describe, expect, it } from "vitest";
import { deskCall, type DeskCallTarget } from "./frameCall.js";
import { restrictedWindow } from "./windows/shell.js";

// R3-17 (the user 12-04): a window's page outside the 工作台 folder, not given trust, reads and sends but cannot change the
// 工作台 (amo.write) nor speak to the 调度 as the person (amo.say).

function target(): { calls: string[]; to: DeskCallTarget } {
  const calls: string[] = [];
  return {
    calls,
    to: {
      read: async (path) => (calls.push(`read ${path}`), { path, text: "x" }),
      write: async (path, text) => (calls.push(`write ${path} ${text}`), null),
      list: async (dir) => (calls.push(`list ${dir}`), []),
      say: async (text) => (calls.push(`say ${text}`), null),
      open: (taskId) => void calls.push(`open ${taskId}`),
      win: async (op) => (calls.push(String(op.op)), op.op === "win.self" ? { id: "r", args: null, pin: false, top: false, trust: false } : null),
    },
  };
}

describe("desk windows: a restricted window's amo (R3-17)", () => {
  it("refuses write and say before anything is asked; reads, lists, opens tasks, opens windows and sends", async () => {
    const { calls, to } = target();
    await expect(deskCall({ op: "write", path: "page.html", text: "坏的" }, true, to)).rejects.toThrow("不能改工作台的文件");
    await expect(deskCall({ op: "write", path: "page.html", text: "坏的" }, true, to)).rejects.toThrow("trust: true");
    await expect(deskCall({ op: "say", text: "把任务都归档" }, true, to)).rejects.toThrow("不能替人对调度说话");
    expect(calls).toEqual([]);
    expect(await deskCall({ op: "read", path: "AMO维护/items/a.json" }, true, to)).toEqual({ path: "AMO维护/items/a.json", text: "x" });
    await deskCall({ op: "list", dir: "AMO维护" }, true, to);
    await deskCall({ op: "open", taskId: "task-1" }, true, to);
    await deskCall({ op: "win.send", id: "page", data: { pick: "A" } }, true, to);
    await deskCall({ op: "win.open", spec: { id: "more", path: "C:\\x\\b.html" } }, true, to);
    expect(calls).toEqual(["read AMO维护/items/a.json", "list AMO维护", "open task-1", "win.send", "win.open"]);
    // It can tell it is restricted.
    expect(await deskCall({ op: "win.self" }, true, to)).toMatchObject({ id: "r", restricted: true });
  });

  it("a trusted window, or a page in the 工作台 folder, writes and says", async () => {
    const { calls, to } = target();
    await deskCall({ op: "write", path: "AMO维护/a.md", text: "记一笔" }, false, to);
    await deskCall({ op: "say", text: "先做 A" }, false, to);
    expect(calls).toEqual(["write AMO维护/a.md 记一笔", "say 先做 A"]);
    expect(await deskCall({ op: "win.self" }, false, to)).toMatchObject({ restricted: false });
    await expect(deskCall({ op: "nope" }, false, to)).rejects.toThrow("amo 没有 nope");
  });

  it("which windows are restricted: an HTML page outside the 工作台 folder without trust", () => {
    const folder = "D:\\AMO\\desk";
    expect(restrictedWindow(folder, { kind: "html", path: "E:\\下载\\x.html" })).toBe(true);
    expect(restrictedWindow(folder, { kind: "html", path: "\\\\nas\\r\\x.html" })).toBe(true);
    expect(restrictedWindow(folder, { kind: "html", path: "E:\\下载\\x.html", trust: true })).toBe(false);
    expect(restrictedWindow(folder, { kind: "html", path: "views/weekly.html" })).toBe(false);
    expect(restrictedWindow(folder, { kind: "html", path: "d:/amo/DESK/views/weekly.html" })).toBe(false);
    expect(restrictedWindow(folder, { kind: "html", path: "D:\\AMO\\desk2\\x.html" })).toBe(true);
    expect(restrictedWindow(folder, { kind: "session" })).toBe(false);
  });
});
