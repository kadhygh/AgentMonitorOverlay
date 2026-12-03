// 工作台窗口 (R3-6, 2026-12-03, plans/done/desk-windows.md): the shell's side of amo.window.* (app/src/desk-windows.ts), and
// the checks the workbench makes before asking it (the shell checks again: it trusts no page).

/** What a window shows and how (the shell's DeskWinSpec), with `n` changing each time it is sent. */
export interface DeskWinSpec {
  id: string;
  /** An HTML page; a session's conversation; the 主控对话 (`_lead`, AMO's own). */
  kind: "html" | "session" | "lead";
  path?: string;
  session?: string;
  title?: string;
  pin: boolean;
  top: boolean;
  controls: Array<"pin" | "top">;
  args?: unknown;
  opener: string;
  /** Opened by a session (window_open): its name, shown in the head. */
  by?: string;
  n: number;
  /** Sent because its page is to load again (opened again under its id, a new path or args). */
  reload?: boolean;
}

export interface DeskWinEvent {
  type: "opened" | "closed" | "changed";
  id: string;
  pin: boolean;
  top: boolean;
  /** Showing now (the 主控对话 is hidden, not closed, when put away by a press back in AMO). */
  visible?: boolean;
}

type Answer = { ok: true; value: unknown } | { ok: false; error: string };

/** window.amo.deskWin as the preload gives it. */
export interface DeskWinShell {
  open(spec: unknown): Promise<Answer>;
  close(id?: string | null): Promise<Answer>;
  focus(id: string): Promise<Answer>;
  update(id: string | null, patch: unknown): Promise<Answer>;
  list(): Promise<Answer>;
  self(): Promise<Answer>;
  spec(): Promise<Answer>;
  set(patch: { pin?: boolean; top?: boolean }): Promise<Answer>;
  restore(): Promise<Answer>;
  pageGone(): Promise<Answer>;
  off(): Promise<Answer>;
  send(to: string, data: unknown): Promise<Answer>;
  pageHere(): Promise<Answer>;
  agent(input: { op: "open" | "close" | "list"; spec?: unknown; id?: string; by?: { session: string; name: string }; focus?: boolean }): Promise<Answer>;
  lead?(input: { op: "toggle" | "open"; pin?: boolean; top?: boolean }): Promise<Answer>;
  onEvent(cb: (e: DeskWinEvent) => void): () => void;
  onSpec(cb: (spec: DeskWinSpec) => void): () => void;
  onMessage(cb: (m: { from: string; data: unknown }) => void): () => void;
}

export const deskWinShell = (): DeskWinShell | undefined => window.amo?.deskWin;

/** A shell answer's value, or its words as the error. */
export async function unwrap<T = unknown>(p: Promise<Answer>): Promise<T> {
  const a = await p;
  if (!a.ok) throw new Error(a.error);
  return a.value as T;
}

const ID = /^[A-Za-z0-9_.-]{1,60}$/;

/** An absolute path on this computer (a drive or a share); "/x" is the 工作台 folder's, as page.html's paths are. */
export const isAbsolutePath = (p: string): boolean => /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]/.test(p);

/** A path as the 工作台 folder's (relative, forward slashes), or null when it is an absolute path outside it. */
export function deskRelative(folder: string, path: string): string | null {
  if (!isAbsolutePath(path)) return path.replace(/\\/g, "/").replace(/^\/+/, "");
  const norm = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  const root = norm(folder);
  const p = norm(path);
  if (!p.startsWith(`${root}\\`)) return null;
  return path.slice(folder.replace(/[\\/]+$/, "").length + 1).replace(/\\/g, "/");
}

/** amo.window.open's argument, checked as far as the workbench can before the shell checks it all. */
export function checkOpen(raw: unknown): { path: string } | { session: string } {
  const o = (raw && typeof raw === "object" ? raw : null) as Record<string, unknown> | null;
  if (!o) throw new Error("amo.window.open 要一个对象：{ id, path 或 session, … }");
  if (o.id !== undefined && o.id !== null && o.id !== "" && (typeof o.id !== "string" || !ID.test(o.id))) throw new Error("窗口的 id 只能是 1–60 个字母、数字、_ . -");
  if (typeof o.id === "string" && o.id.startsWith("_")) throw new Error(`下划线开头的 id 留给 AMO 自己用：${o.id}`);
  if (o.session !== undefined && o.session !== null) {
    if (o.path !== undefined && o.path !== null) throw new Error("path 和 session 只能给一个");
    if (typeof o.session !== "string" || !/^[\w-]{1,80}$/.test(o.session)) throw new Error("session 要是一个会话的 id");
    return { session: o.session };
  }
  if (typeof o.path !== "string" || !o.path.trim()) throw new Error("要给 path：一个 .html 文件");
  const path = o.path.trim();
  if (!/\.html?$/i.test(path)) throw new Error(`只能开 .html / .htm 文件：${path}`);
  return { path };
}

/** A page's own <title>, for a window not given one. */
export function htmlTitle(html: string): string {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? m[1]!.replace(/\s+/g, " ").trim().slice(0, 80) : "";
}
