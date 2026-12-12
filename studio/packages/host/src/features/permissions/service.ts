import { permissionRuleLabel, type Id, type PermissionGroup, type PermissionProject, type PermissionProposal, type PermissionRule, type PermissionRuleInput, type PermissionRuleRef, type PermissionShell, type PermissionsState, type PermissionTrial, type SessionItem } from "@amo-studio/protocol";
import { dirname } from "node:path";
import type { ApprovalAsk } from "../../core/approval-rules.js";
import { Feature } from "../../core/feature.js";
import { boundedText, HostError } from "../../core/shared.js";
import { newId } from "../../store/store.js";
import { ASK_GROUPS, matchCommand, matchRead, matchWorkflow, proposalsFor, readable, ruleProblem, scriptsOf, workflowPath, type Verdict } from "./match.js";
import { inProject, pathKey, projectKey, projectLabel } from "./project.js";

const GROUPS_OFF_KEY = "permissions.groups-off";
/** The approval log is kept this long. */
const LOG_DAYS = 30;
const MAX_RULES_AT_ONCE = 50;
const MAX_TEXT = 8000;
/** Permissions in which the person wants nothing changed: rules do not count there. */
const READ_ONLY = new Set(["read-only", "plan"]);

/**
 * 审批规则 (R5-3, plans/permissions.md): the person's rules, and the answer to a model's request by them. A rule only ever
 * turns a question into an approval; whatever goes wrong here, the person is asked as before. No MCP tools: an AI
 * cannot add, change or switch off a rule.
 */
export class PermissionsFeature extends Feature {
  /** Requests waiting for the person, as the model wrote them: for the card's proposal, and to let through with a new rule. */
  private readonly waiting = new Map<string, ApprovalAsk>();
  /** Waiting requests a new rule is approving just now. */
  private readonly released = new Map<string, PermissionRuleRef[]>();

  watch(): void {
    this.host.on("event", (e) => {
      if (e.type === "item.updated" && e.item.type === "approval" && e.item.state !== "pending") this.answered(e.item);
    });
  }

  /** ApprovalRules for the runtimes. */
  check(ask: ApprovalAsk): PermissionRuleRef[] | null {
    try {
      const refs = this.decide(ask);
      if (refs) this.record(ask, "accepted", refs);
      else this.waiting.set(keyOf(ask.sessionId, ask.approvalId), ask);
      return refs;
    } catch (err) {
      this.log(`permissions: ${ask.sessionId} not checked: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** A read-only preflight for an atomic command batch: unlike check, it never records or waits for an approval. */
  preview(ask: ApprovalAsk): PermissionRuleRef[] | null {
    try {
      const refs = this.decide(ask);
      return refs?.length ? refs : null;
    } catch (err) {
      this.log(`permissions: ${ask.sessionId} preflight not checked (details omitted)`);
      return null;
    }
  }

  private decide(ask: ApprovalAsk): PermissionRuleRef[] | null {
    if (!this.writable(ask.sessionId)) return null;
    const { project, home, unplaced } = this.placeOf(ask);
    if (ask.kind === "read") {
      // A full path, read by Gemini's own tool: where the request runs does not change what it reads.
      const rule = matchRead(ask.text, this.rulesFor(home));
      return rule ? [refOf(rule)] : null;
    }
    if (ask.kind === "workflow") {
      // Where it runs is known: the project's rules, as for a command; not known: by where the script is (R5-9).
      const rule = matchWorkflow(ask.text, unplaced ? this.rulesAt(ask.text, home) : this.rulesFor(project));
      return rule ? [refOf(rule)] : null;
    }
    const verdict = this.match(ask);
    return verdict.allowed ? verdict.rules.map(refOf) : null;
  }

  private match(ask: ApprovalAsk): Verdict {
    const { cwd, project, home, unplaced } = this.placeOf(ask);
    // Not known where it runs: of the session's rules only what asks; what allows comes from where the script is. Known:
    // the project's rules only (the re-review #1451: a 全局 rule switched off here is not found again by the script).
    if (!unplaced) return matchCommand(ask.text, { shell: ask.shell, cwd, groups: this.groupsOn(), rules: this.rulesFor(project), inside: (p) => !!project && inProject(p, project) });
    const rules = this.rulesFor(home).filter((r) => r.effect === "ask");
    return matchCommand(ask.text, { shell: ask.shell, cwd, groups: this.groupsOn(), rules, inside: () => false, unplaced, scriptRules: (p) => this.rulesAt(p, home) });
  }

  /**
   * Where a request runs, and the project whose rules count: the session's, when the command starts inside it. `home`:
   * the session's project. `unplaced`: the runtime could not tell where it runs (ApprovalAsk.cwd null).
   */
  private placeOf(ask: ApprovalAsk): { cwd: string | null; project: string | null; home: string | null; unplaced: boolean } {
    const folder = this.requireWorkspace(this.requireSession(ask.sessionId).workspaceId).path;
    const home = projectKey(folder);
    if (ask.cwd === null) return { cwd: null, project: null, home, unplaced: true };
    const cwd = ask.cwd ?? folder;
    return { cwd, project: home && inProject(cwd, home) ? home : null, home, unplaced: false };
  }

  /**
   * For a request whose folder is not known only (R5-9, the lead 2026-12-09): 全局's rules and those of the projects
   * `path` is in, a script's or a workflow's by where the file really is. A 全局 rule switched off in one of them, or in
   * the session's project (`home`, the re-review #1451), does not count.
   */
  private rulesAt(path: string, home: string | null): PermissionRule[] {
    const keys = this.projects().map((p) => p.key).filter((k) => inProject(path, k));
    const off = home ? [...keys, home] : keys;
    return this.store.listPermissionRules().filter((r) => r.enabled && (r.project === null ? !off.some((k) => r.offIn.includes(k)) : keys.includes(r.project)));
  }

  private writable(sessionId: Id): boolean {
    return !READ_ONLY.has(this.requireSession(sessionId).options?.permission ?? "");
  }

  private rulesFor(project: string | null): PermissionRule[] {
    return this.store.listPermissionRules().filter((r) => r.enabled && (r.project === null ? r.effect === "ask" || !project || !r.offIn.includes(project) : r.project === project));
  }

  /** Groups of 总是问我 the person switched off. */
  private groupsOff(): string[] {
    const v = this.store.getKv(GROUPS_OFF_KEY)?.value;
    return v ? (JSON.parse(v) as string[]) : [];
  }

  private groupsOn(): Set<string> {
    const off = this.groupsOff();
    return new Set(ASK_GROUPS.map((g) => g.id).filter((id) => !off.includes(id)));
  }

  /** A request the person (or a new rule) answered. */
  private answered(item: Extract<SessionItem, { type: "approval" }>): void {
    const key = keyOf(item.sessionId, item.approvalId);
    const ask = this.waiting.get(key);
    if (!ask) return;
    this.waiting.delete(key);
    const refs = this.released.get(key) ?? [];
    this.released.delete(key);
    try {
      if (refs.length) this.host.replaceItem({ ...item, rules: refs });
      this.record(ask, item.state, refs);
    } catch (err) {
      this.log(`permissions: ${item.sessionId} not recorded: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private record(ask: ApprovalAsk, state: string, rules: PermissionRuleRef[]): void {
    const at = new Date().toISOString();
    this.store.transaction(() => {
      this.store.addPermissionLog({ sessionId: ask.sessionId, at, kind: ask.kind, text: ask.text, state, by: rules.length ? "rule" : "person", rules }, new Date(Date.now() - LOG_DAYS * 86_400_000).toISOString());
      for (const { id } of rules) {
        const rule = this.store.listPermissionRules().find((r) => r.id === id);
        if (rule) this.store.putPermissionRule({ ...rule, used: rule.used + 1, lastUsedAt: at, lastText: ask.text.slice(0, 500) });
      }
    });
  }

  // ---- what the person sees and changes ----

  state(): PermissionsState {
    const rules = this.store.listPermissionRules();
    const on = this.groupsOn();
    const groups = ASK_GROUPS.map(({ id, label, description }): PermissionGroup => ({ id, label, description, enabled: on.has(id) }));
    return { rules, groups, projects: this.projects(rules) };
  }

  private projects(rules: PermissionRule[] = this.store.listPermissionRules()): PermissionProject[] {
    const found = new Map<string, PermissionProject>();
    for (const ws of this.store.listWorkspaces()) {
      const key = ws.archivedAt ? null : projectKey(ws.path);
      if (!key) continue;
      const p = found.get(key) ?? { key, label: ws.name, paths: [] };
      // The main checkout gives the name; a worktree's only until it is found.
      if (key.startsWith("git:") && pathKey(ws.path) === dirname(key.slice(4)).replace(/\\/g, "/")) p.label = ws.name;
      p.paths.push(ws.path);
      found.set(key, p);
    }
    // Rules of a project that is archived or gone: still to be seen and deleted.
    for (const r of rules) if (r.project && !found.has(r.project)) found.set(r.project, { key: r.project, label: projectLabel(r.project), paths: [] });
    return [...found.values()];
  }

  /** Saves all or none. From a card: its request is approved, and so is what else waits and is allowed now. */
  async create(body: Record<string, unknown>): Promise<PermissionsState> {
    const list = body.rules;
    if (!Array.isArray(list) || !list.length || list.length > MAX_RULES_AT_ONCE) throw new HostError("bad_request", `rules 要是 1 到 ${MAX_RULES_AT_ONCE} 条`);
    const inputs = list.map((r) => this.input(r));
    const from = body.approval as { sessionId?: unknown; approvalId?: unknown } | undefined;
    const ask = from ? this.waiting.get(keyOf(String(from.sessionId), String(from.approvalId))) : undefined;
    if (from && !ask) throw new HostError("conflict", "这个请求已经不在等你了，规则没有存");
    this.store.transaction(() => {
      const have = this.store.listPermissionRules();
      for (const i of inputs) {
        const same = have.find((r) => r.effect === i.effect && r.kind === i.kind && r.text === i.text && r.project === i.project);
        this.store.putPermissionRule(same ? { ...same, enabled: true } : { ...i, id: newId("pr"), enabled: true, offIn: [], createdAt: new Date().toISOString(), used: 0 });
      }
    });
    if (ask) {
      await this.wrap(() => this.runtime.respondApproval(ask.sessionId, ask.approvalId, "accept"), "conflict");
      await this.releaseWaiting();
    }
    return this.state();
  }

  private async releaseWaiting(): Promise<void> {
    for (const [key, ask] of [...this.waiting]) {
      try {
        const refs = this.decide(ask);
        if (!refs) continue;
        this.released.set(key, refs);
        await this.runtime.respondApproval(ask.sessionId, ask.approvalId, "accept");
      } catch (err) {
        this.released.delete(key);
        this.log(`permissions: ${ask.sessionId} still waits: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  update(id: Id, body: Record<string, unknown>): PermissionsState {
    const rule = this.requireRule(id);
    const next = { ...rule, ...(body.rule === undefined ? {} : this.input(body.rule)) };
    if (body.enabled !== undefined) next.enabled = bool(body.enabled);
    if (body.offIn !== undefined) {
      if (!Array.isArray(body.offIn) || body.offIn.some((k) => typeof k !== "string")) throw new HostError("bad_request", "offIn 要是项目的列表");
      next.offIn = [...new Set(body.offIn as string[])];
    }
    this.store.putPermissionRule(next);
    return this.state();
  }

  remove(id: Id): PermissionsState {
    this.requireRule(id);
    this.store.deletePermissionRule(id);
    return this.state();
  }

  setGroup(id: string, body: Record<string, unknown>): PermissionsState {
    if (!ASK_GROUPS.some((g) => g.id === id)) throw new HostError("not_found", `没有这一组：${id}`);
    const off = this.groupsOff().filter((x) => x !== id);
    this.store.setKv(GROUPS_OFF_KEY, JSON.stringify(bool(body.enabled) ? off : [...off, id]));
    return this.state();
  }

  /** 试一条命令: as if a session of the project asked. */
  trial(body: Record<string, unknown>): PermissionTrial {
    const command = boundedText(body.command, "command", MAX_TEXT);
    const project = this.projectInput(body.project);
    const shell = body.shell === "bash" || body.shell === "powershell" ? (body.shell as PermissionShell) : null;
    const cwd = this.projects().find((p) => p.key === project)?.paths[0] ?? null;
    const v = matchCommand(command, { shell, cwd, groups: this.groupsOn(), rules: this.rulesFor(project), inside: (p) => !!project && inProject(p, project) });
    return v.allowed ? { allowed: true, why: "会直接放行", rules: v.rules.map(refOf) } : { allowed: false, why: v.why, rules: [] };
  }

  proposal(sessionId: Id, approvalId: string): PermissionProposal {
    this.requireSession(sessionId);
    const ask = this.waiting.get(keyOf(sessionId, approvalId));
    const projects = this.projects();
    const no = (why: string): PermissionProposal => ({ project: null, projects, parts: [], why });
    if (!ask) return no("这个请求不能存成规则（只有普通命令、读文件和写在文件里的工作流脚本可以；在别的电脑上跑的任务，规则在那台电脑上加）");
    if (!this.writable(sessionId)) return no("只读和只做计划的会话里，规则不生效");
    const place = this.placeOf(ask);
    // Not known where it runs: the session's project when the script is in it, as that is where its rule would count.
    const scripts = ask.kind === "workflow" ? [ask.text] : ask.kind === "command" ? scriptsOf(ask.text, ask.shell) : [];
    const key = place.unplaced ? (place.home && scripts.length && scripts.every((s) => inProject(s, place.home!)) ? place.home : null) : place.project;
    const project = projects.find((p) => p.key === key) ?? null;
    if (ask.kind === "read") {
      const real = readable(ask.text);
      const text = dirname(ask.text).replace(/\\/g, "/");
      const problem = real ? ruleProblem({ effect: "allow", kind: "read", text }) : "这个文件不在了，或者放着登录信息、密钥";
      return problem ? no(problem) : { project, projects, parts: [{ raw: ask.text, choices: [{ kind: "read", text }] }] };
    }
    if (ask.kind === "workflow") {
      const text = ask.text.trim().replace(/\\/g, "/");
      return workflowPath(text) ? { project, projects, parts: [{ raw: ask.text, choices: [{ kind: "workflow", text }] }] } : no("这个工作流脚本的路径存不成规则（不是完整路径，或者在放登录信息、密钥的地方）");
    }
    const v = this.match(ask);
    if (v.allowed) return no("已经有规则允许它了，直接点批准");
    const parts = proposalsFor(v.missing, v.shell, { cwd: place.cwd, inside: (p) => !!place.project && inProject(p, place.project), ...(place.unplaced ? { unplaced: true } : {}) });
    if (!parts.length) {
      if (place.unplaced) return no("这个子 agent 在哪个目录跑看不出来：只有「脚本完整路径」的规则能放行它，参数也要写完整路径");
      return no(v.missing.length ? "这条命令存不成规则：能跑任意代码，或者带着会写文件、放着密钥的参数" : `${v.why}，存不成规则`);
    }
    return { project, projects, parts };
  }

  private requireRule(id: Id): PermissionRule {
    const rule = this.store.listPermissionRules().find((r) => r.id === id);
    if (!rule) throw new HostError("not_found", "没有这条规则");
    return rule;
  }

  private input(value: unknown): PermissionRuleInput {
    const b = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    const { effect, kind } = b;
    if (effect !== "allow" && effect !== "ask") throw new HostError("bad_request", "effect 要是 allow 或 ask");
    if (kind !== "prefix" && kind !== "exact" && kind !== "script" && kind !== "read" && kind !== "workflow") throw new HostError("bad_request", "kind 不认识");
    const text = boundedText(b.text, "text", MAX_TEXT).trim();
    const problem = ruleProblem({ effect, kind, text });
    if (problem) throw new HostError("bad_request", `${text}：${problem}`);
    return { effect, kind, text, project: this.projectInput(b.project) };
  }

  private projectInput(value: unknown): string | null {
    if (value === null) return null;
    if (typeof value !== "string" || !this.projects().some((p) => p.key === value)) throw new HostError("bad_request", "没有这个项目");
    return value;
  }
}

const keyOf = (sessionId: Id, approvalId: string) => `${sessionId} ${approvalId}`;
const refOf = (rule: PermissionRule): PermissionRuleRef => ({ id: rule.id, label: permissionRuleLabel(rule) });

function bool(value: unknown): boolean {
  if (typeof value !== "boolean") throw new HostError("bad_request", "enabled 要是 true 或 false");
  return value;
}
