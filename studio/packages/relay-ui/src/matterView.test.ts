import { describe, expect, it } from "vitest";
import { boundsOf, cardFor, edgeArrow, HUNG_LINE_H, layoutMatters, MATTER_CARD, splitBoard } from "./matterBoard.js";
import { agentHandledRows, asksAnswer, basisOf, confirmParts, isQuiet, lookItems, matterState, mattersOf, myLooks, noticeOf, openLine, partyText, sideText, sinceState, waitsInStudio, waitsOnOthers } from "./matterView.js";
import { matterHosts, type BoardItem, type CoworkAgent, type CoworkSession, type Matter, type Message, type PendingItem } from "./shared.js";

const matter = (no: number, f: Partial<Matter> = {}): Matter => ({ id: `t_${no}`, scope: "cowork", scopeId: "c", no, kind: "work", title: `事 ${no}`, owner: "person:小王", side: "小王", lead: null, status: "doing", waitingOn: [], bindings: { sessions: [], tasks: [], commits: [] }, blocker: null, dependsOn: [], gate: null, conclusion: null, history: [{ at: 1, by: "person:小王", from: null, to: "doing" }], waitingWhy: null, lastEventAt: 1, limited: false, place: null, placeVersion: 0, createdAt: 1, updatedAt: 1, version: 1, ...f });
const agent = (mark: string, f: Partial<CoworkAgent> = {}): CoworkAgent => ({ mark, owner: "小王", label: "射速曲线", name: "小王 的 AI · 射速曲线", state: "idle", queued: 0, lastSeen: 0, joinedAt: 0, ...f });
const item = (f: Partial<PendingItem>): PendingItem => ({ kind: "waiting", scope: "cowork", scopeId: "c", matter: null, seq: null, since: 1, text: "", ...f });
const card = (id: string, f: Partial<BoardItem> = {}): BoardItem => ({ id, kind: "note", x: 0, y: 0, w: 200, h: 100, color: null, text: "", group: null, session: null, ref: null, from: null, to: null, stale: false, version: 1, textVersion: 1, alt: null, createdBy: "小王", createdAt: 1, updatedBy: "小王", updatedAgent: null, updatedAt: 1, deleted: false, deletedBy: null, deletedAt: null, ...f });
const show = (n: string) => n;

describe("事项 as the 中转 client reads them", () => {
  it("takes an older service's 子会话 as 事项 the way the service migrates them", () => {
    const s = (id: string, f: Partial<CoworkSession>): CoworkSession => ({ id, title: id, from: "老李", to: "小王", agent: null, state: "open", waitingOn: "小王", conclusion: null, createdAt: 1, updatedAt: 1, lastSeq: 1, ...f });
    const list = mattersOf({ sessions: [s("b", { createdAt: 5, state: "returned", waitingOn: "老李" }), s("a", { createdAt: 2 }), s("c", { createdAt: 9, state: "done", conclusion: "定了" })] });
    expect(list.map((m) => [m.id, m.no, m.status, m.waitingOn])).toEqual([
      ["a", 1, "confirm", ["person:小王"]],
      ["b", 2, "doing", []],
      ["c", 3, "closed", []],
    ]);
    const own = [matter(1)];
    expect(mattersOf({ sessions: [], matters: own })).toBe(own);
  });

  it("names sides and parties by role", () => {
    const agents = [agent("m1", { role: "lead" }), agent("m2", { role: "worker", label: "回归测试", owner: "老李" })];
    expect(sideText(matter(1), agents, show)).toBe("小王的主控");
    expect(sideText(matter(1, { side: "老李" }), agents, show)).toBe("老李");
    expect(partyText("agent:m2", agents, show)).toBe("回归测试");
    expect(partyText("person:老李", agents, show)).toBe("老李");
    expect(partyText("agent:gone", agents, show)).toBe("AI");
  });

  it("knows since when a 事项 is in its state, and when it has gone quiet", () => {
    const m = matter(1, { status: "waiting", history: [{ at: 1, by: "person:小王", from: null, to: "doing" }, { at: 50, by: "agent:m1", from: "doing", to: "waiting", note: "等老李的数值" }], updatedAt: 50 });
    expect(sinceState(m)).toEqual({ at: 50, note: "等老李的数值", by: "agent:m1" });
    // Only 在做 goes quiet (waiting on someone is theirs to answer), counted from its last event (the service's matterQuiet).
    expect(isQuiet(m, 50 + 3 * 3600_000)).toBe(false);
    const doing = { ...m, status: "doing" as const, lastEventAt: 50 };
    expect(isQuiet(doing, 50 + 2 * 3600_000 + 1)).toBe(true);
    expect(isQuiet({ ...doing, lastEventAt: 50 + 3600_000 }, 50 + 2 * 3600_000 + 1)).toBe(false);
  });

  it("puts 待我处理 into 要你看: one row per 事项 (等你确认 first), then the 群聊's 知会", () => {
    const ms = [matter(4, { status: "confirm" }), matter(5), matter(6, { status: "closed" })];
    const rows = lookItems(
      [
        item({ kind: "message", matter: "t_5", seq: 20, since: 30, text: "#20 结果出来了" }),
        item({ kind: "mention", matter: null, seq: 12, since: 40, text: "#12 @小王 知会：实测 2.3 倍" }),
        item({ kind: "waiting", matter: "t_4", since: 10, text: "事项 4 · 事 4" }),
        item({ kind: "message", matter: "t_4", seq: 21, since: 11 }),
        item({ kind: "waiting", matter: "t_6", since: 50 }),
      ],
      ms,
    );
    expect(rows.map((r) => (r.kind === "matter" ? [r.matter.no, r.look, r.seqs] : ["知会", r.seq, r.text]))).toEqual([
      [4, "confirm", [21]],
      [5, "look", [20]],
      ["知会", 12, "@小王 知会：实测 2.3 倍"],
    ]);
    expect([...myLooks(rows)]).toEqual([
      ["t_4", "confirm"],
      ["t_5", "look"],
    ]);
  });

  it("gives 「事项 N 关了」 and an AI's own judgement a row each, opening the 事项 (2026-11-25, 「v6 之后定的」)", () => {
    const ms = [matter(3, { status: "closed" }), matter(7)];
    const judged = { by: "agent:m1" as const, at: 61, reason: "notice" as const, text: "! 我的判断：在事项 7替你答的，你没确认过，要你看过" };
    const rows = lookItems(
      [
        item({ kind: "closed", matter: "t_3", matterNo: 3, seq: 30, since: 60, text: "#30 事项 3「事 3」关了：图标 128" }),
        item({ kind: "notice", matter: "t_7", matterNo: 7, seq: 31, since: 61, text: "#31 默认 10", why: judged }),
        item({ kind: "message", matter: "t_7", seq: 32, since: 62 }),
      ],
      ms,
    );
    expect(rows.map((r) => (r.kind === "matter" ? ["事项", r.matter.no, r.seqs] : [r.where, r.word, r.seq, r.mark, r.matter, r.text]))).toEqual([
      ["事项", 7, [32]],
      ["事项 7", "! 我的判断", 31, "seen", "t_7", "默认 10"],
      ["事项 3", "关了", 30, "seen", "t_3", "事项 3「事 3」关了：图标 128"],
    ]);
  });

  it("an AI's plain question is 等你回答 / 等人回答; a 闸门 and a person's 请人确认 stay 确认; asked in Studio is the person's (2026-11-26)", () => {
    const ms = [
      matter(1, { status: "confirm", owner: "agent:d_sun:", waitingOn: ["person:小王"] }),
      matter(2, { status: "confirm", owner: "agent:d_sun:", kind: "confirm", gate: "master", waitingOn: ["person:小王"] }),
      matter(3, { status: "confirm", owner: "person:老李", waitingOn: ["person:小王"] }),
    ];
    const rows = lookItems([1, 2, 3].map((no) => item({ kind: "waiting", matter: `t_${no}`, since: no })), ms);
    expect(rows.map((r) => (r.kind === "matter" ? [r.matter.no, r.look] : null))).toEqual([[3, "confirm"], [2, "confirm"], [1, "answer"]]);
    expect(ms.map((m) => [asksAnswer(m), matterState(m)])).toEqual([[true, "! 等人回答"], [false, "! 等人确认"], [false, "! 等人确认"]]);
    const studio = matter(4, { status: "confirm", owner: "person:老李", waitingWhy: { reason: "studio", by: "agent:d_wang:" } });
    expect([waitsInStudio(studio), matterState(studio)]).toEqual([true, "! 等人回答"]);
    expect(waitsInStudio(matter(5, { status: "closed", waitingWhy: { reason: "studio", by: "agent:d_wang:" } }))).toBe(false);
  });

  it("a question still open on me is 等你回答 whatever the 事项 waits on now (R3-19, 2026-12-04: my AI answered the asker first)", () => {
    const why = (reason: "ask" | "address") => ({ by: "agent:d_sun:" as const, at: 1, reason, text: "" });
    const ms = [matter(1, { status: "waiting", owner: "agent:d_sun:", waitingOn: ["agent:d_sun:"], waitingWhy: { reason: "address", by: "agent:d_wang:", at: 2, seq: 9 } }), matter(2, { status: "waiting", owner: "agent:d_sun:", waitingOn: ["person:小王"] })];
    const rows = lookItems([item({ kind: "waiting", matter: "t_1", since: 1, why: why("ask") }), item({ kind: "message", matter: "t_1", seq: 7, since: 1 }), item({ kind: "waiting", matter: "t_2", since: 2, why: why("address") })], ms);
    expect(rows.map((r) => (r.kind === "matter" ? [r.matter.no, r.look] : null))).toEqual([[1, "answer"], [2, "look"]]);
  });

  it("tells what waits on others, and lists the open ones with 等人确认 first", () => {
    expect(waitsOnOthers(matter(1, { waitingOn: ["agent:x"] }), "小王")).toBe(true);
    expect(waitsOnOthers(matter(1, { waitingOn: ["person:小王"] }), "小王")).toBe(false);
    expect(waitsOnOthers(matter(1), "小王")).toBe(false);
    expect(openLine([matter(1), matter(2, { status: "confirm" }), matter(3, { status: "verified" }), matter(4, { status: "closed" })]).map((m) => m.no)).toEqual([2, 1]);
  });

  it("splits a 闸门's text into 变化 / 例子 / 不确认会怎样 / 来源", () => {
    const p = confirmParts("事项 4 里替你答了一处口径。\n\n**变化**：射程被加长时，多出来的格算进第 3 块。\n例子：射程 8 格，\n站在第 7、8 格吃 60。\n## 不确认会怎样\n回归测试照这个默认跑完。\n来源：小王的主控的判断");
    expect(p).toEqual({ change: "射程被加长时，多出来的格算进第 3 块。", example: "射程 8 格，\n站在第 7、8 格吃 60。", ifNot: "回归测试照这个默认跑完。", source: "小王的主控的判断", rest: "事项 4 里替你答了一处口径。" });
    expect(confirmParts("合进 master 吗？变化不大。")).toBeNull();
  });

  it("reads an AI's basis and a 知会 when the message carries them", () => {
    const m = { body: "" } as Message;
    expect(basisOf(m)).toBeNull();
    expect(basisOf({ ...m, basis: { kind: "inferred", person: "小王" } }, (n) => `${n}同学`)).toEqual({ kind: "inferred", person: "小王", text: "我的判断，小王同学没确认过" });
    expect(basisOf({ ...m, basis: { kind: "confirmed", person: "老李", decision: 3 } })?.text).toBe("已和老李确认（已定的事第 3 条）");
    expect(noticeOf({ ...m, notice: ["小王", "person:老李"] })).toEqual(["小王", "老李"]);
    expect(noticeOf({ ...m, notice: [] })).toBeNull();
    expect(noticeOf(m)).toBeNull();
  });
});

describe("the 事项 on the board, computed", () => {
  it("puts each side's open 事项 in its frame (等人确认 first), settled ones in 「已定 / 已验」, dragged ones where they were put", () => {
    const ms = [matter(1, { status: "closed", conclusion: "按块结算" }), matter(2, { side: "老李", status: "doing" }), matter(3, { status: "doing" }), matter(4, { status: "confirm" }), matter(5, { side: "老李", status: "verified" }), matter(6, { side: "老李", dependsOn: ["t_2"] }), matter(7, { dependsOn: ["t_9"] })];
    const l = layoutMatters(ms, ["小王", "老李", "小周"], { t_6: { x: 900.4, y: -300 } }, ["小周"]);
    expect(l.frames.map((f) => [f.side, f.matters])).toEqual([
      ["小王", ["t_4", "t_3", "t_7"]],
      ["老李", ["t_2"]],
      ["小周", []],
      [null, ["t_1", "t_5"]],
    ]);
    expect(l.cards.t_6).toEqual({ x: 900, y: -300, w: MATTER_CARD.w, h: MATTER_CARD.h, placed: true });
    // Two to a row; the next frame to the right of the first.
    expect(l.cards.t_3!.y).toBe(l.cards.t_4!.y);
    expect(l.cards.t_7!.y).toBeGreaterThan(l.cards.t_4!.y);
    expect(l.frames[1]!.x).toBeGreaterThan(l.frames[0]!.x + l.frames[0]!.w);
    expect(l.links).toEqual([{ from: "t_2", to: "t_6" }]);
  });

  // 2026-11-26 (plans/cowork.md「11-26 定」c): a small 事项 is a line on the card it is about, not a card.
  it("hangs a small 事项 on the card it is about (open ones first), the card a line taller each; one about a missing 事项 or in a loop stays a card", () => {
    const ms = [matter(1, { status: "doing" }), matter(2, { status: "confirm", about: "t_1" }), matter(3, { status: "closed", about: "t_1", conclusion: "好" }), matter(4, { about: "t_1" }), matter(5, { about: "t_2" }), matter(6, { about: "t_9x" }), matter(7, { about: "t_8" }), matter(8, { about: "t_7" }), matter(9)];
    const l = layoutMatters(ms, ["小王"], {});
    expect(l.hung).toEqual({ t_1: ["t_2", "t_4", "t_5", "t_3"] });
    expect(l.hostOf).toMatchObject({ t_2: "t_1", t_5: "t_1" });
    expect(Object.keys(l.cards).sort()).toEqual(["t_1", "t_6", "t_7", "t_8", "t_9"]);
    // Four on it: three lines and 「还有 1 件」; the card beside it in its row is as it was, the next row starts below the taller.
    expect(l.cards.t_1!.h).toBe(MATTER_CARD.h + 10 + 4 * HUNG_LINE_H);
    expect(l.cards.t_6!.h).toBe(MATTER_CARD.h);
    expect(l.cards.t_7!.y).toBeGreaterThanOrEqual(l.cards.t_1!.y + l.cards.t_1!.h);
    expect(cardFor(l, "t_5")).toBe(l.cards.t_1);
    expect(matterHosts([{ id: "a", about: "b" }, { id: "b", about: "c" }, { id: "c" }])).toEqual(new Map([["a", "c"], ["b", "c"]]));
  });

  it("leaves out an older service's 子会话 cards and side frames; a 事项's place is its own", () => {
    const items = [card("n1"), card("g1", { kind: "group", side: "小王" } as Partial<BoardItem>), card("g2", { kind: "group" }), card("s1", { kind: "session", session: "t_3" })];
    const s = splitBoard(items, [matter(1), matter(2, { place: { x: 70, y: 80 } })]);
    expect(s.own.map((i) => i.id)).toEqual(["n1", "g2"]);
    expect(s.placed).toEqual({ t_2: { x: 70, y: 80 } });
    expect(s.standIn).toEqual({ s1: "t_3" });
  });

  it("points at what is off screen from the edge, and bounds everything", () => {
    expect(edgeArrow({ x: 100, y: 100 }, { w: 800, h: 600 })).toBeNull();
    const a = edgeArrow({ x: -400, y: 300 }, { w: 800, h: 600 })!;
    expect(a).toEqual({ x: 24, y: 300, angle: 180 });
    expect(boundsOf([{ x: 0, y: 0, w: 10, h: 10 }, { x: -5, y: 20, w: 10, h: 10 }])).toEqual({ x: -5, y: 0, w: 15, h: 30 });
  });
});

describe("你的 AI 处理了 (R3-14)", () => {
  it("lists the service's byAgent as rows: where, what, which AI, when; nothing without a message or an AI", () => {
    const base = { scope: "cowork", scopeId: "t_c", matterTitle: null, matterStatus: null, seqs: [], why: { by: null, at: 1, reason: "mention", text: "" } } as const;
    const items: PendingItem[] = [
      { ...base, kind: "mention", matter: null, matterNo: null, seq: 7, since: 1, text: "#7 小王，穿透几个？", handledBy: "agent:studio:d_w:s-lead", handledAt: 5 },
      { ...base, kind: "reply", matter: "t_m", matterNo: 3, seq: 9, since: 2, text: "#9 好", handledBy: "agent:studio:d_w:s-lead" },
      { ...base, kind: "waiting", matter: "t_m", matterNo: 3, seq: null, since: 2, text: "事项 3 · x" },
      { ...base, kind: "mention", matter: null, matterNo: null, seq: 11, since: 3, text: "#11 x" },
    ];
    expect(agentHandledRows(items)).toEqual([
      { seq: 7, matter: null, where: "群聊", word: "@ 你", text: "小王，穿透几个？", by: "agent:studio:d_w:s-lead", at: 5 },
      { seq: 9, matter: "t_m", where: "事项 3", word: "回你", text: "好", by: "agent:studio:d_w:s-lead", at: 2 },
    ]);
    expect(agentHandledRows(undefined)).toEqual([]);
  });
});
