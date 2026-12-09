import { useCallback, useEffect, useState } from "react";
import { permissionRuleLabel, type PermissionRule, type PermissionRuleKind, type PermissionShell, type PermissionsState, type PermissionTrial } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { KIND_LABEL } from "../chat/ApprovalRules.js";

// 设置 → 审批规则 (R5-3, 2026-12-09, plans/permissions.md): the commands models may run without asking, 全局 and by
// project (the user: 每个项目最好有自己的规则), the groups of 总是问我 Studio brings, and 试一条命令. Only here and on an
// approval card: no AI tool writes rules.

const errorText = (err: unknown) => (err instanceof HostApiError ? err.message : err instanceof Error ? err.message : String(err));
const when = (at?: string) => (at ? new Date(at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const KIND_HINT: Record<PermissionRuleKind, string> = {
  prefix: "写命令开头的几个词，例如 git diff、Get-ChildItem、rg：后面的参数怎么写都放行，只存怎么写都只是读的程序。python、node、npm 这类能跑任意代码的不行。",
  script: "写解释器加脚本的完整路径，例如 python \"G:/项目/scripts/check.py\"。参数随意；AI 能改这个脚本。",
  exact: "整条命令，一字不差才放行。",
  read: "写文件夹的完整路径。只管 Gemini 读项目外的文件；放着登录信息、密钥的照旧问。",
  workflow: "写 Gemini 工作流脚本的完整路径，例如 G:/项目/scripts/run_batch_workflow.py。参数随意；AI 能改这个脚本。现写的工作流照旧问。",
};

export function PermissionsPage({ link }: { link: HostLink }) {
  const [state, setState] = useState<PermissionsState | null>(null);
  const [scope, setScope] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    call(link, "GET /api/permissions")
      .then(setState)
      .catch((err: unknown) => setError(errorText(err)));
  }, [link]);
  useEffect(reload, [reload]);

  async function run(work: () => Promise<PermissionsState | unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const next = await work();
      if (next && typeof next === "object" && "rules" in next) setState(next as PermissionsState);
      else reload();
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!state) return <section className="settings-section">{error ? <span className="form-error">{error}</span> : <span className="settings-hint">正在读取…</span>}</section>;
  const project = state.projects.find((p) => p.key === scope) ?? null;
  const own = state.rules.filter((r) => r.project === scope);
  const globalAllows = scope ? state.rules.filter((r) => r.project === null && r.effect === "allow") : [];
  const count = (key: string | null) => state.rules.filter((r) => r.project === key).length;

  return (
    <>
      <section className="settings-section" aria-label="审批规则">
        <span className="settings-heading">审批规则</span>
        <span className="settings-hint">
          模型来问「能不能跑这条命令」时，Studio 先看这里：对得上「允许」就替你批准，会话里留一行「按你的规则放行」；对不上照旧问你。只管来问 Studio 的请求：「完全访问」下命令不来问，「只读」「只做计划」的会话里规则不生效。Claude 的「帮我审批」也不用规则。规则只有你能改，AI 没有改规则的工具。
        </span>
        <div className="chips rule-scopes" role="tablist" aria-label="范围">
          <button type="button" className="chip" aria-pressed={scope === null} onClick={() => setScope(null)} data-testid="rules-scope-global">
            全局{count(null) ? ` · ${count(null)}` : ""}
          </button>
          {state.projects.map((p) => (
            <button type="button" className="chip" key={p.key} aria-pressed={scope === p.key} onClick={() => setScope(p.key)} title={p.paths.join("\n") || "这个项目已经不在 Studio 里了"}>
              {p.label}
              {count(p.key) ? ` · ${count(p.key)}` : ""}
            </button>
          ))}
        </div>
        <span className="settings-hint">
          {project
            ? `只在 ${project.label} 里算${project.paths.length > 1 ? `（同一个仓库的 ${project.paths.length} 个 worktree 共用）` : ""}；命令要在这个项目的文件夹里跑。全局的规则在这里也算，「允许」可以在这个项目里单独关掉。`
            : "所有项目都算。"}
        </span>
        <div className="rule-list" data-testid="rule-list">
          {own.length === 0 && <span className="settings-hint">这里还没有规则。</span>}
          {own.map((r) => (
            <RuleLine key={r.id} rule={r} busy={busy} onEnable={(on) => void run(() => call(link, "PATCH /api/permissions/rules/:id", { id: r.id }, { enabled: on }))} onRemove={() => window.confirm(`删掉规则「${permissionRuleLabel(r)}」？`) && void run(() => call(link, "DELETE /api/permissions/rules/:id", { id: r.id }))} />
          ))}
        </div>
        {globalAllows.length > 0 && (
          <>
            <span className="settings-hint">全局的「允许」，在这个项目里：</span>
            <div className="rule-list">
              {globalAllows.map((r) => {
                const off = r.offIn.includes(scope!);
                return (
                  <label className="rule-line" key={r.id} data-off={off || !r.enabled || undefined}>
                    <input type="checkbox" checked={!off} disabled={busy || !r.enabled} onChange={(e) => void run(() => call(link, "PATCH /api/permissions/rules/:id", { id: r.id }, { offIn: e.target.checked ? r.offIn.filter((k) => k !== scope) : [...r.offIn, scope!] }))} />
                    <code>{permissionRuleLabel(r)}</code>
                    <span className="settings-hint">{r.enabled ? (off ? "在这个项目里关了" : "也算") : "全局停用了"}</span>
                  </label>
                );
              })}
            </div>
          </>
        )}
        <AddRule key={scope ?? "global"} busy={busy} onAdd={(rules) => run(() => call(link, "POST /api/permissions/rules", {}, { rules: rules.map((r) => ({ ...r, project: scope })) }))} />
      </section>

      <section className="settings-section" aria-label="总是问我">
        <span className="settings-heading">总是问我（自带）</span>
        <span className="settings-hint">碰到这几类，哪条规则都不会放行，照旧问你。只是「规则不放行」，不是「一定拦得住」：不来问 Studio 的命令管不到。可以关，不能删。你也可以在上面加自己的「总是问我」。</span>
        {state.groups.map((g) => (
          <label className="settings-row feature-row" key={g.id}>
            <input type="checkbox" checked={g.enabled} disabled={busy} onChange={(e) => void run(() => call(link, "PATCH /api/permissions/groups/:id", { id: g.id }, { enabled: e.target.checked }))} data-testid={`rule-group-${g.id}`} />
            <span className="feature-text">
              <span className="settings-label">{g.label}</span>
              <span className="settings-hint">{g.description}</span>
            </span>
          </label>
        ))}
      </section>

      <Trial link={link} scope={scope} label={project?.label ?? "全局"} />
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

function RuleLine({ rule, busy, onEnable, onRemove }: { rule: PermissionRule; busy: boolean; onEnable(on: boolean): void; onRemove(): void }) {
  return (
    <div className="rule-line" data-off={!rule.enabled || undefined} data-testid="rule-line">
      <span className={`rule-effect ${rule.effect}`}>{rule.effect === "allow" ? "允许" : "总是问我"}</span>
      <code title={KIND_LABEL[rule.kind]}>{permissionRuleLabel(rule)}</code>
      <span className="settings-hint rule-used" title={rule.lastText ? `最近放行：${rule.lastText}` : undefined}>
        {KIND_LABEL[rule.kind]}
        {rule.effect === "allow" && (rule.used ? ` · 放行过 ${rule.used} 次，最近 ${when(rule.lastUsedAt)}` : " · 还没用上")}
      </span>
      <span className="spacer" />
      <label className="settings-hint">
        <input type="checkbox" checked={rule.enabled} disabled={busy} onChange={(e) => onEnable(e.target.checked)} />
        启用
      </label>
      <button type="button" className="btn-ghost small" disabled={busy} onClick={onRemove}>
        删除
      </button>
    </div>
  );
}

/** Rules typed in: one a line, all of one kind. */
function AddRule({ busy, onAdd }: { busy: boolean; onAdd(rules: Array<{ effect: "allow" | "ask"; kind: PermissionRuleKind; text: string }>): Promise<boolean> }) {
  const [effect, setEffect] = useState<"allow" | "ask">("allow");
  const [kind, setKind] = useState<PermissionRuleKind>("prefix");
  const [text, setText] = useState("");
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const kinds: PermissionRuleKind[] = effect === "ask" ? ["prefix", "exact"] : ["prefix", "script", "exact", "read", "workflow"];
  return (
    <div className="rule-add" data-testid="rule-add">
      <div className="settings-row">
        <select className="field rule-select" value={effect} disabled={busy} onChange={(e) => (setEffect(e.target.value as "allow" | "ask"), setKind("prefix"))} aria-label="允许还是总是问我">
          <option value="allow">允许</option>
          <option value="ask">总是问我</option>
        </select>
        <select className="field rule-select" value={kind} disabled={busy} onChange={(e) => setKind(e.target.value as PermissionRuleKind)} aria-label="怎么认">
          {kinds.map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </div>
      <textarea className="field rule-input" rows={3} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} placeholder="一行一条" aria-label="规则" data-testid="rule-add-text" />
      <span className="settings-hint">{KIND_HINT[kind]}</span>
      {effect === "allow" && lines.some((l) => /^git(?:\.exe)?\s/i.test(l)) && (
        <span className="settings-hint" data-testid="rule-add-git">
          git 会照 .git/config 和 .git/hooks 跑别的程序；能改文件的 AI 也能改它们，改了以后 git 的规则照样放行。
        </span>
      )}
      <div className="settings-row end">
        <button type="button" className="btn-ghost" disabled={busy || !lines.length} onClick={() => void onAdd(lines.map((t) => ({ effect, kind, text: t }))).then((ok) => ok && setText(""))} data-testid="rule-add-save">
          添加{lines.length > 1 ? ` ${lines.length} 条` : ""}
        </button>
      </div>
    </div>
  );
}

function Trial({ link, scope, label }: { link: HostLink; scope: string | null; label: string }) {
  const [command, setCommand] = useState("");
  const [shell, setShell] = useState<PermissionShell | "">("");
  const [result, setResult] = useState<PermissionTrial | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setResult(null), [scope, command, shell]);
  const go = () =>
    call(link, "POST /api/permissions/try", {}, { command, project: scope, ...(shell ? { shell } : {}) })
      .then((r) => (setResult(r), setError(null)))
      .catch((err: unknown) => setError(errorText(err)));
  return (
    <section className="settings-section" aria-label="试一条命令">
      <span className="settings-heading">试一条命令</span>
      <span className="settings-hint">看看在「{label}」里这条命令会不会直接放行。Gemini 和 Codex 用 PowerShell 的写法，Claude 的 Bash 工具用 Bash 的写法；不知道时两种都要放行才算。</span>
      <textarea className="field rule-input" rows={2} value={command} onChange={(e) => setCommand(e.target.value)} placeholder={'例如 python "G:/项目/scripts/check.py" ch1'} aria-label="命令" data-testid="rule-try-text" />
      <div className="settings-row">
        <select className="field rule-select" value={shell} onChange={(e) => setShell(e.target.value as PermissionShell | "")} aria-label="写法">
          <option value="">不知道是哪种</option>
          <option value="powershell">PowerShell</option>
          <option value="bash">Bash</option>
        </select>
        <button type="button" className="btn-ghost" disabled={!command.trim()} onClick={() => void go()} data-testid="rule-try">
          试一下
        </button>
      </div>
      {result && (
        <span className={`settings-hint rule-result ${result.allowed ? "ok" : ""}`} data-testid="rule-try-result">
          {result.allowed ? `✓ 会直接放行（${result.rules.map((r) => r.label).join("、")}）` : `○ 会问你：${result.why}`}
        </span>
      )}
      {error && <span className="settings-hint error">{error}</span>}
    </section>
  );
}
