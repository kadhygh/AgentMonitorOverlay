import type { AccountRow, AccountUsage, SubscriptionAccounts } from "@amo-studio/protocol";
import { call, HostApiError } from "../host/client.js";
import { sharedLive } from "../host/shared.js";

// 多账号 (R4-9, plans/multi-account.md): which account is in use comes from the Host alone, told to every window as it
// changes; the quota readings (and the ones this window kept) only bring numbers, matched to the accounts by id.

/** The subscriptions' accounts, kept live; null until read. [] from a Host older than this window (it has no such route). */
export const useAccounts = sharedLive<SubscriptionAccounts[]>((link) => ({
  load: () =>
    call(link, "GET /api/accounts").catch((err: unknown) => {
      if (err instanceof HostApiError && err.status === 404) return [];
      throw err;
    }),
  onEvent: (cur, e) => (e.type === "accounts.updated" ? e.accounts : cur),
}));

/**
 * The quota list with its accounts as the Host has them now: the account in use first, the others in their own order,
 * two sign-ins of one account as one entry, a single account as a subscription without accounts shows. Not read yet
 * (`accounts` null): a subscription with several accounts is one empty entry, rather than the account in use when the
 * numbers were kept. With [] (an older Host) the entries say it themselves, as before.
 */
export function withAccounts(usage: readonly AccountUsage[], accounts: readonly SubscriptionAccounts[] | null): AccountUsage[] {
  const out: AccountUsage[] = [];
  const done = new Set<string>();
  for (const u of usage) {
    if (done.has(u.profileId)) continue;
    const mine = usage.filter((x) => x.profileId === u.profileId);
    const sub = accounts?.find((s) => s.profileIds.includes(u.profileId));
    const blank: AccountUsage = { profileId: u.profileId, label: u.label, windows: [], note: null, updatedAt: null };
    done.add(u.profileId);
    if (!sub) {
      out.push(...(accounts === null && mine.some((x) => x.account) ? [blank] : mine));
      continue;
    }
    const of = (row: AccountRow) => mine.find((x) => x.account?.id === row.id) ?? mine.find((x) => x.account && row.logins.includes(x.account.id));
    if (sub.accounts.length === 1) {
      const { account: _account, ...single } = of(sub.accounts[0]!) ?? mine.find((x) => !x.account) ?? blank;
      out.push(single);
      continue;
    }
    const rows = [...sub.accounts.filter((r) => r.id === sub.current), ...sub.accounts.filter((r) => r.id !== sub.current)];
    out.push(...rows.map((r) => ({ ...(of(r) ?? { ...blank, note: "额度还没读过" }), account: { id: r.id, label: r.label, current: r.id === sub.current, name: r.name, email: r.email, plan: r.plan } })));
  }
  return out;
}
