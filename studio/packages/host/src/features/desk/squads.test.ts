import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMBER_ROLES, type ModelProfile, type Session, type SessionItem, type Task, type Workspace } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { withDelivery } from "../../runtime/items.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { sessionGroups, type ToolsSubject } from "../../mcp/groups.js";
import { toolContext } from "../../mcp/tool-kit.js";
import { amoToolsFor, listedTools } from "../../mcp/tools.js";
import { roleCard, roleCardFor } from "../guide/role.js";
import { MEMBER_ROLE_CARD, personTyped, readMembers, readSquads, squadCard, squadLedBy, startingLeads, writeSquads } from "../../core/squads.js";
import { decisionPage } from "../remote/decisions.js";
import { CLAUDE_INSTRUCTIONS_MAX, recordRole, roleUpdate } from "../../core/role.js";
import { PERSON } from "../../runtime/runtime.js";
import { newId } from "../../store/store.js";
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
const roleUpdates = (id: string) => userTexts(id).filter((t) => t.includes("## 小队「")).length;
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
    expect(names(lead.id).sort()).toEqual(["desk_message", "desk_session_start", "desk_squad_update", "desk_tell"]);
    expect(names(dispatch.id)).toEqual(expect.arrayContaining(["desk_squad_start", "desk_squad_update", "desk_task_create"]));
    await expect(service.desk.createTask(lead.id, { project: "alpha", title: "x" })).rejects.toThrow(/没有「建任务」这项能力：找调度补/);
    await expect(service.desk.startSquad(lead.id, { template: "通用小队", sessionId: lead.id })).rejects.toThrow(/只有调度/);
    await expect(service.desk.startSquad(dispatch.id, { template: "通用小队", sessionId: lead.id })).rejects.toThrow(/已经是小队「AMO 维护」的领队/);

    service.desk.updateSquad(dispatch.id, squad.id, { grant: ["task_create"], revoke: ["message"] });
    expect(names(lead.id).sort()).toEqual(["desk_session_start", "desk_squad_update", "desk_task_create", "desk_tell"]);
    // The person in the 小队 panel: the whole set.
    service.desk.updateSquad(null, squad.id, { grants: ["message"] });
    expect(names(lead.id)).toEqual(["desk_message", "desk_tell", "desk_squad_update"]);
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

    // 归档: no tools, no 小队 part; the 领队 is in a task, so it stays.
    await idle(lead.id);
    await service.desk.updateSquad(dispatch.id, squad.id, { end: true });
    expect(names(lead.id)).toEqual([]);
    expect(squadCard(store, lead.id)).toBeNull();
    expect(store.getSession(lead.id)?.archivedAt).toBeNull();
    expect(service.desk.squadsView()).toMatchObject({ squads: [], archived: [{ id: squad.id, name: "AMO 维护", sessions: 0 }] });
    await expect(service.desk.updateSquad(null, squad.id, { grants: ["message"] })).rejects.toThrow(/已经归档了/);
    // 恢复 (the 调度 too): what it had.
    await service.desk.updateSquad(dispatch.id, squad.id, { end: false });
    expect(names(lead.id)).toEqual(["desk_message", "desk_tell", "desk_squad_update"]);
    // One 解散 before 12-07 (nothing kept of what it had): the template's.
    writeSquads(store, readSquads(store).map((s) => ({ ...s, endedAt: "2026-12-05T00:00:00.000Z", grants: [] })));
    await service.desk.updateSquad(null, squad.id, { end: false });
    expect(names(lead.id)).toHaveLength(7);
  }, 30_000);

  it("starts a new 领队 in a project, the 小队's own and in no task, with its card at the head of its first message, the person's session", async () => {
    const { dispatch, folder } = await ready();
    const { squad, session } = await service.desk.startSquad(dispatch.id, { template: "通用小队", project: "alpha", text: "先看看 alpha 的待办" });
    expect(session).toMatchObject({ taskId: null, squadId: squad.id, workspaceId: alpha.id, title: "通用小队 · 领队" });
    expect(session.reportTo).toBeUndefined();
    const first = userTexts(session.id)[0] ?? "";
    expect(first).toContain("小队「通用小队」：你是领队");
    expect(first).toContain("先看看 alpha 的待办");
    expect(first).toContain(join(folder, "_amo", "reports", squad.id));
    expect(squadCard(store, session.id)).toContain(join(folder, "_amo", "reports", squad.id));
    // A template changed: the 小队 follows (its card too).
    writeFileSync(join(folder, "小队模板", "通用小队.md"), SEED_TEMPLATES[0]![1].replace("你是这个小队的领队。", "你是这个小队的领队，今天先排队。"));
    service.desk.squads.reload(["小队模板/通用小队.md"]);
    expect(squadCard(store, session.id)).toContain("今天先排队");
  }, 30_000);

  it("a new 领队 counts as one before its session exists; when it does not start, no 小队 is left (R5-6)", async () => {
    const { dispatch, folder } = await ready();
    const real = service.tasks.startSession.bind(service.tasks);
    const start = vi.spyOn(service.tasks, "startSession");
    const deskOf = (subject: ToolsSubject) => listedTools(service, null, subject).map((t) => t.name).filter((n) => n.startsWith("desk_")).sort();
    const left = () => [readSquads(store).length, startingLeads.size, existsSync(join(folder, "_amo", "reports")) ? readdirSync(join(folder, "_amo", "reports")).length : 0];
    const asks = [
      () => service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", grants: ["message"] }),
      () => service.desk.startSquadByPerson({ template: "AMO 维护", grants: ["message"], workspaceId: alpha.id, session: { profileId: "p-ds", text: "开工" } }),
    ];
    for (const ask of asks) {
      // Refused before there is a session.
      start.mockRejectedValueOnce(new Error("no model"));
      await expect(ask()).rejects.toThrow("no model");
      expect(left()).toEqual([0, 0, 0]);
      // Its session is stored, on record as the 领队, and then its first message fails.
      start.mockImplementationOnce(async (owner, ws, input, by) => {
        const s = await real(owner, ws, input, by);
        expect(squadLedBy(store, s.id)?.id).toBe(owner.squadId);
        expect(left()).toEqual([1, 0, 1]);
        throw new Error("no process");
      });
      await expect(ask()).rejects.toThrow("no process");
      expect(left()).toEqual([0, 0, 0]);
    }
    for (const ask of asks) {
      start.mockImplementationOnce((owner, ws, input, by) => {
        const subject = { ...owner, workspaceId: ws.id, kind: "main" as const, runtime: "dsh" as const };
        expect(deskOf(subject)).toEqual(["desk_message", "desk_squad_update", "desk_tell"]);
        expect(roleCardFor(service, subject)).toMatch(/角色：小队领队[\s\S]*小队「AMO 维护」：你是领队[\s\S]*AMO 工具组：带着 [^；]*issues、duty/);
        // Another session about to start has none.
        expect(deskOf({ ...subject, squadId: undefined, taskId: work.id })).toEqual([]);
        return real(owner, ws, input, by);
      });
      const { squad } = await ask();
      // Nor has one started in the 小队 once its 领队 is there.
      expect(deskOf({ taskId: null, topicId: null, squadId: squad.id, workspaceId: alpha.id, kind: "main", runtime: "dsh" })).toEqual([]);
      expect(reportLines(folder, squad.id).filter((l) => l.event === "started")).toHaveLength(1);
    }
    expect(left()).toEqual([2, 0, 2]);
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

    // 自动 wakes it at a handoff too (the user 12-04, R3-4 第二批 b); each turn only with report: each.
    const auto = await service.desk.startSession(lead.id, { taskId: work.id, text: "跑一下测试", mode: "auto" });
    expect(service.sessions.reportWhen(auto.id)).toBe("handoff");
    expect(roleCard(service, auto.id)).not.toContain("每一轮做完");
    const each = await service.desk.startSession(lead.id, { taskId: work.id, text: "盯着 CI", mode: "auto", report: "each" });
    expect(service.sessions.reportWhen(each.id)).toBe("each");
    expect(service.sessions.reportHandoff(each.id, "做完了", false)).toBe(false);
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
    for (const s of [member, auto, each, manual, own]) await idle(s.id);
  }, 60_000);

  it("a 领队's 「@队员·…」 (R6-8): desk_session_start takes its setup — the person's model, permission and words win over the 领队's", async () => {
    const { dispatch } = await ready();
    const { session: lead } = await service.desk.startSquad(dispatch.id, { template: "通用小队", project: "alpha", text: "带 alpha" });
    await idle(lead.id);
    const start = amoToolsFor(service, { sessionId: lead.id }).find((t) => t.name === "desk_session_start")!;
    // In the schema, or the MCP layer drops them before they reach startSession.
    expect(Object.keys(start.inputSchema)).toEqual(expect.arrayContaining(["setup", "fast"]));
    const answer = async (args: Record<string, unknown>) => (await start.run(args as never)) as { isError?: boolean; content: Array<{ text: string }> };
    expect((await answer({ text: "改列表", setup: "队员·DS·默认强度" })).content[0]!.text).toMatch(/人还没在发给你的消息里 @ 过子会话/);
    service.sessions.rememberSetups(lead.id, [{ name: "队员·DS·默认强度", profileId: "p-ds", model: null, permission: "read-only", extra: "只改 ui 包" }]);
    const out = await answer({ text: "改列表", setup: "@队员·DS·默认强度", permission: "write", item: "R1 · 列表" });
    expect(out.isError ? out.content[0]!.text : "ok").toBe("ok");
    const member = store.listSessions().find((s) => s.title === "R1 · 列表")!;
    expect(member).toMatchObject({ squadId: lead.squadId, profileId: "p-ds", options: { permission: "read-only" } });
    expect(userTexts(member.id)[0]).toContain("改列表\n\n【人对这个队员补充的话（@队员·DS·默认强度）】\n只改 ui 包");
    await idle(member.id);
  });

  it("a 小队 without a task (R3-25): its 队员 are its own; 事项, states, 归档 and 恢复", async () => {
    const { dispatch, folder } = await ready();
    const { squad, session: lead } = await service.desk.startSquad(dispatch.id, { template: "通用小队", project: "alpha", text: "带 alpha" });
    await idle(lead.id);
    mkdirSync(join(root, "beta"));
    const beta = store.addWorkspace({ path: join(root, "beta"), name: "beta" });
    // No taskId: the 小队's own, in the 领队's folder unless told another. The 调度 still names a task.
    const a = await service.desk.startSession(lead.id, { text: "改列表", item: "R1 · 列表" });
    const b = await service.desk.startSession(lead.id, { text: "改筛选", workspace: "beta", mode: "manual" });
    expect(a).toMatchObject({ taskId: null, squadId: squad.id, workspaceId: alpha.id, reportTo: lead.id, title: "R1 · 列表" });
    expect(b).toMatchObject({ taskId: null, squadId: squad.id, workspaceId: beta.id });
    await expect(service.desk.startSession(dispatch.id, { text: "x" })).rejects.toThrow(/taskId is required/);
    await idle(a.id);
    await idle(b.id);
    // What a 队员 opens is under it, the 小队's too.
    const sub = await service.sessions.startPeer(a.id, { text: "查一下接口", title: "查接口" });
    await idle(sub.id);
    const seen = () => service.desk.squadsView().squads[0]!.sessions;
    const of = (id: string) => seen().find((s) => s.sessionId === id)!;
    expect(seen().map((s) => [s.sessionId, s.role, s.parentId])).toEqual([
      [lead.id, "lead", null],
      [a.id, "member", lead.id],
      [sub.id, "sub", a.id],
      [b.id, "member", lead.id],
    ]);
    expect(service.snapshot().squads?.[0]?.sessions).toHaveLength(4);
    expect(of(b.id)).toMatchObject({ mode: "manual", item: null, items: [], folder: beta.path, project: "beta", taskId: null });
    await until(() => of(a.id).state === "idle");

    // The handoff is of the 事项 it is on; the next one comes with a message. The same one again is not a new one.
    service.desk.noteHandoff(a.id, "列表好了", false, true);
    expect(of(a.id)).toMatchObject({ state: "handed", item: "R1 · 列表", items: [{ item: "R1 · 列表", handoffAt: expect.any(String) }] });
    const role = roleUpdates(a.id);
    await amoToolsFor(service, { sessionId: lead.id }).find((t) => t.name === "session_send")!.run({ sessionId: a.id, text: "再改分组", item: "R2 · 分组" });
    await until(() => userTexts(a.id).some((t) => t.includes("这件事：R2 · 分组\n再改分组")));
    await idle(a.id);
    expect(roleUpdates(a.id)).toBe(role);
    await service.desk.message(lead.id, { sessionId: a.id, text: "分组里再补一条", item: "R2 · 分组" });
    await idle(a.id);
    expect(of(a.id).items.map((i) => [i.item, !!i.handoffAt])).toEqual([["R1 · 列表", true], ["R2 · 分组", false]]);
    expect(roleCard(service, a.id)).toContain("这件事：R2 · 分组");
    await until(() => of(a.id).state === "idle");
    // Named with a message that waits for its turn to end: a handoff before then is still of the one it is on.
    service.desk.squads.give(a.id, "R3 · 排序", true);
    service.desk.noteHandoff(a.id, "分组好了", false, true);
    expect(of(a.id).item).toBe("R2 · 分组");
    service.desk.squads.settleItems(store.getSession(a.id)!);
    expect(of(a.id).items.map((i) => [i.item, !!i.handoffAt])).toEqual([["R1 · 列表", true], ["R2 · 分组", true], ["R3 · 排序", false]]);
    // Not someone else's 队员.
    await expect(service.desk.message(dispatch.id, { sessionId: a.id, text: "x", item: "别的" })).rejects.toThrow(/不是你的队员/);

    // Stuck at its handoff; a command left running; a question.
    service.desk.noteHandoff(b.id, "缺权限", true, true);
    expect(of(b.id).state).toBe("stuck");
    const bg = store.appendItem({ id: "i-bg", sessionId: sub.id, createdAt: new Date().toISOString(), type: "background", taskId: "bg1", command: "npm run e2e", state: "running", startedAt: "2026-12-07T08:00:00.000Z" } as SessionItem);
    expect(of(sub.id)).toMatchObject({ state: "background", background: [{ command: "npm run e2e", description: null, startedAt: "2026-12-07T08:00:00.000Z" }] });
    store.replaceItem({ ...bg, state: "completed" } as SessionItem);
    expect(of(sub.id).state).toBe("idle");
    const question = service.collab.requestDecisionFromSession(b.id, "用哪个？", ["甲", "乙"]);
    expect(of(b.id).state).toBe("asking");
    expect(question.taskId).toBeNull();
    expect(decisionPage(store, undefined).cards).toContainEqual(expect.objectContaining({ id: question.id, source: expect.stringContaining(`${squad.name} · 队员`) }));
    const json = service.desk.squads.snapshot(PROFILES) as { squads: Array<{ members: unknown[]; sessions: unknown[] }> };
    expect(json.squads[0]!.members).toContainEqual(expect.objectContaining({ sessionId: b.id, state: "asking", stateLabel: "在问你", folder: beta.path, startedBy: lead.id, handoff: expect.objectContaining({ stuck: true }) }));
    expect(json.squads[0]!.sessions).toHaveLength(4);

    // R4-32: what it wants to send through 中转, and a 留言 for it that waits (先问), whatever it does itself.
    expect(of(a.id).waits).toBeUndefined();
    const ask = { id: "ts1", sessionId: a.id, kind: "ask", to: "程序老李", title: "背包上限存哪", threadId: null, body: "x", questions: [], files: [], state: "pending", createdAt: new Date().toISOString(), decidedAt: null };
    store.setKv("teamrelay.sends", JSON.stringify([ask, { ...ask, id: "ts0", state: "sent" }]));
    store.setSessionAskFirst(a.id, true);
    service.collab.sendMail(b.id, { kind: "session", sessionId: a.id }, "先别改\n列表");
    expect(of(a.id).waits).toEqual([{ kind: "relay", text: "想用中转找 程序老李：背包上限存哪" }, { kind: "mail", text: "留言：先别改 列表" }]);
    store.setKv("teamrelay.sends", "[]");
    for (const m of store.listMail({ states: ["unread"] })) service.collab.updateMail(m.id, { state: "dismissed" });
    expect(of(a.id).waits).toBeUndefined();
    store.setSessionAskFirst(a.id, false);

    // 归档: not while one is in a turn; then its own go with it, and come back with it.
    const alone = await service.desk.startSession(lead.id, { taskId: work.id, text: "在任务里做的" });
    await idle(alone.id);
    store.updateSession(b.id, { status: "running" });
    await expect(service.desk.updateSquad(null, squad.id, { end: true })).rejects.toThrow(/还有 1 个会话在跑/);
    store.updateSession(b.id, { status: "idle" });
    await service.sessions.archive(sub.id);
    await service.desk.updateSquad(null, squad.id, { end: true });
    expect([lead, a, b, sub, alone].map((s) => !!store.getSession(s.id)!.archivedAt)).toEqual([true, true, true, true, false]);
    expect(service.desk.squadsView().archived).toMatchObject([{ id: squad.id, sessions: 3 }]);
    await expect(service.sessions.startPeer(a.id, { text: "x" })).rejects.toThrow(/小队已归档/);
    await service.desk.updateSquad(null, squad.id, { end: false });
    // The one archived before it stays archived.
    expect([lead, a, b, sub].map((s) => !!store.getSession(s.id)!.archivedAt)).toEqual([false, false, false, true]);
    expect(names(lead.id).sort()).toEqual(["desk_message", "desk_session_archive", "desk_session_start", "desk_squad_update", "desk_task_create", "desk_tell"]);
    expect(reportLines(folder, squad.id).filter((l) => l.type === "squad").map((l) => l.event)).toEqual(["started", "ended", "restored"]);
  }, 60_000);

  it("改名 (R4-6) is of the name only; of several with one name none is guessed", async () => {
    const { dispatch, folder } = await ready();
    const start = async (text: string) => {
      const r = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text });
      await idle(r.session.id);
      return r;
    };
    const { squad, session: lead } = await start("第一队");
    const { squad: twin } = await start("第二队");
    const member = await service.desk.startSession(lead.id, { text: "改列表", item: "R1 · 列表" });
    await idle(member.id);
    await idle(lead.id);
    for (const id of [lead.id, member.id]) recordRole(service, id);
    const ask = service.collab.requestDecisionFromSession(member.id, "先修哪个？", ["列表", "筛选"]);
    expect(ask.squad?.name).toBe("AMO 维护");
    const record = (id: string) => readSquads(store).find((s) => s.id === id)!;
    const before = record(squad.id);

    // Two of one name: by name neither is changed nor archived; by id the one meant.
    await expect(service.desk.updateSquad(dispatch.id, "AMO 维护", { name: "x" })).rejects.toThrow(/有 2 个小队叫「AMO 维护」.*用 id/);
    await expect(service.desk.updateSquad(dispatch.id, "AMO 维护", { end: true })).rejects.toThrow(/用 id/);
    await service.desk.updateSquad(null, squad.id, { name: "  第 5 轮  " });
    expect(record(squad.id)).toEqual({ ...before, name: "第 5 轮", firstName: "AMO 维护" });
    expect(record(twin.id).name).toBe("AMO 维护");
    expect([lead.id, member.id].map((id) => store.getSession(id)!.title)).toEqual(["AMO 维护 · 领队", "R1 · 列表"]);
    // At once, without the wait for the next snapshot; the open question too, and it is not written as asked again.
    expect(JSON.parse(readFileSync(join(folder, "_amo", "squads.json"), "utf8")).squads.map((s: { name: string }) => s.name).sort()).toEqual(["AMO 维护", "第 5 轮"]);
    expect(store.getDecision(ask.id)).toMatchObject({ state: "open", squad: { id: squad.id, name: "第 5 轮", item: "R1 · 列表" } });
    expect(reportLines(folder, squad.id).filter((l) => l.type === "asked")).toHaveLength(1);
    expect(reportLines(folder, squad.id).filter((l) => l.event === "changed")).toMatchObject([{ by: "person", name: "第 5 轮" }]);
    // The 领队 is told with its next message; a 队员's card does not come again for it.
    expect(roleUpdate(service, lead.id).lines.join(" ")).toContain("小队「第 5 轮」：你是领队");
    expect(roleUpdate(service, member.id).lines).toEqual([]);
    expect(squadCard(store, member.id)).toContain("小队「第 5 轮」：你是队员");
    // Empty or the same: nothing.
    await service.desk.updateSquad(null, squad.id, { name: "   " });
    await service.desk.updateSquad(null, squad.id, { name: "第 5 轮" });
    expect(reportLines(folder, squad.id).filter((l) => l.event === "changed")).toHaveLength(1);

    // One live and one archived of a name: 归档 and 改名 mean the live one, 恢复 the archived one.
    await service.desk.updateSquad(null, twin.id, { end: true });
    await expect(service.desk.updateSquad(null, twin.id, { name: "旧的" })).rejects.toThrow(/已经归档了/);
    await service.desk.updateSquad(null, squad.id, { name: "AMO 维护" });
    expect((await service.desk.updateSquad(dispatch.id, "AMO 维护", { mode: "auto" })).id).toBe(squad.id);
    expect(await service.desk.updateSquad(dispatch.id, "AMO 维护", { end: false })).toMatchObject({ id: twin.id, endedAt: null });
  }, 60_000);

  it("the 调度's own 队员 are 自动, wake it at a handoff like the rest, and are listed as its own", async () => {
    const { dispatch, folder } = await ready();
    const s = await service.desk.startSession(dispatch.id, { taskId: work.id, text: "看看数值" });
    expect(service.sessions.reportWhen(s.id)).toBe("handoff");
    expect(squadCard(store, s.id)).toContain("你是调度派出去的队员（档位：自动）");
    await idle(s.id);
    await until(() => reportLines(folder, "desk").some((l) => l.type === "turn"));
    expect(reportLines(folder, "desk").find((l) => l.type === "turn")).toMatchObject({ squad: "desk", woke: false });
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

  it("counts a usage limit as stuck, and takes a turn's commits from what git printed (R3-4 第一批's 没验)", async () => {
    const { dispatch, folder } = await ready();
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    const { squad } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", sessionId: lead.id, text: "开工" });
    await idle(lead.id);
    const member = await service.desk.startSession(lead.id, { taskId: work.id, text: "修一下", mode: "semi" });
    await idle(member.id);
    await until(() => reportLines(folder, squad.id).some((l) => l.type === "turn" && l.session.id === member.id));
    const before = userTexts(lead.id).length;
    // A second turn, as a runtime leaves it: a commit printed by git in a worktree, then the usage limit.
    const at = new Date(Date.now() + 1000).toISOString();
    const turnId = newId("turn");
    store.appendItem({ id: newId("item"), sessionId: member.id, createdAt: at, type: "tool", name: "Bash", summary: "git commit", status: "completed", detail: "[studio/desk 1a2b3c4d] fix(studio): 列表筛选\n 2 files changed\n" } as never);
    store.appendItem({ id: turnId, sessionId: member.id, createdAt: at, type: "turn", turnId, state: "completed", startedAt: at, endedAt: new Date(Date.now() + 2000).toISOString() } as never);
    store.updateSession(member.id, { wake: { limit: { resetsAt: null, message: "You've hit your session limit", autoContinue: false } } });
    const s = store.getSession(member.id)!;
    service.desk.squads.turnEnded(s);
    (service.sessions as unknown as { checkReport(s: Session): void }).checkReport(s);
    const line = reportLines(folder, squad.id).filter((l) => l.type === "turn" && l.session.id === member.id).at(-1)!;
    expect(line).toMatchObject({ turn: 2, state: "limit", commits: ["1a2b3c4d"], woke: true });
    await until(() => userTexts(lead.id).length > before);
  }, 30_000);
});

describe("小队 第二批", () => {
  it("the person starts a 小队: a new 领队 in a project with its card first (R3-25: no task), or 设为领队 told with the next message", async () => {
    const { folder } = await ready();
    await expect(service.desk.startSquadByPerson({ template: "通用小队", workspaceId: alpha.id, session: { profileId: "p-ds" } })).rejects.toThrow(/写第一句话/);
    const { squad, session } = await service.desk.startSquadByPerson({ template: "通用小队", grants: ["session_start"], workspaceId: alpha.id, session: { profileId: "p-ds", text: "把 alpha 的待办理一遍\n细节随后说" } });
    expect(session.title).toBe("把 alpha 的待办理一遍");
    expect(squad).toMatchObject({ name: "通用小队", grants: ["session_start"], lead: { sessionId: session.id, taskId: null, project: "alpha" } });
    expect(session).toMatchObject({ taskId: null, squadId: squad.id, workspaceId: alpha.id });
    expect(userTexts(session.id)[0]).toMatch(/^## 小队「通用小队」：你是领队[\s\S]*把 alpha 的待办理一遍/);
    expect(names(session.id)).toEqual(["desk_session_start", "desk_tell", "desk_squad_update"]);
    expect(reportLines(folder, squad.id)[0]).toMatchObject({ type: "squad", event: "started", by: "person" });
    await idle(session.id);

    // 设为领队 without a message: nothing goes in now; the next message carries the card.
    const other = store.createTask({ title: "beta 的活", workspaceId: alpha.id });
    const s2 = await service.tasks.addSession(other.id, { profileId: "p-ds", text: "你好" });
    await idle(s2.id);
    recordRole(service, s2.id);
    const count = userTexts(s2.id).length;
    await service.desk.startSquadByPerson({ template: "AMO 维护", sessionId: s2.id });
    expect(userTexts(s2.id).length).toBe(count);
    await service.sessions.sendMessage(s2.id, "接着做");
    await until(() => userTexts(s2.id).some((t) => t.includes("接着做") && t.includes("小队「AMO 维护」：你是领队")));
    await idle(s2.id);
    // Not in the 工作台's own folder.
    await expect(service.desk.startSquadByPerson({ template: "通用小队", workspaceId: service.desk.info().workspaceId!, session: { profileId: "p-ds", text: "x" } })).rejects.toThrow(/工作台自己的文件夹里开的是调度/);
  }, 30_000);

  it("设为领队 takes in the sessions it opened before, and a 小队's 执行 sessions are named by their place there (R3-15)", async () => {
    const { folder } = await ready();
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    expect(roleCard(service, lead.id)).toContain("你在 AMO Studio 里的角色：执行");
    const own = await service.sessions.startPeer(lead.id, { text: "顺手看下日志", report: "handoff" });
    const forPerson = await service.sessions.startPeer(lead.id, { text: "和人一起看", forPerson: true });
    const gone = await service.sessions.startPeer(lead.id, { text: "看完了" });
    for (const s of [own, forPerson, gone]) await idle(s.id);
    await service.sessions.archivePeer(lead.id, { sessionId: gone.id });
    recordRole(service, own.id);
    const { squad } = await service.desk.startSquadByPerson({ template: "AMO 维护", sessionId: lead.id });
    // Joined at once, on the 档 adopt() gives one opened later; the archived one not.
    const members = readMembers(store);
    expect(members[own.id]).toMatchObject({ squad: squad.id, mode: "semi" });
    expect(members[forPerson.id]).toMatchObject({ squad: squad.id, mode: "manual" });
    expect(members[gone.id]).toBeUndefined();
    service.desk.writeSnapshot();
    const json = JSON.parse(readFileSync(join(folder, "_amo", "squads.json"), "utf8"));
    expect(json.squads[0].members.map((m: { sessionId: string }) => m.sessionId).sort()).toEqual([own.id, forPerson.id].sort());
    // Its next message tells it.
    expect(roleUpdate(service, own.id).lines.join("\n")).toContain("小队「AMO 维护」：你是队员（档位：半自动）");
    // The card's head says what it is in the 小队, not 执行.
    expect(roleCard(service, lead.id)).toContain("你在 AMO Studio 里的角色：小队领队");
    expect(roleCard(service, lead.id)).not.toContain("角色：执行");
    expect(roleCard(service, lead.id)).not.toContain("你是执行");
    expect(roleCard(service, own.id)).toContain("你在 AMO Studio 里的角色：小队队员");
    expect(roleCard(service, own.id)).not.toContain("你是执行");
  }, 30_000);

  it("desk_session_start's workspace: a 队员 in the 领队's own task works in another project's folder (R3-16)", async () => {
    const { dispatch } = await ready();
    mkdirSync(join(root, "alpha-duty"));
    const duty = store.addWorkspace({ path: join(root, "alpha-duty"), name: "alpha-duty" });
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    await service.desk.startSquad(dispatch.id, { template: "AMO 维护", sessionId: lead.id, text: "开工" });
    await idle(lead.id);
    // Listed with the parameter, and the 领队 is told of it.
    const tool = amoToolsFor(service, { sessionId: lead.id }).find((t) => t.name === "desk_session_start")!;
    expect(Object.keys(tool.inputSchema)).toContain("workspace");
    expect(roleCard(service, lead.id)).toMatch(/desk_session_start 不填 taskId：队员归你的小队，不用任务；[^。]*workspace 填/);
    const member = await service.desk.startSession(lead.id, { taskId: work.id, workspace: join(root, "alpha-duty"), text: "修列表筛选", item: "R9-1 · 列表筛选" });
    expect(member).toMatchObject({ taskId: work.id, workspaceId: duty.id });
    expect(userTexts(member.id)[0]).toContain(`你在项目「alpha-duty」的文件夹 ${duty.path} 里工作`);
    expect(squadCard(store, member.id)).toContain("这件事：R9-1 · 列表筛选");
    await idle(member.id);
    await expect(service.desk.startSession(lead.id, { taskId: work.id, workspace: "没有这个项目", text: "x" })).rejects.toThrow(/project 没有这个项目 not found/);
  }, 30_000);

  it("a 队员 that is its task's 主控 by the routing gets one line for it, not the 任务主控's card (R3-16)", async () => {
    const { dispatch } = await ready();
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    await service.desk.startSquad(dispatch.id, { template: "AMO 维护", sessionId: lead.id, text: "开工" });
    await idle(lead.id);
    // 手动: opened for the person (no startedBy), the first session of a new task — its 主控 by the routing.
    const { task, session } = await service.desk.createTask(lead.id, { project: "alpha", title: "R9-2 · 和人一起看", text: "和人一起看列表", mode: "manual" });
    const member = session!;
    await idle(member.id);
    expect(store.getTask(task.id)?.leadSessionId ?? null).toBeNull();
    expect(roleCard(service, member.id)).toContain("这个任务里别的执行会话的结果、别的任务给这个任务的来信，会先交到你这里");
    expect(roleCard(service, member.id)).not.toContain("的**主控**");
    // Its first message (its instructions were made before it joined) says what does not count.
    expect(userTexts(member.id)[0]).toContain("角色卡开头写的「执行」，或者说你是这个任务的「任务主控」的那段，都不算：你是小队队员");
    // Its role update when it becomes a task's 主控 is the line too.
    recordRole(service, member.id);
    const raw = JSON.parse(store.getKv(`role-stamp:${member.id}`)!.value);
    store.setKv(`role-stamp:${member.id}`, JSON.stringify({ ...raw, taskLead: false }));
    const update = roleUpdate(service, member.id).lines.join("\n");
    expect(update).toContain("会先交到你这里");
    expect(update).not.toContain("的**主控**");
  }, 30_000);

  it("a 队员's question says its 小队 and 哪件事, is written to the reports when asked and answered, and wakes no 领队", async () => {
    const { dispatch, folder } = await ready();
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    const { squad } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", sessionId: lead.id, text: "开工" });
    await idle(lead.id);
    const member = await service.desk.startSession(lead.id, { taskId: work.id, text: "修列表", mode: "semi", item: "R4-2 · 列表" });
    await idle(member.id);
    const before = userTexts(lead.id).length;
    const d = service.collab.requestDecisionFromSession(member.id, "按时间还是按名字排？", ["按时间", "按名字"]);
    expect(d.squad).toEqual({ id: squad.id, name: "AMO 维护", item: "R4-2 · 列表", role: "队员" });
    service.collab.answerDecision(d.id, "按时间");
    const lines = reportLines(folder, squad.id).filter((l) => l.type === "asked" || l.type === "answered");
    expect(lines).toMatchObject([
      { type: "asked", decision: d.id, question: "按时间还是按名字排？", options: ["按时间", "按名字"], session: { id: member.id, role: "队员", item: "R4-2 · 列表" } },
      { type: "answered", decision: d.id, state: "answered", answer: "按时间" },
    ]);
    await new Promise((r) => setTimeout(r, 300));
    expect(userTexts(lead.id).length).toBe(before);
    // Not in a 小队: no tag.
    const plain = await service.tasks.addSession(store.createTask({ title: "别的", workspaceId: alpha.id }).id, { profileId: "p-ds" });
    expect(service.collab.requestDecisionFromSession(plain.id, "问", []).squad).toBeUndefined();
    await idle(member.id);
  }, 30_000);

  it("what the person said to a 队员 directly: a line of the reports, and with the report that wakes the 领队", async () => {
    const { dispatch, folder } = await ready();
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    const { squad } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", sessionId: lead.id, text: "开工" });
    await idle(lead.id);
    const member = await service.desk.startSession(lead.id, { taskId: work.id, text: "修列表", mode: "semi" });
    await idle(member.id);
    // The 领队's 传话 is not the person's.
    await service.desk.message(lead.id, { sessionId: member.id, text: "先别动接口" });
    await idle(member.id);
    await service.sessions.sendMessage(member.id, "直接改成按时间排，\n不用等领队");
    await idle(member.id);
    await until(() => reportLines(folder, squad.id).some((l) => l.type === "person"));
    expect(reportLines(folder, squad.id).filter((l) => l.type === "person")).toMatchObject([{ session: { id: member.id, role: "队员" }, text: "直接改成按时间排，\n不用等领队" }]);
    await idle(member.id);
    service.sessions.reportHandoff(member.id, "改好了", false);
    await until(() => userTexts(lead.id).some((t) => t.includes("交接了") && t.includes("这段时间人直接对它说过的话（1 条）") && t.includes("直接改成按时间排， / 不用等领队")));
    // Told once: the next wake does not repeat it.
    service.sessions.reportHandoff(member.id, "又改了一点", false);
    await until(() => userTexts(lead.id).some((t) => t.includes("又改了一点")));
    expect(userTexts(lead.id).find((t) => t.includes("又改了一点"))).not.toContain("人直接对它说过的话");
    await idle(lead.id);
  }, 30_000);

  // R3-22 (2026-12-05): the AMO 维护 领队 was handed 「12-03 21:07：先修 main.ts:613…」 with a report of 12-04 — said to
  // its 队员 a day before, under a Host that kept no mark of what it told (the mark came with R3-4 第二批); without a mark
  // every word since the session's start went along.
  it("what the person said goes with a report only once: a session with no mark yet starts from its last report", async () => {
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    const member = await service.sessions.startPeer(lead.id, { text: "查 e2e 慢在哪" });
    await idle(member.id);
    await service.sessions.sendMessage(member.id, "先修 main.ts:613，再跑一次全量");
    await idle(member.id);
    await until(() => userTexts(lead.id).some((t) => t.includes("先修 main.ts:613")));
    // A Host from before the mark: the report went out, nothing noted.
    store.deleteKv(`report-person:${member.id}`);
    await idle(lead.id);
    const reports = () => store.listMailFrom(member.id).filter((m) => m.via === "report");
    const before = reports().length;
    service.collab.sendMail(lead.id, { kind: "session", sessionId: member.id }, "接着查 R3-13");
    await until(() => reports().length > before);
    expect(reports().at(-1)!.text).not.toContain("先修 main.ts:613");
    await idle(member.id);
    await idle(lead.id);
  }, 30_000);

  it("设为领队: what the person said to a session it opened before does not go with that session's next report", async () => {
    await ready();
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    const own = await service.sessions.startPeer(lead.id, { text: "顺手看下日志", report: "handoff" });
    await idle(own.id);
    await service.sessions.sendMessage(own.id, "先别提交");
    await idle(own.id);
    await service.desk.startSquadByPerson({ template: "AMO 维护", sessionId: lead.id });
    expect(readMembers(store)[own.id]).toBeDefined();
    await service.sessions.sendMessage(own.id, "可以提交了");
    await idle(own.id);
    service.sessions.reportHandoff(own.id, "提交了", false);
    await until(() => userTexts(lead.id).some((t) => t.includes("提交了")));
    const told = userTexts(lead.id).find((t) => t.includes("交接了"))!;
    expect(told).toContain("这段时间人直接对它说过的话（1 条）");
    expect(told).toContain("可以提交了");
    expect(told).not.toContain("先别提交");
    await idle(lead.id);
  }, 30_000);

  it("a 领队 archives its own 队员, one it opened for the person too", async () => {
    const { dispatch } = await ready();
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    await service.desk.startSquad(dispatch.id, { template: "AMO 维护", sessionId: lead.id, text: "开工" });
    await idle(lead.id);
    const forPerson = await service.sessions.startPeer(lead.id, { text: "和人一起看", forPerson: true });
    await until(() => !!squadCard(store, forPerson.id));
    expect(squadCard(store, forPerson.id)).toContain("档位：手动");
    await idle(forPerson.id);
    await service.sessions.archivePeer(lead.id, { sessionId: forPerson.id });
    expect(store.getSession(forPerson.id)?.archivedAt).toBeTruthy();
    // Someone else's forPerson session is still refused.
    const other = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(other.id);
    const theirs = await service.sessions.startPeer(other.id, { text: "别人的", forPerson: true });
    await idle(theirs.id);
    await expect(service.sessions.archivePeer(lead.id, { sessionId: theirs.id })).rejects.toThrow(/不是你用 session_start 开的/);
  }, 30_000);

  it("a 领队 is its task's 主控; when that moves, a 小队 session is told why and that its 小队 role stays", async () => {
    const { dispatch } = await ready();
    const first = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(first.id);
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    await service.desk.startSquad(dispatch.id, { template: "通用小队", sessionId: lead.id, text: "开工" });
    expect(store.getTask(work.id)?.leadSessionId).toBe(lead.id);
    await idle(lead.id);
    recordRole(service, lead.id);
    // The person picks the other session in the session menu.
    service.tasks.updateTask(work.id, { leadSessionId: first.id });
    const lines = roleUpdate(service, lead.id).lines.join("\n");
    expect(lines).toContain("这个任务的主控换成了会话");
    expect(lines).toContain("你在小队里的角色没变");
    expect(lines).not.toContain("你不再是这个任务的主控");
  }, 30_000);

  it("mailbox_mark full: gives a pending message in full", async () => {
    await ready();
    const a = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    const b = await service.tasks.addSession(store.createTask({ title: "b", workspaceId: alpha.id }).id, { profileId: "p-ds" });
    await idle(a.id);
    await idle(b.id);
    const long = `开头一句。${"很长的说明，".repeat(60)}结尾一句。`;
    await service.collab.sendFromSession(a.id, { toSessionId: b.id, text: long });
    const mark = amoToolsFor(service, { sessionId: b.id }).find((t) => t.name === "mailbox_mark")!;
    const read = async (args: Record<string, unknown>) => JSON.parse(((await mark.run(args as never)) as { content: Array<{ text: string }> }).content[0]!.text) as { pending: Array<{ text: string }> };
    expect((await read({})).pending[0]?.text).not.toContain("结尾一句");
    expect((await read({ full: true })).pending[0]?.text).toBe(long);
    await idle(b.id);
  }, 30_000);

  /** The tool as the model calls it: what it reads back, an error's words too. */
  const tool = async (sessionId: string, name: string, args: Record<string, unknown>) => {
    const out = (await amoToolsFor(service, { sessionId }).find((t) => t.name === name)!.run(args as never)) as { isError?: boolean; content: Array<{ text: string }> };
    return { error: !!out.isError, text: out.content[0]!.text };
  };

  /** Its newest message is replied to and the turn over. */
  const answered = (id: string) =>
    until(() => {
      const items = store.listItems(id);
      return store.getSession(id)!.status === "idle" && items.findLast((i) => i.type === "user" || i.type === "agent")?.type === "agent";
    });

  it("档位 changed by the person (R4-14): counts at once for who it asks, wakes nobody, is in the reports and its next message", async () => {
    const { dispatch, folder } = await ready();
    const { squad, session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS" });
    await idle(lead.id);
    const member = await service.desk.startSession(lead.id, { text: "修列表", mode: "semi", item: "R4-2 · 列表" });
    await idle(member.id);
    const open = JSON.parse((await tool(member.id, "decision_request", { question: "按时间还是按名字排？", options: ["按时间", "按名字"], recommend: "按时间", background: "别处都按时间", item: "R4-3 · 排序" })).text) as { id: string };
    expect(store.getDecision(open.id)).toMatchObject({ question: "按时间还是按名字排？", options: ["按时间", "按名字"], questions: [{ recommend: "按时间", detail: "别处都按时间" }], squad: { item: "R4-3 · 排序", role: "队员" } });
    expect(await tool(member.id, "decision_request", { question: "x", options: ["a"], recommend: "b" })).toMatchObject({ error: true });

    const [toLead, toMember] = [userTexts(lead.id).length, userTexts(member.id).length];
    expect(() => service.desk.updateMember(member.id, { mode: "fast" })).toThrow(/mode/);
    expect(() => service.desk.updateMember(lead.id, { mode: "auto" })).toThrow();
    service.desk.updateMember(member.id, { mode: "auto" });
    expect(reportLines(folder, squad.id).filter((l) => l.type === "mode")).toMatchObject([{ before: "semi", after: "auto", session: { id: member.id } }]);
    expect(readMembers(store)[member.id]?.mode).toBe("auto");

    // 自动: kept from the person and told whom to ask; the card asked before is still the person's to answer, its own to change.
    const kept = await tool(member.id, "decision_request", { question: "要不要加筛选？", options: [] });
    expect(kept.error).toBe(true);
    expect(kept.text).toContain(lead.id);
    expect(store.listDecisions().filter((d) => d.sessionId === member.id)).toHaveLength(1);
    expect((await tool(member.id, "decision_request", { edit: open.id, question: "按时间排？", options: ["好", "不"] })).error).toBe(false);
    service.collab.answerDecision(open.id, "好");
    await until(() => userTexts(member.id).length > toMember);
    await answered(member.id);
    expect(userTexts(lead.id).length).toBe(toLead);
    expect(userTexts(member.id).at(-1)).toContain("档位：自动");
    // The answer on a card is not the person talking to it.
    expect((await tool(member.id, "decision_request", { question: "再问一个", options: [] })).error).toBe(true);

    // The person talks to it themselves: it may ask back. The 领队 writes next: no more.
    await service.sessions.sendMessage(member.id, "这个你直接问我");
    await answered(member.id);
    expect((await tool(member.id, "decision_request", { question: "那要不要加筛选？", options: [] })).error).toBe(false);
    await service.desk.message(lead.id, { sessionId: member.id, text: "先别动接口" });
    await answered(member.id);
    expect((await tool(member.id, "decision_request", { question: "接口呢？", options: [] })).error).toBe(true);
    // Nor is Studio's own 自动继续 the person talking to it (R4-27).
    const people = reportLines(folder, squad.id).filter((l) => l.type === "person").length;
    await service.sessions.sendMessage(member.id, "接着循环", [], [], { by: { kind: "studio" } });
    await answered(member.id);
    expect((await tool(member.id, "decision_request", { question: "继续吗？", options: [] })).error).toBe(true);
    expect(reportLines(folder, squad.id).filter((l) => l.type === "person")).toHaveLength(people);
    // The 领队 and one back on 半自动 ask as ever; without a 领队 there is nobody else to ask.
    expect((await tool(lead.id, "decision_request", { question: "接口改不改？", options: [] })).error).toBe(false);
    service.desk.updateMember(member.id, { mode: "semi" });
    expect((await tool(member.id, "decision_request", { question: "接口？", options: [] })).error).toBe(false);
    service.desk.updateMember(member.id, { mode: "auto" });
    await idle(lead.id);
    await service.sessions.archive(lead.id);
    expect((await tool(member.id, "decision_request", { question: "领队不在了", options: [] })).error).toBe(false);
  }, 30_000);

  it("知会 (R4-23): 知道了 sends nothing, now or from the next Host; what is written goes in; no question of the 小队's; 自动 and the 领队 are kept from it", async () => {
    const { dispatch, folder } = await ready();
    const { squad, session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS" });
    await idle(lead.id);
    const member = await service.desk.startSession(lead.id, { text: "修列表", mode: "semi", item: "R4-2 · 列表" });
    await answered(member.id);
    const notice = async (args: Record<string, unknown>) => {
      const out = await tool(member.id, "decision_request", { notice: true, ...args });
      expect(out.error, out.text).toBe(false);
      return (JSON.parse(out.text) as { id: string }).id;
    };
    const standing = () => service.desk.squadsView().squads.find((q) => q.id === squad.id)!.sessions.find((x) => x.sessionId === member.id)!.state;
    const before = standing();
    const [toMember, toLead] = [userTexts(member.id).length, userTexts(lead.id).length];
    const turns = () => servers.fakes.get("p-ds")!.calls.filter((c) => c.method === "turn/start").length;
    const started = turns();

    const seen = await notice({ question: "旧接口下周停", background: "两处还在用" });
    expect(store.getDecision(seen)).toMatchObject({ notice: true, state: "open", options: [], questions: [{ detail: "两处还在用" }], squad: { item: "R4-2 · 列表" } });
    expect(standing()).toBe(before);
    expect(before).not.toBe("asking");
    // Its own to change; with options it would be a question.
    expect(await tool(member.id, "decision_request", { notice: true, question: "x", options: ["知道了"] })).toMatchObject({ error: true });
    expect(await tool(member.id, "decision_request", { edit: seen, question: "x", options: ["a"] })).toMatchObject({ error: true });
    expect((await tool(member.id, "decision_request", { edit: seen, question: "旧接口这周五停" })).error).toBe(false);
    expect(store.getDecision(seen)).toMatchObject({ notice: true, question: "旧接口这周五停", editedAt: expect.any(String) });

    expect(service.collab.seeNotice(seen)).toMatchObject({ state: "answered", answer: null, answeredAt: expect.any(String) });
    // Pressed in two windows; and an older window's 不答了.
    expect(service.collab.seeNotice(seen)).toEqual(store.getDecision(seen));
    const old = await notice({ question: "日志挪了地方" });
    expect(service.collab.declineDecision(old, undefined)).toMatchObject({ state: "answered", answer: null });
    const back = await notice({ question: "发错了" });
    expect((await tool(member.id, "decision_request", { withdraw: back })).error).toBe(false);
    expect((await tool(member.id, "decision_request", { withdraw: seen })).text).toContain("知道了");
    const next = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
    await new Promise((r) => setTimeout(r, 300));
    next.desk.close();
    expect([userTexts(member.id).length, userTexts(lead.id).length, turns()]).toEqual([toMember, toLead, started]);
    expect(store.listMail({ states: ["unread"] })).toEqual([]);
    expect(reportLines(folder, squad.id).filter((l) => l.decision === seen)).toMatchObject([{ type: "asked", notice: true }, { type: "answered", notice: true, state: "seen" }]);

    // Written on: as an answer. A question is not put away by 知道了.
    service.collab.answerDecision(await notice({ question: "下周一发版" }), "改成周二");
    await until(() => userTexts(member.id).some((t) => t.includes("你知会我的「下周一发版」，我回一句：改成周二")));
    await answered(member.id);
    const asked = JSON.parse((await tool(member.id, "decision_request", { question: "发吗？", options: ["知道了"] })).text) as { id: string };
    expect(store.getDecision(asked.id)!.notice).toBeUndefined();
    expect(() => service.collab.seeNotice(asked.id)).toThrow(/不是知会/);
    expect(standing()).toBe("asking");
    expect(await tool(member.id, "decision_request", { edit: asked.id, notice: true, question: "发了" })).toMatchObject({ error: true });

    const kept = await tool(lead.id, "decision_request", { notice: true, question: "x" });
    expect(kept).toMatchObject({ error: true, text: expect.stringContaining("desk_tell") });
    service.desk.updateMember(member.id, { mode: "auto" });
    expect(await tool(member.id, "decision_request", { notice: true, question: "x" })).toMatchObject({ error: true, text: expect.stringContaining(lead.id) });
    await service.sessions.sendMessage(member.id, "有事直接告诉我");
    await answered(member.id);
    await notice({ question: "那我直接说" });
  }, 30_000);

  it("a 事项 begins no later than the message that gives it, so 小队动态 shows 领队交代 under it (R4-33)", async () => {
    const { dispatch } = await ready();
    const { session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS" });
    await idle(lead.id);
    // Sending takes a moment longer than writing the message's row, always: else the two times are the same now and then.
    const sessions = service.sessions as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const name of ["startPeer", "sendMessage", "sendPeer"]) {
      const real = sessions[name]!.bind(service.sessions);
      sessions[name] = async (...args) => {
        const out = await real(...args);
        await new Promise((r) => setTimeout(r, 30));
        return out;
      };
    }
    // The 事项 each of the 领队's words is under, as the window finds it (leadTalk.ts itemAt).
    const under = (id: string) => service.desk.given(id).map((g) => service.desk.squadsView().squads[0]!.sessions.find((x) => x.sessionId === id)!.items.findLast((i) => i.since <= g.at)?.item ?? null);

    const member = await service.desk.startSession(lead.id, { text: "改列表", mode: "semi", item: "R1 · 列表" });
    expect(under(member.id)).toEqual(["R1 · 列表"]);
    await idle(member.id);
    await service.desk.message(lead.id, { sessionId: member.id, text: "再改分组", item: "R2 · 分组" });
    await answered(member.id);
    await tool(lead.id, "session_send", { sessionId: member.id, text: "再改排序", item: "R3 · 排序" });
    await answered(member.id);
    expect(under(member.id)).toEqual(["R1 · 列表", "R2 · 分组", "R3 · 排序"]);

    const own = JSON.parse((await tool(lead.id, "session_start", { text: "查日志", item: "R4 · 日志" })).text) as { sessionId: string };
    expect(under(own.sessionId)).toEqual(["R4 · 日志"]);
  }, 30_000);

  it("小队动态 (R4-14): what the 领队 told a 队员 is there whole, without Studio's card; what had to wait says when it was read", async () => {
    const { dispatch } = await ready();
    const { session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS" });
    await idle(lead.id);
    const first = "修列表。@@先看代码：@@---@@- 不改接口@@- 截图".replaceAll("@@", String.fromCharCode(10, 10));
    const member = await service.desk.startSession(lead.id, { text: first, mode: "semi", item: "R4-2 · 列表" });
    await idle(member.id);
    expect(userTexts(member.id)[0]).toContain("你是队员");
    await service.sessions.sendMessage(member.id, "人自己说的");
    await answered(member.id);
    await service.desk.message(lead.id, { sessionId: member.id, text: "接口先别动" });
    await answered(member.id);
    await tool(lead.id, "mailbox_send", { toSessionId: member.id, text: "排序按时间" });
    await until(() => userTexts(member.id).some((t) => t.includes("排序按时间")));
    await answered(member.id);
    const given = service.desk.given(member.id);
    expect(given[0]!.text).toBe(first);
    expect(given).toHaveLength(3);
    expect(given[1]!.text).toContain("接口先别动");
    expect(given[2]!.text).toContain("排序按时间");
    expect(() => service.desk.given("nobody")).toThrow();

    const held = { id: "u", sessionId: lead.id, seq: 1, createdAt: "2026-12-08T00:00:00.000Z", type: "user" as const, text: "x", delivery: "held" as const };
    expect(withDelivery(held, "waiting").readAt).toBeUndefined();
    expect(withDelivery(held, undefined)).toMatchObject({ text: "x", readAt: expect.any(String) });
  }, 30_000);

  it("领队告诉你 and 小结 (R4-14): one card per 事项, moved only once the person has spoken; what was done and asked since; the 领队's last words in the chat", async () => {
    const { dispatch, folder } = await ready();
    const { squad, session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS" });
    await idle(lead.id);
    const view = () => service.desk.squadsView().squads.find((q) => q.id === squad.id)!;
    await service.sessions.sendMessage(lead.id, "先说说打算");
    await answered(lead.id);
    await until(() => !!view().lead.chat?.at);
    const chat = view().lead.chat!;
    expect(chat.text).toBeTruthy();

    // Whatever it was given; nobody else.
    await service.desk.updateSquad(null, squad.id, { grants: [] });
    expect(service.desk.toolsFor(lead.id)).toEqual(new Set(["desk_tell", "desk_squad_update"]));
    expect(() => service.desk.tell(dispatch.id, { item: "x", text: "y" })).toThrow(/领队/);
    expect((await tool(lead.id, "desk_tell", { item: "R6 · 备份", text: "旧备份恢复不了" })).error).toBe(false);
    const first = view().lead.told!;
    expect(first).toMatchObject([{ key: "r6", item: "R6 · 备份", text: "旧备份恢复不了", before: [] }]);
    await tool(lead.id, "desk_tell", { item: "R6 · 备份修好了", text: "能恢复了" });
    expect(view().lead.told).toMatchObject([{ key: "r6", text: "能恢复了", placedAt: first[0]!.placedAt, before: [{ text: "旧备份恢复不了" }] }]);
    expect(reportLines(folder, squad.id).filter((l) => l.type === "told")).toHaveLength(2);
    await service.sessions.sendMessage(lead.id, "好");
    await answered(lead.id);
    await tool(lead.id, "desk_tell", { item: "R6", text: "12 份都试过" });
    expect(view().lead.told).toHaveLength(1);
    expect(view().lead.told![0]!.placedAt > first[0]!.placedAt).toBe(true);
    expect((await tool(lead.id, "desk_tell", { item: "R6", text: "" })).error).toBe(true);

    // A 队员 comes to it and hands over: in the 小结 of that time, not in its chat.
    await service.desk.updateSquad(null, squad.id, { grants: ["session_start"] });
    const since = new Date().toISOString();
    const r1 = await service.desk.startSession(lead.id, { text: "修列表", mode: "semi", item: "R1 · 列表" });
    await idle(r1.id);
    const before = view().lead.chat!;
    await tool(r1.id, "mailbox_send", { toSessionId: lead.id, text: "按钮叫什么？" });
    await until(() => userTexts(lead.id).some((t) => t.includes("按钮叫什么？")));
    await answered(lead.id);
    await tool(r1.id, "handoff_submit", { summary: "列表修好了\n细节" });
    await until(() => userTexts(lead.id).some((t) => t.includes("列表修好了")));
    await answered(lead.id);
    expect(service.desk.recap(squad.id, since, null)).toMatchObject({ done: [{ sessionId: r1.id, name: "R1 · 列表", text: "列表修好了" }], asked: [{ sessionId: r1.id, name: "R1 · 列表", text: "按钮叫什么？" }] });
    expect(service.desk.recap(squad.id, new Date().toISOString(), null)).toEqual({ done: [], asked: [], stuck: [] });
    expect(service.desk.recap(squad.id, "2026-01-01T00:00:00.000Z", since)).toEqual({ done: [], asked: [], stuck: [] });
    expect(() => service.desk.recap(squad.id, "x", null)).toThrow();
    expect(view().lead.chat).toEqual(before);
  }, 30_000);

  it("领队告诉你 names its 队员 by id (R5-20): found by the item's number, the title they have now, sessions first, none is no error", async () => {
    const { dispatch } = await ready();
    const { squad, session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS", grants: ["session_start"] });
    await idle(lead.id);
    const view = () => service.desk.squadsView().squads.find((q) => q.id === squad.id)!;
    const card = (key: string) => view().lead.told!.find((t) => t.key === key)!;
    const r1 = await service.desk.startSession(lead.id, { text: "修列表", mode: "semi", item: "R1 · 列表" });
    const r2 = await service.desk.startSession(lead.id, { text: "修按钮", mode: "semi", item: "R2 · 按钮" });
    await idle(r1.id);
    await idle(r2.id);

    // By the number, not the words after it; kept with the card.
    await tool(lead.id, "desk_tell", { item: "R1 · 列表筛选做完了", text: "提交 abc1234" });
    expect(card("r1").sessions).toEqual([r1.id]);
    expect(card("r1").who).toEqual([{ sessionId: r1.id, title: r1.title, archived: false, workspaceId: r1.workspaceId }]);
    // Renamed: the card shows its name now, still by its id.
    await service.sessions.renameSession(r1.id, "列表的新名字");
    expect(card("r1").who).toMatchObject([{ sessionId: r1.id, title: "列表的新名字" }]);
    // Archived: still there, marked.
    await service.sessions.archive(r1.id);
    expect(card("r1").who).toMatchObject([{ sessionId: r1.id, archived: true }]);

    // The 领队's sessions come first, even another than the number's.
    await tool(lead.id, "desk_tell", { item: "R2 · 按钮", text: "两个都看", sessions: [r2.id, r1.id] });
    expect(card("r2").who!.map((w) => w.sessionId)).toEqual([r2.id, r1.id]);
    expect((await tool(lead.id, "desk_tell", { item: "R2", text: "x", sessions: "r2" })).error).toBe(true);

    // Nobody on it: no 队员 and no error; one given it later is found when shown (as a card from before, without ids).
    expect((await tool(lead.id, "desk_tell", { item: "R9 · 以后的事", text: "先记一下" })).error).toBe(false);
    expect(card("r9").sessions).toBeUndefined();
    expect(card("r9").who).toBeUndefined();
    const r9 = await service.desk.startSession(lead.id, { text: "做 R9", mode: "semi", item: "R9 · 以后的事" });
    await idle(r9.id);
    expect(card("r9").who).toMatchObject([{ sessionId: r9.id }]);
    // An id that is gone is left out.
    await tool(lead.id, "desk_tell", { item: "R3", text: "y", sessions: ["no-such-session"] });
    expect(card("r3").who).toBeUndefined();
  }, 30_000);

  it("a question of the model's own is in the reports as a card's is; 卡住 says where (R4-14)", async () => {
    const { dispatch, folder } = await ready();
    const { squad, session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS" });
    await idle(lead.id);
    const member = await service.desk.startSession(lead.id, { text: "先看看", mode: "semi", item: "R1 · 发布" });
    await answered(member.id);
    await service.sessions.sendMessage(member.id, "[[ask]]");
    await until(() => store.getSession(member.id)!.status === "awaiting-answer");
    const q = store.listItems(member.id).find((i): i is Extract<SessionItem, { type: "question" }> => i.type === "question")!;
    await service.sessions.answerQuestion(member.id, q.id, { action: "answer", answers: [{ id: "target", selected: ["测试环境"] }, { id: "token", selected: [], other: "s3cret-value" }] });
    await idle(member.id);
    const lines = reportLines(folder, squad.id).filter((l) => l.questionItem);
    expect(lines).toMatchObject([
      { type: "asked", questionItem: q.id, session: { id: member.id } },
      { type: "answered", questionItem: q.id, state: "answered" },
    ]);
    expect(lines[1]!.answer).toContain("测试环境");
    expect(JSON.stringify(lines)).not.toContain("s3cret-value");
    await tool(member.id, "handoff_submit", { summary: "缺一份备份\n做不下去", stuck: true });
    expect(service.desk.squadsView().squads.find((x) => x.id === squad.id)!.sessions.find((x) => x.sessionId === member.id)).toMatchObject({ state: "stuck", stuck: expect.stringContaining("缺一份备份") });
    await idle(lead.id);
  }, 30_000);

  // R5-27 (2026-12-13, plans/squad-plan.md 第一批): 小队背景, 队员角色预设, 进度摘要.
  it("小队背景 and 人定的 (R5-27): in the 领队's card only; the person and the 调度 write it, the 领队 only adds 人定的", async () => {
    const { dispatch, folder } = await ready();
    const { squad, session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS", grants: ["session_start", "message"], background: "日常的 AMO 维护：bug 修复和新功能开发" });
    await idle(lead.id);
    expect(squad.background).toBe("日常的 AMO 维护：bug 修复和新功能开发");
    expect(roleCard(service, lead.id)).toContain("小队背景：\n日常的 AMO 维护");
    expect(userTexts(lead.id)[0]).toContain("日常的 AMO 维护");
    // Not a 队员's: its 领队 tells it what it needs.
    const member = await service.desk.startSession(lead.id, { text: "修列表", mode: "semi", item: "R1 · 列表" });
    await idle(member.id);
    expect(roleCard(service, member.id)).not.toContain("日常的 AMO 维护");
    expect(userTexts(member.id)[0]).not.toContain("日常的 AMO 维护");

    // The 领队 writes down the person's words, and is not sent its card again for it.
    recordRole(service, lead.id);
    expect((await tool(lead.id, "desk_squad_update", { squadId: squad.id, decided: "token 就叫 token，不要换说法" })).error).toBe(false);
    expect(roleCard(service, lead.id)).toContain("人定的（人的原话）：\n- ");
    expect(roleCard(service, lead.id)).toContain("token 就叫 token，不要换说法");
    expect(roleUpdate(service, lead.id).lines).toEqual([]);
    for (const args of [{ name: "改名" }, { background: "x" }, { grant: ["task_create"] }, { decided: "" }]) expect(await tool(lead.id, "desk_squad_update", { squadId: squad.id, ...args }), JSON.stringify(args)).toMatchObject({ error: true });
    expect(readSquads(store).find((q) => q.id === squad.id)!.name).toBe("AMO 维护");

    // The person rewrites both (the lines kept keep their time); the 领队 hears it with its next message.
    const said = readSquads(store).find((q) => q.id === squad.id)!.decided![0]!;
    await service.desk.updateSquad(null, squad.id, { background: "AMO 维护，先修 bug", decided: ["token 就叫 token，不要换说法", " exe 要独立窗口 ", ""] });
    expect(readSquads(store).find((q) => q.id === squad.id)).toMatchObject({ background: "AMO 维护，先修 bug", decided: [said, { text: "exe 要独立窗口" }] });
    expect(roleUpdate(service, lead.id).lines.join("\n")).toContain("AMO 维护，先修 bug");
    // The 调度 adds a line and clears the background.
    await service.desk.updateSquad(dispatch.id, squad.id, { background: "", decided: "第三条" });
    const now = readSquads(store).find((q) => q.id === squad.id)!;
    expect(now.background).toBeUndefined();
    expect(now.decided!.map((d) => d.text)).toEqual(["token 就叫 token，不要换说法", "exe 要独立窗口", "第三条"]);
    expect(roleCard(service, lead.id)).toContain("小队背景：\n（还没写）");
    expect(service.desk.squadsView().squads.find((q) => q.id === squad.id)).toMatchObject({ decided: now.decided });
    expect(service.desk.squadsView().squads.find((q) => q.id === squad.id)!.background).toBeUndefined();
    await expect(service.desk.updateSquad(null, squad.id, { background: "长".repeat(2001) })).rejects.toThrow(/太长/);
    await expect(service.desk.updateSquad(null, squad.id, { decided: "长".repeat(301) })).rejects.toThrow(/最多 300 字/);
    expect(reportLines(folder, squad.id).filter((l) => l.type === "squad" && l.event === "background").map((l) => l.by)).toEqual([lead.id, "person", dispatch.id]);
    service.desk.writeSnapshot();
    expect(JSON.parse(readFileSync(join(folder, "_amo", "squads.json"), "utf8")).squads[0].decided).toHaveLength(3);
    await idle(lead.id);
  }, 30_000);

  it("人定的 (R6-21): every line is kept; the 领队's card carries the newest 30 and says how many there are and where the rest is", async () => {
    const { dispatch, folder } = await ready();
    const { squad, session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS" });
    await idle(lead.id);
    // As stored before R6-21: 30 lines, the next one used to push the first out.
    const before = Array.from({ length: 30 }, (_, i) => ({ at: "2026-12-13T00:00:00.000Z", text: `第 ${i + 1} 条` }));
    writeSquads(store, readSquads(store).map((s) => ({ ...s, decided: before })));
    expect(roleCard(service, lead.id)).toContain("人定的（人的原话）：\n- 12-13 第 1 条");
    const res = await tool(lead.id, "desk_squad_update", { squadId: squad.id, decided: "第 31 条" });
    expect(res.error).toBe(false);
    const kept = () => readSquads(store).find((q) => q.id === squad.id)!.decided!.map((d) => d.text);
    const all = Array.from({ length: 31 }, (_, i) => `第 ${i + 1} 条`);
    expect(kept()).toEqual(all);
    const card = roleCard(service, lead.id);
    expect(card).toContain(`人定的（人的原话，共 31 条，这里是最近 30 条；前面的在 ${join(folder, "_amo", "squads.json")} 里这个小队（${squad.id}）的 decided）：\n- 12-13 第 2 条`);
    expect(card).toContain("第 31 条");
    expect(card).not.toContain("第 1 条\n");
    service.desk.writeSnapshot();
    expect(JSON.parse(readFileSync(join(folder, "_amo", "squads.json"), "utf8")).squads[0].decided.map((d: { text: string }) => d.text)).toEqual(all);
    // The person saving the whole list from the 小队's page keeps them too.
    await service.desk.updateSquad(null, squad.id, { decided: [...all, "第 32 条"] });
    expect(kept()).toEqual([...all, "第 32 条"]);
  }, 30_000);

  it("回报 keeps the message that gave a 队员 its work, as it was written (R6-22): sent off and given its next 事项, by each tool", async () => {
    const { dispatch, folder } = await ready();
    const { squad, session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS" });
    await idle(lead.id);
    const assigns = (id: string) => reportLines(folder, squad.id).filter((l) => l.type === "assign" && l.session.id === id);
    const brief = "修列表的筛选\n\n改完跑 typecheck，别碰导出";
    const a = await service.desk.startSession(lead.id, { text: brief, mode: "semi", item: "R1 · 列表" });
    // Its own words: not the 角色卡 and Studio's lines its first message has around them.
    expect(userTexts(a.id)[0]).toContain("你是队员");
    expect(assigns(a.id)).toEqual([{ type: "assign", at: expect.any(String), squad: squad.id, session: { id: a.id, title: a.title, role: "队员", mode: "semi", item: "R1 · 列表" }, task: null, project: "alpha", by: lead.id, via: "desk_session_start", text: brief }]);
    await idle(a.id);
    // The next piece of work; a message without an item gives none.
    expect((await tool(lead.id, "desk_message", { sessionId: a.id, text: "顺手问一句：好了吗" })).error).toBe(false);
    await idle(a.id);
    expect(assigns(a.id)).toHaveLength(1);
    expect((await tool(lead.id, "desk_message", { sessionId: a.id, text: "接着做导出按钮", item: "R2 · 导出" })).error).toBe(false);
    expect(assigns(a.id)[1]).toMatchObject({ session: { item: "R2 · 导出" }, by: lead.id, via: "desk_message", text: "接着做导出按钮" });
    await idle(a.id);
    expect((await tool(lead.id, "session_send", { sessionId: a.id, text: "再做空状态", item: "R3 · 空状态" })).error).toBe(false);
    expect(assigns(a.id)[2]).toMatchObject({ session: { item: "R3 · 空状态" }, via: "session_send", text: "再做空状态" });
    await idle(a.id);
    // Longer than a line carries: cut, and how long it was.
    expect((await tool(lead.id, "desk_message", { sessionId: a.id, text: "长".repeat(20_010), item: "R4 · 长的" })).error).toBe(false);
    const long = assigns(a.id)[3]!;
    expect([long.text.length, long.truncated]).toEqual([20_000, 20_010]);
    await idle(a.id);

    // Sent off with session_start, and with desk_task_create.
    expect((await tool(lead.id, "session_start", { text: "查一下发布脚本", item: "R5 · 发布", report: false })).error).toBe(false);
    const b = store.listSessions({ squadId: squad.id }).find((s) => s.startedBy === lead.id && s.id !== a.id)!;
    expect(assigns(b.id)).toMatchObject([{ session: { item: "R5 · 发布" }, by: lead.id, via: "session_start", text: "查一下发布脚本" }]);
    service.desk.updateSquad(null, squad.id, { grant: ["task_create"] });
    const { session: c } = await service.desk.createTask(lead.id, { project: "alpha", title: "整理文档", text: "把 README 里过时的删掉" });
    expect(assigns(c!.id)).toMatchObject([{ by: lead.id, via: "desk_task_create", text: "把 README 里过时的删掉" }]);
    // A message to a session that is not its 队员 writes none.
    service.desk.assigned(lead.id, dispatch.id, { via: "session_send", at: new Date().toISOString(), text: "x" });
    expect(assigns(dispatch.id)).toEqual([]);
    await Promise.all([idle(b.id), idle(c!.id), idle(lead.id)]);
  }, 60_000);

  it("squads.json says what its 领队 and 队员 run on, and at which effort (R6-23)", async () => {
    const { dispatch, folder } = await ready();
    const { session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS" });
    await idle(lead.id);
    const member = await service.desk.startSession(lead.id, { text: "查一下", mode: "semi" });
    await idle(member.id);
    const s = store.getSession(member.id)!;
    store.updateSession(member.id, { options: { ...s.options, model: "ds-max", effort: "high" } });
    store.updateSession(lead.id, { options: {} });
    service.desk.writeSnapshot();
    const read = (file: string) => JSON.parse(readFileSync(join(folder, "_amo", file), "utf8"));
    const squad = read("squads.json").squads[0];
    expect(squad.lead).toMatchObject({ sessionId: lead.id, model: "DS", effort: null });
    expect(squad.members[0]).toMatchObject({ sessionId: member.id, model: "DS · ds-max", effort: "high" });
    expect(read("sessions.json").sessions.find((x: { id: string }) => x.id === member.id).model).toBe("DS · ds-max");
  }, 30_000);

  it("人定的 (R6-25): a line added while the person's 背景 dialog was open stays when they save it", async () => {
    const { dispatch } = await ready();
    const { squad, session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS" });
    await idle(lead.id);
    const kept = () => readSquads(store).find((q) => q.id === squad.id)!.decided ?? [];
    await service.desk.updateSquad(null, squad.id, { decided: ["留着的", "要删的", "要改的"] });
    const opened = kept();
    expect((await tool(lead.id, "desk_squad_update", { squadId: squad.id, decided: "开着的时候领队记的" })).error).toBe(false);
    const came = kept().at(-1)!;
    // They deleted one, rewrote one, wrote a new one.
    const theirs = ["留着的", "改好的", "新写的"];
    await service.desk.updateSquad(null, squad.id, { decided: theirs, decidedSeen: opened });
    expect(kept().map((d) => d.text)).toEqual([...theirs, "开着的时候领队记的"]);
    expect(kept()[0]).toEqual(opened[0]);
    expect(kept().at(-1)).toEqual(came);
    // The same save again (its answer was lost): nothing twice.
    await service.desk.updateSquad(null, squad.id, { decided: theirs, decidedSeen: opened });
    expect(kept().map((d) => d.text)).toEqual([...theirs, "开着的时候领队记的"]);
    // Opened again it is among what they see, and can be deleted; all of them too.
    await service.desk.updateSquad(null, squad.id, { decided: theirs, decidedSeen: kept() });
    expect(kept().map((d) => d.text)).toEqual(theirs);
    await service.desk.updateSquad(null, squad.id, { decided: [], decidedSeen: kept() });
    expect(kept()).toEqual([]);
  }, 30_000);

  it("the person starts a 小队 with its background (R5-27)", async () => {
    await ready();
    const { squad, session } = await service.desk.startSquadByPerson({ template: "通用小队", workspaceId: alpha.id, background: "  做导表工具  ", session: { profileId: "p-ds", text: "开工" } });
    expect(squad.background).toBe("做导表工具");
    expect(userTexts(session.id)[0]).toContain("小队背景：\n做导表工具");
    await idle(session.id);
  }, 30_000);

  it("队员角色预设 (R5-27): one of four short cards in the 队员's card, picked when it is sent off, changed with desk_message", async () => {
    const { dispatch, folder } = await ready();
    const { squad, session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS", grants: ["session_start", "message"] });
    await idle(lead.id);
    expect(Object.keys(MEMBER_ROLE_CARD).sort()).toEqual([...MEMBER_ROLES].sort());
    expect(MEMBER_ROLE_CARD.verify).toContain("只回三样：跑了什么（命令原文）、关键数字（通过和失败的条数等）、过没过");
    const r1 = await service.desk.startSession(lead.id, { text: "跑一遍 e2e", item: "R1 · 复验", role: "verify" });
    await idle(r1.id);
    expect(roleCard(service, r1.id)).toContain(`你这件事的角色：复验。${MEMBER_ROLE_CARD.verify}`);
    expect(userTexts(r1.id)[0]).toContain("只回三样");
    expect(readMembers(store)[r1.id]!.preset).toBe("verify");
    expect(service.desk.squadsView().squads.find((q) => q.id === squad.id)!.sessions.find((p) => p.sessionId === r1.id)!.preset).toBe("verify");
    // Its next piece of work, another kind: the message carries the card that changed.
    expect((await tool(lead.id, "desk_message", { sessionId: r1.id, text: "再审一下 diff", item: "R2 · 审查", role: "review" })).error).toBe(false);
    await until(() => userTexts(r1.id).some((t) => t.includes("再审一下 diff")));
    expect(userTexts(r1.id).find((t) => t.includes("再审一下 diff"))).toContain("你这件事的角色：审查");
    expect(readMembers(store)[r1.id]).toMatchObject({ preset: "review", item: expect.stringMatching(/R2/) });
    // None named: no such line, as before. A wrong one, or one for a session not its 队员, is refused.
    const r2 = await service.desk.startSession(lead.id, { text: "修", item: "R3 · 修" });
    expect(roleCard(service, r2.id)).not.toContain("你这件事的角色");
    await expect(service.desk.startSession(lead.id, { text: "x", role: "老板" })).rejects.toThrow(/role 只能是/);
    await expect(service.desk.message(lead.id, { sessionId: dispatch.id, text: "x", role: "verify" })).rejects.toThrow(/不是你的队员/);
    // By its label too.
    await service.desk.message(lead.id, { sessionId: r2.id, text: "查一下为什么", role: "调查" });
    expect(readMembers(store)[r2.id]!.preset).toBe("investigate");
    service.desk.writeSnapshot();
    const json = JSON.parse(readFileSync(join(folder, "_amo", "squads.json"), "utf8"));
    expect(json.squads[0].members.find((m: { sessionId: string }) => m.sessionId === r1.id).preset).toBe("review");
    await Promise.all([idle(r1.id), idle(r2.id), idle(lead.id)]);
  }, 30_000);

  it("领队沟通规矩 (R5-27): all 11 in the 领队's card; it runs no checks itself", async () => {
    const { dispatch } = await ready();
    const { session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS" });
    const card = roleCard(service, lead.id);
    for (let n = 1; n <= 11; n++) expect(card).toContain(`\n${n}. `);
    expect(card).toContain("你不亲自跑验证");
    expect(card).toContain("讨论收尾时先复述");
    expect(card).toContain("role 选队员的角色");
    expect(card).not.toContain("亲自重跑");
    // Claude Code takes 4096 characters of the instructions; the AMO 维护 card with no background stays within them.
    expect(card.length).toBeLessThanOrEqual(CLAUDE_INSTRUCTIONS_MAX);
    await idle(lead.id);
  }, 30_000);

  it("进度摘要 (R5-27): the person's message to the 领队 carries what its 小队 did since it was last told, counted by code", async () => {
    const { dispatch } = await ready();
    const { squad, session: lead } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", project: "alpha", text: "开工", model: "DS", grants: ["session_start"] });
    await idle(lead.id);
    const lastSaid = (text: string) => userTexts(lead.id).findLast((t) => t.includes(text)) ?? "";
    await service.sessions.sendMessage(lead.id, "先说说打算", [], [], { by: PERSON });
    await answered(lead.id);
    expect(lastSaid("先说说打算")).not.toContain("小队进度");
    const r1 = await service.desk.startSession(lead.id, { text: "修列表", mode: "semi", item: "R1 · 列表" });
    const r2 = await service.desk.startSession(lead.id, { text: "修按钮", mode: "semi", item: "R2 · 按钮" });
    await Promise.all([idle(r1.id), idle(r2.id)]);
    await tool(r1.id, "handoff_submit", { summary: "列表修好了" });
    await tool(r2.id, "handoff_submit", { summary: "按钮的图找不到", stuck: true });
    // Both wake it (one message each, in either order).
    await until(() => ["列表修好了", "按钮的图找不到"].every((x) => userTexts(lead.id).some((t) => t.includes(x))));
    await answered(lead.id);
    await Promise.all([idle(r1.id), idle(r2.id)]);
    await answered(lead.id);
    // Another session's message carries none: only the person's own.
    expect(userTexts(lead.id).filter((t) => t.includes("小队进度"))).toEqual([]);
    await service.sessions.sendMessage(lead.id, "进展怎么样", [], [], { by: PERSON });
    await answered(lead.id);
    const said = lastSaid("进展怎么样");
    expect(said).toContain("小队进度（你上次看过之后，");
    expect(said).toContain("交接 1 件（R1 · 列表）");
    expect(said).toContain("1 个队员卡住（R2 · 按钮）");
    expect(said).toContain(squad.reports);
    // What it said is not taken for the person's words.
    expect(personTyped(store.listItems(lead.id).findLast((i) => i.type === "user" && i.text.includes("进展怎么样"))!)).toBe("进展怎么样");
    // Told: nothing new since.
    await service.sessions.sendMessage(lead.id, "好", [], [], { by: PERSON });
    await answered(lead.id);
    expect(lastSaid("好")).not.toContain("小队进度");
    // The same as 小结 shows the person: from recapOf.
    expect(service.desk.digest(readSquads(store).find((q) => q.id === squad.id)!).digest).toMatchObject({ done: [], stuck: [], asked: [], open: 0 });
  }, 30_000);
});

describe("小队加到专题 (R5-10)", () => {
  const groupsOf = (id: string) => [...sessionGroups(service, store.getSession(id)!)];
  const cards = (topicId: string) => service.canvases.canvas(topicId).nodes.filter((n) => n.kind === "squad");
  const toldOf = (id: string) => {
    const update = roleUpdate(service, id);
    update.told();
    return update.lines.join("\n");
  };

  it("its card goes onto the topic's canvas, its 领队 and 队员 read the topic without becoming its 主控; archived, moved or taken out", async () => {
    const { dispatch } = await ready();
    const lead = await service.tasks.addSession(work.id, { profileId: "p-ds" });
    await idle(lead.id);
    const { squad } = await service.desk.startSquad(dispatch.id, { template: "AMO 维护", sessionId: lead.id, text: "开工" });
    await idle(lead.id);
    const member = await service.desk.startSession(lead.id, { taskId: work.id, text: "修列表", mode: "auto" });
    await idle(member.id);
    for (const id of [lead.id, member.id]) recordRole(service, id);
    const topic = service.topics.createTopic({ title: "掉落" });
    const other = service.topics.createTopic({ title: "别的专题" });
    expect(groupsOf(lead.id)).not.toContain("topics");

    service.desk.setSquadTopic(squad.id, topic.id);
    expect(cards(topic.id)).toEqual([expect.objectContaining({ squadId: squad.id, groupId: null })]);
    expect(service.desk.squadsView().squads.find((q) => q.id === squad.id)?.topic).toEqual({ id: topic.id, title: "掉落", archived: false });
    for (const id of [lead.id, member.id]) {
      expect(groupsOf(id)).toContain("topics");
      expect(groupsOf(id)).not.toContain("canvas");
      expect(groupsOf(id)).not.toContain("lead");
      expect(roleCard(service, id)).toContain(`你所在的小队在专题「掉落」（${topic.id}）里`);
      expect(toldOf(id)).toContain("你所在的小队加进了专题「掉落」");
      // topic_docs and canvas_read without a topic read this one; arranging the canvas is not theirs.
      expect(toolContext(service, { sessionId: id }).model.topicRef().id).toBe(topic.id);
      expect(() => toolContext(service, { sessionId: id }).ownTopic({ sessionId: id })).toThrow(/不在任何专题里/);
    }
    expect(service.canvases.canvasOutline(topic.id).outline).toContain("小队：AMO 维护（领队 ");

    // The canvas keeps one card of a 小队 that is in the topic, and none of another.
    const doc = service.canvases.canvas(topic.id);
    const card = cards(topic.id)[0]!;
    expect(() => service.canvases.saveCanvas(topic.id, { ...doc, nodes: [...doc.nodes, { ...card, id: "n-2" }] })).toThrow(/placed twice/);
    expect(() => service.canvases.saveCanvas(topic.id, { ...doc, nodes: [...doc.nodes, { ...card, id: "n-2", squadId: "sq-x" }] })).toThrow(/not in this topic/);
    service.canvases.saveCanvas(topic.id, { ...doc, nodes: doc.nodes.map((n) => (n.id === card.id ? { ...n, pos: { x: 300, y: 200 }, color: "blue" as const } : n)) });

    // Moved: off the first canvas, onto the other.
    service.desk.setSquadTopic(squad.id, other.id);
    expect(cards(topic.id)).toEqual([]);
    expect(cards(other.id)).toHaveLength(1);
    expect(toldOf(lead.id)).toContain("你所在的小队加进了专题「别的专题」");

    // Archived: the card stays (a save of that canvas still goes through), the archived list says where; restored, as before.
    await idle(member.id);
    await idle(lead.id);
    await service.desk.updateSquad(null, squad.id, { end: true });
    expect(cards(other.id)).toHaveLength(1);
    service.canvases.saveCanvas(other.id, service.canvases.canvas(other.id));
    expect(service.desk.squadsView().archived.find((q) => q.id === squad.id)?.topic?.id).toBe(other.id);
    expect(service.canvases.canvasOutline(other.id).outline).toContain("小队：AMO 维护（已归档");
    expect(() => service.desk.setSquadTopic(squad.id, topic.id)).toThrow(/已经归档了/);
    await service.desk.updateSquad(null, squad.id, { end: false });
    expect(groupsOf(lead.id)).toContain("topics");

    // The topic archived: the 小队 is not; its sessions do not read the topic meanwhile, and are told both ways.
    toldOf(lead.id);
    await service.topics.archiveTopic(other.id);
    expect(readSquads(store).find((q) => q.id === squad.id)?.endedAt).toBeNull();
    expect(service.desk.squadsView().squads.find((q) => q.id === squad.id)?.topic).toEqual({ id: other.id, title: "别的专题", archived: true });
    expect(groupsOf(lead.id)).not.toContain("topics");
    expect(toldOf(lead.id)).toContain("你所在的小队不在专题「别的专题」里了");
    expect(() => service.desk.setSquadTopic(squad.id, topic.id)).not.toThrow();
    expect(() => service.desk.setSquadTopic(squad.id, other.id)).toThrow();
    await service.topics.unarchiveTopic(other.id);

    // Taken out: its card goes, and the topic with it.
    service.desk.setSquadTopic(squad.id, null);
    expect(cards(topic.id)).toEqual([]);
    expect(service.desk.squadsView().squads.find((q) => q.id === squad.id)?.topic).toBeUndefined();
    expect(groupsOf(member.id)).not.toContain("topics");
    expect(toldOf(member.id)).toContain("你所在的小队不在专题「掉落」里了");
    expect(() => service.desk.setSquadTopic(squad.id, "t-none")).toThrow();
  }, 30_000);
});
