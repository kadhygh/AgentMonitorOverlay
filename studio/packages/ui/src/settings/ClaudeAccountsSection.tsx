import { useEffect, useState } from "react";
import type { ClaudeAccount, ClaudeAccountsState, StudioSettings } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { AccountItem, RenameField, StayingNote, useAccountGroups, type SignInView } from "./AccountItem.js";

// 设置 → 模型 → Claude 订阅 (Claude 多账号, 2026-11-03, the user: 登录多账号在设置界面做). Each account is a Claude Code
// config dir of its own, signed in with Claude Code's own `auth login` (Studio keeps no Claude.ai credential); the
// added ones share the default dir's conversation records, so a session goes on under whichever account is current.
// Switching takes effect at once; sessions at work finish their turn on the old account (R4-9).

const PLAN: Record<string, string> = { max: "Max", pro: "Pro", team: "Team", enterprise: "Enterprise", free: "Free" };

export function ClaudeAccountsSection({ link, settings }: { link: HostLink; settings: StudioSettings }) {
  // Every change reaches here with the settings; the page also reads the list when it opens (a login made in a terminal,
  // or one gone, shows at once) and after each action.
  const [state, setState] = useState<ClaudeAccountsState>(settings.claudeAccounts);
  useEffect(() => setState(settings.claudeAccounts), [settings.claudeAccounts]);
  useEffect(() => {
    call(link, "GET /api/claude-accounts")
      .then(setState)
      .catch(() => undefined);
  }, [link]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const local = settings.claudeLocal;

  async function act(key: string, fn: () => Promise<ClaudeAccountsState>, done?: string) {
    setBusy(key);
    setMessage(null);
    try {
      setState(await fn());
      if (done) setMessage({ text: done });
    } catch (err) {
      setMessage({ text: err instanceof HostApiError ? err.message : String(err), error: true });
    } finally {
      setBusy(null);
    }
  }

  const { groups, staying } = useAccountGroups(link, "claude", state.accounts, state.current);
  const [renaming, setRenaming] = useState<string | null>(null);
  const viewOf = (a: ClaudeAccount, twin: boolean): SignInView => {
    const signedIn = a.signedIn !== false;
    const waiting = a.login?.state === "waiting";
    const login = () => void act(`login:${a.id}`, () => call(link, "POST /api/claude-accounts/:id/login", { id: a.id }));
    return {
      id: a.id,
      label: a.label,
      withTerminal: a.isDefault,
      dir: a.dir,
      ok: signedIn,
      state: a.signedIn === null ? "无法检测登录" : signedIn ? "✓ 已登录" : "! 没有登录，或登录过期了",
      sub: [a.email && a.email !== a.label ? a.email : null, a.claudePlan ?? (a.plan ? (PLAN[a.plan] ?? a.plan) : null)].filter(Boolean).join(" · "),
      signIn: signedIn || waiting ? null : { label: "登录", title: a.isDefault ? "在浏览器里登录；终端里的 claude 也用这份登录" : "在浏览器里登录这个账号", run: login },
      actions: waiting
        ? [{ label: "改名", run: () => setRenaming(a.id) }]
        : [
            signedIn && {
              label: "重新登录",
              title: "在浏览器里重新登录，可以换成别的账号",
              run: () => {
                if (!a.isDefault || window.confirm("重新登录和终端共用的这一份？在浏览器里选了别的账号的话，终端里的 claude 也会换成那个账号。")) login();
              },
            },
            { label: "改名", run: () => setRenaming(a.id) },
            !a.isDefault &&
              a.id !== state.current && {
                label: "删除",
                run: () => {
                  const what = twin ? "只删 Studio 里添加的这一份登录和它的配置目录，和终端共用的那份不受影响。" : "会删掉它在本机的登录和配置目录。";
                  if (window.confirm(`删除账号「${a.label}」？${what}对话记录和终端的放在一起，不受影响。`)) void act(`remove:${a.id}`, () => call(link, "DELETE /api/claude-accounts/:id", { id: a.id }), `已删除「${a.label}」`);
                },
              },
          ],
      below: a.login && <LoginState link={link} account={a} act={act} />,
    };
  };
  return (
    <div className="claude-login" aria-label="Claude 订阅" data-testid="claude-accounts">
      <span className="settings-hint">
        用本机 Claude Code 的登录。可以登录多个账号（每个账号一个独立的配置目录，Claude Code 官方的多账号做法），在这里或左下角的额度里切换；Claude 订阅的新消息都用「当前」的那个账号。
      </span>
      <div className="claude-accounts" role="list">
        {groups.map((g) => {
          const edited = g.signIns.find((a) => a.id === renaming);
          return (
            <AccountItem
              key={g.id}
              testId="claude-account"
              group={g}
              views={g.signIns.map((a) => viewOf(a, g.signIns.length > 1))}
              currentSignIn={state.current}
              busy={busy}
              onSwitch={(id, name) => void act(`switch:${id}`, () => call(link, "PUT /api/claude-accounts/current", {}, { id }), `已切换到「${name}」`)}
              rename={edited && <RenameField value={edited.label} onCancel={() => setRenaming(null)} onSave={(text) => void act(`rename:${edited.id}`, () => call(link, "PATCH /api/claude-accounts/:id", { id: edited.id }, { label: text })).then(() => setRenaming(null))} />}
            />
          );
        })}
      </div>
      <StayingNote lines={staying} />
      {adding ? (
        <form
          className="claude-account-add"
          onSubmit={(e) => {
            e.preventDefault();
            void act("add", () => call(link, "POST /api/claude-accounts", {}, { label }), "已开始登录：在打开的浏览器里登录要添加的账号").then(() => {
              setAdding(false);
              setLabel("");
            });
          }}
        >
          <input className="field" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="名字（可不填，默认用账号邮箱）" maxLength={60} aria-label="账号名字" data-testid="claude-account-label" autoFocus />
          <button type="submit" className="btn-primary small" disabled={busy === "add"} data-testid="claude-account-add-go">
            {busy === "add" ? "正在启动…" : "登录"}
          </button>
          <button type="button" className="btn-ghost small" onClick={() => setAdding(false)}>
            取消
          </button>
        </form>
      ) : (
        <div className="settings-row">
          <button type="button" className="btn-ghost small" onClick={() => setAdding(true)} data-testid="claude-account-add">
            + 添加账号
          </button>
        </div>
      )}
      {message && (
        <span className={message.error ? "form-error" : "settings-hint"} role={message.error ? "alert" : undefined}>
          {message.text}
        </span>
      )}
      <ul className="settings-hint claude-login-notes" data-testid="claude-login-notes">
        <li>
          对话记录写进 <code>{local.dir}\projects</code>，和你终端的会话放在一起；添加的账号也用这一份（链接过去），所以切换账号后会话能接着聊，Claude 的记忆也是同一份。
        </li>
        <li>添加的账号沿用和终端共用的那份 CLAUDE.md、settings.json、skills 和插件；MCP 服务器只用 Studio 自己的。</li>
        <li>有会话在跑也能切换：正在跑的在原来的账号上做完这一轮，下一条消息换到新账号。后台命令还在跑的会话留在原来的账号上，命令结束了再换。额度用完不会自动换账号。</li>
        <li>左下角的额度按账号分开显示，各读各的登录（只读）。</li>
      </ul>
    </div>
  );
}

/** A sign-in going on (the browser, the code it may ask for) or one that failed. */
function LoginState({ link, account: a, act }: { link: HostLink; account: ClaudeAccount; act(key: string, fn: () => Promise<ClaudeAccountsState>, done?: string): Promise<void> }) {
  const [code, setCode] = useState("");
  if (!a.login) return null;
  return (
    <div className="claude-account-login" data-testid="claude-account-login" data-state={a.login.state}>
      {a.login.state === "waiting" ? (
        <>
          <span className="settings-hint">◐ 正在等你在浏览器里登录…{a.login.url ? "" : "（正在打开浏览器）"}</span>
          {a.login.url && (
            <span className="settings-hint">
              浏览器没打开？
              <button type="button" className="link-btn" onClick={() => void (window.amo?.openExternal ? window.amo.openExternal(a.login!.url!) : window.open(a.login!.url!, "_blank"))}>
                打开登录页
              </button>
              。登录后页面给了一串代码的话，粘贴到这里：
            </span>
          )}
          <form
            className="claude-account-code"
            onSubmit={(e) => {
              e.preventDefault();
              void act(`code:${a.id}`, () => call(link, "POST /api/claude-accounts/:id/login/code", { id: a.id }, { code })).then(() => setCode(""));
            }}
          >
            <input className="field" value={code} onChange={(e) => setCode(e.target.value)} placeholder="登录页给的代码（浏览器自动完成时不用填）" aria-label="登录代码" />
            <button type="submit" className="btn-ghost small" disabled={!code.trim()}>
              提交
            </button>
            <button type="button" className="btn-ghost small" onClick={() => void act(`cancel:${a.id}`, () => call(link, "DELETE /api/claude-accounts/:id/login", { id: a.id }))}>
              取消登录
            </button>
          </form>
        </>
      ) : (
        <span className="form-error" role="alert">
          ! {a.login.error ?? "登录没有完成"}
          <button type="button" className="link-btn" onClick={() => void act(`cancel:${a.id}`, () => call(link, "DELETE /api/claude-accounts/:id/login", { id: a.id }))}>
            知道了
          </button>
        </span>
      )}
    </div>
  );
}
