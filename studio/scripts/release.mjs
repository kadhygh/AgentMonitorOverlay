// One way to release (2026-10-31, plans/release.md): the platform's tools and AMO 中转's service, from master only.
//   npm run release -- status                       per tool: version here, last release (tag), what changed since, 「下一版」
//                                                   entries; then both platform channels (relay-mac platform-status)
//   npm run release -- due [--wait <min>] [--max <min>]
//                                                   what is waiting to go out — tools changed since their tag with 「下一版」
//                                                   entries — one line each, nothing when nothing is; --wait: only a tool
//                                                   whose last change is that old (quiet so long), or whose first 「下一版」
//                                                   entry is --max old (120 by default)
//   npm run release -- <tool…> | auto [--minor] [--skip-tests] [--dry-run]
//                                                   checks, typecheck + unit tests, version +1, 「下一版」 → `## <version>（date）`,
//                                                   commit (landed on master), package, publish to the test channel, tag
//                                                   `<tool>-v<version>`; auto = every tool `due` lists; each step is
//                                                   shown on 问题页 (with this machine's platform login), and the issues
//                                                   it fixed become 已发布 there; the 工作台's AMO 维护 items named at
//                                                   the head of its commits get the version (desk-release.mjs; also
//                                                   after relay-service)
//   npm run release -- auto --if-due [--wait <min>] [--max <min>] [--retry-quiet <min>]
//                                                   值守 item 自动打包 (2026-11-01): only the tools due by that rule (30 /
//                                                   120 by default), or every due one when 发布打包 was clicked; silent
//                                                   when there are none; after a failure, not again on the same master
//                                                   until 发布打包 is clicked again, and on a new master only once it has
//                                                   been quiet --retry-quiet minutes (10 by default); master moving
//                                                   during the build is no failure: the next minute looks again; passes on a
//                                                   发布打包 clicked in the 工作台 and writes there how things stand
//                                                   (R4-24, desk-publish.mjs)
//   … --lane-dir <the lane's folder> [--skip-e2e-gate]
//                                                   the full e2e gate (R5-16, plans/done/e2e-flow.md), with auto --if-due or any
//                                                   release of tools: a master is built only once the e2e lane passed it
//                                                   (e2e-lane.mjs laneVerdict: its own run, an earlier one's result when
//                                                   only documents changed since, or --accept). Not run yet or running:
//                                                   --if-due waits, silent (a line when 发布打包 was clicked); failed, or
//                                                   not finished twice: a failed build on 问题页, as any. A manual release
//                                                   stops instead; --skip-e2e-gate builds anyway. Without --lane-dir
//                                                   nothing of this: packaging as before.
//   npm run release -- relay-service [--skip-tests] [--skip-e2e] [--dry-run]
//                                                   AMO 中转's service and client content (relay-release, deploy: the service
//                                                   restarts when it changed), its version in packages/relay. First the e2e
//                                                   that starts a 中转 server (R6-6, relay-e2e.mjs): a failure deploys
//                                                   nothing; --skip-e2e only to look into a problem
//   npm run release -- ios [--minor] [--skip-tests] [--dry-run]
//                                                   the iOS app to TestFlight (2026-11-02, plans/ios.md): like a tool —
//                                                   its version in mobile/iosApp/Version.xcconfig, its CHANGELOG.md beside
//                                                   it, tag ios-v<version>, part of auto — but tested by the shared Kotlin
//                                                   tests and the Android build, and built and uploaded on the build Mac
//                                                   (ios-release.mjs); no test or stable channel of ours: TestFlight is it
//   npm run release -- promote <tool> <version>     the stable channel (relay-mac promote)
//   npm run release -- sync                         值守 directory: to master's tip, dependencies when the lock changed
//   npm run release -- land                         值守 directory: its commits onto master (a fast-forward of the main
//                                                   checkout); master moved meanwhile: rebase, verify again, land again
// Where: in the main checkout on master with nothing uncommitted under studio/packages and studio/scripts, or in the 值守
// directory (a worktree detached at master; plans/release.md): there it first moves to master's tip and installs the
// dependencies when package-lock.json changed, and the release commit is landed on master by a fast-forward of the main
// checkout. The package is always a commit of master, never what is on the disk of a checkout someone works in.
// Runs below normal priority (its builds and tests inherit it). A run that published some tools and then failed is
// picked up by the next one: a version committed but not tagged is published without another bump — by auto too
// (R4-25), when the team server says it has neither that version nor a later one. New 「下一版」 entries by then: the next
// version takes them and the unsent one's, whose section goes into its own.
// 「下一版」 above is what waits for the next version: the .md files in changes/ beside the tool's CHANGELOG.md, one per
// change (R4-33, plans/done/change-notes.md; README.md is none), and what is written under the CHANGELOG's 「## 下一版」, the old
// way. The release commit puts the files' lines into the version's section, in the order they came, and deletes them.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { constants, setPriority, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { TOOLS, studio } from "./amo-tools.mjs";
import { marketingVersion, releaseIos, withMarketingVersion } from "./ios-release.mjs";
import { building, openPublish, publishReporter, syncPublish } from "./desk-publish.mjs";
import { noteDesk } from "./desk-release.mjs";
import { compareVersions } from "./platform-publish.mjs";

const repo = resolve(studio, "..");
const args = process.argv.slice(2);
const [cmd = "status", ...rest] = args;
const has = (f) => rest.includes(f);
const flag = (f) => (rest.includes(f) ? rest[rest.indexOf(f) + 1] : undefined);
const positional = rest.filter((a, i) => !a.startsWith("--") && !["--wait", "--max", "--retry-quiet", "--lane-dir"].includes(rest[i - 1]));
try {
  setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  // Not allowed here: run as it is.
}

// ---- what can be released

/**
 * Every target: the platform's tools (scripts/amo-tools.mjs) and 中转's service. pkg: where its version and CHANGELOG.md
 * are; paths: what counts as a change of it.
 */
const TARGETS = {
  ...Object.fromEntries(Object.entries(TOOLS).filter(([, t]) => t.platform).map(([id, t]) => [id, { id, label: t.description, pkg: t.pkg, paths: t.packages.map((p) => `studio/packages/${p}`) }])),
  // locate, account and base.css (2026-11-04): the one-file service bundles @amo-studio/locate/download (mirror.ts) and
  // @amo-studio/account (client.ts reads the platform account for the MCP), and relay-ui's
  // build takes Studio's base.css; a change only there went unnoticed before.
  "relay-service": { id: "relay-service", label: "中转服务", pkg: "relay", paths: ["studio/packages/relay", "studio/packages/relay-ui", "studio/packages/locate", "studio/packages/account", "studio/packages/ui/src/styles/base.css"], service: true },
  // Not a platform tool: TestFlight installs it (plans/ios.md). Its paths: what goes into the iOS app.
  ios: { id: "ios", label: "iOS 版", ios: true, versionFile: join(studio, "mobile", "iosApp", "Version.xcconfig"), changelog: join(studio, "mobile", "iosApp", "CHANGELOG.md"), paths: ["studio/mobile/shared", "studio/mobile/iosApp", "studio/mobile/build.gradle.kts", "studio/mobile/settings.gradle.kts", "studio/mobile/gradle.properties", "studio/mobile/gradle"] },
};
const NEXT = "## 下一版";

const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
const gitOk = (...a) => spawnSync("git", a, { cwd: repo, encoding: "utf8" }).status === 0;
function run(command, argv, opts = {}) {
  console.log(`\n> ${command} ${argv.join(" ")}`);
  const res = spawnSync(command, argv, { cwd: studio, stdio: "inherit", shell: process.platform === "win32", ...opts });
  if (res.status !== 0) throw new Error(`${command} ${argv.join(" ")}: exit ${res.status}`);
}
/** run, for a build's long steps: this process goes on meanwhile (the 工作台's file is kept fresh, desk-publish.mjs). */
async function runLong(command, argv, opts = {}) {
  console.log(`\n> ${command} ${argv.join(" ")}`);
  const code = await new Promise((done, fail) => spawn(command, argv, { cwd: studio, stdio: "inherit", shell: process.platform === "win32", ...opts }).on("error", fail).on("close", done));
  if (code !== 0) throw new Error(`${command} ${argv.join(" ")}: exit ${code}`);
}

// The service's version lives in RELAY_VERSION, not in packages/relay/package.json: the workspace's packages depend on
// each other at "0.0.0", and a different version there sends npm ci to the registry (404).
const PROTOCOL = join(studio, "packages", "relay", "src", "protocol.ts");
const VERSION_RE = /export const RELAY_VERSION = "([^"]+)";/;
const pkgFile = (t) => t.versionFile ?? (t.service ? PROTOCOL : join(studio, "packages", t.pkg, "package.json"));
const changelogFile = (t) => t.changelog ?? join(studio, "packages", t.pkg, "CHANGELOG.md");
/** What waits for the next version, a file per change (R4-33, plans/done/change-notes.md): changes/ beside the CHANGELOG. */
const notesDir = (t) => join(dirname(changelogFile(t)), "changes");
const versionOf = (t, text = readFileSync(pkgFile(t), "utf8")) => (t.ios ? marketingVersion(text) : t.service ? VERSION_RE.exec(text)[1] : JSON.parse(text).version);
const tagOf = (t, v) => `${t.id}-v${v}`;
const lastTag = (t) => git("tag", "--list", `${t.id}-v*`, "--sort=-v:refname").split("\n").filter(Boolean)[0] ?? null;
/** At a ref (master) when given, else as on disk. */
const show = (ref, file) => (ref ? execFileSync("git", ["show", `${ref}:${file}`], { cwd: repo, encoding: "utf8" }) : readFileSync(join(repo, file), "utf8"));
const rel = (file) => file.slice(repo.length + 1).split("\\").join("/");

/** The 「下一版」 section's entries (lines starting with "- "). */
function nextEntries(text) {
  const at = text.indexOf(`\n${NEXT}`);
  if (at < 0) return [];
  const body = text.slice(at + NEXT.length + 1);
  const end = body.search(/\n## /);
  return (end < 0 ? body : body.slice(0, end)).split("\n").filter((l) => l.startsWith("- "));
}

/**
 * The change notes in the target's changes/ (every .md but README.md), by name: [{ file (from the repository's top),
 * text }], text with "\n" and nothing after its last line. -z: git writes a Chinese name as escapes without it.
 */
function notes(t, ref) {
  const dir = notesDir(t);
  const names = ref ? git("ls-tree", "-z", "--name-only", ref, `${rel(dir)}/`).split("\0").map((f) => basename(f)) : existsSync(dir) ? readdirSync(dir) : [];
  return names
    .filter((n) => /\.md$/i.test(n) && n.toLowerCase() !== "readme.md")
    .sort()
    .map((n) => `${rel(dir)}/${n}`)
    .map((file) => ({ file, text: show(ref, file).replace(/^\uFEFF/, "").replaceAll("\r\n", "\n").trimEnd() }));
}

/** What is wrong with a note, or null. A heading in it would end the version's section: what comes after it is lost. */
function noteProblem(text) {
  if (!text) return "是空的";
  if (!text.startsWith("- ")) return "第一行要以「- 」开头";
  return /^##\s/m.test(text) ? "不能有「## 」开头的标题行" : null;
}

/**
 * What waits for the next version: 「下一版」's entries (the old way, still good), then the notes'. A note without an
 * entry counts as one: with none its tool would not be due, and preflight, which says what is wrong with it, never run.
 */
function pending(t, ref) {
  const own = notes(t, ref).flatMap(({ file, text }) => {
    const entries = text.split("\n").filter((l) => l.startsWith("- "));
    return entries.length ? entries : [`（${basename(file)} 格式不对）`];
  });
  return [...nextEntries(show(ref, rel(changelogFile(t)))), ...own];
}

/** Commits on `ref` since the target's last tag that touch its paths: [{ sha, at (ms), subject }]; null when it has no tag yet. */
function changes(t, ref = "master") {
  const tag = lastTag(t);
  if (!tag) return null;
  const out = git("log", "--format=%H%x09%ct%x09%s", `${tag}..${ref}`, "--", ...t.paths);
  return out ? out.split("\n").map((l) => l.split("\t")).map(([sha, ct, subject]) => ({ sha, at: Number(ct) * 1000, subject })) : [];
}

const ago = (ms) => {
  const min = Math.round((Date.now() - ms) / 60_000);
  return min < 60 ? `${min} 分钟前` : min < 48 * 60 ? `${Math.round(min / 60)} 小时前` : `${Math.round(min / 1440)} 天前`;
};

/**
 * The tool's version on master when it has no tag: { version, sha (the release commit) }, else null. Being built right
 * now, published without its tag, or not published at all.
 */
function untagged(t) {
  const last = lastTag(t);
  if (t.service || t.ios || !last) return null;
  const version = versionOf(t, show("master", rel(pkgFile(t))));
  if (compareVersions(version, last.slice(t.id.length + 2)) <= 0) return null;
  const file = rel(changelogFile(t));
  const sha = git("log", "--reverse", "--format=%H", `${last}..master`, "--", file).split("\n").find((c) => c && show(c, file).includes(`\n## ${version}（`));
  return sha ? { version, sha } : null;
}

/**
 * Its version was committed, but packaging or uploading it failed (R4-25, 2026-12-08: it never went out then; its
 * 「下一版」 is empty, so nothing was due, and a click on 发布打包 did nothing). Only when the team server says so: both
 * channels are at earlier versions and it has no manifest of this one. No login, no answer, a build going on, anything
 * else: null, as nothing may go out twice.
 */
async function unsent(t, v = untagged(t)) {
  if (!v || buildGoing()) return null;
  try {
    const a = await account();
    if (!a) return null;
    const get = (path) => fetch(`${a.server}${path}`, { headers: { authorization: `Bearer ${a.key}` }, signal: AbortSignal.timeout(10_000) });
    const res = await get("/api/platform/channels");
    if (!res.ok) return null;
    const { test, stable } = await res.json();
    if (!test?.[t.id] || [test[t.id], stable?.[t.id]].some((x) => x && compareVersions(x, v.version) >= 0)) return null;
    return (await get(`/api/platform/tools/${t.id}/${v.version}/summary`)).status === 404 ? v : null;
  } catch {
    return null;
  }
}

/**
 * The build going on on this computer, in whichever checkout: between its version's commit and its tag that version looks
 * unsent. In the git folder the checkouts share.
 */
const goingFile = () => join(resolve(repo, git("rev-parse", "--git-common-dir")), "amo-release-going.json");
function buildGoing() {
  try {
    const b = JSON.parse(readFileSync(goingFile(), "utf8"));
    return b.pid !== process.pid && building(b);
  } catch {
    return false;
  }
}

/**
 * What is waiting to go out on master: tools (not the service: deploying it restarts 中转) changed since their tag with
 * entries, and those whose last version did not go out (`unsent`).
 */
async function due() {
  const out = [];
  for (const t of Object.values(TARGETS)) {
    if (t.service) continue;
    const ch = changes(t);
    // Not released yet (no tag: iOS until its first release by hand) or unchanged: its CHANGELOG need not exist.
    if (!ch?.length) continue;
    const entries = pending(t, "master");
    const v = untagged(t);
    const left = await unsent(t, v);
    if (!entries.length && !left) continue;
    // The release commit is not a change; the entries waiting now came after it.
    out.push({ t, changes: ch.filter((c) => c.sha !== v?.sha), entries, unsent: left, latest: Math.max(...ch.map((c) => c.at)), firstEntry: entries.length ? firstEntryAt(t, v?.sha ?? lastTag(t)) : Infinity });
  }
  return out;
}

/**
 * When the first entry waiting now came since `from`, the target's last release (ms): the oldest commit after which
 * 「下一版」 has one, or the one that added the oldest of the notes there now, whichever was first.
 */
function firstEntryAt(t, from) {
  const file = rel(changelogFile(t));
  const files = notes(t, "master").map((n) => n.file);
  const added = files.length ? git("log", "--diff-filter=A", "--format=%ct", `${from}..master`, "--", ...files) : "";
  let first = Math.min(Date.now(), ...added.split("\n").filter(Boolean).map((ct) => Number(ct) * 1000));
  const out = git("log", "--reverse", "--format=%H%x09%ct", `${from}..master`, "--", file);
  for (const [sha, ct] of out ? out.split("\n").map((l) => l.split("\t")) : []) {
    if (!nextEntries(show(sha, file)).length) continue;
    first = Math.min(first, Number(ct) * 1000);
    break;
  }
  return first;
}

/**
 * Due by the clock (2026-11-01, the user: 0.9.24 went out 5 minutes after #5's fix, #6's a few minutes later missed
 * it): a tool whose last change is `wait` old — master quiet for it so long — or whose first 「下一版」 entry is `max`
 * old, so a busy day still ships. Before: the first change `wait` old, which an old change without an entry made true at
 * once. The `max` rule had the same hole until 2026-11-03: it counted from the first change, and 12:45's platform commit
 * touching packages/relay (one of Studio's packages, no Studio entry) made it true at 20:04, 52 s after #14's fix put
 * the first entry in — the build raced the sessions still testing on this machine and its unit tests failed.
 */
function ready(list, wait, max) {
  const now = Date.now();
  return list.filter((d) => now - d.latest >= wait || now - d.firstEntry >= max);
}

/** Master's last commit (ms). */
const masterAt = () => Number(git("log", "-1", "--format=%ct", "master")) * 1000;
const minutes = (f, fallback) => Number(flag(f) ?? fallback) * 60_000;

// ---- where this runs

/** The main checkout (master checked out) and this checkout's state. */
function where() {
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  const list = git("worktree", "list", "--porcelain").split("\n\n");
  const main = list.map((b) => ({ path: /^worktree (.+)$/m.exec(b)?.[1], branch: /^branch (.+)$/m.exec(b)?.[1] })).find((w) => w.branch === "refs/heads/master")?.path ?? null;
  return { branch, detached: branch === "HEAD", main };
}

/** `more`: other paths that must be committed (the iOS app's when it goes out). */
function dirty(more = []) {
  return git("status", "--porcelain", "--", "studio/packages", "studio/scripts", "studio/package.json", "studio/package-lock.json", ...more).split("\n").filter(Boolean);
}

/** The dependencies match package-lock.json (installed once in the 值守 directory, again only when the lock changed). */
function ensureDeps() {
  const lock = join(studio, "package-lock.json");
  const stamp = join(studio, "node_modules", ".amo-lock-sha");
  const sha = createHash("sha256").update(readFileSync(lock)).digest("hex");
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === sha) return;
  run("npm", ["ci"]);
  writeFileSync(stamp, sha);
}

/** Checks before anything changes: a commit of master, clean, entries written. Moves the 值守 directory to master's tip. */
async function preflight(targets) {
  const w = where();
  if (!w.detached && w.branch !== "master") throw new Error(`在分支 ${w.branch} 上：只从 master 发布（主工作区的 master，或值守目录）`);
  const d = dirty(targets.some((t) => t.ios) ? ["studio/mobile"] : []);
  if (d.length) throw new Error(`有没提交的改动，不打包（包只从提交过的 master 打）：\n  ${d.join("\n  ")}\n主工作区有人在改时，到值守目录 ${join(repo + "-duty")} 里发布。`);
  if (w.detached) {
    git("checkout", "--detach", "master");
    console.log(`值守目录已到 master ${git("rev-parse", "--short", "HEAD")}`);
  }
  ensureDeps();
  const plan = [];
  for (const t of targets) {
    const version = versionOf(t);
    const text = readFileSync(changelogFile(t), "utf8");
    for (const n of notes(t)) {
      const wrong = noteProblem(n.text);
      if (wrong) throw new Error(`${t.label}：改动说明 ${n.file.replace(/^studio\//, "")} 格式不对：${wrong}`);
    }
    const entries = pending(t);
    // A run that committed this version and failed before publishing it: publish it now, no new version.
    const resume = !gitOk("rev-parse", "-q", "--verify", `refs/tags/${tagOf(t, version)}`) && text.includes(`\n## ${version}（`) && !entries.length;
    if (!resume && !entries.length) throw new Error(`${t.label}：还没写改动说明：在 ${rel(notesDir(t)).replace(/^studio\//, "")}/ 里加一个 .md（第一行以「- 」开头），或写进它旁边 CHANGELOG.md 的「${NEXT.slice(3)}」`);
    plan.push({ t, from: version, resume, entries, fold: resume || !entries.length ? null : ((await unsent(t))?.version ?? null) });
  }
  return { w, plan };
}

function bump(v, minor) {
  const [a, b, c] = v.split(".").map(Number);
  return minor ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The notes in the order they came onto master; the same second: by name. A name used before: its last coming. */
function inOrder(list) {
  const at = new Map(list.map((n) => [n, Number(git("log", "-1", "--diff-filter=A", "--format=%ct", "HEAD", "--", n.file)) || Infinity]));
  return [...list].sort((a, b) => (at.get(a) === at.get(b) ? 0 : at.get(a) - at.get(b)));
}

/** The CHANGELOG with the notes' lines after the entries 「下一版」 has (`next`: its heading). */
function withNotes(log, list, next, eol) {
  if (!list.length) return log;
  const { index, 0: heading } = next.exec(log);
  const start = index + heading.length;
  const tail = log.slice(start);
  const end = tail.search(/^## /m);
  const own = (end < 0 ? tail : tail.slice(0, end)).trim();
  const body = [own, ...list.map((n) => n.text.replaceAll("\n", eol))].filter(Boolean).join(eol);
  return `${log.slice(0, start)}${eol}${body}${eol}${end < 0 ? "" : `${eol}${tail.slice(end)}`}`;
}

/**
 * Writes the new version: package.json (the service: RELAY_VERSION) and the CHANGELOG heading, with the notes of changes/
 * in its section and their files gone. `fold`: the version before it that never went out — its heading goes, so its
 * entries are this version's, which is the first to have them.
 */
function writeVersion(t, version, fold = null) {
  const cl = changelogFile(t);
  const before = readFileSync(cl, "utf8");
  // CRLF in a checkout with core.autocrlf (the 值守 directory): 0.7.1 went out with its entries still under 「下一版」.
  const eol = before.includes("\r\n") ? "\r\n" : "\n";
  const next = new RegExp(`\\r?\\n${NEXT}\\r?\\n`);
  if (!next.test(before)) throw new Error(`${t.label}：CHANGELOG.md 里找不到「${NEXT.slice(3)}」这一节`);
  // As committed, not as on disk: in the main checkout someone may have written one since preflight. git rm stages them
  // for the release commit, and refuses one with a change not committed yet rather than losing it.
  const list = inOrder(notes(t, "HEAD"));
  if (list.length) git("rm", "-q", "--", ...list.map((n) => n.file));
  const log = withNotes(before, list, next, eol);
  const pj = pkgFile(t);
  const text = readFileSync(pj, "utf8");
  writeFileSync(pj, t.ios ? withMarketingVersion(text, version) : t.service ? text.replace(VERSION_RE, `export const RELAY_VERSION = "${version}";`) : text.replace(/"version": "[^"]+"/, `"version": "${version}"`));
  // An empty 「下一版」 stays on top for the next change.
  const named = log.replace(next, `${eol}${NEXT}${eol}${eol}## ${version}（${today()}）${eol}`);
  writeFileSync(cl, fold ? named.replace(new RegExp(`(?:\\r?\\n)+## ${fold.replaceAll(".", "\\.")}（[^\\r\\n]*(?:\\r?\\n)+`), eol) : named);
  return [pj, cl, ...writeLockVersion(t, version)];
}

/** The tool's entry in package-lock.json follows its package.json (2026-11-04: five of them had fallen behind); [] when it has none. */
function writeLockVersion(t, version) {
  if (t.ios || t.service) return [];
  const lock = join(studio, "package-lock.json");
  const text = readFileSync(lock, "utf8");
  const entry = new RegExp(`("packages/${t.pkg}": \\{\\r?\\n\\s*"name": "[^"]+",\\r?\\n\\s*"version": ")[^"]+(")`);
  if (!entry.test(text)) return [];
  writeFileSync(lock, text.replace(entry, `$1${version}$2`));
  return [lock];
}

/**
 * Others' commits came onto master while this build was being tested (R4-33, 2026-12-08, the user agreed; 11-27, 12-04 and
 * 12-08 each counted as a failure, called 值守 in and then waited for 10 quiet minutes): nothing went out, and nothing is wrong.
 */
class MasterMoved extends Error {}

/** Throws MasterMoved when master is no longer `base`, the commit this build is made from. */
function sameMaster(base) {
  const now = git("rev-parse", "master");
  if (now !== base) throw new MasterMoved(`master 在打包途中往前走了（${base.slice(0, 7)} → ${now.slice(0, 7)}），这次不发，下一次重来`);
}

/** Commits the release and lands it on master (`base` until now): directly in the main checkout, by a fast-forward from the 值守 directory. */
function commit(w, base, files, message) {
  git("add", ...files);
  git("commit", "-q", "-m", message);
  const sha = git("rev-parse", "HEAD");
  if (w.detached) {
    if (!w.main) throw new Error("找不到检出 master 的主工作区");
    const ff = spawnSync("git", ["merge", "--ff-only", "-q", sha], { cwd: w.main, encoding: "utf8" });
    if (ff.status !== 0) {
      git("checkout", "-q", "--detach", "master");
      sameMaster(base);
      throw new Error(`发布提交合不进 master（主工作区没提交的改动和它冲突），这次没发：\n${ff.stderr.trim()}`);
    }
  }
  return sha;
}

/** The steps tests() goes through for these targets. */
const testSteps = (targets) => (has("--skip-tests") ? [] : [...(targets.some((t) => !t.ios) ? ["类型检查", "单测"] : []), ...(targets.some((t) => t.ios) ? ["移动端测试"] : [])]);

/** `at`: says which step begins (类型检查, 单测, 移动端测试) to 问题页. */
async function tests(at = async () => undefined, targets = []) {
  if (has("--skip-tests")) return console.log("跳过了测试（--skip-tests）");
  if (targets.some((t) => t.ios)) {
    await at("移动端测试");
    // The iOS app's code is the shared Kotlin: its tests and the Android build here; the iOS build itself is checked
    // on the build Mac, where it is made.
    await runLong("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `& '${join(studio, "mobile", "build.ps1")}' -Tasks ':shared:testAndroidHostTest',':app:assembleDebug'; exit $LASTEXITCODE`], { shell: false });
    if (targets.every((t) => t.ios)) return;
  }
  await at("类型检查");
  await runLong("npm", ["run", "typecheck"]);
  await at("单测");
  // One retry: a few tests are slow under below-normal priority with the desktop busy. Left out, by name: tests that
  // fail on the development machine for reasons of the machine, not of the change (run them on their own when touching
  // what they test).
  console.log(`不跑：${KNOWN_FLAKY.map((k) => `${k.file}（${k.why}）`).join("；")}`);
  // 2026-11-03: the third failure that passed on its own afterwards (11-01, 11-02, 11-03), and which test it was could
  // not be told: 自动打包's output is not kept. A JSON report beside the usual one; a failure names its tests, so
  // 问题页's bar says which.
  const json = join(tmpdir(), `amo-release-vitest-${process.pid}.json`);
  try {
    await runLong("npx", ["vitest", "run", "--maxWorkers=6", "--retry=1", "--reporter=default", "--reporter=json", `--outputFile.json=${json}`, ...KNOWN_FLAKY.flatMap((k) => ["--exclude", k.file])]);
  } catch (err) {
    const failed = failedTests(json);
    if (failed.length) err.message += `\n失败的用例（${failed.length}）：\n${failed.slice(0, 8).join("\n")}${failed.length > 8 ? "\n……" : ""}`;
    throw err;
  } finally {
    rmSync(json, { force: true });
  }
}

/** The failed tests in vitest's JSON report: `file › test — first line of the error`; a file that did not load, its message. */
function failedTests(file) {
  let report;
  try {
    report = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  const firstLine = (s) => String(s ?? "").split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 160) ?? "";
  const out = [];
  for (const f of report.testResults ?? []) {
    const name = relative(studio, f.name ?? "").replaceAll("\\", "/");
    const bad = (f.assertionResults ?? []).filter((a) => a.status === "failed");
    for (const a of bad) out.push(`${name} › ${a.fullName ?? a.title} — ${firstLine(a.failureMessages?.[0])}`);
    if (!bad.length && f.status === "failed") out.push(`${name} — ${firstLine(f.message)}`);
  }
  return out;
}

const KNOWN_FLAKY = [
  // Since 2026-10: the killed app-server's port stayed taken, so the server came back on another port and the file's
  // later tests (sharing that server) failed with it. The cause found 2026-11-03 (d392fe31) was not a slow release: the
  // app-server's background `git fetch` of OpenAI's plugin marketplace inherits the listening socket and can escape
  // `taskkill /T`; the test now starts its servers with `-c features.plugins=false`.
  // TODO(2026-11-03, the user): kept out for a few days to watch it; once the full suite has stayed green with it (say
  // by 2026-11-10), take this entry out so 自动打包 runs it again.
  { file: "packages/host/src/runtime/codex/server-manager.test.ts", why: "观察中：11-03 已修（插件同步的 git 占着端口），稳定几天后放回自动打包" },
];

/**
 * 问题页 shows the test build going on (2026-10-31, the user: 能够查看当前是否在打包，以及打包的进度): each step is
 * reported to the team server with this machine's platform login. Best effort: no login, or the server out of reach,
 * and the build goes on without it.
 */
let signedIn;
/** This machine's platform login (null without one): 问题页's build bar, 发布打包, the issues a build fixed. */
async function account() {
  if (signedIn === undefined) {
    try {
      const { readAccount } = await import("@amo-studio/account");
      signedIn = (await readAccount()) ?? null;
    } catch {
      signedIn = null;
    }
  }
  return signedIn;
}

/** 问题页's API with the login; throws when it fails. */
async function issuesApi(path, body) {
  const a = await account();
  if (!a) throw new Error("没登录 AMO 平台");
  const res = await fetch(`${a.server}${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${a.key}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${path}：${res.status}`);
  return res.json();
}

/**
 * The issues this build fixed become 已发布 with its versions (2026-11-01: was the 值守 agent's issue_released): each
 * 已修好 issue whose AI entries name a commit that is in this build and touches a tool that went out; one naming no
 * commit Git knows goes too (it was fixed before the build began). Clears 发布打包. Best effort, like the build bar.
 */
async function markReleased(done, sha) {
  if (!done.length || !(await account())) return;
  try {
    const { issues, release } = await issuesApi("/api/issues");
    const paths = done.flatMap((p) => p.t.paths);
    const numbers = [];
    for (const i of issues.filter((x) => x.status === "fixed")) {
      const { issue } = await issuesApi(`/api/issues/${i.number}`);
      const named = [...new Set((issue.entries ?? []).filter((e) => e.ai).flatMap((e) => e.body.match(/\b[0-9a-f]{7,40}\b/g) ?? []))].filter((c) => gitOk("rev-parse", "-q", "--verify", `${c}^{commit}`));
      const inBuild = named.filter((c) => gitOk("merge-base", "--is-ancestor", c, sha) && git("diff-tree", "--no-commit-id", "--name-only", "-r", c, "--", ...paths) !== "");
      if (!named.length || inBuild.length) numbers.push(i.number);
    }
    if (!numbers.length && !release.requestedAt) return;
    const version = done.map((p) => `${p.t.label} ${p.to}`).join("、");
    await issuesApi("/api/issues/release/done", { version, numbers });
    if (numbers.length) console.log(`问题页：${numbers.map((n) => `#${n}`).join(" ")} 标成已发布（${version}）`);
  } catch (err) {
    console.log(`（问题页没标上已发布：${err.message}）`);
  }
}

/**
 * What a release took out, for the 工作台's AMO 维护 items (R3-2, scripts/desk-release.mjs): the commits new in this
 * tool's package — from its tag before this one to the release commit, those touching its paths (as `due` counts them).
 * `prev`: that tag, taken before this release's is made; none (its first release): none.
 */
function wentOut(p, prev, sha) {
  const out = prev ? git("log", "--format=%H%x09%s", `${prev}..${sha}`, "--", ...p.t.paths) : "";
  return { tool: p.t.id, version: p.to, commits: out ? out.split("\n").map((l) => l.split("\t")).map(([c, subject]) => ({ sha: c, subject })) : [] };
}

/** auto --if-due: the master a build failed on (kept in this checkout's git folder), not tried again by itself. */
const failedFile = () => join(git("rev-parse", "--absolute-git-dir"), "amo-release-failed.json");
function lastFailed() {
  try {
    return JSON.parse(readFileSync(failedFile(), "utf8"));
  } catch {
    return null;
  }
}

/**
 * The full e2e gate (R5-16, plans/done/e2e-flow.md) for master at `sha`: null when there is none (no --lane-dir, or
 * --skip-e2e-gate), else { pass, fail, text }: pass: build; fail: the lane failed it (failed, or not finished twice), a
 * failed build; neither: wait for the lane. The lane's code is loaded only with --lane-dir: without it nothing changes.
 */
async function laneGate(sha) {
  const dir = flag("--lane-dir");
  if (!dir || has("--skip-e2e-gate")) return null;
  const lane = await import("./e2e-lane.mjs");
  let v;
  try {
    v = lane.laneVerdict(sha, { laneDir: resolve(dir) });
  } catch {
    // Another computer, or the folder gone: packaging goes on as without the gate.
    return { pass: true, text: `没有车道（${dir} 不是 git 目录），不看全量 e2e` };
  }
  const short = sha.slice(0, 8);
  if (v.state === "accepted") return { pass: true, text: `全量 e2e：${short} 放行了（${v.line.accepted}）` };
  if (v.state === "passed") return { pass: true, text: `全量 e2e：车道在 ${short} 上过了${v.line.inherited ? `（之后只改了文档或是发布提交，照 ${v.line.inherited.slice(0, 8)} 的结果）` : ""}` };
  return { pass: false, fail: ["failed", "broken"].includes(v.state), text: lane.verdictText(v, sha) };
}

/** The master auto --if-due's gate passed: what it builds must be that one. */
let gated = null;

/** The release commit this run put on master, if it got that far. */
let landed = null;

/** This run's build is on 问题页 (its start reported): a failure before that is reported by auto --if-due itself. */
let buildShown = false;

/** Says where the build is: on 问题页, and in the 工作台 (R4-24). */
async function buildReporter() {
  const toPage = await pageReporter();
  const toDesk = publishReporter(await openPublish());
  return async (report) => {
    await toPage(report);
    await toDesk(report);
  };
}

async function pageReporter() {
  const a = await account();
  if (!a) {
    console.log("（没登录 AMO 平台：问题页上看不到这次打包的进度）");
    return async () => undefined;
  }
  // One more try when it did not reach the server (2026-11-03): the bar stayed at 类型检查 on 11-02's and 11-03's failed
  // builds although the unit tests had run. Likely the kept-alive connection: the typecheck runs synchronously, the
  // server closes the idle socket meanwhile, and the next report goes out on it. A second try opens a new one.
  return async (report) => {
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(`${a.server}/api/issues/release/build`, { method: "POST", headers: { authorization: `Bearer ${a.key}`, "content-type": "application/json" }, body: JSON.stringify(report), signal: AbortSignal.timeout(5000) });
        if (!res.ok) console.log(`（问题页没收到打包进度：${res.status}）`);
        return;
      } catch (err) {
        if (attempt < 2) continue;
        console.log(`（问题页没收到打包进度：${err.message}）`);
        return;
      }
    }
  };
}

/** What the 工作台 shows as waiting, and when each goes out by itself at the earliest (`ready` and the rules after a failure). */
function waitingList(all) {
  const failed = lastFailed();
  // Failed on this master: not by itself at all until it moves.
  const stuck = !!failed && failed.sha === git("rev-parse", "master");
  const quiet = failed ? masterAt() + minutes("--retry-quiet", 10) : 0;
  const readyAt = (d) => Math.max(quiet, Math.min(d.latest + minutes("--wait", 30), d.firstEntry + minutes("--max", 120)));
  return all.map((d) => ({ id: d.t.id, name: d.t.label, changes: d.changes.length, readyAt: stuck ? null : new Date(readyAt(d)).toISOString() }));
}

/**
 * 已请求发布 on the team server (ms, null without one), after the 工作台's click is passed on and its file brought up to
 * date (R4-24). Without a 工作台, the server is asked only when something waits to go out, as before.
 */
async function requestedRelease(all) {
  const desk = await openPublish();
  if (!all.length && !desk) return null;
  const signedIn = !!(await account());
  // after: no issues, only how the release stands.
  const server = signedIn ? await issuesApi("/api/issues?after=1000000000000").then((l) => ({ signedIn, requestedAt: l.release.requestedAt })).catch((err) => ({ signedIn, why: err.message })) : { signedIn };
  if (!desk) return server.requestedAt ?? null;
  let waiting;
  try {
    waiting = waitingList(all);
  } catch {
    return server.requestedAt ?? null;
  }
  return syncPublish(desk, { waiting, server, ask: (on) => issuesApi("/api/issues/release", { on }).then((r) => r.release.requestedAt) });
}

// ---- commands

function status() {
  for (const t of Object.values(TARGETS)) {
    const tag = lastTag(t);
    const ch = changes(t);
    const entries = pending(t);
    const since = ch === null ? "还没有发布 tag" : ch.length ? `之后 ${ch.length} 个提交（最早 ${ago(Math.min(...ch.map((c) => c.at)))}）` : "之后没有改动";
    console.log(`${t.label.padEnd(10)} ${versionOf(t).padEnd(8)} 上次 ${tag ?? "—"}，${since}；「下一版」${entries.length} 条`);
  }
  console.log("");
  run(process.execPath, [join(studio, "scripts", "relay-mac.mjs"), "platform-status"], { shell: false });
}

/** Whether all of it went out (a tool that could not be published does not stop the others); throws MasterMoved when master did. */
async function release(ids) {
  const targets = ids.map((id) => TARGETS[id] ?? (() => { throw new Error(`没有这个工具：${id}（${Object.keys(TARGETS).join("、")}）`); })());
  if (!targets.length) {
    console.log("没有要发布的。");
    return true;
  }
  const service = targets.filter((t) => t.service);
  if (service.length && targets.length > 1) throw new Error("中转服务单独发：npm run release -- relay-service");
  const { w, plan } = await preflight(targets);
  // HEAD, not master: preflight put it on master's tip, and master may have moved since (it can run npm ci).
  const base = git("rev-parse", "HEAD");
  // The full e2e gate (R5-16): auto --if-due checked master before; it must not have moved since. A manual release
  // checks here and stops.
  if (gated && base !== gated) throw new MasterMoved(`master 在看过全量 e2e 之后往前走了（${gated.slice(0, 7)} → ${base.slice(0, 7)}），这次不发，下一次重来`);
  if (!has("--if-due")) {
    const gate = await laneGate(base);
    if (gate && !gate.pass) throw new Error(`${gate.text}。确认要发，加 --skip-e2e-gate`);
    if (gate) console.log(gate.text);
    else if (has("--skip-e2e-gate")) console.log("跳过了全量 e2e 的关卡（--skip-e2e-gate）");
  }
  // 2026-10-31: 0.7.1, deployed from the 值守 directory, dropped a feature another session had deployed straight from
  // the main checkout without committing. The server holds one build: relay changes left uncommitted there would go.
  if (service.length && w.main && !has("--main-dirty-ok")) {
    const left = spawnSync("git", ["status", "--porcelain", "--", ...service[0].paths.map((p) => p.replace(/^studio\//, ""))], { cwd: join(w.main, "studio"), encoding: "utf8" }).stdout.split("\n").filter(Boolean);
    if (left.length) throw new Error(`主工作区有没提交的中转改动，部署会把服务器上它们的效果冲掉（如果已经直接部署过）：\n  ${left.join("\n  ")}\n先提交进 master（或确认没部署过），再发；确定不要它们时加 --main-dirty-ok。`);
  }
  for (const p of plan) p.to = p.resume ? p.from : bump(p.from, has("--minor"));
  console.log(`\n要发布：${plan.map((p) => `${p.t.label} ${p.to}${p.resume ? "（上次提交了没发出去，这次补发）" : ""}`).join("、")}`);
  for (const p of plan) for (const e of p.entries) console.log(`  ${p.t.label} ${e}`);
  for (const p of plan.filter((x) => x.fold)) console.log(`  ${p.t.label} ${p.fold} 提交了没发出去：它的改动说明并进 ${p.to}`);
  if (has("--dry-run")) {
    console.log("\n--dry-run：到这里为止，什么都没改。");
    return true;
  }
  // The service restarts 中转 while it deploys: its builds are not shown on 问题页.
  if (service.length) {
    await publishService(w, base, plan, service[0]);
    return true;
  }

  const fresh = plan.filter((p) => !p.resume);
  // Each its own bar on 问题页, timed against the same step of the last builds (2026-10-31 晚).
  const tools = plan.filter((p) => !p.t.ios);
  const steps = [...testSteps(plan.map((p) => p.t)), ...(fresh.length ? ["提交版本"] : []), ...(tools.length ? ["打包"] : []), "发布"];
  const report = await buildReporter();
  const at = (name) => (steps.indexOf(name) > 0 ? report({ step: steps.indexOf(name) }) : Promise.resolve());
  await report({ start: { label: plan.map((p) => `${p.t.label} ${p.to}`).join("、"), steps } });
  buildShown = true;
  try {
    writeFileSync(goingFile(), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    await tests(at, plan.map((p) => p.t));
    let sha = git("rev-parse", "HEAD");
    if (fresh.length) {
      await at("提交版本");
      sameMaster(base);
      const files = fresh.flatMap((p) => writeVersion(p.t, p.to, p.fold));
      const names = fresh.map((p) => `${p.t.label} ${p.to}`).join("、");
      sha = commit(w, base, files, `chore(release): test channel — ${names}${has("--skip-tests") ? "（没跑测试）" : ""}${has("--skip-e2e-gate") ? "（跳过了全量 e2e 关卡）" : ""}`);
      landed = sha;
      console.log(`\n已提交 ${sha.slice(0, 7)}，在 master 上`);
    }
    if (tools.length) {
      await at("打包");
      await runLong("npm", ["run", "package:platform", "--", "--only", tools.map((p) => p.t.id).join(",")]);
    }
    await at("发布");
    const prev = new Map(plan.map((p) => [p, lastTag(p.t)]));
    const done = [];
    const failed = [];
    for (const p of plan) {
      try {
        // iOS: built and uploaded on the build Mac from this commit (its build number is the commit's count).
        if (p.t.ios) await releaseIos(sha);
        else await runLong(process.execPath, [join(studio, "scripts", "relay-mac.mjs"), "publish", p.t.id], { shell: false });
        git("tag", tagOf(p.t, p.to), sha);
        done.push(p);
      } catch (err) {
        console.error(`\n${p.t.label} ${p.to} 没发出去：${err.message}`);
        failed.push(`${p.t.label} ${p.to}`);
      }
    }
    console.log(`\n已发布到测试通道：${done.map((p) => `${p.t.label} ${p.to}${p.t.ios ? "（TestFlight）" : ""}`).join("、") || "无"}`);
    await markReleased(done, sha);
    await noteDesk(done.map((p) => wentOut(p, prev.get(p), sha)));
    for (const p of done.filter((d) => !d.t.ios)) console.log(`  转正式版：npm run release -- promote ${p.t.id} ${p.to}`);
    if (done.length < plan.length) {
      console.log("没发出去的下次再跑 release 会补发（版本号不再加）。");
      process.exitCode = 1;
    }
    await report({ end: { ok: !failed.length, message: [done.length ? `已发到测试通道：${done.map((p) => `${p.t.label} ${p.to}`).join("、")}` : "", failed.length ? `没发出去：${failed.join("、")}` : ""].filter(Boolean).join("；") } });
    return !failed.length;
  } catch (err) {
    // The step it was at stays as where it stopped. null: nothing sent, nothing wrong (a 中转 service before 0.7.27 takes it
    // for a failure, as before).
    await report({ end: { ok: err instanceof MasterMoved ? null : false, message: err.message } });
    throw err;
  } finally {
    if (!buildGoing()) rmSync(goingFile(), { force: true });
  }
}

/**
 * R6-6 (2026-12-13, the user): the deploy is by hand, without the lane's gate, of the one server everyone uses, so the
 * e2e that starts a 中转 server runs first (relay-e2e.mjs says which and why).
 */
function relayE2e() {
  if (has("--skip-e2e")) return console.log("\n！！！ 跳过了中转的 e2e（--skip-e2e）：这次部署的中转没有跑过 e2e，只在排查问题时这样用 ！！！");
  const res = spawnSync(process.execPath, [join(studio, "scripts", "relay-e2e.mjs")], { cwd: studio, stdio: "inherit" });
  if (res.status !== 0) throw new Error("中转的 e2e 没过（见上面），没有部署");
}

/** 中转's service: its version committed, its content built and deployed (the service restarts). */
async function publishService(w, base, plan, t) {
  await tests();
  relayE2e();
  const fresh = plan.filter((p) => !p.resume);
  let sha = git("rev-parse", "HEAD");
  if (fresh.length) {
    sameMaster(base);
    sha = commit(w, base, fresh.flatMap((p) => writeVersion(p.t, p.to)), `chore(release): 中转服务 ${fresh[0].to}${has("--skip-tests") ? "（没跑测试）" : ""}${has("--skip-e2e") ? "（没跑 e2e）" : ""}${has("--skip-e2e-gate") ? "（跳过了全量 e2e 关卡）" : ""}`);
    console.log(`\n已提交 ${sha.slice(0, 7)}，在 master 上`);
  }
  // The desktop client's zip only when its shell changed since the last deploy: relay-app, the shell API, and the
  // workspace packages its program folder carries besides relay (2026-11-04: account, traymenu, locate were missed).
  const tag = lastTag(t);
  const shellPaths = ["studio/packages/relay-app", "studio/packages/relay/src/shell-api.ts", ...TOOLS.relay.packages.filter((p) => !["relay-app", "relay"].includes(p)).map((p) => `studio/packages/${p}`)];
  const shell = !tag || git("diff", "--name-only", tag, sha, "--", ...shellPaths) !== "";
  run(process.execPath, [join(studio, "scripts", "relay-release.mjs"), ...(shell ? ["--shell"] : [])], { shell: false });
  run(process.execPath, [join(studio, "scripts", "relay-mac.mjs"), "deploy"], { shell: false });
  const prev = lastTag(t);
  git("tag", tagOf(t, plan[0].to), sha);
  console.log(`\n中转服务 ${plan[0].to} 已部署，tag ${tagOf(t, plan[0].to)}`);
  await noteDesk([wentOut(plan[0], prev, sha)]);
}

try {
  switch (cmd) {
    case "status":
      status();
      break;
    case "due": {
      const list = has("--wait") ? ready(await due(), minutes("--wait", 0), minutes("--max", 120)) : await due();
      // No times in the lines: the same state reads the same (值守 does not act twice on one finding).
      for (const d of list) console.log(`该发布：${d.t.label}（${d.t.id}）上次发布后 ${d.changes.length} 个提交，「下一版」${d.entries.length} 条${d.unsent ? `；${d.unsent.version} 提交了没发出去` : ""}`);
      break;
    }
    case "sync": {
      const w = where();
      if (!w.detached) throw new Error("sync 只在值守目录里用（master 的 detached worktree）");
      const d = dirty();
      if (d.length) throw new Error(`值守目录有没提交的改动，先提交（再 land）或丢掉：\n  ${d.join("\n  ")}`);
      const ahead = git("rev-list", "--count", "master..HEAD");
      if (ahead !== "0") throw new Error(`值守目录有 ${ahead} 个提交还没进 master：先 npm run release -- land`);
      git("checkout", "-q", "--detach", "master");
      ensureDeps();
      console.log(`值守目录已到 master ${git("rev-parse", "--short", "HEAD")}`);
      break;
    }
    case "land": {
      const w = where();
      if (!w.detached) throw new Error("land 只在值守目录里用；主工作区里直接提交到 master 就行");
      if (!w.main) throw new Error("找不到检出 master 的主工作区");
      const head = git("rev-parse", "HEAD");
      if (gitOk("merge-base", "--is-ancestor", head, "master")) {
        console.log("没有要合的：值守目录的提交都已经在 master 上");
        break;
      }
      if (!gitOk("merge-base", "--is-ancestor", "master", head)) throw new Error("master 在这之后又有了提交：先 git rebase master；有冲突落在你改的文件上就重新验证，没有就直接再 land");
      const ff = spawnSync("git", ["merge", "--ff-only", "-q", head], { cwd: w.main, encoding: "utf8" });
      if (ff.status !== 0) throw new Error(`合不进 master（主工作区没提交的改动碰到了同样的文件）：提交留在值守目录，等人处理\n${ff.stderr.trim()}`);
      git("checkout", "-q", "--detach", "master");
      console.log(`已合进 master：${git("log", "--format=%h %s", "-1")}`);
      break;
    }
    case "promote":
      run(process.execPath, [join(studio, "scripts", "relay-mac.mjs"), "promote", ...positional], { shell: false });
      break;
    case "auto": {
      if (!has("--if-due")) {
        await release((await due()).map((d) => d.t.id));
        break;
      }
      // 值守 item 自动打包 (2026-11-01, the user: 打包真的有必要跑个agent么): runs every minute; says nothing unless it builds.
      const all = await due();
      const requestedAt = await requestedRelease(all);
      if (!all.length) break;
      const list = requestedAt ? all : ready(all, minutes("--wait", 30), minutes("--max", 120));
      if (!list.length) break;
      const tip = git("rev-parse", "master");
      // The full e2e gate (R5-16): null without --lane-dir.
      const gate = await laneGate(tip);
      const failed = lastFailed();
      // Failed on this master: not again until it moves (a fix landed) or 发布打包 is clicked after the failure.
      const clicked = requestedAt && failed && requestedAt > failed.at;
      // Failed only at the gate, and the lane passes this master now (值守 --accept'ed it): as if it had moved.
      const cleared = failed?.gate && failed.sha === tip && gate?.pass;
      if (failed?.sha === tip && !clicked && !cleared) break;
      // After a failure, not on a master that moved minutes ago (2026-11-03, the user agreed): 20:12's retry started 22 s
      // after a commit landed, while the session that made it may still have been testing; quiet `--retry-quiet` first.
      if (failed && !clicked && !cleared && Date.now() - masterAt() < minutes("--retry-quiet", 10)) break;
      // 2026-11-09 (Studio 0.9.53 stopped at 提交版本): the release commit lands by a fast-forward in the main checkout,
      // and git refuses it while a file it writes (a CHANGELOG, a note, a package.json, the lock) has someone's uncommitted
      // change there — a 维护迭代 session writes its entry before it commits. Wait for that commit (it moves master)
      // instead of running the tests, failing and calling 值守 in. Not for a new note git does not track yet (R4-33): it
      // is in no commit this build sends and the release commit does not write it, so it does not stop the fast-forward.
      const main = where().main;
      const writes = [...new Set(list.filter((d) => d.entries.length).flatMap((d) => [changelogFile(d.t), notesDir(d.t), pkgFile(d.t), ...(d.t.ios || d.t.service ? [] : [join(studio, "package-lock.json")])]))].map(rel);
      const held = main && writes.length ? spawnSync("git", ["status", "--porcelain", "--untracked-files=no", "--", ...writes], { cwd: main, encoding: "utf8" }).stdout.split("\n").filter(Boolean) : [];
      if (held.length) {
        console.log(`等主工作区提交：${held.map((l) => l.slice(3)).join("、")} 有没提交的改动，发布提交合不进 master`);
        break;
      }
      // The lane has not run this master yet, or runs it now: the next minute looks again (silent, as while nothing is
      // due; when 发布打包 was clicked, a line on what it waits for).
      if (gate && !gate.pass && !gate.fail) {
        if (requestedAt) console.log(gate.text);
        break;
      }
      let gateFailed = false;
      // The master it failed on: after its version's commit, that commit (master moved by it is not a fix). gate: failed
      // at the full e2e gate only, nothing built.
      const noteFailed = () => writeFileSync(failedFile(), JSON.stringify({ sha: landed ?? tip, at: Date.now(), ...(gateFailed ? { gate: true } : {}) }));
      try {
        // The lane failed this master: a failed build, reported on 问题页 below like any (值守's check sees it).
        if (gate?.fail) {
          gateFailed = true;
          throw new Error(gate.text);
        }
        if (gate) {
          console.log(gate.text);
          gated = tip;
        }
        if (await release(list.map((d) => d.t.id))) rmSync(failedFile(), { force: true });
        else noteFailed();
      } catch (err) {
        // Not a failure, and not a fix of an earlier one: the next minute looks at the new master.
        if (err instanceof MasterMoved) {
          console.log(`\n${err.message}`);
          break;
        }
        noteFailed();
        // Stopped before its build showed on 问题页 (2026-11-01: one that did was not retried and nobody heard): shown
        // there now, so 值守's check sees it.
        if (!buildShown) {
          const report = await buildReporter();
          await report({ start: { label: list.map((d) => d.t.label).join("、"), steps: ["准备"] } });
          await report({ end: { ok: false, message: err.message } });
        }
        throw err;
      }
      // What went out no longer waits: the 工作台 says so now, not a minute later.
      try {
        await requestedRelease(await due());
      } catch {
        // It is out; the next minute says it.
      }
      break;
    }
    default:
      await release([cmd, ...positional]);
  }
} catch (err) {
  // What stopped it, as a sentence (the runs before it printed their own output).
  console.error(err instanceof MasterMoved ? `\n${err.message}` : `\n发布停下了：${err.message}`);
  process.exitCode = 1;
}
