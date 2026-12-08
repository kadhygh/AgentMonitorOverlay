import type { AccountRow, AccountSignIn, Id } from "@amo-studio/protocol";

// 多账号 (R4-9, plans/multi-account.md): the accounts of a subscription as 左下角 and 设置 show them, the same for Claude
// and Gemini. A sign-in is a login Studio can run on (the person's own, shared with the terminal, or an added one); an
// account is who it signs in. Two sign-ins of one account (the browser picked the same one again, or the terminal signed
// in to an added one) make one row — only for showing and switching: no folder goes, nothing is signed out.

/** One sign-in, as Claude's and Gemini's lists give it. */
export interface SignInEntry {
  id: Id;
  /** The name to show: the person's own, else the email it is signed in as now, else a stand-in. */
  label: string;
  /** Whether `label` is the person's own name for it. */
  named: boolean;
  /** The person's own login, which their terminal uses too. */
  withTerminal: boolean;
  signIn: AccountSignIn;
  name?: string | null;
  email: string | null;
  plan: string | null;
  /**
   * Who it signs in, when that is known for certain; null when not. Only equal keys are one account: an account that
   * could not be read stands alone (the 领队, 2026-12-08: 认不准时当两个账号).
   */
  key: string | null;
}

/** The rows, in the order of their first sign-in, and the row of the sign-in in use. */
export function accountRows(list: readonly SignInEntry[], current: Id): { current: Id; accounts: AccountRow[] } {
  const groups: SignInEntry[][] = [];
  for (const e of list) {
    const same = e.key === null ? undefined : groups.find((g) => g[0]!.key === e.key);
    if (same) same.push(e);
    else groups.push([e]);
  }
  const accounts = groups.map((g): AccountRow => {
    // The sign-in switching to the row uses: the one in use, else one that works — Studio's own before the terminal's,
    // which changes when the person signs in to another account there.
    const ok = g.filter((e) => e.signIn === "ok");
    const main = g.find((e) => e.id === current) ?? ok.find((e) => !e.withTerminal) ?? ok[0] ?? g[0]!;
    const label = (main.named ? main : g.find((e) => e.named) ?? main).label;
    return {
      id: main.id,
      label,
      name: main.name ?? null,
      email: main.email,
      plan: main.plan ?? g.find((e) => e.plan)?.plan ?? null,
      signIn: main.signIn,
      withTerminal: g.some((e) => e.withTerminal),
      logins: g.map((e) => e.id),
    };
  });
  return { current, accounts };
}
