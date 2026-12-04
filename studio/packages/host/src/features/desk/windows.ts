import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { DESK_FILE_MAX, type Id } from "@amo-studio/protocol";
import type { FeatureHost } from "../../core/feature.js";
import { HostError } from "../../core/shared.js";
import { route, obj, type Route } from "../../http/route.js";
import { writeAsync, type AmoTool, type ToolContext } from "../../mcp/tool-kit.js";

// 工作台窗口 (R3-6, 2026-12-03, plans/done/desk-windows.md): a window may show an HTML file anywhere on this computer (the
// user 12-03: 窗口是个通用功能，应该没有限制). Read-only, .html / .htm only, 2 MB at most; the text goes into the same
// sandboxed frame as page.html. The page that opened the window never sees it (windows and pages share only JSON they
// send), so this is no way for a page to read any file. Writing stays inside the 工作台 folder (service.ts).

const HTML = /\.html?$/i;

/**
 * An absolute .html / .htm path's text; `known` (the mtime the window has) answers text null when it is unchanged, so
 * a window looking again when it gets the focus moves no more than a stat.
 */
export function readHtmlAnywhere(path: unknown, known?: unknown): { path: string; text: string | null; mtime: number } {
  if (typeof path !== "string" || !path.trim()) throw new HostError("bad_request", "path is required");
  if (!isAbsolute(path)) throw new HostError("bad_request", `要绝对路径：${path}`);
  const { abs, st } = htmlFile(resolve(path));
  const k = typeof known === "string" ? Number(known) : typeof known === "number" ? known : NaN;
  if (Number.isFinite(k) && k === st.mtimeMs) return { path: abs, text: null, mtime: st.mtimeMs };
  return { path: abs, text: readFileSync(abs, "utf8"), mtime: st.mtimeMs };
}

/** An absolute path that is an .html / .htm file there and not too big (what a window may show). */
function htmlFile(abs: string) {
  if (!HTML.test(abs)) throw new HostError("bad_request", `只能开 .html / .htm 文件：${abs}`);
  if (!existsSync(abs) || !statSync(abs).isFile()) throw new HostError("not_found", `这个文件不在了：${abs}`);
  const st = statSync(abs);
  if (st.size > DESK_FILE_MAX) throw new HostError("bad_request", `${abs} 太大（${st.size} 字节）`);
  return { abs, st };
}

// ---- the `window` tool group (R3-6 第 3 批) -------------------------------------------------------------------------
// Any session that loaded the group (amo_tools; nobody is listed it by default, the 调度 and 领队 neither: the user 12-03)
// gives the person a window as a page does with amo.window.open. The windows are the shell's: the Host publishes
// desk.window, the workbench (App.tsx, as viewpack.open) asks its shell and acks here; no ack within ACK_MS = no
// workbench with a shell to show it, said to the session so it knows the person saw nothing. Behind 测试功能「工作台」
// like the rest of the windows (12-02: 做成测试功能、不要过度耦合).

export const WINDOW_TOOLS = ["window_open", "window_close", "window_list"] as const;
export const ACK_MS = 3000;

type Ack = { ok: boolean; value?: unknown; error?: string };
const waiting = new Map<string, (a: Ack) => void>();

/** The workbench's answer to a desk.window event (an unknown or late request is ignored). */
export function windowAck(body: unknown): null {
  const o = obj(body);
  const done = typeof o.request === "string" ? waiting.get(o.request) : undefined;
  if (done) done({ ok: o.ok === true, value: o.value, ...(typeof o.error === "string" ? { error: o.error } : {}) });
  return null;
}

/** Asks the workbench, waits for its ack; the shell's refusal or no workbench as a HostError with words for the session. */
export async function askWindows(service: FeatureHost<"desk">, sessionId: Id, op: "open" | "close" | "list", extra: { spec?: Record<string, unknown>; id?: string; focus?: boolean }, waitMs = ACK_MS): Promise<unknown> {
  if (!service.desk.enabled()) throw new HostError("bad_request", "测试功能「工作台」没开：窗口要在 设置 → 测试功能 里打开「工作台」后才有");
  const session = service.store.getSession(sessionId);
  const request = randomUUID();
  const ack = new Promise<Ack | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), waitMs);
    waiting.set(request, (a) => {
      clearTimeout(timer);
      resolve(a);
    });
  });
  try {
    service.publish({ type: "desk.window", request, op, ...extra, by: { session: sessionId, name: session?.title || sessionId }, at: new Date().toISOString() });
    const a = await ack;
    if (!a) throw new HostError("bad_request", "AMO 界面没开着，窗口没弹出来");
    if (!a.ok) throw new HostError("bad_request", a.error || "窗口没弹出来");
    return a.value;
  } finally {
    waiting.delete(request);
  }
}

/**
 * window_open's arguments → amo.window.open's: `path` absolute (a relative one from the caller's project, as view_open),
 * an HTML file there; `session` a session there and not archived. The shell checks the rest (id, sizes, args).
 */
export function windowSpec(service: FeatureHost<"desk">, sessionId: Id, args: Record<string, unknown>): Record<string, unknown> {
  const { focus: _focus, path, session, trust, ...rest } = args;
  // R3-17 (the user 12-04): the page of a window outside the 工作台 folder may change the 工作台 and speak for the person
  // only when the 调度 or a 领队 says so; the shell takes the workbench's word for it.
  if (trust === true && !service.desk.mayTrustWindows(sessionId)) throw new HostError("bad_request", "只有调度、领队能给窗口 trust（让工作台以外的页面改工作台的文件、替人对调度说话）；不写 trust，窗口照样开，页面能读、能传话");
  if (trust === true) rest.trust = true;
  const hasPath = typeof path === "string" && path.trim() !== "";
  const hasSession = typeof session === "string" && session !== "";
  if (hasPath === hasSession) throw new HostError("bad_request", "要给 path（一个 .html 文件）或 session（一个会话的 id），只给一个");
  if (hasSession) {
    const s = service.store.getSession(session);
    if (!s) throw new HostError("not_found", `没有这个会话：${session}`);
    if (s.archivedAt) throw new HostError("bad_request", `这个会话归档了：${s.title || session}`);
    return { ...rest, session };
  }
  let abs = path as string;
  if (!isAbsolute(abs)) {
    const caller = service.store.getSession(sessionId);
    const folder = caller ? service.store.getWorkspace(caller.workspaceId)?.path : undefined;
    if (!folder) throw new HostError("bad_request", `相对路径要从你的项目文件夹算，找不到它：用绝对路径（${abs}）`);
    abs = resolve(folder, abs);
  }
  return { ...rest, path: htmlFile(resolve(abs)).abs };
}

export function deskWindowRoutes(_service: FeatureHost): Route[] {
  return [route("POST /api/desk/windows/ack", ({ body }) => windowAck(body))];
}

const controls = z.array(z.enum(["pin", "top"]));

export function windowTools({ service, caller }: ToolContext): AmoTool[] {
  return [
    {
      name: "window_open",
      title: "给人弹窗口",
      description:
        "Open a window in front of the person (测试功能「工作台」): an HTML file (path: absolute, or relative to your project's folder) or a session's conversation (session: its id). " +
        "id: the same id shows this in that window again (reuse), another id opens one more (default: from the path / session). pin keeps it when they go back to AMO and after a restart; top puts it over every program; controls: the switches its head shows (none when left out; × always). " +
        "args: JSON for the page (amo.window.self().args). It does not take their keyboard unless focus. " +
        "An HTML file outside the 工作台 folder gets a restricted amo: it reads and sends, but amo.write and amo.say are refused; trust: true lifts that (the 调度 and 领队 only — only for a page you know). " +
        "Answers { id, opened }, or that AMO is not open and nothing showed.",
      inputSchema: {
        id: z.string().optional(),
        path: z.string().optional(),
        session: z.string().optional(),
        title: z.string().optional(),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
        pin: z.boolean().optional(),
        top: z.boolean().optional(),
        controls: controls.optional(),
        args: z.record(z.string(), z.unknown()).optional(),
        focus: z.boolean().optional(),
        trust: z.boolean().optional(),
      },
      readOnly: false,
      autoApprove: true,
      run: (args) => writeAsync(caller, (c) => askWindows(service, c.sessionId, "open", { spec: windowSpec(service, c.sessionId, args), focus: args.focus === true })),
    },
    {
      name: "window_close",
      title: "关窗口",
      description: "Close a window opened with window_open or by a 工作台 page (id from window_list). AMO's own windows (ids starting with _) are not closed.",
      inputSchema: { id: z.string() },
      readOnly: false,
      autoApprove: true,
      run: (args) => writeAsync(caller, (c) => askWindows(service, c.sessionId, "close", { id: String(args.id ?? "") })),
    },
    {
      name: "window_list",
      title: "开着的窗口",
      description: "The windows open now: id, kind (html / session / lead), path or session, title, pin, top, opener (page, a window's id, session:<id>), by (the session that opened it).",
      inputSchema: {},
      readOnly: true,
      autoApprove: true,
      run: () => writeAsync(caller, async (c) => ({ windows: await askWindows(service, c.sessionId, "list", {}) })),
    },
  ];
}
