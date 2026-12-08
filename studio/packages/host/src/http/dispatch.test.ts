import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelProfile } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../runtime/codex/codex-runtime.js";
import { FakeServers } from "../runtime/codex/fake-servers.test-support.js";
import { HostError, HostService } from "../service.js";
import { Store } from "../store/store.js";
import { callerOf, type Caller } from "./caller.js";
import { createDispatcher, type Dispatcher, type HostReply } from "./dispatch.js";
import { FileReply, JsonReply, untypedRoute } from "./route.js";
import { startHostServer, type HostServer } from "./server.js";

// Who is calling, and what the Host answers them, apart from the HTTP listener (plans/callers.md, step 1, 2026-12-08).

const PROFILES: ModelProfile[] = [{ id: "p", label: "P", runtime: "codex", provider: null, model: null }];
const LOCAL: Caller = { kind: "local" };
const SESSION: Caller = { kind: "session" };

let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-dispatch-"));
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
});

afterEach(async () => {
  await servers.close();
  store.close();
  removeTempDir(root);
});

const read = (r: HostReply) => ({ status: r.status, body: "text" in r ? (JSON.parse(r.text) as unknown) : r.file });
const UNAUTHORIZED = { status: 401, body: { error: { code: "bad_request", message: "missing or invalid host token" } } };

describe("who is calling", () => {
  const tokens = { host: "host-token", mcp: "mcp-token" };

  it("tells the host token from the mcp token, and nobody from the rest", () => {
    expect(callerOf({ authorization: "Bearer host-token" }, tokens)).toEqual(LOCAL);
    expect(callerOf({ query: "host-token" }, tokens)).toEqual(LOCAL);
    expect(callerOf({ authorization: "Bearer mcp-token" }, tokens)).toEqual(SESSION);
    for (const authorization of [undefined, "", "Bearer ", "Bearer host-tokem", "Bearer host-token ", "bearer host-token", "Basic host-token", "host-token"]) expect(callerOf({ authorization }, tokens)).toBeNull();
    for (const query of [undefined, null, "", "wrong"]) expect(callerOf({ query }, tokens)).toBeNull();
  });

  it("goes by a Bearer header before the query, also when it is wrong", () => {
    expect(callerOf({ authorization: "Bearer wrong", query: "host-token" }, tokens)).toBeNull();
    expect(callerOf({ authorization: "Basic x", query: "host-token" }, tokens)).toEqual(LOCAL);
  });

  it("knows nobody by an empty or missing token", () => {
    expect(callerOf({ authorization: "Bearer " }, { host: "", mcp: "" })).toBeNull();
    expect(callerOf({ authorization: "Bearer undefined" }, { host: "host-token" })).toBeNull();
  });
});

describe("dispatch, without a server", () => {
  let called: string[];
  let dispatcher: Dispatcher;
  const ask = async (caller: Caller | null, method: string, path: string, body?: unknown) => read(await dispatcher.dispatch({ method, path, query: new URLSearchParams(), body }, caller));

  beforeEach(() => {
    called = [];
    const note = (name: string, answer: unknown) => () => (called.push(name), answer);
    mkdirSync(join(root, "ui"));
    writeFileSync(join(root, "ui", "index.html"), "ui");
    dispatcher = createDispatcher({
      service,
      uiDir: join(root, "ui"),
      routes: [
        untypedRoute("GET", "/api/plain/:id", (ctx) => (called.push("plain"), { id: ctx.params.id })),
        untypedRoute("POST", "/api/plain", (ctx) => (called.push("post"), ctx.body)),
        untypedRoute("GET", "/api/open", note("open", { ok: true }), { open: true }),
        untypedRoute("POST", "/api/open", note("open post", { ok: true }), { open: true }),
        untypedRoute("GET", "/api/picture", note("picture", new FileReply(join(root, "ui", "index.html"), "image/png", { fresh: true, whole: true, cors: true })), { queryToken: true }),
        untypedRoute("GET", "/api/gone", note("gone", new FileReply(join(root, "none"), "image/png"))),
        untypedRoute("GET", "/api/busy", note("busy", new JsonReply(409, { running: 2 }))),
        untypedRoute("GET", "/api/nothing", note("nothing", undefined)),
        untypedRoute("GET", "/api/unsayable", note("unsayable", { n: 1n })),
        untypedRoute("GET", "/api/null", () => Promise.reject(null)),
        untypedRoute("GET", "/api/broken", () => {
          throw new Error("boom");
        }),
      ],
    });
  });

  it("lets a local caller call any route, and describes each kind of answer", async () => {
    expect(await ask(LOCAL, "GET", "/api/plain/a%20b")).toEqual({ status: 200, body: { id: "a b" } });
    expect(await ask(LOCAL, "POST", "/api/plain", { n: 1 })).toEqual({ status: 200, body: { n: 1 } });
    expect(await ask(LOCAL, "GET", "/api/busy")).toEqual({ status: 409, body: { running: 2 } });
    expect(await ask(LOCAL, "GET", "/api/gone")).toEqual({ status: 404, body: { error: { code: "not_found", message: "file not found" } } });
    expect(await ask(LOCAL, "GET", "/api/broken")).toEqual({ status: 500, body: { error: { code: "internal", message: "boom" } } });
    expect(await ask(LOCAL, "GET", "/api/none")).toEqual({ status: 404, body: { error: { code: "not_found", message: "no route for GET /api/none" } } });
    const query = new URLSearchParams();
    expect(await dispatcher.dispatch({ method: "GET", path: "/api/nothing", query }, LOCAL)).toMatchObject({ status: 200, text: "" });
    expect(await dispatcher.dispatch({ method: "GET", path: "/api/picture", query }, LOCAL)).toEqual({
      status: 200,
      headers: { "content-type": "image/png", "cache-control": "no-store", "access-control-allow-origin": "*" },
      file: join(root, "ui", "index.html"),
      whole: true,
    });
  });

  it("never throws: an answer that cannot be written as JSON, a broken % escape and a thrown null are a 500", async () => {
    for (const path of ["/api/unsayable", "/api/plain/%E0%A4%A", "/api/null"]) expect(await ask(LOCAL, "GET", path)).toMatchObject({ status: 500, body: { error: { code: "internal" } } });
  });

  it("lets nobody known, and an agent's mcp token, call only the open GETs; a refused handler does not run", async () => {
    for (const caller of [null, SESSION]) {
      called = [];
      expect(await ask(caller, "GET", "/api/open")).toEqual({ status: 200, body: { ok: true } });
      for (const [method, path] of [["GET", "/api/plain/1"], ["POST", "/api/plain"], ["POST", "/api/open"], ["GET", "/api/picture"], ["GET", "/api/none"]] as const) expect(await ask(caller, method, path)).toEqual(UNAUTHORIZED);
      expect(called).toEqual(["open"]);
    }
  });

  it("does not read a token itself: who is calling is the caller given", async () => {
    expect(read(await dispatcher.dispatch({ method: "GET", path: "/api/picture", query: new URLSearchParams({ token: "host-token" }) }, null))).toEqual(UNAUTHORIZED);
  });

  it("gives anyone the UI's files, and nothing for /mcp", async () => {
    expect(await ask(null, "GET", "/")).toEqual({ status: 200, body: join(root, "ui", "index.html") });
    expect((await ask(null, "POST", "/")).status).toBe(404);
    expect((await ask(LOCAL, "GET", "/mcp")).status).toBe(404);
  });

  it("asks the remote copies' guard before the handler, also for a local caller", async () => {
    service.remote.guardRoute = (route, params) => {
      throw new HostError("read_only", `${route.path} ${params.id}`);
    };
    expect(await ask(LOCAL, "GET", "/api/plain/1")).toEqual({ status: 409, body: { error: { code: "read_only", message: "/api/plain/:id 1" } } });
    expect(called).toEqual([]);
  });
});

describe("the HTTP listener", () => {
  const TOKEN = "test-host-token";
  let http: HostServer;

  beforeEach(async () => {
    http = await startHostServer({ service, token: TOKEN, mcpToken: "test-mcp-token" });
  });
  afterEach(() => http.close());

  const status = async (path: string, token?: string) => (await fetch(`${http.url}${path}`, { headers: { connection: "close", ...(token ? { authorization: `Bearer ${token}` } : {}) } })).status;

  it("gives the same answer as dispatch with the real routes", async () => {
    const todos = { method: "GET", path: "/api/todos", query: new URLSearchParams() };
    const direct = read(await http.dispatch(todos, LOCAL));
    const res = await fetch(`${http.url}/api/todos`, { headers: { connection: "close", authorization: `Bearer ${TOKEN}` } });
    expect(direct).toEqual({ status: 200, body: [] });
    expect({ status: res.status, body: await res.json() }).toEqual(direct);
    expect(read(await http.dispatch(todos, null))).toEqual(UNAUTHORIZED);
  });

  it("takes ?token= only on the routes marked for it, only the host token, and not over a wrong header", async () => {
    const png = join(root, "a.png");
    writeFileSync(png, readFileSync(join(root, "studio.db")).subarray(0, 8));
    const ws = store.addWorkspace({ path: root, name: "alpha" });
    const picture = `/api/fs/raw?workspaceId=${ws.id}&path=${encodeURIComponent(png)}`;
    expect(await status(`${picture}&token=${TOKEN}`)).toBe(200);
    expect(await status(`${picture}&token=test-mcp-token`)).toBe(401);
    expect(await status(`${picture}&token=${TOKEN}`, "wrong")).toBe(401);
    expect(await status(`/api/todos?token=${TOKEN}`)).toBe(401);
    expect(await status(`/mcp?token=${TOKEN}`)).toBe(401);
  });

  it("answers 500 rather than nothing to a broken % escape and to a header that cannot be sent", async () => {
    expect(await status("/api/tasks/%E0%A4%A/notes", TOKEN)).toBe(500);
    service.attachments.get = () => ({ path: join(root, "studio.db"), mime: "image/png" + String.fromCharCode(10) }) as never;
    expect(await status("/api/attachments/x", TOKEN)).toBe(500);
  });

  it("refuses a wrong token before the body has come", async () => {
    for (const path of ["/api/workspaces", "/api/attachments?type=image/png", "/mcp"]) {
      const answer = await new Promise<number | undefined>((done, failed) => {
        // The body is announced and never sent: an answer can only come from the headers.
        const req = request(`${http.url}${path}`, { method: "POST", headers: { authorization: "Bearer wrong", "content-length": "10", connection: "close" } }, (res) => {
          done(res.statusCode);
          req.destroy();
        });
        req.on("error", failed);
        req.flushHeaders();
      });
      expect(answer).toBe(401);
    }
  });
});
