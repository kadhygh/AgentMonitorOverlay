import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isClaudeAliasList, type ModelOption, type ModelProfile } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { Store } from "../../store/store.js";
import { CLAUDE_BUILTIN_MODELS } from "../choices.js";
import { StaticCredentialReader } from "../credentials.js";
import { ClaudeRuntime } from "./claude-runtime.js";

// R6-41 (2026-12-22, the user: 被控机已经有新模型更新了…主要是 opus): how old a list `choices` may answer, and what it does
// when Claude Code cannot be asked. Claude Code itself is never started here (askModels is the test's).

const P: ModelProfile = { id: "c", label: "C", runtime: "claude", provider: "x", model: null, credentialId: "k" };
const m = (id: string): ModelOption => ({ id, label: id, efforts: ["low", "high"] });
const OLD = [m("default"), m("opus-5.5")];
const NEW = [m("default"), m("opus-5.6")];

let root: string;
let exe: string;
let store: Store;
let says: () => Promise<ModelOption[]>;
let asked: number;
let clock: number;
const before = process.env.AMO_STUDIO_CLAUDE;

function runtime() {
  const r = new ClaudeRuntime({
    store,
    profiles: [P],
    providers: { x: { baseUrl: "http://127.0.0.1:9" } },
    credentials: new StaticCredentialReader({ k: "key" }),
    claudeHome: join(root, "claude"),
    askModels: () => (asked++, says()),
  });
  const told = vi.fn();
  r.on("models", told);
  return { r, told, ids: async () => (await r.choices("c")).models.map((x) => x.id) };
}
/** The ask behind an answer is done. */
const settled = () => new Promise((r) => setTimeout(r, 10));
const later = (ms: number) => void (clock += ms);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-claude-models-"));
  exe = join(root, "claude.exe");
  writeFileSync(exe, "");
  process.env.AMO_STUDIO_CLAUDE = exe;
  store = new Store(join(root, "studio.db"));
  asked = 0;
  says = async () => OLD;
  clock = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => clock);
});
afterEach(() => {
  vi.restoreAllMocks();
  if (before === undefined) delete process.env.AMO_STUDIO_CLAUDE;
  else process.env.AMO_STUDIO_CLAUDE = before;
  store.close();
  removeTempDir(root);
});

describe("Claude's model list", () => {
  it("is asked again behind the answer after ten minutes, and told when it changed — not when it did not", async () => {
    const { ids, told } = runtime();
    expect(await ids()).toEqual(["default", "opus-5.5"]);
    await ids();
    later(9 * 60_000);
    await ids();
    expect(asked).toBe(1);
    later(2 * 60_000);
    await ids();
    await settled();
    expect(asked).toBe(2);
    expect(told).not.toHaveBeenCalled();
    says = async () => NEW;
    later(11 * 60_000);
    // At once what was known, then the new one.
    expect(await ids()).toEqual(["default", "opus-5.5"]);
    await settled();
    expect(told).toHaveBeenCalledTimes(1);
    expect(await ids()).toEqual(["default", "opus-5.6"]);
    expect(asked).toBe(3);
  });

  it("is asked again at once when Claude Code was updated, once however many pickers ask", async () => {
    const { ids, told } = runtime();
    await ids();
    says = async () => NEW;
    utimesSync(exe, new Date(), new Date(Date.now() + 5_000));
    expect(await Promise.all([ids(), ids(), ids()])).toEqual([OLD, OLD, OLD].map((l) => l.map((x) => x.id)));
    await settled();
    expect(asked).toBe(2);
    expect(told).toHaveBeenCalledTimes(1);
    expect(await ids()).toEqual(["default", "opus-5.6"]);
    expect(asked).toBe(2);
  });

  it("keeps the real list when Claude Code cannot be asked, also after the Host started again", async () => {
    const { r, ids, told } = runtime();
    await ids();
    says = () => Promise.reject(new Error("offline"));
    later(11 * 60_000);
    await ids();
    await settled();
    expect(await r.choices("c")).toMatchObject({ source: "cli", models: OLD });
    expect(told).not.toHaveBeenCalled();
    expect(await runtime().r.choices("c")).toMatchObject({ source: "cli", models: OLD });
  });

  it("answers the aliases when it never heard one, and asks again after a minute, not on every picker", async () => {
    says = () => Promise.reject(new Error("offline"));
    const { r, ids, told } = runtime();
    const list = await r.choices("c");
    expect(list).toMatchObject({ source: "builtin", models: CLAUDE_BUILTIN_MODELS });
    expect(isClaudeAliasList(list)).toBe(true);
    await ids();
    expect(asked).toBe(1);
    says = async () => NEW;
    later(61_000);
    await ids();
    await settled();
    expect(asked).toBe(2);
    expect(told).toHaveBeenCalledTimes(1);
    expect(await r.choices("c")).toMatchObject({ source: "cli", models: NEW });
  });
});
