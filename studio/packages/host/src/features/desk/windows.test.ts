import { mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { readHtmlAnywhere } from "./windows.js";

// 工作台窗口 (R3-6, 2026-12-03): an HTML file anywhere on this computer, read-only, for a window to show.

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-deskwin-"));
});
afterEach(async () => {
  await removeTempDir(root);
});

describe("desk windows: HTML anywhere", () => {
  it("reads an absolute .html; nothing again while its mtime is the one the window has", () => {
    const file = join(root, "报告", "周报.HTML");
    mkdirSync(join(root, "报告"));
    writeFileSync(file, "<title>周报</title><p>hi</p>");
    const first = readHtmlAnywhere(file);
    expect(first.text).toContain("<p>hi</p>");
    expect(first.mtime).toBe(statSync(file).mtimeMs);
    expect(readHtmlAnywhere(file, String(first.mtime)).text).toBeNull();
    expect(readHtmlAnywhere(file, "123").text).toContain("hi");
  });

  it("refuses what is not an absolute path to an HTML file that is there and not too big", () => {
    writeFileSync(join(root, "a.txt"), "x");
    writeFileSync(join(root, "big.html"), "x".repeat(2 * 1024 * 1024 + 1));
    expect(() => readHtmlAnywhere("a.html")).toThrow("绝对路径");
    expect(() => readHtmlAnywhere(join(root, "a.txt"))).toThrow(".html");
    expect(() => readHtmlAnywhere(join(root, "gone.html"))).toThrow("这个文件不在了");
    expect(() => readHtmlAnywhere(join(root, "big.html"))).toThrow("太大");
    expect(() => readHtmlAnywhere(undefined)).toThrow("path");
  });
});
