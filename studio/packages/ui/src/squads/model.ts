import { nameLine, SQUAD_STATE_LABEL, type DecisionRequest, type Session, type SquadSession, type SquadState, type SquadView, type SquadWait, type StateSnapshot } from "@amo-studio/protocol";
import { liveDecisions } from "../lib/decisions.js";

// 小队界面 (R4-2, 2026-12-07, plans/squad-view.md 第 3 批): how a 小队 is drawn — on its page, in the left column, the task
// list and Focus — out of StateSnapshot.squads (who, their 事项, how they stand) and the live sessions. Pure, so all of
// them say the same. 「要你」 is the same everywhere: 等你批准, 在问你, 卡住 until the person says 知道了 (ack.ts), and a message
// to send through 中转 or to let in (R4-32).

/** `subs`: its turn is over and subagents of its own still run (the Host's states do not tell it). */
export type Stand = SquadState | "subs";
export const STAND_LABEL: Record<Stand, string> = { ...SQUAD_STATE_LABEL, subs: "等子 agent" };
export const STAND_MARK: Record<Stand, string> = { approval: "!", asking: "?", running: "●", stuck: "✕", background: "◐", subs: "◐", handed: "✓", idle: "○" };
export type StandTone = "att" | "bad" | "run" | "done" | "rest";
export const STAND_TONE: Record<Stand, StandTone> = { approval: "att", asking: "att", running: "run", stuck: "bad", background: "run", subs: "run", handed: "done", idle: "rest" };

export interface Person {
  p: SquadSession;
  /** The live session; null while the 小队 is newer than the sessions here. */
  s: Session | null;
  stand: Stand;
  /** When it last replied (in a turn: now). */
  at: string;
  needs: boolean;
  /** What it needs the person for when that is not how it stands (it may run on meanwhile); null: nothing like that. */
  wait: SquadWait | null;
  /** 领队 0, 队员 1, what they opened 2 and on. */
  depth: number;
}

const WAIT_LABEL: Record<SquadWait["kind"], string> = { relay: "等你点头", mail: "等你放行" };
/** How it is shown: what it needs the person for, else how it stands. */
export const lookOf = (x: Pick<Person, "stand" | "wait">): { label: string; mark: string; tone: StandTone } =>
  x.wait ? { label: WAIT_LABEL[x.wait.kind], mark: "!", tone: "att" } : { label: STAND_LABEL[x.stand], mark: STAND_MARK[x.stand], tone: STAND_TONE[x.stand] };
/** 卡住, and not 知道了 yet. */
export const isStuck = (x: Pick<Person, "stand" | "needs" | "wait">): boolean => x.stand === "stuck" && x.needs && !x.wait;

export interface SquadNow {
  squad: SquadView;
  /** Each followed by what it opened; those at work or waiting before the quiet ones, the newest first. */
  people: Person[];
  lead: Person | null;
  needs: Person[];
}

const AT_WORK: ReadonlySet<Stand> = new Set<Stand>(["approval", "asking", "running", "background", "subs"]);
/** At work, or waiting for the person: never folded away. */
export const isActive = (x: Pick<Person, "stand" | "needs">): boolean => x.needs || AT_WORK.has(x.stand);
export const isWorking = (x: Pick<Person, "stand">): boolean => x.stand === "running" || x.stand === "background" || x.stand === "subs";

/**
 * The Host's state with what this window knows sooner: the 小队 are read again a moment after a session changes
 * (SNAPSHOT_DELAY), and the session itself says at once that it runs, waits or stopped.
 */
export function standOf(p: Pick<SquadSession, "state">, s: Pick<Session, "status"> | null, subsRun = false): Stand {
  if (s?.status === "awaiting-approval" || s?.status === "awaiting-review") return "approval";
  if (s?.status === "awaiting-answer" || p.state === "asking") return "asking";
  if (s?.status === "running") return "running";
  const state: SquadState = s && (p.state === "running" || p.state === "approval") ? (s.status === "error" ? "stuck" : "idle") : p.state;
  return subsRun && (state === "idle" || state === "handed") ? "subs" : state;
}

/** One stop of a session: 知道了 is for that one, a later one counts again. */
export const stuckKey = (x: Pick<Person, "p" | "s">): string => `${x.p.sessionId}@${x.s?.endedAt ?? ""}`;

function lastAt(s: Session | null, fallback: string): string {
  if (!s) return fallback;
  return s.status === "running" || s.status === "awaiting-approval" || s.status === "awaiting-answer" ? s.updatedAt : s.endedAt === undefined ? s.updatedAt : (s.endedAt ?? s.createdAt);
}

export function squadNow(squad: SquadView, sessions: readonly Session[], acked: ReadonlySet<string> = new Set(), /** 追踪 (R4-30): before the others. */ tracked?: (s: Session) => boolean): SquadNow {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const subs = new Set(sessions.filter((s) => s.kind === "sub" && s.status === "running" && !s.archivedAt && s.parentId).map((s) => s.parentId!));
  const all = squad.sessions
    // Archived a moment ago: gone here before the 小队 are read again.
    .filter((p) => !byId.get(p.sessionId)?.archivedAt)
    .map((p): Person => {
      const s = byId.get(p.sessionId) ?? null;
      const stand = standOf(p, s, subs.has(p.sessionId));
      const x: Person = { p, s, stand, at: lastAt(s, squad.createdAt), needs: false, wait: null, depth: 0 };
      const stands = stand === "approval" || stand === "asking" || (stand === "stuck" && !acked.has(stuckKey(x)));
      x.wait = stands ? null : (p.waits?.[0] ?? null);
      x.needs = stands || !!x.wait;
      return x;
    });
  const here = new Set(all.map((x) => x.p.sessionId));
  const under = new Map<string | null, Person[]>();
  for (const x of all) {
    const up = x.p.parentId && here.has(x.p.parentId) ? x.p.parentId : null;
    under.set(up, [...(under.get(up) ?? []), x]);
  }
  // The quietness of a branch is its whole: a 队员 whose sub-session runs stands with those at work.
  const busy = (x: Person): boolean => isActive(x) || (under.get(x.p.sessionId) ?? []).some(busy);
  const first = (x: Person): boolean => (!!x.s && !!tracked?.(x.s)) || (under.get(x.p.sessionId) ?? []).some(first);
  const people: Person[] = [];
  const walk = (up: string | null, depth: number) => {
    const list = [...(under.get(up) ?? [])].sort(
      (a, b) => Number(b.p.role === "lead") - Number(a.p.role === "lead") || Number(first(b)) - Number(first(a)) || Number(busy(b)) - Number(busy(a)) || (b.s?.createdAt ?? "").localeCompare(a.s?.createdAt ?? ""),
    );
    for (const x of list) {
      // Without its 领队 in the list (archived) a 队员 stands at the top and is still a 队员.
      x.depth = x.p.role === "lead" ? 0 : Math.max(depth, 1);
      people.push(x);
      walk(x.p.sessionId, x.depth + 1);
    }
  };
  walk(null, 0);
  return { squad, people, lead: people.find((x) => x.p.role === "lead") ?? null, needs: people.filter((x) => x.needs) };
}

export const squadsNow = (state: Pick<StateSnapshot, "squads" | "sessions">, acked?: ReadonlySet<string>): SquadNow[] => (state.squads ?? []).map((q) => squadNow(q, state.sessions, acked));

/** The 小队 a session is in (the one it leads before one it works in), or null — always null with 工作台 off. */
export function squadOfSession(squads: readonly SquadView[] | undefined, sessionId: string): string | null {
  const q = squads?.find((x) => x.lead.sessionId === sessionId) ?? squads?.find((x) => x.sessions.some((p) => p.sessionId === sessionId));
  return q?.id ?? null;
}

/** 当前事项 first, the session's own title small after it (the user 12-07); the title alone when no 事项 was named. */
export function personName(p: Pick<SquadSession, "item" | "title">): { main: string; small: string } {
  const title = nameLine(p.title, "新会话");
  return p.item ? { main: nameLine(p.item), small: title === nameLine(p.item) ? "" : title } : { main: title, small: "" };
}

/** One thing the 小队 asks the person, over its 领队's composer (LeadDock.tsx). */
export interface LeadAsk {
  key: string;
  x: Person;
  /** What it is about: the 事项 named with it, else who asks. */
  about: string;
  /** The 领队's own; else a 队员's (or what one opened), answered without the 领队. */
  own: boolean;
  /** null: dealt with in its conversation — it stopped to ask by itself (AskUserQuestion and the like), or `wait`. */
  card: DecisionRequest | null;
  /** A message of it to send through 中转, or one to let in (R4-32). */
  wait?: SquadWait;
}

/**
 * What waits for the person's answer in a 小队: its open cards, oldest first, then the sessions stopped at a question of
 * their own, then what is to be sent or let in — not the 领队's, whose popup is in this very conversation; nor approvals
 * and plans (「要你做的」).
 */
export function leadAsks(now: Pick<SquadNow, "people">, decisions: readonly DecisionRequest[]): LeadAsk[] {
  const byId = new Map(now.people.map((x) => [x.p.sessionId, x]));
  const cards = decisions
    .filter((d) => d.state === "open" && byId.has(d.sessionId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((card): LeadAsk => {
      const x = byId.get(card.sessionId)!;
      const own = x.p.role === "lead";
      return { key: card.id, x, own, card, about: card.squad?.item ? nameLine(card.squad.item) : own ? "领队" : personName(x.p).main };
    });
  const stopped = now.people.filter((x) => x.p.role !== "lead" && x.s?.status === "awaiting-answer").map((x): LeadAsk => ({ key: x.p.sessionId, x, own: false, card: null, about: personName(x.p).main }));
  const waits = now.people.filter((x) => x.p.role !== "lead").flatMap((x) => (x.p.waits ?? []).map((wait, i): LeadAsk => ({ key: `${x.p.sessionId}:wait${i}`, x, own: false, card: null, wait, about: personName(x.p).main })));
  return [...cards, ...stopped, ...waits];
}

/** The 知会 (R4-23) over a session's composer, oldest first: its own; over a 领队's, those of its whole 小队. */
export function noticesFor(sessionId: string, led: SquadView | null | undefined, sessions: readonly Session[], notices: readonly DecisionRequest[]): DecisionRequest[] {
  const from = new Set([sessionId, ...(led?.sessions ?? []).map((p) => p.sessionId)]);
  return liveDecisions(notices, sessions)
    .filter((d) => from.has(d.sessionId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Which work of the 小队 a 知会 is about, else whose it is. */
export function noticeAbout(d: DecisionRequest, led: SquadView): string {
  const p = led.sessions.find((x) => x.sessionId === d.sessionId);
  return d.squad?.item ? nameLine(d.squad.item) : p ? personName(p).main : "队员";
}

/** 「6 个队员 · 2 在跑 · 1 等后台 · 1 要你」; `brief` leaves out how many there are. */
export function squadWords(now: Pick<SquadNow, "people" | "needs">, brief = false): Array<{ text: string; tone: StandTone }> {
  const count = (f: (x: Person) => boolean) => now.people.filter(f).length;
  const members = count((x) => x.p.role === "member");
  const running = count((x) => x.stand === "running");
  const waiting = count((x) => x.stand === "background" || x.stand === "subs");
  const out: Array<{ text: string; tone: StandTone }> = [];
  if (!brief) out.push({ text: members ? `${members} 个队员` : "还没有队员", tone: "rest" });
  if (running) out.push({ text: `${running} 在跑`, tone: "run" });
  if (waiting) out.push({ text: `${waiting} 等后台`, tone: "run" });
  if (now.needs.length) out.push({ text: `${now.needs.length} 要你`, tone: "att" });
  return out;
}

/** A 队员 idle or handed over for this long is folded away (队员空闲或交接完很久的收起来). */
export const RESTING_MS = 12 * 3600_000;

/**
 * Who is listed and who is folded away, a 队员 always with what it opened: those quiet for RESTING_MS, and with `max` the
 * quiet ones past that many rows. The 领队, whoever is at work or waits for the person, and `keep` always show.
 */
export function splitPeople(people: readonly Person[], now: number, { max = Infinity, keep }: { max?: number; keep?: ((x: Person) => boolean) | undefined } = {}): { shown: Person[]; rest: Person[] } {
  const branches: Person[][] = [];
  for (const x of people) {
    if (x.depth <= 1 || !branches.length) branches.push([x]);
    else branches.at(-1)!.push(x);
  }
  const must = (b: readonly Person[]) => b.some((x) => x.p.role === "lead" || isActive(x) || !!keep?.(x));
  let room = max - branches.filter(must).reduce((n, b) => n + b.length, 0);
  // The most recent of the quiet ones get the room there is.
  const at = (b: readonly Person[]) => b.reduce((t, x) => (x.at > t ? x.at : t), "");
  const kept = new Set<Person[]>();
  for (const b of branches.filter((x) => !must(x)).sort((a, c) => at(c).localeCompare(at(a)))) {
    if (now - Date.parse(at(b)) >= RESTING_MS || b.length > room) break;
    kept.add(b);
    room -= b.length;
  }
  const shown: Person[] = [];
  const rest: Person[] = [];
  for (const b of branches) (must(b) || kept.has(b) ? shown : rest).push(...b);
  return { shown, rest };
}

/** "40 秒", "6 分钟", "2 小时 5 分". */
export function lasted(sinceIso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(sinceIso)) / 1000));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分钟`;
  return m % 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : `${m / 60} 小时`;
}
