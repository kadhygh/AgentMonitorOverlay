import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PermissionProposal, PermissionRuleInput, PermissionRuleKind, PermissionRuleRef, SessionItem } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";

// 审批规则 (R5-3, plans/permissions.md): on an approval card, 「这类以后都允许…」 saves a rule and approves; a row a rule let
// through says which one, and can switch it off. Only the person does this: the AI has no tool for it.

type ApprovalItem = Extract<SessionItem, { type: "approval" }>;

export interface ApprovalRulesApi {
  proposal(item: ApprovalItem): Promise<PermissionProposal>;
  save(item: ApprovalItem, rules: PermissionRuleInput[]): Promise<void>;
  stop(rule: PermissionRuleRef): Promise<void>;
}

/** Null: no rules here (a remote task's copy: its rules are on the computer it runs on). */
export const ApprovalRulesContext = createContext<ApprovalRulesApi | null>(null);

export function useApprovalRulesApi(link: HostLink, sessionId: string | null, off: boolean): ApprovalRulesApi | null {
  return useMemo(
    () =>
      off || !sessionId
        ? null
        : {
            proposal: (item) => call(link, "GET /api/sessions/:id/approvals/:approvalId/proposal", { id: sessionId, approvalId: item.approvalId }),
            save: async (item, rules) => {
              await call(link, "POST /api/permissions/rules", {}, { rules, approval: { sessionId, approvalId: item.approvalId } });
            },
            stop: async (rule) => {
              await call(link, "PATCH /api/permissions/rules/:id", { id: rule.id }, { enabled: false });
            },
          },
    [link, sessionId, off],
  );
}

export const KIND_LABEL: Record<PermissionRuleKind, string> = { prefix: "开头是这几个词，参数随意", exact: "一字不差", script: "这个脚本，参数随意", read: "读这个文件夹里的文件", workflow: "这个工作流脚本，参数随意" };
const KIND_NOTE: Partial<Record<PermissionRuleKind, string>> = {
  // No promise about the arguments (the review of 2026-12-09): Studio knows only a few that write or run something.
  prefix: "后面的参数怎么写都放行。",
  script: "AI 能改这个脚本：改过以后照样放行。",
  read: "只管读。放着登录信息、密钥的文件照旧问。",
  workflow: "这是 Gemini 的工作流脚本，AI 能改它：改过以后照样放行。只认这个文件；现写的工作流、用 python 跑这个脚本，照旧问。",
};
const errorText = (err: unknown) => (err instanceof HostApiError ? err.message : err instanceof Error ? err.message : String(err));

/**
 * The rule's text: one line that wraps and grows with it, so a workflow script's long path is read in full, not cut off
 * (the lead, R5-3, 2026-12-09). Enter adds no line.
 */
function RuleText({ value, disabled, onChange }: { value: string; disabled: boolean; onChange(text: string): void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      className="field rule-text"
      rows={1}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\r?\n/g, " "))}
      onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
      disabled={disabled}
      aria-label="规则"
      data-testid="rule-text"
    />
  );
}

/** 「这类以后都允许…」 under an approval card's buttons. */
export function RuleOffer({ item, busy }: { item: ApprovalItem; busy: boolean }) {
  const api = useContext(ApprovalRulesContext);
  const [open, setOpen] = useState(false);
  const [proposal, setProposal] = useState<PermissionProposal | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [texts, setTexts] = useState<string[]>([]);
  /** A project's key, null for 全局, undefined while not chosen (a session outside every project chooses itself). */
  const [scope, setScope] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  if (!api || (item.kind !== "command" && item.kind !== "permissions")) return null;
  const load = () => {
    setOpen(true);
    setError(null);
    api
      .proposal(item)
      .then((p) => {
        setProposal(p);
        setPicked(p.parts.map(() => 0));
        setTexts(p.parts.map((part) => part.choices[0]!.text));
        setScope(p.project?.key);
      })
      .catch((err: unknown) => setError(errorText(err)));
  };
  if (!open)
    return (
      <button type="button" className="link-btn rule-open" disabled={busy} onClick={load} data-testid="rule-open">
        这类以后都允许…
      </button>
    );
  const choose = (i: number, c: number) => {
    setPicked((v) => v.map((x, j) => (j === i ? c : x)));
    setTexts((v) => v.map((x, j) => (j === i ? proposal!.parts[i]!.choices[c]!.text : x)));
  };
  const save = async () => {
    if (!proposal) return;
    setSaving(true);
    setError(null);
    try {
      if (scope === undefined) return;
      await api.save(item, proposal.parts.map((part, i) => ({ effect: "allow", kind: part.choices[picked[i]!]!.kind, text: texts[i]!.trim(), project: scope })));
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };
  const other = proposal?.project && scope && scope !== proposal.project.key;
  return (
    <div className="rule-offer" data-testid="rule-offer">
      {!proposal && !error && <span className="rule-hint">正在读取…</span>}
      {proposal?.why && <span className="rule-hint">{proposal.why}</span>}
      {proposal && !proposal.why && (
        <>
          <span className="rule-hint">存下以后，同类的请求不再问你{proposal.parts.length > 1 ? `（这条命令有 ${proposal.parts.length} 段，每段都要有规则）` : ""}：</span>
          {proposal.parts.map((part, i) => {
            const { kind, note } = part.choices[picked[i]!]!;
            return (
              <div className="rule-part" key={part.raw}>
                {proposal.parts.length > 1 && <code className="rule-raw">{part.raw}</code>}
                {part.choices.length > 1 && (
                  <div className="rule-kinds" role="radiogroup" aria-label="怎么认">
                    {part.choices.map((c, j) => (
                      <label key={c.kind}>
                        <input type="radio" checked={picked[i] === j} onChange={() => choose(i, j)} disabled={saving} />
                        {KIND_LABEL[c.kind]}
                      </label>
                    ))}
                  </div>
                )}
                <RuleText value={texts[i]!} disabled={saving} onChange={(text) => setTexts((v) => v.map((x, j) => (j === i ? text : x)))} />
                {KIND_NOTE[kind] && <span className="rule-hint">{KIND_NOTE[kind]}</span>}
                {note && <span className="rule-hint rule-warn" data-testid="rule-note-warn">{note}</span>}
              </div>
            );
          })}
          <div className="rule-scope" role="radiogroup" aria-label="范围">
            {proposal.projects.length > 0 && (
              <label>
                <input type="radio" checked={typeof scope === "string"} onChange={() => setScope(proposal.project?.key ?? proposal.projects[0]!.key)} disabled={saving} data-testid="rule-project" />
                只在项目
                <select value={scope ?? ""} disabled={saving || typeof scope !== "string"} onChange={(e) => setScope(e.target.value)} aria-label="项目">
                  {typeof scope !== "string" && <option value="">选项目</option>}
                  {proposal.projects.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              <input type="radio" checked={scope === null} onChange={() => setScope(null)} disabled={saving} data-testid="rule-global" />
              全局
            </label>
          </div>
          {scope === undefined && <span className="rule-hint">这个请求不在哪个项目里：先选存进哪个项目，或者全局。</span>}
          {!proposal.project && typeof scope === "string" && <span className="rule-hint">这个会话不在这个项目里：存下后只批准这一次。</span>}
          {other && <span className="rule-hint">存进别的项目：这一次照样批准，这个项目以后还会问。</span>}
          <div className="approval-actions">
            <button type="button" className="btn-attention" disabled={saving || busy || scope === undefined || texts.some((t) => !t.trim())} onClick={() => void save()} data-testid="rule-save">
              存下并批准
            </button>
            <button type="button" className="link-btn" disabled={saving} onClick={() => setOpen(false)}>
              不存了
            </button>
          </div>
        </>
      )}
      {error && <span className="rule-hint error">{error}</span>}
    </div>
  );
}

/** Under a row a rule let through: which rule, and 停用. */
export function RuleNote({ rules }: { rules: PermissionRuleRef[] }) {
  const api = useContext(ApprovalRulesContext);
  const [stopped, setStopped] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="pr-body rule-note" data-testid="rule-note">
      {rules.map((r) => (
        <div className="rule-note-line" key={r.id}>
          <span>按规则</span>
          <code>{r.label}</code>
          {api &&
            (stopped.includes(r.id) ? (
              <span className="rule-hint">已停用</span>
            ) : (
              <button type="button" className="link-btn" onClick={() => void api.stop(r).then(() => setStopped((v) => [...v, r.id]), (err: unknown) => setError(errorText(err)))}>
                停用
              </button>
            ))}
        </div>
      ))}
      <span className="rule-hint">规则在 设置 → 审批规则 里改。</span>
      {error && <span className="rule-hint error">{error}</span>}
    </div>
  );
}
