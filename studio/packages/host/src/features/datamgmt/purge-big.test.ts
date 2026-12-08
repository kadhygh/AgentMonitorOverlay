import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { ModelProfile } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { newId, Store, type SessionItemInput } from "../../store/store.js";

// R4-15 (2026-12-08): 彻底删除 read every item there is once per picture (2 s each on the user's database) in one go of the
// event loop. A database on disk, not :memory:.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];
const PNG = Buffer.from("89504e470d0a1a0a", "hex");
let root: string;
let store: Store;
let servers: FakeServers;
let host: HostService;

const start = (s: Store) => new HostService(s, new CodexRuntime({ store: s, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-purge-"));
  mkdirSync(join(root, "alpha"));
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  host = start(store);
});
afterEach(async () => {
  await host.data.settled();
  await servers.close();
  store.close();
  removeTempDir(root);
});

/** An archived task whose one session has `items` items, the first ones with a picture each; and a live one. */
async function tasks(items: number, pictures: string[], others: number) {
  const ws = host.projects.addWorkspace({ path: join(root, "alpha") });
  const make = (title: string, n: number, with_: string[]) => {
    const task = store.createTask({ title, workspaceId: ws.id });
    const s = store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "p-ds", workspaceId: ws.id, title, status: "idle", writer: "workbench", runtimeRef: null });
    const createdAt = new Date().toISOString();
    for (let i = 0; i < n; i += 5000) store.appendItems(s.id, Array.from({ length: Math.min(5000, n - i) }, (_, k) => ({ id: newId("i"), sessionId: s.id, createdAt, type: "user", text: `${with_[i + k] ?? ""} ${"x".repeat(2000)}` }) as SessionItemInput));
    return { task, s };
  };
  const old = make("旧的", items, pictures);
  const live = make("在用的", others, []);
  await host.tasks.archiveTask(old.task.id);
  return { old, live };
}

it("a long conversation with many pictures goes without holding the Host", async () => {
  const pictures = Array.from({ length: 40 }, () => host.attachments.save(PNG, { mime: "image/png" }));
  const { old, live } = await tasks(5000, pictures.map((p) => p.id), 20_000);
  const held = monitorEventLoopDelay({ resolution: 10 });
  held.enable();
  expect(await host.data.preview("task", old.task.id)).toMatchObject({ items: 5000, attachments: 40 });
  expect(await host.data.purge("task", old.task.id)).toMatchObject({ items: 5000, attachments: 40 });
  await host.data.settled();
  held.disable();
  console.log(`held at most ${Math.round(held.max / 1e6)} ms`);
  // Before: 5.2 s in one go (the old steps on the same data). A batch takes a few ms; the rest is for a busy machine.
  expect(held.max / 1e6).toBeLessThan(1500);
  expect(store.getTask(old.task.id)).toBeUndefined();
  expect(pictures.filter((p) => existsSync(p.path))).toEqual([]);
  expect(store.lastItemSeq(live.s.id)).toBe(20_000);
  expect(store.getKv("data.purging")).toBeUndefined();
}, 60_000);

it("keeps a picture anything still mentions; a file from a paired device goes with its .json", async () => {
  const [gone, draft, note] = [1, 2, 3].map(() => host.attachments.save(PNG, { mime: "image/png" }));
  const file = host.attachments.saveFile(PNG, "表.xlsx");
  const never = host.attachments.save(PNG, { mime: "image/png" });
  const { old, live } = await tasks(10, [gone!.id, draft!.id, note!.id, file.id], 1);
  store.setKv("scratchpad", `![](${note!.path})`);
  store.db.prepare("UPDATE tasks SET title = ? WHERE id = ?").run(`看 ${draft!.id}`, live.task.id);
  await host.data.purge("task", old.task.id);
  await host.data.settled();
  expect([gone, draft, note, file, never].map((a) => existsSync(a!.path))).toEqual([false, true, true, false, true]);
  expect(() => host.attachments.get(file.id)).toThrow();
});

it("a Host that ends half way goes on at its next start, and nothing half deleted can be restored meanwhile", async () => {
  const pictures = [1, 2].map(() => host.attachments.save(PNG, { mime: "image/png" }));
  const { old } = await tasks(1200, pictures.map((p) => p.id), 1);
  const real = store.deleteItemsThrough.bind(store);
  let n = 0;
  store.deleteItemsThrough = (id, seq) => {
    if (++n === 2) throw new Error("the Host ends here");
    real(id, seq);
  };
  await expect(host.data.purge("task", old.task.id)).rejects.toThrow("the Host ends here");
  expect(store.listItems(old.s.id)).toHaveLength(700);
  expect(host.data.archived()).toEqual([]);
  await expect(host.tasks.unarchiveTask(old.task.id)).rejects.toThrow("正在彻底删除");
  await expect(host.sessions.unarchive(old.s.id)).rejects.toThrow("正在彻底删除");
  await expect(host.data.purge("task", old.task.id)).rejects.toThrow("正在彻底删除");
  store.close();

  store = new Store(join(root, "studio.db"));
  host = start(store);
  await host.data.settled();
  expect(store.getTask(old.task.id)).toBeUndefined();
  expect(store.getSession(old.s.id)).toBeUndefined();
  expect(pictures.filter((p) => existsSync(p.path))).toEqual([]);
  expect(store.getKv("data.purging")).toBeUndefined();
});
