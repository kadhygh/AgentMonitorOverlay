import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, rmdirSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

// An added account's own dir, linked to the person's default one (Claude 多账号 2026-11-03, agy 多账号 2026-12-01): the
// parts that must stay one (conversation records, skills, MCP settings) are directory junctions into the default dir (no
// admin needed); a few small files are copied before each start (a file link would need admin or Developer Mode, and an
// editor that saves by renaming breaks a hard link). Paths may be nested ("antigravity-cli/conversations").

const same = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

export interface SharedParts {
  /** Dirs linked when the default dir has them. */
  dirs: readonly string[];
  /** Dirs made in the default dir first when missing, then linked. */
  always?: readonly string[];
  /** Files copied over when they differ. */
  files: readonly string[];
}

/**
 * Links `dir` to `defaultDir`: each shared dir as a junction, each shared file copied when it differs. A real dir already
 * standing where a link goes is left as it is when it holds anything (never deleted), and replaced by the link when empty.
 */
export function linkAccountDir(defaultDir: string, dir: string, parts: SharedParts): void {
  mkdirSync(dir, { recursive: true });
  const always = new Set(parts.always ?? []);
  for (const name of [...new Set([...(parts.always ?? []), ...parts.dirs])]) {
    const src = join(defaultDir, name);
    if (always.has(name)) mkdirSync(src, { recursive: true });
    if (!existsSync(src)) continue;
    const dst = join(dir, name);
    mkdirSync(dirname(dst), { recursive: true });
    let st: ReturnType<typeof lstatSync> | null = null;
    try {
      st = lstatSync(dst);
    } catch {
      st = null;
    }
    if (st?.isSymbolicLink()) {
      let target = "";
      try {
        target = readlinkSync(dst);
      } catch {
        target = "";
      }
      if (target && same(target, src)) continue;
      unlinkSync(dst);
    } else if (st?.isDirectory()) {
      if (readdirSync(dst).length) continue;
      rmdirSync(dst);
    } else if (st) {
      continue;
    }
    symlinkSync(src, dst, "junction");
  }
  for (const name of parts.files) {
    const src = join(defaultDir, name);
    if (!existsSync(src)) continue;
    const dst = join(dir, name);
    let differs = true;
    try {
      differs = !readFileSync(src).equals(readFileSync(dst));
    } catch {
      differs = true;
    }
    if (differs) {
      mkdirSync(dirname(dst), { recursive: true });
      copyFileSync(src, dst);
    }
  }
}

/** Takes every link inside `dir` away (at any depth, never following one): unlinking a junction leaves its target alone. */
function unlinkAll(dir: string): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const p = join(dir, name);
    try {
      const st = lstatSync(p);
      if (st.isSymbolicLink()) unlinkSync(p);
      else if (st.isDirectory()) unlinkAll(p);
    } catch {
      // gone already
    }
  }
}

/** Deletes an added account's dir: only one inside `root`, its links taken away first, then the rest (its own sign-in). */
export function removeAccountTree(root: string, dir: string): void {
  const rel = relative(resolve(root), resolve(dir));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return;
  if (!existsSync(dir)) return;
  unlinkAll(dir);
  rmSync(dir, { recursive: true, force: true });
}
