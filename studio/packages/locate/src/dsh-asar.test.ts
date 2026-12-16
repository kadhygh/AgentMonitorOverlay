import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTempDir } from "@amo-studio/testkit";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// R6-27 (2026-12-16): Electron's fs opens an .asar it is asked about and keeps it open until the process ends, so Studio's
// Host and AMO 平台 held the DSH desktop app's app.asar just by looking for it — and Windows does not rename a folder with
// an open file in it, which is the first thing that app's updater does. Only Electron has that fs: run in the real one.

function electronExe(): string | null {
  try {
    const exe = createRequire(import.meta.url)("electron") as unknown;
    return typeof exe === "string" && existsSync(exe) ? exe : null;
  } catch {
    return null;
  }
}

/** The smallest valid archive: Electron takes a broken one for no archive at all. */
function emptyAsar(): Buffer {
  const json = Buffer.from(JSON.stringify({ files: {} }));
  const header = Buffer.alloc(8 + json.length + ((4 - (json.length % 4)) % 4));
  header.writeUInt32LE(header.length - 4, 0);
  header.writeInt32LE(json.length, 4);
  json.copy(header, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(header.length, 4);
  return Buffer.concat([size, header]);
}

const electron = electronExe();

describe.runIf(process.platform === "win32" && electron)("looking for the DSH desktop app under Electron", () => {
  it("leaves its app.asar closed: its folder can be renamed, as its updater does", () => {
    const root = mkdtempSync(join(tmpdir(), "amo-studio-test-asar-"));
    try {
      const app = join(root, "DeepSeek Harness");
      mkdirSync(join(app, "resources"), { recursive: true });
      writeFileSync(join(app, "DeepSeek Harness.exe"), "");
      writeFileSync(join(app, "resources", "app.asar"), emptyAsar());
      const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
      writeFileSync(join(root, "locate.mjs"), ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
      writeFileSync(
        join(root, "probe.mjs"),
        `import { renameSync } from "node:fs";
import { locateDshDesktop } from "./locate.mjs";
const app = process.argv[2];
const found = locateDshDesktop({ AMO_STUDIO_DSH_DESKTOP: app }, app, () => []);
let renamed = "yes";
try { renameSync(app, app + ".old"); } catch (err) { renamed = err.code; }
console.log(JSON.stringify({ found: found?.from ?? null, renamed, noAsar: !!process.noAsar }));
`,
      );
      const out = execFileSync(electron!, [join(root, "probe.mjs"), app], { encoding: "utf8", windowsHide: true, timeout: 30_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
      // noAsar: the rest of the process keeps reading archives as before.
      expect(JSON.parse(out)).toEqual({ found: "chosen", renamed: "yes", noAsar: false });
    } finally {
      removeTempDir(root);
    }
  }, 60_000);
});
