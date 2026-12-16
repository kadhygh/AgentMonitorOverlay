import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

// @amo-studio/locate: where AMO looks for the programs it runs on — Claude Code, the DeepSeek Harness desktop app, Codex,
// the Antigravity CLI, git. File checks, nothing started (but for the registry lookup of the DSH app, dshRegisteredDirs). Moved out of the Host (2026-10-28) so AMO 平台's 环境 page looks in exactly the
// places Studio does without pulling in the Host and its SDKs; the Host imports these and behaves as before. Starting the
// programs (for `--version`) stays with each side: the Host asks synchronously, the platform asynchronously with a timeout.

type Env = Record<string, string | undefined>;

/** The first of `names` in PATH order (in each folder in the order given), as a terminal would find the command. */
export function firstOnPath(names: readonly string[], env: Env = process.env): string | null {
  const path = env.PATH ?? env.Path ?? "";
  for (const dir of path.split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const exe = join(dir, name);
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}

/** The first version-looking part of a program's `--version` ("2.1.309 (Claude Code)" → "2.1.309"), or null. */
export function versionIn(text: string): string | null {
  return /\d+\.\d+\.\d+/.exec(text)?.[0] ?? null;
}

/** Whether `a` is an older version than `b` (dotted numbers). */
export function olderVersion(a: string, b: string): boolean {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0;
  }
  return false;
}

// ---- Claude Code ------------------------------------------------------------------------------------------------

/**
 * The person's own Claude Code, the first `claude` on PATH (native install `claude.exe`, or npm's `claude.cmd`), for
 * 设置 → 维护: it updates itself and may be newer than the SDK's. Null when there is none.
 */
export function claudeOnPath(env: Env = process.env): string | null {
  return firstOnPath(["claude.exe", "claude.cmd"], env);
}

/**
 * The exes of the person's own Claude Code that exist, in the order to try them: `claude` on PATH, else where its
 * installers put it (a program's PATH is the one it started with, so a Claude Code installed since is found there too).
 * npm's `claude.cmd` cannot be started without a shell; the native exe it wraps stands in for it. The first that starts
 * and says its version is the one (a broken install on PATH must not hide a good one).
 */
export function claudeCodeCandidates(env: Env = process.env): string[] {
  const home = env.USERPROFILE ?? homedir();
  const npm = env.APPDATA ? join(env.APPDATA, "npm") : null;
  const found: string[] = [];
  for (const exe of [claudeOnPath(env), join(home, ".local", "bin", "claude.exe"), npm && join(npm, "claude.cmd")]) {
    if (!exe || !existsSync(exe)) continue;
    const native = exe.toLowerCase().endsWith(".cmd") ? join(dirname(exe), "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe") : exe;
    if (existsSync(native)) found.push(native);
  }
  return found;
}

// ---- DeepSeek Harness desktop app -------------------------------------------------------------------------------

/** The app's exe in its folder. */
export const DSH_DESKTOP_EXE = "DeepSeek Harness.exe";
/** Its own command line, as its resources/runtime/cli/bin/dsh.cmd runs it: the app's Electron as Node on this script. */
export const DSH_DESKTOP_CLI = ["resources", "app.asar", "dsh", "node_modules", "@deepseek-ai", "dsh-desktop-host", "lib", "cli.js"] as const;
export const DSH_DESKTOP_ARGS = ["--expose-internals"] as const;

/** Where the desktop app installs (per user); AMO_STUDIO_DSH_DESKTOP points elsewhere ("" = none). */
export function dshDesktopDir(env: Env = process.env): string | null {
  if (env.AMO_STUDIO_DSH_DESKTOP !== undefined) return env.AMO_STUDIO_DSH_DESKTOP || null;
  return env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "Programs", "DeepSeek Harness") : null;
}

/** The uninstall entries Windows keeps (per user, per machine, 32-bit per machine). */
const UNINSTALL_KEYS = ["HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*", "HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*", "HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*"];
const REGISTRY_FRESH_MS = 60_000;
let registered: { at: number; dirs: string[] } | null = null;

/**
 * Where Windows says the desktop app is installed (2026-11-02, the user: its installer lets a person pick another
 * folder): the InstallLocation (else the DisplayIcon's folder) of each uninstall entry named 「DeepSeek Harness …」.
 * Through PowerShell, which prints UTF-8 (reg.exe prints the console's code page, which garbles a Chinese folder name);
 * the one place here that starts a program, so it is asked only when the usual folder has no app, and kept a minute.
 * AMO_STUDIO_DSH_REGISTRY=0 leaves it out (the tests' pretend machines).
 */
export function dshRegisteredDirs(env: Env = process.env): string[] {
  if (process.platform !== "win32" || env.AMO_STUDIO_DSH_REGISTRY === "0") return [];
  if (registered && Date.now() - registered.at < REGISTRY_FRESH_MS) return registered.dirs;
  const script =
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; " +
    `Get-ItemProperty ${UNINSTALL_KEYS.map((k) => `'${k}'`).join(", ")} -ErrorAction SilentlyContinue | ` +
    "Where-Object { $_.DisplayName -like 'DeepSeek Harness*' } | " +
    "ForEach-Object { if ($_.InstallLocation) { $_.InstallLocation } elseif ($_.DisplayIcon) { Split-Path (($_.DisplayIcon -replace ',\\d+$', '') -replace '\"', '') } }";
  let dirs: string[] = [];
  try {
    const shell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const out = execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true, timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] });
    dirs = [...new Set(out.split(/\r?\n/).map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean))];
  } catch {
    dirs = [];
  }
  registered = { at: Date.now(), dirs };
  return dirs;
}

/** The desktop app found, and where: AMO_STUDIO_DSH_DESKTOP, the folder the person chose, the usual one, or the registry's. */
export interface DshDesktopFound {
  dir: string;
  exe: string;
  cli: string;
  from: "env" | "chosen" | "default" | "registry";
}

/**
 * The installed desktop app (2026-11-02), the first place that has it: the folder the person chose in Studio's 设置
 * (`chosen`); then AMO_STUDIO_DSH_DESKTOP alone when it is set ("" = nowhere: the tests' Studios); else the usual folder
 * and the folders the registry names.
 */
export function locateDshDesktop(env: Env = process.env, chosen?: string | null, registry: (env: Env) => string[] = dshRegisteredDirs): DshDesktopFound | null {
  const mine = chosen ? dshDesktopIn(chosen) : null;
  if (mine && chosen) return { dir: chosen, ...mine, from: "chosen" };
  if (env.AMO_STUDIO_DSH_DESKTOP !== undefined) {
    const dir = env.AMO_STUDIO_DSH_DESKTOP;
    const app = dir ? dshDesktopIn(dir) : null;
    return app && dir ? { dir, ...app, from: "env" } : null;
  }
  const usual = dshDesktopDir(env);
  const app = usual ? dshDesktopIn(usual) : null;
  if (app && usual) return { dir: usual, ...app, from: "default" };
  for (const dir of registry(env)) {
    const app = dshDesktopIn(dir);
    if (app) return { dir, ...app, from: "registry" };
  }
  return null;
}

/**
 * The app in `dir` when it is installed there: its exe and the CLI inside app.asar (which only Electron can read, so the
 * exe and the archive are what can be checked). Null when either is missing.
 */
export function dshDesktopIn(dir: string): { exe: string; cli: string } | null {
  const exe = join(dir, DSH_DESKTOP_EXE);
  if (!existsSync(exe) || !archiveExists(join(dir, "resources", "app.asar"))) return null;
  return { exe, cli: join(dir, ...DSH_DESKTOP_CLI) };
}

/**
 * Whether an .asar is there, asked as about any file (R6-27, 2026-12-16). Studio's Host and AMO 平台 run on Electron, whose
 * fs opens an archive it is asked about and keeps it open until the process ends: looking for the DSH app held its
 * app.asar, and its updater, which renames the folder, was refused for weeks. noAsar turns that off for this one
 * synchronous call, so nothing else runs meanwhile; on plain Node it is a property nobody reads. Never pass a path inside
 * the archive (`cli`) to fs here — that opens it the same way; as an argument to the app's own exe it is fine.
 */
function archiveExists(path: string): boolean {
  const proc = process as { noAsar?: boolean };
  const before = proc.noAsar;
  proc.noAsar = true;
  try {
    return existsSync(path);
  } finally {
    proc.noAsar = before;
  }
}

// ---- Codex, git -------------------------------------------------------------------------------------------------

/** The person's own `codex`, the first on PATH, as their terminal finds it (not the copy the Codex desktop app bundles). */
export function codexOnPath(env: Env = process.env): string | null {
  return firstOnPath(["codex.exe", "codex.cmd"], env);
}

// ---- Antigravity CLI (agy, Gemini; plans/agy.md) -----------------------------------------------------------------

/** Where Google's own installer (install.ps1) puts agy, and so where AMO 平台 installs it too (2026-11-24). */
export function agyInstallDir(env: Env = process.env): string | null {
  return env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "agy", "bin") : null;
}

/**
 * The agy.exe files that exist, in the order to try them (2026-11-24): AMO_STUDIO_AGY, `agy` on PATH, where Google's
 * installer and AMO 平台 put it (%LOCALAPPDATA%\agy\bin), and where winget installs it (its own package folder; the
 * `agy` alias it adds is a link in WinGet\Links, on PATH only in shells started after the install).
 */
export function agyCandidates(env: Env = process.env): string[] {
  const found: string[] = [];
  const add = (p: string | null | undefined) => {
    if (p && existsSync(p) && !found.some((f) => f.toLowerCase() === p.toLowerCase())) found.push(p);
  };
  add(env.AMO_STUDIO_AGY?.trim());
  add(firstOnPath(["agy.exe"], env));
  const dir = agyInstallDir(env);
  if (dir) add(join(dir, "agy.exe"));
  if (env.LOCALAPPDATA) {
    add(join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", "agy.exe"));
    add(join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Packages", "Google.AntigravityCLI_Microsoft.Winget.Source_8wekyb3d8bbwe", "agy.exe"));
  }
  return found;
}

/** `git` as Studio runs it (execFile, no shell): git.exe on PATH. */
export function gitOnPath(env: Env = process.env): string | null {
  return firstOnPath(["git.exe"], env);
}
