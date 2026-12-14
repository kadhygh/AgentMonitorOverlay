import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listenInStudioRange, removeTempDir } from "@amo-studio/testkit";
import { clientVersionOf, fetchSiteCatalog, mergeCatalog, prepareChannelCatalog, siteEfforts } from "./channel-catalog.js";

// R6-10: a Codex channel's own catalog — the site's (as Sub2API answers Codex), with the person's models' efforts in.

const SITE = [
  { slug: "gpt-6-astra", default_reasoning_level: "medium", supported_reasoning_levels: [{ effort: "low", description: "" }, { effort: "medium", description: "" }], context_window: 997500, model_messages: { instructions_template: "You are Codex." } },
  { slug: "gpt-6.3-astra", default_reasoning_level: "none", supported_reasoning_levels: [{ effort: "none", description: "" }], input_modalities: ["text"], supports_reasoning_effort_updates: false },
];

let server: Server;
let base = "";
const asked: Array<{ url: string; auth: string | undefined }> = [];
let answer: { status: number; body: unknown } = { status: 200, body: { models: SITE } };

beforeAll(async () => {
  server = createServer((req, res) => {
    asked.push({ url: req.url ?? "", auth: req.headers.authorization });
    res.writeHead(answer.status, { "content-type": "application/json" });
    res.end(JSON.stringify(answer.body));
  });
  base = `http://127.0.0.1:${await listenInStudioRange(server)}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("channel catalog (R6-10)", () => {
  it("puts the person's efforts over the site's, adds models the site does not list, leaves the rest alone", () => {
    const merged = mergeCatalog(SITE, [
      { model: "gpt-6.3-astra", efforts: ["low", "medium", "high", "xhigh"] },
      { model: "gpt-7-new", efforts: ["high"], defaultEffort: "high" },
    ]);
    expect(merged.map((m) => m.slug)).toEqual(["gpt-6-astra", "gpt-6.3-astra", "gpt-7-new"]);
    // The rest as the site gives them; fields an entry leaves out (Codex refuses a catalog without them) filled in.
    expect(merged[0]).toMatchObject(SITE[0]!);
    expect(merged[0]).toMatchObject({ support_verbosity: true, shell_type: "unified_exec", truncation_policy: { mode: "bytes", limit: 10000 } });
    expect(merged[1]).toMatchObject({ default_reasoning_level: "medium", supports_reasoning_effort_updates: true, input_modalities: ["text"] });
    expect(siteEfforts(merged[1]!).siteEfforts).toEqual(["low", "medium", "high", "xhigh"]);
    expect(merged[2]).toMatchObject({ slug: "gpt-7-new", default_reasoning_level: "high", shell_type: "unified_exec", context_window: 272000 });
    // An entry without the system prompt Codex needs, and an added model, borrow the catalog's first one.
    expect(merged[1]!.model_messages).toEqual({ instructions_template: "You are Codex." });
    expect(merged[2]!.model_messages).toEqual({ instructions_template: "You are Codex." });
  });
  it("gives a model Codex's Fast tier when the person ticked it, and leaves the site's tiers otherwise (R6-11)", () => {
    const site = [
      { slug: "a", service_tiers: [{ id: "ultrafast", name: "Ultrafast", description: "u" }] },
      { slug: "b", service_tiers: [{ id: "priority", name: "Fast", description: "site's" }] },
      { slug: "c", service_tiers: [{ id: "priority", name: "Fast", description: "site's" }] },
    ];
    const merged = mergeCatalog(site, [
      { model: "a", efforts: ["low"], fast: true },
      { model: "b", efforts: ["low"], fast: true },
      { model: "c", efforts: ["low"] },
      { model: "d", efforts: ["low"], fast: true },
    ]);
    const tiers = (i: number) => (merged[i]!.service_tiers as Array<{ id: string }>).map((t) => t.id);
    expect(tiers(0)).toEqual(["ultrafast", "priority"]);
    expect(tiers(1)).toEqual(["priority"]);
    expect(merged[1]!.service_tiers).toEqual([{ id: "priority", name: "Fast", description: "Priority processing for lower latency." }]);
    expect(merged[2]!.service_tiers).toEqual(site[2]!.service_tiers);
    expect(tiers(3)).toEqual(["priority"]);
  });

  it("asks the site the way Codex does, and never puts the key in an error", async () => {
    asked.length = 0;
    answer = { status: 200, body: { models: SITE } };
    const list = await fetchSiteCatalog(`${base}/`, "sk-secret", "0.177.3");
    expect(list.map(siteEfforts)).toEqual([
      { model: "gpt-6-astra", siteEfforts: ["low", "medium"], siteDefault: "medium" },
      { model: "gpt-6.3-astra", siteEfforts: ["none"], siteDefault: "none" },
    ]);
    expect(asked).toEqual([{ url: "/models?client_version=0.177.3", auth: "Bearer sk-secret" }]);
    answer = { status: 200, body: { data: [{ id: "x" }] } };
    await expect(fetchSiteCatalog(base, "sk-secret", "0.177.3")).rejects.toThrow(/没有 Codex 的型号目录/);
    answer = { status: 401, body: { error: "sk-secret is wrong" } };
    await expect(fetchSiteCatalog(base, "sk-secret", "0.177.3")).rejects.toThrow(/回答 401/);
    expect(clientVersionOf("codex-cli 0.177.3\n")).toBe("0.177.3");
    expect(clientVersionOf("codex")).toBeNull();
  });

  it("writes the catalog from the site, then from the saved answer when the site is away, else only the person's models", async () => {
    const dir = mkdtempSync(join(tmpdir(), "amo-catalog-"));
    try {
      const efforts = [{ model: "gpt-6.3-astra", efforts: ["low", "high"] }];
      const read = (p: string) => (JSON.parse(readFileSync(p, "utf8")) as { models: Array<{ slug: string; default_reasoning_level: string }> }).models;
      answer = { status: 200, body: { models: SITE } };
      const first = await prepareChannelCatalog({ dir, profileId: "ch-1", baseUrl: base, key: "sk", clientVersion: "0.177.3", modelEfforts: efforts });
      expect(first).toEqual({ path: join(dir, "ch-1.json"), source: "site" });
      expect(read(first.path).map((m) => [m.slug, m.default_reasoning_level])).toEqual([["gpt-6-astra", "medium"], ["gpt-6.3-astra", "low"]]);

      answer = { status: 503, body: {} };
      const saved = await prepareChannelCatalog({ dir, profileId: "ch-1", baseUrl: base, key: "sk", clientVersion: "0.177.3", modelEfforts: efforts });
      expect(saved).toMatchObject({ source: "saved", problem: expect.stringMatching(/503/) });
      expect(read(saved.path).map((m) => m.slug)).toEqual(["gpt-6-astra", "gpt-6.3-astra"]);

      const own = await prepareChannelCatalog({ dir, profileId: "ch-2", baseUrl: base, key: null, clientVersion: "0.177.3", modelEfforts: efforts });
      expect(own).toMatchObject({ source: "own", problem: "这个渠道没有 Key" });
      expect(read(own.path).map((m) => m.slug)).toEqual(["gpt-6.3-astra"]);
    } finally {
      removeTempDir(dir);
    }
  });
});
