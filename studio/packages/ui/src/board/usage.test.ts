import { describe, expect, it } from "vitest";
import type { AccountUsage } from "@amo-studio/protocol";
import { afterReset, bySubscription, peak, readAgo, resetIn, resetSinceRead } from "./UsageFooter.js";

describe("resetIn", () => {
  const now = new Date("2026-10-14T10:00:00Z");
  const at = (mins: number) => new Date(now.getTime() + mins * 60_000).toISOString();
  it("counts down to the minute, with hours and days when there are any", () => {
    expect(resetIn(at(34), now)).toBe("34m");
    expect(resetIn(at(94), now)).toBe("1h 34m");
    expect(resetIn(at(120), now)).toBe("2h 0m");
    expect(resetIn(at(3 * 24 * 60 + 5), now)).toBe("3d 0h 5m");
    expect(resetIn(at(0.2), now)).toBe("1m");
    expect(resetIn(at(-1), now)).toBe("已重置");
  });
});

describe("左下角 with several accounts and windows read before their reset (2026-12-03)", () => {
  const now = new Date("2026-12-03T10:00:00Z");
  const acct = (profileId: string, id: string, current: boolean, windows: AccountUsage["windows"] = [], updatedAt: string | null = "2026-12-03T09:55:00Z"): AccountUsage => ({ profileId, label: profileId, windows, note: null, updatedAt, account: { id, label: id, current } });
  const gpt: AccountUsage = { profileId: "codex-default", label: "GPT", windows: [], note: null, updatedAt: null };

  it("one entry per subscription: the account in use, with the accounts only when there are several (R4-9)", () => {
    const list = [acct("claude", "work", true), acct("claude", "home", false), acct("gemini", "a", false), acct("gemini", "b", true), gpt];
    const brief = (l: AccountUsage[]) => bySubscription(l).map((x) => `${x.shown.profileId}:${x.shown.account?.id ?? "-"} ${x.accounts.map((a) => a.account!.id).join(",")}`);
    expect(brief(list)).toEqual(["claude:work work,home", "gemini:b a,b", "codex-default:- "]);
    expect(brief([acct("claude", "work", true), gpt])).toEqual(["claude:work ", "codex-default:- "]);
  });

  it("a window whose reset went by is left out of the folded number, and asked for once more", () => {
    const u = acct("claude", "work", true, [
      { label: "5 小时", usedPercent: 91, resetsAt: "2026-12-03T09:58:00Z" },
      { label: "每周", usedPercent: 40, resetsAt: "2026-12-08T00:00:00Z" },
    ]);
    expect(afterReset(u.windows[0]!, now)).toBe(true);
    expect(peak(u)).toBe(91);
    expect(peak(u, u.windows, now)).toBe(40);
    expect(resetSinceRead([u], now)).toEqual(["claude|work|5 小时|2026-12-03T09:58:00Z"]);
    // Read after the reset (its numbers are the new window's): nothing to read again.
    expect(resetSinceRead([{ ...u, updatedAt: "2026-12-03T09:59:00Z" }], now)).toEqual([]);
  });

  it("says how long ago an account was read once it is a quarter of an hour", () => {
    expect(readAgo("2026-12-03T09:50:00Z", now)).toBeNull();
    expect(readAgo("2026-12-03T09:28:00Z", now)).toBe("32 分钟前读的");
    expect(readAgo("2026-12-03T05:00:00Z", now)).toBe("5 小时前读的");
    expect(readAgo("2026-11-30T10:00:00Z", now)).toBe("3 天前读的");
    expect(readAgo(null, now)).toBeNull();
  });
});
