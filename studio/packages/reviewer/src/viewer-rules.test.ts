import { describe, expect, it } from "vitest";
import { safeFileName, viewerHash, ViewerSet } from "./viewer-rules.js";

describe("viewerHash", () => {
  it("opens a 查看包 by its id only", () => {
    expect(viewerHash({ pack: "vp-1", path: "ignored" }, 4)).toBe("#viewer?pack=vp-1&n=4");
    expect(viewerHash({ pack: "bad id!" }, 4)).toBeNull();
    expect(viewerHash({ pack: "vp-1", item: "vi-2" }, 5)).toBe("#viewer?pack=vp-1&item=vi-2&n=5");
    expect(viewerHash({ pack: "vp-1", item: "bad id!" }, 5)).toBe("#viewer?pack=vp-1&n=5");
    // 远程 Reviewer (2026-11-02): a remote task's pack.
    expect(viewerHash({ pack: "vp-1", remote: "task-9" }, 6)).toBe("#viewer?pack=vp-1&remote=task-9&n=6");
    expect(viewerHash({ pack: "vp-1", remote: "bad id!" }, 6)).toBe("#viewer?pack=vp-1&n=6");
    // R4-20: whose window it is, and that an AI asked.
    expect(viewerHash({ pack: "vp-1", sessionId: "s-2", background: true }, 7)).toBe("#viewer?pack=vp-1&session=s-2&bg=1&n=7");
    expect(viewerHash({ path: "a.md", background: "yes" }, 8)).toBe("#viewer?path=a.md&n=8");
  });

  it("carries the file, its project, the lines, the mode and a nonce", () => {
    const h = viewerHash({ path: "G:\\game\\src\\Drop.cs", workspaceId: "ws-1", line: 12, endLine: 20, mode: "changes", sessionId: "s-2" }, 3)!;
    const q = new URLSearchParams(h.slice("#viewer?".length));
    expect(h.startsWith("#viewer?")).toBe(true);
    expect(Object.fromEntries(q)).toEqual({ path: "G:\\game\\src\\Drop.cs", workspace: "ws-1", line: "12", end: "20", mode: "changes", session: "s-2", n: "3" });
  });

  it("drops what is not valid, and refuses a missing path", () => {
    const q = new URLSearchParams(viewerHash({ path: "a.md", workspaceId: "bad id!", line: 0, endLine: 5, mode: "x", sessionId: "s&x=1" }, 1)!.slice(8));
    expect(Object.fromEntries(q)).toEqual({ path: "a.md", n: "1" });
    expect(new URLSearchParams(viewerHash({ path: "a.md", line: 9, endLine: 4 }, 1)!.slice(8)).get("end")).toBeNull();
    for (const bad of [null, {}, { path: "" }, { path: 3 }, { path: "a\nb" }, { path: "x".repeat(1001) }]) expect(viewerHash(bad, 1)).toBeNull();
    // 远程 step 3: a remote task's file, with where its relative name starts.
    const remote = new URLSearchParams(viewerHash({ path: "docs/a.md", remote: "task-1", cwd: "任务文件夹\\docs" }, 2)!.slice(8));
    expect([remote.get("remote"), remote.get("cwd")]).toEqual(["task-1", "任务文件夹\\docs"]);
    expect(new URLSearchParams(viewerHash({ path: "a.md", remote: "bad id!", cwd: "x" }, 2)!.slice(8)).get("remote")).toBeNull();
  });
});

describe("ViewerSet", () => {
  /** Opens as the shell does: the window it ends in (a new one named `fresh`). */
  const open = (set: ViewerSet<string>, owner: string, fresh: string, from: string | null = null): string => {
    const t = set.target(owner, from);
    if (!t.reuse) set.created(fresh, t.owner);
    return t.reuse ?? fresh;
  };

  it("gives each session a window of its own, reused until it is pinned", () => {
    const set = new ViewerSet<string>();
    expect(open(set, "s-1", "a")).toBe("a");
    expect(open(set, "s-2", "b")).toBe("b");
    expect(open(set, "s-1", "x")).toBe("a");
    expect(open(set, "s-2", "x")).toBe("b");
    expect(set.pin("a")).toBe(true);
    expect(set.isPinned("a")).toBe(true);
    expect(set.ownerOf("a")).toBe("s-1");
    // That session's next open makes a new preview; the pinned one and the other session's stay.
    expect(open(set, "s-1", "c")).toBe("c");
    expect(open(set, "s-2", "x")).toBe("b");
    expect(set.all().sort()).toEqual(["a", "b", "c"]);
  });

  it("shares one window between what no session opened", () => {
    const set = new ViewerSet<string>();
    expect(open(set, "", "marks")).toBe("marks");
    expect(open(set, "s-1", "a")).toBe("a");
    expect(open(set, "", "x")).toBe("marks");
  });

  it("keeps a link followed in a viewer there, or in its session's preview when that viewer is pinned", () => {
    const set = new ViewerSet<string>();
    open(set, "s-1", "a");
    open(set, "", "marks");
    // Whatever session the page names, the window's own counts.
    expect(open(set, "s-9", "x", "a")).toBe("a");
    expect(open(set, "s-9", "x", "marks")).toBe("marks");
    set.pin("a");
    expect(open(set, "", "b", "a")).toBe("b");
    expect(set.ownerOf("b")).toBe("s-1");
    expect(open(set, "", "x", "a")).toBe("b");
    // From a window that is no viewer (the workbench): by the session.
    expect(open(set, "s-1", "x", "workbench")).toBe("b");
  });

  it("closes the other viewers, not the pinned ones", () => {
    const set = new ViewerSet<string>();
    open(set, "s-1", "a");
    set.pin("a");
    open(set, "s-1", "b");
    open(set, "s-2", "c");
    open(set, "", "marks");
    expect(set.others("b")).toEqual(["c", "marks"]);
    expect(set.others("a")).toEqual(["b", "c", "marks"]);
  });

  it("forgets closed windows and refuses to pin a stranger", () => {
    const set = new ViewerSet<string>();
    open(set, "s-1", "a");
    set.closed("a");
    expect(set.target("s-1").reuse).toBeNull();
    expect(set.pin("z")).toBe(false);
    open(set, "s-1", "b");
    set.pin("b");
    expect(set.pin("b")).toBe(true); // pinning again is harmless
    set.closed("b");
    expect(set.isPinned("b")).toBe(false);
    expect(set.all()).toEqual([]);
  });
});

describe("safeFileName", () => {
  it("keeps the name, without folders or what Windows refuses", () => {
    expect(safeFileName("shot.png")).toBe("shot.png");
    expect(safeFileName("任务文件夹/docs/截图 1.png")).toBe("截图 1.png");
    expect(safeFileName("C:\\a\\b.png")).toBe("b.png");
    expect(safeFileName('a:b*c?"d<e>|.png')).toBe("a_b_c__d_e__.png");
    expect(safeFileName("name. ")).toBe("name");
    expect(safeFileName("")).toBe("图片");
    expect(safeFileName("..")).toBe("图片");
  });
});
