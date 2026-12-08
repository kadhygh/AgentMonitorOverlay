import { crashDumpsChoice, listCrashDumps, platformChannel, startCrashDumps } from "@amo-studio/account";
import { app, BrowserWindow, clipboard, crashReporter, dialog, ipcMain, Menu, nativeImage, nativeTheme, powerSaveBlocker, screen, shell, Tray } from "electron";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connectHost, HostStartError, keepHostAlive, startErrorText, startPhaseLabel, putHostJson, readHostJson, requestShutdown, stopHost, waitForExit, type HostConnection, type HostLinkOptions, type HostStartPhase } from "./host-link.js";
import { remoteInUse, remoteQuitNote, type RemoteState } from "@amo-studio/protocol";
import { createFocusWindow, displays, focusResizer, letTitleDragsMove, mainBounds, pagePressed, recoverLostClicks, refitFocusWindow, rescaleFocusWindow, setFocusActivatable, ShellPrefs, UI_SCALES, uiScaleOk } from "./focus-window.js";
import { centreIn, displayFor } from "./placement.js";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { platformDataDir, removeStudioRunning, resolveDataDir, staleSetupProfiles, writeStudioRunning } from "./paths.js";
import { runSetup, SETUP_TEMP_PROFILE } from "./setup.js";
import { StartWindow, type HostStanding } from "./start-window.js";
import { endHost, hostEndText, hostLookText, lookAtHost } from "@amo-studio/locate/studio-host";
import { installNotesLink } from "./notes-link.js";
import { findRelayExe, openInRelay } from "./relay-link.js";
import { installCopyImage, installSaveFile, installWindowControls, sendMaximized, setupReviewWindows, setupViewerWindows } from "@amo-studio/reviewer";
import { TrayMenu, type MenuEntry } from "@amo-studio/traymenu";
import { installMarksWindow } from "./marks-window.js";
import { installCanvasWindow } from "./canvas-window.js";
import { installPlanWindows } from "./plan-window.js";
import { installCoworkStartWindows } from "./cowork-start-window.js";
import { installRoundWindows } from "./round-window.js";
import { installDeskWindows } from "./desk-windows.js";
import { ResizeTrace } from "./resize-trace.js";
import { setupBotFlight } from "./bot-window.js";
import { installFolderIpc } from "./folders.js";

// Electron main process: single instance, connects to (or starts) the resident Host, and opens the workbench window.
// Env:
//   AMO_STUDIO_DATA_DIR   data dir (default: studio/.data in development; the portable build's saved choice or
//                         data/ next to the exe, see paths.ts)
//   AMO_STUDIO_PORTABLE_DIR  tests: behave as the portable build installed in this folder
//   AMO_STUDIO_DEV_URL    load the UI from the Vite dev server instead of the Host
//   AMO_STUDIO_TEST=1     test mode: hidden window that never takes focus, Host stops with the app, no tray icon (its
//                         menu is reached through globals instead)
//   AMO_STUDIO_PORT       Host port (tests use 0)
// The tray (2026-10-29, the user): × on the workbench only hides it; Studio and the Host stay, sessions go on. The tray
// icon (or starting Studio again) brings the window back; its 完全退出 stops the Host too (POST /api/shutdown, asking
// first when sessions are at work), and so does the AMO platform's 重启 Studio — either way this shell quits with it.

const here = dirname(fileURLToPath(import.meta.url));
const studioRoot = resolve(here, "..", "..", "..");
const testMode = process.env.AMO_STUDIO_TEST === "1";
/** Window and taskbar icon (the exe's own icon is set when packaging). */
const APP_ICON = join(here, "..", "assets", "icon.png");
/** Studio's version, handed to the Host it starts (its /api/health says it, for the AMO platform); "dev" from the sources. */
const STUDIO_VERSION = app.isPackaged ? app.getVersion() : "dev";
// The portable build is Electron itself with Studio in resources/app; the exe's folder is the portable root.
const portableDir = process.env.AMO_STUDIO_PORTABLE_DIR ?? (app.isPackaged ? dirname(process.execPath) : null);
const dataChoice = resolveDataDir({ env: process.env, portableDir, studioRoot, platformDataDir: app.isPackaged ? platformDataDir(app.getAppPath(), process.env) : null });
const dataDir = dataChoice.dataDir;

// Experiments for the resize flicker (2026-10-15; off unless set when starting the app): use the GPU even when
// Chromium's blocklist says not to, and the system title bar instead of the page-drawn one.
if (process.env.AMO_STUDIO_GPU === "ignore-blocklist") app.commandLine.appendSwitch("ignore-gpu-blocklist");
// Pages build no accessibility tree (2026-10-20). When a program reads a window through UI Automation (word pickers,
// translators, some input methods), its page sends this process its whole tree and every change to it, and this
// process handles them on its main thread: opening a 2879-line prefab in the viewer (33k elements) held it up for 18 s,
// freezing every window, Focus on top of all others included. Screen readers and such tools then see no text in
// Studio; AMO_STUDIO_A11Y=1 turns it back on.
if (process.env.AMO_STUDIO_A11Y !== "1") app.commandLine.appendSwitch("disable-renderer-accessibility");
const nativeFrame = process.env.AMO_STUDIO_NATIVE_FRAME === "1";
/** The main window's smallest size, and whether the window itself keeps it (the old way; see createMainWindow). */
const MAIN_MIN = { width: 960, height: 600 };
const windowMinSize = process.env.AMO_STUDIO_WINDOW_MIN === "1";

// Chromium's profile (localStorage, caches) and the single-instance lock live in userData. Without this it is the
// generic %APPDATA%\Electron, shared by every run: tests saw each other's remembered model, and a test run could
// collide with a Studio the person has open. Keep it with the data dir instead (set before the lock is taken).
// First run of the portable build: the data dir is not chosen yet, so the setup window gets a throwaway profile.
app.setPath("userData", dataChoice.firstRun ? SETUP_TEMP_PROFILE(tmpdir()) : join(dataDir, "electron"));

let host: HostConnection | null = null;
let stopKeepAlive: (() => void) | null = null;
/** 启动窗口 (R3-11): while the Host starts; closed once the workbench window shows. */
let startWindow: StartWindow | null = null;
/** The Host stopped answering while Studio is open (R4-11): the same window, until it answers or the person is done with it. */
let silentWindow: StartWindow | null = null;
let mainWindow: BrowserWindow | null = null;
let focusWindow: BrowserWindow | null = null;
/** 拖拽调整大小: the open Focus window's resizer (focusResizer). */
let resizeFocus: ((phase: "start" | "move" | "end") => void) | null = null;
let tray: Tray | null = null;
/** The app is quitting: the workbench window really closes (otherwise × only hides it). */
let appQuitting = false;
/** 完全退出 is under way (asking, stopping the Host). */
let quittingCompletely = false;
/** Resize trace (logs/resize-trace.log), made once the app is ready. */
let trace: ResizeTrace | null = null;
/** Whether the Focus window lets clicks through right now (点击穿透), for the trace. */
let focusIgnoring = false;
/** What each Focus page last asked for (a new Focus window starts over). */
const focusMouseSet = new WeakMap<Electron.WebContents, boolean>();
/** 界面大小 one step (Ctrl + = / - / 0), set up with the IPC handlers. */
let stepUiScaleRef: (dir: 1 | -1 | 0) => void = () => undefined;
const prefs = new ShellPrefs(dataDir);
// 崩溃转储 (2026-11-10): Crashpad minidumps in <data>\electron\Crashpad, on by default on the platform's test channel;
// 设置 → 维护 turns it on or off (from the next start). Tests leave it off unless AMO_CRASH_DUMPS says otherwise.
const crashDumps = dataChoice.firstRun ? null : startCrashDumps({ app, crashReporter }, "AMO Studio", crashDumpsChoice(prefs.crashDumps()), testMode);
const reviews = setupReviewWindows({ url: () => (host ? (process.env.AMO_STUDIO_DEV_URL ?? `${host.url}/`) : null), preload: join(here, "preload.cjs"), icon: APP_ICON, testMode, bySession: true });
// The angry robot that flies about the screen when something waited too long (2026-10-15 evening).
const bot = setupBotFlight({
  url: () => (host ? (process.env.AMO_STUDIO_DEV_URL ?? `${host.url}/`) : null),
  preload: join(here, "preload.cjs"),
  testMode,
  scale: () => prefs.uiScale(),
  onCaught: () => focusWindow?.webContents.send("amo:bot-caught"),
  note: (what) => trace?.note("bot", what),
});
const viewers = setupViewerWindows({ url: () => (host ? (process.env.AMO_STUDIO_DEV_URL ?? `${host.url}/`) : null), preload: join(here, "preload.cjs"), icon: APP_ICON, testMode, bySession: true });

/** Focus is on by default for people and off in tests unless a test turns it on. */
function setFocusVisible(on: boolean): void {
  prefs.setFocus(on);
  if (on && !focusWindow && host) {
    focusWindow = createFocusWindow({
      url: process.env.AMO_STUDIO_DEV_URL ?? `${host.url}/`,
      preload: join(here, "preload.cjs"),
      testMode,
      scale: prefs.uiScale(),
      saved: prefs.focusPos(),
      base: prefs.focusSize(),
      onMoved: (pos) => prefs.setFocusPos(pos),
    });
    const win = focusWindow;
    resizeFocus = focusResizer(win, {
      testMode,
      scale: () => win.webContents.getZoomFactor() || prefs.uiScale(),
      done: (base, at) => {
        prefs.setFocusSize(base);
        if (!testMode) prefs.setFocusPos(at);
        trace?.note("focus", "resized", `${base.width}×${base.height}`);
        if (testMode) (globalThis as { __amoFocusResized?: unknown }).__amoFocusResized = { base, bounds: win.getBounds() };
      },
    });
    focusWindow.on("closed", () => {
      focusWindow = null;
      bot.land();
    });
    // Every mouse message of Focus, written on the main thread: only when asked for (2026-10-15 click investigation).
    if (process.env.AMO_STUDIO_TRACE_INPUT === "1") trace?.watchInput(focusWindow, "focus");
    recoverLostClicks(focusWindow, { testMode, note: (at) => trace?.note("focus", "click given back", `at ${at.x},${at.y}`) });
    letTitleDragsMove(focusWindow, { testMode, note: (what) => trace?.note("focus", what) });
  } else if (!on && focusWindow) {
    focusWindow.destroy();
    focusWindow = null;
    resizeFocus = null;
    bot.land();
  }
  mainWindow?.webContents.send("amo:focus-changed", on);
}

/**
 * Brings the workbench window to the front (Focus's 打开主窗口, 在工作台打开, the robot). Focus never activates, and when
 * Windows dropped the press on it (MA_NOACTIVATEANDEAT; focus-clicks.ts gives the click back) Studio has no right to
 * take the foreground: focus() alone then only flashes the taskbar button and the window stays behind (2026-10-19:
 * in the trace every 打开主窗口 that did nothing was a click given back). Topmost for a moment raises it anyway; if it
 * still did not get the keyboard, the taskbar button stops flashing (the window is already in front).
 */
function bringForward(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore();
  win.show();
  if (!win.isAlwaysOnTop()) {
    win.setAlwaysOnTop(true);
    win.setAlwaysOnTop(false);
  }
  win.focus();
  setTimeout(() => {
    if (win.isDestroyed()) return;
    const focused = win.isFocused();
    if (!focused) win.flashFrame(false);
    trace?.note("main", "bring forward", focused ? "focused" : "raised, not focused");
  }, 300);
}

/** The workbench window back from the tray (or from behind other windows). Tests only show it, without activating. */
function showMain(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (testMode) {
    mainWindow.showInactive();
    const g = globalThis as { __amoMainShown?: number };
    g.__amoMainShown = (g.__amoMainShown ?? 0) + 1;
    return;
  }
  bringForward(mainWindow);
}

/** A question of 完全退出: the system's dialog; in tests recorded and answered from __amoQuitAnswers (default: 取消). */
async function ask(options: { message: string; detail: string; yes: string }): Promise<boolean> {
  if (testMode) {
    const g = globalThis as { __amoQuitAsked?: Array<{ message: string; detail: string; yes: string }>; __amoQuitAnswers?: boolean[] };
    (g.__amoQuitAsked ??= []).push(options);
    return g.__amoQuitAnswers?.shift() ?? false;
  }
  const r = await dialog.showMessageBox({ type: "warning", title: "完全退出 AMO Studio", message: options.message, detail: options.detail, buttons: [options.yes, "取消"], defaultId: 1, cancelId: 1, noLink: true });
  return r.response === 0;
}

/**
 * The tray's 完全退出 (2026-10-29): the Host stops too, then this shell. With sessions at work the Host refuses until the
 * person agrees to cut them (asked once the Host has said how many, so a session started meanwhile is counted). A Host
 * that cannot be asked (an older one without the route, or one not answering) is left as it is, after saying so.
 */
async function quitCompletely(): Promise<void> {
  if (quittingCompletely) return;
  const conn = host;
  if (!conn) {
    appQuitting = true;
    app.quit();
    return;
  }
  quittingCompletely = true;
  try {
    // Tasks used from another device (远程, 2026-10-29): asked once, even with no session at work here — that device
    // pauses until Studio runs here again. Sessions at work are named in the same question.
    const note = remoteQuitNote(remoteInUse(await readHostJson<RemoteState>(conn, "/api/remote")));
    let interrupt = false;
    if (note) {
      const running = (await readHostJson<{ running?: number }>(conn, "/api/health"))?.running ?? 0;
      const yes = await ask({
        message: running > 0 ? `${note}另外有 ${running} 个会话正在进行，完全退出会中断${running === 1 ? "它" : "它们"}。` : note,
        detail: "完全退出会连 Studio 的后台（Host）一起关掉：那边的远程任务发不了消息、等不到回复，这台电脑再打开 Studio 后自动接上。\n只想关掉窗口的话，点窗口右上角的 ×：任务和会话会在后台继续，那边照常能用。",
        yes: running > 0 ? "中断会话并退出" : "仍然退出",
      });
      if (!yes) return;
      interrupt = running > 0;
    }
    let answer = await requestShutdown(conn, interrupt);
    if (!answer.ok && answer.reason === "running") {
      const n = answer.running;
      const yes = await ask({
        message: `有 ${n} 个会话正在进行，完全退出会中断${n === 1 ? "它" : "它们"}。`,
        detail: "完全退出会连 Studio 的后台（Host）一起关掉，这些会话正在做的事会被打断。\n只想关掉窗口的话，点窗口右上角的 ×：会话会在后台继续，点托盘图标就能回来。",
        yes: "中断会话并退出",
      });
      if (!yes) return;
      answer = await requestShutdown(conn, true);
    }
    if (!answer.ok) {
      if (answer.reason === "running") return; // more came up while asking: the person asks again
      const pid = conn.pid ? `（进程 ${conn.pid}）` : "";
      const why = answer.reason === "unsupported" ? `Studio 的后台${pid}是更早的版本启动的，不能从这里关掉。` : `Studio 的后台${pid}没有回应，没能让它关掉：${answer.message}`;
      const yes = await ask({ message: why, detail: "可以只退出 Studio 的窗口和托盘，后台留着；要关掉后台，可以在任务管理器里结束它，或者重启电脑。", yes: "只退出窗口和托盘" });
      if (!yes) return;
      trace?.note("host", `完全退出: the Host was left running (${answer.reason})`);
    } else {
      // Stopping: nothing to start again; out of sight while the Host finishes (closing sessions takes a moment).
      stopKeepAlive?.();
      mainWindow?.hide();
      focusWindow?.hide();
      tray?.setToolTip("AMO Studio · 正在退出…");
      trace?.note("host", `完全退出: the Host is stopping${answer.running ? ` (${answer.running} sessions interrupted)` : ""}`);
      if (conn.pid && !(await waitForExit(conn.pid, 30_000))) trace?.note("host", "完全退出: the Host still runs after 30 s; quitting anyway");
    }
    appQuitting = true;
    app.quit();
  } finally {
    quittingCompletely = false;
  }
}

/** powerSaveBlocker's id while this computer is kept awake for a device using its tasks; null otherwise. */
let sleepBlocker: number | null = null;

/**
 * 被远程使用时不睡眠 (plans/done/remote-session.md, 2026-10-29): while a task is granted to a device that is online, the
 * system does not sleep (prevent-app-suspension: the screen still turns off); released when none is. Read from the Host
 * every 20 s (AMO_STUDIO_REMOTE_WATCH_MS in tests). Tests record it in __amoSleepBlocked instead of asking Windows.
 */
function watchRemoteUse(): void {
  const set = (on: boolean) => {
    if (testMode) (globalThis as { __amoSleepBlocked?: boolean }).__amoSleepBlocked = on;
    else if (on && sleepBlocker === null) sleepBlocker = powerSaveBlocker.start("prevent-app-suspension");
    else if (!on && sleepBlocker !== null) {
      powerSaveBlocker.stop(sleepBlocker);
      sleepBlocker = null;
    }
  };
  const look = async () => {
    const conn = host;
    const state = conn ? await readHostJson<RemoteState>(conn, "/api/remote") : null;
    // The Host not answering: nobody can use this computer from elsewhere right now either.
    set(remoteInUse(state).length > 0);
  };
  void look();
  setInterval(() => void look(), Number(process.env.AMO_STUDIO_REMOTE_WATCH_MS) || 20_000).unref();
}

function trayItems(devUi = false): Array<{ label: string; click: () => void } | { type: "separator" }> {
  return [{ label: "打开 Studio", click: showMain }, ...(devUi ? [{ label: "恢复安装版界面", click: () => void leaveDevUi() }] : []), { type: "separator" as const }, { label: "完全退出", click: () => void quitCompletely() }];
}

/**
 * 设置 → 维护 → 开发界面目录 (2026-11-05): the windows' UI comes from a worktree's build; when that build does not
 * even draw the window (so its own 恢复安装版 cannot be clicked), the tray puts the installed one back and reloads.
 */
async function devUiOn(): Promise<boolean> {
  const conn = host;
  if (!conn) return false;
  const s = await readHostJson<{ devUiDir?: string | null }>(conn, "/api/settings", 800);
  return !!s?.devUiDir;
}
async function leaveDevUi(): Promise<void> {
  const conn = host;
  if (!conn || !(await putHostJson(conn, "/api/settings", { devUiDir: null }))) return;
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && w.webContents.getURL().startsWith(conn.url)) w.webContents.reload();
}

/** The menu on a right-click (2026-10-29, the user: like 便签's, not Windows' own; @amo-studio/traymenu). */
const trayWindow = new TrayMenu({ label: "AMO Studio 菜单" });
async function openTrayMenu(): Promise<void> {
  const entries: MenuEntry[] = [{ kind: "title", label: "AMO Studio" }];
  for (const i of trayItems(await devUiOn())) entries.push("label" in i ? { kind: "item", label: i.label, strong: i.click === showMain, run: i.click } : { kind: "rule" });
  trayWindow.open(entries);
}

/** The tray icon at each scale Windows may ask for: assets/icon-16…32.png (scripts/make-icons.mjs), else the window icon shrunk. */
function trayImage(): Electron.NativeImage {
  const image = nativeImage.createEmpty();
  for (const [size, scaleFactor] of [
    [16, 1],
    [20, 1.25],
    [24, 1.5],
    [32, 2],
  ] as const) {
    const file = join(here, "..", "assets", `icon-${size}.png`);
    if (existsSync(file)) image.addRepresentation({ scaleFactor, buffer: readFileSync(file) });
  }
  return image.isEmpty() ? nativeImage.createFromPath(APP_ICON).resize({ width: 16, height: 16 }) : image;
}

function createTray(): void {
  tray = new Tray(trayImage());
  tray.setToolTip("AMO Studio");
  tray.on("click", showMain);
  tray.on("right-click", () => void openTrayMenu());
}

/**
 * shell.json in the data dir (2026-10-29): this shell's pid, so the AMO platform's 重启 Studio can wait for it to end
 * before starting the new version (otherwise the new one would only find this one by the single-instance lock). Its exe
 * since 2026-11-04: the platform then knows the installed Studio runs (and which version) without asking Windows.
 */
const shellFile = join(dataDir, "shell.json");
function writeShellFile(): void {
  try {
    writeFileSync(shellFile, JSON.stringify({ pid: process.pid, exe: process.execPath, version: STUDIO_VERSION, startedAt: new Date().toISOString() }, null, 2));
  } catch {
    // the platform then only waits for the Host
  }
  // Where this Studio's data dir is, for 中转's 在 Studio 里打开 (2026-11-05; paths.ts studioRunningFile).
  writeStudioRunning(process.env, { pid: process.pid, exe: process.execPath, dataDir });
}
function removeShellFile(): void {
  removeStudioRunning(process.env, process.pid);
  try {
    const was = JSON.parse(readFileSync(shellFile, "utf8")) as { pid?: unknown };
    if (was.pid === process.pid) rmSync(shellFile, { force: true });
  } catch {
    // not there, or another shell's
  }
}

/**
 * Started by AMO 平台 (2026-10-29, the user: too many tray icons): the platform's tray menu has Studio's items, so this
 * one makes none. `--amo-quit` (the platform's 关闭 / 完全退出 Studio): handed to the running Studio, which quits as its
 * own 完全退出 does (asking first); with none running there is nothing to quit.
 */
const trayByPlatform = process.argv.includes("--amo-tray=platform");
const quitAsked = (argv: readonly string[]) => argv.includes("--amo-quit");

if (!app.requestSingleInstanceLock() || quitAsked(process.argv)) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    if (quitAsked(argv)) return void quitCompletely();
    // A user launched Studio again: bring the existing window forward, also out of the tray (never happens in tests).
    if (mainWindow && !testMode) bringForward(mainWindow);
  });

  ipcMain.handle("amo:host", () => (host ? { url: host.url, token: host.token } : null));
  // The pages draw the title bar and its window buttons (minimise, maximise / restore, close), each for its own window
  // (2026-10-29: 书签, the 画布小窗, Git Review, the viewer and the setup too). The workbench's × only hides it: its
  // close handler (createMainWindow) does that.
  installWindowControls();
  // 另存为 of a picture (2026-11-11): the system's save dialog, from any window.
  installSaveFile();
  // 复制图片 (2026-11-11): Ctrl+C on a picture puts the picture itself on the clipboard.
  installCopyImage({ testMode });
  // Copy through the main process: navigator.clipboard needs a focused document, which is not always the case.
  // Tests never touch the user's clipboard; they read the recorded text instead.
  // A page's top bar needs this much width (CSS px, lib/fitWidth.ts): the window keeps at least that, never less than
  // the minimum it was made with (2026-10-23: Review's buttons from 历史 to 刷新 always on one line).
  const madeMin = new WeakMap<BrowserWindow, number[]>();
  ipcMain.on("amo:min-width", (event, px: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || typeof px !== "number" || !Number.isFinite(px) || px < 0 || px > 10_000) return;
    if (!madeMin.has(win)) madeMin.set(win, win.getMinimumSize());
    const [floorW, floorH] = madeMin.get(win)!;
    const frame = win.getSize()[0]! - win.getContentSize()[0]!;
    const want = Math.max(floorW!, Math.ceil(px * event.sender.getZoomFactor()) + frame);
    win.setMinimumSize(want, floorH!);
    const [w, h] = win.getSize();
    if (w! < want && !win.isMaximized() && !win.isFullScreen()) win.setSize(want, h!);
  });
  // 「AMO 娘」 (2026-10-26): while she is the 桌宠, the workbench's window icon (title bar, taskbar) is hers and shows
  // her face for the work (ui/src/focus/mascot.ts); the app's icon otherwise. Pinned to the taskbar, Windows shows the
  // shortcut's icon instead (not tried).
  ipcMain.on("amo:app-icon", (event, face: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    const file = typeof face === "string" && /^(0\d-[a-z]+|icon)$/.test(face) ? join(here, "..", "assets", "mascot", `${face}.png`) : APP_ICON;
    const icon = existsSync(file) ? file : APP_ICON;
    if (testMode) (globalThis as { __amoAppIcon?: string }).__amoAppIcon = icon;
    mainWindow.setIcon(icon);
  });
  ipcMain.handle("amo:copy", (_event, text: unknown) => {
    if (typeof text !== "string") return;
    if (testMode) ((globalThis as { __amoCopied?: string[] }).__amoCopied ??= []).push(text);
    else clipboard.writeText(text);
  });
  // Links in replies open in the system browser; only http(s) is allowed through.
  ipcMain.handle("amo:open-external", async (_event, url: unknown) => {
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return;
    // Tests never open a browser (it would take focus); they read the recorded URLs instead.
    if (testMode) {
      ((globalThis as { __amoOpenedUrls?: string[] }).__amoOpenedUrls ??= []).push(url);
      return;
    }
    await shell.openExternal(url);
  });
  // 界面大小 (2026-10-15): one zoom for every Studio page, kept for the next start. Chromium zooms by origin, so
  // setting it on one page sets it on all of them; each page gets it again when it loads.
  const setUiScale = (scale: number) => {
    prefs.setUiScale(scale);
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.setZoomFactor(scale);
    if (focusWindow) rescaleFocusWindow(focusWindow, scale, prefs.focusSize());
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("amo:ui-scale-changed", scale);
  };
  app.on("web-contents-created", (_e, contents) => {
    contents.on("did-finish-load", () => contents.setZoomFactor(prefs.uiScale()));
  });
  ipcMain.handle("amo:ui-scale-get", () => prefs.uiScale());
  ipcMain.handle("amo:ui-scale-set", (_event, scale: unknown) => {
    if (uiScaleOk(scale)) setUiScale(scale);
  });
  /** Ctrl + = / - / 0 in a Studio page: one step bigger, smaller, back to 100%. */
  const stepUiScale = (dir: 1 | -1 | 0) => {
    const cur = UI_SCALES.findIndex((s) => Math.abs(s - prefs.uiScale()) < 0.001);
    const next = dir === 0 ? 1 : UI_SCALES[Math.max(0, Math.min(UI_SCALES.length - 1, cur + dir))]!;
    if (Math.abs(next - prefs.uiScale()) > 0.001) setUiScale(next);
  };
  stepUiScaleRef = stepUiScale;
  ipcMain.handle("amo:focus-get", () => focusWindow !== null);
  ipcMain.handle("amo:focus-set", (_event, on: unknown) => setFocusVisible(on === true));
  // 设置 → 维护 → 崩溃转储: what runs now, what the next start does, and the dumps there are.
  const crashInfo = () => {
    const dir = crashDumps?.dir ?? join(dataDir, "electron", "Crashpad");
    const dumps = listCrashDumps(dir);
    const next = crashDumpsChoice(prefs.crashDumps());
    return { running: crashDumps?.started ?? false, next, setting: prefs.crashDumps(), channel: platformChannel(), dir, count: dumps.length, newest: dumps[0]?.mtimeMs ?? null };
  };
  ipcMain.handle("amo:crash-dumps-get", () => crashInfo());
  ipcMain.handle("amo:crash-dumps-set", (_event, on: unknown) => {
    prefs.setCrashDumps(on === true ? true : on === false ? false : null);
    return crashInfo();
  });
  ipcMain.handle("amo:crash-dumps-open", async () => {
    const dir = crashInfo().dir;
    return existsSync(dir) ? shell.openPath(dir) : "还没有这个文件夹：还没有记下过崩溃。";
  });
  // Only the Focus window may set its own shape and click-through.
  ipcMain.on("amo:focus-shape", (event, rects: unknown) => {
    if (!focusWindow || event.sender !== focusWindow.webContents || !Array.isArray(rects)) return;
    const ok = rects
      .slice(0, 8)
      .filter((r): r is { x: number; y: number; width: number; height: number } => !!r && ["x", "y", "width", "height"].every((k) => Number.isFinite((r as Record<string, unknown>)[k])))
      .map((r) => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.max(1, Math.round(r.width)), height: Math.max(1, Math.round(r.height)) }));
    if (!ok.length) return;
    // The page reports its own (zoomed) CSS pixels; the window's shape is in screen points.
    const z = focusWindow.webContents.getZoomFactor() || 1;
    focusWindow.setShape(z === 1 ? ok : ok.map((r) => ({ x: Math.round(r.x * z), y: Math.round(r.y * z), width: Math.max(1, Math.round(r.width * z)), height: Math.max(1, Math.round(r.height * z)) })));
    trace?.note("focus", "focus-shape", ok.map((r) => `${r.width}×${r.height}@${r.x},${r.y}`).join(" ") + (z === 1 ? "" : ` zoom=${z}`));
    if (testMode) (globalThis as { __amoFocusShape?: unknown }).__amoFocusShape = ok;
  });
  ipcMain.on("amo:focus-pointer", (event) => pagePressed(event.sender));
  // Focus sends its robot flying, or calls it back; the robot's own page asks what to say and says it was caught.
  ipcMain.on("amo:bot-fly", (event, message: unknown) => {
    if (focusWindow && event.sender === focusWindow.webContents && typeof message === "string") bot.fly(message.slice(0, 120), focusWindow.getBounds());
  });
  ipcMain.on("amo:bot-land", (event) => {
    if (focusWindow && event.sender === focusWindow.webContents) bot.land();
  });
  ipcMain.handle("amo:bot-message", () => bot.message());
  ipcMain.on("amo:bot-shape", (event, rects: unknown) => {
    if (Array.isArray(rects)) bot.setShape(event.sender, rects as Array<{ x: number; y: number; width: number; height: number }>);
  });
  ipcMain.on("amo:bot-caught", (event) => bot.caught(event.sender));
  ipcMain.on("amo:focus-mouse", (event, ignore: unknown) => {
    if (!focusWindow || event.sender !== focusWindow.webContents) return;
    // Only changes reach Windows (2026-10-20): ignoring with `forward` installs a system-wide mouse hook that runs on
    // this thread, so every desktop mouse event waits on it; re-setting it on each pointerover churned it needlessly.
    if (focusMouseSet.get(event.sender) === (ignore === true)) return;
    focusMouseSet.set(event.sender, ignore === true);
    if (ignore === true !== focusIgnoring) trace?.note("focus", ignore === true ? "ignore-mouse on" : "ignore-mouse off");
    focusIgnoring = ignore === true;
    focusWindow.setIgnoreMouseEvents(ignore === true, { forward: true });
    if (testMode) (globalThis as { __amoFocusIgnore?: boolean }).__amoFocusIgnore = ignore === true;
  });
  // 移动位置 (10-22): while it lasts, Focus may activate. A press on a window that cannot activate may come with
  // WM_MOUSEACTIVATE, which Chromium answers by dropping the press (focus-clicks.ts); a click is given back, a drag is
  // not, and in some runs that was every press, so Focus could not be moved at all. Activatable, the press starts
  // Windows' own move. Done: it never takes focus again, hands it on to the window below, and stays off the taskbar.
  // (The title row does the same for each drag, 10-26: letTitleDragsMove.)
  ipcMain.on("amo:focus-moving", (event, on: unknown) => {
    if (!focusWindow || event.sender !== focusWindow.webContents) return;
    setFocusActivatable(focusWindow, on === true);
    trace?.note("focus", on === true ? "moving on" : "moving off");
    if (testMode) (globalThis as { __amoFocusMoving?: boolean }).__amoFocusMoving = on === true;
  });
  // 拖拽调整大小 (2026-11-06): while it is on, Focus may activate like 移动位置 (a press on the grip must reach the page,
  // and Chromium drops presses on a window that cannot activate); its drags resize the window (focusResizer).
  ipcMain.on("amo:focus-sizing", (event, on: unknown) => {
    if (!focusWindow || event.sender !== focusWindow.webContents) return;
    setFocusActivatable(focusWindow, on === true);
    trace?.note("focus", on === true ? "sizing on" : "sizing off");
    if (testMode) (globalThis as { __amoFocusSizing?: boolean }).__amoFocusSizing = on === true;
  });
  // 回复 on a tracked session (R4-30): Focus takes the keyboard from a press on the field until the field is left.
  ipcMain.on("amo:focus-typing", (event, on: unknown) => {
    if (!focusWindow || event.sender !== focusWindow.webContents) return;
    setFocusActivatable(focusWindow, on === true);
    // (Tests leave the person's keyboard alone.)
    if (on === true && !testMode) focusWindow.focus();
    trace?.note("focus", on === true ? "typing on" : "typing off");
  });
  ipcMain.on("amo:focus-resize", (event, phase: unknown) => {
    if (!focusWindow || event.sender !== focusWindow.webContents || (phase !== "start" && phase !== "move" && phase !== "end")) return;
    resizeFocus?.(phase);
  });
  // 在中转里打开 (2026-11-05, relay-link.ts): the AMO 中转 client shows a thread a session sent. Tests only record it.
  ipcMain.handle("amo:relay-available", () => testMode || findRelayExe() !== null);
  ipcMain.handle("amo:relay-open", (_event, threadId: unknown) => typeof threadId === "string" && openInRelay(threadId, { testMode }));
  // "在工作台打开" from Focus: the workbench shows that task and session (and comes forward, except in tests).
  ipcMain.handle("amo:open-in-workbench", (_event, target: unknown) => {
    const t = target as { taskId?: unknown; sessionId?: unknown; show?: unknown; passage?: unknown; topicId?: unknown; calloutId?: unknown; settings?: unknown } | null;
    // No (or an empty) taskId opens the board: scheduler proposals, and topic sessions from Focus. `show`: only bring
    // the window forward, where it is (Focus's icon, 2026-10-15).
    if (!mainWindow) return;
    // 远程 (2026-10-29): a pairing or task request from Focus → the workbench opens its 远程 page (the field still says settings: "remote").
    if (t?.settings === "remote") mainWindow.webContents.send("amo:navigate", { taskId: "", settings: "remote" });
    else if (t?.show !== true) {
      const taskId = typeof t?.taskId === "string" ? t.taskId : "";
      const passage = taskId && typeof t?.sessionId === "string" ? passageOf(t.passage) : null;
      // 画布审阅 (2026-10-27): a topic's canvas, with a question there to open.
      const topic = !taskId && typeof t?.topicId === "string" && t.topicId ? { topicId: t.topicId, ...(typeof t.calloutId === "string" && t.calloutId ? { calloutId: t.calloutId } : {}) } : {};
      // A session without a task (R3-25): the workbench opens its window.
      mainWindow.webContents.send("amo:navigate", { taskId, ...(typeof t?.sessionId === "string" ? { sessionId: t.sessionId } : {}), ...(passage ? { passage } : {}), ...topic });
    }
    if (testMode) {
      const g = globalThis as { __amoMainShown?: number };
      g.__amoMainShown = (g.__amoMainShown ?? 0) + 1;
      return;
    }
    bringForward(mainWindow);
  });
  // 主窗口回到屏幕中央 (Focus's menu, 2026-10-19): the workbench, at its size, in the middle of the display Focus is on
  // (where the person is looking), and in front — for a window dragged off every screen. Tests only record where.
  ipcMain.handle("amo:main-center", () => {
    if (!mainWindow) return;
    const all = displays();
    const display = focusWindow ? displayFor(focusWindow.getBounds(), all) : (all.find((d) => d.id === screen.getPrimaryDisplay().id) ?? all[0]);
    if (!display) return;
    const next = centreIn(mainWindow.isMaximized() || mainWindow.isMinimized() ? mainWindow.getNormalBounds() : mainWindow.getBounds(), display.workArea);
    trace?.note("main", "center", `${next.width}×${next.height}@${next.x},${next.y}`);
    if (testMode) {
      (globalThis as { __amoMainCentered?: unknown }).__amoMainCentered = { ...next, display: display.workArea };
      return;
    }
    if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    mainWindow.setBounds(next);
    bringForward(mainWindow);
  });
  // Studio's own folder picker lists, makes and renames folders through these (folders.ts, 2026-10-25).
  installFolderIpc();
  // The system dialog: only where Studio's own picker is not (every picker before 2026-10-25). From 设置 → 项目与目录 → 默认路径
  // (2026-10-17) when set. Tests read what it would start at and pick for it.
  ipcMain.handle("amo:pick-directory", async (_e, start?: unknown) => {
    const defaultPath = typeof start === "string" && start.trim() && existsSync(start.trim()) ? start.trim() : undefined;
    if (testMode) {
      const g = globalThis as { __amoPickDirectory?: { started: Array<string | null>; answer: string | null } };
      g.__amoPickDirectory ??= { started: [], answer: null };
      g.__amoPickDirectory.started.push(defaultPath ?? null);
      return g.__amoPickDirectory.answer;
    }
    const options = { title: "选择工作区文件夹", properties: ["openDirectory" as const], ...(defaultPath ? { defaultPath } : {}) };
    // Not modal to the main window: when an Explorer extension hangs the dialog, Studio stays usable (2026-10-25).
    const result = await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  app
    .whenReady()
    .then(async () => {
      if (dataChoice.firstRun) {
        const chosen = await runSetup({ portableDir: portableDir!, configPath: dataChoice.configPath!, defaultDir: dataDir, preload: join(here, "preload.cjs"), icon: APP_ICON, testMode });
        // Start again with the saved choice (data dir, profile and lock all follow it). Tests just end here: a relaunched
        // process would escape the test harness.
        if (chosen && !testMode) app.relaunch();
        app.exit(0);
        return;
      }
      // Every window's resizes, with what its page saw (the main window flickered when dragged, 2026-10-15).
      trace = new ResizeTrace(dataDir, process.env.AMO_STUDIO_TRACE_RESIZE === "1" || (!testMode && process.env.AMO_STUDIO_TRACE_RESIZE !== "0"));
      trace.watchStalls();
      if (trace.on) {
        const nameOf = (w: BrowserWindow) => (w === mainWindow ? "main" : w === focusWindow ? "focus" : (new URL(w.webContents.getURL() || "about:blank").hash.slice(1).split("?")[0] || "window"));
        app.on("browser-window-created", (_e, w) => trace!.attach(w, () => nameOf(w)));
        ipcMain.on("amo:trace", (event, summary: unknown) => {
          const w = BrowserWindow.fromWebContents(event.sender);
          trace!.page(w ? nameOf(w) : "?", summary);
        });
      }
      // Throwaway profiles of earlier first-run setups (they cannot be removed while their process runs). Off the main
      // thread, and a file still held (EBUSY) no longer ends the start (2026-10-20). Only those whose process is gone
      // (2026-12-03): another Studio may be in its first-run setup right now.
      for (const name of staleSetupProfiles(safeList(tmpdir()), processAlive)) void rm(join(tmpdir(), name), { recursive: true, force: true }).catch(() => undefined);
      const link: HostLinkOptions = {
        dataDir,
        hostBin: join(studioRoot, "packages", "host", "dist", "bin.js"),
        uiDir: join(studioRoot, "packages", "ui", "dist"),
        ...(process.env.AMO_STUDIO_PORT !== undefined ? { port: Number(process.env.AMO_STUDIO_PORT) } : {}),
        attached: testMode,
        version: STUDIO_VERSION,
      };
      // 启动窗口 (R3-11, 2026-12-04): each step of the Host's start, waited for as long as it moves on; the person decides
      // when to give up (it was a fixed 20 s, then the Host was killed and an English line shown).
      const look = async (step: HostStartPhase): Promise<HostStanding> => {
        const seen = await lookAtHost(dataDir);
        // A step of its start is known: this shell started it.
        if (step !== "connect" && seen.kind !== "foreign")
          return { text: seen.pid && seen.kind !== "none" ? `后台正在启动，停在「${startPhaseLabel(step)}」（进程 ${seen.pid}）。` : "后台没有在运行。", canEnd: step !== "upgrade" && seen.kind === "running" };
        return { text: hostLookText(seen), canEnd: seen.kind === "running" || seen.kind === "foreign" };
      };
      const windowOptions = {
        preload: join(here, "preload.cjs"),
        icon: APP_ICON,
        testMode,
        logFile: join(dataDir, "host.log"),
        display: !testMode || process.env.AMO_STUDIO_TEST_START_WINDOW === "1",
        ...(process.env.AMO_STUDIO_START_STALL_MS ? { stallMs: Number(process.env.AMO_STUDIO_START_STALL_MS) } : {}),
        ...(process.env.AMO_STUDIO_START_SLOW_MS ? { slowMs: Number(process.env.AMO_STUDIO_START_SLOW_MS) } : {}),
        look,
      };
      startWindow = new StartWindow(windowOptions);
      if (testMode) (globalThis as { __amoStartWindow?: StartWindow }).__amoStartWindow = startWindow;
      for (;;) {
        try {
          host = await connectHost({ ...link, stallMs: null, signal: startWindow.signal, onProgress: (p) => startWindow?.progress(p) });
          break;
        } catch (err) {
          if (!(err instanceof HostStartError)) throw err;
          // 结束后台并重新启动, asked for twice by the person (R4-11): ended only when it is certainly this data dir's Host.
          if (err.detail.quit && startWindow.ending) {
            startWindow.end();
            const ended = await endHost(dataDir);
            trace?.mark("start", `the person ended the Host: ${JSON.stringify(ended)}`);
            if (!ended.ok && ended.reason !== "answers" && (await startWindow.failed(hostEndText(ended))) === "quit") throw err;
            startWindow.restart();
            continue;
          }
          if (err.detail.quit) throw err;
          trace?.mark("start", `the Host did not start: ${err.message}`);
          // Tests see the error (the window would wait for an answer nobody gives), but one that brings the window answers it.
          if (testMode && process.env.AMO_STUDIO_TEST_START_WINDOW !== "1") throw err;
          if ((await startWindow.failed(startErrorText(err))) === "quit") throw new HostStartError(err.message, err.forPerson, { ...err.detail, quit: true });
          startWindow.restart();
        }
      }
      startWindow.ready();
      writeShellFile();
      // R4-11: not answering for as long as the 启动窗口 waits — the person is asked, again every 5 minutes after 继续等.
      let askAgain = 0;
      const askSilent = async (since: number): Promise<void> => {
        if (silentWindow || appQuitting || Date.now() < Math.max(since + (windowOptions.stallMs ?? 90_000), askAgain)) return;
        const win = (silentWindow = new StartWindow({ ...windowOptions, display: !testMode || process.env.AMO_STUDIO_TEST_SILENT_WINDOW === "1" }));
        let choice = await win.silent(since);
        while (choice === "end") {
          win.end();
          const ended = await endHost(dataDir);
          trace?.mark("host", `the person ended the Host: ${JSON.stringify(ended)}`);
          // Gone: the keepalive starts it again.
          if (ended.ok || ended.reason === "answers") return closeSilent();
          choice = await win.silent(since, hostEndText(ended));
        }
        // Closed because the Host is back: the next time is a new one.
        if (silentWindow !== win) return;
        askAgain = Date.now() + 5 * 60_000;
        closeSilent();
      };
      const closeSilent = (): void => {
        const win = silentWindow;
        silentWindow = null;
        win?.close();
      };
      // The Host crashed or was killed: start it again; the windows reconnect and say what happened.
      stopKeepAlive = keepHostAlive({
        link,
        current: () => host!,
        onBusy: (since) => void askSilent(since),
        onAnswers: () => {
          askAgain = 0;
          closeSilent();
        },
        onRestarted: (conn) => {
          host = conn;
          closeSilent();
          for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("amo:host-restarted");
        },
        // Also into logs/resize-trace.log (2026-10-27): the shell runs detached, so its console went nowhere.
        log: (line) => {
          console.error(`[${new Date().toISOString()}] ${line}`);
          trace?.note("host", line);
        },
        ...(process.env.AMO_STUDIO_KEEPALIVE_MS ? { intervalMs: Number(process.env.AMO_STUDIO_KEEPALIVE_MS) } : {}),
        // Asked to stop (完全退出 from another place, the platform's 重启 Studio): this shell goes with it (2026-10-29).
        onStopped: () => {
          trace?.mark("host", "the Host was asked to stop; quitting with it");
          appQuitting = true;
          app.quit();
        },
      });
      watchRemoteUse();
      mainWindow = createMainWindow(host);
      // The 启动窗口 says 已就绪 until the workbench is on screen (or a moment, for a start into the tray).
      const closeStart = (): void => {
        startWindow?.close();
        startWindow = null;
      };
      mainWindow.once("ready-to-show", closeStart);
      setTimeout(closeStart, 15_000).unref();
      mainWindow.on("closed", () => {
        mainWindow = null;
        // Focus, the review and the viewer windows live with the workbench window.
        focusWindow?.destroy();
        bot.destroy();
        reviews.closeAll();
        viewers.closeAll();
      });
      if (prefs.focus(!testMode)) setFocusVisible(true);
      // The tray (2026-10-29). Tests make no icon: they reach its menu through these.
      if (!testMode && !trayByPlatform) createTray();
      else
        Object.assign(globalThis, {
          __studioTray: () => trayItems().map((i) => ("label" in i ? i.label : "—")),
          __studioTrayClick: (label: string) => {
            const item = trayItems().find((i) => "label" in i && i.label === label);
            if (item && "click" in item) item.click();
          },
        });
      // 便签 is a program of its own (packages/notes, 2026-10-23): started with Studio, brought up from the title bar.
      installNotesLink({
        studioRoot,
        dataDir,
        host,
        testMode,
        log: (line) => console.error(`[${new Date().toISOString()}] ${line}`),
        // A 待办's tag (问题 #10): as 在工作台打开 from Focus does.
        openTask: (t) => {
          if (!mainWindow) return;
          mainWindow.webContents.send("amo:navigate", t);
          if (testMode) {
            const g = globalThis as { __amoMainShown?: number; __amoTodoOpened?: unknown[] };
            g.__amoMainShown = (g.__amoMainShown ?? 0) + 1;
            (g.__amoTodoOpened ??= []).push(t);
            return;
          }
          bringForward(mainWindow);
        },
      });
      // The file marks window (文件标记).
      installMarksWindow({ url: process.env.AMO_STUDIO_DEV_URL ?? `${host.url}/`, preload: join(here, "preload.cjs"), icon: APP_ICON, testMode, mainWindow });
      installCanvasWindow({ url: process.env.AMO_STUDIO_DEV_URL ?? `${host.url}/`, preload: join(here, "preload.cjs"), icon: APP_ICON, testMode, mainWindow });
      // 计划窗口 (2026-11-09): a plan Claude asks to have reviewed, one window per session.
      installPlanWindows({ url: process.env.AMO_STUDIO_DEV_URL ?? `${host.url}/`, preload: join(here, "preload.cjs"), icon: APP_ICON, testMode, mainWindow });
      // 开启协作窗口 (2026-11-26): an AI's cowork_start, for the person to confirm and pick people.
      installCoworkStartWindows({ url: process.env.AMO_STUDIO_DEV_URL ?? `${host.url}/`, preload: join(here, "preload.cjs"), icon: APP_ICON, testMode, mainWindow });
      // 会话弹窗 (2026-11-16): a card of 脉络's building, its conversation in a window of its own.
      installRoundWindows({ url: process.env.AMO_STUDIO_DEV_URL ?? `${host.url}/`, preload: join(here, "preload.cjs"), icon: APP_ICON, testMode, mainWindow, prefs });
      // 工作台窗口 (R3-6, 2026-12-03): windows the 工作台 page opens (amo.window.*), pinned ones back after a restart.
      installDeskWindows({ url: process.env.AMO_STUDIO_DEV_URL ?? `${host.url}/`, preload: join(here, "preload.cjs"), icon: APP_ICON, testMode, mainWindow, dataDir });
      if (!testMode) {
        // Displays unplugged, rearranged or rescaled: keep both windows reachable.
        const refit = () => {
          if (focusWindow) refitFocusWindow(focusWindow);
          if (mainWindow && !mainWindow.isMaximized() && !mainWindow.isFullScreen()) {
            const current = mainWindow.getBounds();
            const next = mainBounds(current, current);
            const moved = next.x !== current.x || next.y !== current.y || next.width !== current.width || next.height !== current.height;
            trace?.note("main", moved ? "display-refit-setBounds" : "display-refit");
            if (moved) mainWindow.setBounds(next);
          }
        };
        // Once a burst of display changes settles (docking, DPI, the taskbar moving send several at once).
        let refitTimer: ReturnType<typeof setTimeout> | undefined;
        const refitSoon = () => {
          clearTimeout(refitTimer);
          refitTimer = setTimeout(refit, 200);
        };
        screen.on("display-added", refitSoon);
        screen.on("display-removed", refitSoon);
        screen.on("display-metrics-changed", refitSoon);
      }
    })
    .catch((err: unknown) => {
      console.error("AMO Studio failed to start:", err);
      startWindow?.close();
      startWindow = null;
      // Said to the person, not only logged (2026-10-28): the shell runs detached, and without a window it just
      // vanished. A Host that said why in words (data of a newer Studio) is shown as it is. Tests only log. Since R3-11 a
      // Host's failure was already said in the 启动窗口; the person chose 退出 there (or stopped the start).
      if (err instanceof HostStartError && err.detail.quit) {
        app.exit(1);
        return;
      }
      if (!testMode) {
        const detail = err instanceof Error ? err.message : String(err);
        const text = err instanceof HostStartError ? (err.forPerson ?? `Studio 的后台（Host）没能启动：${detail}\n\n记录在 ${join(dataDir, "host.log")}。`) : `启动时出错：${detail}`;
        dialog.showErrorBox("AMO Studio 没能启动", text);
      }
      app.exit(1);
    });

  app.on("window-all-closed", () => {
    trace?.mark("quit", "every window closed");
    app.quit();
  });

  // Each step of quitting, written at once (2026-11-05): Studio 0.9.36 once hung after the platform's 重启 — windows
  // and helper processes gone, the process left — with nothing in the log after "quitting with it".
  app.on("quit", (_event, code) => trace?.mark("quit", `quit (exit code ${code})`));
  process.once("exit", (code) => trace?.mark("quit", `process exit ${code}`));

  let quitting = false;
  app.on("before-quit", (event) => {
    trace?.mark("quit", "before-quit");
    // Now the workbench window really closes (× only hides it).
    appQuitting = true;
    // Quitting stops (in tests) or leaves the Host; it is not to be restarted.
    stopKeepAlive?.();
    // It keeps its × from closing it otherwise.
    silentWindow?.close();
    silentWindow = null;
    // The Host is resident; only a Host this shell attached (tests) stops with the app.
    if (quitting || !host?.child || !testMode) return;
    event.preventDefault();
    quitting = true;
    void stopHost(host).finally(() => app.quit());
  });
  app.on("will-quit", () => {
    trace?.mark("quit", "will-quit");
    removeShellFile();
    tray?.destroy();
    tray = null;
    // Still here well after will-quit (the hang above, if JavaScript still runs then): end the process. The Host is
    // its own process and the windows are gone; nothing is lost. Unref'd: it never keeps a quitting process alive.
    setTimeout(() => {
      trace?.mark("quit", "still running 10 s after will-quit: ending the process");
      app.exit(0);
    }, 10_000).unref();
  });

  // A window's page process crashed (or ran out of memory): load it again; the Host and the sessions never stopped.
  // A page that keeps crashing is left alone after three tries in a minute.
  const crashes = new WeakMap<Electron.WebContents, number[]>();
  app.on("render-process-gone", (_event, contents, details) => {
    if (details.reason === "clean-exit" || contents.isDestroyed()) return;
    const now = Date.now();
    const recent = (crashes.get(contents) ?? []).filter((t) => now - t < 60_000);
    recent.push(now);
    crashes.set(contents, recent);
    console.error(`[${new Date().toISOString()}] a window's page process stopped (${details.reason}, exit ${details.exitCode})${recent.length > 3 ? "; not reloading it again" : "; reloading"}`);
    if (recent.length <= 3) contents.reload();
  });
}

/** Whether a process still runs (EPERM: it does, as another user's). */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function createMainWindow(conn: HostConnection): BrowserWindow {
  // No menu bar (File / Edit / View…): everything lives in the page. Reload and DevTools stay on their keys below.
  Menu.setApplicationMenu(null);
  // Remembered bounds, pulled back onto a display if that display is gone (tests always sit off-screen).
  const saved = testMode ? null : prefs.main();
  const bounds = testMode ? { width: 1440, height: 900 } : mainBounds(saved?.bounds ?? null, { width: 1440, height: 900 });
  const win = new BrowserWindow({
    ...bounds,
    // The smallest size: kept by the resize handler below, not by the window (2026-10-15 flicker; see there).
    ...(windowMinSize ? { minWidth: MAIN_MIN.width, minHeight: MAIN_MIN.height } : {}),
    title: "AMO Studio",
    icon: APP_ICON,
    // Before the page paints: the light (editorial) theme is the default.
    backgroundColor: "#efede8",
    // No system title bar: the page's top bar is the title bar and draws the window buttons in its own style
    // (AMO_STUDIO_NATIVE_FRAME=1 keeps the system's, to compare the resize flicker).
    ...(nativeFrame ? {} : { titleBarStyle: "hidden" as const }),
    // Test windows sit off-screen, out of the taskbar, and are shown without activation so they keep painting for
    // capturePage but never take focus (LOOP_RULES red line 7).
    show: false,
    ...(testMode ? { x: -32000, y: -32000, skipTaskbar: true, focusable: false } : {}),
    paintWhenInitiallyHidden: true,
    // No 置顶 for the workbench any more (2026-10-31, 问题 #4): one left on in shell-prefs.json is no longer applied,
    // since there is no button left to turn it off.
    webPreferences: {
      preload: join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !testMode,
    },
  });
  // The smallest size (2026-10-15): growing the window by its corner, every other resize briefly set it to exactly its
  // minimum, 960×600 (the flicker; with the system title bar too), without any will-resize asking for it — the
  // window's own minimum constraint snapping it there. So the window has no minimum and a drag below it is refused here
  // instead. AMO_STUDIO_WINDOW_MIN=1 puts the window's own minimum back, to compare.
  if (!windowMinSize)
    win.on("will-resize", (event, next) => {
      if (next.width >= MAIN_MIN.width && next.height >= MAIN_MIN.height) return;
      event.preventDefault();
      trace?.note("main", `min-refused ${next.width}×${next.height}`);
    });
  // × (the page's, Alt+F4) only hides the window (2026-10-29, the user): Studio and the Host stay, in the tray, and the
  // sessions go on. Quitting (完全退出, the platform's restart, Windows shutting down) closes it for real.
  win.on("close", (event) => {
    if (appQuitting) return;
    event.preventDefault();
    win.hide();
    trace?.note("main", "hidden (×): Studio stays in the tray");
  });
  win.on("session-end", () => {
    appQuitting = true;
  });
  sendMaximized(win);
  // Without a menu, the usual keys: F5 / Ctrl+R reload, F12 / Ctrl+Shift+I DevTools.
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const key = input.key.toLowerCase();
    if (key === "f5" || (input.control && !input.shift && key === "r")) {
      event.preventDefault();
      win.webContents.reload();
    } else if (key === "f12" || (input.control && input.shift && key === "i")) {
      event.preventDefault();
      win.webContents.toggleDevTools();
    } else if (input.control && !input.alt && (key === "=" || key === "+" || key === "-" || key === "0")) {
      event.preventDefault();
      stepUiScaleRef(key === "0" ? 0 : key === "-" ? -1 : 1);
    }
  });
  // The workbench never opens other windows or navigates away from the Host / dev server origin.
  const allowedOrigin = new URL(process.env.AMO_STUDIO_DEV_URL ?? conn.url).origin;
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== allowedOrigin) event.preventDefault();
  });
  win.once("ready-to-show", () => {
    if (testMode) win.showInactive();
    else {
      if (saved?.maximized) win.maximize();
      win.show();
    }
  });
  if (!testMode) {
    // Where the window is, kept as it changes (2026-10-19): a Studio that is killed (a restart, the task manager) never
    // gets its close, so remembering only then lost every resize. Written once the window has been still a moment.
    let soon: NodeJS.Timeout | null = null;
    const remember = () => {
      if (soon) clearTimeout(soon);
      soon = null;
      if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
      prefs.setMain({ bounds: win.getNormalBounds(), maximized: win.isMaximized() });
    };
    const later = () => {
      if (soon) clearTimeout(soon);
      soon = setTimeout(remember, 500);
    };
    win.on("resize", later);
    win.on("move", later);
    win.on("maximize", later);
    win.on("unmaximize", later);
    win.on("close", remember);
  }
  void win.loadURL(process.env.AMO_STUDIO_DEV_URL ?? `${conn.url}/`);
  return win;
}

/** A bookmarked passage to flash in the workbench (书签, 2026-10-19), or null when the value is not one. */
function passageOf(v: unknown): { itemId: string; start: number; end: number; quote: string } | null {
  const p = v as { itemId?: unknown; start?: unknown; end?: unknown; quote?: unknown } | null;
  if (!p || typeof p.itemId !== "string" || typeof p.quote !== "string" || !Number.isInteger(p.start) || !Number.isInteger(p.end)) return null;
  return { itemId: p.itemId, start: p.start as number, end: p.end as number, quote: p.quote.slice(0, 8000) };
}
