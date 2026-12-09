import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { whileHeld } from "./rename.js";

// Small JSON files several AMO programs read: written whole to a temp file and renamed over, so a reader never sees
// half of one.

function parseJson<T>(text: string | null): T | null {
  try {
    return text === null ? null : (JSON.parse(text.replace(/^\uFEFF/, "")) as T);
  } catch {
    return null;
  }
}

export function readJsonFile<T>(file: string): T | null {
  try {
    return existsSync(file) ? parseJson<T>(readFileSync(file, "utf8")) : null;
  } catch {
    return null;
  }
}

/**
 * Writes `file` whole: a temp file renamed over it, tried again for up to a second while another program has it open
 * (whileHeld), then the error as it is, `file` untouched and the temp file gone. `text` is asked before every try; the
 * temp file is written again only when it changed (a fresh one is what an antivirus opens next).
 */
export function writeFileWhole(file: string, text: string | (() => string)): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  let written: string | null = null;
  try {
    whileHeld(file, () => {
      const now = typeof text === "string" ? text : text();
      if (now !== written) {
        writeFileSync(tmp, now);
        written = now;
      }
      renameSync(tmp, file);
    });
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // The temp file itself is held: the next write uses it again. What went wrong first is what is said.
    }
    throw err;
  }
}

const jsonText = (value: unknown): string => JSON.stringify(value, null, 2) + "\n";

export function writeJsonFile(file: string, value: unknown): void {
  writeFileWhole(file, jsonText(value));
}

/**
 * Read, change, write back; keys the change does not touch stay as they were (another program may own them). While the
 * file is held another program may be writing it: each try reads it again, and `change` runs again when it is different.
 */
export function updateJsonFile<T extends object>(file: string, change: (current: Partial<T>) => Partial<T>): Partial<T> {
  let seen: string | null | undefined;
  let next: Partial<T> = {};
  writeFileWhole(file, () => {
    // Read here, not with readJsonFile: a file that cannot be read now is tried again, not taken for an empty one.
    const raw = existsSync(file) ? readFileSync(file, "utf8") : null;
    if (raw !== seen) {
      seen = raw;
      const current = parseJson<Partial<T>>(raw);
      next = change(current && typeof current === "object" ? current : {});
    }
    return jsonText(next);
  });
  return next;
}
