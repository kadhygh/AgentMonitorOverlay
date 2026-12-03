import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TurnDecode } from "@amo-studio/protocol";

// A Gemini turn's output speed (2026-12-03, the user: token速度计算针对agy更新一下). ACP gives no timing and agy streams a
// reply in one or two chunks, so the chunk-timed estimate of 11-25 read 248–2830 tok/s and was taken out on 12-01. agy
// keeps its own record of each model call in the conversation's SQLite file, <.gemini>/antigravity-cli/conversations/
// <conversation>.db, table gen_metadata, one row per call (idx 0, 1, …), `data` a protobuf. Read on this machine
// (2099 calls with output, agy 1.5.16–1.5.23, Gemini 4 Neon and 3.5 Flash Lite), fields by number, their meaning from
// how they behave — agy documents none of it:
//   1.4.3   the call's output tokens (1.4.9 the thinking in it + 1.4.10 the text = 1.4.3)
//   1.11    a Duration { 1: seconds, 2: nanos }: 4–10 s whatever the length — the wait until the first streamed chunk
//   1.12    a Duration: grows with the output, ~100 tok/s on long replies (20220 tokens in 189.8 s, 17863 in 170.1 s,
//           12793 in 130.8 s, 5383 in 48.9 s) and near 0 on short ones, which come in one chunk — first chunk to last
// So the speed is the turn's output over (1.11 + 1.12) of its calls (TurnDecode basis "agy"): from each call's request
// to its last chunk, the wait for the first token in it, as Claude's subagents' "request" measure. Not the
// generation-only speed of Claude's and DSH's main sessions (1.12 alone is not it: a reply in one chunk has its tokens
// before 1.12 starts). The turn's calls are the rows added after the last one before it was sent.

/** One model call agy recorded: its output tokens and its time from the request to the last chunk. */
export interface AgyCall {
  output: number;
  ms: number;
}

type Fields = Map<number, Array<number | Uint8Array>>;

/** A protobuf message's fields by number (varints as numbers, length-delimited as bytes); null when it is not one. */
function fields(b: Uint8Array): Fields | null {
  const out: Fields = new Map();
  let i = 0;
  const varint = (): number | null => {
    let v = 0;
    let mul = 1;
    for (let n = 0; n < 10; n++) {
      if (i >= b.length) return null;
      const x = b[i++]!;
      v += (x & 0x7f) * mul;
      mul *= 128;
      if (x < 0x80) return v;
    }
    return null;
  };
  while (i < b.length) {
    const key = varint();
    if (key === null) return null;
    const n = Math.floor(key / 8);
    const wire = key % 8;
    if (n === 0) return null;
    let value: number | Uint8Array;
    if (wire === 0) {
      const v = varint();
      if (v === null) return null;
      value = v;
    } else if (wire === 2) {
      const len = varint();
      if (len === null || i + len > b.length) return null;
      value = b.subarray(i, i + len);
      i += len;
    } else if (wire === 1 || wire === 5) {
      const len = wire === 1 ? 8 : 4;
      if (i + len > b.length) return null;
      i += len;
      continue;
    } else return null;
    const list = out.get(n);
    if (list) list.push(value);
    else out.set(n, [value]);
  }
  return out;
}

const message = (f: Fields | null, n: number): Fields | null => {
  const v = f?.get(n)?.[0];
  return v instanceof Uint8Array ? fields(v) : null;
};
const number = (f: Fields | null, n: number): number | null => {
  const v = f?.get(n)?.[0];
  return typeof v === "number" ? v : null;
};
const durationMs = (f: Fields | null): number => (f ? (number(f, 1) ?? 0) * 1000 + (number(f, 2) ?? 0) / 1e6 : 0);

/** A gen_metadata row's call; null when the row has no output tokens or no times (or is not what agy writes). */
export function agyCall(data: Uint8Array): AgyCall | null {
  const call = message(fields(data), 1);
  const output = number(message(call, 4), 3);
  const ms = durationMs(message(call, 11)) + durationMs(message(call, 12));
  return output && output > 0 && ms > 0 ? { output, ms } : null;
}

/** The turn's speed from its calls: output over their time (basis "agy"); null below 300 ms or without tokens. */
export function agyDecode(calls: readonly AgyCall[]): TurnDecode | null {
  const tokens = calls.reduce((n, c) => n + c.output, 0);
  const ms = Math.round(calls.reduce((n, c) => n + c.ms, 0));
  return tokens > 0 && ms >= 300 ? { ms, tokens, basis: "agy" } : null;
}

/** The conversation's record: `<.gemini>/antigravity-cli/conversations/<id>.db`. */
export function conversationDb(geminiDir: string, conversation: string): string {
  return join(geminiDir, "antigravity-cli", "conversations", `${conversation}.db`);
}

function withDb<T>(file: string, fallback: T, read: (db: DatabaseSync) => T): T {
  if (!existsSync(file)) return fallback;
  let db: DatabaseSync | null = null;
  try {
    // agy writes it as the turn goes: read-only, and a lock agy holds is waited for briefly only.
    db = new DatabaseSync(file, { readOnly: true, timeout: 200 });
    return read(db);
  } catch {
    return fallback;
  } finally {
    db?.close();
  }
}

/** The last call recorded so far (its idx), -1 when none: a turn's calls are the ones after it. */
export function lastCall(file: string): number {
  return withDb(file, -1, (db) => {
    const row = db.prepare("SELECT max(idx) AS last FROM gen_metadata").get() as { last: number | null } | undefined;
    return typeof row?.last === "number" ? row.last : -1;
  });
}

/** The calls recorded after `after` (lastCall's idx), in order. */
export function callsAfter(file: string, after: number): AgyCall[] {
  return withDb(file, [], (db) =>
    (db.prepare("SELECT data FROM gen_metadata WHERE idx > ? ORDER BY idx").all(after) as Array<{ data: Uint8Array }>).flatMap((r) => {
      const c = r.data ? agyCall(r.data) : null;
      return c ? [c] : [];
    }),
  );
}
