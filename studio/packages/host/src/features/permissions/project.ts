import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

// Which project a folder belongs to, for 审批规则: the worktrees of one repository share their rules (the user, 2026-12-09:
// 「共用一份」), another clone does not, and a folder outside git is its own. Read from the files git keeps rather than
// by running git: this is asked at every approval.

/** A path to compare: real (links followed), forward slashes, lower case on Windows; null when it is not there. */
export function realKey(path: string): string | null {
  try {
    return pathKey(realpathSync.native(path));
  } catch {
    return null;
  }
}

export function pathKey(path: string): string {
  const p = path.replace(/\\/g, "/").replace(/(?<=[^/:])\/+$/, "");
  return process.platform === "win32" ? p.toLowerCase() : p;
}

/** `path` is `folder` or in it (both from realKey / pathKey). */
export const within = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

/** "git:<common dir>" or "dir:<folder>"; null for a folder that is not there. */
export function projectKey(folder: string): string | null {
  const real = realKey(folder);
  if (!real) return null;
  for (let dir = realpathSync.native(folder); ; dir = dirname(dir)) {
    const common = commonDirAt(dir);
    if (common) return `git:${common}`;
    if (dirname(dir) === dir) return `dir:${real}`;
  }
}

/** `path` (a folder that exists) is in the project: any worktree of the repository, or the folder. */
export function inProject(path: string, key: string): boolean {
  const real = realKey(path);
  if (!real) return false;
  return key.startsWith("dir:") ? within(real, key.slice(4)) : projectKey(path) === key;
}

/** The name people know a project by: its main checkout's folder. */
export function projectLabel(key: string): string {
  const path = key.slice(4);
  return basename(path) === ".git" ? basename(dirname(path)) : basename(path) || path;
}

function commonDirAt(dir: string): string | null {
  const git = join(dir, ".git");
  try {
    if (!existsSync(git)) return null;
    if (statSync(git).isDirectory()) return existsSync(join(git, "HEAD")) ? realKey(git) : null;
    const at = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(git, "utf8"))?.[1];
    if (!at) return null;
    const own = isAbsolute(at) ? at : resolve(dir, at);
    const commonFile = join(own, "commondir");
    // A submodule: a repository of its own.
    if (!existsSync(commonFile)) return realKey(own);
    // The repository has to know this worktree too, or any folder could claim a project with a .git file of its own.
    const back = readFileSync(join(own, "gitdir"), "utf8").trim();
    if (realKey(isAbsolute(back) ? back : resolve(own, back)) !== realKey(git)) return null;
    return realKey(resolve(own, readFileSync(commonFile, "utf8").trim()));
  } catch {
    return null;
  }
}
