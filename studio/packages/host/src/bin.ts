import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { StartHostOptions } from "./host-process.js";
import { logStalls } from "./core/stalls.js";
import { watchStalls } from "./stall-watch.js";
import { HOST_START_FAILED, HOST_START_STEP, HOST_START_STEP_LABELS, type HostStartFailedMessage, type HostStartStep, type HostStartStepMessage } from "@amo-studio/protocol";

// Command-line entry: `node packages/host/dist/bin.js`. The Electron shell starts it the same way (S1-08).
// Env: AMO_STUDIO_DATA_DIR (default studio/.data), AMO_STUDIO_PORT (default 47900), AMO_STUDIO_UI_DIR,
// AMO_STUDIO_DEV_ORIGIN (allowed CORS origin for the Vite dev server), AMO_STUDIO_VERSION (the Studio that starts it,
// for /api/health; "dev" when not given).
// Test-only: AMO_STUDIO_TEST_PROVIDER_URL (+ AMO_STUDIO_TEST_CATALOG, AMO_STUDIO_TEST_CODEX_HOME) replaces every model
// profile with one mock profile, so end-to-end tests never reach a real model or the user's Codex home;
// AMO_STUDIO_TEST_CLAUDE_URL adds a Claude profile routed to the mock Anthropic API; AMO_STUDIO_TEST_DSH_AGENT (a
// script) adds a DSH profile whose sessions run that scripted ACP agent instead of a DSH clone; AMO_STUDIO_TEST_AGY_AGENT
// (testkit's fake-agy-agent.js) adds the Gemini profile (still behind its 测试功能) running that one instead of agy.

const studioRoot = resolve(fileURLToPath(import.meta.url), "..", "..", "..", "..");
const dataDir = process.env.AMO_STUDIO_DATA_DIR ?? join(studioRoot, ".data");
const version = process.env.AMO_STUDIO_VERSION || "dev";

const OFFLINE = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };

/** The modules the test profiles use, loaded with the rest of the Host (after the 「载入后台程序」 step went out). */
interface TestModules {
  StaticCredentialReader: typeof import("./runtime/credentials.js").StaticCredentialReader;
  resolveNode: typeof import("./runtime/dsh/install.js").resolveNode;
  probe: typeof import("./runtime/claude/probe.js");
}

function testModelOptions({ StaticCredentialReader, resolveNode, probe }: TestModules): Partial<StartHostOptions> {
  const url = process.env.AMO_STUDIO_TEST_PROVIDER_URL;
  if (!url) return {};
  // Asking Claude Code for its models against the mock API only times out, so the mock profiles list their own.
  const MOCK_CLAUDE_MODELS = ["mock-claude", "mock-claude-b"].map((id) => ({ id, label: id, efforts: ["low", "medium", "high", "xhigh", "max"], ...(id === "mock-claude" ? { isDefault: true, fast: { tier: probe.CLAUDE_FAST_TIER, description: probe.CLAUDE_FAST_NOTE } } : {}) }));
  const claudeUrl = process.env.AMO_STUDIO_TEST_CLAUDE_URL;
  const dshAgent = process.env.AMO_STUDIO_TEST_DSH_AGENT;
  const agyAgent = process.env.AMO_STUDIO_TEST_AGY_AGENT;
  // Under Electron the Host's own executable is Electron: the agent runs on the system's Node, as DSH would.
  const node = dshAgent || agyAgent ? resolveNode() : null;
  return {
    profiles: [
      { id: "codex-mock", label: "Mock 模型", runtime: "codex", provider: "amo-mock", model: "mock-model", credentialId: "mock" },
      ...(claudeUrl
        ? [
            { id: "claude-mock", label: "Mock Claude", runtime: "claude" as const, provider: "mock", model: "mock-claude", credentialId: "mock" },
            // Like the Claude subscription: a token saved in 设置 → 模型凭据 (kept in memory here), sent to the mock.
            { id: "claude-subscription", label: "Claude", runtime: "claude" as const, provider: "mock-oauth", model: "mock-claude", credentialId: "claude-subscription" },
          ]
        : []),
      ...(dshAgent ? [{ id: "dsh-mock", label: "Mock DSH", runtime: "dsh" as const, provider: "deepseek-official", model: null, credentialId: "mock" }] : []),
      ...(agyAgent ? [{ id: "agy-gemini", label: "Gemini", runtime: "agy" as const, provider: "google", model: null }] : []),
    ],
    ...(dshAgent && node ? { dshAgent: { command: node, args: [dshAgent] } } : {}),
    ...(agyAgent && node ? { agyAgent: { command: node, args: [agyAgent] }, agyEnv: { ...process.env, FAKE_AGY_HOME: join(dataDir, "fake-agy") }, agyGeminiDir: join(dataDir, "fake-agy") } : {}),
    // Gemini 多账号: added accounts' folders in the test's data folder, never the person's ~/.gemini-accounts.
    agyAccountsDir: join(dataDir, "agy-accounts"),
    // Claude 多账号: added accounts' dirs in the test's data folder, never the person's ~/.claude-accounts.
    claudeAccountsDir: join(dataDir, "claude-accounts"),
    // MCP 设置: the "person's" MCP servers from a file of the test's own, never the real ~/.claude.json.
    claudeConfigFile: process.env.AMO_STUDIO_TEST_CLAUDE_CONFIG ?? join(dataDir, "test-claude.json"),
    // Off the network (2026-10-27): Studio's real sessions fetch the CLI's feature flags; tests must not.
    ...(claudeUrl
      ? {
          claudeProviders: {
            mock: { baseUrl: claudeUrl, models: MOCK_CLAUDE_MODELS, env: OFFLINE },
            "mock-oauth": { baseUrl: claudeUrl, auth: "oauth" as const, models: MOCK_CLAUDE_MODELS, env: OFFLINE },
          },
        }
      : {}),
    providers: {
      "amo-mock": {
        name: "Mock",
        baseUrl: url,
        wireApi: "responses",
        envKey: "AMO_MOCK_API_KEY",
        ...(process.env.AMO_STUDIO_TEST_CATALOG ? { catalog: process.env.AMO_STUDIO_TEST_CATALOG } : {}),
      },
    },
    credentials: new StaticCredentialReader({ mock: "mock-key" }),
    ...(process.env.AMO_STUDIO_TEST_CODEX_HOME ? { codexEnv: { CODEX_HOME: process.env.AMO_STUDIO_TEST_CODEX_HOME } } : {}),
  };
}

// Written to host.log by the shell (not a terminal): every line starts with the local time, so it can be matched with
// logs/resize-trace.log and the conversations (2026-10-15).
if (!process.stdout.isTTY) {
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream) as (chunk: unknown, ...rest: unknown[]) => boolean;
    let lineStart = true;
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (typeof chunk !== "string") return write(chunk, ...rest);
      const stamp = `${new Date().toLocaleString("sv-SE")} `;
      const text = (lineStart ? stamp : "") + chunk.replace(/\n(?=.)/g, `\n${stamp}`);
      lineStart = chunk.endsWith("\n");
      return write(text, ...rest);
    }) as typeof stream.write;
  }
}

// A failure no request catches (a timer, a promise nobody awaited) would otherwise end the process, and every session
// with it. Log it with its stack, tell the windows, and keep serving.
let reportTo: ((err: unknown) => void) | null = null;
let running = () => "starting";
const survive = (what: string) => (err: unknown) => {
  console.error(`[${new Date().toISOString()}] ${what}; the Host keeps running:`, err);
  reportTo?.(err);
};
process.on("uncaughtException", survive("uncaught exception"));
process.on("unhandledRejection", survive("unhandled promise rejection"));

// Stalls of the Host's event loop: every window waits on it meanwhile (2026-10-21, "it has felt slow these ten minutes").
if (process.env.AMO_STUDIO_TEST !== "1") {
  // Once it goes on: how long, and what the Host was at (R4-17, core/stalls.ts).
  logStalls((line) => console.log(line), () => running());
  // One still held says where it is from another thread (R4-11, 2026-12-08: a Host that never went on left no line).
  setInterval(watchStalls(), 100).unref();
}

// Each step of the start, into host.log with the time since the process began, and to the shell's 启动窗口 (R3-11,
// 2026-12-04: a colleague's Studio 0.9.110 was killed at the shell's 20 s with nothing in host.log, so where it was
// slow was never seen). Without an IPC channel (a Host started by hand) only the log.
const began = performance.now();
const since = () => `${((performance.now() - began) / 1000).toFixed(2)} s`;
// Tests (AMO_STUDIO_TEST_HOLD_START=<step>:<ms>): that step holds the event loop, as a slow one did on a colleague's
// machine, so the 启动窗口 can be seen staying on it.
const [holdStep, holdMs] = (process.env.AMO_STUDIO_TEST_HOLD_START ?? "").split(":");
const reportStep = (step: HostStartStep): void => {
  console.log(`Host start: ${HOST_START_STEP_LABELS[step]} (${step}, +${since()})`);
  try {
    process.send?.({ type: HOST_START_STEP, step } satisfies HostStartStepMessage);
  } catch {
    // The shell is gone or never listened: the log has it.
  }
  if (step === holdStep && Number(holdMs) > 0) setImmediate(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(holdMs)));
};
console.log(`AMO Studio Host ${version} starting (pid ${process.pid}, Node ${process.versions.node}, data: ${dataDir})`);
reportStep("load");
// Everything else is loaded only now (it is most of the start in a fresh program folder: hundreds of files, scanned by
// antivirus the first time), so 「载入后台程序」 is on screen meanwhile.
const [{ HostAlreadyRunningError, startHost }, { StaticCredentialReader }, { resolveNode }, { RecordingTerminalLauncher }, { StoreTooNewError }, probe, { PortInUseError }, { StoreUpgradeError }] = await Promise.all([
  import("./host-process.js"),
  import("./runtime/credentials.js"),
  import("./runtime/dsh/install.js"),
  import("./terminal/launcher.js"),
  import("./store/store.js"),
  import("./runtime/claude/probe.js"),
  import("./net.js"),
  import("./store/backup.js"),
]);

try {
  const host = await startHost({
    dataDir,
    ...(process.env.AMO_STUDIO_PORT ? { port: Number(process.env.AMO_STUDIO_PORT) } : {}),
    ...(process.env.AMO_STUDIO_UI_DIR ? { uiDir: process.env.AMO_STUDIO_UI_DIR } : {}),
    ...(process.env.AMO_STUDIO_DEV_ORIGIN ? { allowedOrigins: [process.env.AMO_STUDIO_DEV_ORIGIN] } : {}),
    ...testModelOptions({ StaticCredentialReader, resolveNode, probe }),
    version,
    onStep: reportStep,
    // POST /api/shutdown (完全退出, 重启 Studio) stopped it: the process ends too.
    exit: () => process.exit(0),
    // Test runs never open terminal windows (LOOP_RULES red line 7); launches are only recorded.
    ...(process.env.AMO_STUDIO_TEST === "1" ? { launcher: new RecordingTerminalLauncher() } : {}),
    // The AMO platform's login and device in %APPDATA%\AMO (AMO_HOME moves it; e2e runs set it): for 远程 (2026-10-29),
    // 会话里用中转 and the 问题页 (core/teamlink.ts, 2026-11-05).
    teamLink: {},
    remote: {},
  });
  console.log(`AMO Studio Host ${version} listening on ${host.info.url} (data: ${dataDir}; started in ${since()})`);
  reportTo = (err) => host.service.reportError(err);
  running = () => `${host.service.store.listSessions().filter((s) => s.status === "running").length} running`;
  const stop = (keepServers: boolean) => {
    void host.shutdown({ keepServers }).then(() => process.exit(0));
  };
  process.on("SIGINT", () => stop(false));
  process.on("SIGTERM", () => stop(false));
  // Over an IPC channel the shell can ask for a plain shutdown or a restart that keeps app-servers (and sessions) alive.
  process.on("message", (msg) => {
    if (msg === "shutdown") stop(false);
    if (msg === "restart") stop(true);
  });
} catch (err) {
  if (err instanceof HostAlreadyRunningError) {
    console.error(err.message);
    process.exit(3);
  }
  if (err instanceof StoreTooNewError) {
    console.error(err.message);
    // The shell shows this message as it is (host-link.ts), not only host.log; exit once it went out (2026-10-28).
    if (process.send) process.send({ type: HOST_START_FAILED, message: err.message } satisfies HostStartFailedMessage, () => process.exit(4));
    else process.exit(4);
  } else if (err instanceof StoreUpgradeError) {
    // The data was not upgraded (no backup could be made, or a migration failed; R3-25, 2026-12-07): why, in the 启动窗口.
    console.error(err);
    if (process.send) process.send({ type: HOST_START_FAILED, message: err.message } satisfies HostStartFailedMessage, () => process.exit(6));
    else process.exit(6);
  } else if (err instanceof PortInUseError) {
    // Its port taken (R3-23, 2026-12-06): said in the 启动窗口 with its 重试 / 打开记录 / 退出, not a Host left running
    // on no port while the shell waits for it.
    const message = `Studio 的后台没能启动：${err.message}。关掉那个程序后点「重试」。`;
    console.error(message);
    if (process.send) process.send({ type: HOST_START_FAILED, message } satisfies HostStartFailedMessage, () => process.exit(5));
    else process.exit(5);
  } else {
    console.error(err);
    process.exit(1);
  }
}
