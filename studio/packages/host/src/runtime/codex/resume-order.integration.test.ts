import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ModelProfile, SessionItem, Workspace } from "@amo-studio/protocol";
import { mockCodexProvider, removeTempDir, startMockModel, type MockModelServer } from "@amo-studio/testkit";
import { Store } from "../../store/store.js";
import { StaticCredentialReader } from "../credentials.js";
import { CodexRuntime } from "./codex-runtime.js";
import { CodexServerManager } from "./server-manager.js";

// R3-31 (2026-12-07): Studio starts again and its app-server with it; the live threads are resumed one after another. The
// first thing done is to a session whose thread is last in line: real app-server, mock model.

const PROFILES: ModelProfile[] = [{ id: "codex-mock", label: "Mock", runtime: "codex", provider: "amo-mock", model: "mock-model", credentialId: "mock" }];
const root = mkdtempSync(join(tmpdir(), "amo-studio-test-resume-"));
for (const d of ["codex-home", "ws"]) mkdirSync(join(root, d));
let mock: MockModelServer;
let store: Store;
let manager: CodexServerManager;
let runtime: CodexRuntime;
let ws: Workspace;
const ids: string[] = [];

const boot = () => {
  store = new Store(join(root, "studio.db"));
  manager = new CodexServerManager({ dataDir: join(root, "data"), profiles: PROFILES, credentials: new StaticCredentialReader({ mock: "mock-key" }), cwd: root, env: { CODEX_HOME: join(root, "codex-home") }, providers: { "amo-mock": mockCodexProvider(mock.baseUrl) } });
  runtime = new CodexRuntime({ store, servers: manager, profiles: PROFILES });
};
const stop = async () => {
  await manager.stopAll();
  store.close();
};
const until = async (pred: () => boolean, label: string) => {
  const from = Date.now();
  while (!pred()) {
    if (Date.now() - from > 30_000) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};
const texts = (id: string, type: "user" | "agent") => store.listItems(id).flatMap((i: SessionItem) => (i.type === "user" && type === "user" ? [i.text] : i.type === "agent" && type === "agent" && !i.streaming ? [i.markdown] : []));
const replied = (id: string, text: string) => until(() => texts(id, "agent").includes(text) && store.getSession(id)!.status === "idle", text);
/** Studio closed and started again; the session resumed last. */
const restart = async () => {
  await stop();
  boot();
  return store.listSessions().filter((s) => ids.includes(s.id)).at(-1)!.id;
};

beforeAll(async () => {
  mock = await startMockModel();
  boot();
  ws = store.addWorkspace({ path: join(root, "ws"), name: "ws" });
  const taskId = store.createTask({ title: "t", workspaceId: ws.id }).id;
  for (const n of [1, 2, 3, 4]) {
    const s = await runtime.startSession({ taskId, topicId: null, profileId: "codex-mock", workspace: ws, text: `start ${n}` });
    ids.push(s.id);
    await replied(s.id, `MOCK: start ${n}`);
  }
}, 60_000);

afterAll(async () => {
  await stop();
  await mock.close();
  removeTempDir(root);
}, 60_000);

describe("the first thing after a restart, in the session resumed last (R3-31)", () => {
  it("sends a message once", async () => {
    const last = await restart();
    await runtime.sendMessage(last, "hello again");
    await replied(last, "MOCK: hello again");
    expect(texts(last, "user").filter((t) => t === "hello again")).toHaveLength(1);
    expect(mock.requests.filter((r) => r.lastUserText === "hello again")).toHaveLength(1);
    // The others are resumed all the same.
    for (const id of ids.filter((x) => x !== last)) {
      await runtime.sendMessage(id, "and you");
      await replied(id, "MOCK: and you");
    }
  }, 60_000);

  it("compacts", async () => {
    const last = await restart();
    await runtime.runCommand(last, "compact", "");
    await until(() => store.listItems(last).some((i) => i.type === "compaction") && store.getSession(last)!.status === "idle", "the compaction");
  }, 60_000);

  it("branches and renames", async () => {
    const last = await restart();
    const fork = await runtime.fork(last, {});
    expect((await runtime.rename(last, "新名字")).title).toBe("新名字");
    await runtime.sendMessage(fork.id, "in the branch");
    await replied(fork.id, "MOCK: in the branch");
  }, 60_000);
});
