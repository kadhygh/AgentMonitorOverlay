import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { withoutFrames, type HostEvent, type MessageOrigin, type ModelProfile, type Session } from "@amo-studio/protocol";
import { saveAccount, type Protector } from "@amo-studio/account";
import { personParty, RelayClient, RelayStore, startRelayServer, type RelayServer } from "@amo-studio/relay";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { amoToolsFor } from "../../mcp/tools.js";

// 从对话里拉起协作 (2026-11-26, plans/cowork.md「从对话里拉起协作」): cowork_start keeps the AI's draft and asks for the 开启协作
// window; 开启 makes the 协作 with the person's account, the people with their invite, this side's 主控 (a new session by
// default, or the conversation itself) and tells the AI what was made and changed; 取消 makes nothing. On the other side the
// invite and the 事项 waiting on the person go into their 主控's first message.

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
  const d = mkdtempSync(join(tmpdir(), `amo-cstart-${name}-`));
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
  const artist = relayStore.register("美术小周", "pw-cccc");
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
  const events: HostEvent[] = [];
  const onEvent = (e: HostEvent) => void events.push(e);
  service.on("event", onEvent);
  const off = () => service.off("event", onEvent);
  service.teamLink.start({ env, protector: fake, watchMs: 30 });
  service.teamRelay.pauseMs = { signedOut: 50, failed: 100, wait: 300 };
  service.teamRelay.cowork.pauseMs = { signedOut: 50, failed: 100, wait: 300, held: 100, report: 200 };
  service.pending.patrolMs = 3600_000;
  service.teamRelay.start();
  cleanups.push(async () => {
    off();
    service.teamRelay.stop();
    service.teamLink.stop();
    await servers.close();
    store.close();
  });
  const coderClient = new RelayClient(relay.url, coder.key);
  const artistClient = new RelayClient(relay.url, artist.key);
  const tool = async (sessionId: string, name: string, args: Record<string, unknown> = {}) => {
    const t = amoToolsFor(service, { sessionId } as never).find((x) => x.name === name)!;
    const out = await t.run(args);
    return { text: out.content.map((c) => (c.type === "text" ? c.text : "")).join(""), error: !!out.isError };
  };
  await until(() => service.teamLink.login(), (l) => !!l, "the platform's login");
  return { service, store, told, events, session, alpha, coderClient, artistClient, tool };
}

const DRAFT = {
  title: "冰冻改版",
  goal: "冰冻做成可配：持续时间、能不能挡子弹都进表。",
  repo: "game",
  branch: "design/freeze",
  people: [
    { name: "程序老李", why: "管战斗和碰撞" },
    { name: "美术小周", why: "冰冻特效" },
    { name: "路人甲", why: "不在团队里" },
  ],
  invite: "先看一下冰冻现在怎么实现的，挡子弹要改哪些地方",
  leadBrief: "设计摘要：冰冻 3 秒，期间算实体、挡子弹；数值进 config/freeze.json。",
};

describe("从对话里拉起协作 (2026-11-26)", () => {
  it("cowork_start opens the window with the draft; 开启 makes the 协作 with the invites and a new 主控, and tells the AI what changed", async () => {
    const { service, store, told, events, session, alpha, coderClient, artistClient, tool } = await setup();
    const chat = session("冰冻设计");
    const asked = await tool(chat.id, "cowork_start", DRAFT);
    expect(asked.error).toBe(false);
    expect(asked.text).toContain("弹出了「开启协作」窗口");
    expect(asked.text).toContain("路人甲 不是团队里的账号");
    const [start] = service.teamRelay.coworkStart.list();
    expect(start).toMatchObject({ sessionId: chat.id, sessionTitle: "冰冻设计", draft: { title: "冰冻改版", people: [{ name: "程序老李", why: "管战斗和碰撞" }, { name: "美术小周", why: "冰冻特效" }] } });
    expect(events.some((e) => e.type === "cowork.starts.changed" && e.added === start!.id)).toBe(true);
    // Nothing is made until the person confirms.
    expect(await coderClient.coworks()).toEqual([]);
    // Asked again from the same conversation: its draft is replaced, the window keeps its id.
    await tool(chat.id, "cowork_start", { ...DRAFT, title: "冰冻改版 v2" });
    expect(service.teamRelay.coworkStart.list()).toMatchObject([{ id: start!.id, draft: { title: "冰冻改版 v2" } }]);
    expect((await service.teamRelay.coworkStart.people(start!.id)).members.map((m) => m.name).sort()).toEqual(["程序老李", "美术小周"]);

    // 开启: the person renamed it and left 美术小周 out; a new 主控 in a new task, its first sentence the summary they kept.
    const out = await service.teamRelay.coworkStart.confirm(start!.id, { title: "冰冻", goal: DRAFT.goal, repo: "game", branch: "design/freeze", people: ["程序老李"], invite: DRAFT.invite, lead: { kind: "new", start: { workspaceId: alpha.id, session: { profileId: "p", text: DRAFT.leadBrief } } } });
    expect(service.teamRelay.coworkStart.list()).toEqual([]);
    const { cowork } = await coderClient.cowork(out.coworkId);
    expect(cowork).toMatchObject({ title: "冰冻", createdBy: "策划小王", members: ["策划小王", "程序老李"], branch: "design/freeze" });
    expect(cowork.invites).toEqual([{ to: "程序老李", from: "策划小王", text: DRAFT.invite, why: "管战斗和碰撞", at: expect.any(Number) }]);
    expect(await artistClient.coworks()).toEqual([]);
    expect(cowork.agents.map((a) => [a.owner, a.role, a.label])).toEqual([["策划小王", "lead", "主控"]]);
    expect(store.getTask(out.taskId)?.title).toBe("协作：冰冻");
    expect(out.sessionId).not.toBe(chat.id);
    const lead = told.filter((t) => t.sessionId === out.sessionId);
    expect(lead).toHaveLength(1);
    expect(lead[0]!.text).toMatch(/^【协作「冰冻」· 策划小王 开启了协作，你当这一方的主控】/);
    expect(lead[0]!.text).toContain(DRAFT.leadBrief);
    expect(lead[0]!.text).toContain("会话「冰冻设计」");
    expect(lead[0]!.origin).toMatchObject({ kind: "cowork", from: "策划小王", cowork: { id: out.coworkId } });
    const back = told.filter((t) => t.sessionId === chat.id);
    expect(back).toHaveLength(1);
    expect(back[0]!.text).toMatch(/^【协作「冰冻」· 策划小王 确认开启了】/);
    expect(back[0]!.text).toContain(`cowork:${out.coworkId}`);
    expect(back[0]!.text).toContain("标题：「冰冻改版 v2」→「冰冻」");
    expect(back[0]!.text).toContain("没拉你建议的：美术小周");
    expect(back[0]!.text).toContain(`mailbox_send（toSessionId ${out.sessionId}）`);
    expect(events.some((e) => e.type === "ui.open" && e.sessionId === out.sessionId)).toBe(true);
    await expect(service.teamRelay.coworkStart.confirm(start!.id, { title: "x", goal: "", repo: "", branch: "", people: [], invite: "", lead: { kind: "current", sessionId: chat.id } })).rejects.toThrow(/已经处理过了/);
  }, 30_000);

  it("取消 makes nothing and tells the AI; 「就用现在这个会话」 makes the conversation the 主控 with one message", async () => {
    const { service, told, session, coderClient, tool } = await setup();
    const chat = session("冰冻设计");
    await tool(chat.id, "cowork_start", DRAFT);
    service.teamRelay.coworkStart.cancel(service.teamRelay.coworkStart.list()[0]!.id);
    expect(await coderClient.coworks()).toEqual([]);
    await until(() => told.length, (n) => n === 1, "the cancel told");
    expect(told[0]).toMatchObject({ sessionId: chat.id });
    expect(told[0]!.text).toMatch(/^【协作「冰冻改版」· 策划小王 没有开启】/);

    await tool(chat.id, "cowork_start", DRAFT);
    const id = service.teamRelay.coworkStart.list()[0]!.id;
    const out = await service.teamRelay.coworkStart.confirm(id, { ...DRAFT, people: ["程序老李", "美术小周"], lead: { kind: "current", sessionId: chat.id } });
    expect(out.sessionId).toBe(chat.id);
    expect(service.teamRelay.cowork.joined().find((j) => j.sessionId === chat.id)).toMatchObject({ coworkId: out.coworkId, role: "lead" });
    const mine = told.slice(1).filter((t) => t.sessionId === chat.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.text).toMatch(/^【协作「冰冻改版」· 策划小王 开启了协作，你当这一方的主控】/);
    expect(mine[0]!.text).toContain("策划小王 没改你的草稿");
    expect(mine[0]!.text).not.toContain("设计摘要和目标");
  }, 30_000);

  it("the other side: the invite and the 事项 waiting on the person go into their 主控's first message", async () => {
    const { service, alpha, told, coderClient } = await setup();
    const c = await coderClient.createCowork({ title: "射速", goal: "射速上限可配。", members: ["策划小王"], invites: [{ to: "策划小王", text: "射速表的列你来定", why: "数值是你管的" }] });
    await coderClient.openMatter(c.id, { title: "射速表的列", body: "要哪几列？", side: "策划小王", waitingOn: [personParty("策划小王")] });
    await coderClient.openMatter(c.id, { title: "别的", body: "不等人" });
    const h = await service.teamRelay.cowork.leadAsk(c.id);
    expect(h.invite).toEqual({ from: "程序老李", text: "射速表的列你来定", why: "数值是你管的" });
    const made = await service.teamRelay.cowork.acceptHandoff({ threadId: h.threadId, start: { workspaceId: alpha.id, session: { profileId: "p" } } });
    const first = told.find((t) => t.sessionId === made.sessionId)!;
    expect(withoutFrames(first.text)).toContain("程序老李 拉 策划小王 进来时说：\n射速表的列你来定（为什么找 策划小王：数值是你管的）");
    const waiting = first.text.split("\n\n").find((p) => p.startsWith("挂在 策划小王 名下、还开着的事项"))!;
    expect(waiting).toContain("- 事项 1「射速表的列」");
    expect(waiting).not.toContain("事项 2");
  }, 30_000);
});
