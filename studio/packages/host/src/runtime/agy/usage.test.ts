import { describe, expect, it } from "vitest";
import { durationMs, isQuotaWarning, parseAgyUsage, parseAgyUsageJson, quotaHit, quotaText, resetTime, tierName, turnUsage, usageArgs, usageOrder, usageShown, usedUpUntil, usageWindowLabel } from "./usage.js";

// What agy tells of a turn's tokens, its quota and the plan (2026-11-25, 事项 6). The shapes are ACP's draft and
// t3code's notes; a real agy is still to be checked (协作事项 5).

describe("turnUsage", () => {
  it("counts the thinking into the output and keeps the cache reads in the input when the total says so", () => {
    // Gemini's way: total = input (cache reads in it) + output + thought.
    expect(turnUsage({ totalTokens: 12500, inputTokens: 12000, outputTokens: 300, thoughtTokens: 200, cachedReadTokens: 8000 })).toEqual({ input: 12000, cachedInput: 8000, output: 500, reasoning: 200 });
  });

  it("leaves the thinking alone when the output holds it already", () => {
    expect(turnUsage({ totalTokens: 12300, inputTokens: 12000, outputTokens: 300, thoughtTokens: 200 })).toEqual({ input: 12000, cachedInput: 0, output: 300, reasoning: 200 });
  });

  it("adds the cache reads to the input when the total has room for them besides it", () => {
    expect(turnUsage({ totalTokens: 1600, inputTokens: 1000, outputTokens: 100, cachedReadTokens: 500 })).toEqual({ input: 1500, cachedInput: 500, output: 100, reasoning: 0 });
  });

  it("goes by Gemini's way without a total", () => {
    expect(turnUsage({ inputTokens: 100, outputTokens: 10, thoughtTokens: 5, cachedReadTokens: 40 })).toEqual({ input: 100, cachedInput: 40, output: 15, reasoning: 5 });
  });

  it("reads a real agy 1.5.20 turn: the cache reads apart from the input, the thinking in the output", () => {
    // 2026-12-01, a run_workflow turn on this machine: 30305 = 14506 + 577 + 15222. Before, the thinking was added once
    // more (output 1036) and the input was all cached (14506 of 14506).
    expect(turnUsage({ inputTokens: 14506, outputTokens: 577, cachedReadTokens: 15222, cachedWriteTokens: 0, thoughtTokens: 459, totalTokens: 30305 })).toEqual({ input: 29728, cachedInput: 15222, output: 577, reasoning: 459 });
  });

  it("gives nothing when agy gave no input and no output", () => {
    expect(turnUsage(undefined)).toBeNull();
    expect(turnUsage({ totalTokens: 0, inputTokens: 0, outputTokens: 0 })).toBeNull();
    expect(turnUsage({ thoughtTokens: 30 })).toBeNull();
    expect(turnUsage({ inputTokens: -5, outputTokens: Number.NaN })).toBeNull();
  });
});

describe("a used-up quota", () => {
  const now = new Date("2026-11-25T10:00:00Z");

  it("is told by agy's words, not by any refusal", () => {
    expect(quotaHit("reason:QUOTA_EXHAUSTED", now)).toEqual({ resetsAt: null, model: null });
    expect(quotaHit("RESOURCE_EXHAUSTED (code 429)", now)).toEqual({ resetsAt: null, model: null });
    expect(quotaHit("model gemini-3.8-flash is out of quota", now)).toEqual({ resetsAt: null, model: "gemini-3.8-flash" });
    expect(quotaHit("I cannot help with that.", now)).toBeNull();
    expect(quotaHit("", now)).toBeNull();
  });

  it("reads what a real agy said (ybf, 11-25): a delay from now, the model not named", () => {
    const said = "transport error (ResourceExhausted, HTTP 429): You have exhausted your capacity on this model. Your quota will reset after 4h24m40s.: RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 4h24m40s.";
    expect(quotaHit(said, now)).toEqual({ resetsAt: "2026-11-25T14:24:40.000Z", model: null });
    expect(quotaHit("You have exhausted your capacity on this model. Your quota will reset after 40s.", now)).toEqual({ resetsAt: "2026-11-25T10:00:40.000Z", model: null });
    expect(quotaHit("You have exhausted your capacity on this model.", now)).toEqual({ resetsAt: null, model: null });
  });

  it("reads the reset time agy gives", () => {
    expect(resetTime('reason:QUOTA_EXHAUSTED quotaResetTimeStamp:"2026-11-25T14:30:00Z"', now)).toBe("2026-11-25T14:30:00.000Z");
    // In a JSON-encoded error (the prompt's error data).
    expect(resetTime('{"details":"reason:QUOTA_EXHAUSTED, \\"quotaResetTimeStamp\\":\\"2026-11-25T12:00:00Z\\""}', now)).toBe("2026-11-25T12:00:00.000Z");
    expect(resetTime("model gemini is out of quota until 2026-11-25T18:00:00Z", now)).toBe("2026-11-25T18:00:00.000Z");
    expect(resetTime("model gemini is out of quota until 2026-11-25 18:00:00 UTC", now)).toBe("2026-11-25T18:00:00.000Z");
    expect(resetTime("model gemini is out of quota until 2h5m", now)).toBe("2026-11-25T12:05:00.000Z");
    expect(resetTime("quotaResetDelay:1h30m0s", now)).toBe("2026-11-25T11:30:00.000Z");
    expect(resetTime('retryDelay:"42s"', now)).toBe("2026-11-25T10:00:42.000Z");
    expect(resetTime("You are out of quota. Resets in 4m42s.", now)).toBe("2026-11-25T10:04:42.000Z");
    expect(resetTime("reason:QUOTA_EXHAUSTED", now)).toBeNull();
    expect(durationMs("500ms")).toBe(500);
    expect(durationMs("soon")).toBeNull();
  });

  // agy 1.5.20 on this machine (2026-12-01, twice): one more reply chunk, then end_turn.
  const LINE = "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h46m35s.\n";

  it("tells agy's own ⚠ line, and reads its delay from when it came", () => {
    expect(isQuotaWarning(LINE)).toBe(true);
    expect(quotaHit(LINE, now)).toEqual({ resetsAt: "2026-11-25T13:46:35.000Z", model: null });
    expect(isQuotaWarning("\n⚠ Usage limit reached.\n")).toBe(true);
    // A ⚠ about something else, and the words without agy's ⚠ (the model's own text): not this line.
    expect(isQuotaWarning("\n⚠ Tool output was truncated.\n")).toBe(false);
    expect(isQuotaWarning("The quota reached its limit yesterday, so I retried.")).toBe(false);
  });

  it("falls back to /usage's last reading of the model's group at 0 % when the words give no time", () => {
    const rows = [
      { group: "gemini", window: "5 小时", remaining: 0, resetsAt: "2026-11-25T13:51:43.000Z" },
      { group: "gemini", window: "每周", remaining: 45, resetsAt: "2026-12-03T07:19:09.000Z" },
      { group: "other", window: "5 小时", remaining: 0, resetsAt: "2026-11-25T15:00:00.000Z" },
    ];
    expect(usedUpUntil(rows, "gemini", now)).toBe("2026-11-25T13:51:43.000Z");
    expect(usedUpUntil(rows, "other", now)).toBe("2026-11-25T15:00:00.000Z");
    // Past already, or nothing at 0 %: none.
    expect(usedUpUntil(rows, "gemini", new Date("2026-11-25T14:00:00Z"))).toBeNull();
    expect(usedUpUntil([{ group: "gemini", window: "5 小时", remaining: 3, resetsAt: "2026-11-25T13:51:43.000Z" }], "gemini", now)).toBeNull();
    expect(usedUpUntil(null, "gemini", now)).toBeNull();
  });

  it("is said with the reset time when there is one", () => {
    const local = new Date(2026, 10, 25, 9, 0);
    expect(quotaText({ resetsAt: new Date(2026, 10, 25, 14, 30).toISOString(), model: null }, local)).toBe("Gemini 额度用完了，约 14:30 重置");
    expect(quotaText({ resetsAt: new Date(2026, 10, 26, 8, 5).toISOString(), model: null }, local)).toBe("Gemini 额度用完了，约 11-26 08:05 重置");
    expect(quotaText({ resetsAt: null, model: null }, local)).toBe("Gemini 额度用完了");
  });
});

describe("tierName", () => {
  it("takes a plan's name, not a capability", () => {
    expect(tierName({ antigravity: { tier: true, systemPrompt: { append: true } } })).toBeNull();
    expect(tierName({ antigravity: { tier: { id: "g1-pro-tier", name: "Google AI Pro" } } })).toBe("Google AI Pro");
    expect(tierName({ antigravity: { tier: { id: "free-tier" } } })).toBe("free-tier");
    expect(tierName({ antigravity: { tier: "Google AI Ultra" } })).toBe("Google AI Ultra");
    expect(tierName({ antigravity: { tier: true, userTier: { displayName: "Free" } } })).toBe("Free");
    expect(tierName(undefined)).toBeNull();
    expect(tierName({ other: { tier: "x" } })).toBeNull();
  });
});

// agy -p /usage as a real agy 1.5.16 printed it (2026-11-26).
describe("parseAgyUsage", () => {
  const REAL = ["Gemini Models\tWeekly Limit Remaining\t98%\t2026-12-03T07:19:09Z", "Gemini Models\tFive Hour Limit Remaining\t91%\t2026-11-26T12:19:09Z", "Claude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z", "Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z"].join("\r\n");

  it("reads each window: whose models, which window, what is left, when it resets (1970: not started)", () => {
    expect(parseAgyUsage(REAL)).toEqual([
      { group: "gemini", window: "每周", remaining: 98, resetsAt: "2026-12-03T07:19:09.000Z" },
      { group: "gemini", window: "5 小时", remaining: 91, resetsAt: "2026-11-26T12:19:09.000Z" },
      { group: "other", window: "每周", remaining: 100, resetsAt: null },
      { group: "other", window: "5 小时", remaining: 100, resetsAt: null },
    ]);
    expect(parseAgyUsage(REAL).map(usageWindowLabel)).toEqual(["每周", "5 小时", "Claude/GPT 每周", "Claude/GPT 5 小时"]);
    expect(parseAgyUsage(REAL).sort(usageOrder).map(usageWindowLabel)).toEqual(["5 小时", "每周", "Claude/GPT 5 小时", "Claude/GPT 每周"]);
  });

  it("keeps words it does not know, and skips lines of another shape", () => {
    expect(parseAgyUsage("Imagen Models\tDaily Limit Remaining\t40.5%\t2026-11-27T00:00:00Z\nFetching…\n\tx\t\t")).toEqual([{ group: "Imagen", window: "每天", remaining: 40.5, resetsAt: "2026-11-27T00:00:00.000Z" }]);
    expect(parseAgyUsage("Gemini Models\tMonthly Limit Remaining\t50%\tnever")).toEqual([{ group: "gemini", window: "Monthly", remaining: 50, resetsAt: null }]);
    expect(parseAgyUsage("You are not logged into Antigravity.")).toEqual([]);
    expect(parseAgyUsage("")).toEqual([]);
  });
});

describe("agy usage --json", () => {
  // What this machine's agy 1.5.23 printed (2026-12-03), descriptions cut.
  const REAL_JSON = JSON.stringify({
    conversation_id: "",
    status: "SUCCESS",
    response: "Gemini Models\tWeekly Limit Remaining\t95%\t2026-12-08T11:36:09Z\n",
    command: {
      name: "usage",
      data: {
        groups: [
          { name: "Gemini Models", buckets: [
            { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.9535089135169983, reset_time: "2026-12-08T11:36:09Z" },
            { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.9606808423995972, reset_time: "2026-12-03T12:54:24Z" },
          ] },
          { name: "Claude and GPT models", buckets: [
            { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
            { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
          ] },
        ],
      },
    },
  });

  it("reads the groups' buckets: agy's own ids and windows, the fraction to a tenth of a percent, 1970 as no reset", () => {
    expect(parseAgyUsageJson(REAL_JSON)).toEqual([
      { group: "gemini", window: "每周", remaining: 95.4, resetsAt: "2026-12-08T11:36:09.000Z" },
      { group: "gemini", window: "5 小时", remaining: 96.1, resetsAt: "2026-12-03T12:54:24.000Z" },
      { group: "other", window: "每周", remaining: 100, resetsAt: null },
      { group: "other", window: "5 小时", remaining: 100, resetsAt: null },
    ]);
  });

  it("falls back to the text lines in `response`, and is null for what is not its JSON", () => {
    expect(parseAgyUsageJson(JSON.stringify({ status: "SUCCESS", response: "Gemini Models\tFive Hour Limit Remaining\t91%\t2026-11-26T12:19:09Z" }))).toEqual([{ group: "gemini", window: "5 小时", remaining: 91, resetsAt: "2026-11-26T12:19:09.000Z" }]);
    expect(parseAgyUsageJson("Gemini Models\tWeekly Limit Remaining\t98%\t2026-12-03T07:19:09Z")).toBeNull();
    expect(parseAgyUsageJson(JSON.stringify({ status: "ERROR", error: "not signed in" }))).toBeNull();
  });

  it("is asked of agy 1.5.22 and later only; the tests' stand-in (no version) answers it", () => {
    expect(usageArgs("1.5.23")).toEqual(["usage", "--json"]);
    expect(usageArgs("1.5.22")).toEqual(["usage", "--json"]);
    expect(usageArgs("1.6.0")).toEqual(["usage", "--json"]);
    expect(usageArgs("1.5.20")).toEqual(["-p", "/usage"]);
    expect(usageArgs("1.4.9")).toEqual(["-p", "/usage"]);
    expect(usageArgs(null)).toEqual(["usage", "--json"]);
  });
});

describe("usageShown", () => {
  const rows = [{ group: "gemini", window: "5 小时", remaining: 91, resetsAt: null }];
  it("shows a reading's own rows; a failed one shows the last that worked, saying when and why", () => {
    expect(usageShown({ at: "2026-12-03T09:00:00.000Z", rows })).toEqual({ rows, at: "2026-12-03T09:00:00.000Z", note: null });
    const at = new Date(2026, 11, 3, 8, 5).toISOString();
    expect(usageShown({ at: "2026-12-03T09:10:00.000Z", rows: null, error: "agy usage 没在 30 秒内说完", last: { at, rows } })).toEqual({ rows, at, note: "08:05 读到的；这次没读到（agy usage 没在 30 秒内说完）" });
  });
  it("is null when nothing was ever read", () => {
    expect(usageShown(null)).toBeNull();
    expect(usageShown({ at: "2026-12-03T09:00:00.000Z", rows: null, error: "x" })).toBeNull();
  });
});
