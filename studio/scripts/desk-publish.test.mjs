import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
      if (req.url === "/api/platform/channels") return send(200, { test: shop().test, stable: {} });
      const m = /^\/api\/platform\/tools\/(\w+)\/([\d.]+)\/summary$/.exec(req.url);
      if (m) return send(shop().out.some((o) => o.id === m[1] && o.version === m[2]) ? 200 : 404, {});
      if (req.method === "POST") {
        const body = JSON.parse(text);
        if (req.url === "/api/issues/release") team.requestedAt = body.on ? Date.now() : null;
        if (req.url === "/api/issues/release/done") team.requestedAt = null;
        if (req.url === "/api/issues/release/build") {
          team.steps.push(body);
          if (body.start) team.onStart?.();
        } else team.posts.push([req.url, body]);
      }
      send(200, { issues: [], release: { requestedAt: team.requestedAt } });
    });
    await listenInStudioRange(server);
  });
  afterEach(() => new Promise((r) => (server.closeAllConnections(), server.close(r))));

  const repo = () => join(dir, "repo");
  /** The commits' time. */
  let when;
  const git = (...a) => execFileSync("git", ["-c", "user.name=AMO Test", "-c", "user.email=amo@test.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...a], { cwd: repo(), encoding: "utf8", windowsHide: true, env: { ...process.env, ...(when ? { GIT_COMMITTER_DATE: when } : {}) } }).trim();
  const put = (file, text) => {
    mkdirSync(dirname(join(repo(), file)), { recursive: true });
    writeFileSync(join(repo(), file), text);
  };

  /** What the made-up packaging and publishing do (fail: "package" or tool ids) and did (out), and the test channel. */
  const shop = () => JSON.parse(readFileSync(join(dir, "shop.json"), "utf8"));
  const setShop = (more) => writeFileSync(join(dir, "shop.json"), JSON.stringify({ ...shop(), ...more }));
  const PKG = { studio: "app", notes: "notes", platform: "platform" };
  const changelog = (pkg) => readFileSync(join(repo(), "studio", "packages", pkg, "CHANGELOG.md"), "utf8");
  /** An entry written into 「下一版」 and committed with the change. */
  function change(pkg, entry) {
    put(`studio/packages/${pkg}/CHANGELOG.md`, changelog(pkg).replace("## 下一版\n", `## 下一版\n\n- ${entry}`));
    git("commit", "-q", "-am", `fix: ${entry}`);
  }
  /** A note in the package's changes/, committed (`time`: then). */
  function note(pkg, name, text, time) {
    put(`studio/packages/${pkg}/changes/${name}`, text);
    git("add", "studio/packages");
    when = time;
    git("commit", "-q", "-m", `fix: ${name}`);
    when = undefined;
  }
  const noteFiles = (pkg, root = repo()) => {
    const at = join(root, "studio", "packages", pkg, "changes");
    return existsSync(at) ? readdirSync(at) : [];
  };

  /** A repository with release.mjs, whose builds and publishing are made up; Studio 0.1.0 is out, one change waits. */
  function setup({ signedIn = true, fail = [], hoursAgo = 0 } = {}) {
    when = hoursAgo ? new Date(Date.now() - hoursAgo * 3600_000).toISOString() : undefined;
    const url = `http://127.0.0.1:${server.address().port}`;
    mkdirSync(repo(), { recursive: true });
    git("init", "-q", "-b", "master");
    git("config", "user.name", "AMO Test");
    git("config", "user.email", "amo@test.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "core.autocrlf", "false");
    for (const f of ["release.mjs", "amo-tools.mjs", "ios-release.mjs", "desk-release.mjs", "desk-publish.mjs", "platform-publish.mjs"]) {
      mkdirSync(join(repo(), "studio", "scripts"), { recursive: true });
      copyFileSync(join(SCRIPTS, f), join(repo(), "studio", "scripts", f));
    }
    const file = JSON.stringify(join(dir, "shop.json"));
    writeFileSync(join(dir, "shop.json"), JSON.stringify({ fail, out: [], test: { studio: "0.1.0", notes: "0.1.0", platform: "0.1.0" } }));
    put("studio/scripts/relay-mac.mjs", `import { readFileSync, writeFileSync } from "node:fs";
import { changelogSection, toolVersion } from "./amo-tools.mjs";
const [, , , id] = process.argv;
if (!id) process.exit(0);
const shop = JSON.parse(readFileSync(${file}, "utf8"));
if (shop.fail.includes(id)) process.exit(4);
const version = toolVersion(id);
shop.out.push({ id, version, notes: changelogSection(id, version) });
shop.test[id] = version;
writeFileSync(${file}, JSON.stringify(shop));
`);
    put("studio/package.json", JSON.stringify({ name: "x", version: "0.0.0", scripts: { "package:platform": "node scripts/pack.mjs" } }));
    put("studio/scripts/pack.mjs", `import { readFileSync } from "node:fs";
process.exit(JSON.parse(readFileSync(${file}, "utf8")).fail.includes("package") ? 3 : 0);
`);
    put("studio/package-lock.json", "{}");
    for (const pkg of Object.values(PKG)) {
      put(`studio/packages/${pkg}/package.json`, `{ "name": "${pkg}", "version": "0.1.0" }`);
      put(`studio/packages/${pkg}/CHANGELOG.md`, "# x\n\n## 下一版\n\n## 0.1.0（2026-12-01）\n\n- 一\n");
    }
    put(".gitignore", "node_modules\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    for (const id of Object.keys(PKG)) git("tag", `${id}-v0.1.0`);
    change("app", "二");
    when = undefined;
    put("studio/node_modules/.amo-lock-sha", createHash("sha256").update("{}").digest("hex"));
    put("studio/node_modules/@amo-studio/account/package.json", '{ "type": "module", "main": "index.js" }');
    put("studio/node_modules/@amo-studio/account/index.js", `export const readAccount = async () => (${signedIn ? JSON.stringify({ server: url, key: "k" }) : "null"});`);
    mkdirSync(join(dir, "data"));
    writeFileSync(join(dir, "data", "host.json"), JSON.stringify({ url }));
    writeFileSync(join(dir, "data", "host-token"), "tok");
  }

  /** As 自动打包 runs it, with no tests; nothing of this machine's Studio, platform or AMO. */
  async function auto({ studio = true, args = [], root = repo(), cmd = ["auto", "--if-due"] } = {}) {
    const env = { ...process.env, APPDATA: join(dir, "appdata"), AMO_HOME: join(dir, "amo"), AMO_STUDIO_HOME: join(dir, "studio-home"), AMO_STUDIO_DATA_DIR: studio ? join(dir, "data") : join(dir, "none") };
    const child = spawn(process.execPath, [join(root, "studio", "scripts", "release.mjs"), ...cmd, "--skip-tests", ...args], { cwd: root, env, windowsHide: true });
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

  // R4-25: the version's commit is on master, packaging or uploading it failed.
  const again = async (id) => {
    click({ id, on: true, at: now() });
    return auto();
  };
  const head = () => git("rev-parse", "master");
  /** No waiting for quiet. */
  const AT_ONCE = ["--wait", "0", "--retry-quiet", "0"];
  const silent = { code: 0, out: "" };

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

  // R4-33, plans/change-notes.md: a change's note in a file of its own, changes/*.md beside the CHANGELOG.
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
