import { BrowserWindow, ipcMain, screen } from "electron";
import { canSwitch, reviewHash } from "./review-rules.js";
import { showAgain, showNew } from "./window-arrival.js";
import { sendMaximized } from "./window-controls.js";
import { roomyWidth } from "./window-rules.js";

// The Git Review windows (S11-D): one ordinary window per project, loaded with #review?workspace=…&session=…. Opening
// a project's review again brings its window forward (and points it at the new session) instead of opening another.
// A commit from the history (S13-B) opens in a window of its own, one per commit: #review?workspace=…&commit=….
// 2026-10-16: a commit's window can switch to another commit (picked in its 历史); it then counts as that commit's
// window, so opening that commit again brings it forward.
// R4-20 (2026-12-08, the user: several sessions took the window from each other): in Studio each session has windows of
// its own (`bySession`), and one an AI opens does not come to the front (window-arrival.ts).

export interface ReviewWindowOptions {
  /** The UI's address (Host or dev server), once the Host is connected. */
  url(): string | null;
  preload: string;
  icon: string;
  testMode: boolean;
  /** Windows per session (Studio); off in the AMO Reviewer program, which has none. */
  bySession?: boolean;
}

/** Handles `amo:open-review` from the pages; returns what the main window needs to close the reviews with it. */
export function setupReviewWindows(options: ReviewWindowOptions): { closeAll(): void; open(target: unknown): void } {
  /** Each window: what it shows (its key) and whose it is. */
  const windows = new Map<BrowserWindow, { key: string; session: string | null }>();
  const find = (key: string) => [...windows].find(([w, x]) => x.key === key && !w.isDestroyed())?.[0];

  // Opened from a page (amo:open-review) or, in the AMO Reviewer program, by the main process itself (2026-10-23).
  const open = (target: unknown): void => {
    const t = reviewHash(target, options.bySession);
    const background = (target as { background?: unknown } | null)?.background === true;
    const url = options.url();
    if (!t || !url) return;
    const existing = find(t.key);
    if (existing && !existing.isDestroyed()) {
      // Same project (and session): the page follows the new hash, and the window comes forward.
      void existing.webContents.executeJavaScript(`location.hash = ${JSON.stringify(t.hash)}`);
      showAgain(existing, background, options.testMode);
      return;
    }
    const win = createReviewWindow(`${url}${t.hash}`, options, background, !!options.bySession && !!t.session);
    windows.set(win, t);
    win.on("closed", () => windows.delete(win));
  };
  ipcMain.handle("amo:open-review", (_event, target: unknown) => open(target));

  // A commit's window shows another commit of the same project instead.
  ipcMain.handle("amo:switch-review", (event, target: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const was = win && windows.get(win);
    const t = was && reviewHash({ ...(target as object), sessionId: was.session ?? undefined }, options.bySession);
    if (!t || !win || !canSwitch(was.key, t.key)) return;
    windows.set(win, t);
    void win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(t.hash)}`);
  });

  return {
    open,
    closeAll: () => {
      for (const w of windows.keys()) if (!w.isDestroyed()) w.destroy();
      windows.clear();
    },
  };
}

function createReviewWindow(url: string, { preload, icon, testMode }: ReviewWindowOptions, background: boolean, named: boolean): BrowserWindow {
  const win = new BrowserWindow({
    // A session's (R4-20) has its name in the head as well: wider, where the screen has the room.
    width: named ? roomyWidth(1280, 1400, screen.getPrimaryDisplay().workArea.width) : 1280,
    height: 860,
    minWidth: 800,
    minHeight: 500,
    // The page renames it after its project (document.title).
    title: "Git Review",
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
