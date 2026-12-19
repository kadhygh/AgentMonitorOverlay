import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTO_TITLE_DEFAULTS, AUTO_TITLE_LOCAL, type ModelProfile, type Workspace } from "@amo-studio/protocol";
import { listenInStudioRange, removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { ChannelRegistry } from "../../runtime/channels.js";
import { StaticCredentialReader } from "../../runtime/credentials.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { mergeAutoTitle } from "../../core/auto-title-settings.js";
import { apiUrl, askTitle, cleanTitle, namerInput, replyText } from "./namer.js";
import { roundsOf } from "./service.js";
import { askOnceArgs } from "../../runtime/codex/ask-once.js";

// 自动命名 (2026-12-01, plans/done/task-list.md): a weak model of the person's channel names a task's session and the task
// after the first turn, and a session from its ⋯ on its last 3 rounds. The channel is a local server here.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];

let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;
let alpha: Workspace;
let model: Server;
let modelUrl: string;
/** What the model was asked, and what it answers next. */
let asked: Array<{ url: string; headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> }>;
let answer: { status: number; body: unknown };
let channelId: string;
const logs: string[] = [];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-titles-"));
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  asked = [];
  answer = { status: 200, body: { content: [{ type: "thinking", thinking: "想一想" }, { type: "text", text: "「热更正式桶拉不到排查」。" }] } };
  model = createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => (raw += c.toString("utf8")));
    req.on("end", () => {
      asked.push({ url: req.url ?? "", headers: req.headers, body: JSON.parse(raw || "{}") as Record<string, unknown> });
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer.body));
    });
  });
  modelUrl = `http://127.0.0.1:${await listenInStudioRange(model)}`;
  const channels = new ChannelRegistry({ kv: store, credentials: new StaticCredentialReader({}), builtins: PROFILES, codexProviders: {}, claudeProviders: {} });
  channelId = channels.create({ kind: "dsh", label: "Dxx-DS", baseUrl: modelUrl, models: ["deepseek-v4-flash"], key: "sk-test" }).id;
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common"), channels });
  logs.length = 0;
  service.on("log", (line: string) => logs.push(line));
  mkdirSync(join(root, "alpha"));
  alpha = store.addWorkspace({ path: join(root, "alpha"), name: "alpha" });
});

afterEach(async () => {
  await servers.close();
  await new Promise<void>((r) => model.close(() => r()));
  store.close();
  removeTempDir(root);
});

const until = async (pred: () => boolean) => {
  for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 25));
  expect(pred()).toBe(true);
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const idle = (id: string) => ["idle", "completed"].includes(store.getSession(id)?.status ?? "");

describe("自动命名 after the first turn", () => {
  it("names the session and the task while their titles are still the ones cut from the first message", async () => {
    service.config.updateSettings({ autoTitle: { channelId } });
    const { task, session } = await service.tasks.createTask({ workspaceId: alpha.id, firstSession: { profileId: "p-ds", text: "调查一下热更逻辑\n正式桶拉不到" } });
    expect(task.title).toBe("调查一下热更逻辑");
    await until(() => store.getTask(task.id)?.title === "热更正式桶拉不到排查");
    expect(store.getSession(session!.id)?.title).toBe("热更正式桶拉不到排查");
    // Anthropic Messages under /v1, thinking off, the key both ways, the channel's first model, the project named.
    expect(asked).toHaveLength(1);
    expect(asked[0]!.url).toBe("/v1/messages");
    expect(asked[0]!.headers.authorization).toBe("Bearer sk-test");
    expect(asked[0]!.headers["x-api-key"]).toBe("sk-test");
    expect(asked[0]!.body).toMatchObject({ model: "deepseek-v4-flash", thinking: { type: "disabled" } });
    expect(String((asked[0]!.body.messages as Array<{ content: string }>)[0]!.content)).toContain("项目：alpha");
    expect(String((asked[0]!.body.messages as Array<{ content: string }>)[0]!.content)).toContain("调查一下热更逻辑\n正式桶拉不到");

    // Only after the first turn.
    await service.sessions.sendMessage(session!.id, "再看一下测试桶");
    await until(() => idle(session!.id));
    await pause(200);
    expect(asked).toHaveLength(1);
  });

  it("leaves a title someone gave alone, adds the project when asked, and does nothing when turned off", async () => {
    service.config.updateSettings({ autoTitle: { channelId, projectPrefix: true } });
    const named = await service.tasks.createTask({ workspaceId: alpha.id, title: "我起的名字", firstSession: { profileId: "p-ds", text: "看一下热更" } });
    await until(() => store.getSession(named.session!.id)?.title === "alpha · 热更正式桶拉不到排查");
    expect(store.getTask(named.task.id)?.title).toBe("我起的名字");

    service.config.updateSettings({ autoTitle: { afterFirstTurn: false } });
    const off = await service.tasks.createTask({ workspaceId: alpha.id, firstSession: { profileId: "p-ds", text: "不用起名" } });
    await until(() => idle(off.session!.id));
    await pause(200);
    expect(store.getTask(off.task.id)?.title).toBe("不用起名");
    expect(asked).toHaveLength(1);
  });

  it("keeps the titles when the model fails, and says why in host.log", async () => {
    service.config.updateSettings({ autoTitle: { channelId } });
    answer = { status: 500, body: { error: "boom" } };
    const { task, session } = await service.tasks.createTask({ workspaceId: alpha.id, firstSession: { profileId: "p-ds", text: "会失败的一句" } });
    await until(() => logs.some((l) => l.includes("auto-title") && l.includes("500")));
    expect(store.getTask(task.id)?.title).toBe("会失败的一句");
    expect(store.getSession(session!.id)?.title).toBe("会失败的一句");
    expect(logs.join("\n")).not.toContain("sk-test");
  });
});

describe("自动命名 from the session's ⋯", () => {
  it("names the session from its last 3 rounds, and only the session", async () => {
    const { task, session } = await service.tasks.createTask({ workspaceId: alpha.id, title: "任务名不动", firstSession: { profileId: "p-ds", text: "第一轮" } });
    await expect(service.titles.nameSession(session!.id)).rejects.toThrow(/设置 → 任务/);
    service.config.updateSettings({ autoTitle: { channelId, afterFirstTurn: false } });
    for (const text of ["第二轮", "第三轮", "第四轮"]) {
      await until(() => idle(session!.id));
      await service.sessions.sendMessage(session!.id, text);
    }
    await until(() => idle(session!.id));
    answer = { status: 200, body: { content: [{ type: "text", text: "标题：四轮之后的名字" }] } };
    const renamed = await service.titles.nameSession(session!.id);
    expect(renamed.title).toBe("四轮之后的名字");
    const input = String((asked.at(-1)!.body.messages as Array<{ content: string }>)[0]!.content);
    expect(input).toContain("第四轮");
    expect(input).toContain("第二轮");
    expect(input).not.toContain("第一轮");
    expect(store.getTask(task.id)?.title).toBe("任务名不动");
  });

  it("试一下 answers with the title and how long it took", async () => {
    await expect(service.titles.tryOut({})).rejects.toThrow(/先选一个渠道/);
    const out = await service.titles.tryOut({ channelId, projectPrefix: true });
    expect(out.title).toBe("survivor_io · 热更正式桶拉不到排查");
    expect(out.ms).toBeGreaterThanOrEqual(0);
    // Not saved.
    expect(service.config.settings().autoTitle.channelId).toBeNull();
  });

  it("本机 Codex: one codex exec with the prompt on stdin, its last message the title; a Codex that cannot says so", async () => {
    await expect(service.titles.tryOut({ channelId: AUTO_TITLE_LOCAL.codex })).rejects.toThrow(/本机 Codex.*不能单独提问/);
    // A stand-in for codex: notes its arguments and stdin, writes the reply where -o says.
    const fake = join(root, "fake-codex.mjs");
    const seen = join(root, "seen.json");
    writeFileSync(fake, `import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args, stdin }));
writeFileSync(args[args.indexOf("-o") + 1], "**热更正式桶清单 404**\\n");
`);
    Object.assign(servers, { execSetup: () => ({ cmd: { command: process.execPath, prefixArgs: [fake], env: {}, source: "env" }, env: process.env }) });
    const out = await service.titles.tryOut({ channelId: AUTO_TITLE_LOCAL.codex, model: "gpt-mini" });
    expect(out.title).toBe("热更正式桶清单 404");
    const { args, stdin } = JSON.parse(readFileSync(seen, "utf8")) as { args: string[]; stdin: string };
    expect(args).toEqual(expect.arrayContaining(["exec", "--ephemeral", "--ignore-user-config", "-s", "read-only", "-m", "gpt-mini"]));
    expect(stdin).toMatch(/起一个标题[\s\S]*HotUpdateManager/);
  });
});

describe("自动命名 parts", () => {
  it("cleans the model's reply into a title", () => {
    expect(cleanTitle("标题：「魔兽 roll 币规则调查」。\n解释……", 20)).toBe("魔兽 roll 币规则调查");
    expect(cleanTitle("\n\n**热更排查**", 20)).toBe("热更排查");
    expect(cleanTitle("一二三四五六七八九十", 6)).toBe("一二三四五六");
    expect(cleanTitle("   ", 20)).toBe("");
  });

  it("finds the API under the channel's address and the text of either answer", () => {
    expect(apiUrl("https://x.com/", "messages")).toBe("https://x.com/v1/messages");
    expect(apiUrl("https://x.com/v1", "responses")).toBe("https://x.com/v1/responses");
    expect(replyText({ content: [{ type: "thinking", thinking: "x" }, { type: "text", text: "A" }] })).toBe("A");
    expect(replyText({ output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: "B" }] }] })).toBe("B");
    expect(replyText({ output_text: "C" })).toBe("C");
  });

  it("cuts each part and says the project", () => {
    const text = namerInput("alpha", [{ user: "问".repeat(2000), reply: "答" }]);
    expect(text.startsWith("项目：alpha")).toBe(true);
    expect(text).toContain("问".repeat(1500) + "…");
    expect(namerInput(null, [{ user: "只有问", reply: "" }])).not.toContain("AI】");
  });

  it("reads rounds from the items: each message and the replies after it", () => {
    const base = { id: "i", sessionId: "s", seq: 0, createdAt: "", updatedAt: "" };
    const rounds = roundsOf([
      { ...base, type: "agent", markdown: "前面的", streaming: false },
      { ...base, type: "user", text: "一" },
      { ...base, type: "agent", markdown: "a", streaming: false },
      { ...base, type: "agent", markdown: "b", streaming: false },
      { ...base, type: "user", text: "二" },
    ] as never);
    expect(rounds).toEqual([
      { user: "一", reply: "a\nb" },
      { user: "二", reply: "" },
    ]);
  });

  it("asks a Responses API for a Codex channel, with the bearer key only", async () => {
    asked.length = 0;
    answer = { status: 200, body: { output: [{ type: "message", content: [{ type: "output_text", text: "响应式标题" }] }] } };
    const title = await askTitle({ api: "responses", baseUrl: `${modelUrl}/v1`, key: "k", model: "gpt-mini", auth: "bearer" }, "系统", "对话", 20);
    expect(title).toBe("响应式标题");
    expect(asked[0]!.url).toBe("/v1/responses");
    expect(asked[0]!.headers["x-api-key"]).toBeUndefined();
    expect(asked[0]!.body).toMatchObject({ model: "gpt-mini", instructions: "系统", input: "对话" });
  });

  it("checks the settings", () => {
    const yes = () => true;
    expect(mergeAutoTitle(AUTO_TITLE_DEFAULTS, { channelId: "ch-1", model: "  m ", maxChars: 12, extra: " 用英文 " }, yes)).toMatchObject({ channelId: "ch-1", model: "m", maxChars: 12, extra: "用英文" });
    expect(() => mergeAutoTitle(AUTO_TITLE_DEFAULTS, { channelId: "ch-x" }, () => false)).toThrow(/渠道/);
    // This computer's logins need no channel.
    expect(mergeAutoTitle(AUTO_TITLE_DEFAULTS, { channelId: AUTO_TITLE_LOCAL.claude }, () => false).channelId).toBe("local:claude");
    expect(askOnceArgs({ command: "codex", prefixArgs: [], env: {}, source: "path" }, "D", "D/o.txt", null).at(-1)).toBe("-");
    expect(() => mergeAutoTitle(AUTO_TITLE_DEFAULTS, { maxChars: 2 }, yes)).toThrow(/最多几个字/);
    expect(() => mergeAutoTitle(AUTO_TITLE_DEFAULTS, { projectPrefix: "yes" }, yes)).toThrow(/projectPrefix/);
  });
});

describe("任务列表的设置", () => {
  it("keeps the 看板 tab setting, 快捷标签 and 钉住的任务", () => {
    expect(service.config.settings()).toMatchObject({ showBoard: true, quickFilters: [], pinnedTasks: [] });
    service.config.updateSettings({ showBoard: false });
    expect(service.config.settings().showBoard).toBe(false);

    const saved = service.config.updateSettings({
      quickFilters: [
        { name: "dev", chips: [{ kind: "workspace", value: alpha.id }], text: "!hi" },
        { name: "停着", chips: [{ kind: "status", value: "idle", neg: true }], text: "" },
        { name: "dev", chips: [], text: "换掉同名的" },
      ],
    }).quickFilters;
    expect(saved.map((q) => [q.name, q.text])).toEqual([
      ["dev", "换掉同名的"],
      ["停着", ""],
    ]);
    expect(saved[1]!.chips).toEqual([{ kind: "status", value: "idle", neg: true }]);
    expect(saved[0]!.id).toMatch(/^qf-/);
    expect(() => service.config.updateSettings({ quickFilters: [{ name: "空的", chips: [], text: "" }] })).toThrow(/chips or text/);
    expect(() => service.config.updateSettings({ quickFilters: [{ name: "x", chips: [{ kind: "nope", value: "1" }] }] })).toThrow(/chips are/);

    const a = store.createTask({ title: "a", workspaceId: alpha.id });
    const b = store.createTask({ title: "b", workspaceId: alpha.id });
    expect(service.config.updateSettings({ pinnedTasks: [b.id, a.id, b.id, "task-gone"] }).pinnedTasks).toEqual([b.id, a.id]);
    store.updateTask(a.id, { archivedAt: new Date().toISOString() });
    expect(service.config.settings().pinnedTasks).toEqual([b.id]);
  });

  it("关注 (R6-37): absent until written, a patch per task, archived and gone ones dropped", () => {
    expect(service.config.settings()).not.toHaveProperty("attention");
    const a = store.createTask({ title: "a", workspaceId: alpha.id });
    const b = store.createTask({ title: "b", workspaceId: alpha.id });
    expect(service.config.updateSettings({ attention: {} }).attention).toEqual({});
    expect(service.config.updateSettings({ attention: { [a.id]: "track", [b.id]: "quiet", "task-gone": "also" } }).attention).toEqual({ [a.id]: "track", [b.id]: "quiet" });
    // Another window's patch leaves the rest; null is 正常 again.
    expect(service.config.updateSettings({ attention: { [a.id]: null, [b.id]: "also" } }).attention).toEqual({ [b.id]: "also" });
    expect(() => service.config.updateSettings({ attention: { [a.id]: "loud" } })).toThrow(/track \| also \| quiet/);
    expect(() => service.config.updateSettings({ attention: [a.id] })).toThrow(/attention must map/);
    store.updateTask(b.id, { archivedAt: new Date().toISOString() });
    expect(service.config.settings().attention).toEqual({});
  });
});
