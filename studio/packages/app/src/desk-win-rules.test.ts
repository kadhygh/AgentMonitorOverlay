import { describe, expect, it } from "vitest";
import { agentSpec, askedSize, cleanMessage, DESK_WIN_BOUNDS_MAX, DESK_WIN_BURST, DESK_WIN_MAX, DeskWinError, DeskWinSet, infoOf, leadSpec, openSpec, readDeskWinFile, reopenSpec, sessionSpec, TRUST_REFUSED, updateSpec } from "./desk-win-rules.js";
import { placeDeskWin, type DisplayInfo } from "./placement.js";

// 工作台窗口 (R3-6, 2026-12-03, plans/done/desk-windows.md): what a page may ask, reuse by id, the limits, what is kept.

const W = (n: number) => ({ n });

describe("desk windows: what a page may ask", () => {
  it("pin, top not written are off; controls not written are none (AMO gives no defaults)", () => {
    const s = openSpec({ id: "report", path: "views/report.html" }, "page");
    expect(s).toEqual({ id: "report", kind: "html", path: "views/report.html", pin: false, top: false, controls: [], opener: "page" });
    const t = openSpec({ id: "r", path: "C:\\x\\a.HTM", pin: true, top: true, controls: ["top", "pin", "top", "nope"], title: " 周\n报 ", width: 520.4, height: 640, args: { week: 49 } }, "w1");
    expect(t).toMatchObject({ pin: true, top: true, controls: ["top", "pin"], title: "周 报", width: 520, height: 640, args: { week: 49 }, opener: "w1" });
  });

  it("refuses a bad id, AMO's own ids, a file that is not HTML, args too big or not JSON", () => {
    expect(() => openSpec({ id: "a b", path: "a.html" }, "page")).toThrow(DeskWinError);
    expect(() => openSpec({ id: "_lead", path: "a.html" }, "page")).toThrow("下划线");
    expect(() => openSpec({ id: "x".repeat(61), path: "a.html" }, "page")).toThrow(DeskWinError);
    expect(() => openSpec({ id: "a", path: "a.js" }, "page")).toThrow(".html");
    expect(() => openSpec({ id: "a" }, "page")).toThrow("path");
    expect(() => openSpec({ id: "a", path: "a.html", args: { s: "x".repeat(70_000) } }, "page")).toThrow("args 太大");
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(() => openSpec({ id: "a", path: "a.html", args: loop }, "page")).toThrow("JSON");
    expect(() => openSpec({ id: "a", path: "a.html", session: "s-1" }, "page")).toThrow("只能给一个");
    expect(() => openSpec({ id: "a", session: "s 1" }, "page")).toThrow("session");
  });

  it("without an id, the path names the window", () => {
    expect(openSpec({ path: "views/report.html" }, "page").id).toBe("views-report.html");
    expect(openSpec({ path: "C:\\Users\\me\\周报.html" }, "page").id).toBe("C-Users-me-.html");
  });

  it("a session's conversation (batch 2): named session-<id> without an id; update switches between a page and a session", () => {
    const s = openSpec({ session: "s-1", controls: ["pin"] }, "page");
    expect(s).toEqual({ id: "session-s-1", kind: "session", session: "s-1", pin: false, top: false, controls: ["pin"], opener: "page" });
    const h = updateSpec(s, { path: "a.html" });
    expect(h).toMatchObject({ kind: "html", path: "a.html" });
    expect(h.session).toBeUndefined();
    const back = updateSpec(h, { session: "s-2" });
    expect(back).toMatchObject({ kind: "session", session: "s-2" });
    expect(back.path).toBeUndefined();
  });

  it("the 主控对话 window is AMO's: both switches, pin and top as given, nothing but those changed", () => {
    expect(leadSpec({ pin: true })).toEqual({ id: "_lead", kind: "lead", pin: true, top: false, controls: ["pin", "top"], opener: "amo" });
    expect(() => updateSpec(leadSpec({}), { path: "a.html" })).toThrow("主控对话");
    expect(updateSpec(leadSpec({}), { top: true }).top).toBe(true);
  });

  it("update changes only what it writes", () => {
    const s = openSpec({ id: "r", path: "a.html", title: "甲", pin: true, args: { a: 1 } }, "page");
    expect(updateSpec(s, { top: true })).toMatchObject({ path: "a.html", title: "甲", pin: true, top: true, args: { a: 1 } });
    const u = updateSpec(s, { title: "", args: null, controls: ["pin"] });
    expect(u.title).toBeUndefined();
    expect(u.args).toBeUndefined();
    expect(u.controls).toEqual(["pin"]);
    expect(() => updateSpec(s, { path: "a.txt" })).toThrow(DeskWinError);
  });

  it("opened again under the same id: the new content; the person's pin stays unless the call writes one", () => {
    const pinned = { ...openSpec({ id: "r", path: "a.html", title: "甲", controls: ["pin"] }, "page"), pin: true };
    const raw = { id: "r", path: "b.html" };
    const next = reopenSpec(pinned, raw, openSpec(raw, "page"));
    expect(next).toMatchObject({ path: "b.html", pin: true, top: false, controls: ["pin"] });
    expect(next.title).toBeUndefined();
    const raw2 = { id: "r", path: "b.html", pin: false, controls: [] };
    expect(reopenSpec(pinned, raw2, openSpec(raw2, "page"))).toMatchObject({ pin: false, controls: [] });
  });

  it("opened by a session (batch 3): opener session:<id>, its name in the head; a page cannot claim one", () => {
    const s = agentSpec({ path: "C:\\报告\\周报.html", pin: true, by: "冒充" }, { session: "s-1", name: "写周报\n" });
    expect(s).toEqual({ id: "C-.html", kind: "html", path: "C:\\报告\\周报.html", pin: true, top: false, controls: [], opener: "session:s-1", by: "写周报" });
    expect(openSpec({ path: "a.html", by: "冒充" }, "page")).not.toHaveProperty("by");
    expect(() => agentSpec({ path: "a.html" }, { session: "", name: "x" })).toThrow("session");
    // Kept for a restart with its mark; a page's record claiming one is not given it.
    const file = readDeskWinFile({ open: [{ ...s, id: "weekly" }, { id: "p", kind: "html", path: "a.html", pin: true, opener: "page", by: "冒充" }] });
    expect(file.open.map((x) => [x.id, x.opener, x.by])).toEqual([["weekly", "session:s-1", "写周报"], ["p", "page", undefined]]);
  });

  it("trust (R3-17): only the 工作台 page gives it, to an HTML window; a window cannot; another page or a session drops it", () => {
    const page = "C:\\x\\r.html";
    const t = openSpec({ id: "r", path: page, trust: true }, "page");
    expect(t).toMatchObject({ id: "r", path: page, trust: true });
    expect(infoOf(t)).toMatchObject({ trust: true });
    expect(openSpec({ id: "r", path: page }, "page")).not.toHaveProperty("trust");
    expect(infoOf(openSpec({ id: "r", path: page }, "page"))).not.toHaveProperty("trust");
    // A window (whatever it shows) asking: refused, with words saying who may.
    expect(() => openSpec({ id: "r2", path: page, trust: true }, "report")).toThrow(TRUST_REFUSED);
    expect(() => openSpec({ id: "r2", path: page, trust: true }, "report")).toThrow(DeskWinError);
    // A session's conversation has no page to trust.
    expect(openSpec({ id: "s", session: "s-1", trust: true }, "page")).not.toHaveProperty("trust");
    // window_open: the Host checked it was the 调度 or a 领队.
    expect(agentSpec({ path: page, trust: true }, { session: "s-1", name: "调度" })).toMatchObject({ trust: true });
    // update: kept for the same page, dropped for another or a session, given again only by the page.
    expect(updateSpec(t, { title: "周报" })).toMatchObject({ trust: true });
    expect(updateSpec(t, { path: "C:\\x\\other.html" })).not.toHaveProperty("trust");
    expect(updateSpec(t, { session: "s-1" })).not.toHaveProperty("trust");
    expect(updateSpec(t, { trust: false })).not.toHaveProperty("trust");
    const plain = openSpec({ id: "r", path: page }, "page");
    expect(() => updateSpec(plain, { trust: true })).toThrow(TRUST_REFUSED);
    expect(updateSpec(plain, { trust: true }, true)).toMatchObject({ trust: true });
    expect(updateSpec(plain, { path: "C:\\x\\other.html", trust: true }, true)).toMatchObject({ path: "C:\\x\\other.html", trust: true });
    // Opened again under its id by a window: what this call gives, so no trust.
    expect(reopenSpec(t, { id: "r", path: page }, openSpec({ id: "r", path: page }, "report"))).not.toHaveProperty("trust");
    // After a restart: where its opener could give it (the page, a session through the Host); a window's record never.
    const file = readDeskWinFile({ open: [{ ...t, pin: true }, { id: "w", kind: "html", path: page, pin: true, opener: "report", trust: true }, agentSpec({ id: "a", path: page, pin: true, trust: true }, { session: "s-1", name: "调度" })] });
    expect(file.open.map((x) => [x.id, x.trust === true])).toEqual([["r", true], ["w", false], ["a", true]]);
  });

  it("send: JSON of at most 256 KB, as it arrives", () => {
    expect(cleanMessage({ week: 49, at: new Date(0) })).toEqual({ week: 49, at: "1970-01-01T00:00:00.000Z" });
    expect(cleanMessage(undefined)).toBeNull();
    expect(() => cleanMessage("x".repeat(256 * 1024))).toThrow("太大");
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(() => cleanMessage(loop)).toThrow("JSON");
  });

  it("sizes between the smallest and the work area", () => {
    expect(askedSize({ width: 100, height: 5000 }, { width: 520, height: 640 }, { width: 1920, height: 1040 })).toEqual({ width: 280, height: 1040 });
    expect(askedSize({}, { width: 520, height: 640 }, { width: 1920, height: 1040 })).toEqual({ width: 520, height: 640 });
  });
});

describe("desk windows: AMO's own window on a session (R3-25)", () => {
  it("one per session, both switches; pinned it comes back, and no page may name it", () => {
    const spec = sessionSpec("s-1");
    expect(spec).toEqual({ id: "_session-s-1", kind: "session", session: "s-1", pin: false, top: false, controls: ["pin", "top"], opener: "amo" });
    expect(() => sessionSpec("../x")).toThrow("session");
    expect(readDeskWinFile({ open: [{ ...spec, pin: true }, { ...spec, id: "_session-", session: "" , pin: true }] }).open).toEqual([{ ...spec, pin: true }]);
    expect(() => openSpec({ id: "_session-s-1", session: "s-1" }, "page")).toThrow("留给 AMO");
  });
});

describe("desk windows: the set", () => {
  it("one window per id; pin plays no part in reuse", () => {
    const set = new DeskWinSet<{ n: number }>();
    const a = W(1);
    set.added(a, openSpec({ id: "r", path: "a.html" }, "page"));
    expect(set.get("r")?.win).toBe(a);
    set.changed("r", { ...set.get("r")!.spec, pin: true });
    expect(set.get("r")?.win).toBe(a);
    expect(set.get("other")).toBeUndefined();
    expect(set.idOf(a)).toBe("r");
    expect(set.list()).toEqual([{ id: "r", kind: "html", path: "a.html", title: "", pin: true, top: false, opener: "page" }]);
  });

  it("at most 12 open, and an opener's 5 new windows in 10 seconds", () => {
    const set = new DeskWinSet<{ n: number }>();
    for (let i = 0; i < DESK_WIN_BURST; i++) set.mayOpen("page", 1000);
    expect(() => set.mayOpen("page", 2000)).toThrow("10 秒内");
    expect(() => set.mayOpen("w1", 2000)).not.toThrow();
    expect(() => set.mayOpen("page", 11_500)).not.toThrow();
    const many = new DeskWinSet<{ n: number }>();
    for (let i = 0; i < DESK_WIN_MAX; i++) many.added(W(i), openSpec({ id: `w${i}`, path: "a.html" }, `o${i}`));
    expect(() => many.mayOpen("page", 0)).toThrow("最多 12");
  });

  it("keeps only pinned windows to open again; the person's × lets one go, AMO closing it does not", () => {
    const set = new DeskWinSet<{ n: number }>();
    set.added(W(1), { ...openSpec({ id: "a", path: "a.html", width: 600 }, "page"), pin: true });
    set.added(W(2), openSpec({ id: "b", path: "b.html" }, "page"));
    expect(set.file().open.map((s) => s.id)).toEqual(["a"]);
    expect(set.file().open[0]!.width).toBeUndefined();
    set.removed("a", true);
    set.removed("b", true);
    expect(set.file().open.map((s) => s.id)).toEqual(["a"]);
    expect(set.toRestore().map((s) => s.id)).toEqual(["a"]);
    const again = new DeskWinSet<{ n: number }>(readDeskWinFile(JSON.parse(JSON.stringify(set.file()))));
    expect(again.toRestore().map((s) => s.id)).toEqual(["a"]);
    again.added(W(3), again.toRestore()[0]!);
    expect(again.toRestore()).toEqual([]);
    again.removed("a", false);
    expect(again.file().open).toEqual([]);
  });

  it("bounds by id, the 200 last used", () => {
    const set = new DeskWinSet<{ n: number }>();
    for (let i = 0; i < DESK_WIN_BOUNDS_MAX + 5; i++) set.setBounds(`w${i}`, { x: i, y: 0, width: 300, height: 300 });
    set.setBounds("w5", { x: 55, y: 0, width: 300, height: 300 });
    const ids = Object.keys(set.file().bounds);
    expect(ids).toHaveLength(DESK_WIN_BOUNDS_MAX);
    expect(ids).not.toContain("w0");
    expect(ids).toContain("w5");
    expect(ids.at(-1)).toBe("w5");
  });

  it("reading the file leaves out what is broken", () => {
    const f = readDeskWinFile({
      bounds: { ok: { x: 1, y: 2, width: 300, height: 200 }, "bad id": { x: 1, y: 2, width: 3, height: 4 }, half: { x: 1 } },
      open: [{ id: "a", path: "a.html", pin: true }, { id: "b", path: "b.txt", pin: true }, { id: "c", path: "c.html", pin: false }, { id: "_lead", path: "x.html", pin: true }, { id: "_other", path: "x.html", pin: true }, "junk", null],
    });
    expect(Object.keys(f.bounds)).toEqual(["ok"]);
    expect(f.open.map((s) => s.id)).toEqual(["a", "_lead"]);
    expect(f.open[1]).toMatchObject({ kind: "lead", controls: ["pin", "top"], opener: "amo" });
    expect(readDeskWinFile("nonsense")).toEqual({ version: 1, bounds: {}, open: [] });
  });
});

describe("desk windows: placement", () => {
  const primary: DisplayInfo = { id: 1, scaleFactor: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  it("first beside the workbench, then where it was left, stepping off one already there", () => {
    const main = { x: 100, y: 70, width: 1200, height: 800 };
    expect(placeDeskWin(null, { width: 520, height: 640 }, main, [primary])).toEqual({ x: 1308, y: 126, width: 520, height: 640 });
    expect(placeDeskWin({ x: 300, y: 200, width: 400, height: 300 }, { width: 520, height: 640 }, main, [primary])).toEqual({ x: 300, y: 200, width: 400, height: 300 });
    expect(placeDeskWin(null, { width: 520, height: 640 }, main, [primary], [{ x: 1308, y: 126, width: 520, height: 640 }])).toEqual({ x: 1336, y: 154, width: 520, height: 640 });
    // Left on a display unplugged since: placed afresh.
    expect(placeDeskWin({ x: 5000, y: 200, width: 400, height: 300 }, { width: 520, height: 640 }, main, [primary]).x).toBe(1308);
  });
});
