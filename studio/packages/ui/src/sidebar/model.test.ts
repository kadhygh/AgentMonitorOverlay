import { describe, expect, it } from "vitest";
import { attentionView, type DecisionRequest, type Session, type SessionStatus, type SquadSession, type SquadState, type SquadView, type Task, type Workspace } from "@amo-studio/protocol";
import { squadNow } from "../squads/model.js";
import { findIn, leadTitle, markOf, partitionNav, projectNow, sessionMarks, shortAgo, splitRows, squadRow, tally, type NavWorld } from "./model.js";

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

describe("sessionMarks", () => {
  it("keeps the most urgent mark, including a child's approval and decisions during a turn", () => {
    const sessions = [
      s("a", "awaiting-answer"), s("kid", "awaiting-review", { kind: "sub", parentId: "a" }),
      s("ask", "awaiting-answer"), s("card", "running"), s("run", "running"), s("done"), s("read"), s("bad", "error"),
      s("bg"), s("sub", "running", { kind: "sub", parentId: "bg" }),
      s("gone", "awaiting-approval", { archivedAt: ago(1) }),
      s("limit", "idle", { wake: { limit: { resetsAt: null } } } as Partial<Session>),
    ];
    const marks = sessionMarks(world({ sessions }), [card("d", "card", ago(10)), card("d2", "gone", ago(10))], seen(["read"]), attentionView({}));
    expect(Object.fromEntries(marks)).toEqual({ a: "approval", ask: "answer", card: "decision", run: "run", done: "done", bad: "error", bg: "run", limit: "stuck" });
    expect(markOf(s("stopped", "interrupted"))).toBe("error");
    expect(markOf(s("read", "completed"))).toBe("idle");
  });

  it("keeps quiet and remote-held tasks silent, unless also mine or tracked", () => {
    const tasks = ["quiet", "held", "also", "track"].map((id) => t(id));
    const sessions = tasks.map(({ id }) => s(id, "awaiting-approval", { taskId: id }));
    const a = attentionView({ quiet: "quiet", also: "also", track: "track" }, new Set(["held", "also", "track"]), sessions);
    const input = world({ tasks, sessions });
    const marks = sessionMarks(input, [card("d", "quiet", ago(10))], seen(), a);
    expect([...marks.keys()]).toEqual(["also", "track"]);
    expect(projectNow(input, marks, a, []).groups.get("w1")?.[0]).toMatchObject({ quiet: true, mark: "idle" });
  });
});

describe("projectNow", () => {
  it("keeps one row in last-update order, opens the newest person's conversation, and counts each task once", () => {
    const q = squad([p("lead", "idle", { role: "lead", parentId: null }), p("member", "running", { taskId: "squad" })]);
    const sessions = [
      s("new", "idle", { taskId: "one", updatedAt: ago(2) }),
      s("waiting", "awaiting-answer", { taskId: "two", updatedAt: ago(20) }),
      s("recent", "idle", { taskId: "two", updatedAt: ago(10) }),
      s("delegated", "running", { taskId: "two", startedBy: "recent", updatedAt: ago(1) }),
      s("archived", "running", { taskId: "two", archivedAt: ago(1) }),
      s("member", "running", { taskId: "squad" }), s("lead"),
    ];
    const tasks = [t("two"), t("one"), t("empty"), t("squad"), t("gone", { archivedAt: ago(1) })];
    const input = world({ tasks, sessions, squads: [q] });
    const a = attentionView({});
    const rows = projectNow(input, sessionMarks(input, [], seen(), a), a, []).groups.get("w1")!;
    expect(rows.map((r) => [r.task.id, r.session?.id, r.mark, r.count])).toEqual([["one", "new", "done", 1], ["two", "recent", "answer", 2], ["empty", undefined, "idle", 0]]);
    expect(tally(rows)).toEqual([{ mark: "answer", count: 1 }]);
  });

  it("opens a newer fork but never jumps to a delegated conversation or a runtime subagent", () => {
    const sessions = [
      s("root", "idle", { taskId: "t" }),
      s("fork", "idle", { taskId: "t", kind: "fork", parentId: "root", updatedAt: ago(5) }),
      s("delegate", "idle", { taskId: "t", startedBy: "root", updatedAt: ago(3) }),
      s("sub", "interrupted", { taskId: "t", kind: "sub", parentId: "root", updatedAt: ago(1) }),
    ];
    const input = world({ tasks: [t("t")], sessions });
    const a = attentionView({});
    const row = projectNow(input, sessionMarks(input, [], seen(["fork", "root", "delegate"]), a), a, []).groups.get("w1")![0]!;
    expect(row.session?.id).toBe("fork");
    expect(row.mark).toBe("idle");
  });

  it("unions pins and tracking, includes tasks without sessions and keeps 公共 separate", () => {
    const tasks = [t("both"), t("pin"), t("tracked"), t("other"), t("common", { workspaceId: "c" })];
    const input = world({ tasks, workspaces: [w("w1", "mining"), { ...w("c", "公共"), builtin: "common" }] });
    const n = projectNow(input, new Map(), attentionView({ both: "track", tracked: "track" }), ["pin", "tracked", "both"].map((id) => ({ kind: "task", id })));
    expect(n.pinned.map((r) => r.task.id)).toEqual(["pin", "tracked", "both"]);
    expect(n.groups.get("w1")!.map((r) => r.task.id)).toEqual(["other"]);
    expect(n.common.map((r) => r.task.id)).toEqual(["common"]);
  });

  it("keeps the first five and older urgent rows in place, folding unread completions too", () => {
    const tasks = Array.from({ length: 10 }, (_, i) => t(String(i), { updatedAt: ago(i) }));
    const sessions = tasks.map((task) => s(task.id, "idle", { taskId: task.id, updatedAt: task.updatedAt }));
    const rows = projectNow(world({ tasks, sessions }), new Map([["5", "done"], ["6", "run"], ["8", "decision"], ["9", "error"]]), attentionView({}), []).groups.get("w1")!;
    expect(splitRows(rows).map((r) => r.task.id)).toEqual(["0", "1", "2", "3", "4", "6", "8", "9"]);
  });
});

it("partitions mixed pins without repeating a task under its pinned project or a lead under its squad", () => {
  const q = squad([p("lead", "idle", { role: "lead", parentId: null }), p("member", "idle")]);
  const input = world({ tasks: [t("a"), t("b")], squads: [q], sessions: [s("lead"), s("member")] });
  const a = attentionView({ b: "track" });
  const row = squadRow(squadNow(q, input.sessions), new Map(), a);
  const task = { kind: "task", id: "a" } as const;
  const group = { kind: "squad", id: q.id } as const;
  const lead = { kind: "session", id: "lead" } as const;
  const project = { kind: "project", id: "w1" } as const;
  for (const pins of [[task], [task, project], [lead, task, project, group]]) {
    const layout = partitionNav(pins, input.workspaces, [row]);
    expect(layout.projects.length).toBe(pins.includes(project) ? 0 : 1);
    expect(layout.squads.length).toBe(pins.includes(group) ? 0 : 1);
    expect(layout.leadPinned(row)).toBe(pins.includes(lead));
    const tasks = projectNow(input, new Map(), a, pins);
    expect(tasks.pinned.map((r) => r.task.id)).toEqual(["a"]);
    expect(tasks.groups.get("w1")).toMatchObject([{ task: { id: "b" }, tracked: true }]);
  }
  const onlyLead = partitionNav([lead], input.workspaces, [row]);
  expect(onlyLead.squads).toHaveLength(1);
  expect(onlyLead.leadPinned(row)).toBe(true);
  expect(row.session("member")?.x.p.sessionId).toBe("member");
});

describe("squadRow · R6-39", () => {
  const lead = p("lead", "idle", { role: "lead", parentId: null });
  const row = (members: SquadSession[], sessions: Session[], options: { decisions?: DecisionRequest[]; read?: string[]; acked?: string[] } = {}) => {
    const q = squad([lead, ...members]);
    const a = attentionView({ muted: "quiet" });
    const marks = sessionMarks(world({ sessions, squads: [q] }), options.decisions ?? [], seen(options.read), a);
    return squadRow(squadNow(q, sessions, new Set(options.acked)), marks, a);
  };

  it("summarises a dozen running members with one flag, including automatic members and background work", () => {
    const members = Array.from({ length: 14 }, (_, i) => p(String(i), "running", { mode: "auto" }));
    const r = row(members, members.map((x) => s(x.sessionId, "running")));
    expect(r.members).toHaveLength(14);
    expect(r).toMatchObject({ running: true, decisions: 0, reviews: 0, needs: 0 });
    expect(row([p("bg", "background")], [s("bg")])).toMatchObject({ running: true, needs: 0 });
    expect(row([p("muted", "running")], [s("muted", "running")])).toMatchObject({ running: false, needs: 0 });
  });

  it("counts the lead's decision and a member's question once each, plus unseen work and unacknowledged stops", () => {
    const members = [p("ask", "asking"), p("done", "idle"), p("handoff", "handed"), p("stop", "stuck", { mode: "manual" }), p("muted", "asking")];
    const sessions = [s("lead"), s("ask", "awaiting-answer"), s("done"), s("handoff"), s("stop"), s("muted", "awaiting-answer")];
    const decisions = [card("a", "lead", ago(10)), card("b", "ask", ago(5))];
    expect(row(members, sessions, { decisions })).toMatchObject({ decisions: 2, reviews: 3, needs: 5, running: false });
    expect(row(members, sessions, { decisions, read: ["done", "handoff"], acked: [`stop@${ago(30)}`] })).toMatchObject({ decisions: 2, reviews: 0 });
    expect(row([], [s("lead", "awaiting-answer")])).toMatchObject({ decisions: 1, reviews: 0 });
  });

  it("includes real approvals and direct questions from automatic members", () => {
    const members = [p("a", "approval", { mode: "auto" }), p("b", "asking", { mode: "auto" })];
    expect(row(members, [s("a", "awaiting-approval"), s("b", "awaiting-answer")])).toMatchObject({ decisions: 2, reviews: 0 });
  });

  it("excludes an automatic member's stop, completion, handoff and nested stops", () => {
    const members = [p("a", "stuck", { mode: "auto" }), p("b", "idle", { mode: "auto" }), p("c", "handed", { mode: "auto" }), p("kid", "stuck", { role: "sub", parentId: "a" })];
    expect(row(members, [s("a", "error"), s("b"), s("c"), s("kid")])).toMatchObject({ decisions: 0, reviews: 0, running: false });
  });
});

it("drops the repeated squad name and lead label without removing words from the conversation's title", () => {
  expect(leadTitle("AMO 维护 · 第 6 轮", "AMO 维护 · 第 6 轮 · 领队")).toBe("领队");
  expect(leadTitle("WOW教练", "WOW教练 · 领队")).toBe("领队");
  expect(leadTitle("WOW教练", "领队 · WOW教练 · 梳理工程")).toBe("领队 · 梳理工程");
  expect(leadTitle("工程", "领队交接 · 梳理工程")).toBe("领队 · 领队交接 · 梳理工程");
});

describe("findIn", () => {
  it("tasks and sessions as 搜索 finds them, a 队员 by its 事项, then 小队 and projects; each with where it comes from", () => {
    const q = squad([p("lead", "idle", { role: "lead", parentId: null }), p("m", "running", { item: "R1 · 界面运行时加载" })], "q1", "AMO 开发");
    const sessions = [s("lead"), s("m", "running"), s("x", "idle", { taskId: "t1", title: "R1+R2 接到新 rewrite" })];
    const hits = findIn(world({ sessions, tasks: [t("t1", { title: "接新仓库" }), t("t2", { title: "R12 空任务" })], squads: [q] }), "r1", new Map([["m", "run"]]));
    expect(hits.map((h) => `${h.kind}:${h.title}`)).toEqual(["session:R1+R2 接到新 rewrite", "task:R12 空任务", "session:R1 · 界面运行时加载"]);
    expect(hits[0]).toMatchObject({ source: { kind: "project", name: "mining" }, mark: "idle" });
    expect(hits[2]).toMatchObject({ source: { kind: "squad", name: "AMO 开发" }, mark: "run" });
    expect(findIn(world({ squads: [q] }), "开发", new Map([["m", "run"]])).map((h) => h.kind)).toEqual(["squad"]);
    expect(findIn(world({}), "min", new Map([["m", "run"]])).map((h) => h.kind)).toEqual(["project"]);
    expect(findIn(world({}), "  ", new Map([["m", "run"]]))).toEqual([]);
  });
});

describe("shortAgo", () => {
  it("says how long ago in a few characters", () => {
    expect([shortAgo(ago(0), NOW), shortAgo(ago(12), NOW), shortAgo(ago(180), NOW), shortAgo(ago(30 * 60), NOW)]).toEqual(["现在", "12分", "3时", "昨天"]);
  });
});
