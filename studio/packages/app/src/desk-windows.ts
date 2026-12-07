import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, ipcMain, screen, type IpcMainInvokeEvent } from "electron";
import { displays } from "./focus-window.js";
import { placeDeskWin } from "./placement.js";
import { agentSpec, askedSize, cleanMessage, DESK_WIN_MAX, DeskWinError, DeskWinSet, infoOf, LEAD_ID, leadSpec, openSpec, readDeskWinFile, reopenSpec, sessionSpec, updateSpec, type DeskWinSpec } from "./desk-win-rules.js";

// 工作台窗口 (R3-6, 2026-12-03, plans/done/desk-windows.md): the 工作台 page (page.html) and the pages in these windows open
// windows of their own with amo.window.* — an HTML file of the 工作台 folder or anywhere on this computer, in the same
// sandboxed frame with the same amo — which can go anywhere, past the workbench's edge, onto another display. One
// window per id (reuse is the opener's choice: same id = that window); pin keeps one (a press back in AMO does not put
// it away, the page going does not close it, it comes back after a restart); top puts it over every program. The rules
// are desk-win-rules.ts; the frame and the head are the UI's (#desk-win?id=…, ui/src/desk/windows/). 会话弹窗
// (round-window.ts) is not touched: its way is borrowed, not shared (the user 12-03).

export interface DeskWindowOptions {
  /** The UI's address (the Host, or the dev server). */
  url: string;
  preload: string;
  icon: string;
  testMode: boolean;
  mainWindow: BrowserWindow;
  /** Studio's data folder: desk-windows.json goes there, never beside the program (AGENTS.md 架构约束 2). */
  dataDir: string;
}

const FIRST_SIZE = { width: 520, height: 640 };

// Tests only (R3-6 第 2 批): AMO_STUDIO_DESK_LEAD_POP=1 makes the workbench behave as if the shell had no 主控对话 window,
// so the floating 主控弹窗 kept for that case (LeadPop.tsx) is still covered by e2e. Asked by the preload as it loads
// (sendSync), so answered from the start, before any window exists.
ipcMain.on("amo:deskwin-lead-pop", (event) => {
  event.returnValue = process.env.AMO_STUDIO_TEST === "1" && process.env.AMO_STUDIO_DESK_LEAD_POP === "1";
});

type Answer<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (err: unknown): { ok: false; error: string } => ({ ok: false, error: err instanceof DeskWinError ? err.message : err instanceof Error ? err.message : String(err) });

/** Handles the amo:deskwin-* calls; call once, after the workbench window exists. */
export function installDeskWindows(options: DeskWindowOptions): void {
  const { mainWindow, testMode } = options;
  const file = join(options.dataDir, "desk-windows.json");
  const set = new DeskWinSet<BrowserWindow>(readFile(file));
  /** Windows AMO is closing itself (the page gone, the feature off, quitting): a pinned one of them comes back next time. */
  const quiet = new WeakSet<BrowserWindow>();
  /** Hidden with the workbench (to the tray): shown again with it. */
  let hiddenWithMain: BrowserWindow[] = [];
  let nonce = 0;
  /** The workbench shows its 工作台 page now (its frame said so; gone with pageGone): amo.window.send("page") reaches it. */
  let pageHere = false;

  let saveTimer: NodeJS.Timeout | null = null;
  const saveNow = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    try {
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(set.file(), null, 2));
      renameSync(tmp, file);
    } catch (err) {
      console.error("desk-windows.json not written:", err);
    }
  };
  const save = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 300);
  };

  /** Everyone who may hear of windows: the workbench (its 工作台 page) and every 工作台窗口. */
  const tell = (type: "opened" | "closed" | "changed", spec: DeskWinSpec) => {
    const w = set.get(spec.id)?.win;
    const e = { type, id: spec.id, pin: spec.pin, top: spec.top, visible: type !== "closed" && !!w && !w.isDestroyed() && w.isVisible() };
    for (const w of [mainWindow, ...set.all()]) if (!w.isDestroyed()) w.webContents.send("amo:deskwin-event", e);
  };
  /**
   * The window's own page: what it shows now; `reload` when its page is to load again (opened again under its id, a
   * new path or args), with `n` changing each time so the same file asked again loads again.
   */
  const sendSpec = (win: BrowserWindow, spec: DeskWinSpec, reload: boolean) => {
    if (!win.isDestroyed()) win.webContents.send("amo:deskwin-spec", { ...spec, n: ++nonce, reload });
  };

  /** Who asks: the workbench is "page"; a 工作台窗口 is its id; anything else may not. */
  const openerOf = (event: IpcMainInvokeEvent): string => {
    const w = BrowserWindow.fromWebContents(event.sender);
    if (w && w === mainWindow) return "page";
    const id = w ? set.idOf(w) : undefined;
    if (!id) throw new DeskWinError("这里不能开窗口");
    return id;
  };
  const named = (id: unknown, opener: string): string => {
    if (id === undefined || id === null || id === "") {
      if (opener === "page") throw new DeskWinError("要给窗口的 id");
      return opener;
    }
    if (typeof id !== "string") throw new DeskWinError("窗口的 id 要是文字");
    // AMO's own (the 主控对话, `_lead`): only itself, never a page.
    if (id.startsWith("_") && id !== opener) throw new DeskWinError(`${id} 是 AMO 自己的窗口`);
    return id;
  };

  const forward = (win: BrowserWindow, focus: boolean) => {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (testMode || !focus) win.showInactive();
    else {
      win.show();
      win.focus();
    }
  };

  const applyTop = (win: BrowserWindow, top: boolean) => {
    if (win.isDestroyed()) return;
    // 置顶 off: owned by the workbench (above it, not above other programs, minimised with it); on: owned by no one,
    // over every program, staying when the workbench is minimised.
    win.setParentWindow(top ? null : mainWindow);
    win.setAlwaysOnTop(top, "floating");
  };

  const close = (win: BrowserWindow, byAmo: boolean) => {
    if (win.isDestroyed()) return;
    if (byAmo) quiet.add(win);
    win.destroy();
  };

  const create = (spec: DeskWinSpec, focus: boolean): BrowserWindow => {
    const main = mainWindow.isMaximized() || mainWindow.isMinimized() ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    const area = screen.getDisplayMatching(main).workArea;
    const size = askedSize(spec, FIRST_SIZE, area);
    const bounds = testMode ? size : placeDeskWin(set.boundsOf(spec.id), size, main, displays(), set.all().map((w) => w.getBounds()));
    const win = new BrowserWindow({
      ...bounds,
      minWidth: 280,
      minHeight: 200,
      title: spec.title ?? (spec.kind === "lead" ? "主控" : "工作台窗口"),
      icon: options.icon,
      backgroundColor: "#efede8",
      ...(spec.top ? { alwaysOnTop: true } : { parent: mainWindow }),
      // No system title bar (AMO's style): the page's head drags the window; its edges size it. Not maximised, not
      // full screen (as the 画布小窗).
      titleBarStyle: "hidden",
      maximizable: false,
      fullscreenable: false,
      // Tests: off-screen, out of the taskbar, never focused (LOOP_RULES red line 7), as the workbench.
      show: false,
      ...(testMode ? { x: -32000, y: -32000, skipTaskbar: true, focusable: false } : {}),
      paintWhenInitiallyHidden: true,
      webPreferences: { preload: options.preload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: !testMode },
    });
    if (spec.top) win.setAlwaysOnTop(true, "floating");
    win.setMenuBarVisibility(false);
    const origin = new URL(options.url).origin;
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event, target) => {
      if (new URL(target).origin !== origin) event.preventDefault();
    });
    win.once("ready-to-show", () => {
      forward(win, focus);
      const id = set.idOf(win);
      if (id) tell("changed", set.get(id)!.spec);
    });
    if (!testMode) {
      // Where it is and how big, under its id (written once it has been still a moment).
      let soon: NodeJS.Timeout | null = null;
      const remember = () => {
        if (soon) clearTimeout(soon);
        soon = null;
        if (win.isDestroyed() || win.isMinimized()) return;
        const id = set.idOf(win);
        if (!id) return;
        set.setBounds(id, win.getBounds());
        save();
      };
      const later = () => {
        if (soon) clearTimeout(soon);
        soon = setTimeout(remember, 500);
      };
      win.on("resize", later);
      win.on("move", later);
      win.on("close", remember);
    }
    win.on("closed", () => {
      const id = set.idOf(win);
      if (!id) return;
      const spec = set.get(id)!.spec;
      set.removed(id, quiet.has(win));
      hiddenWithMain = hiddenWithMain.filter((w) => w !== win);
      save();
      tell("closed", spec);
    });
    void win.loadURL(`${options.url}#desk-win?id=${encodeURIComponent(spec.id)}`);
    return win;
  };

  const open = (spec: DeskWinSpec, raw: unknown, focus: boolean): { id: string; reused: boolean } => {
    const had = set.get(spec.id);
    if (had && !had.win.isDestroyed()) {
      const before = had.spec;
      const next = reopenSpec(before, raw, spec);
      set.changed(spec.id, next);
      if (next.top !== before.top) applyTop(had.win, next.top);
      sendSpec(had.win, next, true);
      forward(had.win, focus);
      save();
      tell("changed", next);
      return { id: spec.id, reused: true };
    }
    set.mayOpen(spec.opener, Date.now());
    const win = create(spec, focus);
    set.added(win, spec);
    save();
    tell("opened", spec);
    return { id: spec.id, reused: false };
  };

  const handle = <T>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => T) =>
    ipcMain.handle(channel, (event, ...args): Answer<T> => {
      try {
        return { ok: true, value: fn(event, ...args) };
      } catch (err) {
        return fail(err);
      }
    });

  handle("amo:deskwin-open", (event, raw) => {
    const opener = openerOf(event);
    return open(openSpec(raw, opener), raw, true);
  });
  handle("amo:deskwin-close", (event, id) => {
    const opener = openerOf(event);
    const e = set.get(named(id, opener));
    if (!e) throw new DeskWinError(`没有开着的窗口 ${String(id)}`);
    close(e.win, false);
    return null;
  });
  handle("amo:deskwin-focus", (event, id) => {
    const e = set.get(named(id, openerOf(event)));
    if (!e) throw new DeskWinError(`没有开着的窗口 ${String(id)}`);
    forward(e.win, true);
    return null;
  });
  handle("amo:deskwin-update", (event, id, patch) => {
    const opener = openerOf(event);
    const name = named(id, opener);
    const e = set.get(name);
    if (!e) throw new DeskWinError(`没有开着的窗口 ${name}`);
    const before = e.spec;
    // trust given or kept only by the 工作台 page (R3-17).
    const next = updateSpec(before, patch, opener === "page");
    set.changed(name, next);
    if (next.top !== before.top) applyTop(e.win, next.top);
    sendSpec(e.win, next, next.path !== before.path || JSON.stringify(next.args) !== JSON.stringify(before.args));
    save();
    tell("changed", next);
    return null;
  });
  handle("amo:deskwin-list", (event) => {
    openerOf(event);
    return set.list();
  });
  // amo.window.self(): the page is "page"; a window its id, args, pin, top.
  handle("amo:deskwin-self", (event) => {
    const opener = openerOf(event);
    if (opener === "page") return { id: "page" };
    const s = set.get(opener)!.spec;
    return { id: s.id, args: s.args ?? null, pin: s.pin, top: s.top, trust: s.trust === true };
  });
  // The window's own page, loading: what it shows.
  handle("amo:deskwin-spec", (event) => {
    const w = BrowserWindow.fromWebContents(event.sender);
    const id = w ? set.idOf(w) : undefined;
    if (!id) throw new DeskWinError("这不是工作台窗口");
    return { ...set.get(id)!.spec, n: ++nonce };
  });
  // The head's 钉住 / 置顶 (only those the opener gave it; the shell does not check which: the person's own window).
  handle("amo:deskwin-set", (event, patch) => {
    const w = BrowserWindow.fromWebContents(event.sender);
    const id = w ? set.idOf(w) : undefined;
    if (!w || !id) throw new DeskWinError("这不是工作台窗口");
    const p = (patch ?? {}) as { pin?: unknown; top?: unknown };
    const before = set.get(id)!.spec;
    const next = { ...before, ...(typeof p.pin === "boolean" ? { pin: p.pin } : {}), ...(typeof p.top === "boolean" ? { top: p.top } : {}) };
    set.changed(id, next);
    if (next.top !== before.top) applyTop(w, next.top);
    save();
    tell("changed", next);
    return infoOf(next);
  });

  const fromMain = (event: IpcMainInvokeEvent) => {
    if (BrowserWindow.fromWebContents(event.sender) !== mainWindow) throw new DeskWinError("只有 AMO 的主窗口能这样做");
  };
  // The workbench connected to the Host with 工作台 on and its 主控 there: the pinned windows of the last run come back
  // (without taking the focus). A file gone is said inside its window; × lets it go.
  handle("amo:deskwin-restore", (event) => {
    fromMain(event);
    const back: string[] = [];
    for (const spec of set.toRestore()) {
      if (set.size() >= DESK_WIN_MAX) break;
      try {
        const win = create(spec, false);
        set.added(win, spec);
        tell("opened", spec);
        back.push(spec.id);
      } catch (err) {
        console.error("desk window not restored:", spec.id, err);
      }
    }
    if (back.length) save();
    return back;
  });
  // The 工作台 page went (another page, page.html loaded again): what it opened and did not pin goes with it.
  const pageGone = () => {
    pageHere = false;
    for (const i of set.list()) if (i.opener === "page" && !i.pin) close(set.get(i.id)!.win, true);
  };
  handle("amo:deskwin-page-gone", (event) => {
    fromMain(event);
    pageGone();
    return null;
  });
  handle("amo:deskwin-page-here", (event) => {
    fromMain(event);
    pageHere = true;
    return null;
  });

  // amo.window.send (batch 3): JSON from one page to another, `from` the sender ("page" or its window's id). Only HTML
  // windows have a page to hear it; the 工作台 page only while the workbench shows it (state that must outlive that goes
  // into files, as before).
  handle("amo:deskwin-send", (event, to, data) => {
    const from = openerOf(event);
    const message = { from, data: cleanMessage(data) };
    if (to === "page") {
      if (!pageHere || mainWindow.isDestroyed()) throw new DeskWinError("工作台页面没开着");
      mainWindow.webContents.send("amo:deskwin-message", message);
      return null;
    }
    if (typeof to !== "string" || !to) throw new DeskWinError("要给收的窗口的 id（工作台页面是 \"page\"）");
    const e = set.get(to);
    if (!e || e.win.isDestroyed()) throw new DeskWinError(`没有开着的窗口 ${to}`);
    if (e.spec.kind !== "html") throw new DeskWinError(`${to} 不是 HTML 页面的窗口，收不到`);
    e.win.webContents.send("amo:deskwin-message", message);
    return null;
  });

  // The `window` tool group (batch 3): a session asked the Host, the Host told the workbench, the workbench asks here.
  // Opened by "session:<id>" with its name in the head; in front but without the keyboard unless `focus` (the person
  // may be typing elsewhere). A session never touches AMO's own windows (`_lead`).
  handle("amo:deskwin-agent", (event, raw) => {
    fromMain(event);
    const o = (raw && typeof raw === "object" ? raw : {}) as { op?: unknown; spec?: unknown; id?: unknown; by?: { session?: unknown; name?: unknown }; focus?: unknown };
    if (o.op === "list") return set.list();
    if (o.op === "close") {
      if (typeof o.id !== "string" || !o.id) throw new DeskWinError("要给窗口的 id");
      if (o.id.startsWith("_")) throw new DeskWinError(`${o.id} 是 AMO 自己的窗口`);
      const e = set.get(o.id);
      if (!e) throw new DeskWinError(`没有开着的窗口 ${o.id}`);
      close(e.win, false);
      return { id: o.id, closed: true };
    }
    if (o.op !== "open") throw new DeskWinError("op 要是 open、close 或 list");
    const by = { session: String(o.by?.session ?? ""), name: typeof o.by?.name === "string" ? o.by.name : "" };
    const opened = open(agentSpec(o.spec, by), o.spec, o.focus === true);
    return { ...opened, opened: true };
  });

  // 测试功能「工作台」 turned off: every window goes; the file stays, so they come back when it is on again.
  handle("amo:deskwin-off", (event) => {
    fromMain(event);
    closeAll();
    return null;
  });

  // The 主控对话 (R3-6 第 2 批, 2026-12-03): Ctrl J and 「主控」 in the workbench, Ctrl J and × in the window itself.
  // "toggle": open (or shown again) if it is not showing, closed if it is; "open": open and in front. pin / top: as the
  // workbench remembers them from last time (localStorage amo.desk.lead); AMO's own window, so both switches show.
  handle("amo:deskwin-lead", (event, raw) => {
    const w = BrowserWindow.fromWebContents(event.sender);
    if (!w || (w !== mainWindow && set.idOf(w) !== LEAD_ID)) throw new DeskWinError("只有 AMO 自己能开主控对话");
    const op = (raw as { op?: unknown } | null)?.op === "toggle" ? "toggle" : "open";
    const had = set.get(LEAD_ID);
    if (had && !had.win.isDestroyed()) {
      if (op === "toggle" && had.win.isVisible()) {
        // Put away by the person: a pinned one does not come back next time either.
        close(had.win, false);
        return { open: false };
      }
      forward(had.win, true);
      tell("changed", had.spec);
      return { open: true };
    }
    const spec = leadSpec(raw);
    const win = create(spec, true);
    set.added(win, spec);
    save();
    tell("opened", spec);
    return { open: true };
  });

  // AMO's own window on a session (R3-25): asked by the workbench for a session without a task. The person's own click,
  // so neither limit (how many, how fast) applies, as for the 主控对话.
  handle("amo:deskwin-session", (event, id) => {
    fromMain(event);
    const spec = sessionSpec(id);
    const had = set.get(spec.id);
    if (had && !had.win.isDestroyed()) {
      forward(had.win, true);
      tell("changed", had.spec);
      return { id: spec.id, reused: true };
    }
    const win = create(spec, true);
    set.added(win, spec);
    save();
    tell("opened", spec);
    return { id: spec.id, reused: false };
  });

  // Not pinned: put away when the person goes back to AMO — the workbench or another AMO window (not another 工作台窗口:
  // one may open the next; nor another program, which may be what it is read beside). The 主控对话 is hidden, not
  // closed: Ctrl J brings it back at once, its conversation where it was.
  app.on("browser-window-focus", (_event, focused) => {
    if (set.idOf(focused)) return;
    for (const i of set.list()) {
      if (i.pin) continue;
      const e = set.get(i.id)!;
      if (i.id === LEAD_ID) {
        if (!e.win.isDestroyed() && e.win.isVisible()) {
          e.win.hide();
          tell("changed", e.spec);
        }
      } else close(e.win, true);
    }
  });

  // The workbench to the tray (its ×): every window hidden, not closed; back with it.
  mainWindow.on("hide", () => {
    hiddenWithMain = set.all().filter((w) => !w.isDestroyed() && w.isVisible());
    for (const w of hiddenWithMain) w.hide();
  });
  mainWindow.on("show", () => {
    for (const w of hiddenWithMain) if (!w.isDestroyed()) w.showInactive();
    hiddenWithMain = [];
  });
  // The workbench's page loaded again (F5): its 工作台 page is gone with it.
  mainWindow.webContents.on("did-navigate", pageGone);

  const closeAll = () => {
    for (const w of set.all()) close(w, true);
  };
  // Quitting: the pinned ones written down, then closed before the workbench is (a window left open to go with it kept
  // quitting from reaching will-quit for the 会话弹窗, 2026-11-16).
  app.on("before-quit", () => {
    closeAll();
    saveNow();
  });
  mainWindow.on("closed", () => {
    closeAll();
    saveNow();
  });
}

function readFile(file: string) {
  try {
    return existsSync(file) ? readDeskWinFile(JSON.parse(readFileSync(file, "utf8"))) : undefined;
  } catch {
    return undefined;
  }
}
