import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { MessageOrigin, ModelProfile, Session } from "@amo-studio/protocol";
import { saveAccount, type Protector } from "@amo-studio/account";
import { agentParty, RelayClient, RelayStore, startRelayServer, type RelayServer } from "@amo-studio/relay";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { amoToolsFor } from "../../mcp/tools.js";
import { recordRole, roleCard } from "../guide/role.js";
import { sessionsRoutes } from "../sessions/routes.js";
import { tasksRoutes } from "../tasks/routes.js";
import { teamRelayRoutes } from "./routes.js";

// 协作里 AI 怎么参与 (2026-11-24, plans/collab-agent-spec.md), against a relay service on this machine with 事项 (health
// cowork 2): roles and their cards, the tools' 指代 (「事项 1」, #seq, names), cowork_matter / cowork_mark / cowork_retract,
// the patrol waking a 主控 with only what changed (after its turn when it is in one), 让主控现在看一遍, and 待我处理.

const fake: Protector = {
  protect: async (t) => Buffer.from(`enc:${t}`).toString("base64"),
  unprotect: async (d) => Buffer.from(d, "base64").toString().slice(4),
};
const PROFILES: ModelProfile[] = [{ id: "p", label: "P", runtime: "codex", provider: "x", model: "m" }];

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const tempDir = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), `amo-matters-${name}-`));
  cleanups.push(() => removeTempDir(d));
  return d;
};

async function until<T>(read: () => T | Promise<T>, ok: (v: T) => boolean, what = "condition", ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}

async function setup() {
  const relayStore = new RelayStore(":memory:");
  const relay: RelayServer = await startRelayServer({ store: relayStore, filesDir: tempDir("files"), host: "127.0.0.1", port: 0, coworkSweepMs: 100 });
  cleanups.push(() => relayStore.close());
  cleanups.push(() => relay.close());
  const planner = relayStore.register("策划小王", "pw-aaaa");
  const coder = relayStore.register("程序老李", "pw-bbbb");
  const home = tempDir("home");
  const env = { AMO_HOME: home, COMPUTERNAME: "PLANNER-PC" };
  await saveAccount({ server: relay.url, name: "策划小王", key: planner.key }, { env, protector: fake });
  const root = tempDir("data");
  const store = new Store(join(root, "studio.db"));
  const servers = new FakeServers(PROFILES);
  const service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  mkdirSync(join(root, "alpha"));
  const alpha = store.addWorkspace({ path: join(root, "alpha"), name: "alpha" });
  const session = (title: string): Session => {
    const task = store.createTask({ title, workspaceId: alpha.id });
    return store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "p", workspaceId: alpha.id, title, status: "idle", writer: "workbench", runtimeRef: null });
  };
  const told: Array<{ sessionId: string; text: string; origin?: MessageOrigin }> = [];
  service.sessions.inbox.put = async (sessionId: string, text: string, origin?: MessageOrigin) => {
    told.push({ sessionId, text, ...(origin ? { origin } : {}) });
    return { delivered: true, waiting: 0 };
  };
  service.teamLink.start({ env, protector: fake, watchMs: 30 });
  service.teamRelay.pauseMs = { signedOut: 50, failed: 100, wait: 300 };
  service.teamRelay.cowork.pauseMs = { signedOut: 50, failed: 100, wait: 300, held: 100, report: 200 };
  service.pending.patrolMs = 3600_000; // ticked by hand
  service.teamRelay.start();
  service.pending.start();
  if (service.teamRelay.coworkPending) service.teamRelay.coworkPending.waitMs = { person: 300, failed: 100 };
  cleanups.push(async () => {
    service.pending.stop();
    service.teamRelay.stop();
    service.teamLink.stop();
    await servers.close();
    store.close();
  });
  const coderClient = new RelayClient(relay.url, coder.key);
  const tool = async (sessionId: string, name: string, args: Record<string, unknown> = {}) => {
    const t = amoToolsFor(service, { sessionId } as never).find((x) => x.name === name)!;
    const out = await t.run(args);
    return { text: out.content.map((c) => (c.type === "text" ? c.text : "")).join(""), error: !!out.isError };
  };
  const setStatus = (id: string, status: Session["status"]) => service.publish({ type: "session.upserted", session: store.updateSession(id, { status }) });
  await until(() => service.teamLink.login(), (l) => !!l, "the platform's login");
  return { service, store, told, session, coderClient, tool, setStatus };
}

describe("协作里的事项和角色 in Studio (2026-11-24)", () => {
  it("joins as this side's 主控 with its card (a second is refused saying who); roles offers the 事项; an 执行 of one 事项 gets its card and is held to it", async () => {
    const { service, session, coderClient, tool } = await setup();
    const c = await coderClient.createCowork({ title: "穿透", goal: "子弹能穿透 3 个敌人。", members: ["策划小王"] });
    const lead = session("穿透文档");
    const j = await service.teamRelay.cowork.join(lead.id, c.id);
    expect(j).toMatchObject({ role: "lead", matters: true, matter: null });
    const card = service.sessions.roleUpdate(lead.id).lines.join("\n");
    expect(card).toContain("你的角色：主控");
    expect(card).toContain("「策划小王」这一方在协作「穿透」里的**主控**");
    expect(card).toContain("转述之前要核对");
    // R3-14 (a service at COWORK_ATTENTION_VERSION): what it answers for its person goes from their 要你看.
    expect(card).toContain("策划小王 在中转「要你看」里的那一条就跟着消了");
    // amo_whoami gives the card too.
    expect(roleCard(service, lead.id)).toContain("协作「穿透」");
    expect(roleCard(service, lead.id)).toContain("里的角色：主控");

    // A second 主控 of the same side: refused, saying who holds it.
    const other = session("另一个");
    await expect(service.teamRelay.cowork.join(other.id, c.id)).rejects.toThrow(/已经有主控/);

    // 拉进协作's choice: who leads my side, and the 事项 an 执行 may take.
    // 老李 hands it to 小王's side (交给对方): an 执行 works on its own side's 事项 only (2026-11-25).
    const m = (await coderClient.openMatter(c.id, { title: "穿透判定", body: "改碰撞层", side: "策划小王" })).matter;
    const roles = await service.teamRelay.cowork.roles(c.id);
    expect(roles).toMatchObject({ matters: true, lead: { sessionId: lead.id }, openMatters: [{ id: m.id, no: 1, title: "穿透判定" }] });

    // An 执行 of 事项 1 (by 「事项 1」): its card; it reads only its 事项 and may not post in the 群聊.
    const w = await service.teamRelay.cowork.join(other.id, c.id, "写判定", { role: "worker", matter: "事项 1" });
    expect(w).toMatchObject({ role: "worker", matter: { id: m.id, no: 1 } });
    expect(service.sessions.roleUpdate(other.id).lines.join("\n")).toContain("只负责协作「穿透」");
    const read = await tool(other.id, "cowork_read");
    expect(read.text).toContain("角色：执行（事项 1）");
    expect(read.text).toContain("事项 1「穿透判定」");
    const chat = await tool(other.id, "cowork_post", { body: "我在群聊说一句" });
    expect(chat.error).toBe(true);
    // basis confirmed needs when: none of the person's words here yet, so refused; then with what the person said.
    expect((await tool(other.id, "cowork_post", { threadId: "事项 1", body: "已推 abc123。", basis: "confirmed" })).text).toContain("还没有 策划小王 的话");
    service.store.appendItem({ id: `i-${other.id}-said`, sessionId: other.id, createdAt: new Date().toISOString(), type: "user", text: "就按 3 个敌人做", by: { kind: "person" } } as never);
    const inMatter = await tool(other.id, "cowork_post", { threadId: "事项 1", body: "已推 abc123，改了 Bullet.cs。", basis: "confirmed" });
    expect(inMatter).toMatchObject({ error: false });
    expect(inMatter.text).toContain("在事项 1");
    const posted = (await coderClient.coworkFeed(c.id)).messages.find((x) => x.body.includes("abc123"))!;
    expect(posted).toMatchObject({ threadId: m.id, body: "已推 abc123，改了 Bullet.cs。", basis: { kind: "confirmed", person: "策划小王" } });
    expect(typeof (posted.basis as { at?: number } | undefined)?.at).toBe("number");
    expect((await tool(other.id, "cowork_matter", { action: "update", matter: "事项 1", status: "已推送" })).text).toContain("你是执行会话");

    // 改角色: the 执行 becomes nothing new here — the 主控 changes the 事项 instead (by 「事项 N」 and the status's label)…
    // but only its own side's (2026-11-25): 事项 2 is 程序老李's, so it is refused saying so.
    await coderClient.openMatter(c.id, { title: "碰撞层", body: "程序这边的" });
    const upd = await tool(lead.id, "cowork_matter", { action: "update", matter: "事项 2", status: "已推送", note: "执行贴了提交" });
    expect(upd.error).toBe(true);
    expect(upd.text).toContain("这件归 程序老李 那方，在事项里 @ 它");
    expect((await tool(lead.id, "cowork_matter", { action: "open", title: "穿透文档", body: "写穿透规则" })).error).toBe(false);
    const upd2 = await tool(lead.id, "cowork_matter", { action: "update", matter: "事项 3", status: "已推送", note: "执行贴了提交" });
    expect(upd2).toMatchObject({ error: false });
    expect(upd2.text).toContain("→ 已推送");
    expect((await coderClient.cowork(c.id)).cowork.matters!.find((x) => x.no === 3)!.status).toBe("pushed");
  }, 30_000);

  it("the role card goes the role update's way (joined, role changed, after a compaction with the whole card); cowork_board lists the 事项卡; cowork-patrol-<id> wakes this side's 主控 (2026-11-25)", async () => {
    const { service, store, told, session, coderClient, tool } = await setup();
    const c = await coderClient.createCowork({ title: "穿透", goal: "子弹能穿透 3 个敌人。", members: ["策划小王"] });
    const lead = session("穿透文档");
    recordRole(service, lead.id);
    expect(service.sessions.roleUpdate(lead.id).lines).toEqual([]);
    await service.teamRelay.cowork.join(lead.id, c.id);
    // Joined: one line with the whole card, told once.
    const joined = service.sessions.roleUpdate(lead.id);
    expect(joined.lines).toHaveLength(1);
    expect(joined.lines[0]).toContain("你被拉进了协作「穿透」");
    expect(joined.lines[0]).toContain("这一方在协作「穿透」里的**主控**");
    joined.told();
    expect(service.sessions.roleUpdate(lead.id).lines).toEqual([]);
    // Its role changed: the new card.
    const m = (await coderClient.openMatter(c.id, { title: "穿透判定", body: "改碰撞层", side: "策划小王", waitingOn: [] })).matter;
    await service.teamRelay.cowork.setRole({ sessionId: lead.id, coworkId: c.id, role: "worker", matter: "事项 1" });
    const changed = service.sessions.roleUpdate(lead.id);
    expect(changed.lines.join("\n")).toContain("角色改成了「执行（事项 1）」（之前是「主控」）");
    expect(changed.lines.join("\n")).toContain("只负责协作「穿透」");
    changed.told();
    await service.teamRelay.cowork.setRole({ sessionId: lead.id, coworkId: c.id, role: "lead" });
    service.sessions.roleUpdate(lead.id).told();

    // After a compaction: to read the 协作 again, and the whole card it has now (its AMO role and its 协作 role).
    store.appendItem({ id: `i-${lead.id}-compact`, sessionId: lead.id, createdAt: new Date().toISOString(), type: "compaction", state: "completed" } as never);
    const after = service.sessions.roleUpdate(lead.id);
    expect(after.lines.join("\n")).toContain("你的上下文刚被压缩，之前的对话不在了。先用 cowork_read");
    expect(after.lines.join("\n")).toContain("协作「穿透」（cowork:");
    expect(after.lines.join("\n")).toContain("里的角色：主控");
    after.told();
    expect(service.sessions.roleUpdate(lead.id).lines).toEqual([]);

    // cowork_board: the 事项卡 drawn from the 事项, read-only.
    const board = await tool(lead.id, "cowork_board");
    expect(board.text).toContain("事项卡（由事项算出");
    expect(board.text).toContain(`[事项] ${m.id} · 事项 1「穿透判定」· 在做`);
    expect(board.text).toContain("组「策划小王 这一方」");

    // 让我这一方的主控现在看一遍, as the 中转 client asks it.
    const route = teamRelayRoutes(service).find((r) => r.method === "POST" && r.path === "/api/ui/open")!;
    const asked: unknown[] = [];
    const patrol = service.pending.patrol.bind(service.pending);
    service.pending.patrol = async (ids?: unknown) => (asked.push(ids), patrol(ids));
    const out = await route.handle({ params: {}, body: { sessionId: `cowork-patrol-${c.id}` } } as never);
    expect(out).toMatchObject({ sessionId: lead.id, taskId: lead.taskId });
    expect(asked).toEqual([[lead.id]]);
    void told;
    await expect((async () => route.handle({ params: {}, body: { sessionId: "cowork-patrol-t_nope" } } as never))()).rejects.toThrow(/没有这个协作里你这一方的主控会话/);
  }, 30_000);

  it("在我的 Studio 里开这一方的主控 (the 中转 client's cowork-lead-<id>): asks which session, a new task joins as 主控 and is given the 协作", async () => {
    const { service, store, told, coderClient } = await setup();
    const c = await coderClient.createCowork({ title: "穿透", goal: "子弹能穿透 3 个敌人。", members: ["策划小王"] });
    await coderClient.openMatter(c.id, { title: "穿透判定", body: "改碰撞层" });
    const h = await service.teamRelay.cowork.leadAsk(`cowork:${c.id}`);
    expect(h).toMatchObject({ threadId: `lead:${c.id}`, coworkId: c.id, coworkTitle: "穿透", lead: true });
    expect(service.teamRelay.cowork.handoffs()).toHaveLength(1);
    const made = await service.teamRelay.cowork.acceptHandoff({ threadId: h.threadId, newTask: { workspaceId: store.listWorkspaces().find((w) => w.name === "alpha")!.id, profileId: "p" } });
    expect(store.getTask(made.taskId)?.title).toBe("协作：穿透");
    expect(service.teamRelay.cowork.joined().find((j) => j.sessionId === made.sessionId)).toMatchObject({ role: "lead", label: "主控" });
    expect(service.teamRelay.cowork.handoffs()).toEqual([]);
    const first = told.find((t) => t.sessionId === made.sessionId)!;
    expect(first.text).toMatch(/^【协作「穿透」· 策划小王 让你当这一方的主控】/);
    // Its card goes with that message as the role update (the inbox adds it; put is stood in for here).
    expect(service.sessions.roleUpdate(made.sessionId).lines.join("\n")).toContain("你的角色：主控");
    expect(first.text).toContain("子弹能穿透 3 个敌人。");
    expect(first.text).toContain("事项 1「穿透判定」");
    expect(first.origin).toMatchObject({ kind: "cowork", from: "策划小王", cowork: { id: c.id } });
    // A second ask while that side has its 主控: the join says who holds it.
    await service.teamRelay.cowork.leadAsk(c.id);
    const tasks = store.listTasks().length;
    await expect(service.teamRelay.cowork.acceptHandoff({ threadId: `lead:${c.id}`, newTask: { workspaceId: store.listWorkspaces()[0]!.id, profileId: "p" } })).rejects.toThrow(/已经有主控：策划小王 的 AI · 主控/);
    expect(store.listTasks()).toHaveLength(tasks);
  }, 30_000);

  it("通用的选会话 (2026-11-26): a handoff taken by a new session set up like 新会话 — a new task in a topic, or one in a task; what the person wrote goes with the 子会话, not as a turn of its own", async () => {
    const { service, store, told, coderClient } = await setup();
    const alpha = store.listWorkspaces().find((w) => w.name === "alpha")!;
    const topic = store.createTopic({ title: "射速专题", workspaceIds: [alpha.id] });
    const c = await coderClient.createCowork({ title: "穿透", goal: "子弹能穿透 3 个敌人。", members: ["策划小王"] });
    // 开这一方的主控 into a new task in a topic, named by the person, with a word for it.
    const h = await service.teamRelay.cowork.leadAsk(c.id);
    const made = await service.teamRelay.cowork.acceptHandoff({ threadId: h.threadId, start: { workspaceId: alpha.id, topicId: topic.id, taskTitle: "穿透主控", session: { profileId: "p", title: "穿透 · 我的主控", text: "先看碰撞层" } } });
    expect(store.getTask(made.taskId)).toMatchObject({ title: "穿透主控", topicId: topic.id, workspaceId: alpha.id });
    expect(store.getSession(made.sessionId)?.title).toBe("穿透 · 我的主控");
    expect(service.teamRelay.cowork.joined().find((j) => j.sessionId === made.sessionId)).toMatchObject({ role: "lead", label: "穿透 · 我的主控" });
    const first = told.filter((t) => t.sessionId === made.sessionId);
    expect(first).toHaveLength(1);
    expect(first[0]!.text).toContain("策划小王 另外交代：先看碰撞层");
    expect(first[0]!.text).toContain("子弹能穿透 3 个敌人。");
    // 转到我的会话 into a new session of that task, no name: named after the 子会话.
    const asked = await coderClient.askCowork(c.id, { to: "策划小王", title: "穿透几层", body: "3 层够吗？" });
    await service.teamRelay.cowork.handoff(asked.thread!.id);
    const into = await service.teamRelay.cowork.acceptHandoff({ threadId: asked.thread!.id, start: { taskId: made.taskId, session: { profileId: "p" } } });
    expect(into.taskId).toBe(made.taskId);
    expect(into.sessionId).not.toBe(made.sessionId);
    expect(store.getSession(into.sessionId)?.title).toBe("穿透几层");
    expect(told.find((t) => t.sessionId === into.sessionId)!.text).toContain("3 层够吗？");
    await expect(service.teamRelay.cowork.acceptHandoff({ threadId: asked.thread!.id, start: { taskId: "task-nope", session: { profileId: "p" } } })).rejects.toThrow(/这个任务不在了或已归档/);
  }, 30_000);

  it("cowork_matter opens one waiting on 「程序老李 的主控」; cowork_post answers by #seq and marks it handled; cowork_mark; cowork_retract before seen; close writes 已定的事", async () => {
    const { service, session, coderClient, tool } = await setup();
    const c = await coderClient.createCowork({ title: "射速", members: ["策划小王"] });
    const lead = session("射速文档");
    const j = await service.teamRelay.cowork.join(lead.id, c.id);
    const coderMark = "studio:CODER:s-1";
    await coderClient.joinCoworkAgent(c.id, coderMark, "射速代码");

    const opened = await tool(lead.id, "cowork_matter", { action: "open", title: "射速上限", body: "上限放配置表？", waitingOn: ["程序老李的主控"] });
    expect(opened.text).toContain("开了事项 1「射速上限」");
    const m = (await coderClient.cowork(c.id)).cowork.matters!.find((x) => x.no === 1)!;
    expect(m.waitingOn).toEqual([agentParty(coderMark)]);

    // The coder's AI answers in it, @-ing the planner's 主控; the planner's 主控 answers by 「#seq」, which marks it 处理了.
    const asked = await coderClient.postCowork(c.id, { kind: "text", threadId: m.id, body: "放 config/rate.json 行吗？", agentMentions: [j.mark], via: { kind: "ai", client: "AMO Studio", conv: coderMark } });
    const seq = asked.message!.seq;
    const before = await service.teamRelay.cowork.agentPending(service.teamRelay.cowork.relayLogin().client, c.id, j.mark);
    expect(before.some((i) => i.seq === seq)).toBe(true);
    const answer = await tool(lead.id, "cowork_post", { threadId: "事项 1", body: "行。", replyTo: `#${seq}` });
    expect(answer.text).toContain(`#${seq} 标成了处理了`);
    const after = await service.teamRelay.cowork.agentPending(service.teamRelay.cowork.relayLogin().client, c.id, j.mark);
    expect(after.some((i) => i.seq === seq)).toBe(false);

    // A message nobody saw yet: rewritten, then withdrawn. Unknown names are refused with who is there.
    const mine = (await tool(lead.id, "cowork_post", { threadId: "事项 1", body: "草稿一句" })).text;
    const mySeq = Number(/#(\d+)/.exec(mine)![1]);
    expect((await tool(lead.id, "cowork_retract", { seq: mySeq, body: "改过的一句" })).text).toContain("改好了");
    expect((await tool(lead.id, "cowork_retract", { seq: mySeq })).text).toContain("撤回了");
    const nobody = await tool(lead.id, "cowork_post", { body: "hi", agentMentions: ["不存在的人"] });
    expect(nobody.error).toBe(true);
    expect(nobody.text).toContain("找不到「不存在的人」");

    // cowork_mark by 事项; close writes the conclusion into 已定的事.
    expect((await tool(lead.id, "cowork_mark", { matter: "事项 1" })).error).toBe(false);
    const closed = await tool(lead.id, "cowork_matter", { action: "close", matter: "事项 1", conclusion: "上限放 config/rate.json" });
    expect(closed.text).toContain("关掉了");
    const read = await tool(lead.id, "cowork_read");
    expect(read.text).toContain("上限放 config/rate.json");
    expect(read.text).toContain("角色：主控");
  }, 30_000);

  it("session_start with matter and no title names the 执行 after its 事项, in Studio and in the 协作 (2026-11-25 real-model run)", async () => {
    const { service, session, coderClient, tool, store } = await setup();
    const c = await coderClient.createCowork({ title: "射速", members: ["策划小王"] });
    const lead = session("射速主控");
    await service.teamRelay.cowork.join(lead.id, c.id);
    await tool(lead.id, "cowork_matter", { action: "open", title: "读配置表", body: "从 config/rate.json 读上限" });
    const out = await tool(lead.id, "session_start", { text: "按事项 1 做：从 config/rate.json 读 maxRate。", matter: "事项 1" });
    expect(out.error).toBe(false);
    const id = JSON.parse(out.text).sessionId as string;
    await until(() => store.getSession(id)?.title, (t) => t === "事项 1「读配置表」", "the 执行's name");
    const agent = await until(async () => (await coderClient.cowork(c.id)).cowork.agents.find((a) => a.mark.endsWith(id)), (a) => !!a, "the 执行 in the 协作");
    expect(agent!.name).toContain("事项 1「读配置表」");
  }, 30_000);

  // 2026-11-26 (plans/cowork.md「11-26 定」a): it opened a 「等人确认」 事项 waiting on them (2026-11-25), which kept pinging dhy
  // in 中转 while he had answered his 主控 in Studio. Now: the question card in the session, its answer recorded in the 协作.
  it("cowork_ask to the AI's own person (a 闸门) is the question card in the session, not a 事项; the answer is recorded in the 协作 (口径 → 已定的事)", async () => {
    const { service, session, coderClient, tool } = await setup();
    const c = await coderClient.createCowork({ title: "射速", members: ["策划小王"] });
    const lead = session("射速口径");
    await service.teamRelay.cowork.join(lead.id, c.id);
    await tool(lead.id, "cowork_matter", { action: "open", title: "射速上限", body: "程序提议把上限改成 120" });
    const asked = await tool(lead.id, "cowork_ask", { to: "策划小王", gate: "rules", matter: "事项 1", title: "等策划小王确认：上限从 60 改成 120", body: "程序那边提议把 maxRate 上限从 60 改成 120。", questions: [{ text: "改不改？", options: ["改", "不改"] }] });
    expect(asked.error).toBe(false);
    expect(asked.text).toContain("在这个 Studio 会话里给 策划小王 弹出了确认卡片");
    expect(asked.text).toContain("记回协作的事项 1");
    // No new 事项, nothing in their 要你看; the 事项 it is about says it waits on the person himself (2026-11-26).
    expect((await coderClient.cowork(c.id)).cowork.matters!.map((x) => [x.no, x.kind, x.status, x.waitingWhy?.reason])).toEqual([[1, "work", "confirm", "studio"]]);
    const me = service.teamRelay.cowork.relayLogin().client;
    expect((await me.coworkPending({ coworkId: c.id })).lists.flatMap((l) => l.items)).toEqual([]);
    const open = service.collab.decisions({ state: "open" });
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ sessionId: lead.id, options: ["确认", "不确认"], cowork: { coworkId: c.id, coworkTitle: "射速", gate: "rules", gateLabel: "改已定的玩法口径", title: "等策划小王确认：上限从 60 改成 120", matterNo: 1 } });
    // One card (2026-11-26): the gate's own question first, the one asked with it after.
    expect(open[0]!.question).toContain("2. 改不改？（改 / 不改）");
    expect(open[0]!.questions!.map((q) => [q.text, q.options])).toEqual([["等策划小王确认：上限从 60 改成 120", ["确认", "不确认"]], ["改不改？", ["改", "不改"]]]);
    expect(open[0]!.questions![0]!.detail).toBe("程序那边提议把 maxRate 上限从 60 改成 120。");
    // Asked again while it waits: not a second card.
    expect((await tool(lead.id, "cowork_ask", { to: "策划小王", gate: "rules", matter: "事项 1", title: "等策划小王确认：上限从 60 改成 120", body: "再问一次" })).text).toContain("已经在等");
    expect(service.collab.decisions({ state: "open" })).toHaveLength(1);
    // Answered on the card: into the 事项 as the AI, confirmed by the person, with the gate; the 口径 into 已定的事.
    service.collab.answerDecision(open[0]!.id, "确认");
    const record = await until(async () => (await coderClient.messages(open[0]!.cowork!.matterId!)).messages.find((x) => x.gate), (x) => !!x, "the answer in the 协作");
    expect(record).toMatchObject({ gate: "rules", basis: { kind: "confirmed", person: "策划小王" }, via: { kind: "ai" } });
    expect(record!.body).toMatch(/^策划小王 在 Studio 会话里确认了：等策划小王确认：上限从 60 改成 120（改已定的玩法口径，\d\d-\d\d \d\d:\d\d）\n原话：确认$/);
    expect((await coderClient.coworkEvents(c.id)).filter((e) => e.kind === "decision").map((e) => e.text)).toEqual([record!.body.split("\n")[0]]);
    await until(() => service.collab.decisions({ state: "answered" })[0]?.cowork?.recordedSeq, (s) => s === record!.seq, "recordedSeq kept");
    // 不确认 is recorded without the gate.
    await tool(lead.id, "cowork_ask", { to: "策划小王", gate: "release", title: "等策划小王确认：发测试包", body: "发吗" });
    const rel = service.collab.decisions({ state: "open" })[0]!;
    expect(rel.cowork).toMatchObject({ gate: "release", matterId: null });
    service.collab.answerDecision(rel.id, "不确认");
    const no = await until(async () => (await coderClient.coworkFeed(c.id)).messages.find((x) => x.body.includes("没确认：等策划小王确认：发测试包")), (x) => !!x, "the refusal in the 群聊");
    expect(no!.gate).toBeUndefined();
    expect(no!.threadId).toBe(c.id);
    // Someone else is still asked the old way (a 子会话 is a 等人确认 事项 there too).
    const other = await tool(lead.id, "cowork_ask", { to: "程序老李", gate: "master", title: "等程序老李确认：合进 master", body: "要合吗？" });
    expect(other.error).toBe(false);
    expect((await coderClient.cowork(c.id)).cowork.matters!.find((x) => x.no === 2)).toMatchObject({ status: "confirm", waitingOn: ["person:程序老李"] });
    // With matter, that 事项 hangs on the one it is about (2026-11-26, c: a line on its card).
    const m1 = (await coderClient.cowork(c.id)).cowork.matters!.find((x) => x.no === 1)!;
    expect((await tool(lead.id, "cowork_ask", { to: "程序老李", gate: "others", matter: "事项 1", title: "等程序老李确认：动背包的存档格式", body: "可以动吗？" })).error).toBe(false);
    expect((await coderClient.cowork(c.id)).cowork.matters!.find((x) => x.no === 3)).toMatchObject({ status: "confirm", about: m1.id });
  }, 30_000);

  it("cowork_ask asks anyone (2026-11-26): my person, no gate, several questions — one card, the 事项 waits on them, each answer recorded; the other side's — a card in 中转", async () => {
    const { service, session, coderClient, tool } = await setup();
    const c = await coderClient.createCowork({ title: "受击", members: ["策划小王"] });
    const lead = session("受击口径");
    await service.teamRelay.cowork.join(lead.id, c.id, undefined, { role: "lead" });
    await tool(lead.id, "cowork_matter", { action: "open", title: "受击特效", body: "特效怎么播" });
    // A gate that is not one is refused with why; no title and no questions too.
    expect((await tool(lead.id, "cowork_ask", { to: "策划小王", gate: "随便", title: "x" })).error).toBe(true);
    expect((await tool(lead.id, "cowork_ask", { to: "策划小王" })).error).toBe(true);
    const asked = await tool(lead.id, "cowork_ask", {
      to: "策划小王",
      matter: "事项 1",
      title: "受击特效两件事",
      body: "现在每帧都播",
      questions: [
        { text: "连续受击时特效叠不叠", options: ["叠", "只播一次"], recommend: "只播一次", ifNoAnswer: "按只播一次做", detail: "叠的话很花" },
        { text: "颜色用哪套", options: ["红", "白"] },
      ],
    });
    expect(asked.error).toBe(false);
    expect(asked.text).toContain("弹出了问题卡片（提问「受击特效两件事」，2 个问题");
    expect(asked.text).toContain("事项 1 显示在等 策划小王");
    const d = service.collab.decisions({ state: "open" })[0]!;
    expect(d.cowork).toMatchObject({ gate: null, gateLabel: "提问", title: "受击特效两件事", matterNo: 1 });
    expect(d.questions).toEqual([
      { text: "连续受击时特效叠不叠", options: ["叠", "只播一次"], recommend: "只播一次", ifNoAnswer: "按只播一次做", detail: "现在每帧都播\n\n叠的话很花" },
      { text: "颜色用哪套", options: ["红", "白"] },
    ]);
    // The 事项 says it waits on the person himself (asked in Studio), and nothing is in his 要你看 in 中转.
    const m1 = () => coderClient.cowork(c.id).then((r) => r.cowork.matters!.find((x) => x.no === 1)!);
    expect(await m1()).toMatchObject({ status: "confirm", waitingOn: ["person:策划小王"], waitingWhy: { reason: "studio" } });
    const me = service.teamRelay.cowork.relayLogin().client;
    expect((await me.coworkPending({ coworkId: c.id })).lists.flatMap((l) => l.items)).toEqual([]);
    // Every question must be answered; then each answer is recorded after its question, confirmed, no gate, and the wait goes.
    expect(() => service.collab.answerDecision(d.id, undefined, ["只播一次", ""])).toThrow(/第 2 个/);
    const answered = service.collab.answerDecision(d.id, undefined, ["只播一次", "红"]);
    expect(answered).toMatchObject({ answers: ["只播一次", "红"], answer: "1. 连续受击时特效叠不叠：只播一次\n2. 颜色用哪套：红" });
    const record = await until(async () => (await coderClient.messages(d.cowork!.matterId!)).messages.find((x) => x.basis?.kind === "confirmed"), (x) => !!x, "the answers in the 事项");
    expect(record!.gate).toBeUndefined();
    expect(record!.body).toMatch(/^策划小王 在 Studio 会话里回答了：受击特效两件事（提问，\d\d-\d\d \d\d:\d\d）\n1\. 连续受击时特效叠不叠 → 只播一次\n2\. 颜色用哪套 → 红$/);
    await until(m1, (m) => !m.waitingOn.includes("person:策划小王"), "the wait off");
    // The other side's person, no gate: a plain question card in 中转 (closes by itself once answered); he has a 主控 here,
    // so the AI is told that is whom to ask next time.
    await coderClient.joinCoworkAgent(c.id, "studio:d_li00000000000000000000000:s-lead", "战斗代码", { role: "lead" });
    const other = await tool(lead.id, "cowork_ask", { to: "程序老李", matter: "事项 1", questions: [{ text: "特效挂在哪个骨骼", options: ["胸口", "头顶"], recommend: "胸口" }] });
    expect(other.error).toBe(false);
    expect(other.text).toContain("他答完这几个问题，这件会自己关上");
    expect(other.text).toContain("程序老李 在这个协作里有自己的主控");
    const q = (await coderClient.cowork(c.id)).cowork.matters!.find((x) => x.no === 2)!;
    expect(q).toMatchObject({ kind: "work", gate: null, title: "特效挂在哪个骨骼", status: "confirm", waitingOn: ["person:程序老李"] });
    expect((await coderClient.messages(q.id)).messages[0]!.questions![0]).toMatchObject({ text: "特效挂在哪个骨骼", recommend: "胸口" });
  }, 30_000);

  it("问题卡片收得掉 (2026-11-27): my person 不答了 — recorded in the 事项, the wait off; the AI takes back or changes its card (dec-…) and its question in 中转 (「事项 N」); answered, it cannot", async () => {
    const { service, session, coderClient, tool, told } = await setup();
    const c = await coderClient.createCowork({ title: "受击", members: ["策划小王"] });
    const lead = session("受击口径");
    await service.teamRelay.cowork.join(lead.id, c.id, undefined, { role: "lead" });
    await tool(lead.id, "cowork_matter", { action: "open", title: "受击特效", body: "特效怎么播" });
    const m1 = () => coderClient.cowork(c.id).then((r) => r.cowork.matters!.find((x) => x.no === 1)!);
    const ask = (title: string) => tool(lead.id, "cowork_ask", { to: "策划小王", matter: "事项 1", title, questions: [{ text: "叠不叠", options: ["叠", "只播一次"] }, { text: "颜色", options: ["红", "白"] }] });

    // 不答了 with a reason: the AI is told 「我没答：原因」, the 事项 gets 「没答」 as his word, and stops waiting on him.
    await ask("受击特效两件事");
    const d = service.collab.decisions({ state: "open" })[0]!;
    const declined = service.collab.declineDecision(d.id, "过时了，已经换方案");
    expect(declined).toMatchObject({ state: "declined", declineReason: "过时了，已经换方案" });
    await until(() => told.filter((t) => t.sessionId === lead.id && t.text.includes("我没答：过时了，已经换方案")), (x) => x.length === 1, "the decline in the conversation");
    const rec = await until(async () => (await coderClient.messages(d.cowork!.matterId!)).messages.find((x) => x.body.includes("没答")), (x) => !!x, "the decline in the 事项");
    expect(rec!.body).toMatch(/^策划小王 在 Studio 会话里没答：受击特效两件事（提问，\d\d-\d\d \d\d:\d\d）\n原因：过时了，已经换方案$/);
    await until(m1, (m) => !m.waitingOn.includes("person:策划小王"), "the wait off");
    // Declined: neither taken back nor changed — ask again.
    expect((await tool(lead.id, "cowork_ask", { withdraw: d.id })).text).toContain("再问一张");

    // 改: in place, 改过, the gate and the 事项 kept.
    await ask("受击特效");
    const d2 = service.collab.decisions({ state: "open" })[0]!;
    const edited = await tool(lead.id, "cowork_ask", { edit: d2.id, title: "受击特效只剩一件", questions: [{ text: "叠不叠", options: ["叠", "最多 3 层"] }] });
    expect(edited.error).toBe(false);
    expect(edited.text).toContain("显示「改过」");
    const after = service.collab.decisions({ state: "open" })[0]!;
    expect(after).toMatchObject({ id: d2.id, editedAt: expect.any(String), questions: [{ text: "叠不叠", options: ["叠", "最多 3 层"] }], cowork: { title: "受击特效只剩一件", matterNo: 1 } });
    // 撤回: off his screen, the 事项 stops waiting on him with a line.
    await until(m1, (m) => m.waitingOn.includes("person:策划小王"), "the wait on him again");
    const back = await tool(lead.id, "cowork_ask", { withdraw: d2.id });
    expect(back.text).toContain("撤回了给 策划小王 的卡片");
    expect(service.collab.decisions({ state: "open" })).toEqual([]);
    await until(m1, (m) => !m.waitingOn.includes("person:策划小王"), "the wait off after 撤回");
    expect((await coderClient.messages(d2.cowork!.matterId!)).messages.at(-1)!.body).toBe("撤回了在 Studio 里问 策划小王 的问题「受击特效只剩一件」");

    // The other side's person in 中转: changed (「事项 N」), then taken back; once answered it cannot be.
    const asked = await tool(lead.id, "cowork_ask", { to: "程序老李", matter: "事项 1", questions: [{ text: "挂哪个骨骼", options: ["胸口", "头顶"] }] });
    expect(asked.error).toBe(false);
    const q = (await coderClient.cowork(c.id)).cowork.matters!.find((x) => x.no === 2)!;
    expect((await tool(lead.id, "cowork_ask", { edit: "事项 2", questions: [{ text: "挂哪个骨骼", options: ["胸口", "头顶", "脚下"] }] })).text).toContain("改好了事项 2");
    expect((await coderClient.messages(q.id)).messages[0]).toMatchObject({ editedAt: expect.any(Number), questions: [{ id: "q1", options: ["胸口", "头顶", "脚下"] }] });
    expect((await tool(lead.id, "cowork_ask", { withdraw: "事项 2" })).text).toContain("撤回了事项 2");
    expect((await coderClient.cowork(c.id)).cowork.matters!.find((x) => x.no === 2)).toMatchObject({ status: "closed" });
    const again = await tool(lead.id, "cowork_ask", { withdraw: "事项 2" });
    expect(again).toMatchObject({ error: true });
    expect(again.text).toContain("再问一次");
  }, 30_000);

  it("the patrol wakes a 主控 with only what changed, after its turn when it is in one; 让主控现在看一遍 wakes with all; 待我处理 has the person's and the 主控's groups", async () => {
    const { service, session, coderClient, told, setStatus } = await setup();
    const c = await coderClient.createCowork({ title: "背包", members: ["策划小王"] });
    const lead = session("背包文档");
    const j = await service.teamRelay.cowork.join(lead.id, c.id);
    const m = (await coderClient.openMatter(c.id, { title: "图标尺寸", body: "64 还是 128？", waitingOn: [agentParty(j.mark)] })).matter;

    // In a turn: nothing goes in; once it is over, the wake does.
    setStatus(lead.id, "running");
    await service.pending.tick();
    expect(told.filter((t) => t.sessionId === lead.id && t.text.includes("待你处理"))).toHaveLength(0);
    setStatus(lead.id, "idle");
    const woke = await until(() => told.filter((t) => t.sessionId === lead.id && t.text.includes("【协作 · 待你处理】")), (x) => x.length === 1, "the wake after the turn");
    expect(woke[0]!.text).toContain("为什么现在叫你：巡检");
    expect(woke[0]!.text).toContain(`事项 ${m.no}「图标尺寸」`);
    expect(woke[0]!.text).toContain("在等 你");
    expect(woke[0]!.text).toContain("这一轮结束前");
    expect(woke[0]!.origin).toMatchObject({ kind: "cowork", cowork: { id: c.id } });

    // Nothing new: the next patrol wakes nobody.
    await service.pending.tick();
    expect(told.filter((t) => t.text.includes("【协作 · 待你处理】"))).toHaveLength(1);

    // 让主控现在看一遍: the whole list again.
    const r = await service.pending.patrol([lead.id]);
    expect(r.woke).toEqual([lead.id]);
    const again = told.filter((t) => t.text.includes("【协作 · 待你处理】"));
    expect(again).toHaveLength(2);
    expect(again[1]!.text).toContain("让你现在看一遍");

    // 待我处理: the 主控's group (for its session) and, after an @ of the person, theirs.
    await coderClient.postCowork(c.id, { kind: "text", body: "@策划小王 看下图标", mentions: ["策划小王"] });
    await service.pending.tick();
    const snap = await until(() => service.pending.snapshot(), (s) => s.mine > 0, "the person's group");
    const leadGroup = snap.groups.find((g) => g.for.kind === "session")!;
    expect(leadGroup).toMatchObject({ source: "cowork", title: "协作「背包」", for: { sessionId: lead.id } });
    expect(leadGroup.items.find((i) => i.kind === "waiting")).toMatchObject({ matter: { no: 1 }, open: { kind: "session", sessionId: lead.id } });
    const mineGroup = snap.groups.find((g) => g.for.kind === "person")!;
    expect(mineGroup.items[0]).toMatchObject({ kind: "mention", open: { kind: "relay", target: `cowork:${c.id}` } });
    // Marked 处理了 from Studio: gone.
    const marked = await service.pending.mark({ group: mineGroup.id, keys: [mineGroup.items[0]!.key], mark: "handled" });
    expect(marked.mine).toBe(0);
    // The session's 协作 line counts its 待我处理.
    expect(service.teamRelay.cowork.joined().find((x) => x.sessionId === lead.id)!.pending).toBe(leadGroup.items.length);
  }, 30_000);

  it("a wake held for the end of a turn reads the list again first: what the 主控 dealt with in that turn does not wake it (2026-11-25 real-model run)", async () => {
    const { service, session, coderClient, told, setStatus } = await setup();
    const c = await coderClient.createCowork({ title: "背包", members: ["策划小王"] });
    const lead = session("背包文档");
    const j = await service.teamRelay.cowork.join(lead.id, c.id);
    const m = (await coderClient.openMatter(c.id, { title: "图标尺寸", body: "64 还是 128？", waitingOn: [agentParty(j.mark)] })).matter;
    const wakes = () => told.filter((t) => t.sessionId === lead.id && t.text.includes("【协作 · 待你处理】"));
    // The patrol notes it while the 主控 is in a turn; in that turn it is settled.
    setStatus(lead.id, "running");
    await service.pending.tick();
    expect(wakes()).toHaveLength(0);
    await coderClient.patchMatter(c.id, m.id, { conclusion: "图标 128" });
    setStatus(lead.id, "idle");
    // What it is woken for now is the other side's 「事项 1 关了」 (2026-11-25), not the 等你 it no longer is.
    await expect.poll(() => wakes().length, { timeout: 5_000 }).toBe(1);
    expect(wakes()[0]!.text).toContain("关了：事项 1「图标尺寸」关了：图标 128");
    expect(wakes()[0]!.text).not.toContain("在等 你");
  }, 30_000);

  it("v6 之后定的 (2026-11-25): close goes into 已定的事 only with decided; a gate to my person lists the inferred answers they have not seen", async () => {
    const { service, session, coderClient, tool } = await setup();
    const c = await coderClient.createCowork({ title: "射速", members: ["策划小王"] });
    const lead = session("射速文档");
    await service.teamRelay.cowork.join(lead.id, c.id);
    // A 口径 closed with decided: into 已定的事; a piece of work: stays in its 事项.
    await tool(lead.id, "cowork_matter", { action: "open", title: "射速口径", body: "1–60，默认 10" });
    const rule = await tool(lead.id, "cowork_matter", { action: "close", matter: "事项 1", conclusion: "maxRate 1–60，默认 10", decided: true });
    expect(rule.text).toContain("记进了已定的事");
    await tool(lead.id, "cowork_matter", { action: "open", title: "写文档", body: "把口径写进文档" });
    const work = await tool(lead.id, "cowork_matter", { action: "close", matter: "事项 2", conclusion: "文档写好了" });
    expect(work.text).toContain("留在事项里");
    expect(work.text).toContain("对方的主控和人会收到「事项 2 关了」");
    const decided = (await tool(lead.id, "cowork_read")).text.split("## 已定的事")[1]!.split("\n## ")[0]!;
    expect(decided).toContain("maxRate 1–60");
    expect(decided).not.toContain("文档写好了");
    // An answer of my own judgement in the other side's 事项: no 知会 to my person any more (2026-11-26, b); the merge gate's
    // card lists it — this side's inferred answers since its last word on the merge gate.
    const q = (await coderClient.openMatter(c.id, { title: "冰冻挡不挡", body: "冰冻的敌人挡不挡？" })).matter;
    expect((await tool(lead.id, "cowork_post", { threadId: `事项 ${q.no}`, body: "我看挡", basis: "inferred" })).error).toBe(false);
    const answer = (await coderClient.coworkFeed(c.id)).messages.find((x) => x.body === "我看挡")!;
    expect(answer.notice).toBeUndefined();
    const me = service.teamRelay.cowork.relayLogin().client;
    expect((await me.coworkPending({ coworkId: c.id })).lists.flatMap((l) => l.items)).toEqual([]);
    const ask = await tool(lead.id, "cowork_ask", { to: "策划小王", gate: "合 master", title: "等策划小王确认：合 master", body: "feature/fire-rate 合进 master" });
    expect(ask.error).toBe(false);
    expect(ask.text).toContain("卡片里列了这条分支上 1 条推断回答");
    const card = service.collab.decisions({ state: "open" })[0]!;
    // 「合 master」 read as the master gate.
    expect(card.cowork).toMatchObject({ gate: "master", matterId: null });
    expect(card.question).toContain("协作开始以来）我们这边的 AI 替你推断着回答对方的 1 条");
    expect(card.question).toContain(`#${answer.seq}（事项 ${q.no}） 我看挡`);
    // The person says it in the conversation instead of on the card: the AI records it with the gate, the card goes away.
    service.store.appendItem({ id: `i-${lead.id}-merge`, sessionId: lead.id, createdAt: new Date().toISOString(), type: "user", text: "合并 master", by: { kind: "person" } } as never);
    const said = await tool(lead.id, "cowork_post", { body: "策划小王 在 Studio 会话里确认了：合进 master\n原话：合并 master", gate: "master", basis: "confirmed" });
    expect(said.error).toBe(false);
    expect(said.text).toContain("会话里的确认卡片收起了");
    expect(service.collab.decisions({ state: "open" })).toEqual([]);
    expect(service.store.getDecision(card.id)!.state).toBe("withdrawn");
    expect((await coderClient.coworkFeed(c.id)).messages.find((x) => x.gate === "master")).toMatchObject({ basis: { kind: "confirmed", person: "策划小王" } });
    // A gate needs the person's word.
    expect((await tool(lead.id, "cowork_post", { body: "合吧", gate: "master", basis: "inferred" })).text).toContain("要带 basis confirmed");
    // The next merge gate lists only what came after that word.
    await tool(lead.id, "cowork_post", { threadId: `事项 ${q.no}`, body: "我看冰冻也算", basis: "inferred" });
    await tool(lead.id, "cowork_ask", { to: "策划小王", gate: "master", title: "等策划小王确认：再合一次", body: "第二批" });
    const next = service.collab.decisions({ state: "open" })[0]!;
    expect(next.question).toContain("上次合 master 之后）我们这边的 AI 替你推断着回答对方的 1 条");
    expect(next.question).toContain("我看冰冻也算");
    expect(next.question).not.toContain("我看挡");
  }, 30_000);

  // 2026-11-26 (plans/cowork.md 「gemini优化」第 6 条): a 「等人确认」 for one's own person (opened before, or on an older service)
  // closed after the person said it in Studio read 「在 X 手里，等回复」, and 事项 depending on it still listed it.
  it("closing a 「等人确认」 for my own person records their word in the session; its 子会话 state is not shown; a closed dependency is met", async () => {
    const { service, session, coderClient, tool } = await setup();
    const c = await coderClient.createCowork({ title: "射速", members: ["策划小王"] });
    const lead = session("射速文档");
    const j = await service.teamRelay.cowork.join(lead.id, c.id);
    const me = service.teamRelay.cowork.relayLogin().client;
    const gate = (await me.openMatter(c.id, { title: "等策划小王确认：合进 master", body: "合吗", kind: "confirm", gate: "master", waitingOn: ["person:策划小王"], via: { kind: "ai", client: "AMO Studio", conv: j.mark } })).matter;
    await tool(lead.id, "cowork_matter", { action: "open", title: "发测试包", body: "合完再发", dependsOn: [`事项 ${gate.no}`] });
    expect((await tool(lead.id, "cowork_read")).text).toContain(`依赖 事项 ${gate.no}`);
    service.store.appendItem({ id: `i-${lead.id}-merge`, sessionId: lead.id, createdAt: new Date().toISOString(), type: "user", text: "合并master，照常发测试包", by: { kind: "person" } } as never);
    const closed = await tool(lead.id, "cowork_matter", { action: "close", matter: `事项 ${gate.no}`, conclusion: "合了 abc1234" });
    expect(closed.error).toBe(false);
    const said = (await coderClient.messages(gate.id)).messages.find((x) => x.gate === "master")!;
    expect(said.body).toContain("策划小王 在 Studio 会话里确认了：等策划小王确认：合进 master");
    expect(said.body).toContain("原话：合并master，照常发测试包");
    expect(said.basis).toMatchObject({ kind: "confirmed", person: "策划小王" });
    const read = await tool(lead.id, "cowork_read", { threadId: `事项 ${gate.no}` });
    expect(read.text).not.toContain("等回复");
    const all = (await tool(lead.id, "cowork_read")).text;
    expect(all).toMatch(/事项 2「发测试包」[^\n]*负责方 策划小王 · threadId/);
    expect(all).not.toContain(`依赖 事项 ${gate.no}`);
  }, 30_000);

  it("事项归做的那一方 (2026-11-25 evening): cowork_matter open on the other side hands it over; session_start may not staff another side's 事项", async () => {
    const { service, session, coderClient, tool } = await setup();
    const c = await coderClient.createCowork({ title: "射速", members: ["策划小王"] });
    const lead = session("射速文档");
    await service.teamRelay.cowork.join(lead.id, c.id);
    await coderClient.joinCoworkAgent(c.id, "studio:d_li00000000000000000000000:s-lead", "战斗代码", { role: "lead" });
    const handed = await tool(lead.id, "cowork_matter", { action: "open", title: "上限读配置", body: "程序这边做", side: "程序老李" });
    expect(handed.error).toBe(false);
    expect(handed.text).toContain("交给 程序老李 那方");
    const m = (await coderClient.cowork(c.id)).cowork.matters!.find((x) => x.title === "上限读配置")!;
    expect(m).toMatchObject({ side: "程序老李", from: "策划小王", waitingOn: [agentParty("studio:d_li00000000000000000000000:s-lead")] });
    // Not ours to staff, nor to close.
    await expect(service.teamRelay.cowork.workerPlan(lead.id, `事项 ${m.no}`)).rejects.toThrow(/执行由那方的主控开/);
    const close = await tool(lead.id, "cowork_matter", { action: "close", matter: `事项 ${m.no}`, conclusion: "做完了" });
    expect(close.error).toBe(true);
    expect(close.text).toContain("这件归 程序老李 那方");
    // Our own side's: staffed as before.
    await tool(lead.id, "cowork_matter", { action: "open", title: "写文档", body: "把口径写进文档" });
    expect((await service.teamRelay.cowork.workerPlan(lead.id, "事项 2")).matter.no).toBe(2);
    // The cards say so.
    expect(roleCard(service, lead.id)).toContain("**交给对方**的事项");
  }, 30_000);

  it("the patrol wakes an 执行 here for a reply to it or an @ of it only — not for the two 主控's back and forth (2026-11-25 evening: #37)", async () => {
    const { service, session, coderClient, tool, told } = await setup();
    const c = await coderClient.createCowork({ title: "射速", members: ["策划小王"] });
    const lead = session("射速文档");
    const j = await service.teamRelay.cowork.join(lead.id, c.id);
    const LI = "studio:d_li00000000000000000000000:s-lead";
    await coderClient.joinCoworkAgent(c.id, LI, "战斗代码", { role: "lead" });
    const via = { kind: "ai" as const, client: "AMO Studio", conv: LI };
    await tool(lead.id, "cowork_matter", { action: "open", title: "射速表", body: "写射速表" });
    const worker = session("写表");
    const w = await service.teamRelay.cowork.join(worker.id, c.id, "写表", { role: "worker", matter: "事项 1" });
    const m = (await coderClient.cowork(c.id)).cowork.matters!.find((x) => x.no === 1)!;
    const wakes = () => told.filter((t) => t.sessionId === worker.id && t.text.includes("【协作 · 待你处理】"));
    // The 执行 asks 老李's 主控 in its 事项.
    expect((await tool(worker.id, "cowork_post", { threadId: "事项 1", body: "上限按多少写？", agentMentions: [LI] })).error).toBe(false);
    const asked = (await coderClient.messages(m.id)).messages.find((x) => x.body === "上限按多少写？")!;
    // The two 主控 talk in it: no wake for the 执行.
    const q = (await coderClient.postCowork(c.id, { kind: "text", threadId: m.id, body: "上限你们定的是 60？", agentMentions: [j.mark], via })).message!;
    expect((await tool(lead.id, "cowork_post", { threadId: "事项 1", body: "是 60，照已定的事写", replyTo: q.seq, agentMentions: [LI] })).error).toBe(false);
    await service.pending.tick();
    expect(wakes().map((x) => x.text)).toEqual([]);
    // 老李's 主控 answers the 执行: the patrol wakes it with the answer, and its own end-of-turn line.
    await coderClient.postCowork(c.id, { kind: "text", threadId: m.id, body: "按 60 写", replyTo: asked.seq, via });
    await service.pending.tick();
    await until(() => wakes(), (x) => x.length === 1, "the 执行 woken for the reply");
    expect(wakes()[0]!.text).toContain("回你");
    expect(wakes()[0]!.text).toContain("按 60 写");
    expect(wakes()[0]!.text).toContain("最后的回复会自动交给主控");
    expect(wakes()[0]!.text).not.toContain("待核对的核对完标已验");
    // Told once: the next patrol does not wake it again.
    await service.pending.tick();
    expect(wakes()).toHaveLength(1);
    // Its 待我处理 group holds just that (not its 主控's word).
    const g = service.pending.snapshot().groups.find((x) => x.for.kind === "session" && x.for.sessionId === worker.id)!;
    expect(g.items.map((i) => i.kind)).toEqual(["reply"]);
    expect(w.role).toBe("worker");
  }, 30_000);
});

// R4-27: what a program, a page or another session puts into a session is not its person's word: 「人确认过」 and a 闸门
// are refused on it. One of each way in, and how the rows from before (no `by`) are read.
describe("谁说的算人确认 (R4-27)", () => {
  async function ready() {
    process.env.AMO_STUDIO_DESK_DIR = join(tempDir("desk"), "AMO 工作台");
    cleanups.push(() => delete process.env.AMO_STUDIO_DESK_DIR);
    const s = await setup();
    cleanups.push(() => s.service.desk.close());
    s.service.config.updateSettings({ experimentalFeatures: ["desk"] });
    const info = await s.service.desk.setup();
    const deskTask = s.store.createTask({ title: "工作台主控", workspaceId: info.workspaceId! });
    const dispatch = await s.service.tasks.addSession(deskTask.id, { profileId: "p" });
    s.service.desk.markTask({ taskId: deskTask.id });
    const work = s.store.createTask({ title: "干活", workspaceId: s.store.listWorkspaces().find((w) => w.name === "alpha")!.id });
    const users = (id: string) => s.store.listItems(id).flatMap((i) => (i.type === "user" ? [i] : []));
    const quiet = (id: string, n = 1) => until(() => users(id).length >= n && s.store.getSession(id)!.status === "idle", (v) => v, "its turn's end");
    /** Whether the session's AI gets past the master 闸门 on what was said in it. */
    const passes = async (id: string) => {
      const c = await s.coderClient.createCowork({ title: "射速", members: ["策划小王"] });
      await s.service.teamRelay.cowork.join(id, c.id);
      const out = await s.tool(id, "cowork_post", { coworkId: c.id, body: "合进 master", gate: "master", basis: "confirmed" });
      if (out.error) expect(out.text).toContain("还没有 策划小王 的话");
      return !out.error;
    };
    return { ...s, dispatch, work, users, quiet, passes };
  }

  it("desk_message, amo.say, 设为领队 by the 调度 and session_start are not the person's word", async () => {
    const { service, dispatch, work, users, quiet, passes } = await ready();
    const got: Record<string, boolean> = {};
    const told = await service.tasks.addSession(work.id, { profileId: "p" });
    await service.desk.message(dispatch.id, { sessionId: told.id, text: "可以合" });
    await quiet(told.id);
    got.desk_message = await passes(told.id);
    await service.desk.say({ text: "可以合" });
    await quiet(dispatch.id);
    got.say = await passes(dispatch.id);
    const lead = await service.tasks.addSession(work.id, { profileId: "p" });
    await service.desk.startSquad(dispatch.id, { template: "AMO 维护", sessionId: lead.id, text: "合并 master，照常发" });
    await quiet(lead.id);
    got.lead = await passes(lead.id);
    const peer = await service.sessions.startPeer(dispatch.id, { text: "可以合", report: false }, work.id);
    await quiet(peer.id);
    got.session_start = await passes(peer.id);
    expect(got).toEqual({ desk_message: false, say: false, lead: false, session_start: false });
    // Shown as before: no origin, the same text.
    expect(users(told.id)).toMatchObject([{ text: expect.stringMatching(/^【工作台主控「[^\n]*」传话：要回复它[^\n]*】\n可以合/), by: { kind: "session", sessionId: dispatch.id } }]);
    expect(users(dispatch.id)).toMatchObject([{ text: expect.stringMatching(/^【来自工作台页面】可以合/), by: { kind: "page" } }]);
    for (const id of [told.id, dispatch.id, lead.id, peer.id]) expect(users(id)[0]!.origin).toBeUndefined();
  }, 30_000);

  it("what the person typed is: a message, a new task's or session's first, with what came in after it", async () => {
    const { service, dispatch, work, users, quiet, passes } = await ready();
    const call = (routes: ReturnType<typeof tasksRoutes>, pattern: string, params: Record<string, string>, body: unknown) => routes.find((r) => `${r.method} ${r.path}` === pattern)!.handle({ params, body, query: new URLSearchParams() } as never);
    const plain = await service.tasks.addSession(work.id, { profileId: "p" });
    await call(sessionsRoutes(service), "POST /api/sessions/:id/messages", { id: plain.id }, { text: "合吧" });
    await quiet(plain.id);
    await service.desk.message(dispatch.id, { sessionId: plain.id, text: "先等等" });
    await quiet(plain.id, 2);
    expect(await passes(plain.id)).toBe(true);
    const added = (await call(tasksRoutes(service), "POST /api/tasks/:id/sessions", { id: work.id }, { profileId: "p", text: "合吧" })) as Session;
    await quiet(added.id);
    expect(await passes(added.id)).toBe(true);
    const { session: made } = (await call(tasksRoutes(service), "POST /api/tasks", {}, { title: "新任务", workspaceId: work.workspaceId, firstSession: { profileId: "p", text: "合吧" } })) as { session: Session };
    await quiet(made.id);
    expect(await passes(made.id)).toBe(true);
    const { session: lead } = await service.desk.startSquadByPerson({ template: "通用小队", workspaceId: work.workspaceId, session: { profileId: "p", text: "合吧" } });
    await quiet(lead.id);
    expect(users(lead.id)[0]!.by).toEqual({ kind: "person" });
  }, 30_000);

  it("a row that says nothing (from before), and one the person took back, do not stand for their consent", async () => {
    const { store, work, service, passes } = await ready();
    const s = await service.tasks.addSession(work.id, { profileId: "p" });
    const add = (n: number, more: object) => store.appendItem({ id: `i-${s.id}-${n}`, sessionId: s.id, createdAt: new Date().toISOString(), type: "user", text: "合吧", ...more } as never);
    add(1, {});
    add(2, { by: { kind: "person" }, delivery: "withdrawn" });
    add(3, { by: { kind: "person" }, origin: { kind: "mail", from: "我" } });
    expect(await passes(s.id)).toBe(false);
    add(4, { by: { kind: "person" } });
    expect(await passes(s.id)).toBe(true);
  }, 30_000);
});
