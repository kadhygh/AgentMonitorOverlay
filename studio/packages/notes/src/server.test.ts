import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { TodoView } from "@amo-studio/protocol";
import { listenInStudioRange, removeTempDir } from "@amo-studio/testkit";
import { FETCH_BAD_PORTS } from "../../relay/src/server.js";
import { BAD_PORTS, listenLocal, startNotesServer, type NotesServer, type NotesShell } from "./server.js";
import { NotesStore } from "./store.js";

/** A free port of the tests' range (the notes server listens by itself). */
async function freePort(): Promise<number> {
  const s = createServer();
  const port = await listenInStudioRange(s);
  await new Promise((done) => s.close(done));
  return port;
}

let server: NotesServer | undefined;
let home = "";
afterEach(async () => {
  await server?.close();
  server = undefined;
  if (home) removeTempDir(home);
  home = "";
});

describe("the port the system picks (R4-36)", () => {
  /** A server the system gives these ports, one after the other. */
  const given = (...ports: number[]) => {
    const asked: number[] = [];
    const s = { once: () => s, off: () => s, address: () => ({ port: ports[asked.length - 1] }), listen: (port: number, _host: string, ok: () => void) => (asked.push(port), ok(), s), close: (done: () => void) => (done(), s) };
    return { asked, server: s as unknown as Parameters<typeof listenLocal>[0] };
  };
  it("another one when Chromium would refuse it; a port asked for by number stays", async () => {
    expect([...BAD_PORTS]).toEqual([...FETCH_BAD_PORTS]);
    const picked = given(1719, 6000, 8123);
    expect(await listenLocal(picked.server)).toBe(8123);
    expect(picked.asked).toEqual([0, 0, 0]);
    const asked = given(6000);
    expect(await listenLocal(asked.server, 6000)).toBe(6000);
    expect(asked.asked).toEqual([6000]);
  });
});

describe("the windows' event socket", () => {
  // R4-36 (2026-12-09): 待办 stayed at 同步中 for 10 s when 已同步 was told between its first read and its socket.
  it("a window whose socket opens after something was told gets it as it is now; nothing it has already seen", async () => {
    home = mkdtempSync(join(tmpdir(), "amo-notes-server-test-"));
    const store = new NotesStore(home);
    let status: TodoView["status"] = "syncing";
    const view = () => ({ status }) as TodoView;
    server = await startNotesServer({ store, shell: { todo: { view } } as unknown as NotesShell, uiDir: home, port: await freePort() });
    const { url, token } = server;
    const read = async () => ((await (await fetch(`${url}/api/state`, { headers: { authorization: `Bearer ${token}` } })).json()) as { eventSeq: number }).eventSeq;
    /** What a window opening its socket with `since` is sent, up to the next thing told. */
    const open = async (since: number) => {
      const got: Array<{ type: string; todo?: TodoView }> = [];
      const ws = new WebSocket(`${url.replace("http", "ws")}/api/events?token=${token}&since=${since}`);
      const end = new Promise<void>((done) => ws.on("message", (m) => (got.push(JSON.parse(String(m)) as { type: string }), got.at(-1)!.todo?.status === "off" && done())));
      await new Promise((ok, fail) => ws.once("open", ok).once("error", fail));
      server!.announceTodo({ status: "off" } as TodoView);
      await end;
      ws.close();
      return got.slice(0, -1);
    };

    const before = await read();
    server.announceTodo(view());
    status = "synced";
    server.announceTodo(view());
    expect(await open(before)).toMatchObject([{ type: "todo.updated", todo: { status: "synced" } }]);
    expect(await open(await read())).toEqual([]);
    const pad = await read();
    server.announce();
    expect(await open(pad)).toMatchObject([{ type: "scratchpad.updated" }]);
  });
});
