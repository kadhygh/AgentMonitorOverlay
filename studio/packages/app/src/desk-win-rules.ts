import type { Rect } from "./placement.js";

// 工作台窗口 (R3-6, 2026-12-03, plans/done/desk-windows.md): the pure part — what a page may ask a window to be, which window
// an id names, the limits, and what is kept for the next start (desk-windows.json). desk-windows.ts does the windows.
// AMO gives the mechanism only (the user 12-03): pin / top not written are off, controls not written are none — no
// defaults by kind or by opener; reuse is by id, decided by whoever opens (same id = that window, another id = a new one).

export type DeskWinControl = "pin" | "top";

/**
 * What a window shows and how; `opener` is who opened it: "page" (the 工作台 page), another window's id, or "amo"
 * (AMO itself: the 主控对话 window `_lead`).
 */
export interface DeskWinSpec {
  id: string;
  /** An HTML page; a session's conversation (batch 2); the 主控对话 (`_lead`, AMO's own, batch 2). */
  kind: "html" | "session" | "lead";
  /** "html": relative to the 工作台 folder, or an absolute path anywhere on this computer (the user 12-03). */
  path?: string;
  /** "session": the session shown. */
  session?: string;
  title?: string;
  pin: boolean;
  top: boolean;
  controls: DeskWinControl[];
  /** For the page inside (amo.window.self().args): JSON, at most ARGS_MAX bytes. */
  args?: unknown;
  /** Only the first time this id opens; after that its kept bounds. */
  width?: number;
  height?: number;
  opener: string;
  /** Opened by a session (the `window` tool group, batch 3): its name, shown in the head as where the window came from. */
  by?: string;
  /**
   * R3-17 (the user 12-04): an HTML page outside the 工作台 folder gets the full amo — write, say — only with this, given
   * by the 工作台 page or (window_open) the 调度 or a 领队; without it, it reads and sends but cannot change the 工作台 or
   * speak for the person. Pages in the 工作台 folder are the 工作台's own and get the full amo either way.
   */
  trust?: boolean;
}

/** What a window is, as the page lists it (amo.window.list()). */
export interface DeskWinInfo {
  id: string;
  kind: DeskWinSpec["kind"];
  path?: string;
  session?: string;
  title: string;
  pin: boolean;
  top: boolean;
  opener: string;
  by?: string;
  trust?: boolean;
}

export const DESK_WIN_ID = /^[A-Za-z0-9_.-]{1,60}$/;
/** The 主控对话 window: AMO's own (Ctrl J, 「主控」), so ids starting with "_" are not the pages'. */
export const LEAD_ID = "_lead";
const SESSION_ID = /^[\w-]{1,80}$/;
export const DESK_WIN_MAX = 12;
export const DESK_WIN_BURST = 5;
export const DESK_WIN_BURST_MS = 10_000;
export const DESK_WIN_BOUNDS_MAX = 200;
export const ARGS_MAX = 64 * 1024;
/** amo.window.send's data: JSON, at most this many bytes (plans/done/desk-windows.md). */
export const MESSAGE_MAX = 256 * 1024;
/** What a session (the `window` tool group) opens as: "session:<its id>" (rate-limited per session, as a page is). */
export const AGENT_OPENER = "session:";
export const TITLE_MAX = 80;
export const MIN_SIZE = { width: 280, height: 200 };

const HTML = /\.html?$/i;

/** Said when someone else than the 工作台 page, the 调度 or a 领队 gives a window trust (R3-17). */
export const TRUST_REFUSED = "只有工作台页面、调度、领队能给窗口 trust（让工作台以外的页面改工作台的文件、替人对调度说话）";

/** A refusal said to the page (Chinese: the page's author reads it in its console or shows it). */
export class DeskWinError extends Error {}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : undefined);

export function cleanTitle(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/[\r\n\t]+/g, " ").trim().slice(0, TITLE_MAX);
  return t || undefined;
}

export function cleanControls(v: unknown): DeskWinControl[] {
  if (!Array.isArray(v)) return [];
  const out: DeskWinControl[] = [];
  for (const c of v) if ((c === "pin" || c === "top") && !out.includes(c)) out.push(c);
  return out;
}

/** JSON of at most ARGS_MAX bytes, as it will be after the round trip (undefined when there is nothing). */
export function cleanArgs(v: unknown): unknown {
  if (v === undefined || v === null) return undefined;
  let text: string | undefined;
  try {
    text = JSON.stringify(v);
  } catch {
    throw new DeskWinError("args 要能写成 JSON");
  }
  if (text === undefined) return undefined;
  if (Buffer.byteLength(text) > ARGS_MAX) throw new DeskWinError(`args 太大（最多 ${ARGS_MAX / 1024} KB）`);
  return JSON.parse(text) as unknown;
}

/** amo.window.send's data as it will arrive (JSON; at most MESSAGE_MAX bytes). */
export function cleanMessage(v: unknown): unknown {
  let text: string | undefined;
  try {
    text = JSON.stringify(v);
  } catch {
    throw new DeskWinError("传的内容要能写成 JSON");
  }
  if (text === undefined) return null;
  if (Buffer.byteLength(text) > MESSAGE_MAX) throw new DeskWinError(`传的内容太大（最多 ${MESSAGE_MAX / 1024} KB）`);
  return JSON.parse(text) as unknown;
}

/** A window id an opener may use: the format, and not one of AMO's own (those start with "_", as `_lead`). */
export function openerId(v: unknown): string {
  if (typeof v !== "string" || !DESK_WIN_ID.test(v)) throw new DeskWinError("窗口的 id 只能是 1–60 个字母、数字、_ . -");
  if (v.startsWith("_")) throw new DeskWinError(`下划线开头的 id 留给 AMO 自己用：${v}`);
  return v;
}

/** An HTML path as asked: a .html / .htm file, relative or absolute; not empty, no NUL. */
export function htmlPath(v: unknown): string {
  if (typeof v !== "string" || !v.trim() || v.includes("\0")) throw new DeskWinError("要给 path：一个 .html 文件");
  const p = v.trim();
  if (!HTML.test(p)) throw new DeskWinError(`只能开 .html / .htm 文件：${p}`);
  return p;
}

/** A session id as asked (the workbench looked it up before; the shell only checks its form). */
export function sessionId(v: unknown): string {
  if (typeof v !== "string" || !SESSION_ID.test(v)) throw new DeskWinError("session 要是一个会话的 id");
  return v;
}

/** What a window shows, from a page's argument: `path` (an HTML) or `session` (a conversation), one of the two. */
function shown(o: Record<string, unknown>): { kind: "html"; path: string } | { kind: "session"; session: string } {
  const hasPath = o.path !== undefined && o.path !== null;
  const hasSession = o.session !== undefined && o.session !== null;
  if (hasPath && hasSession) throw new DeskWinError("path 和 session 只能给一个");
  return hasSession ? { kind: "session", session: sessionId(o.session) } : { kind: "html", path: htmlPath(o.path) };
}

/** `trust: true` asked: kept for an HTML window when the one asking may give it (R3-17), refused when it may not. */
function trustOf(o: Record<string, unknown>, kind: DeskWinSpec["kind"], mayTrust: boolean): { trust?: true } {
  if (o.trust !== true) return {};
  if (!mayTrust) throw new DeskWinError(TRUST_REFUSED);
  return kind === "html" ? { trust: true } : {};
}

/**
 * amo.window.open's argument as the page gave it → the spec (checked here as the window's page checked it before:
 * the shell trusts no page). Throws DeskWinError with words for the page. `mayTrust`: only the 工作台 page ("page")
 * gives trust; a window, whatever it shows, does not (R3-17).
 */
export function openSpec(raw: unknown, opener: string, mayTrust = opener === "page"): DeskWinSpec {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const what = shown(o);
  const id = o.id === undefined || o.id === null || o.id === "" ? (what.kind === "html" ? defaultId(what.path) : `session-${what.session}`.slice(0, 60)) : openerId(o.id);
  const title = cleanTitle(o.title);
  const width = num(o.width);
  const height = num(o.height);
  const args = cleanArgs(o.args);
  return {
    id,
    ...what,
    ...(title ? { title } : {}),
    pin: o.pin === true,
    top: o.top === true,
    controls: cleanControls(o.controls),
    ...(args !== undefined ? { args } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    opener,
    ...trustOf(o, what.kind, mayTrust),
  };
}

/**
 * window_open from a session (batch 3; the Host resolved a relative path against its project and checked the session
 * it names): as a page's open, opened by "session:<id>" and marked with its name. `by` never comes from a page.
 */
export function agentSpec(raw: unknown, by: { session: string; name: string }): DeskWinSpec {
  // trust: the Host let only the 调度 or a 领队 ask for it (features/desk/windows.ts), and only the workbench asks here.
  const spec = openSpec(raw, `${AGENT_OPENER}${sessionId(by.session)}`, true);
  const name = cleanTitle(by.name);
  return name ? { ...spec, by: name } : spec;
}

/** Without an id, the path names the window (a path that makes no valid id gets the format's characters only). */
export function defaultId(path: string): string {
  const id = path
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/^[-_.]+/, "")
    .slice(-60);
  return id || "window";
}

/**
 * amo.window.update's patch over a spec (path, title, args, pin, top, controls, trust; only what is written). Another
 * path or a session drops trust unless the patch gives it again (R3-17: trust was given for that page).
 */
export function updateSpec(spec: DeskWinSpec, raw: unknown, mayTrust = false): DeskWinSpec {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const next: DeskWinSpec = { ...spec };
  if (spec.kind === "lead" && (o.path !== undefined || o.session !== undefined)) throw new DeskWinError("主控对话的窗口只能换钉住、置顶");
  if (o.path !== undefined && o.session !== undefined) throw new DeskWinError("path 和 session 只能给一个");
  if (o.path !== undefined) {
    next.kind = "html";
    next.path = htmlPath(o.path);
    delete next.session;
    if (next.path !== spec.path) delete next.trust;
  }
  if (o.session !== undefined) {
    next.kind = "session";
    next.session = sessionId(o.session);
    delete next.path;
    delete next.trust;
  }
  if (o.trust === false) delete next.trust;
  else if (o.trust !== undefined) Object.assign(next, trustOf(o, next.kind, mayTrust));
  if (o.title !== undefined) {
    const t = cleanTitle(o.title);
    if (t) next.title = t;
    else delete next.title;
  }
  if (o.args !== undefined) {
    const a = cleanArgs(o.args);
    if (a === undefined) delete next.args;
    else next.args = a;
  }
  if (typeof o.pin === "boolean") next.pin = o.pin;
  if (typeof o.top === "boolean") next.top = o.top;
  if (o.controls !== undefined) next.controls = cleanControls(o.controls);
  return next;
}

/**
 * Opened again under the same id (reuse, the user 12-03): the window shows what this call gives — path, title, args —
 * and comes forward. pin / top / controls change only where this call wrote them: what the person set on a window
 * (pinned it) is not undone by a page showing something else in it.
 */
export function reopenSpec(spec: DeskWinSpec, raw: unknown, asked: DeskWinSpec): DeskWinSpec {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const next: DeskWinSpec = { ...asked, pin: typeof o.pin === "boolean" ? asked.pin : spec.pin, top: typeof o.top === "boolean" ? asked.top : spec.top, controls: o.controls !== undefined ? asked.controls : spec.controls };
  delete next.width;
  delete next.height;
  return next;
}

export function infoOf(s: DeskWinSpec): DeskWinInfo {
  return { id: s.id, kind: s.kind, ...(s.path !== undefined ? { path: s.path } : {}), ...(s.session !== undefined ? { session: s.session } : {}), title: s.title ?? "", pin: s.pin, top: s.top, opener: s.opener, ...(s.by ? { by: s.by } : {}), ...(s.trust ? { trust: true } : {}) };
}

/** The 主控对话 window (AMO's own): both switches shown, pin and top as the person left them last time. */
export function leadSpec(raw: unknown): DeskWinSpec {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return { id: LEAD_ID, kind: "lead", pin: o.pin === true, top: o.top === true, controls: ["pin", "top"], opener: "amo" };
}

/**
 * AMO's own window on a session (R3-25, 2026-12-07, plans/squad-view.md): how a session without a task is opened — from
 * Focus, 「需要你」, 搜索 or the 小队 panel. One per session; both switches shown, as the 主控对话.
 */
export const SESSION_WIN = "_session-";
export function sessionSpec(session: unknown, raw?: unknown): DeskWinSpec {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const id = sessionId(session);
  return { id: `${SESSION_WIN}${id}`.slice(0, 60), kind: "session", session: id, pin: o.pin === true, top: o.top === true, controls: ["pin", "top"], opener: "amo" };
}

/** Width and height asked for, between the smallest and the work area. */
export function askedSize(spec: Pick<DeskWinSpec, "width" | "height">, fallback: { width: number; height: number }, area: { width: number; height: number }): { width: number; height: number } {
  const w = spec.width ?? fallback.width;
  const h = spec.height ?? fallback.height;
  return { width: Math.max(MIN_SIZE.width, Math.min(w, area.width)), height: Math.max(MIN_SIZE.height, Math.min(h, area.height)) };
}

/** desk-windows.json: kept bounds by id (the 200 last used), and the pinned windows to open again. */
export interface DeskWinFile {
  version: 1;
  bounds: Record<string, Rect>;
  open: DeskWinSpec[];
}

const isRect = (r: unknown): r is Rect => !!r && typeof r === "object" && ["x", "y", "width", "height"].every((k) => typeof (r as Record<string, unknown>)[k] === "number" && Number.isFinite((r as Record<string, number>)[k]));

/** The file as read (anything broken left out: a bad record never stops the rest from coming back). */
export function readDeskWinFile(raw: unknown): DeskWinFile {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const bounds: Record<string, Rect> = {};
  if (o.bounds && typeof o.bounds === "object") for (const [k, v] of Object.entries(o.bounds as Record<string, unknown>)) if (DESK_WIN_ID.test(k) && isRect(v)) bounds[k] = { x: v.x, y: v.y, width: v.width, height: v.height };
  const open: DeskWinSpec[] = [];
  if (Array.isArray(o.open))
    for (const s of o.open) {
      try {
        const rec = s as Record<string, unknown>;
        if (typeof rec.id !== "string" || !DESK_WIN_ID.test(rec.id)) continue;
        const opener = typeof rec.opener === "string" && rec.opener ? rec.opener : "page";
        // trust comes back only where its opener could give it (the page, a session through the Host); a window's never.
        const spec = rec.id === LEAD_ID ? leadSpec(rec) : rec.id.startsWith(SESSION_WIN) ? sessionSpec(rec.session, rec) : rec.id.startsWith("_") ? null : opener.startsWith(AGENT_OPENER) ? agentSpec(rec, { session: opener.slice(AGENT_OPENER.length), name: typeof rec.by === "string" ? rec.by : "" }) : openSpec(opener === "page" ? rec : { ...rec, trust: undefined }, opener);
        if (!spec) continue;
        if (spec.pin && !open.some((x) => x.id === spec.id)) open.push(spec);
      } catch {
        // left out
      }
    }
  return { version: 1, bounds, open };
}

/**
 * The windows by id, generic over the window (`W`, BrowserWindow in the shell) so the rules are tested without
 * Electron. One window per id; the limits on how many and how fast; what desk-windows.json keeps.
 */
export class DeskWinSet<W> {
  private readonly wins = new Map<string, { win: W; spec: DeskWinSpec }>();
  private readonly opens = new Map<string, number[]>();
  private bounds: Record<string, Rect> = {};
  /** Pinned windows from the last run not open (yet): kept in the file until opened or let go. */
  private waiting: DeskWinSpec[] = [];

  constructor(file?: DeskWinFile) {
    if (file) {
      this.bounds = { ...file.bounds };
      this.waiting = [...file.open];
    }
  }

  get(id: string): { win: W; spec: DeskWinSpec } | undefined {
    return this.wins.get(id);
  }
  idOf(win: W): string | undefined {
    for (const [id, e] of this.wins) if (e.win === win) return id;
    return undefined;
  }
  all(): W[] {
    return [...this.wins.values()].map((e) => e.win);
  }
  list(): DeskWinInfo[] {
    return [...this.wins.values()].map((e) => infoOf(e.spec));
  }
  size(): number {
    return this.wins.size;
  }

  /**
   * May `opener` open a new window now? Refused past DESK_WIN_MAX open, or the opener's DESK_WIN_BURST-th new window
   * within DESK_WIN_BURST_MS (reuse is not counted: showing something else in a window opens nothing).
   */
  mayOpen(opener: string, now: number): void {
    if (this.wins.size >= DESK_WIN_MAX) throw new DeskWinError(`窗口开得太多了（最多 ${DESK_WIN_MAX} 个）`);
    const recent = (this.opens.get(opener) ?? []).filter((t) => now - t < DESK_WIN_BURST_MS);
    if (recent.length >= DESK_WIN_BURST) throw new DeskWinError("窗口开得太多了：10 秒内最多开 5 个");
    recent.push(now);
    this.opens.set(opener, recent);
  }

  added(win: W, spec: DeskWinSpec): void {
    this.wins.set(spec.id, { win, spec });
    this.waiting = this.waiting.filter((s) => s.id !== spec.id);
    this.touch(spec.id);
  }
  changed(id: string, spec: DeskWinSpec): void {
    const e = this.wins.get(id);
    if (e) e.spec = spec;
  }
  /** Gone: `keep` (AMO hid it — quitting, the feature off, the page gone) leaves a pinned one to come back; the person's × does not. */
  removed(id: string, keep: boolean): void {
    const e = this.wins.get(id);
    if (!e) return;
    this.wins.delete(id);
    if (keep && e.spec.pin && !this.waiting.some((s) => s.id === id)) this.waiting.push(e.spec);
  }

  boundsOf(id: string): Rect | null {
    return this.bounds[id] ?? null;
  }
  setBounds(id: string, r: Rect): void {
    this.bounds[id] = r;
    this.touch(id);
  }
  /** Most recently used last; past DESK_WIN_BOUNDS_MAX the least recently used is dropped. */
  private touch(id: string): void {
    const r = this.bounds[id];
    if (!r) return;
    delete this.bounds[id];
    this.bounds[id] = r;
    const ids = Object.keys(this.bounds);
    for (const old of ids.slice(0, Math.max(0, ids.length - DESK_WIN_BOUNDS_MAX))) delete this.bounds[old];
  }

  /** What restore() opens: the pinned windows of the last run not open now. */
  toRestore(): DeskWinSpec[] {
    return this.waiting.filter((s) => !this.wins.has(s.id));
  }

  /** desk-windows.json now: only pinned windows are kept open across a restart. */
  file(): DeskWinFile {
    const open = [...this.wins.values()].filter((e) => e.spec.pin).map((e) => e.spec);
    for (const s of this.waiting) if (!open.some((x) => x.id === s.id)) open.push(s);
    return { version: 1, bounds: { ...this.bounds }, open: open.map(({ width: _w, height: _h, ...s }) => s) };
  }
}
