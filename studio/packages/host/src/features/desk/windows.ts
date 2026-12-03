import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { DESK_FILE_MAX } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";

// 工作台窗口 (R3-6, 2026-12-03, plans/desk-windows.md): a window may show an HTML file anywhere on this computer (the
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
  const abs = resolve(path);
  if (!HTML.test(abs)) throw new HostError("bad_request", `只能开 .html / .htm 文件：${abs}`);
  if (!existsSync(abs) || !statSync(abs).isFile()) throw new HostError("not_found", `这个文件不在了：${abs}`);
  const st = statSync(abs);
  if (st.size > DESK_FILE_MAX) throw new HostError("bad_request", `${abs} 太大（${st.size} 字节）`);
  const k = typeof known === "string" ? Number(known) : typeof known === "number" ? known : NaN;
  if (Number.isFinite(k) && k === st.mtimeMs) return { path: abs, text: null, mtime: st.mtimeMs };
  return { path: abs, text: readFileSync(abs, "utf8"), mtime: st.mtimeMs };
}
