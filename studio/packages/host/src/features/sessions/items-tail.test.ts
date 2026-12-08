import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelProfile, Session, SessionItem } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { startHostServer } from "../../http/server.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";

// GET /api/sessions/:id/items?tail=n (2026-10-24): Focus reads a session's latest, not its whole log.

const PROFILES: ModelProfile[] = [{ id: "p", label: "P", runtime: "codex", provider: null, model: null }];

let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;
let session: Session;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-tail-"));
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  const ws = store.addWorkspace({ path: root, name: "alpha" });
  const task = store.createTask({ title: "Long", workspaceId: ws.id });
  session = store.createSession({ taskId: task.id, topicId: null, runtime: "codex", profileId: "p", workspaceId: ws.id, title: "", status: "idle", writer: "workbench", runtimeRef: null, parentId: null, kind: "main" });
});

afterEach(async () => {
  await servers.close();
  store.close();
  removeTempDir(root);
});

describe("a session's latest items", () => {
  it("gives the last n oldest first, with the questions and approvals still waiting from before them", () => {
    const at = "2026-10-24T10:00:00.000Z";
    const add = (id: string, extra: Record<string, unknown>) => store.appendItem({ id, sessionId: session.id, createdAt: at, ...extra } as never);
    add("q-old", { type: "question", source: "codex-input", state: "answered", questions: [] });
    add("q-wait", { type: "question", source: "codex-input", state: "pending", questions: [] });
    add("ap-wait", { type: "approval", state: "pending", kind: "command", summary: "npm test" });
    for (let n = 0; n < 10; n++) add(`a${n}`, { type: "agent", markdown: `reply ${n}`, streaming: false });

    expect(service.sessions.items(session.id).map((i) => i.id)).toHaveLength(13);
    expect(service.sessions.items(session.id, 0, 3).map((i) => i.id)).toEqual(["q-wait", "ap-wait", "a7", "a8", "a9"]);
    // Within the last n already: once.
    const replies = Array.from({ length: 10 }, (_, n) => `a${n}`);
    expect(service.sessions.items(session.id, 0, 11).map((i) => i.id)).toEqual(["q-wait", "ap-wait", ...replies]);
    expect(store.listLastItems(session.id, 2).map((i) => i.id)).toEqual(["a8", "a9"]);
  });

  it("gives those before a seq: all, the last n of them, or between two seqs (?before=, 2026-12-08)", async () => {
    const at = "2026-12-08T10:00:00.000Z";
    const add = (id: string, extra: Record<string, unknown>) => store.appendItem({ id, sessionId: session.id, createdAt: at, ...extra } as never).seq;
    const first = add("q-wait", { type: "question", source: "codex-input", state: "pending", questions: [] });
    const seqs = Array.from({ length: 6 }, (_, n) => add(`a${n}`, { type: "agent", markdown: `reply ${n}`, streaming: false }));
    const http = await startHostServer({ service, token: "t" });
    try {
      const get = async (query: string) => {
        const res = await fetch(`${http.url}/api/sessions/${session.id}/items${query}`, { headers: { authorization: "Bearer t", connection: "close" } });
        return ((await res.json()) as SessionItem[]).map((i) => i.id);
      };
      // The last two before a4, without the question still waiting further up.
      expect(await get(`?before=${seqs[4]}&tail=2`)).toEqual(["a2", "a3"]);
      expect(await get(`?before=${seqs[1]}&tail=50`)).toEqual(["q-wait", "a0"]);
      expect(await get(`?before=${seqs[2]}`)).toEqual(["q-wait", "a0", "a1"]);
      // Nothing is before the first.
      for (const before of [first, first - 1, 0, -1]) {
        expect(await get(`?before=${before}`)).toEqual([]);
        expect(await get(`?before=${before}&tail=3`)).toEqual([]);
      }
      // With after: between the two, and the last n of those.
      expect(await get(`?after=${seqs[0]}&before=${seqs[4]}`)).toEqual(["a1", "a2", "a3"]);
      expect(await get(`?after=${seqs[0]}&before=${seqs[4]}&tail=2`)).toEqual(["a2", "a3"]);
      expect(await get(`?after=${seqs[4]}&before=${seqs[0]}`)).toEqual([]);
      // Without it, or not a number: as before.
      expect(await get("")).toEqual(["q-wait", "a0", "a1", "a2", "a3", "a4", "a5"]);
      expect(await get("?before=x&tail=2")).toEqual(["q-wait", "a4", "a5"]);
      expect(await get(`?after=${seqs[3]}`)).toEqual(["a4", "a5"]);
      expect(await get(`?after=${seqs[5]}&tail=2`)).toEqual(["q-wait", "a4", "a5"]);
    } finally {
      await http.close();
    }
  });
});
