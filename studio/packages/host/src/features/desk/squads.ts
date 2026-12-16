import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asyncAnswerText, DESK_CAPABILITIES, DESK_CAPABILITY_TOOL, DESK_REPORTS_DIR, DESK_SNAPSHOT_DIR, DISPATCH_SQUAD, SQUAD_STATE_LABEL, SQUAD_TEMPLATE_DIR, isCommon, type ArchivedSquad, type SquadTopic, type DeskCapability, type DeskSquads, type DecisionRequest, type Id, type ModelProfile, type Session, type SessionItem, type SquadMode, type MemberRole, type SquadRecap, type SquadTemplateInfo, type SquadView } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";
import { newId, type Store } from "../../store/store.js";
import { itemsOf, personTyped, readLast, readMembers, readSquads, SQUAD_HANDOFF_KEY, SQUAD_LAST_KEY, squadLedBy, squadPlace, writeMembers, writeSquads, type SquadHandoff, type SquadLastTurn, type SquadMemberRecord, type SquadRecord } from "../../core/squads.js";
import { openedForPersonBy, personToldFromNow, reportWhenFor } from "../sessions/service.js";
import { handoffOf, peopleOf, personOf, readPass } from "./people.js";
import { membersOn, noteLeadChat, readLeadChat, readTold, recapOf, tell, toldWho } from "./lead-words.js";
import { modelOf } from "./snapshot.js";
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
/**
 * The most of a 派活's message its line carries (R6-22, 2026-12-16). It is read to look back at how work was given, so it
 * is whole in practice: session_start and session_send take 20 000 characters themselves. Only desk_message has no limit
 * of its own; one cut says how long it was (`truncated`).
 */
export const ASSIGN_MAX = 20_000;

/** A message that gave a 队员 work (R6-22): who wrote it, with which tool, when, and its words. */
export interface Assignment {
  by: Id;
  via: "desk_session_start" | "desk_task_create" | "session_start" | "desk_message" | "session_send";
  at: string;
  text: string;
  /** The 事项 it gives, when that is not (yet) the one it is on: a message that waits for the turn it is in. */
  item?: string;
}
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

/** The desk_* tools a 小队's 领队 is listed; null: no 领队, none. */
// desk_squad_update too (R5-27), for 人定的 alone: updateSquad refuses a 领队 anything else.
export const leadTools = (squad: SquadRecord | null): Set<string> => new Set(squad ? [...squad.grants.map((c) => DESK_CAPABILITY_TOOL[c]), "desk_tell", "desk_squad_update"] : []);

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
    const s = this.find(id, "live");
    if (s.endedAt) throw new HostError("bad_request", `小队「${s.name}」已经归档了：要接着用，先恢复它`);
    return s;
  }

  /**
   * By id, or by name as a 调度 may write it: among those it can mean (`want`: to change or 归档 one, the live ones; to 恢复
   * one, the archived), else the others. Several of one name: refused rather than guessed (R4-6, since they can be 改名).
   */
  find(id: unknown, want: "live" | "archived"): SquadRecord {
    const all = readSquads(this.store);
    const byId = all.find((x) => x.id === id);
    if (byId) return byId;
    const named = all.filter((x) => x.name === id);
    const meant = named.filter((x) => !x.endedAt === (want === "live"));
    const hits = meant.length ? meant : named;
    if (!hits.length) throw new HostError("not_found", `没有小队 ${String(id)}`);
    if (hits.length > 1) throw new HostError("conflict", `有 ${hits.length} 个小队叫「${String(id)}」（${hits.map((x) => x.id).join("、")}）：用 id 说是哪一个`);
    return hits[0]!;
  }

  /** Its 领队 and 队员, wherever they are. */
  peopleIn(squad: SquadRecord): Session[] {
    const members = readMembers(this.store);
    return [squad.leadSessionId, ...Object.keys(members).filter((id) => members[id]!.squad === squad.id)].flatMap((id) => this.store.getSession(id) ?? []);
  }

  /** What a template gives a 领队; nothing when it is gone or broken. */
  templateTools(file: string): DeskCapability[] {
    return this.templates().find((t) => t.info.file === file)?.template?.tools ?? [];
  }

  /** Its 领队 did not start after all: no record, no reports. */
  drop(squad: SquadRecord): void {
    writeSquads(this.store, readSquads(this.store).filter((s) => s.id !== squad.id));
    rmSync(squad.reports, { recursive: true, force: true });
    this.ctx.changed();
  }

  /** A new 小队 record (its 领队 session already known; `id`: the one its 领队 was started in). */
  add(input: { id?: Id; template: SquadTemplate; name: string; mode: SquadMode; grants: DeskCapability[]; leadSessionId: Id; background?: string }): SquadRecord {
    const id = input.id ?? newId("sq");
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
      ...(input.background ? { background: input.background } : {}),
    };
    writeSquads(this.store, [...readSquads(this.store), squad]);
    this.ctx.changed();
    return squad;
  }

  /** A record before it is stored (the first message of a 领队 not started yet). */
  draft(input: { id?: Id; template: SquadTemplate; name: string; mode: SquadMode; grants: DeskCapability[]; background?: string }): SquadRecord {
    const folder = this.ctx.folder();
    return { id: input.id ?? "sq-new", name: input.name, template: input.template.file, mode: input.mode, grants: DESK_CAPABILITIES.filter((c) => input.grants.includes(c)), groups: input.template.groups, leadSessionId: "", leadText: input.template.lead, memberText: input.template.members, area: input.template.area ? join(folder, input.template.area) : null, reports: join(folder, DESK_SNAPSHOT_DIR, DESK_REPORTS_DIR, input.id ?? "<小队 id>"), createdAt: "", endedAt: null, ...(input.background ? { background: input.background } : {}) };
  }

  patch(id: Id, change: Partial<Pick<SquadRecord, "grants" | "name" | "firstName" | "mode" | "leadSessionId" | "endedAt" | "archivedGrants" | "topicId" | "background" | "decided">>): SquadRecord {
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

  /**
   * A 队员 joins (its 领队, or the 调度, started it); a turn it already ended is written now. `since`: from before its first
   * message was written — 小队动态 puts what the 领队 said under the 事项 it was on at that time (R4-33, 2026-12-09: taken
   * after, the message was some ms too early in 5 of 40 and not shown). `assigned`: its first message, written before
   * that turn's line.
   */
  join(sessionId: Id, member: Omit<SquadMemberRecord, "since">, since = new Date().toISOString(), assigned?: Assignment): void {
    const map = readMembers(this.store);
    map[sessionId] = { ...member, since, items: member.item ? [{ item: member.item, since }] : [] };
    writeMembers(this.store, map);
    this.personFromNow(sessionId);
    this.ctx.changed();
    if (assigned) this.assigned(sessionId, assigned);
    const s = this.store.getSession(sessionId);
    if (s) this.turnEnded(s);
  }

  /**
   * The message that gave a 队员 its work, as its 领队 (or the 调度) wrote it (R6-22; the 「AMO 开发」 小队 looks back at its
   * prompts): a line of the reports — without the card and Studio's own lines that go into the session with it.
   */
  assigned(sessionId: Id, a: Assignment): void {
    const place = this.placeOf(sessionId);
    const s = this.store.getSession(sessionId);
    const text = a.text.trim();
    if (place?.role !== "队员" || !s || !text) return;
    this.write(place.squad, { type: "assign", at: a.at, ...this.who(s, { ...place, item: a.item ?? place.item }), by: a.by, via: a.via, text: text.slice(0, ASSIGN_MAX), ...(text.length > ASSIGN_MAX ? { truncated: text.length } : {}) });
  }

  private editMember(sessionId: Id, change: (m: SquadMemberRecord) => SquadMemberRecord): void {
    const map = readMembers(this.store);
    const m = map[sessionId];
    if (!m) return;
    map[sessionId] = change(m);
    writeMembers(this.store, map);
    this.ctx.changed();
  }

  /**
   * The person gives a 队员 another 档 (R4-14, 2026-12-08, the user: 「我是否能够直接切换它让它生效」). Whom it asks goes by the
   * new one at once (core/squads.ts asksLeadFirst); its card comes with its next message (squadStamp). Nobody is woken.
   */
  setMode(sessionId: Id, mode: SquadMode): void {
    const place = this.placeOf(sessionId);
    const s = this.store.getSession(sessionId);
    if (place?.role !== "队员" || !s) throw new HostError("bad_request", "只有小队的队员有档位");
    if (place.mode === mode) return;
    this.editMember(sessionId, (m) => ({ ...m, mode, modeAt: new Date().toISOString() }));
    this.write(place.squad, { type: "mode", at: new Date().toISOString(), ...this.who(s, { ...place, mode }), by: "person", before: place.mode, after: mode });
  }

  /**
   * A question the model asked with its own tool (AskUserQuestion, Codex's) by a 小队's session (R4-14): the lines
   * decision_request leaves, `questionItem` naming it instead of `decision`. Not plan reviews and forms.
   */
  question(q: Extract<SessionItem, { type: "question" }>): void {
    if (!q.questions?.length || q.source === "plan-review") return;
    const place = this.placeOf(q.sessionId);
    const s = this.store.getSession(q.sessionId);
    if (!place || !s) return;
    const asked = q.questions;
    const base = { ...this.who(s, place), questionItem: q.id };
    if (q.state === "pending") return this.write(place.squad, { type: "asked", at: q.createdAt, ...base, question: cut(asked.map((x) => x.question).join("\n"), PERSON_MAX), options: asked.length === 1 ? asked[0]!.options.map((o) => o.label) : [] });
    const answer = asyncAnswerText(asked, q.answers ?? []);
    this.write(place.squad, { type: "answered", at: new Date().toISOString(), ...base, question: cut(asked[0]!.question.split("\n")[0] ?? "", 200), state: q.state, ...(q.state === "answered" && q.answers ? { answer: cut(answer, PERSON_MAX) } : {}), ...(q.reason ? { reason: q.reason } : {}) });
  }

  /**
   * A 队员 is given its next 事项 with a message (R3-25). `later`: the message waits for the turn it is in to end, and so
   * does the 事项 — a handoff before then is still of the one it is on. `since`: from before the message, as join's.
   */
  give(sessionId: Id, item: string, later: boolean, since?: string): void {
    this.editMember(sessionId, (m) => (later ? { ...m, next: [...(m.next ?? []), item] } : onto(m, item, since)));
  }

  /**
   * Its 角色预设 for the work it is given now (R5-27, desk_message's role): at once, so the message that gives it the work
   * carries the card that changed (its role update) — a message that waits for its turn too.
   */
  setPreset(sessionId: Id, preset: MemberRole): void {
    if (readMembers(this.store)[sessionId]?.preset === preset) return;
    this.editMember(sessionId, (m) => ({ ...m, preset }));
  }

  /** Its turn is over: what waited for that is what it is on now. */
  settleItems(s: Session): void {
    if (inTurnish(s) || !readMembers(this.store)[s.id]?.next?.length) return;
    this.editMember(s.id, ({ next = [], ...m }) => next.reduce((on, item) => onto(on, item), m as SquadMemberRecord));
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
    const [turn, earlier] = this.store.findItems(s.id, "turn", {}, { newest: true, limit: 2 });
    if (!turn || turn.type !== "turn" || turn.state === "running") return;
    const key = `desk-report-turn:${s.id}`;
    const told = this.store.getKv(key)?.value;
    if (told === turn.id) return;
    // Counted on from the last line's turn: counting them all reads the whole conversation (R4-18).
    const before = readLast(this.store)[s.id]?.turn;
    const toldTurn = told && before ? this.store.getItem(told) : undefined;
    const n = (toldTurn && before ? before : 0) + this.store.findItems(s.id, "turn", {}, { after: toldTurn?.seq ?? 0 }).length;
    this.store.setKv(key, turn.id);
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
      commits: this.commits(s.id, turn, earlier?.seq ?? 0),
      woke,
    });
    if (place.role === "领队") noteLeadChat(this.store, this.viewOf(place.squad));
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
    const users = this.store.findItems(sessionId, "user", {}, { after });
    const first = this.store.findItems(sessionId, "user", {}, { limit: 1 })[0]?.id;
    const last = users.at(-1);
    if (last) this.store.setKv(key, String(last.seq));
    return users.flatMap((u) => {
      const text = u.id !== first ? personTyped(u) : null;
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
    const base = { squad: d.squad.id, session: { id: d.sessionId, title: s?.title ?? null, role: d.squad.role, ...(d.squad.item ? { item: d.squad.item } : {}) }, task: task ? { id: task.id, title: task.title } : null, decision: d.id, ...(d.notice ? { notice: true } : {}) };
    if (now === "asked") this.write(d.squad.id, { type: "asked", at: d.createdAt, ...base, question: cut(d.question, PERSON_MAX), options: d.options });
    else this.write(d.squad.id, { type: "answered", at: d.answeredAt ?? d.withdrawnAt ?? new Date().toISOString(), ...base, question: cut(d.question.split("\n")[0] ?? "", 200), state: d.notice && d.state === "answered" && !d.answer ? "seen" : d.state, ...(d.answer ? { answer: cut(d.answer, PERSON_MAX) } : {}), ...(d.declineReason ? { reason: d.declineReason } : {}) });
  }

  /**
   * The commits a turn made, as its commands printed them (worktrees too); best effort, never made up. Read from the turn
   * before on (`after`), not the whole conversation (R4-18: 438 ms of 20 000 items at every turn's end).
   */
  private commits(sessionId: Id, turn: Extract<SessionItem, { type: "turn" }>, after: number): string[] {
    const out: string[] = [];
    for (const item of this.store.findItems(sessionId, "tool", {}, { after })) {
      if (item.type !== "tool" || item.createdAt < turn.startedAt || !item.detail) continue;
      for (const m of item.detail.matchAll(COMMIT_LINE)) if (!out.includes(m[1]!)) out.push(m[1]!);
    }
    return out;
  }

  /** handoff_submit by a 小队's session (stuck or not), and whether its caller was woken. */
  handoff(s: Session, summary: string, stuck: boolean, woke: boolean): void {
    const at = new Date().toISOString();
    const [turn] = this.store.findItems(s.id, "turn", {}, { newest: true, limit: 1 });
    this.store.setKv(SQUAD_HANDOFF_KEY + s.id, JSON.stringify({ at, stuck, turn: turn?.id ?? null, ...(stuck ? { text: cut(summary.trim(), 300) } : {}) } satisfies SquadHandoff));
    // Stuck is not handed over.
    if (!stuck) this.editMember(s.id, (m) => ({ ...m, items: itemsOf(m).map((x, i, all) => (i === all.length - 1 ? { ...x, handoffAt: at } : x)) }));
    const place = this.placeOf(s.id);
    if (!place) return;
    this.write(place.squad, { type: stuck ? "stuck" : "handoff", at: new Date().toISOString(), ...this.who(s, place), text: summary, woke });
  }

  /** Something about the 小队 itself: started, ended, given or denied capabilities, its 领队 changed. */
  event(squadId: Id, what: string, detail: Record<string, unknown> = {}): void {
    this.write(squadId, { type: what, at: new Date().toISOString(), squad: squadId, ...detail });
  }

  // ---- for the person (R4-14, lead-words.ts)

  private viewOf(squadId: Id): SquadView {
    const v = this.views().find((q) => q.id === squadId);
    if (!v) throw new HostError("not_found", `没有小队 ${squadId}`);
    return v;
  }

  /** desk_tell: a card in the person's chat with the 领队; a line of the reports. Nobody is woken. */
  tell(s: Session, squad: SquadRecord, input: { item?: unknown; text?: unknown; sessions?: unknown }): { item: string; changed: boolean } {
    const { told, first } = tell(this.store, s.id, input, undefined, (key) => membersOn(readMembers(this.store), squad.id, key));
    this.write(squad.id, { type: "told", at: told.at, ...this.who(s, { squad: squad.id, role: "领队", mode: null, item: told.item }), text: told.text });
    this.ctx.changed();
    return { item: told.item, changed: !first };
  }

  recap(squadId: Id, since: string, until?: string): SquadRecap {
    return recapOf(this.store, this.viewOf(squadId), join(this.ctx.folder(), DESK_SNAPSHOT_DIR, DESK_REPORTS_DIR, squadId), since, until);
  }

  // ---- what the panel and _amo/squads.json show

  /** The live 小队 (also the state the windows get). */
  views(): SquadView[] {
    return this.view(false).squads;
  }

  view(withTemplates = true): DeskSquads {
    const pass = readPass(this.store);
    const templates = withTemplates && this.ctx.ready() ? this.templates().map((t) => t.info) : [];
    const squads: SquadView[] = this.live().map((s) => {
      const lead = this.store.getSession(s.leadSessionId);
      const task = lead?.taskId ? this.store.getTask(lead.taskId) : undefined;
      const ws = lead ? this.store.getWorkspace(lead.workspaceId) : undefined;
      const members = Object.values(pass.members).filter((m) => m.squad === s.id).length;
      const told = toldWho(this.store, readTold(this.store, s.leadSessionId), pass.members, s.id);
      const chat = readLeadChat(this.store, s.leadSessionId);
      return {
        id: s.id,
        name: s.name,
        template: s.template,
        mode: s.mode,
        grants: s.grants,
        ...(s.background ? { background: s.background } : {}),
        ...(s.decided?.length ? { decided: s.decided } : {}),
        lead: { sessionId: s.leadSessionId, title: lead?.title ?? "（找不到这个会话）", taskId: task?.id ?? null, task: task?.title ?? null, project: ws ? (isCommon(ws) ? "公共" : ws.name) : null, ...(told.length ? { told } : {}), ...(chat ? { chat } : {}), archived: !!lead?.archivedAt },
        members,
        sessions: peopleOf(pass, s),
        createdAt: s.createdAt,
        ...this.topicOf(s),
      };
    });
    return { squads, archived: this.archivedViews(), templates };
  }

  private archivedViews(): ArchivedSquad[] {
    return readSquads(this.store)
      .filter((s) => s.endedAt)
      .sort((a, b) => b.endedAt!.localeCompare(a.endedAt!))
      .map((s) => ({ id: s.id, name: s.name, archivedAt: s.endedAt!, sessions: this.store.listSessions({ squadId: s.id }).filter((x) => !x.parentId && x.archivedAt && x.archivedAt >= s.endedAt!).length, ...this.topicOf(s) }));
  }

  /** R5-10: the topic it is in, as the views show it; nothing for none or a topic deleted since. */
  private topicOf(s: SquadRecord): { topic?: SquadTopic } {
    const t = s.topicId ? this.store.getTopic(s.topicId) : undefined;
    return t ? { topic: { id: t.id, title: t.title, archived: !!t.archivedAt } } : {};
  }

  /**
   * _amo/squads.json (plans/desk-squads.md「对外接口」, the user 12-03: 页面以后可能连本机别的服务…格式按对外接口来定):
   * what a page needs to draw the 小队 itself, versioned.
   */
  snapshot(profiles: readonly ModelProfile[], at = new Date()): Record<string, unknown> {
    const pass = readPass(this.store);
    const { members } = pass;
    const last = readLast(this.store);
    const stands = (s: Session | undefined) => {
      if (!s || s.archivedAt) return { state: null, stateLabel: null, folder: s ? (this.store.getWorkspace(s.workspaceId)?.path ?? null) : null, background: [], handoff: s ? handoffOf(this.store, s.id) : null };
      const p = personOf(pass, s, "member", null);
      return { state: p.state, stateLabel: SQUAD_STATE_LABEL[p.state], folder: p.folder, background: p.background, handoff: handoffOf(this.store, s.id) };
    };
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
        // R6-23 (2026-12-16): what it runs on, as sessions.json names it; effort null: none chosen for it.
        model: s ? modelOf(s, profiles) : null,
        effort: s?.options.effort ?? null,
        status: s?.status ?? null,
        archived: !!s?.archivedAt,
        lastTurn: last[id] ?? null,
        // R3-25 第 2 批: how it stands (SQUAD_STATES, null when archived), where it works, its commands still running.
        ...stands(s),
      };
    };
    const membersOf = (squad: Id, lead: Id | null) =>
      Object.entries(members)
        .filter(([, m]) => m.squad === squad)
        .map(([id, m]) => ({ ...sessionOf(id), mode: m.mode, item: m.item, since: m.since, items: itemsOf(m), ...(m.preset ? { preset: m.preset } : {}), startedBy: this.store.getSession(id)?.startedBy ?? openedForPersonBy(this.store, id) ?? lead }));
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
        members: membersOf(s.id, s.leadSessionId),
        // The live ones as a tree (parentId), what the 队员 opened too.
        sessions: peopleOf(pass, s).map((p) => ({ ...p, stateLabel: SQUAD_STATE_LABEL[p.state] })),
        // R5-10: the topic it was put into ({ id, title, archived }), absent for none.
        ...this.topicOf(s),
        // R5-27: 小队背景 and 人定的 ([{ at, text }]), absent when not written.
        ...(s.background ? { background: s.background } : {}),
        ...(s.decided?.length ? { decided: s.decided } : {}),
      })),
      archived: this.archivedViews(),
      dispatch: { id: DISPATCH_SQUAD, reports: reportsOf(DISPATCH_SQUAD), members: membersOf(DISPATCH_SQUAD, null) },
      templates: this.ctx.ready() ? this.templates().map((t) => t.info) : [],
    };
  }
}

/** How many 事项 a 队员 keeps. */
const ITEMS_KEPT = 50;

/** On a 事项 from now (or `since`, never before the last one). The same one again (more to do on it) is not a new one, and no longer handed over. */
function onto(m: SquadMemberRecord, item: string, since = new Date().toISOString()): SquadMemberRecord {
  const items = itemsOf(m);
  const last = items.at(-1);
  const next = last?.item === item ? [...items.slice(0, -1), { item, since: last.since }] : [...items, { item, since: last && last.since > since ? last.since : since }];
  return { ...m, item, items: next.slice(-ITEMS_KEPT) };
}

/** Still in its turn (the line waits for its end). */
function inTurnish(s: Session): boolean {
  return !(s.status === "idle" || s.status === "completed" || s.status === "interrupted" || s.status === "error");
}
