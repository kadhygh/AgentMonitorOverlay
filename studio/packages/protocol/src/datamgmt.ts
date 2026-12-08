import type { Id, Timestamp } from "./entities.js";

// 设置 → 数据管理 (2026-10-14): what is archived, and deleting it for good. Only archived things can be deleted, and a
// deletion takes everything that belongs only to them (see Store.purge). Files in projects, and the CLIs' own records
// (Codex threads, Claude Code sessions in the person's home folder), are not touched, unless RetentionSettings.records.

export type DataKind = "workspace" | "topic" | "task" | "session";

export const DATA_KIND_LABEL: Record<DataKind, string> = { workspace: "项目", topic: "专题", task: "任务", session: "会话" };

/**
 * An archived thing at the top of what would go with it: a project, a topic, a task whose project and topic are
 * live, a session tree whose owner is live.
 */
export interface ArchivedEntry {
  kind: DataKind;
  id: Id;
  title: string;
  /** Where it belongs, e.g. "项目 MyGame · 专题 数值" or the task of a session. */
  context: string;
  archivedAt: Timestamp;
}

/** What deleting one entry takes with it (and, after `POST`, what it took). */
export interface PurgeSummary {
  kind: DataKind;
  id: Id;
  title: string;
  workspaces: number;
  topics: number;
  tasks: number;
  sessions: number;
  /** Conversation records (messages, tool calls, approvals…). */
  items: number;
  /** Pasted images in them. After the deletion, those nothing else uses are removed in the background. */
  attachments: number;
  /** Their records at Codex, Gemini and DeepSeek that go too (RetentionSettings.records; 0 when that is off). */
  records: number;
}

// ---- Host routes (declared here, part of api.ts's HostRoutes) --------------------------------------------------

/** 设置 → 数据管理 (2026-10-14): archived things and deleting them for good. */
export interface DataRoutes {
  /** Archived projects, topics, tasks and sessions (top level only), most recently archived first. */
  "GET /api/data/archived": { req: void; res: ArchivedEntry[] };
  /** What deleting `?kind=&id=` would take with it; 409 when it is not archived or something live hangs on it. */
  "GET /api/data/purge": { req: void; res: PurgeSummary };
  /** Deletes it for good. */
  "POST /api/data/purge": { req: { kind: DataKind; id: Id }; res: PurgeSummary };
}
