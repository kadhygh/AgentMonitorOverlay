import { useState, type ReactNode } from "react";
import type { HostLink } from "../host/client.js";
import { ActionMenu, type MenuAction } from "../lib/ActionMenu.js";
import { stayingLines, useAccounts } from "../lib/accounts.js";

// 设置 → 模型: an account of the Claude or Gemini subscription, the same for both (R4-9, plans/multi-account.md): its name,
// 当前 / 和终端共用, 切换 (or 登录), the rest under 「⋯」. Two sign-ins of one account are one item with a line for each:
// signing in again, out, or deleting is done to one of them, never to 「the account」 — the terminal's is one of the two.

/** One sign-in of an account: what is said of it and what can be done to it. */
export interface SignInView {
  id: string;
  label: string;
  withTerminal: boolean;
  dir: string;
  /** Whether a session can run on it ("✓ 已登录"). */
  ok: boolean;
  state: string;
  /** Email and plan. */
  sub: string;
  /** Instead of 切换 when it has to be signed in first. */
  signIn: { label: string; title: string; run(): void } | null;
  actions: ReadonlyArray<MenuAction | false>;
  /** A sign-in going on, what is wrong with it. */
  below?: ReactNode;
}

export interface AccountGroup<T> {
  /** The sign-in switching takes. */
  id: string;
  label: string;
  current: boolean;
  signIns: T[];
}

/** The sign-ins by account, as the Host put them together (each on its own with an older Host, or one it does not list yet). */
export function useAccountGroups<T extends { id: string; label: string }>(link: HostLink, provider: "claude" | "agy", list: readonly T[], current: string): { groups: AccountGroup<T>[]; staying: string[] } {
  const sub = useAccounts(link)?.find((s) => s.provider === provider);
  const groups: AccountGroup<T>[] = [];
  for (const a of list) {
    if (groups.some((g) => g.signIns.includes(a))) continue;
    const row = sub?.accounts.find((r) => r.logins.includes(a.id));
    const signIns = row ? list.filter((x) => row.logins.includes(x.id)) : [a];
    const main = signIns.find((x) => x.id === current) ?? signIns.find((x) => x.id === row?.id) ?? a;
    groups.push({ id: main.id, label: signIns.length > 1 && row ? row.label : main.label, current: signIns.some((x) => x.id === current), signIns });
  }
  return { groups, staying: stayingLines(sub?.staying ?? [], (id) => sub?.accounts.find((r) => r.id === id)?.label ?? "旧账号") };
}

export function AccountItem({ testId, group: g, views, currentSignIn, busy, onSwitch, rename }: { testId: string; group: AccountGroup<{ id: string; label: string }>; views: readonly SignInView[]; /** The sign-in in use. */ currentSignIn: string; busy: string | null; onSwitch(id: string, label: string): void; /** The name's field while it is being changed. */ rename: ReactNode }) {
  const main = views.find((v) => v.id === g.id) ?? views[0]!;
  const several = views.length > 1;
  return (
    <div className={g.current ? "claude-account current" : "claude-account"} role="listitem" data-testid={testId} data-id={g.id} data-current={g.current ? "1" : "0"}>
      <div className="claude-account-head">
        {rename || (
          <b className="claude-account-name" title={main.dir}>
            {g.label}
          </b>
        )}
        {g.current && <span className="usage-now">当前</span>}
        {!several && main.withTerminal && <SharedTag />}
        <span className="spacer" />
        {main.signIn ? (
          <button type="button" className="btn-primary small" disabled={!!busy} title={main.signIn.title} onClick={main.signIn.run} data-testid={`${testId}-login`}>
            {main.signIn.label}
          </button>
        ) : (
          !g.current &&
          main.ok && (
            <button type="button" className="btn-ghost small" disabled={!!busy} title={`切换到「${g.label}」：之后的消息都用这个账号；正在跑的会话做完这一轮再换`} onClick={() => onSwitch(g.id, g.label)} data-testid={`${testId}-switch`}>
              {busy === `switch:${g.id}` ? "切换中…" : "切换"}
            </button>
          )
        )}
        {!several && <More view={main} busy={busy} />}
      </div>
      {several ? (
        <>
          <span className="settings-hint">同一个账号登录了 {views.length} 份，额度是同一份。重新登录、登出、删除只对选中的那一份：</span>
          {views.map((v) => (
            <div key={v.id} className="claude-account-signin" data-testid="account-signin" data-id={v.id}>
              <div className="claude-account-sub">
                {v.withTerminal ? <SharedTag /> : <span className="claude-account-tag">Studio 里添加的</span>}
                <State view={v} />
                {v.id === currentSignIn && <span>正在用这一份</span>}
                <span className="spacer" />
                <More
                  view={v}
                  busy={busy}
                  extra={g.current && v.id !== currentSignIn && v.ok && { label: "改用这一份", run: () => onSwitch(v.id, g.label), title: "还是同一个账号，只是换成用这一份登录" }}
                />
              </div>
              {v.below}
            </div>
          ))}
        </>
      ) : (
        <>
          <span className="claude-account-sub">
            <State view={main} />
            {main.sub && <span>{main.sub}</span>}
          </span>
          {main.below}
        </>
      )}
    </div>
  );
}

const SharedTag = () => (
  <span className="claude-account-tag" title="就是你在终端里用的那份登录：终端里换了账号，这里跟着变">
    和终端共用
  </span>
);

const State = ({ view: v }: { view: SignInView }) => (
  <span className={`credential-state${v.ok ? " saved" : ""}`} data-testid="account-state">
    {v.state}
  </span>
);

function More({ view: v, busy, extra }: { view: SignInView; busy: string | null; extra?: MenuAction | false }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button
        type="button"
        className="btn-ghost small"
        aria-label={`「${v.label}」的更多操作`}
        aria-haspopup="menu"
        disabled={!!busy}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.left, y: r.bottom + 2 });
        }}
        data-testid="account-more"
      >
        {busy?.endsWith(`:${v.id}`) && !busy.startsWith("switch:") ? "…" : "⋯"}
      </button>
      {at && <ActionMenu label={`「${v.label}」`} at={at} groups={[[extra ?? false, ...v.actions]]} onClose={() => setAt(null)} testId="account-menu" />}
    </>
  );
}

/** 改名 in place of the name. */
export function RenameField({ value, onSave, onCancel }: { value: string; onSave(label: string): void; onCancel(): void }) {
  const [text, setText] = useState(value);
  return (
    <form
      className="claude-account-rename"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(text);
      }}
    >
      <input className="field" value={text} onChange={(e) => setText(e.target.value)} maxLength={60} aria-label="账号名字" autoFocus />
      <button type="submit" className="btn-ghost small">
        保存
      </button>
      <button type="button" className="btn-ghost small" onClick={onCancel}>
        取消
      </button>
    </form>
  );
}

/** Under the list: the sessions still on another account after a switch. */
export function StayingNote({ lines }: { lines: readonly string[] }) {
  return lines.length ? (
    <span className="settings-hint" role="status" data-testid="accounts-staying">
      {lines.map((l) => (
        <span key={l} style={{ display: "block" }}>
          ◐ {l}
        </span>
      ))}
    </span>
  ) : null;
}
