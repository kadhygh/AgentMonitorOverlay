import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { again, auto, change, closeRelease, dir, git, head, note, noteFiles, openRelease, put, readStatus, repo, setShop, setup, shop, team } from "./release-fixture.mjs";

// release.mjs and the change notes (release-fixture.mjs).
beforeEach(openRelease);
afterEach(closeRelease);

describe("release.mjs auto --if-due", () => {
  // R4-33, plans/done/change-notes.md: a change's note in a file of its own, changes/*.md beside the CHANGELOG.
  describe("change notes", () => {
    const hoursAgo = (h) => new Date(Date.now() - h * 3600_000).toISOString();

    for (const crlf of [false, true])
      it(`go into the version's section after 「下一版」's entries, in the order they came, and their files go (${crlf ? "the 打包目录, CRLF" : "the main checkout, LF"})`, async () => {
        setup({ hoursAgo: 4 });
        // Written the old way: Studio has both, 平台 only that, 便签 only a note.
        change("platform", "平台二");
        note("notes", "n.md", "- 便签二\n");
        note("app", "README.md", "- 怎么写\n");
        note("app", "z-先.md", "\uFEFF- 先来的，带 $& 和 $1\n", hoursAgo(3));
        note("app", "a.md", "- 后来的\n  - 小条\r\n- 后来的第二条\n\n", hoursAgo(2));
        let root = repo();
        if (crlf) {
          git("config", "core.autocrlf", "true");
          root = join(dir, "release");
          git("-c", "core.autocrlf=true", "worktree", "add", "-q", "--detach", root, "master");
          cpSync(join(repo(), "studio", "node_modules"), join(root, "studio", "node_modules"), { recursive: true });
          expect(readFileSync(join(root, "studio", "packages", "app", "changes", "z-先.md"), "utf8")).toContain("\r\n");
        }
        team.requestedAt = Date.now();
        const r = await auto({ root });
        expect(r.out).toContain("已发布到测试通道：AMO Studio 0.1.1、AMO 便签 0.1.1、AMO 平台 0.1.1");
        expect(r.code).toBe(0);
        const studio = "- 二\n- 先来的，带 $& 和 $1\n- 后来的\n  - 小条\n- 后来的第二条";
        expect(Object.fromEntries(shop().out.map((o) => [o.id, o.notes]))).toEqual({ studio, notes: "- 便签二", platform: "- 平台二" });
        const committed = (pkg) => git("show", `master:studio/packages/${pkg}/CHANGELOG.md`).replace(/（[\d-]+）/g, "");
        expect(committed("app")).toBe(`# x\n\n## 下一版\n\n## 0.1.1\n\n${studio}\n\n## 0.1.0\n\n- 一`);
        expect(committed("notes")).toBe("# x\n\n## 下一版\n\n## 0.1.1\n\n- 便签二\n\n## 0.1.0\n\n- 一");
        // Gone in that one commit; nothing left over in either checkout.
        expect(git("log", "-1", "--diff-filter=D", "--name-only", "--format=%s", "-z", "master", "--", "studio/packages").split("\0").filter(Boolean).map((f) => f.trim())).toEqual([expect.stringContaining("chore(release)"), "studio/packages/app/changes/a.md", "studio/packages/app/changes/z-先.md", "studio/packages/notes/changes/n.md"]);
        expect(noteFiles("app")).toEqual(["README.md"]);
        for (const at of new Set([repo(), root])) expect(git("-c", `core.autocrlf=${crlf}`, "-C", at, "status", "--porcelain")).toBe("");
      }, 60_000);

    it("with a version that never went out: the next one has its entries after the new note's", async () => {
      setup({ fail: ["studio"] });
      expect((await again("a")).code).toBe(1);
      setShop({ fail: [] });
      note("app", "n.md", "- 三\n");
      expect((await again("b")).out).toContain("AMO Studio 0.1.1 提交了没发出去：它的改动说明并进 0.1.2");
      expect(shop().out).toEqual([{ id: "studio", version: "0.1.2", notes: "- 三\n- 二" }]);
    }, 60_000);

    it("one written wrong: stopped before the tests, naming it, also when it is all the tool has", async () => {
      setup();
      const file = "packages/notes/changes/n.md";
      for (const [text, why] of [["", "是空的"], ["\n- 空一行\n", "第一行要以「- 」开头"], ["- 好的\n\n## 标题\n- 丢了\n", "不能有「## 」开头的标题行"], ["修了\n", "第一行要以「- 」开头"]]) {
        note("notes", "n.md", text);
        const r = await auto({ cmd: ["notes"] });
        expect(r.out).toContain(`发布停下了：AMO 便签：改动说明 ${file} 格式不对：${why}`);
        expect(r.code).toBe(1);
      }
      const master = head();
      team.requestedAt = Date.now();
      expect((await auto()).code).toBe(1);
      expect(readStatus().build).toMatchObject({ state: "failed", step: "准备", tools: ["AMO Studio", "AMO 便签"], error: expect.stringContaining(file) });
      expect(head()).toBe(master);
      expect(git("status", "--porcelain")).toBe("");
      expect(shop().out).toEqual([]);
    }, 60_000);

    it("none at all: says where to write one", async () => {
      setup();
      expect((await auto({ cmd: ["notes"] })).out).toContain("AMO 便签：还没写改动说明：在 packages/notes/changes/ 里加一个 .md");
    }, 60_000);

    it("due and status count them; the two hours run from the oldest one there", async () => {
      setup({ hoursAgo: 5 });
      note("notes", "old.md", "- 一\n- 二\n", hoursAgo(3));
      note("platform", "new.md", "- 一\n", hoursAgo(1));
      // Both changed just now: neither is quiet.
      for (const pkg of ["notes", "platform"]) put(`studio/packages/${pkg}/x.txt`, "x");
      git("add", ".");
      git("commit", "-q", "-m", "fix: x");
      const all = (await auto({ cmd: ["due"] })).out;
      expect(all).toContain("AMO 便签（notes）上次发布后 2 个提交，「下一版」2 条");
      expect(all).toContain("AMO 平台（platform）上次发布后 2 个提交，「下一版」1 条");
      const ready = (await auto({ cmd: ["due", "--wait", "30"] })).out;
      expect(ready).toContain("AMO 便签（notes）");
      expect(ready).not.toContain("AMO 平台（platform）");

      // The other tools' files, which status reads too.
      for (const pkg of ["reviewer", "relay-app", "relay"]) {
        put(`studio/packages/${pkg}/package.json`, '{ "version": "0.1.0" }');
        put(`studio/packages/${pkg}/CHANGELOG.md`, "# x\n\n## 下一版\n");
      }
      put("studio/packages/relay/src/protocol.ts", 'export const RELAY_VERSION = "0.1.0";\n');
      put("studio/mobile/iosApp/Version.xcconfig", "MARKETING_VERSION = 0.1.0\n");
      put("studio/mobile/iosApp/CHANGELOG.md", "# x\n\n## 下一版\n");
      put("studio/mobile/iosApp/changes/n.md", "- 一\n");
      const { code, out } = await auto({ cmd: ["status"] });
      expect(code).toBe(0);
      expect(out).toMatch(/AMO 便签 .*；「下一版」2 条/);
      expect(out).toMatch(/AMO Reviewer .*；「下一版」0 条/);
      expect(out).toMatch(/iOS 版 .*；「下一版」1 条/);
    }, 60_000);

    it("from a branch merged after the release: waits for the next version", async () => {
      setup();
      git("checkout", "-q", "-b", "late");
      note("app", "late.md", "- 晚到的\n");
      git("checkout", "-q", "master");
      note("app", "n.md", "- 三\n");
      expect((await again("a")).code).toBe(0);
      git("merge", "-q", "--no-edit", "late");
      expect(noteFiles("app")).toEqual(["late.md"]);
      expect((await again("b")).code).toBe(0);
      expect(shop().out.map((o) => [o.version, o.notes])).toEqual([["0.1.1", "- 二\n- 三"], ["0.1.2", "- 晚到的"]]);
      expect(noteFiles("app")).toEqual([]);
    }, 60_000);

    it("one changed in the main checkout and not committed: 自动打包 waits for it", async () => {
      setup();
      note("app", "n.md", "- 三\n");
      put("studio/packages/app/changes/n.md", "- 三，改了一半\n");
      expect(await again("a")).toEqual({ code: 0, out: "等主工作区提交：studio/packages/app/changes/n.md 有没提交的改动，发布提交合不进 master\n" });
    }, 60_000);

    it("a new one in the main checkout, not in git yet: the 打包目录 builds without it and leaves it there", async () => {
      setup();
      note("app", "n.md", "- 三\n");
      const root = join(dir, "release");
      git("worktree", "add", "-q", "--detach", root, "master");
      cpSync(join(repo(), "studio", "node_modules"), join(root, "studio", "node_modules"), { recursive: true });
      put("studio/packages/app/changes/new.md", "- 还没提交\n");
      team.requestedAt = Date.now();
      expect((await auto({ root })).code).toBe(0);
      expect(shop().out).toEqual([{ id: "studio", version: "0.1.1", notes: "- 二\n- 三" }]);
      expect(git("status", "--porcelain", "-uall")).toBe("?? studio/packages/app/changes/new.md");
    }, 60_000);
  });
});
