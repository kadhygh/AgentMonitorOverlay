import { describe, expect, it } from "vitest";
import { attentionView, type DecisionRequest, type Session, type SessionStatus, type SquadSession, type SquadState, type SquadView, type Task, type Workspace } from "@amo-studio/protocol";
import { squadNow } from "../squads/model.js";
import { findIn, markOf, projectNow, recentOf, shortAgo, splitRows, squadRow, tally, type NavWorld } from "./model.js";

// 左栏 (R6-32, 2026-12-18): 最近's order, the marks, a project's rows, a 小队's rows, the quick find.

const NOW = Date.parse("2026-12-18T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const s = (id: string, status: SessionStatus = "idle", x: Partial<Session> = {}): Session =>
  ({ id, title: id, taskId: null, topicId: null, kind: "main", parentId: null, archivedAt: null, status, createdAt: ago(600), updatedAt: ago(30), endedAt: ago(30), workspaceId: "w1", ...x }) as Session;
const t = (id: string, x: Partial<Task> = {}): Task => ({ id, title: id, workspaceId: "w1", topicId: null, archivedAt: null, createdAt: ago(900), updatedAt: ago(60), ...x }) as Task;
const w = (id: string, name: string): Workspace => ({ id, name, path: `D:/${name}`, createdAt: ago(9999) }) as Workspace;
const p = (sessionId: string, state: SquadState, x: Partial<SquadSession> = {}): SquadSession => ({ sessionId, title: sessionId, role: "member", parentId: "lead", mode: "semi", item: null, items: [], state, background: [], folder: null, project: null, taskId: null, ...x });
const squad = (sessions: SquadSession[], id = "q1", name = "AMO 维护"): SquadView => ({ id, name, template: "t", mode: "semi", grants: [], lead: { sessionId: "lead", title: "lead", taskId: null, task: null, project: null, archived: false }, members: 0, sessions, createdAt: ago(9999) });
const card = (id: string, sessionId: string, createdAt: string, question = "选 A 还是 B"): DecisionRequest => ({ id, sessionId, taskId: null, question, options: [], state: "open", createdAt }) as unknown as DecisionRequest;
const world = (x: Partial<NavWorld>): NavWorld => ({ tasks: [], sessions: [], workspaces: [w("w1", "mining")], squads: [], ...x });
// Everything ended after `since` counts as not looked at, unless named in `seen`.
const seen = (ids: string[] = [], since = ago(10_000)) => ({ since, seen: Object.fromEntries(ids.map((id) => [id, ago(0)])) });

describe("recentOf · 等你", () => {
  it("审批 → 决策和提问 → 卡住、出错 → 交接、做完; the one waiting longest first within a tier", () => {
    const lead = p("lead", "idle", { role: "lead", parentId: null });
    const q = squad([lead, p("stuck", "stuck", { stuck: "端口被占" }), p("handed", "handed")]);
    const sessions = [
      s("lead", "idle"),
      s("done", "idle", { taskId: "t1", endedAt: ago(5) }),
      s("err", "error", { taskId: "t2", endedAt: ago(50) }),
      s("ask", "awaiting-answer", { taskId: "t3", updatedAt: ago(3) }),
      s("card", "idle", { taskId: "t4", endedAt: ago(1) }),
      s("ap-new", "awaiting-approval", { taskId: "t5", updatedAt: ago(2) }),
      s("ap-old", "awaiting-approval", { taskId: "t6", updatedAt: ago(20) }),
      s("stuck", "error", { endedAt: ago(40) }),
      s("handed", "idle", { endedAt: ago(8) }),
    ];
    const r = recentOf({ world: world({ sessions, tasks: ["t1", "t2", "t3", "t4", "t5", "t6"].map((id) => t(id)), squads: [q] }), decisions: [card("d1", "card", ago(15))], seen: seen(["lead"]), acked: new Set(), now: NOW });
    expect(r.waiting.map((x) => `${x.sessionId}:${x.tag}`)).toEqual(["ap-old:审批", "ap-new:审批", "card:决策", "ask:提问", "err:出错", "stuck:卡住", "handed:交接", "done:做完"]);
    expect(r.waiting.find((x) => x.sessionId === "stuck")).toMatchObject({ why: "端口被占", source: { kind: "squad", name: "AMO 维护" }, mark: "bad" });
    expect(r.waiting.find((x) => x.sessionId === "done")).toMatchObject({ source: { kind: "project", name: "mining" }, mark: "done" });
  });
  it("one row a session, its most urgent; a subagent's approval is its parent's row", () => {
    const sessions = [s("a", "awaiting-answer", { taskId: "t1" }), s("kid", "awaiting-approval", { kind: "sub", parentId: "a", taskId: "t1", updatedAt: ago(1) })];
    const r = recentOf({ world: world({ sessions, tasks: [t("t1")] }), decisions: [card("d1", "a", ago(9))], seen: seen(), acked: new Set(), now: NOW });
    expect(r.waiting.map((x) => `${x.sessionId}:${x.tag}`)).toEqual(["a:审批"]);
  });
  it("an 自动档 队员's 卡住 and handing over are its 领队's (R6-33); looked at, a finished turn is not 等你", () => {
    const lead = p("lead", "idle", { role: "lead", parentId: null });
    const q = squad([lead, p("auto", "stuck", { mode: "auto" }), p("autoDone", "handed", { mode: "auto" }), p("semi", "handed")]);
    const sessions = [s("lead"), s("auto", "error"), s("autoDone"), s("semi"), s("mine", "idle", { taskId: "t1" })];
    const r = recentOf({ world: world({ sessions, tasks: [t("t1")], squads: [q] }), decisions: [], seen: seen(["lead", "mine"]), acked: new Set(), now: NOW });
    expect(r.waiting.map((x) => x.sessionId)).toEqual(["semi"]);
  });
  it("a usage limit is 额度, with 出错", () => {
    const r = recentOf({ world: world({ sessions: [s("a", "idle", { taskId: "t1", wake: { limit: { resetsAt: null } } } as Partial<Session>)], tasks: [t("t1")] }), decisions: [], seen: seen(), acked: new Set(), now: NOW });
    expect(r.waiting.map((x) => x.tag)).toEqual(["额度"]);
  });
});

describe("recentOf · 在动", () => {
  it("钉住 first, then what runs (newest first), then what ended within two hours; nothing that waits", () => {
    const sessions = [
      s("pin", "idle", { taskId: "tp", endedAt: ago(900) }),
      s("run-old", "running", { taskId: "t1", updatedAt: ago(10) }),
      s("run-new", "running", { taskId: "t2", updatedAt: ago(1) }),
      s("just", "idle", { taskId: "t3", endedAt: ago(30) }),
      s("long-ago", "idle", { taskId: "t4", endedAt: ago(300) }),
      s("wait", "awaiting-approval", { taskId: "t5" }),
      s("bg", "idle", { taskId: "t6", endedAt: ago(20), updatedAt: ago(5) }),
      s("bg-kid", "running", { kind: "sub", parentId: "bg", taskId: "t6" }),
    ];
    const r = recentOf({ world: world({ sessions, tasks: ["tp", "t1", "t2", "t3", "t4", "t5", "t6"].map((id) => t(id)) }), decisions: [], seen: seen(sessions.map((x) => x.id)), acked: new Set(), pinnedTasks: ["tp"], now: NOW });
    expect(r.moving.map((x) => `${x.sessionId}:${x.mark}`)).toEqual(["pin:idle", "run-new:run", "bg:queued", "run-old:run", "just:done"]);
    expect(r.moving[0]!.pinned).toBe(true);
  });
});

describe("recentOf · 关注 (R6-37)", () => {
  const sessions = [
    s("quiet-ask", "awaiting-approval", { taskId: "tq" }),
    s("quiet-run", "running", { taskId: "tq2" }),
    s("held-ask", "awaiting-answer", { taskId: "th" }),
    s("also-ask", "awaiting-answer", { taskId: "ta" }),
    s("mine-run", "running", { taskId: "t1", updatedAt: ago(1) }),
    s("tracked", "idle", { taskId: "tt", endedAt: ago(900) }),
    s("member", "idle", { endedAt: ago(900) }),
  ];
  const tasks = ["tq", "tq2", "th", "ta", "t1", "tt"].map((id) => t(id));
  const run = (map: Record<string, "track" | "also" | "quiet">, held: string[] = []) =>
    recentOf({ world: world({ sessions, tasks }), decisions: [], seen: seen(sessions.map((x) => x.id)), acked: new Set(), attention: attentionView(map, new Set(held), sessions), trackedIds: Object.keys(map).filter((id) => map[id] === "track"), now: NOW });
  it("不打扰 leaves 等你 and 在动 for one folded list; a task another device holds too, unless 我也关心", () => {
    const r = run({ tq: "quiet", tq2: "quiet", ta: "also" }, ["th", "ta"]);
    expect(r.waiting.map((x) => x.sessionId)).toEqual(["also-ask"]);
    expect(r.moving.map((x) => x.sessionId)).toEqual(["mine-run"]);
    expect(r.hidden.map((x) => `${x.sessionId}:${x.hidden}`)).toEqual(["quiet-ask:quiet", "held-ask:handed", "quiet-run:quiet"]);
  });
  it("追踪 comes first in 在动, a task's session or a 小队's by itself", () => {
    const r = run({ tt: "track", member: "track" });
    expect(r.moving.map((x) => `${x.sessionId}:${x.tracked ?? false}`)).toEqual(["tracked:true", "member:true", "mine-run:false", "quiet-run:false"]);
    expect(r.hidden).toEqual([]);
  });
});

describe("markOf", () => {
  it("spins in a turn, ◆ while it waits, ! stopped at an error, ◐ subagents running, ✓ not looked at, ○ else", () => {
    expect(markOf(s("a", "running"))).toBe("run");
    expect(markOf(s("a", "awaiting-answer"))).toBe("wait");
    expect(markOf(s("a", "idle"), { listed: "wait" })).toBe("wait");
    expect(markOf(s("a", "error"))).toBe("bad");
    // 做完 in 等你 is ✓, not ◆.
    expect(markOf(s("a", "idle"), { listed: "done" })).toBe("done");
    expect(markOf(s("a", "idle"), { subsRun: true })).toBe("queued");
    expect(markOf(s("a", "idle"), { unseen: true })).toBe("done");
    expect(markOf(s("a", "completed"))).toBe("idle");
  });
});

describe("projectNow", () => {
  it("one row for a task with one session, a head for several, none for a 小队's; what runs or waits first", () => {
    const q = squad([p("lead", "idle", { role: "lead", parentId: null }), p("m", "running", { taskId: "tq" })]);
    const sessions = [
      s("one", "idle", { taskId: "t1", endedAt: ago(5) }),
      s("a", "running", { taskId: "t2", updatedAt: ago(40) }),
      s("b", "idle", { taskId: "t2", endedAt: ago(100) }),
      s("lead"),
      s("m", "running", { taskId: "tq" }),
      s("other", "running", { taskId: "tx", workspaceId: "w2" }),
    ];
    const tasks = [t("t1"), t("t2"), t("t3", { updatedAt: ago(500) }), t("tq"), t("tx", { workspaceId: "w2" })];
    const n = projectNow(w("w1", "mining"), world({ sessions, tasks, squads: [q] }), { listed: new Map(), unseen: new Set(["one"]) });
    expect(n.rows.map((r) => `${r.kind}:${r.key}:${r.mark}`)).toEqual(["task:t2:run", "session:t1:done", "empty:t3:idle"]);
    expect(n.tally).toEqual({ run: 1, wait: 0, bad: 0, done: 1 });
  });
  it("lists all that run or wait and at least three, the rest folded", () => {
    const rows = ["run", "wait", "bad", "run", "idle", "idle"].map((mark) => ({ mark: mark as never }));
    expect(splitRows(rows).shown.length).toBe(4);
    expect(splitRows(rows.slice(4)).shown.length).toBe(2);
  });
});

describe("squadRow", () => {
  it("lists the 领队 and 队员 at work, waiting or stuck; folds the quiet into 空闲 N · 交接了 M", () => {
    const q = squad([p("lead", "running", { role: "lead", parentId: null }), p("run", "running"), p("ask", "asking"), p("idle", "idle"), p("done", "handed"), p("kid", "running", { role: "sub", parentId: "done" })]);
    const sessions = [s("lead", "running"), s("run", "running"), s("ask", "idle"), s("idle"), s("done"), s("kid", "running")];
    const r = squadRow(squadNow(q, sessions));
    expect(r.shown.map((x) => `${x.x.p.sessionId}:${x.mark}`)).toEqual(["lead:run", "ask:wait", "run:run"]);
    expect([r.idle, r.handed]).toEqual([1, 1]);
    expect(r.tally).toEqual({ run: 2, wait: 1, bad: 0, done: 1 });
  });
});

describe("findIn", () => {
  it("tasks and sessions as 搜索 finds them, a 队员 by its 事项, then 小队 and projects; each with where it comes from", () => {
    const q = squad([p("lead", "idle", { role: "lead", parentId: null }), p("m", "running", { item: "R1 · 界面运行时加载" })], "q1", "AMO 开发");
    const sessions = [s("lead"), s("m", "running"), s("x", "idle", { taskId: "t1", title: "R1+R2 接到新 rewrite" })];
    const hits = findIn(world({ sessions, tasks: [t("t1", { title: "接新仓库" }), t("t2", { title: "R12 空任务" })], squads: [q] }), "r1", { listed: new Map(), unseen: new Set() });
    expect(hits.map((h) => `${h.kind}:${h.title}`)).toEqual(["session:R1+R2 接到新 rewrite", "task:R12 空任务", "session:R1 · 界面运行时加载"]);
    expect(hits[0]).toMatchObject({ source: { kind: "project", name: "mining" }, mark: "idle" });
    expect(hits[2]).toMatchObject({ source: { kind: "squad", name: "AMO 开发" }, mark: "run" });
    expect(findIn(world({ squads: [q] }), "开发", { listed: new Map(), unseen: new Set() }).map((h) => h.kind)).toEqual(["squad"]);
    expect(findIn(world({}), "min", { listed: new Map(), unseen: new Set() }).map((h) => h.kind)).toEqual(["project"]);
    expect(findIn(world({}), "  ", { listed: new Map(), unseen: new Set() })).toEqual([]);
  });
});

describe("tally and shortAgo", () => {
  it("counts spinning with ◐, and says how long ago in a few characters", () => {
    expect(tally(["run", "queued", "wait", "bad", "done", "idle"])).toEqual({ run: 2, wait: 1, bad: 1, done: 1 });
    expect([shortAgo(ago(0), NOW), shortAgo(ago(12), NOW), shortAgo(ago(180), NOW), shortAgo(ago(30 * 60), NOW)]).toEqual(["现在", "12分", "3时", "昨天"]);
  });
});
