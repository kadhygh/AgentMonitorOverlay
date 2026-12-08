import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { forgetAgyConversation } from "./agy/forget.js";
import { forgetDshSession } from "./dsh/session-log.js";

// A deleted session's record at agy and DSH (R4-19): that one and nothing beside it. Codex's is in
// codex/codex-runtime.integration.test.ts, against the real app-server.

const A = "f5b49c79-fded-49d6-b0b6-ca4dcfb2bc68";
const B = "fc5b3a5e-729f-4778-b339-5095d4e30ffc";
let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "amo-studio-test-forget-"))));
afterEach(() => removeTempDir(root));

it("agy: its own command with the one id, then the notes it leaves", async () => {
  const dir = join(root, "antigravity-cli");
  const db = (id: string) => join(dir, "conversations", `${id}.db`);
  mkdirSync(join(dir, "conversations"), { recursive: true });
  for (const id of [A, B]) {
    writeFileSync(db(id), "");
    mkdirSync(join(dir, "brain", id), { recursive: true });
  }
  const runs: string[][] = [];
  const agy = async (args: string[]) => {
    runs.push(args);
    rmSync(db(args.at(-1)!));
  };
  // It did nothing: said, and the notes stay with the conversation.
  await expect(forgetAgyConversation(root, A, async () => undefined)).rejects.toThrow("did not delete");
  expect(existsSync(join(dir, "brain", A))).toBe(true);
  await forgetAgyConversation(root, `${B}/agent/${A}`, agy);
  await forgetAgyConversation(root, A, agy);
  for (const odd of ["", "..", `${B}/agent/`, "*"]) await forgetAgyConversation(root, odd, agy);
  expect(runs).toEqual([["conversations", "clean", "--yes", A]]);
  expect([existsSync(join(dir, "brain", A)), existsSync(join(dir, "brain", B)), existsSync(db(B))]).toEqual([false, true, true]);
});

it("DSH: the session's folder and cache in Studio's own DSH home", () => {
  const folder = (cwd: string, id: string) => join(root, "sessions", cwd, id);
  const cache = (id: string) => join(root, "storages", "session_projcache", "sessions", `${id}.json`);
  mkdirSync(join(cache(A), ".."), { recursive: true });
  for (const id of [A, B]) {
    mkdirSync(folder("--x--", id), { recursive: true });
    writeFileSync(join(folder("--x--", id), "session.v4.jsonl.zstd"), "");
    writeFileSync(cache(id), "{}");
  }
  for (const odd of ["", "..", `${B}/subagent/1`]) forgetDshSession(root, odd);
  forgetDshSession(root, A);
  expect([folder("--x--", A), cache(A), folder("--x--", B), cache(B)].map((f) => existsSync(f))).toEqual([false, false, true, true]);
});
