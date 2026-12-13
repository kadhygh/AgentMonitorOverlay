import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLane } from "./e2e-lane.mjs";
import { AT_ONCE, auto, closeRelease, dir, git, head, openRelease, repo, setup, shop, silent, team } from "./release-fixture.mjs";

// The full e2e gate (R5-16, plans/done/e2e-flow.md): release.mjs with --lane-dir builds a master only once the e2e lane passed
// it. The lane's record is a made-up one in the temporary folder (LOCALAPPDATA), the lane folder the made-up repository
// (release-fixture.mjs); nothing of this machine's.
beforeEach(openRelease);
afterEach(closeRelease);

const env = () => ({ LOCALAPPDATA: join(dir, "local") });
const laneFile = () => join(dir, "local", "amo-dev", "e2e", "lane.jsonl");
const lane = (over = {}) => appendLane(laneFile(), { sha: head(), subject: "x", startedAt: new Date(2026, 11, 9, 14, 58).getTime(), ms: 600_000, passed: 340, failed: [], flaky: [], skipped: 0, stopped: null, ...over });
const GATE = () => ["--lane-dir", repo()];
const failedFile = () => JSON.parse(readFileSync(join(repo(), ".git", "amo-release-failed.json"), "utf8"));

describe("release.mjs auto --if-due --lane-dir", () => {
  it("without --lane-dir nothing of it: a master the lane failed goes out as before", async () => {
    setup();
    lane({ failed: ["a.spec.ts:1 x"] });
    const r = await auto({ args: AT_ONCE, env: env() });
    expect(r.out).toContain("已发布到测试通道：AMO Studio 0.1.1");
    expect(r.out).not.toContain("e2e");
  }, 60_000);

  it("waits for the lane, fails on what it failed, and goes once 值守 accepted it", async () => {
    setup();
    const tip = head();
    const short = tip.slice(0, 8);
    // Not run yet: silent; a line when 发布打包 was clicked. Nothing built.
    expect(await auto({ args: [...AT_ONCE, ...GATE()], env: env() })).toEqual(silent);
    team.requestedAt = Date.now();
    expect(await auto({ args: GATE(), env: env() })).toEqual({ code: 0, out: `等车道跑 ${short}\n` });
    team.requestedAt = null;
    expect(team.steps).toEqual([]);

    // Failed: a failed build on 问题页, and not again by itself on this master.
    lane({ failed: ["e2e/studio/a.spec.ts:12 设置页"], from: "f".repeat(40) });
    const failed = await auto({ args: [...AT_ONCE, ...GATE()], env: env() });
    const why = `全量 e2e 在 ${short} 上挂了 1 条：e2e/studio/a.spec.ts:12 设置页（车道 12-09 14:58），上一个过了的是 ffffffff`;
    expect(failed.code).toBe(1);
    expect(failed.out).toContain(`发布停下了：${why}`);
    expect(team.steps).toEqual([{ start: { label: "AMO Studio", steps: ["准备"] } }, { end: { ok: false, message: why } }]);
    expect(failedFile()).toMatchObject({ sha: tip, gate: true });
    expect(await auto({ args: [...AT_ONCE, ...GATE()], env: env() })).toEqual(silent);
    expect(shop().out).toEqual([]);

    // Accepted (e2e-lane.mjs --accept): out without a click.
    lane({ accepted: "重跑两次都过" });
    const out = await auto({ args: [...AT_ONCE, ...GATE()], env: env() });
    expect(out.code).toBe(0);
    expect(out.out).toContain(`全量 e2e：${short} 放行了（重跑两次都过）`);
    expect(out.out).toContain("已发布到测试通道：AMO Studio 0.1.1");
    expect(git("log", "-1", "--format=%s")).toBe("chore(release): test channel — AMO Studio 0.1.1（没跑测试）");
  }, 90_000);

  it("a lane folder that is not there: no gate, and it says so", async () => {
    setup();
    const r = await auto({ args: [...AT_ONCE, "--lane-dir", join(dir, "nowhere")], env: env() });
    expect(r.out).toContain("不是 git 目录），不看全量 e2e");
    expect(r.out).toContain("已发布到测试通道：AMO Studio 0.1.1");
  }, 60_000);

  it("a lane that did not finish twice is a failure; once, it waits", async () => {
    setup();
    lane({ stopped: "没跑到用例：停在 npm run build（退出码 1）" });
    expect(await auto({ args: [...AT_ONCE, ...GATE()], env: env() })).toEqual(silent);
    lane({ stopped: "没跑到用例：停在 npm run build（退出码 1）" });
    const r = await auto({ args: [...AT_ONCE, ...GATE()], env: env() });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`车道在 ${head().slice(0, 8)} 上 2 次都没跑完：没跑到用例：停在 npm run build（退出码 1）`);
  }, 60_000);
});

describe("a manual release with --lane-dir", () => {
  it("stops on a master the lane did not pass; --skip-e2e-gate goes on and says so in the commit", async () => {
    setup();
    const manual = (...more) => auto({ cmd: ["studio"], args: [...GATE(), ...more], env: env() });
    let r = await manual("--dry-run");
    expect(r.code).toBe(1);
    expect(r.out).toContain(`发布停下了：等车道跑 ${head().slice(0, 8)}。确认要发，加 --skip-e2e-gate`);
    lane();
    r = await manual("--dry-run");
    expect(r.out).toContain(`全量 e2e：车道在 ${head().slice(0, 8)} 上过了`);
    expect(r.out).toContain("--dry-run：到这里为止");
    lane({ sha: head(), failed: ["a.spec.ts:1 x"] });
    r = await manual("--skip-e2e-gate");
    expect(r.out).toContain("跳过了全量 e2e 的关卡（--skip-e2e-gate）");
    expect(r.out).toContain("已发布到测试通道：AMO Studio 0.1.1");
    expect(git("log", "-1", "--format=%s")).toBe("chore(release): test channel — AMO Studio 0.1.1（没跑测试）（跳过了全量 e2e 关卡）");
  }, 90_000);
});
