import { closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HostEvent, ModelProfile, Session, Task, Workspace } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { amoToolsFor } from "../../mcp/tools.js";
import { DESK_TOOLS } from "./mcp.js";
import { DESK_FOLDER_KEY, DESK_TASK_KEY } from "./service.js";
import { realFs } from "./move.js";

// 工作台 (2026-12-02, plans/desk.md): the folder made ready, the page's bridge kept inside it, _amo/, and the 工作台主控's
// cross-task tools — all only while 测试功能 「工作台」 is on.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];

let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;
let alpha: Workspace;
let work: Task;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-desk-"));
  process.env.AMO_STUDIO_DESK_DIR = join(root, "AMO 工作台");
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  mkdirSync(join(root, "alpha"));
  alpha = store.addWorkspace({ path: join(root, "alpha"), name: "alpha" });
  work = store.createTask({ title: "掉落表", workspaceId: alpha.id });
});

afterEach(async () => {
  service.desk.close();
  delete process.env.AMO_STUDIO_DESK_DIR;
  await servers.close();
  store.close();
  removeTempDir(root);
});

const until = async (pred: () => boolean) => {
  for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 25));
  expect(pred()).toBe(true);
};
const turnOn = () => service.config.updateSettings({ experimentalFeatures: ["desk"] });

/** The 工作台 ready, with its 主控 task marked and a session in it. */
async function ready(): Promise<{ lead: Session; deskTask: Task }> {
  turnOn();
  const info = await service.desk.setup();
  const deskTask = store.createTask({ title: "工作台主控", workspaceId: info.workspaceId! });
  const lead = await service.tasks.addSession(deskTask.id, { profileId: "p-ds" });
  service.desk.markTask({ taskId: deskTask.id });
  return { lead, deskTask };
}

describe("工作台", () => {
  it("does nothing while 测试功能 「工作台」 is off", async () => {
    await expect(service.desk.setup()).rejects.toThrow(/工作台没有打开/);
    expect(() => service.desk.readFile("page.html")).toThrow(/工作台没有打开/);
    expect(existsSync(service.desk.folder())).toBe(false);
  });

  it("makes the folder ready once: git, the first files, _amo/, and the project 工作台; never over the person's files", async () => {
    turnOn();
    const folder = service.desk.folder();
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "page.html"), "<p>我的页面</p>");
    const info = await service.desk.setup();
    expect(info).toMatchObject({ folder, ready: true, taskId: null });
    expect(readFileSync(join(folder, "page.html"), "utf8")).toBe("<p>我的页面</p>");
    expect(readFileSync(join(folder, "AGENTS.md"), "utf8")).toContain(folder);
    expect(readFileSync(join(folder, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");
    expect(store.getWorkspace(info.workspaceId!)).toMatchObject({ name: "工作台" });
    const projects = JSON.parse(readFileSync(join(folder, "_amo", "projects.json"), "utf8"));
    expect(projects.projects.map((p: { name: string }) => p.name)).toContain("alpha");
    const tasks = JSON.parse(readFileSync(join(folder, "_amo", "tasks.json"), "utf8"));
    expect(tasks.tasks).toMatchObject([{ id: work.id, title: "掉落表", project: "alpha" }]);
    // The first commit, without _amo/ (rewritten all the time: not history).
    expect(execFileSync("git", ["log", "--format=%s"], { cwd: folder, encoding: "utf8" }).trim()).toBe("工作台：开始");
    expect(execFileSync("git", ["ls-files"], { cwd: folder, encoding: "utf8" })).not.toContain("_amo");
    // Again: the same project, no second commit.
    expect((await service.desk.setup()).workspaceId).toBe(info.workspaceId);
  });

  it("keeps the page's reads and writes inside the folder, away from .git and _amo/", async () => {
    turnOn();
    await service.desk.setup();
    expect(await service.desk.writeFile({ path: "AMO维护/README.md", text: "# 规则" })).toMatchObject({ path: "AMO维护/README.md" });
    expect(service.desk.readFile("/AMO维护/README.md").text).toBe("# 规则");
    expect(service.desk.list("").map((e) => e.name)).toEqual(expect.arrayContaining(["AMO维护", "_amo", "page.html"]));
    expect(service.desk.list("").map((e) => e.name)).not.toContain(".git");
    expect(() => service.desk.readFile("../studio.db")).toThrow(/不在工作台文件夹里/);
    expect(() => service.desk.readFile(join(root, "studio.db"))).toThrow(/不在工作台文件夹里/);
    expect(() => service.desk.readFile(".git/config")).toThrow(/不在工作台文件夹里/);
    await expect(service.desk.writeFile({ path: "_amo/tasks.json", text: "{}" })).rejects.toThrow(/只读/);
    await expect(service.desk.writeFile({ path: "AMO维护", text: "{}" })).rejects.toThrow(/是文件夹/);
    expect(() => service.desk.readFile("nothing.md")).toThrow(/没有 nothing.md/);
  });

  // Windows refuses to rename over a file any program has open, whatever it shares (EPERM): git, an antivirus, an editor.
  describe.runIf(process.platform === "win32")("a file another program has open (R4-37)", () => {
    const at = (name: string) => join(service.desk.folder(), name);
    /** Opens the file as another program would, for `ms` (0: until let go). */
    const hold = (name: string, ms: number) => {
      const fd = openSync(at(name), "r");
      let open = true;
      const free = () => open && ((open = false), closeSync(fd));
      if (ms) setTimeout(free, ms);
      return free;
    };
    beforeEach(async () => {
      turnOn();
      await service.desk.setup();
      await service.desk.writeFile({ path: "a.json", text: "0" });
    });

    it("for a moment: saved once it lets go; saves of one file go in as they came, another file does not wait", async () => {
      hold("a.json", 250);
      const done: string[] = [];
      const save = (path: string, text: string) => service.desk.writeFile({ path, text }).then((f) => (done.push(f.text), f));
      const saves = [save("a.json", "1"), save("A.json", "2"), save("a.json", "3"), save("b.json", "b")];
      expect((await Promise.all(saves)).map((f) => f.text)).toEqual(["1", "2", "3", "b"]);
      expect(done).toEqual(["b", "1", "2", "3"]);
      expect(readFileSync(at("a.json"), "utf8")).toBe("3");
      expect(readdirSync(service.desk.folder()).filter((n) => n.includes(".tmp"))).toEqual([]);
    });

    it("for longer: says so within about a second, the file as it was, nothing left beside it; the next save goes in", async () => {
      const free = hold("a.json", 0);
      const began = Date.now();
      try {
        await expect(service.desk.writeFile({ path: "a.json", text: "1" })).rejects.toMatchObject({ code: "conflict", message: expect.stringMatching(/a\.json 没存进去.*占着/) });
      } finally {
        free();
      }
      expect(Date.now() - began).toBeLessThan(1_500);
      expect(readFileSync(at("a.json"), "utf8")).toBe("0");
      expect(readdirSync(service.desk.folder()).filter((n) => n.includes(".tmp"))).toEqual([]);
      expect((await service.desk.writeFile({ path: "a.json", text: "2" })).text).toBe("2");
    });

    it("one of _amo/: the others are written, and it is again a little later though nothing more changes", async () => {
      const free = hold("_amo/tasks.json", 0);
      store.createTask({ title: "占着时建的", workspaceId: alpha.id });
      store.addWorkspace({ path: join(root, "beta"), name: "beta" });
      try {
        const written = service.desk.writeSnapshot();
        expect(written).toContain("_amo/projects.json");
        expect(written).not.toContain("_amo/tasks.json");
      } finally {
        free();
      }
      expect(readdirSync(at("_amo")).filter((n) => n.includes(".tmp"))).toEqual([]);
      expect(readFileSync(at("_amo/tasks.json"), "utf8")).not.toContain("占着时建的");
      await until(() => readFileSync(at("_amo/tasks.json"), "utf8").includes("占着时建的"));
    });
  });

  it("says the folder's changes and commits them; _amo/ follows AMO", async () => {
    turnOn();
    await service.desk.setup();
    const events: HostEvent[] = [];
    service.on("event", (e) => events.push(e));
    await service.desk.writeFile({ path: "notes.md", text: "一行" });
    await until(() => events.some((e) => e.type === "desk.changed" && e.paths.includes("notes.md")));
    store.createTask({ title: "新任务", workspaceId: alpha.id });
    service.publish({ type: "task.upserted", task: store.listTasks().find((t) => t.title === "新任务")! });
    const tasksFile = join(service.desk.folder(), "_amo", "tasks.json");
    await until(() => readFileSync(tasksFile, "utf8").includes("新任务"));
    // A page's amo.data (R3-21 B) is what the files hold; some of them by name; nothing while 工作台 is off.
    const bare = (v: unknown) => ({ ...(v as Record<string, unknown>), generatedAt: null });
    const data = service.desk.snapshot();
    expect(Object.keys(data).sort()).toEqual(["projects.json", "sessions.json", "squads.json", "tasks.json"]);
    for (const [name, value] of Object.entries(data)) expect(bare(JSON.parse(JSON.stringify(value)))).toEqual(bare(JSON.parse(readFileSync(join(service.desk.folder(), "_amo", name), "utf8"))));
    expect(Object.keys(service.desk.snapshot("tasks.json,nope.json"))).toEqual(["tasks.json"]);
    await until(() => execFileSync("git", ["log", "--format=%s"], { cwd: service.desk.folder(), encoding: "utf8" }).includes("notes.md"));
  }, 20_000);

  it("marks the 主控 task only in the 工作台 project, pins it, and lists the desk tools only to its project's sessions", async () => {
    turnOn();
    await service.desk.setup();
    expect(() => service.desk.markTask({ taskId: work.id })).toThrow(/项目「工作台」/);
    const worker = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    const { lead, deskTask } = await ready();
    expect(service.desk.info().taskId).toBe(deskTask.id);
    expect(service.config.settings().pinnedTasks).toContain(deskTask.id);
    const names = (sessionId: string) => amoToolsFor(service, { sessionId }).map((t) => t.name);
    // desk_tell is a 领队's alone.
    expect(names(lead.id).filter((n) => n.startsWith("desk_")).sort()).toEqual(DESK_TOOLS.filter((n) => n !== "desk_tell").sort());
    expect(names(worker.id).filter((n) => n.startsWith("desk_"))).toEqual([]);
    // Off again: nobody is listed them.
    service.config.updateSettings({ experimentalFeatures: [] });
    expect(names(lead.id).filter((n) => n.startsWith("desk_"))).toEqual([]);
    expect(() => service.desk.snapshot()).toThrow(/没有打开/);
  });

  it("lets the 主控 make tasks, start sessions in them, pass a word on and archive — and nobody else", async () => {
    const { lead, deskTask } = await ready();
    const worker = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await expect(service.desk.createTask(worker.id, { project: "alpha", title: "x" })).rejects.toThrow(/只有调度/);
    await expect(service.desk.createTask(lead.id, { project: "工作台", title: "x" })).rejects.toThrow(/工作台自己的项目/);

    const { task, session } = await service.desk.createTask(lead.id, { project: "alpha", title: "加一种掉落", description: "掉落表加金币", text: "先读 README", report: false });
    expect(task).toMatchObject({ workspaceId: alpha.id, title: "加一种掉落", description: "掉落表加金币" });
    expect(session).toMatchObject({ taskId: task.id, startedBy: lead.id });
    const first = store.listItems(session!.id).find((i) => i.type === "user");
    expect(first && first.type === "user" ? first.text : "").toContain("【由调度「");

    const other = await service.desk.startSession(lead.id, { taskId: work.id, text: "看看数值", report: false });
    expect(other).toMatchObject({ taskId: work.id, startedBy: lead.id });

    expect(await service.desk.message(lead.id, { taskId: task.id, text: "顺便改下标题" })).toMatchObject({ sessionId: session!.id });
    await expect(service.desk.message(lead.id, { sessionId: lead.id, text: "x" })).rejects.toThrow(/不用给自己传话/);

    await expect(service.desk.archiveSession(lead.id, { sessionId: lead.id })).rejects.toThrow(/不能归档你自己/);
    await expect(service.desk.archiveTask(lead.id, { taskId: deskTask.id })).rejects.toThrow(/工作台主控自己的任务/);
    await until(() => !["running"].includes(store.getSession(other.id)!.status));
    // Many at once (R5-4): what hangs under any session, for those who may archive it; never the 调度's, for a 领队.
    const sub = (parent: Session) => store.createSession({ ...parent, id: undefined as never, parentId: parent.id, kind: "sub", status: "completed", runtimeRef: null });
    const below = sub(worker);
    await expect(service.retention.under.byTool(worker.id, { under: worker.id }, () => service.desk.underScope(worker.id))).rejects.toThrow(/只有调度/);
    expect(await service.retention.under.byTool(lead.id, { under: worker.id, olderThanDays: 0 }, () => service.desk.underScope(lead.id))).toEqual({ archived: 1, skipped: 0, reasons: {} });
    expect([below, worker].map((s) => !!store.getSession(s.id)!.archivedAt)).toEqual([true, false]);
    await service.desk.archiveSession(lead.id, { sessionId: other.id, stop: true });
    expect(store.getSession(other.id)!.archivedAt).toBeTruthy();
    await until(() => !["running"].includes(store.getSession(session!.id)!.status));
    expect((await service.desk.archiveTask(lead.id, { taskId: task.id, stop: true })).archivedAt).toBeTruthy();
  }, 30_000);

  it("puts the page's word into the 主控's latest session", async () => {
    const { lead } = await ready();
    expect(await service.desk.say({ text: "加一块待办" })).toEqual({ sessionId: lead.id });
    await until(() => store.listItems(lead.id).some((i) => i.type === "user" && i.text === "【来自工作台页面】加一块待办"));
  });
});

// 工作台文件夹 (R3-1, 2026-12-02; the user: 默认用 amo 的 data 文件夹，但是可以设置成别的): the default beside the database,
// an old 工作台 kept where it is, and a move — whole, with its git, nothing lost when it fails.
describe("工作台文件夹", () => {
  const git = (cwd: string) => execFileSync("git", ["log", "--format=%s"], { cwd, encoding: "utf8" });
  const exdev = (target: string) => (from: string, to: string) => {
    if (to === target) throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
    renameSync(from, to);
  };

  it("defaults to desk in the data folder; a 工作台 made before stays where it is", () => {
    delete process.env.AMO_STUDIO_DESK_DIR;
    expect(service.desk.defaultFolder()).toBe(join(root, "desk"));
    const old = join(root, "文档", "AMO 工作台");
    mkdirSync(old, { recursive: true });
    const ws = store.addWorkspace({ path: old, name: "工作台" });
    const task = store.createTask({ title: "工作台主控", workspaceId: ws.id });
    store.setKv(DESK_TASK_KEY, task.id);
    service.desk.watch();
    expect(service.desk.folder()).toBe(old);
    expect(store.getKv(DESK_FOLDER_KEY)?.value).toBe(old);
  });

  it("moves the folder whole: its git, its files, its project and AGENTS.md; the old sessions archived, a new one on", async () => {
    const { lead, deskTask } = await ready();
    const from = service.desk.folder();
    await service.desk.writeFile({ path: "AMO维护/items/R1.json", text: "{}" });
    const to = join(root, "G盘", "AMO-Desk");
    const info = await service.desk.setFolder({ folder: to });
    expect(info).toMatchObject({ folder: to, ready: true, moved: { from, to, adopted: false, archived: [lead.id], leftover: null } });
    expect(existsSync(from)).toBe(false);
    expect(readFileSync(join(to, "AMO维护", "items", "R1.json"), "utf8")).toBe("{}");
    expect(readFileSync(join(to, "AGENTS.md"), "utf8")).toContain(to);
    expect(readFileSync(join(to, "AGENTS.md"), "utf8")).not.toContain(from);
    expect(git(to)).toContain("工作台：开始");
    expect(git(to)).toContain(`工作台：从 ${from} 搬到这里`);
    expect(store.getWorkspace(info.workspaceId!)!.path).toBe(to);
    expect(store.getSession(lead.id)!.archivedAt).toBeTruthy();
    const next = store.getSession(info.moved!.sessionId!)!;
    expect(next).toMatchObject({ taskId: deskTask.id, profileId: "p-ds", workspaceId: info.workspaceId });
    const first = store.listItems(next.id).find((i) => i.type === "user");
    expect(first && first.type === "user" ? first.text : "").toContain("【工作台搬家】");
    expect(first).toMatchObject({ by: { kind: "studio" } });
    // Back to the default: moved again, nothing remembered.
    delete process.env.AMO_STUDIO_DESK_DIR;
    await until(() => !["running"].includes(store.getSession(next.id)!.status));
    const back = await service.desk.setFolder({ folder: "" });
    expect(back.folder).toBe(join(root, "desk"));
    expect(store.getKv(DESK_FOLDER_KEY)).toBeFalsy();
  }, 30_000);

  it("onto another drive: copied, then the original removed", async () => {
    await ready();
    const from = service.desk.folder();
    const to = join(root, "D", "desk");
    service.desk.moveFs = { ...realFs, rename: exdev(to) };
    const info = await service.desk.setFolder({ folder: to });
    expect(info.moved).toMatchObject({ adopted: false, leftover: null });
    expect(existsSync(from) || existsSync(`${from}.amo-moving`)).toBe(false);
    expect(git(to)).toContain("工作台：开始");
  }, 30_000);

  it("a copy that fails puts everything back: the folder, its project, its sessions", async () => {
    const { lead } = await ready();
    const from = service.desk.folder();
    const wsId = service.desk.info().workspaceId!;
    const to = join(root, "D", "desk");
    mkdirSync(to, { recursive: true });
    service.desk.moveFs = {
      ...realFs,
      rename: exdev(to),
      copy: (a, b) => {
        cpSync(join(a, "AGENTS.md"), join(b, "AGENTS.md"));
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      },
    };
    await expect(service.desk.setFolder({ folder: to })).rejects.toThrow(/工作台留在原处，什么都没丢/);
    expect(existsSync(join(from, ".git")) && existsSync(join(from, "page.html"))).toBe(true);
    expect(existsSync(`${from}.amo-moving`)).toBe(false);
    expect(existsSync(join(to, "AGENTS.md"))).toBe(false);
    expect(service.desk.folder()).toBe(from);
    expect(store.getWorkspace(wsId)!.path).toBe(from);
    expect(store.getSession(lead.id)!.archivedAt).toBeFalsy();
  }, 30_000);

  it("a folder held by another program is not moved, and says to close it", async () => {
    const { lead } = await ready();
    const from = service.desk.folder();
    service.desk.moveFs = {
      ...realFs,
      rename: (a, b) => {
        if (a === from) throw Object.assign(new Error("busy"), { code: "EBUSY" });
        renameSync(a, b);
      },
    };
    await expect(service.desk.setFolder({ folder: join(root, "elsewhere") })).rejects.toThrow(/正被别的程序占着.*关掉后再搬/);
    expect(service.desk.folder()).toBe(from);
    expect(store.getSession(lead.id)!.archivedAt).toBeFalsy();
  }, 30_000);

  it("a folder held for a moment is moved: Windows lets go of a stopped process's folder a little after its exit", async () => {
    await ready();
    const from = service.desk.folder();
    const to = join(root, "elsewhere");
    let held = 3;
    service.desk.moveFs = {
      ...realFs,
      rename: (a, b) => {
        if (a === from && held-- > 0) throw Object.assign(new Error("busy"), { code: "EPERM" });
        renameSync(a, b);
      },
    };
    expect((await service.desk.setFolder({ folder: to })).moved).toMatchObject({ from, to, leftover: null });
    expect(existsSync(from)).toBe(false);
  }, 30_000);

  // The real thing on Windows: a process working in the folder (as a 主控's CLI does) holds it.
  it.runIf(process.platform === "win32")("a folder a process works in is not moved (Windows)", async () => {
    const { lead } = await ready();
    const from = service.desk.folder();
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { cwd: from, stdio: "ignore" });
    try {
      await new Promise((r) => setTimeout(r, 300));
      await expect(service.desk.setFolder({ folder: join(root, "elsewhere") })).rejects.toThrow(/正被别的程序占着/);
      expect(existsSync(join(from, ".git"))).toBe(true);
      expect(existsSync(join(root, "elsewhere"))).toBe(false);
      expect(store.getSession(lead.id)!.archivedAt).toBeFalsy();
    } finally {
      child.kill();
    }
  }, 30_000);

  it("a place that is a 工作台 already is taken up as it is; one with other files, or a 主控 in a turn, refuses", async () => {
    const { lead } = await ready();
    const from = service.desk.folder();
    const full = join(root, "full");
    mkdirSync(full);
    writeFileSync(join(full, "x.txt"), "x");
    await expect(service.desk.setFolder({ folder: full })).rejects.toThrow(/已经有别的文件/);
    await expect(service.desk.setFolder({ folder: join(from, "inner") })).rejects.toThrow(/不能在现在的工作台文件夹里面/);
    store.updateSession(lead.id, { status: "running" });
    await expect(service.desk.setFolder({ folder: join(root, "elsewhere") })).rejects.toThrow(/还在跑/);
    store.updateSession(lead.id, { status: "idle" });
    expect(store.getSession(lead.id)!.archivedAt).toBeFalsy();

    const other = join(root, "其他工作台");
    mkdirSync(join(other, ".git"), { recursive: true });
    writeFileSync(join(other, "AGENTS.md"), "# 别的工作台");
    const info = await service.desk.setFolder({ folder: other });
    expect(info.moved).toMatchObject({ adopted: true, archived: [lead.id] });
    expect(existsSync(join(from, "AGENTS.md"))).toBe(true);
    expect(readFileSync(join(other, "AGENTS.md"), "utf8")).toBe("# 别的工作台");
    expect(store.getWorkspace(info.workspaceId!)!.path).toBe(other);
  }, 30_000);
});
