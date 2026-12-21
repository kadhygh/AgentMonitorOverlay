import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HostEvent, ModelProfile, Workspace } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { ATTENTION_KEY, PINNED_TASKS_KEY } from "../../core/shared.js";
import { writeSquads, type SquadRecord } from "../../core/squads.js";
import { Store } from "../../store/store.js";

// 项目分组 (2026-10-22): the left column's project groups, kept with Studio's settings.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];

let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;
let alpha: Workspace;
let beta: Workspace;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-groups-"));
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  for (const name of ["alpha", "beta"]) mkdirSync(join(root, name));
  alpha = store.addWorkspace({ path: join(root, "alpha"), name: "alpha" });
  beta = store.addWorkspace({ path: join(root, "beta"), name: "beta" });
});

afterEach(async () => {
  await servers.close();
  store.close();
  removeTempDir(root);
});

describe("项目分组", () => {
  it("starts empty, and keeps groups in order with their names, notes and projects", () => {
    expect(service.config.settings().projectGroups).toEqual([]);
    const events: HostEvent[] = [];
    service.on("event", (e: HostEvent) => events.push(e));
    const saved = service.config.updateSettings({
      projectGroups: [
        { name: "客户端", description: "Unity 客户端", workspaceIds: [alpha.id] },
        { name: "工具", description: "", workspaceIds: [beta.id] },
      ],
    }).projectGroups;
    expect(saved.map((g) => [g.name, g.description, g.workspaceIds])).toEqual([
      ["客户端", "Unity 客户端", [alpha.id]],
      ["工具", "", [beta.id]],
    ]);
    expect(saved[0]!.id).toMatch(/^pg/);
    expect(events.some((e) => e.type === "settings.updated" && e.settings.projectGroups.length === 2)).toBe(true);
    // Ids are kept when the list is saved again.
    expect(service.config.updateSettings({ projectGroups: [...saved].reverse() }).projectGroups.map((g) => g.id)).toEqual([saved[1]!.id, saved[0]!.id]);
  });

  it("puts a project in one group only and drops unknown ones", () => {
    const saved = service.config.updateSettings({
      projectGroups: [
        { name: "A", description: "", workspaceIds: [alpha.id, "ws-gone", alpha.id] },
        { name: "B", description: "", workspaceIds: [alpha.id, beta.id] },
      ],
    }).projectGroups;
    expect(saved.map((g) => g.workspaceIds)).toEqual([[alpha.id], [beta.id]]);
  });

  it("refuses a group without a name or a list that is not one", () => {
    expect(() => service.config.updateSettings({ projectGroups: [{ name: " ", description: "", workspaceIds: [] }] })).toThrow(/name/);
    expect(() => service.config.updateSettings({ projectGroups: "x" })).toThrow(/projectGroups/);
  });
});

describe("专题分组 (2026-10-27)", () => {
  it("keeps topic groups like project groups: in order, a topic in one group, unknown ones dropped", () => {
    expect(service.config.settings().topicGroups).toEqual([]);
    const relay = store.createTopic({ title: "中转" });
    const canvas = store.createTopic({ title: "画布" });
    const saved = service.config.updateSettings({
      topicGroups: [
        { name: "Studio", description: "工具本身", topicIds: [canvas.id, "tp-gone", canvas.id] },
        { name: "团队", description: "", topicIds: [canvas.id, relay.id] },
      ],
    }).topicGroups;
    expect(saved.map((g) => [g.name, g.topicIds])).toEqual([
      ["Studio", [canvas.id]],
      ["团队", [relay.id]],
    ]);
    expect(saved[0]!.id).toMatch(/^tg/);
    // Project groups are left as they were.
    expect(service.config.settings().projectGroups).toEqual([]);
    expect(() => service.config.updateSettings({ topicGroups: "x" })).toThrow(/topicGroups/);
  });
});

describe("左栏的顺序 (R5-10)", () => {
  it("is 专题、小队、项目 until set; only the three, once each", () => {
    expect(service.config.settings().navSections).toEqual(["topic", "squad", "project"]);
    service.config.updateSettings({ navSections: ["project", "squad", "topic"] });
    expect(service.config.settings().navSections).toEqual(["project", "squad", "topic"]);
    for (const bad of [["project", "topic"], ["topic", "topic", "project"], ["topic", "squad", "project", "x"], "topic", null]) {
      expect(() => service.config.updateSettings({ navSections: bad })).toThrow(/navSections/);
    }
    expect(service.config.settings().navSections).toEqual(["project", "squad", "topic"]);
  });
});

describe("R6-40 · mixed sidebar pins", () => {
  const change = (navPinChange: unknown) => service.config.updateSettings({ navPinChange });
  const task = (title: string) => ({ kind: "task", id: store.createTask({ title, workspaceId: alpha.id }).id });
  const setup = () => {
    const lead = store.createSession({ taskId: null, topicId: null, squadId: "q1", parentId: null, kind: "main", runtime: "codex", profileId: "p-ds", workspaceId: alpha.id, title: "领队", status: "idle", writer: "workbench", runtimeRef: null });
    const record = { id: "q1", leadSessionId: lead.id, endedAt: null } as SquadRecord;
    writeSquads(store, [record]);
    return { squad: { kind: "squad", id: "q1" }, session: { kind: "session", id: lead.id }, record };
  };

  it("seeds old pins and tracks once, appends four kinds, moves one without losing others and leaves Focus alone", () => {
    const a = task("a");
    const b = task("b");
    const project = { kind: "project", id: alpha.id };
    const { squad, session } = setup();
    store.setKv(PINNED_TASKS_KEY, JSON.stringify([a.id]));
    store.setKv(ATTENTION_KEY, JSON.stringify({ [a.id]: "track", [session.id]: "track" }));
    expect(service.config.settings().navPins).toEqual([a, session]);
    expect(change({ action: "migrate", projects: [alpha.id, alpha.id, "gone"] }).navPins).toEqual([a, session, project]);
    expect(change({ action: "migrate", projects: [beta.id] }).navPins).toEqual([a, session, project]);
    expect(change({ action: "add", pin: squad }).navPins).toEqual([a, session, project, squad]);
    expect(change({ action: "add", pin: b }).pinnedTasks).toEqual([a.id, b.id]);
    expect(change({ action: "move", pin: b, target: session, after: true }).navPins).toEqual([a, session, b, project, squad]);
    const removed = change({ action: "remove", pin: a });
    expect(removed.attention?.[a.id]).toBe("track");
    expect(removed.pinnedTasks).toEqual([b.id]);
    expect(service.config.updateSettings({ attention: { [session.id]: null } }).navPins).toEqual([b, project, squad]);
    expect(service.config.updateSettings({ pinnedTasks: [a.id] }).navPins).toEqual([project, squad, a]);
    expect(() => change({ action: "add", pin: { kind: "topic", id: "x" } })).toThrow(/invalid nav pin/);
    expect(() => change({ action: "add", pin: { kind: "squad", id: "gone" } })).toThrow(/失效/);
  });

  it("drops archived tasks, projects, sessions and squads permanently, including old task and track keys", async () => {
    const a = task("a");
    const { squad, session, record } = setup();
    service.config.updateSettings({ pinnedTasks: [a.id], attention: { [a.id]: "track", [session.id]: "track" } });
    change({ action: "add", pin: squad });
    change({ action: "add", pin: { kind: "project", id: beta.id } });
    await service.tasks.archiveTask(a.id);
    await service.tasks.unarchiveTask(a.id);
    await service.projects.archiveWorkspace(beta.id);
    await service.projects.unarchiveWorkspace(beta.id);
    expect(service.config.settings()).toMatchObject({ pinnedTasks: [], navPins: [session, squad], attention: { [session.id]: "track" } });
    await service.tasks.archiveSessions([store.getSession(session.id)!]);
    expect(service.config.settings()).toMatchObject({ navPins: [squad], attention: {} });
    writeSquads(store, [{ ...record, endedAt: new Date().toISOString() }]);
    service.config.pruneNavPins();
    writeSquads(store, [record]);
    expect(service.config.settings().navPins).toEqual([]);
  });
});
