import { useState } from "react";
import type { AgyAccount, AgyStatus } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { useLiveResource } from "../host/live.js";

// 设置 → 模型 → Antigravity · Gemini (2026-11-24, plans/agy.md): which agy Gemini sessions run on, its Google accounts
// and their sign-ins, 「检查」, and the models besides Gemini agy offers — off until turned on here (the user: 默认不可选，
// 但是可以在设置里将这些选出来).
//
// Gemini 多账号 (2026-12-01, the user: 多账号，整个流程都要有): the default account is agy's own (the terminal's too); each
// added one is a folder of its own. 「登录 / 重新登录」 are the only things that open a browser; a sign-in problem shows
// agy's words, Google's page to verify, and what to do (the user: 卡住时有明确提示，不要让人自己翻目录).

const STATE: Record<AgyAccount["signIn"]["state"], { mark: string; text: string; ok: boolean }> = {
  "signed-in": { mark: "✓", text: "已登录", ok: true },
  "signed-out": { mark: "○", text: "没有登录", ok: false },
  unusable: { mark: "!", text: "账号用不了 Gemini", ok: false },
  unknown: { mark: "◐", text: "不知道登录了没有（点「检查」）", ok: false },
};

const openExternal = (url: string) => void (window.amo?.openExternal ? window.amo.openExternal(url) : window.open(url, "_blank"));

export function AgySection({ link }: { link: HostLink }) {
  // profiles.updated follows a sign-in, a 「检查」, what a session learnt of an account and a change of the models.
  const [status, setStatus, reload] = useLiveResource<AgyStatus | null>({ load: () => call(link, "GET /api/agy"), initial: null, reloadOn: (e) => e.type === "profiles.updated" }, [link]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");

  async function act(key: string, fn: () => Promise<AgyStatus>, done?: string) {
    setBusy(key);
    setMessage(null);
    try {
      setStatus(await fn());
      if (done) setMessage({ text: done });
    } catch (err) {
      setMessage({ text: err instanceof HostApiError ? err.message : String(err), error: true });
      reload();
    } finally {
      setBusy(null);
    }
  }

  const toggleModel = (id: string, on: boolean) => {
    const now = status?.extraModels ?? [];
    const extraModels = on ? [...now, id] : now.filter((x) => x !== id);
    void act("models", () => call(link, "PUT /api/agy", {}, { extraModels }));
  };

  const others = (status?.offered ?? []).filter((m) => !/^gemini/i.test(m.id));
  const current = status?.accounts.find((a) => a.id === status.current);

  return (
    <div className="dsh-section" data-testid="agy-section">
      <span className="settings-hint">
        用 Google 的 Antigravity CLI（agy）跑 Gemini，登录的是你自己的 Google 账号，用量算在这个账号上。运行中发的消息会排队，这一轮做完接着发；不能分支、不能在终端打开。权限：只读 = agy 的计划模式，可写 = 自动接受编辑（命令照样问你），完全访问 = 不再询问。
      </span>
      <div className="settings-row" data-testid="agy-exe">
        <span className="settings-label">agy</span>
        {status?.exe && !status.unavailable ? (
          <span className="settings-hint">
            ✓ {status.exe.version ? `${status.exe.version} · ` : ""}
            <code>{status.exe.path}</code>
          </span>
        ) : status ? (
          <span className="form-error">! {status.unavailable}</span>
        ) : (
          <span className="settings-hint">正在读取…</span>
        )}
      </div>
      {status && !status.unavailable && (
        <>
          <span className="settings-label">Google 账号</span>
          <div className="claude-accounts" role="list" data-testid="agy-accounts">
            {status.accounts.map((a) => (
              <AccountRow key={a.id} link={link} account={a} current={a.id === status.current} switchBlocked={status.switchBlocked} busy={busy} act={act} />
            ))}
          </div>
          {adding ? (
            <form
              className="claude-account-add"
              onSubmit={(e) => {
                e.preventDefault();
                void act("add", () => call(link, "POST /api/agy/accounts", {}, { label }), "已开始登录：在打开的浏览器里登录要添加的 Google 账号").then(() => {
                  setAdding(false);
                  setLabel("");
                });
              }}
            >
              <input className="field" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="名字（可不填，默认用 Google 账号邮箱）" maxLength={60} aria-label="账号名字" data-testid="agy-account-label" autoFocus />
              <button type="submit" className="btn-primary small" disabled={busy === "add"} data-testid="agy-account-add-go">
                {busy === "add" ? "正在启动…" : "登录"}
              </button>
              <button type="button" className="btn-ghost small" onClick={() => setAdding(false)}>
                取消
              </button>
            </form>
          ) : (
            <div className="settings-row">
              <button type="button" className="btn-ghost small" onClick={() => setAdding(true)} data-testid="agy-account-add">
                + 添加账号
              </button>
              {status.switchBlocked && (
                <span className="settings-hint" data-testid="agy-switch-blocked">
                  {status.switchBlocked}
                </span>
              )}
            </div>
          )}
          {status.check && (
            <span className={status.check.ok ? "settings-hint" : "form-error"} data-testid="agy-check-result">
              {status.check.ok ? "✓ " : "✗ "}
              {current ? `「${current.label}」：` : ""}
              {status.check.message}
              {status.check.version && status.exe?.version && status.check.version !== status.exe.version ? `（检查的是 ${status.check.version}，agy 之后更新过，再点一次检查）` : ""}
            </span>
          )}
          <ul className="settings-hint claude-login-notes" data-testid="agy-login-notes">
            <li>「本机默认账号」就是 agy 自己的登录，你在终端里用 agy 也是它；登出它，终端里的 agy 也会退出登录。添加的账号各有自己的文件夹，登录互不影响。</li>
            <li>只有点「登录 / 重新登录」才会打开浏览器；读额度、检查、会话碰到登录问题都不会自己弹登录页。</li>
            <li>「登录」时 agy 会直接用它存着的登录，所以账号卡住（反复要验证、换不了号）时点「重新登录」：先登出再开浏览器。浏览器里自动选中了用不了的那个 Google 账号的话，选「使用其他账号」，或者把登录页复制到无痕窗口里登录。</li>
            <li>有 Gemini 会话正在进行时不能切换或登出；切换后，空闲会话的下一条消息就用新账号。额度用完不会自动换号。</li>
          </ul>
        </>
      )}
      {/* 2026-11-25 (事项 6): only when agy named the plan in an answer it gives anyway; Studio never asks Google for it. */}
      {status?.tier && !status.unavailable && (
        <div className="settings-row" data-testid="agy-tier">
          <span className="settings-label">套餐</span>
          <span className="settings-hint" title="agy 开会话时自己报的套餐名；额度剩多少在左下角（从 agy 自己的 /usage 读，设置 → 额度 里可以关）">
            {status.tier}
          </span>
        </div>
      )}
      {others.length > 0 && (
        <>
          <span className="settings-label">Gemini 以外的型号</span>
          <span className="settings-hint">agy 也能用这些型号（经 Google 转），默认不出现在模型选择里，勾上的才出现。</span>
          {others.map((m) => {
            const on = !!status?.extraModels.includes(m.id);
            return (
              <label key={m.id} className="settings-row" data-testid={`agy-model-${m.id}`}>
                <input type="checkbox" checked={on} disabled={!!busy} onChange={(e) => toggleModel(m.id, e.target.checked)} />
                <span>{m.label}</span>
                <code className="settings-hint">{m.id}</code>
              </label>
            );
          })}
        </>
      )}
      {status && !status.unavailable && !status.offered.length && <span className="settings-hint">agy 有哪些型号要「检查」一次（或开一个会话）才知道。</span>}
      {message && (
        <span className={message.error ? "form-error" : "settings-hint"} role={message.error ? "alert" : "status"}>
          {message.text}
        </span>
      )}
    </div>
  );
}

function AccountRow({
  link,
  account: a,
  current,
  switchBlocked,
  busy,
  act,
}: {
  link: HostLink;
  account: AgyAccount;
  current: boolean;
  switchBlocked: string | null;
  busy: string | null;
  act(key: string, fn: () => Promise<AgyStatus>, done?: string): Promise<void>;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const state = STATE[a.signIn.state];
  const running = a.login?.state === "running";
  const signedOut = a.signIn.state === "signed-out";
  const blockedHere = current ? switchBlocked : null;
  const sub = [a.email && a.email !== a.label ? a.email : null, a.tier].filter(Boolean).join(" · ");
  return (
    <div className={current ? "claude-account current" : "claude-account"} role="listitem" data-testid="agy-account" data-id={a.id} data-current={current ? "1" : "0"} data-state={a.signIn.state}>
      <div className="claude-account-head">
        {renaming !== null ? (
          <form
            className="claude-account-rename"
            onSubmit={(e) => {
              e.preventDefault();
              void act(`rename:${a.id}`, () => call(link, "PATCH /api/agy/accounts/:id", { id: a.id }, { label: renaming })).then(() => setRenaming(null));
            }}
          >
            <input className="field" value={renaming} onChange={(e) => setRenaming(e.target.value)} maxLength={60} aria-label="账号名字" autoFocus />
            <button type="submit" className="btn-ghost small">
              保存
            </button>
            <button type="button" className="btn-ghost small" onClick={() => setRenaming(null)}>
              取消
            </button>
          </form>
        ) : (
          <b className="claude-account-name" title={a.dir}>
            {a.label}
          </b>
        )}
        {current && <span className="claude-account-badge">✓ 正在使用</span>}
        {a.isDefault && <span className="claude-account-tag">本机默认</span>}
        <span className="spacer" />
        {!current && !signedOut && !running && (
          <button
            type="button"
            className="btn-primary small"
            disabled={!!busy || !!switchBlocked}
            title={switchBlocked ?? `切换到「${a.label}」：之后 Gemini 会话都用这个账号`}
            onClick={() => void act(`switch:${a.id}`, () => call(link, "PUT /api/agy/accounts/current", {}, { id: a.id }), `已切换到「${a.label}」`)}
            data-testid="agy-account-switch"
          >
            {busy === `switch:${a.id}` ? "切换中…" : "切换"}
          </button>
        )}
        {!running && (
          <button
            type="button"
            className="btn-ghost small"
            disabled={!!busy || (!signedOut && !!blockedHere)}
            title={signedOut ? "在浏览器里登录这个账号" : "先登出、再在浏览器里登录（换一个 Google 账号，或账号卡住时用）"}
            onClick={() => void act(`login:${a.id}`, () => call(link, "POST /api/agy/accounts/:id/login", { id: a.id }, { fresh: !signedOut }))}
            data-testid="agy-account-login"
          >
            {signedOut ? "登录" : "重新登录"}
          </button>
        )}
        {!signedOut && !running && (
          <button
            type="button"
            className="btn-ghost small"
            disabled={!!busy || !!blockedHere}
            title={blockedHere ?? (a.isDefault ? "退出 agy 的登录（终端里的 agy 也会退出）；账号留在列表里" : "退出这个账号的登录；账号留在列表里")}
            onClick={() => {
              if (!a.isDefault || window.confirm("登出本机默认账号？这是 agy 自己的登录，终端里的 agy 也会一起退出登录。")) void act(`logout:${a.id}`, () => call(link, "POST /api/agy/accounts/:id/logout", { id: a.id }), `「${a.label}」已登出`);
            }}
            data-testid="agy-account-logout"
          >
            {busy === `logout:${a.id}` ? "登出中…" : "登出"}
          </button>
        )}
        {!running && (
          <button type="button" className="btn-ghost small" disabled={!!busy} onClick={() => void act(`check:${a.id}`, () => call(link, "POST /api/agy/accounts/:id/check", { id: a.id }))} data-testid="agy-check" title="开一次 agy 看这个账号能不能用、读一次额度；不调模型，不开浏览器">
            {busy === `check:${a.id}` ? "检查中…" : "检查"}
          </button>
        )}
        {renaming === null && !running && (
          <button type="button" className="btn-ghost small" disabled={!!busy} onClick={() => setRenaming(a.label)}>
            改名
          </button>
        )}
        {!a.isDefault && !current && !running && (
          <button
            type="button"
            className="btn-ghost small danger"
            disabled={!!busy}
            onClick={() => {
              if (window.confirm(`删除账号「${a.label}」？会登出它、删掉它在本机的文件夹；对话记录在默认账号那里，不受影响。`)) void act(`remove:${a.id}`, () => call(link, "DELETE /api/agy/accounts/:id", { id: a.id }), `已删除「${a.label}」`);
            }}
            data-testid="agy-account-remove"
          >
            删除
          </button>
        )}
      </div>
      <span className="claude-account-sub">
        <span className={`credential-state${state.ok ? " saved" : ""}`} data-testid="agy-account-state">
          {state.mark} {state.text}
        </span>
        {sub && <span>{sub}</span>}
        <code className="login-dir" title={a.dir}>
          {a.dir}
        </code>
      </span>
      {a.signIn.state === "unusable" && (
        <div className="claude-account-login" data-testid="agy-account-trouble">
          <span className="form-error">agy 的原话：{a.signIn.said ?? "（没有说原因）"}</span>
          <span className="settings-hint">
            {a.signIn.verifyUrl ? (
              <>
                要验证账号就
                <button type="button" className="link-btn" onClick={() => openExternal(a.signIn.verifyUrl!)} data-testid="agy-account-verify">
                  打开 Google 的验证页
                </button>
                ，验证完点「检查」；
              </>
            ) : (
              "可能是这个账号要先在浏览器里验证、没开通，或者地区 / 档位不支持；"
            )}
            要换账号就点「重新登录」，在浏览器里选「使用其他账号」（或用无痕窗口）；不用了就「登出」。
          </span>
        </div>
      )}
      {a.login && (
        <div className="claude-account-login" data-testid="agy-account-login-state" data-state={a.login.state}>
          {running ? (
            <span className="settings-hint">◐ {a.login.message}。浏览器里卡在验证页的话，先在那里完成验证；选错了账号就关掉页面，等它超时后点「重新登录」。</span>
          ) : (
            <span className="form-error" role="alert">
              ! {a.login.message}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
