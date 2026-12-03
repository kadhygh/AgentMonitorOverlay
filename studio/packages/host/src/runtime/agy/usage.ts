// What agy tells of a turn's tokens, of its quota running out and of the person's plan (2026-11-25, 协作「gemini优化」
// 事项 6; out/agy-usage/report.md). None of it has been seen from a real agy yet (the account here was never verified,
// so no turn ran): the shapes follow ACP's draft (RFD end-turn-token-usage), the strings in agy's binary and t3code's
// notes. Each is shown only when agy gave it — never a guessed number. To be checked on a real turn: 协作事项 5.
// Nothing here asks Google anything: no quota endpoint, no token of agy's is read (plans/agy.md「条款」).

import type { TurnUsage } from "@amo-studio/protocol";

/** ACP's draft `usage` at the end of a turn (session/prompt's answer). */
export interface AcpTurnUsage {
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

/**
 * A turn's tokens in Studio's terms: `input` with the cache reads in it (as Codex, Claude and DSH count it),
 * `cachedInput` the cache reads, `output` with the thinking in it ("其中推理" is a part of it), `reasoning` the
 * thinking. Null when agy gave no input and no output (then the turn shows no 「用量」 rather than 「用量 0」).
 *
 * `totalTokens` tells which way agy counted, as the sum it is exactly. A real agy (1.5.20, 2026-12-01, a run_workflow
 * turn): `{inputTokens: 14506, outputTokens: 577, cachedReadTokens: 15222, thoughtTokens: 459, totalTokens: 30305}` —
 * 30305 = input + output + cache reads: the cache reads are not in the input, the thinking is in the output. Before,
 * the thinking was taken first as apart, which left no room for the cache reads: every Gemini turn showed its output
 * with the thinking twice and its input all cached. Gemini's API way (the prompt holds the cached part, the thinking
 * apart from the output) is still tried, and is what holds without a total.
 */
export function turnUsage(u: AcpTurnUsage | null | undefined): Pick<TurnUsage, "input" | "cachedInput" | "output" | "reasoning"> | null {
  if (!u || typeof u !== "object") return null;
  let input = num(u.inputTokens);
  let output = num(u.outputTokens);
  const thought = num(u.thoughtTokens);
  const cached = num(u.cachedReadTokens);
  const total = num(u.totalTokens);
  if (!input && !output) return null;
  if (total) {
    // The exact sums, agy's own first: [cache reads apart from the input, thinking apart from the output].
    const ways: Array<[boolean, boolean]> = [[true, false], [false, true], [true, true], [false, false]];
    const way = ways.find(([c, t]) => input + output + (c ? cached : 0) + (t ? thought : 0) === total);
    if (way) {
      if (way[0]) input += cached;
      if (way[1]) output += thought;
      return { input, cachedInput: Math.min(cached, input), output, reasoning: Math.min(thought, output) };
    }
  }
  let room = total ? total - input - output : null;
  const thoughtApart = thought > 0 && (room === null || room >= thought);
  if (thoughtApart) {
    output += thought;
    if (room !== null) room -= thought;
  }
  if (cached > 0 && room !== null && room >= cached) input += cached;
  return { input, cachedInput: Math.min(cached, input), output, reasoning: Math.min(thought, output) };
}

/**
 * The quota ran out, and when it comes back (null when the text does not say). The quota is a model's (ybf's agy,
 * 11-25: "You have exhausted your capacity on this model"); `model` is the one the text names, null when it names none
 * (the caller then takes the session's model).
 */
export interface QuotaHit {
  resetsAt: string | null;
  model: string | null;
}

/**
 * agy's words for a used-up quota: its binary (1.5.20) has QUOTA_EXHAUSTED, RESOURCE_EXHAUSTED, "individual quota
 * reached", "model %s is out of quota until %s", "Usage limit reached"; seen from real agys: "You have exhausted your
 * capacity on this model" (ybf, 11-25), "Individual quota reached. Please upgrade your subscription to increase your
 * limits. Resets in 3h53m40s." (this machine, 12-01).
 */
const QUOTA_WORDS = /QUOTA_EXHAUSTED|RESOURCE_EXHAUSTED|out of quota|exhausted your capacity|quota reached|usage limit reached/i;

/**
 * agy's own line saying the quota ran out, as it ends a turn (1.5.20, 2026-12-01, seen twice on this machine): not an
 * error nor a refusal but one more agent_message_chunk, `"\n⚠ Individual quota reached. … Resets in 3h46m35s.\n"`, and
 * then the prompt's answer `{stopReason: "end_turn"}` (no usage). The ⚠ and the quota words both; the model writing such
 * a line itself, alone in a chunk, is not expected. 待真额度验证: the other wordings (QUOTA_WORDS) in this form.
 */
export function isQuotaWarning(text: string): boolean {
  return /^\s*⚠/.test(text) && QUOTA_WORDS.test(text);
}

/**
 * Whether `text` says the quota ran out; with the reset time when it gives one (a delay counts from `now`: when agy said
 * it). Only for the turn's own end (a refusal, a failed prompt, agy's ⚠ line at the end: isQuotaWarning): a tool's result saying so (ybf, 11-25: the image tool's 429, which agy told its model, and the turn
 * went on) is not the session's quota running out — callers never hand tool output here.
 */
export function quotaHit(text: string, now: Date): QuotaHit | null {
  if (!text || !QUOTA_WORDS.test(text)) return null;
  const named = /\bmodel\s+([\w.:/-]+)\s+is out of quota/i.exec(text);
  return { resetsAt: resetTime(text, now), model: named ? named[1]! : null };
}

/** A run of durations: "4h24m40s", "42s", "500ms", "4m 42s". */
const DURATION = "((?:[0-9.]+\\s*(?:ms|h|m|s)(?![a-z])\\s*)+)";

/**
 * The reset time a quota error gives, as an ISO time. A delay from now — what a real agy said (ybf, 11-25: "Your quota
 * will reset after 4h24m40s.", counting down on each retry), `quotaResetDelay:"1h2m3s"`, `retryDelay:"42s"`, "Resets in
 * 4m42s." — or a moment: `quotaResetTimeStamp:"…"` (t3code's notes), "out of quota until <time>" (agy's binary, its
 * form unseen: a delay there is read as one too). Null when none reads.
 */
export function resetTime(text: string, now: Date): string | null {
  const stamp = /quotaResetTime(?:Stamp)?\\?"?\s*[:=]\s*\\?"?([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(?:Z|[+-][0-9]{2}:?[0-9]{2})?)/i.exec(text);
  const at = stamp ? Date.parse(stamp[1]!) : NaN;
  if (Number.isFinite(at)) return new Date(at).toISOString();
  const until = /out of quota until\s+([0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9:.]+(?:\s*(?:Z|UTC|[+-][0-9]{2}:?[0-9]{2}))?)/i.exec(text);
  const untilAt = until ? Date.parse(until[1]!.replace(" UTC", "Z").replace(/^(\S+) /, "$1T")) : NaN;
  if (Number.isFinite(untilAt)) return new Date(untilAt).toISOString();
  const delay =
    new RegExp(`(?:reset|resets)\\s+(?:after|in)\\s+${DURATION}`, "i").exec(text) ??
    /(?:quotaResetDelay|retryDelay)\\?"?\s*[:=]\s*\\?"?((?:[0-9.]+(?:ms|h|m|s))+)/i.exec(text) ??
    new RegExp(`out of quota until\\s+${DURATION}`, "i").exec(text);
  const ms = delay ? durationMs(delay[1]!) : null;
  return ms !== null ? new Date(now.getTime() + ms).toISOString() : null;
}

/** "1h2m3.5s", "4m42s", "42s", "500ms" in milliseconds; null when none of it reads. */
export function durationMs(text: string): number | null {
  let ms = 0;
  let any = false;
  for (const m of text.matchAll(/([0-9.]+)\s*(ms|h|m|s)/g)) {
    const v = Number(m[1]);
    if (!Number.isFinite(v)) continue;
    any = true;
    ms += v * (m[2] === "h" ? 3_600_000 : m[2] === "m" ? 60_000 : m[2] === "s" ? 1000 : 1);
  }
  return any ? Math.round(ms) : null;
}

/** 「Gemini 额度用完了，约 14:30 重置」 (another day: 「约 11-26 14:30 重置」); without a time, no time. */
export function quotaText(hit: QuotaHit, now: Date): string {
  if (!hit.resetsAt) return "Gemini 额度用完了";
  const at = new Date(hit.resetsAt);
  const two = (n: number) => String(n).padStart(2, "0");
  const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
  const sameDay = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
  return `Gemini 额度用完了，约 ${sameDay ? "" : `${two(at.getMonth() + 1)}-${two(at.getDate())} `}${time} 重置`;
}

/**
 * The plan agy names in an answer's `_meta.antigravity` (its binary: TierMeta, TierInfo; its log: "Selecting license
 * (Tier: %s…)"). `tier: true` in initialize is a capability, not a plan: only text counts. Null when there is none.
 * 待真机确认（协作事项 5）: which answer carries it and its shape; the usual names are tried.
 */
export function tierName(meta: unknown): string | null {
  const agy = meta && typeof meta === "object" ? (meta as Record<string, unknown>).antigravity : undefined;
  if (!agy || typeof agy !== "object") return null;
  const a = agy as Record<string, unknown>;
  for (const key of ["tier", "tierName", "userTier", "plan", "license"]) {
    const name = textOf(a[key]);
    if (name) return name;
  }
  return null;
}

function textOf(v: unknown): string | null {
  if (typeof v === "string") return v.trim().slice(0, 80) || null;
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  for (const key of ["name", "displayName", "label", "tierName", "id"]) {
    if (typeof o[key] === "string" && (o[key] as string).trim()) return (o[key] as string).trim().slice(0, 80);
  }
  return null;
}

// ---- agy's own /usage (2026-11-26) ------------------------------------------------------------------------------------
// 左下角's 额度 for Gemini (the user, 11-26: 「gemini的额度追踪接上来吗」→「接着做」): `agy -p /usage` — agy's own slash
// command in its print mode, no model call, no conversation left behind (seen on a real agy 1.5.16) — prints one line per
// window, tab-separated: the models it counts for, the window, what is left, when it resets:
//   Gemini Models	Five Hour Limit Remaining	91%	2026-11-26T12:19:09Z
//   Claude and GPT models	Weekly Limit Remaining	100%	1970-01-01T00:00:00Z   (1970: not started, no reset yet)
// Studio runs agy's command; it still reads no token of agy's and asks Google nothing itself (plans/agy.md「条款」).

/** One window of `/usage`: whose models ("gemini" / "other" for Claude and GPT / agy's own words), left in %, reset. */
export interface AgyUsageRow {
  group: string;
  window: string;
  remaining: number;
  resetsAt: string | null;
}

/**
 * When a used-up quota comes back by `/usage`'s last reading, for a turn whose words gave no reset time: the latest
 * reset among `group`'s windows read at 0 % and still ahead. Null when none is.
 */
export function usedUpUntil(rows: readonly AgyUsageRow[] | null | undefined, group: string, now: Date): string | null {
  const at = (rows ?? []).filter((r) => r.group === group && r.remaining <= 0 && r.resetsAt && Date.parse(r.resetsAt) > now.getTime()).map((r) => Date.parse(r.resetsAt!));
  return at.length ? new Date(Math.max(...at)).toISOString() : null;
}

/** `/usage`'s lines as rows; lines of another shape are skipped (none at all: not a reading). */
export function parseAgyUsage(text: string): AgyUsageRow[] {
  const rows: AgyUsageRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split("\t").map((c) => c.trim());
    if (cells.length < 4) continue;
    const left = /^(\d+(?:\.\d+)?)\s*%$/.exec(cells[2]!);
    if (!left) continue;
    const at = Date.parse(cells[3]!);
    const group = /gemini/i.test(cells[0]!) ? "gemini" : /claude|gpt/i.test(cells[0]!) ? "other" : cells[0]!.replace(/\s*models?$/i, "");
    // A reset before 2000 is agy's 1970 for a window not started yet.
    rows.push({ group, window: windowName(cells[1]!), remaining: Math.min(100, Number(left[1])), resetsAt: Number.isFinite(at) && new Date(at).getUTCFullYear() >= 2000 ? new Date(at).toISOString() : null });
  }
  return rows;
}

// ---- agy usage --json (2026-12-03) ------------------------------------------------------------------------------------
// agy 1.5.22 added `agy usage` ("check account quota from the command line without starting a conversation", its
// changelog), `--json` for structured output. Seen on this machine's agy 1.5.23 (12-03, the user: usage 更一下):
//   {"status":"SUCCESS","response":"<the same tab-separated lines>",…,"command":{"name":"usage","data":{"groups":[
//     {"name":"Gemini Models","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly",
//      "remaining_fraction":0.9535,"reset_time":"2026-12-08T11:36:09Z"},{"id":"gemini-5h",…,"window":"5h",…}]},
//     {"name":"Claude and GPT models","buckets":[{"id":"3p-weekly",…,"reset_time":"1970-01-01T00:00:00Z"},…]}]}}}
// Ids and windows are words of agy's own, not the screen's text; the fraction is finer than /usage's whole percent.
// An older agy has no such command (it could take `usage` for a prompt), so it is asked only of 1.5.22 and later.

/** What Studio keeps of a quota reading of an account (kv agy:usage[@id]). */
export interface AgyUsageReading {
  at: string;
  rows: AgyUsageRow[] | null;
  error?: string;
  /** A reading that failed keeps the last one that worked (2026-12-03): 左下角 shows those numbers with why they are old. */
  last?: { at: string; rows: AgyUsageRow[] };
}

/**
 * The rows 左下角 shows for a reading: its own, or — when it failed — the last that worked, with a note saying when those
 * are from and why there are no newer ones (before 12-03 a failed 刷新 emptied the account's windows). Null: none.
 */
export function usageShown(reading: AgyUsageReading | null): { rows: AgyUsageRow[]; at: string; note: string | null } | null {
  if (reading?.rows?.length) return { rows: reading.rows, at: reading.at, note: null };
  if (!reading?.last?.rows.length) return null;
  const when = new Date(reading.last.at);
  const hhmm = `${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
  const why = (reading.error ?? "").trim().slice(0, 80);
  return { rows: reading.last.rows, at: reading.last.at, note: `${hhmm} 读到的；这次没读到${why ? `（${why}）` : ""}` };
}

/** The first agy with `agy usage --json`. */
export const AGY_USAGE_JSON_VERSION = "1.5.22";

/** What `agy usage --json` printed as rows; null when it is not that answer (the caller falls back to its text lines). */
export function parseAgyUsageJson(text: string): AgyUsageRow[] | null {
  let root: unknown;
  try {
    root = JSON.parse(text.trim());
  } catch {
    return null;
  }
  const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  const data = obj(obj(obj(root)?.command)?.data);
  if (!data || !Array.isArray(data.groups)) {
    // Its text lines are in `response` too.
    const response = obj(root)?.response;
    return typeof response === "string" && parseAgyUsage(response).length ? parseAgyUsage(response) : null;
  }
  const rows: AgyUsageRow[] = [];
  for (const g of data.groups) {
    const group = obj(g);
    if (!group || !Array.isArray(group.buckets)) continue;
    const name = typeof group.name === "string" ? group.name : "";
    for (const b of group.buckets) {
      const bucket = obj(b);
      if (!bucket || bucket.disabled === true) continue;
      const fraction = bucket.remaining_fraction;
      if (typeof fraction !== "number" || !Number.isFinite(fraction)) continue;
      const id = typeof bucket.id === "string" ? bucket.id : "";
      const who = /^gemini[-_]/i.test(id) || /gemini/i.test(name) ? "gemini" : /^3p[-_]/i.test(id) || /claude|gpt/i.test(name) ? "other" : name.replace(/\s*models?$/i, "") || id;
      const at = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : NaN;
      rows.push({
        group: who,
        window: windowName(typeof bucket.window === "string" && bucket.window ? bucket.window : typeof bucket.name === "string" ? bucket.name : id),
        remaining: Math.max(0, Math.min(100, Math.round(fraction * 1000) / 10)),
        // A reset before 2000 is agy's 1970 for a window not started yet.
        resetsAt: Number.isFinite(at) && new Date(at).getUTCFullYear() >= 2000 ? new Date(at).toISOString() : null,
      });
    }
  }
  return rows;
}

/** Older than `min` ("1.5.22"), by numbers; an unreadable version counts as not older. */
function versionBelow(version: string, min: string): boolean {
  const a = version.split(/[.\-+]/).map((x) => Number.parseInt(x, 10));
  const b = min.split(".").map((x) => Number(x));
  for (let i = 0; i < b.length; i++) {
    const x = Number.isFinite(a[i]) ? a[i]! : 0;
    if (x !== b[i]) return x < b[i]!;
  }
  return false;
}

/** How to ask agy for its quota: `usage --json` from 1.5.22 on, else its /usage in print mode. `null`: the test stand-in (it answers both). */
export function usageArgs(version: string | null): string[] {
  return version !== null && versionBelow(version, AGY_USAGE_JSON_VERSION) ? ["-p", "/usage"] : ["usage", "--json"];
}

function windowName(text: string): string {
  if (/^5h$/i.test(text.trim())) return "5 小时";
  if (/^(daily|1d|24h)$/i.test(text.trim())) return "每天";
  if (/five[\s-]*hour|5[\s-]*hour/i.test(text)) return "5 小时";
  if (/week/i.test(text)) return "每周";
  if (/da(y|ily)/i.test(text)) return "每天";
  return text.replace(/\s*limit remaining$/i, "").trim() || text;
}

/**
 * The label of a group's window in 左下角, under the account's own name 「Gemini」: Gemini's as GPT's are (「5 小时」,
 * 「每周」), the others with whose they are (「Claude/GPT 每周」).
 */
export function usageWindowLabel(row: Pick<AgyUsageRow, "group" | "window">): string {
  if (row.group === "gemini") return row.window;
  return `${row.group === "other" ? "Claude/GPT" : row.group} ${row.window}`;
}

/** 左下角's order: Gemini's first, then each group's shortest window first (5 小时 before 每周, as GPT's). */
export function usageOrder(a: Pick<AgyUsageRow, "group" | "window">, b: Pick<AgyUsageRow, "group" | "window">): number {
  const group = (r: Pick<AgyUsageRow, "group">) => (r.group === "gemini" ? 0 : r.group === "other" ? 1 : 2);
  const span = (r: Pick<AgyUsageRow, "window">) => {
    const i = ["5 小时", "每天", "每周"].indexOf(r.window);
    return i < 0 ? 9 : i;
  };
  return group(a) - group(b) || span(a) - span(b);
}
