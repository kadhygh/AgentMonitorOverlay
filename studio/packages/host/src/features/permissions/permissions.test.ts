import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelProfile, PermissionRuleInput } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import type { ApprovalAsk } from "../../core/approval-rules.js";
import { amoToolsFor } from "../../mcp/tools.js";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";

// 审批规则 (R5-3): the rules of a project and 全局, what a request gets, and what is kept of it. The runtimes' side is in
// their own tests.

const PROFILES: ModelProfile[] = [{ id: "p", label: "P", runtime: "codex", provider: "x", model: "m" }];
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "amo-rules-"));
  cleanups.push(() => removeTempDir(root));
  const store = new Store(join(root, "studio.db"));
  const servers = new FakeServers(PROFILES);
  const service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  cleanups.push(async () => {
    await servers.close();
    store.close();
  });
  const project = (name: string) => {
    const path = join(root, name);
    mkdirSync(path);
    return store.addWorkspace({ name, path });
  };
  const a = project("a");
  const b = project("b");
  const session = (workspaceId: string, permission?: string) => store.createSession({ taskId: null, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "p", workspaceId, title: "s", status: "idle", writer: "workbench", runtimeRef: null, options: permission ? { permission } : {} }).id;
  const key = (label: string) => service.permissions.state().projects.find((p) => p.label === label)!.key;
  const ask = (sessionId: string, text: string, more: Partial<ApprovalAsk> = {}) => service.permissions.check({ sessionId, approvalId: text, kind: "command", text, shell: "bash", ...more });
  const save = (...rules: Partial<PermissionRuleInput>[]) => service.permissions.create({ rules: rules.map((r) => ({ effect: "allow", kind: "prefix", project: null, ...r })) });
  return { root, store, service, a, b, session, key, ask, save };
}

describe("审批规则", () => {
  it("starts with nothing allowed and the four groups on; agents get no tool for it", () => {
    const { service, session, a, ask } = setup();
    expect(service.permissions.state()).toMatchObject({ rules: [], groups: [{ enabled: true }, { enabled: true }, { enabled: true }, { enabled: true }] });
    expect(ask(session(a.id), "git status")).toBeNull();
    const tools = amoToolsFor(service, { sessionId: session(a.id) } as never).map((t) => t.name);
    expect(tools).toContain("amo_whoami");
    expect(tools.filter((t) => /permission|rule/.test(t))).toEqual([]);
  });

  it("keeps a project's rules to it; a 全局 one can be off in one project; 总是问我 wins", async () => {
    const { service, session, a, b, key, ask, save } = setup();
    const [inA, inB] = [session(a.id), session(b.id)];
    await save({ text: "git diff", project: key("a") }, { text: "git log" });
    expect(ask(inA, "git diff")).toEqual([{ id: expect.any(String), label: "git diff …" }]);
    expect(ask(inB, "git diff")).toBeNull();
    expect(ask(inA, "git diff", { cwd: b.path })).toBeNull();
    expect(ask(inB, "git log")).not.toBeNull();
    const log = service.permissions.state().rules.find((r) => r.text === "git log")!;
    service.permissions.update(log.id, { offIn: [key("b")] });
    expect(ask(inB, "git log")).toBeNull();
    expect(ask(inA, "git log")).not.toBeNull();
    await save({ text: "git log", effect: "ask", project: key("a") });
    expect(ask(inA, "git log")).toBeNull();
    expect(service.permissions.trial({ command: "git log", project: key("a") })).toMatchObject({ allowed: false, why: "「总是问我」：git log …" });
    service.permissions.remove(service.permissions.state().rules.find((r) => r.text === "git diff")!.id);
    expect(ask(inA, "git diff")).toBeNull();
  });

  it("does not count in 只读 and 只做计划, and asks when the rules cannot be read", async () => {
    const { store, session, a, ask, save } = setup();
    await save({ text: "git diff" });
    for (const p of ["read-only", "plan"]) expect(ask(session(a.id, p), "git diff")).toBeNull();
    const s = session(a.id, "ask");
    expect(ask(s, "git diff")).not.toBeNull();
    store.db.prepare("UPDATE permission_rules SET body = '{'").run();
    expect(ask(s, "git diff")).toBeNull();
    expect(ask("gone", "git diff")).toBeNull();
  });

  it("previews a batch command without logging an approval or leaving a waiting request", async () => {
    const { service, session, a, key, save } = setup();
    const s = session(a.id);
    await save({ text: "rg", project: key("a") });
    const logBefore = service.store.listPermissionLog();
    const file = join(a.path, "notes.md").replace(/\\/g, "/");
    const allowed = service.permissions.preview({ sessionId: s, approvalId: "batch-allowed", kind: "command", text: `rg --no-config --files -- '${file}'`, shell: null, cwd: a.path });
    expect(allowed).toEqual([{ id: expect.any(String), label: "rg …" }]);
    expect(service.store.listPermissionLog()).toEqual(logBefore);

    expect(service.permissions.preview({ sessionId: s, approvalId: "batch-denied", kind: "command", text: "python -c 'print(1)'", shell: "bash", cwd: a.path })).toBeNull();
    expect(service.permissions.proposal(s, "batch-denied").parts).toEqual([]);
    expect(service.store.listPermissionLog()).toEqual(logBefore);
  });

  it("records what a rule let through with the whole command, and counts it", async () => {
    const { store, service, session, a, ask, save } = setup();
    await save({ text: "git diff" });
    const s = session(a.id);
    const long = `git diff ${"x".repeat(3000)}`;
    ask(s, long);
    expect(store.listPermissionLog()).toMatchObject([{ sessionId: s, text: long, by: "rule", state: "accepted" }]);
    expect(service.permissions.state().rules[0]).toMatchObject({ used: 1, lastText: long.slice(0, 500) });
  });

  it("a 工作流脚本 rule and a python one of the same file are two things", async () => {
    const { service, session, a, ask, save } = setup();
    const s = session(a.id);
    const flow = join(a.path, "scripts", "run_batch_workflow.py").replace(/\\/g, "/");
    mkdirSync(join(a.path, "scripts"));
    writeFileSync(flow, "log('x')\n");
    const workflow = (path: string, more: Partial<ApprovalAsk> = {}) => ask(s, path, { kind: "workflow", shell: null, ...more });
    await save({ kind: "script", text: `python "${flow}"` });
    expect(workflow(flow)).toBeNull();
    await save({ kind: "workflow", text: flow });
    expect(workflow(flow)).toEqual([{ id: expect.any(String), label: `工作流 ${flow} …` }]);
    expect(workflow(flow.replace(/\//g, "\\").toUpperCase())).not.toBeNull();
    expect(workflow(flow.replace("run_batch", "run_v2_surgery"))).toBeNull();
    expect(workflow("scripts/run_batch_workflow.py")).toBeNull();
    expect(workflow(flow.replace("/scripts/", "/scripts/../scripts/"))).toBeNull();
    // The project's rule counts where the workflow runs in the project, and (R5-9) by where the script is when that is
    // not known; run from another project's folder, by that project's rules (the re-review #1451).
    service.permissions.remove(service.permissions.state().rules.find((r) => r.kind === "workflow")!.id);
    const key = service.permissions.state().projects.find((p) => p.label === "a")!.key;
    await save({ kind: "workflow", text: flow, project: key });
    expect(workflow(flow)).not.toBeNull();
    expect(workflow(flow, { cwd: join(a.path, "..", "b") })).toBeNull();
    expect(workflow(flow, { cwd: null })).not.toBeNull();
    // A script outside the project: not by its rule.
    const other = join(a.path, "..", "elsewhere.py").replace(/\\/g, "/");
    writeFileSync(other, "x");
    await save({ kind: "workflow", text: other, project: key });
    expect(workflow(other, { cwd: null })).toBeNull();
    expect(workflow(other)).not.toBeNull();
    // The python rule still does not run it as a workflow, nor the workflow rule as python.
    expect(ask(s, `python "${flow}" ch1`, { shell: "powershell" })).not.toBeNull();
    service.permissions.remove(service.permissions.state().rules.find((r) => r.kind === "script")!.id);
    expect(ask(s, `python "${flow}" ch1`, { shell: "powershell" })).toBeNull();
    await expect(save({ kind: "workflow", text: "scripts/run_batch_workflow.py" })).rejects.toThrow("完整路径");
    await expect(save({ kind: "workflow", text: flow, effect: "ask" })).rejects.toThrow("只能是允许");
  });

  it("R5-9: a request whose folder is not known: the script's project's script rule, full paths only; the card offers that", async () => {
    const { service, session, a, key, ask, save } = setup();
    const s = session(a.id);
    mkdirSync(join(a.path, "scripts"));
    const check = join(a.path, "scripts", "check_chapter.py").replace(/\\/g, "/");
    const chapter = join(a.path, "x.md").replace(/\\/g, "/");
    writeFileSync(check, "x");
    writeFileSync(chapter, "x");
    const sub = (text: string) => ask(s, text, { shell: "powershell", cwd: null });
    await save({ text: "Get-ChildItem", project: key("a") }, { text: "rg" });
    // Asked, and the card offers the script with its project: the session's, which holds it.
    expect(sub(`python "${check}" "${chapter}"`)).toBeNull();
    const offer = service.permissions.proposal(s, `python "${check}" "${chapter}"`);
    expect(offer).toMatchObject({ project: { key: key("a") }, parts: [{ choices: [{ kind: "script", text: `python "${check}"` }] }] });
    await save({ kind: "script", text: `python "${check}"`, project: key("a") });
    expect(sub(`python "${check}" "${chapter}" 12`)).toEqual([{ id: expect.any(String), label: `python "${check}" …` }]);
    // A relative path, a prefix rule (project or 全局): asked.
    for (const text of [`python "${check}" x.md`, "Get-ChildItem scripts", "rg x", `rg x ${chapter}`]) expect(sub(text), text).toBeNull();
    // 总是问我 still wins.
    await save({ kind: "prefix", text: "python", effect: "ask" });
    expect(sub(`python "${check}" "${chapter}"`)).toBeNull();
    const why = service.permissions.proposal(s, "rg x");
    expect(why).toMatchObject({ parts: [], why: expect.stringContaining("看不出来") });
  });

  it("R5-9: the script's place is looked at only when the folder is not known; a 全局 rule off in the session's project stays off", async () => {
    const { root, service, session, a, b, key, ask, save } = setup();
    const tools = join(root, "tools");
    mkdirSync(tools);
    mkdirSync(join(b.path, "scripts"));
    const shared = join(tools, "check.py").replace(/\\/g, "/");
    const inB = join(b.path, "scripts", "check.py").replace(/\\/g, "/");
    const flow = join(tools, "flow.py").replace(/\\/g, "/");
    for (const f of [shared, inB, flow]) writeFileSync(f, "x");
    const [sa, sb] = [session(a.id), session(b.id)];
    const sub = (s: string, text: string, more: Partial<ApprovalAsk> = {}) => ask(s, text, { shell: "powershell", cwd: null, ...more });
    // 全局 rules switched off in a: off for a's session, and for its sub-agents too; on in b.
    await save({ kind: "script", text: `python "${shared}"` }, { kind: "workflow", text: flow });
    for (const r of service.permissions.state().rules) service.permissions.update(r.id, { offIn: [key("a")] });
    expect(ask(sa, `python "${shared}" ch1`, { shell: "powershell" })).toBeNull();
    expect(sub(sa, `python "${shared}" ch1`)).toBeNull();
    expect(ask(sa, flow, { kind: "workflow", shell: null })).toBeNull();
    expect(sub(sa, flow, { kind: "workflow", shell: null })).toBeNull();
    expect(ask(sb, `python "${shared}" ch1`, { shell: "powershell" })).not.toBeNull();
    expect(sub(sb, `python "${shared}" ch1`)).not.toBeNull();
    expect(sub(sb, flow, { kind: "workflow", shell: null })).not.toBeNull();
    // b's rule for b's script: a's own session goes by a's rules only; a sub-agent of a's, not known where, by the script's.
    await save({ kind: "script", text: `python "${inB}"`, project: key("b") });
    expect(ask(sa, `python "${inB}" ch1`, { shell: "powershell" })).toBeNull();
    expect(ask(sb, `python "${inB}" ch1`, { shell: "powershell" })).not.toBeNull();
    expect(sub(sa, `python "${inB}" ch1`)).not.toBeNull();
    // 总是问我 of the session's project.
    await save({ kind: "prefix", text: "python", effect: "ask", project: key("a") });
    expect(sub(sa, `python "${inB}" ch1`)).toBeNull();
    expect(sub(sb, `python "${inB}" ch1`)).not.toBeNull();
  });

  it("saves all or none, and refuses what it would never let through", async () => {
    const { service, save } = setup();
    await expect(save({ text: "git diff" }, { text: "python" })).rejects.toThrow("能跑任意代码");
    await expect(save({ text: "git diff", project: "git:nowhere" })).rejects.toThrow("没有这个项目");
    expect(service.permissions.state().rules).toEqual([]);
    await save({ text: "git diff" });
    await save({ text: "git diff" });
    expect(service.permissions.state().rules).toHaveLength(1);
  });
});
