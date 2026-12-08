// HANDOFF.md is read by every new session, so it is held to a size (2026-12-08, R4-33; plans/architecture-review.md,
// suggestion 6). It was 8.4 KB when it was cut back on 11-06 with 10 KB as the aim, and 24 KB a month later: rows of
// 「还开着的事」 had grown into accounts of what was done when. A row says where the thing stands and whom it waits
// for, in two sentences at most; the rest belongs in its plan. What a row said before is in git and docs/history/.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const file = join(dirname(fileURLToPath(import.meta.url)), "..", "HANDOFF.md");
const text = readFileSync(file, "utf8");

/** Bytes of the whole file: what a session pays to read it. */
const MAX_BYTES = 12 * 1024;
/** Characters of one line: a table row is one line, so this is what keeps a row to a state and a pointer. */
const MAX_LINE = 600;

describe("HANDOFF.md 的大小", () => {
  it(`整份不超过 ${MAX_BYTES / 1024} KB`, () => {
    const bytes = Buffer.byteLength(text, "utf8");
    expect(bytes, `HANDOFF.md 现在 ${bytes} 字节。每件事只写现在的状态和下一步等谁，经过写进它的方案；做完的事删掉那一行。`).toBeLessThanOrEqual(MAX_BYTES);
  });

  it(`一行不超过 ${MAX_LINE} 字符`, () => {
    const long = text.split(/\r?\n/).flatMap((line, i) => (line.length > MAX_LINE ? [`第 ${i + 1} 行 ${line.length} 字符：${line.slice(0, 40)}…`] : []));
    expect(long, `\n${long.join("\n")}\n这几行太长：留两句（状态、等谁），其余挪进方案并在这里指过去。\n`).toEqual([]);
  });
});
