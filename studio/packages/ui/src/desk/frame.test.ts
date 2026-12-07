import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { deskFrameDoc } from "./frame.js";
import { checkOpen, deskRelative, htmlTitle } from "./windows/shell.js";

// The frame's window.amo (工作台, plans/desk.md; amo.window, R3-6 2026-12-03, plans/done/desk-windows.md): the bridge is text
// run inside the sandboxed frame, so it is run here in a bare context with a stand-in parent.

interface Ctx {
  sent: Array<{ type: string; id: number; op: Record<string, unknown> }>;
  amo: {
    data: Record<string, unknown>;
    window: Record<string, (...a: unknown[]) => Promise<unknown>>;
    services: Record<string, (...a: unknown[]) => Promise<unknown>>;
    on(name: string, fn: (v: unknown) => void): void;
  };
  deliver(data: unknown): void;
}

function bridge(data?: Record<string, unknown>): Ctx {
  const doc = deskFrameDoc("<p>hi</p>", {}, data);
  const script = /<script>([\s\S]*?)<\/script>/.exec(doc)![1]!;
  const sent: Ctx["sent"] = [];
  const listeners: Array<(e: { source: unknown; data: unknown }) => void> = [];
  const parent = { postMessage: (m: Ctx["sent"][number]) => sent.push(JSON.parse(JSON.stringify(m)) as Ctx["sent"][number]) };
  const g: Record<string, unknown> = {
    parent,
    Promise,
    console,
    addEventListener: (type: string, fn: (e: { source: unknown; data: unknown }) => void) => type === "message" && listeners.push(fn),
    document: { addEventListener: () => {}, documentElement: { style: { setProperty: () => {} } } },
  };
  g.window = g;
  runInNewContext(script, g);
  return { sent, amo: g.amo as Ctx["amo"], deliver: (data) => listeners.forEach((fn) => fn({ source: parent, data })) };
}

describe("desk frame bridge: amo.window", () => {
  it("asks the workbench in the shapes it answers", async () => {
    const b = bridge();
    const w = b.amo.window;
    const opened = w.open!({ id: "report", path: "views/report.html", pin: true, controls: ["pin"], args: { week: 49 } });
    void w.close!();
    void w.close!("report");
    void w.focus!("report");
    void w.update!({ title: "周报" });
    void w.update!("report", { top: true });
    void w.list!();
    void w.self!();
    expect(b.sent.map((m) => m.op)).toEqual([
      { op: "win.open", spec: { id: "report", path: "views/report.html", pin: true, controls: ["pin"], args: { week: 49 } } },
      { op: "win.close", id: null },
      { op: "win.close", id: "report" },
      { op: "win.focus", id: "report" },
      { op: "win.update", id: null, patch: { title: "周报" } },
      { op: "win.update", id: "report", patch: { top: true } },
      { op: "win.list" },
      { op: "win.self" },
    ]);
    expect(b.sent.every((m) => m.type === "desk.call")).toBe(true);
    b.deliver({ type: "desk.result", id: b.sent[0]!.id, ok: true, value: { id: "report", reused: false } });
    await expect(opened).resolves.toEqual({ id: "report", reused: false });
  });

  it("amo.data is there at once, whatever its text; a data event puts the changed files in and says them (R3-21 B)", () => {
    const tasks = { tasks: [{ title: "</script><b>$& $1" }] };
    const b = bridge({ "tasks.json": tasks, "squads.json": { squads: [] } });
    expect(JSON.parse(JSON.stringify(b.amo.data))).toEqual({ "tasks.json": tasks, "squads.json": { squads: [] } });
    const heard: unknown[] = [];
    b.amo.on("data", (changed) => heard.push([changed, b.amo.data["tasks.json"]]));
    b.deliver({ type: "desk.event", event: "data", data: { "tasks.json": { tasks: [] } } });
    expect(heard).toEqual([[{ "tasks.json": { tasks: [] } }, { tasks: [] }]]);
    expect(JSON.parse(JSON.stringify(b.amo.data["squads.json"]))).toEqual({ squads: [] });
  });

  it("amo.on(\"visible\") hears the 工作台 page go behind another page and come back (R3-21 A)", () => {
    const b = bridge();
    const heard: unknown[] = [];
    b.amo.on("visible", (v) => heard.push(v));
    b.deliver({ type: "desk.event", event: "visible", data: false });
    b.deliver({ type: "desk.event", event: "visible", data: true });
    expect(heard).toEqual([false, true]);
  });

  it("amo.services asks list, start and stop; on(\"services\") hears them all (R3-21 D)", () => {
    const b = bridge();
    void b.amo.services.list!();
    void b.amo.services.start!("data");
    void b.amo.services.stop!("data");
    expect(b.sent.map((m) => m.op)).toEqual([{ op: "svc.list" }, { op: "svc.start", name: "data" }, { op: "svc.stop", name: "data" }]);
    expect(Object.keys(b.amo.services).sort()).toEqual(["list", "start", "stop"]);
    const heard: unknown[] = [];
    b.amo.on("services", (list) => heard.push(list));
    b.deliver({ type: "desk.event", event: "services", data: [{ name: "data", state: "running" }] });
    expect(heard).toEqual([[{ name: "data", state: "running" }]]);
  });

  it("a refusal rejects with its words; window events reach amo.on(\"window\")", async () => {
    const b = bridge();
    const p = b.amo.window.open!({ id: "x", path: "a.js" });
    b.deliver({ type: "desk.result", id: b.sent[0]!.id, ok: false, error: "只能开 .html / .htm 文件：a.js" });
    await expect(p).rejects.toThrow("只能开 .html");
    const heard: unknown[] = [];
    b.amo.on("window", (e) => heard.push(e));
    const files: unknown[] = [];
    b.amo.on("files", (e) => files.push(e));
    b.deliver({ type: "desk.event", event: "window", data: { type: "closed", id: "x", pin: false, top: false } });
    b.deliver({ type: "desk.event", event: "files", paths: ["a.md"] });
    expect(heard).toEqual([{ type: "closed", id: "x", pin: false, top: false }]);
    expect(files).toEqual([["a.md"]]);
  });

  it("send gives JSON to another window; what others send reaches amo.on(\"message\") as { from, data } (batch 3)", async () => {
    const b = bridge();
    const sent = b.amo.window.send!("page", { done: [1, 2] });
    expect(b.sent[0]!.op).toEqual({ op: "win.send", id: "page", data: { done: [1, 2] } });
    b.deliver({ type: "desk.result", id: b.sent[0]!.id, ok: true, value: null });
    await expect(sent).resolves.toBeUndefined();
    const heard: unknown[] = [];
    b.amo.on("message", (m) => heard.push(m));
    b.deliver({ type: "desk.event", event: "message", data: { from: "report", data: { week: 49 } } });
    expect(heard).toEqual([{ from: "report", data: { week: 49 } }]);
  });
});

describe("desk windows: the workbench's checks", () => {
  it("takes .html paths, sessions and ids the shell takes; refuses AMO's own ids", () => {
    expect(checkOpen({ id: "r", path: " views/a.HTM " })).toEqual({ path: "views/a.HTM" });
    expect(checkOpen({ path: "C:\\x\\a.html" })).toEqual({ path: "C:\\x\\a.html" });
    expect(() => checkOpen({ id: "_lead", path: "a.html" })).toThrow("下划线");
    expect(() => checkOpen({ id: "a/b", path: "a.html" })).toThrow("id");
    expect(() => checkOpen({ path: "a.md" })).toThrow(".html");
    expect(checkOpen({ id: "s", session: "s-1" })).toEqual({ session: "s-1" });
    expect(() => checkOpen({ session: "s-1", path: "a.html" })).toThrow("只能给一个");
    expect(() => checkOpen({ session: "../x" })).toThrow("session");
    expect(() => checkOpen("a.html")).toThrow("对象");
  });

  it("reads a path as the 工作台 folder's when it is inside it", () => {
    const folder = "D:\\AMO\\desk";
    expect(deskRelative(folder, "views/a.html")).toBe("views/a.html");
    expect(deskRelative(folder, "/page.html")).toBe("page.html");
    expect(deskRelative(folder, "d:/amo/DESK/views/a.html")).toBe("views/a.html");
    expect(deskRelative(folder, "D:\\AMO\\desk2\\a.html")).toBeNull();
    expect(deskRelative(folder, "E:\\r\\a.html")).toBeNull();
    expect(deskRelative(folder, "\\\\nas\\r\\a.html")).toBeNull();
  });

  it("a page's own title", () => {
    expect(htmlTitle("<html><head><title>\n 周报 49 </title>")).toBe("周报 49");
    expect(htmlTitle("<p>none</p>")).toBe("");
  });
});
