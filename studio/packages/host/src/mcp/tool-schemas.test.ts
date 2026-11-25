import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ModelProfile } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { FEATURES } from "../features/index.js";
import { CodexRuntime } from "../runtime/codex/codex-runtime.js";
import { FakeServers } from "../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../service.js";
import { Store } from "../store/store.js";
import { AGY_TOOL_BYTES, agyTools } from "./agy-tools.js";
import { createAmoMcpServer } from "./amo-mcp.js";
import { textOf, toolContext, type AmoTool } from "./tool-kit.js";

// Every AMO tool's JSON Schema, as the MCP SDK lists it, stays within what every client takes (2026-11-25): no `const`,
// no `"null"` type, no typed additionalProperties — the first guess for the 3 tools Gemini on agy did not show. And what
// an agy session gets (agy-tools.ts): every definition, measured as agy caches it, under AGY_TOOL_BYTES.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];
type Listed = { name: string; description?: string; inputSchema: Record<string, unknown> };
let root: string;
let store: Store;
let tools: AmoTool[];
let listed: Listed[];
let agyListed: Listed[];
let service: HostService;

/** The tools as an MCP client lists them. */
async function list(defs: readonly AmoTool[]): Promise<Listed[]> {
  const server = new McpServer({ name: "amo", version: "0" });
  for (const t of defs) server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: t.inputSchema }, (args: Record<string, unknown>) => t.run(args));
  return listFrom(server);
}

async function listFrom(server: McpServer): Promise<Listed[]> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "amo-test", version: "0" });
  await client.connect(b);
  const out = (await client.listTools()).tools as Listed[];
  await client.close();
  await server.close();
  return out;
}

/** A definition's size as agy caches it (~/.gemini/antigravity-cli/mcp/<server>/<tool>.json: name, description, parameters with its $schema). */
const agyBytes = (t: Listed): number => Buffer.byteLength(JSON.stringify({ name: t.name, description: t.description ?? "", parameters: t.inputSchema }));

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-tool-schemas-"));
  store = new Store(join(root, "studio.db"));
  service = new HostService(store, new CodexRuntime({ store, servers: new FakeServers(PROFILES), profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  // All of them: every feature (also those off by default) and the scheduler's own schedule_propose.
  vi.spyOn(service.planning, "isSchedulerSession").mockReturnValue(true);
  const ctx = toolContext(service, { sessionId: "s-any" });
  tools = FEATURES.flatMap((f) => f.tools?.(ctx) ?? []);
  listed = await list(tools);
  agyListed = await list(agyTools(tools));
});

afterAll(() => {
  store.close();
  removeTempDir(root);
});

/** Where a schema uses what agy refuses: `const`, a `"null"` type, an additionalProperties other than {} or true. */
function refused(schema: unknown, path = ""): string[] {
  if (Array.isArray(schema)) return schema.flatMap((s, i) => refused(s, `${path}[${i}]`));
  if (!schema || typeof schema !== "object") return [];
  const s = schema as Record<string, unknown>;
  const out: string[] = [];
  if ("const" in s) out.push(`${path}: const`);
  if (s.type === "null" || (Array.isArray(s.type) && s.type.includes("null"))) out.push(`${path}: type null`);
  if ("additionalProperties" in s) {
    const ap = s.additionalProperties;
    if (!(ap === true || (ap && typeof ap === "object" && !Array.isArray(ap) && Object.keys(ap).length === 0))) out.push(`${path}: additionalProperties ${JSON.stringify(ap)}`);
  }
  for (const [k, v] of Object.entries(s)) out.push(...refused(v, `${path}.${k}`));
  return out;
}

/** An enum value of "" anywhere in a schema (Gemini may not take it, ybf 2026-11-25). */
const emptyEnum = (schema: unknown): boolean =>
  Array.isArray(schema) ? schema.some(emptyEnum) : !!schema && typeof schema === "object" && Object.entries(schema).some(([k, v]) => (k === "enum" && Array.isArray(v) && v.includes("")) || emptyEnum(v));

describe("AMO tools' JSON Schemas", () => {
  it("lists every tool, none with const, a null type, a typed additionalProperties or an empty enum value", () => {
    expect(listed.length).toBe(tools.length);
    expect(listed.map((t) => t.name)).toEqual(expect.arrayContaining(["cowork_post", "cowork_matter", "session_start", "schedule_propose"]));
    const bad = listed.flatMap((t) => refused(t.inputSchema).map((p) => `${t.name}${p}`));
    expect(bad).toEqual([]);
    expect(listed.filter((t) => emptyEnum(t.inputSchema)).map((t) => t.name)).toEqual([]);
  });

  it("the check finds each of the three forms", () => {
    expect(refused({ properties: { h: { anyOf: [{ const: true, type: "boolean" }] } } })).toEqual([".properties.h.anyOf[0]: const"]);
    expect(refused({ properties: { b: { type: ["string", "null"] }, g: { anyOf: [{ type: "null" }] } } })).toEqual([".properties.b: type null", ".properties.g.anyOf[0]: type null"]);
    expect(refused({ properties: { m: { additionalProperties: { type: "boolean" } } } })).toEqual([".properties.m: additionalProperties {\"type\":\"boolean\"}"]);
    expect(refused({ additionalProperties: false, properties: { m: { additionalProperties: {} } } })).toEqual([": additionalProperties false"]);
    expect(emptyEnum({ properties: { g: { type: "string", enum: ["", "red"] } } })).toBe(true);
  });

  it("cowork_matter clears blocker with \"\" and gate with \"none\", and still takes null and \"\" for that", () => {
    const shape = z.object(tools.find((t) => t.name === "cowork_matter")!.inputSchema);
    expect(shape.parse({ action: "update", matter: "事项 1", blocker: null, gate: null })).toMatchObject({ blocker: "", gate: "none" });
    expect(shape.parse({ action: "update", matter: "事项 1", blocker: "", gate: "" })).toMatchObject({ blocker: "", gate: "none" });
    expect(shape.parse({ action: "update", matter: "事项 1", gate: "none" })).toMatchObject({ gate: "none" });
    expect(shape.parse({ action: "update", matter: "事项 1", blocker: "卡在 事项 2", gate: "master" })).toMatchObject({ blocker: "卡在 事项 2", gate: "master" });
    expect(shape.parse({ action: "update", matter: "事项 1" })).not.toHaveProperty("blocker");
    expect(shape.safeParse({ action: "update", gate: "nope" }).success).toBe(false);
  });

  it("cowork_post takes handled true and a list of seqs; session_start's mcp takes a map", () => {
    const post = z.object(tools.find((t) => t.name === "cowork_post")!.inputSchema);
    expect(post.parse({ body: "x", handled: true }).handled).toBe(true);
    expect(post.parse({ body: "x", handled: [7, "#9"] }).handled).toEqual([7, "#9"]);
    const start = z.object(tools.find((t) => t.name === "session_start")!.inputSchema);
    expect(start.parse({ text: "x", mcp: { playwright: true } }).mcp).toEqual({ playwright: true });
  });
});

describe("AMO tools for Gemini on agy", () => {
  it("the measure matches what ybf read from agy's cache for a tool unchanged since (duty_save, 2632 bytes)", () => {
    expect(agyBytes(listed.find((t) => t.name === "duty_save")!)).toBe(2632);
  });

  it("every tool's definition is at most AGY_TOOL_BYTES; the three briefed ones under 2400", () => {
    expect(agyListed.map((t) => t.name)).toEqual(listed.map((t) => t.name));
    const over = agyListed.filter((t) => agyBytes(t) > AGY_TOOL_BYTES).map((t) => `${t.name} ${agyBytes(t)}`);
    expect(over).toEqual([]);
    for (const name of ["cowork_post", "cowork_matter", "session_start"]) expect(agyBytes(agyListed.find((t) => t.name === name)!), name).toBeLessThan(2400);
    // Elsewhere they keep their whole descriptions.
    expect(listed.find((t) => t.name === "session_start")!.description).toBe(tools.find((t) => t.name === "session_start")!.description);
    expect(agyBytes(listed.find((t) => t.name === "session_start")!)).toBeGreaterThan(AGY_TOOL_BYTES);
  });

  it("amo_guide's collab section carries the whole descriptions there, and only there", async () => {
    const guide = agyTools(tools).find((t) => t.name === "amo_guide")!;
    const collab = (await guide.run({ section: "collab" })).content.map(textOf).join("");
    for (const name of ["cowork_post", "cowork_matter", "session_start"]) expect(collab).toContain(tools.find((t) => t.name === name)!.description);
    expect(collab.startsWith((await tools.find((t) => t.name === "amo_guide")!.run({ section: "collab" })).content.map(textOf).join(""))).toBe(true);
    expect((await guide.run({ section: "tasks" })).content.map(textOf).join("")).not.toContain("完整说明");
    for (const name of ["cowork_post", "cowork_matter", "session_start"]) expect(guide.description).toContain(name);
    for (const name of ["cowork_post", "cowork_matter", "session_start"]) expect(agyListed.find((t) => t.name === name)!.description).toContain("amo_guide section collab");
  });

  it("the Host's /mcp gives an agy session the short ones, and a session of another runtime the whole ones", async () => {
    mkdirSync(join(root, "alpha"), { recursive: true });
    const ws = service.projects.addWorkspace({ path: join(root, "alpha") });
    const task = store.createTask({ title: "t", workspaceId: ws.id });
    const session = (runtime: "agy" | "codex") => store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", runtime, profileId: "p-ds", workspaceId: ws.id, title: runtime, status: "idle", writer: "workbench", runtimeRef: `r-${runtime}` }).id;
    const described = async (sessionId: string) => (await listFrom(createAmoMcpServer(service, { sessionId }))).find((t) => t.name === "session_start")!.description;
    const brief = tools.find((t) => t.name === "session_start")!.brief;
    expect(await described(session("agy"))).toBe(brief);
    expect(await described(session("codex"))).toBe(tools.find((t) => t.name === "session_start")!.description);
  });
});
