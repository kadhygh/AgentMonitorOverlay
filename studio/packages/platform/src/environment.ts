import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { agyCandidates, claudeCodeCandidates, codexOnPath, DSH_DESKTOP_ARGS, dshDesktopDir, dshRegisteredDirs, firstOnPath, gitOnPath, locateDshDesktop, olderVersion, versionIn } from "@amo-studio/locate";
import type { EnvironmentView, EnvItemId, EnvItemView } from "./environment-view.js";
import { isStandaloneCodex } from "./codex-install.js";
import type { ToolSources } from "./tool-mirror.js";

// AMO 平台's 环境 page (the user, 2026-10-28): whether what the AMO tools run on is installed here — Claude Code, the
// DeepSeek Harness desktop app, Codex, git — and, when it is not, a link to its official page. Only looking and linking:
// nothing is downloaded, installed or changed. It is a help, not a gate: the tools still check and say for themselves,
// and work without the platform (AGENTS.md, constraint 1). It looks where Studio looks (@amo-studio/locate), so what it
// says matches 设置 → 模型 in a Studio started from here (which runs with this program's environment). Only the person's
// own Claude Code counts: a Studio installed from the platform carries no Claude Code of its own.

type Env = Record<string, string | undefined>;

/** The official pages 去下载 opens; https only, never taken from the page. */
export const DOWNLOADS: Record<EnvItemId, string | null> = {
  // Claude Code's install page (Anthropic's docs, "Advanced setup": requirements, the Windows commands, npm).
  claude: "https://code.claude.com/docs/en/setup",
  // The desktop app's page; the user, 2026-10-28 (the English page is /en/harness/, the page follows the language).
  dsh: "https://www.deepseek.com/harness/",
  // OpenAI's Codex CLI repository: its README has the Windows install and links to the docs.
  codex: "https://github.com/openai/codex",
  // Google Antigravity (2026-11-24): the CLI is installed from here as well (install.ps1, winget).
  agy: "https://antigravity.google/",
  // Git for Windows on git-scm.com (what /download/win redirects to).
  git: "https://git-scm.com/install/windows",
};

/** Claude Code's own PowerShell install, as its docs and Studio's 设置 → 模型 give it. */
export const CLAUDE_INSTALL_COMMAND = "irm https://claude.ai/install.ps1 | iex";

const NAMES: Record<EnvItemId, string> = { claude: "Claude Code", dsh: "DeepSeek Harness 桌面版", codex: "Codex", agy: "Antigravity CLI（agy）", git: "git" };
const USES: Record<EnvItemId, string> = {
  claude: "Studio 里的 Claude 订阅、GLM 等 Claude 渠道",
  dsh: "Studio 里的 DeepSeek（DSH）",
  codex: "Studio 里的 Codex / GPT 订阅",
  agy: "Studio 里的 Gemini（测试功能「Gemini（Antigravity）」）",
  git: "Review、项目",
};
const ORDER: EnvItemId[] = ["claude", "dsh", "codex", "agy", "git"];

/** Pages that help with something an item needs (2026-11-03: Codex is installed with npm, which comes with Node.js). */
export const HELP_PAGES: Record<string, string> = { node: "https://nodejs.org/zh-cn/download" };

/** The page for `id` (an item, or one of HELP_PAGES), when it is one of ours and https. */
export function downloadUrl(id: unknown): string | null {
  const url = typeof id !== "string" ? null : Object.hasOwn(DOWNLOADS, id) ? DOWNLOADS[id as EnvItemId] : Object.hasOwn(HELP_PAGES, id) ? HELP_PAGES[id]! : null;
  return url && /^https:\/\//.test(url) ? url : null;
}

// ---- running `--version`

export type RunResult = { ok: true; out: string } | { ok: false; reason: "timeout" | "error" };
export type Runner = (file: string, args: readonly string[], options: { env: Env; timeoutMs: number }) => Promise<RunResult>;

/**
 * Starts the program and reads what it prints, giving up after `timeoutMs` (the child is killed, and the answer does not
 * wait for it to go: a .cmd's own children may hold the output open). A .cmd/.bat (npm's shims) goes through cmd.exe.
 */
export const runProgram: Runner = (file, args, { env, timeoutMs }) =>
  new Promise((done) => {
    let settled = false;
    const finish = (r: RunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(r);
    };
    const script = /\.(cmd|bat)$/i.test(file);
    const childEnv = Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined));
    let child: ReturnType<typeof spawn>;
    try {
      child = script
        ? spawn(env.ComSpec || process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `""${file}" ${args.join(" ")}"`], { env: childEnv, windowsHide: true, windowsVerbatimArguments: true, stdio: ["ignore", "pipe", "ignore"] })
        : spawn(file, [...args], { env: childEnv, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return done({ ok: false, reason: "error" });
    }
    const timer = setTimeout(() => {
      child.kill();
      finish({ ok: false, reason: "timeout" });
    }, timeoutMs);
    let out = "";
    child.stdout?.setEncoding("utf8").on("data", (d: string) => {
      if (out.length < 64 * 1024) out += d;
    });
    const answer = (code: number | null) => finish(code === 0 ? { ok: true, out } : { ok: false, reason: "error" });
    child.on("error", () => finish({ ok: false, reason: "error" }));
    // "close" comes once the output is read to the end; a child the program left running may keep it open, so the
    // answer goes a moment after "exit" at the latest.
    child.on("close", answer);
    child.on("exit", (code) => setTimeout(() => answer(code), 500).unref());
  });

// ---- the checks

export interface CheckOptions {
  env: Env;
  run?: Runner;
  /** npm's latest version of a package (tests stand in for the registry); default: asked over the network. */
  latest?: (pkg: string) => Promise<string | null>;
  /** The Claude Code version the installed Studio's SDK was built with, to tell an outdated one; null: not judged. */
  sdkClaudeCodeVersion?: string | null;
  /** Per `--version`; the DSH app gets twice this (it starts Electron as Node). */
  timeoutMs?: number;
  /** Where the registry says the DSH app is installed (tests stand in for it); default: asked (dshRegisteredDirs). */
  dshRegistry?: (env: Env) => string[];
  /**
   * Where 安装 / 更新 could fetch from (claude-install.ts's claudeSources, codex-install.ts's codexSources: the team
   * server's mirror and the maker's latest); asked for a Claude Code that is not there or came from its own installer, and
   * a Codex that is not there or came from npm. Absent: the old way (npm's latest, `npm install -g`, `claude update`).
   */
  sources?: Partial<Record<"claude" | "codex" | "agy", () => Promise<ToolSources | null>>>;
}

const TIMEOUT_MS = 10_000;
const why = (r: { reason: "timeout" | "error" }) => (r.reason === "timeout" ? "等了太久没有回应" : "运行出错");

function item(id: EnvItemId, fields: Pick<EnvItemView, "state" | "path" | "version" | "note">): EnvItemView {
  return { id, name: NAMES[id], uses: USES[id], download: downloadUrl(id), installCommand: id === "claude" ? CLAUDE_INSTALL_COMMAND : null, latest: null, updater: null, install: null, ...fields };
}

// ---- 已安装 / 最新 and 更新 (2026-10-29, the user: like cc-switch — the version here, the newest one, 更新 when there is a
// newer one; only on this page and only when clicked, nothing suggested elsewhere)

/** The npm packages whose latest version is shown. */
export const NPM_PACKAGES: Partial<Record<EnvItemId, string>> = { claude: "@anthropic-ai/claude-code", codex: "@openai/codex" };

/** npm's latest version of a package, or null (no network, a slow registry: 8 s). */
export async function latestVersion(pkg: string, fetchFn: typeof fetch = fetch, timeoutMs = 8000, registry = "https://registry.npmjs.org"): Promise<string | null> {
  try {
    const res = await fetchFn(`${registry.replace(/\/+$/, "")}/${pkg.replace("/", "%2F")}/latest`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const v = ((await res.json()) as { version?: unknown }).version;
    return typeof v === "string" && /^\d+\.\d+/.test(v) ? v : null;
  } catch {
    return null;
  }
}

export interface UpdatePlan {
  file: string;
  args: string[];
  /** The command in words, for the button's title. */
  how: string;
  /** For Codex: its package folder, to tell whether a running codex.exe holds it. */
  packageDir: string | null;
}

const lower = (p: string) => p.toLowerCase().replace(/\//g, "\\");

/**
 * How an installed program updates here: npm's global install → `npm install -g <pkg>@latest`; Claude Code's own
 * installer (%USERPROFILE%\.local\bin) → `claude update`. Anything else (another installer) is not updated from here.
 */
export function updatePlan(id: EnvItemId, path: string | null, env: Env): UpdatePlan | null {
  const pkg = NPM_PACKAGES[id];
  if (!pkg || !path) return null;
  const p = lower(path);
  const npmPkgDir = `${sep}node_modules${sep}${pkg.replace("/", sep)}${sep}`.toLowerCase();
  const npmShim = env.APPDATA ? lower(join(env.APPDATA, "npm")) + "\\" : null;
  const viaNpm = p.includes(npmPkgDir) || (!!npmShim && p.startsWith(npmShim));
  if (viaNpm) {
    const npm = firstOnPath(["npm.cmd"], env);
    if (!npm) return null;
    const packageDir = env.APPDATA ? join(env.APPDATA, "npm", "node_modules", ...pkg.split("/")) : null;
    return { file: npm, args: ["install", "-g", `${pkg}@latest`], how: `npm install -g ${pkg}@latest`, packageDir };
  }
  if (id === "claude" && p.startsWith(lower(join(env.USERPROFILE ?? homedir(), ".local", "bin")) + "\\")) return { file: path, args: ["update"], how: "claude update", packageDir: null };
  return null;
}

/** winget's own folders, where an agy it installed lives (its Links shim or the package folder). */
function isWingetAgy(path: string | null, env: Env): boolean {
  const local = env.LOCALAPPDATA;
  return !!path && !!local && lower(path).startsWith(lower(join(local, "Microsoft", "WinGet")) + "\\");
}

/** An agy winget installed is updated by winget (2026-11-24): the way it came, as npm's Claude Code and Codex. */
export function agyWingetPlan(path: string | null, env: Env): UpdatePlan | null {
  if (!isWingetAgy(path, env)) return null;
  const winget = firstOnPath(["winget.exe"], env);
  if (!winget) return null;
  const args = ["upgrade", "--id", "Google.AntigravityCLI", "--exact", "--silent", "--accept-source-agreements", "--accept-package-agreements", "--disable-interactivity"];
  return { file: winget, args, how: "winget upgrade --id Google.AntigravityCLI", packageDir: null };
}

export type UpdateRun = { ok: true; out: string } | { ok: false; out: string; reason: "timeout" | "error" };

/** Runs an update, its output (stdout and stderr, the last 4 KB) kept to say what happened; 5 minutes at most. */
export function runUpdate(plan: UpdatePlan, env: Env, timeoutMs = 300_000): Promise<UpdateRun> {
  return new Promise((done) => {
    let out = "";
    const keep = (d: string) => (out = (out + d).slice(-4096));
    const childEnv = Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined));
    const script = /\.(cmd|bat)$/i.test(plan.file);
    let child: ReturnType<typeof spawn>;
    try {
      child = script
        ? spawn(env.ComSpec || process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `""${plan.file}" ${plan.args.join(" ")}"`], { env: childEnv, windowsHide: true, windowsVerbatimArguments: true })
        : spawn(plan.file, plan.args, { env: childEnv, windowsHide: true });
    } catch (err) {
      return done({ ok: false, out: String(err), reason: "error" });
    }
    const timer = setTimeout(() => {
      child.kill();
      done({ ok: false, out, reason: "timeout" });
    }, timeoutMs);
    child.stdout?.setEncoding("utf8").on("data", keep);
    child.stderr?.setEncoding("utf8").on("data", keep);
    child.on("error", (err) => {
      clearTimeout(timer);
      done({ ok: false, out: out || String(err), reason: "error" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done(code === 0 ? { ok: true, out } : { ok: false, out, reason: "error" });
    });
  });
}

/** The person's own Claude Code: the first candidate that answers `--version`, as Studio picks it. */
export async function checkClaude(o: CheckOptions): Promise<EnvItemView> {
  const run = o.run ?? runProgram;
  const candidates = claudeCodeCandidates(o.env);
  if (!candidates.length) return item("claude", { state: "missing", path: null, version: null, note: "没找到：PATH 上没有 claude，%USERPROFILE%\\.local\\bin 和 npm 的全局目录里也没有。" });
  let failure: RunResult & { ok: false } = { ok: false, reason: "error" };
  for (const exe of candidates) {
    const r = await run(exe, ["--version"], { env: o.env, timeoutMs: o.timeoutMs ?? TIMEOUT_MS });
    const version = r.ok ? versionIn(r.out) : null;
    if (version) {
      const sdk = o.sdkClaudeCodeVersion ?? null;
      if (sdk && olderVersion(version, sdk)) return item("claude", { state: "attention", path: exe, version, note: `版本比 Studio 用的 SDK（Claude Code ${sdk}）旧，有些功能可能不正常：点「更新」，或在终端运行 claude update。` });
      return item("claude", { state: "ok", path: exe, version, note: null });
    }
    if (!r.ok) failure = r;
  }
  return item("claude", { state: "attention", path: candidates[0]!, version: null, note: `找到了，但它没有回应 claude --version（${why(failure)}），Studio 用不了它：重新装一下 Claude Code。` });
}

/** The DeepSeek Harness desktop app, where Studio looks for it; its version as Studio asks it. */
export async function checkDsh(o: CheckOptions): Promise<EnvItemView> {
  // The usual folder, then where the registry says it was installed (2026-11-02: its installer lets a person pick
  // another folder). A folder chosen in Studio's 设置 is Studio's own: not seen here.
  const dir = dshDesktopDir(o.env);
  const app = locateDshDesktop(o.env, null, o.dshRegistry ?? dshRegisteredDirs);
  const clone = "用 DSH 源码克隆的话，这一项可以不管。";
  if (!app) return item("dsh", { state: "missing", path: null, version: null, note: `没找到${dir ? `（在 ${dir} 和安装记录里找过）` : ""}。推荐装桌面版，它会自己更新；装在别处、这里找不到的，可以在 Studio 的 设置 → 模型 → DeepSeek Harness 里选它的文件夹。${clone}` });
  const r = await (o.run ?? runProgram)(app.exe, [...DSH_DESKTOP_ARGS, app.cli, "--version"], { env: { ...o.env, ELECTRON_RUN_AS_NODE: "1" }, timeoutMs: 2 * (o.timeoutMs ?? TIMEOUT_MS) });
  const version = r.ok ? r.out.trim() || null : null;
  if (!version) return item("dsh", { state: "attention", path: app.exe, version: null, note: `装了，但问不出版本（${r.ok ? "没有输出" : why(r)}）。Studio 照样会用它；DeepSeek 会话开不起来的话，重新装一下桌面版。` });
  return item("dsh", { state: "ok", path: app.exe, version, note: null });
}

/** A program found on PATH (Codex, git) and its `--version`. */
async function checkOnPath(id: "codex" | "git", exe: string | null, o: CheckOptions): Promise<EnvItemView> {
  const command = id === "codex" ? "codex" : "git";
  if (!exe) return item(id, { state: "missing", path: null, version: null, note: `没找到：PATH 上没有 ${command}。` });
  const r = await (o.run ?? runProgram)(exe, ["--version"], { env: o.env, timeoutMs: o.timeoutMs ?? TIMEOUT_MS });
  const version = r.ok ? versionIn(r.out) : null;
  if (!version) return item(id, { state: "attention", path: exe, version: null, note: `找到了，但它没有回应 ${command} --version（${r.ok ? "看不出版本" : why(r)}）：重新装一下。` });
  return item(id, { state: "ok", path: exe, version, note: null });
}

export const checkCodex = (o: CheckOptions) => checkOnPath("codex", codexOnPath(o.env), o);

/** The oldest agy Studio runs on (host runtime/agy/install.ts AGY_MIN_VERSION). */
export const AGY_MIN_VERSION = "1.5.0";

/** The Antigravity CLI where Studio looks for it (@amo-studio/locate agyCandidates): the first that says its version. */
export async function checkAgy(o: CheckOptions): Promise<EnvItemView> {
  const candidates = agyCandidates(o.env);
  if (!candidates.length) return item("agy", { state: "missing", path: null, version: null, note: "没找到：PATH、%LOCALAPPDATA%\\agy\\bin 和 winget 的目录里都没有 agy。只在用 Studio 的 Gemini 时要它。" });
  let failure: RunResult & { ok: false } = { ok: false, reason: "error" };
  for (const exe of candidates) {
    // "true": agy 1.5.27 takes only that, not "1" (R5-15, 2026-12-09; Studio's install.ts agyEnv).
    const r = await (o.run ?? runProgram)(exe, ["--version"], { env: { ...o.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" }, timeoutMs: o.timeoutMs ?? TIMEOUT_MS });
    const version = r.ok ? versionIn(r.out) : null;
    if (version) {
      if (olderVersion(version, AGY_MIN_VERSION)) return item("agy", { state: "attention", path: exe, version, note: `太旧了：Studio 要 ${AGY_MIN_VERSION} 以上，点「更新」。` });
      return item("agy", { state: "ok", path: exe, version, note: null });
    }
    if (!r.ok) failure = r;
  }
  return item("agy", { state: "attention", path: candidates[0]!, version: null, note: `找到了，但它没有回应 agy --version（${why(failure)}）：重新装一下。` });
}
export const checkGit = (o: CheckOptions) => checkOnPath("git", gitOnPath(o.env), o);

/** An agy where Google's install.ps1 (and the platform) puts it: %LOCALAPPDATA%\\agy\\bin. */
function isPlacedAgy(path: string | null, env: Env): boolean {
  return !!path && !!env.LOCALAPPDATA && lower(path).startsWith(lower(join(env.LOCALAPPDATA, "agy", "bin")) + "\\");
}

/** A Claude Code from its own installer (%USERPROFILE%\.local\bin): updated by putting the new version in place. */
export function isNativeClaude(path: string | null, env: Env): boolean {
  return !!path && lower(path).startsWith(lower(join(env.USERPROFILE ?? homedir(), ".local", "bin")) + "\\");
}

/** A Codex npm installed globally: its shim in %APPDATA%\npm, or a path in its package folder. */
function isNpmCodex(path: string | null, env: Env): boolean {
  if (!path) return false;
  const p = lower(path);
  return p.includes(`${sep}node_modules${sep}@openai${sep}codex${sep}`.toLowerCase()) || (!!env.APPDATA && p.startsWith(lower(join(env.APPDATA, "npm")) + "\\"));
}

/** The newer of two versions (either may be missing). */
const newerOf = (a: string | null | undefined, b: string | null | undefined) => (!a ? (b ?? null) : !b ? a : olderVersion(a, b) ? b : a);

/**
 * Claude Code not there (or not answering) or from its own installer, Codex not there or from npm (2026-11-03): 安装 /
 * 更新 here, from the team server or the official place, the person picks (install.server / install.official); 「最新」 is
 * the newer of the two. Codex without npm: the buttons wait for Node.js (install.blocked). A Codex from OpenAI's own
 * installer is left to update itself, and the note says so. Null: not one of these (or no sources) — the old way goes on.
 */
async function withSources(it: EnvItemView, o: CheckOptions): Promise<EnvItemView | null> {
  if (it.id === "codex" && isStandaloneCodex(it.path, o.env)) {
    const latest = it.version && o.sources?.codex ? ((await o.sources.codex().catch(() => null))?.official?.version ?? null) : null;
    return { ...it, latest, updater: null, note: [it.note, "这是 OpenAI 安装脚本装的独立版 Codex：平台不更新它，它会自己提示更新；也可以在 PowerShell 里重新运行 OpenAI 的安装命令。"].filter(Boolean).join(" ") };
  }
  const here = it.id === "claude" ? !it.version || isNativeClaude(it.path, o.env) : it.id === "codex" ? !it.version || isNpmCodex(it.path, o.env) : it.id === "agy" ? !it.version || isPlacedAgy(it.path, o.env) : false;
  const ask = here ? o.sources?.[it.id as "claude" | "codex" | "agy"] : undefined;
  if (!ask) return null;
  const src = await ask().catch(() => null);
  const blocked = it.id === "codex" && !firstOnPath(["npm.cmd"], o.env) ? { text: "Codex 用 npm 安装，这台电脑上没找到 npm：先装 Node.js（自带 npm），装好后退出平台再打开，就能在这里装了。", page: "node", pageName: "Node.js 下载页" } : null;
  const install = { server: src?.server ?? null, official: src?.official ?? null, preparing: src?.preparing ?? null, blocked };
  const how = it.id === "claude" ? "下载后运行 claude install" : it.id === "agy" ? "下载后放进 %LOCALAPPDATA%\\agy\\bin，再运行 agy install" : "下载后放进 npm 的缓存，再运行 npm install -g @openai/codex";
  return { ...it, latest: it.version ? newerOf(install.server?.version, install.official?.version) : null, updater: it.version && !blocked && (install.server || install.official) ? how : null, install };
}

/** All four at once (each `--version` has its own timeout, so the slowest one bounds the wait). */
export async function checkEnvironment(o: CheckOptions, now: () => Date = () => new Date()): Promise<EnvironmentView> {
  const checks: Record<EnvItemId, (o: CheckOptions) => Promise<EnvItemView>> = { claude: checkClaude, dsh: checkDsh, codex: checkCodex, agy: checkAgy, git: checkGit };
  const latest = o.latest ?? ((pkg: string) => latestVersion(pkg));
  const items = await Promise.all(
    ORDER.map(async (id) => {
      const pkg = NPM_PACKAGES[id];
      const it = await checks[id](o);
      const sourced = id === "claude" || id === "codex" || id === "agy" ? await withSources(it, o) : null;
      if (sourced) return sourced;
      if (id === "agy") {
        // winget's agy: updated by winget; its 最新 from Google's manifest (the sources' official). Another installer: as found.
        const plan = agyWingetPlan(it.path, o.env);
        const newest = it.version && o.sources?.agy ? ((await o.sources.agy().catch(() => null))?.official?.version ?? null) : null;
        return { ...it, latest: it.version ? newest : null, updater: it.version ? (plan?.how ?? null) : null };
      }
      // Asked only for what is installed (nothing to compare otherwise).
      const newest = pkg && it.version ? await latest(pkg) : null;
      return { ...it, latest: it.version ? newest : null, updater: it.version ? (updatePlan(id, it.path, o.env)?.how ?? null) : null };
    }),
  );
  return { checkedAt: now().toISOString(), items };
}

/**
 * The Claude Code version an installed Studio's SDK was built with (its portable layout keeps the SDK's package.json:
 * resources/app/node_modules/@anthropic-ai/claude-agent-sdk), as Studio's own 设置 → 模型 compares against; null when
 * there is no Studio or it cannot be read.
 */
export function studioSdkClaudeCodeVersion(studioDir: string | null | undefined): string | null {
  if (!studioDir) return null;
  try {
    const pkg = JSON.parse(readFileSync(join(studioDir, "resources", "app", "node_modules", "@anthropic-ai", "claude-agent-sdk", "package.json"), "utf8")) as { claudeCodeVersion?: unknown };
    return typeof pkg.claudeCodeVersion === "string" ? pkg.claudeCodeVersion : null;
  } catch {
    return null;
  }
}

/** The last check, kept until 重新检测; two asks at once share one check. */
export class EnvironmentChecker {
  private last: EnvironmentView | null = null;
  private pending: Promise<EnvironmentView> | null = null;

  constructor(private readonly options: () => CheckOptions) {}

  check(fresh = false): Promise<EnvironmentView> {
    if (this.pending) return this.pending;
    if (this.last && !fresh) return Promise.resolve(this.last);
    this.pending = checkEnvironment(this.options()).then(
      (v) => {
        this.last = v;
        this.pending = null;
        return v;
      },
      (err: unknown) => {
        this.pending = null;
        throw err;
      },
    );
    return this.pending;
  }
}
