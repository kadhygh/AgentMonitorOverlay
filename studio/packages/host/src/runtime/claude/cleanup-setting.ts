import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ClaudeCleanup } from "@amo-studio/protocol";

// `cleanupPeriodDays` of Claude Code's settings.json (R4-19, 2026-12-08). The file is the person's: only this one value is
// changed in its text, so the other keys, their order and the indentation stay, and a copy is made first. A file that
// cannot be read as JSON is never written.

const NAME = "cleanupPeriodDays";
const BOM = String.fromCharCode(0xfeff);
/** The copy beside it: the file as it was before Studio's last change. */
export const CLEANUP_BACKUP = "settings.json.amo-backup";

function parse(text: string): Record<string, unknown> {
  const v: unknown = JSON.parse(text.startsWith(BOM) ? text.slice(1) : text);
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not an object");
  return v as Record<string, unknown>;
}

export function readClaudeCleanup(dir: string): ClaudeCleanup {
  const file = join(dir, "settings.json");
  if (!existsSync(file)) return { file, days: null };
  try {
    const v = parse(readFileSync(file, "utf8"))[NAME];
    if (v === undefined) return { file, days: null };
    if (typeof v === "number") return { file, days: v };
    return { file, days: null, problem: `里面的 ${NAME} 不是数字` };
  } catch {
    return { file, days: null, problem: "读不懂这个文件（不是正确的 JSON）" };
  }
}

/** `text` (a JSON object) with the key set; everything else as it was. Throws when that cannot be done. */
export function withCleanupDays(text: string, days: number): string {
  const before = parse(text);
  const open = text.indexOf("{");
  let depth = 0;
  let close = -1;
  // The top-level value of the key: the last one, as JSON reads it.
  let value: [number, number] | null = null;
  let from = -1;
  for (let i = open; i < text.length && close < 0; i++) {
    const c = text[i]!;
    if (c === '"') {
      const start = i;
      for (i++; text[i] !== '"'; i++) if (text.charCodeAt(i) === 92) i++;
      if (depth !== 1 || from >= 0) continue;
      let colon = i + 1;
      while (/\s/.test(text[colon] ?? "")) colon++;
      if (text[colon] === ":" && JSON.parse(text.slice(start, i + 1)) === NAME) {
        from = colon + 1;
        while (/\s/.test(text[from]!)) from++;
        i = from - 1;
      }
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]" || c === ",") {
      if (depth === 1 && from >= 0) {
        value = [from, from + text.slice(from, i).trimEnd().length];
        from = -1;
      }
      if (c !== ",") depth--;
      if (depth === 0) close = i;
    }
  }
  let next: string;
  if (value) next = text.slice(0, value[0]) + String(days) + text.slice(value[1]);
  else {
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const body = text.slice(open + 1, close).trimEnd();
    // As the first key is set off: on its own line with that indentation, or on the one line.
    const gap = body ? (/^\s*/.exec(text.slice(open + 1))?.[0] ?? "") : `${eol}  `;
    next = text.slice(0, open + 1) + body + (body ? `,${gap || " "}` : gap) + `"${NAME}": ${days}` + (body ? text.slice(open + 1 + body.length) : eol + text.slice(close));
  }
  if (!isDeepStrictEqual(parse(next), { ...before, [NAME]: days })) throw new Error("the change did not come out right");
  return next;
}

/** Writes the days into the config dir's settings.json; nothing when it says so already. */
export function writeClaudeCleanup(dir: string, days: number): void {
  const link = join(dir, "settings.json");
  if (!existsSync(link)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(link, `{\n  "${NAME}": ${days}\n}\n`, { flag: "wx" });
    return;
  }
  // The file itself when settings.json is a link (dotfiles): a rename would put a plain file in the link's place.
  const file = realpathSync(link);
  const text = readFileSync(file, "utf8");
  if (parse(text)[NAME] === days) return;
  const next = withCleanupDays(text, days);
  copyFileSync(file, join(dir, CLEANUP_BACKUP));
  const temp = join(dirname(file), `settings.json.amo-${process.pid}.tmp`);
  try {
    writeFileSync(temp, next);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}
