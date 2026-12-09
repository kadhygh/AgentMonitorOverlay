import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { agyAsk, ownBrainFile } from "./rule-ask.js";

// 审批规则 (R5-3): agy's requests as a real agy 1.5.23 sent them (out/r5-3-probe, 2026-12-09), and its own brain folder.

const RUN = { name: "run_command", kind: "execute", args: { CommandLine: "git diff", WaitMsBeforeAsync: 5000 }, rawInput: { CommandLine: "git diff", WaitMsBeforeAsync: 5000, toolSummary: "x" } };
const READ = { name: "read_file", kind: "read", args: { Path: "G:/a/b.md" }, rawInput: { Path: "G:/a/b.md" }, locations: [{ path: "G:/a/b.md" }] };

describe("agyAsk", () => {
  it("reads a command and a file read", () => {
    expect(agyAsk(RUN, undefined)).toEqual({ kind: "command", text: "git diff" });
    expect(agyAsk(READ, undefined)).toEqual({ kind: "read", path: "G:/a/b.md" });
    expect(agyAsk({ rawInput: RUN.rawInput }, { name: "run_command", kind: "execute" })).toEqual({ kind: "command", text: "git diff" });
  });

  it.each([
    ["another tool", { ...RUN, name: "run_workflow" }],
    ["another kind", { ...RUN, kind: "other" }],
    ["no kind", { ...RUN, kind: undefined }],
    ["args and input differ", { ...RUN, args: { CommandLine: "git log" } }],
    ["a working folder of its own", { ...RUN, rawInput: { ...RUN.rawInput, Cwd: "C:/" } }],
    ["no text", { ...RUN, rawInput: { CommandLine: 1 } }],
    ["a read with another location", { ...READ, locations: [{ path: "G:/a/c.md" }] }],
    ["a read with args that differ", { ...READ, args: { Path: "G:/x" } }],
  ])("leaves %s to the person", (_, request) => expect(agyAsk(request as never, undefined)).toBeNull());

  it("leaves it to the person when the call said before was another one", () => {
    expect(agyAsk({ rawInput: RUN.rawInput }, { name: "read_file", kind: "read" })).toBeNull();
    expect(agyAsk(RUN, { name: "run_command", kind: "edit" })).toBeNull();
  });
});

describe("ownBrainFile", () => {
  const root = mkdtempSync(join(tmpdir(), "amo-agy-brain-"));
  afterAll(() => removeTempDir(root));
  const gemini = join(root, ".gemini");
  const mine = join(gemini, "antigravity-cli", "brain", "conv-1");
  const other = join(gemini, "antigravity-cli", "brain", "conv-2");
  for (const d of [mine, other]) mkdirSync(d, { recursive: true });
  writeFileSync(join(mine, "draft.md"), "x");
  writeFileSync(join(other, "draft.md"), "x");
  writeFileSync(join(gemini, "oauth_creds.json"), "{}");
  symlinkSync(gemini, join(mine, "up"), "junction");

  it("is its own conversation's files only, by where they really are", () => {
    expect(ownBrainFile(join(mine, "draft.md"), gemini, "conv-1")).toBe(true);
    expect(ownBrainFile(`${mine}/../conv-2/draft.md`, gemini, "conv-1")).toBe(false);
    expect(ownBrainFile(join(other, "draft.md"), gemini, "conv-1")).toBe(false);
    expect(ownBrainFile(join(mine, "..", "..", "..", "oauth_creds.json"), gemini, "conv-1")).toBe(false);
    expect(ownBrainFile(join(mine, "up", "oauth_creds.json"), gemini, "conv-1")).toBe(false);
    expect(ownBrainFile(join(mine, "gone.md"), gemini, "conv-1")).toBe(false);
    expect(ownBrainFile(mine, gemini, "conv-1")).toBe(false);
    expect(ownBrainFile(join(mine, "draft.md"), gemini, "../brain/conv-1")).toBe(false);
  });

  it("follows an added account's linked brain folder to the same place", () => {
    const added = join(root, "accounts", "a1", ".gemini", "antigravity-cli");
    mkdirSync(added, { recursive: true });
    symlinkSync(join(gemini, "antigravity-cli", "brain"), join(added, "brain"), "junction");
    expect(ownBrainFile(join(added, "brain", "conv-1", "draft.md"), join(root, "accounts", "a1", ".gemini"), "conv-1")).toBe(true);
    expect(ownBrainFile(join(mine, "draft.md"), join(root, "accounts", "a1", ".gemini"), "conv-1")).toBe(true);
  });
});
