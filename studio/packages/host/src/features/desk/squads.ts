import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DESK_CAPABILITIES, DESK_REPORTS_DIR, DESK_SNAPSHOT_DIR, DISPATCH_SQUAD, SQUAD_TEMPLATE_DIR, isCommon, type DeskCapability, type DeskSquads, type DecisionRequest, type Id, type Session, type SessionItem, type SquadMode, type SquadTemplateInfo, type SquadView } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";
import { newId, type Store } from "../../store/store.js";
import { personTyped, readLast, readMembers, readSquads, SQUAD_LAST_KEY, squadPlace, writeMembers, writeSquads, type SquadLastTurn, type SquadMemberRecord, type SquadRecord } from "../../core/squads.js";
import { openedForPersonBy, personToldFromNow, reportWhenFor } from "../sessions/service.js";
import { capabilityOf, parseTemplate, SEED_TEMPLATES, type SquadTemplate } from "./templates.js";

// 小队 (R3-4 第一批, 2026-12-03, plans/desk-squads.md): the 工作台's side of them — its 小队模板/, the records (kept in
// core/squads.ts), the reports written to _amo/reports/ without the model (A3), and _amo/squads.json. Starting one and
// what its 领队 may call live in service.ts beside the 调度's own tools.

/** How long _amo/reports/ keeps a day's file (the user took the suggestion, 12-03: 14 天). */
export const REPORT_DAYS = 14;
/** The most of a reply a report line carries. */
const REPLY_MAX = 4000;
/** The most of what the person said, or asked and answered, a line carries. */
const PERSON_MAX = 2000;
const cut = (t: string, max: number) => (t.length > max ? `${t.slice(0, max)}…` : t);
/** `git commit`'s first line: `[branch abc1234] …`, `[master (root-commit) abc1234] …`, `[detached HEAD abc1234] …`. */
const COMMIT_LINE = /^\[[^\]\n]*? ([0-9a-f]{7,40})\] /gm;

export interface SquadsContext {
  store(): Store;
  /** The 工作台 folder, and whether it is set up (reports and templates only then). */
  folder(): string;
  ready(): boolean;
  /** _amo/ to be written again. */
  changed(): void;
  log(line: string): void;
}

/** One line of _amo/reports/<小队>/<date>.jsonl (plans/desk-squads.md「对外接口」). */
export type ReportLine = { type: string; at: string } & Record<string, unknown>;

const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export class SquadKeeper {
  private pruned = new Map<string, string>();

  constructor(private readonly ctx: SquadsContext) {}

  private get store(): Store {
    return this.ctx.store();
  }

  // ---- templates

  private templateDir(): string {
    return join(this.ctx.folder(), SQUAD_TEMPLATE_DIR);
  }

  /** The two a 工作台 starts with, once: only when its 小队模板/ does not exist (a template the person deleted stays deleted). */
  seed(): void {
    if (!this.ctx.ready() || existsSync(this.templateDir())) return;
    mkdirSync(this.templateDir(), { recursive: true });
    for (const [name, text] of SEED_TEMPLATES) writeFileSync(join(this.templateDir(), name), text);
  }

  /** Every template, read now; a broken one with why. */
  templates(): Array<{ info: SquadTemplateInfo; template: SquadTemplate | null }> {
    const dir = this.templateDir();
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((n) => n.toLowerCase().endsWith(".md"))
      .sort((a, b) => a.localeCompare(b))
      .map((n) => {
        const file = `${SQUAD_TEMPLATE_DIR}/${n}`;
        try {
          const template = parseTemplate(file, readFileSync(join(dir, n), "utf8"));
          return { info: { file, name: template.name, brief: template.brief, error: null, tools: template.tools, mode: template.mode }, template };
        } catch (err) {
          return { info: { file, name: n.replace(/\.md$/i, ""), brief: "", error: err instanceof Error ? err.message : String(err) }, template: null };
        }
      });
  }

  /** A template by its name or file; refused when broken or missing. */
  template(ref: unknown): SquadTemplate {
    if (typeof ref !== "string" || !ref.trim()) throw new HostError("bad_request", `template is required: a 小队模板's name or file (${SQUAD_TEMPLATE_DIR}/ in the 工作台)`);
    const want = ref.trim().replace(/\\/g, "/");
    const all = this.templates();
    const hit = all.find((t) => t.info.file === want || t.info.file === `${SQUAD_TEMPLATE_DIR}/${want}` || t.info.file === `${SQUAD_TEMPLATE_DIR}/${want}.md` || t.info.name === want);
    if (!hit) throw new HostError("not_found", `没有小队模板「${want}」：现有 ${all.map((t) => t.info.name).join("、") || "（还没有）"}`);
    if (!hit.template) throw new HostError("bad_request", `小队模板 ${hit.info.file} 坏了：${hit.info.error}`);
    return hit.template;
  }

  /**
   * A template's file changed: the 小队 started from it take its texts (the cards follow, told with the next message);
   * one broken keeps what it had.
   */
  reload(paths: readonly string[]): void {
    if (!paths.some((p) => p.startsWith(`${SQUAD_TEMPLATE_DIR}/`))) return;
    const byFile = new Map(this.templates().flatMap((t) => (t.template ? [[t.info.file, t.template] as const] : [])));
    let touched = false;
    const next = readSquads(this.store).map((s) => {
      const t = s.endedAt ? undefined : byFile.get(s.template);
      if (!t || (t.lead === s.leadText && JSON.stringify(t.members) === JSON.stringify(s.memberText))) return s;
      touched = true;
      return { ...s, leadText: t.lead, memberText: t.members, area: t.area ? join(this.ctx.folder(), t.area) : null };
    });
    if (touched) {
      writeSquads(this.store, next);
      this.ctx.changed();
    }
  }

  /** The folder moved: the paths the cards name follow. */
  repath(): void {
    const folder = this.ctx.folder();
    const byFile = new Map(this.templates().flatMap((t) => (t.template ? [[t.info.file, t.template] as const] : [])));
    writeSquads(
      this.store,
      readSquads(this.store).map((s) => {
        const area = byFile.get(s.template)?.area;
        return { ...s, reports: join(folder, DESK_SNAPSHOT_DIR, DESK_REPORTS_DIR, s.id), area: area ? join(folder, area) : s.area };
      }),
    );
  }

  // ---- records

  live(): SquadRecord[] {
    return readSquads(this.store).filter((s) => !s.endedAt);
  }

  require(id: unknown): SquadRecord {
    const s = typeof id === "string" ? readSquads(this.store).find((x) => x.id === id || x.name === id) : undefined;
    if (!s) throw new HostError("not_found", `没有小队 ${String(id)}`);
    if (s.endedAt) throw new HostError("bad_request", `小队「${s.name}」已经解散了`);
    return s;
  }

  /** A new 小队 record (its 领队 session already known). */
  add(input: { template: SquadTemplate; name: string; mode: SquadMode; grants: DeskCapability[]; leadSessionId: Id }): SquadRecord {
    const id = newId("sq");
    const folder = this.ctx.folder();
    const squad: SquadRecord = {
      id,
      name: input.name,
      template: input.template.file,
      mode: input.mode,
      grants: DESK_CAPABILITIES.filter((c) => input.grants.includes(c)),
      groups: input.template.groups,
      leadSessionId: input.leadSessionId,
      leadText: input.template.lead,
      memberText: input.template.members,
      area: input.template.area ? join(folder, input.template.area) : null,
      reports: join(folder, DESK_SNAPSHOT_DIR, DESK_REPORTS_DIR, id),
      createdAt: new Date().toISOString(),
      endedAt: null,
    };
    writeSquads(this.store, [...readSquads(this.store), squad]);
    this.ctx.changed();
    return squad;
  }

  /** A record before it is stored (the first message of a 领队 not started yet). */
  draft(input: { template: SquadTemplate; name: string; mode: SquadMode; grants: DeskCapability[] }): SquadRecord {
    const folder = this.ctx.folder();
    return { id: "sq-new", name: input.name, template: input.template.file, mode: input.mode, grants: DESK_CAPABILITIES.filter((c) => input.grants.includes(c)), groups: input.template.groups, leadSessionId: "", leadText: input.template.lead, memberText: input.template.members, area: input.template.area ? join(folder, input.template.area) : null, reports: join(folder, DESK_SNAPSHOT_DIR, DESK_REPORTS_DIR, "<小队 id>"), createdAt: "", endedAt: null };
  }

  patch(id: Id, change: Partial<Pick<SquadRecord, "grants" | "name" | "mode" | "leadSessionId" | "endedAt">>): SquadRecord {
    let out: SquadRecord | null = null;
    writeSquads(
      this.store,
      readSquads(this.store).map((s) => {
        if (s.id !== id) return s;
        out = { ...s, ...change, ...(change.grants ? { grants: DESK_CAPABILITIES.filter((c) => change.grants!.includes(c)) } : {}) };
        return out;
      }),
    );
    if (!out) throw new HostError("not_found", `没有小队 ${id}`);
    this.ctx.changed();
    return out;
  }

  /** Capabilities from words (ids, labels or tool names); refused when one is none of them. */
  capabilities(v: unknown): DeskCapability[] {
    if (!Array.isArray(v)) throw new HostError("bad_request", `要写成数组：${DESK_CAPABILITIES.join(", ")}`);
    return v.map((x) => {
      const c = capabilityOf(x);
      if (!c) throw new HostError("bad_request", `没有「${String(x)}」这项能力：可以写 ${DESK_CAPABILITIES.join(", ")}`);
      return c;
    });
  }

  /** A 队员 joins (its 领队, or the 调度, started it); a turn it already ended is written now. */
  join(sessionId: Id, member: Omit<SquadMemberRecord, "since">): void {
    const map = readMembers(this.store);
    map[sessionId] = { ...member, since: new Date().toISOString() };
    writeMembers(this.store, map);
    this.personFromNow(sessionId);
    this.ctx.changed();
    const s = this.store.getSession(sessionId);
    if (s) this.turnEnded(s);
  }

  /**
   * While `by` starts a 队员 through desk_* (its 档 and item come with join() once started), adopt() leaves the sessions
   * it starts alone: the session is stored, and may even end a turn, before startPeer returns.
   */
  async starting<T>(by: Id, run: () => Promise<T>): Promise<T> {
    this.holding.set(by, (this.holding.get(by) ?? 0) + 1);
    try {
      return await run();
    } finally {
      const n = (this.holding.get(by) ?? 1) - 1;
      if (n > 0) this.holding.set(by, n);
      else this.holding.delete(by);
    }
  }
  private holding = new Map<Id, number>();

  /**
   * A session a 领队 started with session_start in its own task (not through desk_*) is its 队员 too: told it now, on the
   * 档 its wake rule amounts to (each turn: 自动; at a handoff: the 小队's, 半自动 when that is 自动).
   */
  adopt(s: Session): boolean {
    // One it opened for the person (forPerson: no startedBy) is its 队员 too, on 手动 (R3-4 第二批: the AMO 维护 领队 could
    // neither see nor archive those).
    const forPerson = s.startedBy ? null : openedForPersonBy(this.store, s.id);
    const by = s.startedBy ?? forPerson;
    if (!by || this.holding.has(by) || readMembers(this.store)[s.id]) return false;
    const squad = this.live().find((q) => q.leadSessionId === by);
    if (!squad) return false;
    const when = reportWhenFor(this.store, s.id);
    const mode: SquadMode = forPerson ? "manual" : when === "handoff" ? (squad.mode === "auto" ? "semi" : squad.mode) : "auto";
    this.join(s.id, { squad: squad.id, mode, item: null });
    return true;
  }

  // ---- reports (A3, A4): _amo/reports/<小队>/<day>.jsonl, one line each, without the model

  /** Appends a line to a 小队's reports of today (nothing while the 工作台 is not set up). */
  write(squadId: Id, line: ReportLine): void {
    if (!this.ctx.ready()) return;
    try {
      const dir = join(this.ctx.folder(), DESK_SNAPSHOT_DIR, DESK_REPORTS_DIR, squadId);
      mkdirSync(dir, { recursive: true });
      const day = localDay(new Date(line.at));
      appendFileSync(join(dir, `${day}.jsonl`), `${JSON.stringify(line)}\n`);
      if (this.pruned.get(dir) !== day) {
        this.pruned.set(dir, day);
        this.prune(dir);
      }
    } catch (err) {
      this.ctx.log(`desk: report not written for ${squadId}: ${String(err)}`);
    }
  }

  /** Days older than REPORT_DAYS go. */
  prune(dir: string, now = new Date()): void {
    const oldest = localDay(new Date(now.getTime() - REPORT_DAYS * 86_400_000));
    for (const name of readdirSync(dir)) {
      const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name);
      if (m && m[1]! < oldest) rmSync(join(dir, name), { force: true });
    }
  }

  /** Where a session's lines go and what it is there; null: not in a 小队 (nothing written). */
  private placeOf(sessionId: Id): { squad: Id; role: "领队" | "队员"; mode: SquadMode | null; item: string | null } | null {
    const p = squadPlace(this.store, sessionId);
    if (!p) return null;
    if (p.role === "lead") return { squad: p.squad.id, role: "领队", mode: null, item: null };
    return { squad: p.member.squad === DISPATCH_SQUAD ? DISPATCH_SQUAD : p.squad!.id, role: "队员", mode: p.member.mode, item: p.member.item };
  }

  private who(s: Session, place: NonNullable<ReturnType<SquadKeeper["placeOf"]>>): Record<string, unknown> {
    const task = s.taskId ? this.store.getTask(s.taskId) : undefined;
    const ws = this.store.getWorkspace(s.workspaceId);
    return {
      squad: place.squad,
      session: { id: s.id, title: s.title, role: place.role, ...(place.mode ? { mode: place.mode } : {}), ...(place.item ? { item: place.item } : {}) },
      task: task ? { id: task.id, title: task.title } : null,
      project: ws ? (isCommon(ws) ? "公共" : ws.name) : null,
    };
  }

  /** A turn of a 小队's session ended: one line, once (a restart neither repeats nor loses it). */
  turnEnded(s: Session): void {
    if (s.archivedAt || s.kind === "sub" || inTurnish(s)) return;
    const place = this.placeOf(s.id);
    if (!place) return;
    const [turn] = this.store.findItems(s.id, "turn", {}, { newest: true, limit: 1 });
    if (!turn || turn.type !== "turn" || turn.state === "running") return;
    const key = `desk-report-turn:${s.id}`;
    if (this.store.getKv(key)?.value === turn.id) return;
    this.store.setKv(key, turn.id);
    const n = this.store.findItems(s.id, "turn").length;
    const state = turn.state === "failed" ? "failed" : turn.state === "interrupted" ? "stopped" : s.wake?.limit ? "limit" : "done";
    const [last] = this.store.findItems(s.id, "agent", {}, { newest: true, limit: 1 });
    const reply = last && last.type === "agent" && last.createdAt >= turn.startedAt ? last.markdown.trim() : "";
    const stuck = state === "failed" || state === "limit";
    const woke = !!s.reportTo && (reportWhenFor(this.store, s.id) === "each" ? true : stuck);
    const at = turn.endedAt ?? new Date().toISOString();
    // What the person said to it directly this turn (R3-4 第二批 a: a 领队 took a 队员 following the person for one
    // overstepping): a line each, before the turn's.
    // A 领队's own: the person talks to it, it knows.
    if (place.role === "队员") for (const said of this.personSaid(s.id)) this.write(place.squad, { type: "person", at: said.at, ...this.who(s, place), text: said.text });
    this.write(place.squad, {
      type: "turn",
      at,
      ...this.who(s, place),
      turn: n,
      state,
      ...(turn.state === "failed" && turn.error ? { error: turn.error.slice(0, 500) } : {}),
      reply: reply.length > REPLY_MAX ? `${reply.slice(0, REPLY_MAX)}…` : reply,
      commits: this.commits(s.id, turn),
      woke,
    });
    const lastMap = readLast(this.store);
    lastMap[s.id] = { at, turn: n, state } satisfies SquadLastTurn;
    this.store.setKv(SQUAD_LAST_KEY, JSON.stringify(lastMap));
    this.ctx.changed();
  }

  /**
   * The person's own messages not written yet (a user item with no origin: not another session's, not a report; not its
   * first message — that one is its starter's), each cut to PERSON_MAX. By the items' order, not the turn's times: a
   * runtime may store the message after its turn's item, and give the turn's times to the second only.
   */
  private personSaid(sessionId: Id): Array<{ at: string; text: string }> {
    const key = `desk-report-person:${sessionId}`;
    const after = Number(this.store.getKv(key)?.value ?? "0");
    const users = this.store.findItems(sessionId, "user");
    const first = users[0]?.id;
    const last = users.at(-1);
    if (last && last.seq > after) this.store.setKv(key, String(last.seq));
    return users.flatMap((u) => {
      const text = u.id !== first && u.seq > after ? personTyped(u) : null;
      return text ? [{ at: u.createdAt, text: cut(text, PERSON_MAX) }] : [];
    });
  }

  /**
   * From now on (a session entering a 小队): what was said to it before is not this 小队's — not in its reports, and not
   * with its next report to its 领队 either (R3-22: 设为领队 takes in sessions it opened before).
   */
  private personFromNow(sessionId: Id): void {
    const [last] = this.store.findItems(sessionId, "user", {}, { newest: true, limit: 1 });
    if (last) this.store.setKv(`desk-report-person:${sessionId}`, String(last.seq));
    personToldFromNow(this.store, sessionId);
  }

  /**
   * A question of a 小队's session (A4): a line when it is asked, and one when the person answered or declined it (or the
   * AI took it back). Its 领队 is not woken: the answer goes to the one that asked.
   */
  decision(d: DecisionRequest): void {
    // Published once when asked, again when changed (改过: not written again) and when settled — nothing to keep.
    if (!d.squad || (d.state === "open" && d.editedAt)) return;
    const now = d.state === "open" ? "asked" : d.state;
    const s = this.store.getSession(d.sessionId);
    const task = d.taskId ? this.store.getTask(d.taskId) : undefined;
    const base = { squad: d.squad.id, session: { id: d.sessionId, title: s?.title ?? null, role: d.squad.role, ...(d.squad.item ? { item: d.squad.item } : {}) }, task: task ? { id: task.id, title: task.title } : null, decision: d.id };
    if (now === "asked") this.write(d.squad.id, { type: "asked", at: d.createdAt, ...base, question: cut(d.question, PERSON_MAX), options: d.options });
    else this.write(d.squad.id, { type: "answered", at: d.answeredAt ?? d.withdrawnAt ?? new Date().toISOString(), ...base, question: cut(d.question.split("\n")[0] ?? "", 200), state: d.state, ...(d.answer ? { answer: cut(d.answer, PERSON_MAX) } : {}), ...(d.declineReason ? { reason: d.declineReason } : {}) });
  }

  /** The commits a turn made, as its commands printed them (worktrees too); best effort, never made up. */
  private commits(sessionId: Id, turn: Extract<SessionItem, { type: "turn" }>): string[] {
    const out: string[] = [];
    for (const item of this.store.findItems(sessionId, "tool")) {
      if (item.type !== "tool" || item.createdAt < turn.startedAt || !item.detail) continue;
      for (const m of item.detail.matchAll(COMMIT_LINE)) if (!out.includes(m[1]!)) out.push(m[1]!);
    }
    return out;
  }

  /** handoff_submit by a 小队's session (stuck or not), and whether its caller was woken. */
  handoff(s: Session, summary: string, stuck: boolean, woke: boolean): void {
    const place = this.placeOf(s.id);
    if (!place) return;
    this.write(place.squad, { type: stuck ? "stuck" : "handoff", at: new Date().toISOString(), ...this.who(s, place), text: summary, woke });
  }

  /** Something about the 小队 itself: started, ended, given or denied capabilities, its 领队 changed. */
  event(squadId: Id, what: string, detail: Record<string, unknown> = {}): void {
    this.write(squadId, { type: what, at: new Date().toISOString(), squad: squadId, ...detail });
  }

  // ---- what the panel and _amo/squads.json show

  view(): DeskSquads {
    const templates = this.ctx.ready() ? this.templates().map((t) => t.info) : [];
    const squads: SquadView[] = this.live().map((s) => {
      const lead = this.store.getSession(s.leadSessionId);
      const task = lead?.taskId ? this.store.getTask(lead.taskId) : undefined;
      const ws = lead ? this.store.getWorkspace(lead.workspaceId) : undefined;
      const members = Object.values(readMembers(this.store)).filter((m) => m.squad === s.id).length;
      return {
        id: s.id,
        name: s.name,
        template: s.template,
        mode: s.mode,
        grants: s.grants,
        lead: { sessionId: s.leadSessionId, title: lead?.title ?? "（找不到这个会话）", taskId: task?.id ?? null, task: task?.title ?? null, project: ws ? (isCommon(ws) ? "公共" : ws.name) : null, archived: !!lead?.archivedAt },
        members,
        createdAt: s.createdAt,
      };
    });
    return { squads, templates };
  }

  /**
   * _amo/squads.json (plans/desk-squads.md「对外接口」, the user 12-03: 页面以后可能连本机别的服务…格式按对外接口来定):
   * what a page needs to draw the 小队 itself, versioned.
   */
  snapshot(at = new Date()): Record<string, unknown> {
    const members = readMembers(this.store);
    const last = readLast(this.store);
    const sessionOf = (id: Id) => {
      const s = this.store.getSession(id);
      const task = s?.taskId ? this.store.getTask(s.taskId) : undefined;
      const ws = s ? this.store.getWorkspace(s.workspaceId) : undefined;
      return {
        sessionId: id,
        title: s?.title ?? null,
        taskId: task?.id ?? null,
        task: task?.title ?? null,
        projectId: ws?.id ?? null,
        project: ws ? (isCommon(ws) ? "公共" : ws.name) : null,
        status: s?.status ?? null,
        archived: !!s?.archivedAt,
        lastTurn: last[id] ?? null,
      };
    };
    const membersOf = (squad: Id) =>
      Object.entries(members)
        .filter(([, m]) => m.squad === squad)
        .map(([id, m]) => ({ ...sessionOf(id), mode: m.mode, item: m.item, since: m.since }));
    const reportsOf = (id: Id) => `${DESK_SNAPSHOT_DIR}/${DESK_REPORTS_DIR}/${id}`;
    return {
      version: 1,
      generatedAt: at.toISOString(),
      squads: this.live().map((s) => ({
        id: s.id,
        name: s.name,
        template: s.template,
        mode: s.mode,
        grants: s.grants,
        groups: s.groups,
        area: s.area,
        reports: reportsOf(s.id),
        createdAt: s.createdAt,
        lead: sessionOf(s.leadSessionId),
        members: membersOf(s.id),
      })),
      dispatch: { id: DISPATCH_SQUAD, reports: reportsOf(DISPATCH_SQUAD), members: membersOf(DISPATCH_SQUAD) },
      templates: this.ctx.ready() ? this.templates().map((t) => t.info) : [],
    };
  }
}

/** Still in its turn (the line waits for its end). */
function inTurnish(s: Session): boolean {
  return !(s.status === "idle" || s.status === "completed" || s.status === "interrupted" || s.status === "error");
}
