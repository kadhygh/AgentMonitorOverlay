import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AT_ONCE, again, at, auto, change, changelog, closeRelease, git, head, now, openRelease, put, readStatus, repo, setShop, setup, shop, silent, team } from "./release-fixture.mjs";

// R4-25: the version's commit is on master, packaging or uploading it failed (release-fixture.mjs).
beforeEach(openRelease);
afterEach(closeRelease);

describe("release.mjs auto --if-due", () => {
  for (const [what, fail] of [["packaging", ["package"]], ["uploading", ["studio"]]])
    it(`${what} failed after the version's commit: a click sends that version, not by itself on the same master`, async () => {
      setup({ fail });
      expect((await again("a")).code).toBe(1);
      const committed = head();
      const log = changelog("app");
      expect(log).toContain("## 0.1.1（");
      // The same failure is not tried again, though its own commit moved master.
      expect(await auto({ args: AT_ONCE })).toEqual(silent);
      expect(readStatus()).toMatchObject({ waiting: [{ id: "studio", changes: 1, readyAt: null }], build: { state: "failed", error: expect.stringMatching(fail[0] === "package" ? /^打包：/ : /^发布：没发出去：AMO Studio 0\.1\.1/) } });
      // Failed again: the same.
      expect((await again("b")).code).toBe(1);
      expect(await auto({ args: AT_ONCE })).toEqual(silent);
      setShop({ fail: [] });
      expect((await again("c")).out).toContain("已发布到测试通道：AMO Studio 0.1.1");
      expect(shop().out).toEqual([{ id: "studio", version: "0.1.1", notes: "- 二" }]);
      // No other commit, the CHANGELOG as it was; out now, so never again.
      expect(head()).toBe(committed);
      expect(changelog("app")).toBe(log);
      expect(git("rev-parse", "studio-v0.1.1")).toBe(committed);
      expect(readStatus()).toMatchObject({ handled: "c", waiting: [], error: null, build: { state: "done" } });
      expect(await auto({ args: AT_ONCE })).toEqual(silent);
      await again("d");
      expect(readStatus().error).toBe("没有要发的改动");
      expect(shop().out).toHaveLength(1);
    }, 90_000);

  it("one of three failed: only that one goes again, by itself once master moved", async () => {
    setup({ fail: ["notes"] });
    change("notes", "便签二");
    change("platform", "平台二");
    expect((await again("a")).code).toBe(1);
    expect(shop().out.map((o) => o.id).sort()).toEqual(["platform", "studio"]);
    setShop({ fail: [], out: [] });
    expect(await auto({ args: AT_ONCE })).toEqual(silent);
    put("fix.txt", "x");
    git("add", "fix.txt");
    git("commit", "-q", "-m", "fix: the server");
    // Quiet first, as after any failure.
    expect(await auto()).toEqual(silent);
    expect(Date.parse(readStatus().waiting[0].readyAt)).toBeGreaterThan(Date.now());
    expect((await auto({ args: AT_ONCE })).out).toContain("已发布到测试通道：AMO 便签 0.1.1");
    expect(shop().out).toEqual([{ id: "notes", version: "0.1.1", notes: "- 便签二" }]);
  }, 90_000);

  it("new entries before it went again: the next version has both, the unsent one's section goes into it", async () => {
    setup({ fail: ["studio"], hoursAgo: 3 });
    expect((await auto()).code).toBe(1);
    setShop({ fail: [] });
    change("app", "三");
    // Not the two-hour rule counted from 0.1.1's entries.
    expect(await auto({ args: ["--retry-quiet", "0"] })).toEqual(silent);
    expect(readStatus().waiting).toMatchObject([{ id: "studio", changes: 2 }]);
    expect((await again("b")).out).toContain("AMO Studio 0.1.1 提交了没发出去：它的改动说明并进 0.1.2");
    expect(shop().out).toEqual([{ id: "studio", version: "0.1.2", notes: "- 三\n- 二" }]);
    expect(changelog("app").split("\n").filter(Boolean).map((l) => l.split("（")[0])).toEqual(["# x", "## 下一版", "## 0.1.2", "- 三", "- 二", "## 0.1.0", "- 一"]);
  }, 90_000);

  it("published without its tag, half published, no answer, or being built elsewhere: not sent again", async () => {
    setup({ fail: ["studio"] });
    expect((await again("a")).code).toBe(1);
    setShop({ fail: [] });
    const nothing = async (id) => {
      await again(id);
      expect(shop().out.filter((o) => o.notes)).toEqual([]);
    };
    // On the channel, or a later one is.
    for (const v of ["0.1.1", "0.2.0"]) {
      setShop({ test: { studio: v } });
      await nothing(`on ${v}`);
      expect(readStatus().error).toBe("没有要发的改动");
    }
    // Its manifest is there, the channel not on it.
    setShop({ test: { studio: "0.1.0" }, out: [{ id: "studio", version: "0.1.1" }] });
    await nothing("half");
    setShop({ out: [], test: {} });
    await nothing("unknown");
    setShop({ test: { studio: "0.1.0" } });
    team.down = true;
    await nothing("down");
    expect(readStatus().error).toContain("团队服务器没有回应");
    team.down = false;
    rmSync(at("请求.json"));
    // This test's process is the other build.
    writeFileSync(join(repo(), ".git", "amo-release-going.json"), JSON.stringify({ pid: process.pid, startedAt: now() }));
    await nothing("going");
    rmSync(join(repo(), ".git", "amo-release-going.json"));
    expect((await again("now")).out).toContain("已发布到测试通道：AMO Studio 0.1.1");
  }, 120_000);
});
