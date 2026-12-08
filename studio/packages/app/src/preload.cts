// Sandboxed preload (CommonJS). Exposes only what the UI needs to reach the Host; the token never appears in
// command-line arguments or URLs.
import electron = require("electron");

/** A bookmarked passage of a reply (书签, 2026-10-19): the workbench scrolls to it and flashes it. */
type Passage = { itemId: string; start: number; end: number; quote: string };

/** Tests of the floating 主控弹窗 only (desk-windows.ts): no 主控对话 window from this shell. */
const leadPop = electron.ipcRenderer.sendSync("amo:deskwin-lead-pop") === true;

electron.contextBridge.exposeInMainWorld("amo", {
  host: (): Promise<{ url: string; token: string } | null> => electron.ipcRenderer.invoke("amo:host"),
  pickDirectory: (start?: string | null): Promise<string | null> => electron.ipcRenderer.invoke("amo:pick-directory", start ?? undefined),
  /** Studio's own folder picker (2026-10-25): this machine's disks only; each call answers { ok, value } or { ok, error }. */
  folders: {
    drives: (refresh?: boolean): Promise<unknown> => electron.ipcRenderer.invoke("amo:folders-drives", refresh === true),
    list: (path: string): Promise<unknown> => electron.ipcRenderer.invoke("amo:folders-list", path),
    create: (parent: string, name: string): Promise<unknown> => electron.ipcRenderer.invoke("amo:folders-create", parent, name),
    rename: (path: string, name: string): Promise<unknown> => electron.ipcRenderer.invoke("amo:folders-rename", path, name),
  },
  openExternal: (url: string): Promise<void> => electron.ipcRenderer.invoke("amo:open-external", url),
  /** 「AMO 娘」 (2026-10-26): the workbench window's icon shows one of her faces (its file name), or the app's (null). */
  setAppIcon: (face: string | null): void => electron.ipcRenderer.send("amo:app-icon", face),
  /** The page's summary of one window drag (lib/resizeTrace.ts), for logs/resize-trace.log. */
  trace: (summary: unknown): void => electron.ipcRenderer.send("amo:trace", summary),
  copyText: (text: string): Promise<void> => electron.ipcRenderer.invoke("amo:copy", text),
  /** 另存为 (2026-11-11): the system's save dialog, then the file written there (`bytes`, else read from `url`). */
  saveFile: (input: { name: string; bytes?: Uint8Array; url?: string }): Promise<{ saved: boolean; path?: string; error?: string }> => electron.ipcRenderer.invoke("amo:save-file", input),
  /** 复制图片 (2026-11-11): the picture itself on the clipboard (`bytes` PNG or JPEG, else read from `url`). */
  copyImage: (input: { bytes?: Uint8Array; url?: string }): Promise<{ copied: boolean; width?: number; height?: number; error?: string }> => electron.ipcRenderer.invoke("amo:copy-image", input),
  /** The width (CSS px) the page's top bar needs: the window is not made narrower (2026-10-23). */
  setMinWidth: (px: number): void => electron.ipcRenderer.send("amo:min-width", px),
  /** The workbench window's own title bar buttons. */
  windowControls: {
    minimize: (): void => electron.ipcRenderer.send("amo:window", "minimize"),
    toggleMaximize: (): void => electron.ipcRenderer.send("amo:window", "maximize"),
    close: (): void => electron.ipcRenderer.send("amo:window", "close"),
    isMaximized: (): Promise<boolean> => electron.ipcRenderer.invoke("amo:window-maximized"),
    /** 置顶 (问题 #3): on top of other windows or not; without a value, whether it is (the viewer and Git Review). */
    onTop: (on?: boolean): Promise<boolean> => electron.ipcRenderer.invoke("amo:window-top", on),
    onMaximized: (cb: (maximized: boolean) => void): (() => void) => {
      const listener = (_event: unknown, maximized: boolean) => cb(maximized);
      electron.ipcRenderer.on("amo:window-maximized", listener);
      return () => electron.ipcRenderer.removeListener("amo:window-maximized", listener);
    },
  },
  /** 界面大小 (2026-10-15): the zoom of every Studio page. */
  uiScale: {
    get: (): Promise<number> => electron.ipcRenderer.invoke("amo:ui-scale-get"),
    set: (scale: number): Promise<void> => electron.ipcRenderer.invoke("amo:ui-scale-set", scale),
    onChange: (cb: (scale: number) => void): (() => void) => {
      const listener = (_event: unknown, scale: number) => cb(scale);
      electron.ipcRenderer.on("amo:ui-scale-changed", listener);
      return () => electron.ipcRenderer.removeListener("amo:ui-scale-changed", listener);
    },
  },
  /** 设置 → 维护 → 崩溃转储 (2026-11-10). */
  crashDumps: {
    get: (): Promise<unknown> => electron.ipcRenderer.invoke("amo:crash-dumps-get"),
    set: (on: boolean | null): Promise<unknown> => electron.ipcRenderer.invoke("amo:crash-dumps-set", on),
    open: (): Promise<string> => electron.ipcRenderer.invoke("amo:crash-dumps-open"),
  },
  /** 启动窗口 (R3-11, start-window.ts): the Host's start as it goes, and what the person chose. */
  start: {
    onState: (cb: (state: unknown) => void): void => {
      electron.ipcRenderer.on("amo:start-state", (_event: unknown, state: unknown) => cb(state));
    },
    act: (action: string, value?: number): void => electron.ipcRenderer.send("amo:start-act", action, value),
  },
  /** First-run setup window of the portable build only (the handlers exist only while it is open). */
  setup: {
    info: (): Promise<unknown> => electron.ipcRenderer.invoke("amo:setup-info"),
    pick: (): Promise<string | null> => electron.ipcRenderer.invoke("amo:setup-pick"),
    done: (dataDir: string): Promise<unknown> => electron.ipcRenderer.invoke("amo:setup-done", dataDir),
  },
  focus: {
    get: (): Promise<boolean> => electron.ipcRenderer.invoke("amo:focus-get"),
    set: (on: boolean): Promise<void> => electron.ipcRenderer.invoke("amo:focus-set", on),
    onChange: (cb: (on: boolean) => void): (() => void) => {
      const listener = (_event: unknown, on: boolean) => cb(on);
      electron.ipcRenderer.on("amo:focus-changed", listener);
      return () => electron.ipcRenderer.removeListener("amo:focus-changed", listener);
    },
    /** Focus window only: let clicks through (true) or catch them (false); used by 点击穿透. */
    setIgnoreMouse: (ignore: boolean): void => electron.ipcRenderer.send("amo:focus-mouse", ignore),
    /** Focus window only: 移动位置 starts (true) or ends; while it lasts the window may activate, so a drag moves it. */
    setMoving: (on: boolean): void => electron.ipcRenderer.send("amo:focus-moving", on),
    /** Focus window only: 拖拽调整大小 is on (true) or off; while on the window may activate, so the grip takes presses. */
    setSizing: (on: boolean): void => electron.ipcRenderer.send("amo:focus-sizing", on),
    /** Focus window only: a field in it was pressed (true) or left; meanwhile the window has the keyboard. */
    setTyping: (on: boolean): void => electron.ipcRenderer.send("amo:focus-typing", on),
    /** Focus window only: a drag of the resize grip starts, moves or ends; the main process follows the pointer. */
    resize: (phase: "start" | "move" | "end"): void => electron.ipcRenderer.send("amo:focus-resize", phase),
    /** Focus window only: the parts of the window that are Focus (panel, robot, settings); clicks elsewhere go through. */
    setShape: (rects: Array<{ x: number; y: number; width: number; height: number }>): void => electron.ipcRenderer.send("amo:focus-shape", rects),
    /** Focus window only: the page saw a press (a click Chromium dropped is given back otherwise; focus-clicks.ts). */
    pressed: (): void => electron.ipcRenderer.send("amo:focus-pointer"),
    /** Focus window only: the robot leaves Focus and flies about the screen saying `message` (or says it, flying). */
    fly: (message: string): void => electron.ipcRenderer.send("amo:bot-fly", message),
    /** Focus window only: the flying robot comes back. */
    land: (): void => electron.ipcRenderer.send("amo:bot-land"),
    /** 主窗口回到屏幕中央 (2026-10-19): the main window in the middle of the display Focus is on, in front. */
    centerMain: (): Promise<void> => electron.ipcRenderer.invoke("amo:main-center"),
    /** Focus window only: the flying robot was clicked (it has landed). */
    onBotCaught: (cb: () => void): (() => void) => {
      const listener = () => cb();
      electron.ipcRenderer.on("amo:bot-caught", listener);
      return () => electron.ipcRenderer.removeListener("amo:bot-caught", listener);
    },
    /** Focus window only: a right-click on its title row (a drag area the page never hears about), in page pixels. */
    onContextMenu: (cb: (at: { x: number; y: number }) => void): (() => void) => {
      const listener = (_event: unknown, at: { x: number; y: number }) => cb(at);
      electron.ipcRenderer.on("amo:focus-context-menu", listener);
      return () => electron.ipcRenderer.removeListener("amo:focus-context-menu", listener);
    },
  },
  /** The flying robot's own window (#bot). */
  bot: {
    message: (): Promise<string> => electron.ipcRenderer.invoke("amo:bot-message"),
    onSay: (cb: (message: string) => void): (() => void) => {
      const listener = (_event: unknown, message: string) => cb(message);
      electron.ipcRenderer.on("amo:bot-say", listener);
      return () => electron.ipcRenderer.removeListener("amo:bot-say", listener);
    },
    setShape: (rects: Array<{ x: number; y: number; width: number; height: number }>): void => electron.ipcRenderer.send("amo:bot-shape", rects),
    pressed: (): void => electron.ipcRenderer.send("amo:focus-pointer"),
    caught: (): void => electron.ipcRenderer.send("amo:bot-caught"),
  },
  /** 便签, a program of its own since 2026-10-23 (packages/notes): bring it up (starting it), its state, its settings. */
  scratchpad: {
    open: (): Promise<void> => electron.ipcRenderer.invoke("amo:scratchpad-open"),
    notesStatus: (): Promise<unknown> => electron.ipcRenderer.invoke("amo:notes-status"),
    startNotes: (): Promise<unknown> => electron.ipcRenderer.invoke("amo:notes-start"),
    openNotesSettings: (): Promise<void> => electron.ipcRenderer.invoke("amo:notes-settings"),
    /** 待办 bound to tasks (问题 #10): the program's 待办 (starting it), and binding one of its items (null: unbinding). */
    todo: (): Promise<unknown> => electron.ipcRenderer.invoke("amo:notes-todo"),
    bindTodo: (id: string, link: unknown): Promise<unknown> => electron.ipcRenderer.invoke("amo:notes-todo-link", { id, link }),
  },
  /**
   * The project's Git Review window (one per session and project), at a file when `file` is given (stage 13: 用 git diff 看), or a
   * commit's (one per commit, S13-B). `background` (R4-20): an AI opened it, so it does not come to the front.
   */
  openReview: (target: { workspaceId: string; sessionId?: string; file?: string; commit?: string; background?: boolean }): Promise<void> =>
    electron.ipcRenderer.invoke("amo:open-review", target),
  /** A commit's review window only: show another commit of the same project here. */
  switchReview: (target: { workspaceId: string; commit: string }): Promise<void> => electron.ipcRenderer.invoke("amo:switch-review", target),
  /** The viewer (查看器, stage 13): a file in its session's preview window (reused until 固定), at a line or range; or a 查看包. */
  openViewer: (target: { path: string; pack?: string; item?: string; workspaceId?: string; line?: number; endLine?: number; mode?: "file" | "changes"; sessionId?: string; remote?: string; cwd?: string; background?: boolean }): Promise<void> =>
    electron.ipcRenderer.invoke("amo:open-viewer", target),
  /** Viewer windows only: 固定 this window (the next file opens another), and whether it is. */
  pinViewer: (): Promise<boolean> => electron.ipcRenderer.invoke("amo:viewer-pin"),
  viewerState: (): Promise<{ pinned: boolean; others: number }> => electron.ipcRenderer.invoke("amo:viewer-state"),
  /** Viewer windows only (R4-20): 关掉其他查看器, and whether this one has comments that would be lost with it. */
  closeOtherViewers: (): Promise<{ closed: number; kept: number }> => electron.ipcRenderer.invoke("amo:viewers-close-others"),
  viewerNotes: (on: boolean): void => electron.ipcRenderer.send("amo:viewer-notes", on),
  /** 画布小窗 (2026-10-27): a topic's canvas in the small window on top; and, there, whether it stays on top. */
  openCanvasMini: (target: { topicId?: string }): Promise<void> => electron.ipcRenderer.invoke("amo:open-canvas-mini", target),
  canvasMiniTop: (on?: boolean): Promise<boolean> => electron.ipcRenderer.invoke("amo:canvas-mini-top", on),
  /** 计划窗口 (2026-11-09): the plan of a session (its latest, or the version `itemId`) in its own window. */
  openPlan: (target: { sessionId: string; itemId?: string }): Promise<void> => electron.ipcRenderer.invoke("amo:open-plan", target),
  /** 开启协作窗口 (2026-11-26): an AI's cowork_start draft, for the person to change and confirm. */
  openCoworkStart: (target: { id: string }): Promise<void> => electron.ipcRenderer.invoke("amo:open-cowork-start", target),
  /**
   * 会话弹窗 (2026-11-16): a card of 脉络's building, its session's conversation in a window of its own (the one not
   * pinned is reused). From the workbench: open, close a building's (`all`: pinned ones too), bring one forward, and
   * which are open; from such a window: 固定, whether it is, and 到对话里看 (the workbench shows that row; it closes).
   */
  round: {
    open: (target: { taskId: string; sessionId: string; towerFor: string; itemId?: string; title?: string }): Promise<void> => electron.ipcRenderer.invoke("amo:round-open", target),
    close: (target: { towerFor: string; all?: boolean }): Promise<void> => electron.ipcRenderer.invoke("amo:round-close", target),
    show: (sessionId: string): Promise<void> => electron.ipcRenderer.invoke("amo:round-show", sessionId),
    list: (): Promise<unknown> => electron.ipcRenderer.invoke("amo:rounds-get"),
    onList: (cb: (list: unknown) => void): (() => void) => {
      const listener = (_event: unknown, list: unknown) => cb(list);
      electron.ipcRenderer.on("amo:rounds", listener);
      return () => electron.ipcRenderer.removeListener("amo:rounds", listener);
    },
    onChat: (cb: (target: unknown) => void): (() => void) => {
      const listener = (_event: unknown, target: unknown) => cb(target);
      electron.ipcRenderer.on("amo:round-chat", listener);
      return () => electron.ipcRenderer.removeListener("amo:round-chat", listener);
    },
    pin: (): Promise<boolean> => electron.ipcRenderer.invoke("amo:round-pin"),
    state: (): Promise<{ pinned: boolean }> => electron.ipcRenderer.invoke("amo:round-state"),
    toChat: (itemId?: string, offset?: number): Promise<void> => electron.ipcRenderer.invoke("amo:round-chat", itemId, offset),
  },
  /**
   * 工作台窗口 (R3-6, 2026-12-03): amo.window.* of the 工作台 page (the workbench) and of the pages in these windows; the
   * shell knows who asks by the window. Each call answers { ok, value } or { ok, error }. In a window: what it shows
   * (spec, onSpec) and its head's 钉住 / 置顶 (set). From the workbench: restore, pageGone, off, and the 主控对话 (lead).
   */
  deskWin: {
    open: (spec: unknown): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-open", spec),
    close: (id?: string | null): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-close", id ?? null),
    focus: (id: string): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-focus", id),
    update: (id: string | null, patch: unknown): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-update", id, patch),
    list: (): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-list"),
    self: (): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-self"),
    spec: (): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-spec"),
    set: (patch: { pin?: boolean; top?: boolean }): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-set", patch),
    restore: (): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-restore"),
    pageGone: (): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-page-gone"),
    off: (): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-off"),
    /** Batch 3: JSON to another window ("page" = the 工作台 page); the workbench's page says it is there; a session's window_* through the workbench. */
    send: (to: string, data: unknown): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-send", to, data),
    pageHere: (): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-page-here"),
    agent: (input: unknown): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-agent", input),
    /** The 主控对话 window (batch 2): "toggle" (Ctrl J) or "open", with pin / top as last left. Left out in tests of the floating 主控弹窗. */
    ...(leadPop ? {} : { lead: (input: { op: "toggle" | "open"; pin?: boolean; top?: boolean }): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-lead", input) }),
    /** R3-25: AMO's own window on a session, for one without a task. */
    session: (id: string): Promise<unknown> => electron.ipcRenderer.invoke("amo:deskwin-session", id),
    onEvent: (cb: (e: unknown) => void): (() => void) => {
      const listener = (_event: unknown, e: unknown) => cb(e);
      electron.ipcRenderer.on("amo:deskwin-event", listener);
      return () => electron.ipcRenderer.removeListener("amo:deskwin-event", listener);
    },
    onMessage: (cb: (m: unknown) => void): (() => void) => {
      const listener = (_event: unknown, m: unknown) => cb(m);
      electron.ipcRenderer.on("amo:deskwin-message", listener);
      return () => electron.ipcRenderer.removeListener("amo:deskwin-message", listener);
    },
    onSpec: (cb: (spec: unknown) => void): (() => void) => {
      const listener = (_event: unknown, spec: unknown) => cb(spec);
      electron.ipcRenderer.on("amo:deskwin-spec", listener);
      return () => electron.ipcRenderer.removeListener("amo:deskwin-spec", listener);
    },
  },
  openInWorkbench: (target: { taskId?: string; sessionId?: string; show?: boolean; passage?: Passage; topicId?: string; calloutId?: string; settings?: "remote" }): Promise<void> =>
    electron.ipcRenderer.invoke("amo:open-in-workbench", target),
  /** 在中转里打开 (2026-11-05): whether this computer has an AMO 中转 client Studio can find; and showing a thread in it. */
  relayAvailable: (): Promise<boolean> => electron.ipcRenderer.invoke("amo:relay-available"),
  openInRelay: (threadId: string): Promise<boolean> => electron.ipcRenderer.invoke("amo:relay-open", threadId),
  onNavigate: (cb: (target: { taskId: string; sessionId?: string; passage?: Passage; topicId?: string; calloutId?: string; settings?: "remote" }) => void): (() => void) => {
    const listener = (_event: unknown, target: { taskId: string; sessionId?: string; passage?: Passage; topicId?: string; calloutId?: string; settings?: "remote" }) => cb(target);
    electron.ipcRenderer.on("amo:navigate", listener);
    return () => electron.ipcRenderer.removeListener("amo:navigate", listener);
  },
  /** The real path of a dropped or picked file (File.path is gone in recent Electron); "" for in-memory files. */
  pathForFile: (file: File): string => electron.webUtils.getPathForFile(file),
  /** The Host stopped unexpectedly and the shell started it again. */
  onHostRestarted: (cb: () => void): (() => void) => {
    const listener = () => cb();
    electron.ipcRenderer.on("amo:host-restarted", listener);
    return () => electron.ipcRenderer.removeListener("amo:host-restarted", listener);
  },
  /** The file marks window (文件标记, one for all projects), showing a project first, or one mark (its note in focus). */
  openMarks: (target: { topicId?: string; workspaceId?: string; taskId?: string; markId?: string; edit?: boolean }): Promise<void> => electron.ipcRenderer.invoke("amo:open-marks", target),
});
