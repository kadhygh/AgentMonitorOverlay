import { textOf } from "../../mcp/tool-kit.js";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { REMOTE_FILE_CHUNK, REMOTE_FILES_SINCE, REMOTE_FORK_SINCE, REMOTE_MCP_SINCE, REMOTE_SESSION_TITLE_SINCE, REMOTE_ORDER_SINCE, REMOTE_PICK_MODEL_SINCE, REMOTE_KINDS, REMOTE_SEND_NOW_SINCE, REMOTE_WITHDRAW_SINCE, REMOTE_LOST_MS, remoteHeldTasks, remoteInUse, remoteProfileId, remoteQuitNote, remoteStartFor, splitFileRefItems, withFileRefs, type HostEvent, type ModelProfile, type RemoteCatalog, type RemoteState, type SessionItem } from "@amo-studio/protocol";
import { saveAccount, type Protector } from "@amo-studio/account";
import { RelayStore, startRelayServer, type DeviceEvent, type RelayServer } from "@amo-studio/relay";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { Backoff } from "./link.js";
import { fitItem, senderOf } from "./grants.js";
import { amoToolsFor } from "../../mcp/tools.js";
import { FEATURES } from "../index.js";
import { untypedRoute } from "../../http/route.js";
import { HostError } from "../../core/shared.js";

// 远程, step 2 (plans/done/remote-session.md, 2026-10-29): A grants a task to a paired B; B's copy follows A, B's messages,
// approvals, 打断 and new sessions run on A, a revoked grant stays readable on B, and catch-up goes by seq. Two Hosts
// through a relay service on this machine (never the team server), the fake Codex app-server as the model.

const fake: Protector = {
  protect: async (t) => Buffer.from(`enc:${t}`).toString("base64"),
  unprotect: async (d) => Buffer.from(d, "base64").toString().slice(4),
};
const PROFILES: ModelProfile[] = [
  { id: "p", label: "P", runtime: "codex", provider: "x", model: "m" },
  { id: "q", label: "Q", runtime: "codex", provider: "y", model: "n" },
];

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const tempDir = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), `amo-rtask-${name}-`));
  cleanups.push(() => removeTempDir(d));
  return d;
};

async function until<T>(read: () => T, ok: (v: T) => boolean, what = "condition", ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(v)?.slice(0, 500)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

let relayStore: RelayStore;
let relay: RelayServer;

async function relayService(): Promise<{ url: string; keys: Record<string, string> }> {
  relayStore = new RelayStore(":memory:");
  relay = await startRelayServer({ store: relayStore, host: "127.0.0.1", port: 0 });
  cleanups.push(() => relayStore.close());
  cleanups.push(() => relay.close());
  const keys = { 台式机的我: relayStore.register("台式机的我", "pw-aaaa").key, 笔记本的我: relayStore.register("笔记本的我", "pw-bbbb").key };
  return { url: relay.url, keys };
}

/** `profiles`: the Host's models (the runtime runs Codex's only: PROFILES). */
async function host(name: string, server: string, account: string, key: string, profiles: ModelProfile[] = PROFILES) {
  const home = tempDir(name);
  const env = { AMO_HOME: home, COMPUTERNAME: name };
  await saveAccount({ server, name: account, key }, { env, protector: fake });
  const store = new Store(join(tempDir(`${name}-data`), "studio.db"));
  const servers = new FakeServers(PROFILES);
  const service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), profiles);
  const options = { env, protector: fake, watchMs: 30, backoff: new Backoff({ baseMs: 30, maxMs: 120 }), pingTimeoutMs: 2000 };
  service.remote.start(options);
  // Off until turned on (2026-10-30).
  await service.remote.setEnabled(true);
  cleanups.push(async () => {
    service.remote.stop();
    await servers.close();
    store.close();
  });
  const state = () => service.remote.state();
  return { service, store, env, state, remote: service.remote, restart: () => service.remote.start(options) };
}

const online = (s: RemoteState) => s.connection.state === "online";

/** A (台式机的我) and B (笔记本的我), paired: A allowed B. */
async function paired(aProfiles: ModelProfile[] = PROFILES) {
  const { url, keys } = await relayService();
  const a = await host("A-PC", url, "台式机的我", keys["台式机的我"]!, aProfiles);
  const b = await host("B-PC", url, "笔记本的我", keys["笔记本的我"]!);
  await until(a.state, online, "A online");
  await until(b.state, online, "B online");
  await b.remote.requestPair("台式机的我");
  const req = (await until(a.state, (s) => s.incoming.length === 1, "request")).incoming[0]!;
  await a.remote.answer(req.id, true);
  await until(b.state, (s) => s.peers.length === 1 && s.peers[0]!.online === true, "B sees A");
  const toB = { account: "笔记本的我", device: b.state().device!.id };
  const aDevice = a.state().device!.id;
  return { url, keys, a, b, toB, aDevice };
}

type Pair = Awaited<ReturnType<typeof paired>>;
const items = (h: Pair["a"], sessionId: string) => h.store.listItems(sessionId);
const agentTexts = (h: Pair["a"], sessionId: string) => items(h, sessionId).flatMap((i) => (i.type === "agent" && !i.streaming ? [i.markdown] : []));
/**
 * The route guard as the HTTP server runs it, with the route as declared (its `remoteCopy`, 2026-11-05: it was a list of
 * method + path in RemoteFeature).
 */
const guard = (h: Pair["a"], method: string, path: string, params: Record<string, string>) => {
  const declared = FEATURES.flatMap((f) => f.routes(h.service)).find((r) => r.method === method && r.path === path);
  if (!declared) throw new Error(`no route ${method} ${path}`);
  h.service.remote.guardRoute(declared, params);
};

/** A task on A with one session that has answered once. */
async function taskOnA(a: Pair["a"], title = "远程任务") {
  const { task, session } = await a.service.tasks.createTask({ title, firstSession: { profileId: "p", text: "第一句" } });
  await until(() => agentTexts(a, session!.id), (t) => t.includes("FAKE: 第一句"), "A's first reply");
  await until(() => a.store.getSession(session!.id)!.status, (s) => s === "idle" || s === "completed", "A idle");
  return { task, session: session! };
}

describe("remote tasks between two Hosts (step 2)", () => {
  it("A grants a task: B's copy follows, B's messages, approvals (first come) and new sessions run on A; revoked, it stays readable", async () => {
    const { a, b, toB, aDevice } = await paired();
    const { task, session } = await taskOnA(a);

    a.remote.grant(task.id, toB);
    expect(a.state().grants).toMatchObject([{ taskId: task.id, account: "笔记本的我", name: "B-PC" }]);
    // B: a copy under A's ids, in its common space, its sessions running "remote" on A's models.
    const copy = await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active", "B's copy");
    expect(copy!.title).toBe("远程任务");
    expect(copy!.remote).toMatchObject({ account: "台式机的我", device: aDevice, name: "A-PC", allowed: [remoteProfileId(aDevice, "p")] });
    expect(copy!.workspaceId).toBe(b.service.commonWorkspace().id);
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 第一句"), "B has A's items");
    expect(b.store.getSession(session.id)).toMatchObject({ runtime: "remote", profileId: remoteProfileId(aDevice, "p"), taskId: task.id });
    expect(items(b, session.id).map((i) => [i.id, i.seq])).toEqual(items(a, session.id).map((i) => [i.id, i.seq]));
    // The model's name, for B's windows: a hidden profile.
    expect(b.service.snapshot().profiles.find((p) => p.id === remoteProfileId(aDevice, "p"))).toMatchObject({ label: "Codex · P", runtime: "remote", hidden: true });

    // A message from B runs on A, and its reply comes back to B.
    await b.service.sessions.sendMessage(session.id, "从 B 发的");
    await until(() => agentTexts(a, session.id), (t) => t.includes("FAKE: 从 B 发的"), "A replies");
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 从 B 发的"), "B sees the reply");
    await until(() => b.store.getSession(session.id)!.status, (s) => s === "idle" || s === "completed", "B's copy idle");

    // An approval: B answers it first; A's card follows; a second answer is refused, saying why.
    await b.service.sessions.sendMessage(session.id, "[[shell: cmd /c echo remote]]");
    const pending = (await until(() => items(b, session.id).find((i) => i.type === "approval" && i.state === "pending"), Boolean, "B has the approval")) as Extract<SessionItem, { type: "approval" }>;
    expect(b.store.getSession(session.id)!.status).toBe("awaiting-approval");
    await b.service.sessions.respondApproval(session.id, pending.approvalId, "accept");
    await until(() => a.store.getItem(pending.id), (i) => (i as { state?: string })?.state === "accepted", "A's approval accepted");
    await until(() => b.store.getItem(pending.id), (i) => (i as { state?: string })?.state === "accepted", "B's approval accepted");
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE-RAN"), "B sees the command ran");
    await expect(b.service.sessions.respondApproval(session.id, pending.approvalId, "decline")).rejects.toThrow(/已经处理过|not pending/);

    // A new session from B: only on a model A allows (by default those the task already uses).
    await expect(b.service.tasks.addSession(task.id, { profileId: remoteProfileId(aDevice, "q") })).rejects.toThrow("不在 A-PC 允许远程使用的模型里");
    await expect(b.service.tasks.addSession(task.id, { profileId: "p" })).rejects.toThrow("不在 A-PC 允许远程使用的模型里");
    const second = await b.service.tasks.addSession(task.id, { profileId: remoteProfileId(aDevice, "p"), text: "B 开的会话" });
    expect(a.store.getSession(second.id)).toMatchObject({ taskId: task.id, profileId: "p", runtime: "codex" });
    await until(() => agentTexts(b, second.id), (t) => t.includes("FAKE: B 开的会话"), "B sees its new session's reply");
    // A allows Q too: B's copy hears it.
    a.remote.setAllowed({ profiles: ["p", "q"], defaultProfile: "q", permission: "read-only" });
    await until(() => b.store.getTask(task.id)!.remote!.allowed, (l) => l.join() === [remoteProfileId(aDevice, "q"), remoteProfileId(aDevice, "p")].join(), "B gets the new allowed list");
    const third = await b.service.tasks.addSession(task.id, { profileId: remoteProfileId(aDevice, "q") });
    expect(a.store.getSession(third.id)).toMatchObject({ profileId: "q", options: { permission: "read-only" } });

    // What only A does is refused on B (its Host and its runtime both).
    await expect(async () => b.service.tasks.updateTask(task.id, { column: "done" })).rejects.toThrow("远程任务");
    expect(() => guard(b, "POST", "/api/tasks/:id/unarchive", { id: task.id })).toThrow("A-PC 上的远程任务");
    expect(() => guard(b, "POST", "/api/sessions/:id/messages", { id: session.id })).not.toThrow();
    // A write added later that does not say whether a copy takes it is refused, not run here (2026-11-05, 8a).
    expect(() => b.service.remote.guardRoute(untypedRoute("POST", "/api/sessions/:id/something-new", () => ({ ok: true })), { id: session.id })).toThrow("A-PC 上的远程任务");
    expect(() => b.service.remote.guardRoute(untypedRoute("POST", "/api/sessions/:id/something-new", () => ({ ok: true }), { remoteCopy: "forward" }), { id: session.id })).not.toThrow();
    // A's own tasks are never B's to reach.
    const other = await a.service.tasks.createTask({ title: "没授权的" });
    await expect(b.service.tasks.addSession(other.task.id, { profileId: remoteProfileId(aDevice, "p") })).rejects.toThrow();

    // Revoked: B keeps what it has, readable, and reaches the task no more.
    a.remote.revoke(task.id, toB);
    const revoked = await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "revoked", "B's copy revoked");
    expect(revoked!.remote!.reason).toBe("授权已收回");
    expect(agentTexts(b, session.id)).toContain("FAKE: 从 B 发的");
    await expect(b.service.sessions.sendMessage(session.id, "还能发吗")).rejects.toThrow("授权已收回");
    // Archived on B: the copy is gone from B; A keeps the task.
    await b.service.tasks.archiveTask(task.id);
    expect(b.store.getTask(task.id)).toBeUndefined();
    expect(b.store.getSession(session.id)).toBeUndefined();
    expect(a.store.getTask(task.id)!.archivedAt).toBeNull();
  }, 60_000);

  it("B away: back, it catches up by seq and re-checks approvals; a grant taken back meanwhile is revoked; an archived copy does not come back", async () => {
    const { a, b, toB } = await paired();
    const { task, session } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 第一句"), "B has the first reply");

    // B goes away; A goes on, and an approval waits.
    b.remote.stop();
    await until(a.state, (s) => s.peers[0]?.online === false, "A sees B gone");
    expect(remoteHeldTasks(a.state(), Date.now()).has(task.id)).toBe(true);
    expect(remoteHeldTasks(a.state(), Date.now() + REMOTE_LOST_MS + 1000).has(task.id)).toBe(false);
    await a.service.sessions.sendMessage(session.id, "B 不在的时候");
    await until(() => agentTexts(a, session.id), (t) => t.includes("FAKE: B 不在的时候"), "A replies");
    await a.service.sessions.sendMessage(session.id, "[[shell: cmd /c echo later]]");
    const approval = (await until(() => items(a, session.id).find((i) => i.type === "approval" && i.state === "pending"), Boolean, "A's approval")) as Extract<SessionItem, { type: "approval" }>;
    b.restart();
    await until(() => items(b, session.id).find((i) => i.id === approval.id), Boolean, "B caught up to the approval");
    expect(agentTexts(b, session.id)).toContain("FAKE: B 不在的时候");
    expect(b.store.getSession(session.id)!.status).toBe("awaiting-approval");
    // A answers it itself; B's card follows (first come on A's side this time).
    await a.service.sessions.respondApproval(session.id, approval.approvalId, "decline");
    await until(() => b.store.getItem(approval.id), (i) => (i as { state?: string })?.state === "declined", "B's card follows A");

    // Taken back while B is away: B finds out when it is back.
    b.remote.stop();
    await until(a.state, (s) => s.peers[0]?.online === false, "A sees B gone again");
    a.remote.revoke(task.id, toB);
    b.restart();
    await until(() => b.store.getTask(task.id)?.remote?.state, (s) => s === "revoked", "revoked after coming back");

    // Granted again, archived on B while the grant lasts: put away, a sync does not bring it back.
    const second = await taskOnA(a, "第二个");
    a.remote.grant(second.task.id, toB);
    await until(() => b.store.getTask(second.task.id)?.remote?.state, (s) => s === "active", "second copy");
    await b.service.tasks.archiveTask(second.task.id);
    await b.remote.copies.syncPeer(toA(a));
    expect(b.store.getTask(second.task.id)).toBeUndefined();
  }, 60_000);

  it("B back after a long time away (2026-11-01): the many missed items are written at once and the windows told once, with the progress shown meanwhile", async () => {
    const { a, b, toB } = await paired();
    const { task, session } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 第一句"), "B has the first reply");
    b.remote.stop();
    await until(a.state, (s) => s.peers[0]?.online === false, "A sees B gone");
    // Hours of work on A while B was away: more than a page of items.
    for (let i = 0; i < 450; i++) a.store.appendItem({ id: `away-${i}`, sessionId: session.id, createdAt: new Date().toISOString(), type: "notice", level: "info", message: `离开时的第 ${i} 条` });
    const seen: HostEvent[] = [];
    b.service.on("event", (e: HostEvent) => seen.push(e));
    // R4-18: B commits a page once, A reads only what a page takes (not all that is left, every page).
    let commits = 0;
    let within = 0;
    const exec = b.store.db.exec.bind(b.store.db);
    const put = b.store.putRemoteItem.bind(b.store);
    const list = a.store.listItems.bind(a.store);
    let read = 0;
    const spies = [
      vi.spyOn(b.store.db, "exec").mockImplementation((sql) => (sql === "COMMIT" && commits++, exec(sql))),
      vi.spyOn(b.store, "putRemoteItem").mockImplementation((item) => {
        if (item.id.startsWith("away-") && b.store.db.isTransaction) within++;
        if (item.id === "away-0") commits = 0;
        return put(item);
      }),
      vi.spyOn(a.store, "listItems").mockImplementation((...args) => {
        const out = list(...args);
        read += out.length;
        return out;
      }),
    ];
    b.restart();
    await until(() => b.store.getItem("away-449"), Boolean, "B caught up");
    for (const spy of spies) spy.mockRestore();
    expect(within).toBe(450);
    expect(commits).toBeGreaterThan(0);
    expect(commits).toBeLessThanOrEqual(5);
    expect(read).toBeLessThan(650);
    await until(() => seen.filter((e) => e.type === "items.reloaded"), (r) => r.length > 0, "told once");
    expect(items(b, session.id).filter((i) => i.id.startsWith("away-")).length).toBe(450);
    // Not one by one.
    expect(seen.filter((e) => e.type === "item.appended" && e.item.id.startsWith("away-")).length).toBe(0);
    expect(seen.filter((e) => e.type === "items.reloaded").map((e) => (e as { sessionId: string }).sessionId)).toEqual([session.id]);
    // The task came before its items; the progress is gone once done.
    const firstTask = seen.findIndex((e) => e.type === "task.upserted" && e.task.id === task.id);
    const reloaded = seen.findIndex((e) => e.type === "items.reloaded");
    expect(firstTask).toBeGreaterThanOrEqual(0);
    expect(firstTask).toBeLessThan(reloaded);
    await until(b.state, (s) => (s.syncing ?? []).length === 0, "progress gone");

    // A few missed items still come one by one.
    b.remote.stop();
    await until(a.state, (s) => s.peers[0]?.online === false, "A sees B gone again");
    for (let i = 0; i < 3; i++) a.store.appendItem({ id: `brief-${i}`, sessionId: session.id, createdAt: new Date().toISOString(), type: "notice", level: "info", message: `短暂离开 ${i}` });
    seen.length = 0;
    b.restart();
    await until(() => b.store.getItem("brief-2"), Boolean, "B caught up again");
    await until(() => seen.filter((e) => e.type === "item.appended" && e.item.id.startsWith("brief-")), (r) => r.length === 3, "one by one");
    expect(seen.some((e) => e.type === "items.reloaded")).toBe(false);
  }, 60_000);

  it("A lost its last commits (power lost, R4-18) and went on: B's copy follows A", async () => {
    const { a, b, toB } = await paired();
    const { task, session } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 第一句"), "B has the first reply");
    const add = (id: string) => a.service.appendItem({ id, sessionId: session.id, createdAt: new Date().toISOString(), type: "notice", level: "info", message: id });
    for (const id of ["kept", "lost-1", "lost-2", "lost-3"]) add(id);
    await until(() => b.store.getItem("lost-3"), Boolean, "B has them");
    a.store.db.prepare("DELETE FROM items WHERE id LIKE 'lost-%'").run();
    add("after-1");
    add("after-2");
    await until(() => b.store.getItem("after-2"), Boolean, "B has what came after");
    expect(items(b, session.id).map((i) => [i.seq, i.id])).toEqual(items(a, session.id).map((i) => [i.seq, i.id]));
  }, 60_000);

  it("A away: B cannot send (said why) and catches up once A is back; a question is answered from B", async () => {
    const { a, b, toB } = await paired();
    const { task, session } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 第一句"), "B's copy");

    // A question from A's session, answered on B; A's reply comes back.
    await b.service.sessions.sendMessage(session.id, "[[ask]]");
    const q = await until(() => items(b, session.id).find((i) => i.type === "question" && i.state === "pending"), Boolean, "B has the question");
    expect(b.store.getSession(session.id)!.status).toBe("awaiting-answer");
    await b.service.sessions.answerQuestion(session.id, q!.id, { action: "answer", answers: [{ id: "target", selected: [], other: "从 B 答的" }, { id: "token", selected: [], other: "x" }] });
    await until(() => agentTexts(b, session.id), (t) => t.some((x) => x.startsWith("FAKE-ANSWERS") && x.includes("从 B 答的")), "B sees A's reply to the answer");
    await until(() => b.store.getItem(q!.id), (i) => (i as { state?: string })?.state === "answered", "B's question answered");

    // A goes away (its Studio quits): B says so and sends nothing.
    a.remote.stop();
    await until(b.state, (s) => s.peers[0]?.online === false, "B sees A gone");
    await expect(b.service.sessions.sendMessage(session.id, "A 不在")).rejects.toThrow("A-PC 离线，回来后再发");
    expect(items(a, session.id).some((i) => i.type === "user" && i.text === "A 不在")).toBe(false);
    // A works on meanwhile, and comes back: B catches up by itself.
    await a.service.sessions.sendMessage(session.id, "A 自己接着做");
    await until(() => agentTexts(a, session.id), (t) => t.includes("FAKE: A 自己接着做"), "A replies");
    a.restart();
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: A 自己接着做"), "B catches up after A is back");
    await b.service.sessions.sendMessage(session.id, "A 回来了");
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: A 回来了"), "B's message goes again");
  }, 60_000);

  it("unpairing on A takes every grant with it; B's copies say the pairing ended", async () => {
    const { a, b, toB } = await paired();
    const { task } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    await until(() => b.store.getTask(task.id)?.remote?.state, (s) => s === "active", "copy");
    await a.remote.unpair(toB);
    expect(a.state().grants).toEqual([]);
    const t = await until(() => b.store.getTask(task.id), (x) => x?.remote?.state === "revoked", "revoked on B");
    expect(t!.remote!.reason).toBe("配对已解除");
  }, 30_000);

  it("answers a repeated command once, refuses what is not granted, and grants only to devices it allowed", async () => {
    const { url, keys } = await relayService();
    const a = await host("A-PC", url, "台式机的我", keys["台式机的我"]!);
    await until(a.state, online, "A online");
    const { task, session } = await taskOnA(a);
    const bDevice = "d_bbbbbbbbbbbbbbbbbbbbbbbb";
    await expect(async () => a.remote.grant(task.id, { account: "笔记本的我", device: bDevice })).rejects.toThrow("只能授权给这台电脑允许配对的设备");
    const req = (await (await fetch(`${url}/api/devices/pair`, { method: "POST", headers: { authorization: `Bearer ${keys["笔记本的我"]}`, "content-type": "application/json" }, body: JSON.stringify({ device: bDevice, deviceName: "B-raw", to: "台式机的我" }) })).json()) as { request: { id: string } };
    await until(a.state, (s) => s.incoming.length === 1, "request");
    await a.remote.answer(req.request.id, true);
    const ws = new WebSocket(`${url.replace("http", "ws")}/api/devices/ws?device=${bDevice}&name=B-raw`, { headers: { authorization: `Bearer ${keys["笔记本的我"]}` } });
    cleanups.push(() => ws.terminate());
    const got: DeviceEvent[] = [];
    ws.on("message", (d) => got.push(JSON.parse(String(d)) as DeviceEvent));
    await new Promise((r) => ws.once("open", r));
    await until(a.state, (s) => s.peers[0]?.online === true, "A sees B online");
    const toA = { account: "台式机的我", device: a.state().device!.id };
    const answers = (re: string) => got.filter((e) => e.type === "relay" && e.re === re);

    // Not granted yet: said so.
    ws.send(JSON.stringify({ type: "relay", to: toA, id: "early-1", kind: REMOTE_KINDS.task, body: { taskId: task.id } }));
    expect((await until(() => answers("early-1"), (l) => l.length === 1, "refusal"))[0]).toMatchObject({ kind: "error", body: { code: "not_found" } });

    a.remote.grant(task.id, { account: "笔记本的我", device: bDevice });
    // The grant is pushed.
    await until(() => got.filter((e) => e.type === "relay" && e.kind === REMOTE_KINDS.push), (l) => l.some((e) => (e as { body: { type: string } }).body.type === "granted"), "granted push");
    // The same message twice under one id: one message on A, the same answer twice.
    const send = { type: "relay", to: toA, id: "same-send", kind: REMOTE_KINDS.send, body: { sessionId: session.id, text: "只发一次" } };
    ws.send(JSON.stringify(send));
    ws.send(JSON.stringify(send));
    const two = await until(() => answers("same-send"), (l) => l.length === 2, "two answers");
    expect(two[0]).toMatchObject({ kind: REMOTE_KINDS.ok });
    expect(two[1]).toEqual(two[0]);
    await until(() => agentTexts(a, session.id), (t) => t.includes("FAKE: 只发一次"), "A replies once");
    expect(items(a, session.id).filter((i) => i.type === "user" && i.text === "只发一次")).toHaveLength(1);
    // Another session of A's, outside the grant.
    const other = await taskOnA(a, "别的任务");
    ws.send(JSON.stringify({ type: "relay", to: toA, id: "other-1", kind: REMOTE_KINDS.items, body: { sessionId: other.session.id, since: 0 } }));
    expect((await until(() => answers("other-1"), (l) => l.length === 1, "refusal"))[0]).toMatchObject({ kind: "error", body: { code: "not_found", message: "这个任务没有授权给你（可能已经收回）" } });
    // Items in pieces, from a seq.
    ws.send(JSON.stringify({ type: "relay", to: toA, id: "items-1", kind: REMOTE_KINDS.items, body: { sessionId: session.id, since: 2 } }));
    const piece = (await until(() => answers("items-1"), (l) => l.length === 1, "items"))[0] as { body: { items: SessionItem[]; more: boolean } };
    expect(piece.body.more).toBe(false);
    expect(piece.body.items[0]!.seq).toBe(3);
    // An answer that comes back late (as if B's wait had ended) is not answered again: no echo between the two.
    const before = got.length;
    ws.send(JSON.stringify({ type: "relay", to: toA, id: "late-1", kind: "pong", re: "gone-1", body: {} }));
    await new Promise((r) => setTimeout(r, 300));
    expect(got.slice(before).filter((e) => e.type === "relay" && e.re === "late-1")).toEqual([]);
  }, 60_000);

  it("the own account's devices share grants (2026-10-31): a later-paired one gets them, a new grant reaches all, each drops its own; another account's stays apart", async () => {
    const { url, keys } = await relayService();
    const a = await host("A-PC", url, "台式机的我", keys["台式机的我"]!);
    await until(a.state, online, "A online");
    const aDevice = a.state().device!.id;
    const toA = { account: "台式机的我", device: aDevice };
    /** A raw device of `account`, paired with A (A allowed it), its frames kept. */
    const device = async (account: string, id: string, name: string) => {
      const key = keys[account]!;
      const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
      const ws = new WebSocket(`${url.replace("http", "ws")}/api/devices/ws?device=${id}&name=${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${key}` } });
      cleanups.push(() => ws.terminate());
      const got: DeviceEvent[] = [];
      ws.on("message", (d) => got.push(JSON.parse(String(d)) as DeviceEvent));
      await new Promise((r) => ws.once("open", r));
      const req = (await (await fetch(`${url}/api/devices/pair`, { method: "POST", headers, body: JSON.stringify({ device: id, deviceName: name, to: "台式机的我", toDevice: aDevice }) })).json()) as { request: { id: string } };
      await until(a.state, (s) => s.incoming.some((r) => r.id === req.request.id), `${name}'s request`);
      await a.remote.answer(req.request.id, true);
      await until(a.state, (s) => s.peers.some((p) => p.device === id && p.online), `A sees ${name}`);
      const ref = { account, device: id };
      const granted = () => got.flatMap((e) => (e.type === "relay" && e.kind === REMOTE_KINDS.push && (e.body as { type: string }).type === "granted" ? [(e.body as { taskId: string }).taskId] : []));
      return { ws, ref, granted };
    };
    const grantsOf = (ref: { device: string }) => a.state().grants.filter((g) => g.device === ref.device).map((g) => g.taskId).sort();

    const desk = await device("台式机的我", "d_desk00000000000000000000", "台式机");
    const first = await taskOnA(a, "先授权的");
    a.remote.grant(first.task.id, desk.ref);
    // Paired later, the phone gets what the desk computer has, and hears of it.
    const phone = await device("台式机的我", "d_phone0000000000000000000", "手机");
    expect(grantsOf(phone.ref)).toEqual([first.task.id]);
    await until(phone.granted, (l) => l.includes(first.task.id), "phone hears the first grant");
    // A grant to the phone now reaches the desk computer too.
    const second = await taskOnA(a, "后授权的");
    a.remote.grant(second.task.id, phone.ref);
    expect(grantsOf(desk.ref)).toEqual([first.task.id, second.task.id].sort());
    await until(desk.granted, (l) => l.includes(second.task.id), "desk hears the second grant");
    // Another account's device: granted alone, and not given the own account's tasks when it pairs.
    const guest = await device("笔记本的我", "d_guest0000000000000000000", "别人的笔记本");
    expect(grantsOf(guest.ref)).toEqual([]);
    const third = await taskOnA(a, "给别人的");
    a.remote.grant(third.task.id, guest.ref);
    expect(grantsOf(desk.ref)).not.toContain(third.task.id);
    expect(grantsOf(phone.ref)).not.toContain(third.task.id);
    // The phone puts its copy away: its grant ends, the desk computer's stays.
    phone.ws.send(JSON.stringify({ type: "relay", to: toA, id: "drop-1", kind: REMOTE_KINDS.drop, body: { taskId: first.task.id } }));
    await until(() => grantsOf(phone.ref), (l) => !l.includes(first.task.id), "phone's grant dropped");
    expect(grantsOf(desk.ref)).toContain(first.task.id);
    // Taken back from the desk computer here: the phone's own grant to the second stays.
    a.remote.revoke(second.task.id, desk.ref);
    expect(grantsOf(phone.ref)).toEqual([second.task.id]);
  }, 60_000);
});

describe("projects of granted tasks (2026-11-09)", () => {
  it("B's copy names A's project of the task and of each session (never its folder), follows a rename, and says null for the common folder", async () => {
    const { a, b, toB } = await paired();
    const main = a.service.projects.addWorkspace({ path: tempDir("granted-proj") });
    const other = a.service.projects.addWorkspace({ path: tempDir("other-proj") });
    const { task, session } = await a.service.tasks.createTask({ title: "项目里的任务", workspaceId: main.id, firstSession: { profileId: "p", text: "第一句" } });
    // A session in another project (session_start's workspace; before the grant, which keeps delegations in the task's).
    const elsewhere = await a.service.sessions.startPeer(session!.id, { text: "别处的", workspace: other.id });
    a.remote.grant(task.id, toB);
    const copy = await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active", "B's copy");
    expect(copy!.remote).toMatchObject({ project: main.name, sessionProjects: { [session!.id]: main.name, [elsewhere.id]: other.name } });
    expect(JSON.stringify(copy!.remote)).not.toContain(main.path);

    // Renamed on A: the copy's task and session follow.
    a.service.projects.updateWorkspace(main.id, { name: "改名的项目" });
    await until(() => b.store.getTask(task.id)?.remote, (r) => r?.project === "改名的项目" && r.sessionProjects?.[session!.id] === "改名的项目", "B hears the rename");
    expect(b.store.getTask(task.id)!.remote!.sessionProjects![elsewhere.id]).toBe(other.name);

    // A session started later: B names its project too.
    const later = await a.service.tasks.addSession(task.id, { profileId: "p" });
    await until(() => b.store.getTask(task.id)?.remote?.sessionProjects?.[later.id], (p) => p === "改名的项目", "B names the new session's project");

    // A task in A's common folder: null, not a name.
    const { task: plain } = await a.service.tasks.createTask({ title: "公共目录的任务" });
    a.remote.grant(plain.id, toB);
    const plainCopy = await until(() => b.store.getTask(plain.id), (t) => t?.remote?.state === "active", "B's second copy");
    expect(plainCopy!.remote!.project).toBeNull();
  }, 60_000);
});

describe("remote limits on A", () => {
  it("delegated sessions in a granted task stay in its project and on allowed models", async () => {
    const { a, toB } = await paired();
    const { task } = await taskOnA(a);
    expect(a.remote.grants.limitDelegation(task.id, { profileId: "q", elsewhere: false })).toBeNull();
    a.remote.grant(task.id, toB);
    expect(a.remote.grants.limitDelegation(task.id, { profileId: "p", elsewhere: false })).toEqual({ profileId: "p", note: null, permission: undefined });
    expect(a.remote.grants.limitDelegation(task.id, { profileId: "q", elsewhere: false })).toMatchObject({ profileId: "p", note: expect.stringContaining("换成了 Codex · P") });
    expect(() => a.remote.grants.limitDelegation(task.id, { profileId: "p", elsewhere: true })).toThrow("暂时不能把会话开到别的项目");
    expect(() => a.remote.setAllowed({ profiles: ["nope"], defaultProfile: null, permission: null })).toThrow("没有模型 nope");
    expect(() => a.remote.setAllowed({ profiles: ["p"], defaultProfile: "q", permission: null })).toThrow("默认的模型要在允许的里面");
    expect(() => a.remote.setAllowed({ profiles: [], defaultProfile: null, permission: "root" })).toThrow("permission");
    a.remote.setAllowed({ profiles: ["q"], defaultProfile: null, permission: "write" });
    expect(a.remote.grants.limitDelegation(task.id, { profileId: "p", elsewhere: false })).toMatchObject({ profileId: "q", permission: "workspace-write" });
  }, 30_000);

  it("keeps a granted task's reminders off A while the device is online or just gone, not when this computer cannot tell", () => {
    const now = Date.parse("2026-10-29T10:00:00Z");
    const grant = { taskId: "task_1", account: "b", device: "d_b", name: "B", grantedAt: "" };
    const peer = (online: boolean | null, lastSeen: string | null) => ({ account: "b", device: "d_b", name: "B", role: "owner" as const, pairedAt: "", online, lastSeen });
    expect(remoteHeldTasks({ grants: [grant], peers: [peer(true, null)] }, now).has("task_1")).toBe(true);
    expect(remoteHeldTasks({ grants: [grant], peers: [peer(false, new Date(now - 60_000).toISOString())] }, now).has("task_1")).toBe(true);
    expect(remoteHeldTasks({ grants: [grant], peers: [peer(false, new Date(now - REMOTE_LOST_MS - 1).toISOString())] }, now).has("task_1")).toBe(false);
    expect(remoteHeldTasks({ grants: [grant], peers: [peer(null, null)] }, now).has("task_1")).toBe(false);
    expect(remoteHeldTasks(null, now).size).toBe(0);
  });

  it("says when tasks are used from another device: 完全退出's question and keeping the computer awake", () => {
    const grant = (taskId: string, device = "d_b") => ({ taskId, account: "b", device, name: "旧名字", grantedAt: "" });
    const peer = (online: boolean | null, device = "d_b", name = "B 笔记本") => ({ account: "b", device, name, role: "owner" as const, pairedAt: "", online, lastSeen: null });
    const conn = (state: "online" | "offline") => ({ state, message: null, retryAt: null, since: null });
    expect(remoteInUse(null)).toEqual([]);
    expect(remoteInUse({ grants: [grant("t1"), grant("t2")], peers: [peer(true)], connection: conn("online") })).toEqual([{ name: "B 笔记本", tasks: 2 }]);
    // Away, or this computer not connected: nobody uses it now.
    expect(remoteInUse({ grants: [grant("t1")], peers: [peer(false)], connection: conn("online") })).toEqual([]);
    expect(remoteInUse({ grants: [grant("t1")], peers: [peer(true)], connection: conn("offline") })).toEqual([]);
    const two = remoteInUse({ grants: [grant("t1"), grant("t2", "d_c")], peers: [peer(true), peer(true, "d_c", "平板")], connection: conn("online") });
    expect(remoteQuitNote(two)).toBe("有 2 个任务正被 B 笔记本、平板 远程使用，退出后那边会暂停。");
    expect(remoteQuitNote([])).toBeNull();
  });

  it("cuts an item too big for one frame, saying so", () => {
    const big = { id: "i1", sessionId: "s", seq: 1, createdAt: "", type: "agent", markdown: "长".repeat(200_000), streaming: false } as SessionItem;
    const cut = fitItem(big) as Extract<SessionItem, { type: "agent" }>;
    expect(Buffer.byteLength(JSON.stringify(cut))).toBeLessThan(300_000);
    expect(cut.markdown).toContain("远程只传了前面一部分");
    const small = { ...big, markdown: "短" } as SessionItem;
    expect(fitItem(small)).toBe(small);
  });
});

const toA = (a: Pair["a"]) => ({ account: "台式机的我", device: a.state().device!.id });

describe("wrapping up step 2", () => {
  it("B's agents neither see nor touch the copies (AMO MCP); archiving a copy tells A, which ends the grant and stops sending", async () => {
    const { a, b, toB } = await paired();
    const { task, session } = await taskOnA(a, "A 的任务");
    a.remote.grant(task.id, toB);
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 第一句"), "B's copy");
    const own = await b.service.tasks.createTask({ title: "B 自己的任务" });
    const tools = amoToolsFor(b.service, null);
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await tools.find((t) => t.name === name)!.run(args);
      return { error: !!r.isError, text: textOf(r.content[0]!) };
    };
    const board = await call("board_list", {});
    expect(board.text).toContain("B 自己的任务");
    expect(board.text).not.toContain("A 的任务");
    for (const [name, args] of [
      ["task_get", { taskId: task.id }],
      ["session_tree", { taskId: task.id }],
      ["task_describe", { taskId: task.id, description: "改说明" }],
      ["mailbox_send", { to: session.id, text: "留言" }],
    ] as const) {
      const r = await call(name, args);
      expect(r.error, name).toBe(true);
      expect(r.text, name).toContain("是 A-PC（台式机的我）授权给这台电脑的远程任务");
    }
    expect((await call("task_get", { taskId: own.task.id })).error).toBe(false);
    expect(b.store.getTask(task.id)!.description ?? "").toBe("");

    // Archived on B (the grant still on): B tells A, A's grant ends, nothing more is sent.
    await b.service.tasks.archiveTask(task.id);
    await until(a.state, (s) => s.grants.length === 0, "A's grant ends");
    expect(a.store.getTask(task.id)!.archivedAt).toBeNull();
  }, 60_000);
});

describe("requests for tasks between two Hosts (step 4)", () => {
  it("B asks, A allows on an allowed model: the task is made, granted and running on B's board; A refuses another, saying why; B takes a third back", async () => {
    const { a, b } = await paired();
    const A = toA(a);
    // Allowing needs 远端允许的模型 chosen first.
    await b.remote.sendAsk(A, "先没选模型", "跑一下");
    const first = await until(a.state, (s) => s.taskRequests.length === 1, "A has the request");
    expect(first.taskRequests[0]).toMatchObject({ title: "先没选模型", text: "跑一下", name: "B-PC", state: "pending" });
    await expect(a.remote.acceptRequest(first.taskRequests[0]!.id, { workspaceId: a.service.commonWorkspace().id, profileId: "p" })).rejects.toThrow("还没有选远端允许的模型");
    a.remote.setAllowed({ profiles: ["p"], defaultProfile: "p", permission: "read-only" });
    await expect(a.remote.acceptRequest(first.taskRequests[0]!.id, { workspaceId: a.service.commonWorkspace().id, profileId: "q" })).rejects.toThrow("不在远端允许的模型里");
    // B sees it waiting.
    expect(b.state().asks).toMatchObject([{ title: "先没选模型", name: "A-PC", state: "pending" }]);

    // Allowed: a task with the request as its 说明, granted to B, its session started with the request.
    const proj = tempDir("asked-proj");
    const ws = a.service.projects.addWorkspace({ path: proj });
    await a.remote.acceptRequest(first.taskRequests[0]!.id, { workspaceId: ws.id, profileId: "p" });
    expect(a.state().taskRequests).toEqual([]);
    const accepted = await until(b.state, (s) => s.asks[0]?.state === "accepted", "B hears it was allowed");
    const taskId = accepted.asks[0]!.taskId!;
    expect(a.store.getTask(taskId)).toMatchObject({ title: "先没选模型", description: "跑一下", workspaceId: ws.id, column: "doing" });
    expect(a.state().grants).toMatchObject([{ taskId, account: "笔记本的我" }]);
    const session = (await until(() => a.store.listSessions({ taskId })[0], Boolean, "A's session"))!;
    expect(session).toMatchObject({ profileId: "p", options: { permission: "read-only" } });
    await until(() => b.store.getTask(taskId)?.remote?.state, (s) => s === "active", "B's copy");
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 跑一下"), "B sees it run");

    // Refused, saying why.
    await b.remote.sendAsk(A, "第二个", "这个不行吧");
    const second = (await until(a.state, (s) => s.taskRequests.length === 1, "second request")).taskRequests[0]!;
    a.remote.refuseRequest(second.id, "今天不跑这个");
    await until(b.state, (s) => s.asks.some((r) => r.id === second.id && r.state === "refused" && r.reason === "今天不跑这个"), "B hears why");
    await expect(async () => a.remote.refuseRequest(second.id, "again")).rejects.toThrow("已经拒绝了");
    // Put away on B: gone from its list (and from A's).
    await b.remote.withdrawAsk(second.id);
    expect(b.state().asks.some((r) => r.id === second.id)).toBe(false);

    // Taken back while waiting: A no longer has it.
    await b.remote.sendAsk(A, "第三个", "算了");
    const third = (await until(a.state, (s) => s.taskRequests.length === 1, "third request")).taskRequests[0]!;
    await b.remote.withdrawAsk(third.id);
    expect(a.state().taskRequests).toEqual([]);
    await expect(a.remote.acceptRequest(third.id, { workspaceId: ws.id, profileId: "p" })).rejects.toThrow("没有这个请求");

    // A away: B's request does not go (the server keeps none), and says why.
    a.remote.stop();
    await until(b.state, (s) => s.peers[0]?.online === false, "B sees A gone");
    await expect(b.remote.sendAsk(A, "A 不在", "发不出去")).rejects.toThrow("A-PC 不在线，请求没发出去");
    expect(b.state().asks.some((r) => r.title === "A 不在")).toBe(false);
    // Only to a device that allowed this computer; empty texts are refused.
    await expect(a.remote.sendAsk({ account: "笔记本的我", device: b.state().device!.id }, "反过来", "不行")).rejects.toThrow();
  }, 90_000);

  it("A answers while B is away: B learns it when it is back; unpairing drops the requests", async () => {
    const { a, b, toB } = await paired();
    a.remote.setAllowed({ profiles: ["p"], defaultProfile: null, permission: null });
    await b.remote.sendAsk(toA(a), "B 走开时回答", "第一句");
    const r = (await until(a.state, (s) => s.taskRequests.length === 1, "request")).taskRequests[0]!;
    b.remote.stop();
    await until(a.state, (s) => s.peers[0]?.online === false, "A sees B gone");
    a.remote.refuseRequest(r.id, "等你回来再说");
    b.restart();
    await until(b.state, (s) => s.asks.some((x) => x.id === r.id && x.state === "refused" && x.reason === "等你回来再说"), "B catches up on the answer");
    await b.remote.sendAsk(toA(a), "还没回答", "等着");
    await until(a.state, (s) => s.taskRequests.length === 1, "pending");
    await a.remote.unpair(toB);
    expect(a.state().taskRequests).toEqual([]);
    await until(b.state, (s) => s.asks.length === 0, "B's requests to A gone with the pairing");
  }, 60_000);
});

describe("远程创建 between two Hosts (plans/done/remote-page-and-new-task.md 4.1)", () => {
  it("nothing allowed: refused, saying where to tick; the catalog lists only allowed projects, the topics with their allowed projects and the allowed models", async () => {
    const { a, b } = await paired();
    const A = toA(a);
    // Nothing ticked on A: B's catalog is empty, creating is refused with where to tick.
    expect(a.state().allowedProjects).toEqual({ workspaceIds: [], common: false });
    expect(await b.remote.catalog(A)).toMatchObject({ name: "A-PC", projects: [], allowCommon: false, models: [] });
    await expect(b.remote.create(A, { text: "跑一下", topicId: null, workspaceId: null, profileId: "p" })).rejects.toThrow("A-PC 还没勾远端允许的项目：在那台电脑的 远程 → 远程设置 里勾");

    const yes = a.service.projects.addWorkspace({ path: tempDir("allowed-proj") });
    const no = a.service.projects.addWorkspace({ path: tempDir("other-proj") });
    const topic = a.service.topics.createTopic({ title: "掉落表", workspaceIds: [yes.id, no.id] });
    a.remote.setAllowedProjects({ workspaceIds: [yes.id], common: false });
    a.remote.setAllowed({ profiles: ["q", "p"], defaultProfile: "p", permission: null });
    expect(a.state().allowedProjects).toEqual({ workspaceIds: [yes.id], common: false });
    const catalog = await b.remote.catalog(A);
    expect(catalog.projects.map((p) => p.id)).toEqual([yes.id]);
    expect(catalog.allowCommon).toBe(false);
    expect(catalog.topics).toMatchObject([{ id: topic.id, title: "掉落表", workspaceIds: [yes.id] }]);
    expect(catalog.models).toEqual([
      { id: "p", label: "Codex · P" },
      { id: "q", label: "Codex · Q" },
    ]);
    // Only a project that is there; not the common folder by id.
    expect(() => a.remote.setAllowedProjects({ workspaceIds: [a.service.commonWorkspace().id] })).toThrow("没有项目");
    // B asks only devices that allowed it (A did not allow anything the other way round).
    await expect(a.remote.catalog({ account: "笔记本的我", device: b.state().device!.id })).rejects.toThrow("只能在允许了这台电脑配对的设备上建任务");
    // An A that does not know a command yet: B says to update it.
    await expect(b.remote.copies.ask(A, "rt.nothing-yet", {})).rejects.toThrow("A-PC 上的 Studio 版本太旧，先在那台电脑上更新");
  }, 60_000);

  it("问题 #1: B's first sentence offers A's templates — the global ones and the picked allowed project's; not another project's, not B's own", async () => {
    const { a, b } = await paired();
    const A = toA(a);
    const yes = a.service.projects.addWorkspace({ path: tempDir("tpl-allowed") });
    const no = a.service.projects.addWorkspace({ path: tempDir("tpl-other") });
    a.remote.setAllowedProjects({ workspaceIds: [yes.id], common: false });
    a.service.promptTemplates.create({ title: "全局的", body: "g" });
    a.service.promptTemplates.create({ title: "允许项目的", body: "y", workspaceId: yes.id });
    a.service.promptTemplates.create({ title: "别的项目的", body: "n", workspaceId: no.id });
    b.service.promptTemplates.create({ title: "B 自己的", body: "b" });
    const titles = async (workspaceId: string | null) => (await b.remote.catalogTemplates(A, workspaceId)).map((t) => t.title).sort();
    expect(await titles(yes.id)).toEqual(["允许项目的", "全局的"]);
    // A project not allowed, or no project while the common folder is not: refused as rt.create would.
    await expect(titles(no.id)).rejects.toThrow("这个项目不在 A-PC 远端允许的项目里");
    await expect(titles(null)).rejects.toThrow("A-PC 不允许远程任务不选项目");
    // The common folder: the global ones only (A's list without a project would be every project's).
    a.remote.setAllowedProjects({ workspaceIds: [yes.id], common: true });
    expect(await titles(null)).toEqual(["全局的"]);
  }, 60_000);

  it("a device that read the catalog hears of changes at once: 远端允许的项目, 远端允许的模型, a project renamed; nothing changed, nothing sent", async () => {
    const { a, b } = await paired();
    const A = toA(a);
    const pushed: RemoteCatalog[] = [];
    b.service.on("event", (e) => e.type === "remote.catalog" && e.account === A.account && e.device === A.device && pushed.push(e.catalog));
    const yes = a.service.projects.addWorkspace({ path: tempDir("allowed-proj") });
    const later = a.service.projects.addWorkspace({ path: tempDir("later-proj") });
    a.remote.setAllowedProjects({ workspaceIds: [yes.id], common: false });
    a.remote.setAllowed({ profiles: ["p"], defaultProfile: "p", permission: null });
    // Not asked yet: nothing is sent.
    await new Promise((r) => setTimeout(r, 500));
    expect(pushed).toEqual([]);
    expect((await b.remote.catalog(A)).projects.map((p) => p.id)).toEqual([yes.id]);

    // A saves 远端允许的项目: B has the new catalog without asking.
    a.remote.setAllowedProjects({ workspaceIds: [yes.id, later.id], common: true });
    const first = await until(() => pushed.at(-1), (c) => !!c && c.projects.length === 2, "pushed projects");
    expect(first).toMatchObject({ name: "A-PC", allowCommon: true });
    expect(first!.projects.map((p) => p.id).sort()).toEqual([yes.id, later.id].sort());
    // 远端允许的模型.
    a.remote.setAllowed({ profiles: ["p", "q"], defaultProfile: "q", permission: null });
    expect((await until(() => pushed.at(-1), (c) => c!.models.length === 2, "pushed models"))!.models.map((m) => m.id)).toEqual(["q", "p"]);
    // A project renamed there.
    a.service.projects.updateWorkspace(later.id, { name: "改了名" });
    await until(() => pushed.at(-1), (c) => c!.projects.some((p) => p.name === "改了名"), "pushed rename");
    // Work in a task changes only the order: not sent.
    const count = pushed.length;
    await a.service.tasks.createTask({ title: "只是干活", workspaceId: yes.id });
    await new Promise((r) => setTimeout(r, 800));
    expect(pushed.length).toBe(count);
  }, 60_000);

  it("creates in an allowed project on an allowed model: made in the topic, granted, running, the copy on B; a disallowed project, model or the common folder is refused with the reason", async () => {
    const { a, b } = await paired();
    const A = toA(a);
    const yes = a.service.projects.addWorkspace({ path: tempDir("allowed-proj") });
    const no = a.service.projects.addWorkspace({ path: tempDir("other-proj") });
    const topic = a.service.topics.createTopic({ title: "掉落表" });
    a.remote.setAllowedProjects({ workspaceIds: [yes.id], common: false });
    a.remote.setAllowed({ profiles: ["p"], defaultProfile: "p", permission: "read-only" });
    // B is another account here: 安全 lets it start at once (the default waits, see the next test).
    a.remote.setSecurity({ sameAccount: "run", otherAccount: "run" });
    expect((await b.remote.catalog(A)).confirm).toBe(false);

    await expect(b.remote.create(A, { text: "x", topicId: null, workspaceId: no.id, profileId: "p" })).rejects.toThrow("这个项目不在 A-PC 远端允许的项目里");
    await expect(b.remote.create(A, { text: "x", topicId: null, workspaceId: null, profileId: "p" })).rejects.toThrow("A-PC 不允许远程任务不选项目（公共文件夹）");
    await expect(b.remote.create(A, { text: "x", topicId: null, workspaceId: yes.id, profileId: "q" })).rejects.toThrow("这个模型不在 A-PC 远端允许的模型里");
    await expect(b.remote.create(A, { text: "x", topicId: "tp_gone", workspaceId: yes.id, profileId: "p" })).rejects.toThrow("A-PC 上没有这个专题了");
    await expect(b.remote.create(A, { text: "  ", topicId: null, workspaceId: yes.id, profileId: "p" })).rejects.toThrow("第一句话不能是空的");
    expect(a.store.listTasks()).toEqual([]);

    const made = await b.remote.create(A, { title: "", text: "在 A 上跑这个", topicId: topic.id, workspaceId: yes.id, profileId: "p" });
    expect(made).toMatchObject({ copied: true });
    expect(made.sessionId).toBeTruthy();
    expect(made.taskId).toBeTruthy();
    if (!made.taskId) return;
    expect(a.store.getTask(made.taskId)).toMatchObject({ title: "在 A 上跑这个", workspaceId: yes.id, topicId: topic.id, column: "doing" });
    expect(a.state().grants).toMatchObject([{ taskId: made.taskId, account: "笔记本的我" }]);
    expect(a.store.getSession(made.sessionId!)).toMatchObject({ profileId: "p", options: { permission: "read-only" } });
    expect(b.store.getTask(made.taskId)?.remote).toMatchObject({ state: "active", name: "A-PC" });
    await until(() => agentTexts(b, made.sessionId!), (t) => t.includes("FAKE: 在 A 上跑这个"), "B sees it run");

    // The common folder once A allows it.
    a.remote.setAllowedProjects({ workspaceIds: [], common: true });
    const common = await b.remote.create(A, { title: "公共的", text: "公共文件夹里跑", topicId: null, workspaceId: null, profileId: "p" });
    expect(a.store.getTask(common.taskId ?? "")).toMatchObject({ title: "公共的", workspaceId: a.service.commonWorkspace().id, topicId: null });
    await expect(b.remote.create(A, { text: "x", topicId: null, workspaceId: yes.id, profileId: "p" })).rejects.toThrow("这个项目不在 A-PC 远端允许的项目里");

    // A away: said at once.
    a.remote.stop();
    await until(b.state, (s) => s.peers[0]?.online === false, "B sees A gone");
    await expect(b.remote.create(A, { text: "x", topicId: null, workspaceId: null, profileId: "p" })).rejects.toThrow("A-PC 不在线");
  }, 90_000);

  it("安全: another account's task waits for a yes on A with what B picked; allowed, it runs there; refused, B hears why", async () => {
    const { a, b } = await paired();
    const A = toA(a);
    const yes = a.service.projects.addWorkspace({ path: tempDir("allowed-proj") });
    const topic = a.service.topics.createTopic({ title: "掉落表" });
    a.remote.setAllowedProjects({ workspaceIds: [yes.id], common: false });
    a.remote.setAllowed({ profiles: ["p"], defaultProfile: "p", permission: null });
    // The default: the own account's devices start at once, other accounts' wait — and B knows before it sends.
    expect(a.state().security).toEqual({ sameAccount: "run", otherAccount: "confirm" });
    expect((await b.remote.catalog(A)).confirm).toBe(true);

    const made = await b.remote.create(A, { title: "等确认", text: "先别跑", topicId: topic.id, workspaceId: yes.id, profileId: "p" });
    expect(made).toMatchObject({ taskId: null, sessionId: null, copied: false, waiting: { title: "等确认", state: "pending" } });
    expect(a.store.listTasks()).toEqual([]);
    const held = (await until(a.state, (s) => s.taskRequests.length === 1, "A has it to answer")).taskRequests[0]!;
    expect(held).toMatchObject({ title: "等确认", text: "先别跑", account: "笔记本的我", preset: { workspaceId: yes.id, topicId: topic.id, profileId: "p" } });
    expect(b.state().asks).toMatchObject([{ id: held.id, state: "pending", name: "A-PC" }]);

    // Allowed where B picked: made in that project and topic, granted, running; no 说明 (B wrote only a first sentence).
    await a.remote.acceptRequest(held.id, { workspaceId: yes.id, topicId: topic.id, profileId: "p" });
    const task = a.store.listTasks().find((t) => t.title === "等确认")!;
    expect(task).toMatchObject({ workspaceId: yes.id, topicId: topic.id, column: "doing" });
    expect(task.description ?? "").toBe("");
    expect(a.state().grants).toMatchObject([{ taskId: task.id, account: "笔记本的我" }]);
    await until(b.state, (s) => s.asks.some((r) => r.id === held.id && r.state === "accepted"), "B hears it was allowed");
    await until(() => b.store.getTask(task.id)?.remote?.state, (st) => st === "active", "B's copy");

    // Refused: nothing made, B sees why.
    const second = await b.remote.create(A, { title: "不要", text: "这个不行", topicId: null, workspaceId: yes.id, profileId: "p" });
    a.remote.refuseRequest(second.waiting!.id, "今天不跑");
    await until(b.state, (s) => s.asks.some((r) => r.id === second.waiting!.id && r.state === "refused" && r.reason === "今天不跑"), "B hears the refusal");
    expect(a.store.listTasks().some((t) => t.title === "不要")).toBe(false);

    // Turned off for other accounts: it starts at once again.
    a.remote.setSecurity({ sameAccount: "run", otherAccount: "run" });
    expect((await b.remote.catalog(A)).confirm).toBe(false);
    const direct = await b.remote.create(A, { title: "直接跑", text: "现在跑", topicId: null, workspaceId: yes.id, profileId: "p" });
    expect(direct.taskId).toBeTruthy();
    expect(() => a.remote.setSecurity({ sameAccount: "run", otherAccount: "maybe" })).toThrow("otherAccount 只能是 run 或 confirm");
  }, 90_000);

  it("安全 tells the own account's devices from other accounts'", () => {
    const s = { sameAccount: "run", otherAccount: "confirm" } as const;
    expect(remoteStartFor(s, "dhy", "dhy")).toBe("run");
    expect(remoteStartFor(s, "dhy", "测试-B")).toBe("confirm");
    expect(remoteStartFor(s, null, "dhy")).toBe("confirm");
    expect(remoteStartFor({ sameAccount: "confirm", otherAccount: "run" }, "dhy", "dhy")).toBe("confirm");
  });
});

describe("pictures and files B sends A (2026-10-29 evening)", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const userOn = (h: Pair["a"], sessionId: string, has: string) =>
    until(() => items(h, sessionId).filter((i): i is Extract<SessionItem, { type: "user" }> => i.type === "user").find((i) => i.text.includes(has)), Boolean, `the message «${has}»`);

  it("a message in a granted task carries B's picture and files: A's session sees the picture and A's own paths; folders and missing files are refused on B", async () => {
    const { a, b, toB } = await paired();
    const { task, session } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active", "B's copy");
    // A picture in two pieces, a file with a marked range and note, an empty file.
    const png = Buffer.concat([PNG, Buffer.alloc(REMOTE_FILE_CHUNK + 100, 7)]);
    const pic = b.service.attachments.save(png, { name: "截图.png", mime: "image/png" });
    const dir = tempDir("b-files");
    writeFileSync(join(dir, "说明.txt"), "B 的说明");
    writeFileSync(join(dir, "empty.log"), "");
    await b.service.sessions.sendMessage(session.id, withFileRefs("看一下", [{ path: join(dir, "说明.txt"), startLine: 2, endLine: 3, note: "第二段" }, join(dir, "empty.log")]), [pic.id]);
    const u = (await userOn(a, session.id, "看一下"))!;
    expect(u.text).not.toContain(dir);
    const { text, refs } = splitFileRefItems(u.text);
    expect(text).toBe("看一下");
    expect(refs).toHaveLength(2);
    expect(refs[0]).toMatchObject({ startLine: 2, endLine: 3, note: "第二段" });
    expect(refs[0]!.path.startsWith(a.service.attachments.dir())).toBe(true);
    expect(refs[0]!.path.endsWith("-说明.txt")).toBe(true);
    expect(readFileSync(refs[0]!.path, "utf8")).toBe("B 的说明");
    expect(readFileSync(refs[1]!.path, "utf8")).toBe("");
    expect(u.images).toHaveLength(1);
    expect(readFileSync(u.images![0]!.path).equals(png)).toBe(true);
    await until(() => agentTexts(a, session.id), (t) => t.some((x) => x.includes("看一下")), "A replies");
    // Nothing left waiting on A.
    expect(readdirSync(join(a.service.attachments.dir(), "..", "remote-uploads"))).toEqual([]);

    // Refused on B before anything goes: a folder, a file that is not there.
    await expect(b.service.sessions.sendMessage(session.id, withFileRefs("文件夹", [dir]))).rejects.toThrow("是文件夹");
    await expect(b.service.sessions.sendMessage(session.id, withFileRefs("没了", [join(dir, "nope.txt")]))).rejects.toThrow("找不到");
    // On A: an upload nobody sent.
    await expect(b.remote.copies.ask(toA(a), REMOTE_KINDS.send, { sessionId: session.id, text: "x", uploads: [{ uploadId: "up_nothing1", name: "x" }] })).rejects.toThrow("没有传完整");
    // A new session from B takes them too.
    const started = await b.service.tasks.addSession(task.id, { profileId: b.store.getTask(task.id)!.remote!.allowed[0]!, text: withFileRefs("新会话", [join(dir, "说明.txt")]) });
    const first = (await userOn(a, started.id, "新会话"))!;
    expect(splitFileRefItems(first.text).refs[0]!.path.startsWith(a.service.attachments.dir())).toBe(true);
  }, 60_000);

  it("pictures in a copy are B's own (2026-10-30): B's sent one names B's attachment, one sent on A is fetched; B comments on a reply and sends it", async () => {
    const { a, b, toB } = await paired();
    const { task, session } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active", "B's copy");
    const png = Buffer.concat([PNG, Buffer.alloc(200, 3)]);
    const pic = b.service.attachments.save(png, { name: "截图.png", mime: "image/png" });
    await b.service.sessions.sendMessage(session.id, "看图", [pic.id]);
    expect((await userOn(a, session.id, "看图"))!.images![0]!.id).not.toBe(pic.id);
    // On B the message names the picture B has.
    await until(() => (items(b, session.id).find((i) => i.type === "user" && i.text === "看图") as Extract<SessionItem, { type: "user" }> | undefined)?.images?.[0]?.id, (id) => id === pic.id, "B's own picture");

    // A's person sends one on A: B fetches it and keeps it as its own.
    await until(() => a.store.getSession(session.id)!.status, (s) => s === "idle" || s === "completed", "A idle");
    const onA = a.service.attachments.save(Buffer.concat([PNG, Buffer.alloc(300, 9)]), { name: "A的图.png", mime: "image/png" });
    await a.service.sessions.sendMessage(session.id, "A 发的图", [onA.id]);
    const got = await until(() => (items(b, session.id).find((i) => i.type === "user" && i.text === "A 发的图") as Extract<SessionItem, { type: "user" }> | undefined)?.images?.[0], (im) => !!im?.id && im.id !== onA.id, "A's picture kept on B");
    expect(readFileSync(b.service.attachments.get(got!.id!).path).equals(readFileSync(onA.path))).toBe(true);

    // 批注 on a reply in the copy: kept on B, sent to A as a message.
    expect(() => guard(b, "POST", "/api/sessions/:id/annotations", { id: session.id })).not.toThrow();
    expect(() => guard(b, "POST", "/api/sessions/:id/annotations/send", { id: session.id })).not.toThrow();
    await until(() => b.store.getSession(session.id)!.status, (s) => s === "idle" || s === "completed", "B's copy idle");
    const reply = items(b, session.id).find((i): i is Extract<SessionItem, { type: "agent" }> => i.type === "agent" && !i.streaming)!;
    const quote = reply.markdown.slice(0, 4);
    b.service.review.addAnnotation(session.id, { itemId: reply.id, start: 0, end: quote.length, quote, note: "这里再看看" });
    await b.service.review.sendAnnotations(session.id);
    await userOn(a, session.id, "这里再看看");
  }, 60_000);

  it("B renames the task and a session (2026-10-30): renamed on A, the copy says so at once; other changes stay A's", async () => {
    const { a, b, toB } = await paired();
    const { task, session } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active", "B's copy");
    expect(() => guard(b, "PATCH", "/api/tasks/:id", { id: task.id })).not.toThrow();
    expect(() => guard(b, "PATCH", "/api/sessions/:id", { id: session.id })).not.toThrow();

    expect((await b.service.tasks.patchTask(task.id, { title: "B 起的名字" })).title).toBe("B 起的名字");
    expect(a.store.getTask(task.id)!.title).toBe("B 起的名字");
    expect((await b.service.sessions.renameSession(session.id, "B 的会话名")).title).toBe("B 的会话名");
    expect(a.store.getSession(session.id)!.title).toBe("B 的会话名");
    // A's own rename still comes over.
    a.service.tasks.updateTask(task.id, { title: "A 又改了" });
    await until(() => b.store.getTask(task.id)!.title, (t) => t === "A 又改了", "A's name on B");

    // 提示词模板 (2026-10-31): B sees the templates A offers for the task (A's global ones and its project's), not those
    // of A's other projects nor its own.
    const other = a.store.addWorkspace({ path: tempDir("A-other"), name: "别的项目" });
    a.service.promptTemplates.create({ title: "全局的", body: "g" });
    a.service.promptTemplates.create({ title: "别的项目的", body: "o", workspaceId: other.id });
    b.service.promptTemplates.create({ title: "B 自己的", body: "b" });
    expect((await b.service.remote.copies.templates(b.store.getTask(task.id)!)).map((t) => t.title)).toEqual(["全局的"]);

    expect(() => b.service.tasks.patchTask(task.id, { title: "x", column: "done" })).toThrow("状态、说明和专题");
    expect(() => b.service.tasks.patchTask(task.id, { title: "  " })).toThrow("empty");

    // 归档 / 恢复 a session from B (2026-10-30): done on A, the copy shows it when B's call returns; the task stays.
    expect(() => guard(b, "POST", "/api/sessions/:id/archive", { id: session.id })).not.toThrow();
    expect(() => guard(b, "POST", "/api/sessions/:id/unarchive", { id: session.id })).not.toThrow();
    await until(() => a.store.getSession(session.id)!.status, (s) => s === "idle" || s === "completed", "A idle");
    expect((await b.service.sessions.archive(session.id)).map((s) => s.id)).toContain(session.id);
    expect(a.store.getSession(session.id)!.archivedAt).toBeTruthy();
    expect(b.store.getSession(session.id)!.archivedAt).toBeTruthy();
    expect(b.store.getTask(task.id)!.remote!.state).toBe("active");
    await b.service.sessions.unarchive(session.id);
    expect(a.store.getSession(session.id)!.archivedAt).toBeFalsy();
    expect(b.store.getSession(session.id)!.archivedAt).toBeFalsy();
  }, 60_000);

  it("a task B creates that waits for a yes keeps what B sent until then: refused, it is gone; allowed, the first message carries it", async () => {
    const { a, b } = await paired();
    const A = toA(a);
    const yes = a.service.projects.addWorkspace({ path: tempDir("allowed-proj") });
    a.remote.setAllowedProjects({ workspaceIds: [yes.id], common: false });
    a.remote.setAllowed({ profiles: ["p"], defaultProfile: "p", permission: null });
    const pic = b.service.attachments.save(Buffer.concat([PNG, Buffer.alloc(50, 1)]), { name: "图.png", mime: "image/png" });
    const dir = tempDir("b-files");
    writeFileSync(join(dir, "表.csv"), "a,b\n1,2");

    // Refused: nothing made, the files go.
    const first = await b.remote.create(A, { title: "带附件", text: withFileRefs("看表", [join(dir, "表.csv")]), topicId: null, workspaceId: yes.id, profileId: "p", attachments: [pic.id] });
    const held = (await until(a.state, (s) => s.taskRequests.length === 1, "held")).taskRequests[0]!;
    expect(held.id).toBe(first.waiting!.id);
    expect(held.text).toBe("看表");
    expect(held.attached!.images.map((i) => i.name)).toEqual(["图.png"]);
    expect(held.attached!.files).toMatchObject([{ name: "表.csv" }]);
    const kept = held.attached!.files[0]!.path;
    expect(readFileSync(kept, "utf8")).toBe("a,b\n1,2");
    // B does not get A's paths.
    expect(b.state().asks.find((r) => r.id === held.id)?.attached?.files[0]?.path).toBe("");
    a.remote.refuseRequest(held.id, "不要");
    expect(existsSync(kept)).toBe(false);

    // Allowed: the first message has the picture and the file at A's path.
    const second = await b.remote.create(A, { title: "带附件二", text: withFileRefs("再看表", [join(dir, "表.csv")]), topicId: null, workspaceId: yes.id, profileId: "p", attachments: [pic.id] });
    await until(a.state, (s) => s.taskRequests.some((r) => r.id === second.waiting!.id), "held again");
    await a.remote.acceptRequest(second.waiting!.id, { workspaceId: yes.id, profileId: "p" });
    const task = a.store.listTasks().find((t) => t.title === "带附件二")!;
    const s = a.store.listSessions({ taskId: task.id })[0]!;
    const u = (await userOn(a, s.id, "再看表"))!;
    expect(u.images).toHaveLength(1);
    expect(readFileSync(splitFileRefItems(u.text).refs[0]!.path, "utf8")).toBe("a,b\n1,2");
  }, 60_000);
});

describe("远程分支 between two Hosts (2026-11-12)", () => {
  it("B forks a session from a turn: made on A under the grant's limits, its copy on B carries the turns through it and takes B's messages; an older A or another model is refused, saying why", async () => {
    const { a, b, toB, aDevice } = await paired();
    const { task, session } = await taskOnA(a);
    await a.service.sessions.sendMessage(session.id, "第二句");
    await until(() => agentTexts(a, session.id), (t) => t.includes("FAKE: 第二句"), "A's second reply");
    await until(() => a.store.getSession(session.id)!.status, (s) => s === "idle" || s === "completed", "A idle");
    a.remote.setAllowed({ profiles: ["p"], defaultProfile: "p", permission: "read-only" });
    a.remote.grant(task.id, toB);
    const copy = await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active", "B's copy");
    // A says it forks for B, and which CLI runs each model (B greys 分支 on a DSH session as A does).
    expect(copy!.remote).toMatchObject({ fork: true, profiles: [{ id: remoteProfileId(aDevice, "p"), runtime: "codex" }] });
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 第二句"), "B has both turns");
    expect(() => guard(b, "POST", "/api/sessions/:id/fork", { id: session.id })).not.toThrow();

    // The dialog's turns are A's.
    const turns = await b.service.sessions.forkTurns(session.id);
    expect(turns.map((t) => [t.n, t.forkable])).toEqual([[1, true], [2, true]]);
    expect(turns).toEqual(a.service.sessions.forkTurns(session.id));

    const forked = await b.service.sessions.fork(session.id, { turnId: turns[0]!.turnId, as: "peer", title: "B 分的" });
    // On A, as A's own 分支: beside the session, through turn 1, under 远程权限上限.
    expect(a.store.getSession(forked.id)).toMatchObject({ taskId: task.id, runtime: "codex", profileId: "p", kind: "main", parentId: null, title: "B 分的", forkOf: { sessionId: session.id, turn: 1 }, options: { permission: "read-only" } });
    // On B, a copy like the others, with the conversation through turn 1.
    expect(b.store.getSession(forked.id)).toMatchObject({ runtime: "remote", profileId: remoteProfileId(aDevice, "p"), taskId: task.id, title: "B 分的" });
    // Beside its source and saying where it came from, as on A (the copy kept A's first word of it before 2026-11-12).
    await until(() => b.store.getSession(forked.id), (s) => s?.kind === "main" && s.parentId === null && s.forkOf?.turn === 1, "B's copy placed as A's");
    expect(b.store.getSession(forked.id)!.forkOf).toEqual({ sessionId: session.id, turn: 1 });
    await until(() => agentTexts(b, forked.id), (t) => t.includes("FAKE: 第一句"), "B has the fork's items");
    expect(agentTexts(b, forked.id)).not.toContain("FAKE: 第二句");
    // B drives it on.
    await b.service.sessions.sendMessage(forked.id, "分支里发的");
    await until(() => agentTexts(a, forked.id), (t) => t.includes("FAKE: 分支里发的"), "A's fork replies");
    await until(() => agentTexts(b, forked.id), (t) => t.includes("FAKE: 分支里发的"), "B sees the fork's reply");
    expect(agentTexts(a, session.id)).not.toContain("FAKE: 分支里发的");

    // A copy cannot pick A's models or settings (it has no list of them).
    await expect(b.service.sessions.fork(session.id, { options: { effort: "high" } })).rejects.toThrow("不能在这台电脑上改");
    // A model A does not allow any more is refused on A.
    a.remote.setAllowed({ profiles: ["q"], defaultProfile: "q", permission: "read-only" });
    await expect(b.service.sessions.fork(session.id)).rejects.toThrow("不在 A-PC 允许远程使用的模型里");
    await until(() => b.store.getTask(task.id)!.remote!.allowed.join(), (l) => l === remoteProfileId(aDevice, "q"), "B hears the new list");
    // An older A (no fork in its snapshot): refused on B before anything is sent, saying what to update to.
    const { fork: _fork, ...older } = b.store.getTask(task.id)!.remote!;
    b.store.updateTask(task.id, { remote: older });
    await expect(b.service.sessions.fork(session.id)).rejects.toThrow(`A-PC 上的 Studio 要更新到 ${REMOTE_FORK_SINCE}`);
    await expect(b.service.sessions.forkTurns(session.id)).rejects.toThrow("要更新到");
  }, 60_000);
});

describe("远程立即发送 between two Hosts (2026-11-12)", () => {
  it("B's 立即发送 on a waiting message gets through the relay (rt.send-now: rt.sendNow never did) and A's turn gives way to it; an older A is refused on B, saying what to update to", async () => {
    const { a, b, toB } = await paired();
    const { task, session } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    const copy = await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active", "B's copy");
    expect(copy!.remote!.sendNow).toBe(true);
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 第一句"), "B has A's items");

    // A long command on A: what B sends now waits for it.
    await b.service.sessions.sendMessage(session.id, "[[busy: 15000]]");
    await until(() => items(a, session.id).some((i) => i.type === "tool" && i.status === "running"), Boolean, "A's command running");
    await b.service.sessions.sendMessage(session.id, "现在就读");
    const row = await until(() => items(b, session.id).find((i) => i.type === "user" && i.text === "现在就读" && i.delivery === "waiting"), Boolean, "B's copy says it waits");
    await b.service.sessions.sendNow(session.id, row!.id);
    // Answered long before the command would end: the turn gave way.
    await until(() => agentTexts(a, session.id), (t) => t.includes("FAKE: 现在就读"), "A answers it now", 6000);
    expect(items(a, session.id).flatMap((i) => (i.type === "turn" ? [i.state] : []))).toContain("interrupted");
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 现在就读"), "B sees it");

    // An older A (no sendNow in its snapshot): refused here before anything is sent.
    const { sendNow: _sendNow, ...older } = b.store.getTask(task.id)!.remote!;
    b.store.updateTask(task.id, { remote: older });
    await expect(b.service.sessions.sendNow(session.id, row!.id)).rejects.toThrow(`A-PC 上的 Studio 要更新到 ${REMOTE_SEND_NOW_SINCE} 或更新的版本，才能从这台电脑立即发送`);
  }, 60_000);
});

describe("whose word a message from B is (R4-27, 2026-12-08)", () => {
  it("the person's on B is the person's on A; what B's sessions and Studio put into the copy is not", async () => {
    const { a, b, toB } = await paired();
    const { task, session } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active", "B's copy");
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 第一句"), "B has A's items");
    const kindOf = (text: string) => until(() => items(a, session.id).find((i) => i.type === "user" && i.text.startsWith(text)), Boolean, text).then((i) => (i as { by?: { kind: string } }).by?.kind);
    await b.service.sessions.sendMessage(session.id, "人打的", [], [], { by: { kind: "person" } });
    expect(await kindOf("人打的")).toBe("person");
    await b.service.sessions.inbox.put(session.id, "B 的会话说的", { kind: "send", from: "主控", sessionId: "s-b" });
    expect(await kindOf("B 的会话说的")).toBe("session");
    await b.service.sessions.sendMessage(session.id, "页面说的", [], [], { by: { kind: "page" } });
    expect(await kindOf("页面说的")).toBe("page");
    // An older B says nothing: by how it begins.
    expect(senderOf(undefined, "合吧")).toEqual({ kind: "person" });
    expect(senderOf(undefined, "【工作台主控「工作台」传话：要回复它，用 mailbox_send 给会话 s-1】\n可以合")).toEqual({ kind: "studio" });
    expect(senderOf({ kind: "later" }, "合吧")).toEqual({ kind: "studio" });
  }, 60_000);
});

describe("a message from B to a session whose model lost the conversation (R4-16, 2026-12-08)", () => {
  it("A's memory_gone comes back as such, so B can ask its person; startOver goes along", async () => {
    const { a, b, toB } = await paired();
    const { task, session } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active", "B's copy");
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 第一句"), "B has A's items");
    const sent = vi.spyOn(a.service.sessions, "sendMessage").mockImplementation(async (_id, _text, _images, _refs, options) => {
      if (!options?.startOver) throw new HostError("memory_gone", "记录没了。\n没有发出去。");
      return { mode: "start" };
    });
    await expect(b.service.sessions.sendMessage(session.id, "接着做")).rejects.toMatchObject({ code: "memory_gone", message: "记录没了。\n没有发出去。没有问的话，到 A-PC 上发，或者先更新你这边的 Studio。" });
    await expect(b.service.sessions.sendMessage(session.id, "接着做", [], [], { startOver: true })).resolves.toEqual({ mode: "start" });
    sent.mockRestore();
  }, 60_000);
});

describe("远程撤回 between two Hosts (R3-5, 2026-12-03)", () => {
  it("B's 撤回 of a waiting message is done on A (rt.withdraw-waiting, said in kinds); A's answer comes back; an older A is refused on B, saying what to update to", async () => {
    const { a, b, toB } = await paired();
    const { task, session } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    const copy = await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active", "B's copy");
    expect(copy!.remote!.kinds).toContain(REMOTE_KINDS.withdrawWaiting);
    await until(() => agentTexts(b, session.id), (t) => t.includes("FAKE: 第一句"), "B has A's items");

    await b.service.sessions.sendMessage(session.id, "[[busy: 15000]]");
    await until(() => items(a, session.id).some((i) => i.type === "tool" && i.status === "running"), Boolean, "A's command running");
    await b.service.sessions.sendMessage(session.id, "打错了");
    const row = await until(() => items(b, session.id).find((i) => i.type === "user" && i.text === "打错了" && i.delivery === "waiting"), Boolean, "B's copy says it waits");
    // A's session is Codex here: A refuses (turn/steer handed it over already), and B hears why.
    await expect(b.service.sessions.withdrawWaiting(session.id, row!.id)).rejects.toThrow("撤不回");
    // A that takes it back: B's call is A's withdrawWaiting, with A's ids.
    const taken = vi.spyOn(a.service.sessions, "withdrawWaiting").mockResolvedValue(undefined);
    await b.service.sessions.withdrawWaiting(session.id, row!.id);
    expect(taken).toHaveBeenCalledWith(session.id, row!.id);
    taken.mockRestore();
    await a.service.sessions.interrupt(session.id);

    // An older A (says no such kind): refused here before anything is sent.
    const { kinds: _kinds, ...older } = b.store.getTask(task.id)!.remote!;
    b.store.updateTask(task.id, { remote: older });
    await expect(b.service.sessions.withdrawWaiting(session.id, row!.id)).rejects.toThrow(`A-PC 上的 Studio 要更新到 ${REMOTE_WITHDRAW_SINCE} 或更新的版本，才能从这台电脑撤回消息`);
  }, 60_000);
});

describe("remote files between two Hosts (step 3)", () => {
  it("B fetches a granted task's files from A, keeps them by task, asks again with what it has, and throws them away with the copy", async () => {
    const { a, b, toB } = await paired();
    const proj = tempDir("proj");
    mkdirSync(join(proj, "docs", "img"), { recursive: true });
    writeFileSync(join(proj, "docs", "a.md"), "# 说明\n\n见 ![图](img/p.png)");
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(REMOTE_FILE_CHUNK * 2 + 10, 3)]);
    writeFileSync(join(proj, "docs", "img", "p.png"), png);
    writeFileSync(join(proj, "run.exe"), "MZ");
    const ws = a.service.projects.addWorkspace({ path: proj });
    const { task, session } = await a.service.tasks.createTask({ title: "带文件的任务", workspaceId: ws.id, firstSession: { profileId: "p", text: "看 docs/a.md" } });
    await until(() => agentTexts(a, session!.id), (t) => t.length > 0, "A's reply");
    a.remote.grant(task.id, toB);
    await until(() => b.store.getTask(task.id)?.remote?.state, (s) => s === "active", "B's copy");

    // A's absolute path, as the conversation shows it: B gets it named by its place in the task's folder.
    const progress: Array<[number, number]> = [];
    b.service.on("event", (e) => e.type === "remote.file" && e.fetchId === "f1" && progress.push([e.received, e.total]));
    const md = await b.remote.fetchFile(task.id, join(proj, "docs", "a.md"), undefined, "f1");
    expect(md).toMatchObject({ rel: "docs/a.md", kind: "markdown", device: "A-PC", cached: false });
    expect(readFileSync(md.path, "utf8")).toContain("# 说明");
    expect(md.path.startsWith(join(b.store.path, "..", "remote-files", task.id))).toBe(true);
    expect(progress.at(-1)).toEqual([md.size, md.size]);
    // Asked again, unchanged on A: nothing comes over; changed: the new one does.
    expect(await b.remote.fetchFile(task.id, join(proj, "docs", "a.md"))).toMatchObject({ cached: true, path: md.path });
    writeFileSync(join(proj, "docs", "a.md"), "# 改过了");
    const changed = await b.remote.fetchFile(task.id, join(proj, "docs", "a.md"));
    expect(changed.cached).toBe(false);
    expect(readFileSync(changed.path, "utf8")).toBe("# 改过了");
    // A big picture comes in pieces, through the page's own address (the key) too.
    const img = await b.remote.fetchFile(task.id, "docs/img/p.png", undefined, "f2");
    expect(readFileSync(img.path).equals(png)).toBe(true);
    const served = await b.remote.serveFile(img.key, "docs/img/p.png");
    expect(served).toMatchObject({ path: img.path, mime: "image/png" });
    await expect(b.remote.serveFile("nokeynokeynokey", "docs/img/p.png")).rejects.toThrow();
    await expect(b.remote.serveFile(img.key, "docs/a.md")).rejects.toThrow("only a page");
    // Refused on A, said on B.
    await expect(b.remote.fetchFile(task.id, "run.exe")).rejects.toThrow("不能看程序和二进制文件");
    await expect(b.remote.fetchFile(task.id, join(proj, "..", "elsewhere.md"))).rejects.toThrow();
    // An ordinary task of B's own is not fetched from anywhere.
    const own = await b.service.tasks.createTask({ title: "B 自己的" });
    await expect(b.remote.fetchFile(own.task.id, "a.md")).rejects.toThrow("这不是远程任务");

    // A away: the copy from last time, saying so; a file never fetched cannot be had.
    a.remote.stop();
    await until(b.state, (s) => s.peers[0]?.online === false, "B sees A gone");
    const stale = await b.remote.fetchFile(task.id, join(proj, "docs", "a.md"));
    expect(stale).toMatchObject({ cached: true, stale: "A-PC 现在连不上，显示的是上次取来的版本" });
    await expect(b.remote.fetchFile(task.id, "docs/other.md")).rejects.toThrow("A-PC 离线，取不到文件");

    // Archived on B: the copy goes, its files too.
    await b.service.tasks.archiveTask(task.id);
    expect(existsSync(join(b.store.path, "..", "remote-files", task.id))).toBe(false);
  }, 60_000);

  it("archived while a file is on its way: the folder goes at once and the file is not written back", async () => {
    const { a, b, toB } = await paired();
    const proj = tempDir("proj");
    writeFileSync(join(proj, "a.md"), "# 一");
    writeFileSync(join(proj, "big.png"), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(REMOTE_FILE_CHUNK * 3, 5)]));
    const ws = a.service.projects.addWorkspace({ path: proj });
    const { task } = await a.service.tasks.createTask({ title: "取到一半归档", workspaceId: ws.id });
    a.remote.grant(task.id, toB);
    await until(() => b.store.getTask(task.id)?.remote?.state, (s) => s === "active", "B's copy");
    await b.remote.fetchFile(task.id, "a.md");
    const root = join(b.store.path, "..", "remote-files");
    const coming = b.remote.fetchFile(task.id, "big.png");
    await b.service.tasks.archiveTask(task.id);
    expect(existsSync(join(root, task.id))).toBe(false);
    await expect(coming).rejects.toThrow("已经归档");
    expect(existsSync(join(root, task.id))).toBe(false);
    expect(readdirSync(root).filter((n) => n.startsWith(".gone-"))).toEqual([]);
  }, 60_000);
});

describe("what a remote copy takes of this computer's API (remoteCopy, 2026-11-05)", () => {
  it("is said where each route is declared: the same writes as the list RemoteFeature had", async () => {
    const store = new Store(join(tempDir("routes-data"), "studio.db"));
    const servers = new FakeServers(PROFILES);
    const service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES);
    cleanups.push(async () => {
      await servers.close();
      store.close();
    });
    const taken = FEATURES.flatMap((f) => f.routes(service))
      .filter((r) => r.remoteCopy)
      .map((r) => `${r.remoteCopy} ${r.method} ${r.path}`)
      .sort();
    expect(taken).toEqual(
      [
        "forward POST /api/sessions/:id/messages",
        "forward POST /api/sessions/:id/interrupt",
        "forward POST /api/sessions/:id/items/:itemId/send-now",
        "forward POST /api/sessions/:id/items/:itemId/resend",
        "forward POST /api/sessions/:id/items/:itemId/withdraw",
        "forward POST /api/sessions/:id/questions/:itemId/answer",
        "forward POST /api/tasks/:id/sessions",
        "forward POST /api/tasks/:id/archive",
        "forward PUT /api/tasks/:id/session-order",
        "forward PATCH /api/tasks/:id",
        "forward PATCH /api/sessions/:id",
        // 远程选型号 (R6-35): a copy's model, effort and Fast, changed on A.
        "forward PATCH /api/sessions/:id/options",
        "forward POST /api/sessions/:id/archive",
        "forward POST /api/sessions/:id/unarchive",
        "forward POST /api/sessions/:id/fork",
        "forward PUT /api/sessions/:id/mcp",
        "local POST /api/sessions/:id/annotations",
        "local POST /api/sessions/:id/annotations/send",
        "local PUT /api/sessions/:id/review-progress",
      ].sort(),
    );
  });
});

describe("拖拽排序 between two Hosts (2026-11-17)", () => {
  const order = (h: Pair["a"], taskId: string) =>
    h.store
      .listSessions({ taskId })
      .filter((s) => !s.parentId && !s.archivedAt)
      .sort((x, y) => (x.rank ?? Infinity) - (y.rank ?? Infinity) || x.createdAt.localeCompare(y.createdAt))
      .map((s) => s.title);

  it("B's order is A's (set there, its ranks come back); A's own order shows on B; an older A is refused on B, saying what to update to", async () => {
    const { a, b, toB } = await paired();
    const { task } = await taskOnA(a);
    for (const title of ["二", "三"]) await a.service.tasks.addSession(task.id, { profileId: "p", title });
    a.store.updateSession(a.store.listSessions({ taskId: task.id })[0]!.id, { title: "一" });
    a.remote.grant(task.id, toB);
    const copy = await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active" && b.store.listSessions({ taskId: task.id }).length === 3, "B's copy");
    expect(copy!.remote).toMatchObject({ order: true });
    expect(() => guard(b, "PUT", "/api/tasks/:id/session-order", { id: task.id })).not.toThrow();
    const byTitle = (h: Pair["a"], title: string) => h.store.listSessions({ taskId: task.id }).find((s) => s.title === title)!.id;

    // Dragged on B: set on A, and the copy has A's ranks when the call returns.
    const changed = await b.service.tasks.orderSessions(task.id, { order: [byTitle(b, "三"), byTitle(b, "一"), byTitle(b, "二")] });
    expect(changed).toHaveLength(3);
    expect(order(a, task.id)).toEqual(["三", "一", "二"]);
    expect(order(b, task.id)).toEqual(["三", "一", "二"]);

    // Changed on A: B follows.
    await a.service.tasks.orderSessions(task.id, { order: [byTitle(a, "二")] });
    await until(() => order(b, task.id), (o) => o.join() === "二,三,一", "A's order on B");
    // A session started later goes to the end on both.
    await b.service.tasks.addSession(task.id, { profileId: remoteProfileId(a.state().device!.id, "p"), title: "四" });
    await until(() => order(b, task.id), (o) => o.join() === "二,三,一,四", "the new one last on B");
    expect(order(a, task.id)).toEqual(["二", "三", "一", "四"]);

    // Across levels is refused on A, said on B.
    const sub = a.store.createSession({ taskId: task.id, topicId: null, parentId: byTitle(a, "一"), kind: "fork", runtime: "codex", profileId: "p", workspaceId: task.workspaceId, title: "分支", status: "idle", writer: "workbench", runtimeRef: null });
    a.service.publish({ type: "session.upserted", session: sub });
    await until(() => b.store.getSession(sub.id), Boolean, "the fork on B");
    await expect(b.service.tasks.orderSessions(task.id, [sub.id, byTitle(b, "二")])).rejects.toThrow("只能在同一层里调整顺序");

    // An older A (no order mark): refused on B before anything goes.
    const { order: _o, ...older } = b.store.getTask(task.id)!.remote!;
    b.store.updateTask(task.id, { remote: older });
    await expect(b.service.tasks.orderSessions(task.id, [byTitle(b, "一")])).rejects.toThrow(`A-PC 上的 Studio 要更新到 ${REMOTE_ORDER_SINCE}`);
    expect(order(a, task.id)).toEqual(["二", "三", "一", "四"]);
  }, 60_000);
});

describe("补取 between two Hosts (2026-11-17): a device that came later fetches what the conversation sent earlier", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const userOn = (h: Pair["a"], sessionId: string, has: string) =>
    until(() => items(h, sessionId).filter((i): i is Extract<SessionItem, { type: "user" }> => i.type === "user").find((i) => i.text.includes(has)), Boolean, `the message «${has}»`);

  it("a picture whose fetch failed is asked again; the files sent along come; gone on A it says so; what the task does not name is refused; an older A is told to update", async () => {
    const { a, b, toB } = await paired();
    const { task, session } = await taskOnA(a);
    // Before B is there: two pictures and a file sent along (kept in A's attachments folder, named by its 引用文件).
    const pic = a.service.attachments.save(Buffer.concat([PNG, Buffer.alloc(400, 1)]), { name: "早先的图.png", mime: "image/png" });
    const gone = a.service.attachments.save(Buffer.concat([PNG, Buffer.alloc(300, 2)]), { name: "后来删掉的图.png", mime: "image/png" });
    const file = a.service.attachments.saveFile(Buffer.from("早先发的说明"), "说明.txt");
    await a.service.sessions.sendMessage(session.id, withFileRefs("看图和文件", [file.path]), [pic.id, gone.id]);
    await userOn(a, session.id, "看图和文件");
    await until(() => a.store.getSession(session.id)!.status, (s) => s === "idle" || s === "completed", "A idle");
    // An attachment of A's no conversation of the task names, and a file outside the task's folder.
    const other = a.service.attachments.saveFile(Buffer.from("别的任务的"), "别的.txt");
    const outside = join(tempDir("outside"), "secret.txt");
    writeFileSync(outside, "不该给");

    // B comes later, and A does not answer its first picture fetches (no answer in time).
    const files = b.remote.copies.files;
    const fetch = files.fetch.bind(files);
    let away = true;
    files.fetch = (...args: Parameters<typeof fetch>) => (away && /\.png$/.test(args[1]) ? Promise.reject(new HostError("runtime_error", "结果未确认")) : fetch(...args));
    a.remote.grant(task.id, toB);
    const copy = await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active", "B's copy");
    expect(copy!.remote).toMatchObject({ attachedFiles: true });
    const msg = await userOn(b, session.id, "看图和文件");
    // Not here: the item still names A's pictures (they show broken) — nothing asks again by itself.
    await new Promise((r) => setTimeout(r, 300));
    const before = b.store.getItem(msg!.id) as Extract<SessionItem, { type: "user" }>;
    expect(before.images!.map((im) => im.id)).toEqual([pic.id, gone.id]);
    expect(() => b.service.attachments.get(pic.id)).toThrow();

    // The person looks at it: asked of A now. One comes; the other is gone on A too, and B says so.
    away = false;
    rmSync(gone.path);
    await expect(b.remote.copies.images.request(task.id, msg!.id)).rejects.toThrow("A-PC 上也没有这个文件了");
    const after = b.store.getItem(msg!.id) as Extract<SessionItem, { type: "user" }>;
    expect(after.images![0]!.id).not.toBe(pic.id);
    expect(readFileSync(b.service.attachments.get(after.images![0]!.id!).path).equals(readFileSync(pic.path))).toBe(true);
    // The one gone shows its name (not asked again by itself); its path still opens A's answer.
    expect(after.images![1]).toEqual({ id: null, path: gone.path });
    // Only a copy's own messages.
    await expect(b.remote.copies.images.request(task.id, "i_nope")).rejects.toThrow("不在这个远程任务里");

    // The file sent along (before: refused as 「不在任务的文件夹里」 on every device), by the path the message names.
    const got = await b.remote.fetchFile(task.id, file.path);
    expect(got).toMatchObject({ rel: `附件/${basename(file.path)}`, kind: "text", cached: false });
    expect(readFileSync(got.path, "utf8")).toBe("早先发的说明");
    // Gone on A since: the copy taken before, saying so.
    rmSync(file.path);
    expect(await b.remote.fetchFile(task.id, file.path)).toMatchObject({ cached: true, stale: "A-PC 上已经没有这个文件了，显示的是上次取来的版本" });
    // Never taken and gone: A says it does not have it either.
    await expect(b.remote.fetchFile(task.id, join(a.service.attachments.dir(), "nothing.txt"))).rejects.toThrow("A-PC 上也没有这个文件了");

    // What the task does not name stays refused: another attachment of A's, a file outside the task's folder.
    await expect(b.remote.fetchFile(task.id, other.path)).rejects.toThrow("不在任务的文件夹里");
    await expect(b.remote.fetchFile(task.id, outside)).rejects.toThrow("不在任务的文件夹里");
    await expect(b.remote.copies.ask(toA(a), REMOTE_KINDS.file, { taskId: task.id, path: outside, offset: 0 })).rejects.toThrow("不在任务的文件夹里");

    // An older A (no attachedFiles): its refusal says what to update to, in case it was a file sent along.
    const { attachedFiles: _f, ...older } = b.store.getTask(task.id)!.remote!;
    b.store.updateTask(task.id, { remote: older });
    await expect(b.remote.fetchFile(task.id, other.path)).rejects.toThrow(`A-PC 上的 Studio 要更新到 ${REMOTE_FILES_SINCE}`);
  }, 60_000);
});

describe("远程选 MCP between two Hosts (2026-11-17)", () => {
  // A Claude model on A (the runtime here runs Codex's; a session on it is started on "p" with what it was given).
  const A_PROFILES: ModelProfile[] = [...PROFILES, { id: "c", label: "C", runtime: "claude", provider: null, model: null }];

  /** A with two MCP servers of Studio's, one with a key in its env and one with a header: neither may reach B. */
  async function withMcp() {
    const pair = await paired(A_PROFILES);
    const { a } = pair;
    a.service.mcp.create({ name: "figma", spec: { type: "stdio", command: "npx", args: ["figma-mcp-secret-arg"], env: { FIGMA_KEY: "sk-secret-123" } }, note: "设计稿" });
    a.service.mcp.create({ name: "webtool", spec: { type: "http", url: "https://mcp.example.com/x", headers: { Authorization: "Bearer tok-456" } }, on: false });
    // Sessions on "c" start on the runtime's "p", with the options A gave them.
    const runtime = a.service.runtime as CodexRuntime;
    const start = runtime.startSession.bind(runtime);
    runtime.startSession = (input) => start({ ...input, profileId: input.profileId === "c" ? "p" : input.profileId });
    return pair;
  }

  const leaks = (v: unknown) => JSON.stringify(v).match(/sk-secret|tok-456|npx|figma-mcp|mcp\.example|FIGMA_KEY|Authorization|"command"|"url"|"env"|"headers"|"args"|"summary"/g);

  it("B lists A's MCP for a new session (names, sources, notes, on or not — nothing to run them with), its choice takes effect there, and names not on A's list are refused", async () => {
    const { a, b, toB, aDevice } = await withMcp();
    const { task } = await taskOnA(a);
    // A Claude session of the task (its MCP can be chosen per session), as A has it.
    const claudeOnA = a.store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", profileId: "c", runtime: "claude", workspaceId: task.workspaceId, title: "Claude 会话", status: "idle", writer: "studio", runtimeRef: null, options: {} } as never);
    a.remote.setAllowed({ profiles: ["c", "p"], defaultProfile: "c", permission: null });
    a.remote.grant(task.id, toB);
    const copy = await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active" && t.remote.allowed.length === 2, "B's copy");
    expect(copy!.remote).toMatchObject({ mcp: true });

    const list = await b.remote.copies.taskMcp(copy!, remoteProfileId(aDevice, "c"));
    expect(list).toEqual({ perSession: true, entries: [{ name: "figma", source: "studio", note: "设计稿", on: true, inherited: true }, { name: "webtool", source: "studio", on: false, inherited: false }] });
    expect(leaks(list)).toBeNull();
    // Codex there: its MCP is fixed when it starts, nothing to pick.
    expect((await b.remote.copies.taskMcp(copy!, remoteProfileId(aDevice, "p"))).perSession).toBe(false);
    // The frames on the way carry nothing to run them with either.
    const raw = await b.remote.copies.ask(toA(a), REMOTE_KINDS.mcp, { taskId: task.id, profileId: "c" });
    expect(leaks(raw)).toBeNull();

    // A new session from B with webtool on, figma off: A starts it so.
    const started = await b.service.tasks.addSession(task.id, { profileId: remoteProfileId(aDevice, "c"), text: "带 MCP 的会话", options: { mcp: { webtool: true, figma: false } } });
    expect(a.store.getSession(started.id)!.options.mcp).toEqual({ webtool: true, figma: false });
    // A name A does not have is refused there, before anything starts; so is a choice for Codex.
    const sessions = a.store.listSessions({ taskId: task.id }).length;
    await expect(b.service.tasks.addSession(task.id, { profileId: remoteProfileId(aDevice, "c"), options: { mcp: { "not-there": true } } })).rejects.toThrow("没有这个 MCP：not-there");
    await expect(b.service.tasks.addSession(task.id, { profileId: remoteProfileId(aDevice, "p"), options: { mcp: { figma: true } } })).rejects.toThrow("Codex 的 MCP");
    expect(a.store.listSessions({ taskId: task.id })).toHaveLength(sessions);

    // A session's own MCP (the composer's): read on A, changed on A; only A's names.
    await until(() => b.store.getSession(claudeOnA.id), Boolean, "B's copy of the Claude session");
    const state = await b.remote.copies.sessionMcp(claudeOnA.id);
    expect(state).toMatchObject({ runtime: "remote", perSession: true });
    expect(state.entries.map((e) => [e.name, e.on, e.summary])).toEqual([["figma", true, ""], ["webtool", false, ""]]);
    expect(leaks(await b.remote.copies.ask(toA(a), REMOTE_KINDS.mcp, { sessionId: claudeOnA.id }))).toBeNull();
    expect(() => guard(b, "PUT", "/api/sessions/:id/mcp", { id: claudeOnA.id })).not.toThrow();
    const changed = await b.remote.copies.setSessionMcp(claudeOnA.id, { choices: { figma: false } });
    expect(changed.entries.find((e) => e.name === "figma")).toMatchObject({ on: false, choice: false });
    expect(a.store.getSession(claudeOnA.id)!.options.mcp).toEqual({ figma: false });
    await expect(b.remote.copies.setSessionMcp(claudeOnA.id, { choices: { "not-there": true } })).rejects.toThrow("A-PC 上没有这个 MCP：not-there");
    // Codex's session there: to read only.
    await expect(b.remote.copies.setSessionMcp(started.id, { choices: { figma: true } })).rejects.toThrow("Codex 的 MCP");

    // 远程创建: the catalog says A lists them; the list for a project there; the choice goes with the task.
    const proj = a.service.projects.addWorkspace({ path: tempDir("mcp-proj") });
    a.remote.setAllowedProjects({ workspaceIds: [proj.id], common: false });
    const catalog = await b.remote.catalog(toA(a));
    expect(catalog.mcp).toBe(true);
    const forCreate = await b.remote.catalogMcp(toA(a), proj.id, "c");
    expect(forCreate.entries.map((e) => [e.name, e.on])).toEqual([["figma", true], ["webtool", false]]);
    expect(leaks(forCreate)).toBeNull();
    await expect(b.remote.catalogMcp(toA(a), null, "c")).rejects.toThrow("不允许远程任务不选项目");
    // Another account's device: it waits for a yes on A, the choice kept with it; allowed, the session has it.
    const made = await b.remote.create(toA(a), { title: "带 MCP 建的", text: "开始", topicId: null, workspaceId: proj.id, profileId: "c", mcp: { webtool: true } });
    expect(made.waiting!.preset).toMatchObject({ workspaceId: proj.id, profileId: "c", mcp: { webtool: true } });
    await until(a.state, (s) => s.taskRequests.some((r) => r.id === made.waiting!.id), "held on A");
    await a.remote.acceptRequest(made.waiting!.id, { workspaceId: proj.id, profileId: "c" });
    const createdTask = a.store.listTasks().find((t) => t.title === "带 MCP 建的")!;
    expect(a.store.listSessions({ taskId: createdTask.id })[0]!.options.mcp).toEqual({ webtool: true });
    // Starting at once (安全 says so): the session has it straight away.
    a.remote.setSecurity({ sameAccount: "run", otherAccount: "run" });
    const direct = await b.remote.create(toA(a), { title: "直接建的", text: "开始", topicId: null, workspaceId: proj.id, profileId: "c", mcp: { figma: false } });
    expect(a.store.getSession(direct.sessionId!)!.options.mcp).toEqual({ figma: false });
    await expect(b.remote.create(toA(a), { title: "名字不对", text: "开始", topicId: null, workspaceId: proj.id, profileId: "c", mcp: { nope: true } })).rejects.toThrow("没有这个 MCP：nope");
    expect(a.store.listTasks().some((t) => t.title === "名字不对")).toBe(false);
  }, 60_000);

  it("新会话 dialog (2026-11-17): B names the session on A; A's 远程设置 can stop devices picking its MCP — the lists say why, every choice sent is refused there, sessions still start", async () => {
    const { a, b, toB, aDevice } = await withMcp();
    const { task } = await taskOnA(a);
    const claudeOnA = a.store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", profileId: "c", runtime: "claude", workspaceId: task.workspaceId, title: "Claude 会话", status: "idle", writer: "studio", runtimeRef: null, options: {} } as never);
    a.remote.setAllowed({ profiles: ["c"], defaultProfile: "c", permission: null });
    a.remote.grant(task.id, toB);
    const copy = await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active" && t.remote.allowed.length === 1, "B's copy");
    expect(copy!.remote).toMatchObject({ sessionTitle: true });
    const c = remoteProfileId(aDevice, "c");

    // The name picked on B is the session's on A.
    const named = await b.service.tasks.addSession(task.id, { profileId: c, title: "  从笔记本开的  " });
    expect(a.store.getSession(named.id)!.title).toBe("从笔记本开的");

    // 允许控制端选 MCP off: kept in A's settings; lists say so; every choice refused on A.
    a.remote.setAllowed({ profiles: ["c"], defaultProfile: "c", permission: null, mcp: false });
    expect(a.remote.state().allowed.mcp).toBe(false);
    const locked = "A-PC 的远程设置没有允许控制端选 MCP";
    expect((await b.remote.copies.taskMcp(copy!, c)).locked).toContain(locked);
    await until(() => b.store.getSession(claudeOnA.id), Boolean, "B's copy of the Claude session");
    expect((await b.remote.copies.sessionMcp(claudeOnA.id)).locked).toContain(locked);
    const count = a.store.listSessions({ taskId: task.id }).length;
    await expect(b.service.tasks.addSession(task.id, { profileId: c, options: { mcp: { webtool: true } } })).rejects.toThrow(locked);
    await expect(b.remote.copies.setSessionMcp(claudeOnA.id, { choices: { figma: false } })).rejects.toThrow(locked);
    await expect(b.remote.copies.ask(toA(a), REMOTE_KINDS.fork, { sessionId: claudeOnA.id, mcp: { figma: false } })).rejects.toThrow(locked);
    expect(a.store.listSessions({ taskId: task.id })).toHaveLength(count);
    expect(a.store.getSession(claudeOnA.id)!.options.mcp).toBeUndefined();
    // Without a choice it still starts, with A's defaults.
    const plain = await b.service.tasks.addSession(task.id, { profileId: c, text: "照默认的" });
    expect(a.store.getSession(plain.id)!.options.mcp).toBeUndefined();

    // 远程创建 too: the list says why, a choice is refused; one held from before is let in without it.
    const proj = a.service.projects.addWorkspace({ path: tempDir("mcp-lock-proj") });
    a.remote.setAllowedProjects({ workspaceIds: [proj.id], common: false });
    expect((await b.remote.catalogMcp(toA(a), proj.id, "c")).locked).toContain(locked);
    await expect(b.remote.create(toA(a), { title: "不让选", text: "开始", topicId: null, workspaceId: proj.id, profileId: "c", mcp: { webtool: true } })).rejects.toThrow(locked);
    a.remote.setAllowed({ profiles: ["c"], defaultProfile: "c", permission: null });
    const held = await b.remote.create(toA(a), { title: "先等着的", text: "开始", topicId: null, workspaceId: proj.id, profileId: "c", mcp: { webtool: true } });
    await until(a.state, (s) => s.taskRequests.some((r) => r.id === held.waiting!.id), "held on A");
    a.remote.setAllowed({ profiles: ["c"], defaultProfile: "c", permission: null, mcp: false });
    await a.remote.acceptRequest(held.waiting!.id, { workspaceId: proj.id, profileId: "c" });
    const heldTask = a.store.listTasks().find((t) => t.title === "先等着的")!;
    expect(a.store.listSessions({ taskId: heldTask.id })[0]!.options.mcp).toBeUndefined();

    // An older A (no sessionTitle mark): a name is refused on B, saying what to update to.
    const { sessionTitle: _t, ...older } = b.store.getTask(task.id)!.remote!;
    b.store.updateTask(task.id, { remote: older });
    await expect(b.service.tasks.addSession(task.id, { profileId: c, title: "起个名" })).rejects.toThrow(`A-PC 上的 Studio 要更新到 ${REMOTE_SESSION_TITLE_SINCE}`);
  }, 60_000);

  it("an older A (no mcp in its snapshot): picking its MCP is refused on B before anything goes, saying what to update to; a session without a choice still starts", async () => {
    const { a, b, toB, aDevice } = await withMcp();
    const { task } = await taskOnA(a);
    a.remote.setAllowed({ profiles: ["c"], defaultProfile: "c", permission: null });
    a.remote.grant(task.id, toB);
    await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active" && t.remote.allowed.length === 1, "B's copy");
    const { mcp: _mcp, ...older } = b.store.getTask(task.id)!.remote!;
    b.store.updateTask(task.id, { remote: older });
    const copy = b.store.getTask(task.id)!;
    const old = `A-PC 上的 Studio 要更新到 ${REMOTE_MCP_SINCE}`;
    await expect(b.remote.copies.taskMcp(copy, remoteProfileId(aDevice, "c"))).rejects.toThrow(old);
    await expect(b.service.tasks.addSession(task.id, { profileId: remoteProfileId(aDevice, "c"), options: { mcp: { webtool: true } } })).rejects.toThrow(old);
    await expect(b.remote.copies.sessionMcp(a.store.listSessions({ taskId: task.id })[0]!.id)).rejects.toThrow(old);
    const plain = await b.service.tasks.addSession(task.id, { profileId: remoteProfileId(aDevice, "c"), text: "不选 MCP" });
    expect(a.store.getSession(plain.id)!.options.mcp).toBeUndefined();
  }, 60_000);
});

describe("远程选型号 between two Hosts (R6-35, 2026-12-19)", () => {
  // The user: 那边能直接拿到具体的细节，比如说选 Haiku 还是 Sonnet…在新开 session 里面选择模型，也要能支持选择具体的渠道、模型类型，还有思考强度.
  it("B reads A's models of a channel, starts sessions on a picked model and effort, changes an existing one's; A refuses what is not on its list, not granted, on a channel not allowed, and the permissions", async () => {
    const { a, b, toB, aDevice } = await paired();
    const { task, session } = await taskOnA(a);
    const other = await taskOnA(a, "没授权的任务");
    a.remote.grant(task.id, toB);
    await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active" && t.remote.pickModel === "on", "B's copy says A takes a model");
    const p = remoteProfileId(aDevice, "p");

    // A's list, as its own pickers have it — no permissions (those stay A's 远程设置's).
    const list = await b.remote.copies.choices(p);
    // (The test channel pins model "m", listed first as its default, as Codex channels do.)
    expect(list.models.map((m) => m.id)).toEqual(["m", "fake-model", "fake-slow"]);
    expect(list.models[1]).toMatchObject({ label: "Fake Model", efforts: ["low", "high"] });
    expect(list.permissions).toEqual([]);
    expect(list.locked).toBeUndefined();
    // Through the route as B's windows ask.
    const route = FEATURES.flatMap((f) => f.routes(b.service)).find((r) => r.method === "GET" && r.path === "/api/profiles/:id/choices")!;
    expect(await route.handle({ params: { id: p }, query: new URLSearchParams(), body: undefined } as never)).toMatchObject({ profileId: p, models: [{ id: "m" }, { id: "fake-model" }, { id: "fake-slow" }] });

    // A new session on a picked model, another on a picked model and effort.
    const slow = await b.service.tasks.addSession(task.id, { profileId: p, text: "慢的", options: { model: "fake-slow" } });
    expect(a.store.getSession(slow.id)!.options).toMatchObject({ model: "fake-slow" });
    const low = await b.service.tasks.addSession(task.id, { profileId: p, text: "低强度", options: { model: "fake-model", effort: "low" } });
    expect(a.store.getSession(low.id)!.options).toMatchObject({ model: "fake-model", effort: "low" });
    // Not on A's list: refused there, saying what.
    await expect(b.service.tasks.addSession(task.id, { profileId: p, options: { model: "nope" } })).rejects.toThrow("Codex · P 在 A-PC 上没有型号「nope」");
    await expect(b.service.tasks.addSession(task.id, { profileId: p, options: { model: "fake-model", effort: "max" } })).rejects.toThrow("Fake Model 没有思考强度「max」");
    await expect(b.service.tasks.addSession(task.id, { profileId: p, options: { effort: "low" } })).rejects.toThrow("m 没有思考强度「low」");
    await expect(b.service.tasks.addSession(task.id, { profileId: p, options: { model: "fake-slow", effort: "low" } })).rejects.toThrow("Fake Slow 没有思考强度「low」");
    await expect(b.service.tasks.addSession(task.id, { profileId: p, options: { model: "fake-model", fast: true } })).rejects.toThrow("Fake Model 没有 Fast 档");

    // An existing session (started on A): its model and effort changed on A, the copy follows at once.
    guard(b, "PATCH", "/api/sessions/:id/options", { id: session.id });
    const changed = await b.remote.copies.setOptions(session.id, { model: "fake-slow" });
    expect(a.store.getSession(session.id)!.options.model).toBe("fake-slow");
    expect(changed.options.model).toBe("fake-slow");
    expect(b.store.getSession(session.id)!.options.model).toBe("fake-slow");
    await b.remote.copies.setOptions(session.id, { model: "fake-model", effort: "low" });
    expect(a.store.getSession(session.id)!.options).toMatchObject({ model: "fake-model", effort: "low" });
    // Another model drops an effort it does not take, as A's session head does.
    await b.remote.copies.setOptions(session.id, { model: "fake-slow" });
    expect(a.store.getSession(session.id)!.options.effort).toBeUndefined();
    await expect(b.remote.copies.setOptions(session.id, { effort: "high" })).rejects.toThrow("Fake Slow 没有思考强度「high」");
    // Never the permissions; the session head's unchanged one is left out.
    await expect(b.remote.copies.setOptions(session.id, { permission: "full-auto" })).rejects.toThrow("权限按 A-PC 的远程设置");
    await b.remote.copies.setOptions(session.id, { model: null, permission: null });
    expect(a.store.getSession(session.id)!.options.model).toBeUndefined();

    // Not granted (asked straight at A): refused there.
    await expect(b.remote.copies.ask(toA(a), REMOTE_KINDS.choices, { taskId: other.task.id, profileId: "p" })).rejects.toThrow("这个任务没有授权给你");
    await expect(b.remote.copies.ask(toA(a), REMOTE_KINDS.options, { sessionId: other.session.id, model: "fake-slow" })).rejects.toThrow("这个任务没有授权给你");
    expect(a.store.getSession(other.session.id)!.options.model).toBeUndefined();
    // A channel the task neither runs on nor may start on.
    await expect(b.remote.copies.ask(toA(a), REMOTE_KINDS.choices, { taskId: task.id, profileId: "q" })).rejects.toThrow("Codex · Q 不是这个任务的会话用的模型");
    // 远程设置 allows another channel only: the session's model cannot be changed from B any more.
    a.remote.setAllowed({ profiles: ["q"], defaultProfile: "q", permission: null });
    await until(() => b.store.getTask(task.id)!.remote!.allowed, (l) => l.includes(remoteProfileId(aDevice, "q")) && !l.includes(p), "B hears the allowed channel");
    await expect(b.remote.copies.setOptions(session.id, { model: "fake-slow" })).rejects.toThrow("Codex · P 不在 A-PC 允许远程使用的模型里，不能从远程改它的型号");
    // A revoked grant: refused on B before anything goes.
    a.remote.revoke(task.id, toB);
    await until(() => b.store.getTask(task.id)!.remote!.state, (s) => s === "revoked", "B's copy revoked");
    await expect(b.remote.copies.setOptions(session.id, { model: "fake-slow" })).rejects.toThrow("授权已收回");
  }, 90_000);

  it("A's 远程设置 turns picking off: B's lists say why, every pick is refused on both sides, sessions still start on A's default", async () => {
    const { a, b, toB, aDevice } = await paired();
    const { task, session } = await taskOnA(a);
    a.remote.setAllowed({ profiles: [], defaultProfile: null, permission: null, pickModel: false });
    expect(a.remote.state().allowed.pickModel).toBe(false);
    a.remote.grant(task.id, toB);
    await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active" && t.remote.pickModel === "off", "B's copy says off");
    const p = remoteProfileId(aDevice, "p");
    const off = "A-PC 的远程设置没有允许这台电脑选型号和思考强度";
    const list = await b.remote.copies.choices(p);
    expect(list.locked).toContain(off);
    // The list still names the session's model (its head shows it).
    expect(list.models.map((m) => m.id)).toEqual(["m", "fake-model", "fake-slow"]);
    await expect(b.service.tasks.addSession(task.id, { profileId: p, options: { model: "fake-slow" } })).rejects.toThrow(off);
    await expect(b.remote.copies.setOptions(session.id, { effort: "low" })).rejects.toThrow(off);
    // Asked straight at A: refused there too.
    await expect(b.remote.copies.ask(toA(a), REMOTE_KINDS.options, { sessionId: session.id, effort: "low" })).rejects.toThrow("A-PC 的远程设置没有允许控制端选型号和思考强度");
    await expect(b.remote.copies.ask(toA(a), REMOTE_KINDS.start, { taskId: task.id, profileId: "p", pick: { model: "fake-slow" } })).rejects.toThrow("A-PC 的远程设置没有允许控制端选型号和思考强度");
    const plain = await b.service.tasks.addSession(task.id, { profileId: p, text: "默认型号" });
    expect(a.store.getSession(plain.id)!.options.model).toBeUndefined();
    // Turned on again: B hears it and picks.
    a.remote.setAllowed({ profiles: [], defaultProfile: null, permission: null });
    await until(() => b.store.getTask(task.id)!.remote!.pickModel, (v) => v === "on", "B hears on");
    expect((await b.remote.copies.choices(p)).locked).toBeUndefined();
    await b.remote.copies.setOptions(session.id, { model: "fake-model", effort: "low" });
    expect(a.store.getSession(session.id)!.options.effort).toBe("low");
  }, 60_000);

  it("an older A (no pickModel in its snapshot): B says so for the list and refuses a picked model before anything goes, never leaving it out; a session without one still starts", async () => {
    const { a, b, toB, aDevice } = await paired();
    const { task, session } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active" && !!t.remote.pickModel, "B's copy");
    const { pickModel: _pick, ...older } = b.store.getTask(task.id)!.remote!;
    b.store.updateTask(task.id, { remote: older });
    const p = remoteProfileId(aDevice, "p");
    const old = `A-PC 上的 Studio 版本旧，不能从这台电脑选型号和思考强度：要更新到 ${REMOTE_PICK_MODEL_SINCE}`;
    const list = await b.remote.copies.choices(p);
    expect(list).toMatchObject({ models: [], locked: expect.stringContaining(old) });
    const before = a.store.listSessions({ taskId: task.id }).length;
    await expect(b.service.tasks.addSession(task.id, { profileId: p, text: "选了型号", options: { model: "fake-slow" } })).rejects.toThrow(old);
    expect(a.store.listSessions({ taskId: task.id })).toHaveLength(before);
    await expect(b.remote.copies.setOptions(session.id, { model: "fake-slow" })).rejects.toThrow(old);
    const plain = await b.service.tasks.addSession(task.id, { profileId: p, text: "不选型号" });
    expect(a.store.getSession(plain.id)!.options.model).toBeUndefined();
  }, 60_000);

  // R6-41 (2026-12-22, the user: 被控机已经有新模型更新了，但是控制机依然没有新模型).
  it("A's list changes: B's next picker still gets an answer at once, and its windows are told when A's new one is here — for a task's sessions and for a new task there", async () => {
    const { a, b, toB, aDevice } = await paired();
    const { task } = await taskOnA(a);
    a.remote.grant(task.id, toB);
    a.remote.setAllowed({ profiles: ["p"], defaultProfile: "p", permission: null });
    await until(() => b.store.getTask(task.id), (t) => t?.remote?.state === "active" && t.remote.pickModel === "on", "B's copy");
    const p = remoteProfileId(aDevice, "p");
    Object.assign(b.remote.copies.modelLists.timing, { freshMs: 0, askAtMs: [0, 50] });
    const ids = (c: { models: Array<{ id: string }> }) => c.models.map((x) => x.id);
    const was = ["m", "fake-model", "fake-slow"];
    expect(ids(await b.remote.copies.choices(p))).toEqual(was);
    expect(ids(await b.remote.catalogChoices(toA(a), "p"))).toEqual(was);
    await until(() => (b.remote.copies.modelLists as unknown as { rounds: Map<string, object> }).rounds.size, (n) => n === 0, "the first round over");
    const real = a.service.config.choices.bind(a.service.config);
    vi.spyOn(a.service.config, "choices").mockImplementation(async (id) => {
      const c = await real(id);
      return { ...c, models: [...c.models, { id: "opus-5.6", label: "Opus 5.6", efforts: ["low", "high"] }] };
    });
    const told: HostEvent[] = [];
    b.service.on("event", (e: HostEvent) => void (e.type === "profiles.updated" && told.push(e)));
    await b.remote.copies.choices(p);
    await until(() => told.length, (n) => n > 0, "B's windows told");
    expect(ids(await b.remote.copies.choices(p))).toEqual([...was, "opus-5.6"]);
    await b.remote.catalogChoices(toA(a), "p");
    await until(() => told.length, (n) => n > 1, "told of the new-task page's too");
    expect(ids(await b.remote.catalogChoices(toA(a), "p"))).toEqual([...was, "opus-5.6"]);
    // And A starts a session on it.
    const s = await b.service.tasks.addSession(task.id, { profileId: p, options: { model: "opus-5.6", effort: "high" } });
    expect(a.store.getSession(s.id)!.options).toMatchObject({ model: "opus-5.6", effort: "high" });
  }, 60_000);

  it("a task B creates on A (3b) starts on the picked model and effort; one waiting for a yes keeps them until then; an older A's catalog is refused on B", async () => {
    const { a, b } = await paired();
    const A = toA(a);
    const yes = a.service.projects.addWorkspace({ path: tempDir("pick-proj") });
    a.remote.setAllowedProjects({ workspaceIds: [yes.id], common: false });
    a.remote.setAllowed({ profiles: ["p"], defaultProfile: "p", permission: null });
    a.remote.setSecurity({ sameAccount: "run", otherAccount: "run" });
    const catalog = await b.remote.catalog(A);
    expect(catalog.pickModel).toBe("on");
    expect((await b.remote.catalogChoices(A, "p")).models.map((m) => m.id)).toEqual(["m", "fake-model", "fake-slow"]);
    await expect(b.remote.catalogChoices(A, "q")).rejects.toThrow("这个模型不在 A-PC 远端允许的模型里");
    await expect(b.remote.create(A, { text: "x", topicId: null, workspaceId: yes.id, profileId: "p", pick: { model: "fake-model", effort: "max" } })).rejects.toThrow("Fake Model 没有思考强度「max」");
    const made = await b.remote.create(A, { text: "低强度跑", topicId: null, workspaceId: yes.id, profileId: "p", pick: { model: "fake-model", effort: "low" } });
    expect(a.store.getSession(made.sessionId!)!.options).toMatchObject({ model: "fake-model", effort: "low" });

    // 安全: it waits on A with the pick; allowed on that channel, the session starts on it.
    a.remote.setSecurity({ sameAccount: "confirm", otherAccount: "confirm" });
    const waiting = await b.remote.create(A, { text: "等同意", topicId: null, workspaceId: yes.id, profileId: "p", pick: { model: "fake-slow" } });
    expect(waiting.waiting?.preset).toMatchObject({ profileId: "p", pick: { model: "fake-slow" } });
    const held = (await until(a.state, (st) => st.taskRequests.some((r) => r.state === "pending"), "A holds it")).taskRequests.find((r) => r.state === "pending")!;
    expect(held.preset).toMatchObject({ pick: { model: "fake-slow" } });
    await a.remote.acceptRequest(held.id, { workspaceId: yes.id, profileId: "p" });
    const task = a.store.listTasks().find((t) => t.title === "等同意")!;
    expect(a.store.listSessions({ taskId: task.id })[0]!.options.model).toBe("fake-slow");

    // An older A: its catalog says nothing; B refuses the pick instead of dropping it.
    a.remote.setSecurity({ sameAccount: "run", otherAccount: "run" });
    (b.remote as unknown as { catalogPick: Map<string, unknown> }).catalogPick.set(`${A.account}\n${A.device}`, undefined);
    await expect(b.remote.create(A, { text: "旧的", topicId: null, workspaceId: yes.id, profileId: "p", pick: { model: "fake-slow" } })).rejects.toThrow(`A-PC 上的 Studio 版本旧，不能从这台电脑选型号和思考强度：要更新到 ${REMOTE_PICK_MODEL_SINCE}`);
  }, 90_000);
});
