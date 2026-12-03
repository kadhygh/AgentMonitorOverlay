import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelProfile, Session, Task, Workspace } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { amoToolsFor } from "../../mcp/tools.js";
import { roleCard } from "../guide/role.js";
import { squadCard } from "../../core/squads.js";
import { recordRole } from "../../core/role.js";
import { parseTemplate, SEED_TEMPLATES } from "./templates.js";

// 小队 (R3-4 第一批, 2026-12-03, plans/desk-squads.md): templates in the 工作台, a 小队's 领队 and what it may call (A2),
// its 队员 and when they wake it (A3), the reports and _amo/squads.json — only while 测试功能 「工作台」 is on.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];

let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;
let alpha: Workspace;
let work: Task;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-squads-"));
  process.env.AMO_STUDIO_DESK_DIR = join(root, "AMO 工作台");
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  mkdirSync(join(root, "alpha"));
  alpha = store.addWorkspace({ path: join(root, "alpha"), name: "alpha" });
  work = store.createTask({ title: "AMO维护 · 第 4 轮", workspaceId: alpha.id });
});

afterEach(async () => {
  service.desk.close();
  delete process.env.AMO_STUDIO_DESK_DIR;
  await servers.close();
  store.close();
  removeTempDir(root);
});

const until = async (pred: () => boolean) => {
  for (let i = 0; i < 400 && !pred(); i++) await new Promise((r) => setTimeout(r, 25));
  expect(pred()).toBe(true);
};
const idle = (id: string) => until(() => !["running"].includes(store.getSession(id)!.status));
const names = (sessionId: string) => amoToolsFor(service, { sessionId }).map((t) => t.name).filter((n) => n.startsWith("desk_"));
const userTexts = (id: string) => store.listItems(id).flatMap((i) => (i.type === "user" ? [i.text] : []));

/** The 工作台 ready with its 调度 (a session of its 主控 task). */
async function ready(): Promise<{ dispatch: Session; folder: string }> {
  service.config.updateSettings({ experimentalFeatures: ["desk"] });
  const info = await service.desk.setup();
  const deskTask = store.createTask({ title: "工作台主控", workspaceId: info.workspaceId! });
  const dispatch = await service.tasks.addSession(deskTask.id, { profileId: "p-ds" });
  service.desk.markTask({ taskId: deskTask.id });
  return { dispatch, folder: info.folder };
}

const reportLines = (folder: string, squad: string) => {
  const dir = join(folder, "_amo", "reports", squad);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => readFileSync(join(dir, f), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>));
};

describe("小队模板", () => {
  it("reads the two a 工作台 starts with, in 中文 or English, and says what is wrong with a broken one", async () => {
    for (const [name, text] of SEED_TEMPLATES) {
      const t = parseTemplate(`小队模板/${name}`, text);
      expect(t.mode).toBe("semi");
      expect(t.lead).toContain("领队");
      expect(Object.keys(t.members).sort()).toEqual(["auto", "manual", "semi"]);
    }
    const amo = parseTemplate("小队模板/AMO 维护.md", SEED_TEMPLATES[1]![1]);
    expect(amo).toMatchObject({ name: "AMO 维护", tools: ["task_create", "session_start", "message", "session_archive", "task_archive"], groups: ["duty", "issues"], area: "AMO维护", permission: "write" });
    expect(parseTemplate("x.md", "---\nname: x\nmode: auto\ntools: [task_create, 传话]\n---\n领队的话")).toMatchObject({ mode: "auto", tools: ["task_create", "message"], lead: "领队的话" });
    expect(() => parseTemplate("x.md", "没有设置")).toThrow(/第 1 行/);
    expect(() => parseTemplate("x.md", "---\nmode: 托管\n---\n")).toThrow(/第 2 行：mode 只能是/);
    expect(() => parseTemplate("x.md", "---\ntools: [飞]\n---\n")).toThrow(/没有「飞」这项能力/);

    const { folder } = await ready();
    expect(readdirSync(join(folder, "小队模板")).sort()).toEqual(["AMO 维护.md", "通用小队.md"]);
    writeFileSync(join(folder, "小队模板", "坏的.md"), "---\nmode: 托管\n---\n");
    const view = service.desk.squadsView();
    expect(view.templates.find((t) => t.name === "坏的")?.error).toMatch(/mode 只能是/);
    expect(view.templates.filter((t) => !t.error).map((t) => t.name).sort()).toEqual(["AMO 维护", "通用小队"]);
  });
});

describe("小队", () => {
  it("makes a session already there the 领队: its card says so, it is listed only what it was given, the 调度 changes that", async () => {
    const { dispatch, folder } = await ready();
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    // As Host does once it gave the session its instructions (host-process.ts): it knows its card.
    recordRole(service, lead.id);
    expect(names(lead.id)).toEqual([]);
    const { squad } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", sessionId: lead.id, grants: ["session_start", "message"], text: "接着管 AMO 维护" });
    expect(squad).toMatchObject({ name: "AMO 维护", leadSessionId: lead.id, grants: ["session_start", "message"], mode: "semi", area: join(folder, "AMO维护") });
    // The message carried the card (its role update).
    await until(() => userTexts(lead.id).some((t) => t.includes("接着管 AMO 维护") && t.includes("小队「AMO 维护」：你是领队")));
    expect(roleCard(service, lead.id)).toContain("小队「AMO 维护」：你是领队");
    expect(roleCard(service, lead.id)).toContain(join(folder, "_amo", "reports", squad.id));
    expect(names(lead.id).sort()).toEqual(["desk_message", "desk_session_start"]);
    expect(names(dispatch.id)).toEqual(expect.arrayContaining(["desk_squad_start", "desk_squad_update", "desk_task_create"]));
    await expect(service.desk.createTask(lead.id, { project: "alpha", title: "x" })).rejects.toThrow(/没有「建任务」这项能力：找调度补/);
    await expect(service.desk.startSquad(lead.id, { template: "通用小队", sessionId: lead.id })).rejects.toThrow(/只有调度/);
    await expect(service.desk.startSquad(dispatch.id, { template: "通用小队", sessionId: lead.id })).rejects.toThrow(/已经是小队「AMO 维护」的领队/);

    service.desk.updateSquad(dispatch.id, squad.id, { grant: ["task_create"], revoke: ["message"] });
    expect(names(lead.id).sort()).toEqual(["desk_session_start", "desk_task_create"]);
    // The person in the 小队 panel: the whole set.
    service.desk.updateSquad(null, squad.id, { grants: ["message"] });
    expect(names(lead.id)).toEqual(["desk_message"]);
    // The 领队's own turns are written too (its reply to the message).
    await until(() => reportLines(folder, squad.id).some((l) => l.type === "turn"));
    expect(reportLines(folder, squad.id).find((l) => l.type === "turn")).toMatchObject({ session: { id: lead.id, role: "领队" }, state: "done" });
    const lines = reportLines(folder, squad.id).filter((l) => l.type !== "turn");
    expect(lines.map((l) => l.type)).toEqual(["squad", "grant", "grant"]);
    expect(lines[2]).toMatchObject({ by: "person", before: ["task_create", "session_start"], after: ["message"] });

    // _amo/squads.json: what a page needs (plans/desk-squads.md「对外接口」).
    service.desk.writeSnapshot();
    const json = JSON.parse(readFileSync(join(folder, "_amo", "squads.json"), "utf8"));
    expect(json).toMatchObject({ version: 1, squads: [{ id: squad.id, name: "AMO 维护", template: "小队模板/AMO 维护.md", mode: "semi", grants: ["message"], lead: { sessionId: lead.id, taskId: work.id, project: "alpha" }, members: [] }] });
    expect(json.templates.map((t: { name: string }) => t.name)).toContain("通用小队");

    // 解散: no tools, no 小队 part.
    service.desk.updateSquad(dispatch.id, squad.id, { end: true });
    expect(names(lead.id)).toEqual([]);
    expect(squadCard(store, lead.id)).toBeNull();
    expect(service.desk.squadsView().squads).toEqual([]);
  }, 30_000);

  it("starts a new 领队 in a task with its card at the head of its first message, the person's session", async () => {
    const { dispatch, folder } = await ready();
    const { squad, session } = await service.desk.startSquad(dispatch.id, { template: "通用小队", taskId: work.id, text: "先看看 alpha 的待办" });
    expect(session).toMatchObject({ taskId: work.id, title: "通用小队 · 领队" });
    expect(session.reportTo).toBeUndefined();
    const first = userTexts(session.id)[0] ?? "";
    expect(first).toContain("小队「通用小队」：你是领队");
    expect(first).toContain("先看看 alpha 的待办");
    expect(squadCard(store, session.id)).toContain(join(folder, "_amo", "reports", squad.id));
    // A template changed: the 小队 follows (its card too).
    writeFileSync(join(folder, "小队模板", "通用小队.md"), SEED_TEMPLATES[0]![1].replace("你是这个小队的领队。", "你是这个小队的领队，今天先排队。"));
    service.desk.squads.reload(["小队模板/通用小队.md"]);
    expect(squadCard(store, session.id)).toContain("今天先排队");
  }, 30_000);

  it("its 队员 go by their 档: 半自动 wakes the 领队 only at a handoff, every turn is a line of the reports either way", async () => {
    const { dispatch, folder } = await ready();
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    const { squad } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", sessionId: lead.id, text: "开工" });
    await idle(lead.id);
    const before = userTexts(lead.id).length;

    const member = await service.desk.startSession(lead.id, { taskId: work.id, text: "修列表筛选", mode: "semi", item: "R4-1 · 列表筛选" });
    expect(member.reportTo).toBe(lead.id);
    expect(userTexts(member.id)[0]).toContain("小队「AMO 维护」：你是队员（档位：半自动）");
    expect(userTexts(member.id)[0]).toContain("这件事：R4-1 · 列表筛选");
    expect(roleCard(service, member.id)).toContain("decision_request 直接问人");
    await idle(member.id);
    await until(() => reportLines(folder, squad.id).some((l) => l.type === "turn" && l.session.id === member.id));
    const turn = reportLines(folder, squad.id).find((l) => l.type === "turn" && l.session.id === member.id)!;
    expect(turn).toMatchObject({ squad: squad.id, session: { role: "队员", mode: "semi", item: "R4-1 · 列表筛选" }, task: { id: work.id }, project: "alpha", turn: 1, state: "done", woke: false, commits: [] });
    // Its turn did not wake the 领队.
    await new Promise((r) => setTimeout(r, 300));
    expect(userTexts(lead.id).length).toBe(before);

    // The handoff does.
    const woke = service.sessions.reportHandoff(member.id, "列表筛选改好了，单测过了", false);
    service.desk.noteHandoff(member.id, "列表筛选改好了，单测过了", false, woke);
    expect(woke).toBe(true);
    await until(() => userTexts(lead.id).some((t) => t.includes("交接了") && t.includes("列表筛选改好了")));
    expect(reportLines(folder, squad.id).find((l) => l.type === "handoff")).toMatchObject({ text: "列表筛选改好了，单测过了", woke: true });

    // 自动: each turn reports, as before; only being stuck makes a handoff wake it on top.
    const auto = await service.desk.startSession(lead.id, { taskId: work.id, text: "跑一下测试", mode: "auto" });
    expect(service.sessions.reportWhen(auto.id)).toBe("each");
    expect(service.sessions.reportHandoff(auto.id, "做完了", false)).toBe(false);
    // 手动: the person's session, telling the 领队 at a handoff.
    const manual = await service.desk.startSession(lead.id, { taskId: work.id, text: "和人一起定方案", mode: "manual" });
    expect(manual.reportTo).toBe(lead.id);
    expect(service.sessions.reportWhen(manual.id)).toBe("handoff");
    expect(userTexts(manual.id)[0]).toContain("应人的要求开启");

    // A 领队's session_start in its own task makes a 队员 too.
    const own = await service.sessions.startPeer(lead.id, { text: "顺手看下日志", report: "handoff" });
    await until(() => !!squadCard(store, own.id));
    expect(squadCard(store, own.id)).toContain("档位：半自动");

    service.desk.writeSnapshot();
    const json = JSON.parse(readFileSync(join(folder, "_amo", "squads.json"), "utf8"));
    const members = json.squads[0].members as Array<{ sessionId: string; mode: string; item: string | null; lastTurn: unknown }>;
    expect(members.map((m) => m.sessionId)).toEqual(expect.arrayContaining([member.id, auto.id, manual.id, own.id]));
    expect(members.find((m) => m.sessionId === member.id)).toMatchObject({ mode: "semi", item: "R4-1 · 列表筛选", lastTurn: { turn: 1, state: "done" } });
    for (const s of [member, auto, manual, own]) await idle(s.id);
  }, 60_000);

  it("the 调度's own 队员 report as before (自动) and are listed as its own", async () => {
    const { dispatch, folder } = await ready();
    const s = await service.desk.startSession(dispatch.id, { taskId: work.id, text: "看看数值" });
    expect(service.sessions.reportWhen(s.id)).toBe("each");
    expect(squadCard(store, s.id)).toContain("你是调度派出去的队员（档位：自动）");
    await idle(s.id);
    await until(() => reportLines(folder, "desk").some((l) => l.type === "turn"));
    expect(reportLines(folder, "desk")[0]).toMatchObject({ squad: "desk", woke: true });
  }, 30_000);

  it("does nothing while 测试功能 「工作台」 is off", async () => {
    const { dispatch } = await ready();
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    await service.desk.startSquad(dispatch.id, { template: "AMO 维护", sessionId: lead.id, text: "开工" });
    service.config.updateSettings({ experimentalFeatures: [] });
    expect(names(lead.id)).toEqual([]);
    expect(squadCard(store, lead.id)).toBeNull();
    expect(() => service.desk.squadsView()).toThrow(/工作台没有打开/);
    await idle(lead.id);
  }, 30_000);
});
