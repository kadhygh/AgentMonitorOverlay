// Host API: REST requests/responses and the WS event stream. Host listens on 127.0.0.1 only.
import type { AccountUsage, Annotation, FolderAccessStatus, CanvasDoc, ChecklistItem, ScheduleProposal, DecisionRequest, Id, MailMessage, MailRecipient, ModelProfile, TaskNote, TodoItem, Session, SessionItem, SessionOptions, Task, TaskColumn, TaskPlan, PlannedTask, Relay, Timestamp, Topic, TurnState, TopicDoc, Workspace } from "./entities.js";
import type { SessionLatest } from "./latest.js";
import type { AttentionLevel, AttentionMap } from "./attention.js";
import type { CanvasRoutes } from "./canvas.js";
import type { ChannelRoutes } from "./channels.js";
import type { ChatFileRoutes } from "./chatfiles.js";
import type { CliRoutes } from "./cli.js";
import type { DataRoutes } from "./datamgmt.js";
import type { AutoArchived, RetentionRoutes } from "./retention.js";
import type { UnderRoutes } from "./archive-under.js";
import type { DutyRoutes } from "./duty.js";
import type { PermissionRoutes } from "./permissions.js";
import type { LocalMailRoutes } from "./localmail.js";
import type { FileRoutes } from "./files.js";
import type { GitReviewRoutes } from "./gitreview.js";
import type { MaintenanceRoutes } from "./maintenance.js";
import type { MarkRoutes } from "./marks.js";
import type { McpRoutes } from "./mcp.js";
import type { OpenInRoutes } from "./openin.js";
import type { PromptTemplateRoutes } from "./prompt-templates.js";
import type { QuestionRoutes } from "./questions.js";
import type { RemoteRoutes } from "./remote.js";
import type { ViewPackRoutes } from "./viewpacks.js";

export const HOST_DEFAULT_PORT = 47900;

/**
 * What a Host that cannot start sends its shell over the IPC channel before it exits (2026-10-28): `message` is for the
 * person, shown as it is (e.g. the data was migrated by a newer Studio).
 */
export const HOST_START_FAILED = "amo:host-start-failed";

/**
 * What a starting Host tells its shell over the IPC channel each time it begins a step of its start (R3-11, 2026-12-04):
 * the shell's 启动窗口 shows the step and how long it has taken, and gives up only when no step came for a long time —
 * a Host whose event loop is held up cannot send the next one, so the window stays on the step that is slow.
 */
export const HOST_START_STEP = "amo:host-start-step";

/**
 * The steps of a Host's start, in order (host-process.ts reports them; the shell names them for the person). "upgrade"
 * only when the database needs migrating (R3-25, 2026-12-07: backed up first, host/src/store/backup.ts).
 */
export const HOST_START_STEPS = ["load", "database", "upgrade", "credentials", "channels", "codex", "claude", "dsh", "features", "server"] as const;
export type HostStartStep = (typeof HOST_START_STEPS)[number];

/** The person's words for each step (启动窗口). */
export const HOST_START_STEP_LABELS: Record<HostStartStep, string> = {
  load: "载入后台程序",
  database: "打开数据库",
  upgrade: "备份并升级数据",
  credentials: "读取保存的密钥",
  channels: "准备模型渠道",
  codex: "准备 Codex 会话",
  claude: "准备 Claude 会话",
  dsh: "准备 DeepSeek / Gemini 会话",
  features: "准备各项功能",
  server: "启动本地服务",
};

export interface HostStartStepMessage {
  type: typeof HOST_START_STEP;
  step: HostStartStep;
}

/** One turn in the 分支 dialog's list. */
export interface ForkTurn {
  turnId: string;
  /** 1-based, oldest first. */
  n: number;
  state: TurnState;
  endedAt?: Timestamp;
  /** The person's message that opened it and its last reply, cut short. */
  prompt: string;
  reply: string;
  forkable: boolean;
  /** Why it cannot be forked through (still running, from before Claude recorded fork points, DSH). */
  why?: string;
}

/** POST /api/sessions/:id/fork (分支弹窗, 2026-11-10). */
export interface ForkRequest {
  /** Another profile of the same runtime (Claude: only the subscription when the session uses the local login). */
  profileId?: Id;
  turnId?: string;
  as?: "sub" | "peer";
  title?: string;
  options?: { model?: string | null; effort?: string | null; permission?: string | null; fast?: boolean | null; mcp?: Record<string, boolean> };
}

export interface HostStartFailedMessage {
  type: typeof HOST_START_FAILED;
  message: string;
}

export interface StateSnapshot {
  /** Includes the common space (`builtin: "common"`), which the UI does not list as a project. */
  workspaces: Workspace[];
  topics: Topic[];
  tasks: Task[];
  sessions: Session[];
  profiles: ModelProfile[];
  /** The 小队 (R3-25, 2026-12-07), while 测试功能 「工作台」 is on; read again (GET /api/desk/squads) when a desk.changed names _amo/squads.json. */
  squads?: import("./desk.js").SquadView[];
  /** Last event sequence included in this snapshot; subscribe to the event stream after it. */
  eventSeq: number;
}

export interface NewSessionInput {
  profileId: Id;
  /** 新会话 (2026-11-17): its name; left out (or blank), named as before (from its first message). */
  title?: string;
  /** Topic sessions only: one of the topic's projects; the common space when omitted. Task sessions use the task's. */
  workspaceId?: Id;
  /** First user message; when present the session starts a turn right away. */
  text?: string;
  /** Images uploaded with POST /api/attachments that go with the first message (2026-10-19). */
  attachments?: Id[];
  /** Model, effort and permissions; the profile's defaults otherwise. */
  options?: SessionOptions;
  /**
   * 接续已有会话 (2026-11-05, plans/done/resume-cli-sessions.md): the id of a Claude session started outside Studio (a terminal,
   * the Claude desktop app; GET /api/claude/outside-sessions). The session goes on from a copy of it, its conversation
   * imported; the original is left as it is. Claude subscription only.
   */
  resumeFrom?: string;
  /** 子会话设定 named in the first message (see SubsessionSetup): kept for the new session. */
  subsessions?: SubsessionSetup[];
  /** 先问 (2026-11-25): messages from other sessions wait for the person (Session.askFirst). Left out: they go in by themselves. */
  askFirst?: boolean;
}

/**
 * 通用的选会话 / 新建会话 (2026-11-26, plans/cowork.md): where a new session goes — a task's (`taskId`), or a new task's first
 * in a project (`workspaceId`, optional `topicId`, `taskTitle`; blank: the caller's default) — and how it starts.
 */
export interface NewSessionTarget {
  taskId?: Id;
  workspaceId?: Id;
  topicId?: Id | null;
  taskTitle?: string;
  session: NewSessionInput;
}

/** 接续已有会话 (2026-11-05): a Claude session started outside Studio, as GET /api/claude/outside-sessions lists it. */
export interface OutsideSession {
  /** Claude Code's session id. */
  id: string;
  /** Its title (/rename), else Claude Code's summary or first prompt. */
  title: string;
  firstPrompt?: string;
  /** The folder it worked in. */
  cwd: string;
  /** The project whose folder is that one or holds it (the deepest); null when none does. */
  workspaceId: Id | null;
  /** Where it was started: `cli` (a terminal), `desktop` (the Claude desktop app), `other` (an IDE, …). */
  source: "cli" | "desktop" | "other";
  lastModified: Timestamp;
  createdAt?: Timestamp;
  /** Size of its transcript in bytes. */
  bytes?: number;
  gitBranch?: string;
}

export interface OutsideSessionList {
  sessions: OutsideSession[];
  /** Why nothing can be listed (the Claude subscription does not use the local Claude Code login); absent when it can. */
  unavailable?: string;
}

/** The end of an outside session's conversation, for recognising it before 接续. */
export interface OutsideSessionPreview {
  /** The last messages (text only), oldest first. */
  messages: Array<{ role: "user" | "assistant"; text: string }>;
  /** How many messages the conversation has since its last compaction (what is imported). */
  total: number;
  /** It was compacted: what comes before the last compaction is not imported. */
  compacted: boolean;
}

/** A model a profile can run, as its CLI lists it. */
export interface ModelOption {
  id: string;
  label: string;
  description?: string;
  /** Reasoning efforts this model takes (CLI values: low, medium, high, xhigh, max…); empty when it has none. */
  efforts: string[];
  defaultEffort?: string;
  /** What the profile runs when no model is chosen. */
  isDefault?: boolean;
  /**
   * Codex models with a fast speed tier (stage 13): the tier id to send (`priority`) and Codex's own note on it
   * ("2x speed, increased usage"). Absent when the model has none (DeepSeek, GLM, Claude).
   */
  fast?: { tier: string; description?: string };
}

/** One permission setting, as the runtime's CLI names it. */
export interface PermissionOption {
  id: string;
  label: string;
  description: string;
  /** Set when it cannot work on this machine (e.g. a Codex sandbox mode under an unusable Windows sandbox). */
  unavailable?: string;
}

/** What a profile offers: its models (with efforts) and its permission settings. */
export interface ProfileChoices {
  profileId: Id;
  models: ModelOption[];
  permissions: PermissionOption[];
  defaultPermission: string;
  /** Where the model list came from ("cli", or "builtin" when the CLI could not be asked). */
  source: "cli" | "builtin";
  /**
   * A remote task's channel (远程选型号, R6-35, 2026-12-19): why its model, effort and Fast cannot be picked from this
   * computer (its computer's Studio is older, or its 远程设置 does not allow it). Absent: they can (or not remote).
   */
  locked?: string;
}

const CLAUDE_ALIASES = new Set(["default", "opus", "sonnet", "fable", "haiku"]);

/**
 * Whether a list is only what stands in when Claude Code could not be asked (the Host's CLAUDE_BUILTIN_MODELS; a
 * channel's own list never has "default"): it must not replace the real models known from before (R6-41).
 */
export function isClaudeAliasList(c: Pick<ProfileChoices, "models" | "source">): boolean {
  return c.source === "builtin" && Array.isArray(c.models) && c.models.some((m) => m.id === "default") && c.models.every((m) => CLAUDE_ALIASES.has(m.id));
}

/**
 * 设置 → 模型: the person's order of a profile's models (every picker lists them so) and what a new session gets when
 * nothing is chosen. Ids the CLI no longer offers are ignored.
 */
export interface ModelPrefs {
  order?: string[];
  model?: string;
  effort?: string;
  permission?: string;
}

/** A saved combination for one-click switching: a profile plus its model, effort and permissions. */
export interface SessionPreset {
  id: Id;
  name: string;
  profileId: Id;
  options: SessionOptions;
}

export type ApprovalDecision = "accept" | "decline";

/** One page of the scratchpad: its text and the images pasted into it (attachment ids, in order). */
export interface ScratchpadPage {
  text: string;
  attachments: string[];
}

/** The scratchpad (便签, stage 11): numbered pages shared by every window, kept by the Host. */
export interface Scratchpad {
  /** The pages shown; `pages.length` is the page count (1–9). */
  pages: ScratchpadPage[];
  /** Index into `pages` of the page every window shows. */
  activePage: number;
  /** Pages beyond the count that still hold something (1-based): lowering the count hides pages, never deletes them. */
  keptPages: number[];
  /** Null until first saved. */
  updatedAt: string | null;
}

export interface NewAnnotationInput {
  itemId: Id;
  quote: string;
  start: number;
  end: number;
  prefix?: string;
  suffix?: string;
  note: string;
}

/** What "open in terminal" produced. The token travels only through the named env var, never in `command`. */
export interface TerminalAttach {
  command: string;
  envVar: string | null;
  /** False in test mode or when the caller asked only for the command. */
  launched: boolean;
}

/**
 * A file Studio keeps for a conversation or the scratchpad: an image pasted or dropped in, stored in the data folder
 * (`attachments/`), never in a project. `path` is where agents read it.
 */
export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  path: string;
  createdAt: string;
}

/** Image types Studio accepts as attachments. */
export const ATTACHMENT_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
/** Largest attachment, in bytes. */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/** Features the person can turn off (设置 → 功能): their pages, panels and agent tools go away; their data stays. */
export type OptionalFeature = "planning";

export const OPTIONAL_FEATURES: readonly { id: OptionalFeature; label: string; hint: string }[] = [
  { id: "planning", label: "整体待办与调度", hint: "画布侧栏的整体待办、调度 agent 和它的提案" },
];

/**
 * 设置 → 测试功能 (2026-11-01, the user: 设置里加个测试功能页，这个功能加个开关): features still being tried out. The
 * opposite of OPTIONAL_FEATURES: off until the person turns one on, and the settings list the ones turned on.
 * "agy" (Gemini) left on 2026-12-09 (R5-18, the user: 比较稳定了，改成常规渠道): an "agy" still in someone's settings is
 * dropped when read, like any id no longer listed (config service experimentalFeatures).
 */
export type ExperimentalFeature = "typing-hold" | "whiteboard" | "review-progress" | "desk" | "readonly-batch";

/**
 * `dev` (2026-11-09, the user: 给测试功能全景加一个开发中的标记): still being built, shown as 「开发中」 beside its name —
 * what it does now is a first piece, or nothing yet.
 */
export const EXPERIMENTAL_FEATURES: readonly {
  id: ExperimentalFeature;
  label: string;
  /** All it does, on its own page. */
  hint: string;
  /** One line of it, in 总览 (R4-10, 2026-12-08); an option has none. */
  brief?: string;
  stage?: "dev";
  /**
   * An option of that feature (2026-11-15, the user: 给脉络单独加一个弹窗或者选项卡…我们开发中的有些东西可以先放在里面): listed
   * on the feature's own page in 设置 → 测试功能, not in 总览; it counts only while the feature is on too
   * (experimentalEnabled).
   */
  parent?: ExperimentalFeature;
  /** What the feature has once it is on, with no switch of its own: said on its own page. */
  has?: readonly { label: string; hint: string }[];
}[] = [
  // 白板 (2026-11-16, plans/whiteboard.md; the user: 我觉得可能更需要的是一个 board，给 ai 来做数据临时存储…人只是看这个白板加批注).
  {
    id: "whiteboard",
    label: "白板",
    brief: "AI 把计划、结论和进展写成一块白板，你只看和写批注。",
    hint: "每个会话的对话上方多一项「白板」：AI 把确认下来的任务内容、推进计划、它给的每条建议、子会话查到的结论、定下来的事写成一块白板，有进展就改上面的节点；你不用翻对话，看白板就知道推进到哪了。你不改白板，只在上面写批注：点一个节点写，或者在任意位置右键写；批注攒着，随你的下一条消息一起带给 AI，它逐条回应。上下文压缩之后 AI 也靠它找回前面的事。在一个会话里点「开白板」才开始，开了之后 AI 多花一些 token 来写它。现在只有会话自己的白板，远程任务和手机上还没有。",
    stage: "dev",
  },
  // 打字时不插队 (2026-11-15, plans/collab-framework.md): shipped on in 0.9.69; the same day the user: 「这个可以先去掉，
  // 等我体验一段时间」 — off unless turned on. It was an option on 脉络's page; 脉络 went on 2026-12-10 (R5-23) and it stands
  // as a feature of its own, with the line it never had in 总览.
  {
    id: "typing-hold",
    stage: "dev",
    label: "打字时不插队",
    brief: "你在输入框里打字时，别处送来的消息先压着，等你发出下一条时一起送。",
    hint: "你在一个会话的输入框里打字时，别处送来的消息（子会话回报、中转回复、传话、留言）先不送进去：最近 5 分钟按过输入框就压着，等你发出下一条消息时排在它后面一起送；输入框清空了、或者 5 分钟没动，就照常送。关着时和以前一样：会话一空闲，来的消息马上送进去、AI 开始处理。",
  },
  // 审阅进度 (2026-11-16, plans/review-progress.md; the user: 我再想更新需要的功能是之前说的那个审核，阅读看到哪然后标记上。我们
  // 可以在会话里加上): the conversation's piece first, kept by the Host. 第二版 (2026-11-16): read block by block, marked
  // on a line at each reply's right (reviewprogress.ts).
  {
    id: "review-progress",
    label: "审阅进度",
    brief: "在 AI 回复右边的竖线上标你读到哪了、哪里有问题。",
    hint: "对话里每一条 AI 回复的右边多一条竖线，用来标你读到哪了。在竖线上某一段的高度左键点一下：这条回复从头读到这一段（下面画一道线，写「读到这里」）；再点别处位置跟着走，在同一处再点一次是取消。右键点一下：这一段标一个「!」，表示有问题；再右键一次取消。什么都不会自动标，滚过去不算读过。对话右上角的「复盘」：打开后没读到的段落带底色，顶上写还有几条回复没读完、几处有问题，可以跳到下一处没读的，或者在某一条回复末尾点「到这里为止都读过」一次标完。你发下一条消息时，新标的「!」和最后一条回复读到哪（只读了一部分时）会随消息告诉 AI。进度记在这台电脑的 Studio 里，换会话、重启都在；脉络的会话弹窗里也一样。现在只做了对话，文档、查看包、Git 改动还不记。",
    stage: "dev",
  },
  // 工作台 (2026-12-02, plans/desk.md; the user: 这个整个功能也做成测试功能，要开了开关之后才能使用。不要过度耦合).
  {
    id: "desk",
    label: "工作台",
    brief: "一页 AI 写的总览网页，加一个能替你跨任务派活的主控；小队也在这里。",
    hint: "左边栏多一个「工作台」：整个 AMO 一张，是本机的一个文件夹（默认在 Studio 的数据文件夹里的 desk，带本机 git 历史，开着时在这一页换位置），里面一页 AI 写的网页、各块区域的规则和记录；右边是工作台主控的对话。新建任务页多一个「工作台」选项卡，用来建工作台主控：它能替你在任何任务里开会话、建任务、归档，不用你每次同意；派出去的会话按它给的路径读写工作台里的文件。任务列表里它固定在最上面。还在开发中，关掉开关就都不见了（文件夹和任务留着）。",
    stage: "dev",
  },
  {
    id: "readonly-batch",
    label: "Codex 只读合批",
    brief: "让本地 Codex 一次读取或搜索多个文件，也能列出目录中的文件。",
    hint: "本地 Codex 主会话一次最多读取、搜索或列出 4 项，可按行号读取。每项都要有相应的审批规则放行，否则整批不执行，提示改用原生工具。每项最多返回 16 KiB 内容，不运行 Git 或 shell。",
    stage: "dev",
  },
];

/** Whether a feature being tried out is in effect: turned on, and — an option of another feature — that one on too. */
export function experimentalEnabled(on: readonly ExperimentalFeature[] | undefined, id: ExperimentalFeature): boolean {
  const list = on ?? [];
  if (!list.includes(id)) return false;
  const parent = EXPERIMENTAL_FEATURES.find((f) => f.id === id)?.parent;
  return !parent || experimentalEnabled(list, parent);
}

/** Mixed sidebar order. Session ids are global, including sessions a squad opened in a task. */
export interface NavPin {
  kind: "project" | "task" | "squad" | "session";
  id: Id;
}
export type NavPinChange =
  | { action: "add" | "remove"; pin: NavPin }
  | { action: "move"; pin: NavPin; target: NavPin; after: boolean }
  | { action: "migrate"; projects: Id[] };

/** Studio-wide settings kept by the Host (the look of the UI is per install, in the UI itself). */
export interface StudioSettings {
  /**
   * The common space: the built-in workspace where tasks without a project, the scheduler and topic sessions without
   * a project run. Always present (by default `common/` in the data folder).
   */
  commonWorkspace: Workspace;
  /** 常用预设: shown next to the composer of sessions on the same profile. */
  presets: SessionPreset[];
  /** Optional features turned off. */
  disabledFeatures: OptionalFeature[];
  /** Features still being tried out that the person turned on (设置 → 测试功能); off by default. */
  experimentalFeatures: ExperimentalFeature[];
  /**
   * 设置 → 维护 → 开发界面目录 (2026-11-05, the user: iterate 全景's view without a release each time): a folder holding
   * a UI build (its index.html) the Host serves instead of the installed one; null when off. Kept in memory only, so
   * restarting Studio (the Host) goes back to the installed UI.
   */
  devUiDir: string | null;
  /**
   * 设置 → 功能 → 中转 (2026-10-30, the user: 开启后不用审批自动发送): what a session asks someone on the team through
   * 中转 (team_ask, team_followup) goes at once instead of waiting for the person's 发送. Off by default.
   */
  teamAutoSend: boolean;
  /**
   * 设置 → 功能 → 命令行适配 (2026-11-06, the user: Studio does it for everyone, with a switch to turn it off): agents get
   * PYTHONUTF8 / PYTHONIOENCODING and a few lines on Windows command lines in their instructions (sessions started from
   * then on; Codex from its next start). On by default.
   */
  shellHelp: boolean;
  /** Global shortcut that shows and hides the scratchpad window, as an Electron accelerator; "" when off. */
  scratchpadShortcut: string;
  /**
   * 便签「复制」: true joins the lines into one with spaces (安全换行, for pasting into a terminal CLI); false (the
   * default) keeps the lines, with Windows line breaks.
   */
  scratchpadSafeNewlines: boolean;
  /** How the Claude subscription signs in (设置 → 模型); sessions keep the way they were started. */
  /** The person's own Claude Code config dir and whether it holds a login (null: cannot tell on this system). */
  claudeLocal: { dir: string; signedIn: boolean | null };
  /** Claude 多账号 (2026-11-03): the accounts the Claude subscription can run on and which one it runs on now. */
  claudeAccounts: ClaudeAccountsState;
  /** Per profile id: model order and defaults (设置 → 模型). */
  modelPrefs: Record<string, ModelPrefs>;
  /** Per profile id: where its quota (subscription use or balance) shows (设置 → 额度); absent = the defaults. */
  quotaDisplay: Record<string, QuotaDisplay>;
  /**
   * 快速选择 (设置 → 模型): the model tiles of the new-task page, Quick Start and the new-session form, in order (Alt 1–6).
   * Empty: the models used last, then each profile's default.
   */
  quickModels: QuickModel[];
  /**
   * 自动压缩点 (设置 → 模型, 2026-10-17): the context size, in tokens, at which Claude and Codex sessions summarise their
   * conversation by themselves; null leaves it to each CLI (near the model's whole window).
   */
  autoCompactTokens: number | null;
  /**
   * The person never chose the value above (2026-11-15): it is DEFAULT_AUTO_COMPACT_TOKENS, and the channels with a
   * default of their own (AUTO_COMPACT_PROFILE_DEFAULTS) use that instead.
   */
  autoCompactUnset?: boolean;
  /** S18: channels (profile ids) with their own 自动压缩点, set on their page in 设置 → 模型; the rest use the above. */
  autoCompactProfiles: Record<string, AutoCompactChoice>;
  /** 项目分组 (2026-10-22): the left column's project groups, in order. */
  projectGroups: ProjectGroup[];
  /** 专题分组 (2026-10-27): the left column's topic groups, in order, like the project groups. */
  topicGroups: TopicGroup[];
  /** The left column's 专题, 小队 and 项目, top to bottom (R5-10, 2026-12-09); always all of NAV_SECTIONS. */
  navSections: NavSection[];
  /** 设置 → 子会话 (2026-10-26): notes on models as sub-sessions, for the main model. */
  subsessionNotes: SubsessionNote[];
  /** 任务列表 (2026-12-01): the 看板 tab is shown (设置 → 任务); the list is always there. */
  showBoard: boolean;
  /** 快捷标签 under the task list's filter box, in order. */
  quickFilters: QuickFilter[];
  /** 钉住的任务, in the order they were pinned (kept here, not on the task: pinning is no activity). */
  pinnedTasks: Id[];
  /** R6-40: oldest pin first unless moved. Absent on older Hosts. */
  navPins?: NavPin[];
  navProjectsMigrated?: boolean;
  /**
   * 关注 (R6-37, attention.ts): 追踪 / 我也关心 / 不打扰 by task (or 小队 session), live and not archived ones, in the order
   * they were set. Absent until first written: the workbench then moves this computer's older 追踪 and 我也关心 over.
   */
  attention?: AttentionMap;
  /** 自动命名 (设置 → 任务). */
  autoTitle: AutoTitleSettings;
  /** 自动归档 (R4-19): what it took, for the task list's 撤销; null or absent: nothing to show. */
  autoArchived?: AutoArchived | null;
}

/**
 * The left column's three blocks (R5-10, 2026-12-09; the user: 专题在最上，然后是小队，再后面才是项目，设置里可以加一个手动拖顺序),
 * in their default order. 小队 shows only while 测试功能「工作台」 is on. Not read by the left column since R6-32 (2026-12-18, the
 * user: 最近 → 小队 → 项目 → 专题, fixed; ui/src/sidebar, plans/sidebar.md); still kept with the settings.
 */
export const NAV_SECTIONS = ["topic", "squad", "project"] as const;
export type NavSection = (typeof NAV_SECTIONS)[number];
export const NAV_SECTION_LABEL: Record<NavSection, string> = { topic: "专题", squad: "小队", project: "项目" };
/** A saved order as a whole one: known blocks once each, those it lacks where the default has them. */
export function navSectionOrder(saved: readonly unknown[] | null | undefined): NavSection[] {
  const known = [...new Set((saved ?? []).filter((s): s is NavSection => (NAV_SECTIONS as readonly unknown[]).includes(s)))];
  for (const [i, s] of NAV_SECTIONS.entries()) if (!known.includes(s)) known.splice(Math.min(i, known.length), 0, s);
  return known;
}

/**
 * 项目分组 (2026-10-22): projects gathered under a name in the left column, only for the person to keep them in order
 * (unlike a topic, nothing else hangs on it and agents do not read it). A project is in at most one group.
 */
export interface ProjectGroup {
  id: Id;
  name: string;
  /** The person's own note; "" for none. */
  description: string;
  workspaceIds: Id[];
}

export const MAX_PROJECT_GROUPS = 50;

/** 专题分组 (2026-10-27): topics gathered under a name in the left column, for the person only; a topic is in at most one. */
export interface TopicGroup {
  id: Id;
  name: string;
  /** The person's own note; "" for none. */
  description: string;
  topicIds: Id[];
}

/**
 * 任务列表的筛选框 (2026-12-01, plans/done/task-list.md): what a 标签 in the box (or in a 快捷标签) stands for. `value` is a
 * workspace, project group or topic id ("none" for a task in no topic), or a TaskListStatus; `neg`: leave those out.
 */
export interface FilterChip {
  kind: "workspace" | "group" | "topic" | "status";
  value: string;
  neg?: boolean;
}

/** A task's state in the list: a session running, one waiting for the person, stopped, or none started yet. */
export type TaskListStatus = "running" | "waiting" | "idle" | "todo";

/** 快捷标签 (2026-12-01): a filter the person saved under a name, shown under the box. */
export interface QuickFilter {
  id: Id;
  name: string;
  chips: FilterChip[];
  text: string;
}

export const MAX_QUICK_FILTERS = 40;
export const QUICK_FILTER_NAME_MAX = 24;
export const QUICK_FILTER_TEXT_MAX = 400;
export const MAX_PINNED_TASKS = 100;

/**
 * 自动命名 (设置 → 任务, 2026-12-01): a weak model of one of the person's channels names sessions and tasks — by itself
 * after a task's first turn, or from a session's ⋯ on its last 3 rounds. `channelId` null: off.
 */
export interface AutoTitleSettings {
  /** A channel of 设置 → 模型, or this computer's own login (AUTO_TITLE_LOCAL). */
  channelId: string | null;
  /**
   * The channel's model to ask; null: the channel's own (DeepSeek: its first model, Claude: 快速模型, Codex: its model;
   * 本机 Claude Code: haiku; 本机 Codex: the first mini model of its list).
   */
  model: string | null;
  /** 第一轮结束后自动命名会话和任务. */
  afterFirstTurn: boolean;
  /** 标题前加项目名: 「项目名 · 标题」 (not for the common space). */
  projectPrefix: boolean;
  /** The title's length at most, in characters. */
  maxChars: number;
  /** The person's own words added to what the model is asked. */
  extra: string;
}

export const AUTO_TITLE_DEFAULTS: AutoTitleSettings = { channelId: null, model: null, afterFirstTurn: true, projectPrefix: false, maxChars: 20, extra: "" };
export const AUTO_TITLE_MAX_CHARS = { min: 6, max: 40 } as const;
/**
 * 自动命名 on this computer's login, no key (2026-12-01, the user: 没看到本机的渠道 → Claude 和 Codex 都加): one question
 * to the local Claude Code (Claude Agent SDK, no tools, nothing kept) or `codex exec --ephemeral`.
 */
export const AUTO_TITLE_LOCAL = { claude: "local:claude", codex: "local:codex" } as const;
export type AutoTitleLocal = (typeof AUTO_TITLE_LOCAL)[keyof typeof AUTO_TITLE_LOCAL];
export const isAutoTitleLocal = (id: string | null | undefined): id is AutoTitleLocal => id === AUTO_TITLE_LOCAL.claude || id === AUTO_TITLE_LOCAL.codex;
export const AUTO_TITLE_EXTRA_MAX = 300;

/** A channel's own 自动压缩点: tokens, or "cli" to leave it to the CLI. */
export type AutoCompactChoice = number | "cli";

/** The 自动压缩点 a channel's sessions get: its own, else the shared one; null = the CLI decides. */
export function autoCompactFor(s: Pick<StudioSettings, "autoCompactTokens" | "autoCompactProfiles" | "autoCompactUnset">, profileId: string): number | null {
  const own = s.autoCompactProfiles?.[profileId];
  return own === "cli" ? null : (own ?? (s.autoCompactUnset ? autoCompactDefault(profileId) : s.autoCompactTokens));
}

/** 自动压缩点 by default: the person's choice (2026-10-17), well below the 1M windows the CLIs would otherwise wait for. */
export const DEFAULT_AUTO_COMPACT_TOKENS = 272_000;
/**
 * The channels whose default is their own (the user, 2026-11-15: claude 的默认上下文大小改成 42k，gpt 的改成 50k — 420k and
 * 500k: 42k is under the smallest value allowed, and their own Claude channel stood at 412k): the Claude login and
 * Codex's own GPT. The other channels (GLM, DeepSeek, the person's own) keep the default above: their windows differ.
 * A value set on the channel's page comes first, then a shared value the person chose.
 */
export const AUTO_COMPACT_PROFILE_DEFAULTS: Readonly<Record<string, number>> = { "claude-subscription": 420_000, "codex-default": 500_000 };
/** 自动压缩点 of a channel nobody set anything for. */
export const autoCompactDefault = (profileId: string): number => AUTO_COMPACT_PROFILE_DEFAULTS[profileId] ?? DEFAULT_AUTO_COMPACT_TOKENS;
export const AUTO_COMPACT_MIN = 50_000;
export const AUTO_COMPACT_MAX = 1_000_000;

/** A profile and one of its models (null: the profile's default model). */
export interface QuickModel {
  profileId: Id;
  model: string | null;
}

export const MAX_QUICK_MODELS = 6;

/**
 * 设置 → 子会话 (2026-10-26): the person's note on a model as a sub-session — what it suits, how to brief it — for the
 * main model: in the role card (amo_whoami) and with 「@子会话N」. `model` null: the whole account (10-26: all its
 * models, a model's own note going before it).
 */
export interface SubsessionNote {
  profileId: Id;
  model: string | null;
  note: string;
  /**
   * 2026-11-05 (the user: 「每种模型可能都要有自己的设置方式」): the model's own defaults as a sub-session — the first
   * choice in @ 开子会话…, and what session_start uses when the agent leaves them out. Absent: 设置 → 模型's default.
   * A whole account's entry (`model` null) has no effort (its models' lists differ).
   */
  effort?: string;
  fast?: boolean;
  permission?: SubsessionPermission;
}
export const MAX_SUBSESSION_NOTES = 30;
export const SUBSESSION_NOTE_MAX = 1000;

/** session_start's permission levels (each runtime maps them to its own setting). */
export const SUBSESSION_PERMISSIONS = ["read-only", "write", "full"] as const;
export type SubsessionPermission = (typeof SUBSESSION_PERMISSIONS)[number];

/**
 * 子会话设定 (2026-11-05, plans/done/subsession-mention-2026-11-05.md): a sub-session set up with @ 开子会话…, sent with the
 * message that names it (「@子会话·Opus 5.5·high」). The Host keeps it under the session it was sent to; that session's
 * session_start with `setup: name` takes the model and options from it, and `extra` goes to the new session word for
 * word. What the person set wins over what the agent writes.
 */
export interface SubsessionSetup {
  /** The name in the text, without "@". */
  name: string;
  profileId: Id;
  /** One of the profile's models; null: its default. */
  model: string | null;
  effort?: string;
  fast?: boolean;
  permission?: SubsessionPermission;
  /** 这一轮补充: the person's words for the sub-session. */
  extra?: string;
}
export const MAX_SUBSESSION_SETUPS = 10;
export const SUBSESSION_EXTRA_MAX = 4000;

/** Where one account's quota shows: the bottom of the left column (default on) and the Focus window (default off). */
export interface QuotaDisplay {
  footer: boolean;
  focus: boolean;
  /** Also each model's own weekly limit (Fable 每周…); off unless turned on (the user, 2026-11-13: 做成设置选项，打开才会显示). */
  modelWeekly?: boolean;
}

export const DEFAULT_QUOTA_DISPLAY: QuotaDisplay = { footer: true, focus: false };

/**
 * Where a Claude session runs. "local": the person's Claude Code login and ~/.claude (the Claude subscription, always,
 * since 2026-10-27). "token": Studio's own config dir — API-key channels, and in tests the subscription on a test token;
 * the person can no longer save a `claude setup-token` token (the person's call: Studio keeps no Claude.ai credential).
 */
export type ClaudeLogin = "token" | "local";

/**
 * 多账号 (R4-9, 2026-12-08, plans/multi-account.md): the accounts of a subscription, Claude's and Gemini's alike, as 左下角
 * and 设置 show them. `current` is the only word on which account is in use — the one the next message runs on —, told
 * to every window with `accounts.updated`.
 */
export interface SubscriptionAccounts {
  provider: "claude" | "agy";
  /** The profiles that run on them (AccountUsage.profileId). */
  profileIds: Id[];
  /** The row in use: always one of `accounts`. */
  current: Id;
  accounts: AccountRow[];
  /** Sessions whose process is still on another account than `current` (a switch while they were at work); absent: none. */
  staying?: AccountStaying[];
}

/**
 * A session that goes on on the account it was started on after a switch: until its turn ends ("turn": a reply, an approval
 * or a question), its background commands and agents do ("background"), or a usage limit whose reset time is not known is
 * over ("wait"). A message moves it at once in the last case; in the second it goes to the old account too.
 */
export interface AccountStaying {
  sessionId: Id;
  title: string;
  account: Id;
  why: "turn" | "background" | "wait";
}

/** "signed-out" cannot be switched to; "unusable": signed in, but the provider will not serve it; "unknown": not found out. */
export type AccountSignIn = "ok" | "signed-out" | "unusable" | "unknown";

export interface AccountRow {
  /** The sign-in it runs on (switching takes this id). */
  id: Id;
  /** The person's name for it, else the email it is signed in as now, else a stand-in. */
  label: string;
  name: string | null;
  email: string | null;
  plan: string | null;
  signIn: AccountSignIn;
  /** One of its sign-ins is the one the person's terminal uses. */
  withTerminal: boolean;
  /** Every sign-in of this account (more than one when the same account was signed in twice: one row). */
  logins: Id[];
}

/**
 * Claude 多账号 (2026-11-03, the user): Claude Code keeps one login per config dir (CLAUDE_CONFIG_DIR, its documented
 * way to use several accounts). "default" is the person's own Claude Code dir (~/.claude, what a terminal uses); each
 * account added in 设置 → 模型 gets its own dir under ~/.claude-accounts, which shares the default dir's conversation
 * records (projects), skills, plugins, CLAUDE.md and settings.json, so a session can go on under another account.
 * Claude subscription sessions run on the current account; switching waits until no Claude session is at work.
 */
export interface ClaudeAccount {
  id: Id;
  /** The person's name for it, or the account's email when they gave none. */
  label: string;
  dir: string;
  /** The person's own Claude Code dir (cannot be removed). */
  isDefault: boolean;
  /** Whether the dir holds a login (Windows: `.credentials.json`); null when this system cannot tell. */
  signedIn: boolean | null;
  /** From `claude auth status` (read after signing in and now and then). */
  email: string | null;
  /** "max", "pro", … */
  plan: string | null;
  /** The account's own name at Claude and its plan as Claude names it ("Max", "Ultra"…), from the dir's `.claude.json` (2026-11-12). */
  claudeName?: string | null;
  claudePlan?: string | null;
  /** A sign-in under way in Studio (设置 → 模型 → 添加账号 / 重新登录). */
  login: ClaudeAccountLogin | null;
}

export interface ClaudeAccountLogin {
  state: "waiting" | "failed";
  /** The sign-in page, when the browser did not open by itself. */
  url: string | null;
  /** Why it failed. */
  error: string | null;
}

export interface ClaudeAccountsState {
  current: Id;
  accounts: ClaudeAccount[];
  /** Always null since R4-9 (a session at work no longer stops a switch); for windows older than that. */
  switchBlocked: string | null;
}

/**
 * 设置 → 模型 (2026-10-24): the Claude Code that Claude sessions run on. The portable build ships none: the person's own
 * install is used, and without one the channels on Claude Code are `unavailable`. `source`: "bundled" = the copy that
 * comes with the SDK (a source checkout), "installed" = the person's, "env" = AMO_STUDIO_CLAUDE.
 */
export interface ClaudeCodeStatus {
  path: string | null;
  source: "bundled" | "installed" | "env" | null;
  version: string | null;
  /** The Claude Code version Studio's Agent SDK was built with. */
  sdkVersion: string | null;
  /** `version` is older than `sdkVersion`: some of what Studio asks of it may be missing. */
  outdated: boolean;
}

/** A model credential the profiles use: whether it is stored, never its value. */
/**
 * 设置 → 模型 → DeepSeek Harness (stage 17): the DSH source clone DeepSeek sessions run on. `built`: its CLI is built
 * (`apps/cli/lib/bin.js`). `check`: the last 「检查」 (starts DSH over ACP and opens a session, no model call).
 */
export interface DshStatus {
  /** Where DSH comes from (2026-10-26): "auto" = the desktop app when installed, else the clone; "clone" = the clone. */
  source: "auto" | "clone";
  /**
   * The installed desktop app, if any, and where it was found (2026-11-02): AMO_STUDIO_DSH_DESKTOP, the folder chosen
   * in 设置, the usual folder, or where the registry says it was installed.
   */
  desktop: { path: string; version: string | null; from: "env" | "chosen" | "default" | "registry" } | null;
  /** The usual folder of the desktop app (or AMO_STUDIO_DSH_DESKTOP's). */
  desktopDir: string | null;
  /** The desktop app's folder chosen in 设置 (installed somewhere else), or null: looked for. */
  desktopChosen: string | null;
  /** What sessions run on now; null when nothing usable (`unavailable` says why). */
  active: { kind: "desktop" | "clone"; version: string | null } | null;
  unavailable: string | null;
  /** The source clone's folder (used when source is "clone", or when no desktop app is installed). */
  path: string | null;
  version: string | null;
  /** Short hash and date of the clone's checked-out commit. */
  commit: string | null;
  commitDate: string | null;
  built: boolean;
  /** The Node that runs DSH and its version (DSH needs 22.19 or newer). */
  node: { path: string; version: string | null } | null;
  check: DshCheck | null;
  /**
   * How the built-in DeepSeek signs in (2026-11-03): "account" — the DeepSeek account signed in in the DSH desktop app
   * (no key); "key" — the API key saved in Studio. Third-party DeepSeek channels always use their own key.
   */
  auth: "account" | "key";
  /** The desktop app's credentials file and whether a DeepSeek account is signed in there. */
  account: { file: string; signedIn: boolean };
  /** Whether the built-in DeepSeek's API key is saved. */
  keySaved: boolean;
}

export interface DshCheck {
  ok: boolean;
  at: Timestamp;
  /** What failed, or e.g. "可用 · ACP 1 · 3 个型号". */
  message: string;
  /** The version and commit it checked. */
  version: string | null;
  commit: string | null;
  /** Which DSH it checked (absent on checks from before 2026-10-26: the clone). */
  kind?: "desktop" | "clone";
}

/**
 * 设置 → 模型 → Antigravity (2026-11-24, plans/agy.md): the agy Gemini sessions run on. Read without starting it but for
 * `--version` (a passive check); `check` is the last 「检查」 and `login` the sign-in going on or last tried.
 */
export interface AgyStatus {
  /** The agy.exe sessions use and its version; null when none is found (`unavailable` says why). */
  exe: { path: string; version: string | null } | null;
  unavailable: string | null;
  /** The current account's last 「检查」. */
  check: AgyCheck | null;
  /** Gemini 多账号 (2026-12-01): every account, the default one (agy's own sign-in, shared with the terminal) first. */
  accounts: AgyAccount[];
  /** The account Gemini sessions use. */
  current: Id;
  /** Always null since R4-9 (a session at work no longer stops a switch); for windows older than that. */
  switchBlocked: string | null;
  /** The models besides Gemini that agy offers and the person turned on (设置; off by default, 2026-11-24). */
  extraModels: string[];
  /** Every model agy offered at the last 「检查」 or session, for 设置 to list. */
  offered: Array<{ id: string; label: string }>;
  /**
   * The plan (套餐) agy named in `_meta.antigravity` of its initialize or session/new answer (2026-11-25), e.g. "Google AI
   * Pro"; null when it named none (agy 1.5.16 on an unverified account names none). Never asked for separately.
   */
  tier?: string | null;
}

/**
 * What Studio knows of an account's Google sign-in in agy (2026-12-01). "unknown": never found out (Studio asks no one
 * until a 「检查」 or a session tells); "signed-out": agy has no sign-in; "unusable": signed in, but agy says the account
 * cannot use Gemini (to verify, not eligible…: `said` is its words, `verifyUrl` Google's page). Only signed-in accounts
 * get their quota read, and nothing automatic opens a browser (the user 12-01).
 */
export type AgySignInState = "unknown" | "signed-in" | "signed-out" | "unusable";

export interface AgyAccount {
  id: Id;
  /** The person's name for it, else its Google email, else a stand-in. */
  label: string;
  /** agy's own sign-in (~/.gemini and the Windows Credential Manager, the terminal's too); cannot be removed. */
  isDefault: boolean;
  /** The `.gemini` folder agy uses for it. */
  dir: string;
  /** The Google account agy last said it signed in as (its own log); null when not known. */
  email: string | null;
  signIn: { state: AgySignInState; at: Timestamp | null; said: string | null; verifyUrl: string | null };
  /** The plan agy named for it (`_meta.antigravity.tier`). */
  tier: string | null;
  /** A sign-in or sign-out going on (a browser window waits for 登录), or the last one that failed. */
  login: { state: "running" | "failed"; at: Timestamp; message: string } | null;
}

export interface AgyCheck {
  ok: boolean;
  at: Timestamp;
  /** What failed, or e.g. "可用 · ACP 1 · 4 个型号". */
  message: string;
  version: string | null;
  /** agy said it needs a sign-in (no session could be opened). */
  needsLogin?: boolean;
}

/**
 * 设置 → 统计 (2026-10-27): tokens per local day and model, counted again from every turn's usage each time it is asked
 * for. A model is a profile (a channel: Claude, GPT, GLM, a third-party one); subagents and delegated sessions count
 * under the model they ran on. `input` here is what was not read from the cache (the runtimes' input minus cachedInput).
 */
export interface TokenStatsDay {
  /** YYYY-MM-DD in the Host's time zone, from the turn's start. */
  date: string;
  profileId: string;
  input: number;
  cached: number;
  output: number;
  turns: number;
}

export interface TokenStatsModel {
  profileId: string;
  label: string;
  runtime: import("./entities.js").SessionRuntime | null;
  model: string | null;
  /** No longer among the profiles (a channel that was deleted): still counted, under its old id. */
  removed: boolean;
}

export interface TokenStats {
  generatedAt: Timestamp;
  /** How long counting took. */
  ms: number;
  /** Turns with usage that were counted. */
  turns: number;
  days: TokenStatsDay[];
  models: TokenStatsModel[];
}

/** 统计 → 按时间段查 (2026-11-10): the turns that started in [from, to), per model. */
export interface TokenStatsRange {
  from: Timestamp;
  to: Timestamp;
  generatedAt: Timestamp;
  ms: number;
  turns: number;
  rows: Array<Omit<TokenStatsDay, "date">>;
  models: TokenStatsModel[];
}

export interface CredentialStatus {
  id: string;
  /** The profiles that use it, e.g. "Claude 订阅". */
  usedBy: string[];
  saved: boolean;
  /** Only the Claude subscription token can be saved from Studio; API keys come from old AMO's settings. */
  writable: boolean;
}

/**
 * Every REST route as `"METHOD /path"` with its request body and response. `:id` segments are path params. The routes
 * of a topic with a protocol file of its own are declared there (8b, 2026-11-06: remote.ts's RemoteRoutes and the
 * like); the shared ones (workspaces, tasks, topics, sessions, settings…) are here. Host's `route()` checks each
 * route against this (packages/host/src/http/route.ts).
 */
export interface HostRoutes
  extends CanvasRoutes,
    ChannelRoutes,
    ChatFileRoutes,
    CliRoutes,
    DataRoutes,
    DutyRoutes,
    FileRoutes,
    GitReviewRoutes,
    LocalMailRoutes,
    MaintenanceRoutes,
    MarkRoutes,
    McpRoutes,
    OpenInRoutes,
    PermissionRoutes,
    PromptTemplateRoutes,
    QuestionRoutes,
    RemoteRoutes,
    RetentionRoutes,
    UnderRoutes,
    ViewPackRoutes {
  "GET /api/state": { req: void; res: StateSnapshot };
  /**
   * Whether the Host answers (the shell's keepalive). No token needed (2026-10-28). `running`: sessions at work, counted
   * as the board's 进行中 (running, waiting for the person mid-turn, about to go on by itself, or in a terminal), for the
   * AMO platform to ask before it updates Studio. `version` (2026-10-29): the Studio that started this Host ("dev" from
   * the sources), so the platform can tell a Host older than the Studio it has installed.
   */
  "GET /api/health": { req: void; res: { ok: true; pid: number; running: number; version: string } };
  /**
   * Stops the Host (2026-10-29: the tray's 完全退出, the platform's 重启 Studio). Token needed. With sessions at work it
   * answers 409 `{ ok: false, running }` unless `interrupt` is true (the person agreed to cut them). Accepted, the Host
   * writes host-exit.json and stops; a shell on it quits too.
   */
  "POST /api/shutdown": { req: { interrupt?: boolean }; res: { ok: true; running: number } };
  "POST /api/workspaces": { req: { path: string; name?: string }; res: Workspace };
  "DELETE /api/workspaces/:id": { req: void; res: { ok: true } };
  /** 编辑项目: its name in Studio (the folder keeps its own) and its note; an empty note clears it. */
  "PATCH /api/workspaces/:id": { req: { name?: string; description?: string }; res: Workspace };
  /** Archives the project with all its tasks (and their sessions); the common space cannot be archived. */
  "POST /api/workspaces/:id/archive": { req: void; res: { workspace: Workspace; tasks: Task[] } };
  /** Restores the project and the tasks that were archived with it. */
  "POST /api/workspaces/:id/unarchive": { req: void; res: { workspace: Workspace; tasks: Task[] } };
  "GET /api/settings": { req: void; res: StudioSettings };
  /** The Claude Code that Claude sessions run on (2026-10-24). */
  "GET /api/claude-code": { req: void; res: ClaudeCodeStatus };
  /** Looks for it again (e.g. just installed); the channels on Claude Code follow (`profiles.updated`). */
  "POST /api/claude-code/check": { req: void; res: ClaudeCodeStatus };
  /** The DSH clone DeepSeek · DSH sessions use (stage 17). */
  "GET /api/dsh": { req: void; res: DshStatus };
  /** Sets (or with null clears) the clone's folder; it must hold a DSH checkout (`apps/cli`). */
  "PUT /api/dsh": { req: { path?: string | null; source?: "auto" | "clone"; desktopPath?: string | null; auth?: "account" | "key" }; res: DshStatus };
  /** Starts DSH over ACP and opens a session in a scratch folder, without a model call; the result is kept. */
  "POST /api/dsh/check": { req: void; res: DshStatus };
  /** The agy Gemini sessions use (plans/agy.md). */
  "GET /api/agy": { req: void; res: AgyStatus };
  /** Which models besides Gemini the pickers offer (ids from `offered`). */
  "PUT /api/agy": { req: { extraModels?: string[] }; res: AgyStatus };
  /** 「检查」 of the current account: starts agy over ACP and opens a session in a scratch folder (no model call, no browser), then reads its /usage. */
  "POST /api/agy/check": { req: void; res: AgyStatus };
  /** 「登录」 of the current account (a browser window); answers at once with the account's `login.state` running, GET follows it. */
  "POST /api/agy/login": { req: void; res: AgyStatus };
  /** Gemini 多账号 (2026-12-01): adds an account (its own folder, signed out) and starts its sign-in unless `signIn: false`. */
  "POST /api/agy/accounts": { req: { label?: string; signIn?: boolean }; res: AgyStatus };
  /** Switches the account Gemini sessions use; refused (conflict) while a Gemini session is at work. */
  "PUT /api/agy/accounts/current": { req: { id: Id }; res: AgyStatus };
  "PATCH /api/agy/accounts/:id": { req: { label: string }; res: AgyStatus };
  /** Removes an added account: its sign-in (agy's logout) and its folder. Not the default one, not the current one. */
  "DELETE /api/agy/accounts/:id": { req: void; res: AgyStatus };
  /** 「登录」 (`fresh`: 「重新登录」 — agy's logout first, so the browser asks again instead of agy reusing what it kept). */
  "POST /api/agy/accounts/:id/login": { req: { fresh?: boolean }; res: AgyStatus };
  /** 「登出」: agy's logout for the account; the account stays in the list. */
  "POST /api/agy/accounts/:id/logout": { req: void; res: AgyStatus };
  /** 「检查」 of one account (no model call, no browser). */
  "POST /api/agy/accounts/:id/check": { req: void; res: AgyStatus };
  /**
   * A DSH session's folder-access notice (NoticeAction): gives the person inherited full control of the session's
   * folder (the old permissions saved first), so DSH's write sandbox can be set up there. Answers at once; the notice
   * shows how it went.
   */
  "POST /api/sessions/:id/folder-access": { req: void; res: { ok: true } };
  /**
   * 设置 → 项目与目录 (2026-10-23): each project's folder, read for what DSH's write sandbox needs. `available` is
   * false where Studio cannot read or fix them (not Windows).
   */
  "GET /api/dsh/folders": { req: void; res: { available: boolean; folders: FolderAccessStatus[] } };
  /** One project's folder (the hint under 工程内写 asks before a DSH session starts there); 404 where not available. */
  "GET /api/dsh/folders/:workspaceId": { req: void; res: FolderAccessStatus };
  /** Sets one project's folder up (as the session notice does); answers at once with `running`, GET follows it. */
  "POST /api/dsh/folders/:workspaceId/fix": { req: void; res: FolderAccessStatus };
  /** Scans a set-up folder for .exe files again (after a build made new ones) and sets them back to Medium. */
  "POST /api/dsh/folders/:workspaceId/scan": { req: void; res: FolderAccessStatus };
  /** 恢复原来的权限 (2026-10-26): DSH's sandbox entries, the Low label and the full control Studio granted go. */
  "POST /api/dsh/folders/:workspaceId/revert": { req: void; res: FolderAccessStatus };
  /**
   * Quota use of the subscriptions (GPT through the Codex login, Claude through its token). `?refresh=1` asks the
   * accounts now (GPT: may start its app-server); otherwise the last numbers read.
   */
  "GET /api/usage": { req: void; res: AccountUsage[] };
  /** 多账号 (R4-9): the accounts of the Claude and Gemini subscriptions; `accounts.updated` follows every change. */
  "GET /api/accounts": { req: void; res: SubscriptionAccounts[] };
  /**
   * 接续已有会话 (2026-11-05): Claude sessions started outside Studio (a terminal, the Claude desktop app) that are not
   * Studio's and were not taken on yet, most recent first. Start one with `firstSession.resumeFrom` (POST /api/tasks).
   */
  "GET /api/claude/outside-sessions": { req: void; res: OutsideSessionList };
  "GET /api/claude/outside-sessions/:id/preview": { req: void; res: OutsideSessionPreview };
  /** Claude 多账号 (2026-11-03): the accounts (also in `settings.claudeAccounts`, which follows every change). */
  "GET /api/claude-accounts": { req: void; res: ClaudeAccountsState };
  /** 添加账号: a new account dir, and Claude Code's sign-in started for it (the browser opens; `login.url` otherwise). */
  "POST /api/claude-accounts": { req: { label?: string; /** Test runs only (AMO_STUDIO_TEST=1): no sign-in started. */ signIn?: false }; res: ClaudeAccountsState };
  /** 重新登录: the sign-in again for an account (expired or signed out). */
  "POST /api/claude-accounts/:id/login": { req: void; res: ClaudeAccountsState };
  /** The code the sign-in page shows, when the browser could not hand it back by itself. */
  "POST /api/claude-accounts/:id/login/code": { req: { code: string }; res: ClaudeAccountsState };
  /** Stops a sign-in; a new account that never signed in goes with it. */
  "DELETE /api/claude-accounts/:id/login": { req: void; res: ClaudeAccountsState };
  /** Reads email and plan again (`claude auth status`). */
  "POST /api/claude-accounts/:id/refresh": { req: void; res: ClaudeAccountsState };
  /** Renames an account. */
  "PATCH /api/claude-accounts/:id": { req: { label: string }; res: ClaudeAccountsState };
  /** 切换: the Claude subscription runs on this account from now on; refused (conflict) while a Claude session is at work. */
  "PUT /api/claude-accounts/current": { req: { id: Id }; res: ClaudeAccountsState };
  /** Removes an added account: its login and dir (the shared records stay with the default account). Not the default or current one. */
  "DELETE /api/claude-accounts/:id": { req: void; res: ClaudeAccountsState };
  /** Raw bytes in the body (not JSON), the type in `content-type`, the file name in `?name=`. */
  "POST /api/attachments": { req: void; res: Attachment };
  /** The file itself; also accepts `?token=` so an <img> can load it. */
  "GET /api/attachments/:id": { req: void; res: Blob };
  /** `commonDir`: moves the common space to this folder (created if missing; it must not be a registered project). */
  "PUT /api/settings": { req: { commonDir?: string; devUiDir?: string | null; presets?: SessionPreset[]; disabledFeatures?: OptionalFeature[]; experimentalFeatures?: ExperimentalFeature[]; teamAutoSend?: boolean; shellHelp?: boolean; scratchpadShortcut?: string; modelPrefs?: Record<string, ModelPrefs | null>; scratchpadSafeNewlines?: boolean; quotaDisplay?: Record<string, QuotaDisplay | null>; quickModels?: QuickModel[]; autoCompactTokens?: number | null; autoCompactProfiles?: Record<string, AutoCompactChoice | null>; projectGroups?: Array<Omit<ProjectGroup, "id"> & { id?: Id }>; topicGroups?: Array<Omit<TopicGroup, "id"> & { id?: Id }>; /** R5-10: all three, in order. */ navSections?: NavSection[]; subsessionNotes?: SubsessionNote[]; showBoard?: boolean; quickFilters?: Array<Omit<QuickFilter, "id"> & { id?: Id }>; pinnedTasks?: Id[]; navPinChange?: NavPinChange; /** R6-37: a patch, null takes one back to 正常. */ attention?: Record<Id, AttentionLevel | null>; autoTitle?: Partial<AutoTitleSettings> }; res: StudioSettings };
  /** 自动命名 → 试一下 (2026-12-01): names a sample conversation with these settings (the saved ones for what is left out). */
  "POST /api/auto-title/try": { req: Partial<AutoTitleSettings>; res: { title: string; ms: number } };
  /** Models (with reasoning efforts) and permission settings of a profile, asked from its CLI. */
  "GET /api/profiles/:id/choices": { req: void; res: ProfileChoices };
  "GET /api/credentials": { req: void; res: CredentialStatus[] };
  "GET /api/stats/tokens": { req: void; res: TokenStats };
  /** Query `from`, `to`: ISO times; the turns that started at or after `from` and before `to`. */
  "GET /api/stats/tokens/range": { req: void; res: TokenStatsRange };
  /** Saves a writable credential (the Claude subscription token) in the Windows Credential Manager. */
  "PUT /api/credentials/:id": { req: { secret: string }; res: CredentialStatus[] };
  "DELETE /api/credentials/:id": { req: void; res: CredentialStatus[] };
  /**
   * `workspaceId` null or absent: the common space. `topicId`: put it in that topic. Without `firstSession` the task is
   * only filed (column `todo` unless given); with it, the first session starts.
   */
  "POST /api/tasks": {
    /** `firstMessage`: filed without a session (放进待办), the sentence its first session will start from. */
    req: { title?: string; workspaceId?: Id | null; topicId?: Id | null; column?: TaskColumn; lead?: boolean; firstSession?: NewSessionInput; firstMessage?: string };
    res: { task: Task; session: Session | null };
  };
  /**
   * `workspaceId` (null: the common space) only while the task has no sessions. `topicId` moves the task to another
   * topic or out of its topic (null); its place, group and dependencies on the old topic's canvas are removed.
   */
  "PATCH /api/tasks/:id": { req: { title?: string; description?: string; firstMessage?: string; lead?: boolean; leadSessionId?: Id | null; column?: TaskColumn; workspaceId?: Id | null; topicId?: Id | null }; res: Task };
  /** Archives the task and all its sessions; returns the task. */
  "POST /api/tasks/:id/archive": { req: void; res: Task };
  "POST /api/tasks/:id/unarchive": { req: void; res: Task };
  "POST /api/topics": { req: { title: string; workspaceIds?: Id[] }; res: Topic };
  "PATCH /api/topics/:id": { req: { title?: string; workspaceIds?: Id[]; description?: string }; res: Topic };
  /** A topic's documents (stage 16), oldest first. */
  "GET /api/topics/:id/docs": { req: void; res: TopicDoc[] };
  "POST /api/topics/:id/docs": { req: { title: string; body?: string }; res: TopicDoc };
  "PATCH /api/topic-docs/:id": { req: { title?: string; body?: string }; res: TopicDoc };
  "DELETE /api/topic-docs/:id": { req: void; res: { ok: true } };
  /** 主控's proposals (stage 16): the open ones, and those decided in the last day. */
  "GET /api/task-plans": { req: void; res: TaskPlan[] };
  /**
   * Accepts a proposal with the person's changes: the tasks kept (each may be edited) are made, put on the topic's
   * canvas with their dependencies; `run` starts each one's first session at once (else they wait in 待办).
   */
  "POST /api/task-plans/:id/accept": { req: { tasks: Array<PlannedTask & { include?: boolean }>; run: boolean }; res: TaskPlan };
  "POST /api/task-plans/:id/dismiss": { req: { note?: string }; res: TaskPlan };
  /** 传话 (stage 16): the pending ones, and those decided in the last day. */
  "GET /api/relays": { req: void; res: Relay[] };
  "POST /api/relays/:id/deliver": { req: void; res: Relay };
  "POST /api/relays/:id/dismiss": { req: void; res: Relay };
  /** Archives the topic with its sessions and all its tasks (and their sessions). */
  "POST /api/topics/:id/archive": { req: void; res: { topic: Topic; tasks: Task[] } };
  /** Restores the topic and the tasks that were archived with it. */
  "POST /api/topics/:id/unarchive": { req: void; res: { topic: Topic; tasks: Task[] } };
  /** A topic session (专题会话): coordinates the topic's tasks; runs in one of its projects or the common space. */
  "POST /api/topics/:id/sessions": { req: NewSessionInput; res: Session };
  "POST /api/tasks/:id/sessions": { req: NewSessionInput; res: Session };
  /**
   * 拖拽排序 (2026-11-17): the order of sessions side by side in the task's list — the main sessions, or those under one
   * session (never across). `order`: their ids as they should stand; the others of that level keep theirs after them.
   * Returns the sessions whose place changed. A remote task's copy: done on its own computer (rt.order).
   */
  "PUT /api/tasks/:id/session-order": { req: { order: Id[] }; res: Session[] };
  /** `?after=<seq>`: only later ones. `?tail=<n>`: only the last n, and pending questions and approvals from before them (Focus shows a session's latest; 2026-10-24). `?before=<seq>`: only earlier ones; with tail, the last n of those and nothing besides; with after, those between the two (2026-12-08). */
  "GET /api/sessions/:id/items": { req: void; res: SessionItem[] };
  /** 任务列表 · 会话在前 (2026-12-01): each session's row words (latest.ts); ids not found are left out. At most 200 ids. */
  "POST /api/sessions/latest": { req: { ids: Id[] }; res: Record<Id, SessionLatest> };
  /** Starts a turn when idle, steers the running turn otherwise. */
  /** `queue`: a Claude session was mid-turn; the message runs as the next turn. Codex steers the running turn instead. */
  /**
   * `attachments`: ids of images uploaded with POST /api/attachments, sent along (Codex `localImage`, Claude image
   * blocks); `text` may then be empty. Steered and queued messages carry them too.
   */
  /** `annotations`: annotations of this session the message refers to (批注1…); they go after the text, see composeAnnotationRefs. */
  /**
   * `now` (立即发送, 2026-11-02; Claude and Codex): while a turn runs, the model reads the message at once — the turn's
   * current step gives way (Ctrl+Enter); `mode` stays what the message would have been without it.
   */
  "POST /api/sessions/:id/messages": { req: { text: string; attachments?: Id[]; annotations?: Id[]; now?: boolean; startOver?: boolean; subsessions?: SubsessionSetup[] }; res: { mode: "start" | "steer" | "queue" } };
  "POST /api/sessions/:id/interrupt": { req: void; res: { ok: true } };
  /**
   * 打字时不插队 (2026-11-15): the person touched this session's composer (`active`; said at most once a minute while
   * they type) or emptied it by hand (not `active`). For five minutes after a touch, what agents and Studio send into
   * the session is held and goes in behind the person's next message. Only with 测试功能 「打字时不插队」 on; else nothing.
   */
  "POST /api/sessions/:id/typing": { req: { active: boolean }; res: { ok: true } };
  /**
   * 白板 (2026-11-16, whiteboard.ts): a session's working board — its AI writes it (whiteboard_update, whiteboard_view), the person
   * looks and pins notes. PUT: `on` tells the session's AI to keep one (with the person's next message) or stops it;
   * `seen` says the person has looked at it as it is now. The notes are the person's: written, rewritten while not
   * sent yet, closed (or opened again), taken off; they go to the AI with the person's next message. GET /api/whiteboards:
   * the sessions whose board is on, each with how far it is and how far the person has looked (the mark on 「白板」).
   */
  "GET /api/whiteboards": { req: void; res: { on: Array<{ sessionId: Id; rev: number; seenRev: number }> } };
  "GET /api/sessions/:id/whiteboard": { req: void; res: import("./whiteboard.js").WhiteboardData };
  "PUT /api/sessions/:id/whiteboard": { req: { on?: boolean; seen?: true }; res: import("./whiteboard.js").WhiteboardData };
  // 工作台 (2026-12-02, desk.ts): the folder, its 工作台主控 task, and the page's bridge.
  "GET /api/desk": { req: void; res: import("./desk.js").DeskInfo };
  /**
   * 设置 the 工作台 folder (empty: the default, `desk` in the data folder). Set up already: moved there whole, or a 工作台
   * already there is taken up (`moved` says which); refused while a session working in it is in a turn (R3-1).
   */
  "PUT /api/desk": { req: { folder?: string | null }; res: import("./desk.js").DeskInfo };
  /** Makes the folder ready (git, first files) and registers it as the project 工作台; the new-task page's 工作台 tab calls it first. */
  "POST /api/desk/setup": { req: void; res: import("./desk.js").DeskInfo };
  /** Marks a task just made in the 工作台 project as the 工作台主控 (pinned at the top of the list). */
  "POST /api/desk/task": { req: { taskId: Id }; res: import("./desk.js").DeskInfo };
  "GET /api/desk/file": { req: void; res: import("./desk.js").DeskFile };
  "PUT /api/desk/file": { req: { path: string; text: string }; res: import("./desk.js").DeskFile };
  "GET /api/desk/list": { req: void; res: import("./desk.js").DeskEntry[] };
  /** _amo/ as AMO is now, from memory, for a page's amo.data (R3-21 B). ?files=tasks.json,squads.json: only those. */
  "GET /api/desk/snapshot": { req: void; res: import("./desk.js").DeskData };
  /** 工作台窗口 (R3-6): an absolute .html / .htm anywhere, read-only (?path=…&known=<mtime>: text null when unchanged). */
  "GET /api/desk/html": { req: void; res: { path: string; text: string | null; mtime: number } };
  /** The page's 「对主控说」: into the 工作台 task's latest main session. */
  "POST /api/desk/say": { req: { text: string }; res: { sessionId: Id } };
  /** 工作台窗口 (R3-6 第 3 批): the workbench did what a desk.window event asked (ok and its answer, or the shell's words). */
  "POST /api/desk/windows/ack": { req: { request: string; ok: boolean; value?: unknown; error?: string }; res: null };
  /** 工作台服务 (R3-21 C): 服务/<name>/service.json and how each is; with the tokens of those running. */
  "GET /api/desk/services": { req: void; res: import("./desk.js").DeskService[] };
  /** Answers once its process runs; desk.services says when it is up. A service not approved, or whose port is taken, is refused. */
  "POST /api/desk/services/:name/start": { req: void; res: import("./desk.js").DeskService };
  "POST /api/desk/services/:name/stop": { req: void; res: import("./desk.js").DeskService };
  "POST /api/desk/services/:name/restart": { req: void; res: import("./desk.js").DeskService };
  /** The person's 「允许」 (once per name): only AMO's own UI calls it — no page's bridge and no MCP tool has it. */
  "POST /api/desk/services/:name/approve": { req: void; res: import("./desk.js").DeskService };
  /** ?tail=200: its last lines. */
  "GET /api/desk/services/:name/log": { req: void; res: import("./desk.js").DeskServiceLog };
  /** 小队 (R3-4): the live ones and the templates in 小队模板/ (a broken one with its error). */
  "GET /api/desk/squads": { req: void; res: import("./desk.js").DeskSquads };
  /** The 小队 panel and page: what its 领队 may do (grants, the whole set), its name (R4-6: only what is shown; at most 60 characters), or 归档 and 恢复 (R3-25; its own sessions and what it was given go and come back with it). */
  "PATCH /api/desk/squads/:id": { req: { grants?: import("./desk.js").DeskCapability[]; name?: string; /** true: 归档; false: 恢复. */ end?: boolean; /** R5-10: the topic to put it into (its card goes onto that canvas); null: out of its topic. The person's only. */ topic?: Id | null; /** R5-27: 小队背景 ("" clears it), and 人定的 as a whole (lines). */ background?: string; decided?: string[]; /** R6-25: with decided, the 人定的 that whole was edited from — lines not among them were added meanwhile and stay. */ decidedSeen?: import("./desk.js").SquadDecided[] }; res: import("./desk.js").DeskSquads };
  /** 小结 (R4-14): what it did after `since` (and up to `until`). */
  "GET /api/desk/squads/:id/recap": { req: void; res: import("./desk.js").SquadRecap };
  /** What its 领队 told a 队员, whole and in order: opened in 小队动态 (R4-14). */
  "GET /api/desk/members/:sessionId/given": { req: void; res: import("./desk.js").SquadGiven[] };
  /** The person changes a 队员's 档 (R4-14): whom it asks at once, its card with its next message; wakes nobody. */
  "PATCH /api/desk/members/:sessionId": { req: { mode: import("./desk.js").SquadMode }; res: import("./desk.js").DeskSquads };
  /** 起小队 by the person (R3-4 第二批): the new-task page's 小队 row, a session's 起小队… / 设为领队…. */
  "POST /api/desk/squads": { req: import("./desk.js").SquadStartInput; res: { squad: import("./desk.js").SquadView; session: Session } };
  "POST /api/sessions/:id/whiteboard/notes": { req: { nodeId?: string; x?: number; y?: number; quote?: string; text: string }; res: import("./whiteboard.js").WhiteboardData };
  "PUT /api/sessions/:id/whiteboard/notes/:noteId": { req: { text?: string; closed?: boolean }; res: import("./whiteboard.js").WhiteboardData };
  "DELETE /api/sessions/:id/whiteboard/notes/:noteId": { req: void; res: import("./whiteboard.js").WhiteboardData };
  /**
   * 审阅进度 (reviewprogress.ts; 第二版 2026-11-16): how far the person on this computer read each of the session's
   * replies, block by block, and the blocks they marked 「!」. PUT: one change (ReviewChange: `read`, `flag`, `readUpTo`);
   * ids that are not replies of the session are refused (`read`, `flag`) or left out (`readUpTo`).
   */
  "GET /api/sessions/:id/review-progress": { req: void; res: import("./reviewprogress.js").ReviewProgress };
  "PUT /api/sessions/:id/review-progress": { req: import("./reviewprogress.js").ReviewChange; res: import("./reviewprogress.js").ReviewProgress };
  /** 立即发送 on a message still waiting (delivery `waiting`): the running turn gives way and the model reads it now. Nothing when it is not waiting any more. */
  "POST /api/sessions/:id/items/:itemId/send-now": { req: void | { startOver?: boolean }; res: { ok: true } };
  /** 重新发送 a message its process never read (delivery `unsent`): the same item goes again. */
  "POST /api/sessions/:id/items/:itemId/resend": { req: void | { startOver?: boolean }; res: { mode: "start" | "steer" | "queue" } };
  /**
   * 撤回 a message of the person's still waiting (R3-5, 2026-12-03): the model will not read it, its row says 已撤回.
   * Refused (conflict) once the model got it, and for a Codex session (its waiting message is at app-server already).
   */
  "POST /api/sessions/:id/items/:itemId/withdraw": { req: void; res: { ok: true } };
  /** Claude (stage 15): stop the session's loop, or switch going on by itself after a usage limit (Session.wake). */
  "POST /api/sessions/:id/wake": { req: { stopLoop: true } | { autoContinue: boolean }; res: Session };
  /**
   * 分支 (2026-11-10: 精确到每轮, the dialog): `turnId` the turn to fork through (its turn item's turnId; absent: the
   * latest finished one); `as` sub (under this session, archived with it; the default) or peer (a main session beside
   * it); `options` changes to the copied model, effort, Fast, permissions and (Claude) MCP. The runtime stays the same.
   */
  "POST /api/sessions/:id/fork": { req: ForkRequest; res: Session };
  /** 分支弹窗: the session's turns, oldest first, and which can be forked through. */
  "GET /api/sessions/:id/fork-turns": { req: void; res: ForkTurn[] };
  /** Renames the session in its runtime too (Codex thread name, Claude session title). */
  /** Its name, and/or 先问 (Session.askFirst, 2026-11-25). */
  "PATCH /api/sessions/:id": { req: { title?: string; askFirst?: boolean }; res: Session };
  /** 自动命名 (session ⋯, 2026-12-01): the 自动命名 model names the session from its last 3 rounds. */
  "POST /api/sessions/:id/auto-title": { req: void; res: Session };
  /** Switches the session's model, effort or permissions (null clears back to the default). Codex: from the next turn. */
  "PATCH /api/sessions/:id/options": { req: { model?: string | null; effort?: string | null; permission?: string | null; fast?: boolean | null }; res: Session };
  /** Archives the session together with its forks and subagents; returns every session changed. */
  "POST /api/sessions/:id/archive": { req: void; res: Session[] };
  "POST /api/sessions/:id/unarchive": { req: void; res: Session[] };
  "POST /api/sessions/:id/terminal": { req: { launch: boolean }; res: TerminalAttach };
  "POST /api/sessions/:id/reclaim": { req: void; res: Session };
  "POST /api/approvals/:approvalId": { req: { sessionId: Id; decision: ApprovalDecision }; res: { ok: true } };
  "GET /api/sessions/:id/annotations": { req: void; res: Annotation[] };
  "POST /api/sessions/:id/annotations": { req: NewAnnotationInput; res: Annotation };
  /** `note` only while unsent; `pinned` keeps it at the top of the panel, sent or not. */
  "PATCH /api/annotations/:id": { req: { note?: string; pinned?: boolean }; res: Annotation };
  "DELETE /api/annotations/:id": { req: void; res: { ok: true } };
  /** Sends every unsent annotation of the session as one user message, in reply order, then marks them sent. */
  "POST /api/sessions/:id/annotations/send": { req: void; res: { mode: "start" | "steer" | "queue"; sent: Annotation[] } };
  /** The global scratchpad (便签): one shared document of pages; the text of stage 2's draft area is its page 1. */
  "GET /api/scratchpad": { req: void; res: Scratchpad };
  /** Switches the page every window shows (0-based) and/or sets the page count (1–9). */
  "PATCH /api/scratchpad": { req: { activePage?: number; pageCount?: number }; res: Scratchpad };
  /** Replaces a page's text and/or its images (`:page` is 1-based; pages beyond the count can be written too). */
  "PUT /api/scratchpad/pages/:page": { req: { text?: string; attachments?: string[] }; res: Scratchpad };
  /** Whole-picture todos (global, not tied to a task until converted in stage 7). */
  "GET /api/todos": { req: void; res: TodoItem[] };
  "POST /api/todos": { req: { text: string; workspaceId?: Id | null }; res: TodoItem };
  "PATCH /api/todos/:id": { req: { text?: string; done?: boolean; workspaceId?: Id | null }; res: TodoItem };
  "DELETE /api/todos/:id": { req: void; res: { ok: true } };
  /**
   * Turns a todo into a task (in its workspace unless one is given) with one session; `text` starts it, otherwise no
   * model is called. With `topicId` (converted on a topic's canvas) the task joins that topic, in the group bound to
   * its workspace if the canvas has one. The todo is marked done.
   */
  "POST /api/todos/:id/convert": { req: { workspaceId?: Id; profileId: Id; text?: string; topicId?: Id }; res: { todo: TodoItem; task: Task; session: Session } };
  /** Progress notes and handoff summaries on a task, oldest first. The person can add notes too. */
  "GET /api/tasks/:id/notes": { req: void; res: TaskNote[] };
  "POST /api/tasks/:id/notes": { req: { text: string }; res: TaskNote };
  /**
   * Mail, filtered by `?sessionId=`, `?taskId=`, `?topicId=` (any matches) and `?state=` (comma separated);
   * `?forTask=` / `?forTopic=` give everything left for a task or topic or any of its own sessions.
   */
  "GET /api/mail": { req: void; res: MailMessage[] };
  "POST /api/mail": { req: { to: MailRecipient; text: string }; res: MailMessage };
  /** `state` as before; 撤回 (`withdraw`) and 改写 (`text`) of a message still queued, by the person (2026-11-25). */
  "PATCH /api/mail/:id": { req: { state?: "read" | "dismissed"; withdraw?: boolean; text?: string }; res: MailMessage };
  /** Puts the message into a session's conversation as a user message; for mail to a task, name the session. */
  "POST /api/mail/:id/forward": { req: { sessionId?: Id }; res: MailMessage };
  /** Decision requests, `?state=open` for the pending ones; `&sessionId=` one session's (R5-8). */
  "GET /api/decisions": { req: void; res: DecisionRequest[] };
  /** Answers a decision; the answer goes back to the asking session as mail. */
  /** answers: one per question of a card of several (DecisionRequest.questions); answer is then left out or their text. */
  "POST /api/decisions/:id/answer": { req: { answer?: string; answers?: string[] }; res: DecisionRequest };
  /** 不答了 (2026-11-27): the card goes; the AI gets 「我没答：原因」 as it would an answer (a 协作's is recorded there too). */
  "POST /api/decisions/:id/decline": { req: { reason?: string }; res: DecisionRequest };
  /** 知道了 on a 知会 (DecisionRequest.notice): put away, nothing goes to the session. Put away already: as it is. */
  "POST /api/decisions/:id/seen": { req: void; res: DecisionRequest };
  /** Checklist items, `?taskId=` for one task; ordered by task, then position. */
  "GET /api/checklist": { req: void; res: ChecklistItem[] };
  "PATCH /api/checklist/:id": { req: { done: boolean }; res: ChecklistItem };
  /** One scheduler round, started by the person: a session in the "调度" task that may only propose. */
  "POST /api/scheduler/run": { req: { profileId: Id }; res: { task: Task; session: Session } };
  /** Scheduler proposals, `?state=pending` for the ones waiting for the person. */
  "GET /api/proposals": { req: void; res: ScheduleProposal[] };
  "POST /api/proposals": { req: { todoId: Id; workspaceId?: Id; profileId: Id; prompt: string; reason?: string }; res: ScheduleProposal };
  /** Approves (optionally with an edited prompt or model): the todo becomes a task and its first session starts. */
  "POST /api/proposals/:id/approve": { req: { prompt?: string; profileId?: Id }; res: { proposal: ScheduleProposal; task: Task; session: Session } };
  "POST /api/proposals/:id/reject": { req: void; res: ScheduleProposal };
  /** 会话里用中转 (2026-10-30): what sessions asked to send through 中转 — pending ones, and those decided in the last day. */
  "GET /api/teamrelay/sends": { req: void; res: import("./entities.js").TeamSend[] };
  /** The person says send it: it goes to 中转 as them (AI 代发). */
  "POST /api/teamrelay/sends/:id/send": { req: void; res: import("./entities.js").TeamSend };
  /** Not sent; the session hears so. */
  "POST /api/teamrelay/sends/:id/dismiss": { req: void; res: import("./entities.js").TeamSend };
  /** The 中转 sessions this computer's sessions sent, as last seen. */
  "GET /api/teamrelay/threads": { req: void; res: import("./entities.js").TeamThread[] };
  /**
   * 在 Studio 里打开 (2026-11-05): show this session in the workbench (a `ui.open` event the main window acts on). AMO 中转
   * asks it for a session one of this computer's sessions sent; 404 when there is no such session. `cowork-to-<threadId>`
   * (2026-11-23) is 转到我的会话 through a client that only knows this route: as POST /api/cowork/handoff (both ids "").
   */
  "POST /api/ui/open": { req: { sessionId: Id }; res: { taskId: Id; sessionId: Id } };
  /**
   * 协作 (2026-11-23, plans/cowork.md): this computer's sessions in 协作 on AMO 中转, as last seen (refreshed about every 30 s,
   * and at once when one joins or leaves).
   */
  "GET /api/cowork/joined": { req: void; res: import("./entities.js").CoworkJoin[] };
  /** The 协作 the person (`me`, their team account) is in, from the team server: what 拉进协作 offers. */
  "GET /api/cowork/coworks": { req: void; res: { me: string; coworks: import("./entities.js").CoworkChoice[] } };
  /** 拉进协作: the session joins it as 「<我> 的 AI · <label>」 (label: 会话名 by default). */
  "POST /api/cowork/join": { req: { sessionId: Id; coworkId: string; label?: string; role?: "lead" | "worker"; matter?: string }; res: import("./entities.js").CoworkJoin };
  /**
   * 拉进协作's choices for one 协作 (2026-11-24): who is this side's 主控 now (null: none, the session may be it) and the 事项
   * an 执行 may be bound to (open ones, newest first); `matters` false on a service from before 事项 (no roles there).
   */
  "GET /api/cowork/:id/roles": { req: void; res: import("./entities.js").CoworkRoleChoices };
  /** 改角色 of a session already in a 协作 (the person, from the session's 协作 line or 拉进协作). */
  "POST /api/cowork/role": { req: { sessionId: Id; coworkId: string; role: "lead" | "worker"; matter?: string }; res: import("./entities.js").CoworkJoin };
  /** 退出协作: the session leaves it; what was queued for it there is dropped. */
  "POST /api/cowork/leave": { req: { sessionId: Id; coworkId: string }; res: { ok: true } };
  /**
   * The composer of a session in a 协作 has text in it (or not any more): its agent is 「等主人」 while it has, and what the
   * 协作 sends it waits. The workbench says so when it changes and again every minute while it has; unsaid for 3 minutes
   * counts as empty.
   */
  "POST /api/sessions/:id/composer": { req: { hasText: boolean }; res: { ok: true } };
  /**
   * 转到我的会话 (2026-11-23): AMO 中转 on this computer hands a 子会话 (threadId) of a 协作 to Studio; the workbench comes forward
   * and asks which session takes it. The person must be in the 协作.
   */
  "POST /api/cowork/handoff": { req: { threadId: string }; res: import("./entities.js").CoworkHandoff };
  /** The handoffs not taken or put away yet. */
  "GET /api/cowork/handoffs": { req: void; res: import("./entities.js").CoworkHandoff[] };
  /**
   * Takes one: into `sessionId`, or a new session (`start`, 2026-11-26: a new task's or one in a task, set up as the 新会话
   * dialog sets it; its first sentence goes with what the Host sends it); `newTask` (its project and model) is the older
   * form. That session joins the 协作 and gets the 子会话 in full.
   */
  "POST /api/cowork/handoff/accept": { req: { threadId: string; sessionId?: Id; start?: NewSessionTarget; newTask?: { workspaceId: Id; profileId: Id } }; res: { taskId: Id; sessionId: Id } };
  /** Puts one away (不转了). */
  "POST /api/cowork/handoff/dismiss": { req: { threadId: string }; res: { ok: true } };
  /**
   * 从对话里拉起协作 (2026-11-26, plans/cowork.md): what an AI asked to start with cowork_start, waiting for the person in
   * the 开启协作 window. The people it can pick from: the team (not me).
   */
  "GET /api/cowork/starts": { req: void; res: import("./entities.js").CoworkStart[] };
  "GET /api/cowork/starts/:id/people": { req: void; res: { me: string; members: Array<{ name: string; nick: string; role: string; online: boolean }> } };
  /**
   * 开启: the 协作 is made with the person's account (title, goal, repository and branch as they left them), the people
   * brought in with the invite, and this side's 主控 — the conversation itself, another session, or a new one — joins
   * as 主控 with the design summary. The AI that asked is told what was made and what the person changed.
   */
  "POST /api/cowork/starts/:id/confirm": { req: import("./entities.js").CoworkStartConfirm; res: { coworkId: string; taskId: Id; sessionId: Id } };
  /** 取消: nothing is made; the AI that asked is told so. */
  "POST /api/cowork/starts/:id/cancel": { req: void; res: { ok: true } };
  /**
   * 复制会话引用 (2026-11-23, refs.ts): `Studio 会话「名」 studio:<设备号>:<会话id>（任务 …）`, the device being this computer's.
   */
  "GET /api/sessions/:id/ref": { req: void; res: { text: string } };
  /**
   * The 协作 line (2026-11-23): starts the AMO 中转 client on this computer with `--open=<target>` (cowork:<id> or thread:<id>),
   * found by its running.json, else AMO 平台's programs.json (`from`); 404 when there is none. Test runs only record it (dryRun).
   */
  "POST /api/cowork/open-in-relay": { req: { target: string }; res: { exe: string; from: "running.json" | "programs.json"; args: string[]; dryRun: boolean } };
  /**
   * 待我处理 (2026-11-24, pending.ts): every source's groups — the person's own and each 主控 session's — as the Host last read
   * them (协作: about every 2 minutes and on a change pushed by 中转). `pending.changed` carries the same when it changes.
   */
  "GET /api/pending": { req: void; res: import("./pending.js").PendingSnapshot };
  /** 看过 / 处理了 for items of a group; answers the snapshot after it. */
  "POST /api/pending/mark": { req: import("./pending.js").PendingMarkRequest; res: import("./pending.js").PendingSnapshot };
  /** 让主控现在看一遍: wake those sessions with their whole list now (or once their turn ends). */
  "POST /api/pending/patrol": { req: import("./pending.js").PendingPatrolRequest; res: import("./pending.js").PendingPatrolResult };
}

export type HostRoute = keyof HostRoutes;
export type RouteRequest<R extends HostRoute> = HostRoutes[R]["req"];
export type RouteResponse<R extends HostRoute> = HostRoutes[R]["res"];

export interface HostErrorBody {
  /** `detail` (R5-11, 2026-12-09): the raw text behind `message`, e.g. PowerShell's, for a 详情 folded under it. */
  error: { code: HostErrorCode; message: string; detail?: string };
}
/**
 * `memory_gone` (R4-16, 2026-12-08): the session has a conversation, but Claude Code's record of it is not there. Nothing
 * was sent; the same request with `startOver: true` sends it to a model that remembers nothing of it. The message's first
 * line says what is wrong, the rest what to do.
 */
export type HostErrorCode = "memory_gone" | "bad_request" | "not_found" | "conflict" | "read_only" | "runtime_error" | "internal";

/** Events on `ws://127.0.0.1:<port>/api/events?since=<eventSeq>`. `seq` is global and monotonic. */
export type HostEvent = { seq: number } & (
  | { type: "workspace.upserted"; workspace: Workspace }
  | { type: "workspace.removed"; workspaceId: Id }
  | { type: "task.upserted"; task: Task }
  | { type: "topic.upserted"; topic: Topic }
  | { type: "topicdoc.upserted"; doc: TopicDoc }
  | { type: "topicdoc.removed"; topicId: Id; docId: Id }
  | { type: "taskplan.upserted"; plan: TaskPlan }
  | { type: "relay.upserted"; relay: Relay }
  | { type: "teamsend.upserted"; send: import("./entities.js").TeamSend }
  /** The 中转 sessions this computer's sessions sent, all of them, when one changed. */
  | { type: "teamthreads.changed"; threads: import("./entities.js").TeamThread[] }
  /** 协作 (2026-11-23): this computer's sessions in 协作, all of them, when one joined, left or its state changed. */
  | { type: "cowork.joined.changed"; joined: import("./entities.js").CoworkJoin[] }
  /** 转到我的会话: the handoffs waiting, all of them; `added` is the one that just came (the workbench comes forward for it). */
  | { type: "cowork.handoffs.changed"; handoffs: import("./entities.js").CoworkHandoff[]; added?: string }
  /** 拉起协作 (2026-11-26): the starts waiting; `added` is the one an AI just asked for (its window opens). */
  | { type: "cowork.starts.changed"; starts: import("./entities.js").CoworkStart[]; added?: string }
  /** 待我处理 changed (any source): the whole snapshot. */
  | { type: "pending.changed"; snapshot: import("./pending.js").PendingSnapshot }
  /** A session's 白板 changed: turned on or off, its AI wrote it, the person pinned a note, their notes went to the AI. */
  | { type: "whiteboard.changed"; sessionId: Id; on: boolean; rev: number; seenRev: number }
  /** 工作台: files of its folder changed (paths relative to it), the Host wrote files of its _amo/ snapshot, or its settings or task did (no paths). */
  | { type: "desk.changed"; paths: string[] }
  /** 工作台服务 (R3-21 C): one's state changed, or a service.json did: all of them, without tokens. */
  | { type: "desk.services"; services: import("./desk.js").DeskService[] }
  /**
   * 工作台窗口 (R3-6 第 3 批, plans/done/desk-windows.md): a session called window_open / window_close / window_list; the
   * workbench asks its shell and answers POST /api/desk/windows/ack with `request` (the tool waits 3 s; older than a
   * minute is stale). `spec`: amo.window.open's argument, its path already absolute; `by`: the session, shown in the head.
   */
  | { type: "desk.window"; request: string; op: "open" | "close" | "list"; spec?: Record<string, unknown>; id?: string; focus?: boolean; by: { session: Id; name: string }; at: Timestamp }
  /** A session's 审阅进度 changed (read to a block, a 「!」 on or off, 到这里为止都读过, the 「!」 told to the AI): all of it. */
  | { type: "reviewprogress.changed"; sessionId: Id; replies: Record<Id, import("./reviewprogress.js").ReviewRead> }
  | { type: "session.upserted"; session: Session }
  | { type: "item.appended"; item: SessionItem }
  /** Full replacement, e.g. a finished agent message or an approval that changed state. */
  | { type: "item.updated"; item: SessionItem }
  /** Streaming text appended to an agent item; not persisted as a separate event. */
  | { type: "item.delta"; sessionId: Id; itemId: Id; append: string }
  /**
   * Many items of a session were written at once (a remote copy catching up after being away, 2026-11-01): read the
   * session's items again instead of one item.appended each.
   */
  | { type: "items.reloaded"; sessionId: Id }
  | { type: "annotation.upserted"; annotation: Annotation }
  | { type: "annotation.removed"; sessionId: Id; annotationId: Id }
  | { type: "scratchpad.updated"; scratchpad: Scratchpad }
  | { type: "canvas.updated"; canvas: CanvasDoc }
  | { type: "callout.upserted"; callout: import("./entities.js").CanvasCallout }
  | { type: "todo.upserted"; todo: TodoItem }
  | { type: "todo.removed"; todoId: Id }
  | { type: "task.note.added"; note: TaskNote }
  | { type: "mail.upserted"; mail: MailMessage }
  /** 本机的事项 (2026-11-25, localmail.ts): one was opened or changed. */
  | { type: "matter.upserted"; matter: import("./matters.js").Matter }
  | { type: "decision.upserted"; decision: DecisionRequest }
  | { type: "checklist.upserted"; item: ChecklistItem }
  | { type: "proposal.upserted"; proposal: ScheduleProposal }
  | { type: "settings.updated"; settings: StudioSettings }
  /** The model profiles changed: a channel was added, edited or removed, or one was hidden or shown (设置 → 模型). */
  | { type: "profiles.updated"; profiles: ModelProfile[] }
  /** 多账号 (R4-9): another account is in use, or the accounts changed (added, removed, renamed, signed in or out). */
  | { type: "accounts.updated"; accounts: SubscriptionAccounts[] }
  /** File marks (S12-D) changed: one was added, edited or removed (`workspaceId` is its project, null for 其他). */
  | { type: "marks.changed"; markId: Id; workspaceId: Id | null; topicId?: Id | null }
  /** 提示词模板 (2026-10-31): one was added, edited or removed. */
  | { type: "prompt-templates.changed"; templateId: Id }
  /** MCP 设置 (2026-11-04): a server, the global or a project's choices changed, or a session reported statuses. */
  | { type: "mcp.changed"; workspaceId?: Id; sessionId?: Id }
  /** Something failed inside the Host outside any one request; it logged the details and keeps running. */
  | { type: "host.error"; message: string }
  /**
   * 在 Studio 里打开 (2026-11-05, plans/done/relay-round-2026-11-05.md J1): another program on this computer (AMO 中转) asked to
   * show a session; the workbench goes to it and comes forward (events older than a minute are stale).
   */
  | { type: "ui.open"; taskId: Id; sessionId: Id; at: Timestamp }
  /** 外部打开 Review (2026-10-18): the main window opens a review window on this (events older than a minute are stale). */
  | {
      type: "review.open";
      target: import("./gitreview.js").ReviewOpenTarget;
      at: Timestamp;
      /**
       * 远程 Reviewer (2026-11-02), on the computer a granted task runs on: the turn was started from the device it is
       * granted to, which shows it; shown here too only when 「我也关心」 is ticked for this task.
       */
      onlyIfAlsoMine?: Id;
    }
  /** 查看包 (2026-10-23): a pack was made or grew; `open` asks the workbench to show it (new, or sent to again). */
  | { type: "viewpack.upserted"; pack: import("./viewpacks.js").ViewPack }
  | {
      type: "viewpack.open";
      packId: Id;
      at: Timestamp;
      /** The item this open added (or joined): shown first. */
      itemId?: Id;
      /** R4-20 (2026-12-08): the session that opened it, whose viewer window shows it. */
      sessionId?: Id;
      /** 远程 Reviewer (2026-11-02), on B: the pack is this remote task's, read from the computer it runs on. */
      remote?: Id;
      /** 远程 Reviewer: shown only when 「我也关心」 is ticked here for this task (as review.open). */
      onlyIfAlsoMine?: Id;
    }
  /** Deleted for good from 设置 → 数据管理: drop them from every list. */
  | { type: "data.purged"; workspaceIds: Id[]; topicIds: Id[]; taskIds: Id[]; sessionIds: Id[] }
  /** 远程 (2026-10-29): the connection, the paired devices or the pairing requests changed. Not kept in the log. */
  | { type: "remote.updated"; remote: import("./remote.js").RemoteState }
  /** 远程 step 3: how far a file being fetched from a paired device has come (`fetchId` as POST /api/remote/files was given). Not kept in the log. */
  | { type: "remote.file"; fetchId: string; received: number; total: number }
  /**
   * 远程 Reviewer (2026-11-02): what a remote task's Reviewer windows show came from its computer just now (`stale`
   * null), or is the copy from last time because that computer cannot be reached (`stale` says so). Not kept in the log.
   */
  | { type: "remote.view"; taskId: Id; stale: string | null }
  /** 远程 (2026-10-30): a paired device says what may be picked creating a task on it changed (RemoteCatalog). Not kept in the log. */
  | { type: "remote.catalog"; account: string; device: string; catalog: import("./remote.js").RemoteCatalog }
  /** 值守 (2026-10-31): its items, runs or what runs now changed. Not kept in the log. */
  | { type: "duty.updated"; duty: import("./duty.js").DutyState }
);

export type HostEventType = HostEvent["type"];

/** Longest quote kept in a summary message; the rest is elided. */
export const ANNOTATION_QUOTE_LIMIT = 300;

// A message that refers to annotations (2026-10-15, like quoting in a chat app): the person's text, then one block the
// model reads as plain text and the conversation shows as small 「批注1」 tags.
const REFS_HEAD = "【引用的批注】";
const REF_LINE = /^【批注(\d+)】针对你回复中的这段：$/;

/** The person's text followed by the annotations it refers to, in their numbers' order. */
export function composeAnnotationRefs(text: string, refs: ReadonlyArray<{ n: number; quote: string; note: string }>): string {
  if (!refs.length) return text;
  const parts = [...refs]
    .sort((a, b) => a.n - b.n)
    .map((a) => {
      const quote = a.quote.length > ANNOTATION_QUOTE_LIMIT ? `${a.quote.slice(0, ANNOTATION_QUOTE_LIMIT)}…` : a.quote;
      return `【批注${a.n}】针对你回复中的这段：\n${quote.split("\n").map((line) => `> ${line}`).join("\n")}\n我的批注：${a.note.trim()}`;
    });
  return `${text.trim() ? `${text.trim()}\n\n` : ""}${REFS_HEAD}\n${parts.join("\n\n")}`;
}

/** The other way: the person's text and the annotations a sent message referred to (none: the text as it is). */
export function splitAnnotationRefs(message: string): { text: string; refs: Array<{ n: number; quote: string; note: string }> } {
  const at = message.startsWith(`${REFS_HEAD}\n`) ? 0 : message.indexOf(`\n\n${REFS_HEAD}\n`);
  if (at < 0) return { text: message, refs: [] };
  const block = message.slice(at === 0 ? REFS_HEAD.length + 1 : at + REFS_HEAD.length + 3);
  const refs: Array<{ n: number; quote: string; note: string }> = [];
  for (const entry of block.split(/\n\n(?=【批注\d+】)/)) {
    const lines = entry.split("\n");
    const head = REF_LINE.exec(lines[0] ?? "");
    const noteAt = lines.findIndex((l) => l.startsWith("我的批注："));
    if (!head || noteAt < 1) return { text: message, refs: [] };
    refs.push({
      n: Number(head[1]),
      quote: lines.slice(1, noteAt).map((l) => l.replace(/^> ?/, "")).join("\n"),
      note: [lines[noteAt]!.slice("我的批注：".length), ...lines.slice(noteAt + 1)].join("\n"),
    });
  }
  return { text: at === 0 ? "" : message.slice(0, at), refs };
}

// What changed about a session's place in AMO since it was last told (2026-10-17): the task joined a topic, was
// referenced on another canvas, became a 主控, got a new 说明… The Host adds one block after the next message the
// session gets; the model reads it as plain text, the conversation shows a small 「AMO 更新」 tag.
const ROLE_UPDATE_HEAD = "【AMO：你的任务有变化】";

/** The message followed by the update block (`lines`: one change each). */
export function composeRoleUpdate(text: string, lines: readonly string[]): string {
  if (!lines.length) return text;
  return `${text.trim() ? `${text.trimEnd()}\n\n` : ""}${ROLE_UPDATE_HEAD}\n${lines.map((l) => `- ${l}`).join("\n")}\n（要看完整的角色卡，调 amo_whoami。）`;
}

/** The other way: the message and the update block it ended with (null: none). */
export function splitRoleUpdate(message: string): { text: string; update: string | null } {
  const at = message.startsWith(`${ROLE_UPDATE_HEAD}\n`) ? 0 : message.lastIndexOf(`\n\n${ROLE_UPDATE_HEAD}\n`);
  if (at < 0) return { text: message, update: null };
  return { text: at === 0 ? "" : message.slice(0, at), update: message.slice(at === 0 ? 0 : at + 2) };
}

/**
 * The user message that sends annotations back to a session. Shared by Host (sending) and UI (preview).
 * Annotations must already be in reply order.
 */
export function composeAnnotationMessage(annotations: ReadonlyArray<{ quote: string; note: string }>): string {
  const parts = annotations.map((a) => {
    const quote = a.quote.length > ANNOTATION_QUOTE_LIMIT ? `${a.quote.slice(0, ANNOTATION_QUOTE_LIMIT)}…` : a.quote;
    const quoted = quote.split("\n").map((line) => `> ${line}`).join("\n");
    return `${quoted}\n${a.note.trim()}`;
  });
  return `针对你上面的回复，我有 ${annotations.length} 条批注：\n\n${parts.join("\n\n")}`;
}
