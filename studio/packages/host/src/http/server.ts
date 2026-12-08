import { createReadStream } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { pipeline } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { HostEvent } from "@amo-studio/protocol";
import { HostError, type HostService } from "../service.js";
import { handleMcpRequest } from "../mcp/amo-mcp.js";
import { listenInStudioRange, listenOnPort } from "../net.js";
import { FEATURES } from "../features/index.js";
import { isRemoteCopy, sessionMoving } from "../core/shared.js";
import { step } from "../core/stalls.js";
import { callerOf, type Credentials } from "./caller.js";
import { createDispatcher, failed, isApi, mayCall, unauthorized, type Dispatcher, type HostReply, type RouteHandler } from "./dispatch.js";
import { JsonReply, route, obj, type Route } from "./route.js";

export type { RouteContext } from "./route.js";
export { NOT_MATCHED, type RouteHandler } from "./dispatch.js";
import type { McpIdentities } from "../mcp/identity.js";

// Host API over HTTP (REST) and WebSocket (events). Binds 127.0.0.1 only; every /api call needs the host token
// (Authorization: Bearer for REST, ?token= for the event socket since browsers cannot set WS headers).
// This is the HTTP side only (plans/callers.md, 2026-12-08): read the request, tell who is calling (caller.ts), write back
// what dispatch.ts answers. Two things cannot go through that, as they need the connection itself: /mcp (the MCP SDK's
// transport reads the request and writes the response) and the event socket. They tell their caller the same way.

export interface HostServerOptions {
  service: HostService;
  token: string;
  /** Opens /mcp only (given to agent processes, which must not reach the writable REST API). */
  mcpToken?: string;
  /** Maps the per-thread session header on /mcp back to a session (stage 5 writes). */
  mcpIdentities?: McpIdentities;
  port?: number;
  /** Built UI to serve at / (same origin as the API, so no CORS in production). */
  uiDir?: string;
  /** Extra origins allowed to call the API, e.g. the Vite dev server. */
  allowedOrigins?: readonly string[];
  /** Extra routes, e.g. terminal attach (S1-07b). Return undefined to fall through. */
  extraRoutes?: RouteHandler[];
  /** Studio's version, for /api/health (the shell passes its own; "dev" when started from the sources). */
  version?: string;
  /**
   * POST /api/shutdown was accepted (2026-10-29: the tray's 完全退出, the platform's 重启 Studio): stop the Host. Called
   * once, just after the answer went out. Without it there is no such route.
   */
  onShutdown?: (running: number) => void;
}

export interface HostServer {
  port: number;
  url: string;
  /** The same answers without the port: who calls it has told who is asking (caller.ts). */
  dispatch: Dispatcher["dispatch"];
  close(): Promise<void>;
}

export async function startHostServer(options: HostServerOptions): Promise<HostServer> {
  const { service } = options;

  // A remote task's copies (runtime "remote") run on the other computer: stopping this Host cuts none of them, so they
  // do not hold back 完全退出 or the platform's 重启 Studio (2026-10-29).
  const runningCount = () => service.store.listSessions().filter((s) => !isRemoteCopy(s) && sessionMoving(s)).length;
  let shuttingDown = false;
  const routes: Route[] = [
    route("GET /api/state", () => service.snapshot()),
    // The shell's keepalive asks this (2026-10-27): it answers at once, without building the whole state. 2026-10-28: also
    // without the token, with how many sessions are at work (counted as the board's 进行中, sessionMoving), so the AMO
    // platform can ask before it updates Studio. A number only: no titles or other content. 2026-10-29: and the version
    // of the Studio that started it, so the platform can tell a Host older than the Studio it has installed.
    route("GET /api/health", () => ({ ok: true, pid: process.pid, running: runningCount(), version: options.version ?? "dev" }), { open: true }),
    // 完全退出 / 重启 Studio (2026-10-29): stops the Host, with the token (POST is never open). Sessions at work are not cut
    // unless the caller says so ({ interrupt: true }, after asking the person): otherwise 409 with how many there are.
    // The platform never sends it (AGENTS.md, constraint 6).
    ...(options.onShutdown
      ? [
          route("POST /api/shutdown", (ctx) => {
            const running = runningCount();
            if (running > 0 && obj(ctx.body).interrupt !== true) return new JsonReply(409, { ok: false, running, error: { code: "conflict", message: `${running} 个会话正在进行，没有关闭后台` } });
            if (!shuttingDown) {
              shuttingDown = true;
              // After the answer has gone out: stopping closes every connection.
              setTimeout(() => options.onShutdown!(running), 100);
            }
            return { ok: true, running };
          }),
        ]
      : []),
    ...FEATURES.flatMap((f) => f.routes(service)),
  ];

  const { find, dispatch } = createDispatcher({ service, routes, uiDir: options.uiDir, extraRoutes: options.extraRoutes });
  const tellCaller = (given: Credentials) => callerOf(given, { host: options.token, mcp: options.mcpToken });

  const allowed = new Set(options.allowedOrigins ?? []);
  const cors = (req: IncomingMessage, res: ServerResponse) => {
    const origin = req.headers.origin;
    if (origin && allowed.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      res.setHeader("Vary", "Origin");
    }
  };

  const readBody = (req: IncomingMessage) =>
    new Promise<unknown>((resolveBody, reject) => {
      let data = "";
      req.setEncoding("utf8");
      req.on("data", (c: string) => {
        data += c;
        if (data.length > 1_000_000) reject(new HostError("bad_request", "body too large"));
      });
      req.on("end", () => {
        if (!data) return resolveBody(undefined);
        try {
          resolveBody(JSON.parse(data));
        } catch {
          reject(new HostError("bad_request", "invalid JSON"));
        }
      });
      req.on("error", reject);
    });

  const readRaw = (req: IncomingMessage, max: number) =>
    new Promise<Buffer>((resolveBody, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > max) {
          reject(new HostError("bad_request", `file too large (at most ${Math.round(max / 1024 / 1024)} MB)`));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => resolveBody(Buffer.concat(chunks)));
      req.on("error", reject);
    });

  const write = (res: ServerResponse, reply: HostReply) => {
    res.writeHead(reply.status, reply.headers);
    if (!("file" in reply)) return void res.end(reply.text);
    // A remote task's copy (at most 20 MB) is read whole: a stream to a picture the page no longer shows was seen to
    // stay open, holding the file, so archiving the copy could not delete its folder (2026-10-29).
    if (reply.whole) {
      readFile(reply.file).then(
        (data) => res.end(data),
        () => res.destroy(),
      );
      return;
    }
    // pipeline, not pipe: a request given up halfway (a picture replaced before it loaded) closes the file too, so a
    // folder of fetched files can be removed (远程 step 3, 2026-10-29).
    pipeline(createReadStream(reply.file), res, () => undefined);
  };

  const take = async (req: IncomingMessage, res: ServerResponse): Promise<unknown> => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    cors(req, res);
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    const method = req.method ?? "GET";
    const { pathname: path, searchParams: query } = url;
    const { authorization } = req.headers;
    if (path === "/mcp") {
      const caller = tellCaller({ authorization });
      if (caller?.kind !== "session" && caller?.kind !== "local") return write(res, unauthorized());
      return await handleMcpRequest(service, req, res, method === "POST" ? await readBody(req) : undefined, options.mcpIdentities);
    }
    // The UI's files: for anyone.
    if (!isApi(path)) return write(res, await dispatch({ method, path, query }, null));
    const route = find(method, path)?.route;
    // An <img> cannot send a header: routes that allow it take the token from the query (GET only).
    const caller = tellCaller({ authorization, query: route?.queryToken && method === "GET" ? query.get("token") : null });
    // Refused before any of the body is read.
    if (!mayCall(caller, route)) return write(res, unauthorized());
    const body = method === "GET" || method === "DELETE" ? undefined : route?.rawBody ? await readRaw(req, route.rawBody) : await readBody(req);
    return write(res, await dispatch({ method, path, query, body }, caller));
  };
  // Whatever goes wrong is answered (a body that is not JSON, an address with a broken % escape, a header that cannot be
  // sent): a request nobody answers would hang.
  const server: Server = createServer((req, res) => {
    take(req, res).catch((err: unknown) => {
      if (!res.headersSent) write(res, failed(err));
      else if (!res.writableEnded) res.destroy();
    });
  });

  // Event stream: backlog after ?since=, then live events.
  const wss = new WebSocketServer({ noServer: true });
  const sockets = new Set<WebSocket>();
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const origin = req.headers.origin;
    const originOk = !origin || allowed.has(origin) || origin === `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    if (url.pathname !== "/api/events" || tellCaller({ query: url.searchParams.get("token") })?.kind !== "local" || !originOk) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws);
      service.liveWindows++;
      ws.on("close", () => {
        sockets.delete(ws);
        service.liveWindows--;
      });
      const since = Number(url.searchParams.get("since") ?? 0) || 0;
      let cursor = since;
      step("events a window missed", () => {
        for (;;) {
          const batch = service.store.listEvents(cursor, 1000);
          for (const e of batch) ws.send(JSON.stringify(e));
          if (batch.length < 1000) break;
          cursor = batch.at(-1)!.seq;
        }
      });
    });
  });
  const broadcast = (e: HostEvent) => {
    const payload = JSON.stringify(e);
    for (const ws of sockets) if (ws.readyState === ws.OPEN) ws.send(payload);
  };
  service.on("event", broadcast);

  // Port 0 (tests, e2e): a free port in Studio's range, never an arbitrary one (red line 6).
  // A fixed one taken: tried again a moment, then PortInUseError (R3-23), which the Host says and exits on.
  if (options.port) await listenOnPort(server, options.port);
  else await listenInStudioRange(server);
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    dispatch,
    close: () =>
      new Promise<void>((r) => {
        service.off("event", broadcast);
        for (const ws of sockets) ws.terminate();
        wss.close();
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
