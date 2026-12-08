import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ModelProfile } from "@amo-studio/protocol";
import { MOCK_CLAUDE_MODEL, mockClaudeProvider, removeTempDir, startMockAnthropic, type ClaudeMockServer } from "@amo-studio/testkit";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { StaticCredentialReader } from "../credentials.js";
import { PERSON, RuntimeRouter } from "../runtime.js";
import { ClaudeRuntime } from "./claude-runtime.js";

// R4-34: a `/` at the start of a message. The real CLI runs the person's as a command (nothing goes to the model); one
// that another session or the inbox put in reaches the model as words.

const PROFILES: ModelProfile[] = [{ id: "claude-mock", label: "Mock Claude", runtime: "claude", provider: "mock", model: MOCK_CLAUDE_MODEL, credentialId: "mock" }];
let root: string;
let mock: ClaudeMockServer;
let store: Store;
let claude: ClaudeRuntime;
let service: HostService;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-outside-words-"));
  for (const d of ["alpha", "claude-home"]) mkdirSync(join(root, d));
  mock = await startMockAnthropic();
  store = new Store(join(root, "studio.db"));
  claude = new ClaudeRuntime({ store, profiles: PROFILES, providers: { mock: mockClaudeProvider(mock.baseUrl) }, credentials: new StaticCredentialReader({ mock: "mock-key" }), claudeHome: join(root, "claude-home") });
  service = new HostService(store, new RuntimeRouter(store, PROFILES, { claude }), PROFILES, { commonDir: join(root, "common") });
});

afterAll(async () => {
  await claude?.closeAll();
  store?.close();
  await mock?.close();
  if (root) removeTempDir(root);
});

describe("a / at the start of a message (R4-34)", () => {
  it("runs for the person, not for what others put in", async () => {
    const ws = service.projects.addWorkspace({ path: join(root, "alpha") });
    const task = store.createTask({ title: "T", workspaceId: ws.id });
    const s = await service.tasks.addSession(task.id, { profileId: "claude-mock" });
    const turns = () => store.listItems(s.id).filter((i) => i.type === "turn" && i.state !== "running").length;
    /** How many requests told the model of `what`, once the turn it started is over. */
    const asked = async (what: string, send: () => Promise<unknown>) => {
      const n = turns();
      await send();
      for (let i = 0; i < 2400 && !(turns() > n && store.getSession(s.id)!.status === "idle"); i++) await new Promise((r) => setTimeout(r, 25));
      expect(turns()).toBeGreaterThan(n);
      return mock.requests.filter((r) => r.tools.length && JSON.stringify(r.body.messages).includes(what)).length;
    };
    expect(await asked("/cost", () => service.sessions.sendMessage(s.id, "/cost", [], [], { by: PERSON }))).toBe(0);
    expect(await asked("/cost inbox", () => service.sessions.inbox.put(s.id, "/cost inbox", { kind: "team", from: "张三" }))).toBeGreaterThan(0);
    expect(await asked("/cost session", () => service.sessions.sendMessage(s.id, "/cost session", [], [], { by: { kind: "session", sessionId: "s-x" } }))).toBeGreaterThan(0);
    // A 值守 item's prompt is the person's: its command still runs.
    expect(await asked("/cost duty", () => service.sessions.inbox.put(s.id, "/cost duty", { kind: "duty", from: "值守" }))).toBe(0);
  }, 120_000);
});
