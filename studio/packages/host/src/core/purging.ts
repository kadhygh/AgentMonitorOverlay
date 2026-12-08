import type { Id, SessionRuntime } from "@amo-studio/protocol";
import type { Store } from "../store/store.js";
import { HostError } from "./shared.js";

// 彻底删除 under way (R4-15, 2026-12-08; features/datamgmt): big ones take a while, a batch at a time, and what is being
// deleted must not be restored half way.

/** What is still to be deleted: the things themselves, and the attachments to look at after. */
export interface PurgeWork {
  sets: Array<{ title: string; workspaceIds: Id[]; topicIds: Id[]; taskIds: Id[]; sessionIds: Id[] }>;
  attachmentIds: string[];
  /** The deleted sessions' records at their CLIs (RetentionSettings.records), still to go. */
  records?: CliRecord[];
}

/** A session as its CLI knows it: the Codex thread, agy's conversation, DSH's session. */
export interface CliRecord {
  runtime: SessionRuntime;
  ref: string;
  profileId: Id;
}

export const PURGING_KEY = "data.purging";
export const PURGING_NOTE = "正在彻底删除，不能再恢复";

export function purging(store: Store): Set<Id> {
  const raw = store.getKv(PURGING_KEY)?.value;
  return new Set(raw ? (JSON.parse(raw) as PurgeWork).sets.flatMap((s) => [...s.workspaceIds, ...s.topicIds, ...s.taskIds, ...s.sessionIds]) : []);
}

/** Before something archived is restored. */
export function notPurging(store: Store, id: Id): void {
  if (purging(store).has(id)) throw new HostError("conflict", PURGING_NOTE);
}
