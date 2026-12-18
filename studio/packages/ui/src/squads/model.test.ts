import { describe, expect, it } from "vitest";
import type { DecisionRequest, Session, SessionStatus, SquadSession, SquadState, SquadView } from "@amo-studio/protocol";
import type { FilterWorld } from "../shell/filter.js";
import { filterSquads } from "./ListSquads.js";
import { extraPerson, foldedUnder, isStuck, lasted, leadAsks, lookOf, nodesUnder, noticeAbout, noticesFor, pathTo, personName, quietOf, recapForPerson, RESTING_MS, splitPeople, squadNow, squadOfSession, squadTree, squadWords, standOf, stuckKey, treeOpen, type SquadNode } from "./model.js";

// 小队界面 (R4-2, 2026-12-07, plans/squad-view.md 第 3 批): what every place that draws a 小队 goes by.

const NOW = Date.parse("2026-12-07T12:00:00Z");
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const p = (sessionId: string, state: SquadState, x: Partial<SquadSession> = {}): SquadSession => ({ sessionId, title: sessionId, role: "member", parentId: "lead", mode: "semi", item: null, items: [], state, background: [], folder: null, project: null, taskId: null, ...x });
const s = (id: string, status: SessionStatus = "idle", x: Partial<Session> = {}): Session => ({ id, taskId: null, topicId: null, kind: "main", parentId: null, archivedAt: null, status, createdAt: ago(48), updatedAt: ago(1), endedAt: ago(1), workspaceId: "w1", ...x }) as Session;
const squad = (sessions: SquadSession[], id = "q1"): SquadView => ({ id, name: "AMO 维护", template: "t", mode: "semi", grants: [], lead: { sessionId: "lead", title: "lead", taskId: null, task: null, project: null, archived: false }, members: 0, sessions, createdAt: ago(99) });
const lead = p("lead", "idle", { role: "lead", parentId: null });
const ids = (list: ReadonlyArray<{ p: SquadSession }>) => list.map((x) => x.p.sessionId);

describe("standOf", () => {
  it("goes by the live session where it knows sooner, and by the Host's state otherwise", () => {
    expect(standOf({ state: "idle" }, s("a", "awaiting-approval"))).toBe("approval");
    expect(standOf({ state: "idle" }, s("a", "awaiting-answer"))).toBe("asking");
    expect(standOf({ state: "handed" }, s("a", "running"))).toBe("running");
    // An open decision_request: it waits for the answer whether its turn goes on or not.
    expect(standOf({ state: "asking" }, s("a", "running"))).toBe("asking");
    // Over already, the 小队 not read again yet.
    expect(standOf({ state: "running" }, s("a", "idle"))).toBe("idle");
    expect(standOf({ state: "running" }, s("a", "error"))).toBe("stuck");
    expect(standOf({ state: "background" }, s("a", "idle"))).toBe("background");
    expect(standOf({ state: "stuck" }, null)).toBe("stuck");
  });
  it("a turn over with subagents still running is not idle", () => {
    expect(standOf({ state: "handed" }, s("a"), true)).toBe("subs");
    expect(standOf({ state: "stuck" }, s("a"), true)).toBe("stuck");
  });
});

describe("squadNow", () => {
  it("领队 first, those at work before the quiet ones (newest first), each followed by what it opened", () => {
    const n = squadNow(
      squad([lead, p("old", "idle"), p("done", "handed"), p("boss", "idle"), p("kid", "running", { role: "sub", parentId: "boss" }), p("ask", "asking")]),
      [s("lead"), s("old", "idle", { createdAt: ago(90) }), s("done", "idle", { createdAt: ago(9) }), s("boss", "idle", { createdAt: ago(50) }), s("kid", "running"), s("ask", "idle", { createdAt: ago(5) })],
    );
    expect(ids(n.people)).toEqual(["lead", "ask", "boss", "kid", "done", "old"]);
    expect(n.people.map((x) => x.depth)).toEqual([0, 1, 1, 2, 1, 1]);
    expect(ids(n.needs)).toEqual(["ask"]);
    expect(squadWords(n).map((w) => w.text)).toEqual(["4 个队员", "1 在跑", "1 要你"]);
  });
  it("卡住 wants the person until 知道了, and again when it stops anew", () => {
    const at = (endedAt: string, acked: string[] = []) => squadNow(squad([lead, p("a", "stuck")]), [s("lead"), s("a", "error", { endedAt })], new Set(acked));
    const first = at(ago(3));
    expect(ids(first.needs)).toEqual(["a"]);
    const key = stuckKey(first.needs[0]!);
    expect(at(ago(3), [key]).needs).toEqual([]);
    expect(ids(at(ago(1), [key]).needs)).toEqual(["a"]);
  });
  it("without its 领队 the 队员 stay; one archived just now is gone; nobody at all is no error", () => {
    const n = squadNow(squad([p("a", "idle", { parentId: null }), p("b", "idle", { parentId: null })]), [s("a"), s("b", "idle", { archivedAt: ago(0) })]);
    expect([n.lead, ids(n.people), n.people[0]!.depth]).toEqual([null, ["a"], 1]);
    expect(squadWords(squadNow(squad([]), [])).map((w) => w.text)).toEqual(["还没有队员"]);
  });
});

describe("the tree (R5-17)", () => {
  // 领队 → 队员 a (its sub-session a2, a subagent of a2, a's fork with a subagent of its own), 队员 b; and what is not theirs.
  const people = [lead, p("a", "running", { item: "R1 · 一件" }), p("a2", "idle", { role: "sub", parentId: "a" }), p("b", "handed")];
  const sessions = [
    s("lead"),
    s("a", "running"),
    s("a2", "idle", { startedBy: "a" }),
    s("b"),
    s("leadSub", "completed", { kind: "sub", parentId: "lead" }),
    s("aFork", "idle", { kind: "fork", parentId: "a", createdAt: ago(3) }),
    s("aSub", "running", { kind: "sub", parentId: "a", createdAt: ago(5) }),
    s("forkSub", "awaiting-approval", { kind: "sub", parentId: "aFork" }),
    s("a2Sub", "completed", { kind: "sub", parentId: "a2" }),
    s("gone", "completed", { kind: "sub", parentId: "b", archivedAt: ago(1) }),
    s("elsewhere", "running", { kind: "sub", parentId: "other" }),
  ];
  const n = squadNow(squad(people), sessions);
  const shape = (list: readonly SquadNode[]): unknown[] => list.map((x) => (x.kids.length ? { [x.id]: shape(x.kids) } : x.id));

  it("finds the subagents and forks under its people, to any depth, in the task list's order; not archived, not others'", () => {
    expect(Object.fromEntries([...n.extra].map(([k, v]) => [k, v.map((x) => x.id)]))).toEqual({ lead: ["leadSub"], a: ["aSub", "aFork"], aFork: ["forkSub"], a2: ["a2Sub"] });
    // Not people of the 小队: its words and what wants the person stay as they were.
    expect(squadWords(n).map((w) => w.text)).toEqual(["2 个队员", "1 在跑"]);
  });

  it("hangs them under their people, after the people's own", () => {
    const tree = squadTree(n.people, n.extra);
    expect(shape(tree)).toEqual([{ lead: [{ a: [{ a2: ["a2Sub"] }, "aSub", { aFork: ["forkSub"] }] }, "b", "leadSub"] }]);
    // The 领队's 「▸ N」 folds its own only; a 队员's all under it.
    expect(foldedUnder(tree[0]!).map((x) => x.id)).toEqual(["leadSub"]);
    const a = tree[0]!.kids[0]!;
    expect(foldedUnder(a).map((x) => x.id)).toEqual(nodesUnder(a).map((x) => x.id));
    expect(pathTo(tree, "forkSub")!.map((x) => x.id)).toEqual(["lead", "a", "aFork"]);
    expect(pathTo(tree, "nobody")).toBeNull();
    // Those resting are listed apart: their own roots.
    expect(shape(squadTree(n.people.filter((x) => x.p.sessionId === "b"), n.extra))).toEqual(["b"]);
  });

  it("open while something under it runs or wants the person, else folded; as the person left it, before that", () => {
    const tree = squadTree(n.people, n.extra);
    const at = (id: string) => [...tree, ...tree.flatMap(nodesUnder)].find((x) => x.id === id)!;
    const none = { open: new Set<string>(), shut: new Set<string>() };
    expect(["lead", "a", "a2", "aFork"].map((id) => treeOpen(at(id), none))).toEqual([false, true, false, true]);
    expect(treeOpen(at("a"), { open: new Set(), shut: new Set(["a"]) })).toBe(false);
    expect(treeOpen(at("a2"), { open: new Set(["a2"]), shut: new Set() })).toBe(true);
  });

  it("a session under them opens like one of them, without 档位 or 事项", () => {
    const x = extraPerson(sessions.find((y) => y.id === "forkSub")!, "aFork", 3);
    expect([x.p.role, x.p.parentId, x.p.mode, x.p.item, x.stand, x.needs, x.depth]).toEqual(["sub", "aFork", null, null, "approval", false, 3]);
    expect(extraPerson(s("done", "completed", { kind: "sub" }), "a", 2).stand).toBe("handed");
  });

  it("their 小队 is the one of the people they hang under, with the sessions given", () => {
    const view = squad(people);
    expect(squadOfSession([view], "forkSub")).toBeNull();
    expect(squadOfSession([view], "forkSub", sessions)).toBe("q1");
    expect(squadOfSession([view], "elsewhere", sessions)).toBeNull();
    expect(squadOfSession([view], "gone", sessions)).toBeNull();
  });
});

describe("leadAsks (R4-14)", () => {
  const card = (id: string, sessionId: string, x: Partial<DecisionRequest> = {}) => ({ id, sessionId, question: id, options: [], state: "open", createdAt: ago(1), ...x }) as DecisionRequest;
  it("the 小队's open cards, oldest first, whoever asked; then who stopped at a question; no approvals, plans, others' cards", () => {
    const q = squad([lead, p("a", "asking", { item: "R1 · 列表" }), p("kid", "idle", { role: "sub", parentId: "a" }), p("ask", "asking"), p("ok", "approval"), p("plan", "approval")]);
    const now = squadNow(q, [s("lead", "awaiting-answer"), s("a"), s("kid"), s("ask", "awaiting-answer"), s("ok", "awaiting-approval"), s("plan", "awaiting-review")]);
    const got = leadAsks(now, [card("d2", "lead", { squad: { id: "q1", name: "x", item: "R9 · 发版", role: "领队" } }), card("d1", "a", { createdAt: ago(2) }), card("d3", "kid", { createdAt: ago(0) }), card("done", "a", { state: "answered" }), card("other", "elsewhere")]);
    expect(got.map((x) => [x.key, x.about, x.own, !!x.card])).toEqual([
      ["d1", "R1 · 列表", false, true],
      ["d2", "R9 · 发版", true, true],
      ["d3", "kid", false, true],
      ["ask", "ask", false, false],
    ]);
  });
});

describe("noticesFor (R4-23)", () => {
  it("a session's own; over a 领队's composer the whole 小队's, oldest first, without who is archived", () => {
    const card = (id: string, sessionId: string, h: number, item?: string) => ({ id, sessionId, notice: true, question: id, options: [], state: "open", taskId: null, answer: null, answeredAt: null, createdAt: ago(h), ...(item ? { squad: { id: "q1", name: "x", item, role: "队员" as const } } : {}) }) satisfies DecisionRequest;
    const q = squad([lead, p("a", "idle", { item: "R1 · 列表" }), p("b", "idle"), p("gone", "idle")]);
    const all = [card("n2", "a", 1), card("n1", "b", 2, "R3 · 导入"), card("n3", "gone", 3), card("n4", "elsewhere", 4)];
    const sessions = [s("lead"), s("a"), s("b"), s("gone", "idle", { archivedAt: ago(0) }), s("elsewhere")];
    const got = noticesFor("lead", q, sessions, all);
    expect(got.map((d) => [d.id, noticeAbout(d, q)])).toEqual([["n1", "R3 · 导入"], ["n2", "R1 · 列表"]]);
    expect(noticesFor("a", null, sessions, all).map((d) => d.id)).toEqual(["n2"]);
  });
});

describe("追踪 (R4-30)", () => {
  it("a tracked one comes right after the 领队, before those at work; a 队员 whose sub-session is, too", () => {
    const q = squad([lead, p("run", "running"), p("boss", "idle"), p("kid", "idle", { role: "sub", parentId: "boss" }), p("quiet", "idle")]);
    const sessions = [s("lead"), s("run", "running"), s("boss", "idle", { createdAt: ago(60) }), s("kid"), s("quiet", "idle", { createdAt: ago(90) })];
    expect(ids(squadNow(q, sessions, undefined, (x) => x.id === "quiet" || x.id === "kid").people)).toEqual(["lead", "boss", "kid", "quiet", "run"]);
  });
});

describe("R4-32: a message to send through 中转, or to let in", () => {
  const relay = { kind: "relay" as const, text: "想用中转找 程序老李：背包上限存哪" };
  const mail = { kind: "mail" as const, text: "留言：先别改" };
  it("needs the person whatever its session does, and is said instead of how it stands", () => {
    const n = squadNow(squad([lead, p("runs", "running", { waits: [relay, mail] }), p("asks", "asking", { waits: [mail] }), p("rests", "idle")]), [s("lead"), s("runs", "running"), s("asks"), s("rests")]);
    expect(ids(n.needs).sort()).toEqual(["asks", "runs"]);
    const of = (id: string) => n.people.find((x) => x.p.sessionId === id)!;
    expect(of("runs").stand).toBe("running");
    expect(lookOf(of("runs"))).toEqual({ label: "等你点头", mark: "!", tone: "att" });
    expect(lookOf(of("asks")).label).toBe("在问你");
    expect(leadAsks(n, []).map((a) => [a.about, a.wait?.kind])).toEqual([["runs", "relay"], ["runs", "mail"], ["asks", "mail"]]);
  });
  it("after 知道了 on its 卡住 it still needs the person, and is not stuck again", () => {
    const q = squad([lead, p("a", "stuck", { waits: [mail] })]);
    const before = squadNow(q, [s("lead"), s("a")]).needs[0]!;
    expect([isStuck(before), lookOf(before).label]).toEqual([true, "卡住"]);
    const after = squadNow(q, [s("lead"), s("a")], new Set([stuckKey(before)])).needs[0]!;
    expect([isStuck(after), lookOf(after).label]).toEqual([false, "等你放行"]);
  });
});

describe("splitPeople", () => {
  const people = (list: Array<[string, SquadState, number]>) => squadNow(squad([lead, ...list.map(([id, st]) => p(id, st))]), [s("lead", "idle", { endedAt: ago(500) }), ...list.map(([id, , h]) => s(id, "idle", { endedAt: ago(h) }))]).people;
  it("folds away who was quiet for long, never the 领队, who works or waits, nor the one kept", () => {
    const list = people([["new", "handed", 1], ["old", "handed", RESTING_MS / 3600_000 + 1], ["kept", "idle", 99], ["bg", "background", 99], ["stuck", "stuck", 99]]);
    const { shown, rest } = splitPeople(list, NOW, { keep: (x) => x.p.sessionId === "kept" });
    expect(ids(rest)).toEqual(["old"]);
    expect(ids(shown).sort()).toEqual(["bg", "kept", "lead", "new", "stuck"]);
  });
  it("with many, the most recent quiet ones get the rows left", () => {
    const list = people([["a", "idle", 5], ["b", "idle", 1], ["c", "idle", 3], ["d", "background", 9], ["e", "stuck", 9]]);
    const { shown, rest } = splitPeople(list, NOW, { max: 4 });
    expect(ids(shown)).toContain("b");
    expect(shown.length + rest.length).toBe(6);
    expect(ids(rest)).not.toContain("d");
    expect(ids(rest)).toContain("a");
  });
});

describe("names, places, times", () => {
  it("the 事项 first, the title small unless it says the same", () => {
    expect(personName({ item: "R4-2 · 小队界面", title: "改界面" })).toEqual({ main: "R4-2 · 小队界面", small: "改界面" });
    expect(personName({ item: "R4-2", title: "R4-2" })).toEqual({ main: "R4-2", small: "" });
    expect(personName({ item: null, title: "" })).toEqual({ main: "新会话", small: "" });
  });
  it("a session's 小队: the one it leads before one it works in; none with 工作台 off", () => {
    const works = { ...squad([p("boss", "idle")], "up"), lead: { ...squad([]).lead, sessionId: "x" } };
    const leads = { ...squad([p("boss", "idle", { role: "lead" })], "down"), lead: { ...squad([]).lead, sessionId: "boss" } };
    expect(squadOfSession([works, leads], "boss")).toBe("down");
    expect(squadOfSession([works], "nobody")).toBe(null);
    expect(squadOfSession(undefined, "boss")).toBe(null);
  });
  it("how long a command ran", () => {
    expect([40, 360, 7200, 7500].map((sec) => lasted(new Date(NOW - sec * 1000).toISOString(), NOW))).toEqual(["40 秒", "6 分钟", "2 小时", "2 小时 5 分"]);
  });
});

describe("filterSquads", () => {
  const world = { tasks: [], sessions: [], topics: [], projectGroups: [], workspaces: [{ id: "w1", name: "alpha", path: "D:\\alpha" }] } as unknown as FilterWorld;
  const now = [squadNow(squad([lead, p("a", "approval", { item: "R1 · 列表" }), p("b", "running", { project: "alpha" })]), [s("lead", "idle", { workspaceId: "w2" }), s("a", "awaiting-approval"), s("b", "running")])];
  const found = (chips: Parameters<typeof filterSquads>[2], text = "") => filterSquads(now, world, chips, text).flatMap((q) => ids(q.found)).sort();
  it("by words, status and project, as the tasks are", () => {
    expect(found([])).toEqual(["a", "b", "lead"]);
    expect(found([], "列表")).toEqual(["a"]);
    expect(found([], "!列表")).toEqual(["b", "lead"]);
    expect(found([{ kind: "status", value: "waiting" }])).toEqual(["a"]);
    expect(found([{ kind: "workspace", value: "w1" }])).toEqual(["a", "b"]);
    expect(found([{ kind: "workspace", value: "w1" }, { kind: "status", value: "running" }])).toEqual(["b"]);
    expect(found([{ kind: "topic", value: "t1" }])).toEqual([]);
    expect(found([], "没有这个")).toEqual([]);
  });
});

describe("quietOf (R6-33): what Focus does not ring for", () => {
  const q = squad([
    lead,
    p("auto", "handed", { mode: "auto" }),
    p("autoKid", "idle", { role: "sub", parentId: "auto", mode: null }),
    p("semi", "handed", { mode: "semi" }),
    p("semiKid", "idle", { role: "sub", parentId: "semi", mode: null }),
    p("manual", "idle", { mode: "manual" }),
    p("leadKid", "idle", { role: "sub", parentId: "lead", mode: null }),
    p("noMode", "idle", { mode: null }),
  ]);
  const sessions = [s("auto"), s("autoKid", "idle", { parentId: "auto" }), s("autoFork", "idle", { parentId: "autoKid" }), s("autoSub", "completed", { kind: "sub", parentId: "auto" }), s("semi"), s("outside")];
  it("is an 自动档 队员, what it opened, and the forks and subagents under them", () => {
    const quiet = quietOf([q], sessions);
    expect(["auto", "autoKid", "autoFork", "autoSub"].map(quiet)).toEqual([true, true, true, true]);
  });
  it("is not the 领队, a 队员 of another 档 (or of none), what they opened, or a session of no 小队", () => {
    const quiet = quietOf([q], sessions);
    expect(["lead", "leadKid", "semi", "semiKid", "manual", "noMode", "outside", "nobody"].map(quiet)).toEqual([false, false, false, false, false, false, false, false]);
  });
  it("is nothing without 小队 (工作台 off), and a loop in the parents ends", () => {
    expect(quietOf(undefined, sessions)("auto")).toBe(false);
    expect(quietOf([], sessions)("auto")).toBe(false);
    const loop = quietOf([q], [s("a", "idle", { parentId: "b" }), s("b", "idle", { parentId: "a" })]);
    expect(loop("a")).toBe(false);
    const cyc = squad([p("x", "idle", { role: "sub", parentId: "y", mode: null }), p("y", "idle", { role: "sub", parentId: "x", mode: null })]);
    expect(quietOf([cyc], [])("x")).toBe(false);
  });
});

describe("recapForPerson (R6-33): 小结 without what 自动档 did", () => {
  const line = (sessionId: string) => ({ sessionId, name: sessionId, at: ago(1), text: "写完了" });
  const recap = { done: [line("auto"), line("semi")], asked: [line("auto"), line("semi")], stuck: [line("auto")] };
  const quiet = (id: string) => id === "auto";
  it("keeps the lines of the others only", () => {
    expect(recapForPerson(recap, quiet)).toEqual({ done: [line("semi")], asked: [line("semi")], stuck: [] });
  });
  it("is nothing when nothing of the others is left, or when there was nothing", () => {
    expect(recapForPerson({ done: [line("auto")], asked: [line("auto")] }, quiet)).toBeUndefined();
    expect(recapForPerson({ done: [], asked: [] }, quiet)).toBeUndefined();
    expect(recapForPerson(undefined, quiet)).toBeUndefined();
  });
  it("is as it was when no one is quiet", () => {
    expect(recapForPerson(recap, () => false)).toEqual(recap);
  });
});
