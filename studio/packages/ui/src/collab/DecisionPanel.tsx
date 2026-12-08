import { useMemo, useState } from "react";
import { answerValues, DISPATCH_SQUAD, type DecisionRequest, type QuestionReply, type Task } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { keepWhere, useLiveResource } from "../host/live.js";
import { PromptCard } from "../chat/questions/QuestionCard.js";

/** The questions open across all tasks, kept live: what is counted as 等你回答. A 知会 (R4-23) is not one of them. */
export function useOpenDecisions(link: HostLink): readonly DecisionRequest[] {
  const open = useOpenCards(link);
  return useMemo(() => open.filter((d) => !d.notice), [open]);
}

/** The 知会 nobody has put away (Notices.tsx, Focus). */
export function useNotices(link: HostLink): readonly DecisionRequest[] {
  const open = useOpenCards(link);
  return useMemo(() => open.filter((d) => d.notice), [open]);
}

function useOpenCards(link: HostLink) {
  const [open] = useLiveResource<readonly DecisionRequest[]>(
    {
      load: () => call(link, "GET /api/decisions", {}, undefined, { state: "open" }),
      initial: [],
      onEvent: (cur, e) => (e.type === "decision.upserted" ? keepWhere(cur, e.decision, e.decision.state === "open") : cur),
    },
    [link],
  );
  return open;
}

/**
 * Which 小队 and 哪件事 a question comes from (R3-4 第二批 A4, plans/desk-squads.md): with several 小队 asking at once,
 * the person sees whose it is before reading it. null: not from a 小队.
 */
export function squadLabel(d: Pick<DecisionRequest, "squad">): string | null {
  const q = d.squad;
  if (!q) return null;
  const who = q.role === "领队" ? `小队「${q.name}」的领队` : q.id === DISPATCH_SQUAD ? "调度派的队员" : `小队「${q.name}」`;
  return q.item ? `${who} · ${q.item}` : who;
}

/**
 * One question from an agent: pick an option or write an answer. The answer goes back to the asking session as mail,
 * or as a message once its turn is over (collab/service.ts deliverAnswer, 2026-11-05).
 * Options are whole rows that wrap (agents write long ones). The workbench uses DecisionPrompt below instead.
 * `onWriteElsewhere`: the Focus window cannot take keyboard focus, so instead of a text field it
 * offers to answer in the workbench.
 */
export function DecisionCard({
  link,
  decision,
  sessionTitle,
  className = "decision-card",
  onWriteElsewhere,
}: {
  link: HostLink;
  decision: DecisionRequest;
  sessionTitle?: string;
  className?: string;
  onWriteElsewhere?: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 不答了 (2026-11-27): here without a reason (Focus cannot take typing); the workbench's card asks why.
  const decline = async () => {
    setBusy(true);
    setError(null);
    try {
      await call(link, "POST /api/decisions/:id/decline", { id: decision.id }, {});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  const answer = async (value: string) => {
    if (!value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await call(link, "POST /api/decisions/:id/answer", { id: decision.id }, { answer: value.trim() });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  return (
    <div className={className} data-testid="decision-card">
      <div className="decision-head">
        <span className="decision-from">{sessionTitle ? `${sessionTitle} 在等你决定` : "等你决定"}</span>
        <span className="decision-kind" data-testid="decision-squad-kind">{decision.cowork ? `协作「${decision.cowork.coworkTitle}」· ${decision.cowork.gateLabel}` : squadLabel(decision) ?? "AMO MCP · 非阻断"}</span>
        <span className="decision-hint">{decision.cowork ? `回答会发回，也记回协作的${decision.cowork.matterNo ? `事项 ${decision.cowork.matterNo}` : "群聊"}` : "回答会作为留言发回"}</span>
        {decision.editedAt && <span className="decision-kind" data-testid="decision-edited" title="AI 在你回答前改过这个问题">改过</span>}
      </div>
      <div className="decision-question">{decision.question}</div>
      {/* Several questions (2026-11-26): answered on the card of pages, not with one tap here. */}
      {(decision.questions?.length ?? 0) <= 1 && decision.options.length > 0 && (
        <div className="decision-options" role="group" aria-label="选项">
          {decision.options.map((o, i) => (
            <button key={o} type="button" className="decision-option" aria-label={o} title={o} disabled={busy} onClick={() => void answer(o)}>
              <span className="decision-num" aria-hidden="true">
                {i + 1}
              </span>
              <span className="decision-option-text">
                {o}
                {o === decision.questions?.[0]?.recommend && "（建议）"}
              </span>
            </button>
          ))}
        </div>
      )}
      {onWriteElsewhere || (decision.questions?.length ?? 0) > 1 ? (
        onWriteElsewhere && (
        <button type="button" className="focus-btn" onClick={onWriteElsewhere}>
          {(decision.questions?.length ?? 0) > 1 ? `${decision.questions!.length} 个问题，在工作台回答` : "在工作台回答"}
        </button>
        )
      ) : (
      <form
        className="decision-answer"
        onSubmit={(e) => {
          e.preventDefault();
          void answer(text);
        }}
      >
        <input className="field" value={text} onChange={(e) => setText(e.target.value)} placeholder="或者写下你的决定" aria-label="决定" disabled={busy} />
        <button type="submit" className="btn-ghost small" disabled={busy || !text.trim()}>
          回答
        </button>
      </form>
      )}
      <button type="button" className="btn-ghost small dim decision-decline" disabled={busy} title="不回答：卡片收起，告诉 AI 你没答" onClick={() => void decline()}>
        不答了
      </button>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/** AMO's nonblocking decision uses the same popup as runtime questions, sending its answer as mail (or a message after the turn). */
export function DecisionPrompt({ link, decision, onClose }: { link: HostLink; decision: DecisionRequest; onClose(): void }) {
  // A card of several (2026-11-26, plans/cowork.md「给人的问题卡片」): one page each — the line to decide, options with the
  // asker's pick marked 推荐, 不答会怎样, the background folded — answered at once.
  const item = useMemo(() => ({
    id: decision.id,
    questions: decision.questions?.length
      ? decision.questions.map((q, i) => ({ id: `${decision.id}:${i}`, question: q.text, options: (q.options ?? []).map((label) => ({ label, ...(label === q.recommend ? { recommended: true } : {}) })), other: true, ...(q.ifNoAnswer ? { ifNoAnswer: q.ifNoAnswer } : {}), ...(q.detail ? { detail: q.detail } : {}) }))
      : [{ id: decision.id, question: decision.question, options: decision.options.map((label) => ({ label })), other: true }],
  }), [decision]);
  const answer = async (body: QuestionReply): Promise<string | null> => {
    if (body.action !== "answer") return "请选择选项或填写你的决定";
    const values = item.questions.map((q) => answerValues(body.answers.find((a) => a.id === q.id)).join("、").trim());
    if (values.some((v) => !v)) return values.length > 1 ? "每个问题都要回答（选一个，或写下你的答案）" : "请选择选项或填写你的决定";
    try {
      await call(link, "POST /api/decisions/:id/answer", { id: decision.id }, decision.questions?.length ? { answers: values } : { answer: values[0]! });
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  };
  // A 协作 主控 asking (2026-11-26, plans/cowork.md「11-26 定」a): the card says which 协作 and gate (or what it is about,
  // a plain question), and that the answer is also recorded there (nothing waits for the person in 中转 meanwhile).
  const c = decision.cowork;
  const squad = squadLabel(decision);
  const eyebrow = c ? `协作「${c.coworkTitle}」· ${c.gate ? c.gateLabel : (decision.questions?.length ?? 0) > 1 ? c.title : "问你"}` : squad ? `${squad} · 等你决定` : "等你决定";
  // A 小队's (A4): the answer goes to the asker only; its 领队 sees question and answer in the reports, without being woken.
  const origin = c ? `答了会记回协作的${c.matterNo ? `事项 ${c.matterNo}` : "群聊"}` : squad ? "答了发回提问的会话，也记进小队的回报（不叫醒领队）" : "跨工具请求 · AMO MCP";
  // 不答了 (2026-11-27, the user: 「给人家个按钮点击拒绝并且说出缘由」): back to the AI as an answer would, a 协作's recorded there.
  const decline = async (reason: string): Promise<string | null> => {
    try {
      await call(link, "POST /api/decisions/:id/decline", { id: decision.id }, reason ? { reason } : {});
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  };
  // 改过 (2026-11-27): the AI changed it — a new card (key), the draft carried over to what still fits (PromptCard).
  return <PromptCard key={`${decision.id}:${decision.editedAt ?? ""}`} link={link} sessionId={decision.sessionId} item={item} eyebrow={eyebrow} origin={origin} interaction="mail" onClose={onClose} onReply={answer} onDecline={decline} allowSkip={false} edited={!!decision.editedAt} />;
}

/** Compact rows reopen a decision's popup; options no longer take space from the conversation. */
export function SessionDecisions({ decisions, openId, onOpen }: { decisions: readonly DecisionRequest[]; openId: string | null; onOpen?: (id: string) => void }) {
  if (!decisions.length) return null;
  return (
    <section className="thread-decisions" aria-label="待决策" data-testid="thread-decisions">
      {decisions.map((d) => (
        <div className="q-pending" key={d.id} data-testid="decision-record">
          <span className="decision-kind">{squadLabel(d) ?? "AMO MCP · 非阻断"}</span>
          <span className="q-pending-text" title={d.question}>等你决定：{d.question}</span>
          {openId === d.id ? <span className="q-pending-hint">在弹出的卡片里回答</span> : <button type="button" className="btn-ghost small" disabled={!onOpen} onClick={() => onOpen?.(d.id)}>回答</button>}
        </div>
      ))}
    </section>
  );
}

/**
 * Decisions other sessions of this task wait on (task page, right column): a line each that opens the session, where
 * the card itself sits above the conversation.
 */
export function DecisionPanel({ decisions, task, current, sessionTitle, onOpen }: { decisions: readonly DecisionRequest[]; task: Task; current: string | null; sessionTitle(id: string): string; onOpen(sessionId: string): void }) {
  const others = decisions.filter((d) => d.taskId === task.id && d.sessionId !== current);
  if (!others.length) return null;
  return (
    <section className="mail-panel" aria-label="其他会话待决策">
      <div className="anno-head">
        <span className="anno-title">其他会话待决策</span>
        <span className="anno-count" data-testid="decision-count">
          {others.length}
        </span>
      </div>
      {others.map((d) => (
        <div key={d.id} className="decision-elsewhere" data-testid="decision-elsewhere">
          <span className="decision-from">{sessionTitle(d.sessionId)} 在等你决定</span>
          {squadLabel(d) && <span className="decision-kind">{squadLabel(d)}</span>}
          <span className="decision-elsewhere-q">{d.question}</span>
          <button type="button" className="btn-ghost small" onClick={() => onOpen(d.sessionId)}>
            去回答
          </button>
        </div>
      ))}
    </section>
  );
}
