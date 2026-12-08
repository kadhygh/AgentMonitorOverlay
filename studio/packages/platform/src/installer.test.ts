import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { removeTempDir, sha256Of, startFakePlatformServer, type FakePlatformServer } from "@amo-studio/testkit";
import { PlatformClient } from "./client.js";
import { renamePatiently } from "@amo-studio/account";
import { Installer, type ProgramsFile } from "./installer.js";
import { channelVersion, checkManifest, compareVersions, safeParts } from "./manifest.js";

let server: FakePlatformServer;
let client: PlatformClient;
let root = "";

beforeAll(async () => {
  server = await startFakePlatformServer({ users: { 小王: "secret" } });
  const res = await fetch(`${server.url}/api/login`, { method: "POST", body: JSON.stringify({ name: "小王", password: "secret" }) });
  client = new PlatformClient(server.url, ((await res.json()) as { key: string }).key);
});
afterAll(() => server.close());
afterEach(() => root && removeTempDir(root));

function setup(running: () => boolean = () => false) {
  root = mkdtempSync(join(tmpdir(), "amo-platform-installer-"));
  const installer = new Installer({ appsDir: join(root, "apps"), programsFile: join(root, "home", "programs.json"), isRunning: async () => running() });
  return installer;
}
const programs = () => JSON.parse(readFileSync(join(root, "home", "programs.json"), "utf8")) as ProgramsFile;
const objectGets = () => server.requests.filter((r) => r.startsWith("GET /platform/objects/")).length;
const big = (seed: string, kb = 64) => Buffer.alloc(kb * 1024, seed);

/** Three versions of a pretend tool: the big runtime stays, the app code changes. */
function publishThree(tool: string) {
  const files = (v: string) => ({ "Tool.exe": big("E"), "resources/app.js": `console.log("${v}")`, "resources/data/same.txt": "same in every version", "LICENSE.txt": "MIT" });
  server.publish(tool, "1.0.0", files("1.0.0"), { exe: "Tool.exe", notes: "第一版" });
  server.publish(tool, "1.1.0", files("1.1.0"), { exe: "Tool.exe", notes: "第二版", channel: null });
  server.publish(tool, "1.2.0", { ...files("1.2.0"), "resources/new.txt": "new" }, { exe: "Tool.exe", notes: "第三版", channel: null });
}

describe("renamePatiently (2026-11-03)", () => {
  it("tries again while the rename is refused for a moment (an antivirus holding a new file), then gives the error", async () => {
    const dir = mkdtempSync(join(tmpdir(), "amo-rename-"));
    try {
      // A folder renamed onto another folder is refused (EPERM on Windows): it stands in for one held.
      const from = join(dir, ".partial"), to = join(dir, "0.9.17");
      mkdirSync(from);
      writeFileSync(join(from, "a.exe"), "a");
      mkdirSync(to);
      writeFileSync(join(to, "held"), "x");
      const pauses: number[] = [];
      await renamePatiently(from, to, 5_000, async (ms) => {
        pauses.push(ms);
        // Let go after the second wait (on Windows a folder is never renamed onto another: the stand-in goes as a whole).
        if (pauses.length === 2) rmSync(to, { recursive: true });
      });
      expect(pauses).toEqual([100, 200]);
      expect(readFileSync(join(to, "a.exe"), "utf8")).toBe("a");
      // Held for longer than it waits: the error as it is.
      mkdirSync(from);
      const other = join(dir, "other");
      mkdirSync(other);
      writeFileSync(join(other, "held"), "x");
      await expect(renamePatiently(from, other, 250, async () => undefined)).rejects.toMatchObject({ code: expect.stringMatching(/EPERM|ENOTEMPTY|EEXIST/) });
    } finally {
      removeTempDir(dir);
    }
  });
});

describe("Installer", () => {
  it("installs a version: the files, `current` as a junction to it, its record and programs.json", async () => {
    const inst = setup();
    publishThree("alpha");
    const seen: string[] = [];
    const r = await inst.install("alpha", "1.0.0", client, (p) => seen.push(p.phase));
    expect(r).toMatchObject({ version: "1.0.0", previous: null, reused: 0, downloaded: 4, switchedOnly: false });
    const dir = join(root, "apps", "alpha");
    expect(readFileSync(join(dir, "1.0.0", "resources", "app.js"), "utf8")).toBe('console.log("1.0.0")');
    expect(realpathSync(join(dir, "current"))).toBe(realpathSync(join(dir, "1.0.0")));
    expect(inst.currentVersion("alpha")).toBe("1.0.0");
    expect(programs().tools.alpha).toEqual({ version: "1.0.0", dir: join(dir, "current"), exe: "Tool.exe" });
    expect(seen).toEqual(expect.arrayContaining(["manifest", "linking", "downloading", "switching"]));
    // Nothing half-made left behind.
    expect(readdirSync(dir).sort()).toEqual(["1.0.0", "1.0.0.json", "current"]);
  });

  it("an update hard-links the files that did not change and downloads only the rest", async () => {
    const inst = setup();
    publishThree("beta");
    await inst.install("beta", "1.0.0", client);
    const before = objectGets();
    const r = await inst.install("beta", "1.1.0", client);
    expect(r).toMatchObject({ version: "1.1.0", previous: "1.0.0", reused: 3, downloaded: 1 });
    expect(objectGets() - before).toBe(1);
    const dir = join(root, "apps", "beta");
    // The same file on disk (one inode, two names), not a copy.
    const a = statSync(join(dir, "1.0.0", "Tool.exe"), { bigint: true });
    const b = statSync(join(dir, "1.1.0", "Tool.exe"), { bigint: true });
    expect(b.ino).toBe(a.ino);
    expect(Number(b.nlink)).toBe(2);
    expect(readFileSync(join(dir, "1.1.0", "resources", "app.js"), "utf8")).toBe('console.log("1.1.0")');
    expect(inst.currentVersion("beta")).toBe("1.1.0");
    expect(programs().tools.beta!.version).toBe("1.1.0");
  });

  it("a file whose sha256 does not match is not installed: no version folder, `current` and programs.json unchanged", async () => {
    const inst = setup();
    publishThree("gamma");
    await inst.install("gamma", "1.0.0", client);
    server.corruptObject(sha256Of('console.log("1.1.0")'));
    await expect(inst.install("gamma", "1.1.0", client)).rejects.toMatchObject({ code: "checksum" });
    const dir = join(root, "apps", "gamma");
    expect(readdirSync(dir).sort()).toEqual(["1.0.0", "1.0.0.json", "current"]);
    expect(inst.currentVersion("gamma")).toBe("1.0.0");
    expect(programs().tools.gamma!.version).toBe("1.0.0");
    // The next try (a good download) works.
    await inst.install("gamma", "1.1.0", client);
    expect(inst.currentVersion("gamma")).toBe("1.1.0");
  });

  it("a download that keeps breaking off half way leaves no half version behind; one that breaks once is tried again", async () => {
    const inst = setup();
    publishThree("delta");
    // The client tries a broken download three times in all (2026-11-03).
    server.breakObject(sha256Of(big("E")), 3);
    await expect(inst.install("delta", "1.0.0", client)).rejects.toMatchObject({ code: expect.stringMatching(/unreachable|checksum/) });
    const dir = join(root, "apps", "delta");
    expect(readdirSync(dir)).toEqual([]);
    expect(inst.currentVersion("delta")).toBeNull();
    expect(existsSync(join(root, "home", "programs.json"))).toBe(false);
    server.breakObject(sha256Of(big("E")));
    await inst.install("delta", "1.0.0", client);
    expect(inst.currentVersion("delta")).toBe("1.0.0");
  });

  it("an install that broke off goes on with the files it had downloaded; they go once it went through (2026-11-03)", async () => {
    const inst = setup();
    publishThree("resume");
    server.breakObject(sha256Of(big("E")), 3);
    await expect(inst.install("resume", "1.0.0", client)).rejects.toMatchObject({ code: "unreachable" });
    const kept = join(root, "apps", ".objects");
    expect(readdirSync(kept)).toHaveLength(3);
    const before = objectGets();
    const r = await inst.install("resume", "1.0.0", client);
    expect(objectGets() - before).toBe(1);
    expect(r).toMatchObject({ reused: 3, downloaded: 1 });
    expect(readFileSync(join(root, "apps", "resume", "1.0.0", "resources", "app.js"), "utf8")).toBe('console.log("1.0.0")');
    expect(readdirSync(kept)).toEqual([]);
  });

  it("an old version a program still runs from is kept until it stops; then it goes through .trash (2026-11-03)", async () => {
    root = mkdtempSync(join(tmpdir(), "amo-platform-installer-"));
    let running: string[] = [];
    const inst = new Installer({ appsDir: join(root, "apps"), programsFile: join(root, "home", "programs.json"), runningPaths: async () => running });
    publishThree("held");
    const dir = join(root, "apps", "held");
    await inst.install("held", "1.0.0", client);
    await inst.install("held", "1.1.0", client);
    running = [join(dir, "1.0.0", "Tool.exe")];
    const r = await inst.install("held", "1.2.0", client);
    expect(r.leftover).toEqual(["1.0.0"]);
    expect(existsSync(join(dir, "1.0.0", "Tool.exe"))).toBe(true);
    expect(inst.versions("held").map((v) => v.version)).toEqual(["1.2.0", "1.1.0", "1.0.0"]);
    // Asking which programs run failed: nothing is removed.
    const unsure = new Installer({ appsDir: join(root, "apps"), programsFile: join(root, "home", "programs.json"), runningPaths: async () => Promise.reject(new Error("no PowerShell")) });
    await unsure.repair("held");
    expect(existsSync(join(dir, "1.0.0"))).toBe(true);
    running = [];
    await inst.repair("held");
    expect(readdirSync(dir).sort()).toEqual(["1.1.0", "1.1.0.json", "1.2.0", "1.2.0.json", "current"]);
    expect(inst.emptyTrash()).toBe(0);
    expect(existsSync(join(root, "apps", ".trash"))).toBe(false);
    // The files the kept versions share are still there (only the old version's names went).
    expect(readFileSync(join(dir, "1.1.0", "Tool.exe")).equals(big("E"))).toBe(true);
  });

  it("用完整包 (fresh): every file from the source, none linked from what is here; a kept copy nothing runs from is made again (2026-11-03)", async () => {
    const inst = setup();
    publishThree("fresh");
    const dir = join(root, "apps", "fresh");
    await inst.install("fresh", "1.0.0", client);
    await inst.install("fresh", "1.1.0", client);
    await inst.install("fresh", "1.0.0", client);
    const before = objectGets();
    const r = await inst.install("fresh", "1.1.0", client, undefined, { fresh: true });
    expect(r).toMatchObject({ reused: 0, downloaded: 4, switchedOnly: false });
    expect(objectGets() - before).toBe(4);
    const a = statSync(join(dir, "1.0.0", "Tool.exe"), { bigint: true });
    const b = statSync(join(dir, "1.1.0", "Tool.exe"), { bigint: true });
    expect(b.ino).not.toBe(a.ino);
    expect(inst.currentVersion("fresh")).toBe("1.1.0");
    expect(readdirSync(dir).sort()).toEqual(["1.0.0", "1.0.0.json", "1.1.0", "1.1.0.json", "current"]);
  });

  it("switches `current` while a file of the old version is open (a program still running from it)", async () => {
    const inst = setup();
    publishThree("eps");
    await inst.install("eps", "1.0.0", client);
    const fd = openSync(join(root, "apps", "eps", "1.0.0", "resources", "app.js"), "r");
    try {
      await inst.install("eps", "1.1.0", client);
      expect(inst.currentVersion("eps")).toBe("1.1.0");
    } finally {
      closeSync(fd);
    }
  });

  it("keeps the last 2 versions used; 回滚 goes to the other one and back", async () => {
    const inst = setup();
    publishThree("zeta");
    await inst.install("zeta", "1.0.0", client);
    await inst.install("zeta", "1.1.0", client);
    const r = await inst.install("zeta", "1.2.0", client);
    expect(r.leftover).toEqual([]);
    const dir = join(root, "apps", "zeta");
    expect(readdirSync(dir).sort()).toEqual(["1.1.0", "1.1.0.json", "1.2.0", "1.2.0.json", "current"]);
    expect(inst.versions("zeta").map((v) => v.version)).toEqual(["1.2.0", "1.1.0"]);
    // 1.2.0 brought its files over from 1.1.0, which itself had them from 1.0.0: removing 1.0.0 did not touch them.
    expect(statSync(join(dir, "1.2.0", "Tool.exe")).size).toBe(64 * 1024);

    expect(inst.rollbackTarget("zeta")?.version).toBe("1.1.0");
    expect(inst.rollback("zeta")).toEqual({ version: "1.1.0", from: "1.2.0" });
    expect(inst.currentVersion("zeta")).toBe("1.1.0");
    expect(programs().tools.zeta!.version).toBe("1.1.0");
    expect(readFileSync(join(dir, "current", "resources", "app.js"), "utf8")).toBe('console.log("1.1.0")');
    expect(inst.rollbackTarget("zeta")?.version).toBe("1.2.0");
    // Installing a kept version only moves `current`.
    const back = await inst.install("zeta", "1.2.0", client);
    expect(back.switchedOnly).toBe(true);
    expect(inst.currentVersion("zeta")).toBe("1.2.0");
  });

  it("回滚 with only one version says so", async () => {
    const inst = setup();
    publishThree("eta");
    await inst.install("eta", "1.0.0", client);
    expect(() => inst.rollback("eta")).toThrow(/没有可以回去的上一版/);
  });

  it("uninstall: refused while it runs; otherwise every version, `current` and its programs.json entry go", async () => {
    let running = true;
    const inst = setup(() => running);
    publishThree("theta");
    publishThree("iota");
    await inst.install("theta", "1.0.0", client);
    await inst.install("theta", "1.1.0", client);
    await inst.install("iota", "1.0.0", client);
    await expect(inst.uninstall("theta", "Theta")).rejects.toMatchObject({ code: "running", message: "Theta 正在运行，先关掉它再卸载。" });
    expect(inst.currentVersion("theta")).toBe("1.1.0");
    running = false;
    await inst.uninstall("theta");
    expect(existsSync(join(root, "apps", "theta"))).toBe(false);
    expect(programs().tools.theta).toBeUndefined();
    expect(programs().tools.iota!.version).toBe("1.0.0");
    // The other tool's files are untouched (removing `current` never followed the junction).
    expect(readFileSync(join(root, "apps", "iota", "current", "LICENSE.txt"), "utf8")).toBe("MIT");
  });

  it("repair after a stop half way: a .partial folder, a folder without its record, a switch cut short", async () => {
    const inst = setup();
    publishThree("kappa");
    await inst.install("kappa", "1.0.0", client);
    const dir = join(root, "apps", "kappa");
    mkdirSync(join(dir, ".partial-1.1.0-1-x", "resources"), { recursive: true });
    mkdirSync(join(dir, "1.1.0"));
    // The old `current` removed, the new one not yet renamed into place.
    const { unlinkSync } = await import("node:fs");
    unlinkSync(join(dir, "current"));
    symlinkSync(join(dir, "1.0.0"), join(dir, "current.next"), "junction");
    expect(inst.currentVersion("kappa")).toBeNull();
    await inst.repair("kappa");
    expect(readdirSync(dir).sort()).toEqual(["1.0.0", "1.0.0.json", "current"]);
    expect(inst.currentVersion("kappa")).toBe("1.0.0");
    expect(basename(realpathSync(join(dir, "current")))).toBe("1.0.0");
  });

  it("refuses a manifest whose paths leave the program folder", async () => {
    const inst = setup();
    const m = server.publish("lambda", "1.0.0", { "a.exe": "x" }, { exe: "a.exe" });
    expect(() => checkManifest({ ...m, files: [{ path: "../evil.dll", size: 1, sha256: m.files[0]!.sha256 }, ...m.files] }, "lambda", "1.0.0")).toThrow(/文件路径不对/);
    expect(() => checkManifest({ ...m, exe: "C:/Windows/x.exe" }, "lambda", "1.0.0")).toThrow(/主程序路径不对/);
    expect(() => checkManifest({ ...m, version: "2.0.0" }, "lambda", "1.0.0")).toThrow();
    for (const bad of ["..", "a/../b", "/abs", "a\\b", "c:x", "a//b", "con.", ""]) expect(safeParts(bad), bad).toBeNull();
    expect(safeParts("resources/app.asar")).toEqual(["resources", "app.asar"]);
    writeFileSync(join(root, "x"), "");
    expect(inst.versions("lambda")).toEqual([]);
  });

  /** Two tools built the platform's way: the same Electron files (the exe too, under each tool's name), their own app. */
  function publishPair(a: string, b: string) {
    const runtime = { "ffmpeg.dll": big("F"), "resources.pak": big("P", 96), "locales/zh-CN.pak": big("Z", 8) };
    const ma = server.publish(a, "1.0.0", { "A Tool.exe": big("E"), ...runtime, "resources/app/main.js": `console.log("${a}")`, "resources/app/package.json": `{"name":"${a}"}` }, { exe: "A Tool.exe" });
    const mb = server.publish(b, "1.0.0", { "B Tool.exe": big("E"), ...runtime, "resources/app/main.js": `console.log("${b}")`, "resources/app/notes.css": "body{}" }, { exe: "B Tool.exe" });
    return { ma, mb };
  }
  const ino = (...parts: string[]) => statSync(join(root, "apps", ...parts), { bigint: true }).ino;
  const index = () => JSON.parse(readFileSync(join(root, "apps", "file-index.json"), "utf8")) as { format: number; files: Record<string, { size: number; paths: string[] }> };

  it("a second tool hard-links the files another tool already has and downloads only its own", async () => {
    const inst = setup();
    const { mb } = publishPair("s-one", "n-one");
    await inst.install("s-one", "1.0.0", client);
    const before = objectGets();
    const r = await inst.install("n-one", "1.0.0", client);
    // The exe (another name, same content) and the three runtime files came from s-one; main.js and notes.css came down.
    expect(r).toMatchObject({ reused: 4, downloaded: 2, downloadedBytes: Buffer.byteLength('console.log("n-one")') + "body{}".length });
    expect(objectGets() - before).toBe(2);
    expect(ino("n-one", "1.0.0", "B Tool.exe")).toBe(ino("s-one", "1.0.0", "A Tool.exe"));
    expect(ino("n-one", "1.0.0", "locales", "zh-CN.pak")).toBe(ino("s-one", "1.0.0", "locales", "zh-CN.pak"));
    expect(Number(statSync(join(root, "apps", "n-one", "1.0.0", "ffmpeg.dll"), { bigint: true }).nlink)).toBe(2);
    for (const f of mb.files) expect(sha256Of(readFileSync(join(root, "apps", "n-one", "1.0.0", ...f.path.split("/")))), f.path).toBe(f.sha256);
    // The index (in apps\) knows both names of the exe.
    expect(index().files[sha256Of(big("E"))]!.paths.sort()).toEqual(["n-one/1.0.0/B Tool.exe", "s-one/1.0.0/A Tool.exe"]);
  });

  it("a file the index points at that is gone (or changed size) is skipped and downloaded; no index at all is rebuilt from the records", async () => {
    const inst = setup();
    publishPair("s-two", "n-two");
    await inst.install("s-two", "1.0.0", client);
    // Behind the platform's back: one shared file removed, another cut short.
    unlinkSync(join(root, "apps", "s-two", "1.0.0", "ffmpeg.dll"));
    writeFileSync(join(root, "apps", "s-two", "1.0.0", "resources.pak"), "short");
    const before = objectGets();
    const r = await inst.install("n-two", "1.0.0", client);
    expect(r).toMatchObject({ reused: 2, downloaded: 4 });
    expect(objectGets() - before).toBe(4);
    expect(statSync(join(root, "apps", "n-two", "1.0.0", "ffmpeg.dll")).size).toBe(64 * 1024);
    expect(statSync(join(root, "apps", "n-two", "1.0.0", "resources.pak")).size).toBe(96 * 1024);
    // The stale paths were dropped; the downloaded copies took their place.
    expect(index().files[sha256Of(big("F"))]!.paths).toEqual(["n-two/1.0.0/ffmpeg.dll"]);

    // No index (deleted, or a platform from before it): a new Installer rebuilds it from the version records.
    unlinkSync(join(root, "apps", "file-index.json"));
    const again = new Installer({ appsDir: join(root, "apps"), programsFile: join(root, "home", "programs.json") });
    server.publish("s-two", "1.1.0", { "A Tool.exe": big("E"), "ffmpeg.dll": big("F"), "resources.pak": big("P", 96), "locales/zh-CN.pak": big("Z", 8), "resources/app/main.js": "v1.1" }, { exe: "A Tool.exe" });
    const before2 = objectGets();
    expect(await again.install("s-two", "1.1.0", client)).toMatchObject({ reused: 4, downloaded: 1 });
    expect(objectGets() - before2).toBe(1);
    expect(index().files[sha256Of(big("F"))]!.paths.sort()).toEqual(["n-two/1.0.0/ffmpeg.dll", "s-two/1.1.0/ffmpeg.dll"]);
    // repair() builds the tool's entries again from what is there.
    writeFileSync(join(root, "apps", "file-index.json"), JSON.stringify({ format: 1, files: {} }));
    const third = new Installer({ appsDir: join(root, "apps"), programsFile: join(root, "home", "programs.json") });
    await third.repair("n-two");
    expect(index().files[sha256Of(big("F"))]!.paths).toEqual(["n-two/1.0.0/ffmpeg.dll"]);
  });

  it("uninstalling one tool removes only its own names: the other tool's shared files stay, and the index forgets it", async () => {
    const inst = setup();
    const { ma } = publishPair("s-three", "n-three");
    await inst.install("s-three", "1.0.0", client);
    await inst.install("n-three", "1.0.0", client);
    await inst.uninstall("n-three");
    expect(existsSync(join(root, "apps", "n-three"))).toBe(false);
    for (const f of ma.files) expect(sha256Of(readFileSync(join(root, "apps", "s-three", "current", ...f.path.split("/")))), f.path).toBe(f.sha256);
    expect(Number(statSync(join(root, "apps", "s-three", "1.0.0", "ffmpeg.dll"), { bigint: true }).nlink)).toBe(1);
    expect(JSON.stringify(index())).not.toContain("n-three/");
    // Installed again: still only its own files come down.
    const before = objectGets();
    expect(await inst.install("n-three", "1.0.0", client)).toMatchObject({ reused: 4, downloaded: 2 });
    expect(objectGets() - before).toBe(2);
    // And the other way round: the first tool uninstalled, the second keeps working.
    await inst.uninstall("s-three");
    expect(readFileSync(join(root, "apps", "n-three", "current", "B Tool.exe"))).toEqual(big("E"));
    expect(Object.values(index().files).flatMap((e) => e.paths).every((p) => p.startsWith("n-three/1.0.0/"))).toBe(true);
  });

  it("the whole folder moved (the platform's folder is the user's, 2026-10-28): repair points `current` at the version here, programs.json follows", async () => {
    const inst = setup();
    publishThree("moving");
    await inst.install("moving", "1.0.0", client);
    await inst.install("moving", "1.1.0", client);
    const moved = join(root, "moved");
    mkdirSync(moved);
    renameSync(join(root, "apps"), join(moved, "apps"));
    const after = new Installer({ appsDir: join(moved, "apps"), programsFile: join(root, "home", "programs.json") });
    // The junction still names the old place, which is gone.
    expect(after.currentVersion("moving")).toBeNull();
    await after.repair("moving");
    expect(after.currentVersion("moving")).toBe("1.1.0");
    expect(realpathSync(join(moved, "apps", "moving", "current"))).toBe(realpathSync(join(moved, "apps", "moving", "1.1.0")));
    expect(programs().tools.moving).toEqual({ version: "1.1.0", dir: join(moved, "apps", "moving", "current"), exe: "Tool.exe" });
    expect(after.rollbackTarget("moving")?.version).toBe("1.0.0");
    // A `current` already pointing here is left as it is.
    const link = readlinkSync(join(moved, "apps", "moving", "current"));
    await after.repair("moving");
    expect(readlinkSync(join(moved, "apps", "moving", "current"))).toBe(link);
  });

  it("objects the server sends gzipped are installed as the originals; the bar runs on their sizes", async () => {
    const gz = await startFakePlatformServer({ users: { 小王: "secret" }, gzip: true });
    try {
      const login = await fetch(`${gz.url}/api/login`, { method: "POST", body: JSON.stringify({ name: "小王", password: "secret" }) });
      const gzClient = new PlatformClient(gz.url, ((await login.json()) as { key: string }).key);
      const inst = setup();
      const files = { "Tool.exe": big("E", 1024), "resources/app.js": "console.log('mu');\n".repeat(5000), "packed.bin": randomBytes(256 * 1024), "tiny.txt": "x" };
      const m = gz.publish("mu", "1.0.0", files, { exe: "Tool.exe" });
      const seen: Array<{ doneBytes: number; totalBytes: number }> = [];
      await inst.install("mu", "1.0.0", gzClient, (p) => p.phase === "downloading" && seen.push({ doneBytes: p.doneBytes, totalBytes: p.totalBytes }));
      for (const f of m.files) expect(sha256Of(readFileSync(join(root, "apps", "mu", "1.0.0", ...f.path.split("/")))), f.path).toBe(f.sha256);
      // The exe and app.js went gzipped, the random and tiny files as they are; far fewer bytes than the files hold.
      expect(gz.objectTraffic.gzipped).toBe(2);
      expect(gz.objectTraffic.original).toBe(m.files.reduce((n, f) => n + f.size, 0));
      expect(gz.objectTraffic.sent).toBeLessThan(256 * 1024 + 64 * 1024);
      // Counted in original bytes: never past the total, and it ends at the total.
      const total = m.files.reduce((n, f) => n + f.size, 0);
      expect(seen.every((p) => p.totalBytes === total && p.doneBytes <= total)).toBe(true);
      expect(seen.at(-1)!.doneBytes).toBe(total);
    } finally {
      await gz.close();
    }
  });
});

describe("versions and channels", () => {
  it("compares versions by number, a pre-release before its release", () => {
    expect(compareVersions("0.9.10", "0.9.9")).toBe(1);
    expect(compareVersions("1.0.0", "1.0")).toBe(0);
    expect(compareVersions("1.0.0-beta", "1.0.0")).toBe(-1);
    expect(["0.9.2", "0.10.0", "0.9.10"].sort(compareVersions)).toEqual(["0.9.2", "0.9.10", "0.10.0"]);
  });

  it("the test channel offers the newer of test and stable; stable only its own", () => {
    const ch = { stable: { studio: "0.9.0", notes: "0.9.3" }, test: { studio: "0.9.1", notes: "0.9.2" } };
    expect(channelVersion(ch, "stable", "studio")).toBe("0.9.0");
    expect(channelVersion(ch, "test", "studio")).toBe("0.9.1");
    expect(channelVersion(ch, "test", "notes")).toBe("0.9.3");
    expect(channelVersion({ stable: {}, test: { x: "1.0.0" } }, "stable", "x")).toBeNull();
    expect(channelVersion({ stable: { x: "1.0.0" }, test: {} }, "test", "x")).toBe("1.0.0");
  });
});
