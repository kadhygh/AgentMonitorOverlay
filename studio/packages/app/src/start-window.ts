import { BrowserWindow, ipcMain, nativeTheme, shell } from "electron";
import { HOST_START_STEPS } from "@amo-studio/protocol";
import { startPhaseLabel, type HostStartPhase, type HostStartProgress } from "./host-link.js";
import { START_PAGE } from "./start-page.js";

// 启动窗口 (R3-11, 2026-12-04, plans/done/start-window.md): while the Host starts, a small window says which step it is at and
// how long that step has taken. A Host whose event loop is held cannot report its next step, so the window stays on the
// slow one while its seconds go up. It gives up only after a long time without a new step, and then asks the person
// (继续等 / 打开记录 / 退出) instead of ending the Host; a Host that failed says why here (重试 / 打开记录 / 退出).
// A self-contained page: the Host that serves the UI is what is starting.

/** What the person chose in the window. */
export type StartChoice = "retry" | "quit";

export interface StartWindowOptions {
  preload: string;
  icon: string;
  testMode: boolean;
  /** host.log: 「打开记录」 shows it in Explorer. */
  logFile: string;
  /** A step longer than this gets 「这一步比平时慢」 (default 15 s). */
  slowMs?: number;
  /** No new step for this long: the window asks whether to go on waiting (default 90 s). */
  stallMs?: number;
  /** Connecting to a Host that is already running: the window shows only if that takes longer than this (default 1 s). */
  quietMs?: number;
  /**
   * Whether the window is made at all. e2e runs leave it out (AMO_STUDIO_TEST_START_WINDOW=1 brings it): their helpers
   * take Studio's first window for the workbench. The steps are still recorded (seen).
   */
  display?: boolean;
}

/** The page's state (sent whole each time). */
export interface StartWindowState {
  /** waiting: the start goes on; ready: the Host answers; failed: it did not start (`error`). */
  phase: "waiting" | "ready" | "failed";
  steps: Array<{ key: HostStartPhase; label: string }>;
  current: HostStartPhase;
  /** ms since the epoch. */
  since: number;
  startedAt: number;
  /** How long each finished step took (ms). */
  took: Partial<Record<HostStartPhase, number>>;
  error: string | null;
  logFile: string;
  slowMs: number;
  stallMs: number;
}

/** The steps listed; 备份并升级数据 only once this start came to it (most starts have none). */
const hostSteps = (upgrading: boolean): HostStartPhase[] => ["spawn", ...HOST_START_STEPS.filter((s) => s !== "upgrade" || upgrading)];

export class StartWindow {
  private win: BrowserWindow | null = null;
  private quietTimer: NodeJS.Timeout | null = null;
  private state: StartWindowState;
  private readonly abort = new AbortController();
  private choose: ((choice: StartChoice) => void) | null = null;
  private closed = false;
  /** Tests: every step the window was told, and whether it was shown. */
  readonly seen: HostStartPhase[] = [];
  shown = false;

  constructor(private readonly options: StartWindowOptions) {
    const now = Date.now();
    this.state = {
      phase: "waiting",
      steps: [{ key: "connect", label: startPhaseLabel("connect") }],
      current: "connect",
      since: now,
      startedAt: now,
      took: {},
      error: null,
      logFile: options.logFile,
      slowMs: options.slowMs ?? 15_000,
      stallMs: options.stallMs ?? 90_000,
    };
    ipcMain.on("amo:start-act", this.onAct);
  }

  /** Aborted when the person chose 退出 while the start was going on (connectHost's `signal`). */
  get signal(): AbortSignal {
    return this.abort.signal;
  }

  /** connectHost's onProgress. */
  progress(p: HostStartProgress): void {
    if (this.closed) return;
    this.seen.push(p.step);
    const prev = this.state;
    const took = { ...prev.took };
    if (prev.current !== p.step && prev.current !== "connect") took[prev.current] = p.since - prev.since;
    const steps = p.step === "connect" && !prev.steps.some((s) => s.key === "spawn") ? prev.steps : hostSteps(p.step === "upgrade" || prev.steps.some((s) => s.key === "upgrade")).map((key) => ({ key, label: startPhaseLabel(key) }));
    this.state = { ...prev, phase: "waiting", steps, current: p.step, since: p.since, startedAt: p.startedAt, took, error: null };
    // A Host already running answers within a moment: no window flashing up for that.
    if (p.step === "connect" && !this.win && !this.quietTimer) this.quietTimer = setTimeout(() => this.show(), this.options.quietMs ?? 1000);
    else if (p.step !== "connect") this.show();
    this.send();
  }

  /** The start failed: the window says why and waits for 重试 or 退出 (after 退出 the caller ends Studio). */
  failed(message: string): Promise<StartChoice> {
    if (this.closed) return Promise.resolve("quit");
    const prev = this.state;
    this.state = { ...prev, phase: "failed", error: message };
    this.show();
    this.send();
    return new Promise((resolve) => {
      this.choose = resolve;
    });
  }

  /** Back to the start of a new attempt (重试). */
  restart(): void {
    const now = Date.now();
    this.state = { ...this.state, phase: "waiting", steps: [{ key: "connect", label: startPhaseLabel("connect") }], current: "connect", since: now, startedAt: now, took: {}, error: null };
    this.send();
  }

  /** The Host answers: 「已就绪」 until the workbench window is there (close). */
  ready(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    if (!this.win) return;
    const prev = this.state;
    const took = { ...prev.took };
    if (prev.current !== "connect") took[prev.current] = Date.now() - prev.since;
    this.state = { ...prev, phase: "ready", took };
    this.send();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.quietTimer) clearTimeout(this.quietTimer);
    ipcMain.removeListener("amo:start-act", this.onAct);
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }

  private readonly onAct = (event: Electron.IpcMainEvent, action: unknown, value?: unknown): void => {
    if (!this.win || event.sender !== this.win.webContents) return;
    if (action === "log") shell.showItemInFolder(this.options.logFile);
    else if (action === "size" && typeof value === "number" && Number.isFinite(value)) this.win.setContentSize(WIDTH, Math.max(120, Math.min(560, Math.ceil(value))));
    else if (action === "minimize") this.win.minimize();
    else if (action === "retry") this.answer("retry");
    else if (action === "quit") this.answer("quit");
  };

  private answer(choice: StartChoice): void {
    if (this.choose) {
      const choose = this.choose;
      this.choose = null;
      choose(choice);
    } else if (choice === "quit") this.abort.abort();
  }

  private show(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    if (this.win || this.closed || this.options.display === false) return;
    this.shown = true;
    const win = new BrowserWindow({
      width: WIDTH,
      height: 190,
      useContentSize: true,
      title: "AMO Studio 正在启动",
      icon: this.options.icon,
      // Like the first-run setup: the system's light or dark (the person's 主题 is the Host's to say), AMO's colours.
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#111316" : "#efede8",
      titleBarStyle: "hidden",
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      // Like every test window: off-screen, out of the taskbar, never focused (LOOP_RULES red line 7).
      ...(this.options.testMode ? { x: -32000, y: -32000, skipTaskbar: true, focusable: false } : {}),
      paintWhenInitiallyHidden: true,
      webPreferences: { preload: this.options.preload, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    this.win = win;
    win.removeMenu();
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    // × is 退出, as the button (the start is ended, and Studio with it).
    win.on("close", (event) => {
      if (this.closed) return;
      event.preventDefault();
      this.answer("quit");
    });
    win.webContents.once("did-finish-load", () => this.send());
    win.once("ready-to-show", () => (this.options.testMode ? win.showInactive() : win.show()));
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(START_PAGE)}`);
  }

  private send(): void {
    const wc = this.win?.webContents;
    if (!wc || wc.isDestroyed() || wc.isLoading()) return;
    wc.send("amo:start-state", this.state);
  }
}

const WIDTH = 400;
