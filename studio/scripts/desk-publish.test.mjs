import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listenInStudioRange } from "@amo-studio/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { publishFiles, publishReporter, syncPublish } from "./desk-publish.mjs";

// 发布打包 from the 工作台 (R4-24): a made-up 工作台, team server and repository in a temporary folder, never the real ones.
let dir;
let desk;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "amo-desk-publish-"));
  desk = join(dir, "desk");
  mkdirSync(join(desk, "AMO维护"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

const at = (name) => join(desk, "AMO维护", "发布", name);
const readStatus = () => JSON.parse(readFileSync(at("状态.json"), "utf8"));
function click(request) {
  mkdirSync(dirname(at("x")), { recursive: true });
  writeFileSync(at("请求.json"), JSON.stringify(request));
}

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
    expect(readStatus()).toEqual({ version: 1, at: iso(T0), handled: "a", requestedAt: iso(T0), waiting: studio, build: null, error: null });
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
    expect(readStatus().build).toEqual({ ...build, state: "failed", step: "单测", endedAt: iso(now), error: "npx vitest run: exit 1" });

    await report({ start: { label: "AMO Studio 0.9.127", steps: ["类型检查"] } });
    const cut = readStatus();
    writeFileSync(at("状态.json"), JSON.stringify({ ...cut, build: { ...cut.build, pid: 2 ** 30 } }));
    await minute();
    expect(readStatus().build).toMatchObject({ state: "failed", endedAt: cut.at, error: "没有报结束（被打断了？）" });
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

describe("release.mjs auto --if-due", () => {
  const SCRIPTS = resolve(fileURLToPath(import.meta.url), "..");
  let server;
  /** The team server and the Studio Host in one: the request, the requests made, the status file at each build report. */
  let team;
  beforeEach(async () => {
    team = { requestedAt: null, posts: [], steps: [], down: false };
    server = createServer(async (req, res) => {
      let text = "";
      for await (const c of req) text += c;
      const send = (code, v) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(v));
      if (req.url === "/api/desk") return send(200, { folder: desk });
      if (team.down) return send(503, {});
      if (req.method === "POST") {
        const body = JSON.parse(text);
        if (req.url === "/api/issues/release") team.requestedAt = body.on ? Date.now() : null;
        if (req.url === "/api/issues/release/done") team.requestedAt = null;
        if (req.url === "/api/issues/release/build") team.steps.push(body);
        else team.posts.push([req.url, body]);
      }
      send(200, { issues: [], release: { requestedAt: team.requestedAt } });
    });
    await listenInStudioRange(server);
  });
  afterEach(() => new Promise((r) => (server.closeAllConnections(), server.close(r))));

  const repo = () => join(dir, "repo");
  const git = (...a) => execFileSync("git", ["-c", "user.name=AMO Test", "-c", "user.email=amo@test.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...a], { cwd: repo(), encoding: "utf8", windowsHide: true }).trim();
  const put = (file, text) => {
    mkdirSync(dirname(join(repo(), file)), { recursive: true });
    writeFileSync(join(repo(), file), text);
  };

  /** A repository with release.mjs, whose builds and publishing are made up; Studio 0.1.0 is out, one change waits. */
  function setup({ signedIn = true, packageFails = false, change = true } = {}) {
    const url = `http://127.0.0.1:${server.address().port}`;
    mkdirSync(repo(), { recursive: true });
    git("init", "-q", "-b", "master");
    git("config", "user.name", "AMO Test");
    git("config", "user.email", "amo@test.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "core.autocrlf", "false");
    for (const f of ["release.mjs", "amo-tools.mjs", "ios-release.mjs", "desk-release.mjs", "desk-publish.mjs"]) {
      mkdirSync(join(repo(), "studio", "scripts"), { recursive: true });
      copyFileSync(join(SCRIPTS, f), join(repo(), "studio", "scripts", f));
    }
    put("studio/scripts/relay-mac.mjs", "");
    put("studio/package.json", JSON.stringify({ name: "x", version: "0.0.0", scripts: { "package:platform": "node scripts/pack.mjs" } }));
    put("studio/scripts/pack.mjs", `process.exit(${packageFails ? 3 : 0});`);
    put("studio/package-lock.json", "{}");
    put("studio/packages/app/package.json", '{ "name": "app", "version": "0.1.0" }');
    put("studio/packages/app/CHANGELOG.md", "# x\n\n## 下一版\n\n## 0.1.0（2026-12-01）\n\n- 一\n");
    put(".gitignore", "node_modules\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("tag", "studio-v0.1.0");
    if (change) {
      put("studio/packages/app/CHANGELOG.md", "# x\n\n## 下一版\n\n- 二\n\n## 0.1.0（2026-12-01）\n\n- 一\n");
      git("commit", "-q", "-am", "fix(studio): 二");
    }
    put("studio/node_modules/.amo-lock-sha", createHash("sha256").update("{}").digest("hex"));
    put("studio/node_modules/@amo-studio/account/package.json", '{ "type": "module", "main": "index.js" }');
    put("studio/node_modules/@amo-studio/account/index.js", `export const readAccount = async () => (${signedIn ? JSON.stringify({ server: url, key: "k" }) : "null"});`);
    mkdirSync(join(dir, "data"));
    writeFileSync(join(dir, "data", "host.json"), JSON.stringify({ url }));
    writeFileSync(join(dir, "data", "host-token"), "tok");
  }

  /** As 自动打包 runs it, with no tests; nothing of this machine's Studio, platform or AMO. */
  async function auto({ studio = true } = {}) {
    const env = { ...process.env, APPDATA: join(dir, "appdata"), AMO_HOME: join(dir, "amo"), AMO_STUDIO_HOME: join(dir, "studio-home"), AMO_STUDIO_DATA_DIR: studio ? join(dir, "data") : join(dir, "none") };
    const child = spawn(process.execPath, [join(repo(), "studio", "scripts", "release.mjs"), "auto", "--if-due", "--skip-tests"], { cwd: repo(), env, windowsHide: true });
    let out = "";
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (out += b));
    const code = await new Promise((r) => child.on("close", r));
    return { code, out };
  }
  const now = () => new Date().toISOString();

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
    setup({ packageFails: true });
    click({ id: "a", on: true, at: now() });
    expect((await auto()).code).toBe(1);
    expect(readStatus().build).toMatchObject({ state: "failed", step: "打包", tools: ["AMO Studio 0.1.1"], error: expect.stringContaining("exit 3") });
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
