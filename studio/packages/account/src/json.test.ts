import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { holdFile, removeTempDir } from "@amo-studio/testkit";
import { readJsonFile, updateJsonFile, whileHeld, writeJsonFile } from "./index.js";

let dir = "";
let file = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "amo-json-"));
  file = join(dir, "account.json");
});
afterEach(() => removeTempDir(dir));
const held = () => Object.assign(new Error("held"), { code: "EPERM" });

// Windows refuses to rename over a file any program has open (EPERM): an antivirus, the indexer, an editor.
describe.runIf(process.platform === "win32")("a JSON file another program has open (R5-5)", () => {
  it("is written once it is let go", async () => {
    writeJsonFile(file, { n: 1 });
    const hold = await holdFile(file, 250);
    writeJsonFile(file, { n: 2 });
    expect(readJsonFile(file)).toEqual({ n: 2 });
    await hold.release();
    const again = await holdFile(file, 250);
    expect(updateJsonFile<{ n: number; m: number }>(file, (c) => ({ ...c, m: 3 }))).toEqual({ n: 2, m: 3 });
    await again.release();
    expect(readJsonFile(file)).toEqual({ n: 2, m: 3 });
    expect(readdirSync(dir)).toEqual(["account.json"]);
  });

  it("held on: the rename's own error after about a second, the file as it was, no temp file; then no wait until it goes through", async () => {
    writeJsonFile(file, { n: 1 });
    const hold = await holdFile(file);
    const from = Date.now();
    expect(() => writeJsonFile(file, { n: 2 })).toThrow(expect.objectContaining({ code: "EPERM", syscall: "rename" }));
    const waited = Date.now() - from;
    expect(waited).toBeGreaterThan(700);
    const then = Date.now();
    expect(() => writeJsonFile(file, { n: 3 })).toThrow(expect.objectContaining({ code: "EPERM", syscall: "rename" }));
    expect(Date.now() - then).toBeLessThan(waited / 2);
    expect(readdirSync(dir)).toEqual(["account.json"]);
    await hold.release();
    expect(readJsonFile(file)).toEqual({ n: 1 });
    writeJsonFile(file, { n: 4 });
    expect(readJsonFile(file)).toEqual({ n: 4 });
    // It went through: held again, it is waited for again.
    const again = await holdFile(file, 250);
    writeJsonFile(file, { n: 5 });
    await again.release();
    expect(readJsonFile(file)).toEqual({ n: 5 });
  });
});

describe("whileHeld and updateJsonFile", () => {
  it("only a held file is tried again", () => {
    let tries = 0;
    expect(() => whileHeld(file, () => (tries++, readFileSync(file)))).toThrow(/ENOENT/);
    expect(tries).toBe(1);
    expect(whileHeld(file, () => (++tries < 4 ? (() => { throw held(); })() : tries))).toBe(4);
  });

  it("what another program wrote while the file was held stays", () => {
    writeFileSync(file, JSON.stringify({ mine: 1 }));
    let runs = 0;
    const next = updateJsonFile<Record<string, number>>(file, (c) => {
      if (++runs === 1) {
        writeFileSync(file, JSON.stringify({ mine: 1, theirs: 2 }));
        throw held();
      }
      return { ...c, mine: 3 };
    });
    expect(next).toEqual({ mine: 3, theirs: 2 });
    expect(readJsonFile(file)).toEqual(next);
  });
});
