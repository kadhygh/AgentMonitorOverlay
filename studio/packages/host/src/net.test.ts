import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { listenInStudioRange, listeningPid, listenOnPort, PortInUseError, portHolder } from "./net.js";

// The Host's own port taken (R3-23, 2026-12-06): tried again a moment (a Host just stopped may still hold it), then said
// with the program holding it — before, the listen's error went uncaught and the Host stayed up on no port.
describe("listening on the Host's fixed port", () => {
  const servers: Server[] = [];
  const server = () => {
    const s = createServer();
    servers.push(s);
    return s;
  };
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => (s.listening ? s.close(() => r()) : r()))));
  });

  it("listens when the port is free", async () => {
    const probe = server();
    const port = await listenInStudioRange(probe);
    await new Promise<void>((r) => probe.close(() => r()));
    const s = server();
    await listenOnPort(s, port, { waitMs: 0 });
    expect(s.listening).toBe(true);
  });

  it("taken for good: PortInUseError after the wait, naming the program that holds it", async () => {
    const holder = server();
    const port = await listenInStudioRange(holder);
    const started = Date.now();
    const err = await listenOnPort(server(), port, { waitMs: 300, stepMs: 50, holderOf: async () => "node.exe，进程 4242" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PortInUseError);
    expect((err as PortInUseError).message).toBe(`端口 ${port} 被别的程序占用（node.exe，进程 4242）`);
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);
    // Not found: said without it.
    const bare = await listenOnPort(server(), port, { waitMs: 0, holderOf: async () => null }).catch((e: unknown) => e);
    expect((bare as PortInUseError).message).toBe(`端口 ${port} 被别的程序占用`);
  });

  it("let go meanwhile (a Host just stopped): listens once it is free, within the wait", async () => {
    const holder = server();
    const port = await listenInStudioRange(holder);
    setTimeout(() => holder.close(), 200);
    const s = server();
    await listenOnPort(s, port, { waitMs: 2000, stepMs: 50, holderOf: async () => null });
    expect(s.listening).toBe(true);
  });

  it("finds the pid listening on a port in netstat's lines (any local address, not a connection to it)", () => {
    const netstat = [
      "",
      "活动连接",
      "",
      "  协议  本地地址          外部地址        状态           PID",
      "  TCP    127.0.0.1:52000        127.0.0.1:47900        ESTABLISHED     111",
      "  TCP    127.0.0.1:47900        127.0.0.1:52000        TIME_WAIT       0",
      "  TCP    127.0.0.1:47900        0.0.0.0:0              LISTENING       4242",
      "  TCP    [::]:47911             [::]:0                 LISTENING       77",
    ].join("\r\n");
    expect(listeningPid(netstat, 47900)).toBe(4242);
    expect(listeningPid(netstat, 47911)).toBe(77);
    expect(listeningPid(netstat, 47901)).toBeNull();
    expect(listeningPid(netstat, 52000)).toBeNull();
  });

  it.runIf(process.platform === "win32")("names this process when it holds the port (netstat, tasklist)", async () => {
    const port = await listenInStudioRange(server());
    expect(await portHolder(port)).toMatch(new RegExp(`^node\\.exe，进程 ${process.pid}$`, "i"));
  });
});
