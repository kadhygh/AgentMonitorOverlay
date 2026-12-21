import { inTurn, type SessionOptions, type HostErrorCode, type HostEvent, type Session } from "@amo-studio/protocol";

/** Env var that carries the app-server token into an attached terminal; never put the token itself on a command line. */
export const TERMINAL_TOKEN_ENV = "AMO_STUDIO_CODEX_TOKEN";

export const SCRATCHPAD_KEY = "scratchpad";
/** Before structure v2 the common space was a plain workspace remembered here; now it is marked `builtin`. */
export const LEGACY_COMMON_WORKSPACE_KEY = "settings:common-workspace";
export const COMMON_NAME = "公共";
export const PRESETS_KEY = "settings:presets";
export const DISABLED_FEATURES_KEY = "settings:disabled-features";
export const EXPERIMENTAL_FEATURES_KEY = "settings:experimental-features";
/** 设置 → 功能 → 中转 (2026-10-30): "1" when what sessions ask through 中转 goes without waiting for 发送. */
export const TEAM_AUTO_SEND_KEY = "settings:team-auto-send";
/** 设置 → 额度: where each account's quota shows. */
export const QUOTA_DISPLAY_KEY = "settings:quota-display";
/** 设置 → 模型 → 快速选择: the model tiles, in order. */
export const QUICK_MODELS_KEY = "settings:quick-models";
/** 设置 → 子会话: the person's notes on models as sub-sessions (2026-10-26). */
export const SUBSESSION_NOTES_KEY = "settings:subsession-notes";
/** 项目分组: the left column's project groups. */
export const PROJECT_GROUPS_KEY = "settings:project-groups";
export const TOPIC_GROUPS_KEY = "settings:topic-groups";
/** 任务列表 (2026-12-01, plans/done/task-list.md): the 看板 tab shown, 快捷标签, 钉住的任务, 自动命名. */
export const SHOW_BOARD_KEY = "settings:show-board";
/** The left column's 专题, 小队 and 项目, in order (R5-10): JSON list of NavSection. */
export const NAV_SECTIONS_KEY = "settings:nav-sections";
export const QUICK_FILTERS_KEY = "settings:quick-filters";
export const NAV_PINS_KEY = "settings:nav-pins";
export const PINNED_TASKS_KEY = "settings:pinned-tasks";
/** 关注 (R6-37): JSON map of task or session id → AttentionLevel. */
export const ATTENTION_KEY = "settings:attention";
export const AUTO_TITLE_KEY = "settings:auto-title";
export const MAX_PRESETS = 30;

/**
 * A copy of a session of a task another computer granted this one (远程 step 2, runtime "remote"): it runs there, so
 * what this computer does to its own sessions by itself (role updates, reports, 中转 replies, counting it as at work)
 * leaves it out. The one place this is asked (plans/host-structure.md 8a, 2026-11-05).
 */
export const isRemoteCopy = (s: Pick<Session, "runtime"> | null | undefined): boolean => s?.runtime === "remote";

/**
 * Whether a session is still at it, for 进行中 ⇄ 待审阅: running, waiting for the person in the middle of a turn
 * (approval, a question), about to go on by itself (its /loop, a usage limit that resets), or in a terminal. Also how
 * many sessions are at work (http/server.ts) and whether 值守 may go on in one; here since 2026-11-06 (it was in
 * features/tasks, plans/host-structure.md 8c).
 */
export function sessionMoving(s: Session): boolean {
  if (s.archivedAt) return false;
  if (inTurn(s.status)) return true;
  return !!s.wake?.loop || !!s.wake?.limit || s.writer === "terminal-handoff" || s.writer === "terminal-shared";
}

/** Checks one option value: a short CLI id (model names like "glm-5.3[1m]" included). */
export function optionValue(v: unknown, field: string): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || v.length > 100 || !/^[\w.:\-[\]/ ]+$/.test(v)) throw new HostError("bad_request", `${field} is not a valid value`);
  return v;
}

/** Session options from a request body; unknown keys are ignored. */
export function sessionOptions(v: unknown): SessionOptions {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const out: SessionOptions = {};
  const model = optionValue(o.model, "model");
  const effort = optionValue(o.effort, "effort");
  const permission = optionValue(o.permission, "permission");
  if (model) out.model = model;
  if (effort) out.effort = effort;
  if (permission) out.permission = permission;
  if (typeof o.fast === "boolean") out.fast = o.fast;
  if (o.mcp && typeof o.mcp === "object" && !Array.isArray(o.mcp)) {
    const mcp = Object.fromEntries(Object.entries(o.mcp).filter(([, v]) => typeof v === "boolean")) as Record<string, boolean>;
    if (Object.keys(mcp).length) out.mcp = mcp;
  }
  // AMO MCP 瘦身 (2026-11-26): group ids as given; mcp/groups.ts ignores ones it does not know (session_start checks them).
  if (o.tools && typeof o.tools === "object" && !Array.isArray(o.tools)) {
    const t = o.tools as Record<string, unknown>;
    const ids = (v: unknown): string[] | undefined => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && /^[a-z]{1,30}$/.test(x)))].slice(0, 30) : undefined);
    const only = ids(t.only);
    const add = ids(t.add);
    if (only || add?.length) out.tools = { ...(only ? { only } : {}), ...(add?.length ? { add } : {}) };
  }
  return out;
}

// Application layer behind the Host API. HTTP handlers stay thin and call into this.

export class HostError extends Error {
  /** `detail`: the raw words behind `message` (a tool's own error), for a 详情 the person can open (R5-11). */
  constructor(
    readonly code: HostErrorCode,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = "HostError";
  }
}

export interface HostServiceEvents {
  event: [HostEvent];
  /** A line for host.log (the runtimes' too: until 2026-11-05 nobody listened to their "log" and it was lost). */
  log: [string];
}

// Agents write notes, mail and questions through the AMO MCP; a runaway turn must not fill the store or the Focus
// window, so these texts are bounded (a handoff summary fits easily).
export const MAX_NOTE_CHARS = 8000;
export const MAX_QUESTION_CHARS = 2000;
export const MAX_OPTION_CHARS = 200;
/** Proposals one scheduler session (one round) may make (design/scheduler.md). */
export const PROPOSALS_PER_ROUND = 3;
export const SCHEDULER_TASK_KEY = "scheduler:task";

export function boundedText(value: unknown, field: string, max: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new HostError("bad_request", `${field} is required`);
  if (text.length > max) throw new HostError("bad_request", `${field} is too long (${text.length} characters; at most ${max})`);
  return text;
}

/**
 * Credentials Studio may write (the Claude subscription token went 2026-10-27): the built-in DeepSeek's API key since
 * 2026-11-03 (a computer that never had old AMO had no way to set it; 设置 → 模型 → DeepSeek).
 */
export const WRITABLE_CREDENTIALS = new Set<string>(["deepseek-v4"]);

/**
 * 叫醒条件 (R3-4 A3, 2026-12-03, plans/desk-squads.md): a session reporting back only at a handoff (handoff_submit) or
 * when stuck — kept beside its reportTo; absent: each turn, as before.
 */
export const REPORT_WHEN_KEY = "report-when:";
