import { describe, expect, it } from "vitest";
import type { DeskService } from "@amo-studio/protocol";
import { deskCall, type DeskCallTarget } from "./frameCall.js";
import { restrictedWindow } from "./windows/shell.js";

// R3-17 (the user 12-04): a window's page outside the 工作台 folder, not given trust, reads and sends but cannot change the
// 工作台 (amo.write) nor speak to the 调度 as the person (amo.say).

const SERVICE: DeskService = { name: "data", title: "数据", brief: "", state: "running", error: null, problem: null, port: 47810, url: "http://127.0.0.1:47810", token: "secret", where: "local", from: "", approved: true, autostart: false, command: "node server.mjs", cwd: "D:\\desk\\服务\\data", log: "D:\\data\\logs\\data.log" };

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
      services: async () => (calls.push("services"), [SERVICE]),
      startService: async (name) => (calls.push(`start ${name}`), SERVICE),
      stopService: async (name) => (calls.push(`stop ${name}`), { ...SERVICE, state: "stopped", token: undefined }),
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

  it("amo.services (R3-21 D): a restricted page lists them without tokens and starts and stops none; a page never sees the command", async () => {
    const { calls, to } = target();
    const seen = { name: "data", title: "数据", brief: "", state: "running", port: 47810, url: "http://127.0.0.1:47810", where: "local", from: "" };
    expect(await deskCall({ op: "svc.list" }, true, to)).toEqual([seen]);
    await expect(deskCall({ op: "svc.start", name: "data" }, true, to)).rejects.toThrow("不能启动工作台的服务");
    await expect(deskCall({ op: "svc.stop", name: "data" }, true, to)).rejects.toThrow("不能停工作台的服务");
    expect(calls).toEqual(["services"]);
    expect(await deskCall({ op: "svc.list" }, false, to)).toEqual([{ ...seen, token: "secret" }]);
    expect(await deskCall({ op: "svc.start", name: "data" }, false, to)).toEqual({ ...seen, token: "secret" });
    expect(await deskCall({ op: "svc.stop", name: "data" }, false, to)).toEqual({ ...seen, state: "stopped" });
    // Approving is AMO's own UI's: the bridge has no such op, whoever asks.
    await expect(deskCall({ op: "svc.approve", name: "data" }, false, to)).rejects.toThrow("amo 没有 svc.approve");
    expect(calls.slice(1)).toEqual(["services", "start data", "stop data"]);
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
