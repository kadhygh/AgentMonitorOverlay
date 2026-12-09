import { describe, expect, it } from "vitest";
import { fromMember, itemKey, splitLeadTalk, type DecisionRequest, type MessageOrigin, type SessionItem, type SquadTold, type SquadView } from "@amo-studio/protocol";
import { buildTranscript } from "../chat/turns.js";
import { arrive, awaySpan } from "./leadHere.js";
import { answeredEvents, rowKey, talkRows, withTold } from "./leadTalk.js";

// 领队对话分流 (R4-14 第 2 步, plans/done/lead-talk.md): what is with the person stays in the chat, what a 队员 set off goes to 小队动态,
// what cannot be told stays. Rows as the runtimes store them: Claude's message before its turn, Codex's behind it.

const T0 = Date.parse("2026-12-08T10:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

const squad = {
  id: "q1",
  lead: { sessionId: "lead" },
  sessions: [
    { sessionId: "lead", title: "领队", role: "lead", item: null, items: [] },
    { sessionId: "a", title: "甲", role: "member", item: "R2 · 列表", items: [{ item: "R1 · 筛选", since: at(0), handoffAt: at(50) }, { item: "R2 · 列表", since: at(60) }] },
    { sessionId: "b", title: "乙", role: "member", item: null, items: [] },
  ],
} as unknown as SquadView;

/** A conversation written down row by row. */
function talk() {
  const items: SessionItem[] = [];
  let turn = "";
  const add = (s: number, x: Record<string, unknown>, tid?: string) => {
    const id = String(x.id ?? `i${items.length}`);
    items.push({ id, sessionId: "lead", seq: items.length + 1, createdAt: at(s), ...(tid ? { raw: { runtime: "claude", turnId: tid } } : {}), ...x } as unknown as SessionItem);
    return id;
  };
  const api = {
    items,
    me: (s: number, text: string, x = {}) => add(s, { type: "user", text, id: text, ...x }),
    report: (s: number, from: string, text: string, x = {}) => add(s, { type: "user", text: `【回报 #1】\n${text}`, id: text, origin: { kind: "report", from, sessionId: from, state: "done" } satisfies MessageOrigin, ...x }),
    mail: (s: number, text: string, origin: Partial<MessageOrigin>, x = {}) => add(s, { type: "user", text, id: text, origin: { kind: "mail", from: "x", ...origin }, ...x }),
    start: (s: number, id: string) => {
      turn = id;
      add(s, { type: "turn", turnId: id, state: "running", startedAt: at(s) });
    },
    tool: (s: number) => add(s, { type: "tool", name: "shell", status: "completed", summary: "" }, turn),
    say: (s: number, text: string) => add(s, { type: "agent", markdown: text, streaming: false, id: text }, turn),
    row: (s: number, x: Record<string, unknown>) => add(s, x, turn),
    end: (s: number, state = "completed") => {
      const i = items.findIndex((x) => x.type === "turn" && x.turnId === turn);
      items[i] = { ...items[i]!, state, endedAt: at(s) } as SessionItem;
    },
    split: (inTurn = false) => splitLeadTalk(items, fromMember(squad, [{ id: "old", startedBy: "lead" }]), inTurn),
  };
  return api;
}
/** The chat's words, in order. */
const words = (list: readonly SessionItem[]) => list.flatMap((i) => (i.type === "user" || i.type === "agent" ? [i.id] : i.type === "notice" || i.type === "error" ? [i.message] : []));

describe("splitLeadTalk", () => {
  it("the person's turns in the chat, a 队员's with the 领队's reply in 小队动态; one without a message goes with the one before", () => {
    const t = talk();
    t.me(0, "开工");
    t.start(1, "t1");
    t.say(5, "派好了");
    t.end(6);
    t.report(10, "a", "做完了");
    t.start(11, "t2");
    t.tool(12);
    t.say(15, "收到，合了");
    t.end(16);
    t.start(20, "t3");
    t.say(21, "后台跑完了");
    t.end(22);
    t.me(30, "怎么样了");
    t.start(31, "t4");
    t.say(35, "都好");
    t.end(36);
    t.start(40, "t5");
    t.say(41, "命令跑完了");
    t.end(42);
    const s = t.split();
    expect(words(s.chat)).toEqual(["开工", "派好了", "怎么样了", "都好", "命令跑完了"]);
    expect(s.rounds.map((r) => [r.messages.map((m) => m.item.id), r.replies.map((x) => x.id), r.people, r.inChat])).toEqual([
      [["做完了"], ["收到，合了"], ["a"], false],
      [[], ["后台跑完了"], ["a"], false],
    ]);
    expect(s.hidden.has("收到，合了")).toBe(true);
  });

  it("a report that came while the 领队 worked for the person: their turn stays whole, the next one is 小队动态 (with and without readAt)", () => {
    for (const readAt of [undefined, at(21)]) {
      const t = talk();
      t.me(0, "查一下");
      t.start(1, "t1");
      t.tool(2);
      t.report(5, "a", "做完了", readAt ? { readAt } : {});
      t.tool(6);
      t.say(19, "查到了");
      t.end(20);
      t.start(21.1, "t2");
      t.say(25, "合了");
      t.end(26);
      const s = t.split();
      expect(words(s.chat)).toEqual(["查一下", "查到了"]);
      // One turn again, not cut in two by the report's row.
      expect(buildTranscript(s.chat, false).map((x) => [x.inputs.length, x.answer?.id])).toEqual([[1, "查到了"]]);
      expect(s.rounds[0]).toMatchObject({ people: ["a"], replies: [{ id: "合了" }] });
    }
  });

  it("Codex: the message behind its turn's row, ends in whole seconds", () => {
    const t = talk();
    t.start(0, "t1");
    t.row(0.4, { type: "user", text: "开工", id: "开工" });
    t.report(3, "a", "做完了", { readAt: at(9.5) });
    t.say(8, "派好了");
    t.end(9);
    t.start(9, "t2");
    t.say(12, "合了");
    t.end(12);
    t.start(20, "t3");
    t.row(20.5, { type: "user", text: "在吗", id: "在吗" });
    t.say(22, "在");
    t.end(22);
    expect(words(t.split().chat)).toEqual(["开工", "派好了", "在吗", "在"]);
  });

  it("Codex: turns shorter than a second, each ended before it began by its own word", () => {
    const t = talk();
    t.start(1.33, "t1");
    t.row(1.34, { type: "user", text: "派活", id: "派活" });
    t.say(1.42, "派好了");
    t.end(1);
    t.report(1.49, "a", "做完了", { readAt: at(1.496) });
    t.start(1.506, "t2");
    t.say(1.54, "合了");
    t.end(1);
    const s = t.split();
    expect(words(s.chat)).toEqual(["派活", "派好了"]);
    expect(s.rounds).toMatchObject([{ messages: [{ read: true }], replies: [{ id: "合了" }], inChat: false }]);
  });

  it("Codex: a report that waits is stored with the turn that ran, not the one that reads it (with and without readAt)", () => {
    for (const readAt of [undefined, at(21)]) {
      const t = talk();
      t.start(0, "t1");
      t.row(0.1, { type: "user", text: "查一下", id: "查一下" });
      const waits = { type: "user", text: "做完了", id: "做完了", origin: { kind: "report", from: "a", sessionId: "a", state: "done" } };
      t.row(0.2, { ...waits, delivery: "held" });
      expect(t.split(true).rounds).toMatchObject([{ turn: null, messages: [{ read: false }] }]);
      t.items.pop();
      t.row(0.2, { ...waits, ...(readAt ? { readAt } : {}) });
      t.say(19, "查到了");
      t.end(20);
      t.start(21.1, "t2");
      t.say(25, "合了");
      t.end(26);
      const s = t.split();
      expect(words(s.chat)).toEqual(["查一下", "查到了"]);
      expect(s.rounds).toMatchObject([{ people: ["a"], replies: [{ id: "合了" }] }]);
    }
  });

  it("sent in together: the chat, the reports as a number on the person's message", () => {
    const t = talk();
    t.report(1, "a", "做完了", { withPerson: true, readAt: at(5.2) });
    t.report(2, "b", "也好了", { withPerson: true, readAt: at(5.2) });
    t.me(5, "继续");
    t.start(5.1, "t1");
    t.say(9, "两件都好了，继续");
    t.end(10);
    const s = t.split();
    expect(words(s.chat)).toEqual(["继续", "两件都好了，继续"]);
    expect([...s.also]).toEqual([["继续", 2]]);
    expect(s.rounds).toMatchObject([{ inChat: true, people: ["a", "b"], replies: [{ id: "两件都好了，继续" }] }]);
  });

  it("the person writes while it deals with a report: the chat from there on; the next turn too when nobody knows which read it", () => {
    const run = (x: Record<string, unknown>) => {
      const t = talk();
      t.report(0, "a", "做完了");
      t.start(1, "t1");
      t.tool(2);
      t.say(3, "先看看 a 的");
      t.me(5, "先停一下", x);
      t.say(8, "好，停了");
      t.end(9);
      t.report(9.5, "b", "也好了");
      t.start(10, "t2");
      t.say(12, "b 的收到");
      t.end(13);
      return t.split();
    };
    expect(words(run({ readAt: at(5.5) }).chat)).toEqual(["先停一下", "好，停了"]);
    expect(words(run({ readAt: at(9.2) }).chat)).toEqual(["先停一下", "b 的收到"]);
    expect(words(run({}).chat)).toEqual(["先停一下", "好，停了", "b 的收到"]);
  });

  it("what has to be seen is in the chat with what set it off: an error, a stop, a question, an approval that waits; notices always", () => {
    const run = (row: Record<string, unknown> | null, state = "completed") => {
      const t = talk();
      t.report(0, "a", "做完了");
      t.start(1, "t1");
      t.say(2, "看看");
      if (row) t.row(3, row);
      t.end(4, state);
      return words(t.split().chat);
    };
    expect(run(null)).toEqual([]);
    expect(run({ type: "error", message: "断了" }, "failed")).toEqual(["做完了", "看看", "断了"]);
    expect(run(null, "interrupted")).toEqual(["做完了", "看看"]);
    expect(run({ type: "question", state: "answered" })).toEqual(["做完了", "看看"]);
    expect(run({ type: "approval", state: "pending" })).toEqual(["做完了", "看看"]);
    expect(run({ type: "approval", state: "approved" })).toEqual([]);
    expect(run({ type: "compaction", state: "completed" })).toEqual([]);
    expect(run({ type: "notice", level: "warning", message: "额度快用完了" })).toEqual(["额度快用完了"]);
  });

  it("not read yet: 小队动态 while it works; in the chat when it waits for the person; withdrawn nowhere", () => {
    const t = talk();
    t.me(0, "开工");
    t.start(1, "t1");
    t.report(2, "a", "等着", { delivery: "held" });
    t.report(3, "a", "没送到", { delivery: "unsent" });
    t.report(3, "a", "撤了", { delivery: "withdrawn" });
    t.me(4, "还有", { delivery: "waiting" });
    expect(words(t.split(true).chat)).toEqual(["开工", "没送到", "还有"]);
    t.end(5);
    const s = t.split(false);
    expect(words(s.chat)).toEqual(["开工", "等着", "没送到", "还有"]);
    expect(s.rounds.map((r) => [r.turn, r.messages[0]!.item.id, r.messages[0]!.read])).toEqual([[null, "等着", false], [null, "没送到", false]]);
  });

  it("only its 队员's: the person's answer on a card, the 调度, 中转 and a session nobody knows are in the chat; old rows by their 【…】 line", () => {
    const t = talk();
    const turn = (n: number) => {
      t.start(n, `t${n}`);
      t.say(n + 1, `回 ${n}`);
      t.end(n + 2);
    };
    t.mail(0, "针对你的问题，我的决定：发", { from: "我" });
    turn(1);
    t.mail(10, "归档了的队员问", { sessionId: "old" });
    turn(11);
    t.mail(20, "不认识的会话", { sessionId: "elsewhere" });
    turn(21);
    t.me(30, "【小队「x」的领队「y」传话：要回复它】\n调度说的");
    turn(31);
    t.me(40, "【你开的会话「甲」（a）这一轮做完了】\n老的回报");
    turn(41);
    t.mail(50, "中转", { kind: "team" });
    turn(51);
    expect(words(t.split().chat).filter((w) => w.startsWith("回 "))).toEqual(["回 1", "回 21", "回 31", "回 51"]);
  });
});

describe("talkRows", () => {
  it("a row per 事项, the latest first: each message and reply whole and in order; one archived by its name", () => {
    const t = talk();
    t.report(40, "a", "筛选做完了\n第二行");
    t.start(41, "t1");
    t.say(42, "先看");
    t.say(44, "筛选合了");
    t.end(45);
    t.report(70, "a", "列表卡住了");
    t.report(71, "gone", "老的做完了");
    t.start(72, "t2");
    t.say(75, "两件都看了");
    const rows = talkRows(t.split(true), squad, []);
    expect(rows.map((r) => [r.name, r.sessionId, r.running])).toEqual([
      ["R2 · 列表", "a", true],
      ["gone", null, true],
      ["R1 · 筛选", "a", false],
    ]);
    expect(rows[2]!.events.map((e) => [e.kind, e.text])).toEqual([
      ["wrote", "【回报 #1】\n筛选做完了\n第二行"],
      ["reply", "先看\n\n筛选合了"],
    ]);
    expect(rows[0]!.events.at(-1)!.text).toBe("两件都看了");
  });
});

describe("领队告诉你, 小结", () => {
  const told = (item: string, placed: number, text: string, before: SquadTold["before"] = []): SquadTold => ({ key: itemKey(item), item, text, at: at(placed), placedAt: at(placed), before });

  it("one card per number", () => {
    expect(["R4-14 · 分流", "r4-14：第 3 步", "R4-14"].map(itemKey)).toEqual(["r4-14", "r4-14", "r4-14"]);
    expect(itemKey("R4-1 · 列表")).not.toBe(itemKey("R4-14 · 分流"));
    expect(itemKey("整理 文档")).toBe("整理 文档");
  });

  it("stands behind the turn that ran where it was placed, also one the chat does not show; a turn stays one", () => {
    const t = talk();
    t.me(0, "查一下");
    t.start(1, "t1");
    t.tool(2);
    t.say(6, "查到了");
    t.end(7);
    t.report(10, "a", "做完了");
    t.start(11, "t2");
    t.say(14, "合了");
    t.end(15);
    t.me(20, "好");
    const s = t.split();
    const cards = [told("R1 · 筛选", 3, "第一张"), told("R2 · 列表", 12, "第二张")];
    const shown = withTold(s.chat, cards);
    expect(words(shown)).toEqual(["查一下", "查到了", "第一张", "第二张", "好"]);
    expect(buildTranscript(shown, false)[0]!.answer?.id).toBe("查到了");
    // The same rows while nothing about them changes: the turns they stand in are not drawn again.
    expect(withTold(s.chat, cards).filter((i) => i.type === "notice")).toEqual(shown.filter((i) => i.type === "notice"));
    expect(withTold(s.chat, cards).find((i) => i.type === "notice")).toBe(shown.find((i) => i.type === "notice"));
    expect(words(withTold(t.items, cards))).toEqual(["查一下", "查到了", "第一张", "做完了", "合了", "第二张", "好"]);
  });

  it("is in its 事项's row of 小队动态 with what it said before, or in one of its own", () => {
    const t = talk();
    t.report(40, "a", "做完了");
    t.start(41, "t1");
    t.say(42, "合了");
    t.end(45);
    const rows = talkRows(t.split(), squad, [], [told("R1 · 筛选上线", 50, "能用了", [{ at: at(41.5), text: "快好了" }]), told("备份", 60, "坏了")]);
    expect(rows.map((r) => [r.name, r.events.map((e) => `${e.kind} ${e.text.split("\n").at(-1)}`)])).toEqual([
      ["备份", ["told 坏了"]],
      ["R1 · 筛选", ["wrote 做完了", "told 快好了", "reply 合了", "told 能用了"]],
    ]);
  });

  it("away is ten minutes without a sign of being there; a 小结 not read goes on from where it began", () => {
    const now = (min: number) => at(min * 60);
    const ms = (min: number) => Date.parse(now(min));
    expect(awaySpan(undefined, ms(0))).toBeNull();
    let here = arrive(undefined, now(0));
    expect(awaySpan(here, ms(9))).toBeNull();
    expect(awaySpan(here, ms(11))).toEqual({ from: now(0) });
    here = arrive(here, now(5));
    expect(here).toEqual({ at: now(5) });
    here = arrive(here, now(30));
    expect(awaySpan(here, ms(31))).toEqual({ from: now(5), to: now(30) });
    here = arrive(here, now(32));
    expect(awaySpan(here, ms(60))).toEqual({ from: now(5) });
    expect(awaySpan(arrive(here, now(60)), ms(60))).toEqual({ from: now(5), to: now(60) });
  });
});

describe("你回答了它的问题 (R5-8)", () => {
  it("a 队员's own card, answered or declined, is in the row of the 事项 it asked on; one still open, a 知会 and another 事项's are not", () => {
    const card = (x: Partial<DecisionRequest>) => ({ id: "d", sessionId: "a", taskId: null, question: "先修哪个？", options: [], state: "answered", answer: "筛选", createdAt: at(70), answeredAt: at(80), ...x }) as DecisionRequest;
    const row = { key: rowKey(squad, "a", at(70)), sessionId: "a" };
    const got = answeredEvents([card({}), card({ id: "e", state: "declined", answer: null, declineReason: "以后再说" }), card({ id: "f", notice: true }), card({ id: "g", state: "open", answeredAt: null }), card({ id: "h", createdAt: at(10) })], squad, row);
    expect(got.map((e) => e.id)).toEqual(["answered:d", "answered:e"]);
    expect(got[0]).toMatchObject({ kind: "answered", at: at(80) });
    expect(got[0]!.text).toContain("> 先修哪个？");
    expect(got[0]!.text).toContain("筛选");
    expect(got[1]!.text).toContain("没答：以后再说");
  });
});
