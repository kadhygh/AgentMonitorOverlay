import type { AccountStaying, SubscriptionAccounts } from "@amo-studio/protocol";
import { accountRows } from "../../runtime/account-rows.js";
import { readClaudeLogin } from "../../runtime/claude/claude-login.js";
import { AGY_TIER_KEY, readAgyTier } from "../../runtime/agy/install.js";
import { accountKey } from "../../runtime/agy/accounts.js";
import { Feature } from "../../core/feature.js";

/**
 * 多账号 (R4-9, 2026-12-08, plans/multi-account.md): which account of the Claude and Gemini subscriptions is in use, told to
 * every window the moment it changes. 左下角 used to take it from its own quota readings (at start, on opening, every 5
 * minutes), so after a switch in 设置 or another window it went on naming the old account (the user: 本地账号同时显示在等待
 * 切换和当前账号). Signing in and switching stay with features/claudeaccounts and features/agy.
 */
export class AccountsFeature extends Feature<"claudeAccounts"> {
  private told = "";

  /** Once the Host is built (a microtask, as ConfigFeature.watchClaudeAccounts). */
  watch(): void {
    queueMicrotask(() => {
      this.told = JSON.stringify(this.list());
      this.f.claudeAccounts.accounts.onChange(() => this.tell());
      this.options.agy?.accounts.onChange(() => this.tell());
    });
  }

  list(): SubscriptionAccounts[] {
    const out: SubscriptionAccounts[] = [];
    const claude = this.profiles.filter((p) => p.runtime === "claude" && !!p.provider && this.options.channels?.claudeProviders[p.provider]?.auth === "oauth").map((p) => p.id);
    if (claude.length && readClaudeLogin(this.store) === "local") {
      const accounts = this.f.claudeAccounts.accounts;
      out.push({ provider: "claude", profileIds: claude, ...withStaying(accountRows(accounts.signIns(), accounts.currentId()), accounts.staying()) });
    }
    const gemini = this.profiles.filter((p) => p.runtime === "agy").map((p) => p.id);
    const agy = this.options.agy?.accounts;
    if (agy && gemini.length) {
      const rows = accountRows(agy.signIns((id) => readAgyTier(this.store, accountKey(AGY_TIER_KEY, id))), agy.currentId());
      out.push({ provider: "agy", profileIds: gemini, ...withStaying(rows, this.options.agy!.staying()) });
    }
    return out;
  }

  /** Tells the windows when something changed — a sign-in made in a terminal too, found when the quota is read. */
  tell(): void {
    const accounts = this.list();
    const now = JSON.stringify(accounts);
    if (now === this.told) return;
    this.told = now;
    this.publish({ type: "accounts.updated", accounts });
  }
}

/** The sessions still on another account, named by its row; one on another sign-in of the account in use is not on another account. */
function withStaying(rows: ReturnType<typeof accountRows>, staying: readonly AccountStaying[]): ReturnType<typeof accountRows> & { staying?: AccountStaying[] } {
  const left = staying.flatMap((s) => {
    const row = rows.accounts.find((r) => r.logins.includes(s.account));
    return row && row.id !== rows.current ? [{ ...s, account: row.id }] : [];
  });
  return left.length ? { ...rows, staying: left } : rows;
}
