import { describe, expect, it } from "vitest";
import type { AccountRow, AccountUsage, SubscriptionAccounts } from "@amo-studio/protocol";
import { stayingLines, withAccounts } from "./accounts.js";

// 多账号 (R4-9): the numbers come from the readings, the account in use only from the Host.

const read = (id: string | null, used: number, current = false): AccountUsage => ({ profileId: "claude", label: "Claude", windows: [{ label: "5 小时", usedPercent: used, resetsAt: null }], note: null, updatedAt: "2026-12-08T10:00:00Z", ...(id ? { account: { id, label: `old ${id}`, current } } : {}) });
const row = (id: string, over: Partial<AccountRow> = {}): AccountRow => ({ id, label: id, name: null, email: null, plan: null, signIn: "ok", withTerminal: id === "default", logins: [id], ...over });
const sub = (current: string, ...accounts: AccountRow[]): SubscriptionAccounts[] => [{ provider: "claude", profileIds: ["claude"], current, accounts }];
const gpt: AccountUsage = { profileId: "gpt", label: "GPT", windows: [], note: null, updatedAt: null };
const brief = (list: AccountUsage[]) => list.map((u) => `${u.account ? `${u.account.label}${u.account.current ? "*" : ""}` : u.label} ${u.windows[0]?.usedPercent ?? "-"}`);

describe("withAccounts", () => {
  it("the Host's account in use, whatever the kept readings say", () => {
    const kept = [read("default", 10, true), read("a", 20), gpt];
    expect(brief(withAccounts(kept, sub("a", row("default"), row("a"))))).toEqual(["a* 20", "default 10", "GPT -"]);
  });

  it("before the Host answered: no account named from the kept readings; one account shows as ever", () => {
    expect(withAccounts([read("default", 10, true), read("a", 20), gpt], null)).toEqual([{ profileId: "claude", label: "Claude", windows: [], note: null, updatedAt: null }, gpt]);
    expect(withAccounts([read(null, 10), gpt], null)).toEqual([read(null, 10), gpt]);
  });

  it("one account, or one account signed in twice: as a subscription without accounts", () => {
    expect(withAccounts([read(null, 10), gpt], sub("default", row("default")))).toEqual([read(null, 10), gpt]);
    expect(withAccounts([read("default", 10, true), read("a", 12)], sub("default", row("default", { logins: ["default", "a"] })))).toEqual([read(null, 10)]);
  });

  it("an account added since has no numbers yet; one that is gone does not show", () => {
    expect(brief(withAccounts([read(null, 10)], sub("default", row("default"), row("a"))))).toEqual(["default* -", "a -"]);
    expect(brief(withAccounts([read("gone", 5, true), read("a", 20)], sub("a", row("a"), row("b"))))).toEqual(["a* 20", "b -"]);
  });

  it("an older Host without the list: the readings' own word", () => {
    const list = [read("a", 20, true), read("default", 10)];
    expect(withAccounts(list, [])).toEqual(list);
  });
});

describe("stayingLines", () => {
  const s = (sessionId: string, account: string, why: "turn" | "background" | "wait") => ({ sessionId, title: `会话${sessionId}`, account, why });
  it("the turns per account, each background command and unknown wait with its session's name", () => {
    expect(stayingLines([s("1", "a", "turn"), s("2", "a", "turn"), s("3", "b", "background"), s("4", "b", "wait"), s("5", "b", "turn")], (id) => `号${id}`)).toEqual([
      "2 个会话还在「号a」上，这一轮做完就换过来",
      "1 个会话还在「号b」上，这一轮做完就换过来",
      "「会话3」的后台命令或子 agent 还在跑，留在「号b」上，结束了就换过来",
      "「会话4」在「号b」上等额度恢复，发一条消息就换过来",
    ]);
    expect(stayingLines([], String)).toEqual([]);
  });
});
