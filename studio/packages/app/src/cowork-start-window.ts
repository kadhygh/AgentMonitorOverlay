import { BrowserWindow, ipcMain } from "electron";
import { sendMaximized } from "@amo-studio/reviewer";

// 开启协作窗口 (2026-11-26, plans/cowork.md「从对话里拉起协作」, the user: 确认窗是单独的新窗口 —「这样比较好处理，而且这时可以选人」):
// an AI called cowork_start; the workbench asks for this window (#cowork-start?id=…) with the draft, for the person to
// change, pick people and confirm or cancel. One window per draft: asking again brings it forward. The page closes itself
// once decided; they close with the workbench. Made like 计划窗口 (plan-window.ts).

export interface CoworkStartWindowOptions {
  /** The UI's address (the Host, or the dev server). */
  url: string;
  preload: string;
  icon: string;
  testMode: boolean;
  mainWindow: BrowserWindow;
}

const ID = /^[\w-]{1,80}$/;

/** `#cowork-start?id=…` for a valid request, null otherwise. */
export function coworkStartHash(target: unknown): string | null {
  const id = (target as { id?: unknown } | null)?.id;
  return typeof id === "string" && ID.test(id) ? `#cowork-start?${new URLSearchParams({ id }).toString()}` : null;
}

/** Handles `amo:open-cowork-start`; call once, after the workbench window exists. */
export function installCoworkStartWindows(options: CoworkStartWindowOptions): void {
  const windows = new Map<string, BrowserWindow>();

  ipcMain.handle("amo:open-cowork-start", (_event, target: unknown) => {
    const hash = coworkStartHash(target);
    if (!hash) return;
    const id = (target as { id: string }).id;
    const open = windows.get(id);
    if (open && !open.isDestroyed()) {
      // The same draft asked again (the AI changed it): the page reads it again.
      open.webContents.reload();
      if (options.testMode) return;
      if (open.isMinimized()) open.restore();
      open.show();
      open.focus();
      return;
    }
    const win = createWindow(`${options.url}${hash}`, options);
    windows.set(id, win);
    win.on("closed", () => {
      if (windows.get(id) === win) windows.delete(id);
    });
  });

  options.mainWindow.on("closed", () => {
    for (const w of windows.values()) if (!w.isDestroyed()) w.destroy();
    windows.clear();
  });
}

function createWindow(url: string, { preload, icon, testMode }: CoworkStartWindowOptions): BrowserWindow {
  const win = new BrowserWindow({
    width: 760,
    height: 900,
    minWidth: 520,
    minHeight: 480,
    title: "开启协作",
    icon,
    backgroundColor: "#efede8",
    // No system title bar (AMO's style): the page's head drags the window and has its buttons.
    titleBarStyle: "hidden",
    // Tests: off-screen, out of the taskbar, never focused (LOOP_RULES red line 7), as the workbench.
    show: false,
    ...(testMode ? { x: -32000, y: -32000, skipTaskbar: true, focusable: false } : {}),
    paintWhenInitiallyHidden: true,
    webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: !testMode },
  });
  win.setMenuBarVisibility(false);
  sendMaximized(win);
  const origin = new URL(url).origin;
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, target) => {
    if (new URL(target).origin !== origin) event.preventDefault();
  });
  win.once("ready-to-show", () => (testMode ? win.showInactive() : win.show()));
  void win.loadURL(url);
  return win;
}
