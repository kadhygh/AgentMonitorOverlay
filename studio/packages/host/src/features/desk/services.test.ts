import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeskService, HostEvent, ModelProfile } from "@amo-studio/protocol";
import { listenInStudioRange, removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { SERVICE_TIMING } from "./services.js";

// 工作台服务 (R3-21 C, plans/done/desk-components.md): a temporary 工作台 and a service of a few lines, run for real by node.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];
const NODE = `"${process.execPath}"`;
const SERVER = `
import { createServer } from "node:http";
import { existsSync, writeFileSync } from "node:fs";
writeFileSync("connect.json", JSON.stringify({ pid: process.pid, port: process.env.AMO_SERVICE_PORT, token: process.env.AMO_SERVICE_TOKEN, host: process.env.AMO_STUDIO_DESK_DIR ?? null }));
console.log("服务起来了");
createServer((req, res) => { res.statusCode = existsSync("sick") ? 500 : 200; res.end("ok"); }).listen(Number(process.env.AMO_SERVICE_PORT), "127.0.0.1");
`;

// Real processes, started and stopped: about 3 s each alone, over the usual 5 s on a busy machine.
vi.setConfig({ testTimeout: 40_000, hookTimeout: 30_000 });

let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;
let events: DeskService[][];

const open = () => {
  store = new Store(join(root, "data", "studio.db"));
  servers = new FakeServers(PROFILES);
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  service.desk.services.timing = { ...SERVICE_TIMING, healthMs: 100, startingMs: 50, backoffMs: [50], portMs: 300 };
  events = [];
  service.on("event", (e: HostEvent) => void (e.type === "desk.services" && events.push(e.services)));
};
const shut = async () => {
  await service.desk.services.pause();
  service.desk.close();
  await servers.close();
  store.close();
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-desksvc-"));
  mkdirSync(join(root, "data"));
  process.env.AMO_STUDIO_DESK_DIR = join(root, "desk");
  open();
  service.config.updateSettings({ experimentalFeatures: ["desk"] });
  await service.desk.setup();
});

afterEach(async () => {
  await shut();
  delete process.env.AMO_STUDIO_DESK_DIR;
  removeTempDir(root);
});

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
  const s = createServer();
  const port = await listenInStudioRange(s);
  await new Promise((r) => s.close(r));
  return port;
}
const dir = (name: string) => join(service.desk.folder(), "服务", name);
/** Writes 服务/<name>/ and has it read (as the folder's watcher does). */
function put(name: string, def: Record<string, unknown>, folder = dir(name)): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "server.mjs"), SERVER);
  writeFileSync(join(folder, "service.json"), JSON.stringify({ name, command: `${NODE} server.mjs`, ...def }));
  service.desk.services.reload([`服务/${name}/service.json`]);
}
const get = (name: string) => service.desk.services.list().find((s) => s.name === name)!;
const until = async (pred: () => boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; !pred() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 25));
  expect(pred()).toBe(true);
};
const running = (name: string) => until(() => get(name).state === "running");
const gone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};
const connectOf = (name: string) => JSON.parse(readFileSync(join(dir(name), "connect.json"), "utf8")) as { pid: number; port: string; token: string; host: string | null };

describe("工作台服务: service.json", () => {
  it("only 服务/<name>/service.json is read; what is wrong with one is said, and it does not start", async () => {
    put("good", {});
    put("elsewhere", {}, join(service.desk.folder(), "别处", "elsewhere"));
    mkdirSync(join(service.desk.folder(), "服务", "只有说明"));
    put("other-name", { name: "x" });
    put("Upper", {});
    put("out", { cwd: "../.." });
    put("connects-out", { connect: "../../AGENTS.md" });
    put("newer", { schema: 2 });
    put("no-command", { command: "" });
    put("no-port", { health: "/health" });
    put("later", { schema: 1, version: "1.0", source: "x", remote: {}, ops: [] });
    writeFileSync(join(dir("no-command"), "service.json"), "{ not json");
    service.desk.services.reload(["服务/no-command/service.json"]);
    const all = Object.fromEntries(service.desk.services.list().map((s) => [s.name, s.error]));
    expect(Object.keys(all).sort()).toEqual(["Upper", "connects-out", "good", "later", "newer", "no-command", "no-port", "other-name", "out"]);
    expect(all).toMatchObject({ good: null, later: null, newer: "说明文件的格式太新，更新 AMO", out: "cwd 只能在这个服务的文件夹里" });
    expect(all["other-name"]).toContain("要和文件夹名 other-name 一样");
    expect(all.Upper).toContain("小写字母");
    expect(all["connects-out"]).toContain("connect");
    expect(all["no-command"]).toContain("读不了");
    expect(all["no-port"]).toContain("port");
    expect(get("out").state).toBe("blocked");
    await expect(service.desk.services.start("out")).rejects.toThrow(/cwd/);
    expect(() => service.desk.services.approve("out")).toThrow(/cwd/);
    await expect(service.desk.services.start("elsewhere")).rejects.toThrow(/没有服务/);
  });

  it("the folder's watcher has a new service.json read", async () => {
    mkdirSync(dir("seen"), { recursive: true });
    writeFileSync(join(dir("seen"), "service.json"), JSON.stringify({ name: "seen", command: "x" }));
    await until(() => !!get("seen"));
  });
});

describe("工作台服务: approved once, then run", () => {
  it("not started before the person approved it, autostart neither; its port and token reach it; stopped, its connect file is gone", async () => {
    const port = await freePort();
    put("data", { port, health: "/health", connect: "connect.json", autostart: true });
    expect(get("data")).toMatchObject({ state: "blocked", error: "等你批准", approved: false, url: `http://127.0.0.1:${port}`, where: "local", from: "" });
    await expect(service.desk.services.start("data")).rejects.toThrow(/还没有批准/);

    service.desk.services.approve("data");
    expect(get("data")).toMatchObject({ state: "stopped", approved: true, error: null });
    await service.desk.services.start("data");
    await running("data");
    const c = connectOf("data");
    expect(c).toMatchObject({ port: String(port), token: get("data").token, host: null });
    expect(c.token).toMatch(/^[0-9a-f]{48}$/);
    // The event is stored and goes to every window: never with a token.
    expect(events.some((list) => list[0]?.state === "starting")).toBe(true);
    expect(events.at(-1)![0]).toMatchObject({ name: "data", state: "running" });
    expect(JSON.stringify(events)).not.toContain(c.token);
    expect(JSON.stringify(store.listEvents(0))).not.toContain(c.token);

    await service.desk.services.stop("data");
    expect(get("data")).toMatchObject({ state: "stopped", error: null });
    expect(get("data").token).toBeUndefined();
    expect(existsSync(join(dir("data"), "connect.json"))).toBe(false);
    await until(() => gone(c.pid));

    // Its log is in the data folder, not the 工作台's.
    await until(() => service.desk.services.logTail("data", 50).lines.some((l) => l.includes("停了")));
    const log = service.desk.services.logTail("data", 50);
    expect(log.path).toBe(join(dirname(store.path), "logs", "desk-services", "data.log"));
    expect(log.lines).toContain("服务起来了");
    expect(service.desk.services.logTail("data", 1).lines).toHaveLength(1);
  });

  it("a changed command is not asked about again; another name is", async () => {
    put("one", {});
    service.desk.services.approve("one");
    put("one", { command: `${NODE} -e "setInterval(() => {}, 1000)"` });
    await service.desk.services.start("one");
    expect(get("one")).toMatchObject({ state: "running", approved: true });
    await service.desk.services.stop("one");
    // Windows lets go of a stopped process's working folder a few ms after its exit (move.ts, HELD_MS).
    await vi.waitFor(() => renameSync(dir("one"), dir("two")), { timeout: 5_000, interval: 25 });
    put("two", {});
    expect(service.desk.services.list().map((s) => [s.name, s.approved])).toEqual([["two", false]]);
  });

  it("a port someone has: not started, said, and theirs left alone", async () => {
    const other: Server = createServer((_q, r) => r.end("theirs"));
    const port = await listenInStudioRange(other);
    try {
      put("data", { port, health: "/" });
      service.desk.services.approve("data");
      await expect(service.desk.services.start("data")).rejects.toThrow(/被占着/);
      expect(get("data")).toMatchObject({ state: "blocked" });
      expect(get("data").error).toContain("可能是手动起的");
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("theirs");
    } finally {
      await new Promise((r) => other.close(r));
    }
  });

  it("stopped while it starts: called off", async () => {
    const other = createServer();
    const port = await listenInStudioRange(other);
    put("data", { port });
    service.desk.services.approve("data");
    const starting = service.desk.services.start("data").catch(() => undefined);
    await service.desk.services.stop("data");
    await starting;
    expect(get("data")).toMatchObject({ state: "stopped", error: null });
    await new Promise((r) => other.close(r));
  });
});

describe("工作台服务: kept up", () => {
  it("restarted when its health fails 3 times, with a new token", async () => {
    put("data", { port: await freePort(), health: "/health", connect: "connect.json" });
    service.desk.services.approve("data");
    await service.desk.services.start("data");
    await running("data");
    const first = connectOf("data");
    writeFileSync(join(dir("data"), "sick"), "");
    await until(() => get("data").state === "crashed" || events.some((l) => l[0]?.state === "crashed"));
    rmSync(join(dir("data"), "sick"));
    await running("data");
    expect(events.some((l) => l[0]?.state === "unhealthy")).toBe(true);
    const second = connectOf("data");
    expect(second.pid).not.toBe(first.pid);
    expect(second.token).not.toBe(first.token);
    await until(() => gone(first.pid));
  });

  it("5 crashes stop it; 'never' stops at the first; code 0 is no crash", async () => {
    put("crash", { command: `${NODE} -e "console.error('坏了'); process.exit(3)"` });
    put("never", { command: `${NODE} -e "process.exit(4)"`, restart: "never" });
    put("done", { command: `${NODE} -e "process.exit(0)"` });
    for (const n of ["crash", "never", "done"]) {
      service.desk.services.approve(n);
      await service.desk.services.start(n);
    }
    await until(() => !!get("crash").error?.includes("挂得太多，停了"), 20_000);
    expect(get("crash")).toMatchObject({ state: "crashed" });
    expect(get("crash").error).toContain("退出码 3");
    await until(() => get("never").state === "crashed" && get("done").state === "stopped");
    expect(get("never").error).toBe("退出了，退出码 4");
    // Written a moment after it was said.
    await until(() => service.desk.services.logTail("crash", 500).lines.filter((l) => l === "坏了").length === 5);
  });
});

describe("工作台服务: with the Host and the 工作台", () => {
  const forever = { command: `${NODE} -e "require('fs').writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000)"`, autostart: true };
  const pidOf = async (name: string) => {
    await until(() => existsSync(join(dir(name), "pid")) && readFileSync(join(dir(name), "pid"), "utf8") !== "");
    const pid = Number(readFileSync(join(dir(name), "pid"), "utf8"));
    rmSync(join(dir(name), "pid"));
    return pid;
  };

  it("the Host leaving and 工作台 turned off stop them; the autostart ones come back, the others not", async () => {
    put("auto", forever);
    put("hand", { ...forever, autostart: false });
    for (const n of ["auto", "hand"]) {
      service.desk.services.approve(n);
      await service.desk.services.start(n);
    }
    const pids = [await pidOf("auto"), await pidOf("hand")];
    await shut();
    await until(() => pids.every(gone));
    open();
    const again = await pidOf("auto");
    expect(get("auto").state).toBe("running");
    expect(get("hand").state).toBe("stopped");
    service.config.updateSettings({ experimentalFeatures: [] });
    await until(() => gone(again));
    expect(service.desk.services.list()).toEqual([]);
    service.config.updateSettings({ experimentalFeatures: ["desk"] });
    await until(() => get("auto")?.state === "running");
    await pidOf("auto");
  });

  it("a service's folder deleted: it stops", async () => {
    put("auto", forever);
    service.desk.services.approve("auto");
    await service.desk.services.start("auto");
    const pid = await pidOf("auto");
    rmSync(join(dir("auto"), "service.json"));
    service.desk.services.reload(["服务/auto/service.json"]);
    await until(() => gone(pid));
    expect(service.desk.services.list()).toEqual([]);
  });

  it("moved with the 工作台 it stays approved and runs there; in another 工作台 taken up, the same name is asked about", async () => {
    put("auto", forever);
    service.desk.services.approve("auto");
    await service.desk.services.start("auto");
    const pid = await pidOf("auto");
    const to = join(root, "moved");
    await service.desk.setFolder({ folder: to });
    expect(gone(pid)).toBe(true);
    await until(() => get("auto").state === "running");
    expect(get("auto")).toMatchObject({ approved: true, cwd: resolve(to, "服务", "auto") });
    await pidOf("auto");

    // Another 工作台: someone else's service of that name.
    const other = join(root, "other");
    mkdirSync(join(other, ".git"), { recursive: true });
    writeFileSync(join(other, "AGENTS.md"), "x");
    put("auto", forever, join(other, "服务", "auto"));
    await service.desk.setFolder({ folder: other });
    expect(get("auto")).toMatchObject({ approved: false, state: "blocked", error: "等你批准" });
    await service.desk.setFolder({ folder: to });
    await until(() => get("auto").state === "running");
  });

  it.runIf(process.platform === "win32")("what a killed Host left running is stopped at the next start; another process with that number is not", async () => {
    await shut();
    const left = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true });
    const at = Date.now();
    const theirs = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true });
    try {
      const s = new Store(join(root, "data", "studio.db"));
      s.setKv("desk:services-running", JSON.stringify({ data: { pid: left.pid, at }, other: { pid: theirs.pid, at: at - 60_000 } }));
      s.close();
      open();
      await until(() => gone(left.pid!), 20_000);
      await until(() => !store.getKv("desk:services-running"), 20_000);
      expect(gone(theirs.pid!)).toBe(false);
    } finally {
      left.kill();
      theirs.kill();
    }
  });
});
