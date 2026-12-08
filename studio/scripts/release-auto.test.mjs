import { existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { at, auto, click, closeRelease, desk, git, now, openRelease, put, readStatus, repo, setup, team } from "./release-fixture.mjs";

// release.mjs auto --if-due with the 工作台's 发布打包 (R4-24): when it builds, and what the file says (release-fixture.mjs).
beforeEach(openRelease);
afterEach(closeRelease);

describe("release.mjs auto --if-due", () => {
  it("silent while nothing is asked; a click in the 工作台 builds, and the file says what went out", async () => {
    setup();
    expect(await auto()).toEqual({ code: 0, out: "" });
    const s = readStatus();
    expect(s).toMatchObject({ handled: null, requestedAt: null, build: null, error: null, waiting: [{ id: "studio", name: "AMO Studio", changes: 1 }] });
    const changed = Number(git("log", "-1", "--format=%ct")) * 1000;
    expect(Date.parse(s.waiting[0].readyAt)).toBe(changed + 30 * 60_000);

    click({ id: "a", on: true, at: now() });
    const r = await auto();
    expect(r.out).toContain("已发布到测试通道：AMO Studio 0.1.1");
    expect(r.code).toBe(0);
    expect(team.posts).toEqual([["/api/issues/release", { on: true }], ["/api/issues/release/done", { version: "AMO Studio 0.1.1", numbers: [] }]]);
    expect(readStatus()).toMatchObject({ handled: "a", requestedAt: null, waiting: [], error: null, build: { state: "done", step: "发布", tools: ["AMO Studio 0.1.1"], error: null } });
    // Clicked again with nothing left.
    click({ id: "b", on: true, at: now() });
    expect(await auto()).toEqual({ code: 0, out: "" });
    expect(readStatus()).toMatchObject({ handled: "b", error: "没有要发的改动" });
    expect(team.posts).toHaveLength(2);
  }, 60_000);

  it("a build that fails is in the file, with the step it stopped at", async () => {
    setup({ fail: ["package"] });
    click({ id: "a", on: true, at: now() });
    expect((await auto()).code).toBe(1);
    expect(readStatus().build).toMatchObject({ state: "failed", step: "打包", tools: ["AMO Studio 0.1.1"], error: expect.stringMatching(/^打包：.*exit 3/) });
    expect(team.steps.at(-1).end.ok).toBe(false);
  }, 60_000);

  it("stopped before the build began: that is in the file too, and it waits for a click (readyAt null)", async () => {
    setup();
    // Something uncommitted: preflight refuses.
    put("studio/scripts/left.mjs", "x");
    click({ id: "a", on: true, at: now() });
    expect((await auto()).code).toBe(1);
    expect(readStatus().build).toMatchObject({ state: "failed", step: "准备", tools: ["AMO Studio"], error: expect.stringContaining("有没提交的改动") });
    expect(await auto()).toEqual({ code: 0, out: "" });
    expect(readStatus().waiting[0].readyAt).toBe(null);
    rmSync(join(repo(), "studio", "scripts", "left.mjs"));
    click({ id: "b", on: true, at: now() });
    expect((await auto()).out).toContain("已发布到测试通道：AMO Studio 0.1.1");
    expect(readStatus().build.state).toBe("done");
  }, 60_000);

  it("no login, or the server refusing: silent, the reason in the file", async () => {
    setup({ signedIn: false });
    click({ id: "a", on: true, at: now() });
    expect(await auto()).toEqual({ code: 0, out: "" });
    expect(readStatus()).toMatchObject({ handled: null, error: "没登录 AMO 平台" });
    expect(team.posts).toEqual([]);
  }, 60_000);

  it("no Studio or no AMO 维护: nothing written, a request on 问题页 still builds", async () => {
    setup();
    team.requestedAt = Date.now();
    expect((await auto({ studio: false })).out).toContain("已发布到测试通道：AMO Studio 0.1.1");
    expect(existsSync(dirname(at("x")))).toBe(false);
    rmSync(join(desk, "AMO维护"), { recursive: true });
    expect(await auto()).toEqual({ code: 0, out: "" });
    expect(readdirSync(desk)).toEqual([]);
  }, 60_000);

  it("the server down: silent, the last state kept, a click waits with the reason", async () => {
    setup();
    team.down = true;
    click({ id: "a", on: true, at: now() });
    expect(await auto()).toEqual({ code: 0, out: "" });
    expect(readStatus()).toMatchObject({ handled: null, error: expect.stringContaining("团队服务器没有回应") });
  }, 60_000);
});
