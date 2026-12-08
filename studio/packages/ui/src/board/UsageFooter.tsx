import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { AccountUsage, ModelProfile, Session, UsageWindow } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { IconClock } from "../chat/icons.js";
import { useSettings } from "../settings/useSettings.js";
import { balanceText, money, useBalance, useProfiles } from "../lib/balance.js";
import { quotaOf, shownWindows } from "../lib/quota.js";
import { useAccounts, withAccounts } from "../lib/accounts.js";
import { readStored, writeStored, readStoredJson, writeStoredJson } from "../lib/stored.js";

// Bottom of the left column: whether the Host runs, how much of the GPT and Claude subscriptions is used, and the
// balance of channels whose site tells it — the accounts 设置 → 额度 shows here. One line folded (the highest use of
// each account, each balance); click for every window with what is left and when it resets.

// Claude 多账号 (2026-11-03, the user): the Claude subscription shows one entry per account, each with 切换 (refused
// while a Claude session is at work). 2026-11-13 (the user, 方案 A of out/html/claude-usage-footer.html): folded, the
// account in use with what is left of it; open, every account as a card — the one in use tinted, without 切换 —, its
// windows side by side, its name at Claude and plan under the person's own name.

// 2026-12-03 (the user: claude和gemini多账号重新梳理一下，刷新额度之类的显示有点问题，并且加一个折叠按钮，折叠后显示变成和
// 单账号时差不多，现在太占空间了):
// - 「收起其他账号」: with several accounts of Claude or Gemini, only the one in use, in the single-account layout; kept.
// - 刷新: answers that come back out of order (the 5-minute timer, the button, opening the list) no longer replace a
//   newer one, and 「正在读取…」 lasts until the last of them is back.
// - A window whose reset time went by shows 「已重置」 instead of the use read before it, is left out of the folded
//   line's number, and the list reads again once (open) to have the new window.
// - An account read long ago says how long ago (the Host keeps its last numbers when a reading fails).

const OPEN_KEY = "amo.usageOpen";
const STORED_KEY = "amo.usage";
const FOLD_KEY = "amo.usageAccountsFolded";
const REFRESH_MS = 5 * 60_000;
/** An account's numbers older than this say how old they are. */
const STALE_MS = 15 * 60_000;

function readSavedUsage(): AccountUsage[] {
  const v = readStoredJson(STORED_KEY);
  return Array.isArray(v) ? (v as AccountUsage[]) : [];
}

/** Time until a reset, to the minute: "34m", "1h 34m", "3d 2h 5m"; "已重置" once past. */
export function resetIn(iso: string, now = new Date()): string {
  const mins = Math.ceil((new Date(iso).getTime() - now.getTime()) / 60_000);
  if (mins <= 0) return "已重置";
  const d = Math.floor(mins / (24 * 60));
  const h = Math.floor((mins % (24 * 60)) / 60);
  const m = mins % 60;
  return [d ? `${d}d` : "", d || h ? `${h}h` : "", `${m}m`].filter(Boolean).join(" ");
}

/** One entry of the list: a profile, or one of the Claude subscription's accounts. */
const keyOf = (u: AccountUsage) => (u.account ? `${u.profileId}|${u.account.id}` : u.profileId);

/** Whether a Claude subscription session is at work (switching accounts waits for it; the Host checks too). */
const claudeBusy = (sessions: readonly Session[]) =>
  sessions.some((s) => s.runtime === "claude" && s.profileId === "claude-subscription" && !s.archivedAt && s.kind !== "sub" && (s.status === "running" || s.status === "awaiting-approval" || s.status === "awaiting-answer"));
/** Gemini 多账号 (2026-12-01): the same for a Gemini (agy) session. */
const agyBusy = (sessions: readonly Session[]) => sessions.some((s) => s.runtime === "agy" && !s.archivedAt && (s.status === "running" || s.status === "awaiting-approval" || s.status === "awaiting-answer"));

/** The window's reset time went by since it was read: the use read before it is not the window's any more. */
export const afterReset = (w: UsageWindow, now: Date) => !!w.resetsAt && Date.parse(w.resetsAt) <= now.getTime();

/**
 * The highest known use of an account (of `windows`, default all of them); null when it told no percentages. With
 * `now`, windows whose reset went by are left out.
 */
export const peak = (u: AccountUsage, windows: readonly UsageWindow[] = u.windows, now?: Date) => {
  const known = windows.flatMap((w) => (w.usedPercent === null || (now && afterReset(w, now)) ? [] : [w.usedPercent]));
  return known.length ? Math.max(...known) : null;
};

/** "剩 63%"; "剩 —" when the account did not say. */
const leftText = (used: number | null) => (used === null ? "剩 —" : `剩 ${Math.max(0, 100 - used)}%`);

/** The entries shown folded (「收起其他账号」): of an account list, only the one in use; entries without accounts as they are. */
export function inUseOnly(list: readonly AccountUsage[]): AccountUsage[] {
  return list.filter((u) => !u.account || u.account.current);
}

/** Whether some subscription shows more than one account (the fold button is only there then). */
export function severalAccounts(list: readonly AccountUsage[]): boolean {
  const seen = new Map<string, number>();
  for (const u of list) if (u.account) seen.set(u.profileId, (seen.get(u.profileId) ?? 0) + 1);
  return [...seen.values()].some((n) => n > 1);
}

/** "32 分钟前读的", "3 小时前读的"; null when read within STALE_MS (or never). */
export function readAgo(updatedAt: string | null | undefined, now: Date): string | null {
  if (!updatedAt) return null;
  const ms = now.getTime() - Date.parse(updatedAt);
  if (!(ms >= STALE_MS)) return null;
  const mins = Math.floor(ms / 60_000);
  return mins < 120 ? `${mins} 分钟前读的` : mins < 48 * 60 ? `${Math.floor(mins / 60)} 小时前读的` : `${Math.floor(mins / (24 * 60))} 天前读的`;
}

/** Windows read before their reset time that has gone by now (the list reads again for them, once each). */
export function resetSinceRead(list: readonly AccountUsage[], now: Date): string[] {
  return list.flatMap((u) => u.windows.flatMap((w) => (afterReset(w, now) && (!u.updatedAt || Date.parse(u.updatedAt) < Date.parse(w.resetsAt!)) ? [`${keyOf(u)}|${w.label}|${w.resetsAt}`] : [])));
}

/** The time now, again every 30 seconds (the countdowns go to the minute). */
export function useNow(on: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!on) return;
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

export function UsageFooter({ link, live, sessions = [] }: { link: HostLink; live: boolean; sessions?: readonly Session[] }) {
  const [open, setOpen] = useState(() => readStored(OPEN_KEY) === "1");
  const [folded, setFolded] = useState(() => readStored(FOLD_KEY) === "1");
  const [usage, setUsage] = useState<AccountUsage[]>(readSavedUsage);
  // 刷新 still on its way (the button, the timer and opening the list can overlap).
  const [reading, setReading] = useState(0);
  const loading = reading > 0;
  // The last answer used: an older one coming back after it is dropped.
  const asked = useRef(0);
  const used = useRef(0);
  // Windows whose reset went by that the list already read again for (once each).
  const rereadFor = useRef(new Set<string>());
  // The folded line leaves out windows reset since; it ticks while folded too.
  const now = useNow(true);
  const settings = useSettings(link);
  // Which account is in use: the Host's word, as it changes — never the readings' (R4-9).
  const subs = useAccounts(link);
  const profiles = useProfiles(link) ?? [];
  const balances = profiles.filter((p) => p.balance && quotaOf(settings, p.id).footer);
  // Which entries are Gemini's accounts (their 切换 goes to agy's accounts, and waits for Gemini sessions).
  const agyProfiles = new Set(profiles.filter((p) => p.runtime === "agy").map((p) => p.id));
  const isAgy = (u: AccountUsage) => agyProfiles.has(u.profileId);
  const shown = withAccounts(usage, subs).filter((u) => quotaOf(settings, u.profileId).footer).map((u) => ({ ...u, windows: shownWindows(settings, u) }));
  const accounts = shown.filter((u) => u.account);
  const [switching, setSwitching] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const busyClaude = claudeBusy(sessions);
  const busyAgy = agyBusy(sessions);
  const busyOf = (u: AccountUsage) => (isAgy(u) ? busyAgy : busyClaude);

  const load = useCallback(
    (refresh: boolean) => {
      if (!link.url) return;
      const mine = ++asked.current;
      if (refresh) setReading((n) => n + 1);
      call(link, "GET /api/usage", {}, undefined, refresh ? { refresh: "1" } : {})
        .then((list) => {
          if (mine < used.current) return;
          used.current = mine;
          // A plain read without numbers keeps the numbers known from before.
          setUsage((cur) => list.map((u) => (u.windows.length || refresh ? u : { ...(cur.find((c) => keyOf(c) === keyOf(u)) ?? u), ...(u.account ? { account: u.account } : {}) })));
          if (refresh) writeStoredJson(STORED_KEY, list);
        })
        .catch(() => undefined)
        .finally(() => {
          if (refresh) setReading((n) => n - 1);
        });
    },
    [link],
  );

  // An account came or went (here or in another window): its numbers.
  const known = (subs ?? []).map((s) => s.accounts.map((a) => a.id).sort().join(",")).join("|");
  useEffect(() => load(false), [load, known]);
  // Open: read the accounts now and every few minutes.
  useEffect(() => {
    if (!open) return;
    load(true);
    const t = setInterval(() => load(true), REFRESH_MS);
    return () => clearInterval(t);
  }, [open, load]);

  async function switchTo(u: AccountUsage) {
    if (!u.account) return;
    setSwitching(u.account.id);
    setSwitchError(null);
    try {
      if (isAgy(u)) await call(link, "PUT /api/agy/accounts/current", {}, { id: u.account.id });
      else await call(link, "PUT /api/claude-accounts/current", {}, { id: u.account.id });
      load(false);
    } catch (err) {
      setSwitchError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setSwitching(null);
    }
  }

  // Open, and a window's reset went by since it was read: read once more for it (not again for the same window when the
  // reading still has the old one — agy's last numbers are kept when it cannot read).
  const due = (open && !loading ? resetSinceRead(shown, now).filter((k) => !rereadFor.current.has(k)) : []).join("\n");
  useEffect(() => {
    if (!due) return;
    for (const k of due.split("\n")) rereadFor.current.add(k);
    load(true);
  }, [due, load]);

  const toggle = () =>
    setOpen((v) => {
      writeStored(OPEN_KEY, v ? "0" : "1");
      return !v;
    });
  const toggleFold = () =>
    setFolded((v) => {
      writeStored(FOLD_KEY, v ? "0" : "1");
      return !v;
    });

  const several = severalAccounts(shown);
  const foldNow = several && folded;
  const listed = foldNow ? inUseOnly(shown) : shown;
  const hidden = shown.length - listed.length;

  return (
    <div className={open ? "nav-footer open" : "nav-footer"}>
      {open && (
        <div className="usage-list" data-testid="usage-list" data-folded={foldNow ? "1" : "0"}>
          {shown.length === 0 && balances.length === 0 && <span className="usage-note">没有要显示的额度。在 设置 → 额度 里选。</span>}
          {listed.map((u) =>
            u.account && foldNow ? (
              // Folded: the account in use as a single account shows (its name in the 「✓ 正在使用」 line).
              <UsageAccount key={keyOf(u)} usage={u} now={now} showAge />
            ) : u.account ? (
              <AccountCard
                key={keyOf(u)}
                usage={u}
                now={now}
                action={
                  <button
                    type="button"
                    className="btn-ghost small usage-switch"
                    disabled={!!switching || busyOf(u)}
                    title={busyOf(u) ? `有 ${isAgy(u) ? "Gemini" : "Claude"} 会话正在进行，等它结束（或停止）后再切换` : `切换到「${u.account.label}」：之后 ${isAgy(u) ? "Gemini" : "Claude 订阅"}的会话都用这个账号`}
                    onClick={() => void switchTo(u)}
                    data-testid="usage-switch"
                  >
                    {switching === u.account.id ? "切换中…" : "切换"}
                  </button>
                }
              />
            ) : (
              <UsageAccount key={keyOf(u)} usage={u} now={now} showAge />
            ),
          )}
          {!foldNow && accounts.filter((u) => !isAgy(u)).length > 1 && busyClaude && <span className="usage-note">有 Claude 会话正在进行，结束（或停止）后才能切换。</span>}
          {!foldNow && accounts.filter(isAgy).length > 1 && busyAgy && <span className="usage-note">有 Gemini 会话正在进行，结束（或停止）后才能切换 Gemini 账号。</span>}
          {switchError && (
            <span className="usage-note error" role="alert">
              {switchError}
            </span>
          )}
          {balances.map((p) => (
            <BalanceAccount key={p.id} link={link} profile={p} />
          ))}
          <div className="usage-tools">
            <button type="button" className="link-btn" onClick={() => load(true)} disabled={loading} title="再读一次各账号的额度（Gemini 的账号要跑 agy，几秒）">
              {loading ? "正在读取…" : "刷新"}
            </button>
            {several && (
              <button type="button" className="link-btn usage-fold" onClick={toggleFold} aria-pressed={foldNow} data-testid="usage-fold" title={foldNow ? "列出每个账号，可以切换" : "只留正在使用的账号，和只有一个账号时一样"}>
                {foldNow ? `展开全部账号（另 ${hidden} 个）` : "收起其他账号"}
              </button>
            )}
          </div>
        </div>
      )}
      <button type="button" className="usage-toggle" aria-expanded={open} onClick={toggle} title={open ? "收起额度" : "展开额度：订阅用量和渠道余额"}>
        <span className={live ? "dot live" : "dot"} aria-hidden="true" />
        <span data-testid="host-status">{live ? "Host 运行中" : "Host 重新连接中…"}</span>
        <span className="usage-peaks">
          {shown.filter((u) => !u.account || u.account.current).map((u) => {
            // What is left of the tightest window (2026-11-13, the user: 折叠后显示当前账号余量); every window in the tip.
            const p = peak(u, u.windows, now);
            const tip = [u.account ? `${u.label} · ${u.account.label}` : u.label, ...u.windows.map((w) => (afterReset(w, now) ? `${w.label} 已重置，等下次读取` : `${w.label} ${leftText(w.usedPercent)}${w.resetsAt ? ` · ${resetIn(w.resetsAt, now)} 后重置` : ""}`))].join("\n");
            return (
              <span key={keyOf(u)} className={p !== null && p >= 80 ? "hot" : undefined} title={tip} data-testid="usage-peak">
                {u.label} {p === null ? "—" : `${p >= 80 ? "! " : ""}${leftText(p)}`}
              </span>
            );
          })}
          {balances.map((p) => (
            <BalancePeak key={p.id} link={link} profile={p} />
          ))}
        </span>
      </button>
    </div>
  );
}

/**
 * One of the Claude subscription's accounts in the open list (方案 A, 2026-11-13): the person's name for it and, under
 * it, its name and plan at Claude; its windows side by side — the bar, what is left, when it resets. The one in use is
 * tinted and says so instead of `action` (切换).
 */
function AccountCard({ usage: u, now, action }: { usage: AccountUsage; now: Date; action: ReactNode }) {
  const a = u.account!;
  const who = [a.name && a.name !== a.label ? a.name : null, a.plan].filter(Boolean).join(" · ");
  return (
    <div className={a.current ? "usage-card current" : "usage-card"} data-testid="usage-account" data-account={a.id} data-current={a.current ? "1" : "0"}>
      <div className="usage-card-head">
        <b className="usage-card-name" title={a.email ? `${a.label} · ${a.email}` : a.label}>
          {u.label} · {a.label}
        </b>
        {a.current ? <span className="usage-card-tag">✓ 正在使用</span> : action}
      </div>
      {who && (
        <span className="usage-card-who" title={[a.name, a.email, a.plan].filter(Boolean).join(" · ")} data-testid="usage-account-who">
          {who}
        </span>
      )}
      {u.windows.length > 0 && (
        <div className="usage-card-grid" style={{ gridTemplateColumns: `repeat(${u.windows.length}, minmax(0, 1fr))` }}>
          {u.windows.map((w) => {
            const reset = afterReset(w, now);
            const used = reset ? null : w.usedPercent;
            const hot = used !== null && used >= 80;
            return (
              <div key={w.label} className="usage-cell" data-testid="usage-window">
                <span className="usage-cell-label" title={w.label}>
                  {w.label}
                </span>
                <div className="usage-bar" aria-label={reset ? `${w.label} 已重置` : used === null ? `${w.label} 用量未知` : `${w.label} 已用 ${used}%`}>
                  {used !== null && <span className={hot ? "hot" : undefined} style={{ width: `${Math.min(100, used)}%` }} />}
                </div>
                {reset ? (
                  <span className="usage-cell-left" title={resetTitle(w)}>
                    已重置
                  </span>
                ) : (
                  <span className={hot ? "usage-cell-left hot" : "usage-cell-left"} title={used === null ? "账号没有告诉用了多少" : `已用 ${used}%`}>
                    {hot ? "! " : ""}
                    {leftText(used)}
                  </span>
                )}
                {w.resetsAt && !reset && (
                  <span className="usage-cell-reset" title={`${new Date(w.resetsAt).toLocaleString()} 重置`} data-testid="usage-reset">
                    {resetIn(w.resetsAt, now)}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
      {u.note && <span className="usage-note">{u.note}</span>}
      <AgeNote usage={u} now={now} />
    </div>
  );
}

/** A window whose reset went by: what was read before it. */
const resetTitle = (w: UsageWindow) => `${w.resetsAt ? new Date(w.resetsAt).toLocaleString() : ""} 已重置；之前读到${w.usedPercent === null ? "的用量未知" : `已用 ${w.usedPercent}%`}，等下次读取更新`;

/** "32 分钟前读的" under an account read long ago (readAgo). */
function AgeNote({ usage: u, now }: { usage: AccountUsage; now: Date }) {
  const ago = readAgo(u.updatedAt, now);
  return ago ? (
    <span className="usage-note" title={u.updatedAt ? `${new Date(u.updatedAt).toLocaleString()} 读的` : undefined} data-testid="usage-age">
      {ago}
    </span>
  ) : null;
}

/**
 * One subscription account in the open list: its windows (what is left, when it resets); `action`: 切换. Also the 远程
 * line's (RemoteBanner, which says how old its numbers are itself). `showAge`: 「N 分钟前读的」 when read long ago.
 */
export function UsageAccount({ usage: u, now, action, showAge }: { usage: AccountUsage; now: Date; action?: ReactNode; showAge?: boolean }) {
  const other = !!u.account && !u.account.current;
  return (
    <div className={other ? "usage-acct other" : "usage-acct"} data-testid="usage-account" data-account={u.account?.id} data-current={u.account ? (u.account.current ? "1" : "0") : undefined}>
      <b className="usage-acct-name" title={u.account ? `${u.label} · ${u.account.label}` : u.label}>
        {other ? u.account!.label : u.label}
      </b>
      <div className="usage-acct-body">
        {u.account && (
          <div className="usage-win-line usage-acct-who">
            <span className="usage-acct-label" title={u.account.label}>
              {u.account.current ? `✓ 正在使用 · ${u.account.label}` : "○ 未使用"}
            </span>
            {action}
          </div>
        )}
        {u.windows.map((w) => {
          const reset = afterReset(w, now);
          const used = reset ? null : w.usedPercent;
          return (
            <div key={w.label} className="usage-win" data-testid="usage-window">
              <div className="usage-win-line">
                <span>{w.label}</span>
                {reset ? (
                  <span className="usage-left" title={resetTitle(w)}>
                    已重置
                  </span>
                ) : (
                  <span className="usage-left" title={used === null ? "账号没有告诉用了多少" : `已用 ${used}%`}>
                    {used === null ? "剩 —" : `剩 ${Math.max(0, 100 - used)}%`}
                  </span>
                )}
                {w.resetsAt && !reset && (
                  <span className="usage-reset" title={`${new Date(w.resetsAt).toLocaleString()} 重置`} data-testid="usage-reset">
                    <IconClock />
                    {resetIn(w.resetsAt, now)}
                  </span>
                )}
              </div>
              <div className="usage-bar" aria-label={reset ? `${w.label} 已重置` : used === null ? `${w.label} 用量未知` : `${w.label} 已用 ${used}%`}>
                {used !== null && <span className={used >= 80 ? "hot" : undefined} style={{ width: `${Math.min(100, used)}%` }} />}
              </div>
            </div>
          );
        })}
        {u.note && <span className="usage-note">{u.note}</span>}
        {showAge && <AgeNote usage={u} now={now} />}
      </div>
    </div>
  );
}

/** A channel's balance in the open list. */
function BalanceAccount({ link, profile }: { link: HostLink; profile: ModelProfile }) {
  const { balance, loading, refresh } = useBalance(link, profile);
  return (
    <div className="usage-acct" data-testid="usage-balance">
      <b className="usage-acct-name">{profile.label}</b>
      <div className="usage-win-line">
        <span className={balance && !balance.ok ? "usage-note" : undefined}>{loading && !balance ? "正在查询…" : balance ? balanceText(balance) : "—"}</span>
        <button type="button" className="link-btn usage-query" onClick={refresh} disabled={loading}>
          查询
        </button>
      </div>
    </div>
  );
}

/** A channel's balance in the folded line: "DeepSeek ¥88.10". */
function BalancePeak({ link, profile }: { link: HostLink; profile: ModelProfile }) {
  const { balance } = useBalance(link, profile);
  return (
    <span title={balance ? balanceText(balance) : undefined}>
      {profile.label} {balance?.ok ? money(balance.remaining ?? balance.used, balance.unit) : "—"}
    </span>
  );
}
