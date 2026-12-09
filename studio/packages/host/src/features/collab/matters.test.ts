import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MailMessage, ModelProfile, Session, Task, Topic, Workspace } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { recordRole, roleUpdate, taskLeadOf } from "../../core/role.js";
import { roleCard } from "../guide/role.js";

// 本机的事项和消息 (2026-11-25, protocol/src/localmail.ts, plans/collab-framework.md「留言和主控的来往也在本轮改」): 留言 is
// a message of a 事项 with a 「#seq」 and receipts; it goes in by distance; replyTo goes back on its own line; what is
// still queued can be taken back or rewritten; what waited says when it was sent; a session opened forPerson gets
// 背景更新 with the person's next message; the 留言 from before are kept.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];

let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;
let alpha: Workspace;
let topic: Topic;
let taskA: Task;
let taskB: Task;
let lone: Task;
let a: Session;
let b: Session;
let c: Session;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-matters-"));
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  mkdirSync(join(root, "alpha"));
  alpha = store.addWorkspace({ path: join(root, "alpha"), name: "alpha" });
  topic = service.topics.createTopic({ title: "掉落" });
  taskA = store.createTask({ title: "掉落表", workspaceId: alpha.id, topicId: topic.id });
  taskB = store.createTask({ title: "掉落界面", workspaceId: alpha.id, topicId: topic.id });
  lone = store.createTask({ title: "别处", workspaceId: alpha.id });
  a = await service.tasks.addSession(taskA.id, { profileId: "p-ds" });
  await service.sessions.renameSession(a.id, "表");
  b = await service.tasks.addSession(taskB.id, { profileId: "p-ds" });
  await service.sessions.renameSession(b.id, "界面");
  c = await service.tasks.addSession(lone.id, { profileId: "p-ds" });
});

afterEach(async () => {
  await servers.close();
  store.close();
  removeTempDir(root);
});

const until = async (pred: () => boolean, tries = 240) => {
  for (let i = 0; i < tries && !pred(); i++) await new Promise((r) => setTimeout(r, 25));
  expect(pred()).toBe(true);
};
const userTexts = (sessionId: string) => store.listItems(sessionId).flatMap((i) => (i.type === "user" ? [i.text] : []));
const idle = (id: string) => until(() => store.getSession(id)?.status === "idle" && !service.sessions.inbox.held(id).length);
const mail = (m: MailMessage) => store.getMail(m.id)!;

describe("本机的事项", () => {
  // 2026-11-25 (plans/mail-release.md): every message goes in by itself, however far; only a session that says 先问, or
  // a task or topic with no session to go into, has it wait for the person.
  it("goes in by itself, near or far; a session set to 先问 holds it for the person, who sends it in; not 先问, it goes in again", { timeout: 20_000 }, async () => {
    const near = await service.collab.sendFromSession(a.id, { toTaskId: taskB.id, text: "掉落表的字段名改成 dropId 了" });
    expect(near).toMatchObject({ seq: 1, via: "mail", state: "forwarded", to: { kind: "task", taskId: taskB.id } });
    await until(() => userTexts(b.id).some((t) => t.includes("dropId")));
    const row = userTexts(b.id).find((t) => t.includes("dropId"))!;
    expect(row).toMatch(/^【留言 #1 · 事项 1「掉落表的字段名改成 dropId 了」】来自任务「掉落表」的会话「表」/);
    expect(row).toContain("mailbox_send 带 replyTo: 1");
    // The receipt names the session it went into, and goes on to 看过 once its turn is over.
    await until(() => mail(near).receipts?.[0]?.state === "seen");
    expect(mail(near).receipts?.[0]?.party).toBe(`agent:${b.id}`);

    // Farther (a task in no topic): in by itself as well, marked as whose.
    const far = await service.collab.sendFromSession(a.id, { toSessionId: c.id, text: "别处也用这个字段" });
    expect(far).toMatchObject({ state: "forwarded" });
    expect(far.ask).toBeUndefined();
    await until(() => userTexts(c.id).some((t) => t.includes("别处也用这个字段")));
    expect(userTexts(c.id).find((t) => t.includes("别处也用这个字段"))).toContain("来自任务「掉落表」的会话「表」");
    expect(service.collab.matters.pendingView().asks).toEqual([]);
    await idle(c.id);

    // 先问 on the session: it waits in the person's 待我处理 until sent in — to the session or to its task.
    expect(service.sessions.setAskFirst(c.id, true)).toMatchObject({ askFirst: true });
    expect(store.getSession(c.id)?.askFirst).toBe(true);
    const held = await service.collab.sendFromSession(a.id, { toSessionId: c.id, text: "先问的会话" });
    const heldTask = await service.collab.sendFromSession(b.id, { toTaskId: lone.id, text: "发给它的任务" });
    expect(held).toMatchObject({ ask: true, state: "unread", receipts: [{ state: "queued" }] });
    expect(heldTask).toMatchObject({ ask: true, state: "unread" });
    expect(service.collab.matters.pendingView().asks.map((m) => m.id)).toEqual([held.id, heldTask.id]);
    expect(service.collab.matters.pendingView().pending.map((p) => p.seq).sort()).toEqual([held.seq, heldTask.seq].sort());
    expect(userTexts(c.id).some((t) => t.includes("先问的会话"))).toBe(false);
    await service.collab.forwardMail(held.id);
    await until(() => userTexts(c.id).some((t) => t.includes("先问的会话")));
    expect(service.collab.matters.pendingView().asks.map((m) => m.id)).toEqual([heldTask.id]);
    // The person's own go in regardless.
    const mine = service.collab.sendMail(null, { kind: "session", sessionId: c.id }, "人说的一句");
    expect(mine.ask).toBeUndefined();
    await until(() => userTexts(c.id).some((t) => t.includes("人说的一句")));

    // Turned off: in by itself again (what waited stays waiting).
    await idle(c.id);
    expect(service.sessions.setAskFirst(c.id, false).askFirst).toBeUndefined();
    const free = await service.collab.sendFromSession(a.id, { toSessionId: c.id, text: "又直接送了" });
    expect(free.ask).toBeUndefined();
    await until(() => userTexts(c.id).some((t) => t.includes("又直接送了")));
    expect(mail(heldTask).ask).toBe(true);
    expect(() => service.sessions.setAskFirst(c.id, "yes")).toThrow(/askFirst/);
  });

  it("a session can be made with 先问 (and the PATCH route sets it); a task or topic with no session holds what is sent to it", { timeout: 20_000 }, async () => {
    const asking = await service.tasks.addSession(lone.id, { profileId: "p-ds", askFirst: true });
    expect(asking.askFirst).toBe(true);
    expect(store.getSession(asking.id)?.askFirst).toBe(true);
    const m = await service.collab.sendFromSession(a.id, { toSessionId: asking.id, text: "新开的先问" });
    expect(m.ask).toBe(true);
    const empty = store.createTask({ title: "没会话", workspaceId: alpha.id, topicId: topic.id });
    const nowhere = await service.collab.sendFromSession(a.id, { toTaskId: empty.id, text: "同专题但没会话" });
    expect(nowhere).toMatchObject({ ask: true, state: "unread" });
  });

  it("a message whose task, session or topic is archived or gone is not listed as waiting; restored, it is again", { timeout: 20_000 }, async () => {
    // A task and a topic without sessions: archiving them says so by their own events only.
    const empty = store.createTask({ title: "没会话", workspaceId: alpha.id });
    const other = service.topics.createTopic({ title: "别的专题" });
    // (2026-11-25: a session holds them only when it says 先问; a task and a topic without sessions always do.)
    service.sessions.setAskFirst(c.id, true);
    const toTask = await service.collab.sendFromSession(a.id, { toTaskId: empty.id, text: "给任务" });
    const toSession = await service.collab.sendFromSession(a.id, { toSessionId: c.id, text: "给会话" });
    const toTopic = await service.collab.sendFromSession(a.id, { toTopicId: other.id, text: "给专题" });
    const all = [toTask, toSession, toTopic];
    const stored = all.map(mail);
    store.putMail({ id: "mail-gone", fromSessionId: a.id, fromTaskId: taskA.id, to: { kind: "session", sessionId: "s-gone" }, text: "收的会话没了", state: "unread", createdAt: new Date().toISOString(), handledAt: null, ask: true });

    const listed = () => service.collab.matters.pendingView().asks.map((m) => m.id).sort();
    const items = () => service.collab.matters.pendingView().pending.map((p) => p.seq).sort();
    const snapshot = () => (service.pending.snapshot().groups.find((g) => g.id === "local:me")?.items ?? []).map((i) => i.key).sort();
    /** Without `gone`: the page's list, its items, and 待我处理's snapshot (made again by the archive's own event). */
    const expectWithout = async (...gone: MailMessage[]) => {
      const left = all.filter((m) => !gone.includes(m));
      expect(listed()).toEqual(left.map((m) => m.id).sort());
      expect(items()).toEqual(left.map((m) => m.seq).sort());
      const keys = left.map((m) => `ask:${m.id}`).sort();
      await until(() => JSON.stringify(snapshot()) === JSON.stringify(keys));
    };
    await expectWithout();

    await service.tasks.archiveTask(empty.id);
    await expectWithout(toTask);
    await service.tasks.unarchiveTask(empty.id);
    await expectWithout();

    await service.sessions.archive(c.id);
    await expectWithout(toSession);
    await service.sessions.unarchive(c.id);
    await expectWithout();

    await service.topics.archiveTopic(other.id);
    await expectWithout(toTopic);
    // The task side column's list follows it too.
    expect(service.collab.matters.pendingView(taskA.id).asks.map((m) => m.id)).not.toContain(toTopic.id);
    await service.topics.unarchiveTopic(other.id);
    await expectWithout();

    // Only left out of the list: nothing about the messages changed.
    expect(all.map(mail)).toEqual(stored);
  });

  it("replyTo goes back to the sender in the same 事项 without an address; the 事项 closes once all is 处理了", { timeout: 20_000 }, async () => {
    const ask = await service.collab.sendFromSession(a.id, { toSessionId: b.id, text: "界面要几列？" });
    await idle(b.id);
    const answer = await service.collab.sendFromSession(b.id, { replyTo: `#${ask.seq}`, text: "三列" });
    expect(answer).toMatchObject({ matter: ask.matter, replyTo: ask.seq, to: { kind: "session", sessionId: a.id } });
    await until(() => userTexts(a.id).some((t) => t.includes("三列")));
    expect(mail(ask).receipts?.[0]?.state).toBe("handled");
    // A's 待我处理: the answer, until it marks it.
    await idle(a.id);
    expect(service.collab.matters.pendingOf(a.id).map((p) => p.seq)).toEqual([answer.seq]);
    expect(service.collab.matters.markHandledBy(store.getSession(a.id)!, [answer.seq])).toEqual([answer.seq]);
    expect(service.collab.matters.pendingOf(a.id)).toEqual([]);
    expect(store.getMatter(ask.matter!)?.status).toBe("closed");
    // A new message in it opens it again; matter: 「事项 1」 writes to its other side.
    const again = await service.collab.sendFromSession(a.id, { matter: "事项 1", text: "再加一列" });
    expect(again).toMatchObject({ matter: ask.matter, to: { kind: "session", sessionId: b.id } });
    expect(store.getMatter(ask.matter!)?.status).toBe("doing");
    // The thread in order, for the page.
    expect(store.listMailInMatter(ask.matter!).map((m) => m.text)).toEqual(["界面要几列？", "三列", "再加一列"]);
  });

  it("R5-8: a message goes in with its #number, kind and sender for the row; the person's answer with the card it was on; the model's text as before", { timeout: 20_000 }, async () => {
    const sent = await service.collab.sendFromSession(a.id, { toSessionId: b.id, text: "界面要几列？" });
    await until(() => userTexts(b.id).some((t) => t.includes("界面要几列？")));
    const row = store.listItems(b.id).findLast((i) => i.type === "user" && i.text.includes("界面要几列？"));
    expect(row).toMatchObject({ origin: { kind: "mail", sessionId: a.id, seq: sent.seq, via: "mail" } });
    expect(row?.type === "user" && row.text.startsWith(`【留言 #${sent.seq} · 事项 `)).toBe(true);
    await idle(b.id);
    const asked = service.collab.requestDecisionFromSession(b.id, "要几列？", ["两列", "三列"], undefined, undefined, "R1 · 界面");
    service.collab.answerDecision(asked.id, "三列");
    await until(() => userTexts(b.id).some((t) => t.includes("我的决定：三列")));
    const answer = store.listItems(b.id).findLast((i) => i.type === "user" && i.text.includes("我的决定：三列"));
    expect(answer).toMatchObject({ origin: { via: "answer", card: { id: asked.id, question: "要几列？" } } });
    expect(answer?.type === "user" && answer.text).toMatch(/^【回答 #\d+ · 事项 \d+「.*】来自我（人）：/);
  });

  it("what is still queued can be withdrawn or rewritten by its sender; once in, it cannot; a message that waited says when it was sent", { timeout: 20_000 }, async () => {
    const worker = await service.sessions.startPeer(a.id, { text: "[[slow]]", title: "慢活" });
    await until(() => store.getSession(worker.id)?.status === "running");
    const one = await service.sessions.sendPeer(a.id, { sessionId: worker.id, text: "阶段 2" });
    const two = await service.sessions.sendPeer(a.id, { sessionId: worker.id, text: "阶段 3" });
    expect(one).toMatchObject({ delivered: false, waiting: 1 });
    expect(service.collab.matters.queuedFrom(a.id).map((m) => m.seq)).toEqual([one.seq, two.seq]);
    // Only its sender.
    expect(() => service.collab.matters.withdraw(one.seq, store.getSession(b.id)!)).toThrow(/不是你发的/);
    await service.sessions.sendPeer(a.id, { withdraw: `#${one.seq}` });
    await service.sessions.sendPeer(a.id, { edit: two.seq, text: "阶段 3（改过）" });
    const rows = store.listItems(worker.id).filter((i) => i.type === "user");
    expect(rows.map((r) => r.type === "user" && r.delivery)).toEqual([undefined, "withdrawn", "held"]);
    expect(rows[2]?.type === "user" && rows[2].text).toContain("阶段 3（改过）");
    // (Not stopped by the person: that would hold them for the person's next message.)
    await until(() => !service.sessions.inbox.held(worker.id).length, 400);
    // Withdrawn never went in; the rewritten one did, saying when it was sent and what was done since.
    const sent = store.listItems(worker.id).filter((i) => i.type === "user");
    expect(sent[1]?.type === "user" && sent[1].delivery).toBe("withdrawn");
    expect(sent[2]?.type === "user" && sent[2].text).toMatch(/（这条发出于 \d\d:\d\d，之后你又做了 1 轮/);
    expect(() => service.collab.matters.withdraw(two.seq, store.getSession(a.id)!)).toThrow(/已经送到了（/);
    expect(store.getMailBySeq(one.seq!)?.withdrawnAt).toBeTypeOf("number");
  });

  it("session_start opens a 委派事项; the worker's mailbox_send without a 事项 goes into it, and its report then says 内容同上", { timeout: 20_000 }, async () => {
    const worker = await service.sessions.startPeer(a.id, { text: "[[slow]]", title: "数表" });
    const matter = service.collab.matters.delegateOf(worker.id, a.id)!;
    expect(matter).toMatchObject({ kind: "delegate", title: "数表" });
    await until(() => store.getSession(worker.id)?.status === "running");
    const sent = await service.collab.sendFromSession(worker.id, { toSessionId: a.id, text: "一共 3 张表" });
    expect(sent.matter).toBe(matter.id);
    await service.sessions.interrupt(worker.id);
    await until(() => userTexts(a.id).some((t) => t.includes("被人停下了")));
    await service.sessions.sendMessage(worker.id, "接着");
    await until(() => userTexts(a.id).some((t) => t.includes("这一轮做完了")));
    expect(store.listMailInMatter(matter.id).map((m) => m.via)).toEqual(["start", "mail", "report", "report"]);
  });

  // 2026-11-25 (协作「gemini优化」事项 2): a Gemini worker sent one line mid-turn (#589 「第 5 步：mailbox_send 可用」), then
  // wrote the 5 steps in its last reply; the report said only 「内容同上：#589」 and the 5 steps were lost.
  it("a short message sent mid-turn does not stand in for the turn: the report carries the last reply and names the message", { timeout: 20_000 }, async () => {
    const worker = await service.sessions.startPeer(a.id, { text: "[[slow]]", title: "五步" });
    await until(() => store.getSession(worker.id)?.status === "running");
    const sent = await service.collab.sendFromSession(worker.id, { toSessionId: a.id, text: "第 5 步：mailbox_send 可用" });
    await until(() => userTexts(a.id).some((t) => t.includes("这一轮做完了")));
    const report = userTexts(a.id).find((t) => t.includes("这一轮做完了"))!;
    expect(report).not.toContain("内容同上");
    expect(report).toContain(`这一轮里它还发给你 #${sent.seq}`);
    expect(report).toContain("slow ".repeat(30).trim());
  });

  describe("turnResult: 「内容同上」 only when what it sent already holds the reply", () => {
    const turnOf = (startedAt: string) => ({ id: "i-turn", sessionId: b.id, seq: 0, createdAt: startedAt, type: "turn" as const, turnId: "t-1", state: "completed" as const, startedAt });
    const replyOf = (markdown: string) => store.appendItem({ id: `i-agent-${markdown.length}`, sessionId: b.id, createdAt: new Date().toISOString(), type: "agent", markdown, streaming: false });
    const sendToA = (text: string) => service.collab.sendMail(b.id, { kind: "session", sessionId: a.id }, text, { hold: true });

    it("a failed turn: its error, cut at 1000 (R3-29)", () => {
      const failed = (error?: string) => service.collab.matters.turnResult(store.getSession(b.id)!, { ...turnOf(new Date().toISOString()), state: "failed", ...(error ? { error } : {}) }, a.id);
      expect(failed("API Error: 529 Overloaded.")).toBe("出错停下了：API Error: 529 Overloaded.");
      expect(failed("错".repeat(1200))).toBe(`出错停下了：${"错".repeat(1000)}…（后面省略）`);
      expect(failed()).toBe("出错停下了：（没有错误信息）");
    });

    it("the reply adds to a short message: the reply comes along, cut at 4000, with the message's number", () => {
      const turn = turnOf(new Date(Date.now() - 1000).toISOString());
      const m = sendToA("第 5 步：mailbox_send 可用");
      const full = ["1. 读了 AGENTS.md", "2. 跑了 nav", "3. 改了一处", "4. 测试过了", "5. 第 5 步：mailbox_send 可用"].join("\n");
      replyOf(full);
      const text = service.collab.matters.turnResult(store.getSession(b.id)!, turn, a.id);
      expect(text).toBe([`这一轮做完了（这一轮里它还发给你 #${m.seq}）。它最后的回复：`, "", full].join("\n"));
      replyOf("长".repeat(4500));
      expect(service.collab.matters.turnResult(store.getSession(b.id)!, turn, a.id)).toContain(`${"长".repeat(4000)}…（后面省略`);
    });

    it("the message is the whole result (the reply repeats it, or there is none): 内容同上", () => {
      const turn = turnOf(new Date(Date.now() - 1000).toISOString());
      const m = sendToA("结论：\n一共 3 张表，掉落表、道具表、怪物表。");
      const same = `这一轮做完了。内容同上：它这一轮已经发给你 #${m.seq}。`;
      // No reply in this turn.
      expect(service.collab.matters.turnResult(store.getSession(b.id)!, turn, a.id)).toBe(same);
      replyOf("一共 3 张表，  掉落表、道具表、\n怪物表。");
      expect(service.collab.matters.turnResult(store.getSession(b.id)!, turn, a.id)).toBe(same);
      // A reply with no text at all after the message: the message stands for the turn.
      replyOf("   ");
      expect(service.collab.matters.turnResult(store.getSession(b.id)!, turn, a.id)).toBe(same);
    });
  });

  it("session_send to a session opened forPerson is a 背景更新: it goes in with the person's next message, marked as whose", { timeout: 20_000 }, async () => {
    const forPerson = await service.sessions.startPeer(a.id, { text: "人来处理", title: "人", forPerson: true });
    await idle(forPerson.id);
    const r = await service.sessions.sendPeer(a.id, { sessionId: forPerson.id, text: "表的字段名已经改成 dropId" });
    expect(r).toMatchObject({ background: true, delivered: false });
    await new Promise((res) => setTimeout(res, 200));
    expect(userTexts(forPerson.id)).toHaveLength(1);
    await service.sessions.sendMessage(forPerson.id, "接着做吧");
    const last = userTexts(forPerson.id).at(-1)!;
    expect(last).toContain("接着做吧");
    expect(last).toMatch(/背景更新（#\d+，来自开这个会话的「表」，\d\d:\d\d；是补充的情况，不是人的话）：表的字段名已经改成 dropId/);
    expect(store.getMailBySeq(r.seq!)?.receipts?.[0]?.state).not.toBe("queued");
    // Once only.
    await idle(forPerson.id);
    await service.sessions.sendMessage(forPerson.id, "再来");
    expect(userTexts(forPerson.id).at(-1)).not.toContain("背景更新");
  });

  it("the 留言 from before get their #seq when the Host starts; the unread ones are 旧留言、没送到, the rest done", async () => {
    store.putMail({ id: "mail-old-1", fromSessionId: a.id, fromTaskId: taskA.id, to: { kind: "task", taskId: lone.id }, text: "旧的一条", state: "unread", createdAt: "2026-11-01T00:00:00.000Z", handledAt: null });
    store.putMail({ id: "mail-old-2", fromSessionId: a.id, fromTaskId: taskA.id, to: { kind: "session", sessionId: b.id }, text: "旧的转过了", state: "forwarded", createdAt: "2026-11-02T00:00:00.000Z", handledAt: "2026-11-02T01:00:00.000Z" });
    const again = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
    expect(store.getMail("mail-old-1")).toMatchObject({ seq: 1, lapsed: true, state: "dismissed", receipts: [{ party: `agent:task:${lone.id}`, state: "handled", byClose: true }] });
    expect(store.getMail("mail-old-1")?.ask).toBeUndefined();
    expect(store.getMail("mail-old-2")).toMatchObject({ seq: 2, receipts: [{ party: `agent:${b.id}`, state: "handled" }] });
    expect(store.getMail("mail-old-2")?.lapsed).toBeUndefined();
    expect(again.collab.matters.pendingView().asks).toEqual([]);
    expect(again.collab.matters.pendingView().pending).toEqual([]);
    // New ones number on.
    expect((await again.collab.sendFromSession(a.id, { toSessionId: b.id, text: "新的" })).seq).toBe(3);
  });

  // plans/mail-release.md 第 4、7 条: what 0.9.85's migrate() marked ask (no 事项) is 旧留言、没送到; a task that had
  // 「别的任务发来的先问我」 has its sessions set to 先问; a second start changes nothing.
  it("mail-release migration: old ask mail → 旧留言、没送到; relayAuto false → its live sessions 先问; run again, nothing changes", { timeout: 20_000 }, async () => {
    const b2 = await service.tasks.addSession(taskB.id, { profileId: "p-ds" });
    const gone = await service.tasks.addSession(taskB.id, { profileId: "p-ds" });
    await service.sessions.archive(gone.id);
    // As 0.9.85 left them: ask, a #seq and a queued receipt, no 事项 — one from an agent, one the person's answer.
    const at = "2026-11-20T00:00:00.000Z";
    const q = (party: string) => ({ party: party as `agent:${string}`, state: "queued" as const, queuedAt: 1, deliveredAt: null, seenAt: null, handledAt: null });
    store.putMail({ id: "mail-ask-1", fromSessionId: a.id, fromTaskId: taskA.id, to: { kind: "session", sessionId: c.id }, text: "没人读的", state: "unread", createdAt: at, handledAt: null, seq: 90, via: "mail", receipts: [q(`agent:${c.id}`)], ask: true });
    store.putMail({ id: "mail-ask-2", fromSessionId: null, fromTaskId: null, to: { kind: "session", sessionId: a.id }, text: "人的回答", state: "unread", createdAt: at, handledAt: null, seq: 91, via: "answer", receipts: [q(`agent:${a.id}`)], ask: true });
    // A message of today that waits for the person (it has a 事项) is left alone.
    service.sessions.setAskFirst(c.id, true);
    const today = await service.collab.sendFromSession(a.id, { toSessionId: c.id, text: "今天的先问" });
    service.sessions.setAskFirst(c.id, false);
    // taskB had 先问 (relay_auto 2), lone had 不用确认 (1).
    store.db.prepare("UPDATE tasks SET relay_auto = 2 WHERE id = ?").run(taskB.id);
    store.db.prepare("UPDATE tasks SET relay_auto = 1 WHERE id = ?").run(lone.id);
    expect(service.collab.matters.pendingView().asks.map((m) => m.id).sort()).toEqual(["mail-ask-1", "mail-ask-2", today.id].sort());

    const start = () => new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
    const first = start();
    for (const id of ["mail-ask-1", "mail-ask-2"]) {
      expect(store.getMail(id)).toMatchObject({ lapsed: true, state: "dismissed", receipts: [{ state: "handled", byClose: true }] });
      expect(store.getMail(id)?.ask).toBeUndefined();
    }
    expect(store.getMail(today.id)).toMatchObject({ ask: true, state: "unread" });
    expect(store.getMail(today.id)?.lapsed).toBeUndefined();
    expect(first.collab.matters.pendingView().asks.map((m) => m.id)).toEqual([today.id]);
    expect([b.id, b2.id].map((id) => store.getSession(id)?.askFirst)).toEqual([true, true]);
    expect(store.getSession(gone.id)?.askFirst).toBeUndefined();
    expect([a.id, c.id].map((id) => store.getSession(id)?.askFirst)).toEqual([undefined, undefined]);
    const column = () => (store.db.prepare("SELECT id, relay_auto FROM tasks ORDER BY id").all() as Array<{ relay_auto: number }>).map((r) => r.relay_auto);
    expect(column().every((v) => v === 0)).toBe(true);

    // The person turns 先问 off on one; a second start leaves everything as it is.
    service.sessions.setAskFirst(b2.id, false);
    const snapshot = () => JSON.stringify({ mail: store.listMail({}).map((m) => store.getMail(m.id)), sessions: store.listSessions().map((s) => [s.id, s.askFirst ?? null]) });
    const before = snapshot();
    start();
    expect(snapshot()).toBe(before);
    expect(store.getSession(b2.id)?.askFirst).toBeUndefined();
  });

  it("mailbox_mark's markBy: by #numbers, a whole 事项 up to a #, 看过 only; only one's own", { timeout: 20_000 }, async () => {
    const one = await service.collab.sendFromSession(a.id, { toSessionId: b.id, text: "第一条" });
    const two = await service.collab.sendFromSession(a.id, { matter: one.matter, toSessionId: b.id, text: "第二条" });
    const three = await service.collab.sendFromSession(a.id, { matter: one.matter, toSessionId: b.id, text: "第三条" });
    await idle(b.id);
    await until(() => [one, two, three].every((m) => mail(m).receipts?.[0]?.state === "seen"));
    const sb = store.getSession(b.id)!;
    const no = store.getMatter(one.matter!)!.no;
    expect(service.collab.matters.pendingOf(b.id).map((p) => p.seq).sort()).toEqual([one.seq, two.seq, three.seq]);
    expect(() => service.collab.matters.markBy(store.getSession(c.id)!, { seqs: [one.seq] })).toThrow(/不是发给你的/);
    expect(() => service.collab.matters.markBy(sb, {})).toThrow(/seqs/);
    expect(() => service.collab.matters.markBy(sb, { seqs: [one.seq], mark: "done" })).toThrow(/handled/);
    // 看过 only (they are already, their turn being over): nothing moves, and they are still 待你处理.
    expect(service.collab.matters.markBy(sb, { seqs: [`#${one.seq}`], mark: "seen" })).toEqual([]);
    expect(mail(one).receipts?.[0]?.state).toBe("seen");
    expect(service.collab.matters.pendingOf(b.id)).toHaveLength(3);
    // A whole 事项 up to #two.
    expect(service.collab.matters.markBy(sb, { matter: `事项 ${no}`, upTo: `#${two.seq}` })).toEqual([one.seq, two.seq]);
    expect(service.collab.matters.pendingOf(b.id).map((p) => p.seq)).toEqual([three.seq]);
    // Marked again: nothing moves.
    expect(service.collab.matters.markBy(sb, { seqs: [one.seq] })).toEqual([]);
    expect(service.collab.matters.markBy(sb, { seqs: [three.seq] })).toEqual([three.seq]);
    expect(service.collab.matters.pendingOf(b.id)).toEqual([]);
    expect(store.getMatter(one.matter!)?.status).toBe("closed");
  });
});

describe("任务主控 and 待我处理's local source", () => {
  it("the first main session the person opened is the task's 主控, with its card; the person can pick another", { timeout: 20_000 }, async () => {
    expect(taskLeadOf(store, taskA.id)).toBe(a.id);
    expect(roleCard(service, a.id)).toContain("你是任务「掉落表」的**主控**");
    const a2 = await service.tasks.addSession(taskA.id, { profileId: "p-ds" });
    expect(roleCard(service, a2.id)).not.toContain("你是任务「掉落表」的**主控**");
    expect(roleCard(service, a2.id)).toContain(`任务主控：会话「表」（${a.id}）`);
    recordRole(service, a.id);
    recordRole(service, a2.id);
    service.tasks.updateTask(taskA.id, { leadSessionId: a2.id });
    expect(taskLeadOf(store, taskA.id)).toBe(a2.id);
    expect(roleUpdate(service, a2.id).lines.join("\n")).toContain("你现在是这个任务的主控");
    expect(roleUpdate(service, a.id).lines.join("\n")).toContain("你不再是这个任务的主控");
    expect(() => service.tasks.updateTask(taskA.id, { leadSessionId: b.id })).toThrow(/主会话/);
    service.tasks.updateTask(taskA.id, { leadSessionId: null });
    expect(taskLeadOf(store, taskA.id)).toBe(a.id);
  });

  it("the person's group (先问 messages, 不送 by marking), a 主控's group: what went in is told, a 事项 waiting on it wakes it", { timeout: 30_000 }, async () => {
    service.pending.patrolMs = 3600_000; // ticked by hand
    service.pending.start();
    try {
      // 先问 on 「掉落界面」's session (2026-11-25): only such a message waits for the person.
      service.sessions.setAskFirst(b.id, true);
      const far = await service.collab.sendFromSession(c.id, { toTaskId: taskB.id, text: "图标下周才到" });
      await until(() => service.pending.snapshot().groups.some((g) => g.id === "local:me"));
      const me = service.pending.snapshot().groups.find((g) => g.id === "local:me")!;
      expect(me).toMatchObject({ source: "local", for: { kind: "person" }, canMark: true });
      expect(me.items).toEqual([expect.objectContaining({ key: `ask:${far.id}`, kind: "message", seq: far.seq, open: { kind: "here" } })]);
      expect(service.pending.snapshot().mine).toBeGreaterThanOrEqual(1);
      await service.pending.mark({ group: "local:me", keys: [`ask:${far.id}`], mark: "handled" });
      expect(mail(far).state).toBe("dismissed");
      service.sessions.setAskFirst(b.id, false);

      // 「掉落界面」's first session is its 主控: a message that went into its conversation is told, not woken for.
      const near = await service.collab.sendFromSession(a.id, { toSessionId: b.id, text: "字段名改成 dropId" });
      await idle(b.id);
      await until(() => service.pending.forSession(b.id).some((g) => g.items.some((i) => i.seq === near.seq)));
      const group = service.pending.forSession(b.id)[0]!;
      expect(group.id).toBe(`local:session:${b.id}`);
      await service.pending.tick();
      expect(service.pending.fresh(b.id, service.pending.forSession(b.id)[0]!)).toEqual([]);
      expect(userTexts(b.id).some((t) => t.startsWith("【本机 · 待你处理】"))).toBe(false);

      // A 事项 that starts waiting on it: the patrol wakes it with that one.
      const m = service.collab.matters.get(near.matter!)!;
      service.collab.matters.update(m.id, { waitingOn: [`agent:${b.id}`] }, `agent:${a.id}`);
      await until(() => service.pending.forSession(b.id)[0]?.items.some((i) => i.seq === null) ?? false);
      await service.pending.tick();
      await until(() => userTexts(b.id).some((t) => t.startsWith("【本机 · 待你处理】")));
      const woke = userTexts(b.id).find((t) => t.startsWith("【本机 · 待你处理】"))!;
      expect(woke).toContain(`事项 ${m.no}「${m.title}」`);
      expect(woke).toContain("在等你");
      expect(woke).not.toContain(`#${near.seq} `);
    } finally {
      service.pending.stop();
    }
  });
});
