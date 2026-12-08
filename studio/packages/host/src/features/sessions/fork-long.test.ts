import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { HostEvent, ModelProfile } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { newId, Store, type SessionItemInput } from "../../store/store.js";

// R4-11 (2026-12-08): 分支 of a long conversation held the Host. Its items were copied one by one, each with two commits
// (the item, its event) that wait for the disk, all in one go of the event loop: 5500 items 28.4 s, 11 000 47.7 s on an
// SSD. A database on disk, not :memory:, which has nothing to wait for.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];
const ITEMS = 5500;
let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-fork-long-"));
  mkdirSync(join(root, "alpha"));
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
});
afterEach(async () => {
  await servers.close();
  store.close();
  removeTempDir(root);
});

async function longSession() {
  const ws = service.projects.addWorkspace({ path: join(root, "alpha") });
  const task = store.createTask({ title: "long", workspaceId: ws.id });
  const turnsDone = (id: string) => store.findItems(id, "turn", { state: "completed" }).length;
  const s = await service.tasks.startSession({ taskId: task.id, topicId: null }, ws, { profileId: "p-ds", text: "first" });
  await expect.poll(() => turnsDone(s.id), { timeout: 10_000 }).toBe(1);
  const createdAt = new Date().toISOString();
  store.appendItems(
    s.id,
    Array.from({ length: ITEMS }, () => ({ id: newId("i"), sessionId: s.id, createdAt, type: "tool", name: "Bash", kind: "command", summary: "npm test", status: "completed", detail: "x".repeat(2000) }) as SessionItemInput),
  );
  // The turn it is forked through: one the fake app-server knows, after all of them.
  await service.sessions.sendMessage(s.id, "last");
  await expect.poll(() => turnsDone(s.id), { timeout: 10_000 }).toBe(2);
  return s;
}

/** Makes the copy fail, or never end, at its third thousand. */
const breakCopy = (how: () => void) => {
  const real = store.appendItems.bind(store);
  let n = 0;
  store.appendItems = (id, items) => (++n === 3 ? how() : real(id, items));
};

it("a copy that fails half way leaves no branch", async () => {
  const s = await longSession();
  breakCopy(() => {
    throw new Error("disk full");
  });
  await expect(service.sessions.fork(s.id, {})).rejects.toThrow("disk full");
  expect(store.listSessions().map((x) => x.id)).toEqual([s.id]);
}, 60_000);

it("a Host that ends during the copy: the half branch is gone after the next start, the source untouched", async () => {
  const s = await longSession();
  const before = store.listItems(s.id).length;
  const seen: unknown[] = [];
  // What a Host ended here leaves on the disk, opened by another.
  breakCopy(() => {
    const copy = new Store(join(root, "studio.db"));
    const half = copy.listSessions().find((x) => x.id !== s.id)!;
    seen.push(copy.listItems(half.id).length, service.sessions.items(half.id).length);
    const next = new HostService(copy, new CodexRuntime({ store: copy, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
    seen.push(next.store.listSessions().map((x) => x.id), copy.getKv("sessions.forking"));
    copy.close();
    throw new Error("ended");
  });
  await expect(service.sessions.fork(s.id, {})).rejects.toThrow("ended");
  expect(seen).toEqual([2000, 0, [s.id], undefined]);
  expect(store.listItems(s.id)).toHaveLength(before);
}, 60_000);

it("forks a conversation of 5500 items without holding the event loop", async () => {
  const s = await longSession();
  const events: HostEvent[] = [];
  service.on("event", (e: HostEvent) => events.push(e));
  let held = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    held = Math.max(held, now - last);
    last = now;
  }, 20);
  const child = await service.sessions.fork(s.id, {});
  await new Promise((r) => setTimeout(r, 50));
  clearInterval(timer);

  const source = store.listItems(s.id);
  const copy = store.listItems(child.id);
  expect(copy.map((i) => i.seq)).toEqual(copy.map((_, k) => k + 1));
  expect(copy.slice(0, -1).map((i) => i.type)).toEqual(source.map((i) => i.type));
  expect(copy.every((i) => i.sessionId === child.id)).toBe(true);
  expect(new Set(copy.map((i) => i.id)).size).toBe(copy.length);
  expect(copy.at(-1)).toMatchObject({ type: "notice" });
  // The windows are told once for the copy, then of the notice: not 5500 times.
  expect(events.filter((e) => e.type === "items.reloaded")).toMatchObject([{ sessionId: child.id }]);
  expect(events.filter((e) => e.type === "item.appended")).toHaveLength(1);
  console.log(`fork of ${ITEMS} items held the event loop ${Math.round(held)} ms`);
  // 0.2 to 0.5 s here (reading the source, then a thousand at a time); far from the 28 s, also on a busy machine.
  expect(held).toBeLessThan(5000);
}, 60_000);
