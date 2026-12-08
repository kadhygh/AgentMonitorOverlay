import { describe, expect, it } from "vitest";
import { accountRows, type SignInEntry } from "./account-rows.js";

// 多账号 (R4-9): sign-ins of one account as one row, only when both are known for certain; always exactly one in use.

const entry = (id: string, over: Partial<SignInEntry> = {}): SignInEntry => ({ id, label: id, named: false, withTerminal: id === "default", signIn: "ok", email: null, plan: null, key: null, ...over });

describe("accountRows", () => {
  it("keeps sign-ins apart unless both say the same account", () => {
    expect(accountRows([entry("default"), entry("a")], "default").accounts.map((r) => r.logins)).toEqual([["default"], ["a"]]);
    expect(accountRows([entry("default", { key: "x" }), entry("a")], "default").accounts).toHaveLength(2);
    expect(accountRows([entry("default", { key: "x" }), entry("a", { key: "y" })], "default").accounts).toHaveLength(2);
  });

  it("one account signed in twice is one row, the row in use whichever sign-in is", () => {
    const list = [entry("default", { key: "x", label: "mei@example.com" }), entry("b", { key: "y" }), entry("a", { key: "x", label: "工作号", named: true })];
    for (const current of ["default", "a", "b"]) {
      const { current: now, accounts } = accountRows(list, current);
      expect(accounts).toHaveLength(2);
      expect(accounts.filter((r) => r.id === now)).toHaveLength(1);
      expect(accounts[0]).toMatchObject({ label: "工作号", withTerminal: true, logins: ["default", "a"] });
    }
    // Not in use: switching takes Studio's own sign-in, one that works.
    expect(accountRows(list, "b").accounts[0]!.id).toBe("a");
    expect(accountRows([list[0]!, list[1]!, { ...list[2]!, signIn: "unusable" }], "b").accounts[0]!.id).toBe("default");
  });
});
