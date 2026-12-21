import { existsSync, mkdirSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { ATTENTION_LEVELS, AUTO_TITLE_DEFAULTS, MAX_ATTENTION, MAX_PINNED_TASKS, type AttentionLevel, type HostEvent, MAX_QUICK_FILTERS, QUICK_FILTER_NAME_MAX, QUICK_FILTER_TEXT_MAX, type AutoTitleSettings, type FilterChip, type QuickFilter } from "@amo-studio/protocol";
import { changeNavPins, readNavPins } from "./nav-pins.js";
import { mergeAutoTitle } from "../../core/auto-title-settings.js";
import { parseRemoteProfileId, AUTO_COMPACT_MAX, AUTO_COMPACT_MIN, MAX_PROJECT_GROUPS, MAX_QUICK_MODELS, MAX_SUBSESSION_NOTES, SUBSESSION_NOTE_MAX, SUBSESSION_PERMISSIONS, type SubsessionNote, NAV_SECTIONS, navSectionOrder, type NavSection, type SubsessionPermission, OPTIONAL_FEATURES, EXPERIMENTAL_FEATURES, type ExperimentalFeature, type ProjectGroup, type TopicGroup, type QuickModel, type AccountUsage, type CredentialStatus, type OptionalFeature, type ProfileChoices, type SessionPreset, type Id, type QuotaDisplay, type StudioSettings } from "@amo-studio/protocol";
import { localClaudeHome, localClaudeSignedIn } from "../../runtime/claude/claude-login.js";
import { autoCompactUnset, readAutoCompact, readAutoCompactProfiles, writeAutoCompact, writeAutoCompactProfiles } from "../../runtime/compact.js";
import { readShellHelp, SHELL_HELP_KEY } from "../../runtime/agent-env.js";
import { applyModelPrefs, readModelPrefs, writeModelPrefs } from "../../core/model-prefs.js";
import { readAutoArchived } from "../../core/retention.js";
import { newId } from "../../store/store.js";
import { CredentialError, type CredentialStore } from "../../runtime/credentials.js";
import { HostError, sessionOptions, boundedText, PRESETS_KEY, MAX_PRESETS, WRITABLE_CREDENTIALS, DISABLED_FEATURES_KEY, EXPERIMENTAL_FEATURES_KEY, TEAM_AUTO_SEND_KEY, QUOTA_DISPLAY_KEY, QUICK_MODELS_KEY, PROJECT_GROUPS_KEY, TOPIC_GROUPS_KEY, SUBSESSION_NOTES_KEY, SHOW_BOARD_KEY, NAV_SECTIONS_KEY, QUICK_FILTERS_KEY, NAV_PINS_KEY, PINNED_TASKS_KEY, ATTENTION_KEY, AUTO_TITLE_KEY } from "../../core/shared.js";

/** JSON from the key-value store, or `fallback` when absent or unreadable. */
function readJson(raw: string | undefined, fallback: unknown): unknown {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return fallback;
  }
}
import { Feature } from "../../core/feature.js";

/** Studio settings, 常用预设, model credentials, model choices and subscription usage. */
export class ConfigFeature extends Feature<"claudeAccounts" | "scratchpad"> {
  /**
   * Every change of the Claude accounts (a sign-in's progress included) reaches the windows with the settings. Here
   * rather than in ClaudeAccountsFeature since 2026-11-06 (plans/host-structure.md 8c): the settings are this
   * feature's, and claudeAccounts no longer needs config back. Still once the Host is built (a microtask, as there).
   */
  watchClaudeAccounts(): void {
    queueMicrotask(() => this.f.claudeAccounts.accounts.onChange(() => this.publish({ type: "settings.updated", settings: this.settings() })));
  }

  watchNavPins(): void {
    this.host.on("event", (e: HostEvent) => {
      if (e.type === "data.purged" || e.type === "workspace.removed" || (e.type === "workspace.upserted" && e.workspace.archivedAt)
        || (e.type === "task.upserted" && e.task.archivedAt) || (e.type === "session.upserted" && e.session.archivedAt)) this.pruneNavPins();
    });
  }

  /** Drop the saved pin too: restoring the entity later must not bring it back. */
  pruneNavPins(): void {
    const tasks = this.pinnedTasks();
    const { attention } = this.attention();
    const pins = readNavPins(this.store, tasks, attention ?? {});
    const changes: Array<[string, string]> = [];
    for (const [key, value] of [[PINNED_TASKS_KEY, tasks], [ATTENTION_KEY, attention], [NAV_PINS_KEY, pins]] as const) {
      const raw = this.store.getKv(key)?.value;
      if (raw === undefined) continue;
      const json = JSON.stringify(value);
      if (raw !== json) changes.push([key, json]);
    }
    if (!changes.length) return;
    this.store.transaction(() => {
      for (const [key, json] of changes) this.store.setKv(key, json);
    });
    this.publish({ type: "settings.updated", settings: this.settings() });
  }

  settings(): StudioSettings {
    const pinnedTasks = this.pinnedTasks();
    const levels = this.attention();
    const pins = readNavPins(this.store, pinnedTasks, levels.attention ?? {});
    const dir = this.options.localClaudeHome ?? localClaudeHome();
    return {
      commonWorkspace: this.commonWorkspace(),
      presets: this.presets(),
      disabledFeatures: this.disabledFeatures(),
      experimentalFeatures: this.experimentalFeatures(),
      devUiDir: this.devUiDir(),
      teamAutoSend: this.teamAutoSend(),
      shellHelp: this.shellHelp(),
      scratchpadShortcut: this.f.scratchpad.shortcut(),
      scratchpadSafeNewlines: this.f.scratchpad.safeNewlines(),
      autoCompactTokens: readAutoCompact(this.store),
      ...(autoCompactUnset(this.store) ? { autoCompactUnset: true } : {}),
      autoCompactProfiles: readAutoCompactProfiles(this.store),
      claudeLocal: { dir, signedIn: localClaudeSignedIn(dir) },
      claudeAccounts: this.f.claudeAccounts.state(),
      modelPrefs: readModelPrefs(this.store),
      quotaDisplay: this.quotaDisplay(),
      quickModels: this.quickModels(),
      projectGroups: this.projectGroups(),
      topicGroups: this.topicGroups(),
      navSections: this.navSections(),
      subsessionNotes: this.subsessionNotes(),
      showBoard: this.store.getKv(SHOW_BOARD_KEY)?.value !== "0",
      quickFilters: this.quickFilters(),
      pinnedTasks,
      navPins: pins.items.map(({ kind, id }) => ({ kind, id })),
      navProjectsMigrated: pins.migrated,
      ...levels,
      autoTitle: this.autoTitle(),
      autoArchived: readAutoArchived(this.store),
    };
  }

  /** 快捷标签 (任务列表, 2026-12-01), as saved. */
  private quickFilters(): QuickFilter[] {
    const v = readJson(this.store.getKv(QUICK_FILTERS_KEY)?.value, []);
    return Array.isArray(v) ? (v as QuickFilter[]) : [];
  }

  /** 钉住的任务 that still exist and are not archived, in pin order. */
  private pinnedTasks(): Id[] {
    const v = readJson(this.store.getKv(PINNED_TASKS_KEY)?.value, []);
    return Array.isArray(v) ? (v as unknown[]).filter((id): id is Id => typeof id === "string" && !!this.store.getTask(id) && !this.store.getTask(id)!.archivedAt) : [];
  }

  /**
   * 关注 (R6-37): the levels of tasks and sessions that are there and not archived. Absent until first written, so the
   * workbench knows to move its older 追踪 and 我也关心 (localStorage) over.
   */
  private attention(): { attention?: Record<Id, AttentionLevel> } {
    const raw = this.store.getKv(ATTENTION_KEY)?.value;
    if (raw === undefined) return {};
    return { attention: this.liveAttention(readJson(raw, {})) };
  }

  private liveAttention(v: unknown): Record<Id, AttentionLevel> {
    const out: Record<Id, AttentionLevel> = {};
    if (!v || typeof v !== "object" || Array.isArray(v)) return out;
    for (const [id, level] of Object.entries(v as Record<string, unknown>)) {
      if (!ATTENTION_LEVELS.includes(level as AttentionLevel)) continue;
      const live = this.store.getTask(id) ?? this.store.getSession(id);
      if (live && !live.archivedAt) out[id] = level as AttentionLevel;
    }
    return out;
  }

  /** 自动命名 (设置 → 任务, 2026-12-01): the defaults under what was saved; a channel that is gone turns it off. */
  autoTitle(): AutoTitleSettings {
    const v = readJson(this.store.getKv(AUTO_TITLE_KEY)?.value, {});
    const saved = v && typeof v === "object" && !Array.isArray(v) ? (v as Partial<AutoTitleSettings>) : {};
    const out = { ...AUTO_TITLE_DEFAULTS, ...saved };
    if (out.channelId && !this.options.channels?.isChannel(out.channelId)) out.channelId = null;
    return out;
  }

  /** A new list of 快捷标签: a name each (a repeated name replaces the earlier one), chips of known kinds, the text. */
  private checkQuickFilters(list: unknown): QuickFilter[] {
    if (!Array.isArray(list) || list.length > MAX_QUICK_FILTERS) throw new HostError("bad_request", `quickFilters must be a list of at most ${MAX_QUICK_FILTERS}`);
    const out: QuickFilter[] = [];
    for (const item of list as unknown[]) {
      const o = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
      const name = boundedText(o.name, "name", QUICK_FILTER_NAME_MAX);
      const text = o.text === undefined || o.text === null ? "" : typeof o.text === "string" && o.text.length <= QUICK_FILTER_TEXT_MAX ? o.text.trim() : undefined;
      if (text === undefined) throw new HostError("bad_request", `a quick filter's text is limited to ${QUICK_FILTER_TEXT_MAX} characters`);
      if (o.chips !== undefined && (!Array.isArray(o.chips) || o.chips.length > 20)) throw new HostError("bad_request", "chips must be a list of at most 20");
      const chips: FilterChip[] = ((o.chips as unknown[] | undefined) ?? []).map((c) => {
        const x = c && typeof c === "object" ? (c as Record<string, unknown>) : {};
        if (!["workspace", "group", "topic", "status"].includes(x.kind as string) || typeof x.value !== "string" || !x.value || x.value.length > 80) throw new HostError("bad_request", "chips are { kind: workspace | group | topic | status, value, neg? }");
        return { kind: x.kind as FilterChip["kind"], value: x.value, ...(x.neg === true ? { neg: true } : {}) };
      });
      if (!chips.length && !text) throw new HostError("bad_request", "a quick filter needs chips or text");
      const id = typeof o.id === "string" && o.id ? o.id.slice(0, 64) : newId("qf");
      const at = out.findIndex((q) => q.name === name);
      const next = { id, name, chips, text };
      if (at >= 0) out[at] = next;
      else out.push(next);
    }
    return out;
  }

  /** A new 自动命名 setting, over the saved one. */
  private checkAutoTitle(patch: unknown): AutoTitleSettings {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new HostError("bad_request", "autoTitle must be an object");
    return mergeAutoTitle(this.autoTitle(), patch as Record<string, unknown>, (id) => !!this.options.channels?.isChannel(id));
  }

  /**
   * 设置 → 维护 → 开发界面目录 (2026-11-05): the UI build the Host serves instead of the installed one, so 全景's view
   * can be tried from a worktree with a reload and no release. In memory only: a broken build is undone by restarting
   * Studio. null when off, or when the folder lost its index.html (a build halfway, the worktree removed).
   */
  devUiDir(): string | null {
    return this.devUi && existsSync(join(this.devUi, "index.html")) ? this.devUi : null;
  }
  private devUi: string | null = null;

  /** 设置 → 子会话: the notes on models as sub-sessions, for accounts that still exist (the role card reads them). */
  subsessionNotes(): SubsessionNote[] {
    try {
      const v = JSON.parse(this.store.getKv(SUBSESSION_NOTES_KEY)?.value ?? "[]") as unknown;
      return Array.isArray(v) ? (v as SubsessionNote[]).filter((n) => this.profiles.some((p) => p.id === n.profileId)) : [];
    } catch {
      return [];
    }
  }

  /** A new list of 子会话 notes: known accounts, one per model, those with neither a note nor a default left out. */
  private checkSubsessionNotes(list: unknown): SubsessionNote[] {
    if (!Array.isArray(list) || list.length > MAX_SUBSESSION_NOTES) throw new HostError("bad_request", `subsessionNotes must be a list of at most ${MAX_SUBSESSION_NOTES}`);
    const out: SubsessionNote[] = [];
    for (const n of list as unknown[]) {
      const o = n && typeof n === "object" ? (n as Record<string, unknown>) : {};
      const profileId = typeof o.profileId === "string" ? o.profileId : "";
      if (!this.profiles.some((p) => p.id === profileId)) throw new HostError("bad_request", `unknown profile ${profileId}`);
      const model = o.model === null || o.model === undefined || o.model === "" ? null : typeof o.model === "string" && o.model.length <= 100 ? o.model : undefined;
      if (model === undefined) throw new HostError("bad_request", "subsessionNotes entries are { profileId, model: string | null, note }");
      const note = typeof o.note === "string" ? o.note.trim() : "";
      if (note.length > SUBSESSION_NOTE_MAX) throw new HostError("bad_request", `a note is limited to ${SUBSESSION_NOTE_MAX} characters`);
      // 2026-11-05: the model's defaults as a sub-session.
      if (o.effort !== undefined && o.effort !== null && (typeof o.effort !== "string" || o.effort.length > 40)) throw new HostError("bad_request", "effort must be text, e.g. high");
      if (o.fast !== undefined && o.fast !== null && typeof o.fast !== "boolean") throw new HostError("bad_request", "fast must be true or false");
      if (o.permission !== undefined && o.permission !== null && !SUBSESSION_PERMISSIONS.includes(o.permission as never)) throw new HostError("bad_request", `permission must be one of: ${SUBSESSION_PERMISSIONS.join(", ")}`);
      const defaults = {
        ...(typeof o.effort === "string" && o.effort ? { effort: o.effort } : {}),
        ...(typeof o.fast === "boolean" ? { fast: o.fast } : {}),
        ...(o.permission ? { permission: o.permission as SubsessionPermission } : {}),
      };
      if ((note || Object.keys(defaults).length) && !out.some((x) => x.profileId === profileId && x.model === model)) out.push({ profileId, model, note, ...defaults });
    }
    return out;
  }

  /** 项目分组, as saved (the UI leaves out projects that are gone or archived). */
  projectGroups(): ProjectGroup[] {
    try {
      const v = JSON.parse(this.store.getKv(PROJECT_GROUPS_KEY)?.value ?? "[]") as unknown;
      return Array.isArray(v) ? (v as ProjectGroup[]) : [];
    } catch {
      return [];
    }
  }

  /** Checks a new list of 项目分组: known projects only, each in one group (the first that names it). */
  private checkProjectGroups(list: unknown): ProjectGroup[] {
    if (!Array.isArray(list) || list.length > MAX_PROJECT_GROUPS) throw new HostError("bad_request", `projectGroups must be a list of at most ${MAX_PROJECT_GROUPS}`);
    const taken = new Set<Id>();
    const ids = new Set<Id>();
    return list.map((g: unknown) => {
      const o = g && typeof g === "object" ? (g as Record<string, unknown>) : {};
      let id = typeof o.id === "string" && o.id ? o.id.slice(0, 64) : newId("pg");
      if (ids.has(id)) id = newId("pg");
      ids.add(id);
      const description = o.description === undefined || o.description === null || o.description === "" ? "" : boundedText(o.description, "description", 2000);
      if (o.workspaceIds !== undefined && !Array.isArray(o.workspaceIds)) throw new HostError("bad_request", "workspaceIds must be a list of project ids");
      const workspaceIds = ((o.workspaceIds as unknown[] | undefined) ?? []).filter((w): w is Id => {
        if (typeof w !== "string" || taken.has(w) || !this.store.getWorkspace(w)) return false;
        taken.add(w);
        return true;
      });
      return { id, name: boundedText(o.name, "name", 40), description, workspaceIds };
    });
  }

  /** A 项目分组 by id or exact name. */
  projectGroup(ref: string): ProjectGroup {
    const want = ref.trim();
    const list = this.projectGroups();
    const found = list.find((g) => g.id === want) ?? list.find((g) => g.name === want);
    if (!found) throw new HostError("not_found", list.length ? `没有叫 ${want} 的项目分组；现有的：${list.map((g) => g.name).join("、")}` : `没有叫 ${want} 的项目分组（现在一个分组也没有）`);
    return found;
  }

  /**
   * One 项目分组 made or changed (project_group_save, 2026-11-18, the user: ai 可以处理工程分组): without `id` a new one
   * (name required) at the end; `projects` sets its projects in that order, `add` puts projects in (at the end, out of
   * any other group: a project is in one group only), `remove` takes them out (ungrouped); `position` moves the group
   * (0 = first). An archived project stays where it was (the left column leaves it out; restored, it is back in its
   * group). Saved through the same check as 设置's list, so the windows hear of it the same way.
   */
  saveProjectGroup(input: { id?: Id; name?: string; description?: string; projects?: Id[]; add?: Id[]; remove?: Id[]; position?: number }): ProjectGroup {
    const list = this.projectGroups().map((g) => ({ ...g, workspaceIds: [...g.workspaceIds] }));
    let group: ProjectGroup;
    if (input.id === undefined) {
      if (list.length >= MAX_PROJECT_GROUPS) throw new HostError("bad_request", `项目分组最多 ${MAX_PROJECT_GROUPS} 个`);
      group = { id: newId("pg"), name: boundedText(input.name, "name", 40), description: "", workspaceIds: [] };
      list.push(group);
    } else {
      const found = list.find((g) => g.id === input.id);
      if (!found) throw new HostError("not_found", `项目分组 ${input.id} 不存在`);
      group = found;
      if (input.name !== undefined) group.name = boundedText(input.name, "name", 40);
    }
    if (input.description !== undefined) group.description = input.description.trim() ? boundedText(input.description, "description", 2000) : "";
    const takeOut = (ids: readonly Id[]) => {
      for (const g of list) g.workspaceIds = g.workspaceIds.filter((w) => !ids.includes(w));
    };
    if (input.projects !== undefined) {
      const archived = group.workspaceIds.filter((w) => this.store.getWorkspace(w)?.archivedAt && !input.projects!.includes(w));
      takeOut(input.projects);
      group.workspaceIds = [...new Set([...input.projects, ...archived])];
    }
    if (input.add?.length) {
      takeOut(input.add);
      group.workspaceIds.push(...new Set(input.add));
    }
    if (input.remove?.length) group.workspaceIds = group.workspaceIds.filter((w) => !input.remove!.includes(w));
    if (input.position !== undefined) {
      if (!Number.isInteger(input.position) || input.position < 0) throw new HostError("bad_request", "position must be 0 or more (0 = first)");
      list.splice(list.indexOf(group), 1);
      list.splice(Math.min(input.position, list.length), 0, group);
    }
    const saved = this.updateSettings({ projectGroups: list }).projectGroups;
    return saved.find((g) => g.id === group.id)!;
  }

  /** Takes a 项目分组 away; its projects become ungrouped (as 解散分组 in the left column). */
  deleteProjectGroup(id: Id): ProjectGroup {
    const list = this.projectGroups();
    const group = list.find((g) => g.id === id);
    if (!group) throw new HostError("not_found", `项目分组 ${id} 不存在`);
    this.updateSettings({ projectGroups: list.filter((g) => g.id !== id) });
    return group;
  }

  /** 专题分组 (2026-10-27), as saved (the UI leaves out topics that are gone or archived). */
  private navSections(): NavSection[] {
    try {
      const v = JSON.parse(this.store.getKv(NAV_SECTIONS_KEY)?.value ?? "[]") as unknown;
      return navSectionOrder(Array.isArray(v) ? v : []);
    } catch {
      return navSectionOrder([]);
    }
  }

  private topicGroups(): TopicGroup[] {
    try {
      const v = JSON.parse(this.store.getKv(TOPIC_GROUPS_KEY)?.value ?? "[]") as unknown;
      return Array.isArray(v) ? (v as TopicGroup[]) : [];
    } catch {
      return [];
    }
  }

  /** Checks a new list of 专题分组: known topics only, each in one group (the first that names it). */
  private checkTopicGroups(list: unknown): TopicGroup[] {
    if (!Array.isArray(list) || list.length > MAX_PROJECT_GROUPS) throw new HostError("bad_request", `topicGroups must be a list of at most ${MAX_PROJECT_GROUPS}`);
    const taken = new Set<Id>();
    const ids = new Set<Id>();
    return list.map((g: unknown) => {
      const o = g && typeof g === "object" ? (g as Record<string, unknown>) : {};
      let id = typeof o.id === "string" && o.id ? o.id.slice(0, 64) : newId("tg");
      if (ids.has(id)) id = newId("tg");
      ids.add(id);
      const description = o.description === undefined || o.description === null || o.description === "" ? "" : boundedText(o.description, "description", 2000);
      if (o.topicIds !== undefined && !Array.isArray(o.topicIds)) throw new HostError("bad_request", "topicIds must be a list of topic ids");
      const topicIds = ((o.topicIds as unknown[] | undefined) ?? []).filter((t): t is Id => {
        if (typeof t !== "string" || taken.has(t) || !this.store.getTopic(t)) return false;
        taken.add(t);
        return true;
      });
      return { id, name: boundedText(o.name, "name", 40), description, topicIds };
    });
  }

  /** 设置 → 模型 → 快速选择, without profiles that are gone. */
  private quickModels(): QuickModel[] {
    try {
      const v = JSON.parse(this.store.getKv(QUICK_MODELS_KEY)?.value ?? "[]") as unknown;
      return Array.isArray(v) ? (v as QuickModel[]).filter((q) => this.profiles.some((p) => p.id === q.profileId)) : [];
    } catch {
      return [];
    }
  }

  /** 设置 → 额度: per profile, whether its quota shows at the bottom of the left column and in Focus. */
  private quotaDisplay(): Record<string, QuotaDisplay> {
    try {
      const v = JSON.parse(this.store.getKv(QUOTA_DISPLAY_KEY)?.value ?? "{}") as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, QuotaDisplay>) : {};
    } catch {
      return {};
    }
  }

  /** Optional features the person turned off (设置 → 功能). */
  disabledFeatures(): OptionalFeature[] {
    const raw = this.store.getKv(DISABLED_FEATURES_KEY)?.value;
    if (!raw) return [];
    try {
      const ids = JSON.parse(raw) as unknown;
      return Array.isArray(ids) ? OPTIONAL_FEATURES.map((f) => f.id).filter((id) => ids.includes(id)) : [];
    } catch {
      return [];
    }
  }

  /** Features still being tried out that the person turned on (设置 → 测试功能); none by default. Unknown ids are dropped. */
  experimentalFeatures(): ExperimentalFeature[] {
    const raw = this.store.getKv(EXPERIMENTAL_FEATURES_KEY)?.value;
    if (!raw) return [];
    try {
      const ids = JSON.parse(raw) as unknown;
      return Array.isArray(ids) ? EXPERIMENTAL_FEATURES.map((f) => f.id).filter((id) => ids.includes(id)) : [];
    } catch {
      return [];
    }
  }

  /** 中转: sessions' asks go without waiting for the person (设置 → 功能). */
  teamAutoSend(): boolean {
    return this.store.getKv(TEAM_AUTO_SEND_KEY)?.value === "1";
  }

  /** 命令行适配 (设置 → 功能, agent-env.ts): on unless turned off. */
  shellHelp(): boolean {
    return readShellHelp(this.store);
  }

  featureOn(id: OptionalFeature): boolean {
    return !this.disabledFeatures().includes(id);
  }

  /** 常用预设, without those whose profile is gone (2026-11-03: the built-in Codex DeepSeek was removed; the whole list comes back on save and would be refused). */
  private presets(): SessionPreset[] {
    const raw = this.store.getKv(PRESETS_KEY)?.value;
    if (!raw) return [];
    try {
      const list = JSON.parse(raw) as unknown;
      return Array.isArray(list) ? (list as SessionPreset[]).filter((p) => this.profiles.some((x) => x.id === p?.profileId)) : [];
    } catch {
      return [];
    }
  }

  /**
   * Moves the common space to another folder, replaces the 常用预设 list, turns optional features on or off, sets the
   * scratchpad shortcut (便签) and/or how the Claude subscription signs in (sessions started from then on).
   */
  updateSettings(input: { commonDir?: unknown; devUiDir?: unknown; presets?: unknown; disabledFeatures?: unknown; experimentalFeatures?: unknown; teamAutoSend?: unknown; shellHelp?: unknown; scratchpadShortcut?: unknown; modelPrefs?: unknown; scratchpadSafeNewlines?: unknown; quotaDisplay?: unknown; quickModels?: unknown; autoCompactTokens?: unknown; autoCompactProfiles?: unknown; projectGroups?: unknown; topicGroups?: unknown; navSections?: unknown; subsessionNotes?: unknown; showBoard?: unknown; quickFilters?: unknown; pinnedTasks?: unknown; navPinChange?: unknown; attention?: unknown; autoTitle?: unknown }): StudioSettings {
    if (input.showBoard !== undefined) {
      if (typeof input.showBoard !== "boolean") throw new HostError("bad_request", "showBoard must be true or false");
      this.store.setKv(SHOW_BOARD_KEY, input.showBoard ? "1" : "0");
    }
    if (input.quickFilters !== undefined) this.store.setKv(QUICK_FILTERS_KEY, JSON.stringify(this.checkQuickFilters(input.quickFilters)));
    if (input.pinnedTasks !== undefined || input.attention !== undefined || input.navPinChange !== undefined) {
      const before = { tasks: this.pinnedTasks(), attention: this.attention().attention ?? {} };
      const ids = input.pinnedTasks === undefined ? before.tasks : input.pinnedTasks;
      if (!Array.isArray(ids) || ids.length > MAX_PINNED_TASKS || ids.some((id) => typeof id !== "string")) throw new HostError("bad_request", `pinnedTasks must be a list of at most ${MAX_PINNED_TASKS} task ids`);
      const tasks = [...new Set(ids as string[])].filter((id) => {
        const task = this.store.getTask(id);
        return task && !task.archivedAt;
      });
      const next = { ...before.attention };
      if (input.attention !== undefined) {
        const patch = input.attention;
        if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new HostError("bad_request", "attention must map task or session ids to track | also | quiet or null");
        for (const [id, level] of Object.entries(patch as Record<string, unknown>)) {
          if (level !== null && !ATTENTION_LEVELS.includes(level as AttentionLevel)) throw new HostError("bad_request", `attention levels are ${ATTENTION_LEVELS.join(" | ")} or null`);
          delete next[id];
          const entity = this.store.getTask(id) ?? this.store.getSession(id);
          if (level !== null && entity && !entity.archivedAt) next[id] = level as AttentionLevel;
        }
        if (Object.keys(next).length > MAX_ATTENTION) throw new HostError("bad_request", `关注最多记 ${MAX_ATTENTION} 件`);
      }
      const result = changeNavPins(this.store, before, tasks, next, input.navPinChange);
      this.store.transaction(() => {
        this.store.setKv(NAV_PINS_KEY, JSON.stringify(result.state));
        this.store.setKv(PINNED_TASKS_KEY, JSON.stringify(result.tasks));
        if (input.attention !== undefined) this.store.setKv(ATTENTION_KEY, JSON.stringify(next));
      });
    }
    if (input.autoTitle !== undefined) this.store.setKv(AUTO_TITLE_KEY, JSON.stringify(this.checkAutoTitle(input.autoTitle)));
    if (input.subsessionNotes !== undefined) this.store.setKv(SUBSESSION_NOTES_KEY, JSON.stringify(this.checkSubsessionNotes(input.subsessionNotes)));
    if (input.projectGroups !== undefined) this.store.setKv(PROJECT_GROUPS_KEY, JSON.stringify(this.checkProjectGroups(input.projectGroups)));
    if (input.topicGroups !== undefined) this.store.setKv(TOPIC_GROUPS_KEY, JSON.stringify(this.checkTopicGroups(input.topicGroups)));
    if (input.navSections !== undefined) {
      const list = input.navSections;
      if (!Array.isArray(list) || list.length !== NAV_SECTIONS.length || navSectionOrder(list).join() !== list.join()) throw new HostError("bad_request", `navSections 要把 ${NAV_SECTIONS.join("、")} 各写一次`);
      this.store.setKv(NAV_SECTIONS_KEY, JSON.stringify(list));
    }
    if (input.quickModels !== undefined) {
      const list = input.quickModels;
      if (!Array.isArray(list) || list.length > MAX_QUICK_MODELS) throw new HostError("bad_request", `quickModels must be a list of at most ${MAX_QUICK_MODELS}`);
      const out: QuickModel[] = [];
      for (const q of list as unknown[]) {
        const o = q && typeof q === "object" ? (q as Record<string, unknown>) : {};
        const profileId = typeof o.profileId === "string" ? o.profileId : "";
        if (!this.profiles.some((p) => p.id === profileId)) throw new HostError("bad_request", `unknown profile ${profileId}`);
        const model = o.model === null || o.model === undefined || o.model === "" ? null : typeof o.model === "string" && o.model.length <= 100 ? o.model : undefined;
        if (model === undefined) throw new HostError("bad_request", "quickModels entries are { profileId, model: string | null }");
        if (!out.some((x) => x.profileId === profileId && x.model === model)) out.push({ profileId, model });
      }
      this.store.setKv(QUICK_MODELS_KEY, JSON.stringify(out));
    }
    if (input.quotaDisplay !== undefined) {
      const patch = input.quotaDisplay;
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new HostError("bad_request", "quotaDisplay must map profile ids to { footer, focus } or null");
      const next = this.quotaDisplay();
      for (const [id, v] of Object.entries(patch as Record<string, unknown>)) {
        if (!this.profiles.some((p) => p.id === id)) throw new HostError("bad_request", `unknown profile ${id}`);
        if (v === null) delete next[id];
        else {
          const o = v as Record<string, unknown>;
          if (!o || typeof o.footer !== "boolean" || typeof o.focus !== "boolean") throw new HostError("bad_request", "quotaDisplay entries are { footer: boolean, focus: boolean }");
          if (o.modelWeekly !== undefined && typeof o.modelWeekly !== "boolean") throw new HostError("bad_request", "quotaDisplay modelWeekly is a boolean");
          next[id] = { footer: o.footer, focus: o.focus, ...(typeof o.modelWeekly === "boolean" ? { modelWeekly: o.modelWeekly } : {}) };
        }
      }
      this.store.setKv(QUOTA_DISPLAY_KEY, JSON.stringify(next));
    }
    if (input.modelPrefs !== undefined) writeModelPrefs(this.store, this.profiles.map((p) => p.id), input.modelPrefs);
    if (input.scratchpadShortcut !== undefined) this.f.scratchpad.setShortcut(input.scratchpadShortcut);
    if (input.scratchpadSafeNewlines !== undefined) this.f.scratchpad.setSafeNewlines(input.scratchpadSafeNewlines);
    if (input.autoCompactTokens !== undefined) {
      const n = input.autoCompactTokens;
      if (n !== null && (typeof n !== "number" || !Number.isInteger(n) || n < AUTO_COMPACT_MIN || n > AUTO_COMPACT_MAX)) {
        throw new HostError("bad_request", `autoCompactTokens must be null or a whole number from ${AUTO_COMPACT_MIN} to ${AUTO_COMPACT_MAX}`);
      }
      writeAutoCompact(this.store, n);
    }
    if (input.autoCompactProfiles !== undefined) {
      try {
        writeAutoCompactProfiles(this.store, this.profiles.map((p) => p.id), input.autoCompactProfiles);
      } catch (err) {
        throw new HostError("bad_request", (err as Error).message);
      }
    }
    if (input.teamAutoSend !== undefined) {
      if (typeof input.teamAutoSend !== "boolean") throw new HostError("bad_request", "teamAutoSend must be true or false");
      this.store.setKv(TEAM_AUTO_SEND_KEY, input.teamAutoSend ? "1" : "0");
    }
    if (input.shellHelp !== undefined) {
      if (typeof input.shellHelp !== "boolean") throw new HostError("bad_request", "shellHelp must be true or false");
      this.store.setKv(SHELL_HELP_KEY, input.shellHelp ? "1" : "0");
    }
    if (input.disabledFeatures !== undefined) {
      const known = OPTIONAL_FEATURES.map((f) => f.id);
      const ids = input.disabledFeatures;
      if (!Array.isArray(ids) || ids.some((id) => !known.includes(id as OptionalFeature))) throw new HostError("bad_request", `disabledFeatures must list some of: ${known.join(", ")}`);
      this.store.setKv(DISABLED_FEATURES_KEY, JSON.stringify(known.filter((id) => ids.includes(id))));
    }
    if (input.devUiDir !== undefined) {
      const dir = input.devUiDir;
      if (dir === null || dir === "") this.devUi = null;
      else {
        if (typeof dir !== "string" || !isAbsolute(dir.trim())) throw new HostError("bad_request", "开发界面目录要写完整路径，比如 G:\\PROJECT\\xxx\\studio\\packages\\ui\\dist");
        const root = resolve(dir.trim());
        if (!existsSync(join(root, "index.html"))) throw new HostError("bad_request", `这个目录里没有 index.html（界面要先构建）：${root}`);
        this.devUi = root;
      }
    }
    if (input.experimentalFeatures !== undefined) {
      const known = EXPERIMENTAL_FEATURES.map((f) => f.id);
      const ids = input.experimentalFeatures;
      if (!Array.isArray(ids) || ids.some((id) => !known.includes(id as ExperimentalFeature))) throw new HostError("bad_request", `experimentalFeatures must list some of: ${known.join(", ")}`);
      this.store.setKv(EXPERIMENTAL_FEATURES_KEY, JSON.stringify(known.filter((id) => ids.includes(id))));
    }
    if (input.presets !== undefined) {
      if (!Array.isArray(input.presets) || input.presets.length > MAX_PRESETS) throw new HostError("bad_request", `presets must be a list of at most ${MAX_PRESETS}`);
      const presets: SessionPreset[] = input.presets.map((p: unknown) => {
        const o = p && typeof p === "object" ? (p as Record<string, unknown>) : {};
        const profileId = typeof o.profileId === "string" ? o.profileId : "";
        if (!this.profiles.some((x) => x.id === profileId)) throw new HostError("bad_request", `unknown profile ${profileId}`);
        return {
          id: typeof o.id === "string" && o.id ? o.id.slice(0, 64) : newId("pre"),
          name: boundedText(o.name, "name", 40),
          profileId,
          options: sessionOptions(o.options),
        };
      });
      this.store.setKv(PRESETS_KEY, JSON.stringify(presets));
    }
    if (input.commonDir !== undefined) {
      if (typeof input.commonDir !== "string" || !input.commonDir.trim()) throw new HostError("bad_request", "commonDir must be a folder path");
      const path = resolve(input.commonDir.trim());
      if (existsSync(path) && !statSync(path).isDirectory()) throw new HostError("bad_request", `not a directory: ${path}`);
      const common = this.commonWorkspace();
      const taken = this.store.findWorkspaceByPath(path);
      if (taken && taken.id !== common.id) throw new HostError("conflict", `这个文件夹已经是项目「${taken.name}」，不能再当公共目录`);
      mkdirSync(path, { recursive: true });
      this.publish({ type: "workspace.upserted", workspace: this.store.setWorkspacePath(common.id, path) });
    }
    const settings = this.settings();
    this.publish({ type: "settings.updated", settings });
    return settings;
  }

  /** The profile's models, efforts and permissions as its CLI offers them, in the person's order and with their defaults. */
  async choices(profileId: Id): Promise<ProfileChoices> {
    // A model of a remote task's device (远程 step 2): its list is that device's; here it has none to offer.
    if (parseRemoteProfileId(profileId)) return { profileId, models: [], permissions: [], defaultPermission: "", source: "builtin" };
    if (!this.profiles.some((p) => p.id === profileId)) throw new HostError("not_found", `profile ${profileId} not found`);
    const choices = await this.wrap(() => this.runtime.choices(profileId));
    return applyModelPrefs(choices, readModelPrefs(this.store)[profileId]);
  }

  /** Quota use of the subscription profiles (GPT login, Claude token), in profile order. */
  async usage(refresh: boolean): Promise<AccountUsage[]> {
    // The profiles side by side, in profile order (2026-12-03): Gemini's agy runs took seconds and held Claude's and
    // GPT's numbers back behind them.
    const all = await Promise.all(this.profiles.map((p) => (this.runtime.usage ? this.runtime.usage(p.id, refresh).catch(() => null) : null)));
    // Claude with several accounts: one entry per account (Claude 多账号, 2026-11-03).
    return all.flatMap((u) => (Array.isArray(u) ? u : u ? [u] : []));
  }

  /** Which credentials the profiles need, and whether each is stored (the values never leave the Host). */
  credentials(): CredentialStatus[] {
    const reader = this.options.credentials;
    // The person's own channels keep their keys in their own cards (设置 → 模型 → 渠道).
    const ids = [...new Set(this.profiles.flatMap((p) => (p.credentialId && !p.custom ? [p.credentialId] : [])))];
    return ids.map((id) => ({
      id,
      usedBy: this.profiles.filter((p) => p.credentialId === id && !p.custom).map((p) => p.label),
      saved: !!reader?.read(id),
      writable: WRITABLE_CREDENTIALS.has(id) && !!reader && "write" in reader,
    }));
  }

  saveCredential(id: string, secret: unknown): CredentialStatus[] {
    const store = this.writableStore(id);
    const value = typeof secret === "string" ? secret.trim() : "";
    if (!value) throw new HostError("bad_request", "secret is required");
    if (value.length > 4096 || /\s/.test(value)) throw new HostError("bad_request", "这不像一个令牌：应是一整串不含空格和换行的字符");
    try {
      store.write(id, value);
    } catch (err) {
      if (err instanceof CredentialError) throw new HostError(err.kind === "too_long" ? "bad_request" : "internal", err.message, err.detail);
      throw err;
    }
    return this.credentials();
  }

  removeCredential(id: string): CredentialStatus[] {
    this.writableStore(id).remove(id);
    return this.credentials();
  }

  private writableStore(id: string): CredentialStore {
    const store = this.options.credentials;
    if (!WRITABLE_CREDENTIALS.has(id) || !store || !("write" in store)) throw new HostError("read_only", `credential ${id} cannot be changed from Studio`);
    return store;
  }
}
