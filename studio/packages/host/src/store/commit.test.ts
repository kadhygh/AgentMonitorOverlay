import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { Store } from "./store.js";

// R4-18 (2026-12-08): a commit no longer waits for the disk, and what it changed is told only once it is committed.

const open: Store[] = [];
const dirs: string[] = [];
afterEach(() => {
  while (open.length) open.pop()!.close();
  while (dirs.length) removeTempDir(dirs.pop()!);
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "amo-studio-test-commit-"));
  dirs.push(dir);
  return dir;
};
const makeStore = (path = ":memory:") => {
  const store = new Store(path);
  open.push(store);
  return store;
};
const pragma = (store: Store, name: string) => Object.values(store.db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown>)[0];

describe("afterCommit", () => {
  it("runs at once outside a transaction, after the outermost commit inside one, and never after a rollback", () => {
    const store = makeStore();
    const told: string[] = [];
    const tell = (what: string) => store.afterCommit(() => told.push(`${what}${store.db.isTransaction ? " (not committed)" : ""}`));
    tell("now");
    expect(told).toEqual(["now"]);
    store.transaction(() => {
      tell("one");
      store.transaction(() => tell("two"));
      expect(told).toEqual(["now"]);
    });
    expect(told).toEqual(["now", "one", "two"]);
    expect(() =>
      store.transaction(() => {
        store.setKv("k", "v");
        tell("lost");
        throw new Error("half-way");
      }),
    ).toThrow("half-way");
    expect(store.getKv("k")).toBeUndefined();
    tell("later");
    expect(told).toEqual(["now", "one", "two", "later"]);
  });

  it("says nothing when the commit itself fails, and the store goes on", () => {
    const store = makeStore();
    const told: string[] = [];
    // Checked only at the commit, which then fails.
    expect(() =>
      store.transaction(() => {
        store.db.exec("PRAGMA defer_foreign_keys = ON");
        store.appendItem({ id: "i", sessionId: "nowhere", createdAt: "2026-12-08T10:00:00.000Z", type: "user", text: "x" });
        store.afterCommit(() => told.push("item"));
      }),
    ).toThrow(/FOREIGN KEY/);
    expect(told).toEqual([]);
    expect(store.getItem("i")).toBeUndefined();
    store.transaction(() => store.setKv("k", "v"));
    expect(store.getKv("k")?.value).toBe("v");
  });

  it("keeps the order when a listener writes, and tells the rest when one fails", () => {
    const store = makeStore();
    const told: string[] = [];
    expect(() =>
      store.transaction(() => {
        store.afterCommit(() => {
          told.push("one");
          store.transaction(() => store.afterCommit(() => told.push("from a listener")));
          throw new Error("a listener failed");
        });
        store.setKv("k", "v");
        store.afterCommit(() => told.push("two"));
      }),
    ).toThrow("a listener failed");
    expect(told).toEqual(["one", "two", "from a listener"]);
    expect(store.getKv("k")?.value).toBe("v");
  });
});

describe("the database file", () => {
  it("does not wait for the disk once opened, and its WAL is cut back to 64 MB", () => {
    const store = makeStore(join(tempDir(), "studio.db"));
    expect(pragma(store, "journal_mode")).toBe("wal");
    expect(pragma(store, "synchronous")).toBe(1);
    expect(pragma(store, "journal_size_limit")).toBe(64 * 1024 * 1024);
  });

  it("flush leaves nothing only in the WAL", () => {
    const store = makeStore(join(tempDir(), "studio.db"));
    store.setKv("k", "v");
    store.flush();
    const { log, checkpointed } = store.db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get() as { log: number; checkpointed: number };
    expect(log).toBeGreaterThan(0);
    expect(checkpointed).toBe(log);
  });

  it("a Host ended from outside: all that was committed is there, nothing of what was not", async () => {
    const dir = tempDir();
    const db = join(dir, "studio.db");
    const src = (path: string) => new URL(path, import.meta.url).href;
    // The Store from its sources in a process of its own.
    writeFileSync(
      join(dir, "host.mjs"),
      `import { registerHooks } from "node:module";
      registerHooks({
        resolve(name, context, next) {
          if (name === "@amo-studio/protocol") return next(${JSON.stringify(src("../../../protocol/src/index.ts"))}, context);
          return next(name.startsWith(".") && context.parentURL?.endsWith(".ts") ? name.replace(/[.]js$/, ".ts") : name, context);
        },
      });
      const { Store } = await import(${JSON.stringify(src("./store.ts"))});
      const store = new Store(${JSON.stringify(db)});
      const ws = store.addWorkspace({ path: "C:/x", name: "x" });
      const task = store.createTask({ title: "t", workspaceId: ws.id });
      const s = store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", runtime: "claude", profileId: "p", workspaceId: ws.id, title: "s", status: "idle", writer: "workbench", runtimeRef: null });
      const add = (id) => store.appendItem({ id, sessionId: s.id, createdAt: new Date().toISOString(), type: "user", text: id });
      for (let i = 0; i < 300; i++) store.transaction(() => store.appendEvent({ type: "item.appended", item: add("in-" + i) }));
      store.transaction(() => {
        for (let i = 0; i < 300; i++) add("half-" + i);
        process.stdout.write(s.id + "\\n");
        for (;;);
      });`,
    );
    const child = spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", join(dir, "host.mjs")], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let err = "";
    child.stderr.on("data", (d) => (err += String(d)));
    const exit = once(child, "exit");
    const sessionId = await Promise.race([once(child.stdout, "data").then(([d]) => String(d).trim()), exit.then(() => Promise.reject(new Error(err)))]);
    child.kill("SIGKILL");
    await exit;
    const store = makeStore(db);
    expect(store.listItems(sessionId).map((i) => i.id)).toEqual(Array.from({ length: 300 }, (_, i) => `in-${i}`));
    expect(store.listEvents(0)).toHaveLength(300);
    expect(store.db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  }, 60_000);
});
