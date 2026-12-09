import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

// Which project a folder belongs to, for 审批规则: the worktrees of one repository share their rules (the user, 2026-12-09:
// 「共用一份」), another clone does not, and a folder outside git is its own. Read from the files git keeps rather than
// by running git: this is asked at every approval.

/**
 * A network share (`\\host\share`, `//host`), a `\\?\`, `\\.\` or `\??\` path (NT's own names: `\??\UNC\host\s` is a
 * share too, the re-review of 2026-12-09), or a device name (CON, NUL, COM1…): looking at it on disk would already reach
 * out (Windows sends the person's NTLM credentials to the host) before anyone saw the card (the review of 2026-12-09).
 * Paths a model wrote are checked with this before any fs call; what it catches is asked.
 */
export function remotePath(path: string): boolean {
  const p = path.trim().replace(/\\/g, "/");
  if (/^\/\//.test(p) || /^\/[?.]+\//.test(p)) return true;
  return p.split("/").some((part) => /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\.[^/]*)?$/i.test(part.replace(/[ .]+$/, "")));
}

/** A path to compare: real (links followed), forward slashes, lower case on Windows; null when it is not there. */
export function realKey(path: string): string | null {
  if (remotePath(path)) return null;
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

/**
 * "git:<common dir>" or "dir:<folder>"; null for a folder that is not there. Only the folder itself is looked at, never
 * the ones above it (the review of 2026-12-09: a home folder that is a dotfiles repository would make one project of
 * everything under it): a Studio project that is a subfolder of a repository is a folder of its own.
 */
export function projectKey(folder: string): string | null {
  const real = realKey(folder);
  if (!real) return null;
  const common = commonDirAt(real);
  return common ? `git:${common}` : `dir:${real}`;
}

/**
 * `path` is in the project: in the folder, or in a checkout of the repository that git itself shows belongs to it (its
 * main checkout, and the worktrees its common dir lists whose .git file points back).
 */
export function inProject(path: string, key: string): boolean {
  const real = realKey(path);
  if (!real) return false;
  if (key.startsWith("dir:")) return within(real, key.slice(4));
  return checkouts(key.slice(4)).some((root) => within(real, root));
}

/** The folders of a repository's checkouts, from its common dir (realKey form), each confirmed from its side. */
function checkouts(common: string): string[] {
  const found: string[] = [];
  if (basename(common) === ".git") found.push(dirname(common));
  try {
    for (const name of readdirSync(join(common, "worktrees"))) {
      const back = readFileSync(join(common, "worktrees", name, "gitdir"), "utf8").trim();
      if (remotePath(back) || !isAbsolute(back)) continue;
      found.push(dirname(back));
    }
  } catch {
    // No worktrees.
  }
  return found.map(realKey).filter((root): root is string => !!root && commonDirAt(root) === common);
}

/** The name people know a project by: its main checkout's folder. */
export function projectLabel(key: string): string {
  const path = key.slice(4);
  return basename(path) === ".git" ? basename(dirname(path)) : basename(path) || path;
}

/**
 * The repository `dir` is a checkout of (its common dir), or null. A .git file counts only for a worktree the
 * repository knows (its gitdir file points back to this .git file): a submodule, or a .git file written to claim
 * another repository, is no repository here, and the folder is a folder of its own.
 */
function commonDirAt(dir: string): string | null {
  const git = join(dir, ".git");
  try {
    if (!existsSync(git)) return null;
    if (statSync(git).isDirectory()) return existsSync(join(git, "HEAD")) ? realKey(git) : null;
    const at = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(git, "utf8"))?.[1];
    if (!at || remotePath(at)) return null;
    const own = isAbsolute(at) ? at : resolve(dir, at);
    const commonFile = join(own, "commondir");
    if (!existsSync(commonFile)) return null;
    const back = readFileSync(join(own, "gitdir"), "utf8").trim();
    const common = readFileSync(commonFile, "utf8").trim();
    if (remotePath(back) || remotePath(common)) return null;
    if (realKey(isAbsolute(back) ? back : resolve(own, back)) !== realKey(git)) return null;
    return realKey(resolve(own, common));
  } catch {
    return null;
  }
}
