import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { publishFiles, publishReporter, syncPublish } from "./desk-publish.mjs";
import { at, click, closeDesk, desk, openDesk, readStatus } from "./release-fixture.mjs";

// 发布打包 from the 工作台 (R4-24): a made-up 工作台 in a temporary folder, never the real one. What release.mjs does with it
// is in the release-*.test.mjs files.
beforeEach(openDesk);
afterEach(closeDesk);

describe("syncPublish", () => {
  const T0 = Date.parse("2026-12-08T08:00:00.000Z");
  const MIN = 60_000;
  const iso = (ms) => new Date(ms).toISOString();
  const studio = [{ id: "studio", name: "AMO Studio", changes: 3, readyAt: iso(T0 + 20 * MIN) }];
  let now;
  /** The team server's request, and what it was asked. */
  let server;
  let asked;
  beforeEach(() => {
    now = T0;
    server = { signedIn: true, requestedAt: null };
    asked = [];
  });
  const files = () => publishFiles(desk, { now: () => now });
  const ask = async (on) => {
    asked.push(on);
    return (server.requestedAt = on ? now : null);
  };
  const minute = (more = {}) => syncPublish(files(), { waiting: studio, server, ask, ...more });

  it("passes a click on once, and its taking back", async () => {
    click({ id: "a", on: true, at: iso(T0 - 5000) });
    expect(await minute()).toBe(T0);
    expect(readStatus()).toEqual({ version: 1, at: iso(T0), handled: "a", requestedAt: iso(T0), waiting: studio, build: null, skipped: null, error: null });
    now += MIN;
    expect(await minute()).toBe(T0);
    expect(asked).toEqual([true]);
    click({ id: "b", on: false, at: iso(now) });
    expect(await minute()).toBe(null);
    expect(asked).toEqual([true, false]);
    expect(readStatus()).toMatchObject({ handled: "b", requestedAt: null, error: null });
    expect(readdirSync(dirname(at("x"))).sort()).toEqual(["状态.json", "请求.json"].sort());
  });

  it("writes only when something changed; shows what was clicked on 问题页", async () => {
    await minute();
    const before = readFileSync(at("状态.json"), "utf8");
    now += MIN;
    await minute();
    expect(readFileSync(at("状态.json"), "utf8")).toBe(before);
    server = { signedIn: true, requestedAt: now };
    await minute();
    expect(readStatus()).toMatchObject({ at: iso(now), requestedAt: iso(now), handled: null });
    // The server out of reach for a minute: as last known, nothing written, and no request for the build.
    const known = readFileSync(at("状态.json"), "utf8");
    now += MIN;
    server = { signedIn: true, why: "fetch failed" };
    expect(await minute()).toBe(null);
    expect(readFileSync(at("状态.json"), "utf8")).toBe(known);
    expect(asked).toEqual([]);
  });

  it("does not act on a click more than 10 minutes old", async () => {
    click({ id: "old", on: true, at: iso(T0 - 11 * MIN) });
    expect(await minute()).toBe(null);
    expect(asked).toEqual([]);
    expect(readStatus()).toMatchObject({ handled: "old", error: "发布请求过期了：10 分钟内没能执行" });
  });

  it("a click made during a build counts from the build's end", async () => {
    const report = publishReporter(files());
    await report({ start: { label: "AMO Studio 0.9.127", steps: ["类型检查"] } });
    click({ id: "during", on: true, at: iso(T0 + MIN) });
    now = T0 + 15 * MIN;
    await report({ end: { ok: true } });
    now += MIN;
    expect(await minute()).toBe(now);
    expect(asked).toEqual([true]);
    // Not for ever: Studio closed after the build.
    click({ id: "during2", on: true, at: iso(T0 + 2 * MIN) });
    now += 60 * MIN;
    await minute();
    expect(asked).toEqual([true]);
    expect(readStatus().error).toMatch("过期");
  });

  it("a build that ended with nothing sent and nothing wrong is no build in the file, failed or done (R4-33)", async () => {
    const report = publishReporter(files());
    const start = { start: { label: "AMO Studio 0.9.127", steps: ["类型检查"] } };
    await report(start);
    click({ id: "during", on: true, at: iso(T0 + MIN) });
    now = T0 + 15 * MIN;
    await report({ end: { ok: null, message: "master 在打包途中往前走了" } });
    const skipped = { startedAt: iso(T0), endedAt: iso(now), tools: ["AMO Studio 0.9.127"], message: "master 在打包途中往前走了" };
    expect(readStatus()).toMatchObject({ build: null, skipped, error: null });
    // A click made during it counts from its end too.
    now += MIN;
    expect(await minute()).toBe(now);
    expect(readStatus()).toMatchObject({ handled: "during", build: null, skipped, error: null });
    await report(start);
    expect(readStatus()).toMatchObject({ build: { state: "running" }, skipped: null });
    await report({ end: { ok: true } });
  });

  it("nothing to go out: handled with the reason, 问题页's own request left as it is; a taking back still goes", async () => {
    server.requestedAt = T0 - MIN;
    click({ id: "a", on: true, at: iso(T0) });
    expect(await minute({ waiting: [] })).toBe(T0 - MIN);
    expect(asked).toEqual([]);
    expect(readStatus()).toMatchObject({ handled: "a", error: "没有要发的改动", requestedAt: iso(T0 - MIN), waiting: [] });
    click({ id: "b", on: false, at: iso(T0) });
    expect(await minute({ waiting: [] })).toBe(null);
    expect(asked).toEqual([false]);
    expect(readStatus()).toMatchObject({ handled: "b", error: null });
  });

  it("not signed in, no answer, refused: says why and tries again until it expires", async () => {
    click({ id: "a", on: true, at: iso(T0) });
    server = { signedIn: false };
    await minute();
    expect(readStatus()).toMatchObject({ handled: null, requestedAt: null, error: "没登录 AMO 平台" });
    server = { signedIn: true, why: "The operation was aborted due to timeout" };
    await minute();
    expect(readStatus()).toMatchObject({ handled: null, error: "团队服务器没有回应：The operation was aborted due to timeout" });
    server = { signedIn: true, requestedAt: null };
    expect(await minute({ ask: async () => { throw new Error("/api/issues/release：403"); } })).toBe(null);
    expect(readStatus()).toMatchObject({ handled: null, requestedAt: null, error: "团队服务器没接受：/api/issues/release：403" });
    now += 9 * MIN;
    expect(await minute()).toBe(now);
    expect(readStatus()).toMatchObject({ handled: "a", error: null });

    click({ id: "b", on: true, at: iso(now) });
    server = { signedIn: false };
    await minute();
    now += 11 * MIN;
    await minute();
    expect(readStatus()).toMatchObject({ handled: "b", error: "发布请求过期了：10 分钟内没能执行" });
    expect(asked).toEqual([true]);
  });

  it("taken back before it was ever passed on: done, also without a login", async () => {
    click({ id: "a", on: true, at: iso(T0) });
    server = { signedIn: false };
    await minute();
    click({ id: "b", on: false, at: iso(T0) });
    await minute();
    expect(readStatus()).toMatchObject({ handled: "b", requestedAt: null, error: null });
    server = { signedIn: true, requestedAt: null };
    click({ id: "c", on: false, at: iso(T0) });
    expect(await minute()).toBe(null);
    expect(readStatus()).toMatchObject({ handled: "c", requestedAt: null, error: null });
    expect(asked).toEqual([]);
  });

  it("a click that cannot be marked handled is not passed on", async () => {
    click({ id: "a", on: true, at: iso(T0) });
    // A folder where the file goes: the rename fails each time.
    mkdirSync(at("状态.json"));
    expect(await minute()).toBe(null);
    expect(asked).toEqual([]);
    expect(readdirSync(dirname(at("x"))).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("a half-written or wrong request does nothing", async () => {
    mkdirSync(dirname(at("x")), { recursive: true });
    writeFileSync(at("请求.json"), '{ "id": "a", "on"');
    await minute();
    expect(readStatus().handled).toBe(null);
    click({ id: "a", on: "yes", at: iso(T0) });
    await minute();
    expect(readStatus()).toMatchObject({ handled: "a", error: "请求的内容不对，没处理" });
    expect(asked).toEqual([]);
  });

  it("the build's steps, a failure in one line; one that was cut off is not going on for ever", async () => {
    const report = publishReporter(files());
    const build = { startedAt: iso(T0), tools: ["AMO Studio 0.9.127", "AMO 便签 0.9.30"], pid: process.pid };
    await report({ start: { label: "AMO Studio 0.9.127、AMO 便签 0.9.30", steps: ["类型检查", "单测"] } });
    expect(readStatus().build).toEqual({ ...build, state: "running", step: "类型检查", endedAt: null, error: null });
    await report({ step: 1 });
    expect(readStatus().build.step).toBe("单测");
    await minute();
    expect(readStatus().build.state).toBe("running");
    now += MIN;
    await report({ end: { ok: false, message: "npx vitest run: exit 1\n失败的用例（1）：\nx" } });
    expect(readStatus().build).toEqual({ ...build, state: "failed", step: "单测", endedAt: iso(now), error: "单测：npx vitest run: exit 1" });

    await report({ start: { label: "AMO Studio 0.9.127", steps: ["类型检查"] } });
    const cut = readStatus();
    writeFileSync(at("状态.json"), JSON.stringify({ ...cut, build: { ...cut.build, pid: 2 ** 30 } }));
    await minute();
    expect(readStatus().build).toMatchObject({ state: "failed", endedAt: cut.at, error: "没有报结束（被打断了？）" });
  });

  it("a long step keeps `at` fresh until the build ends", async () => {
    const report = publishReporter(files(), { beat: 20 });
    await report({ start: { label: "AMO Studio 0.9.127", steps: ["单测"] } });
    now += 10 * MIN;
    await expect.poll(() => readStatus().at).toBe(iso(now));
    await report({ end: { ok: true } });
    const ended = readFileSync(at("状态.json"), "utf8");
    now += 10 * MIN;
    await new Promise((r) => setTimeout(r, 100));
    expect(readFileSync(at("状态.json"), "utf8")).toBe(ended);
  });

  it.runIf(process.platform === "win32")("a pid that is another program's by now is not the build", async () => {
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { windowsHide: true });
    try {
      await new Promise((r) => other.once("spawn", r));
      await publishReporter(files())({ start: { label: "AMO Studio 0.9.127", steps: ["类型检查"] } });
      const s = readStatus();
      const begun = (startedAt) => writeFileSync(at("状态.json"), JSON.stringify({ ...s, build: { ...s.build, pid: other.pid, startedAt: iso(startedAt) } }));
      // Began after that process did: its own.
      begun(Date.now() + 1000);
      await minute();
      expect(readStatus().build.state).toBe("running");
      begun(Date.now() - 60 * MIN);
      await minute();
      expect(readStatus().build).toMatchObject({ state: "failed", error: "没有报结束（被打断了？）" });
    } finally {
      other.kill();
    }
  }, 30_000);

  it("a 工作台 without AMO 维护: nothing, also when it goes while a build runs", async () => {
    const report = publishReporter(files());
    rmSync(join(desk, "AMO维护"), { recursive: true });
    expect(publishFiles(desk)).toBe(null);
    await report({ start: { label: "AMO Studio 0.9.127", steps: ["类型检查"] } });
    await publishReporter(null)({ start: { label: "x", steps: ["y"] } });
    expect(readdirSync(desk)).toEqual([]);
  });
});
