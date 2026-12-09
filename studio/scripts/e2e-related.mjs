#!/usr/bin/env node
// The e2e specs a change touches (2026-12-01, the user: 全量越跑越慢 → 平时只跑相关的，全量留给打包). The full run
// stays in `npm run release` and before a merge; while working, this picks the specs that use what changed:
//
//   - an e2e spec changed → that spec;
//   - a UI file → the specs that use its test ids (`data-testid` / `testId`; a file without any: the ids of its folder);
//   - a Host feature → the specs that call its routes or name its MCP tools, and the specs named after it;
//   - the 便签 / Reviewer / 中转 / 平台 packages → that program's specs.
// Files many pages share (protocol, the Host's core and runtimes, the shell, e2e/support…) are named as 影响面广: run the
// full e2e for them.
//
//   node scripts/e2e-related.mjs [--base <ref>] [--run] [--no-build] [--no-wait] [--why]
//
// Without --base: what is not committed yet (and new files). --base master: also what the branch committed since it
// left master. --run builds (unless --no-build) and runs them at below-normal priority, 4 workers and one retry; --why
// says why each was picked. Another folder's e2e running: --run waits for it before the tests (scripts/e2e-lock.mjs,
// R3-13), or with --no-wait stops.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { constants, setPriority } from "node:os";
import { join, relative, resolve } from "node:path";
import { withRetries } from "./e2e-full.mjs";
import { lockArgs } from "./e2e-lock.mjs";
import { fileURLToPath } from "node:url";

const STUDIO = resolve(fileURLToPath(import.meta.url), "..", "..");
const E2E = join(STUDIO, "e2e");
const PROJECTS = ["studio", "notes", "reviewer", "relay", "platform"];

/** Paths (relative to studio/, forward slashes) whose change reaches most pages: the full e2e is the check for them. */
const BROAD = [/^packages\/protocol\//, /^packages\/host\/src\/(core|http|store|runtime|mcp)\//, /^packages\/host\/src\/service\.ts$/, /^packages\/ui\/src\/(App\.tsx|main\.tsx|features\.ts)$/, /^packages\/ui\/src\/(shell|styles|host|lib)\//, /^packages\/app\/src\//, /^packages\/(testkit|account)\//, /^e2e\/support\//, /^e2e\/playwright\.config\.ts$/];

/** Packages that are one program's: all of that program's specs. */
const PROGRAM_OF = [
  [/^packages\/notes\//, "notes"],
  [/^packages\/reviewer\//, "reviewer"],
  [/^packages\/relay(-ui|-app)?\//, "relay"],
  [/^packages\/(platform|traymenu)\//, "platform"],
  [/^packages\/ui\/src\/platform\//, "platform"],
];

/** The test ids a source file gives its elements: whole ids, and the fixed start of a template id (`column-${col}` → `column-*`). */
export function testIdsOf(source) {
  const ids = new Set();
  const re = /(?:data-testid|testId)\s*(?:=|:)\s*(\{|"|`)/g;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    let expr;
    if (m[1] === "{") {
      // The braces' contents (nested ones of a template counted).
      let depth = 1;
      let i = re.lastIndex;
      for (; i < source.length && depth; i++) depth += source[i] === "{" ? 1 : source[i] === "}" ? -1 : 0;
      expr = source.slice(re.lastIndex, i - 1);
    } else {
      const end = source.indexOf(m[1], re.lastIndex);
      expr = m[1] + source.slice(re.lastIndex, end + 1);
    }
    // Whole strings and whole templates: a template's fixed start before its first `${`.
    for (const s of expr.matchAll(/"([^"\n]+)"|`([^`]*)`/g)) {
      if (s[1] !== undefined) {
        if (/^[\w.:\-一-鿿]+$/.test(s[1])) ids.add(s[1]);
        continue;
      }
      const at = s[2].indexOf("${");
      if (at < 0) ids.add(s[2]);
      else if (at >= 3) ids.add(`${s[2].slice(0, at)}*`);
    }
  }
  // A default given to a `testId` prop: `testId = "task-filter"` (its `${testId}-input` children start with it).
  for (const m of source.matchAll(/\btestId\s*=\s*"([\w.:-]+)"/g)) ids.add(m[1]);
  return [...ids];
}

/** Whether a spec's text uses the id (a `*` id: anything starting so). */
export function specUsesId(spec, id) {
  if (id.endsWith("*")) return ['"', "'", "`"].some((q) => spec.includes(q + id.slice(0, -1)));
  return ['"', "'", "`"].some((q) => spec.includes(q + id + q)) || spec.includes("`" + id + "${");
}

/** A Host feature's routes as patterns over a spec's text (`/api/sessions/:id/auto-title` → /\/api\/sessions\/[^/"'`]+\/auto-title/). */
export function routePatterns(source) {
  const out = [];
  for (const m of source.matchAll(/route\("(?:GET|POST|PUT|PATCH|DELETE) (\/api\/[^"]+)"/g)) {
    const rx = m[1].split("/").map((part) => (part.startsWith(":") ? "[^/\"'`]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("\\/");
    out.push({ key: m[0].slice(7, -1), route: m[1], re: new RegExp(`${rx}(?![\\w-])`) });
  }
  return out;
}

/** The class names a style sheet defines. */
export const classesOf = (css) => [...new Set([...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1]))];

/** Whether a component's source uses one of the classes (in a className string or template). */
export const usesClass = (source, classes) => classes.some((c) => new RegExp(`className=[^>]*?["'\`\\s]${c}["'\`\\s]`).test(source));

/** A Host feature's MCP tool names. */
export const toolNamesOf = (source) => [...source.matchAll(/\bname:\s*"([a-z][a-z0-9_]+)"/g)].map((m) => m[1]).filter((n) => n.includes("_"));

function walk(dir, keep) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) return [];
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p, keep) : keep(e.name) ? [p] : [];
  });
}

const rel = (p) => relative(STUDIO, p).replaceAll("\\", "/");

/** Every spec: its path (relative to studio/), program and text. */
export function loadSpecs() {
  return PROJECTS.flatMap((project) => walk(join(E2E, project), (n) => n.endsWith(".spec.ts")).map((p) => ({ path: rel(p), project, text: readFileSync(p, "utf8") })));
}

/**
 * The specs for the changed files. `read(path)` gives a file's text (null when it is gone), `list(dir)` the files of
 * a folder (both relative to studio/). Returns the picked specs with their reasons, the broad files and what was not
 * matched.
 */
export function relatedSpecs(changed, specs, { read, uiFiles }) {
  const picked = new Map();
  const pick = (spec, why) => {
    const cur = picked.get(spec.path) ?? { ...spec, why: new Set() };
    cur.why.add(why);
    picked.set(spec.path, cur);
  };
  const broad = [];
  const unmatched = [];
  /** Picks the specs that use the test ids of these UI files; whether any. */
  const byOwners = (owners, file) => {
    const ids = [...new Set(owners.flatMap((f) => testIdsOf(read(f) ?? "")))];
    const users = ids.map((id) => ({ id, specs: specs.filter((s) => specUsesId(s.text, id)) })).filter((u) => u.specs.length);
    const narrow = users.filter((u) => u.specs.length <= COMMON);
    for (const u of narrow.length ? narrow : users) for (const s of u.specs) pick(s, `用到 ${u.id}（${file}）`);
    return users.length > 0;
  };
  // An id used by very many specs (toast, session-more) says little; it counts only when nothing else is there.
  const COMMON = Math.max(12, Math.round(specs.length * 0.15));
  for (const file of changed) {
    let hit = false;
    if (BROAD.some((re) => re.test(file))) broad.push(file);
    const spec = specs.find((s) => s.path === file);
    if (spec) {
      pick(spec, "改了这个 spec");
      continue;
    }
    for (const [re, project] of PROGRAM_OF) {
      if (!re.test(file)) continue;
      for (const s of specs.filter((x) => x.project === project)) pick(s, `${project} 的文件 ${file}`);
      hit = true;
    }
    if (/^packages\/ui\/src\/.+\.(tsx?|css)$/.test(file) && !/\.test\.tsx?$/.test(file)) {
      // Whose ids: the file's own; a style sheet's, the components using its classes; a module without ids (logic),
      // the components importing it.
      const text = read(file) ?? "";
      let owners = [file];
      if (file.endsWith(".css")) {
        // Its own classes only: named with a dash (not running / on / lit) and defined in no other style sheet.
        const elsewhere = new Set(uiFiles.filter((f) => f.endsWith(".css") && f !== file).flatMap((f) => classesOf(read(f) ?? "")));
        const classes = classesOf(text).filter((c) => c.includes("-") && !elsewhere.has(c));
        owners = uiFiles.filter((f) => f.endsWith(".tsx") && usesClass(read(f) ?? "", classes));
      } else if (!testIdsOf(text).length) {
        const name = file.split("/").pop().replace(/\.tsx?$/, "");
        owners = uiFiles.filter((f) => f !== file && /\.tsx?$/.test(f) && (read(f) ?? "").includes(`/${name}.js"`));
        // Imported nearly everywhere (lib/status.ts): too wide to pick by; it is named under 影响面广 or not at all.
        if (owners.length > 8) owners = [];
      }
      hit ||= byOwners(owners, file);
    }
    const feature = /^packages\/host\/src\/features\/([^/]+)\//.exec(file)?.[1];
    if (feature) {
      const dir = `packages/host/src/features/${feature}`;
      const routes = routePatterns(read(`${dir}/routes.ts`) ?? "");
      const tools = toolNamesOf(read(`${dir}/mcp.ts`) ?? "");
      // A route nearly every spec calls (/api/settings, /api/tasks) says little.
      const telling = routes.filter((x) => specs.filter((s) => x.re.test(s.text)).length <= COMMON);
      for (const s of specs) {
        const r = telling.find((x) => x.re.test(s.text));
        if (r) pick(s, `调 ${r.route}（Host 的 ${feature}）`);
        const t = tools.find((n) => s.text.includes(n));
        if (t) pick(s, `用到工具 ${t}（Host 的 ${feature}）`);
        if (s.path.split("/").pop().startsWith(`${feature}.`) || s.path.split("/").pop().startsWith(`${feature}-`)) pick(s, `以 ${feature} 命名`);
      }
      hit ||= [...picked.values()].some((p) => [...p.why].some((w) => w.includes(`Host 的 ${feature}`) || w === `以 ${feature} 命名`));
      // The pages that call its routes (the person reaches it through them): their ids.
      const callers = uiFiles.filter((f) => /\.tsx?$/.test(f) && routes.some((r) => (read(f) ?? "").includes(`"${r.key}"`)));
      if (byOwners(callers.length > 8 ? [] : callers, file)) hit = true;
    }
    if (!hit && !broad.includes(file) && /^(packages|e2e)\//.test(file) && !/\.(test\.tsx?|test\.mjs|md|json)$/.test(file)) unmatched.push(file);
  }
  return { specs: [...picked.values()].sort((a, b) => a.path.localeCompare(b.path)), broad, unmatched };
}

function git(args) {
  return execFileSync("git", args, { cwd: STUDIO, encoding: "utf8" });
}

/** Changed files under studio/ (relative to it): not committed yet and new, plus what the branch committed since `base`. */
function changedFiles(base) {
  const prefix = git(["rev-parse", "--show-prefix"]).trim();
  const files = new Set();
  for (const line of git(["status", "--porcelain", "--untracked-files=all", "--", "."]).split("\n")) {
    if (!line.trim()) continue;
    const path = line.slice(3).split(" -> ").pop().replace(/^"|"$/g, "");
    files.add(path);
  }
  if (base) for (const p of git(["diff", "--name-only", `${base}...HEAD`, "--", "."]).split("\n")) if (p.trim()) files.add(p.trim());
  // git status gives paths from the top of the repository.
  return [...files].map((p) => (p.startsWith(prefix) ? p.slice(prefix.length) : p)).filter((p) => !p.startsWith("..") && !/^(screenshots|test-results|out|release)\//.test(p));
}

function main(argv) {
  const baseAt = argv.indexOf("--base");
  const base = baseAt >= 0 ? argv[baseAt + 1] : null;
  const changed = changedFiles(base);
  if (!changed.length) {
    console.log(base ? `和 ${base} 比没有改动。` : "没有没提交的改动（要比一个分支，加 --base master）。");
    return;
  }
  const read = (p) => (existsSync(join(STUDIO, p)) ? readFileSync(join(STUDIO, p), "utf8") : null);
  const uiFiles = walk(join(STUDIO, "packages", "ui", "src"), (n) => /\.(tsx?|css)$/.test(n)).map(rel);
  const cache = new Map();
  const cached = (p) => (cache.has(p) ? cache.get(p) : (cache.set(p, read(p)), cache.get(p)));
  const { specs, broad, unmatched } = relatedSpecs(changed, loadSpecs(), { read: cached, uiFiles });
  console.log(`改动 ${changed.length} 个文件，相关的 spec ${specs.length} 个：`);
  for (const s of specs) {
    console.log(`  ${s.path}`);
    if (argv.includes("--why")) for (const w of [...s.why].slice(0, 4)) console.log(`      ${w}`);
  }
  if (broad.length) console.log(`\n影响面广（改了很多页面共用的部分），合并或打包前跑一次全量 npm run e2e：\n${broad.map((f) => `  ${f}`).join("\n")}`);
  if (unmatched.length) console.log(`\n没找到用到它们的 spec（可能没有 e2e 覆盖）：\n${unmatched.map((f) => `  ${f}`).join("\n")}`);
  if (!argv.includes("--run") || !specs.length) return;
  // One run on the machine at a time (R3-13): Playwright's global setup waits; said here before the build.
  const { stop } = lockArgs(argv);
  if (stop) {
    console.error(stop);
    process.exit(1);
  }
  // Its runs' record says how they were started (R5-16, e2e-runs.mjs); Playwright inherits the environment.
  process.env.AMO_E2E_KIND = "related";
  // Below normal (AGENTS.md: a normal-priority run makes the desktop lag); the build and Playwright inherit it.
  try {
    setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // not allowed here: it runs at normal priority
  }
  // The relay specs load the client from release/relay/client, which npm run build leaves alone: a copy older than
  // relay-ui fails them (2026-12-01: 10 relay specs failed on an 11-25 copy after the 11-26/27 features).
  const relayClient = specs.some((s) => s.project === "relay") ? [["npm", ["run", "relay:release"]]] : [];
  // Workers as the config says (4; fewer when fewer files) and one retry, as npm run e2e (2026-12-03, R3-8): the few
  // specs a change picks are the ones it most needs to see, and a test that only passed on its retry is still listed as
  // flaky at the end, to be told apart as AGENTS.md says rather than read as a pass.
  const steps = [...(argv.includes("--no-build") ? [] : [["npm", ["run", "build"]], ...relayClient]), ["npx", ["playwright", "test", "-c", "e2e/playwright.config.ts", ...withRetries(specs.map((s) => s.path))]]];
  const next = () => {
    const step = steps.shift();
    if (!step) return;
    console.log(`\n> ${step[0]} ${step[1].join(" ")}`);
    const child = spawn(step[0], step[1], { cwd: STUDIO, stdio: "inherit", shell: true });
    child.on("exit", (code) => (code ? process.exit(code) : next()));
  };
  next();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
