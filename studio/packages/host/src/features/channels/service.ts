import { homedir } from "node:os";
import { join } from "node:path";
import type { ChannelBalance, ChannelInput, ClaudeCodeStatus, ModelChannel, ModelProfile, ProfileEndpoint } from "@amo-studio/protocol";
import { askBalance } from "../../runtime/balance.js";
import { claudeCodeStatus } from "../../runtime/claude/executable.js";
import { ChannelError, balanceConfig, type ChannelRegistry } from "../../runtime/channels.js";
import { CredentialError } from "../../runtime/credentials.js";
import { listSiteModels } from "../../runtime/site-models.js";
import { clientVersionOf, fetchSiteCatalog, siteEfforts } from "../../runtime/codex/channel-catalog.js";
import { codexVersion } from "../../runtime/codex/command.js";
import { claudeEndpoint, codexEndpoint } from "../../runtime/endpoints.js";
import { localClaudeHome } from "../../runtime/claude/claude-login.js";
import { HostError } from "../../core/shared.js";
import { Feature } from "../../core/feature.js";

/**
 * 设置 → 模型 (2026-10-15): the person's own channels (a third-party Claude or Codex endpoint), hiding any channel from
 * the model pickers, and asking a channel's site for its balance. Changes go out as `profiles.updated`.
 */
export class ChannelsFeature extends Feature {
  private readonly balances = new Map<string, { at: number; value: ChannelBalance; template?: string }>();

  private get registry(): ChannelRegistry {
    const r = this.options.channels;
    if (!r) throw new HostError("read_only", "这个 Host 没有渠道设置");
    return r;
  }

  private run<T>(fn: () => T): T {
    try {
      return fn();
    } catch (err) {
      if (err instanceof ChannelError) throw new HostError(err.code, err.message);
      if (err instanceof CredentialError) throw new HostError(err.kind === "too_long" ? "bad_request" : "internal", err.message, err.detail);
      throw err;
    }
  }

  private changed(): void {
    this.publish({ type: "profiles.updated", profiles: this.host.allProfiles() });
  }

  list(): ModelChannel[] {
    return this.registry.list();
  }

  /** The Claude Code the Claude channels run on (none in the portable build until the person installs it). */
  claudeCode(): Promise<ClaudeCodeStatus> {
    return claudeCodeStatus();
  }

  /** Looks for Claude Code again: the channels on it become available, or unavailable, at once. */
  async checkClaudeCode(): Promise<ClaudeCodeStatus> {
    this.options.channels?.refresh();
    this.changed();
    return claudeCodeStatus();
  }

  create(input: ChannelInput): ModelChannel {
    const channel = this.run(() => this.registry.create(input));
    this.changed();
    return channel;
  }

  async update(id: string, input: ChannelInput): Promise<ModelChannel & { note?: string }> {
    const { channel, routingChanged } = this.run(() => this.registry.update(id, input));
    this.balances.delete(id);
    this.changed();
    if (routingChanged && channel.kind === "codex" && this.options.restartProfileServer) {
      const done = await this.options.restartProfileServer(id).catch(() => false);
      if (!done) return { ...channel, note: "这个渠道有会话正在运行，新的网址或 Key 等它们停下后、或下次启动 Studio 时生效" };
    }
    return channel;
  }

  remove(id: string): { ok: true } {
    const used = this.store.listSessions().filter((s) => s.profileId === id).length;
    if (used) throw new HostError("conflict", `有 ${used} 个会话用这个渠道，不能删除；可以勾选「在模型选择里隐藏」`);
    this.run(() => this.registry.remove(id));
    this.balances.delete(id);
    this.changed();
    return { ok: true };
  }

  setHidden(profileId: string, hidden: unknown): ModelProfile[] {
    if (typeof hidden !== "boolean") throw new HostError("bad_request", "hidden must be true or false");
    this.run(() => this.registry.setHidden(profileId, hidden));
    this.changed();
    return [...this.profiles];
  }

  /** The profile's balance, asked again at most once a minute unless `refresh`. */
  async balance(profileId: string, refresh: boolean): Promise<ChannelBalance> {
    this.requireProfile(profileId);
    const ask = this.registry.balanceOf(profileId);
    if (!ask) throw new HostError("not_found", "这个渠道没有设置余额查询");
    const cached = this.balances.get(profileId);
    // Asked the other way a moment ago (the built-in DeepSeek's sign-in just changed, 2026-11-09): ask again.
    if (cached && cached.template === ask.config.template && Date.now() - cached.at < (refresh ? 5_000 : 60_000)) return cached.value;
    const value = await askBalance({ profileId, ...ask });
    this.balances.set(profileId, { at: Date.now(), value, template: ask.config.template });
    return value;
  }

  /** 远程额度 (2026-11-06): the profile's last balance answer that worked, without asking the site; null when none. */
  cachedBalance(profileId: string): ChannelBalance | null {
    const v = this.balances.get(profileId)?.value;
    return v?.ok ? v : null;
  }

  /**
   * 问题 #14: where Claude 订阅 (the person's Claude Code) and GPT (their Codex) send requests, read from their setup
   * each time it is asked; null for every other profile (Studio sets their address itself and the page shows it).
   */
  endpoint(profileId: string): ProfileEndpoint | null {
    const p = this.requireProfile(profileId);
    if (p.custom) return null;
    if (p.runtime === "claude" && p.provider === "anthropic") return claudeEndpoint(this.options.localClaudeHome ?? localClaudeHome());
    if (p.runtime === "codex" && !p.provider) return codexEndpoint(this.options.codexHome ?? (process.env.CODEX_HOME?.trim() || join(homedir(), ".codex")));
    return null;
  }

  /** The 添加/编辑 dialog's 测试: a query with what is typed, filling in what `id` has stored. */
  async testBalance(input: Record<string, unknown>): Promise<ChannelBalance> {
    const id = typeof input.id === "string" && input.id ? input.id : undefined;
    const stored = id ? this.run(() => this.registry.get(id)) : null;
    const config = this.run(() => balanceConfig(input.balance));
    if (!config) throw new HostError("bad_request", "先选一个余额查询方式");
    const baseUrl = typeof input.baseUrl === "string" && input.baseUrl.trim() ? input.baseUrl.trim() : (stored?.baseUrl ?? "");
    const secrets = this.run(() =>
      this.registry.draftSecrets(id, {
        ...(typeof input.key === "string" ? { key: input.key } : {}),
        ...(typeof input.keyFrom === "string" ? { keyFrom: input.keyFrom } : {}),
        ...(typeof input.accessToken === "string" ? { accessToken: input.accessToken } : {}),
      }),
    );
    return askBalance({ profileId: id ?? "draft", baseUrl, config, ...secrets });
  }

  /** A DSH channel's 从网址读取: the model names its site lists, with what is typed or what `id` has stored. */
  /**
   * A Codex channel's 从网址读型号 (R6-10): the site's catalog for Codex with each model's efforts as the site lists them,
   * for a draft (the dialog's address and key) or a saved channel.
   */
  async codexCatalog(input: Record<string, unknown>): Promise<{ models: Array<{ model: string; siteEfforts: string[]; siteDefault?: string }> }> {
    const { baseUrl, key } = this.draftSite(input);
    let version: string | null = null;
    try {
      version = clientVersionOf(codexVersion());
    } catch {
      version = null;
    }
    if (!version) throw new HostError("bad_request", "读不出这台电脑上 Codex 的版本，没法向网址要 Codex 的型号目录");
    try {
      return { models: (await fetchSiteCatalog(baseUrl, key, version)).map(siteEfforts) };
    } catch (err) {
      throw new HostError("bad_request", err instanceof Error ? err.message : String(err));
    }
  }

  /** The address and key of a draft (the dialog's), falling back to what the saved channel `input.id` has. */
  private draftSite(input: Record<string, unknown>): { baseUrl: string; key: string } {
    const id = typeof input.id === "string" && input.id ? input.id : undefined;
    const stored = id ? this.run(() => this.registry.get(id)) : null;
    const baseUrl = typeof input.baseUrl === "string" && input.baseUrl.trim() ? input.baseUrl.trim() : (stored?.baseUrl ?? "");
    if (!baseUrl) throw new HostError("bad_request", "先填网址");
    const { key } = this.run(() =>
      this.registry.draftSecrets(id, {
        ...(typeof input.key === "string" ? { key: input.key } : {}),
        ...(typeof input.keyFrom === "string" ? { keyFrom: input.keyFrom } : {}),
      }),
    );
    if (!key) throw new HostError("bad_request", "先填 API Key");
    return { baseUrl, key };
  }

  async siteModels(input: Record<string, unknown>): Promise<{ models: string[] }> {
    const id = typeof input.id === "string" && input.id ? input.id : undefined;
    const stored = id ? this.run(() => this.registry.get(id)) : null;
    const baseUrl = typeof input.baseUrl === "string" && input.baseUrl.trim() ? input.baseUrl.trim() : (stored?.baseUrl ?? "");
    if (!baseUrl) throw new HostError("bad_request", "先填网址");
    const { key } = this.run(() =>
      this.registry.draftSecrets(id, {
        ...(typeof input.key === "string" ? { key: input.key } : {}),
        ...(typeof input.keyFrom === "string" ? { keyFrom: input.keyFrom } : {}),
      }),
    );
    if (!key) throw new HostError("bad_request", "先填 API Key");
    try {
      return { models: await listSiteModels(baseUrl, key) };
    } catch (err) {
      throw new HostError("bad_request", err instanceof Error ? err.message : String(err));
    }
  }
}
