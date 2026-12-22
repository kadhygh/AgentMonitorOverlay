import { EventEmitter } from "node:events";
import type { HostErrorCode, HostEvent, Id, ModelProfile, Session, SessionItem, StateSnapshot, Task, Topic, Workspace } from "@amo-studio/protocol";
import { isCommon } from "@amo-studio/protocol";
import { type HostEventInput, type SessionItemInput, type Store } from "./store/store.js";
import type { SessionRuntimeApi } from "./runtime/runtime.js";
import type { CredentialReader, CredentialStore } from "./runtime/credentials.js";
import type { TerminalLauncher } from "./terminal/launcher.js";
import type { ChannelRegistry } from "./runtime/channels.js";
import type { DshRuntime } from "./runtime/dsh/dsh-runtime.js";
import { DshFeature } from "./features/dsh/service.js";
import type { AgyRuntime } from "./runtime/agy/agy-runtime.js";
import { AgyFeature } from "./features/agy/service.js";
import { ProjectsFeature } from "./features/projects/service.js";
import { ConfigFeature } from "./features/config/service.js";
import { ClaudeAccountsFeature } from "./features/claudeaccounts/service.js";
import type { ClaudeAccounts } from "./runtime/claude/accounts.js";
import { TasksFeature } from "./features/tasks/service.js";
import { TopicsFeature } from "./features/topics/service.js";
import { SessionsFeature } from "./features/sessions/service.js";
import { PlanningFeature } from "./features/planning/service.js";
import { CollabFeature } from "./features/collab/service.js";
import { CanvasFeature } from "./features/canvas/service.js";
import { ReviewFeature } from "./features/review/service.js";
import { PromptTemplatesFeature } from "./features/prompttemplates/service.js";
import { McpFeature } from "./features/mcp/service.js";
import { AttachmentsFeature } from "./features/attachments/service.js";
import { ScratchpadFeature } from "./features/scratchpad/service.js";
import { GitReviewFeature } from "./features/gitreview/service.js";
import { ViewPacksFeature } from "./features/viewpacks/service.js";
import { FilesFeature } from "./features/files/service.js";
import { OpenInFeature } from "./features/openin/service.js";
import { MarksFeature } from "./features/marks/service.js";
import { TopicDocsFeature } from "./features/topicdocs/service.js";
import { CanvasReviewFeature } from "./features/canvasreview/service.js";
import { TaskPlansFeature } from "./features/taskplans/service.js";
import { RelaysFeature } from "./features/relays/service.js";
import { TeamRelayFeature } from "./features/teamrelay/service.js";
import { IssuesFeature } from "./features/issues/service.js";
import { DutyFeature } from "./features/duty/service.js";
import { ReviewProgressFeature } from "./features/reviewprogress/service.js";
import { WhiteboardFeature } from "./features/whiteboard/service.js";
import { DeskFeature } from "./features/desk/service.js";
import { PendingFeature } from "./features/pending/service.js";
import { TitlesFeature } from "./features/titles/service.js";
import { PermissionsFeature } from "./features/permissions/service.js";
import { ReadonlyBatchFeature } from "./features/readonlybatch/service.js";
import { ChatFilesFeature } from "./features/chatfiles/service.js";
import { CliFeature } from "./features/cli/service.js";
import { DataFeature } from "./features/datamgmt/service.js";
import { RetentionFeature } from "./features/retention/service.js";
import { StatsFeature } from "./features/stats/service.js";
import { AccountsFeature } from "./features/accounts/service.js";
import { ChannelsFeature } from "./features/channels/service.js";
import { MaintenanceFeature } from "./features/maintenance/service.js";
import { RemoteFeature } from "./features/remote/service.js";
import { RemoteRuntime } from "./features/remote/runtime.js";
import { RuntimeRouter } from "./runtime/runtime.js";
import { TeamLink } from "./core/teamlink.js";
import type { Feature, FeatureName } from "./core/feature.js";
import { HostError, type HostServiceEvents } from "./core/shared.js";
import { step } from "./core/stalls.js";

// The composition root behind the Host API: the store, the runtimes and the event stream, the helpers every feature
// shares, and one object per feature (features/<name>/). HTTP routes and MCP tools call into the features.

export { HostError, PROPOSALS_PER_ROUND, TERMINAL_TOKEN_ENV, type HostServiceEvents } from "./core/shared.js";

export class HostService extends EventEmitter<HostServiceEvents> {
  /** Studio windows listening to the event socket (the HTTP server counts them): 外部打开 Review needs one. */
  liveWindows = 0;
  readonly projects: ProjectsFeature = new ProjectsFeature(this);
  readonly config: ConfigFeature = new ConfigFeature(this);
  /** Claude 多账号 (2026-11-03): the Claude subscription's accounts, signing in and switching. */
  readonly claudeAccounts: ClaudeAccountsFeature = new ClaudeAccountsFeature(this);
  /** 多账号 (R4-9): which account of the Claude and Gemini subscriptions is in use, told to every window. */
  readonly accounts: AccountsFeature = new AccountsFeature(this);
  readonly tasks: TasksFeature = new TasksFeature(this);
  readonly topics: TopicsFeature = new TopicsFeature(this);
  readonly sessions: SessionsFeature = new SessionsFeature(this);
  readonly planning: PlanningFeature = new PlanningFeature(this);
  readonly collab: CollabFeature = new CollabFeature(this);
  readonly canvases: CanvasFeature = new CanvasFeature(this);
  readonly canvasReview: CanvasReviewFeature = new CanvasReviewFeature(this);
  readonly review: ReviewFeature = new ReviewFeature(this);
  readonly promptTemplates: PromptTemplatesFeature = new PromptTemplatesFeature(this);
  /** MCP 设置 (2026-11-04): which MCP servers sessions get besides amo. */
  readonly mcp: McpFeature = new McpFeature(this);
  readonly attachments: AttachmentsFeature = new AttachmentsFeature(this);
  readonly scratchpad: ScratchpadFeature = new ScratchpadFeature(this);
  readonly gitReview: GitReviewFeature = new GitReviewFeature(this);
  readonly viewPacks: ViewPacksFeature = new ViewPacksFeature(this);
  readonly files: FilesFeature = new FilesFeature(this);
  readonly openIn: OpenInFeature = new OpenInFeature(this);
  readonly marks: MarksFeature = new MarksFeature(this);
  readonly topicDocs: TopicDocsFeature = new TopicDocsFeature(this);
  readonly taskPlans: TaskPlansFeature = new TaskPlansFeature(this);
  readonly relays: RelaysFeature = new RelaysFeature(this);
  readonly chatFiles: ChatFilesFeature = new ChatFilesFeature(this);
  readonly cli: CliFeature = new CliFeature(this);
  readonly data: DataFeature = new DataFeature(this);
  /** 保留时间 (R4-19): 自动归档, 自动删除, Claude's own days. */
  readonly retention: RetentionFeature = new RetentionFeature(this);
  readonly stats: StatsFeature = new StatsFeature(this);
  readonly channels: ChannelsFeature = new ChannelsFeature(this);
  readonly dsh: DshFeature = new DshFeature(this);
  readonly agy: AgyFeature = new AgyFeature(this);
  readonly maintenance: MaintenanceFeature = new MaintenanceFeature(this);
  /**
   * The AMO platform's login and this computer's device (2026-11-05, plans/host-structure.md 8a): 远程, 会话里用中转 and
   * the 问题页 speak to the team server through it. Started by host-process.ts (or by remote.start, in tests).
   */
  readonly teamLink = new TeamLink();
  readonly remote: RemoteFeature = new RemoteFeature(this);
  /** 会话里用中转 (2026-10-30): sessions ask people on the team through AMO 中转; replies come back into them. */
  readonly teamRelay: TeamRelayFeature = new TeamRelayFeature(this);
  readonly issues: IssuesFeature = new IssuesFeature(this);
  /** 值守 (2026-10-31): items that start a session, run a command or one of Studio's jobs at set times. */
  readonly duty: DutyFeature = new DutyFeature(this);
  /** 审阅进度 (2026-11-16): which of a session's replies the person has looked at, and which they marked 审过. */
  readonly reviewProgress: ReviewProgressFeature = new ReviewProgressFeature(this);
  /** 白板 (2026-11-16): a session's working board, written by its AI, annotated by the person. */
  readonly whiteboard: WhiteboardFeature = new WhiteboardFeature(this);
  readonly desk: DeskFeature = new DeskFeature(this);
  /** 待我处理 (2026-11-24): 协作's and this computer's own, gathered; the patrol that wakes 主控 for what is new. */
  readonly pending: PendingFeature = new PendingFeature(this);
  /** 自动命名 (2026-12-01): a weak model names sessions and tasks after their first turn, or from a session's ⋯. */
  readonly titles: TitlesFeature = new TitlesFeature(this);
  /** 审批规则 (R5-3, 2026-12-09): commands the person lets models run without asking. */
  readonly permissions: PermissionsFeature = new PermissionsFeature(this);
  readonly readonlyBatch: ReadonlyBatchFeature = new ReadonlyBatchFeature(this);
  /** The runtimes of this computer, plus "remote" for copies of tasks paired devices granted it (远程 step 2). */
  readonly runtime: SessionRuntimeApi;

  constructor(
    readonly store: Store,
    runtime: SessionRuntimeApi,
    readonly profiles: readonly ModelProfile[],
    readonly options: {
      launcher?: TerminalLauncher;
      credentials?: CredentialReader | CredentialStore;
      /** Where the common space lives when it is first made; default `common/` next to the database. */
      commonDir?: string;
      /** The person's Claude Code config dir (设置 → 模型 shows whether it holds a login); default theirs, ~/.claude. */
      localClaudeHome?: string;
      /** Studio's own Claude config dir (third-party channels run on it). */
      claudeHome?: string;
      /** The person's Claude Code config file (~/.claude.json, or in their CLAUDE_CONFIG_DIR): MCP 设置 reads their servers there. */
      claudeConfigFile?: string;
      /** The Codex home its app-servers run with (tests: a stand-in); default CODEX_HOME or ~/.codex. 设置 → 模型 reads GPT's address there. */
      codexHome?: string;
      /** Claude 多账号: the Claude runtime's accounts (one for the person's own dir when absent). */
      claudeAccounts?: ClaudeAccounts;
      /** The person's own model channels (设置 → 模型); `profiles` is its list. */
      channels?: ChannelRegistry;
      /** DeepSeek on a DSH clone (stage 17): 设置 → 模型 →「检查」 runs through it. */
      dsh?: DshRuntime;
      /** Gemini on Antigravity (2026-11-24): 设置 → 模型 →「检查」「登录 Google 账号」 run through it. */
      agy?: AgyRuntime;
      /** Restarts a Codex profile's app-server so it picks up a channel's new address or key; false while it is busy. */
      restartProfileServer?: (profileId: Id) => Promise<boolean>;
    } = {},
  ) {
    super();
    // Each feature that follows the Host's events listens once, for as long as the Host runs: their number grows with the
    // features, not with use. 审批规则 (R5-3, 2026-12-09) made it 11 and Node warned of a leak in the Host's log.
    this.setMaxListeners(30);
    // "remote" (copies of tasks paired devices granted this computer) is one more runtime of the router; a single runtime
    // (tests) gets a router around it first.
    const router = runtime instanceof RuntimeRouter ? runtime : RuntimeRouter.around(store, runtime);
    router.register("remote", new RemoteRuntime(() => this.remote.copies));
    this.runtime = router;
    router.on("event", (e) => this.emit("event", e));
    router.on("log", (line) => this.log(line));
    // A list of models found changed behind an answer (R6-41): the windows, and the paired devices' (RemoteGrants), ask again.
    router.on("models", () => this.publish({ type: "profiles.updated", profiles: this.allProfiles() }));
    this.config.watchClaudeAccounts();
    this.config.watchNavPins();
    this.agy.watch();
    this.accounts.watch();
    this.tasks.ensureStructure();
    // 本机的事项 (2026-11-25): before the inbox starts sending what the last Host left, so their receipts follow.
    this.collab.matters.watch();
    this.collab.watchPending();
    this.sessions.watchReports();
    this.collab.watchAnswers();
    this.remote.onDecision = (body) => this.collab.respondToDecision(body);
    this.remote.squadSource = { enabled: () => this.desk.enabled(), views: () => this.desk.squads.views() };
    this.desk.onTold = () => this.remote.squadsChanged();
    this.tasks.watchColumns();
    this.titles.watchFirstTurns();
    this.permissions.watch();
    this.duty.registerCheck(this.issues.dutyCheck());
    this.desk.watch();
    this.data.resume();
  }

  /** The common space: where tasks without a project, the scheduler and topic sessions without a project run. */
  commonWorkspace(): Workspace {
    const ws = this.store.listWorkspaces().find(isCommon);
    if (!ws) throw new HostError("internal", "the common space is missing");
    return ws;
  }

  snapshot(): StateSnapshot {
    return {
      workspaces: this.store.listWorkspaces(),
      topics: this.store.listTopics(),
      tasks: this.store.listTasks(),
      sessions: this.store.listSessions(),
      profiles: this.allProfiles(),
      ...(this.desk.enabled() ? { squads: this.desk.squads.views() } : {}),
      eventSeq: this.store.lastEventSeq(),
    };
  }

  /** Every profile the windows know: this computer's, and (hidden) the models of copies of remote tasks, for their names. */
  allProfiles(): ModelProfile[] {
    return [...this.profiles, ...this.remote.copyProfiles()];
  }

  optionalWorkspace(value: unknown): Id | null {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string" || !this.store.getWorkspace(value)) throw new HostError("bad_request", `workspace ${String(value)} not found`);
    return value;
  }

  /** A model the person can pick, by its id, name or model id (what an agent may say: amo_whoami lists them). */
  profileByRef(ref: string): ModelProfile {
    const low = ref.toLowerCase();
    const p = this.profiles.find((x) => !x.hidden && (x.id === ref || x.label.toLowerCase() === low || x.model?.toLowerCase() === low));
    if (!p) throw new HostError("bad_request", `model ${ref} not found; choose one of: ${this.profiles.filter((x) => !x.hidden).map((x) => x.label).join(", ")}`);
    return p;
  }

  requireProfile(id: Id): ModelProfile {
    const p = this.profiles.find((x) => x.id === id);
    if (!p) throw new HostError("bad_request", `unknown model profile ${id}`);
    return p;
  }

  requireWorkspace(id: Id): Workspace {
    const ws = this.store.getWorkspace(id);
    if (!ws) throw new HostError("not_found", `workspace ${id} not found`);
    return ws;
  }

  /** A project new work can go to: not archived. */
  requireLiveWorkspace(id: Id): Workspace {
    const ws = this.requireWorkspace(id);
    if (ws.archivedAt) throw new HostError("read_only", `project ${ws.name} is archived`);
    return ws;
  }

  requireTask(id: Id): Task {
    const t = this.store.getTask(id);
    if (!t) throw new HostError("not_found", `task ${id} not found`);
    return t;
  }

  requireTopic(id: Id): Topic {
    const t = this.store.getTopic(id);
    if (!t) throw new HostError("not_found", `topic ${id} not found`);
    return t;
  }

  requireLiveTopic(id: Id): Topic {
    const t = this.requireTopic(id);
    if (t.archivedAt) throw new HostError("read_only", `topic ${t.title} is archived`);
    return t;
  }

  requireSession(id: Id): Session {
    const s = this.store.getSession(id);
    if (!s) throw new HostError("not_found", `session ${id} not found`);
    return s;
  }

  /** A line for host.log (host-process writes them). */
  log(line: string): void {
    this.emit("log", line);
  }

  async wrap<T>(fn: () => Promise<T>, fallback: HostErrorCode = "runtime_error"): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof HostError) throw err;
      const e = err as { code?: string; message?: string };
      // Runtimes mark the errors that are the caller's (a command Studio refuses, a background command not found).
      const code: HostErrorCode = e.code === "read_only" || e.code === "bad_request" || e.code === "not_found" || e.code === "memory_gone" ? e.code : fallback;
      throw new HostError(code, e.message ?? String(err));
    }
  }

  publish(event: HostEventInput): HostEvent {
    const persisted = this.store.appendEvent(event);
    this.store.afterCommit(() => step(`event ${event.type}`, () => this.emit("event", persisted)));
    return persisted;
  }

  /** Studio's own row in a session, and its event, in one commit (R4-18). */
  appendItem(input: SessionItemInput): SessionItem {
    return this.store.transaction(() => {
      const item = this.store.appendItem(input);
      this.publish({ type: "item.appended", item });
      return item;
    });
  }

  replaceItem(next: SessionItem): SessionItem {
    return this.store.transaction(() => {
      const item = this.store.replaceItem(next);
      this.publish({ type: "item.updated", item });
      return item;
    });
  }

  /** A failure outside any request (bin.ts catches it and keeps running): the windows show it once. */
  reportError(err: unknown): void {
    const message = (err instanceof Error ? err.message : String(err)).split(/\r?\n/)[0]!.slice(0, 300);
    try {
      this.publish({ type: "host.error", message });
    } catch {
      // The store itself failed: the log has it.
    }
  }
}

// FeatureName (core/feature.ts) names exactly the features above: a new one must be added there so others can declare it.
type FeatureFields = { [K in keyof HostService]-?: HostService[K] extends Feature<never> ? K : never }[keyof HostService];
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const featureNamesListed: Same<FeatureFields, FeatureName> = true;
void featureNamesListed;
