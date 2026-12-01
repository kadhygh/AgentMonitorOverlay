import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HostEvent, ModelProfile, Session, Task, Workspace } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { amoToolsFor } from "../../mcp/tools.js";
import { DESK_TOOLS } from "./mcp.js";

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
    expect(service.desk.writeFile({ path: "AMO维护/README.md", text: "# 规则" })).toMatchObject({ path: "AMO维护/README.md" });
    expect(service.desk.readFile("/AMO维护/README.md").text).toBe("# 规则");
    expect(service.desk.list("").map((e) => e.name)).toEqual(expect.arrayContaining(["AMO维护", "_amo", "page.html"]));
    expect(service.desk.list("").map((e) => e.name)).not.toContain(".git");
    expect(() => service.desk.readFile("../studio.db")).toThrow(/不在工作台文件夹里/);
    expect(() => service.desk.readFile(join(root, "studio.db"))).toThrow(/不在工作台文件夹里/);
    expect(() => service.desk.readFile(".git/config")).toThrow(/不在工作台文件夹里/);
    expect(() => service.desk.writeFile({ path: "_amo/tasks.json", text: "{}" })).toThrow(/只读/);
    expect(() => service.desk.readFile("nothing.md")).toThrow(/没有 nothing.md/);
  });

  it("says the folder's changes and commits them; _amo/ follows AMO", async () => {
    turnOn();
    await service.desk.setup();
    const events: HostEvent[] = [];
    service.on("event", (e) => events.push(e));
    service.desk.writeFile({ path: "notes.md", text: "一行" });
    await until(() => events.some((e) => e.type === "desk.changed" && e.paths.includes("notes.md")));
    store.createTask({ title: "新任务", workspaceId: alpha.id });
    service.publish({ type: "task.upserted", task: store.listTasks().find((t) => t.title === "新任务")! });
    const tasksFile = join(service.desk.folder(), "_amo", "tasks.json");
    await until(() => readFileSync(tasksFile, "utf8").includes("新任务"));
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
    expect(names(lead.id)).toEqual(expect.arrayContaining([...DESK_TOOLS]));
    expect(names(worker.id).filter((n) => n.startsWith("desk_"))).toEqual([]);
    // Off again: nobody is listed them.
    service.config.updateSettings({ experimentalFeatures: [] });
    expect(names(lead.id).filter((n) => n.startsWith("desk_"))).toEqual([]);
  });

  it("lets the 主控 make tasks, start sessions in them, pass a word on and archive — and nobody else", async () => {
    const { lead, deskTask } = await ready();
    const worker = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await expect(service.desk.createTask(worker.id, { project: "alpha", title: "x" })).rejects.toThrow(/只有工作台主控/);
    await expect(service.desk.createTask(lead.id, { project: "工作台", title: "x" })).rejects.toThrow(/工作台自己的项目/);

    const { task, session } = await service.desk.createTask(lead.id, { project: "alpha", title: "加一种掉落", description: "掉落表加金币", text: "先读 README", report: false });
    expect(task).toMatchObject({ workspaceId: alpha.id, title: "加一种掉落", description: "掉落表加金币" });
    expect(session).toMatchObject({ taskId: task.id, startedBy: lead.id });
    const first = store.listItems(session!.id).find((i) => i.type === "user");
    expect(first && first.type === "user" ? first.text : "").toContain("【由工作台主控「");

    const other = await service.desk.startSession(lead.id, { taskId: work.id, text: "看看数值", report: false });
    expect(other).toMatchObject({ taskId: work.id, startedBy: lead.id });

    expect(await service.desk.message(lead.id, { taskId: task.id, text: "顺便改下标题" })).toMatchObject({ sessionId: session!.id });
    await expect(service.desk.message(lead.id, { sessionId: lead.id, text: "x" })).rejects.toThrow(/不用给自己传话/);

    await expect(service.desk.archiveSession(lead.id, { sessionId: lead.id })).rejects.toThrow(/不能归档你自己/);
    await expect(service.desk.archiveTask(lead.id, { taskId: deskTask.id })).rejects.toThrow(/工作台主控自己的任务/);
    await until(() => !["running"].includes(store.getSession(other.id)!.status));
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
