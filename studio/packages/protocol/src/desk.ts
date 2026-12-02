import type { Id } from "./entities.js";

// 工作台 (desk, 2026-12-02, plans/desk.md; the user: 我们加一个工作台的功能……工作台本体是个 html。允许 ai 随便修改显示、增加各种
// 功能和绑定……同时这也可以让 amo 提供了一套数据中间层): one for the whole of AMO, behind 设置 → 测试功能 「工作台」. It is a
// folder on this computer (`desk` in Studio's data folder unless the person picked another; R3-1, 12-02): the page (page.html), the rules (AGENTS.md,
// README.md), the areas' documents and records — read and written by every session with its own file tools — and
// `_amo/`, the Host's snapshot of AMO for them (12-02: 「先只用提示词」, no MCP to read or write it). Its 工作台主控 is
// one task whose sessions run in that folder.

/** The Host's own files in the folder: rewritten as AMO changes, read only for everyone else, not in its git history. */
export const DESK_SNAPSHOT_DIR = "_amo";
/** The page the workbench shows. */
export const DESK_PAGE = "page.html";
/** Largest file the page may read or write through Studio. */
export const DESK_FILE_MAX = 2 * 1024 * 1024;

export interface DeskInfo {
  /** Where the folder is (or will be made). */
  folder: string;
  /** Where it is when the person picked none. */
  defaultFolder: string;
  /** Whether the folder has been set up (its git, its first files). */
  ready: boolean;
  /** The project the folder is registered as (the 工作台 task's sessions run there). */
  workspaceId: Id | null;
  /** The 工作台主控 task, once made. */
  taskId: Id | null;
  /** PUT /api/desk only, when the folder was moved (or another 工作台 taken up): what happened. */
  moved?: DeskMove;
}

/**
 * 工作台搬家 (R3-1, 2026-12-02): the folder moved whole (its git history with it), or — `adopted` — the new place was a
 * 工作台 already and is used as it is. The sessions that ran in the old folder are archived (they cannot go on from
 * another one); the 主控 task goes on in a new session.
 */
export interface DeskMove {
  from: string;
  to: string;
  /** The new place was a 工作台 already: used, nothing moved, the old folder left where it is. */
  adopted: boolean;
  /** The sessions archived (they ran in the old folder). */
  archived: Id[];
  /** The 主控 task's new session (on the model of its latest one), told where the 工作台 is now. */
  sessionId: Id | null;
  /** Copied onto another drive but the original could not be removed: it is still here (the person may delete it). */
  leftover: string | null;
}

export interface DeskFile {
  /** Relative to the folder, with forward slashes. */
  path: string;
  text: string;
  /** Last change, ms since 1970. */
  mtime: number;
}

export interface DeskEntry {
  name: string;
  /** Relative to the folder. */
  path: string;
  dir: boolean;
  size: number;
  mtime: number;
}

/**
 * The page's side of the bridge (window.amo in the iframe): asks go up as { amo: "desk", id, op, … } and come back
 * as { amo: "desk", id, ok, value | error }; changes come down as { amo: "desk", event }.
 */
export type DeskBridgeOp =
  | { op: "read"; path: string }
  | { op: "write"; path: string; text: string }
  | { op: "list"; dir?: string }
  | { op: "say"; text: string }
  | { op: "open"; taskId: Id; sessionId?: Id };

export type DeskBridgeEvent =
  /** Files of the folder changed (not the Host's snapshot). */
  | { event: "files"; paths: string[] }
  /** AMO changed (tasks, sessions, projects): the snapshot in _amo/ is being rewritten. */
  | { event: "amo" };
