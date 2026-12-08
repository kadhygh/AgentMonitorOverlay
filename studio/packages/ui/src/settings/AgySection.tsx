import { useState } from "react";
import type { AgyAccount, AgyStatus } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { useLiveResource } from "../host/live.js";
import { AccountItem, RenameField, StayingNote, useAccountGroups, type SignInView } from "./AccountItem.js";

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
  const { groups, staying } = useAccountGroups(link, "agy", status?.accounts ?? [], status?.current ?? "");
  const [renaming, setRenaming] = useState<string | null>(null);
  const viewOf = (a: AgyAccount, twin: boolean): SignInView => {
    const s = STATE[a.signIn.state];
    const running = a.login?.state === "running";
    const signedOut = a.signIn.state === "signed-out";
    const unusable = a.signIn.state === "unusable";
    // agy's logout ends the sign-in: the terminal's when it is that one. Whether it ends another sign-in of the same
    // Google account too is not known.
    const risk = a.isDefault ? "这是 agy 自己的登录，终端里的 agy 也会一起退出登录。" : twin ? "同一个 Google 账号还有一份和终端共用的登录，那一份可能也会一起失效（没有验证过）。" : "";
    const login = () => {
      if (signedOut || !risk || window.confirm(`重新登录「${a.label}」？会先登出：${risk}`)) void act(`login:${a.id}`, () => call(link, "POST /api/agy/accounts/:id/login", { id: a.id }, { fresh: !signedOut }));
    };
    return {
      id: a.id,
      label: a.label,
      withTerminal: a.isDefault,
      dir: a.dir,
      ok: !signedOut && !unusable,
      state: `${s.mark} ${s.text}`,
      sub: [a.email && a.email !== a.label ? a.email : null, a.tier].filter(Boolean).join(" · "),
      signIn: running || !(signedOut || unusable) ? null : { label: signedOut ? "登录" : "重新登录", title: signedOut ? "在浏览器里登录这个账号" : "先登出、再在浏览器里登录（换一个 Google 账号，或账号卡住时用）", run: login },
      actions: running
        ? [{ label: "改名", run: () => setRenaming(a.id) }]
        : [
            !signedOut && !unusable && { label: "重新登录", title: "先登出、再在浏览器里登录（换一个 Google 账号，或账号卡住时用）", run: login },
            { label: "检查", title: "开一次 agy 看这个账号能不能用、读一次额度；不调模型，不开浏览器", run: () => void act(`check:${a.id}`, () => call(link, "POST /api/agy/accounts/:id/check", { id: a.id })) },
            { label: "改名", run: () => setRenaming(a.id) },
            !signedOut && {
              label: "登出",
              title: "退出这个账号的登录；账号留在列表里",
              run: () => {
                if (!risk || window.confirm(`登出「${a.label}」？${risk}`)) void act(`logout:${a.id}`, () => call(link, "POST /api/agy/accounts/:id/logout", { id: a.id }), `「${a.label}」已登出`);
              },
            },
            !a.isDefault &&
              a.id !== status?.current && {
                label: "删除",
                run: () => {
                  const what = twin ? "只删 Studio 里添加的这一份的文件夹，不登出，和终端共用的那份不受影响。" : "会登出它、删掉它在本机的文件夹。";
                  if (window.confirm(`删除账号「${a.label}」？${what}对话记录和终端的放在一起，不受影响。`)) void act(`remove:${a.id}`, () => call(link, "DELETE /api/agy/accounts/:id", { id: a.id }), `已删除「${a.label}」`);
                },
              },
          ],
      below: <AccountTrouble account={a} />,
    };
  };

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
            {groups.map((g) => {
              const edited = g.signIns.find((a) => a.id === renaming);
              return (
                <AccountItem
                  key={g.id}
                  testId="agy-account"
                  group={g}
                  views={g.signIns.map((a) => viewOf(a, g.signIns.length > 1))}
                  currentSignIn={status.current}
                  busy={busy}
                  onSwitch={(id, name) => void act(`switch:${id}`, () => call(link, "PUT /api/agy/accounts/current", {}, { id }), `已切换到「${name}」`)}
                  rename={edited && <RenameField value={edited.label} onCancel={() => setRenaming(null)} onSave={(text) => void act(`rename:${edited.id}`, () => call(link, "PATCH /api/agy/accounts/:id", { id: edited.id }, { label: text })).then(() => setRenaming(null))} />}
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
            <li>「和终端共用」的就是 agy 自己的登录，你在终端里用 agy 也是它；登出它，终端里的 agy 也会退出登录。添加的账号各有自己的文件夹，登录互不影响。</li>
            <li>只有点「登录 / 重新登录」才会打开浏览器；读额度、检查、会话碰到登录问题都不会自己弹登录页。</li>
            <li>「登录」时 agy 会直接用它存着的登录，所以账号卡住（反复要验证、换不了号）时点「重新登录」：先登出再开浏览器。浏览器里自动选中了用不了的那个 Google 账号的话，选「使用其他账号」，或者把登录页复制到无痕窗口里登录。</li>
            <li>有会话在跑也能切换：正在跑的在原来的账号上做完这一轮，下一条消息（包括排队的）换到新账号。后台工作流还在跑的会话留在原来的账号上，结束了再换。还有会话在用的账号不能登出、重新登录或删除。额度用完不会自动换号。</li>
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

/** An account Google will not serve (agy's words, what to do), a sign-in going on or one that failed. */
function AccountTrouble({ account: a }: { account: AgyAccount }) {
  const running = a.login?.state === "running";
  return (
    <>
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
                ，验证完在「⋯」里点「检查」；
              </>
            ) : (
              "可能是这个账号要先在浏览器里验证、没开通，或者地区 / 档位不支持；"
            )}
            要换账号就点「重新登录」，在浏览器里选「使用其他账号」（或用无痕窗口）；不用了就在「⋯」里「登出」。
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
    </>
  );
}
