import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelProfile, Session, Task, Workspace } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { roleFacts } from "../../core/role.js";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { deskSnapshot } from "../desk/snapshot.js";

// A session without a task (R3-25, 2026-12-07, plans/squad-view.md): a 小队's, or 自由 (no owner). What the rest of the
// Host does with one.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];

let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;
let alpha: Workspace;
let task: Task;
let lead: Session;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-alone-"));
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  mkdirSync(join(root, "alpha"));
  alpha = store.addWorkspace({ path: join(root, "alpha"), name: "alpha" });
  task = store.createTask({ title: "维护", workspaceId: alpha.id });
  lead = await service.tasks.addSession(task.id, { profileId: "p-ds" });
});

afterEach(async () => {
  await servers.close();
  store.close();
  removeTempDir(root);
});

const free = () => service.tasks.startSession({ taskId: null, topicId: null }, alpha, { profileId: "p-ds" });

describe("a session without a task", () => {
  it("a 小队's: started by a 领队 in a task, does its work as a task's does, opens its own sub-sessions in the 小队", async () => {
    const member = await service.sessions.startPeer(lead.id, { text: "改列表", title: "队员一" }, { squadId: "sq-1" }, "领队");
    expect(member).toMatchObject({ taskId: null, topicId: null, squadId: "sq-1", startedBy: lead.id, reportTo: lead.id, workspaceId: alpha.id });
    expect(roleFacts(service, member.id)).toMatchObject({ role: "worker", task: null, taskLead: false });
    const sub = await service.sessions.startPeer(member.id, { text: "查一下", title: "子会话" });
    expect(sub).toMatchObject({ taskId: null, squadId: "sq-1", startedBy: member.id });
    expect(store.listItems(sub.id).find((i) => i.type === "user")).toMatchObject({ text: expect.stringContaining("【由小队里的会话「队员一」开启】") });
    // Its 事项 are the 小队's, numbered there.
    expect(service.collab.matters.delegateOf(sub.id, member.id)).toMatchObject({ scopeId: "sq-1", no: 2 });
    // The 领队 goes on with its 队员 although it is in a task and they are not; the 队员 with its own.
    expect((await service.sessions.renamePeer(lead.id, { sessionId: member.id, title: "改名" })).title).toBe("改名");
    await expect(service.sessions.renamePeer(lead.id, { sessionId: sub.id, title: "x" })).rejects.toThrow(/不是你用 session_start 开的/);
    expect((await service.sessions.renamePeer(member.id, { sessionId: sub.id, title: "子" })).title).toBe("子");
  });

  it("hands over without a task: kept by the session; a topic's session still has nowhere to", async () => {
    const s = await free();
    const note = service.collab.addSessionNote(s.id, { text: "做完了", kind: "handoff" });
    expect(note).toMatchObject({ taskId: null, sessionId: s.id, kind: "handoff" });
    expect(store.listSessionNotes(s.id)).toEqual([note]);
    expect(service.collab.addSessionNote(lead.id, { text: "进度", kind: "progress" }).taskId).toBe(task.id);
    const topic = store.createTopic({ title: "专题" });
    const t = await service.tasks.startSession({ taskId: null, topicId: topic.id }, alpha, { profileId: "p-ds" });
    expect(() => service.collab.addSessionNote(t.id, { text: "x" })).toThrow(/专题会话/);
  });

  it("自由: opens no sessions, gets mail, has its 事项 under its own id", async () => {
    const s = await free();
    await expect(service.sessions.startPeer(s.id, { text: "开一个" })).rejects.toThrow("你不在任何任务或小队里，不能开会话。");
    expect(service.collab.matters.scopeOf(s)).toBe(s.id);
    expect(service.collab.sendMail(lead.id, { kind: "session", sessionId: s.id }, "看一眼")).toMatchObject({ to: { kind: "session", sessionId: s.id } });
  });

  it("goes and comes back with its project, is listed and deleted in 数据管理, and is in _amo/sessions.json", async () => {
    const s = await free();
    const other = await free();
    const snap = deskSnapshot({ workspaces: [alpha], topics: [], tasks: [task], sessions: store.listSessions(), profiles: PROFILES }) as { "sessions.json": { sessions: Array<{ id: string; taskId: string | null; task: string | null }> } };
    expect(snap["sessions.json"].sessions.find((x) => x.id === s.id)).toMatchObject({ taskId: null, task: null });
    expect(service.projects.archiveFacts(alpha.id).moving).toEqual([]);
    await service.projects.archiveWorkspace(alpha.id);
    expect(store.getSession(s.id)?.archivedAt).toBeTruthy();
    await service.projects.unarchiveWorkspace(alpha.id);
    expect(store.getSession(s.id)?.archivedAt).toBeNull();
    await service.sessions.archive(s.id);
    expect(store.getSession(other.id)?.archivedAt).toBeNull();
    expect(service.data.archived().filter((e) => e.kind === "session").map((e) => e.id)).toEqual([s.id]);
    expect((await service.data.purge("session", s.id)).sessions).toBe(1);
    expect(store.getSession(s.id)).toBeUndefined();
    expect(store.getSession(other.id)).toBeDefined();
  });
});
