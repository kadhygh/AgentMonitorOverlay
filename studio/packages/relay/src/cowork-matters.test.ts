import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { RelayClient } from "./api.js";
import { AGENT_STREAK_MAX, COWORK_VERSION, MATTER_QUIET_MS, agentParty, deriveMatter, matterLockKey, personParty, type CoworkRelayEvent, type GateKind, type Matter, type Party } from "./cowork-protocol.js";
import { CoworkStore } from "./cowork.js";
import type { Message, RelayEvent, Via } from "./protocol.js";
import { startRelayServer, type RelayServer } from "./server.js";
import { RelayStore } from "./store.js";

// 协作的事项 (2026-11-24, plans/collab-framework.md「11-24」 step 2, the service's side): 子会话 are 事项 (old ones migrated),
// 主控 one per side and 执行 bound to one 事项 (and refused the rest), receipts per recipient (送到 → 看过 → 处理了, closing
// handles all), 撤回 / 原地改 before anyone saw it and 被 #x 取代 after, 待我处理 with a version (pushed, long poll), and
// (2026-11-25) a 事项's status from its events, AIs answering each other with a basis, 知会, references, and the board
// keeping only where a person dragged a 事项卡.

let server: RelayServer | null = null;
let store: RelayStore | null = null;
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await server?.close();
  store?.close();
  server = store = null;
});

const WANG_AI = "studio:d_wang0000000000000000000:s-doc";
const LI_AI = "studio:d_li00000000000000000000000:s-lead";
const LI_W = "studio:d_li00000000000000000000000:s-work";
const ai = (conv: string): Via => ({ kind: "ai", client: "amo-studio", conv });

async function team() {
  store = new RelayStore(":memory:");
  server = await startRelayServer({ store, host: "127.0.0.1", port: 0, name: "测试组", coworkSweepMs: 30 });
  const anon = new RelayClient(server.url);
  const wang = new RelayClient(server.url, (await anon.register("策划小王", "pw-wang")).key);
  const li = new RelayClient(server.url, (await anon.register("程序老李", "pw-li")).key);
  const zhou = new RelayClient(server.url, (await anon.register("美术小周", "pw-zhou")).key);
  const cw = await wang.createCowork({ title: "苦无改穿透", goal: "苦无穿透 2 个敌人", members: ["程序老李"] });
  await wang.joinCoworkAgent(cw.id, WANG_AI, "策划文档", { role: "lead" });
  await li.joinCoworkAgent(cw.id, LI_AI, "战斗代码", { role: "lead" });
  return { wang, li, zhou, id: cw.id };
}

async function listen(client: RelayClient): Promise<RelayEvent[]> {
  const events: RelayEvent[] = [];
  const ws = new WebSocket(`${server!.url.replace(/^http/, "ws")}/ws?key=${encodeURIComponent(client.key!)}`);
  sockets.push(ws);
  ws.on("message", (d) => events.push(JSON.parse(String(d)) as RelayEvent));
  await new Promise((ok, fail) => (ws.once("open", ok), ws.once("error", fail)));
  await expect.poll(() => events.some((e) => e.type === "hello")).toBe(true);
  return events;
}
const of = <T extends CoworkRelayEvent["type"]>(events: RelayEvent[], type: T) => events.filter((e): e is Extract<CoworkRelayEvent, { type: T }> => e.type === type);

describe("事项", () => {
  it("is opened by a 主控 or a person, numbered per cowork, with its card in the 群聊; nothing on the board (the client draws it)", async () => {
    const { wang, li, id } = await team();
    const events = await listen(wang);
    const one = await li.openMatter(id, { title: "穿透判定", body: "先改碰撞层", via: ai(LI_AI) });
    expect(one.matter).toMatchObject({ no: 1, title: "穿透判定", kind: "work", status: "todo", side: "程序老李", lead: LI_AI, owner: agentParty(LI_AI), scope: "cowork", scopeId: id, place: null, limited: false });
    expect(one.thread.request).toMatchObject({ coworkId: id, from: "程序老李", to: "程序老李" });
    expect(one.message).toMatchObject({ kind: "request", matter: one.matter.id });
    // An ask is a 事项 too (等人确认, waiting on the one asked), numbered after it.
    const two = await wang.askCowork(id, { to: "程序老李", title: "穿透几个", body: "2 个够吗？", via: ai(WANG_AI) });
    const m2 = (await wang.cowork(id)).cowork.matters!.find((m) => m.id === two.thread!.id)!;
    expect(m2).toMatchObject({ no: 2, kind: "confirm", status: "confirm", waitingOn: [personParty("程序老李")], waitingWhy: { reason: "ask", by: agentParty(WANG_AI) }, side: "策划小王" });
    expect((await li.messages(id)).messages.at(-2)).toMatchObject({ kind: "event", body: "开了事项 1「穿透判定」（待开始）", session: one.matter.id });
    await expect.poll(() => of(events, "matter").map((e) => e.matter.no)).toEqual(expect.arrayContaining([1, 2]));
    expect((await wang.coworkBoard(id)).items).toEqual([]);
    // An AI opening one on the other side hands it over (交给对方, 2026-11-25): that side's, waiting on its 主控. Not a 「等人确认」.
    const handed = (await li.openMatter(id, { title: "给策划的", body: "x", side: "策划小王", via: ai(LI_AI) })).matter;
    expect(handed).toMatchObject({ side: "策划小王", from: "程序老李", lead: WANG_AI, waitingOn: [agentParty(WANG_AI)] });
    await expect(li.openMatter(id, { title: "问策划的", body: "x", side: "策划小王", kind: "confirm", via: ai(LI_AI) })).rejects.toMatchObject({ status: 400 });
  });

  it("moves by its events — bound, @, answered, pushed, verified — with a hand change on top; the events add up to it again", async () => {
    const { wang, li, id } = await team();
    const m = (await li.openMatter(id, { title: "穿透判定", body: "改碰撞层", via: ai(LI_AI) })).matter;
    const now = async () => (await wang.cowork(id)).cowork.matters!.find((x) => x.id === m.id)!;
    await li.joinCoworkAgent(id, LI_W, "写代码", { role: "worker", matter: "事项 1" });
    expect(await now()).toMatchObject({ status: "doing" });
    // The 执行 asks the other side's 主控 directly (by name); unanswered, it waits on it.
    const q = await li.postCowork(id, { threadId: "事项 1", body: "穿透要不要打穿护盾？", agentMentions: ["策划小王的主控"], via: ai(LI_W) });
    expect(await now()).toMatchObject({ status: "waiting", waitingOn: [agentParty(WANG_AI)], waitingWhy: { reason: "address", by: agentParty(LI_W), seq: q.message!.seq } });
    // Answered (a reply to what it was asked: no new wait), saying it is its own judgement.
    const a = await wang.postCowork(id, { threadId: m.id, body: "不打穿护盾", replyTo: `#${q.message!.seq}`, basis: { kind: "inferred", person: "策划小王" }, via: ai(WANG_AI) });
    expect(a.message).toMatchObject({ replyTo: q.message!.seq, basis: { kind: "inferred", person: "策划小王" } });
    expect(await now()).toMatchObject({ status: "doing", waitingOn: [] });
    await expect(wang.postCowork(id, { threadId: m.id, body: "x", basis: { kind: "confirmed", person: "策划小王" }, via: ai(WANG_AI) })).rejects.toMatchObject({ status: 400 });
    // Pushed, then a passing verification: 已推送, 待核对; its 主控 checks and marks 已验 by hand.
    await li.postCowork(id, { threadId: m.id, body: "推了 3f2a91c", commits: ["3F2A91C"], via: ai(LI_W) });
    expect(await now()).toMatchObject({ status: "pushed", bindings: { commits: ["3f2a91c"] } });
    await li.postCowork(id, { threadId: m.id, body: "3 个敌人穿 2 个，测了 10 次", verify: { passed: true, how: "关卡 3 实测" }, via: ai(LI_W) });
    const review = await now();
    expect(review.status).toBe("review");
    await expect(wang.patchMatter(id, m.id, { base: review.version - 1, status: "verified" })).rejects.toMatchObject({ status: 409 });
    const verified = await li.patchMatter(id, "事项 1", { base: review.version, status: "verified", note: "核对过提交", via: ai(LI_AI) });
    expect(verified.history.map((h) => [h.from, h.to, h.event, h.manual ?? false])).toEqual([
      [null, "todo", "open", false],
      ["todo", "doing", "bind", false],
      ["doing", "waiting", "address", false],
      ["waiting", "doing", "say", false],
      ["doing", "pushed", "push", false],
      ["pushed", "review", "verify", false],
      ["review", "verified", "manual", true],
    ]);
    expect((await li.messages(m.id)).messages.at(-1)?.body).toBe("事项 1：待核对 → 已验（手改：核对过提交）");
    // What happened, in order — and it adds up to the 事项 as kept.
    const ev = await li.matterEvents(id, "事项 1");
    expect(ev.events.map((e) => e.kind)).toEqual(["open", "bind", "address", "say", "say", "push", "say", "verify", "manual"]);
    expect(deriveMatter(ev.events)).toMatchObject({ status: ev.matter.status, waitingOn: ev.matter.waitingOn, history: ev.matter.history });
    // An 执行 reads its own 事项's events only.
    const other = (await li.openMatter(id, { title: "命中特效", body: "特效", via: ai(LI_AI) })).matter;
    await expect(li.matterEvents(id, other.id, LI_W)).rejects.toMatchObject({ status: 403 });
    expect((await li.matterEvents(id, m.id, LI_W)).events.length).toBe(9);
  });

  it("changes field by field; a conclusion said to be a 口径 closes it into 已定的事; a person drags its card (an AI may not); refs and wrong ones", async () => {
    const { wang, li, id } = await team();
    const a = (await li.openMatter(id, { title: "穿透判定", body: "改碰撞层", via: ai(LI_AI) })).matter;
    const b = (await li.openMatter(id, { title: "命中特效", body: "穿透时特效", via: ai(LI_AI) })).matter;
    const set = await li.patchMatter(id, a.id, { base: a.version, blocker: "等碰撞层的提交", bind: { tasks: ["task-1"] }, waitingOn: ["策划小王的 AI"], via: ai(LI_AI) });
    expect(set).toMatchObject({ status: "waiting", waitingOn: [agentParty(WANG_AI)], waitingWhy: { reason: "manual" }, blocker: "等碰撞层的提交", bindings: { tasks: ["task-1"] } });
    expect((await li.messages(a.id)).messages.at(-1)?.body).toBe("事项 1：待开始 → 等对方（改了在等谁）");
    expect((await li.patchMatter(id, a.id, { waitingOn: [], via: ai(LI_AI) })).status).toBe("doing");
    const placed = await wang.patchMatter(id, b.id, { place: { x: 2000, y: 1500.4 } });
    expect(placed).toMatchObject({ place: { x: 2000, y: 1500 }, version: b.version });
    await expect(li.patchMatter(id, b.id, { place: { x: 1, y: 1 }, via: ai(LI_AI) })).rejects.toMatchObject({ status: 403 });
    expect((await wang.patchMatter(id, b.id, { place: null })).place).toBeNull();
    const closed = await li.patchMatter(id, "事项 2", { conclusion: "穿透时只播一次特效", decided: true, via: ai(LI_AI) });
    expect(closed).toMatchObject({ status: "closed", conclusion: "穿透时只播一次特效", decided: true });
    expect((await wang.coworkEvents(id)).filter((e) => e.kind === "decision").map((e) => e.text)).toEqual(["「命中特效」：穿透时只播一次特效"]);
    // Waiting on someone not in it, a dependency on itself, a 事项 that is not there: refused.
    await expect(li.patchMatter(id, a.id, { waitingOn: [personParty("美术小周")] })).rejects.toMatchObject({ status: 400 });
    await expect(li.patchMatter(id, a.id, { dependsOn: ["事项 1"] })).rejects.toMatchObject({ status: 400 });
    await expect(li.patchMatter(id, "事项 9", { blocker: "x" })).rejects.toMatchObject({ status: 404 });
    await expect(li.postCowork(id, { threadId: "事项 9", body: "x" })).rejects.toMatchObject({ status: 404 });
    await expect(li.postCowork(id, { body: "x", agentMentions: ["美术的主控"] })).rejects.toMatchObject({ status: 400 });
    expect((await li.patchMatter(id, b.id, { dependsOn: ["事项 1"] })).dependsOn).toEqual([a.id]);
  });

  // 2026-11-26 (plans/cowork.md「11-26 定」c): a small 事项 — a confirmation, a look — names the one it is about; the board
  // draws it as a line on that one's card. One level only.
  it("关于哪件: a small 事项 hangs on another (open, ask, patch); one level, not on itself, taken off with null", async () => {
    const { wang, li, id } = await team();
    const work = (await li.openMatter(id, { title: "穿透判定", body: "改碰撞层", via: ai(LI_AI) })).matter;
    const look = await li.openMatter(id, { title: "请策划看一下手感", body: "x", side: "策划小王", about: "事项 1", via: ai(LI_AI) });
    expect(look.matter).toMatchObject({ no: 2, about: work.id });
    expect((await li.messages(id)).messages.at(-1)?.body).toBe("开了事项 2「请策划看一下手感」（关于事项 1，交给 策划小王 那方，等对方）");
    const ask = await wang.askCowork(id, { to: "程序老李", title: "等老李确认：合 master", body: "合吗", about: work.id, via: ai(WANG_AI) });
    const m3 = (await wang.cowork(id)).cowork.matters!.find((m) => m.id === ask.thread!.id)!;
    expect(m3.about).toBe(work.id);
    expect(work.about).toBeUndefined();
    // Not on itself, not on one that hangs on another, and one with others on it does not hang anywhere.
    await expect(li.patchMatter(id, work.id, { about: work.id })).rejects.toMatchObject({ status: 400 });
    await expect(li.openMatter(id, { title: "x", body: "x", about: "事项 2", via: ai(LI_AI) })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("事项 2 自己挂在事项 1 上") });
    const four = (await li.openMatter(id, { title: "命中特效", body: "x", via: ai(LI_AI) })).matter;
    await expect(li.patchMatter(id, work.id, { about: four.id })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("挂在这件上") });
    await expect(li.openMatter(id, { title: "x", body: "x", about: "事项 9", via: ai(LI_AI) })).rejects.toMatchObject({ status: 404 });
    // Moved to another, then a card of its own again.
    expect((await wang.patchMatter(id, m3.id, { about: "事项 4" })).about).toBe(four.id);
    expect((await wang.patchMatter(id, m3.id, { about: null })).about).toBeUndefined();
  });

  it("follows the 子会话 asked of a person: 等人确认 while with them, 在做 once answered, 关闭 when done or concluded", async () => {
    const { wang, li, id } = await team();
    const sub = await wang.askCowork(id, { to: "程序老李", title: "穿透几个", body: "2 个够吗？" });
    const tid = sub.thread!.id;
    const matter = async () => (await wang.cowork(id)).cowork.matters!.find((m) => m.id === tid)!;
    expect(await matter()).toMatchObject({ status: "confirm", kind: "work", waitingOn: [personParty("程序老李")] });
    await li.send(tid, { kind: "reply", body: "够" });
    expect(await matter()).toMatchObject({ status: "doing", waitingOn: [] });
    await wang.concludeCowork(id, tid, "穿透 2 个");
    expect(await matter()).toMatchObject({ status: "closed", conclusion: "穿透 2 个" });
    expect((await matter()).history.map((h) => [h.to, h.event])).toEqual([
      ["confirm", "open"],
      ["doing", "answer"],
      ["closed", "conclude"],
    ]);
  });
});

describe("主控和执行", () => {
  it("has one 主控 per side (a second is refused saying who); an 执行 is bound to one 事项 and refused everything else", async () => {
    const { wang, li, id } = await team();
    await expect(li.joinCoworkAgent(id, LI_W, "写代码", { role: "lead" })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("已经有主控：程序老李 的 AI · 战斗代码") });
    const m = (await li.openMatter(id, { title: "穿透判定", body: "改碰撞层", via: ai(LI_AI) })).matter;
    const other = (await li.openMatter(id, { title: "命中特效", body: "特效", via: ai(LI_AI) })).matter;
    await expect(li.joinCoworkAgent(id, LI_W, "写代码", { role: "worker" })).rejects.toMatchObject({ status: 400 });
    const { agent } = await li.joinCoworkAgent(id, LI_W, "写代码", { role: "worker", matter: m.id });
    expect(agent).toMatchObject({ role: "worker", matter: m.id });
    expect((await li.cowork(id)).cowork.matters!.find((x) => x.id === m.id)!.bindings.sessions).toEqual([LI_W]);
    expect((await li.messages(id)).messages.at(-1)?.body).toBe("把 程序老李 的 AI · 写代码 拉了进来（执行 · 事项 1）");

    const w = ai(LI_W);
    // It posts facts in its own 事项 (and may @ its 主控 there) …
    expect((await li.postCowork(id, { threadId: m.id, body: "碰撞层改好了，测了 3 个敌人", agentMentions: [LI_AI], via: w })).message?.body).toContain("碰撞层");
    // … and nothing else.
    const refused = { status: 403 };
    await expect(li.postCowork(id, { body: "群聊里说一句", via: w })).rejects.toMatchObject({ ...refused, message: expect.stringContaining("你是执行（事项 1「穿透判定」）") });
    await expect(li.postCowork(id, { threadId: other.id, body: "别的事项", via: w })).rejects.toMatchObject(refused);
    await expect(li.postCowork(id, { threadId: m.id, body: "@策划小王", mentions: ["策划小王"], via: w })).rejects.toMatchObject(refused);
    await expect(li.patchMatter(id, m.id, { status: "pushed", via: w })).rejects.toMatchObject(refused);
    await expect(li.concludeCowork(id, m.id, "好了", w)).rejects.toMatchObject(refused);
    await expect(li.openMatter(id, { title: "再开一个", body: "x", via: w })).rejects.toMatchObject(refused);
    await expect(li.askCowork(id, { to: "策划小王", title: "问", body: "x", via: w })).rejects.toMatchObject(refused);
    await expect(li.coworkBoardOps(id, [{ op: "add", item: { kind: "note" } }], w)).rejects.toMatchObject(refused);
    await expect(li.updateCowork(id, { goal: "改目标", via: w })).rejects.toMatchObject(refused);
    // It reads its own 事项 only, and its card only.
    await wang.postCowork(id, { body: "群聊里的进度" });
    const feed = await li.coworkFeed(id, 0, LI_W);
    expect(new Set(feed.messages.map((x) => x.threadId))).toEqual(new Set([m.id]));
    // No cards: its 事项卡 is drawn from the 事项 it reads.
    expect((await li.coworkBoard(id, 0, LI_W)).items).toEqual([]);

    // Its owner (or the side's 主控) makes it the 主控 once the other leaves.
    await expect(li.setCoworkAgentRole(id, LI_W, "lead")).rejects.toMatchObject({ status: 409 });
    await li.leaveCoworkAgent(id, LI_AI);
    expect((await li.setCoworkAgentRole(id, LI_W, "lead")).agent).toMatchObject({ role: "lead", matter: null });
    expect((await wang.cowork(id)).cowork.matters!.find((x) => x.id === m.id)!.lead).toBe(LI_W);
  });
});

describe("回执和待我处理", () => {
  it("gives each recipient a receipt: the 群聊 to people and 主控, a 事项 to its 主控 and 执行; 看过 by reading, 处理了 by marking or closing", async () => {
    const { wang, li, zhou, id } = await team();
    await wang.addCoworkMembers(id, ["美术小周"]);
    const chat = await wang.postCowork(id, { body: "今天先把穿透做完" });
    expect(chat.message!.receipts!.map((r) => [r.party, r.state])).toEqual([
      [personParty("程序老李"), "delivered"],
      [personParty("美术小周"), "delivered"],
      [agentParty(WANG_AI), "queued"],
      [agentParty(LI_AI), "queued"],
    ]);
    const m = (await li.openMatter(id, { title: "穿透判定", body: "改碰撞层", waitingOn: [agentParty(WANG_AI)], via: ai(LI_AI) })).matter;
    await li.joinCoworkAgent(id, LI_W, "写代码", { role: "worker", matter: m.id });
    const fact = await li.postCowork(id, { threadId: m.id, body: "测了 3 个敌人，穿透 2 个", via: ai(LI_W) });
    // Its 主控, the 主控 of the side it waits on; no people.
    expect(fact.message!.receipts!.map((r) => r.party).sort()).toEqual([agentParty(LI_AI), agentParty(WANG_AI)].sort());

    // 看过: a person opening the thread; an agent reading the feed.
    const liEvents = await listen(li);
    await li.read(id);
    expect((await wang.messages(id)).messages.find((x) => x.seq === chat.message!.seq)!.receipts!.find((r) => r.party === personParty("程序老李"))).toMatchObject({ state: "seen" });
    await li.coworkFeed(id, 0, LI_AI);
    expect((await li.messages(m.id)).messages.find((x) => x.seq === fact.message!.seq)!.receipts!.find((r) => r.party === agentParty(LI_AI))).toMatchObject({ state: "seen" });
    await expect.poll(() => of(liEvents, "receipts").length).toBeGreaterThan(0);

    // 待我处理: 小王's 主控 — the 事项 waits on it, and a message there is to it; 小周 has nothing.
    const wangList = (await wang.coworkPending({ coworkId: id, party: agentParty(WANG_AI) })).lists[0]!;
    // Newest first; the 事项's opening message and its 等你 fall in the same or the next millisecond, so either order.
    expect(wangList.items[0]).toMatchObject({ kind: "message", matter: m.id, seq: fact.message!.seq });
    expect(wangList.items.slice(1).map((i) => [i.kind, i.matter, i.seq])).toEqual(
      expect.arrayContaining([
        ["waiting", m.id, null],
        ["message", m.id, (await li.messages(m.id)).messages[0]!.seq],
      ]),
    );
    expect(wangList.items.length).toBe(3);
    expect((await zhou.coworkPending({ coworkId: id })).lists[0]!.items).toEqual([]);
    // Reading the list counts as 送到 for that agent.
    expect((await li.messages(m.id)).messages.find((x) => x.seq === fact.message!.seq)!.receipts!.find((r) => r.party === agentParty(WANG_AI))).toMatchObject({ state: "delivered" });
    // Someone else's agent's list, or another's: refused.
    await expect(li.coworkPending({ party: agentParty(WANG_AI) })).rejects.toMatchObject({ status: 403 });
    await expect(li.coworkPending({ party: personParty("策划小王") })).rejects.toMatchObject({ status: 403 });

    // 处理了 by marking; the 事项 no longer waiting: the list empties, its version goes up, and the owner is told.
    const wangEvents = await listen(wang);
    await wang.markCowork(id, { mark: "handled", seqs: [fact.message!.seq], via: ai(WANG_AI) });
    await li.patchMatter(id, m.id, { waitingOn: [], via: ai(LI_AI) });
    const after = (await wang.coworkPending({ coworkId: id, party: agentParty(WANG_AI) })).lists[0]!;
    expect(after.items.map((i) => i.seq)).toEqual([(await li.messages(m.id)).messages[0]!.seq]);
    expect(after.version).toBeGreaterThan(wangList.version);
    await expect.poll(() => of(wangEvents, "pending").filter((e) => e.party === agentParty(WANG_AI)).at(-1)?.version).toBe(after.version);
    // Closing the 事项 (2026-11-25): the closing side's are 处理了, by closing; the other side's unseen ones stay as they
    // are, and its 主控 gets 「事项 1 关了」 instead, until it has seen it — not its person, who has an AI in it (2026-12-04,
    // R3-14: a closing is progress).
    const opening = (await li.messages(m.id)).messages[0]!.seq;
    await li.patchMatter(id, m.id, { status: "closed", via: ai(LI_AI) });
    const msgs = (await li.messages(m.id)).messages;
    expect(msgs.find((x) => x.seq === fact.message!.seq)!.receipts!.find((r) => r.party === agentParty(LI_AI))).toMatchObject({ state: "handled", byClose: true });
    expect(msgs.find((x) => x.seq === opening)!.receipts!.find((r) => r.party === agentParty(WANG_AI))).toMatchObject({ state: "delivered" });
    const line = msgs.find((x) => x.closed)!;
    expect(line).toMatchObject({ kind: "event", closed: true, body: "事项 1「穿透判定」关了：（没写结论）" });
    expect(line.receipts!.map((r) => r.party)).toEqual([agentParty(WANG_AI)]);
    const wangClosed = (await wang.coworkPending({ coworkId: id, party: agentParty(WANG_AI) })).lists[0]!.items;
    expect(wangClosed.map((i) => [i.kind, i.matter, i.seq])).toEqual([["closed", m.id, line.seq]]);
    expect((await wang.coworkPending({ coworkId: id })).lists[0]!.items).toEqual([]);
    expect((await li.coworkPending({ coworkId: id, party: agentParty(LI_AI) })).lists[0]!.items).toEqual([]);
    // Seen (the agent reads; the person marks it 看过了): gone.
    await li.coworkFeed(id, 0, LI_AI);
    await wang.markCowork(id, { mark: "seen", seqs: [line.seq], via: ai(WANG_AI) });
    expect((await wang.coworkPending({ coworkId: id, party: agentParty(WANG_AI) })).lists[0]!.items).toEqual([]);
  });

  it("counts an @ in the 群聊 until handled, a reply to it handles it, and a long poll answers when the list changes", async () => {
    const { wang, li, id } = await team();
    const first = await li.coworkPending({ party: agentParty(LI_AI) });
    expect(first.lists.map((l) => [l.coworkId, l.items])).toEqual([[id, []]]);
    const waiting = li.coworkPending({ party: agentParty(LI_AI), since: first.version, wait: 5000 });
    await new Promise((r) => setTimeout(r, 80));
    const asked = await wang.postCowork(id, { body: "老李的 AI，穿透要改几处？", agentMentions: [LI_AI] });
    const got = await waiting;
    expect(got.version).toBeGreaterThan(first.version);
    expect(got.lists[0]!.items.map((i) => [i.kind, i.seq, i.matter])).toEqual([["mention", asked.message!.seq, null]]);
    await li.postCowork(id, { body: "两处", replyTo: asked.message!.seq, via: ai(LI_AI) });
    expect((await li.coworkPending({ party: agentParty(LI_AI) })).lists[0]!.items).toEqual([]);
  });
});

describe("撤回、原地改、取代", () => {
  it("withdraws or rewrites while nobody has seen it; after, a new message supersedes it and names the agents that had seen it", async () => {
    const { wang, li, id } = await team();
    const events = await listen(li);
    const a = await li.postCowork(id, { body: "穿透 3 个", agentMentions: [WANG_AI], via: ai(LI_AI) });
    const re = await li.rewriteCoworkMessage(id, a.message!.seq, { body: "穿透 2 个", via: ai(LI_AI) });
    expect(re).toMatchObject({ body: "穿透 2 个", editedAt: expect.any(Number) });
    await expect.poll(() => of(events, "message-changed").at(-1)?.message.body).toBe("穿透 2 个");
    // Only its author's agent (or its author) may.
    await expect(wang.rewriteCoworkMessage(id, a.message!.seq, { body: "x" })).rejects.toMatchObject({ status: 403 });
    const b = await li.postCowork(id, { body: "说错了，忽略", via: ai(LI_AI) });
    const gone = await li.withdrawCoworkMessage(id, b.message!.seq, ai(LI_AI));
    expect(gone).toMatchObject({ body: "", withdrawnAt: expect.any(Number) });
    // 小王's 主控 read the first: no rewriting it now.
    await wang.coworkFeed(id, 0, WANG_AI);
    await expect(li.rewriteCoworkMessage(id, a.message!.seq, { body: "穿透 1 个", via: ai(LI_AI) })).rejects.toMatchObject({ status: 409 });
    await expect(li.withdrawCoworkMessage(id, a.message!.seq, ai(LI_AI))).rejects.toMatchObject({ status: 409 });
    const c = await li.postCowork(id, { body: "改成穿透 1 个", supersedes: a.message!.seq, via: ai(LI_AI) });
    expect(c.message && c.superseded).toEqual({ seq: a.message!.seq, supersededBy: c.message!.seq, seenByAgents: [WANG_AI] });
    expect((await li.messages(id)).messages.find((x) => x.seq === a.message!.seq)).toMatchObject({ supersededBy: c.message!.seq });
    // The superseded @ is no longer to handle.
    expect((await wang.coworkPending({ party: agentParty(WANG_AI) })).lists[0]!.items.map((i) => i.seq)).not.toContain(a.message!.seq);
    await expect(li.postCowork(id, { body: "再取代一次", supersedes: a.message!.seq, via: ai(LI_AI) })).rejects.toMatchObject({ status: 409 });
  });
});

describe("旧数据", () => {
  it("turns 子会话 from before into 事项 (open → 在做, concluded → 关闭) and leaves the agents 未分角色", () => {
    const db = new RelayStore(":memory:");
    const now = () => 1_800_000_000_000;
    const cw = new CoworkStore(db, now);
    db.register("策划小王", "pw-wang");
    db.register("程序老李", "pw-li");
    const c = cw.create("策划小王", { title: "老协作", members: ["程序老李"] }).cowork;
    cw.joinAgent(c.id, "策划小王", WANG_AI, "文档", "lead");
    const open = cw.ask(c.id, "策划小王", { to: "程序老李", title: "还开着", body: "?" });
    const done = cw.ask(c.id, "策划小王", { to: "程序老李", title: "定了", body: "?" });
    cw.conclude(c.id, done.thread!.id, "程序老李", { conclusion: "就这样" });
    // As a database from before: no 事项, no roles; two agents of 小王.
    const raw = db.db as DatabaseSync;
    raw.exec("DELETE FROM cowork_matters; DELETE FROM cowork_matter_events; ALTER TABLE cowork_agents DROP COLUMN role; ALTER TABLE cowork_agents DROP COLUMN matter;");
    raw.prepare("INSERT INTO cowork_agents (cowork_id, mark, owner, label, joined_at) VALUES (?, ?, ?, ?, ?)").run(c.id, "studio:d_wang0000000000000000000:s-two", "策划小王", "第二个", now() + 1);
    const again = new CoworkStore(db, now);
    const ms = again.view(c.id).matters as Matter[];
    expect(ms.map((m) => [m.no, m.title, m.status, m.conclusion, m.side, m.waitingOn])).toEqual([
      // 2026-11-25 (plans/collab-framework.md 「已有的协作」): open → 在做, moved by events from then on.
      [1, "还开着", "doing", null, "策划小王", []],
      [2, "定了", "closed", "就这样", "策划小王", []],
    ]);
    expect(ms[0]!.id).toBe(open.thread!.id);
    // Its events add up to it.
    expect(deriveMatter(again.matters.events(ms[1]!.id))).toMatchObject({ status: "closed", conclusion: "就这样" });
    // No roles before: 未分角色, both of 小王's (as before, a side may have several) until a person picks.
    expect(again.view(c.id).agents.map((a) => [a.label, a.role])).toEqual([
      ["文档", "unassigned"],
      ["第二个", "unassigned"],
    ]);
    db.close();
  });
});

describe("AI 之间、知会、久没动静", () => {
  it("two AIs going on AGENT_STREAK_MAX times in a 事项 with no person: 等人确认 on both people, a line in the 群聊, the AIs get nothing; a person goes on", async () => {
    const { wang, li, id } = await team();
    const m = (await li.openMatter(id, { title: "穿透判定", body: "改碰撞层", via: ai(LI_AI) })).matter;
    // Its opening message (by 老李's 主控) is the first of them.
    for (let i = 1; i < AGENT_STREAK_MAX; i++) {
      const lead = i % 2 ? LI_AI : WANG_AI;
      await (i % 2 ? li : wang).postCowork(id, { threadId: m.id, body: `第 ${i} 条`, via: ai(lead) });
    }
    const now = (await wang.cowork(id)).cowork.matters!.find((x) => x.id === m.id)!;
    expect(now).toMatchObject({ status: "confirm", limited: true, waitingWhy: { reason: "limit" } });
    expect([...now.waitingOn].sort()).toEqual([personParty("程序老李"), personParty("策划小王")].sort());
    expect((await wang.messages(id)).messages.at(-1)?.body).toBe(`事项 1「穿透判定」里 AI 之间来回了 ${AGENT_STREAK_MAX} 条，没有人说话：停下来等 程序老李、策划小王 看一下，AI 先不再被叫醒`);
    expect((await li.coworkPending({ coworkId: id, party: agentParty(LI_AI) })).lists[0]!.items).toEqual([]);
    expect((await wang.coworkPending({ coworkId: id })).lists[0]!.items.map((i) => [i.kind, i.matterNo, i.why.reason])).toEqual([["paused", 1, "paused"]]);
    await wang.postCowork(id, { threadId: m.id, body: "按 2 个穿透做，别再争了" });
    expect((await wang.cowork(id)).cowork.matters!.find((x) => x.id === m.id)!).toMatchObject({ status: "doing", limited: false, waitingOn: [] });
  });

  it("a 知会 is in the person's 待我处理 until they mark it 看过了", async () => {
    const { wang, li, id } = await team();
    const n = await wang.postCowork(id, { body: "射速表改了第 3 行", notice: ["程序老李"] });
    expect(n.message).toMatchObject({ notice: ["程序老李"] });
    const before = (await li.coworkPending({ coworkId: id })).lists[0]!;
    expect(before.items.map((i) => [i.kind, i.seq, i.body])).toEqual([["notice", n.message!.seq, "射速表改了第 3 行"]]);
    // Opening it is not enough; 看过了 is.
    await li.read(id);
    expect((await li.coworkPending({ coworkId: id })).lists[0]!.items.length).toBe(1);
    const marked = await li.markCowork(id, { mark: "seen", seqs: [n.message!.seq] });
    expect(marked.changed.map((c) => c.receipt.state)).toEqual(["handled"]);
    expect((await li.coworkPending({ coworkId: id })).lists[0]!.items).toEqual([]);
    // An AI's 知会 to a person goes as well; an 执行 may not.
    const m = (await li.openMatter(id, { title: "穿透判定", body: "x", via: ai(LI_AI) })).matter;
    await li.joinCoworkAgent(id, LI_W, "写代码", { role: "worker", matter: m.id });
    await expect(li.postCowork(id, { threadId: m.id, body: "x", notice: ["策划小王"], via: ai(LI_W) })).rejects.toMatchObject({ status: 403 });
  });
});

// What was settled after the v6 acceptance (2026-11-25, plans/collab-agent-spec.md 「v6 之后定的」).
describe("v6 之后定的", () => {
  // 2026-11-26 (plans/cowork.md「11-26 定」b): it was a 知会 by itself from 11-25; in 「gemini优化」 that pinged dhy 4 times for
  // technical answers. Now only a 知会 the AI names itself (when the answer touches a 口径) is one, still with 「! 我的判断」.
  it("an AI's inferred answer keeps its basis but is no 知会 by itself; a 知会 it names is, with 「! 我的判断」", async () => {
    const { wang, li, id } = await team();
    expect((await new RelayClient(server!.url).health()).cowork).toBe(COWORK_VERSION);
    const m = (await li.openMatter(id, { title: "冰冻挡不挡", body: "冰冻的敌人挡不挡苦无？", waitingOn: [agentParty(WANG_AI)], via: ai(LI_AI) })).matter;
    const q = (await li.messages(m.id)).messages[0]!;
    const a = await wang.postCowork(id, { threadId: m.id, body: "我看挡：冰冻算实体", replyTo: q.seq, basis: { kind: "inferred", person: "策划小王" }, via: ai(WANG_AI) });
    expect(a.message!.basis).toEqual({ kind: "inferred", person: "策划小王" });
    expect(a.message!.notice).toBeUndefined();
    expect(a.message!.receipts!.map((r) => r.party)).not.toContain(personParty("策划小王"));
    expect((await wang.coworkPending({ coworkId: id })).lists[0]!.items).toEqual([]);
    // A 口径: the 主控 names its person itself.
    const b = await wang.postCowork(id, { threadId: m.id, body: "冰冻的也挡（改了口径边界）", basis: { kind: "inferred", person: "策划小王" }, notice: ["策划小王"], via: ai(WANG_AI) });
    const list = (await wang.coworkPending({ coworkId: id })).lists[0]!.items;
    expect(list.map((i) => [i.kind, i.seq])).toEqual([["notice", b.message!.seq]]);
    expect(list[0]!.why.text).toMatch(/^! 我的判断/);
    await wang.markCowork(id, { mark: "seen", seqs: [b.message!.seq] });
    expect((await wang.coworkPending({ coworkId: id })).lists[0]!.items).toEqual([]);
  });

  // 2026-11-26 (plans/cowork.md「11-26 定」a): a 主控 records its own person's word on a 闸门 (said in their Studio session, or
  // answered on the card there) as a message — no 「等人确认」 事项 waits on them.
  it("records a person's word on a gate as a message: confirmed by them only; the 口径 gate's first line goes into 已定的事", async () => {
    const { wang, li, id } = await team();
    const decisions = async () => (await wang.coworkEvents(id)).filter((e) => e.kind === "decision");
    const m = (await li.openMatter(id, { title: "穿透判定", body: "先改碰撞层", via: ai(LI_AI) })).matter;
    const at = Date.now() - 60_000;
    const merge = await li.postCowork(id, { threadId: m.id, body: "程序老李 在 Studio 会话里确认了：合进 master\n原话：合并 master", gate: "master", basis: { kind: "confirmed", person: "程序老李", at }, via: ai(LI_AI) });
    expect(merge.message).toMatchObject({ gate: "master", basis: { kind: "confirmed", person: "程序老李", at } });
    expect(await decisions()).toEqual([]);
    // Nobody is asked: no person's 要你看 gets it, the 事项 does not turn 等人确认.
    expect((await li.coworkPending({ coworkId: id })).lists[0]!.items).toEqual([]);
    expect((await wang.coworkPending({ coworkId: id })).lists[0]!.items).toEqual([]);
    expect((await li.cowork(id)).cowork.matters!.find((x) => x.id === m.id)!.status).not.toBe("confirm");
    const rule = await li.postCowork(id, { threadId: m.id, body: "穿透上限 2 个（程序老李 在 Studio 会话里确认）\n原话：最多穿 2 个", gate: "rules", basis: { kind: "confirmed", person: "程序老李", at }, via: ai(LI_AI) });
    const d = await decisions();
    expect(d.map((e) => [e.text, e.data])).toEqual([["穿透上限 2 个（程序老李 在 Studio 会话里确认）", { seq: rule.message!.seq }]]);
    // The 事项 it was said in closing as work does not take the rule out (no threadId on it).
    await li.patchMatter(id, m.id, { conclusion: "做完了", via: ai(LI_AI) });
    expect(await decisions()).toHaveLength(1);
    // Only one's own person's confirmed word.
    await expect(li.postCowork(id, { body: "合吧", gate: "master", via: ai(LI_AI) })).rejects.toMatchObject({ status: 400 });
    await expect(li.postCowork(id, { body: "合吧", gate: "master", basis: { kind: "inferred", person: "程序老李" }, via: ai(LI_AI) })).rejects.toMatchObject({ status: 400 });
    await expect(li.postCowork(id, { body: "小王说合", gate: "master", basis: { kind: "confirmed", person: "策划小王", at }, via: ai(LI_AI) })).rejects.toMatchObject({ status: 400 });
  });

  it("only a 「等人确认」's conclusion or one closed with decided goes into 已定的事; work's stays in its 事项", async () => {
    const { wang, li, id } = await team();
    const decisions = async () => (await wang.coworkEvents(id)).filter((e) => e.kind === "decision").map((e) => e.text);
    const work = (await li.openMatter(id, { title: "穿透判定", body: "x", via: ai(LI_AI) })).matter;
    expect(await li.patchMatter(id, work.id, { conclusion: "做完了，合进 master", via: ai(LI_AI) })).toMatchObject({ status: "closed", decided: false });
    const gate = (await li.openMatter(id, { title: "等程序老李确认：合 master", body: "合吗", kind: "confirm", waitingOn: [personParty("程序老李")], via: ai(LI_AI) })).matter;
    await li.patchMatter(id, gate.id, { conclusion: "老李确认合", via: ai(LI_AI) });
    const rule = (await li.openMatter(id, { title: "穿透上限", body: "x", via: ai(LI_AI) })).matter;
    await li.patchMatter(id, rule.id, { conclusion: "穿透 2 个", decided: true, via: ai(LI_AI) });
    expect(await decisions()).toEqual(["「等程序老李确认：合 master」：老李确认合", "「穿透上限」：穿透 2 个"]);
    // cowork_conclude (the old name of close) by an AI goes by the kind.
    const more = (await li.openMatter(id, { title: "命中特效", body: "x", via: ai(LI_AI) })).matter;
    const out = await li.concludeCowork(id, more.id, "特效只播一次", ai(LI_AI));
    expect(out.event).toBeNull();
    expect(await decisions()).toHaveLength(2);
  });

  it("an AI may not change the other side's 事项 (403 saying whose it is); it may still say something there, and people may", async () => {
    const { wang, li, id } = await team();
    const m = (await wang.openMatter(id, { title: "实现射速上限", body: "程序这边做", waitingOn: [agentParty(LI_AI)], via: ai(WANG_AI) })).matter;
    expect(m.side).toBe("策划小王");
    for (const patch of [{ status: "verified" as const }, { waitingOn: [] }, { blocker: "等表" }, { conclusion: "做完了" }, { status: "closed" as const }]) {
      await expect(li.patchMatter(id, m.id, { ...patch, via: ai(LI_AI) })).rejects.toMatchObject({ status: 403, message: expect.stringContaining("这件归 策划小王 那方，在事项里 @ 它") });
    }
    await expect(li.concludeCowork(id, m.id, "做完了", ai(LI_AI))).rejects.toMatchObject({ status: 403 });
    await li.postCowork(id, { threadId: m.id, body: "做完了，提交 abc1234", agentMentions: [WANG_AI], via: ai(LI_AI) });
    // Its own side's AI and the other side's person may.
    expect((await li.patchMatter(id, m.id, { blocker: "等表" })).blocker).toBe("等表");
    expect((await wang.patchMatter(id, m.id, { conclusion: "做完了", via: ai(WANG_AI) })).status).toBe("closed");
  });

  it("待核对 is in its 主控's 待我处理 only: a passing verification answers what was still asked there", async () => {
    const { wang, li, id } = await team();
    // 小王's 主控 hands the work to 老李's side (交给对方); 老李's 执行 does it and posts the passing result.
    const m = (await wang.openMatter(id, { title: "实现射速上限", body: "程序这边做", side: "程序老李", via: ai(WANG_AI) })).matter;
    await li.joinCoworkAgent(id, LI_W, "写代码", { role: "worker", matter: m.id });
    await li.postCowork(id, { threadId: m.id, body: "字符串算填错吗？", agentMentions: [WANG_AI], via: ai(LI_AI) });
    await wang.postCowork(id, { threadId: m.id, body: "算", agentMentions: [LI_AI], basis: { kind: "confirmed", person: "策划小王", at: Date.now() }, via: ai(WANG_AI) });
    const v = await li.postCowork(id, { threadId: m.id, body: "推了，测试 12/12 过", commits: ["abc1234"], verify: { passed: true, how: "npm test" }, via: ai(LI_W) });
    const now = (await li.matterEvents(id, m.id)).matter;
    expect(now).toMatchObject({ status: "review", waitingOn: [] });
    const kinds = async (c: RelayClient, mark: string) => (await c.coworkPending({ coworkId: id, party: agentParty(mark) })).lists[0]!.items.filter((i) => i.matter === m.id).map((i) => i.kind);
    // It is 老李's (it does it): his 主控 checks it; 小王's, who asked, does not (2026-11-25, 「事项归做的那一方」).
    expect(await kinds(li, LI_AI)).toContain("review");
    expect(await kinds(wang, WANG_AI)).not.toContain("review");
    expect(await kinds(wang, WANG_AI)).not.toContain("waiting");
    const item = (await li.coworkPending({ coworkId: id, party: agentParty(LI_AI) })).lists[0]!.items.find((i) => i.kind === "review")!;
    expect(item).toMatchObject({ matterStatus: "review", seqs: [v.message!.seq] });
    // Checked: gone. The one who asked may not mark it.
    await expect(wang.patchMatter(id, m.id, { status: "verified", via: ai(WANG_AI) })).rejects.toMatchObject({ status: 403 });
    await li.patchMatter(id, m.id, { status: "verified", note: "核对过", via: ai(LI_AI) });
    expect(await kinds(li, LI_AI)).not.toContain("review");
  });

  it("久没动静: 在做 with no event for MATTER_QUIET_MS goes into its 主控's 待我处理, and the sweep finds it", () => {
    const db = new RelayStore(":memory:");
    let t = 1_800_000_000_000;
    const cw = new CoworkStore(db, () => t);
    db.register("策划小王", "pw-wang");
    db.register("程序老李", "pw-li");
    const c = cw.create("程序老李", { title: "协作", members: ["策划小王"] }).cowork;
    cw.joinAgent(c.id, "程序老李", LI_AI, "主控", "lead");
    const m = cw.openMatter(c.id, "程序老李", { title: "穿透判定", body: "x" }).matter;
    cw.joinAgent(c.id, "程序老李", LI_W, "执行", "worker", m.id);
    expect(cw.matters.get(m.id)!.status).toBe("doing");
    const quiet = () => cw.matters.pending(c.id, agentParty(LI_AI)).items.filter((i) => i.kind === "quiet");
    t += MATTER_QUIET_MS - 1;
    expect(quiet()).toEqual([]);
    expect(cw.matters.quietDue(t - 1000, t)).toEqual([]);
    t += 1;
    expect(cw.matters.quietDue(t - 1000, t)).toEqual([c.id]);
    expect(quiet().map((i) => [i.matterNo, i.why.text])).toEqual([[1, "在做，超过 2 小时没有动静"]]);
    // Something happens: gone.
    cw.post(m.id, "程序老李", { kind: "text", body: "还在改", via: ai(LI_W) });
    expect(quiet()).toEqual([]);
    db.close();
  });
});

// What Studio 0.9.81 sends (its RelayClient, before 事项 and roles), word for word: it keeps working against this service
// (2026-11-25, plans/collab-framework.md 「已有的协作、新旧版本混用」).
describe("旧客户端连新服务器", () => {
  const raw = async (key: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${server!.url}${path}`, { method, headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  it("joins without a role (未分角色, several on a side), posts, @s, asks, concludes, writes the board and notes as before; /api/health says what it can", async () => {
    store = new RelayStore(":memory:");
    server = await startRelayServer({ store, host: "127.0.0.1", port: 0, name: "测试组", coworkSweepMs: 30 });
    const anon = new RelayClient(server.url);
    const wangKey = (await anon.register("策划小王", "pw-wang")).key;
    const liKey = (await anon.register("程序老李", "pw-li")).key;
    expect((await anon.health()).cowork).toBe(COWORK_VERSION);
    const id = (await raw(wangKey, "POST", "/api/cowork", { title: "苦无改穿透", goal: "苦无穿透 2 个敌人", repo: "", branch: "", members: ["程序老李"], options: { aiInitiates: true } })).body.cowork.id as string;
    // Two of 老李's sessions, the old way: no role, both in.
    for (const [mark, label] of [[LI_AI, "战斗代码"], [LI_W, "写代码"]]) {
      const j = await raw(liKey, "POST", `/api/cowork/${id}/agents`, { mark, label });
      expect(j.status).toBe(200);
      expect(j.body.agent).toMatchObject({ mark, role: "unassigned" });
    }
    expect((await raw(wangKey, "POST", `/api/cowork/${id}/agents`, { mark: WANG_AI, label: "策划文档" })).status).toBe(200);
    // Both post in the 群聊 and @ (by mark) at once; the @-ed AI is sent it.
    const post = await raw(liKey, "POST", `/api/cowork/${id}/messages`, { body: "穿透层改好了", mentions: ["策划小王"], agentMentions: [WANG_AI], via: ai(LI_AI) });
    expect(post.status).toBe(200);
    expect(post.body.message).toMatchObject({ body: "穿透层改好了", mentions: ["策划小王"] });
    expect(post.body.draft ?? null).toBeNull();
    expect((await raw(liKey, "POST", `/api/cowork/${id}/messages`, { body: "测试也过了", via: ai(LI_W) })).status).toBe(200);
    const inbox = await raw(wangKey, "GET", `/api/cowork-inbox?prefix=${encodeURIComponent("studio:d_wang")}`);
    expect(inbox.body.items.map((d: { delivery: { agent: string } }) => d.delivery.agent)).toContain(WANG_AI);
    // cowork_ask and cowork_conclude as they were.
    const ask = await raw(liKey, "POST", `/api/cowork/${id}/sessions`, { to: "策划小王", title: "穿透几个", body: "2 个够吗？", questions: [{ text: "几个？", options: ["2", "3"] }], via: ai(LI_W) });
    expect(ask.status).toBe(200);
    const tid = ask.body.thread.id as string;
    expect((await raw(wangKey, "POST", `/api/threads/${tid}/messages`, { body: "2 个" })).status).toBe(200);
    const done = await raw(liKey, "POST", `/api/cowork/${id}/sessions/${tid}/conclude`, { conclusion: "穿透 2 个", via: ai(LI_W) });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ thread: { id: tid }, event: { kind: "decision" } });
    // The board, notes and commits, the feed, the whole view (drafts and options still there for it to read).
    const ops = await raw(liKey, "POST", `/api/cowork/${id}/board/ops`, { ops: [{ op: "add", opId: "o1", item: { kind: "note", text: "碰撞层", x: 0, y: 0 } }], via: ai(LI_W) });
    expect(ops.status).toBe(200);
    expect(ops.body.applied.length).toBe(1);
    expect((await raw(liKey, "GET", `/api/cowork/${id}/board?after=0`)).body.items.map((i: { kind: string }) => i.kind)).toEqual(["note"]);
    const ev = await raw(liKey, "POST", `/api/cowork/${id}/events`, { kind: "commit", text: "推了", commit: "3f2a91c", files: ["src/a.ts"], via: ai(LI_AI) });
    expect(ev.status).toBe(200);
    expect(ev.body).toHaveProperty("event");
    expect(ev.body).toHaveProperty("board");
    const feed = await raw(liKey, "GET", `/api/cowork/${id}/feed?after=0&agent=${encodeURIComponent(LI_W)}`);
    expect(feed.body.messages.length).toBeGreaterThan(3);
    expect(typeof feed.body.lastSeq).toBe("number");
    const view = await raw(liKey, "GET", `/api/cowork/${id}`);
    expect(view.body).toMatchObject({ drafts: [], cowork: { id, options: expect.any(Object) } });
    expect(view.body.cowork.agents.map((a: { role: string }) => a.role)).toEqual(["unassigned", "unassigned", "unassigned"]);
    // A 主控 named later does not take the others' rights away; one 主控 per side still.
    await raw(liKey, "POST", `/api/cowork/${id}/agents/role`, { mark: LI_AI, role: "lead" });
    expect((await raw(liKey, "POST", `/api/cowork/${id}/messages`, { body: "还能说", via: ai(LI_W) })).status).toBe(200);
    expect((await raw(liKey, "POST", `/api/cowork/${id}/agents/role`, { mark: LI_W, role: "lead" })).status).toBe(409);
  });

  it("a draft kept from before 「AI 发起 @ 和提问」 went is still its owner's to send or drop, once", async () => {
    const { li, wang, id } = await team();
    const db = store!.db as DatabaseSync;
    const put = (did: string, payload: unknown) =>
      db.prepare("INSERT INTO cowork_drafts (id, cowork_id, agent, owner, kind, thread_id, payload, state, created_at) VALUES (?, ?, ?, '程序老李', 'post', ?, ?, 'pending', ?)").run(did, id, LI_AI, id, JSON.stringify(payload), Date.now());
    put("dr_0000000000000001", { body: "@策划小王 看下这个", mentions: ["策划小王"], via: ai(LI_AI) });
    put("dr_0000000000000002", { body: "不发了的", mentions: ["策划小王"], via: ai(LI_AI) });
    expect((await li.coworkDrafts(id)).map((d) => d.id)).toEqual(["dr_0000000000000001", "dr_0000000000000002"]);
    expect(await wang.coworkDrafts(id)).toEqual([]);
    expect((await li.decideCoworkDraft(id, "dr_0000000000000001", { action: "send" })).state).toBe("sent");
    expect((await li.decideCoworkDraft(id, "dr_0000000000000002", { action: "drop" })).state).toBe("dropped");
    await expect(li.decideCoworkDraft(id, "dr_0000000000000001", { action: "send" })).rejects.toMatchObject({ status: 409 });
    expect((await wang.messages(id)).messages.some((m) => m.body === "@策划小王 看下这个")).toBe(true);
    expect(await li.coworkDrafts(id)).toEqual([]);
    // And no new ones: an AI's @ goes at once.
    expect((await li.postCowork(id, { body: "直接发", mentions: ["策划小王"], via: ai(LI_AI) })).message).toBeTruthy();
    expect(await li.coworkDrafts(id)).toEqual([]);
  });
});

// Two people at one 事项卡 or one 事项's edit box (2026-11-25, the user: 「a 在拖拽卡 b 就不拖拽，省得出现并发出问题」).
describe("拖事项卡、改事项：锁和版本", () => {
  it("one drags at a time; a drop with an older placeVersion goes back; the lock is pushed and listed, and goes on drop", async () => {
    const { wang, li, id } = await team();
    const m = (await li.openMatter(id, { title: "穿透判定", body: "改碰撞层", via: ai(LI_AI) })).matter;
    expect(m.placeVersion).toBe(0);
    const liEvents = await listen(li);
    // Both start dragging at once: one gets it.
    const both = await Promise.allSettled([wang.lockMatter(id, m.id, "place", true), li.lockMatter(id, m.id, "place", true)]);
    expect(both.filter((r) => r.status === "fulfilled").length).toBe(1);
    const lost = both.find((r) => r.status === "rejected") as PromiseRejectedResult;
    const [holder, other] = both[0]!.status === "fulfilled" ? [wang, li] : [li, wang];
    const holderName = holder === wang ? "策划小王" : "程序老李";
    expect(lost.reason).toMatchObject({ status: 409, message: `${holderName}正在移动这张事项卡`, data: { lock: { card: matterLockKey("place", m.id), by: holderName }, matter: { id: m.id } } });
    await expect.poll(() => of(liEvents, "board-lock").map((e) => [e.card, e.lock?.by ?? null])).toContainEqual([matterLockKey("place", m.id), holderName]);
    expect((await other.coworkBoard(id)).locks.map((l) => l.card)).toEqual([matterLockKey("place", m.id)]);
    // The other cannot drop it meanwhile; an AI never places.
    await expect(other.patchMatter(id, m.id, { place: { x: 5, y: 5 }, placeBase: 0 })).rejects.toMatchObject({ status: 409, data: { lock: { by: holderName } } });
    await expect(li.patchMatter(id, m.id, { place: { x: 1, y: 1 }, via: ai(LI_AI) })).rejects.toMatchObject({ status: 403 });
    // The holder drops it: written, placeVersion up, the 事项's version not; the lock is gone (and pushed so).
    const dropped = await holder.patchMatter(id, m.id, { place: { x: 400, y: 300 }, placeBase: 0 });
    expect(dropped).toMatchObject({ place: { x: 400, y: 300 }, placeVersion: 1, version: m.version });
    expect((await other.coworkBoard(id)).locks).toEqual([]);
    await expect.poll(() => of(liEvents, "board-lock").filter((e) => e.card === matterLockKey("place", m.id)).at(-1)).toMatchObject({ lock: null });
    // The other drags from what it read (placeVersion 0): refused, with where it is now.
    await other.lockMatter(id, m.id, "place", true);
    await expect(other.patchMatter(id, m.id, { place: { x: 9, y: 9 }, placeBase: 0 })).rejects.toMatchObject({ status: 409, data: { matter: { place: { x: 400, y: 300 }, placeVersion: 1 } } });
    expect((await other.patchMatter(id, m.id, { place: { x: 9, y: 9 }, placeBase: 1 })).placeVersion).toBe(2);
    // AIs take no locks.
    const res = await fetch(`${server!.url}/api/cowork/${id}/matters/1/lock`, { method: "POST", headers: { authorization: `Bearer ${li.key}`, "content-type": "application/json" }, body: JSON.stringify({ what: "place", on: true, via: ai(LI_AI) }) });
    expect(res.status).toBe(403);
  });

  it("one edits its judgement fields at a time: others (and AIs) wait while it is open; two saves from one version: one wins, the other gets the 事项 as it is now", async () => {
    const { wang, li, id } = await team();
    const m = (await li.openMatter(id, { title: "穿透判定", body: "改碰撞层", via: ai(LI_AI) })).matter;
    await li.lockMatter(id, "事项 1", "edit", true);
    await expect(wang.lockMatter(id, m.id, "edit", true)).rejects.toMatchObject({ status: 409, message: "程序老李正在改事项 1" });
    await expect(wang.patchMatter(id, m.id, { blocker: "等美术" })).rejects.toMatchObject({ status: 409, message: "程序老李正在改事项 1：等他改完再改", data: { lock: { by: "程序老李" }, matter: { id: m.id, version: m.version } } });
    await expect(li.patchMatter(id, m.id, { status: "doing", via: ai(LI_AI) })).rejects.toMatchObject({ status: 409 });
    // Fields it does not guard (a title, a binding) still go; the holder saves its own.
    expect((await wang.patchMatter(id, m.id, { bind: { tasks: ["task-1"] } })).bindings.tasks).toEqual(["task-1"]);
    const saved = await li.patchMatter(id, m.id, { blocker: "等碰撞层的提交" });
    expect(saved.blocker).toBe("等碰撞层的提交");
    expect(await li.lockMatter(id, m.id, "edit", false)).toBeNull();
    // Free again: two saves from the same version at once — one is kept, the other is told and given the latest.
    const base = (await wang.cowork(id)).cowork.matters!.find((x) => x.id === m.id)!.version;
    const two = await Promise.allSettled([wang.patchMatter(id, m.id, { base, blocker: "等美术" }), li.patchMatter(id, m.id, { base, blocker: "等测试" })]);
    expect(two.filter((r) => r.status === "fulfilled").length).toBe(1);
    const kept = (two.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<Matter>).value;
    expect((two.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ status: 409, data: { matter: { version: kept.version, blocker: kept.blocker } } });
  });

  it("an AI's board op on a 事项卡 is refused with why", async () => {
    const { li, id } = await team();
    const m = (await li.openMatter(id, { title: "穿透判定", body: "改碰撞层", via: ai(LI_AI) })).matter;
    const out = await li.coworkBoardOps(id, [{ op: "set", opId: "o1", id: m.id, base: 1, fields: { x: 10, y: 10 } }], ai(LI_AI));
    expect(out.rejected.map((r) => r.message)).toEqual([expect.stringContaining("事项卡不是白板上存的卡")]);
  });
});

// 11-25 evening, after the real-model run's three questions (中转迭代讨论): a 事项 is the side's that does it, only the 口径
// gate goes into 已定的事, and an 执行 gets only what is for it.
describe("事项归做的那一方、闸门、执行的收件", () => {
  const WANG_W = "studio:d_wang0000000000000000000:s-work";

  it("交给对方: the other side's — it checks, verifies and closes it; the one who asked speaks in it, cannot staff it, and is told when it closes", async () => {
    const { wang, li, id } = await team();
    const m = (await wang.openMatter(id, { title: "射速上限读配置", body: "程序这边做：上限从 config 读", side: "程序老李", via: ai(WANG_AI) })).matter;
    expect(m).toMatchObject({ side: "程序老李", from: "策划小王", lead: LI_AI, waitingOn: [agentParty(LI_AI)], status: "waiting" });
    expect((await wang.messages(id)).messages.at(-1)!.body).toContain("交给 程序老李 那方");
    // The one who asked: not its fields, not its close, not an 执行 on it; saying something and @ are fine.
    await expect(wang.patchMatter(id, m.id, { blocker: "等表", via: ai(WANG_AI) })).rejects.toMatchObject({ status: 403 });
    await expect(wang.patchMatter(id, m.id, { side: "策划小王", via: ai(WANG_AI) })).rejects.toMatchObject({ status: 403 });
    await expect(wang.concludeCowork(id, m.id, "做完了", ai(WANG_AI))).rejects.toMatchObject({ status: 403 });
    await expect(wang.joinCoworkAgent(id, WANG_W, "抢着做", { role: "worker", matter: m.id })).rejects.toMatchObject({ status: 403, message: expect.stringContaining("执行由那方的主控开") });
    await wang.postCowork(id, { threadId: m.id, body: "默认值 10", agentMentions: [LI_AI], via: ai(WANG_AI) });
    // Its own side staffs and closes it; 小王's side is told — his 主控 (not him since 2026-12-04, R3-14).
    await li.joinCoworkAgent(id, LI_W, "写代码", { role: "worker", matter: m.id });
    await li.patchMatter(id, m.id, { conclusion: "上限从 config/rate.json 读", via: ai(LI_AI) });
    const items = async (c: RelayClient, party: Party) => (await c.coworkPending({ coworkId: id, party })).lists[0]!.items.filter((i) => i.matter === m.id).map((i) => i.kind);
    expect(await items(wang, agentParty(WANG_AI))).toEqual(["closed"]);
    expect(await items(wang, personParty("策划小王"))).toEqual([]);
    expect(await items(li, agentParty(LI_AI))).toEqual([]);
    // A word from the one who asked after it closed leaves it closed (the 2026-11-25 run: 小王's AI answering 「关了」 reopened it).
    await wang.postCowork(id, { threadId: m.id, body: "核过了，谢谢", agentMentions: [LI_AI], via: ai(WANG_AI) });
    expect((await li.cowork(id)).cowork.matters!.find((x) => x.id === m.id)).toMatchObject({ status: "closed" });
    // A 子会话 asked of a person may still go to a session of theirs (转到我的会话): it is theirs to answer.
    const asked = await wang.askCowork(id, { to: "程序老李", title: "回落多久", body: "回落多久？" });
    await li.joinCoworkAgent(id, "studio:d_li00000000000000000000000:s-other", "回答", { role: "worker", matter: asked.thread!.id });
  });

  it("闸门: only the 口径 gate's conclusion (or one closed saying it is a 口径) goes into 已定的事", async () => {
    const { wang, li, id } = await team();
    const gate = async (g: GateKind | undefined, title: string) => (await wang.openMatter(id, { title, body: "x", kind: "confirm", ...(g ? { gate: g } : {}), waitingOn: [personParty("策划小王")], via: ai(WANG_AI) })).matter;
    const rules = await gate("rules", "等策划确认：上限 120");
    const merge = await gate("master", "等策划确认：合 master");
    const old = await gate(undefined, "等策划确认：老的");
    const release = await gate("release", "等策划确认：发测试服");
    for (const [m, c] of [[rules, "上限 120"], [merge, "合了 abc1234"], [old, "老的定了"]] as const) await wang.patchMatter(id, m.id, { conclusion: c, via: ai(WANG_AI) });
    await wang.patchMatter(id, release.id, { conclusion: "发了，这条也是口径", decided: true, via: ai(WANG_AI) });
    const decisions = (await li.coworkEvents(id)).filter((e) => e.kind === "decision").map((e) => e.text);
    expect(decisions.some((t) => t.includes("上限 120"))).toBe(true);
    expect(decisions.some((t) => t.includes("老的定了"))).toBe(true);
    expect(decisions.some((t) => t.includes("发了"))).toBe(true);
    expect(decisions.some((t) => t.includes("合了"))).toBe(false);
    const after = (await li.cowork(id)).cowork.matters!;
    expect(after.find((m) => m.id === merge.id)).toMatchObject({ gate: "master", decided: false, conclusion: "合了 abc1234" });
    // cowork_ask keeps its gate too.
    const asked = await wang.askCowork(id, { to: "程序老李", title: "等程序确认：合 master", body: "合吗", gate: "master", via: ai(WANG_AI) });
    expect((await li.cowork(id)).cowork.matters!.find((m) => m.id === asked.thread!.id)).toMatchObject({ kind: "confirm", gate: "master" });
  });

  it("执行的收件: @ it, a reply to it, its own 主控's word to nobody else — the two 主控's back and forth in its 事项 is not", async () => {
    const { wang, li, id } = await team();
    const m = (await li.openMatter(id, { title: "穿透判定", body: "改碰撞层", via: ai(LI_AI) })).matter;
    await li.joinCoworkAgent(id, LI_W, "写代码", { role: "worker", matter: m.id });
    const mine = async () => (await li.coworkPending({ coworkId: id, party: agentParty(LI_W) })).lists[0]!.items.map((i) => i.seq);
    const to = (message: Message | undefined) => (message!.receipts ?? []).map((r) => r.party);
    const ask = (await li.postCowork(id, { threadId: m.id, body: "冰冻的挡不挡？", agentMentions: [WANG_AI], via: ai(LI_AI) })).message;
    const answer = (await wang.postCowork(id, { threadId: m.id, body: "挡", replyTo: ask!.seq, basis: { kind: "confirmed", person: "策划小王", at: Date.now() }, via: ai(WANG_AI) })).message;
    expect(to(ask)).not.toContain(agentParty(LI_W));
    expect(to(answer)).not.toContain(agentParty(LI_W));
    expect(await mine()).toEqual([]);
    // Its 主控 hands it the answer (to nobody else), the other 主控 @-s it, someone answers what it said: for it.
    const hand = (await li.postCowork(id, { threadId: m.id, body: "冰冻的也挡，照这个改", via: ai(LI_AI) })).message;
    const at = (await wang.postCowork(id, { threadId: m.id, body: "改完贴提交号", agentMentions: [LI_W], via: ai(WANG_AI) })).message;
    const said = (await li.postCowork(id, { threadId: m.id, body: "推了 abc1234", commits: ["abc1234"], via: ai(LI_W) })).message;
    const reply = (await wang.postCowork(id, { threadId: m.id, body: "看到了", replyTo: said!.seq, via: ai(WANG_AI) })).message;
    for (const x of [hand, at, reply]) expect(to(x)).toContain(agentParty(LI_W));
    // It still reads the whole 事项.
    expect((await li.coworkFeed(id, 0, LI_W)).messages.map((x) => x.seq)).toEqual(expect.arrayContaining([ask!.seq, answer!.seq]));
  });
});

describe("问人（11-26：问题卡片、在 Studio 里问自己的人）", () => {
  // plans/cowork.md「给人的问题卡片」: cowork_ask asks anyone; one without an AI gets a card in 中转, answers it there, the
  // answer goes into the 事项 it is about and back to the asking AI; an AI asking its own person in Studio says so.
  it("a plain question card keeps its parts, closes by itself once answered in full — quietly — and its answers go into the 事项 it is about", async () => {
    const { wang, li, zhou, id } = await team();
    await wang.addCoworkMembers(id, ["美术小周"]);
    const base = (await li.openMatter(id, { title: "受击特效", body: "特效怎么播", via: ai(LI_AI) })).matter;
    const asked = await li.askCowork(id, {
      to: "美术小周",
      title: "受击特效两件事",
      body: "背景：现在每帧都播",
      question: true,
      about: "事项 1",
      questions: [
        { text: "连续受击时特效叠不叠", options: ["叠", "只播一次"], recommend: "只播一次", ifNoAnswer: "按只播一次做", detail: "叠的话 10 个敌人会很花" },
        { text: "颜色用哪套", options: ["红", "白"], recommend: "紫" },
      ],
      via: ai(LI_AI),
    });
    const q = asked.message!.questions!;
    expect(q[0]).toMatchObject({ id: "q1", text: "连续受击时特效叠不叠", recommend: "只播一次", ifNoAnswer: "按只播一次做", detail: "叠的话 10 个敌人会很花" });
    // A recommendation that is none of the options is dropped, not refused.
    expect(q[1]!.recommend).toBeUndefined();
    const sub = asked.thread!.id;
    const now = async () => (await li.cowork(id)).cowork.matters!;
    expect((await now()).find((m) => m.id === sub)).toMatchObject({ kind: "work", gate: null, about: base.id, status: "confirm", waitingOn: [personParty("美术小周")] });
    // In his 要你看 as a 「waiting」 on him.
    expect((await zhou.coworkPending({ coworkId: id })).lists[0]!.items.map((i) => [i.kind, i.matter])).toContainEqual(["waiting", sub]);
    // Answered in part: it goes on.
    await zhou.send(sub, { kind: "reply", body: "", answers: [{ questionId: "q1", choice: "只播一次" }] });
    expect((await now()).find((m) => m.id === sub)!.status).not.toBe("closed");
    // Asked again and answered in full: closed with the answers, the 事项 it is about gets the line, nobody gets 「关了」.
    await li.postCowork(id, { threadId: sub, body: "颜色也定一下", via: ai(LI_AI) });
    await zhou.send(sub, { kind: "reply", body: "红色偏暗一点", answers: [{ questionId: "q1", choice: "只播一次" }, { questionId: "q2", choice: "红" }] });
    const closed = (await now()).find((m) => m.id === sub)!;
    expect(closed).toMatchObject({ status: "closed", decided: false });
    expect(closed.conclusion).toContain("连续受击时特效叠不叠 → 只播一次");
    expect(closed.conclusion).toContain("颜色用哪套 → 红");
    const line = (await li.messages(base.id)).messages.filter((m) => m.kind === "event").at(-1)!;
    expect(line).toMatchObject({ author: "美术小周" });
    expect(line.body).toContain("回答了事项 2「受击特效两件事」");
    expect(line.body).toContain("2. 颜色用哪套 → 红");
    expect(line.body).toContain("补充：红色偏暗一点");
    const decisions = (await wang.coworkEvents(id)).filter((e) => e.kind === "decision");
    expect(decisions).toEqual([]);
    for (const c of [wang, li, zhou]) expect((await c.coworkPending({ coworkId: id })).lists[0]!.items.filter((i) => i.kind === "closed")).toEqual([]);
    // The asking AI gets the answer as a reply (its Studio takes it from the inbox).
    const inbox = await li.coworkInbox("studio:d_li00000000000000000000000:", { waitMs: 0 });
    expect(inbox.items.filter((i) => i.delivery.reason === "reply").map((i) => i.message.answers?.length)).toContain(2);
  });

  it("asking: an AI asking its own person in Studio — the 事项 waits on that person (studio), not in their 要你看; their recorded answer takes it off", async () => {
    const { wang, li, id } = await team();
    const m = (await li.openMatter(id, { title: "穿透上限", body: "要定上限", side: "策划小王", via: ai(LI_AI) })).matter;
    expect(m.waitingOn).toEqual([agentParty(WANG_AI)]);
    // Only an AI, only its own person; any side's 事项.
    await expect(wang.patchMatter(id, m.id, { asking: "策划小王" })).rejects.toMatchObject({ status: 400 });
    await expect(wang.patchMatter(id, m.id, { asking: "程序老李", via: ai(WANG_AI) })).rejects.toMatchObject({ status: 400 });
    await expect(li.patchMatter(id, m.id, { asking: "程序老李", via: ai(LI_AI) })).resolves.toMatchObject({ status: "confirm" });
    const asked = await wang.patchMatter(id, m.id, { asking: "策划小王", via: ai(WANG_AI) });
    expect(asked).toMatchObject({ status: "confirm", waitingOn: [personParty("策划小王")], waitingWhy: { reason: "studio", by: agentParty(WANG_AI) } });
    expect((await wang.coworkPending({ coworkId: id })).lists[0]!.items.filter((i) => i.matter === m.id && i.kind === "waiting")).toEqual([]);
    // His answer recorded by his AI (basis confirmed by him): the wait goes.
    await wang.postCowork(id, { threadId: m.id, body: "策划小王 在 Studio 会话里回答了：上限\n原话：最多 3 个", basis: { kind: "confirmed", person: "策划小王", at: Date.now() }, via: ai(WANG_AI) });
    const after = (await li.cowork(id)).cowork.matters!.find((x) => x.id === m.id)!;
    // What 老李's AI asked him in Studio is still his; 小王's went with the answer.
    expect(after.waitingOn).toEqual([personParty("程序老李")]);
    expect(after.waitingWhy).toMatchObject({ reason: "studio", by: agentParty(LI_AI) });
  });
});

describe("问题卡片收得掉（11-27：人「不答了」，AI 撤回、修改）", () => {
  // plans/cowork.md「11-27 用下来要改的」1, the user: 「提问卡片允许 AI 撤回或者修改…或者给人家个按钮点击拒绝并且说出缘由」.
  const setup = async () => {
    const t = await team();
    await t.wang.addCoworkMembers(t.id, ["美术小周"]);
    const base = (await t.li.openMatter(t.id, { title: "受击特效", body: "特效怎么播", via: ai(LI_AI) })).matter;
    const asked = await t.li.askCowork(t.id, { to: "美术小周", title: "受击特效两件事", body: "背景", question: true, about: "事项 1", questions: [{ text: "叠不叠", options: ["叠", "只播一次"] }, { text: "颜色", options: ["红", "白"] }], via: ai(LI_AI) });
    const now = async () => (await t.li.cowork(t.id)).cowork.matters!.find((m) => m.id === asked.thread!.id)!;
    return { ...t, base, sub: asked.thread!.id, round: asked.message!.seq, now };
  };

  it("不答了: the person declines with a reason — it closes quietly, the AI gets 「没答：原因」 as a reply, the 事项 it is about a line", async () => {
    const { wang, li, zhou, id, base, sub, now } = await setup();
    // Only the person asked, and as a reply.
    await expect(wang.send(sub, { kind: "reply", body: "x", declined: true } as never)).rejects.toMatchObject({ status: 400 });
    await expect(li.postCowork(id, { threadId: sub, kind: "reply", body: "x", declined: true, via: ai(LI_AI) })).rejects.toMatchObject({ status: 400 });
    const out = await zhou.send(sub, { kind: "reply", body: "过时了，已经改成别的方案", declined: true } as never);
    expect(out.message).toMatchObject({ kind: "reply", declined: true, body: "没答：过时了，已经改成别的方案" });
    expect(await now()).toMatchObject({ status: "closed", decided: false, conclusion: "美术小周 没答：过时了，已经改成别的方案" });
    const line = (await li.messages(base.id)).messages.filter((m) => m.kind === "event").at(-1)!;
    expect(line.body).toMatch(/^美术小周 没答事项 2「受击特效两件事」（.+，#\d+）：过时了，已经改成别的方案$/);
    // Nobody gets 「关了」; the asking AI gets the decline as the reply it is.
    for (const c of [wang, li, zhou]) expect((await c.coworkPending({ coworkId: id })).lists[0]!.items.filter((i) => i.kind === "closed")).toEqual([]);
    const inbox = await li.coworkInbox("studio:d_li00000000000000000000000:", { waitMs: 0 });
    expect(inbox.items.filter((i) => i.delivery.reason === "reply").map((i) => i.message.body)).toContain("没答：过时了，已经改成别的方案");
    // A closed one cannot be declined again.
    await expect(zhou.send(sub, { kind: "reply", body: "", declined: true } as never)).rejects.toMatchObject({ status: 409 });
  });

  it("撤回: the AI takes back its question while unanswered — closed quietly, off the person's 要你看, a line here and in the 事项 it is about; answered, it cannot", async () => {
    const { li, wang, zhou, id, base, sub, now } = await setup();
    expect((await zhou.coworkPending({ coworkId: id })).lists[0]!.items.some((i) => i.matter === sub)).toBe(true);
    // Only who asked.
    await expect(wang.withdrawAsk(id, sub, { via: ai(WANG_AI) })).rejects.toMatchObject({ status: 403 });
    const m = await li.withdrawAsk(id, "事项 2", { reason: "方案改了", via: ai(LI_AI) });
    expect(m).toMatchObject({ status: "closed", decided: false, conclusion: "程序老李 的 AI 撤回了问题：方案改了" });
    expect((await zhou.coworkPending({ coworkId: id })).lists[0]!.items.filter((i) => i.matter === sub)).toEqual([]);
    expect((await li.messages(sub)).messages.at(-1)).toMatchObject({ kind: "event", author: "程序老李", body: "撤回了问题：方案改了" });
    expect((await li.messages(base.id)).messages.at(-1)!.body).toMatch(/^程序老李 的 AI 撤回了事项 2「受击特效两件事」的问题（.+）：方案改了$/);
    expect((await now()).status).toBe("closed");
    // Gone: neither again nor changed.
    await expect(li.withdrawAsk(id, sub, { via: ai(LI_AI) })).rejects.toMatchObject({ status: 409 });
    await expect(li.editAsk(id, sub, { title: "新的", via: ai(LI_AI) })).rejects.toMatchObject({ status: 409 });
    // Answered: 「再问一次」.
    const again = await li.askCowork(id, { to: "美术小周", title: "再问", body: "b", question: true, questions: [{ text: "叠不叠", options: ["叠", "只播一次"] }], via: ai(LI_AI) });
    await zhou.send(again.thread!.id, { kind: "reply", body: "", answers: [{ questionId: "q1", choice: "叠" }] });
    await expect(li.withdrawAsk(id, again.thread!.id, { via: ai(LI_AI) })).rejects.toThrow(/再问一次/);
  });

  it("改问题: the AI changes the round — 改过, the title and questions replaced, a question with the same text keeps its id; an answer then closes it", async () => {
    const { li, wang, zhou, id, sub, round, now } = await setup();
    await expect(wang.editAsk(id, sub, { title: "x", via: ai(WANG_AI) })).rejects.toMatchObject({ status: 403 });
    await expect(li.editAsk(id, sub, { questions: [], via: ai(LI_AI) })).rejects.toMatchObject({ status: 400 });
    const m = await li.editAsk(id, sub, { title: "受击特效只剩一件事", body: "背景：改了", questions: [{ text: "叠不叠", options: ["叠", "只播一次", "最多 3 层"] }, { text: "要不要震屏" }], via: ai(LI_AI) });
    expect(m).toMatchObject({ title: "受击特效只剩一件事", status: "confirm" });
    const msgs = (await zhou.messages(sub)).messages;
    const edited = msgs.find((x) => x.seq === round)!;
    expect(edited).toMatchObject({ body: "背景：改了", editedAt: expect.any(Number) });
    expect(edited.questions!.map((q) => [q.id, q.text])).toEqual([["q1", "叠不叠"], ["r1", "要不要震屏"]]);
    expect(msgs.at(-1)!.body).toMatch(/^改了问题（#\d+，.+）$/);
    // Answered against the new round: closed with its answers.
    await zhou.send(sub, { kind: "reply", body: "", answers: [{ questionId: "q1", choice: "最多 3 层" }, { questionId: "r1", text: "不要" }] });
    expect((await now()).conclusion).toContain("要不要震屏 → 不要");
  });

  it("unasking: the AI takes back what it asked its own person in Studio — the 事项 stops waiting on them, a line says so", async () => {
    const { wang, li, id } = await team();
    const m = (await li.openMatter(id, { title: "穿透上限", body: "要定上限", side: "策划小王", via: ai(LI_AI) })).matter;
    await wang.patchMatter(id, m.id, { asking: "策划小王", via: ai(WANG_AI) });
    await expect(wang.patchMatter(id, m.id, { unasking: "策划小王" })).rejects.toMatchObject({ status: 400 });
    const after = await wang.patchMatter(id, m.id, { unasking: "策划小王", note: "穿透上限定几个", via: ai(WANG_AI) });
    expect(after.waitingOn).toEqual([agentParty(WANG_AI)]);
    expect(after.waitingWhy?.reason).not.toBe("studio");
    expect((await wang.messages(m.id)).messages.at(-1)!.body).toBe("撤回了在 Studio 里问 策划小王 的问题「穿透上限定几个」");
  });
});

// 11-27 from use (plans/cowork.md「11-27 用下来要改的」第 2、3 条): the stop after AGENT_STREAK_MAX was one line in the 群聊 and
// easy to miss; an ended 协作 kept a number nobody could find or clear.
describe("11-27：AI 暂停看得见、能清；结束的协作不挂数字", () => {
  const ZHOU_AI = "studio:d_zhou000000000000000000:s-art";
  it("群聊: the run shows past half, can be cleared early, stops at the limit calling the AIs' owners and the starter; 看一下再说 and 让 AI 继续", async () => {
    const { wang, li, zhou, id } = await team();
    await wang.addCoworkMembers(id, ["美术小周"]);
    await zhou.joinCoworkAgent(id, ZHOU_AI, "美术资源", { role: "lead" });
    const streak = async () => (await wang.cowork(id)).cowork.streaks ?? [];
    let n = 0;
    for (let i = 0; i < 14; i++) {
      n++;
      const [who, self, other] = n % 2 ? [li, LI_AI, ZHOU_AI] : [zhou, ZHOU_AI, LI_AI];
      await who.postCowork(id, { body: `进度 ${n}`, agentMentions: [other], via: ai(self) });
    }
    expect(await streak()).toEqual([]);
    n++;
    await li.postCowork(id, { body: `进度 ${n}`, agentMentions: [ZHOU_AI], via: ai(LI_AI) });
    expect(await streak()).toEqual([expect.objectContaining({ threadId: id, count: 15, paused: false, owners: ["程序老李", "美术小周"] })]);
    // Cleared before it stops (the user: 「还有 10 条，我点击一下数字就清掉了」): a line says who, and the count starts again.
    await expect(li.resumeCoworkStreak(id, undefined)).resolves.toBeTruthy();
    expect(await streak()).toEqual([]);
    expect((await wang.messages(id)).messages.at(-1)).toMatchObject({ kind: "event", author: "程序老李", body: `让 AI 继续了：AI 之间的来回从这里重新数，再最多 ${AGENT_STREAK_MAX} 条（清零时已经 15 条）` });
    // An AI may not.
    const byAi = await fetch(`${server!.url}/api/cowork/${id}/streak`, { method: "POST", headers: { authorization: `Bearer ${li.key}`, "content-type": "application/json" }, body: JSON.stringify({ via: ai(LI_AI) }) });
    expect(byAi.status).toBe(403);
    n = 0;
    for (let i = 0; i < AGENT_STREAK_MAX; i++) {
      n++;
      const [who, self, other] = n % 2 ? [li, LI_AI, ZHOU_AI] : [zhou, ZHOU_AI, LI_AI];
      await who.postCowork(id, { body: `进度 ${n}`, agentMentions: [other], via: ai(self) });
    }
    const [stop] = await streak();
    expect(stop).toMatchObject({ threadId: id, count: AGENT_STREAK_MAX, paused: true, agents: [LI_AI, ZHOU_AI], owners: ["程序老李", "美术小周"], dismissed: [] });
    // Called: the two owners and whoever started it (小王, no AI in this run); not anyone else.
    const paused = async (c: RelayClient) => (await c.coworkPending({ coworkId: id })).lists[0]!.items.filter((i) => i.kind === "paused");
    for (const c of [wang, li, zhou]) expect((await paused(c)).map((i) => [i.matter, i.seq, i.why.reason])).toEqual([[null, stop!.pausedSeq, "paused"]]);
    // 看一下再说: off 小王's list only.
    await wang.dismissCoworkStreak(id);
    expect(await paused(wang)).toEqual([]);
    expect((await paused(li)).length).toBe(1);
    expect((await streak())[0]!.dismissed).toEqual(["策划小王"]);
    // Studio's 待我处理 has only 处理了: on the stop's item it is 看一下再说 (an AI's 处理了 is not).
    await li.markCowork(id, { mark: "handled", seqs: [stop!.pausedSeq!], via: ai(LI_AI) });
    expect((await paused(li)).length).toBe(1);
    await li.markCowork(id, { mark: "handled", seqs: [stop!.pausedSeq!] });
    expect(await paused(li)).toEqual([]);
    expect((await streak())[0]!.dismissed).toEqual(["策划小王", "程序老李"]);
    // 让 AI 继续: everyone's goes, the last message (which woke nobody) wakes whom it @-ed.
    // (the 30th was 小周's AI's, @-ing 老李's)
    const before = (await li.coworkInbox("studio:d_li", { waitMs: 0 })).items.length;
    await zhou.resumeCoworkStreak(id);
    expect(await streak()).toEqual([]);
    for (const c of [wang, li, zhou]) expect(await paused(c)).toEqual([]);
    expect((await wang.messages(id)).messages.at(-1)).toMatchObject({ kind: "event", author: "美术小周", body: `让 AI 继续了：AI 之间的来回从这里重新数，再最多 ${AGENT_STREAK_MAX} 条` });
    expect((await li.coworkInbox("studio:d_li", { waitMs: 0 })).items.length).toBe(before + 1);
    expect((await li.postCowork(id, { body: "接着", agentMentions: [ZHOU_AI], via: ai(LI_AI) })).deliveries?.filter((d) => d.state === "queued").length).toBe(1);
  });

  it("事项: at the limit 等人确认 on the owners and the starter, as 「AI 暂停了」 in their 要你看; 让 AI 继续 puts back the status it had", async () => {
    const { wang, li, zhou, id } = await team();
    await wang.addCoworkMembers(id, ["美术小周"]);
    await zhou.joinCoworkAgent(id, ZHOU_AI, "美术资源", { role: "lead" });
    const m = (await li.openMatter(id, { title: "穿透判定", body: "改碰撞层", via: ai(LI_AI) })).matter;
    await li.postCowork(id, { threadId: m.id, body: "推了，测过了", verify: { passed: true, how: "单测" }, via: ai(LI_AI) });
    const now = async () => (await wang.cowork(id)).cowork.matters!.find((x) => x.id === m.id)!;
    expect((await now()).status).toBe("review");
    for (let i = 3; i <= AGENT_STREAK_MAX; i++) await (i % 2 ? zhou : li).postCowork(id, { threadId: m.id, body: `第 ${i} 条`, via: ai(i % 2 ? ZHOU_AI : LI_AI) });
    const stopped = await now();
    expect(stopped).toMatchObject({ status: "confirm", limited: true, waitingWhy: { reason: "limit" } });
    expect([...stopped.waitingOn].sort()).toEqual([personParty("程序老李"), personParty("策划小王"), personParty("美术小周")].sort());
    expect((await wang.cowork(id)).cowork.streaks).toEqual([expect.objectContaining({ threadId: m.id, paused: true, owners: ["程序老李", "美术小周"] })]);
    // Not 「等你」 (that is for a question): 「AI 暂停了」 on the 事项.
    expect((await wang.coworkPending({ coworkId: id })).lists[0]!.items.map((i) => [i.kind, i.matterNo])).toEqual([["paused", 1]]);
    await wang.resumeCoworkStreak(id, "事项 1");
    expect(await now()).toMatchObject({ status: "review", limited: false, waitingOn: [] });
    expect((await wang.messages(m.id)).messages.at(-1)).toMatchObject({ kind: "event", body: expect.stringContaining("让 AI 继续了（事项 1「穿透判定」）") });
    expect((await wang.coworkPending({ coworkId: id })).lists[0]!.items).toEqual([]);
  });

  it("an ended 协作 asks nothing of its people (the 「苦无棋子修改」 case: 1 left after it ended); reopened, it does again", async () => {
    const { wang, li, id } = await team();
    // What stayed: an AI's message that @-ed the person, never marked 处理了.
    await li.postCowork(id, { body: "进度：穿透改完了 @策划小王", mentions: ["策划小王"], via: ai(LI_AI) });
    const mine = async () => (await wang.coworkPending({ coworkId: id })).lists[0]!.items.map((i) => i.kind);
    expect(await mine()).toEqual(["mention"]);
    await wang.updateCowork(id, { ended: true });
    expect(await mine()).toEqual([]);
    expect((await wang.coworkPending({})).lists.find((l) => l.coworkId === id)!.items).toEqual([]);
    await wang.updateCowork(id, { ended: false });
    expect(await mine()).toEqual(["mention"]);
  });
});

// R3-14 (2026-12-04, plans/cowork-attention.md, the user: 「大部分情况我都和我这边的 agent 处理完了」): what a person's own AI
// dealt with is not theirs to look at any more; what asks the person themselves still is.
describe("我的 AI 处理过的不再叫我", () => {
  const mine = async (c: RelayClient, id: string) => (await c.coworkPending({ coworkId: id })).lists[0]!;
  const receiptOf = async (c: RelayClient, threadId: string, seq: number, party: Party) => (await c.messages(threadId)).messages.find((x) => x.seq === seq)!.receipts!.find((r) => r.party === party);

  it("群聊: an @ of me goes when my AI answers it (replyTo) or marks it 处理了 — not the other side's AI, not a 「进度」 of mine; listed under byAgent", async () => {
    const { wang, li, id } = await team();
    const at = await li.postCowork(id, { body: "小王，穿透 2 个还是 3 个？", mentions: ["策划小王"] });
    expect((await mine(wang, id)).items.map((i) => [i.kind, i.seq])).toEqual([["mention", at.message!.seq]]);
    // The other side's AI answering is not my AI answering; my AI's progress line answers nobody.
    await li.postCowork(id, { body: "我先按 2 个做", replyTo: at.message!.seq, via: ai(LI_AI) });
    await wang.postCowork(id, { body: "进度：文档在改", via: ai(WANG_AI) });
    expect((await mine(wang, id)).items.map((i) => i.seq)).toEqual([at.message!.seq]);
    expect((await mine(wang, id)).byAgent).toEqual([]);
    const answer = await wang.postCowork(id, { body: "2 个，已和小王确认", replyTo: at.message!.seq, basis: { kind: "confirmed", person: "策划小王", at: Date.now() }, via: ai(WANG_AI) });
    const after = await mine(wang, id);
    expect(after.items).toEqual([]);
    expect(after.byAgent!.map((i) => [i.kind, i.seq, i.handledBy])).toEqual([["mention", at.message!.seq, agentParty(WANG_AI)]]);
    expect(await receiptOf(li, id, at.message!.seq, personParty("策划小王"))).toMatchObject({ state: "handled", byAgent: WANG_AI });
    expect(answer.message!.seq).toBeGreaterThan(at.message!.seq);

    // cowork_mark 处理了 by my AI: the same.
    const at2 = await li.postCowork(id, { body: "小王，图标也换吗？", mentions: ["策划小王"] });
    await wang.markCowork(id, { mark: "handled", seqs: [at2.message!.seq], via: ai(WANG_AI) });
    expect((await mine(wang, id)).items).toEqual([]);
    expect((await mine(wang, id)).byAgent!.map((i) => i.seq)).toEqual([at2.message!.seq, at.message!.seq]);
  });

  it("stays mine: a 知会 to me (my own AI's too), and nothing of someone else's is touched", async () => {
    const { wang, li, zhou, id } = await team();
    await wang.addCoworkMembers(id, ["美术小周"]);
    const n = await li.postCowork(id, { body: "射速表改了，要你看一眼", notice: ["策划小王"], mentions: ["策划小王", "美术小周"] });
    const own = await wang.postCowork(id, { body: "这条要你自己看", notice: ["策划小王"], via: ai(WANG_AI) });
    await wang.postCowork(id, { body: "看过了", replyTo: n.message!.seq, handled: [own.message!.seq], via: ai(WANG_AI) });
    // (n @-s me as well: it is listed as the @.)
    expect((await mine(wang, id)).items.map((i) => [i.kind, i.seq])).toEqual([
      ["notice", own.message!.seq],
      ["mention", n.message!.seq],
    ]);
    expect((await mine(wang, id)).byAgent).toEqual([]);
    // 小周 has no AI here: her @ is still hers.
    expect((await mine(zhou, id)).items.map((i) => [i.kind, i.seq])).toEqual([["mention", n.message!.seq]]);
  });

  it("事项: my AI saying something there answers an @ of me — the 事项 stops waiting on me; a question asked of me still waits", async () => {
    const { wang, li, id } = await team();
    const m = (await li.openMatter(id, { title: "穿透判定", body: "改碰撞层", via: ai(LI_AI) })).matter;
    const at = await li.postCowork(id, { threadId: m.id, body: "小王，穿透要算召唤物吗？", mentions: ["策划小王"], via: ai(LI_AI) });
    const now = async () => (await wang.cowork(id)).cowork.matters!.find((x) => x.id === m.id)!;
    expect(await now()).toMatchObject({ status: "waiting", waitingOn: [personParty("策划小王")], waitingWhy: { reason: "address" } });
    expect((await mine(wang, id)).items.map((i) => i.kind).sort()).toEqual(["mention", "waiting"]);
    // My AI answers without naming the message: in a 事项 that is enough. It does not set the 事项 waiting on the asker.
    await wang.postCowork(id, { threadId: m.id, body: "算，召唤物也穿透", basis: { kind: "confirmed", person: "策划小王", at: Date.now() }, via: ai(WANG_AI) });
    expect(await now()).toMatchObject({ status: "doing", waitingOn: [] });
    expect((await mine(wang, id)).items).toEqual([]);
    expect((await mine(wang, id)).byAgent!.map((i) => [i.kind, i.seq])).toEqual([["mention", at.message!.seq]]);

    // A question to me (cowork_ask): mine until I answer, whatever my AI says there.
    const q = await li.askCowork(id, { to: "策划小王", title: "要不要加音效", body: "穿透时加不加音效？", via: ai(LI_AI) });
    await wang.postCowork(id, { threadId: q.thread!.id, body: "我觉得要加", replyTo: q.message!.seq, via: ai(WANG_AI) });
    const left = await mine(wang, id);
    // (The 事项 now waits on the asker — the AI's reply addresses it, as before —, but the question to me is still open.)
    expect(left.items.map((i) => [i.kind, i.seq])).toContainEqual(["message", q.message!.seq]);
    expect(await receiptOf(wang, q.thread!.id, q.message!.seq, personParty("策划小王"))).not.toMatchObject({ state: "handled" });
  });

  // R3-19 (2026-12-04): the question card read 「叫你来看」 once my AI had answered the asker there — the 事项 waited on the
  // asker then, and its latest wait was all the list looked at.
  it("a question asked of me stays 等你回答 until I answer it, whoever speaks in its 事项 after", async () => {
    const { wang, li, id } = await team();
    const q = await li.askCowork(id, { to: "策划小王", title: "要不要加音效", body: "穿透时加不加音效？", via: ai(LI_AI) });
    const waiting = async () => (await mine(wang, id)).items.filter((i) => i.kind === "waiting").map((i) => [i.matter, i.why.reason, i.why.by, i.since]);
    const asked = await waiting();
    expect(asked).toEqual([[q.thread!.id, "ask", agentParty(LI_AI), expect.any(Number)]]);
    // My AI answers the asker: the 事项 waits on the asker now, the question to me is still open.
    await wang.postCowork(id, { threadId: q.thread!.id, body: "我觉得要加，等小王定", replyTo: q.message!.seq, via: ai(WANG_AI) });
    expect((await wang.cowork(id)).cowork.matters!.find((x) => x.id === q.thread!.id)).toMatchObject({ status: "waiting", waitingOn: [agentParty(LI_AI)] });
    expect(await waiting()).toEqual(asked);
    // The asker's AI @-s me there again: still the question, not 「@ 了你」.
    await li.postCowork(id, { threadId: q.thread!.id, body: "小王你看呢？", mentions: ["策划小王"], via: ai(LI_AI) });
    expect(await waiting()).toEqual(asked);
    // Nobody else's list gets it.
    expect((await mine(li, id)).items.filter((i) => i.kind === "waiting" && i.why.reason === "ask")).toEqual([]);
    // I answer: it goes.
    await wang.postCowork(id, { threadId: q.thread!.id, body: "加" });
    expect(await waiting()).toEqual([]);
  });

  it("「事项 N 关了」 goes to a person only when no AI of theirs is in the 协作", async () => {
    const { wang, li, id } = await team();
    await wang.leaveCoworkAgent(id, WANG_AI);
    const m = (await li.openMatter(id, { title: "穿透判定", body: "x", via: ai(LI_AI) })).matter;
    await li.postCowork(id, { threadId: m.id, body: "小王看下", mentions: ["策划小王"], via: ai(LI_AI) });
    await wang.postCowork(id, { threadId: m.id, body: "好" });
    await li.patchMatter(id, m.id, { status: "closed", conclusion: "穿透 2 个", via: ai(LI_AI) });
    const line = (await li.messages(m.id)).messages.find((x) => x.closed)!;
    expect(line.receipts!.map((r) => r.party)).toEqual([personParty("策划小王")]);
    expect((await mine(wang, id)).items.map((i) => i.kind)).toEqual(["closed"]);
  });
});
