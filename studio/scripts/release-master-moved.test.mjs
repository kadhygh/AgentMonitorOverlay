import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { auto, changelog, closeRelease, dir, git, head, note, noteFiles, openRelease, put, readStatus, repo, setup, shop, team } from "./release-fixture.mjs";

// release.mjs while master moves under it (release-fixture.mjs).
beforeEach(openRelease);
afterEach(closeRelease);

describe("release.mjs auto --if-due", () => {
  // R4-33: others' commits come onto master between the build's start and its release commit's landing.
  describe("master moves during a build in the 打包目录", () => {
    const root = () => join(dir, "release");
    const failedFile = () => join(repo(), ".git", "worktrees", "release", "amo-release-failed.json");
    const MOVED = (from, to) => `master 在打包途中往前走了（${from.slice(0, 7)} → ${to.slice(0, 7)}），这次不发，下一次重来`;
    /** The main checkout with master, the 打包目录 (detached) beside it; 发布打包 clicked. */
    function setupRelease() {
      setup();
      git("worktree", "add", "-q", "--detach", root(), "master");
      cpSync(join(repo(), "studio", "node_modules"), join(root(), "studio", "node_modules"), { recursive: true });
      team.requestedAt = Date.now();
    }
    /** Another session's commit, not on master yet. */
    const other = () => git("commit-tree", "master^{tree}", "-p", "master", "-m", "fix: other");
    const move = (to) => git("update-ref", "refs/heads/master", to);
    /** Nothing of the build is left in the 打包目录 or on master. */
    function untouched(master) {
      expect(head()).toBe(master);
      expect(git("-C", root(), "status", "--porcelain")).toBe("");
      expect(shop().out).toEqual([]);
      expect(git("tag", "--list", "studio-v*")).toBe("studio-v0.1.0");
    }
    /** Runs in the repository after its first release commit, before that lands. */
    function afterCommit(sh) {
      mkdirSync(join(dir, "hooks"));
      writeFileSync(join(dir, "hooks", "post-commit"), `#!/bin/sh\n${sh}\n`, { mode: 0o755 });
      git("config", "core.hooksPath", join(dir, "hooks").replaceAll("\\", "/"));
    }

    it("before the version is written: nothing written or committed, no failure, an earlier one kept; the next run sends it", async () => {
      setupRelease();
      const from = head();
      const to = other();
      const earlier = JSON.stringify({ sha: "0".repeat(40), at: 1 });
      writeFileSync(failedFile(), earlier);
      // A release commit would leave its mark.
      afterCommit(`echo x > '${join(dir, "committed").replaceAll("\\", "/")}'`);
      team.onStart = () => move(to);
      const r = await auto({ root: root() });
      expect(r.out).toContain(MOVED(from, to));
      expect(r.out).not.toContain("发布停下了");
      expect(r.code).toBe(0);
      expect(existsSync(join(dir, "committed"))).toBe(false);
      expect(git("-C", root(), "rev-parse", "HEAD")).toBe(from);
      untouched(to);
      expect(readFileSync(failedFile(), "utf8")).toBe(earlier);
      // Neither failed nor done on 问题页 and in the 工作台.
      expect(team.steps.at(-1)).toEqual({ end: { ok: null, message: MOVED(from, to) } });
      expect(readStatus()).toMatchObject({ build: null, skipped: { tools: ["AMO Studio 0.1.1"], message: MOVED(from, to) } });

      team.onStart = undefined;
      const next = await auto({ root: root() });
      expect(next.out).toContain("已发布到测试通道：AMO Studio 0.1.1");
      expect(next.code).toBe(0);
      expect(git("rev-parse", "master~1")).toBe(to);
      expect(existsSync(failedFile())).toBe(false);
    }, 60_000);

    it("after the release commit, so it cannot land: the same, back on master", async () => {
      setupRelease();
      note("app", "n.md", "- 小文件\n");
      const from = head();
      const to = other();
      afterCommit(`git update-ref refs/heads/master ${to}`);
      const r = await auto({ root: root() });
      expect(r.out).toContain(MOVED(from, to));
      expect(r.code).toBe(0);
      expect(git("-C", root(), "rev-parse", "HEAD")).toBe(to);
      untouched(to);
      // The commit that did not land had taken the note.
      expect(noteFiles("app", root())).toEqual(["n.md"]);
      expect(existsSync(failedFile())).toBe(false);
    }, 60_000);

    it("master where it was, the main checkout's uncommitted change in the way: a failure as before", async () => {
      setupRelease();
      const from = head();
      team.onStart = () => put("studio/packages/app/CHANGELOG.md", `${changelog("app")}x\n`);
      const r = await auto({ root: root() });
      expect(r.out).toContain("发布停下了：发布提交合不进 master（主工作区没提交的改动和它冲突），这次没发");
      expect(r.code).toBe(1);
      untouched(from);
      expect(team.steps.at(-1).end.ok).toBe(false);
      expect(JSON.parse(readFileSync(failedFile(), "utf8")).sha).toBe(from);
    }, 60_000);

    it("released by hand: the same line, exit 1", async () => {
      setupRelease();
      const from = head();
      const to = other();
      team.onStart = () => move(to);
      const r = await auto({ root: root(), cmd: ["studio"] });
      expect(r.out).toContain(MOVED(from, to));
      expect(r.out).not.toContain("发布停下了");
      expect(r.code).toBe(1);
      untouched(to);
    }, 60_000);
  });
});
