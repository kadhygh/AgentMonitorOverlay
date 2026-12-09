// What desk-publish.test.mjs and the release-*.test.mjs files share (they are several so that they run side by side): a
// made-up 工作台, team server and repository in a temporary folder, never the real ones. Not a test file itself.
// `dir`, `desk`, `team` are set anew by openDesk() / openRelease() for each case; vitest gives every test file its own
// copy of this module, so the files share nothing.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listenInStudioRange } from "@amo-studio/testkit";

export let dir;
export let desk;
export function openDesk() {
  dir = mkdtempSync(join(tmpdir(), "amo-desk-publish-"));
  desk = join(dir, "desk");
  mkdirSync(join(desk, "AMO维护"), { recursive: true });
}
export const closeDesk = () => rmSync(dir, { recursive: true, force: true, maxRetries: 5 });

export const at = (name) => join(desk, "AMO维护", "发布", name);
export const readStatus = () => JSON.parse(readFileSync(at("状态.json"), "utf8"));
export function click(request) {
  mkdirSync(dirname(at("x")), { recursive: true });
  writeFileSync(at("请求.json"), JSON.stringify(request));
}

const SCRIPTS = resolve(fileURLToPath(import.meta.url), "..");
let server;
/** The team server and the Studio Host in one: the request, the requests made, the status file at each build report. */
export let team;

/** openDesk() and the team server. */
export async function openRelease() {
  openDesk();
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
}

export async function closeRelease() {
  await new Promise((r) => (server.closeAllConnections(), server.close(r)));
  closeDesk();
}

export const repo = () => join(dir, "repo");
/** The commits' time. */
let when;
export const git = (...a) => execFileSync("git", ["-c", "user.name=AMO Test", "-c", "user.email=amo@test.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...a], { cwd: repo(), encoding: "utf8", windowsHide: true, env: { ...process.env, ...(when ? { GIT_COMMITTER_DATE: when } : {}) } }).trim();
export const put = (file, text) => {
  mkdirSync(dirname(join(repo(), file)), { recursive: true });
  writeFileSync(join(repo(), file), text);
};

/** What the made-up packaging and publishing do (fail: "package" or tool ids) and did (out), and the test channel. */
export const shop = () => JSON.parse(readFileSync(join(dir, "shop.json"), "utf8"));
export const setShop = (more) => writeFileSync(join(dir, "shop.json"), JSON.stringify({ ...shop(), ...more }));
const PKG = { studio: "app", notes: "notes", platform: "platform" };
export const changelog = (pkg) => readFileSync(join(repo(), "studio", "packages", pkg, "CHANGELOG.md"), "utf8");
/** An entry written into 「下一版」 and committed with the change. */
export function change(pkg, entry) {
  put(`studio/packages/${pkg}/CHANGELOG.md`, changelog(pkg).replace("## 下一版\n", `## 下一版\n\n- ${entry}`));
  git("commit", "-q", "-am", `fix: ${entry}`);
}
/** A note in the package's changes/, committed (`time`: then). */
export function note(pkg, name, text, time) {
  put(`studio/packages/${pkg}/changes/${name}`, text);
  git("add", "studio/packages");
  when = time;
  git("commit", "-q", "-m", `fix: ${name}`);
  when = undefined;
}
export const noteFiles = (pkg, root = repo()) => {
  const at = join(root, "studio", "packages", pkg, "changes");
  return existsSync(at) ? readdirSync(at) : [];
};

/** A repository with release.mjs, whose builds and publishing are made up; Studio 0.1.0 is out, one change waits. */
export function setup({ signedIn = true, fail = [], hoursAgo = 0 } = {}) {
  when = hoursAgo ? new Date(Date.now() - hoursAgo * 3600_000).toISOString() : undefined;
  const url = `http://127.0.0.1:${server.address().port}`;
  mkdirSync(repo(), { recursive: true });
  git("init", "-q", "-b", "master");
  git("config", "user.name", "AMO Test");
  git("config", "user.email", "amo@test.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  // The e2e lane's, for --lane-dir (R5-16, release-gate.test.mjs).
  for (const f of ["release.mjs", "amo-tools.mjs", "ios-release.mjs", "desk-release.mjs", "desk-publish.mjs", "platform-publish.mjs", "e2e-lane.mjs", "e2e-lock.mjs", "e2e-timings.mjs"]) {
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
export async function auto({ studio = true, args = [], root = repo(), cmd = ["auto", "--if-due"], env: more = {} } = {}) {
  const env = { ...process.env, ...more, APPDATA: join(dir, "appdata"), AMO_HOME: join(dir, "amo"), AMO_STUDIO_HOME: join(dir, "studio-home"), AMO_STUDIO_DATA_DIR: studio ? join(dir, "data") : join(dir, "none") };
  const child = spawn(process.execPath, [join(root, "studio", "scripts", "release.mjs"), ...cmd, "--skip-tests", ...args], { cwd: root, env, windowsHide: true });
  let out = "";
  child.stdout.on("data", (b) => (out += b));
  child.stderr.on("data", (b) => (out += b));
  const code = await new Promise((r) => child.on("close", r));
  return { code, out };
}
export const now = () => new Date().toISOString();

// R4-25: the version's commit is on master, packaging or uploading it failed.
export const again = async (id) => {
  click({ id, on: true, at: now() });
  return auto();
};
export const head = () => git("rev-parse", "master");
/** No waiting for quiet. */
export const AT_ONCE = ["--wait", "0", "--retry-quiet", "0"];
export const silent = { code: 0, out: "" };
