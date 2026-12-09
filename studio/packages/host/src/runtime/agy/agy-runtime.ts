import { execFile, spawn as spawnChild } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { inTurn, titleFromText, type AccountStaying, type AccountUsage, type AgyAccount, type AgyCheck, type AgySignInState, type ApprovalDecision, type Attachment, type Id, type McpApply, type McpServerSpec, type ModelOption, type ModelProfile, type ProfileChoices, type Session, type SessionOptions, type UserDelivery, type Workspace, type MessageSender } from "@amo-studio/protocol";
import type { Store } from "../../store/store.js";
import { newId } from "../../store/store.js";
import { MCP_SESSION_HEADER, type McpIdentities } from "../../mcp/identity.js";
import { AMO_MCP_NAME } from "../../mcp/tools.js";
import { amoToolOf, otherServers } from "./amo-call.js";
import { AgentPlaces, agentOf, agyAsk, ownBrainFile, subagentFolder } from "./rule-ask.js";
import { realKey, remotePath } from "../../features/permissions/project.js";
import type { ApprovalRules } from "../../core/approval-rules.js";
import { PROMPTED_WRITE_TOOLS } from "../../mcp/names.js";
import { AGY_DEFAULT_PERMISSION, AGY_PERMISSIONS, agyPermissionMode } from "../choices.js";
import type { CliRecord } from "../../core/purging.js";
import { forgetAgyConversation } from "./forget.js";
import { RuntimeBase, STOP_GRACE_MS, STUDIO, type SendMode, type SendOptions, type SessionRuntimeApi } from "../runtime.js";
import { withDelivery } from "../items.js";
import { AcpConnection, AcpError } from "../acp.js";
import { AccountMoves, inUseText } from "../account-moves.js";
import { shellHelpEnv, withoutHostEnv } from "../agent-env.js";
import { acpServer, mcpFits, mcpSkippedNotice, type McpSkipped, type McpSource, type McpTransports } from "../mcp-launch.js";
import { rotateLog } from "../dsh/dsh-runtime.js";
import { AGY_ALLOW, AGY_CHECK_KEY, AGY_MODE_OPTION, AGY_MODEL_OPTION, AGY_OPTIONS_KEY, AGY_QUOTA_KEY, AGY_REJECT, AGY_THOUGHT_OPTION, AGY_TIER_KEY, AGY_USAGE_KEY, agyEnv, readAgyModels, readAgyQuota, readAgyTier, resolveAgy } from "./install.js";
import { AGY_DEFAULT_ACCOUNT, AgyAccounts, accountKey, type AgyHome } from "./accounts.js";
import { emailFromLogs, isSignInWarning, noBrowserDir, signInTrouble, withPathFirst, type AgySignInTrouble } from "./signin.js";
import { AgyTranscript, isWorkflowCall, type AcpUpdate } from "./transcript.js";
import { parseAgyUsage, parseAgyUsageJson, usageArgs, usageShown, quotaHit, quotaText, tierName, turnUsage, usageOrder, usedUpUntil, usageWindowLabel, type AcpTurnUsage, type AgyUsageReading } from "./usage.js";
import { AgyWake } from "./wake.js";
import { agyDecode, callsAfter, conversationDb, lastCall } from "./speed.js";
import { AgyWorkflowAgents } from "./workflow-agents.js";

// Gemini sessions on Google's Antigravity CLI over ACP (plans/agy.md, 2026-11-24). Each session runs its own
// `agy acp` in its workspace, as DSH's do; the sign-in is the person's own in agy (Studio never sees it). What was
// tried with a real agy (1.5.16, spikes/gemini/a00–a02): initialize, authenticate, session/new with MCP servers,
// set_config_option (model, thought_level, mode), set_mode, and session/load / resume / list in a new process. No turn
// ran (the Google account asked to be verified first), so the turn side follows ACP and t3code's agy driver: verify it
// with a real turn (plans/agy.md「回头要实测的」).
//
// What it does not do: fork (agy cannot roll its conversation back), question cards (ACP has none; decision_request
// instead), steering a running turn (a message sent meanwhile waits for the turn, as with DSH; 立即发送 cancels it).

export interface AgyRuntimeOptions {
  store: Store;
  /** 审批规则 (R5-3): asked before a command or a read goes to the person (core/approval-rules.ts). */
  approvalRules?: ApprovalRules;
  profiles: readonly ModelProfile[];
  /** Studio's agy folder: `logs/` (agy's stderr), `probe/` (「检查」's scratch folder). */
  dir: string;
  /** The AMO MCP's address and its agent token, once the Host listens. */
  mcp?: () => { url: string; token: string } | null;
  /** MCP 设置: the session's other MCP servers (Studio's and the person's that are on). */
  mcpServers?: McpSource;
  identities?: McpIdentities;
  /** AMO MCP 瘦身 (plans/mcp-size.md): the session's AMO tools are out of date in its process (asked while it is idle; true counts as tried). */
  amoToolsStale?: (sessionId: Id) => boolean;
  stopGraceMs?: number;
  /** Tests: the agent command instead of agy (a fake ACP agent); `version`: the agy it plays (default: the newest). */
  agent?: { command: string; args: readonly string[]; version?: string };
  /** Base environment for the agent processes (tests). */
  env?: NodeJS.ProcessEnv;
  /** Gemini 多账号 (2026-12-01): the accounts (default: agy's own, added ones under ~/.gemini-accounts). */
  accounts?: AgyAccounts;
  /** A session's process is closed after this long without a turn (it is resumed on the next message). */
  idleMs?: number;
  /** How often agy's files are read for a background workflow's agents (workflow-agents.ts; tests: shorter). */
  agentsPollMs?: number;
  now?: () => Date;
}

/** ACP's version Studio speaks (DSH's too). */
const ACP_VERSION = 1;

interface ConfigOption {
  id: string;
  name?: string;
  currentValue?: string;
  options?: Array<{ value?: string; name?: string; description?: string }>;
}

/** What agy offered last: its options and its model list (whose ids carry the thinking levels, `<model>-<level>`). */
interface Offered {
  configOptions: ConfigOption[];
  availableModels: Array<{ modelId: string; name?: string }>;
}

interface Waiting {
  approvalId: string;
  itemId: Id;
  options: Array<{ optionId: string; kind: string }>;
  answer(result: unknown): void;
}

interface QueuedMessage {
  itemId: Id;
  text: string;
  images: ImageBlock[];
}

interface ImageBlock {
  type: "image";
  mimeType: string;
  data: string;
}

interface Live {
  conn: AcpConnection;
  acpId: string;
  /** Gemini 多账号 (R4-9): the account the process was started on, and stays on. */
  account: Id;
  /** The process runs with --dangerously-skip-permissions (完全访问): a narrower permission needs a new process. */
  skip: boolean;
  /** Model, thinking level and mode last set on agy's session. */
  applied: { model?: string; effort?: string; mode?: string };
  inflight: boolean;
  queue: QueuedMessage[];
  killedOnStop?: boolean;
  images: boolean;
  transcript: AgyTranscript;
  waiting: Map<string, Waiting>;
  idleTimer: NodeJS.Timeout | null;
  mcpKey: string;
  /** The turn's speed (speed.ts): agy's conversation file and its last model call before the turn was sent. */
  calls?: { file: string; after: number };
}

/** A plain read of 左下角 asks agy again after this; 刷新 (the footer open, every 5 min) no sooner than USAGE_MIN_MS. */
const USAGE_EVERY_MS = 5 * 60_000;
const USAGE_MIN_MS = 60_000;
const USAGE_TIMEOUT_MS = 30_000;
/** A sub-agent with no record of where it runs (a workflow's agent) is not looked for again this long (subagentHome). */
const SUBAGENT_MISS_MS = 30_000;

export class AgyRuntime extends RuntimeBase implements SessionRuntimeApi {
  private readonly live = new Map<Id, Live>();
  private readonly starting = new Map<Id, Promise<Live>>();
  /** Processes being ended: their session's next one starts, and their account's folder goes, only after them. */
  private readonly releasing = new Map<Promise<void>, { sessionId: Id; account: Id }>();
  /** The processes a switch left on another account, until each can be ended (runtime/account-moves.ts). */
  private readonly moves: AccountMoves;
  private readonly mcpTold = new Map<Id, string>();
  /** `<conversation>:<agent>` → whether the sub-agent runs in its session's folder (subagentHome). */
  private readonly agentPlaces = new AgentPlaces(SUBAGENT_MISS_MS);
  private closing = false;
  /** What stops the `/usage` runs when the Host closes. */
  private readonly usageAbort = new AbortController();
  /** A used-up quota's wait and Studio's going on after the reset (wake.ts). */
  private readonly wake: AgyWake;
  /** Gemini 多账号: where each account's agy runs, and what Studio knows of its sign-in. */
  readonly accounts: AgyAccounts;
  /** Per account: the `/usage` run going on (one at a time each). */
  private readonly usageRuns = new Map<Id, Promise<AgyUsageReading>>();
  /** Turns whose speed is still to be read from agy's record (readSpeed). */
  private readonly speedTimers = new Set<NodeJS.Timeout>();
  private readonly twinsAsked = new Set<Id>();
  /** Per account: a 「检查」 going on (the passive one before a first /usage too). */
  private readonly checks = new Map<Id, Promise<AgyCheck>>();
  /** Gemini 子 agent (2026-12-01): the agents of agy's background workflows, read from agy's own files. */
  private readonly agents: AgyWorkflowAgents;

  constructor(private readonly options: AgyRuntimeOptions) {
    super(options.store, "agy", options.now, options.profiles);
    this.accounts = options.accounts ?? new AgyAccounts(options.store);
    this.wake = new AgyWake({
      store: this.store,
      now: () => this.now(),
      updateSession: (id, patch) => void this.updateSession(id, patch),
      notice: (id, message) => void this.appendItem(id, { type: "notice", level: "warning", message }, { method: "agy/wake" }),
      busy: (id) => !!this.live.get(id)?.inflight,
      send: (id, text) => this.sendMessage(id, text, [], { by: STUDIO }),
      log: (line) => this.emit("log", line),
    });
    this.moves = new AccountMoves({
      move: () => {
        for (const [id, live] of [...this.live]) if (this.offAccount(live) && !this.working(id, live)) void this.release(id);
      },
      staying: () => this.staying(),
      changed: () => this.accounts.changed(),
      log: (line) => this.emit("log", line),
    });
    // The sessions' records are in the default account's folder: an added account's are linked to it (accounts.ts).
    this.agents = new AgyWorkflowAgents({
      core: this.makeCore(),
      geminiDir: () => this.accounts.defaultGeminiDir,
      inTurn: (id) => !!this.live.get(id)?.inflight,
      turnRef: (id) => this.live.get(id)?.transcript.turnRef() ?? {},
      rowAdded: (id) => this.live.get(id)?.transcript.breakText(),
      ...(options.agentsPollMs ? { pollMs: options.agentsPollMs } : {}),
    });
    for (const s of this.store.listSessions()) {
      if (s.runtime !== "agy") continue;
      // The last Host stopped mid-turn: the turn is over (its process went with the Host).
      if (inTurn(s.status)) {
        this.settleLeftovers(s.id, { approvals: true });
        this.setStatus(s.id, "interrupted");
      }
      // A session waiting for its quota: Studio's timer again.
      if (s.wake?.limit && !s.archivedAt) this.wake.arm(s.id);
    }
  }

  // ---- operations -------------------------------------------------------------------------------------------------

  async startSession(input: { taskId: Id | null; topicId: Id | null; squadId?: Id; profileId: Id; workspace: Workspace; title?: string; text?: string; by?: MessageSender; options?: SessionOptions }): Promise<Session> {
    const profile = this.profile(input.profileId);
    const options = { ...(profile.model && !input.options?.model ? { model: profile.model } : {}), ...(input.options ?? {}) };
    // As DSH: the token stands for the session until it exists (McpIdentities.issue). Whether agy too lists AMO's tools
    // inside session/new is not verified (no Google account on the machine this was written on, 2026-11-26).
    const token = this.options.identities?.issue({ taskId: input.taskId, topicId: input.topicId, squadId: input.squadId, workspaceId: input.workspace.id, kind: "main", runtime: "agy", tools: options.tools });
    const { skip } = agyPermissionMode(options.permission);
    const account = this.accounts.currentId();
    const conn = this.spawn(input.workspace.path, skip, `new-${Date.now()}`, { home: this.accounts.currentHome() });
    const extra = this.extraMcp({ workspaceId: input.workspace.id, ...(options.mcp ? { mcp: options.mcp } : {}) });
    let session: Session;
    let image = false;
    let skipped: McpSkipped[] = [];
    try {
      const init = await this.initialize(conn);
      image = init.image;
      const fit = fitMcp(extra.specs, init.mcp);
      skipped = fit.skipped;
      const created = await conn.request<{ sessionId: string } & SessionSetup>("session/new", { cwd: input.workspace.path, mcpServers: [...this.mcpServers(token), ...fit.list] });
      this.remember(created);
      this.noteTier([created._meta, init.meta], false, account);
      if (this.signInState(account) !== "unusable") this.noteSignIn(account, "signed-in");
      session = this.createSession({
        taskId: input.taskId,
        topicId: input.topicId,
        ...(input.squadId ? { squadId: input.squadId } : {}),
        parentId: null,
        kind: "main",
        profileId: profile.id,
        workspaceId: input.workspace.id,
        title: input.title ?? "",
        runtimeRef: created.sessionId,
        options,
      });
    } catch (err) {
      conn.kill();
      throw this.explain(err, account);
    }
    if (token) this.options.identities!.bind(token, session.id);
    const live = this.adopt(session, conn, skip, image, account);
    live.mcpKey = extra.key;
    this.tellSkippedMcp(session.id, skipped);
    this.starting.set(session.id, Promise.resolve(live));
    await this.applyOptions(session.id, live).finally(() => this.starting.delete(session.id));
    if (input.text) await this.sendMessage(session.id, input.text, [], { by: input.by });
    return this.store.getSession(session.id)!;
  }

  async sendMessage(sessionId: Id, text: string, images: readonly Attachment[] = [], options: SendOptions = {}): Promise<{ mode: SendMode }> {
    const session = this.writable(sessionId);
    const blocks = imageBlocks(images);
    if (!session.title) this.updateSession(sessionId, { title: titleFromText(text) || "图片" });
    const shown = images.map((a) => ({ id: a.id, path: a.path }));
    return this.deliver(session, blocks, text, options, (mode, live, delivery) => {
      const item = { type: "user" as const, text, ...(shown.length ? { images: shown } : {}), ...(delivery ? { delivery } : {}), ...(options.by ? { by: options.by } : {}) };
      return this.appendItem(sessionId, item, mode === "queue" ? { method: "user/queued", ...live.transcript.turnRef() } : { method: "user" }).id;
    });
  }

  /** One message into the session's process: a turn starts, or it waits for the running one (`waiting`). */
  private async deliver(session: Session, blocks: ImageBlock[], text: string, options: SendOptions, item: (mode: SendMode, live: Live, delivery: UserDelivery | undefined) => Id): Promise<{ mode: SendMode }> {
    const sessionId = session.id;
    // AMO MCP 瘦身 (plans/mcp-size.md, 2026-11-26): an ACP agent lists AMO's tools when its process connects, and not
    // again (tried 11-25 with DSH): an idle process whose list is out of date is closed, and this message resumes the
    // session in a new one (session/resume), which lists them anew. A running turn keeps its own until the next. That
    // agy lists them anew on session/resume is not verified (no Google account on the machine, 2026-11-26).
    const was = this.live.get(sessionId);
    // 多账号 (R4-9): one on another account than the one in use is closed too, unless its background workflow still runs.
    if (was && !was.inflight && (this.options.amoToolsStale?.(sessionId) || (this.offAccount(was) && !this.working(sessionId, was)))) await this.release(sessionId);
    const live = await this.ensureLive(session);
    if (blocks.length && !live.images) throw Object.assign(new Error("agy 说这个会话不收图片，图片没有发出去"), { code: "bad_request" });
    if (live.inflight) {
      const itemId = item("queue", live, "waiting");
      live.queue.push({ itemId, text, images: blocks });
      if (options.now === true) await this.sendNow(sessionId, itemId);
      return { mode: "queue" };
    }
    item("start", live, undefined);
    await this.prompt(sessionId, live, text, blocks);
    return { mode: "start" };
  }

  /** An agent of a background workflow (kind "sub") runs inside agy's workflow: it takes no message of its own. */
  protected override writable(id: Id): Session {
    const s = super.writable(id);
    if (s.kind === "sub") throw Object.assign(new Error("Gemini 后台工作流里的 agent 不能单独接收消息，请在父会话里继续"), { code: "read_only" });
    return s;
  }

  /** 立即发送 on a waiting message: the turn is cancelled and the waiting messages go at once as the next turn. */
  async sendNow(sessionId: Id, itemId: Id): Promise<void> {
    this.writable(sessionId);
    const live = this.live.get(sessionId);
    if (!live?.inflight || !live.queue.some((q) => q.itemId === itemId)) return;
    for (const w of live.waiting.values()) this.settleWaiting(sessionId, live, w, "cancelled");
    live.conn.notify("session/cancel", { sessionId: live.acpId });
  }

  /**
   * 撤回 a waiting message (R3-5, 2026-12-03): Studio holds it until the turn ends (Gemini never saw it), so it only
   * leaves the queue. false: not in the queue any more — it went to Gemini with the next turn.
   */
  async withdraw(sessionId: Id, itemId: Id): Promise<boolean> {
    this.writable(sessionId);
    const live = this.live.get(sessionId);
    const at = live ? live.queue.findIndex((q) => q.itemId === itemId) : -1;
    if (!live || at < 0) return false;
    live.queue.splice(at, 1);
    this.updateItem(itemId, (it) => (it.type === "user" ? withDelivery(it, "withdrawn") : it));
    return true;
  }

  async resend(sessionId: Id, itemId: Id, images: readonly Attachment[] = [], options: SendOptions = {}): Promise<{ mode: SendMode }> {
    const session = this.writable(sessionId);
    const it = this.store.getItem(itemId);
    if (it?.type !== "user" || it.sessionId !== sessionId) throw Object.assign(new Error(`message ${itemId} not found`), { code: "not_found" });
    if (it.delivery !== "unsent" && it.delivery !== "held") return { mode: this.live.get(sessionId)?.inflight ? "queue" : "start" };
    return this.deliver(session, imageBlocks(images), it.text, options, (_mode, _live, delivery) => {
      this.updateItem(itemId, (x) => (x.type === "user" ? withDelivery(x, delivery) : x));
      return itemId;
    });
  }

  async choices(profileId: Id): Promise<ProfileChoices> {
    this.profile(profileId);
    let offered = this.offered();
    if (!offered) {
      await this.probe().catch(() => undefined);
      offered = this.offered();
    }
    const base = { profileId, permissions: AGY_PERMISSIONS, defaultPermission: AGY_DEFAULT_PERMISSION };
    return { ...base, models: offered ? agyModels(offered, readAgyModels(this.store)) : [], source: offered ? "cli" : "builtin" };
  }

  /**
   * Model, thinking level and mode go to agy before the next turn (the mode at once). 完全访问 is a flag of the process:
   * switching to or from it starts the process again between turns; meanwhile Studio says yes to what agy asks when
   * the session is on 完全访问 (the requests waiting included).
   */
  async setOptions(sessionId: Id, options: SessionOptions): Promise<Session> {
    const updated = this.updateSession(sessionId, { options });
    const live = this.live.get(sessionId);
    if (!live) return updated;
    const to = agyPermissionMode(options.permission);
    if (to.skip) for (const w of [...live.waiting.values()]) this.settleWaiting(sessionId, live, w, "allow");
    if (!live.inflight) {
      if (live.skip !== to.skip) await this.release(sessionId);
      else await this.applyOptions(sessionId, live).catch((err: unknown) => this.emit("log", `agy set options failed for ${sessionId}: ${String(err)}`));
    } else if (live.skip === to.skip && to.mode !== live.applied.mode) {
      await this.setMode(live, to.mode).catch((err: unknown) => this.emit("log", `agy set mode failed for ${sessionId}: ${String(err)}`));
    }
    return updated;
  }

  /**
   * 左下角's 额度 (2026-11-26, the user: 「gemini的额度追踪接上来吗」→「接着做」): agy's own `/usage` (usage.ts
   * parseAgyUsage) — Gemini's 5-hour and weekly windows, and Claude/GPT's once one of those models is turned on in 设置.
   * agy says nothing of its quota over ACP, so Studio runs agy's command (about 6 s, no model call); it still reads no
   * token of agy's and asks Google nothing itself (plans/agy.md「条款」). Read when never read (waited for), on 刷新 when
   * the last is a minute old (waited for), on a plain read when it is 5 minutes old (in the background: the last one now).
   * A used-up quota a turn ran into after the last reading wins (quotaHitUsage); without a reading it is all there is.
   *
   * Gemini 多账号 (2026-12-01): one entry per account when there are several, the current one first. Only a signed-in
   * account's quota is read (the user: 没登录就不需要查额度); one Studio never learnt about is checked first, passively
   * (the current one only); the others show what they are (没登录 / 用不了) instead.
   */
  async usage(profileId: Id, refresh = false): Promise<AccountUsage | AccountUsage[] | null> {
    const profile = this.options.profiles.find((p) => p.id === profileId && p.runtime === "agy");
    if (!profile) return null;
    const current = this.accounts.currentId();
    const order = this.accountOrder();
    if (refresh) this.confirmTwins();
    // The accounts side by side (2026-12-03): each is its own agy run of a few seconds; one after another, 刷新 with two
    // accounts waited for both in turn (and 左下角's other accounts with them).
    const entries = await Promise.all(
      order.map(async (id): Promise<AccountUsage | null> => {
        let reading = this.usageReading(id);
        if (!this.closing) {
          const state = this.signInState(id);
          if (state === "unknown" && id === current) {
            await this.check(id).catch(() => undefined);
            reading = this.usageReading(id);
          } else if (state === "signed-in") {
            const age = reading ? this.now().getTime() - Date.parse(reading.at) : Infinity;
            if (!(age < (refresh ? USAGE_MIN_MS : USAGE_EVERY_MS))) {
              const run = this.readUsage(id);
              if (!reading || refresh) reading = await run;
              else void run;
            }
          }
        }
        return this.usageOf(profile, id, reading);
      }),
    );
    return this.usageList(order, entries);
  }

  /** 远程额度: what was read last, without running agy. */
  cachedUsage(profileId: Id): AccountUsage | AccountUsage[] | null {
    const profile = this.options.profiles.find((p) => p.id === profileId && p.runtime === "agy");
    if (!profile) return null;
    const order = this.accountOrder();
    return this.usageList(order, order.map((id) => this.usageOf(profile, id, this.usageReading(id))));
  }

  /** The current account first, then the others in the order they were added. */
  private accountOrder(): Id[] {
    const current = this.accounts.currentId();
    return [current, ...this.accounts.ids().filter((x) => x !== current)];
  }

  /**
   * One account: its entry as before multi-account; several: each named (`account`), as Claude's, the one in use first.
   * `entries` are `ids`' in that order: a switch during the reading must not give an account another's numbers (R4-9).
   */
  private usageList(ids: readonly Id[], entries: ReadonlyArray<AccountUsage | null>): AccountUsage | AccountUsage[] | null {
    if (ids.length <= 1) return entries[0] ?? null;
    const current = this.accounts.currentId();
    const list = this.accounts.list(() => ({ tier: null }));
    const named = entries.flatMap((u, i) => {
      const a = list.find((x) => x.id === ids[i]);
      if (!u || !a) return [];
      return [{ ...u, account: { id: ids[i]!, label: a.label, current: ids[i] === current, email: a.email, plan: readAgyTier(this.store, accountKey(AGY_TIER_KEY, ids[i]!)) } }];
    });
    return [...named.filter((u) => u.account.current), ...named.filter((u) => !u.account.current)];
  }

  /** Two sign-ins that look like one Google account: agy is asked once each (「检查」, no browser) before they make one row. */
  private confirmTwins(): void {
    for (const id of this.accounts.unconfirmedTwins()) {
      if (this.closing || this.twinsAsked.has(id)) continue;
      this.twinsAsked.add(id);
      void this.check(id).catch(() => undefined);
    }
  }

  private usageOf(profile: ModelProfile, id: Id, reading: AgyUsageReading | null): AccountUsage | null {
    const blank = (note: string): AccountUsage => ({ profileId: profile.id, label: profile.label, windows: [], note, updatedAt: null });
    const state = this.signInState(id);
    const several = this.accounts.count() > 1;
    if (state === "signed-out") return blank("没有登录：到 设置 → 模型 → Antigravity 点「登录」");
    if (state === "unusable") return blank("这个 Google 账号现在用不了 Gemini：到 设置 → 模型 → Antigravity 看 agy 的原话，或换账号");
    if (state === "unknown") return several || id !== this.accounts.currentId() ? blank("不知道登录了没有：到 设置 → 模型 → Antigravity 点「检查」") : null;
    const hit = id === this.accounts.currentId() ? this.quotaHitUsage(profile) : null;
    if (hit && reading && hit.updatedAt && Date.parse(hit.updatedAt) > Date.parse(reading.at)) return hit;
    // Claude and GPT through agy: only once the person turned one of them on (2026-11-24: off by default).
    const others = readAgyModels(this.store).some((m) => !isGemini(m));
    // This reading failed but an earlier one worked (2026-12-03): its numbers, with when they are from and why not newer.
    const shown = usageShown(reading);
    const windows = (shown?.rows ?? []).filter((r) => r.group !== "other" || others).sort(usageOrder).map((r) => ({ label: usageWindowLabel(r), usedPercent: Math.max(0, Math.round(100 - r.remaining)), resetsAt: r.resetsAt }));
    if (shown && windows.length) return { profileId: profile.id, label: profile.label, windows, note: shown.note, updatedAt: shown.at };
    return hit ?? (several ? blank(reading?.error ? `额度没读到：${reading.error.slice(0, 120)}` : "额度还没读过") : null);
  }

  private usageReading(id: Id = this.accounts.currentId()): AgyUsageReading | null {
    try {
      const v = JSON.parse(this.store.getKv(accountKey(AGY_USAGE_KEY, id))?.value ?? "null") as AgyUsageReading | null;
      return v && typeof v.at === "string" ? { at: v.at, rows: Array.isArray(v.rows) ? v.rows : null, ...(v.error ? { error: v.error } : {}) } : null;
    } catch {
      return null;
    }
  }

  /**
   * Asks agy for the account's quota (one run at a time each) and keeps what it said; a failure is kept too, so it is not
   * run again at once, with the last numbers that were read. `agy usage --json` from agy 1.5.22 on, `agy -p /usage` before
   * (usage.ts usageArgs, 2026-12-03). It opens no browser (runPrint); a sign-in it asks for is told apart (afterUsageTrouble).
   */
  private readUsage(id: Id): Promise<AgyUsageReading> {
    const going = this.usageRuns.get(id);
    if (going) return going;
    const run = (async (): Promise<AgyUsageReading> => {
      const at = this.now().toISOString();
      const before = this.usageReading(id);
      const last = before?.rows ? { at: before.at, rows: before.rows } : before?.last;
      let reading: AgyUsageReading;
      let trouble: AgySignInTrouble | null = null;
      try {
        const answer = await this.runPrint(id, usageArgs(this.agyVersion()));
        trouble = answer.trouble;
        if (trouble) reading = { at, rows: null, error: trouble.said || trouble.kind };
        else {
          const rows = parseAgyUsageJson(answer.out) ?? parseAgyUsage(answer.out);
          reading = rows.length ? { at, rows } : { at, rows: null, error: usageError(answer.out) };
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        reading = { at, rows: null, error: message };
        trouble = signInTrouble(message);
      }
      if (!reading.rows && last) reading.last = last;
      // The Host closing: its store may be closed already.
      if (this.closing) return reading;
      if (reading.error) this.emit("log", `agy /usage gave no reading (${id}): ${reading.error.slice(0, 300)}`);
      this.store.setKv(accountKey(AGY_USAGE_KEY, id), JSON.stringify(reading));
      if (trouble) await this.afterUsageTrouble(id, trouble);
      else if (reading.rows) this.noteSignIn(id, "signed-in");
      return reading;
    })().finally(() => {
      if (this.usageRuns.get(id) === run) this.usageRuns.delete(id);
    });
    this.usageRuns.set(id, run);
    return run;
  }

  /** The agy that runs: its version, null for the tests' stand-in that plays none (usage.ts usageArgs). */
  private agyVersion(): string | null {
    if (this.options.agent) return this.options.agent.version ?? null;
    const r = resolveAgy(this.baseEnv());
    return "error" in r ? null : r.version;
  }

  /**
   * `/usage` asked to sign in. Not signed in, or signed in on an account agy will not serve (its print mode signs in again
   * when the account-eligibility check fails: inferred from its binary, plans/agy.md)? ACP tells without a browser: a
   * session opens → the account is the trouble.
   */
  private async afterUsageTrouble(id: Id, trouble: AgySignInTrouble): Promise<void> {
    if (trouble.kind === "unusable") return this.noteTrouble(id, trouble);
    try {
      await this.probe(id);
    } catch (err) {
      const t = signInTrouble(rawText(err));
      return this.noteTrouble(id, t ?? trouble);
    }
    this.noteTrouble(id, { kind: "unusable", said: `agy 存着这个账号的登录，读额度时却又要求登录：多半是这个 Google 账号要验证，或用不了 Gemini（agy：${trouble.said}）`, verifyUrl: null });
  }

  /**
   * `agy <args>` for the account, as Studio's automatic runs go: no browser can open (noBrowserDir first on PATH) and the
   * run is stopped at the first word of a sign-in (agy would wait 60 s for one), which comes back as `trouble`.
   */
  private runPrint(id: Id, args: string[]): Promise<{ out: string; trouble: AgySignInTrouble | null }> {
    let command: string;
    let full: string[];
    if (this.options.agent) {
      command = this.options.agent.command;
      full = [...this.options.agent.args, ...args];
    } else {
      const launch = resolveAgy(this.baseEnv());
      if ("error" in launch) return Promise.reject(new Error(launch.error));
      command = launch.path;
      full = args;
    }
    const cwd = join(this.options.dir, "probe");
    mkdirSync(cwd, { recursive: true });
    const home = this.accounts.home(id);
    const env = withPathFirst({ ...agyEnv({ ...shellHelpEnv(this.store), ...withoutHostEnv(this.baseEnv()) }), ...home.printEnv }, noBrowserDir(this.options.dir));
    return new Promise((resolve, reject) => {
      let out = "";
      let err = "";
      let settled = false;
      const child = spawnChild(command, full, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], signal: this.usageAbort.signal });
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const timer = setTimeout(() => {
        child.kill();
        finish(() => reject(new Error(`agy ${args.join(" ")} 没在 ${USAGE_TIMEOUT_MS / 1000} 秒内说完`)));
      }, USAGE_TIMEOUT_MS);
      const watch = () => {
        const t = signInTrouble(`${err}\n${out}`);
        if (!t) return;
        child.kill();
        finish(() => resolve({ out, trouble: t }));
      };
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (d: string) => {
        if (out.length < 1 << 20) out += d;
        watch();
      });
      child.stderr?.on("data", (d: string) => {
        if (err.length < 1 << 16) err += d;
        watch();
      });
      child.on("error", (e) => finish(() => reject(e)));
      child.on("close", (code) => finish(() => (code === 0 ? resolve({ out, trouble: null }) : reject(new Error(`${(out + "\n" + err).trim().split(/\r?\n/)[0] || `agy 退出码 ${code ?? "无"}`}`)))));
    });
  }

  /**
   * A used-up quota a turn ran into (事项 6) — used up, with the reset time when agy gave one — until that time passes or
   * a turn goes through again. The quota is a model's (ybf's agy, 11-25: "on this model"), so it shows only while that
   * model is in use: a live session's, or the one a new Gemini session gets; not when the model is not known. The current
   * account's (its sessions are the ones that run).
   */
  private quotaHitUsage(profile: ModelProfile): AccountUsage | null {
    const profileId = profile.id;
    const key = accountKey(AGY_QUOTA_KEY, this.accounts.currentId());
    const hit = readAgyQuota(this.store, key);
    if (!hit) return null;
    if (hit.resetsAt && Date.parse(hit.resetsAt) <= this.now().getTime()) {
      this.store.deleteKv(key);
      return null;
    }
    if (!hit.model || !this.modelsInUse(profile).has(hit.model)) return null;
    const name = agyOffered(this.offered()).find((m) => m.id === hit.model)?.label ?? hit.model;
    return { profileId, label: profile.label, windows: [{ label: `${name} 额度`, usedPercent: 100, resetsAt: hit.resetsAt }], note: hit.resetsAt ? null : `${name} 的额度用完了，agy 没说几点重置`, updatedAt: hit.at };
  }

  /** The model a session runs on: its own pick, else agy's current one. */
  private modelOf(session: Session | undefined): string | null {
    const offered = this.offered();
    return session?.options.model || (offered ? currentModel(offered) : undefined) || null;
  }

  /** The models in use: the live sessions' and the one a new session of `profile` gets. */
  private modelsInUse(profile: ModelProfile): Set<string> {
    const offered = this.offered();
    const out = new Set<string>();
    const fresh = profile.model || (offered ? currentModel(offered) : undefined);
    if (fresh) out.add(fresh);
    for (const id of this.live.keys()) {
      const m = this.modelOf(this.store.getSession(id));
      if (m) out.add(m);
    }
    return out;
  }

  async rename(sessionId: Id, title: string): Promise<Session> {
    this.requireSession(sessionId);
    return this.updateSession(sessionId, { title });
  }

  /** The conversation's 「恢复后自动继续」 switch on a used-up quota's wait (agy has no /loop: 停止 drops the wait). */
  async setWakeChoice(sessionId: Id, choice: { stopLoop?: boolean; autoContinue?: boolean }): Promise<Session> {
    this.requireSession(sessionId);
    return this.wake.setChoice(sessionId, choice);
  }

  async interrupt(sessionId: Id): Promise<void> {
    const live = this.live.get(sessionId);
    if (!live?.inflight) return;
    for (const w of live.waiting.values()) this.settleWaiting(sessionId, live, w, "cancelled");
    // agy ends the prompt itself after a cancel (t3code: cancelBehavior "wait-for-prompt").
    live.conn.notify("session/cancel", { sessionId: live.acpId });
    const grace = this.options.stopGraceMs ?? STOP_GRACE_MS;
    const turnId = live.transcript.turnRef().turnId;
    this.armStopGrace(sessionId, grace, () => this.live.get(sessionId) === live && live.inflight && live.transcript.turnRef().turnId === turnId, () => {
      live.killedOnStop = true;
      this.appendItem(sessionId, { type: "notice", level: "warning", message: `点了停止 ${Math.round(grace / 1000)} 秒后 agy 还没停下，Studio 关掉了它的进程。发一条消息即可接着对话。` }, { method: "agy/stop", ...live.transcript.turnRef() });
      live.conn.kill();
    }, "closing its process");
  }

  async fork(): Promise<Session> {
    throw Object.assign(new Error("Gemini 会话不能分支（agy 不能退回自己的对话）"), { code: "bad_request" });
  }

  async archive(sessionId: Id): Promise<Session[]> {
    const changed = this.archiveTree(sessionId);
    await this.putAway(changed);
    return changed;
  }

  async putAway(sessions: readonly Session[]): Promise<void> {
    for (const s of sessions) await this.release(s.id);
  }

  async unarchive(sessionId: Id): Promise<Session[]> {
    return this.unarchiveTree(sessionId);
  }

  async takeBack(): Promise<void> {}

  /** Its accounts share one folder of conversations, the default one's (accounts.ts). */
  async forget({ ref }: CliRecord): Promise<void> {
    const gemini = this.accounts.defaultGeminiDir;
    await forgetAgyConversation(gemini, ref, (args) => {
      const launch = this.options.agent ? { path: this.options.agent.command } : resolveAgy(this.baseEnv());
      if ("error" in launch) throw new Error(launch.error);
      const env = { ...agyEnv(withoutHostEnv(this.baseEnv())), USERPROFILE: dirname(gemini), HOME: dirname(gemini) };
      return promisify(execFile)(launch.path, [...(this.options.agent?.args ?? []), ...args], { env, windowsHide: true, timeout: 60_000 });
    });
  }

  async respondApproval(sessionId: Id, approvalId: string, decision: ApprovalDecision): Promise<void> {
    const live = this.live.get(sessionId);
    const w = live?.waiting.get(approvalId);
    if (!live || !w) throw new Error(`approval ${approvalId} is not pending`);
    this.settleWaiting(sessionId, live, w, decision === "accept" ? "allow" : "reject");
  }

  async answerQuestion(): Promise<void> {
    throw new Error("agy sessions ask no questions through Studio");
  }

  async attachInfo(): Promise<{ url: string; token: string; threadId: string }> {
    throw Object.assign(new Error("Gemini 会话不能在终端打开"), { code: "bad_request" });
  }

  setWriter(sessionId: Id, writer: Session["writer"]): Session {
    return this.updateSession(sessionId, { writer });
  }

  /**
   * 「检查」 of an account: starts agy, opens a session in a scratch folder and closes it (no model call), then reads its
   * `/usage` — together they tell signed in / signed out / signed in but the account cannot use Gemini, and the quota.
   * Neither opens a browser (the user 12-01: only 「登录」 does).
   */
  check(id: Id = this.accounts.currentId()): Promise<AgyCheck> {
    const going = this.checks.get(id);
    if (going) return going;
    const p = this.runCheck(id).finally(() => this.checks.delete(id));
    this.checks.set(id, p);
    return p;
  }

  private async runCheck(id: Id): Promise<AgyCheck> {
    const resolved = this.options.agent ? null : resolveAgy(this.baseEnv());
    const version = resolved && !("error" in resolved) ? resolved.version : null;
    const at = this.now().toISOString();
    const result = (ok: boolean, message: string, needsLogin = false): AgyCheck => {
      const c: AgyCheck = { ok, at, message, version, ...(needsLogin ? { needsLogin } : {}) };
      if (!this.closing && this.accounts.has(id)) this.store.setKv(accountKey(AGY_CHECK_KEY, id), JSON.stringify(c));
      return c;
    };
    if (resolved && "error" in resolved) return result(false, resolved.error);
    let probed: { protocolVersion: number; models: number };
    const since = Date.now();
    try {
      probed = await this.probe(id);
    } catch (err) {
      const t = signInTrouble(rawText(err));
      if (t) {
        this.noteTrouble(id, t);
        return result(false, t.kind === "signed-out" ? "agy 没有登录这个账号：点「登录」" : troubleText(t, this.accounts.labelOf(id)), t.kind === "signed-out");
      }
      return result(false, `不能用：${this.explain(err, id).message}`);
    }
    if (this.signInState(id) !== "unusable") this.noteSignIn(id, "signed-in");
    this.noteEmail(id, since);
    const reading = await this.readUsage(id);
    const state = this.signInState(id);
    if (state === "signed-out") return result(false, "agy 没有登录这个账号：点「登录」", true);
    if (state === "unusable") {
      const s = this.accounts.signIn(id);
      return result(false, troubleText({ kind: "unusable", said: s?.said ?? "", verifyUrl: s?.verifyUrl ?? null }, this.accounts.labelOf(id)));
    }
    return result(true, `可用 · ACP ${probed.protocolVersion} · ${probed.models} 个型号${reading.rows ? "" : `（额度没读到：${(reading.error ?? "").slice(0, 120)}）`}`);
  }

  /**
   * 「登录」: agy's own sign-in through ACP (`authenticate`, oauth-personal): agy opens the browser and waits for the person
   * (11-24: 12 s when the browser was already signed in to Google); up to 5 minutes. `fresh` (「重新登录」): agy's `logout`
   * first — otherwise agy answers at once with the sign-in it kept, even one Google will not serve (11-26), and the
   * browser never asks. A 「检查」 follows, which tells whether the account can use Gemini.
   */
  async login(id: Id = this.accounts.currentId(), fresh = false): Promise<void> {
    if (!this.accounts.has(id)) throw Object.assign(new Error(`没有这个 Gemini 账号：${id}`), { code: "not_found" });
    if (fresh) await this.freeAccount(id, "重新登录");
    const probe = join(this.options.dir, "probe");
    mkdirSync(probe, { recursive: true });
    const conn = this.spawn(probe, false, `login-${id}`, { home: this.accounts.home(id) });
    try {
      await this.initialize(conn);
      if (fresh) await conn.request("logout", {}, 60_000).catch((err: unknown) => this.emit("log", `agy logout before 重新登录 failed (${id}): ${String(err)}`));
      await conn.request("authenticate", { methodId: "oauth-personal" }, 5 * 60_000);
    } catch (err) {
      throw this.explain(err, id);
    } finally {
      await conn.close(5_000);
    }
    this.noteSignIn(id, "signed-in");
    await this.check(id).catch(() => undefined);
  }

  /** 「登出」: agy's own `logout` for the account (ACP, tried 12-01); the account stays in the list, signed out. */
  async logout(id: Id = this.accounts.currentId()): Promise<void> {
    if (!this.accounts.has(id)) throw Object.assign(new Error(`没有这个 Gemini 账号：${id}`), { code: "not_found" });
    await this.freeAccount(id, "登出");
    const probe = join(this.options.dir, "probe");
    mkdirSync(probe, { recursive: true });
    const conn = this.spawn(probe, false, `logout-${id}`, { home: this.accounts.home(id), noBrowser: true });
    try {
      await this.initialize(conn);
      await conn.request("logout", {}, 60_000);
    } catch (err) {
      throw this.explain(err, id);
    } finally {
      await conn.close(5_000);
    }
    for (const k of [AGY_USAGE_KEY, AGY_TIER_KEY, AGY_CHECK_KEY, AGY_QUOTA_KEY]) this.store.deleteKv(accountKey(k, id));
    // 12-01: the email stayed after a logout that worked, so 设置 and 左下角 still named the old Google account; the next
    // sign-in's 「检查」 reads it again from agy's log.
    this.accounts.setEmail(id, null);
    this.noteSignIn(id, "signed-out");
  }

  /** 添加账号: a folder of its own, signed out until 「登录」. */
  addAccount(label = ""): Id {
    return this.accounts.add(label);
  }

  /**
   * 切换: only by the person, never to a signed-out account; at once, whatever runs (R4-9, the user 2026-12-08). Idle
   * processes on the old account end (the next message resumes the session on the new one), those at work finish first.
   */
  async switchAccount(id: Id): Promise<void> {
    if (!this.accounts.has(id)) throw Object.assign(new Error(`没有这个 Gemini 账号：${id}`), { code: "not_found" });
    if (this.accounts.currentId() === id) return;
    if (this.signInState(id) === "signed-out") throw Object.assign(new Error(`账号「${this.accounts.labelOf(id)}」还没登录，先登录再切换`), { code: "conflict" });
    this.accounts.setCurrent(id);
    this.moves.look();
    const left = this.staying();
    this.emit("log", `agy account switched to ${id}${left.length ? `; still on another account: ${left.map((s) => `${s.sessionId} on ${s.account} (${s.why})`).join(", ")}` : ""}`);
    await Promise.all(this.releasing.keys());
  }

  /** 删除: an added account, not the current one — agy's logout for it (its sign-in), then its folder. */
  async removeAccount(id: Id): Promise<void> {
    if (!this.accounts.has(id)) throw Object.assign(new Error(`没有这个 Gemini 账号：${id}`), { code: "not_found" });
    if (id === AGY_DEFAULT_ACCOUNT) throw Object.assign(new Error("和终端共用的账号不能删除（可以登出）"), { code: "bad_request" });
    if (id === this.accounts.currentId()) throw Object.assign(new Error("正在使用的账号不能删除：先切换到别的账号"), { code: "conflict" });
    await this.freeAccount(id, "删除");
    // Another sign-in of the same Google account (R4-9): only the folder goes. Whether agy's logout ends the account's other
    // sign-ins too is not known, and the other one may be the terminal's.
    if (this.signInState(id) !== "signed-out" && !this.accounts.hasTwin(id)) await this.logout(id).catch((err: unknown) => this.emit("log", `agy logout of a removed account failed (${id}): ${String(err)}`));
    this.accounts.remove(id, [AGY_USAGE_KEY, AGY_TIER_KEY, AGY_CHECK_KEY, AGY_QUOTA_KEY]);
  }

  // ---- 多账号: switching while sessions run (R4-9, plans/multi-account.md) --------------------------------------------------

  private offAccount(live: Live): boolean {
    return live.account !== this.accounts.currentId();
  }

  /** A turn (what it asks the person too), a process coming up for one, or a background workflow's agents: ending the process would cut them off. */
  private working(sessionId: Id, live: Live): boolean {
    return live.inflight || this.starting.has(sessionId) || this.agents.busy(sessionId);
  }

  /** The sessions whose process is still on another account than the one in use. */
  staying(): AccountStaying[] {
    return [...this.live].flatMap(([id, live]) =>
      this.offAccount(live) && this.working(id, live) ? [{ sessionId: id, title: this.store.getSession(id)?.title ?? "", account: live.account, why: live.inflight || this.starting.has(id) ? ("turn" as const) : ("background" as const) }] : [],
    );
  }

  /** Why the account's sign-in cannot be taken away now (重新登录、登出、删除): sessions at work on it. */
  inUse(id: Id, what: string): string | null {
    return inUseText([...this.live].filter(([s, l]) => l.account === id && this.working(s, l)).length, what);
  }

  /** Ends the account's idle processes; refused while a session is at work on it. */
  private async freeAccount(id: Id, what: string): Promise<void> {
    const inUse = this.inUse(id, what);
    if (inUse) throw Object.assign(new Error(inUse), { code: "conflict" });
    for (const [s, live] of [...this.live]) if (live.account === id) void this.release(s);
    await Promise.all([...this.releasing].flatMap(([done, on]) => (on.account === id ? [done] : [])));
  }

  /** The accounts for 设置 (each with its plan). */
  accountList(): AgyAccount[] {
    return this.accounts.list((id) => ({ tier: readAgyTier(this.store, accountKey(AGY_TIER_KEY, id)) }));
  }

  signInState(id: Id = this.accounts.currentId()): AgySignInState {
    return this.accounts.signIn(id)?.state ?? "unknown";
  }

  private noteSignIn(id: Id, state: "signed-in" | "signed-out"): void {
    if (this.closing) return;
    const was = this.accounts.signIn(id);
    if (was?.state === state && !was.said) return;
    this.accounts.setSignIn(id, { state, at: this.now().toISOString() });
  }

  private noteTrouble(id: Id, t: AgySignInTrouble): void {
    if (this.closing) return;
    this.emit("log", `agy sign-in of ${id}: ${t.kind} (${t.said.slice(0, 200)})`);
    this.accounts.setSignIn(id, { state: t.kind, at: this.now().toISOString(), said: t.said || null, verifyUrl: t.verifyUrl });
  }

  /** The Google account agy says it signed in as (its own log; quietly nothing when it does not). */
  private noteEmail(id: Id, since: number): void {
    const dir = this.accounts.geminiDirOf(id);
    // Said by the agy that just ran (a second's slack for the file's time): who it is signed in as now.
    const now = emailFromLogs(dir, since - 1_000);
    const email = now ?? emailFromLogs(dir);
    if (now) this.accounts.confirmEmail(id, now);
    else if (email) this.accounts.setEmail(id, email);
  }

  /** Starts agy for the account and opens a session (no model call, no browser); keeps the models it offers. */
  private async probe(id: Id = this.accounts.currentId()): Promise<{ protocolVersion: number; models: number }> {
    const probe = join(this.options.dir, "probe");
    mkdirSync(probe, { recursive: true });
    let conn: AcpConnection | null = null;
    try {
      conn = this.spawn(probe, false, "check", { home: this.accounts.home(id), noBrowser: true });
      const init = await this.initialize(conn);
      const created = await conn.request<{ sessionId: string } & SessionSetup>("session/new", { cwd: probe, mcpServers: [] }, 60_000);
      this.remember(created);
      this.noteTier([created._meta, init.meta], true, id);
      await conn.request("session/close", { sessionId: created.sessionId }, 30_000).catch(() => undefined);
      const offered = this.offered();
      return { protocolVersion: init.protocolVersion, models: offered ? agyModels(offered, []).length : 0 };
    } finally {
      await conn?.close(5_000);
    }
  }

  async closeAll(): Promise<void> {
    this.closing = true;
    for (const t of this.speedTimers) clearTimeout(t);
    this.speedTimers.clear();
    this.wake.shutdown();
    this.moves.stop();
    this.agents.shutdown();
    this.usageAbort.abort();
    await Promise.all([...this.usageRuns.values(), ...this.checks.values()].map((p) => p.catch(() => undefined)));
    for (const id of [...this.live.keys()]) void this.release(id);
    await Promise.all(this.releasing.keys());
  }

  // ---- processes --------------------------------------------------------------------------------------------------

  /** Tests: the stand-in sessions run instead of agy (设置 shows it as the agy in use). */
  testAgent(): { command: string; args: readonly string[] } | null {
    return this.options.agent ?? null;
  }

  /** The environment agy starts from (the Host's, or a test's), before agyEnv. */
  baseEnv(): NodeJS.ProcessEnv {
    return this.options.env ?? process.env;
  }

  /**
   * An `agy acp` for `home`'s account (default: the current one): its `.gemini` by `--gemini-dir`, its sign-in in a file
   * (accounts.ts). `noBrowser`: Studio's own automatic runs (「检查」's probe, a logout), whose agy cannot open a page.
   */
  private spawn(cwd: string, skip: boolean, label: string, opts: { home?: AgyHome; noBrowser?: boolean } = {}): AcpConnection {
    const home = opts.home ?? this.accounts.currentHome();
    let env: NodeJS.ProcessEnv = { ...agyEnv({ ...shellHelpEnv(this.store), ...withoutHostEnv(this.baseEnv()) }), ...home.env };
    if (opts.noBrowser) env = withPathFirst(env, noBrowserDir(this.options.dir));
    let command: string;
    let args: string[];
    if (this.options.agent) {
      command = this.options.agent.command;
      args = [...this.options.agent.args];
    } else {
      const launch = resolveAgy(this.baseEnv());
      if ("error" in launch) throw Object.assign(new Error(launch.error), { code: "bad_request" });
      command = launch.path;
      args = ["acp"];
    }
    if (skip) args.push("--dangerously-skip-permissions");
    if (home.geminiDir) args.push("--gemini-dir", home.geminiDir);
    const logFile = join(this.options.dir, "logs", `${label}.log`);
    rotateLog(logFile);
    return new AcpConnection({ command, args, cwd, env, logFile, label: "agy" }, (method, params) => this.onRequest(method, params));
  }

  /**
   * ACP's handshake. `fs.writeTextFile: false` on purpose: t3code's notes say agy writes whole files instead of
   * editing when a client says it can write. agy 1.5.16 says nothing of MCP transports, yet took an HTTP server at
   * session/new (spikes/gemini/a02): HTTP is offered unless it says no.
   */
  private async initialize(conn: AcpConnection): Promise<{ protocolVersion: number; image: boolean; mcp: McpTransports; meta: unknown }> {
    const init = await conn.request<{ protocolVersion: number; agentCapabilities?: { promptCapabilities?: { image?: boolean }; mcpCapabilities?: { http?: boolean; sse?: boolean } }; _meta?: unknown }>(
      "initialize",
      { protocolVersion: ACP_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "amo-studio", title: "AMO Studio", version: "1" } },
      120_000,
    );
    if (init.protocolVersion !== ACP_VERSION) throw new Error(`agy 说的是 ACP ${init.protocolVersion}，Studio 只会 ACP ${ACP_VERSION}`);
    const mcp = init.agentCapabilities?.mcpCapabilities;
    return { protocolVersion: init.protocolVersion, image: init.agentCapabilities?.promptCapabilities?.image === true, mcp: { http: mcp?.http !== false, sse: mcp?.sse === true }, meta: init._meta };
  }

  /**
   * 设置's 套餐 (事项 6): the plan agy names in the answers it gives anyway (initialize, session/new, resume) — never
   * asked for. Kept when one names it; `clear` (a 「检查」, which sees both answers) drops one no answer named any more.
   */
  private noteTier(metas: unknown[], clear = false, id: Id = this.accounts.currentId()): void {
    const key = accountKey(AGY_TIER_KEY, id);
    const name = metas.map(tierName).find((x): x is string => !!x);
    if (name) {
      if (this.store.getKv(key)?.value !== name) this.store.setKv(key, name);
    } else if (clear && this.store.getKv(key)) this.store.deleteKv(key);
  }

  private ensureLive(session: Session): Promise<Live> {
    const existing = this.live.get(session.id);
    if (existing?.conn.alive) return Promise.resolve(existing);
    const pending = this.starting.get(session.id);
    if (pending) return pending;
    const p = (async () => {
      if (!session.runtimeRef) throw new Error(`session ${session.id} has no agy session`);
      const workspace = this.store.getWorkspace(session.workspaceId);
      if (!workspace) throw new Error(`workspace ${session.workspaceId} not found`);
      const { skip } = agyPermissionMode(session.options.permission);
      await Promise.all([...this.releasing].flatMap(([done, of]) => (of.sessionId === session.id ? [done] : [])));
      const account = this.accounts.currentId();
      const conn = this.spawn(workspace.path, skip, session.id, { home: this.accounts.currentHome() });
      let image = false;
      const extra = this.extraMcp(session.id);
      let skipped: McpSkipped[] = [];
      try {
        const init = await this.initialize(conn);
        image = init.image;
        const fit = fitMcp(extra.specs, init.mcp);
        skipped = fit.skipped;
        const token = this.options.identities?.tokenFor(session.id);
        const resumed = await conn.request<SessionSetup>("session/resume", { sessionId: session.runtimeRef, cwd: workspace.path, mcpServers: [...this.mcpServers(token), ...fit.list] });
        this.remember(resumed);
        this.noteTier([resumed?._meta, init.meta], false, account);
        if (this.signInState(account) !== "unusable") this.noteSignIn(account, "signed-in");
      } catch (err) {
        conn.kill();
        throw this.explain(err, account);
      }
      const live = this.adopt(session, conn, skip, image, account);
      live.mcpKey = extra.key;
      this.tellSkippedMcp(session.id, skipped);
      await this.applyOptions(session.id, live);
      return live;
    })().finally(() => this.starting.delete(session.id));
    this.starting.set(session.id, p);
    return p;
  }

  private adopt(session: Session, conn: AcpConnection, skip: boolean, images: boolean, account: Id): Live {
    const live: Live = { conn, acpId: session.runtimeRef!, account, skip, applied: {}, inflight: false, queue: [], images, transcript: new AgyTranscript(this.makeCore(), session.id, this.store.getWorkspace(session.workspaceId)?.path), waiting: new Map(), idleTimer: null, mcpKey: "" };
    this.live.set(session.id, live);
    conn.on("notification", (method, params) => {
      if (method !== "session/update") return;
      const p = params as { sessionId?: string; update?: AcpUpdate };
      if (p.sessionId !== live.acpId || !p.update) return;
      // Released (idle, archived, the Host closing): what agy still had on its stdout is read after the process exited,
      // and the Host closes the store right after closeAll — writing it threw from this listener (2026-11-24, an
      // unhandled "database is not open" when a test ended between agy's reply and its usage_update).
      if (this.closing || this.live.get(session.id) !== live) return;
      // agy replays a session's history on load: only what comes during a turn of Studio's is shown (Studio keeps the rest).
      if (!live.inflight) return;
      if (p.update.sessionUpdate === "current_mode_update" && p.update.currentModeId) live.applied.mode = p.update.currentModeId;
      live.transcript.update(p.update);
      if (p.update.sessionUpdate === "tool_call" && isWorkflowCall(p.update)) this.agents.watch(session.id, live.acpId);
    });
    conn.on("exit", (code) => {
      if (this.live.get(session.id) === live) this.live.delete(session.id);
      if (!this.closing) this.agents.ended(session.id);
      if (live.idleTimer) clearTimeout(live.idleTimer);
      if (!this.closing && live.inflight) this.emit("log", `agy process of ${session.id} exited mid-turn (${code})`);
    });
    this.armIdle(session.id, live);
    return live;
  }

  /** Ends the session's process (idle, archived, or for 完全访问 going on or off). */
  private release(sessionId: Id): Promise<void> {
    const live = this.live.get(sessionId);
    if (!live) return Promise.resolve();
    const done = this.end(sessionId, live).finally(() => this.releasing.delete(done));
    this.releasing.set(done, { sessionId, account: live.account });
    return done;
  }

  private async end(sessionId: Id, live: Live): Promise<void> {
    this.live.delete(sessionId);
    if (live.idleTimer) clearTimeout(live.idleTimer);
    if (!this.closing) this.agents.ended(sessionId);
    for (const w of live.waiting.values()) this.settleWaiting(sessionId, live, w, "cancelled");
    this.unsent(live);
    if (live.conn.alive) {
      await live.conn.request("session/close", { sessionId: live.acpId }, 15_000).catch(() => undefined);
      await live.conn.close();
    }
  }

  private armIdle(sessionId: Id, live: Live): void {
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = null;
    if (live.inflight) return;
    live.idleTimer = setTimeout(() => {
      if (!live.inflight && this.live.get(sessionId) === live) void this.release(sessionId);
    }, this.options.idleMs ?? 20 * 60_000);
    live.idleTimer.unref();
  }

  // ---- turns ------------------------------------------------------------------------------------------------------

  private async prompt(sessionId: Id, live: Live, text: string, images: readonly ImageBlock[] = [], sent: readonly Id[] = []): Promise<void> {
    live.inflight = true;
    live.killedOnStop = false;
    for (const id of sent) this.updateItem(id, (it) => (it.type === "user" ? withDelivery(it, undefined) : it));
    if (live.idleTimer) clearTimeout(live.idleTimer);
    await this.applyOptions(sessionId, live).catch((err: unknown) => this.emit("log", `agy set options failed for ${sessionId}: ${String(err)}`));
    this.wake.turnStarted(sessionId);
    // Where agy will record this turn's model calls, and how far it had got (speed.ts).
    const file = conversationDb(this.accounts.geminiDirOf(live.account), live.acpId);
    live.calls = { file, after: lastCall(file) };
    live.transcript.openTurn();
    this.setStatus(sessionId, "running");
    live.conn
      .request<PromptAnswer>("session/prompt", { sessionId: live.acpId, prompt: [...(text ? [{ type: "text", text }] : []), ...images] }, 0)
      .then(
        (r) => this.endTurn(sessionId, live, r?.stopReason ?? "end_turn", undefined, r),
        (err: unknown) => this.endTurn(sessionId, live, "error", this.explain(err, live.account).message, undefined, rawText(err)),
      )
      .catch((err: unknown) => this.emit("log", `agy turn end failed for ${sessionId}: ${String(err)}`));
  }

  /**
   * The turn's speed from agy's own record of its model calls (speed.ts, 2026-12-03), written on its row. agy may write
   * the last call a moment after the turn's answer: read again until the calls hold the output the answer counted (when
   * it counted any), at most for a few seconds; whatever is there then. No calls (agy wrote none, the file is not where
   * it was): no speed, as before.
   */
  private readSpeed(itemId: Id, calls: { file: string; after: number }, output: number | null): void {
    const tries = [300, 1_000, 2_500];
    const attempt = (n: number) => {
      const t = setTimeout(() => {
        this.speedTimers.delete(t);
        if (this.closing) return;
        const found = callsAfter(calls.file, calls.after);
        const enough = found.length > 0 && (output === null || found.reduce((s, c) => s + c.output, 0) >= output);
        if (!enough && n + 1 < tries.length) return attempt(n + 1);
        const decode = agyDecode(found);
        if (decode) this.updateItem(itemId, (it) => (it.type === "turn" && !it.decode ? { ...it, decode } : it));
      }, tries[n]! - (n ? tries[n - 1]! : 0));
      t.unref();
      this.speedTimers.add(t);
    };
    attempt(0);
  }

  private async endTurn(sessionId: Id, live: Live, stopReason: string, error?: string, answer?: PromptAnswer, failure?: string): Promise<void> {
    if (this.closing) return;
    if (error && live.killedOnStop) {
      stopReason = "cancelled";
      error = undefined;
    }
    for (const w of live.waiting.values()) this.settleWaiting(sessionId, live, w, "cancelled");
    // A used-up quota (事项 6): said as such instead of 「模型拒绝了这个请求」 or agy's raw error, kept for 左下角's 额度
    // until the reset time, and the session waits for the reset to go on by itself (wake.ts, 2026-12-01). How agy says it:
    // - agy 1.5.20 (this machine, 12-01, twice): one more agent_message_chunk "\n⚠ Individual quota reached. Please
    //   upgrade your subscription to increase your limits. Resets in 3h46m35s.\n", then {stopReason: "end_turn"}
    //   (transcript.ts holds the line back; usage.ts isQuotaWarning). Its delay counts from when the line came.
    // - a refusal or a failed prompt saying so (t3code's notes; ybf's agy, 11-25: "RESOURCE_EXHAUSTED (code 429): You
    //   have exhausted your capacity on this model. Your quota will reset after 4h24m40s." — that one was a tool's).
    // Only the turn's own end is read — never a tool's result: a tool hitting a quota is told to the model and the turn
    // goes on. A turn that went through clears it.
    const now = this.now();
    const warned = live.transcript.takeWarning();
    // A sign-in problem ending the turn (2026-12-01): the prompt's error, or agy's ⚠ line (as its quota line) saying the
    // account cannot use Gemini. Kept for the account and said with what to do; nothing signs in again by itself.
    const account = live.account;
    const signIn = error ? signInTrouble(failure ?? error) : warned && isSignInWarning(warned.text) ? signInTrouble(warned.text) : null;
    if (signIn) {
      this.noteTrouble(account, signIn);
      if (error) error = troubleText(signIn, this.accounts.labelOf(account));
    }
    const signInNote = signIn && !error ? troubleText(signIn, this.accounts.labelOf(account)) : undefined;
    const quota = signIn
      ? null
      : error
      ? quotaHit(failure ?? error, now)
      : stopReason === "refusal"
        ? quotaHit(`${JSON.stringify(answer ?? {})}\n${live.transcript.turnText()}`, now)
        : warned
          ? quotaHit(warned.text, warned.at)
          : null;
    if (warned && !quota && !signInNote) live.transcript.putBack(warned.text);
    let note: string | undefined = signInNote;
    let resetsAt: string | null = null;
    // agy's own words, for the log and the WakeBar's hover (before `error` becomes Studio's sentence).
    const said = quota ? (warned?.text ?? failure ?? error ?? live.transcript.turnText()).replace(/^\s*⚠\s*/, "").trim().slice(0, 500) : "";
    const model = quota ? (quota.model ?? this.modelOf(this.store.getSession(sessionId))) : null;
    if (quota) {
      this.emit("log", `agy quota used up in ${sessionId}: ${said}`);
      // Whose quota: the model the text names, else the one this turn ran on (the turn itself stopped on it). No time in
      // the words: when /usage last read that model's group at 0 %.
      resetsAt = quota.resetsAt ?? usedUpUntil(this.usageReading(account)?.rows, model && !isGemini(model) ? "other" : "gemini", now);
      const hit = { ...quota, resetsAt };
      this.store.setKv(accountKey(AGY_QUOTA_KEY, account), JSON.stringify({ at: now.toISOString(), resetsAt, model }));
      if (error) error = quotaText(hit, now);
      else note = warned ? `${quotaText(hit, now)}（agy：${warned.text.replace(/^\s*⚠\s*/, "").trim()}）` : quotaText(hit, now);
    } else if (!error && !signIn && stopReason === "end_turn") {
      if (this.store.getKv(accountKey(AGY_QUOTA_KEY, account))) this.store.deleteKv(accountKey(AGY_QUOTA_KEY, account));
      // A turn went through: the account works (a verification done in the browser meanwhile shows here).
      if (this.signInState(account) !== "signed-in") this.noteSignIn(account, "signed-in");
    }
    const turnItem = live.transcript.turnItemId();
    live.transcript.closeTurn(stopReason, error, { ...(answer?.usage ? { usage: answer.usage } : {}), ...(note ? { note } : {}) });
    if (turnItem && live.calls) this.readSpeed(turnItem, live.calls, turnUsage(answer?.usage)?.output ?? null);
    live.calls = undefined;
    live.inflight = false;
    // What the workflow's agents did up to the turn's end, before the turn's 「子 agent +N」 is read.
    this.agents.poll(sessionId);
    if (quota) this.wake.limitHit(sessionId, resetsAt, said);
    if (error) {
      this.unsent(live);
      this.appendItem(sessionId, { type: "error", message: error }, { method: "session/prompt" });
      this.setStatus(sessionId, "error");
      this.armIdle(sessionId, live);
      if (this.offAccount(live)) this.moves.look();
      return;
    }
    // 完全访问 switched, the MCP servers changed or the person switched accounts during the turn: the process starts
    // again for what waits.
    const session = this.store.getSession(sessionId);
    if (session && (live.skip !== agyPermissionMode(session.options.permission).skip || this.mcpChanged(sessionId, live) || (this.offAccount(live) && !this.agents.busy(sessionId))) && this.live.get(sessionId) === live) {
      const queued = live.queue.splice(0);
      await this.release(sessionId);
      if (!queued.length) {
        // A message sent while the process ended has started the next turn already.
        if (!this.live.get(sessionId)?.inflight) this.setStatus(sessionId, "idle");
        return this.moves.look();
      }
      try {
        const fresh = await this.ensureLive(session);
        fresh.queue.push(...queued);
        this.moves.look();
        if (fresh.inflight) return;
        const next = takeQueue(fresh)!;
        await this.prompt(sessionId, fresh, next.text, next.images, next.items);
      } catch (err) {
        for (const q of queued) this.updateItem(q.itemId, (it) => (it.type === "user" && it.delivery === "waiting" ? withDelivery(it, "unsent") : it));
        this.appendItem(sessionId, { type: "error", message: this.explain(err).message }, { method: "session/resume" });
        this.setStatus(sessionId, "error");
      }
      return;
    }
    if (live.queue.length && live.conn.alive && this.live.get(sessionId) === live) {
      const next = takeQueue(live)!;
      await this.prompt(sessionId, live, next.text, next.images, next.items);
      return;
    }
    this.unsent(live);
    this.setStatus(sessionId, "idle");
    this.armIdle(sessionId, live);
    if (this.offAccount(live)) this.moves.look();
  }

  private unsent(live: Live): void {
    for (const q of live.queue.splice(0)) this.updateItem(q.itemId, (it) => (it.type === "user" && it.delivery === "waiting" ? withDelivery(it, "unsent") : it));
  }

  private async setMode(live: Live, mode: string): Promise<void> {
    await live.conn.request("session/set_config_option", { sessionId: live.acpId, configId: AGY_MODE_OPTION, value: mode });
    live.applied.mode = mode;
  }

  /** The session's model, thinking level (Gemini only; agy refuses it for the others) and mode, where they changed. */
  private async applyOptions(sessionId: Id, live: Live): Promise<void> {
    const session = this.store.getSession(sessionId);
    const opts = session?.options ?? {};
    if (opts.model && opts.model !== live.applied.model) {
      const r = await live.conn.request<{ configOptions?: ConfigOption[] }>("session/set_config_option", { sessionId: live.acpId, configId: AGY_MODEL_OPTION, value: opts.model });
      live.applied.model = opts.model;
      live.applied.effort = undefined;
      this.rememberOptions(r.configOptions);
    }
    const levels = this.offered() ? effortsOf(this.offered()!, opts.model ?? currentModel(this.offered()!)) : [];
    if (opts.effort && opts.effort !== live.applied.effort && levels.includes(opts.effort)) {
      await live.conn.request("session/set_config_option", { sessionId: live.acpId, configId: AGY_THOUGHT_OPTION, value: opts.effort });
      live.applied.effort = opts.effort;
    }
    const { mode } = agyPermissionMode(opts.permission);
    if (mode !== live.applied.mode) await this.setMode(live, mode);
  }

  // ---- approvals --------------------------------------------------------------------------------------------------

  private async onRequest(method: string, params: unknown): Promise<unknown> {
    if (method !== "session/request_permission") throw new AcpError(`Studio does not handle ${method}`, -32601);
    const p = params as { sessionId?: string; toolCall?: AcpUpdate & { toolCallId?: string }; options?: Array<{ optionId: string; kind: string; name?: string }> };
    const entry = [...this.live.entries()].find(([, l]) => l.acpId === p.sessionId);
    if (!entry) return { outcome: { outcome: "cancelled" } };
    const [sessionId, live] = entry;
    const allow = (p.options ?? []).find((o) => o.kind === AGY_ALLOW);
    // AMO's own tools: as with Codex, the ones that need no approval run unasked (amo-call.ts: only when it is certain).
    const given = (JSON.parse(live.mcpKey || "[]") as Array<[string, unknown]>).map(([name]) => name);
    const amoTool = amoToolOf(p.toolCall, live.transcript.saidOf(p.toolCall?.toolCallId), otherServers(this.accounts.geminiDirOf(live.account), given));
    if (allow && amoTool && !(PROMPTED_WRITE_TOOLS as readonly string[]).includes(amoTool)) return { outcome: { outcome: "selected", optionId: allow.optionId } };
    // 审批规则 (R5-3): what it reads of its own conversation's folder, unasked; a command or another read, by the rules.
    // A sub-agent's (rule-ask.ts agentOf): no brain folder unasked; by the rules where it is known to run in the session's
    // folder, else as a request whose folder is not known (R5-9: only full paths and script rules count).
    const ask = agyAsk(p.toolCall, live.transcript.saidOf(p.toolCall?.toolCallId));
    const agent = agentOf(p.toolCall?.toolCallId);
    if (allow && !agent && ask?.kind === "read" && ownBrainFile(ask.path, this.accounts.geminiDirOf(live.account), live.acpId)) return { outcome: { outcome: "selected", optionId: allow.optionId } };
    const shown = live.transcript.approvalText(p.toolCall?.toolCallId, p.toolCall);
    const approvalId = newId("ap");
    if (allow && agyPermissionMode(this.store.getSession(sessionId)?.options.permission).skip) {
      this.appendItem(sessionId, { type: "approval", approvalId, kind: shown.kind, summary: shown.summary, detail: "完全访问：Studio 已直接同意", state: "accepted" }, { method, ...(p.toolCall?.toolCallId ? { itemId: p.toolCall.toolCallId } : {}), ...live.transcript.turnRef() });
      return { outcome: { outcome: "selected", optionId: allow.optionId } };
    }
    // Only where the rules are asked (not in 完全访问, the re-review #1451): looking for agy's record may wait a moment.
    const placed = !agent || (allow && ask && this.options.approvalRules ? await this.subagentHome(sessionId, live, agent) : false);
    const cwd = ask?.kind === "workflow" && ask.cwd ? ask.cwd : placed ? undefined : null;
    const rules = allow && ask ? this.options.approvalRules?.({ sessionId, approvalId, kind: ask.kind, text: ask.kind === "command" ? ask.text : ask.path, shell: "powershell", ...(cwd !== undefined ? { cwd } : {}) }) : null;
    if (allow && rules) {
      this.appendItem(sessionId, { type: "approval", approvalId, kind: shown.kind, summary: shown.summary, ...(shown.detail ? { detail: shown.detail } : {}), state: "accepted", rules }, { method, ...(p.toolCall?.toolCallId ? { itemId: p.toolCall.toolCallId } : {}), ...live.transcript.turnRef() });
      return { outcome: { outcome: "selected", optionId: allow.optionId } };
    }
    return new Promise((resolve) => {
      const item = this.appendItem(sessionId, { type: "approval", approvalId, kind: shown.kind, summary: shown.summary, ...(shown.detail ? { detail: shown.detail } : {}), state: "pending" }, { method, ...(p.toolCall?.toolCallId ? { itemId: p.toolCall.toolCallId } : {}), ...live.transcript.turnRef() });
      live.waiting.set(approvalId, { approvalId, itemId: item.id, options: p.options ?? [], answer: resolve });
      this.setStatus(sessionId, "awaiting-approval");
    });
  }

  /**
   * A sub-agent runs in the session's own folder: agy's record of it says so (brain/<parent>/.system_generated/
   * subagents/<agent>.json, rule-ask.ts subagentFolder; R5-9, 2026-12-09). Read again once a moment later when it is not
   * there yet. What it said is kept for the agent's later requests; no record (a workflow's agent) for a while
   * (SUBAGENT_MISS_MS), so its requests do not each wait for it. Anything but the session's folder: false.
   */
  private async subagentHome(sessionId: Id, live: Live, agent: string): Promise<boolean> {
    const folder = this.store.getWorkspace(this.store.getSession(sessionId)?.workspaceId ?? "")?.path;
    if (!folder || !/^[\w-]+$/.test(live.acpId) || !/^[\w-]+$/.test(agent)) return false;
    const file = join(this.accounts.geminiDirOf(live.account), "antigravity-cli", "brain", live.acpId, ".system_generated", "subagents", `${agent}.json`);
    return this.agentPlaces.get(`${live.acpId}:${agent}`, async () => {
      for (let tries = 0; tries < 2; tries++) {
        if (tries) await new Promise((r) => setTimeout(r, 1000));
        let at: string | null = null;
        try {
          // A few hundred bytes as agy writes it: anything much bigger is not that.
          const text = await readFile(file, "utf8");
          at = text.length < 64_000 ? subagentFolder(text, agent) : null;
        } catch {
          // Not written yet, or not there.
        }
        if (at !== null) return !remotePath(at) && realKey(at) !== null && realKey(at) === realKey(folder);
      }
      return null;
    });
  }

  private settleWaiting(sessionId: Id, live: Live, w: Waiting, how: "allow" | "reject" | "cancelled"): void {
    live.waiting.delete(w.approvalId);
    const kind = how === "allow" ? AGY_ALLOW : AGY_REJECT;
    const option = w.options.find((o) => o.kind === kind);
    w.answer(how === "cancelled" || !option ? { outcome: { outcome: "cancelled" } } : { outcome: { outcome: "selected", optionId: option.optionId } });
    this.updateItem(w.itemId, (it) => (it.type === "approval" && it.state === "pending" ? { ...it, state: how === "allow" ? "accepted" : "declined" } : it));
    if (!live.waiting.size && live.inflight && this.store.getSession(sessionId)?.status === "awaiting-approval") this.setStatus(sessionId, "running");
  }

  // ---- helpers ----------------------------------------------------------------------------------------------------

  private extraMcp(target: Id | { workspaceId: Id; mcp?: Record<string, boolean> }): { specs: Array<[string, McpServerSpec]>; key: string } {
    try {
      const plan = this.options.mcpServers?.launch(target, false);
      if (!plan) return { specs: [], key: "" };
      const names = Object.keys(plan.explicit).sort();
      return { specs: names.map((n) => [n, plan.explicit[n]!]), key: JSON.stringify(names.map((n) => [n, plan.explicit[n]])) };
    } catch (err) {
      this.emit("log", `MCP servers for an agy session could not be read: ${String(err)}`);
      return { specs: [], key: "" };
    }
  }

  private tellSkippedMcp(sessionId: Id, skipped: ReadonlyArray<McpSkipped>): void {
    const message = skipped.length ? mcpSkippedNotice(skipped, "Gemini") : "";
    if (this.mcpTold.get(sessionId) === message) return;
    this.mcpTold.set(sessionId, message);
    if (message) this.appendItem(sessionId, { type: "notice", level: "warning", message }, { method: "agy/mcp" });
  }

  private mcpChanged(sessionId: Id, live: Live): boolean {
    return !!this.options.mcpServers && this.extraMcp(sessionId).key !== live.mcpKey;
  }

  async refreshMcp(sessionId: Id): Promise<McpApply> {
    const live = this.live.get(sessionId);
    if (!live) return "next-message";
    if (!this.mcpChanged(sessionId, live)) return "now";
    if (live.inflight) return "after-turn";
    await this.release(sessionId);
    return "next-message";
  }

  private mcpServers(token: string | undefined): unknown[] {
    const mcp = this.options.mcp?.();
    if (!mcp || !token) return [];
    return [{ type: "http", name: AMO_MCP_NAME, url: mcp.url, headers: [{ name: "Authorization", value: `Bearer ${mcp.token}` }, { name: MCP_SESSION_HEADER, value: token }] }];
  }

  /** Keeps what agy offered (session/new, resume, 检查), for the pickers. */
  private remember(setup: SessionSetup | undefined): void {
    if (!setup?.configOptions?.length) return;
    this.store.setKv(AGY_OPTIONS_KEY, JSON.stringify({ configOptions: setup.configOptions, availableModels: setup.models?.availableModels ?? this.offered()?.availableModels ?? [] } satisfies Offered));
  }

  /** After a model switch agy answers with its options again (thought_level only for the models that have it). */
  private rememberOptions(config: ConfigOption[] | undefined): void {
    const known = this.offered();
    if (!config?.length || !known) return;
    // The model list stays the one from session/new: the answer to a switch says only which levels the new model has.
    this.store.setKv(AGY_OPTIONS_KEY, JSON.stringify({ ...known, configOptions: known.configOptions.map((c) => (c.id === AGY_MODEL_OPTION ? c : (config.find((x) => x.id === c.id) ?? c))) } satisfies Offered));
  }

  offered(): Offered | null {
    try {
      const v = JSON.parse(this.store.getKv(AGY_OPTIONS_KEY)?.value ?? "null") as Offered | null;
      return v && Array.isArray(v.configOptions) ? { configOptions: v.configOptions, availableModels: Array.isArray(v.availableModels) ? v.availableModels : [] } : null;
    } catch {
      return null;
    }
  }

  /**
   * agy's error as Studio says it. One about the sign-in (signin.ts) is kept for the account (`id`, default the current one) and said with what to do — Studio never signs in again by itself (12-01).
   */
  private explain(err: unknown, id: Id = this.accounts.currentId()): Error {
    if (err instanceof Error && (err as { code?: unknown }).code === "bad_request") return err;
    const trouble = signInTrouble(rawText(err));
    if (trouble) {
      this.noteTrouble(id, trouble);
      return Object.assign(new Error(troubleText(trouble, this.accounts.labelOf(id))), { code: "bad_request" });
    }
    const data = err instanceof AcpError && err.data && typeof err.data === "object" ? JSON.stringify(err.data).slice(0, 300) : "";
    const message = (err instanceof Error ? err.message : String(err)) + (data && data !== "{}" ? `（${data}）` : "");
    return Object.assign(new Error(message.startsWith("agy") ? message : `agy：${message}`), { code: "runtime_error" });
  }

  private profile(id: Id): ModelProfile {
    const p = this.options.profiles.find((x) => x.id === id);
    if (!p || p.runtime !== "agy") throw new Error(`profile ${id} is not an agy profile`);
    return p;
  }
}

/** What session/new, load and resume answer with (spikes/gemini/a00–a02). */
interface SessionSetup {
  configOptions?: ConfigOption[];
  models?: { availableModels?: Array<{ modelId: string; name?: string }>; currentModelId?: string };
  /** `antigravity` may name the person's plan (usage.ts tierName; not seen yet). */
  _meta?: unknown;
}

/** session/prompt's answer: ACP's stop reason, and (ACP's draft, end-turn-token-usage) the turn's tokens. */
interface PromptAnswer {
  stopReason?: string;
  usage?: AcpTurnUsage;
  _meta?: unknown;
}

/** A failed prompt's whole text (message and data), for telling a used-up quota and its reset time. */
/** Why agy's quota answer had no windows: its JSON's own error when it gave one, else its first line. */
function usageError(out: string): string {
  try {
    const o = JSON.parse(out.trim()) as { error?: unknown; status?: unknown };
    const e = typeof o.error === "string" ? o.error : o.error && typeof o.error === "object" && typeof (o.error as { message?: unknown }).message === "string" ? (o.error as { message: string }).message : null;
    if (e) return e;
    if (typeof o.status === "string" && o.status !== "SUCCESS") return `agy usage: ${o.status}`;
  } catch {
    // not JSON: agy -p /usage's text
  }
  return out.trim().split(/\r?\n/)[0] || "agy usage printed nothing";
}

function rawText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const data = err instanceof AcpError && err.data !== undefined ? JSON.stringify(err.data) : "";
  return data ? `${message}\n${data}` : message;
}

/** agy refused for want of a sign-in ("Authentication required", 1.5.16). */
export function isAuthRequired(err: unknown): boolean {
  return signInTrouble(err instanceof Error ? err.message : String(err))?.kind === "signed-out";
}

/**
 * A sign-in problem as Studio says it in a session or 设置 (the user 12-01: agy's words, Google's page to verify, and
 * 「登出 / 换账号」 — never a sign-in started by itself).
 */
export function troubleText(t: AgySignInTrouble, label: string): string {
  if (t.kind === "signed-out") return `agy 没有登录 Google 账号（Gemini 账号「${label}」）：到 设置 → 模型 → Antigravity 点「登录」。Studio 不会自己打开登录网页。`;
  return `这个 Google 账号现在用不了 Gemini（Gemini 账号「${label}」；agy：${t.said || "没有说原因"}）。${t.verifyUrl ? `要验证账号的话在浏览器里打开 ${t.verifyUrl} 。` : ""}到 设置 → 模型 → Antigravity 可以「重新登录」换一个 Google 账号，或「登出」。`;
}

/** The model agy's options say is current. */
function currentModel(o: Offered): string | undefined {
  return o.configOptions.find((c) => c.id === AGY_MODEL_OPTION)?.currentValue;
}

/** The thinking levels of `model`: agy's model list names them as `<model>-<level>` (gemini-3.8-flash-high). */
export function effortsOf(o: Offered, model: string | undefined): string[] {
  if (!model) return [];
  const levels = o.configOptions.find((c) => c.id === AGY_THOUGHT_OPTION)?.options?.map((x) => x.value).filter((v): v is string => !!v) ?? ["low", "medium", "high"];
  const ids = new Set(o.availableModels.map((m) => m.modelId));
  const found = levels.filter((l) => ids.has(`${model}-${l}`));
  return found;
}

/**
 * agy's models as Studio's: Gemini always, the others (Claude, GPT-OSS through Google) only when the person turned them
 * on in 设置 (the user, 2026-11-24: 默认不可选，但是可以在设置里将这些选出来). Each with its thinking levels.
 */
export function agyModels(o: Offered, extra: readonly string[]): ModelOption[] {
  const model = o.configOptions.find((c) => c.id === AGY_MODEL_OPTION);
  const thought = o.configOptions.find((c) => c.id === AGY_THOUGHT_OPTION);
  const current = model?.currentValue;
  return (model?.options ?? [])
    .filter((x): x is { value: string; name?: string; description?: string } => !!x.value)
    .filter((x) => isGemini(x.value) || extra.includes(x.value))
    .map((x) => {
      const efforts = effortsOf(o, x.value);
      return {
        id: x.value,
        label: x.name ?? x.value,
        ...(x.description ? { description: x.description } : {}),
        efforts,
        ...(efforts.length && thought?.currentValue && efforts.includes(thought.currentValue) ? { defaultEffort: thought.currentValue } : {}),
        ...(x.value === current ? { isDefault: true } : {}),
      };
    });
}

/** Every model agy offers, for 设置's list of the ones to turn on. */
export function agyOffered(o: Offered | null): Array<{ id: string; label: string }> {
  const model = o?.configOptions.find((c) => c.id === AGY_MODEL_OPTION);
  return (model?.options ?? []).filter((x) => !!x.value).map((x) => ({ id: x.value!, label: x.name ?? x.value! }));
}

export function isGemini(id: string): boolean {
  return /^gemini/i.test(id);
}

function imageBlocks(images: readonly Attachment[]): ImageBlock[] {
  return images.map((a) => ({ type: "image", mimeType: a.mime, data: readFileSync(a.path).toString("base64") }));
}

function takeQueue(live: Live): { text: string; images: ImageBlock[]; items: Id[] } | null {
  const queued = live.queue.splice(0);
  if (!queued.length) return null;
  return { text: queued.map((q) => q.text).filter(Boolean).join("\n\n"), images: queued.flatMap((q) => q.images), items: queued.map((q) => q.itemId) };
}

/** The servers agy takes in ACP's shape, and the ones it cannot. */
function fitMcp(specs: ReadonlyArray<[string, McpServerSpec]>, transports: McpTransports): { list: Array<Record<string, unknown>>; skipped: McpSkipped[] } {
  const list: Array<Record<string, unknown>> = [];
  const skipped: McpSkipped[] = [];
  for (const [name, spec] of specs) {
    if (mcpFits(spec, transports)) list.push(acpServer(name, spec));
    else skipped.push({ name, type: spec.type });
  }
  return { list, skipped };
}
