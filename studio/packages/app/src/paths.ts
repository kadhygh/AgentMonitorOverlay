import { accessSync, constants, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

// Where Studio keeps its data. Order: AMO_STUDIO_DATA_DIR; in a build installed by AMO 平台, the data dir set there; in the portable build, the choice saved next to the exe
// (amo-studio.json), else `data/` next to the exe; in development, studio/.data. A portable copy carries its data with
// it when the whole folder is moved.

export const PORTABLE_CONFIG = "amo-studio.json";

export interface PortableConfig {
  /** Absolute, or relative to the exe's folder. */
  dataDir: string;
}

export interface DataDirInput {
  env: Record<string, string | undefined>;
  /** Installed by AMO 平台: the Studio data dir set in the platform (platformDataDir), else null. */
  platformDataDir?: string | null;
  /** The portable build's folder (the exe's); null in development. */
  portableDir: string | null;
  studioRoot: string;
}

export interface DataDirChoice {
  dataDir: string;
  source: "env" | "platform" | "config" | "portable-default" | "dev";
  /** Portable build only: where the choice is (or would be) saved. */
  configPath: string | null;
  /** Portable build without a saved choice: the first-run setup should ask. */
  firstRun: boolean;
}

export function readPortableConfig(path: string): PortableConfig | null {
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, "")) as Partial<PortableConfig>;
    return typeof raw.dataDir === "string" && raw.dataDir.trim() ? { dataDir: raw.dataDir.trim() } : null;
  } catch {
    return null;
  }
}

export function writePortableConfig(path: string, config: PortableConfig): void {
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
}

export function resolveDataDir(input: DataDirInput): DataDirChoice {
  const configPath = input.portableDir ? join(input.portableDir, PORTABLE_CONFIG) : null;
  const fromEnv = input.env.AMO_STUDIO_DATA_DIR;
  if (fromEnv) return { dataDir: resolve(fromEnv), source: "env", configPath, firstRun: false };
  if (input.platformDataDir) return { dataDir: resolve(input.platformDataDir), source: "platform", configPath, firstRun: false };
  if (!input.portableDir) return { dataDir: join(input.studioRoot, ".data"), source: "dev", configPath: null, firstRun: false };
  const saved = readPortableConfig(configPath!);
  if (saved) return { dataDir: isAbsolute(saved.dataDir) ? saved.dataDir : resolve(input.portableDir, saved.dataDir), source: "config", configPath, firstRun: false };
  return { dataDir: join(input.portableDir, "data"), source: "portable-default", configPath, firstRun: true };
}

/**
 * The data dir AMO 平台 set for Studio, for a build the platform installed (2026-10-28, the user's call): the platform
 * passes AMO_STUDIO_DATA_DIR when it opens Studio, but a Studio opened another way — pinned to the taskbar, say — has no
 * variable and would otherwise ask for a data dir and write amo-studio.json into its version folder. Only a platform-mode
 * build reads it (resources/app/package.json `amoBuild.mode`, set by package-portable.mjs --platform); the portable zip
 * keeps its own choice. The platform's settings are %APPDATA%\AMO\platform.json (AMO_HOME in tests), a file the tools
 * only read (AGENTS.md rule 1).
 */
export function platformDataDir(appDir: string, env: Record<string, string | undefined>): string | null {
  try {
    const build = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")) as { amoBuild?: { mode?: string } };
    if (build.amoBuild?.mode !== "platform") return null;
    const home = env.AMO_HOME ? resolve(env.AMO_HOME) : join(env.APPDATA ?? "", "AMO");
    const settings = JSON.parse(readFileSync(join(home, "platform.json"), "utf8").replace(/^﻿/, "")) as { studioDataDir?: unknown };
    return typeof settings.studioDataDir === "string" && settings.studioDataDir.trim() ? settings.studioDataDir.trim() : null;
  } catch {
    return null;
  }
}

/** A data dir the person picked: absolute, writable (created if missing). Saved relative when inside the portable folder. */
export function acceptDataDir(choice: string, portableDir: string): { dataDir: string; saved: string } {
  const dataDir = resolve(portableDir, choice.trim());
  mkdirSync(dataDir, { recursive: true });
  accessSync(dataDir, constants.W_OK);
  const rel = relative(portableDir, dataDir);
  const inside = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  return { dataDir, saved: inside ? rel : dataDir };
}

/**
 * Where a running Studio says its data dir is (2026-11-05, 中转's 在 Studio 里打开; plans/done/relay-round-2026-11-05.md):
 * %APPDATA%\AMO Studio\running.json (AMO_STUDIO_HOME moves it), {pid, exe, dataDir}, written once the Host is up and
 * removed at quit, like 中转's and 便签's running.json. Only the path: host.json and host-token stay in the data dir, which
 * is this Windows user's. /api/health stays without it (open, numbers only — 2026-10-28). In test mode only with
 * AMO_STUDIO_HOME set, so a test Studio never points this machine's tools at its temp data.
 */
export function studioRunningFile(env: Record<string, string | undefined>): string | null {
  if (env.AMO_STUDIO_HOME) return join(resolve(env.AMO_STUDIO_HOME), "running.json");
  if (env.AMO_STUDIO_TEST === "1" || !env.APPDATA) return null;
  return join(env.APPDATA, "AMO Studio", "running.json");
}

export function writeStudioRunning(env: Record<string, string | undefined>, info: { pid: number; exe: string; dataDir: string }): void {
  const file = studioRunningFile(env);
  if (!file) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ ...info, startedAt: new Date().toISOString() }, null, 2)}\n`);
  } catch {
    // 在 Studio 里打开 then finds Studio only by AMO_STUDIO_DATA_DIR or the platform's data dir
  }
}

/** Removed only when it is still this process's (another Studio may have started since). */
export function removeStudioRunning(env: Record<string, string | undefined>, pid: number): void {
  const file = studioRunningFile(env);
  if (!file) return;
  try {
    if ((JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown }).pid === pid) rmSync(file, { force: true });
  } catch {
    // not there
  }
}

/**
 * The first-run setup's throwaway profiles (setup.ts SETUP_TEMP_PROFILE, `amo-studio-setup-<pid>`) that can go: those
 * whose process is gone. 2026-12-03 (R3-7, e2e in parallel): every start used to remove all of them, so a Studio starting
 * while another was in its first-run setup (another test worker's portable.spec.ts) took that one's profile from under it.
 */
export function staleSetupProfiles(names: readonly string[], isAlive: (pid: number) => boolean): string[] {
  return names.filter((name) => {
    const m = /^amo-studio-setup-(\d+)$/.exec(name);
    return !!m && !isAlive(Number(m[1]));
  });
}
