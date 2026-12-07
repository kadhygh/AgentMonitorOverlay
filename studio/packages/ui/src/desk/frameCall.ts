import type { DeskService } from "@amo-studio/protocol";
import { RESTRICTED_OPS } from "./windows/shell.js";

// One call of a page's window.amo, answered (DeskFrame.tsx; here on its own so the rules are tested without React).

/** What a call reaches: the Host's /api/desk, the workbench, the shell's windows. */
export interface DeskCallTarget {
  read(path: string): Promise<unknown>;
  write(path: string, text: string): Promise<unknown>;
  list(dir: string): Promise<unknown>;
  say(text: string): Promise<unknown>;
  open(taskId: string, sessionId?: string): void;
  win(op: { op: string; [k: string]: unknown }): Promise<unknown>;
  services(): Promise<DeskService[]>;
  /** Asks the person first when the service was never allowed. */
  startService(name: string): Promise<DeskService>;
  stopService(name: string): Promise<DeskService>;
}

/**
 * A 工作台服务 as a page sees it (R3-21 D, amo.services): where it is and how it goes, without its command and log. The
 * token is not for a restricted page (C3).
 */
export function pageService(s: DeskService, restricted: boolean): Record<string, unknown> {
  const { name, title, brief, state, port, url, where, from, error, token } = s;
  return { name, title, brief, state, port, url, where, from, ...(error ? { error } : {}), ...(token && !restricted ? { token } : {}) };
}

/**
 * The answer to `op`. `restricted` (R3-17, the user 12-04; windows/shell.ts restrictedWindow): a window's page outside
 * the 工作台 folder not given trust — write, say and starting or stopping a service are refused before anything is asked; amo.window.self() says so.
 */
export function deskCall(op: { op: string; [k: string]: unknown }, restricted: boolean, to: DeskCallTarget): Promise<unknown> {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const refused = restricted ? RESTRICTED_OPS[op.op] : undefined;
  if (refused) return Promise.reject(new Error(refused));
  if (op.op === "read") return to.read(str(op.path));
  if (op.op === "write") return to.write(str(op.path), str(op.text));
  if (op.op === "list") return to.list(str(op.dir));
  if (op.op === "say") return to.say(str(op.text));
  if (op.op === "open") {
    to.open(str(op.taskId), str(op.sessionId) || undefined);
    return Promise.resolve(null);
  }
  if (op.op === "svc.list") return to.services().then((list) => list.map((s) => pageService(s, restricted)));
  if (op.op === "svc.start") return to.startService(str(op.name)).then((s) => pageService(s, restricted));
  if (op.op === "svc.stop") return to.stopService(str(op.name)).then((s) => pageService(s, restricted));
  if (op.op === "win.self") return to.win(op).then((v) => (v && typeof v === "object" ? { ...v, restricted } : v));
  if (typeof op.op === "string" && op.op.startsWith("win.")) return to.win(op);
  return Promise.reject(new Error(`amo 没有 ${String(op.op)}`));
}
