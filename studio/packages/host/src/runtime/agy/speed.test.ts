import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { agyCall, agyDecode, callsAfter, conversationDb, lastCall } from "./speed.js";

// A Gemini turn's speed from agy's own record of its model calls (2026-12-03). The rows are built as agy 1.5.23 writes
// them on this machine, with the fields around the ones read (strings, a fixed64, nested messages) kept in their place.

function varint(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}
const num = (f: number, n: number) => [...varint(f * 8), ...varint(n)];
const msg = (f: number, body: number[]) => [...varint(f * 8 + 2), ...varint(body.length), ...body];
const str = (f: number, s: string) => msg(f, [...Buffer.from(s)]);
const dur = (f: number, s: number, nanos: number) => msg(f, [...num(1, s), ...num(2, nanos)]);

/** A gen_metadata row: the first call of the session 481d8c3d on this machine (938 tokens, 9.41 s + 7.73 s). */
function row(output = 938, wait: [number, number] = [9, 411638900], stream: [number, number] = [7, 729204900]): Uint8Array {
  const tokens = msg(4, [...num(1, 1532), ...num(2, 16639), ...num(3, output), ...num(6, 24), ...str(7, "G5oNa7OZDOai694Pk76zoAc"), ...num(9, 592), ...num(10, 346)]);
  const call = msg(1, [...num(3, 1532), ...tokens, ...msg(9, [...num(2, 1), ...msg(10, [...num(1, 22951)])]), ...dur(11, ...wait), ...dur(12, ...stream), ...str(19, "gemini-4-neon"), ...str(21, "Gemini 4 Neon (High)")]);
  // A fixed64 (wire type 1) and a string before the call, as other rows have.
  return new Uint8Array([...str(2, "\x01\x02"), ...[0x29, 1, 2, 3, 4, 5, 6, 7, 8], ...str(4, "5f30df78-d88b-46c0-bd4b-e0609109b150"), ...call]);
}

describe("agyCall", () => {
  it("reads a call's output tokens and its time from the request to the last chunk", () => {
    const c = agyCall(row())!;
    expect(c.output).toBe(938);
    expect(c.ms).toBeCloseTo(9411.6389 + 7729.2049, 2);
  });
  it("is null for a row without output or times, and for bytes that are not a protobuf", () => {
    expect(agyCall(row(0))).toBeNull();
    expect(agyCall(row(10, [0, 0], [0, 0]))).toBeNull();
    expect(agyCall(new Uint8Array([0xff, 0xff, 0xff]))).toBeNull();
    expect(agyCall(new Uint8Array())).toBeNull();
  });
});

describe("agyDecode", () => {
  it("is the turn's output over its calls' time, basis agy", () => {
    expect(agyDecode([{ output: 300, ms: 3000 }, { output: 900, ms: 7000 }])).toEqual({ ms: 10000, tokens: 1200, basis: "agy" });
  });
  it("is null without tokens or below 300 ms", () => {
    expect(agyDecode([])).toBeNull();
    expect(agyDecode([{ output: 50, ms: 200 }])).toBeNull();
  });
});

describe("the conversation's record", () => {
  const dir = mkdtempSync(join(tmpdir(), "amo-agy-speed-"));
  afterAll(() => removeTempDir(dir));

  it("gives the calls after the last one seen before the turn", () => {
    const file = conversationDb(dir, "conv-1");
    expect(file).toBe(join(dir, "antigravity-cli", "conversations", "conv-1.db"));
    expect(lastCall(file)).toBe(-1);
    expect(callsAfter(file, -1)).toEqual([]);
    mkdirSync(join(dir, "antigravity-cli", "conversations"), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx))");
    db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, row(100, [1, 0], [0, 0]));
    const before = lastCall(file);
    expect(before).toBe(0);
    db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(1, row(400, [2, 0], [2, 0]));
    db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(2, new Uint8Array([1, 2, 3]));
    db.close();
    expect(callsAfter(file, before)).toEqual([{ output: 400, ms: 4000 }]);
    expect(agyDecode(callsAfter(file, before))).toEqual({ ms: 4000, tokens: 400, basis: "agy" });
  });
});
