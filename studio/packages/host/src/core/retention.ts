import { RETENTION_DEFAULTS, type AutoArchived, type RetentionSettings } from "@amo-studio/protocol";
import type { Store } from "../store/store.js";

// 保留时间 (R4-19), written by features/retention: its settings, which 彻底删除 reads (features/datamgmt), and 自动归档's
// notice, part of the settings the windows hold (features/config).

export const RETENTION_KEY = "retention.settings";

export function readRetention(store: Store): RetentionSettings {
  const raw = store.getKv(RETENTION_KEY)?.value;
  return { ...RETENTION_DEFAULTS, ...(raw ? (JSON.parse(raw) as Partial<RetentionSettings>) : {}) };
}

export const AUTO_ARCHIVED_KEY = "retention.auto-archived";

/** The tasks 自动归档 took that are still archived; null when there are none to show. */
export function readAutoArchived(store: Store): AutoArchived | null {
  const raw = store.getKv(AUTO_ARCHIVED_KEY)?.value;
  if (!raw) return null;
  const v = JSON.parse(raw) as AutoArchived;
  const taskIds = v.taskIds.filter((id) => store.getTask(id)?.archivedAt);
  return taskIds.length ? { at: v.at, taskIds } : null;
}
