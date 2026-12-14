import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CODEX_FAST_TIER, codexDefaultEffort, type CodexModelEffort } from "@amo-studio/protocol";

// 渠道里给型号填思考强度 (R6-10, 2026-12-14, plans/channel-effort.md). A third-party site's catalog for Codex can list a
// model's efforts wrong: Sub2API gave gpt-6.3-astra only "none", Codex sent effort "none" and the site's 极速版 group
// refused it (upstream_error). Codex holds an effort to what the catalog lists — an effort sent in thread/start or
// turn/start became "none" again on the person's app-server (checked 12-14) — but follows a catalog given with
// `model_catalog_json`. So a Codex channel with models the person gave efforts gets its own catalog: the site's whole
// catalog (model_catalog_json replaces Codex's list, it does not add to it; the user: 启动时向网址要完整目录，只改人填的型号),
// with those models' efforts put in. Written in the data dir before the channel's app-server starts.

/** What a catalog entry is to us: Codex's ModelInfo JSON, of which only a few fields are touched. */
type CatalogModel = Record<string, unknown> & { slug: string };

const LEVEL_TEXT: Record<string, string> = {
  low: "Fast responses with lighter reasoning",
  medium: "Balances speed and reasoning depth for everyday tasks",
  high: "Greater reasoning depth for complex problems",
  xhigh: "Extra high reasoning depth for complex problems",
  max: "Maximum reasoning depth for the hardest problems",
  ultra: "Maximum reasoning with automatic task delegation",
};

/**
 * What Codex 0.177 itself assumes for a model it does not know, as Sub2API also describes one (text only, 272k window,
 * unified exec): a model the site does not list, and the fields a site's entry leaves out. Codex refuses a catalog file
 * with a field missing and the app-server does not start at all (e2e, 12-14: `missing field support_verbosity`), so
 * every entry is filled up from this.
 */
function templateModel(slug: string): CatalogModel {
  return {
    slug,
    display_name: slug,
    description: "",
    default_reasoning_level: "medium",
    supported_reasoning_levels: [],
    shell_type: "unified_exec",
    visibility: "list",
    supported_in_api: true,
    priority: 50,
    additional_speed_tiers: [],
    service_tiers: [],
    availability_nux: null,
    upgrade: null,
    include_skills_usage_instructions: false,
    include_plugin_usage_instructions: false,
    include_apps_usage_instructions: false,
    default_reasoning_summary: "auto",
    support_verbosity: true,
    default_verbosity: "low",
    apply_patch_tool_type: null,
    web_search_tool_type: "text",
    truncation_policy: { mode: "bytes", limit: 10000 },
    supports_image_detail_original: false,
    context_window: 272000,
    max_context_window: 272000,
    effective_context_window_percent: 95,
    experimental_supported_tools: [],
    input_modalities: ["text"],
    supports_search_tool: false,
    supports_experimental_context: false,
    use_responses_lite: false,
    supports_reasoning_effort_updates: false,
    node_repl_auto_review_required: false,
    node_repl_disabled: false,
  };
}

/**
 * The catalog with the person's models' efforts put in; their models the site does not list are added at the end.
 * Fields an entry leaves out are filled from templateModel; what the site gives is kept.
 */
export function mergeCatalog(site: readonly CatalogModel[], given: readonly CodexModelEffort[]): CatalogModel[] {
  const bySlug = new Map(given.map((g) => [g.model, g]));
  const withEfforts = (m: CatalogModel, g: CodexModelEffort): CatalogModel => ({
    ...m,
    supported_reasoning_levels: g.efforts.map((effort) => ({ effort, description: LEVEL_TEXT[effort] ?? effort })),
    default_reasoning_level: codexDefaultEffort(g),
    supports_reasoning_effort_updates: true,
    // R6-11: Codex sends `service_tier: "priority"` only for a model whose entry lists the tier (checked 12-14 against a
    // fake upstream: turn/start serviceTier "priority" on an entry without it went out as no tier at all). Unticked =
    // the site's own tiers.
    ...(g.fast ? { service_tiers: [...((m.service_tiers as Array<{ id?: unknown }> | undefined) ?? []).filter((t) => t?.id !== CODEX_FAST_TIER.id), { ...CODEX_FAST_TIER }] } : {}),
  });
  // Codex also refuses an entry with neither `base_instructions` nor `model_messages.instructions_template` (its system
  // prompt). Studio cannot write one, so such an entry, and a model the person added, borrows the first one the catalog
  // has (Sub2API gives every model the same `model_messages`). With none at all Codex refuses the file, and the server
  // starts without it (server-manager.ts).
  const hasInstructions = (m: CatalogModel) => typeof m.base_instructions === "string" || typeof (m.model_messages as { instructions_template?: unknown } | undefined)?.instructions_template === "string";
  const donor = site.find(hasInstructions);
  const borrowed = donor ? { ...(donor.base_instructions !== undefined ? { base_instructions: donor.base_instructions } : {}), ...(donor.model_messages !== undefined ? { model_messages: donor.model_messages } : {}) } : {};
  const full = (m: CatalogModel): CatalogModel => ({ ...templateModel(m.slug), ...(hasInstructions(m) ? {} : borrowed), ...m });
  const out = site.map((m) => (bySlug.has(m.slug) ? withEfforts(full(m), bySlug.get(m.slug)!) : full(m)));
  for (const g of given) if (!site.some((m) => m.slug === g.model)) out.push(withEfforts({ ...templateModel(g.model), ...borrowed, description: "Added in AMO Studio (渠道设置)" }, g));
  return out;
}

/** The version Codex sends as `client_version` ("codex-cli 0.177.3" → "0.177.3"); null when it cannot be read. */
export function clientVersionOf(versionLine: string): string | null {
  return /(\d+\.\d+\.\d+)/.exec(versionLine)?.[1] ?? null;
}

/**
 * The site's catalog for Codex, as Codex itself asks for it: GET {baseUrl}/models?client_version=<version> with the key
 * (Sub2API answers its full ModelInfo list there; without client_version only bare names). The key never appears in
 * an error.
 */
export async function fetchSiteCatalog(baseUrl: string, key: string, clientVersion: string, timeoutMs = 10_000): Promise<CatalogModel[]> {
  const url = `${baseUrl.replace(/\/+$/, "")}/models?client_version=${encodeURIComponent(clientVersion)}`;
  const say = (text: string) => new Error(text.replaceAll(key, "<key>"));
  let res: Response;
  try {
    res = await fetch(url, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw say(`连不上 ${url}：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) throw say(`${url} 回答 ${res.status}`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw say(`${url} 回的不是 JSON`);
  }
  const models = (body as { models?: unknown }).models;
  if (!Array.isArray(models)) throw say(`${url} 的回答里没有 Codex 的型号目录`);
  return models.filter((m): m is CatalogModel => !!m && typeof m === "object" && typeof (m as { slug?: unknown }).slug === "string");
}

/** The efforts a catalog entry lists (as the site says, "none" included) and its default. */
export function siteEfforts(m: CatalogModel): { model: string; siteEfforts: string[]; siteDefault?: string } {
  const levels = Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [];
  const efforts = levels.map((l) => (l && typeof l === "object" ? (l as { effort?: unknown }).effort : null)).filter((e): e is string => typeof e === "string");
  return { model: m.slug, siteEfforts: efforts, ...(typeof m.default_reasoning_level === "string" ? { siteDefault: m.default_reasoning_level } : {}) };
}

export interface PreparedCatalog {
  /** The catalog file for `model_catalog_json`. */
  path: string;
  /** "site": asked now; "saved": the last answer the site gave (it could not be asked now); "own": only the person's models. */
  source: "site" | "saved" | "own";
  /** Why it is not "site" (the site's error, never with the key). */
  problem?: string;
}

/**
 * Writes `<dir>/<profileId>.json`: the site's catalog with the person's models' efforts. The site's own answer is kept
 * as `<profileId>.site.json` and used when the site cannot be asked; with neither, only the person's models (the
 * channel then offers just those, and the caller says so).
 */
export async function prepareChannelCatalog(options: {
  dir: string;
  profileId: string;
  baseUrl: string;
  key: string | null;
  clientVersion: string | null;
  modelEfforts: readonly CodexModelEffort[];
  fetchCatalog?: typeof fetchSiteCatalog;
}): Promise<PreparedCatalog> {
  mkdirSync(options.dir, { recursive: true });
  const sitePath = join(options.dir, `${options.profileId}.site.json`);
  const path = join(options.dir, `${options.profileId}.json`);
  let site: CatalogModel[] | null = null;
  let source: PreparedCatalog["source"] = "site";
  let problem: string | undefined;
  try {
    if (!options.key) throw new Error("这个渠道没有 Key");
    if (!options.clientVersion) throw new Error("读不出 Codex 的版本");
    site = await (options.fetchCatalog ?? fetchSiteCatalog)(options.baseUrl, options.key, options.clientVersion);
    writeAtomic(sitePath, JSON.stringify({ models: site }));
  } catch (err) {
    problem = err instanceof Error ? err.message : String(err);
    try {
      const saved = (JSON.parse(readFileSync(sitePath, "utf8")) as { models?: unknown }).models;
      if (Array.isArray(saved)) {
        site = saved as CatalogModel[];
        source = "saved";
      }
    } catch {
      // nothing saved yet
    }
    if (!site) {
      site = [];
      source = "own";
    }
  }
  writeAtomic(path, JSON.stringify({ models: mergeCatalog(site, options.modelEfforts) }));
  return { path, source, ...(problem ? { problem } : {}) };
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}
