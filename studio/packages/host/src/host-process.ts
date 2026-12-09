import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pidAlive } from "@amo-studio/locate/processes";
import { clearHostLock, hostAnswers, lookAtHost, readHostLock, removeHostOwner, writeHostOwner } from "@amo-studio/locate/studio-host";
import { HOST_DEFAULT_PORT, inTurn, type HostStartStep, type ModelProfile, type PermissionRuleRef } from "@amo-studio/protocol";
import { startHostServer, type HostServer } from "./http/server.js";
import { CodexRuntime, type CodexServers } from "./runtime/codex/codex-runtime.js";
import { BUILTIN_CLAUDE_PROVIDERS, type ClaudeProviderDef } from "./runtime/claude/claude-env.js";
import { ClaudeRuntime } from "./runtime/claude/claude-runtime.js";
import { ClaudeAccounts } from "./runtime/claude/accounts.js";
import { CLAUDE_CODE_MISSING, findClaudeCode } from "./runtime/claude/executable.js";
import { DshRuntime } from "./runtime/dsh/dsh-runtime.js";
import type { FolderAccess } from "./runtime/dsh/folder-access.js";
import { dshUnavailable } from "./runtime/dsh/install.js";
import { AgyRuntime } from "./runtime/agy/agy-runtime.js";
import { AgyAccounts } from "./runtime/agy/accounts.js";
import { agyUnavailable } from "./runtime/agy/install.js";
import { localClaudeHome as localClaudeHomeOf } from "./runtime/claude/claude-login.js";
import { RuntimeRouter } from "./runtime/runtime.js";
import { personClaudeConfig } from "./features/mcp/local.js";
import type { McpLaunch } from "./runtime/mcp-launch.js";
import type { McpServerSpec } from "@amo-studio/protocol";
import { amoApprovalNote, amoInstructions, amoToolsFor, listedTools, type AmoTool } from "./mcp/tools.js";
import { amoToolsStale } from "./mcp/amo-mcp.js";
import { nextListing } from "./mcp/slim.js";
import { shellHelpEnv } from "./runtime/agent-env.js";
import { acpCarded, cardInstructions, threadLoaded } from "./core/role.js";
import { asksLeadFirst } from "./core/squads.js";
import { recordRole, roleCard, roleCardFor } from "./features/guide/role.js";
import { McpIdentities } from "./mcp/identity.js";
import { CodexServerManager } from "./runtime/codex/server-manager.js";
import { WindowsCredentialReader, type CredentialReader } from "./runtime/credentials.js";
import { AGY_PROFILE_ID, BUILTIN_BALANCES, BUILTIN_PROFILES, CODEX_PROVIDERS, type CodexProviderDef } from "./runtime/profiles.js";
import { experimentalEnabled, type ExperimentalFeature } from "@amo-studio/protocol";
import { EXPERIMENTAL_FEATURES_KEY } from "./core/shared.js";
import { ChannelRegistry } from "./runtime/channels.js";
import { HostService } from "./service.js";
import type { RemoteOptions } from "./features/remote/service.js";
import type { TeamLinkOptions } from "./core/teamlink.js";
import { backupBeforeUpgrade, migrationFailed, pendingUpgrade, pruneBackups } from "./store/backup.js";
import { Store } from "./store/store.js";
import { WindowsTerminalLauncher, type TerminalLauncher } from "./terminal/launcher.js";

// The resident Host: one per data dir, guarded by a lock file. It writes host.json (url, port, pid) so the Electron
// shell can find it, and keeps its API token in host-token (read by the shell, never logged).

export interface HostInfo {
  url: string;
  port: number;
  pid: number;
  startedAt: string;
}

export interface StartHostOptions {
  dataDir: string;
  port?: number;
  uiDir?: string;
  allowedOrigins?: readonly string[];
  profiles?: readonly ModelProfile[];
  credentials?: CredentialReader;
  /** Extra env for app-servers (tests: CODEX_HOME). */
  codexEnv?: Record<string, string>;
  providers?: Record<string, CodexProviderDef>;
  /** Tests: replace the real app-server manager. */
  servers?: CodexServers & { stopAll?: () => Promise<void>; detachAll?: () => void };
  launcher?: TerminalLauncher;
  /** Anthropic-compatible endpoints for Claude profiles (default: GLM). Tests point one at the mock. */
  claudeProviders?: Record<string, ClaudeProviderDef>;
  /** Variables Claude processes start from (default: process.env). */
  claudeBaseEnv?: NodeJS.ProcessEnv;
  /** The person's Claude Code config dir for the local login (default: their CLAUDE_CONFIG_DIR or ~/.claude). */
  localClaudeHome?: string;
  /** MCP 设置: the Claude Code config file whose MCP servers count as the person's (tests: a file of their own). */
  claudeConfigFile?: string;
  /** Where added Claude accounts' dirs go (default ~/.claude-accounts; tests their own folder). */
  claudeAccountsDir?: string;
  /** Tests: the ACP agent DSH sessions run (a fake one) instead of the DSH clone set in 设置 → 模型. */
  dshAgent?: { command: string; args: readonly string[] };
  /** Variables DSH processes start from (default: process.env). */
  dshEnv?: NodeJS.ProcessEnv;
  /** Tests: what reads and fixes a DSH session's folder permissions (folder-access.ts); null for none. */
  dshFolderAccess?: FolderAccess | null;
  /** Tests: the wait between a set-up folder's scans after write turns. */
  dshFolderScanMs?: number;
  /** Tests: how long a turn DSH runs by itself waits after its last reply, and after anything else, to end. */
  dshAutoQuietMs?: number;
  /** Tests: how long 停止 waits on a runtime before Studio stops waiting (default STOP_GRACE_MS; Codex and DSH). */
  stopGraceMs?: number;
  dshAutoStallMs?: number;
  /** Tests: the ACP agent Gemini (agy) sessions run (a fake one) instead of the agy found on this computer. */
  agyAgent?: { command: string; args: readonly string[]; version?: string };
  /** Variables agy processes start from (default: process.env). */
  agyEnv?: NodeJS.ProcessEnv;
  /** Gemini 多账号: where added accounts' folders go (default ~/.gemini-accounts), and agy's own `.gemini` (default ~/.gemini). Tests: their own. */
  agyAccountsDir?: string;
  agyGeminiDir?: string;
  /** Tests: how often agy's files are read for a background workflow's agents (runtime/agy/workflow-agents.ts). */
  agyAgentsPollMs?: number;
  /**
   * 远程 (2026-10-29): connect to the team server as this computer's device with the AMO platform's login. Studio's
   * Host (bin.ts) turns it on; the Reviewer and tests that start a Host leave it off, so they never reach a server.
   */
  remote?: RemoteOptions;
  /**
   * The AMO platform's login and this computer's device (core/teamlink.ts, 2026-11-05): read for 远程, 会话里用中转 and
   * the 问题页. Studio's Host (bin.ts) turns it on, and with it 中转's watch for replies — no longer only with 远程.
   */
  teamLink?: TeamLinkOptions;
  /** Studio's version, for /api/health (bin.ts: AMO_STUDIO_VERSION from the shell, else "dev"). */
  version?: string;
  /**
   * Each step of the start as it begins (R3-11, 2026-12-04): bin.ts writes it to host.log and tells the shell, whose
   * 启动窗口 shows it. After each the Host yields once, so the message goes out before a step that holds the loop.
   */
  onStep?: (step: HostStartStep) => void;
  /**
   * After POST /api/shutdown has stopped this Host (2026-10-29): bin.ts ends the process. The route is there either way;
   * without this the Host only stops (tests).
   */
  exit?: () => void;
}

export interface RunningHost {
  info: HostInfo;
  token: string;
  service: HostService;
  /** `keepServers`: leave app-servers running so a restarted Host can adopt them (sessions keep going). */
  shutdown(options?: { keepServers?: boolean }): Promise<void>;
}

export class HostAlreadyRunningError extends Error {
  constructor(readonly info: HostInfo | null) {
    super(`AMO Studio Host is already running${info ? ` at ${info.url} (pid ${info.pid})` : ""}`);
    this.name = "HostAlreadyRunningError";
  }
}

/** Host events kept in the log (a window catching up needs only the newest). */
const EVENTS_KEPT = 5000;

export const hostPaths = (dataDir: string) => ({
  lock: join(dataDir, "host.lock"),
  info: join(dataDir, "host.json"),
  token: join(dataDir, "host-token"),
  mcpToken: join(dataDir, "mcp-token"),
  /** Written when POST /api/shutdown stops the Host ({ pid, reason, at }): the shell sees it was asked to, not a crash. */
  exit: join(dataDir, "host-exit.json"),
  db: join(dataDir, "studio.db"),
  codex: join(dataDir, "codex"),
  claudeHome: join(dataDir, "claude-home"),
  dsh: join(dataDir, "dsh"),
  agy: join(dataDir, "agy"),
});

export function readHostInfo(dataDir: string): HostInfo | null {
  try {
    return JSON.parse(readFileSync(hostPaths(dataDir).info, "utf8")) as HostInfo;
  } catch {
    return null;
  }
}

/**
 * Takes the lock, clearing it when the owner is gone — its pid not running, or another program's by now (R4-11,
 * 2026-12-08: Windows gives pids out again, and a crashed Host's data dir then said 「already running」 for good). Not
 * certain: it counts as running. Returns a release function.
 */
async function acquireLock(dataDir: string, version: string): Promise<() => void> {
  const { lock } = hostPaths(dataDir);
  let cleared = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lock, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const judged = readHostLock(dataDir);
      if (judged && pidAlive(judged.pid)) {
        // Answering is enough (Windows is asked only about one that does not).
        if (await hostAnswers(dataDir, 1500)) throw new HostAlreadyRunningError(readHostInfo(dataDir));
        const look = await lookAtHost(dataDir);
        if (look.kind === "running" || look.kind === "unsure") throw new HostAlreadyRunningError(readHostInfo(dataDir));
        if (look.kind === "foreign") console.log(`host.lock names pid ${judged.pid}, now another program (${look.name ?? "?"}): the Host that wrote it is gone, taking over`);
      }
      if (judged ? !clearHostLock(dataDir, judged) : (rmSync(lock, { force: true }), false)) throw new HostAlreadyRunningError(readHostInfo(dataDir));
      cleared = true;
      continue;
    }
    // Two Hosts started at once may both have found the old lock stale, the second clearing the first one's new lock:
    // only the one still named in it goes on.
    if (cleared) {
      await new Promise((r) => setTimeout(r, 200));
      if (readHostLock(dataDir)?.pid !== process.pid) throw new HostAlreadyRunningError(readHostInfo(dataDir));
    }
    writeHostOwner(dataDir, version);
    return () => {
      if (readHostLock(dataDir)?.pid !== process.pid) return;
      removeHostOwner(dataDir);
      rmSync(lock, { force: true });
    };
  }
  throw new HostAlreadyRunningError(readHostInfo(dataDir));
}

function loadOrCreateToken(file: string): string {
  if (existsSync(file)) {
    const token = readFileSync(file, "utf8").trim();
    if (token) return token;
  }
  const token = randomBytes(32).toString("hex");
  writeFileSync(file, token, { mode: 0o600 });
  return token;
}

export async function startHost(options: StartHostOptions): Promise<RunningHost> {
  mkdirSync(options.dataDir, { recursive: true });
  const paths = hostPaths(options.dataDir);
  const release = await acquireLock(options.dataDir, options.version ?? "dev");
  let store: Store | undefined;
  let http: HostServer | undefined;
  let manager: CodexServerManager | undefined;
  let claude: ClaudeRuntime | undefined;
  let dsh: DshRuntime | undefined;
  let agy: AgyRuntime | undefined;
  const step = async (s: HostStartStep): Promise<void> => {
    if (!options.onStep) return;
    options.onStep(s);
    await new Promise((r) => setImmediate(r));
  };
  try {
    await step("database");
    // An earlier Host's 「asked to stop」 mark: this one has not been asked.
    rmSync(paths.exit, { force: true });
    const token = loadOrCreateToken(paths.token);
    // Agents get a token that opens the read-only MCP only, never the writable REST API.
    const mcpToken = loadOrCreateToken(paths.mcpToken);
    let mcp: { url: string; token: string } | null = null;
    /** The RunningHost returned below, for POST /api/shutdown (the server is made before it). */
    let self: RunningHost | null = null;
    // Data an older Studio left is copied before it is migrated (R3-25, 2026-12-07); no copy, no migration.
    const upgrade = pendingUpgrade(paths.db);
    if (upgrade) {
      await step("upgrade");
      const made = await backupBeforeUpgrade(paths.db, { version: options.version ?? "dev" });
      console.log(`data backed up before its upgrade (database version ${made.from} → ${made.to}): ${made.file}, ${Math.round(made.bytes / 1024 / 1024)} MB, ${(made.ms / 1000).toFixed(1)} s`);
      const began = performance.now();
      try {
        store = new Store(paths.db);
      } catch (err) {
        throw migrationFailed(err, made);
      }
      console.log(`data upgraded in ${((performance.now() - began) / 1000).toFixed(1)} s`);
    } else store = new Store(paths.db);
    pruneBackups(paths.db);
    const liveKv = store;
    // The event log only serves windows catching up: its newest part is kept, now and every hour (2026-10-20).
    store.pruneEvents(EVENTS_KEPT);
    const pruneStore = store;
    const pruning = setInterval(() => pruneStore.pruneEvents(EVENTS_KEPT), 60 * 60_000);
    pruning.unref();
    await step("credentials");
    // One reader for everything, so a token saved in 设置 is what the next Claude session reads.
    const credentials = options.credentials ?? new WindowsCredentialReader();
    // All saved keys in one run that does not hold up the event loop, before anything reads one.
    if (credentials instanceof WindowsCredentialReader) await credentials.preload();
    await step("channels");
    // The built-in profiles plus the person's own channels (设置 → 模型). The list and the provider tables are changed
    // in place when a channel is added or edited, so every runtime below sees it at once.
    const channels = new ChannelRegistry({
      kv: store,
      credentials,
      builtins: options.profiles ?? BUILTIN_PROFILES,
      codexProviders: { ...(options.providers ?? CODEX_PROVIDERS) },
      claudeProviders: { ...(options.claudeProviders ?? BUILTIN_CLAUDE_PROVIDERS) },
      dshProviders: {},
      ...(options.profiles ? {} : { builtinBalance: BUILTIN_BALANCES }),
      // DSH sessions need a built clone (设置 → 模型), Claude sessions a Claude Code (the portable build ships none); until
      // then the profile stays out of the pickers.
      unavailable: (p) =>
        p.runtime === "dsh" && !options.dshAgent
          ? (dshUnavailable(liveKv) ?? undefined)
          : p.runtime === "claude" && !findClaudeCode()
            ? CLAUDE_CODE_MISSING
            : p.runtime === "agy" && !options.agyAgent
              ? (agyUnavailable(options.agyEnv) ?? undefined)
              : undefined,
      // Gemini (2026-11-24, plans/agy.md) only while its 测试功能 is on; 设置 turning it on or off refreshes the list.
      omit: (p) => p.id === AGY_PROFILE_ID && !experimentalEnabled(readExperimental(liveKv), "agy"),
    });
    const profiles = channels.profiles;
    await step("codex");
    manager = options.servers
      ? undefined
      : new CodexServerManager({
          dataDir: paths.codex,
          profiles,
          credentials,
          cwd: options.dataDir,
          ...(options.codexEnv ? { env: options.codexEnv } : {}),
          providers: channels.codexProviders,
          mcp: () => mcp,
          // MCP 设置: Studio's servers that are on, when a server starts (not passed to running ones).
          extraMcp: (): Record<string, McpServerSpec> => service.mcp.codexServers(),
          // 命令行适配 (设置 → 功能): a server started after the switch changes has it.
          baseEnv: () => shellHelpEnv(liveKv),
        });
    const servers = options.servers ?? manager!;
    // Only app-servers Studio launches have the AMO MCP configured; threads then name their session to it.
    const identities = new McpIdentities(store);
    // A DSH or agy session's card went out with its MCP instructions before the session existed: told from then on.
    identities.onCarded = (sessionId, cut): void => {
      try {
        if (service.store.getSession(sessionId)?.runtime === "dsh") acpCarded(service, sessionId, cut);
        else recordRole(service, sessionId);
      } catch {
        // Its card is still what amo_whoami says.
      }
    };
    const firstMessage = (sessionId: string, text: string): { text: string; told: () => void } => {
      try {
        return service.sessions.withWholeCard(sessionId, text);
      } catch {
        return { text, told: () => undefined };
      }
    };
    const codex = new CodexRuntime({
      store,
      servers,
      profiles,
      ...(options.stopGraceMs !== undefined ? { stopGraceMs: options.stopGraceMs } : {}),
      ...(manager ? { identities } : {}),
      roleInstructions: (who): string | undefined => {
        try {
          // With the general part (R3-30): of the AMO MCP server's own instructions Codex shows the model 250 characters.
          return `${amoInstructions(service)}

${"sessionId" in who ? roleCard(service, who.sessionId) : roleCardFor(service, { ...who, runtime: "codex" })}`;
        } catch {
          return undefined;
        }
      },
      askGate: (sessionId): string | null => asksLeadFirst(service.store, sessionId),
      approvalRules: (ask): PermissionRuleRef[] | null => service.permissions.check(ask),
      approvalNote: (sessionId, toolName, args): string | undefined => amoApprovalNote(amoToolsFor(service, { sessionId }), toolName, args),
      roleGiven: (sessionId, how): void => {
        try {
          threadLoaded(service, sessionId, how);
        } catch {
          // Its card is still what amo_whoami says.
        }
      },
      amoToolsStale: (sessionId): boolean => amoToolsStale(service, sessionId),
      amoToolsListed: (sessionId, ms): Promise<boolean> => nextListing(sessionId, ms),
    });
    await step("claude");
    // Managed Claude sessions keep their transcripts in Studio's own config dir, unless the person chose the local login
    // (设置 → 模型): then sessions started with it use their Claude Code login and ~/.claude.
    const localClaudeHome = options.localClaudeHome ?? localClaudeHomeOf(options.claudeBaseEnv ?? process.env);
    // Claude 多账号 (2026-11-03): the subscription's accounts, shared by the runtime (where sessions run) and 设置.
    const claudeAccounts = new ClaudeAccounts(store, {
      defaultDir: localClaudeHome,
      defaultExplicit: !!options.localClaudeHome || !!(options.claudeBaseEnv ?? process.env).CLAUDE_CONFIG_DIR?.trim(),
      ...(options.claudeAccountsDir ? { root: options.claudeAccountsDir } : {}),
      ...(options.claudeBaseEnv ? { baseEnv: options.claudeBaseEnv } : {}),
    });
    claude = new ClaudeRuntime({
      store,
      profiles,
      providers: channels.claudeProviders,
      credentials,
      claudeHome: paths.claudeHome,
      ...(options.claudeBaseEnv ? { baseEnv: options.claudeBaseEnv } : {}),
      // Only an explicit dir is passed down: otherwise the CLI is left to find ~/.claude (and ~/.claude.json) itself.
      ...(options.localClaudeHome ? { localClaudeHome: options.localClaudeHome } : {}),
      accounts: claudeAccounts,
      askGate: (sessionId): string | null => asksLeadFirst(service.store, sessionId),
      approvalRules: (ask): PermissionRuleRef[] | null => service.permissions.check(ask),
      mcp: { launch: (target, native): McpLaunch => service.mcp.launch(target, native), noteStatus: (sessionId, list): void => service.mcp.noteStatus(sessionId, list) },
      // AMO MCP 瘦身 (plans/mcp-size.md): listed, the session's groups; allowed and noted, every tool it may call.
      mcpTools: (sessionId): AmoTool[] => listedTools(service, { sessionId }),
      amoCallable: (sessionId): AmoTool[] => amoToolsFor(service, { sessionId }),
      // R3-28: the general part in the system prompt, the card alone as the server's instructions (core/role.ts).
      amoPrompt: (): string => amoInstructions(service),
      mcpInstructions: (sessionId, fresh): string | undefined => {
        try {
          return cardInstructions(service, sessionId, roleCard(service, sessionId), fresh);
        } catch {
          return undefined;
        }
      },
      firstMessage,
    });
    await step("dsh");
    dsh = new DshRuntime({
      store,
      approvalRules: (ask): PermissionRuleRef[] | null => service.permissions.check(ask),
      profiles,
      credentials,
      providers: channels.dshProviders,
      dir: paths.dsh,
      mcp: () => mcp,
      firstMessage,
      mcpServers: { launch: (target, native): McpLaunch => service.mcp.launch(target, native) },
      identities,
      amoToolsStale: (sessionId): boolean => amoToolsStale(service, sessionId),
      ...(options.dshAgent ? { agent: options.dshAgent } : {}),
      ...(options.dshEnv ? { env: options.dshEnv } : {}),
      ...(options.dshFolderAccess !== undefined ? { folderAccess: options.dshFolderAccess } : {}),
      ...(options.dshFolderScanMs !== undefined ? { folderScanEveryMs: options.dshFolderScanMs } : {}),
      ...(options.dshAutoQuietMs !== undefined ? { autoQuietMs: options.dshAutoQuietMs } : {}),
      ...(options.stopGraceMs !== undefined ? { stopGraceMs: options.stopGraceMs } : {}),
      ...(options.dshAutoStallMs !== undefined ? { autoStallMs: options.dshAutoStallMs } : {}),
    });
    agy = new AgyRuntime({
      store,
      approvalRules: (ask): PermissionRuleRef[] | null => service.permissions.check(ask),
      profiles,
      dir: paths.agy,
      mcp: () => mcp,
      mcpServers: { launch: (target, native): McpLaunch => service.mcp.launch(target, native) },
      identities,
      amoToolsStale: (sessionId): boolean => amoToolsStale(service, sessionId),
      ...(options.agyAgent ? { agent: options.agyAgent } : {}),
      ...(options.agyEnv ? { env: options.agyEnv } : {}),
      accounts: new AgyAccounts(store, { ...(options.agyAccountsDir ? { root: options.agyAccountsDir } : {}), ...(options.agyGeminiDir ? { defaultGeminiDir: options.agyGeminiDir } : {}) }),
      ...(options.stopGraceMs !== undefined ? { stopGraceMs: options.stopGraceMs } : {}),
      ...(options.agyAgentsPollMs ? { agentsPollMs: options.agyAgentsPollMs } : {}),
    });
    const runtime = new RuntimeRouter(store, profiles, { codex, claude, dsh, agy });
    const liveStore = store;
    await step("features");
    const service = new HostService(store, runtime, profiles, {
      launcher: options.launcher ?? new WindowsTerminalLauncher(),
      credentials,
      localClaudeHome,
      claudeHome: paths.claudeHome,
      claudeConfigFile: options.claudeConfigFile ?? personClaudeConfig(localClaudeHome, !!options.localClaudeHome || !!(options.claudeBaseEnv ?? process.env).CLAUDE_CONFIG_DIR?.trim()),
      ...(options.codexEnv?.CODEX_HOME ? { codexHome: options.codexEnv.CODEX_HOME } : {}),
      claudeAccounts,
      channels,
      dsh,
      agy,
      // A Codex channel's address or key is fixed when its app-server starts: restart it, unless a session on it is busy.
      restartProfileServer: async (profileId) => {
        if (!manager?.handle(profileId)) return true;
        const busy = liveStore.listSessions().some((s) => s.profileId === profileId && inTurn(s.status));
        if (busy) return false;
        await manager.stop(profileId);
        return true;
      },
    });
    // The features' and the runtimes' lines (a 停止 that did not take, a message that failed or hung…) into host.log.
    service.on("log", (line) => console.log(line));
    await step("server");
    http = await startHostServer({
      service,
      token,
      mcpToken,
      mcpIdentities: identities,
      port: options.port ?? HOST_DEFAULT_PORT,
      ...(options.uiDir ? { uiDir: options.uiDir } : {}),
      ...(options.allowedOrigins ? { allowedOrigins: options.allowedOrigins } : {}),
      ...(options.version ? { version: options.version } : {}),
      // 完全退出 / 重启 Studio (2026-10-29): the mark first, so a shell that sees the Host go quiet knows it was asked to
      // stop (host-link.ts) and quits with it instead of starting it again; then the same shutdown as SIGTERM.
      onShutdown: (running) => {
        console.log(`Asked to stop over HTTP${running ? ` (interrupting ${running} sessions at work)` : ""}`);
        try {
          writeFileSync(paths.exit, JSON.stringify({ pid: process.pid, reason: "shutdown", at: new Date().toISOString() }));
        } catch (err) {
          console.error(`could not write ${paths.exit}:`, err);
        }
        void self
          ?.shutdown()
          .catch((err: unknown) => console.error("stopping the Host failed:", err))
          .finally(() => options.exit?.());
      },
    });
    mcp = { url: `${http.url}/mcp`, token: mcpToken };
    if (options.teamLink) {
      service.teamLink.start(options.teamLink);
      service.teamRelay.start();
    }
    if (options.remote) service.remote.start(options.remote);
    // 值守 (2026-10-31): its clock runs in every Host; without items it does nothing.
    service.duty.start();
    service.retention.start();
    // MCP secrets an older Studio left in plain text (R5-13); nothing to do, no PowerShell.
    service.mcp.start();
    // 待我处理's patrol (2026-11-24): every 2 minutes; without sources it does nothing.
    service.pending.start();
    const info: HostInfo = { url: http.url, port: http.port, pid: process.pid, startedAt: new Date().toISOString() };
    writeFileSync(paths.info, JSON.stringify(info, null, 2));

    let stopped = false;
    const finalStore = store;
    const finalHttp = http;
    const finalManager = manager;
    const finalClaude = claude;
    const finalDsh = dsh;
    const finalAgy = agy;
    // 2026-10-27: DSH turns that ended without their tokens and speed get them from DSH's logs, once the Host settled.
    setTimeout(() => {
      if (stopped) return;
      // DSH's stderr logs not written for a month, or empty since yesterday (2026-11-04).
      try {
        const n = finalDsh.pruneLogs();
        if (n) console.log(`DSH: removed ${n} old logs`);
      } catch (err) {
        console.log(`DSH log cleanup failed: ${String(err)}`);
      }
      void finalDsh
        .backfillStats()
        .then((n) => n && console.log(`DSH: filled in the tokens and speed of ${n} turns from DSH's logs`))
        .catch((err: unknown) => console.log(`DSH stats backfill failed: ${String(err)}`))
        // Claude subagents' tokens and speed from Claude Code's transcripts (2026-10-27), after DSH's.
        .then(() => (stopped ? 0 : finalClaude.backfillSubagentStats()))
        .then((n) => n && console.log(`Claude: filled in the tokens and speed of ${n} subagents from Claude Code's transcripts`))
        .catch((err: unknown) => console.log(`Claude subagent stats backfill failed: ${String(err)}`));
    }, 20_000).unref();
    self = {
      info,
      token,
      service,
      async shutdown({ keepServers = false } = {}) {
        if (stopped) return;
        stopped = true;
        clearInterval(pruning);
        service.duty.stop();
        service.retention.stop();
        service.pending.stop();
        service.teamRelay.stop();
        service.remote.stop();
        service.teamLink.stop();
        await finalHttp.close();
        await service.desk.services.pause();
        await finalClaude.closeAll();
        await finalDsh.closeAll();
        await finalAgy.closeAll();
        const s = finalManager ?? options.servers;
        if (keepServers) s?.detachAll?.();
        else await s?.stopAll?.();
        finalStore.close();
        rmSync(paths.info, { force: true });
        release();
      },
    };
    return self;
  } catch (err) {
    await http?.close();
    await dsh?.closeAll();
    await agy?.closeAll();
    await manager?.stopAll();
    store?.close();
    release();
    throw err;
  }
}

/** 设置 → 测试功能 as the Host keeps it, read before the config feature exists (the profile list is built first). */
function readExperimental(kv: { getKv(key: string): { value: string } | undefined }): ExperimentalFeature[] {
  try {
    const v = JSON.parse(kv.getKv(EXPERIMENTAL_FEATURES_KEY)?.value ?? "[]") as unknown;
    return Array.isArray(v) ? (v as ExperimentalFeature[]) : [];
  } catch {
    return [];
  }
}
