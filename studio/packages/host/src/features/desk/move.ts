import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, isAbsolute } from "node:path";
import { HostError } from "../../core/shared.js";

// 工作台搬家 (R3-1, 2026-12-02, plans/desk.md; the user: 默认用 amo 的 data 文件夹，但是可以设置成别的): the whole folder,
// its .git history with it, to where the person picked. Nothing is lost on the way: the folder is first renamed beside
// itself (which also tells a folder some program holds — on Windows a directory that is a process's working directory,
// or has a file open, cannot be renamed), then renamed to its new place, or — onto another drive (EXDEV) — copied there
// and the original removed only once the copy is whole. Anything that fails before that puts it back as it was.

/** Whether a folder is a 工作台 already: set up (its git and its rules). */
export const isDesk = (folder: string): boolean => existsSync(join(folder, ".git")) && existsSync(join(folder, "AGENTS.md"));

/** Whether `inner` is `outer` or inside it (Windows: any case). */
export function within(inner: string, outer: string): boolean {
  const rel = relative(resolve(outer).toLowerCase(), resolve(inner).toLowerCase());
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

const code = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code;
const busy = (err: unknown) => ["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(code(err) ?? "");

/** The file operations a move uses; tests put failures in. */
export interface MoveFs {
  rename(from: string, to: string): void;
  copy(from: string, to: string): void;
  remove(path: string): void;
}
export const realFs: MoveFs = {
  rename: (from, to) => renameSync(from, to),
  copy: (from, to) => cpSync(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true }),
  remove: (path) => rmSync(path, { recursive: true, force: true, maxRetries: 3 }),
};

/**
 * How long a held folder is tried before the person is told. Windows still holds the working folder of a process a few
 * ms after its exit was told and its pid is gone (12-08: 11 of 50 stopped services, 1–4 ms; longer is not ruled out on a
 * busy computer): the services and sessions AMO itself had just stopped were then called another program.
 */
const HELD_MS = 2_000;

/**
 * Moves `from` (a folder) to `to`, which is not there or an empty folder. Answers where a copy of the original was left
 * when it could not be removed after a copy across drives (null: nothing left). Throws a HostError saying what to do;
 * the folder is then where it was, whole.
 */
export async function moveFolder(from: string, to: string, fs: MoveFs = realFs): Promise<{ leftover: string | null }> {
  const staged = `${from}.amo-moving`;
  if (existsSync(staged)) throw new HostError("conflict", `${staged} 已经在了（上一次搬家没走完？）：看一眼里面，没用就删掉再搬`);
  for (const until = Date.now() + HELD_MS; ; ) {
    try {
      fs.rename(from, staged);
      break;
    } catch (err) {
      if (busy(err) && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 50));
        continue;
      }
      if (busy(err)) throw new HostError("conflict", `工作台文件夹正被别的程序占着（资源管理器、编辑器、终端里开着它，或者里面有文件开着）：关掉后再搬。什么都没动。（${code(err)}）`);
      throw new HostError("internal", `搬不动工作台文件夹：${String(err)}。什么都没动。`);
    }
  }
  const hadTarget = existsSync(to);
  let copied = false;
  try {
    mkdirSync(dirname(to), { recursive: true });
    if (hadTarget) rmdirSync(to);
    try {
      fs.rename(staged, to);
      return { leftover: null };
    } catch (err) {
      if (code(err) !== "EXDEV") throw err;
    }
    copied = true;
    fs.copy(staged, to);
  } catch (err) {
    // Back as it was: the half-made copy goes, the original comes back under its name.
    try {
      if (copied && existsSync(to)) fs.remove(to);
      if (hadTarget && !existsSync(to)) mkdirSync(to, { recursive: true });
      fs.rename(staged, from);
    } catch (back) {
      throw new HostError("internal", `搬到 ${to} 失败（${String(err)}），放回原处也失败了（${String(back)}）：工作台的文件都在 ${staged}，把它改回 ${from} 就好`);
    }
    throw new HostError("internal", `搬到 ${to} 失败：${String(err)}。工作台留在原处，什么都没丢。`);
  }
  // A whole copy is there: the original goes (when it will not, it stays beside, and the person is told).
  try {
    fs.remove(staged);
    return { leftover: existsSync(staged) ? staged : null };
  } catch {
    return { leftover: staged };
  }
}

/** Why the folder cannot be moved to `to`; null when it can (not there, or an empty folder). */
export function targetProblem(to: string): string | null {
  if (!existsSync(to)) return null;
  if (!statSync(to).isDirectory()) return `${to} 是一个文件，不是文件夹`;
  if (readdirSync(to).length) return `${to} 里已经有别的文件：换一个空文件夹，或者选一个已有的工作台文件夹`;
  return null;
}
