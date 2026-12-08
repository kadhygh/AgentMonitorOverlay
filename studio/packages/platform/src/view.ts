// What the platform's window shows, as the main process hands it over (platform:view). Types only: the page
// (packages/ui/src/platform) imports them too, so nothing here may need Node.
import type { EnvironmentView, EnvTaskView, EnvUpdateResult } from "./environment-view.js";

export type Channel = "stable" | "test";

export interface TaskView {
  kind: "install" | "update" | "rollback" | "uninstall";
  version: string | null;
  /** manifest → linking → downloading → switching; 用完整包: manifest → package (the zip) → unpacking → linking → … */
  phase: "manifest" | "linking" | "downloading" | "switching" | "removing" | "package" | "unpacking";
  doneBytes: number;
  totalBytes: number;
  doneFiles: number;
  totalFiles: number;
  /** Files brought over from the version before (hard links), not downloaded. */
  reused: number;
}

export interface StudioHealthView {
  /** Studio's Host answers on its data dir's host.json. */
  hostUp: boolean;
  /** Sessions running, when the Host says (/api/health → running); null when it does not. */
  sessions: number | null;
  /** The Studio version that started the Host (/api/health → version, 2026-10-29): "dev" from the sources; null when an older Host does not say. */
  version: string | null;
  /**
   * 重启 Studio (system.ts's studioRestart): "ready" — the Host is older than the installed Studio and nothing is at work;
   * "busy" — older, but sessions are at work (not until they stop); "unsupported" — a Host too old to say its version or
   * be asked to stop; "none".
   */
  restart: "none" | "ready" | "busy" | "unsupported";
  /** 重启 Studio is under way: stopping the old one, then opening the installed one. */
  restarting: boolean;
}

/** 后台 (R4-12, studio-host.ts): how Studio's Host stands. Null where it is not known: never shown as 0. */
export interface StudioHostView {
  /**
   * no-dir: the platform has no Studio data dir. none: not running. starting. ok: it answers. waiting: it has not answered
   * for less than half a minute. silent: for longer. foreign: gone, and its pid is another program's. unsure: no answer,
   * and it cannot be told whether the pid is the Host's.
   */
  kind: "no-dir" | "none" | "starting" | "ok" | "waiting" | "silent" | "foreign" | "unsure";
  pid: number | null;
  /** The exe's name of what has the pid. */
  name: string | null;
  version: string | null;
  /** Since when it runs (ms). */
  since: number | null;
  sessions: number | null;
  dataDir: string | null;
  /** starting: the step it said last. */
  step: string | null;
  /** Since when the platform gets no answer (ms). */
  silentSince: number | null;
  /** host.lock is there and its Host is gone. */
  staleLock: boolean;
  /** 强制结束 / 清掉失效的锁 can be clicked; whyNotEnd says why not for a Host that is there. */
  canEnd: boolean;
  whyNotEnd: string | null;
  canClear: boolean;
}

export interface HostActionResult {
  ok: boolean;
  message: string;
}

/** 打包日志: a file that goes into the zip. */
export interface LogPackFile {
  name: string;
  what: string;
  /** Only its end, and how much. */
  note: string | null;
  size: number;
}

export interface ToolView {
  id: string;
  name: string;
  desc: string;
  /** The version the chosen channel has, or null when the channel does not have this tool. */
  available: string | null;
  /** That version's notes (Markdown), as published. */
  notes: string | null;
  /** The version `current` points at, or null when not installed. */
  installed: string | null;
  /** How the installed version stands against the channel's. */
  standing: "not-installed" | "latest" | "update" | "ahead" | "not-in-channel";
  /** The version 回滚 goes back to (the other one kept), if any. */
  rollbackTo: string | null;
  /** A process runs from this tool's folder. */
  running: boolean;
  /** A short line under the status (e.g. Studio already brings the Reviewer). */
  hint: string | null;
  task: TaskView | null;
  /** How the last action on it ended, until the next one; busy: one under way (正在关闭…). */
  result: { tone: "ok" | "warn" | "error" | "busy"; text: string } | null;
  /** Studio only: whether its Host runs and how many sessions it has going (read only). */
  studio: StudioHealthView | null;
}

/** How the running platform stands against its own updates (self-update.ts's selfStanding). */
export type SelfStanding = "dev" | "latest" | "update" | "restart" | "newer-here";

/** The platform's own updates (设置 → 平台更新, and the hint in the title bar). */
export interface SelfView {
  /** dev: from the sources; installed: from <root>\apps\platform; outer: the entry, <root>\AMO Platform.exe (self-update.ts). */
  place: "dev" | "installed" | "outer";
  /** The folder the running platform's program is in (null in development). */
  dir: string | null;
  /** The entry the person double-clicks (<root>\AMO Platform.exe); null in development. */
  entry: string | null;
  /** Run from apps\platform: whether the entry was brought to this version (entry.ts) — "absent" when there is no entry. */
  entryState: "current" | "failed" | "absent" | null;
  standing: SelfStanding;
  /** The version the chosen channel has, or null. */
  available: string | null;
  notes: string | null;
  /** The version <root>\apps\platform\current points at, or null. */
  installed: string | null;
  /** Where the platform's updates go (<root>\apps\platform). */
  home: string;
  task: TaskView | null;
  result: { tone: "ok" | "warn" | "error"; text: string } | null;
}

/**
 * 更新记录 (2026-11-06, the user: the notes shown once on the card were gone after ×; one place to see the version to
 * come, the one here, and the ones before with their notes). Asked for when opened (PlatformCalls.changelog), not part
 * of every view: Studio's runs to some 50 KB.
 */
export interface ChangelogView {
  tool: string;
  name: string;
  /** The version in use here: the tool's `current`; for the platform, the one installed, else the one running. */
  installed: string | null;
  /** The platform only: the version running, when it is not the one installed (重启平台 not clicked yet). */
  running: string | null;
  /** The version the chosen channel has, or null. */
  available: string | null;
  channel: Channel;
  /** Newest first. */
  entries: ChangelogEntry[];
  /**
   * "full": a manifest carried the whole history (published since 2026-11-06); "partial": only the notes of the
   * versions this machine knows (the one offered, the ones installed) — published before that.
   */
  source: "full" | "partial";
  /** The server could not be asked: what is installed here only. */
  offline: boolean;
}

export interface ChangelogEntry {
  version: string;
  date: string | null;
  notes: string;
  /** The version in use here. */
  installed: boolean;
  /** The version the channel offers. */
  available: boolean;
  /** Newer than the one in use and not past the one offered: what updating brings. */
  coming: boolean;
}

/** The platform's folder (self-update.ts's root) and whether it can hold the tools (root-check.ts). */
export interface RootView {
  path: string;
  /** False: nothing can be installed or updated; 工具 says to move the folder. */
  writable: boolean;
  /** Network and removable drives work, with a warning; "unknown" until Windows has said (or when it does not). */
  drive: "local" | "network" | "removable" | "unknown";
}

/** 账号 (2026-10-28: moved here from the relay client): what the team server says of the account (GET /api/me). */
export interface ProfileView {
  /** The team server's name (e.g. 「策划组」), "" when it has none. */
  service: string;
  /** 负责什么. */
  role: string;
  /** "" for none: the account name is shown. */
  nick: string;
  /** A data: URL, or null for the initial on a colour. */
  avatar: string | null;
}

export interface PlatformView {
  /** 后台 (R4-12): there without a login too. */
  host: StudioHostView;
  /** The platform's own version. */
  version: string;
  self: SelfView;
  testMode: boolean;
  account: { server: string; name: string } | null;
  /** The account's profile: read with the channels (refresh); `profile` stays what was last read when a read fails. */
  profile: { state: "idle" | "loading" | "ready" | "error"; data: ProfileView | null; message: string | null };
  /** The login page: why it is shown again (a key that stopped working), or why the last try failed. */
  loginError: string | null;
  loggingIn: boolean;
  /** Recent servers, newest first (at most 3). */
  servers: string[];
  /** For the login form: the name last used. */
  lastName: string | null;
  channel: Channel;
  /** Started with --channel: the setting cannot change it for this run. */
  channelFromArgs: boolean;
  connection: { state: "idle" | "checking" | "online" | "offline"; message: string | null };
  tools: ToolView[];
  root: RootView;
  dirs: { root: string; apps: string; studioData: string | null; settings: string };
  openAtLogin: boolean;
  /** 设置 → 主题 (2026-10-29): the main process makes every window (and the tray menu) follow it. */
  theme: "light" | "dark" | "system";
  /** 环境 → 安装 / 更新 Claude Code under way (2026-11-03), or null. */
  envTask: EnvTaskView | null;
}

/** What the page can ask the main process to do (platform:call). */
export interface PlatformCalls {
  login(server: string, name: string, password: string): Promise<void>;
  /** Makes an account on the team server and logs in with it; the error comes back to the form (not loginError). */
  register(input: RegisterForm): Promise<RegisterResult>;
  /** For the register form: whether the server is there and wants the invite passphrase. */
  serverInfo(server: string): Promise<ServerCheck>;
  logout(): Promise<void>;
  /** 账号: the profile read again from the team server. */
  loadProfile(): Promise<void>;
  /** 账号's 保存: the nickname, picture and 负责什么 on the team server (PATCH /api/me); errors come back to the page. */
  saveProfile(patch: ProfilePatch): Promise<ProfileSaveResult>;
  refresh(): Promise<void>;
  install(tool: string): Promise<void>;
  rollback(tool: string): Promise<void>;
  uninstall(tool: string): Promise<void>;
  open(tool: string): Promise<OpenResult>;
  /** 关闭 (2026-10-29): the running tool quits its own way (Studio asks first when sessions are at work, as its 完全退出 does). */
  close(tool: string): Promise<OpenResult>;
  /**
   * 重启 Studio (2026-10-29): the running Studio and its Host stop (refused by the Host while sessions are at work), then
   * the installed Studio opens. Only when clicked (AGENTS.md, constraint 6).
   */
  restartStudio(): Promise<void>;
  /** 后台's 停止 (R4-12): Studio's own 完全退出 while it is open, else its Host asked to stop; with sessions at work neither goes without the person. */
  stopStudioHost(): Promise<HostActionResult>;
  /** 强制结束: a Host that does not answer, `pid` as the person was shown it; not certain, not ended. */
  endStudioHost(pid: number): Promise<HostActionResult>;
  clearStudioLock(): Promise<HostActionResult>;
  /** host.log, selected in Explorer. */
  showStudioLog(): Promise<HostActionResult>;
  /** 打包日志: what would go in; saveLogPack writes just that where the person picks, null when they did not. */
  prepareLogPack(): Promise<LogPackFile[]>;
  saveLogPack(): Promise<HostActionResult | null>;
  /** Studio's card: its Host asked again (opening 工具, every 10 s while the window is shown). */
  refreshStudio(): Promise<void>;
  setChannel(channel: Channel): Promise<void>;
  setOpenAtLogin(on: boolean): Promise<void>;
  setTheme(theme: "light" | "dark" | "system"): Promise<void>;
  pickStudioDataDir(): Promise<void>;
  openPath(which: "root" | "apps" | "studioData" | "settings"): Promise<void>;
  dismiss(tool: string): Promise<void>;
  /** 更新记录 of a tool, or of the platform itself ("platform"). */
  changelog(tool: string): Promise<ChangelogView>;
  /** 环境 (environment-view.ts): the last check, or a new one. */
  environment(fresh?: boolean): Promise<EnvironmentView>;
  /** 环境 → 更新 (2026-10-29): Claude Code or Codex to the newest version, the way it was installed; checked again after. */
  updateEnvironment(id: string, from?: "server" | "official"): Promise<EnvUpdateResult>;
  openDownload(id: string): Promise<void>;
  copyInstallCommand(): Promise<void>;
  /** 更新平台: the channel's platform into <root>\apps\platform, made current; the running one stays until 重启平台. */
  updateSelf(): Promise<void>;
  /** 用完整包更新 (2026-11-03): the platform from one zip, when 更新平台 does not go through. */
  updateSelfFull(): Promise<void>;
  /** 重启平台 / 打开那个: <root>\apps\platform\current's platform starts and this one quits. */
  restartSelf(): Promise<void>;
  /** 知道了 on the platform's update result. */
  dismissSelf(what: "result"): Promise<void>;
}

export interface RegisterForm {
  server: string;
  name: string;
  password: string;
  /** 负责什么, may be empty. */
  role: string;
  /** Only when the server wants one. */
  passphrase?: string;
}

/** `code` as @amo-studio/account's AccountError: conflict = the name is taken, unauthorized = the passphrase is wrong. */
export type RegisterResult = { ok: true } | { ok: false; code: string; message: string };

/** Only what is given changes (@amo-studio/account's ProfilePatch); avatar null for the initial. */
export interface ProfilePatch {
  nick?: string;
  role?: string;
  avatar?: string | null;
}

export type ProfileSaveResult = { ok: true } | { ok: false; message: string };

export type ServerCheck = { ok: true; name: string | null; invite: boolean } | { ok: false; message: string };

export type OpenResult ={ ok: true } | { ok: false; reason: "need-studio-dir" | "not-installed" | "failed"; message: string };
