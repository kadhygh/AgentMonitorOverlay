import type { DataKind } from "./datamgmt.js";
import type { Id, Timestamp } from "./entities.js";

// 设置 → 数据管理 → 保留时间 (R4-19, 2026-12-08, plans/done/retention.md): tasks nobody touched for a while archived by
// themselves, what has been archived long enough deleted for good, and Claude Code told to keep its own records as long.
// Everything is off until the person turns it on.

export interface RetentionSettings {
  /** 自动归档: a task without activity for `archiveDays`. */
  archive: boolean;
  archiveDays: number;
  /** 对话保留: one number for the two switches below. */
  keepDays: number;
  /** Claude Code keeps its records as long (`cleanupPeriodDays` in its settings.json). */
  claude: boolean;
  /** 自动删除: tasks and sessions archived for `keepDays`. */
  remove: boolean;
  /**
   * 彻底删除 (by itself or by hand) takes the session's record at Codex, Gemini (agy) and DeepSeek (DSH) too (the user,
   * 2026-12-08: 「studio删除时，对应的三家的会话也直接删除」). Claude Code's go by `cleanupPeriodDays`.
   */
  records: boolean;
}

export const RETENTION_DEFAULTS: RetentionSettings = { archive: false, archiveDays: 14, keepDays: 60, claude: false, remove: false, records: false };
export const RETENTION_DAYS_MAX = 3650;
/** What Claude Code does when its settings do not say. */
export const CLAUDE_CLEANUP_DEFAULT = 30;

/** What Claude Code's settings.json says now. */
export interface ClaudeCleanup {
  file: string;
  /** null: not set (CLAUDE_CLEANUP_DEFAULT), or not readable (`problem`). */
  days: number | null;
  problem?: string;
}

export interface RetentionState {
  settings: RetentionSettings;
  claude: ClaudeCleanup;
}

export interface RetentionEntry {
  kind: DataKind;
  id: Id;
  title: string;
  context: string;
  /** The last activity (to archive), or when it was archived (to delete). */
  at: Timestamp;
}

/** What these settings would archive and delete now. */
export interface RetentionPreview {
  archive: RetentionEntry[];
  remove: RetentionEntry[];
  /** Of what would be deleted: sessions in all, and the size of their conversations in bytes. */
  sessions: number;
  bytes: number;
}

/** Tasks 自动归档 took and the person has not been shown past yet (the task list's 撤销). */
export interface AutoArchived {
  at: Timestamp;
  taskIds: Id[];
}

export interface RetentionRoutes {
  "GET /api/retention": { req: void; res: RetentionState };
  "POST /api/retention/preview": { req: { settings: RetentionSettings }; res: RetentionPreview };
  /**
   * Saves, writes Claude's number when that switch is on, and takes at once what is due. `confirmed`: the ids the person
   * was shown; 409 when something else has become due since.
   */
  "PUT /api/retention": { req: { settings: RetentionSettings; confirmed?: Id[] }; res: RetentionState };
  /** The task list's 「自动归档了 N 个任务」: 撤销 (they are restored), or closed. */
  "POST /api/retention/notice": { req: { undo: boolean }; res: { ok: true } };
  /** The sessions with something unsent in their composer, which only the window knows; ids only. */
  "PUT /api/retention/drafts": { req: { sessionIds: Id[] }; res: { ok: true } };
}
