import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ModelProfile } from "@amo-studio/protocol";
import { MOCK_MODEL_CATALOG, mockCodexProvider, removeTempDir, startMockModel, type MockModelServer } from "@amo-studio/testkit";
import { StaticCredentialReader } from "../credentials.js";
import { CodexServerManager, type CodexServerHandle } from "./server-manager.js";
import { resolveCodexCommand } from "./command.js";

// Integration: real `codex app-server` (npm package) against the local mock model. No model budget is spent.
//
// Without its plugins (2026-11-03): an app-server starts `git fetch https://github.com/openai/plugins.git` in the
// background (Codex 0.165, the plugin marketplace sync), and that git inherits the listening socket. When it is started
// just as the test kills the server, `taskkill /T` misses it and it keeps the port for as long as GitHub takes, so the
// restart moved to another port and the next tests failed — not a slow port release, as was thought. Tests reach no
// GitHub either.
const CODEX = (() => {
  const cmd = resolveCodexCommand();
  return { ...cmd, prefixArgs: [...cmd.prefixArgs, "-c", "features.plugins=false"] };
})();

const PROFILE: ModelProfile = { id: "codex-mock", label: "Mock", runtime: "codex", provider: "amo-mock", model: "mock-model", credentialId: "mock" };
const root = mkdtempSync(join(tmpdir(), "amo-studio-test-servers-"));
mkdirSync(join(root, "codex-home"), { recursive: true });
let mock: MockModelServer;
const managers: CodexServerManager[] = [];

function manager(dataDir = join(root, "data")) {
  const m = new CodexServerManager({
    dataDir,
    profiles: [PROFILE],
    credentials: new StaticCredentialReader({ mock: "mock-key" }),
    cwd: root,
    env: { CODEX_HOME: join(root, "codex-home") },
    providers: { "amo-mock": mockCodexProvider(mock.baseUrl) },
    portRange: [47940, 47949],
    codexCommand: CODEX,
    backoffMs: { first: 200, max: 1000 },
  });
  managers.push(m);
  const n = managers.length;
  m.on("log", (l: string) => console.log(`[m${n} ${Date.now() % 100000}] ${l}`));
  m.on("down", (d: unknown) => console.log(`[m${n} ${Date.now() % 100000}] down ${JSON.stringify(d).slice(0, 400)}`));
  m.on("ready", (h: { port: number }) => console.log(`[m${n} ${Date.now() % 100000}] ready ${h.port}`));
  return m;
}

async function runTurn(handle: CodexServerHandle, threadId: string, text: string, extra: Record<string, unknown> = {}) {
  const done = new Promise<{ status: string }>((resolve) => {
    handle.client.on("notification", (n) => {
      if (n.method === "turn/completed" && n.params.threadId === threadId) resolve(n.params.turn);
    });
  });
  await handle.client.request("turn/start", { threadId, input: [{ type: "text", text, text_elements: [] }], ...extra } as never);
  return done;
}

const nextEvent = <T>(m: CodexServerManager, name: "ready" | "down") => new Promise<T>((resolve) => m.once(name, resolve as never));

beforeAll(async () => {
  mock = await startMockModel();
});

// Each stop waits up to 5 s for the process and 5 s for the port: more than vitest's 10 s for a hook.
afterAll(async () => {
  for (const m of managers) await m.stopAll();
  await mock.close();
  removeTempDir(root);
}, 60_000);

describe("CodexServerManager", () => {
  let first: CodexServerManager;
  let handle: CodexServerHandle;
  let threadId: string;

  it("starts a server for a profile and reuses it", async () => {
    first = manager();
    handle = await first.ensure(PROFILE.id);
    expect(handle.port).toBeGreaterThanOrEqual(47940);
    expect(await first.ensure(PROFILE.id)).toBe(handle);

    const started = await handle.client.request("thread/start", { cwd: root, approvalPolicy: "never", sandbox: "read-only" } as never);
    expect(started.modelProvider).toBe("amo-mock");
    threadId = started.thread.id;
    expect((await runTurn(handle, threadId, "hello")).status).toBe("completed");
  }, 60_000);

  it("restarts a crashed server on the same port and token, and the thread resumes", async () => {
    const down = nextEvent(first, "down");
    const ready = nextEvent<CodexServerHandle>(first, "ready");
    first.killForTest(PROFILE.id);
    await down;
    const again = await ready;
    expect(again.port).toBe(handle.port);
    expect(again.token).toBe(handle.token);
    const resumed = await again.client.request("thread/resume", { threadId } as never);
    expect(resumed.modelProvider).toBe("amo-mock");
    expect((await runTurn(again, threadId, "after restart")).status).toBe("completed");
    handle = again;
  }, 60_000);

  it("lets a new Host adopt the running server instead of spawning another", async () => {
    const second = manager();
    const adopted = await second.ensure(PROFILE.id);
    expect(adopted.port).toBe(handle.port);
    const read = await adopted.client.request("thread/read", { threadId } as never);
    expect(read.thread.id).toBe(threadId);
    // Detaching closes the connection without treating it as a crash or killing the server.
    second.detachAll();
    expect(first.handle(PROFILE.id)?.client.isOpen).toBe(true);
  }, 60_000);

  it("stops the server and frees the port", async () => {
    await first.stopAll();
    expect(first.handle(PROFILE.id)).toBeNull();
    const probe = manager();
    // The adopted connection is gone, so a fresh ensure must spawn again on the saved port.
    const fresh = await probe.ensure(PROFILE.id);
    expect(fresh.port).toBe(handle.port);
    await probe.stopAll();
  }, 60_000);
});

// R6-10: a channel whose site's catalog gives its model only "none" (as Sub2API gave gpt-6.3-astra) and whose models the
// person gave efforts: its server starts with its own catalog, lists those efforts, and sends the default one.
describe("CodexServerManager: a channel's own catalog (R6-10)", () => {
  it("launches with the person's efforts over the site's catalog and sends them", async () => {
    const siteCatalog = (JSON.parse(readFileSync(MOCK_MODEL_CATALOG, "utf8")) as { models: Array<Record<string, unknown>> }).models.map((m) => ({ ...m, slug: String(m.slug), default_reasoning_level: "none", supported_reasoning_levels: [{ effort: "none", description: "" }], service_tiers: [] }));
    const asked: Array<{ baseUrl: string; key: string; version: string }> = [];
    const profile: ModelProfile = { id: "ch-efforts", label: "Efforts", runtime: "codex", provider: "amo-ch-efforts", model: "mock-model", credentialId: "mock" };
    const { catalog: _, ...plain } = mockCodexProvider(mock.baseUrl);
    const m = new CodexServerManager({
      dataDir: join(root, "data-efforts"),
      profiles: [profile],
      credentials: new StaticCredentialReader({ mock: "mock-key" }),
      cwd: root,
      env: { CODEX_HOME: join(root, "codex-home") },
      providers: { "amo-ch-efforts": { ...plain, modelEfforts: [{ model: "mock-model", efforts: ["low", "high"], defaultEffort: "high", fast: true }] } },
      portRange: [47940, 47949],
      codexCommand: CODEX,
      clientVersion: () => "0.177.3",
      fetchCatalog: async (baseUrl, key, version) => {
        asked.push({ baseUrl, key, version });
        return siteCatalog;
      },
    });
    managers.push(m);
    const h = await m.ensure(profile.id);
    expect(asked).toEqual([{ baseUrl: mock.baseUrl, key: "mock-key", version: "0.177.3" }]);
    expect(m.catalogNotice(profile.id)).toBeNull();
    const listed = (await h.client.request("model/list", { includeHidden: true } as never)) as unknown as { data: Array<{ model: string; defaultReasoningEffort: string; supportedReasoningEfforts: Array<{ reasoningEffort: string }>; serviceTiers?: Array<{ id: string; name: string }> }> };
    const model = listed.data.find((x) => x.model === "mock-model")!;
    expect(model.supportedReasoningEfforts.map((e) => e.reasoningEffort)).toEqual(["low", "high"]);
    expect(model.defaultReasoningEffort).toBe("high");
    // R6-11: Fast ticked → the model lists Codex's Fast tier though the site gave none.
    expect(model.serviceTiers?.map((t) => [t.id, t.name])).toEqual([["priority", "Fast"]]);
    const before = mock.requests.length;
    const started = await h.client.request("thread/start", { cwd: root, approvalPolicy: "never", sandbox: "read-only", modelProvider: "amo-ch-efforts", model: "mock-model" } as never);
    expect((await runTurn(h, started.thread.id, "efforts please")).status).toBe("completed");
    const sent = mock.requests.slice(before).find((r) => r.lastUserText.includes("efforts please"))!;
    expect((sent.body.reasoning as { effort?: string }).effort).toBe("high");
    expect(sent.body.service_tier).toBeUndefined();
    // A session that turns Fast on: turn/start serviceTier "priority" goes out as the request's service_tier.
    const fastThread = await h.client.request("thread/start", { cwd: root, approvalPolicy: "never", sandbox: "read-only", modelProvider: "amo-ch-efforts", model: "mock-model" } as never);
    const fastBefore = mock.requests.length;
    expect((await runTurn(h, fastThread.thread.id, "fast please", { serviceTier: "priority" })).status).toBe("completed");
    expect(mock.requests.slice(fastBefore).find((r) => r.lastUserText.includes("fast please"))!.body.service_tier).toBe("priority");
    await m.stopAll();
  }, 60_000);
  it("starts without its catalog when Codex cannot read it, and tells the next session", async () => {
    const profile: ModelProfile = { id: "ch-broken", label: "Broken", runtime: "codex", provider: "amo-ch-broken", model: "mock-model", credentialId: "mock" };
    const { catalog: _, ...plain } = mockCodexProvider(mock.baseUrl);
    const m = new CodexServerManager({
      dataDir: join(root, "data-broken"),
      profiles: [profile],
      credentials: new StaticCredentialReader({ mock: "mock-key" }),
      cwd: root,
      env: { CODEX_HOME: join(root, "codex-home") },
      providers: { "amo-ch-broken": { ...plain, modelEfforts: [{ model: "mock-model", efforts: ["low"] }] } },
      portRange: [47940, 47949],
      codexCommand: CODEX,
      clientVersion: () => "0.177.3",
      // A field of the wrong kind: filling up missing fields cannot mend it.
      fetchCatalog: async () => [{ slug: "mock-model", context_window: "a lot" }],
    });
    managers.push(m);
    const h = await m.ensure(profile.id);
    expect(h.client.isOpen).toBe(true);
    expect(m.catalogNotice(profile.id)).toMatch(/没有生效.*model_catalog_json/);
    await m.stopAll();
  }, 60_000);
});
