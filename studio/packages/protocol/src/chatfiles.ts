import type { Id } from "./entities.js";

// Files named in a conversation (stage 12, S12-C): a reply's inline code and links, tool rows, file chips. The UI only
// turns a name into a link when the file exists, so it asks the Host which of the names do, in batches.

/** Most paths one `POST /api/fs/exists` checks. */
export const MAX_EXISTS_PATHS = 200;
/** Most commit ids one `POST /api/fs/exists` checks (each is a git call, R6-36). */
export const MAX_EXISTS_COMMITS = 20;

export interface FsExistsRequest {
  /** As written: absolute, `file://…`, or relative to `cwd` (else to the project `workspaceId`). */
  paths: string[];
  workspaceId?: Id;
  /** An absolute folder relative paths start from (a tool call's working directory); default the project folder. */
  cwd?: string;
  /** Commit ids (7–64 hex) to look for in the project's repository `workspaceId` (R6-36); answered in `commits`. */
  commits?: string[];
}

/** A path that exists: where it resolved to, and whether it is a folder. */
export interface ExistingPath {
  path: string;
  dir: boolean;
}

export interface FsExistsResult {
  /** Every asked path, as written: what it resolved to, or null when there is nothing there (or it cannot be told). */
  found: Record<string, ExistingPath | null>;
  /** Every asked commit id: whether the project's repository has that commit. Only when `commits` was asked. */
  commits?: Record<string, boolean>;
}

// ---- Host routes (declared here, part of api.ts's HostRoutes) --------------------------------------------------

/** Files named in a conversation (stage 12, S12-C): which exist, so only those become links. */
export interface ChatFileRoutes {
  /** Which of the paths exist (at most MAX_EXISTS_PATHS); relative ones resolve against `cwd` or the project. */
  "POST /api/fs/exists": { req: FsExistsRequest; res: FsExistsResult };
}
