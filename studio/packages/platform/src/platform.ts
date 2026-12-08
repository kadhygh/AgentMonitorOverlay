import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { amoHome, AccountError, clearAccount, fetchProfile, login, logout, platformFile, programsFile, readAccount, readJsonFile, register, serverInfo, updateProfile, type Account, type Env, type Protector } from "@amo-studio/account";
import { PlatformClient } from "./client.js";
import { buildLogPack, zip, type PackedFile } from "./log-pack.js";
import { hostNotSeen, StudioHostWatch, type StudioHostOptions } from "./studio-host.js";
import { entryOldFiles, entryVersion, refreshEntry, type EntryRefresh } from "./entry.js";
import { Installer, type InstallProgress, type ProgramsFile } from "./installer.js";
import { packageSource, unpackedRoot, unpackZip } from "./package-install.js";
import { discard } from "./remove.js";
import { channelVersion, compareVersions, isToolId, PlatformError, type Channels, type ManifestSummary } from "./manifest.js";
import { planLaunch, startDetached, startEnv, type LaunchSpec } from "./launch.js";
import { NOTES_SETTINGS_ARG, NOTES_TODO_ARG, QUIT_ARG, TOGGLE_ARG, type TrayClick, type TrayState } from "./tray.js";
import { rootDrive, rootWritable, type RootDrive } from "./root-check.js";
import { currentExe, entryExe, loginItemExe, restartArgs, SELF, selfPlace, selfStanding, type SelfPlace } from "./self-update.js";
import { channelFromArgs, readSettings, updateSettings } from "./settings.js";
import { inFolder, isStranger, isSurelyIt, Launched, logTiming, ownRunningFile, pidAlive, readOwnRunning, type RunningRecord } from "./running.js";
import { exePaths, foldersInUse, killProcess, QUIT_SINCE, runningProcesses, runningVersions, stopStudio, studioHealth, studioHostPid, studioRestart, studioShellPid, waitForExit, type ProcessInfo, type StudioHealth, type StudioStop } from "./system.js";
import { agyWingetPlan, CLAUDE_INSTALL_COMMAND, downloadUrl, EnvironmentChecker, latestVersion, runUpdate, studioSdkClaudeCodeVersion, updatePlan, type UpdatePlan, type UpdateRun } from "./environment.js";
import type { EnvFrom, EnvironmentView, EnvItemView, EnvTaskView, EnvUpdateResult } from "./environment-view.js";
import { claudeSources, installClaude } from "./claude-install.js";
import { codexSources, installCodex } from "./codex-install.js";
import { agySources, installAgy } from "./agy-install.js";
import { InstallError, SOURCE_NAME, type InstallProgress as EnvInstallProgress, type InstallRunner } from "./tool-mirror.js";
import { firstOnPath } from "@amo-studio/locate";
import type { Channel, ChangelogView, HostActionResult, LogPackFile, StudioHostView, OpenResult, PlatformCalls, PlatformView, ProfilePatch, ProfileSaveResult, RegisterForm, RegisterResult, RootView, SelfView, ServerCheck, TaskView, ToolView } from "./view.js";

// AMO 平台's state and actions, without Electron (main.ts wires it to the window, the tray and the dialogs; the tests
// drive it directly). One account (the team server's), the channel's tools, and what is installed here.

/** The tools the platform knows by id; others a server lists are shown under their manifest's name. */
const KNOWN: Record<string, { name: string; desc: string }> = {
  studio: { name: "AMO Studio", desc: "工作台：看板、任务、和模型的会话。自带 AMO 便签和 Reviewer。" },
  reviewer: { name: "AMO Reviewer（独立版）", desc: "Git Review 和查看器，可以单独用。" },
  notes: { name: "AMO 便签（独立版）", desc: "随手记，托盘常驻，可以单独用。" },
  // Since 2026-10-28 (the user): its desktop program comes from here too; what it shows still updates from the service.
  relay: { name: "AMO 中转", desc: "策划的 AI 把要确认的事发给程序，人和人聊天。界面由服务器更新，桌面程序在这里更新。" },
};
/** Studio first; AMO 中转 next, a tool of its own, before the two that Studio already carries. */
const ORDER = ["studio", "relay", "reviewer", "notes"];
/** Listed by the server but not a tool to install from here: the platform updates itself (设置 → 平台更新, self-update.ts). */
const HIDDEN = new Set([SELF]);

export interface PlatformShell {
  pickFolder(title: string, start: string | null): Promise<string | null>;
  openPath(path: string): Promise<void>;
  /** `exe`: the program to register (self-update.ts's loginItemExe); null in development (electron with this package). */
  setOpenAtLogin(on: boolean, exe: string | null): void;
  /** The 环境 page's 去下载 (the system browser) and 复制; absent where nothing should open (unit tests). */
  openExternal?(url: string): Promise<void>;
  copyText?(text: string): void;
  /** 打包日志: where to, starting from the desktop; and the file (or host.log) selected in Explorer. */
  pickSaveFile?(title: string, name: string): Promise<string | null>;
  showItem?(path: string): void;
  /** This program's Crashpad folder. */
  crashDumps?: string;
}

export interface PlatformOptions {
  env: Env;
  argv: readonly string[];
  version: string;
  testMode: boolean;
  shell: PlatformShell;
  protector?: Protector;
  fetch?: typeof fetch;
  /** Exe paths of running processes (tests hand in their own). */
  runningPaths?: () => Promise<string[]>;
  /** The running processes with their pids (tests hand in their own; with only `runningPaths`, no pid is known). */
  processes?: () => Promise<ProcessInfo[]>;
  /** 后台's times and what it asks Windows (tests). */
  hostWatch?: StudioHostOptions;
  /** 用完整包's download: Electron's net.fetch in the app (another network stack than the update's); tests: `fetch`. */
  packageFetch?: typeof fetch;
  /** 用完整包's unpacking (default: Windows' tar). */
  unpack?: (zip: string, dir: string) => Promise<void>;
  /** Starts a tool; the pid of what it started, when known (running.ts's layer 2). */
  launch?: (spec: LaunchSpec) => Promise<number | void>;
  /** 环境's 更新 (tests stand in for npm and claude update). */
  runUpdate?: (plan: UpdatePlan, env: Record<string, string>) => Promise<UpdateRun>;
  /** 环境's Claude Code 安装 / 更新: what runs `<exe> install <version>` (tests stand in for it). */
  claudeRun?: InstallRunner;
  /** 环境's Codex 安装 / 更新: what runs npm (`cache add`, `install -g`; tests stand in for it). */
  npmRun?: InstallRunner;
  /** 环境's Antigravity CLI 安装 / 更新: what runs `agy install` (tests stand in for it). */
  agyRun?: InstallRunner;
  /** The running platform's program; null or absent when it runs from the sources (development: no self-updates). */
  selfExe?: string | null;
  /** 重启平台: starts `spec` and ends this process (main.ts; tests record it). */
  restart?: (spec: LaunchSpec) => Promise<void>;
  pid?: number;
  /** Whether the platform's folder takes files, and the drive it is on (root-check.ts; tests hand in their own). */
  rootWritable?: (root: string) => boolean;
  rootDrive?: (root: string) => Promise<RootDrive>;
  /** 重启 Studio: asks the running Studio's Host to stop (system.ts's stopStudio; tests hand in their own). */
  stopStudio?: (dataDir: string) => Promise<StudioStop>;
  /** 重启 Studio: waits for the old processes to end, returns those still running (system.ts's waitForExit). */
  waitForExit?: (pids: readonly number[], timeoutMs: number) => Promise<number[]>;
  /** 重启 Studio: ends an old shell that hangs after its Host stopped (system.ts's killProcess). */
  killProcess?: (pid: number) => void;
}

/** How long 重启 Studio waits for the old Studio and its Host to end (closing sessions and app-servers takes a moment). */
const STUDIO_STOP_WAIT_MS = 60_000;
/** Its shell (the windows) usually ends within 2 s; one still there this long after its Host is gone is ended. */
const STUDIO_SHELL_GRACE_MS = 10_000;
const RESTARTING = "正在重启 Studio，等它做完再试。";
/** 关闭 waits this long for the processes known to be the tool to end (Studio asks first when sessions are at work). */
const CLOSE_WAIT_MS = 30_000;
/** 打开 looks this long for the tool's own record (running.ts) before asking Windows. */
const OPEN_WAIT_MS = 8_000;
/** Coming forward asks the server again only after this long (what runs on the machine is asked every time). */
export const FOCUS_RECHECK_MS = 60_000;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class Platform implements PlatformCalls {
  readonly installer: Installer;
  private account: Account | null = null;
  private client: PlatformClient | null = null;
  private channels: Channels | null = null;
  /** What is shown of each version offered: its summary, not the whole manifest (2026-11-03). */
  private readonly manifests = new Map<string, ManifestSummary>();
  private connection: PlatformView["connection"] = { state: "idle", message: null };
  /** When the server last answered the channels (0: not since the login or the start). */
  private lastServerCheck = 0;
  private running: Record<string, boolean> = {};
  private studio: StudioHealth = { hostUp: false, sessions: null, version: null };
  private readonly hostWatch: StudioHostWatch;
  private host: StudioHostView;
  /** 打包日志's files as they were listed, until saved. */
  private logPack: PackedFile[] | null = null;
  /** 重启 Studio is under way. */
  private studioRestarting = false;
  private readonly tasks = new Map<string, TaskView>();
  private readonly results = new Map<string, ToolView["result"]>();
  /** What the platform started (running.ts's layer 2). */
  private readonly launched: Launched;
  /** Records (pid and exe) whose pid Windows said is another program's (running.ts). */
  private readonly strangers = new Set<string>();
  private loginError: string | null = null;
  private loggingIn = false;
  private profile: PlatformView["profile"] = { state: "idle", data: null, message: null };
  private readonly listeners = new Set<(v: PlatformView) => void>();
  private readonly argChannel: Channel | null;
  readonly place: SelfPlace;
  private selfTask: TaskView | null = null;
  private selfResult: SelfView["result"] = null;
  /** This run installed the platform version `current` points at (so 重启平台, not 打开那个). */
  private selfInstalledThisRun = false;
  /** The platform's folder: writable until init has looked (so nothing is greyed out for a moment), the drive unknown. */
  private readonly rootView: RootView;
  /** Run from apps\platform: how bringing the entry to this version went (entry.ts), for 设置 and the tests. */
  lastEntryRefresh: EntryRefresh | null = null;
  private entryState: SelfView["entryState"] = null;

  constructor(private readonly options: PlatformOptions) {
    this.argChannel = channelFromArgs(options.argv);
    // Everything in the platform's own folder (self-update.ts's root, 2026-10-28), not in AppData.
    this.place = selfPlace(options.selfExe ?? null, options.env);
    this.rootView = { path: this.place.root, writable: true, drive: "unknown" };
    this.launched = new Launched(options.env);
    const ms = options.testMode ? Number(options.env.AMO_PLATFORM_TEST_SILENT_MS) : 0;
    this.hostWatch = new StudioHostWatch({ ...(ms ? { silentMs: ms, startStallMs: ms } : {}), ...options.hostWatch });
    const dataDir = readSettings(options.env).studioDataDir;
    this.host = hostNotSeen(dataDir);
    this.installer = new Installer({
      appsDir: join(this.place.root, "apps"),
      programsFile: programsFile(options.env),
      isRunning: async (tool) => (await this.checkRunning([tool]))[tool] === true,
      runningPaths: () => this.runningPaths(),
    });
  }

  // ---- state

  onChange(cb: (v: PlatformView) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private changed(): void {
    const v = this.view();
    for (const cb of this.listeners) cb(v);
  }

  channel(): Channel {
    return this.argChannel ?? readSettings(this.options.env).channel;
  }

  private programs(): ProgramsFile["tools"] {
    return readJsonFile<ProgramsFile>(programsFile(this.options.env))?.tools ?? {};
  }

  private toolName(id: string): string {
    return KNOWN[id]?.name ?? [...this.manifests.values()].find((m) => m.tool === id)?.name ?? id;
  }

  /** The installed tools, for the tray's 打开 items. */
  installedTools(): Array<{ id: string; name: string }> {
    const programs = this.programs();
    return this.toolIds()
      .filter((id) => programs[id])
      .map((id) => ({ id, name: this.toolName(id).replace(/（独立版）$/, "") }));
  }

  private toolIds(): string[] {
    const ids = new Set<string>([...Object.keys(this.channels?.stable ?? {}), ...Object.keys(this.channels?.test ?? {}), ...this.installer.tools()].filter((t) => !HIDDEN.has(t)));
    return [...ids].sort((a, b) => {
      const x = ORDER.indexOf(a);
      const y = ORDER.indexOf(b);
      return x !== y ? (x < 0 ? 99 : x) - (y < 0 ? 99 : y) : a.localeCompare(b);
    });
  }

  view(): PlatformView {
    const settings = readSettings(this.options.env);
    const channel = this.channel();
    const studioInstalled = this.installer.currentVersion("studio") !== null;
    const tools: ToolView[] = this.toolIds().map((id) => {
      const available = this.channels ? channelVersion(this.channels, channel, id) : null;
      const manifest = available ? this.manifests.get(`${id}@${available}`) : undefined;
      const installed = this.installer.currentVersion(id);
      const hint = id === "reviewer" && studioInstalled ? "Studio 里已经带了 Reviewer，单独用才需要装这一份。" : id === "notes" && studioInstalled ? "Studio 会顺带启动便签，单独用才需要装这一份。" : null;
      return {
        id,
        name: this.toolName(id),
        desc: KNOWN[id]?.desc ?? "",
        available,
        notes: manifest?.notes ?? null,
        installed,
        standing: !installed ? "not-installed" : !available ? "not-in-channel" : compareVersions(available, installed) > 0 ? "update" : compareVersions(available, installed) < 0 ? "ahead" : "latest",
        rollbackTo: installed ? (this.installer.rollbackTarget(id)?.version ?? null) : null,
        running: this.running[id] === true,
        hint,
        task: this.tasks.get(id) ?? null,
        result: this.results.get(id) ?? null,
        studio: id === "studio" ? { ...this.studio, restart: studioRestart(this.studio, installed), restarting: this.studioRestarting } : null,
      };
    });
    return {
      version: this.options.version,
      self: this.selfView(channel),
      testMode: this.options.testMode,
      host: { ...this.host },
      account: this.account ? { server: this.account.server, name: this.account.name } : null,
      profile: this.profile,
      loginError: this.loginError,
      loggingIn: this.loggingIn,
      servers: settings.recentServers,
      lastName: settings.lastName,
      channel,
      channelFromArgs: this.argChannel !== null,
      connection: this.connection,
      tools,
      root: { ...this.rootView },
      dirs: { root: this.place.root, apps: this.installer.appsDir, studioData: settings.studioDataDir, settings: amoHome(this.options.env) },
      openAtLogin: settings.openAtLogin,
      theme: settings.theme,
      envTask: this.envTask ? { ...this.envTask } : null,
    };
  }

  // ---- start, account

  /**
   * Looks at the platform's folder (can it take files, which drive), cleans up after any install that stopped half way,
   * brings the entry to this version when run from apps\platform, reads the saved login, and asks the server.
   */
  async init(): Promise<void> {
    const root = this.place.root;
    this.rootView.writable = (this.options.rootWritable ?? rootWritable)(root);
    const drive = (this.options.rootDrive ?? rootDrive)(root)
      .then((d) => {
        this.rootView.drive = d;
        this.changed();
      })
      .catch(() => undefined);
    if (this.rootView.writable) {
      try {
        this.installer.emptyTrash();
      } catch {
        // the next start
      }
      for (const tool of this.installer.tools()) {
        try {
          await this.installer.repair(tool);
        } catch {
          // a folder in use: left for the next time
        }
      }
      await this.refreshEntry();
    }
    // Only a record of where the platform's folder is, for other programs (programs.json has each tool's own path).
    if (readSettings(this.options.env).root !== root) {
      try {
        updateSettings({ root }, this.options.env);
      } catch {
        // %APPDATA%\AMO not writable: the platform works without the record
      }
    }
    this.account = await readAccount({ env: this.options.env, ...(this.options.protector ? { protector: this.options.protector } : {}) });
    this.client = this.account ? new PlatformClient(this.account.server, this.account.key, this.options.fetch) : null;
    if (this.account) {
      // Registered again on every start: it follows the folder (the entry, <root>\AMO Platform.exe), moved or not.
      const s = readSettings(this.options.env);
      if (s.openAtLogin) this.options.shell.setOpenAtLogin(true, this.loginExe());
    }
    this.changed();
    await this.refresh();
    await drive;
  }

  /**
   * Run from <root>\apps\platform\<version>: the entry's files (<root>\AMO Platform.exe and the rest the zip unpacked)
   * brought to this version (entry.ts), so the next double-click opens it without forwarding. Not when there is no
   * entry, nor when the entry is newer (unpacked again from a newer zip). A failure is tried again at the next start.
   */
  private async refreshEntry(): Promise<void> {
    if (this.place.kind !== "installed") return;
    const entry = entryExe(this.place)!;
    if (!existsSync(entry)) {
      this.entryState = "absent";
      return;
    }
    let versionDir: string;
    try {
      versionDir = realpathSync(this.place.dir);
    } catch {
      return;
    }
    const version = basename(versionDir);
    const versions = this.installer.versions(SELF);
    const record = versions.find((v) => v.version === version);
    if (!record) return;
    const told = entryVersion(this.place.root);
    if (told && compareVersions(told, version) > 0) return;
    const filesOf = (v: string) => versions.find((x) => x.version === v)?.manifest.files.map((f) => f.path) ?? null;
    this.lastEntryRefresh = await refreshEntry({ root: this.place.root, version, versionDir, files: record.manifest.files, oldFiles: entryOldFiles(this.place.root, filesOf) });
    this.entryState = this.lastEntryRefresh.error ? "failed" : "current";
  }

  /** Why nothing can be installed here, or null: the platform's folder takes no files. */
  private readonlyText(): string | null {
    return this.rootView.writable ? null : `这个文件夹不能写入（${this.place.root}），装不了也更新不了。把整个文件夹移到能写的位置（比如 D:\\TOOLS）再打开。`;
  }

  private accountOptions() {
    return { env: this.options.env, ...(this.options.protector ? { protector: this.options.protector } : {}), ...(this.options.fetch ? { fetch: this.options.fetch } : {}) };
  }

  /** Logged in (by a login or a registration): the account's client, and the channels asked again for it. */
  private signedIn(account: Account): void {
    this.account = account;
    this.loginError = null;
    updateSettings({ lastName: account.name }, this.options.env);
    this.client = new PlatformClient(account.server, account.key, this.options.fetch);
    this.channels = null;
    this.manifests.clear();
  }

  async login(server: string, name: string, password: string): Promise<void> {
    if (this.loggingIn) return;
    this.loggingIn = true;
    this.loginError = null;
    this.changed();
    try {
      this.signedIn(await login({ server, name, password }, this.accountOptions()));
    } catch (err) {
      this.loginError = err instanceof AccountError ? err.message : `登录没成功：${message(err)}`;
    } finally {
      this.loggingIn = false;
      this.changed();
    }
    if (this.account) await this.refresh();
  }

  /**
   * The login page's 注册 (10-28: the platform is the only place to log in, so people without an account register here):
   * an account on the team server, then logged in with it as after a login. Errors go back to the form.
   */
  async register(form: RegisterForm): Promise<RegisterResult> {
    if (this.loggingIn) return { ok: false, code: "busy", message: "正在登录，稍等一下。" };
    this.loggingIn = true;
    this.changed();
    let result: RegisterResult;
    try {
      this.signedIn(await register({ server: form.server, name: form.name, password: form.password, role: form.role, ...(form.passphrase ? { passphrase: form.passphrase } : {}) }, this.accountOptions()));
      result = { ok: true };
    } catch (err) {
      result = err instanceof AccountError ? { ok: false, code: err.code, message: err.message } : { ok: false, code: "error", message: `注册没成功：${message(err)}` };
    } finally {
      this.loggingIn = false;
      this.changed();
    }
    if (result.ok) await this.refresh();
    return result;
  }

  async serverInfo(server: string): Promise<ServerCheck> {
    try {
      return { ok: true, ...(await serverInfo(server, this.accountOptions())) };
    } catch (err) {
      return { ok: false, message: message(err) };
    }
  }

  async logout(): Promise<void> {
    await logout(this.accountOptions());
    this.forget(null);
  }

  /** Back to the login page; `why` says what happened (a key the server no longer takes). */
  private forget(why: string | null): void {
    this.account = null;
    this.client = null;
    this.channels = null;
    this.manifests.clear();
    this.connection = { state: "idle", message: null };
    this.profile = { state: "idle", data: null, message: null };
    this.loginError = why;
    this.changed();
  }

  // ---- 账号 (2026-10-28, the user: the nickname, picture and 负责什么 are edited here, no longer in the relay client)

  /** The profile read from the team server into the view; a key it no longer takes logs out, as elsewhere. */
  private async readProfile(account: Account): Promise<void> {
    this.profile = { ...this.profile, state: "loading", message: null };
    try {
      const p = await fetchProfile(account, this.accountOptions());
      if (this.account !== account) return;
      this.profile = { state: "ready", data: { service: p.service, role: p.role, nick: p.nick, avatar: p.avatar }, message: null };
    } catch (err) {
      if (this.account !== account) return;
      const text = this.failed(err);
      // Logged out by it: the login page says why.
      if (this.account !== account) return;
      this.profile = { state: "error", data: this.profile.data, message: text };
    }
  }

  async loadProfile(): Promise<void> {
    if (!this.account) return;
    const read = this.readProfile(this.account);
    this.changed();
    await read;
    this.changed();
  }

  async saveProfile(patch: ProfilePatch): Promise<ProfileSaveResult> {
    const account = this.account;
    if (!account) return { ok: false, message: "还没登录" };
    try {
      await updateProfile(account, patch, this.accountOptions());
    } catch (err) {
      const text = this.failed(err);
      return { ok: false, message: err instanceof AccountError ? text : `没保存上：${text}` };
    }
    // What the server keeps (trimmed), read back.
    await this.loadProfile();
    return { ok: true };
  }

  private failed(err: unknown): string {
    if ((err instanceof PlatformError || err instanceof AccountError) && err.code === "unauthorized") {
      clearAccount({ env: this.options.env });
      this.forget("登录已失效，请重新登录。");
    }
    return message(err);
  }

  // ---- server and machine

  /** Layer 3 (running.ts): every process's exe — also a helper left in the folder; what installing and removing go by. */
  private async checkRunning(ids: string[], list?: readonly ProcessInfo[]): Promise<Record<string, boolean>> {
    const paths = exePaths(list ?? (await this.processes()));
    const inUse = foldersInUse(paths, ids.map((id) => this.installer.toolDir(id)));
    return Object.fromEntries(ids.map((id, i) => [id, inUse[i] === true]));
  }

  private async processes(): Promise<ProcessInfo[]> {
    if (this.options.processes) return this.options.processes();
    if (this.options.runningPaths) return (await this.options.runningPaths()).map((path) => ({ pid: 0, name: basename(path), path, started: null }));
    return runningProcesses();
  }

  private async runningPaths(): Promise<string[]> {
    return exePaths(await this.processes());
  }

  /** Layers 1 and 2 (running.ts): the processes known to be this tool, alive, run from its folder, not found a stranger. */
  private knownProcesses(tool: string, folderOf = tool): RunningRecord[] {
    return this.records(tool, folderOf).filter((r) => !this.strangers.has(`${r.pid} ${r.exe}`));
  }

  private records(tool: string, folderOf = tool): RunningRecord[] {
    let dir: string;
    try {
      dir = this.installer.toolDir(folderOf);
    } catch {
      return [];
    }
    const own = readOwnRunning(ownRunningFile(tool, this.options.env, readSettings(this.options.env).studioDataDir));
    const all = [...(own ? [own] : []), ...this.launched.alive(tool)].filter((r) => inFolder(r.exe, dir) && pidAlive(r.pid));
    return all.filter((r, i) => all.findIndex((o) => o.pid === r.pid) === i);
  }

  /**
   * The cards' 正在运行: Windows asked each time, for the tools layers 1 and 2 do not know and to see that a record's pid
   * is still that program's. The records are read once Windows has answered: a tool opened or closed meanwhile counts.
   */
  private async quickRunning(ids: string[]): Promise<Record<string, boolean>> {
    const list = await this.processes();
    // Not asked (no PowerShell): what was found out before stays.
    if (list.length) for (const id of ids) for (const r of this.records(id)) this.strangers[isStranger(r, list, this.installer.toolDir(id)) ? "add" : "delete"](`${r.pid} ${r.exe}`);
    const inUse = await this.checkRunning(ids, list);
    return Object.fromEntries(ids.map((id) => [id, inUse[id] === true || this.knownProcesses(id).length > 0]));
  }

  /**
   * Asks the server for the channels and their manifests, and the machine which tools run. 2026-10-30 (the user: every
   * time the window came forward it read 正在连接 and 更新到 went grey): with an answer already in hand it asks again in
   * the background — the page keeps the last answer, its buttons usable, until a new one comes or the server fails —
   * and `focus` (the window coming forward) asks the server only when the last answer is older than FOCUS_RECHECK_MS.
   */
  async refresh(opts: { focus?: boolean } = {}): Promise<void> {
    const local = async () => {
      const ids = this.toolIds();
      const [running] = await Promise.all([this.quickRunning(ids), this.lookAtStudio()]);
      this.running = running;
    };
    const client = this.client;
    if (!client) {
      await local();
      this.changed();
      return;
    }
    if (opts.focus === true && this.channels && this.connection.state === "online" && Date.now() - this.lastServerCheck < FOCUS_RECHECK_MS) {
      await local();
      this.changed();
      return;
    }
    // 正在连接 only while there is nothing to show yet (the first time, after a login, or after it failed).
    if (!this.channels || this.connection.state !== "online") this.connection = { state: "checking", message: null };
    // The profile (账号, and the face at the foot of the pages) alongside; its failure does not stop the tools.
    const profile = this.account ? this.readProfile(this.account) : null;
    this.changed();
    try {
      const channels = await client.channels();
      const channel = this.channel();
      for (const id of new Set([...Object.keys(channels.stable), ...Object.keys(channels.test)])) {
        const v = channelVersion(channels, channel, id);
        // The platform's own manifest too: its notes are shown under 平台更新.
        if (!v || this.manifests.has(`${id}@${v}`)) continue;
        try {
          this.manifests.set(`${id}@${v}`, await client.summary(id, v));
        } catch (err) {
          if (err instanceof PlatformError && err.code === "unauthorized") throw err;
          // One broken manifest does not hide the other tools; installing that one says what is wrong.
        }
      }
      if (this.client !== client) return;
      this.channels = channels;
      this.connection = { state: "online", message: null };
      this.lastServerCheck = Date.now();
    } catch (err) {
      if (this.client !== client) return;
      const text = this.failed(err);
      if (this.account) this.connection = { state: "offline", message: text };
    }
    await profile;
    await local();
    this.changed();
  }

  // ---- tools

  private async run(tool: string, task: TaskView, work: () => Promise<ToolView["result"]>): Promise<void> {
    if (this.tasks.has(tool)) return;
    this.tasks.set(tool, task);
    this.results.delete(tool);
    this.changed();
    try {
      this.results.set(tool, await work());
    } catch (err) {
      this.results.set(tool, { tone: "error", text: this.failed(err) });
    } finally {
      this.tasks.delete(tool);
      this.changed();
    }
    // Asking Windows what runs takes a moment (PowerShell): the result is shown first, the running marks follow.
    this.running = await this.quickRunning(this.toolIds()).catch(() => this.running);
    this.changed();
  }

  /** Installs the channel's version, or updates to it (also back to it, when what is installed is newer). */
  async install(tool: string): Promise<void> {
    const client = this.client;
    const readonly = this.readonlyText();
    if (readonly) {
      this.results.set(tool, { tone: "error", text: readonly });
      return this.changed();
    }
    if (!client || !this.channels) {
      this.results.set(tool, { tone: "error", text: "现在连不上服务器，装不了。" });
      return this.changed();
    }
    const version = channelVersion(this.channels, this.channel(), tool);
    if (!version) {
      this.results.set(tool, { tone: "error", text: "这个通道里没有它。" });
      return this.changed();
    }
    const installed = this.installer.currentVersion(tool);
    const kind = installed ? "update" : "install";
    const task: TaskView = { kind, version, phase: "manifest", doneBytes: 0, totalBytes: 0, doneFiles: 0, totalFiles: 0, reused: 0 };
    await this.run(tool, task, async () => {
      // Asked alongside the download, not before it: it only decides how the result is worded.
      const runningCheck = this.checkRunning([tool]).catch(() => ({}) as Record<string, boolean>);
      const r = await this.installer.install(tool, version, client, (p: InstallProgress) => {
        Object.assign(task, p);
        this.changed();
      });
      const wasRunning = (await runningCheck)[tool] === true;
      const name = this.toolName(tool);
      const what = kind === "install" ? `已装好 ${version}` : installed && compareVersions(version, installed) < 0 ? `已换回 ${version}` : `已更新到 ${version}`;
      const later = wasRunning ? `，${name.replace(/（独立版）$/, "")} 正在运行，下次打开生效` : "";
      // Reused from any tool here (2026-10-29: the tools share their Electron files), not only this tool's last version.
      const reused = r.reused ? `（${r.reused} 个文件本机已经有了，没有重新下载）` : "";
      return { tone: "ok", text: `${what}${later}${reused}` };
    });
  }

  async rollback(tool: string): Promise<void> {
    const target = this.installer.rollbackTarget(tool)?.version ?? null;
    await this.run(tool, { kind: "rollback", version: target, phase: "switching", doneBytes: 0, totalBytes: 0, doneFiles: 0, totalFiles: 0, reused: 0 }, async () => {
      const runningCheck = this.checkRunning([tool]).catch(() => ({}) as Record<string, boolean>);
      const r = this.installer.rollback(tool);
      const wasRunning = (await runningCheck)[tool] === true;
      return { tone: "ok", text: `已回到 ${r.version}${wasRunning ? "，正在运行的那个下次打开生效" : ""}` };
    });
  }

  async uninstall(tool: string): Promise<void> {
    await this.run(tool, { kind: "uninstall", version: null, phase: "removing", doneBytes: 0, totalBytes: 0, doneFiles: 0, totalFiles: 0, reused: 0 }, async () => {
      await this.installer.uninstall(tool, this.toolName(tool).replace(/（独立版）$/, ""));
      return { tone: "ok", text: "已卸载" };
    });
  }

  async dismiss(tool: string): Promise<void> {
    this.results.delete(tool);
    this.changed();
  }

  /**
   * 更新记录 (2026-11-06): the channel's version's history (its manifest carries every version released up to it), with
   * what the versions installed here carry (their manifests are kept here: it still shows offline, and a version newer
   * than the channel's). A manifest from before has no history: the notes of those versions alone ("partial").
   */
  async changelog(tool: string): Promise<ChangelogView> {
    if (!isToolId(tool)) throw new Error(`没有这个工具：${tool}`);
    const self = tool === SELF;
    const channel = this.channel();
    const available = this.channels ? channelVersion(this.channels, channel, tool) : null;
    let offline = !this.client || this.connection.state !== "online";
    let summary = available ? this.manifests.get(`${tool}@${available}`) : undefined;
    const client = this.client;
    if (available && !summary && client && !offline) {
      try {
        summary = await client.summary(tool, available);
        this.manifests.set(`${tool}@${available}`, summary);
      } catch {
        offline = true;
      }
    }
    const here = this.installer.currentVersion(tool);
    const installed = self ? (here ?? this.options.version) : here;
    const running = self && this.options.version !== installed ? this.options.version : null;

    const found = new Map<string, { date: string | null; notes: string }>();
    let full = false;
    const manifests = [...(summary ? [summary] : []), ...this.installer.versions(tool).map((v) => v.manifest)];
    for (const m of manifests) {
      if (!m.history) continue;
      full = true;
      for (const e of m.history) if (!found.has(e.version) || (!found.get(e.version)!.date && e.date)) found.set(e.version, { date: e.date, notes: e.notes });
    }
    for (const m of manifests) if (!found.has(m.version) && m.notes.trim()) found.set(m.version, { date: null, notes: m.notes });

    const entries = [...found.entries()]
      .sort(([a], [b]) => compareVersions(b, a))
      .map(([version, e]) => ({
        version,
        date: e.date,
        notes: e.notes,
        installed: version === installed,
        available: version === available,
        coming: !!installed && !!available && compareVersions(version, installed) > 0 && compareVersions(version, available) <= 0,
      }));
    return { tool, name: self ? "AMO 平台" : this.toolName(tool).replace(/（独立版）$/, ""), installed, running, available, channel, entries, source: full ? "full" : "partial", offline };
  }

  async open(tool: string): Promise<OpenResult> {
    // The tray's 打开 too (the card greys its button): a second Studio beside the old one still quitting (2026-11-05).
    if (tool === "studio" && this.studioRestarting) return { ok: false, reason: "failed", message: RESTARTING };
    return this.openNow(tool);
  }

  private openNow(tool: string): Promise<OpenResult> {
    return tool === "notes" ? this.startNotes([]) : this.start(tool, []);
  }

  /**
   * 关闭 (a tool's card, the tray, 2026-10-29): the tool's exe again with --amo-quit; its running instance quits its own
   * way — Studio asks first when sessions are at work or a device uses its tasks, as its own 完全退出 does. A tool that
   * is not running quits at once.
   */
  async close(tool: string): Promise<OpenResult> {
    if (tool === "studio" && this.studioRestarting) return { ok: false, reason: "failed", message: RESTARTING };
    // An older tool, started before it knew --amo-quit, only comes to the front (2026-10-29, the user: 关闭 opened Studio
    // 0.9.7): said instead, with where it quits on its own. 便签 started through Studio is Studio's exe.
    const exeOf = tool === "notes" && !this.programs().notes && this.programs().studio ? "studio" : tool;
    const started = Date.now();
    // The processes known to be it (running.ts, 2026-11-04): they say which version runs, and 关闭 waits for them.
    const known = this.knownProcesses(tool, exeOf);
    const since = QUIT_SINCE[exeOf];
    if (since) {
      // 2026-10-30 (the user: 关闭 said Studio was 0.9.7 while 0.9.13 ran): any exe in an old version folder counted — a
      // helper it carries (Claude Code's exe), 便签 through an older Studio. Now only the tool's own exe counts, and Studio
      // says itself which version started it (/api/health), which is the one that gets --amo-quit. Windows is asked only
      // when nothing knows the running one (2026-11-04: it took 1.8 s of each 关闭).
      let old: string[];
      if (known.length) old = runningVersions(known.map((k) => k.exe), this.installer.toolDir(exeOf)).filter((v) => compareVersions(v, since) < 0);
      else {
        const health = exeOf === "studio" && tool === "studio" ? await studioHealth(readSettings(this.options.env).studioDataDir, this.options.fetch).catch(() => null) : null;
        const exe = basename(this.programs()[exeOf]?.exe ?? "").toLowerCase();
        const paths = health?.hostUp && health.version ? [] : await this.runningPaths().catch(() => [] as string[]);
        const said = health?.hostUp && health.version && /^\d+\.\d+\.\d+$/.test(health.version) ? [health.version] : [];
        old = [...said, ...runningVersions(exe ? paths.filter((p) => basename(p).toLowerCase() === exe) : paths, this.installer.toolDir(exeOf))].filter((v) => compareVersions(v, since) < 0);
      }
      if (old.length) {
        const name = this.toolName(tool).replace(/（独立版）$/, "");
        const where = exeOf === "studio" && tool === "studio" ? "Studio 托盘图标的右键「完全退出」" : `它自己托盘图标的右键「退出」`;
        return { ok: false, reason: "failed", message: `正在运行的 ${name} 是 ${old[0]} 打开的，这个版本还不认识平台的「关闭」，这次请用${where}。更新到 ${since} 以后再从平台打开的，就能在这里关了。` };
      }
    }
    const r = await (tool === "notes" ? this.startNotes([QUIT_ARG]) : this.start(tool, [QUIT_ARG]));
    if (r.ok) void this.settleClose(tool, known.map((k) => k.pid), started);
    return r;
  }

  /**
   * After 关闭 (2026-11-04, the user: slow): with the processes known, 正在关闭… at once and the card follows them the
   * moment they end; Windows is asked afterwards only for what may still run from the folder (Studio's Host, a helper).
   * Nothing known: as before, Windows asked after 4 s.
   */
  private async settleClose(tool: string, pids: number[], started: number): Promise<void> {
    if (!pids.length) {
      setTimeout(() => void this.quickRunning(this.toolIds()).then((r) => ((this.running = r), this.changed())).catch(() => undefined), 4000);
      return;
    }
    // Studio's Host quits with its shell: waited for too.
    const host = tool === "studio" ? studioHostPid(readSettings(this.options.env).studioDataDir) : null;
    const wait = host && !pids.includes(host) ? [...pids, host] : pids;
    this.results.set(tool, { tone: "busy", text: tool === "studio" ? "正在关闭…（有会话在跑时，Studio 会先问你）" : "正在关闭…" });
    this.changed();
    const left = await (this.options.waitForExit ?? waitForExit)(wait, CLOSE_WAIT_MS);
    if (this.results.get(tool)?.tone === "busy") this.results.delete(tool);
    logTiming(this.options.env, `关闭 ${tool}：${left.length ? `${CLOSE_WAIT_MS / 1000} 秒后进程 ${left.join("、")} 还在` : "已退出"}，用时 ${Date.now() - started} ms`);
    if (!left.length) this.running = { ...this.running, [tool]: false };
    this.changed();
    const after = await this.quickRunning([tool]).catch(() => null);
    if (after) {
      this.running = { ...this.running, ...after };
      this.changed();
    }
  }

  /** 显示 / 隐藏便签 (the tray). */
  async toggleNotes(): Promise<OpenResult> {
    return this.startNotes([TOGGLE_ARG]);
  }

  /** 便签's 待办 window or its settings (the tray, 2026-11-01). */
  async openNotes(what: "todo" | "settings"): Promise<OpenResult> {
    return this.startNotes([what === "todo" ? NOTES_TODO_ARG : NOTES_SETTINGS_ARG]);
  }

  /** 便签's 使用待办 (2026-11-01): its own settings file (constraint 1), on unless it says false. */
  notesTodo(): boolean {
    const env = this.options.env ?? process.env;
    const home = env.AMO_NOTES_HOME || (env.APPDATA ? join(env.APPDATA, "AMO Notes") : null);
    if (!home) return true;
    return readJsonFile<{ useTodo?: unknown }>(join(home, "settings.json"))?.useTodo !== false;
  }

  /** 便签: its own install, else through Studio, which carries it (`AMO Studio.exe --amo-app=notes`). */
  private startNotes(args: string[]): Promise<OpenResult> {
    const programs = this.programs();
    if (programs.notes || !programs.studio) return this.start("notes", args);
    return this.start("studio", ["--amo-app=notes", ...args]);
  }

  /** Whether 便签 can be had at all (installed, or through Studio). */
  notesAvailable(): boolean {
    const programs = this.programs();
    return !!(programs.notes || programs.studio);
  }

  private async start(tool: string, args: string[]): Promise<OpenResult> {
    const plan = planLaunch(tool, this.programs()[tool], { studioDataDir: readSettings(this.options.env).studioDataDir, env: this.options.env, name: this.toolName(tool).replace(/（独立版）$/, ""), server: this.account?.server ?? null, args });
    if (!plan.ok) return plan;
    let pid: number | void;
    try {
      pid = await (this.options.launch ?? startDetached)(plan.spec);
    } catch (err) {
      return { ok: false, reason: "failed", message: `没能${args.includes(QUIT_ARG) ? "关闭" : "打开"}：${message(err)}` };
    }
    // 关闭's wait is close()'s. What was started is remembered (layer 2): a tool already running gets the arguments and
    // the one started ends, which the record then says by itself.
    if (args.includes(QUIT_ARG)) return { ok: true };
    const as = args.includes("--amo-app=notes") ? "notes" : tool;
    if (typeof pid === "number") {
      this.strangers.delete(`${pid} ${plan.spec.file}`);
      this.launched.record(as, { pid, exe: plan.spec.file });
    }
    if (this.knownProcesses(as).length && !this.running[as]) {
      this.running = { ...this.running, [as]: true };
      this.changed();
    }
    // It takes a moment to show up among the processes (a tool that says so itself is known by then).
    setTimeout(() => void this.quickRunning(this.toolIds()).then((r) => ((this.running = r), this.changed())).catch(() => undefined), 2000);
    return { ok: true };
  }

  /** What the tray menu shows (tray.ts). */
  trayState(): TrayState {
    const studio = this.view().tools.find((t) => t.id === "studio");
    return {
      tools: this.installedTools(),
      notes: this.notesAvailable(),
      notesTodo: this.notesAvailable() && this.notesTodo(),
      studioRestart: studio?.studio?.restart === "ready",
      studioVersion: studio?.installed ?? null,
      click: readSettings(this.options.env).trayClick,
    };
  }

  async setTrayClick(to: TrayClick): Promise<void> {
    updateSettings({ trayClick: to }, this.options.env);
    this.changed();
  }

  /** Studio's card: its Host asked again (cheap: two small files and a local request), without the server or Windows. */
  async refreshStudio(): Promise<void> {
    await this.lookAtStudio(true);
    this.changed();
  }

  private looking: Promise<void> | null = null;

  /** Studio's Host asked, and when it does not answer how it stands (studio-host.ts); one look at a time. `again`: one begun from now on. */
  private async lookAtStudio(again = false): Promise<void> {
    if (again) await this.looking?.catch(() => undefined);
    return (this.looking ??= (async () => {
      const dataDir = readSettings(this.options.env).studioDataDir;
      this.studio = await studioHealth(dataDir, this.options.fetch);
      this.host = await this.hostWatch.look(dataDir, this.studio);
    })().finally(() => (this.looking = null)));
  }

  // ---- 后台 (R4-12, 2026-12-08)

  /** One thing done to the Host: on the data dir, with what it answers now, then looked at again. */
  private async hostAction(name: string, run: (dataDir: string, health: StudioHealth) => Promise<HostActionResult>): Promise<HostActionResult> {
    const dataDir = readSettings(this.options.env).studioDataDir;
    if (!dataDir) return { ok: false, message: "还没设 Studio 数据目录。" };
    if (this.studioRestarting) return { ok: false, message: RESTARTING };
    const r = await run(dataDir, await studioHealth(dataDir, this.options.fetch));
    logTiming(this.options.env, `${name}：${r.message}`);
    await this.refreshStudio();
    return r;
  }

  async stopStudioHost(): Promise<HostActionResult> {
    return this.hostAction("停止 Studio 后台", async (dataDir) => {
      const shell = studioShellPid(dataDir);
      if (shell && pidAlive(shell) && this.programs().studio) {
        const r = await this.close("studio");
        return r.ok ? { ok: true, message: "正在关闭 Studio 和后台。有会话在跑时，Studio 会先问你。" } : { ok: false, message: r.message };
      }
      const stop = await (this.options.stopStudio ?? ((dir: string) => stopStudio(dir, this.options.fetch)))(dataDir);
      if (!stop.ok) return { ok: false, message: stop.reason === "running" ? `${stop.running} 个会话进行中，没有停止。等它们停下再试。` : stop.message };
      const left = await (this.options.waitForExit ?? waitForExit)(stop.pids, CLOSE_WAIT_MS);
      return left.length ? { ok: false, message: `后台答应了停止，${CLOSE_WAIT_MS / 1000} 秒后还没退出（进程 ${left.join("、")}）。` } : { ok: true, message: "后台已停止。" };
    });
  }

  async endStudioHost(pid: number): Promise<HostActionResult> {
    return this.hostAction("强制结束 Studio 后台", (dataDir, health) => this.hostWatch.end(dataDir, pid, health));
  }

  async clearStudioLock(): Promise<HostActionResult> {
    return this.hostAction("清掉失效的锁", (dataDir, health) => this.hostWatch.clear(dataDir, health));
  }

  async showStudioLog(): Promise<HostActionResult> {
    const dataDir = readSettings(this.options.env).studioDataDir;
    const file = dataDir && join(dataDir, "host.log");
    if (!file || !existsSync(file)) return { ok: false, message: file ? `没有找到 ${file}。` : "还没设 Studio 数据目录。" };
    this.options.shell.showItem?.(file);
    return { ok: true, message: "已在资源管理器里选中 host.log。" };
  }

  async prepareLogPack(): Promise<LogPackFile[]> {
    await this.lookAtStudio(true);
    const tools = this.installer.tools().filter((t) => t !== SELF);
    const pack = await buildLogPack({
      env: this.options.env,
      dataDir: readSettings(this.options.env).studioDataDir,
      crashDumps: this.options.shell.crashDumps ?? null,
      host: this.host,
      versions: [`AMO 平台 ${this.options.version}（${this.channel() === "test" ? "测试通道" : "稳定通道"}）`, ...tools.map((t) => `${this.toolName(t)} ${this.installer.currentVersion(t) ?? "没装"}`)],
      accountName: this.account?.name ?? null,
    });
    this.logPack = pack;
    this.changed();
    return pack.map(({ text: _text, ...f }) => f);
  }

  async saveLogPack(): Promise<HostActionResult | null> {
    const pack = this.logPack;
    if (!pack) return { ok: false, message: "先看一眼清单再保存。" };
    const stamp = new Date().toLocaleString("sv-SE").replace(/[-:]/g, "").replace(" ", "-").slice(0, 13);
    const file = await this.options.shell.pickSaveFile?.("保存日志包", `AMO-日志-${stamp}.zip`);
    if (!file) return null;
    try {
      writeFileSync(file, zip(pack));
    } catch (err) {
      return { ok: false, message: `没能保存：${message(err)}` };
    }
    this.logPack = null;
    this.options.shell.showItem?.(file);
    return { ok: true, message: `已保存到 ${file}` };
  }

  /**
   * 重启 Studio (2026-10-29): the Host was started by an older Studio than the one installed. The Host is asked to stop
   * (never cutting sessions: with any at work it refuses, and that is said), the old shell quits with it; once both have
   * ended, the installed Studio opens as 打开 does (its data dir in AMO_STUDIO_DATA_DIR). Only when clicked (AGENTS.md,
   * constraint 6).
   */
  async restartStudio(): Promise<void> {
    const done = (tone: "ok" | "warn" | "error", text: string) => this.results.set("studio", { tone, text });
    if (this.studioRestarting) return;
    const dataDir = readSettings(this.options.env).studioDataDir;
    if (!dataDir) {
      done("error", "还没设 Studio 数据目录。");
      return this.changed();
    }
    if (this.tasks.has("studio")) {
      done("error", "Studio 正在安装或更新，等它做完再重启。");
      return this.changed();
    }
    this.studioRestarting = true;
    this.results.delete("studio");
    this.changed();
    // How long each step took (2026-11-04, the user: 重启 felt slow), in platform.log.
    const started = Date.now();
    const steps: string[] = [];
    const step = (name: string) => steps.push(`${name} ${Date.now() - started} ms`);
    try {
      // Before it quits: its shell removes the file.
      const shell = readOwnRunning(ownRunningFile("studio", this.options.env, dataDir));
      const stop = await (this.options.stopStudio ?? ((dir: string) => stopStudio(dir, this.options.fetch)))(dataDir);
      if (!stop.ok) {
        if (stop.reason === "running") done("warn", `${stop.running} 个会话进行中，没有重启。等它们停下后再重启 Studio。`);
        else done("error", stop.reason === "unsupported" ? `${stop.message}关掉它要在任务管理器里结束，或者重启电脑。` : stop.message);
        return;
      }
      step("后台答应关闭");
      const wait = this.options.waitForExit ?? waitForExit;
      let left = await wait(stop.pids, STUDIO_SHELL_GRACE_MS);
      // The Host may take longer (closing sessions' processes): the rest of the minute for it.
      if (stop.host !== undefined && left.includes(stop.host)) {
        await wait([stop.host], Math.max(0, started + STUDIO_STOP_WAIT_MS - Date.now()));
        left = await wait(left, 0);
      }
      step("旧进程退出");
      // 2026-11-05 (the user's 重启 to 0.9.39): the old shell (0.9.36) closed its windows and helpers, let go of its
      // single-instance lock and then never ended. With its Host gone it holds nothing — the sessions live in the Host,
      // its windows are closed — so it is ended rather than leaving the person to the task manager.
      let forced = false;
      if (stop.shell !== undefined && left.includes(stop.shell) && !(stop.host !== undefined && left.includes(stop.host))) {
        // Only when Windows says it is that very process (R4-4, 2026-12-07): a shell that crashed leaves its shell.json,
        // and its pid may be another program's by now. That one is let be: the old shell is gone. Not sure: not ended,
        // the person is told it still runs.
        const pid = stop.shell;
        const rec = shell?.pid === pid ? shell : null;
        const list = rec ? await this.processes().catch(() => [] as ProcessInfo[]) : [];
        if (rec && isStranger(rec, list, null)) left = left.filter((p) => p !== pid);
        else if (rec && isSurelyIt(rec, list)) {
          (this.options.killProcess ?? killProcess)(pid);
          forced = true;
          left = await wait(left, 5000);
          step("强制结束旧窗口进程");
        } else left = await wait(left, 0);
      }
      if (left.length) {
        done("error", `旧的 Studio 还没退出（进程 ${left.join("、")}，等了 ${Math.round((Date.now() - started) / 1000)} 秒），没有打开新版。它退出后点「打开」就是新版。`);
        return;
      }
      const opened = await this.openNow("studio");
      step("新版启动");
      const installed = this.installer.currentVersion("studio");
      const note = forced ? `（旧的 Studio 关掉窗口后 ${STUDIO_SHELL_GRACE_MS / 1000} 秒没退出，平台把它结束了；会话在后台里，不受影响）` : "";
      done(opened.ok ? "ok" : "error", opened.ok ? `已重启 Studio${installed ? `，现在是 ${installed}` : ""}${note}` : `旧的 Studio 已经退出，但新版没能打开：${opened.message}`);
      // The new Host takes a moment to answer: asked every half second until it does (it was once, after 5 s).
      if (opened.ok) void this.followStudioUp(dataDir, started);
    } finally {
      this.studioRestarting = false;
      await this.lookAtStudio(true);
      this.changed();
      logTiming(this.options.env, `重启 Studio：${steps.join("，") || "后台没有答应关闭"}`);
    }
  }

  /** After 重启 Studio: its card follows the new Host as soon as it answers, for up to 30 s. */
  private async followStudioUp(dataDir: string, started: number): Promise<void> {
    for (const until = Date.now() + 30_000; Date.now() < until; ) {
      await new Promise((r) => setTimeout(r, 500).unref?.());
      const health = await studioHealth(dataDir, this.options.fetch).catch(() => null);
      if (!health?.hostUp) continue;
      await this.lookAtStudio(true);
      this.changed();
      logTiming(this.options.env, `重启 Studio：新后台应答 ${Date.now() - started} ms`);
      return;
    }
    logTiming(this.options.env, "重启 Studio：新后台 30 秒没有应答");
  }

  // ---- settings

  async setChannel(channel: Channel): Promise<void> {
    updateSettings({ channel }, this.options.env);
    this.changed();
    await this.refresh();
  }

  async setOpenAtLogin(on: boolean): Promise<void> {
    this.options.shell.setOpenAtLogin(on, this.loginExe());
    updateSettings({ openAtLogin: on }, this.options.env);
    this.changed();
  }

  async setTheme(theme: "light" | "dark" | "system"): Promise<void> {
    if (theme !== "light" && theme !== "dark" && theme !== "system") return;
    updateSettings({ theme }, this.options.env);
    this.changed();
  }

  /** Studio's data dir: any folder outside the installed programs (an update replaces those folders). */
  async pickStudioDataDir(): Promise<void> {
    const current = readSettings(this.options.env).studioDataDir;
    const dir = await this.options.shell.pickFolder("选择 Studio 数据目录", current);
    if (!dir) return;
    const err = this.checkDataDir(dir);
    if (err) {
      this.results.set("studio", { tone: "error", text: err });
      return this.changed();
    }
    updateSettings({ studioDataDir: resolve(dir) }, this.options.env);
    this.results.delete("studio");
    await this.lookAtStudio(true);
    this.changed();
  }

  checkDataDir(dir: string): string | null {
    if (!isAbsolute(dir)) return "要选一个完整的文件夹路径。";
    const rel = relative(this.installer.appsDir, resolve(dir));
    if (!rel || (!rel.startsWith("..") && !isAbsolute(rel))) return "Studio 数据目录不能放在工具的安装文件夹里：更新时那里会整个换掉。换一个文件夹。";
    return null;
  }

  async openPath(which: "root" | "apps" | "studioData" | "settings"): Promise<void> {
    const v = this.view();
    const path = which === "root" ? v.dirs.root : which === "apps" ? v.dirs.apps : which === "settings" ? v.dirs.settings : v.dirs.studioData;
    if (path) await this.options.shell.openPath(path);
  }

  // ---- the platform's own updates (self-update.ts)

  /** <root>\apps\platform\current\<exe> when a platform is installed there. */
  private installedSelfExe(): string | null {
    const current = this.installer.versions(SELF).find((v) => v.current);
    return current ? currentExe(this.installer.appsDir, current.manifest.exe) : null;
  }

  private loginExe(): string | null {
    return loginItemExe(this.place, this.installedSelfExe());
  }

  private selfView(channel: Channel): SelfView {
    const installed = this.installer.currentVersion(SELF);
    const available = this.channels ? channelVersion(this.channels, channel, SELF) : null;
    return {
      place: this.place.kind,
      dir: this.place.kind === "dev" ? null : this.place.dir,
      entry: entryExe(this.place),
      entryState: this.entryState,
      standing: selfStanding({ place: this.place.kind, running: this.options.version, installed, available, installedThisRun: this.selfInstalledThisRun }),
      available,
      notes: available ? (this.manifests.get(`${SELF}@${available}`)?.notes ?? null) : null,
      installed,
      home: this.installer.toolDir(SELF),
      task: this.selfTask,
      result: this.selfResult,
    };
  }

  /**
   * 更新平台: the channel's platform installed into <root>\apps\platform by the same engine as the tools (the shared
   * files are linked, not downloaded) and made current. The running platform is not touched; 重启平台 switches to it,
   * and that one brings the entry (<root>\AMO Platform.exe) to its version. Starting with Windows stays on the entry.
   */
  async updateSelf(): Promise<void> {
    if (this.selfTask) return;
    const done = (tone: "ok" | "warn" | "error", text: string) => {
      this.selfResult = { tone, text };
      this.changed();
    };
    if (this.place.kind === "dev") return done("warn", "这是从源码启动的开发版，不自己更新。");
    const readonly = this.readonlyText();
    if (readonly) return done("error", readonly);
    const client = this.client;
    if (!client || !this.channels) return done("error", "现在连不上服务器，更新不了。");
    const version = channelVersion(this.channels, this.channel(), SELF);
    if (!version) return done("error", "这个通道里没有平台。");
    if (compareVersions(version, this.options.version) <= 0) return done("ok", `平台 ${this.options.version} 已是最新。`);
    const task: TaskView = { kind: "update", version, phase: "manifest", doneBytes: 0, totalBytes: 0, doneFiles: 0, totalFiles: 0, reused: 0 };
    this.selfTask = task;
    this.selfResult = null;
    this.changed();
    try {
      const r = await this.installer.install(SELF, version, client, (p: InstallProgress) => {
        Object.assign(task, p);
        this.changed();
      });
      this.selfInstalledThisRun = true;
      const reused = r.reused ? `（${r.reused} 个文件本机已经有了，没有重新下载）` : "";
      this.selfResult = { tone: "ok", text: `已装好 ${version}${reused}` };
    } catch (err) {
      this.selfResult = { tone: "error", text: `平台没更新成功：${this.failed(err)}` };
    } finally {
      this.selfTask = null;
      this.changed();
    }
  }

  /**
   * 用完整包更新 (2026-11-03, the user: when 更新平台 gets stuck — it did, 「中途断了（terminated）」 — there should be a way
   * out from here): the channel's platform as one zip, downloaded on Electron's own network stack and going on where it
   * stopped (also on a later click), unpacked with Windows' tar, then installed from the unpacked files like any update
   * (package-install.ts: each checked against the manifest; fresh, nothing linked from the tools' files). 重启平台 then
   * as after 更新平台. The zip and the unpacked folder are in apps\.downloads; the zip stays when it did not go through.
   */
  async updateSelfFull(): Promise<void> {
    if (this.selfTask) return;
    const done = (tone: "ok" | "warn" | "error", text: string) => {
      this.selfResult = { tone, text };
      this.changed();
    };
    if (this.place.kind === "dev") return done("warn", "这是从源码启动的开发版，不自己更新。");
    const readonly = this.readonlyText();
    if (readonly) return done("error", readonly);
    const client = this.client;
    if (!client || !this.channels) return done("error", "现在连不上服务器，更新不了。");
    const version = channelVersion(this.channels, this.channel(), SELF);
    if (!version) return done("error", "这个通道里没有平台。");
    if (compareVersions(version, this.options.version) <= 0) return done("ok", `平台 ${this.options.version} 已是最新。`);
    const task: TaskView = { kind: "update", version, phase: "manifest", doneBytes: 0, totalBytes: 0, doneFiles: 0, totalFiles: 0, reused: 0 };
    this.selfTask = task;
    this.selfResult = null;
    this.changed();
    const downloads = join(this.installer.appsDir, ".downloads");
    const zip = join(downloads, `${SELF}-${version}.zip`);
    const unpacked = join(downloads, `${SELF}-${version}`);
    try {
      const manifest = await client.manifest(SELF, version);
      task.phase = "package";
      this.changed();
      if (!existsSync(zip)) {
        mkdirSync(downloads, { recursive: true });
        let last = 0;
        await client.downloadPackage(
          SELF,
          version,
          zip,
          (got, total) => {
            task.doneBytes = got;
            task.totalBytes = Number.isFinite(total) ? total : 0;
            const t = Date.now();
            if (t - last >= 100) {
              last = t;
              this.changed();
            }
          },
          this.options.packageFetch,
        );
      }
      task.phase = "unpacking";
      this.changed();
      discard(unpacked, this.installer.appsDir);
      await (this.options.unpack ?? unpackZip)(zip, unpacked);
      await this.installer.install(SELF, version, packageSource(manifest, unpackedRoot(unpacked)), (p: InstallProgress) => {
        Object.assign(task, p);
        this.changed();
      }, { fresh: true });
      this.selfInstalledThisRun = true;
      discard(zip, this.installer.appsDir);
      this.selfResult = { tone: "ok", text: `已用完整包装好 ${version}` };
    } catch (err) {
      this.selfResult = { tone: "error", text: `用完整包也没更新成功：${this.failed(err)}${existsSync(zip) ? `（下载好的完整包在 ${zip}）` : ""}` };
    } finally {
      discard(unpacked, this.installer.appsDir);
      this.selfTask = null;
      this.changed();
    }
  }

  /**
   * 重启平台 (after an update) or 打开那个 (an older platform running while apps\platform has a newer one, when the
   * entry could not forward): the installed platform starts — from its real version folder, as the tools do
   * (launch.ts), so switching `current` later never meets a folder in use through the junction — and this one quits.
   * Not the entry: it still has the old files until the new platform brings them over, so it would only forward.
   * Only when clicked (AGENTS.md, constraint 6), and not while something is being installed. The tools started from
   * here are detached and keep running.
   */
  async restartSelf(): Promise<void> {
    const refuse = (text: string) => {
      this.selfResult = { tone: "error", text };
      this.changed();
    };
    if (this.place.kind === "dev") return refuse("这是从源码启动的开发版，不从这里重启。");
    if (this.selfTask || this.tasks.size) return refuse("正在安装或更新，等它做完再重启平台。");
    const exe = this.installedSelfExe();
    let file: string;
    try {
      if (!exe || !existsSync(exe)) throw new Error("missing");
      file = realpathSync(exe);
    } catch {
      return refuse(`${this.installer.toolDir(SELF)} 里没有装好的平台，先点「更新平台」。`);
    }
    const spec: LaunchSpec = { file, args: restartArgs(this.options.argv, this.options.pid ?? process.pid), cwd: dirname(file), env: startEnv(this.options.env) };
    try {
      if (!this.options.restart) throw new Error("这里不能重启");
      await this.options.restart(spec);
    } catch (err) {
      refuse(`没能重启平台：${message(err)}`);
    }
  }

  async dismissSelf(what: "result"): Promise<void> {
    if (what === "result") this.selfResult = null;
    this.changed();
  }

  // ---- 环境 (environment.ts): only looking, and links to the official pages

  private envChecker: EnvironmentChecker | null = null;

  /** The last check of what the tools run on, or a new one (重新检测: `fresh`). */
  async environment(fresh = false): Promise<EnvironmentView> {
    // Studio's own SDK, when it is installed, tells an outdated Claude Code as Studio's 设置 → 模型 does.
    // AMO_PLATFORM_NPM_REGISTRY: another registry for the newest versions (tests point it nowhere).
    const registry = this.options.env.AMO_PLATFORM_NPM_REGISTRY;
    this.envChecker ??= new EnvironmentChecker(() => ({ env: this.options.env, sdkClaudeCodeVersion: studioSdkClaudeCodeVersion(this.programs().studio?.dir), ...(registry ? { latest: (pkg: string) => latestVersion(pkg, fetch, 8000, registry) } : {}), sources: { claude: () => claudeSources(this.claudeOptions()), codex: () => codexSources(this.codexOptions()), agy: () => agySources(this.agyOptions()) } }));
    return this.envChecker.check(fresh);
  }

  private serverAccount(): { server: string; key: string } | null {
    return this.account ? { server: this.account.server, key: this.account.key } : null;
  }

  /** Claude Code 安装 / 更新's sources (claude-install.ts): the account's server, Anthropic (AMO_PLATFORM_CLAUDE_BASE in tests). */
  private claudeOptions() {
    const base = this.options.env.AMO_PLATFORM_CLAUDE_BASE;
    return { env: this.options.env, account: this.serverAccount(), ...(this.options.fetch ? { fetch: this.options.fetch } : {}), ...(base ? { base } : {}) };
  }

  /** Codex 安装 / 更新's sources (codex-install.ts): the account's server, npm (AMO_PLATFORM_NPM_REGISTRY in tests). */
  /** Antigravity CLI 安装 / 更新's sources (agy-install.ts): the account's server, Google's updater (AMO_PLATFORM_AGY_BASE in tests). */
  private agyOptions() {
    const base = this.options.env.AMO_PLATFORM_AGY_BASE;
    return { env: this.options.env, account: this.serverAccount(), ...(this.options.fetch ? { fetch: this.options.fetch } : {}), ...(base ? { base } : {}) };
  }

  private codexOptions() {
    const registry = this.options.env.AMO_PLATFORM_NPM_REGISTRY;
    return { env: this.options.env, account: this.serverAccount(), ...(this.options.fetch ? { fetch: this.options.fetch } : {}), ...(registry ? { registry } : {}) };
  }

  private envUpdating: string | null = null;
  private envTask: EnvTaskView | null = null;
  private envTaskSent = 0;
  private envSpeed: { at: number; done: number }[] = [];

  /** Where a download waits between tries: the platform's own folder, as the tools' downloads (2026-10-28). */
  envDownloadsDir(id: "claude" | "codex" | "agy"): string {
    return join(this.place.root, "downloads", id === "claude" ? "claude-code" : id === "agy" ? "antigravity-cli" : "codex");
  }

  /**
   * 安装 / 更新 Claude Code (2026-11-03, plans/done/claude-code-mirror.md): from the team server's mirror when it has the
   * version, else Anthropic; the progress goes out with the view (at most every 300 ms while downloading).
   */
  private async installHere(it: EnvItemView, from: EnvFrom, view: EnvironmentView): Promise<EnvUpdateResult> {
    const install = it.install!;
    const version = from === "server" ? install.server?.version : install.official?.version;
    if (!version) return { ok: false, message: from === "server" ? "团队服务器上现在没有备好的版本：点「重新检测」看看。" : "没连上官方，不知道最新版：点「重新检测」看看。", view };
    if (install.blocked) return { ok: false, message: install.blocked.text, view };
    const npm = it.id === "codex" ? firstOnPath(["npm.cmd"], this.options.env) : null;
    if (it.id === "codex") {
      if (!npm) return { ok: false, message: "没找到 npm。", view };
      const busy = await this.codexRunning(it);
      if (busy) return { ok: false, message: busy, view };
    }
    this.envUpdating = it.id;
    this.envSpeed = [];
    this.envTask = { id: it.id, version, from, phase: "manifest", done: 0, total: null, bytesPerSec: 0 };
    this.changed();
    const onProgress = (p: EnvInstallProgress) => {
      const now = Date.now();
      if (p.phase === "downloading") {
        this.envSpeed.push({ at: now, done: p.done });
        while (this.envSpeed.length > 2 && now - this.envSpeed[0]!.at > 5000) this.envSpeed.shift();
      }
      const first = this.envSpeed[0];
      const secs = first ? (now - first.at) / 1000 : 0;
      const phaseChanged = this.envTask?.phase !== p.phase;
      this.envTask = { id: it.id, version, from, phase: p.phase, done: p.done, total: p.total, bytesPerSec: first && secs > 0.5 ? Math.round((p.done - first.done) / secs) : (this.envTask?.bytesPerSec ?? 0) };
      if (phaseChanged || now - this.envTaskSent >= 300) {
        this.envTaskSent = now;
        this.changed();
      }
    };
    try {
      const common = { downloadsDir: this.envDownloadsDir(it.id as "claude" | "codex" | "agy"), runEnv: startEnv(this.options.env), onProgress };
      let setup: string | null = null;
      if (it.id === "claude") await installClaude(version, from, { ...this.claudeOptions(), ...common, runningPaths: () => this.runningPaths(), ...(this.options.claudeRun ? { run: this.options.claudeRun } : {}) });
      else if (it.id === "agy") setup = (await installAgy(version, from, { ...this.agyOptions(), ...common, runningPaths: () => this.runningPaths(), ...(this.options.agyRun ? { run: this.options.agyRun } : {}) })).setup;
      else await installCodex(version, from, { ...this.codexOptions(), ...common, npm: npm!, ...(this.options.npmRun ? { run: this.options.npmRun } : {}) });
      const fresh = await this.environment(true);
      const now = fresh.items.find((i) => i.id === it.id);
      const how = `从${SOURCE_NAME[from]}下载`;
      const done = now?.version ? `已${it.version ? "更新" : "安装"}，现在是 ${now.version}（${how}）` : `已装好 ${version}（${how}）。还显示没装的话，退出平台再打开（新装的程序要平台重新读 PATH）。`;
      return { ok: true, message: setup ? `${done}。${setup}` : done, view: fresh };
    } catch (err) {
      const fresh = await this.environment(true).catch(() => view);
      return { ok: false, message: err instanceof InstallError ? err.message : `没装成功：${message(err)}`, view: fresh };
    } finally {
      this.envUpdating = null;
      this.envTask = null;
      this.changed();
    }
  }

  /**
   * Codex is not replaced while a codex.exe from its npm folder runs (Studio's Codex runs one in the background): Windows
   * would refuse halfway. What to say, or null when nothing holds it.
   */
  private async codexRunning(it: EnvItemView): Promise<string | null> {
    const dir = this.options.env.APPDATA ? join(this.options.env.APPDATA, "npm", "node_modules", "@openai", "codex").toLowerCase() + "\\" : null;
    if (!dir || !it.version) return null;
    const paths = await this.runningPaths().catch(() => [] as string[]);
    if (!paths.some((p) => p.toLowerCase().startsWith(dir))) return null;
    return `${it.name} 正在运行（Studio 的 Codex 会话在后台开着它，或者终端里开着 codex），这时 Windows 不让替换它：先在托盘里「完全退出 Studio」、关掉终端里的 codex，再更新。`;
  }

  /**
   * 更新 on the 环境 page (2026-10-29, the user: like cc-switch; only when clicked): Claude Code or Codex to npm's latest,
   * the way it was installed (npm, or Claude Code's own `claude update`); then checked again. Codex is not replaced while
   * a codex.exe from its folder runs (Studio's Codex runs one in the background): Windows would refuse halfway.
   * Claude Code and Codex the platform installs itself (item.install, 2026-11-03): from `from`, the block clicked.
   */
  async updateEnvironment(id: string, from?: unknown): Promise<EnvUpdateResult> {
    if (this.envUpdating) return { ok: false, message: "正在更新另一项，等它做完。", view: null };
    const view = await this.environment();
    const it = view.items.find((i) => i.id === id);
    if (it?.install) return this.installHere(it, from === "server" ? "server" : "official", view);
    const plan = it ? (updatePlan(it.id, it.path, this.options.env) ?? (it.id === "agy" ? agyWingetPlan(it.path, this.options.env) : null)) : null;
    if (!it || !plan) return { ok: false, message: "这一项不能在这里更新。", view };
    if (plan.packageDir) {
      const dir = plan.packageDir.toLowerCase() + "\\";
      const paths = await this.runningPaths().catch(() => [] as string[]);
      if (paths.some((p) => p.toLowerCase().startsWith(dir))) return { ok: false, message: `${it.name} 正在运行（Studio 的 Codex 会话在后台开着它，或者终端里开着 codex），这时 Windows 不让替换它：先在托盘里「完全退出 Studio」、关掉终端里的 codex，再更新。`, view };
    }
    this.envUpdating = id;
    try {
      const run = await (this.options.runUpdate ?? runUpdate)(plan, startEnv(this.options.env));
      const fresh = await this.environment(true);
      const now = fresh.items.find((i) => i.id === id);
      if (!run.ok) {
        const tail = run.out.trim().split(/\r?\n/).slice(-4).join("\n");
        return { ok: false, message: `没更新成功（${run.reason === "timeout" ? "等了 5 分钟还没做完" : plan.how + " 出错"}）${tail ? "：\n" + tail : ""}`, view: fresh };
      }
      return { ok: true, message: now?.version ? `已更新，现在是 ${now.version}` : "已运行更新，重新检测看看", view: fresh };
    } finally {
      this.envUpdating = null;
    }
  }

  /** 去下载: the item's official page (the platform's own list, https only) in the system browser. */
  async openDownload(id: string): Promise<void> {
    const url = downloadUrl(id);
    if (url) await this.options.shell.openExternal?.(url);
  }

  /** 复制: Claude Code's PowerShell install command. */
  async copyInstallCommand(): Promise<void> {
    this.options.shell.copyText?.(CLAUDE_INSTALL_COMMAND);
  }

  /** Where platform.json is (for the settings page). */
  settingsFile(): string {
    return platformFile(this.options.env);
  }
}
