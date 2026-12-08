import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { CLEANUP_BACKUP, readClaudeCleanup, withCleanupDays, writeClaudeCleanup } from "./cleanup-setting.js";

// cleanupPeriodDays in Claude Code's settings.json (R4-19): one value of the person's file, the rest as it was.

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "amo-studio-test-cleanup-"))));
afterEach(() => removeTempDir(dir));
const file = () => join(dir, "settings.json");

describe("withCleanupDays", () => {
  it.each([
    ["changes the value in place", '{\n\t"b": 1,\n\t"cleanupPeriodDays" : 30 ,\n\t"a": [1, 2]\n}\n', '{\n\t"b": 1,\n\t"cleanupPeriodDays" : 60 ,\n\t"a": [1, 2]\n}\n'],
    ["adds it last, as the file is indented", '{\n    "b": {\n        "x": "}"\n    }\n}\n', '{\n    "b": {\n        "x": "}"\n    },\n    "cleanupPeriodDays": 60\n}\n'],
    ["keeps Windows line ends", '{\r\n  "b": 1\r\n}\r\n', '{\r\n  "b": 1,\r\n  "cleanupPeriodDays": 60\r\n}\r\n'],
    ["one line", '{"b":1}', '{"b":1, "cleanupPeriodDays": 60}'],
    ["an empty object", "{}", '{\n  "cleanupPeriodDays": 60\n}'],
    ["not the same name further in, or as a value", '{"env":{"cleanupPeriodDays":"5"},"n":"cleanupPeriodDays","cleanupPeriodDays":1}', '{"env":{"cleanupPeriodDays":"5"},"n":"cleanupPeriodDays","cleanupPeriodDays":60}'],
    ["quotes and backslashes in strings", '{"p":"C:\\\\x\\\\","q":"a\\"{,","cleanupPeriodDays":1}', '{"p":"C:\\\\x\\\\","q":"a\\"{,","cleanupPeriodDays":60}'],
    ["a value that was no number", '{"cleanupPeriodDays": {"a": [1, 2]}, "b": 1}', '{"cleanupPeriodDays": 60, "b": 1}'],
    ["a byte order mark", '\ufeff{"b":1}', '\ufeff{"b":1, "cleanupPeriodDays": 60}'],
  ])("%s", (_name, before, after) => expect(withCleanupDays(before, 60)).toBe(after));
});

describe("settings.json", () => {
  it("is copied beside before it changes, and left alone when it says so already", () => {
    const text = '{ "model": "opus", "cleanupPeriodDays": 30 }\n';
    writeFileSync(file(), text);
    writeClaudeCleanup(dir, 30);
    expect(existsSync(join(dir, CLEANUP_BACKUP))).toBe(false);
    writeClaudeCleanup(dir, 90);
    expect(readFileSync(file(), "utf8")).toBe('{ "model": "opus", "cleanupPeriodDays": 90 }\n');
    expect(readFileSync(join(dir, CLEANUP_BACKUP), "utf8")).toBe(text);
    expect(readClaudeCleanup(dir)).toEqual({ file: file(), days: 90 });
    expect(readdirSync(dir).sort()).toEqual(["settings.json", CLEANUP_BACKUP]);
  });

  it("is made when there is none", () => {
    expect(readClaudeCleanup(dir)).toEqual({ file: file(), days: null });
    writeClaudeCleanup(dir, 60);
    expect(readClaudeCleanup(dir).days).toBe(60);
  });

  it("is never written when it does not read", () => {
    for (const text of ['{ "a": 1, // note\n}', "[]", ""]) {
      writeFileSync(file(), text);
      expect(readClaudeCleanup(dir).problem).toBeTruthy();
      expect(() => writeClaudeCleanup(dir, 60)).toThrow();
      expect(readFileSync(file(), "utf8")).toBe(text);
    }
  });
});
