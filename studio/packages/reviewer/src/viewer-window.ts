import { BrowserWindow, ipcMain, screen } from "electron";
import { sessionIdOf, viewerHash, ViewerSet } from "./viewer-rules.js";
import { showAgain, showNew } from "./window-arrival.js";
import { sendMaximized } from "./window-controls.js";
import { roomyWidth } from "./window-rules.js";

// The viewer windows (查看器, stage 13): a file opened from a conversation (or a mark) shows in one preview window,
// loaded with #viewer?path=…; opening another file reuses it. 固定 keeps that window, and the next file opens a new one.
// R4-20 (2026-12-08): in Studio one preview window per session, and one an AI opens does not come to the front.

export interface ViewerWindowOptions {
  /** The UI's address (Host or dev server), once the Host is connected. */
  url(): string | null;
  preload: string;
  icon: string;
  testMode: boolean;
  /** A preview window per session (Studio); off in the AMO Reviewer program, which has none. */
  bySession?: boolean;
}

/** Handles `amo:open-viewer`, `amo:viewer-pin` and `amo:viewer-state`; returns what closes the viewers with the workbench. */
export function setupViewerWindows(options: ViewerWindowOptions): { closeAll(): void; open(target: unknown): void } {
  const set = new ViewerSet<BrowserWindow>();
  /** Viewers with comments not saved or not copied yet (their pages say so): 关掉其他查看器 leaves them. */
  const noted = new Set<BrowserWindow>();
  let opened = 0;

  // Opened from a page (amo:open-viewer) or, in the AMO Reviewer program, by the main process itself (2026-10-23).
  // `from`: the window whose page asked; a link followed in a viewer stays there (viewer-rules.ts).
  const open = (target: unknown, from: BrowserWindow | null = null): void => {
    const { owner, reuse } = set.target(options.bySession ? (sessionIdOf(target) ?? "") : "", from);
    const hash = viewerHash(options.bySession ? { ...(target as object), sessionId: owner || undefined } : target, ++opened);
    const url = options.url();
    const background = (target as { background?: unknown } | null)?.background === true;
    if (!hash || !url) return;
    if (reuse && !reuse.isDestroyed()) {
      void reuse.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`);
      showAgain(reuse, background, options.testMode);
      return;
    }
    const win = createViewerWindow(`${url}${hash}`, options, background, owner !== "");
    set.created(win, owner);
    win.on("closed", () => {
      set.closed(win);
      noted.delete(win);
    });
  };
  ipcMain.handle("amo:open-viewer", (event, target: unknown) => open(target, BrowserWindow.fromWebContents(event.sender)));

  // 固定 from the page: this window is kept. Answers whether it is (now) pinned.
  ipcMain.handle("amo:viewer-pin", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return !!win && set.pin(win);
  });
  ipcMain.handle("amo:viewer-state", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return { pinned: !!win && set.isPinned(win), others: win ? set.others(win).length : 0 };
  });
  ipcMain.on("amo:viewer-notes", (event, on: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && on === true) noted.add(win);
    else if (win) noted.delete(win);
  });
  // 关掉其他查看器 (R4-20): the pinned ones stay, and those with comments that would be lost (`kept`).
  ipcMain.handle("amo:viewers-close-others", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const others = win && set.ownerOf(win) !== null ? set.others(win).filter((w) => !w.isDestroyed()) : [];
    const gone = others.filter((w) => !noted.has(w));
    for (const w of gone) w.destroy();
    return { closed: gone.length, kept: others.length - gone.length };
  });

  return {
    open,
    closeAll: () => {
      for (const w of set.all()) if (!w.isDestroyed()) w.destroy();
    },
  };
}

function createViewerWindow(url: string, { preload, icon, testMode }: ViewerWindowOptions, background: boolean, named: boolean): BrowserWindow {
  const win = new BrowserWindow({
    // 1060 (was 1000): room in the head for 置顶 left of 最小化 (2026-10-31, 问题 #3), so 文件 mode's buttons still fit.
    // A session's (R4-20) has its name in the head as well: wider, where the screen has the room.
    width: named ? roomyWidth(1060, 1220, screen.getPrimaryDisplay().workArea.width) : 1060,
    height: 820,
    minWidth: 520,
    minHeight: 360,
    // The page renames it after the file (document.title).
    title: "查看器",
    icon,
    backgroundColor: "#efede8",
    // No system title bar (2026-10-29): the page's head is the title bar, with its own window buttons.
    titleBarStyle: "hidden",
    // Tests: off-screen, out of the taskbar, never focused (LOOP_RULES red line 7), as the workbench.
    show: false,
    ...(testMode ? { x: -32000, y: -32000, skipTaskbar: true, focusable: false } : {}),
    paintWhenInitiallyHidden: true,
    webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: !testMode },
  });
  sendMaximized(win);
  const origin = new URL(url).origin;
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, target) => {
    if (new URL(target).origin !== origin) event.preventDefault();
  });
  showNew(win, background, testMode);
  void win.loadURL(url);
  return win;
}
