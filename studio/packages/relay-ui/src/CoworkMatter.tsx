import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { canHandToStudio, toMySession } from "./coworkHandoff.js";
import { agentOf, CoworkComposer, CoworkMessages, markMine, matterWhy, StreakBar, useCowork } from "./CoworkChat.js";
import { timeText, useDisplayName, useListed } from "./bits.js";
import { Dialog, Field } from "./Dialog.js";
import { asksAnswer, basisOf, confirmParts, inferredCount, LOOK_WORD, MATTER_CLS, matterLabel, matterState, partyText, sideText, type LookItem } from "./matterView.js";
import { copyRef } from "./RefChips.js";
import { matterRef } from "./refs.js";
import { errorText, useMessages } from "./Messages.js";
import { GATE_LABEL, gateDecides, MATTER_STATUS_LABEL, matterLockKey, matterLockText, personParty, RelayClientError, type BoardLock, type Answer, type GateKind, type Matter, type MatterKind, type MatterPatch, type Message, type Party, type Question } from "./shared.js";

// A 事项 opened (2026-11-25, plans/collab-framework.md「11-24」, prototype studio/out/cowork-flow/board.html's drawer): over the
// 群聊 as a window, on the board as a drawer. What it is and where it stands — 事项 N, its state, 负责方, whom it waits on
// and why; when it waits on me, 「等你确认」 (a 闸门: 变化 / 例子 / 不确认会怎样 / 来源, 「确认」 or 「有问题，回一句」) or
// 「叫你来看」 (「看过了」); 事项信息 (卡在哪 and 结论 a person changes, 依赖, 闸门, 绑定); its messages; 状态变化. A person
// closes it with a conclusion or opens it again; 转到我的会话 takes it to my Studio.
//
// 2026-11-26 (plans/cowork.md「11-26 定」d, the user after 「gemini优化」: 点进去看不够直观, the real content was in 事项 3's
// thread and it opened folded): it opens with its conversation, read top to bottom like a chat, filling the window, the
// box to say something under it. Its fields are one line at the top (state, 负责, whom it waits on, bindings, 关于哪件);
// 「详情」 opens 事项信息 and 状态变化 above the conversation. Opening it counts as 看过, as unfolding the messages did. The small
// 事项 hung on it (`about`, c) are listed over the conversation, a line each.

export function MatterBody({ matter: m, onBoard, onClose }: { matter: Matter; onBoard?: () => void; onClose?: () => void }) {
  const ctx = useCowork();
  const { session, cowork, me, toast, looks, matters, openMatter } = ctx;
  const show = useDisplayName();
  const thread = session.snapshot.threads.find((t) => t.id === m.id);
  const look = looks.find((l): l is Extract<LookItem, { kind: "matter" }> => l.kind === "matter" && l.matter.id === m.id);
  const [details, setDetails] = useState(false);
  // 看过 once it is opened (its conversation is what it shows).
  const { messages, error } = useMessages(session, m.id, true);
  const [typing, setTyping] = useState(false);
  const [dialog, setDialog] = useState<null | "close">(null);
  const ended = !!cowork.endedAt;
  const first = messages?.find((x) => x.kind === "request") ?? messages?.[0];
  const roundMsg = useMemo(() => [...(messages ?? [])].reverse().find((x) => x.kind !== "reply" && x.questions?.length), [messages]);
  const round = useMemo<Question[]>(() => roundMsg?.questions ?? [], [roundMsg]);
  // 改过 (2026-11-27): the asker changed the question after it went out — the card says so.
  const edited = !!(roundMsg ?? first)?.editedAt;
  const request = thread?.request;
  const askedMe = !!request && request.to === me && request.from !== me && request.state !== "done" && request.waitingOn === me;
  const inferred = inferredCount(messages ?? []);
  const live = (messages ?? []).filter((x) => x.kind !== "event" && !x.withdrawnAt).length;
  const device = session.snapshot.device?.id ?? null;
  const [studio, setStudio] = useState(false);
  useEffect(() => {
    let alive = true;
    void canHandToStudio(device, m.id).then((v) => alive && setStudio(v));
    return () => void (alive = false);
  }, [device, m.id]);

  const editLock = useEditLock(m);
  const patch = async (p: MatterPatch, done: string) => {
    try {
      session.putMatter(cowork.id, await session.client.patchMatter(cowork.id, m.id, { base: m.version, ...p }));
      toast(done);
      return true;
    } catch (err) {
      // Someone changed it since I read it, or has it open: the 事项 as it is now comes with the 409 and is shown.
      const now = err instanceof RelayClientError ? (err.data.matter as Matter | undefined) : undefined;
      if (now?.id === m.id) session.putMatter(cowork.id, now);
      toast(err instanceof RelayClientError && err.status === 409 ? `${err.message}${now ? "（现在的已经显示出来了）" : ""}` : errorText(err));
      return false;
    }
  };
  const openClose = async () => {
    if (await editLock.begin()) setDialog("close");
  };
  const endClose = () => {
    setDialog(null);
    editLock.end();
  };
  const hand = async () => {
    if (!thread || !messages) return;
    try {
      const r = await toMySession(device, cowork, thread, messages);
      toast(r.sent ? "在 Studio 里选一个会话（或新开一个任务）接手它" : `${r.why ? `${r.why}。` : ""}已复制这件事项的全文，贴进你的 Studio 会话`);
    } catch (err) {
      toast(errorText(err));
    }
  };
  const gateText = m.gate ? GATE_LABEL[m.gate] : m.kind === "confirm" ? "闸门" : null;
  const about = m.about ? matters.find((x) => x.id === m.about) : undefined;
  const hung = matters.filter((x) => x.about === m.id).sort((a, b) => Number(a.status === "closed") - Number(b.status === "closed") || a.no - b.no);
  const binds = [...m.bindings.sessions.map((s) => `执行 ${partyText(`agent:${s}`, cowork.agents, show)}`), ...(m.bindings.tasks.length ? [`${m.bindings.tasks.length} 个任务`] : [])];

  return (
    <div className="cw-sub cw-matter" data-matter={m.id}>
      <div className="cw-sub-head">
        <div className="cw-matter-crumb muted tiny">
          {matterLabel(m)}
          {gateText ? ` · 闸门${m.gate ? `：${gateText}` : ""}` : ""} · {cowork.title}
          {onClose && (
            <button type="button" className="link tiny cw-matter-x" onClick={onClose}>
              关闭 ×
            </button>
          )}
        </div>
        {onClose && <h2 className="cw-matter-title">{m.title}</h2>}
        <div className="cw-sub-meta cw-matter-line">
          <span className={`cw-state ${MATTER_CLS[m.status]}`}>{matterState(m)}</span>
          <span>负责 {sideText(m, cowork.agents, show)}</span>
          <span className="muted">{matterWhy(m, cowork.agents, show, me)}</span>
          {binds.map((b) => (
            <span key={b} className="tag">
              {b}
            </span>
          ))}
          {m.bindings.commits.slice(-3).map((c) => (
            <code key={c} className="branch">
              {c.slice(0, 7)}
            </code>
          ))}
          {m.bindings.commits.length > 3 && <span className="muted tiny">等 {m.bindings.commits.length} 个提交</span>}
          {about && (
            <button type="button" className="link tiny" onClick={() => openMatter(about.id)} title={`这件是关于${matterLabel(about)}「${about.title}」的，板上挂在它的卡上`}>
              关于{matterLabel(about)}「{about.title}」
            </button>
          )}
          {inferred > 0 && <span className="tag cw-basis inferred">! 用了 {inferred} 条「我的判断」</span>}
          <button type="button" className="link tiny cw-matter-more" aria-expanded={details} onClick={() => setDetails(!details)} title="事项信息（卡在哪、结论、依赖、闸门、绑定）和状态变化">
            {details ? "收起详情 ▴" : "详情 ▾"}
          </button>
        </div>
        <div className="cw-sub-acts">
          <button type="button" className="small" onClick={() => void hand()} title={studio ? "到这台电脑的 Studio 里选一个会话（或新开一个任务）接手：全文送进去，那个会话也拉进这个协作" : "这台电脑上没有开着的 Studio：复制全文，贴进你的会话"}>
            转到我的会话
          </button>
          {onBoard && (
            <button type="button" className="small" onClick={onBoard}>
              在板上看
            </button>
          )}
          <button type="button" className="small ghost" onClick={() => copyRef(matterRef(m, cowork.id), `${matterLabel(m)}「${m.title}」`, toast)} title="复制一行引用（事项编号、标题和它的协作），贴进聊天或 AI 会话里都认得">
            复制引用
          </button>
          {!ended &&
            (m.status === "closed" ? (
              <button type="button" className="small" onClick={() => void patch({ status: "doing", note: "重新打开" }, `${matterLabel(m)} 重新打开了`)}>
                重新打开
              </button>
            ) : (
              <button type="button" className="small" disabled={!!editLock.by} title={editLock.by ? `${matterLockText("edit", show(editLock.by))}这件事项` : undefined} onClick={() => void openClose()}>
                关闭…
              </button>
            ))}
        </div>
        {editLock.by && <div className="cw-chip st-owner cw-edit-lock">{matterLockText("edit", show(editLock.by))}这件事项：先只能看</div>}
        {m.conclusion && (
          <div className="cw-conclusion">
            <b>结论</b> {m.conclusion}
          </div>
        )}
      </div>
      {(details || (look && !ended && look.look !== "paused") || hung.length > 0) && (
        <div className="cw-matter-top">
          {details && (
            <div className="cw-matter-details" aria-label="事项详情">
              <MatterInfo matter={m} onPatch={patch} onOpen={openMatter} all={matters} lock={editLock} />
              <div className="cw-matter-details-k muted tiny">状态变化 · {m.history.length}</div>
              <ol className="cw-history">
                {[...m.history].reverse().map((h, i) => (
                  <li key={i}>
                    <span className="muted tiny">{timeText(h.at)}</span> {partyText(h.by, cowork.agents, show)}：{h.from ? `${MATTER_STATUS_LABEL[h.from]} → ` : "开了，"}
                    {MATTER_STATUS_LABEL[h.to]}
                    {h.note ? `（${h.note}）` : ""}
                  </li>
                ))}
              </ol>
            </div>
          )}
          {look && !ended && look.look !== "paused" && (askedMe && look.look !== "look" ? <ConfirmBox matter={m} first={first ?? null} questions={round} edited={edited} /> : <LookBox look={look} />)}
          {hung.length > 0 && (
            <div className="cw-hung" aria-label="挂在这件上的小事项">
              <div className="muted tiny">挂在这件上的 · {hung.length}</div>
              {hung.map((h) => {
                const hl = looks.find((l): l is Extract<LookItem, { kind: "matter" }> => l.kind === "matter" && l.matter.id === h.id)?.look;
                return (
                  <button key={h.id} type="button" className={`cw-hung-row ${hl ? `look-${hl}` : ""}`} onClick={() => openMatter(h.id)} title={`${matterLabel(h)}「${h.title}」· ${matterWhy(h, cowork.agents, show, me)}（点开看）`}>
                    <span className="muted tiny">{matterLabel(h)}</span>
                    <span className="cw-hung-title">
                      {hl ? `${LOOK_WORD[hl]} · ` : ""}
                      {h.title}
                    </span>
                    <span className={`cw-state ${MATTER_CLS[h.status]}`}>{matterState(h)}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
      {/* AI 之间连续往来 (2026-11-27): the stop as a banner over its conversation, or 「还剩 N 条」 */}
      <StreakBar threadId={m.id} />
      <div className="cw-matter-talk" aria-label={`事项里的消息 · ${messages ? live : "…"}`}>
        <CoworkMessages threadId={m.id} messages={messages} error={error} typing={typing} empty="还没有消息。" />
        {m.status !== "closed" && !ended && <CoworkComposer threadId={m.id} placeholder="在这件事项里说…（只送到相关的主控和执行；@ 谁就叫醒谁）" onTyping={setTyping} />}
      </div>
      {dialog === "close" && <CloseDialog matter={m} onClose={endClose} onDone={(conclusion, decided) => void patch({ status: "closed", ...(conclusion ? { conclusion } : {}), ...(conclusion && decided ? { decided: true } : {}), note: "关闭" }, conclusion && (decided || gateDecides(m)) ? "关了，结论记进了「已定的事」" : `${matterLabel(m)} 关了`).then((ok) => ok && endClose())} />}
    </div>
  );
}

/**
 * 等你确认 (a 闸门 asked of me): its text in parts — 变化, 例子, 不确认会怎样, 来源 — then 「确认」 (a reply: back to the one
 * who asked, the 事项 goes on) or 「有问题，回一句」. A round with questions is answered one by one.
 */
function ConfirmBox({ matter: m, first, questions, edited }: { matter: Matter; first: { body: string; via: { kind: string; conv?: string }; author: string; basis?: Message["basis"] } | null; questions: Question[]; edited: boolean }) {
  const { session, cowork, toast, me } = useCowork();
  const show = useDisplayName();
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const parts = first ? confirmParts(first.body) : null;
  const asker = first ? (first.via.kind === "ai" ? (agentOf(cowork, first.via.conv) ? partyText(`agent:${first.via.conv}`, cowork.agents, show) : `${show(first.author)} 的 AI`) : show(first.author)) : "";
  const basis = first && first.via.kind === "ai" ? basisOf(first, show) : null;
  // 不答了 (2026-11-27, plans/cowork.md「11-27 用下来要改的」1, the user: 「给人家个按钮点击拒绝并且说出缘由」): a reason or none;
  // the card goes, the one who asked gets 「X 没答：原因」 (an AI's question closes by itself, the 事项 it is about gets a line).
  const decline = async (reason: string) => {
    setBusy(true);
    try {
      await session.client.send(m.id, { kind: "reply", body: reason, declined: true });
      await session.client.markCowork(cowork.id, { mark: "handled", matter: m.id }).catch(() => undefined);
      toast(`不答了，已告诉 ${asker || "问的人"}`);
    } catch (err) {
      toast(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const declineRow = <DeclineRow busy={busy} asker={asker} onDecline={(r) => void decline(r)} />;
  const editedTag = edited && <span className="tag cw-edited" title="问的人在发出后改过这个问题">改过</span>;  const reply = async (body: string, answers?: Answer[]) => {
    setBusy(true);
    try {
      await session.client.send(m.id, { kind: "reply", body, answers });
      // Answering it handles what was asked of me here (else it would stay in 要你看 as 「叫你来看」).
      await session.client.markCowork(cowork.id, { mark: "handled", matter: m.id }).catch(() => undefined);
      toast(`已回复，回到 ${asker || "问的人"} 手里`);
      setAsking(null);
    } catch (err) {
      toast(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const row = (k: string, v: ReactNode) => (
    <div className="cw-confirm-row">
      <span className="cw-confirm-k">{k}</span>
      <div className="cw-confirm-v">{v}</div>
    </div>
  );
  // An AI's plain question (2026-11-26, plans/cowork.md「给人的问题卡片」: cowork_ask with no gate): the card — what to
  // decide, the options with the asker's pick, 不答会怎样, the background folded — answered here, back to the AI. A person's
  // 「请人确认」 keeps its 等你确认 box below (its questions get the same form).
  if (asksAnswer(m) && questions.length > 0) {
    const background = first && first.body.trim() !== m.title.trim() && !(questions.length === 1 && first.body.trim() === questions[0]!.text.trim()) ? first.body : "";
    return (
      <div className="cw-confirm" role="region" aria-label="等你回答">
        <div className="cw-confirm-head">
          {asker || "有人"} 问你{questions.length > 1 ? ` ${questions.length} 件事` : ""} · {m.title}
          {editedTag}
        </div>
        {background && <Folded label="背景" text={background} />}
        <QuestionForm questions={questions} busy={busy} asker={asker} onSend={(answers, body) => void reply(body, answers)} />
        {declineRow}
      </div>
    );
  }
  return (
    <div className="cw-confirm" role="region" aria-label={asksAnswer(m) ? "等你回答" : "等你确认"}>
      <div className="cw-confirm-head">
        {asksAnswer(m) ? `${asker || "有人"} 问你` : `等你确认 · ${show(me)}`}
        {m.gate ? ` · 闸门：${GATE_LABEL[m.gate]}` : ""}
        {editedTag}
      </div>
      {parts ? (
        <>
          {parts.rest && row("说明", parts.rest)}
          {parts.change && row("变化", parts.change)}
          {parts.example && row("例子", parts.example)}
          {parts.ifNot && row("不确认会怎样", parts.ifNot)}
          {row(
            "来源",
            <>
              {basis?.kind === "inferred" && <span className="tag cw-basis inferred" title={basis.text}>! 我的判断</span>} {parts.source ?? `${asker} 问的`}
            </>,
          )}
        </>
      ) : (
        first && <div className="cw-confirm-text">{first.body}</div>
      )}
      {questions.length > 0 ? (
        <QuestionForm questions={questions} busy={busy} asker={asker} onSend={(answers, body) => void reply(body, answers)} />
      ) : asking === null ? (
        <div className="cw-confirm-acts">
          <button type="button" className="primary" disabled={busy} onClick={() => void reply("确认。")}>
            确认
          </button>
          <button type="button" disabled={busy} onClick={() => setAsking("")}>
            有问题，回一句
          </button>
        </div>
      ) : (
        <div className="cw-confirm-ask">
          <textarea value={asking} onChange={(e) => setAsking(e.target.value)} rows={3} placeholder="哪里不对、要改成什么（回到问的人手里）" aria-label="有问题，回一句" autoFocus />
          <div className="cw-edit-acts">
            <button type="button" className="small" onClick={() => setAsking(null)}>
              取消
            </button>
            <button type="button" className="small primary" disabled={busy || !asking.trim()} onClick={() => void reply(asking.trim())}>
              回过去
            </button>
          </div>
        </div>
      )}
      {asking === null && declineRow}
    </div>
  );
}

/**
 * 「不答了」 (2026-11-27): a quiet button under the card; opened, one line for why (过时了、不归我定…, may stay empty) and
 * 「确定不答」. Nothing is sent until then.
 */
function DeclineRow({ busy, asker, onDecline }: { busy: boolean; asker: string; onDecline: (reason: string) => void }) {
  const [reason, setReason] = useState<string | null>(null);
  // Opened at the bottom of a card that scrolls in its window: its buttons come into sight with it.
  const row = useRef<HTMLDivElement>(null);
  const opened = reason !== null;
  useEffect(() => {
    if (opened) row.current?.scrollIntoView({ block: "nearest" });
  }, [opened]);
  if (reason === null)
    return (
      <div className="cw-decline">
        <button type="button" className="link tiny" disabled={busy} onClick={() => setReason("")} title="不回答这个问题：卡片收起，告诉问的人你没答（可以写一句为什么）">
          不答了…
        </button>
      </div>
    );
  return (
    <div className="cw-decline open" ref={row}>
      <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="为什么不答（可以不写）：过时了、不归我定…" aria-label="不答的原因" autoFocus onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && onDecline(reason.trim())} />
      <div className="cw-edit-acts">
        <span className="muted tiny">卡片收起，告诉 {asker || "问的人"} 你没答</span>
        <button type="button" className="small" onClick={() => setReason(null)}>
          取消
        </button>
        <button type="button" className="small primary" disabled={busy} onClick={() => onDecline(reason.trim())}>
          确定不答
        </button>
      </div>
    </div>
  );
}

/** 叫你来看: it waits on me (to look at a result) or something in it is to me — 「看过了」 marks those 处理了. */
function LookBox({ look }: { look: Extract<LookItem, { kind: "matter" }> }) {
  const ctx = useCowork();
  return (
    <div className={`cw-confirm look`} role="region" aria-label={LOOK_WORD[look.look]}>
      <div className="cw-confirm-head">{LOOK_WORD[look.look]}</div>
      <div className="muted tiny">{look.seqs.length ? `里面有 ${look.seqs.length} 条是给你的（#${look.seqs.join("、#")}），打开「事项里的消息」看。` : "这件事项在等你：看一眼结果，有话就在事项里说。"}</div>
      {look.seqs.length > 0 && (
        <div className="cw-confirm-acts">
          <button type="button" className="primary" onClick={() => void markMine(ctx, "handled", look.seqs, "记下了：看过了")}>
            看过了
          </button>
        </div>
      )}
    </div>
  );
}

/** Text folded away behind 「背景 ▾」 (the card's first line is what to decide; this is for whoever wants more). */
function Folded({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="cw-q-fold">
      <button type="button" className="link tiny" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? `收起${label} ▴` : `${label} ▾`}
      </button>
      {open && <div className="cw-q-detail">{text}</div>}
    </div>
  );
}

/**
 * The question card (2026-11-26, plans/cowork.md「给人的问题卡片」, the same parts as Studio's): per question the line to
 * decide, its options with the asker's pick marked 推荐, 不答会怎样, the background folded, and room to write one's own.
 * Answered all at once; what is left blank is not sent (the asker sees which were answered).
 */
function QuestionForm({ questions, busy, asker, onSend }: { questions: Question[]; busy: boolean; asker: string; onSend: (answers: Answer[], body: string) => void }) {
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  // A pick that is no option any more (the asker changed the question, 改过) does not go; what still fits stays.
  const answers: Answer[] = questions.map((q) => ({ questionId: q.id, choice: (q.options?.includes(choice[q.id] ?? "") && choice[q.id]) || undefined, text: texts[q.id]?.trim() || undefined })).filter((a) => a.choice || a.text);
  const left = questions.length - answers.length;
  return (
    <div className="cw-qcard">
      {questions.map((q, i) => (
        <div key={q.id} className="cw-q" data-question={q.id}>
          <div className="cw-q-text">
            {questions.length > 1 && <span className="cw-q-n">{i + 1}</span>}
            <span>{q.text}</span>
          </div>
          {q.options && (
            <div className="options" role="radiogroup" aria-label={q.text}>
              {q.options.map((o) => (
                <button key={o} type="button" role="radio" aria-checked={choice[q.id] === o} className={`opt ${choice[q.id] === o ? "on" : ""}`} onClick={() => setChoice((c) => ({ ...c, [q.id]: c[q.id] === o ? "" : o }))}>
                  {o}
                  {q.recommend === o && <span className="cw-q-rec">推荐</span>}
                </button>
              ))}
            </div>
          )}
          {q.ifNoAnswer && (
            <div className="cw-q-ifnot">
              <b>不答会怎样</b>
              {q.ifNoAnswer}
            </div>
          )}
          {q.detail && <Folded label="背景" text={q.detail} />}
          <input value={texts[q.id] ?? ""} onChange={(e) => setTexts((t) => ({ ...t, [q.id]: e.target.value }))} placeholder={q.options ? "补充说明，或写自己的答案" : "你的回答"} aria-label={`回答：${q.text}`} />
        </div>
      ))}
      <div className="cw-qcard-acts">
        <span className="why">{left > 0 && answers.length ? `还有 ${left} 个没答；` : ""}答了回到 {asker || "问的人"} 手里，也记进事项</span>
        <button type="button" className="primary" disabled={busy || !answers.length} onClick={() => onSend(answers, "")}>
          回答
        </button>
      </div>
    </div>
  );
}

type EditLock = ReturnType<typeof useEditLock>;

/**
 * The 事项's edit lock (2026-11-25, the user: 「要注意权限之类的…省得出现并发出问题」): taken while I have its judgement
 * fields open (卡在哪, 结论, closing it), renewed while open, let go when I close them. `by`: someone else has them open
 * (「老李正在改」, read-only here), from the service's board-lock pushes or a refused take.
 */
function useEditLock(m: Matter) {
  const { session, cowork, me, toast } = useCowork();
  const show = useDisplayName();
  const key = matterLockKey("edit", m.id);
  const [theirs, setTheirs] = useState<BoardLock | null>(null);
  const [now, setNow] = useState(Date.now());
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const held = useRef(false);
  useEffect(
    () =>
      session.onBoard((cw, p) => {
        if (cw !== cowork.id || p.type !== "board-lock" || p.card !== key) return;
        setTheirs(p.lock && p.lock.by !== me ? p.lock : null);
        setNow(Date.now());
      }),
    [session, cowork.id, key, me],
  );
  // A lock nobody renews runs out (30 s): look again once it should have.
  useEffect(() => {
    if (!theirs) return;
    const t = setTimeout(() => setNow(Date.now()), Math.max(0, theirs.until - Date.now()) + 500);
    return () => clearTimeout(t);
  }, [theirs, now]);
  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };
  const end = () => {
    stop();
    if (!held.current) return;
    held.current = false;
    void session.client.lockMatter(cowork.id, m.id, "edit", false).catch(() => undefined);
  };
  useEffect(() => end, [m.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const begin = async (): Promise<boolean> => {
    try {
      await session.client.lockMatter(cowork.id, m.id, "edit", true);
      held.current = true;
      stop();
      timer.current = setInterval(() => void session.client.lockMatter(cowork.id, m.id, "edit", true).catch(() => undefined), 15_000);
      return true;
    } catch (err) {
      const l = err instanceof RelayClientError ? (err.data.lock as BoardLock | undefined) : undefined;
      const latest = err instanceof RelayClientError ? (err.data.matter as Matter | undefined) : undefined;
      if (latest?.id === m.id) session.putMatter(cowork.id, latest);
      if (l?.by && l.by !== me) setTheirs(l);
      toast(l?.by ? `${matterLockText("edit", show(l.by))}${matterLabel(m)}，等他改完再改` : errorText(err));
      return false;
    }
  };
  const by = theirs && theirs.until > now ? theirs.by : null;
  return { by, begin, end };
}

/** 事项信息: what a person may change here is 卡在哪 and 结论 (the rest is the 主控's, the user 2026-11-24). */
function MatterInfo({ matter: m, onPatch, onOpen, all, lock }: { matter: Matter; onPatch: (p: MatterPatch, done: string) => Promise<boolean>; onOpen: (id: string) => void; all: Matter[]; lock: EditLock }) {
  const { cowork, me } = useCowork();
  const show = useDisplayName();
  const [edit, setEditState] = useState<null | { key: "blocker" | "conclusion"; text: string }>(null);
  const ended = !!cowork.endedAt;
  const setEdit = (e: null | { key: "blocker" | "conclusion"; text: string }) => {
    setEditState(e);
    if (!e) lock.end();
  };
  const startEdit = async (key: "blocker" | "conclusion", text: string) => {
    if (edit) return setEditState({ key, text });
    if (await lock.begin()) setEditState({ key, text });
  };
  const field = (key: "blocker" | "conclusion", label: string, value: string | null, empty: string) => (
    <div className="cw-info-row">
      <dt>{label}</dt>
      <dd>
        {edit?.key === key ? (
          <div className="cw-edit">
            <textarea value={edit.text} onChange={(e) => setEditState({ key, text: e.target.value })} rows={key === "conclusion" ? 3 : 2} aria-label={label} autoFocus />
            <div className="cw-edit-acts">
              <button type="button" className="small" onClick={() => setEdit(null)}>
                取消
              </button>
              <button type="button" className="small primary" onClick={() => void onPatch({ [key]: edit.text.trim() || null }, key === "conclusion" ? (edit.text.trim() ? "结论记下了，也进了「已定的事」" : "结论去掉了") : edit.text.trim() ? "记下了卡在哪" : "不卡了").then((ok) => ok && setEdit(null))}>
                保存
              </button>
            </div>
          </div>
        ) : (
          <>
            {value ?? <span className="muted">{empty}</span>}
            {!ended && !lock.by && (
              <button type="button" className="link tiny" onClick={() => void startEdit(key, value ?? "")}>
                改
              </button>
            )}
          </>
        )}
      </dd>
    </div>
  );
  const agentName = (mark: string) => partyText(`agent:${mark}`, cowork.agents, show);
  return (
    <dl className="cw-minfo">
      <div className="cw-info-row">
        <dt>状态</dt>
        <dd>
          <span className={`cw-state ${MATTER_CLS[m.status]}`}>{matterState(m)}</span>
        </dd>
      </div>
      <div className="cw-info-row">
        <dt>负责</dt>
        <dd>
          {sideText(m, cowork.agents, show)}
          {m.from ? <span className="muted">（{show(m.from)} 提出，交给这一方做）</span> : null}
        </dd>
      </div>
      <div className="cw-info-row">
        <dt>开的人</dt>
        <dd>
          {partyText(m.owner, cowork.agents, show)} · {timeText(m.createdAt)}
        </dd>
      </div>
      <div className="cw-info-row">
        <dt>在等</dt>
        <dd>{m.waitingOn.length ? m.waitingOn.map((p: Party) => (p === personParty(me) ? "你" : partyText(p, cowork.agents, show))).join("、") : <span className="muted">没有在等谁</span>}</dd>
      </div>
      {field("blocker", "卡在哪", m.blocker, "没卡")}
      {field("conclusion", "结论", m.conclusion, "还没定")}
      {m.dependsOn.length > 0 && (
        <div className="cw-info-row">
          <dt>依赖</dt>
          <dd>
            {m.dependsOn.map((d) => {
              const x = all.find((y) => y.id === d);
              return (
                <button key={d} type="button" className="link tiny" onClick={() => onOpen(d)}>
                  {x ? `${matterLabel(x)} ${matterState(x)}${x.status === "closed" ? " · 已满足" : ""}` : "（不见了）"}
                </button>
              );
            })}
          </dd>
        </div>
      )}
      {(m.gate || m.kind === "confirm") && (
        <div className="cw-info-row">
          <dt>闸门</dt>
          <dd>{m.gate ? GATE_LABEL[m.gate] : "要人确认"}</dd>
        </div>
      )}
      {(m.bindings.sessions.length > 0 || m.bindings.tasks.length > 0 || m.bindings.commits.length > 0) && (
        <div className="cw-info-row">
          <dt>绑定</dt>
          <dd className="cw-binds">
            {m.bindings.sessions.map((s) => (
              <span key={s} className="tag">
                执行 {agentName(s)}
              </span>
            ))}
            {m.bindings.tasks.map((t) => (
              <span key={t} className="tag">
                任务 {t}
              </span>
            ))}
            {m.bindings.commits.map((c) => (
              <code key={c} className="branch">
                {c.slice(0, 7)}
              </code>
            ))}
          </dd>
        </div>
      )}
    </dl>
  );
}

function CloseDialog({ matter: m, onClose, onDone }: { matter: Matter; onClose: () => void; onDone: (conclusion: string, decided: boolean) => void }) {
  const [text, setText] = useState(m.conclusion ?? "");
  // 已定的事只放口径 (2026-11-25): a 「等人确认」 on the 口径 gate always goes in (gateDecides); another only when said to be one.
  const gate = gateDecides(m);
  // Ticked to begin with when a person was asked to confirm something that is not another gate (a person's 「请人确认」 is a
  // work 事项 waiting on them): what they answered is usually the 口径, and the old cowork_conclude counted it so too. Not for
  // 合 master, 对外发布… (their conclusion stays in the 事项); untick a finished piece of work.
  const [decided, setDecided] = useState(() => m.kind !== "confirm" && m.history.some((h) => h.to === "confirm"));
  return (
    <Dialog
      title={`关闭${matterLabel(m)}`}
      sub={m.title}
      onClose={onClose}
      foot={
        <>
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="primary" onClick={() => onDone(text.trim(), gate || decided)}>
            关闭
          </button>
        </>
      }
    >
      <p className="muted tiny">关了以后你这一方在里面的消息算处理了，另一方的主控和人会收到「{matterLabel(m)} 关了」和结论。{gate ? "这是确认口径的事项，写了结论就记进协作的「已定的事」。" : `结论留在事项里${m.gate ? `（${GATE_LABEL[m.gate]}这道闸门的结论不进「已定的事」）` : ""}；是口径（规则、数值、边界）的，勾上下面一项，记进「已定的事」。`}也可以不写结论。</p>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder="定了什么，比如：回落 1.2 秒线性，回落期间不能开火" aria-label="结论" autoFocus />
      {!gate && (
        <label className="tiny">
          <input type="checkbox" checked={decided} onChange={(e) => setDecided(e.target.checked)} disabled={!text.trim()} /> 结论是口径，记进「已定的事」
        </label>
      )}
    </Dialog>
  );
}

/**
 * 开事项 (2026-11-25): a piece of work (负责方, 在等谁) — or 「请人确认」, a question to one person in the 协作 (the 子会话 it
 * was before: it waits on them, 等人确认, and they answer it).
 */
export function NewMatterDialog({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const { session, cowork, me, toast, matters } = useCowork();
  const listed = useListed(me);
  const show = useDisplayName();
  const people = cowork.members.filter((n) => n === me || listed(n));
  const others = people.filter((n) => n !== me);
  const [mode, setMode] = useState<"work" | "ask">("work");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [side, setSide] = useState(me);
  const [waiting, setWaiting] = useState("");
  const [to, setTo] = useState(others[0] ?? "");
  const [qs, setQs] = useState<Array<{ text: string; options: string }>>([]);
  // 关于哪件 (2026-11-26): a small one (a confirmation, a look) hangs on that 事项's card on the board. Only open 事项 of their
  // own (one hung on another is no card to hang on).
  const [about, setAbout] = useState("");
  const hosts = matters.filter((x) => !x.about && x.status !== "closed");
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try {
      if (mode === "ask") {
        const questions = qs.filter((q) => q.text.trim()).map((q) => ({ text: q.text.trim(), options: q.options.trim() ? q.options.split(/[,，、/]/).map((o) => o.trim()).filter(Boolean) : undefined }));
        const r = await session.client.askCowork(cowork.id, { to, title: title.trim(), body: body.trim(), questions: questions.length ? questions : undefined, ...(about ? { about } : {}) });
        if (r.thread) {
          toast(`开了事项，等 ${show(to)} 确认`);
          onMade(r.thread.id);
        } else onClose();
      } else {
        const kind: MatterKind = "work";
        const r = await session.client.openMatter(cowork.id, { title: title.trim(), body: body.trim() || title.trim(), kind, side, ...(waiting ? { waitingOn: [waiting as Party] } : {}), ...(about ? { about } : {}) });
        session.putMatter(cowork.id, r.matter);
        toast(`开了${matterLabel(r.matter)}`);
        onMade(r.matter.id);
      }
    } catch (err) {
      toast(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="开一件事项"
      sub="具体的事在事项里谈：群聊里折叠成一张卡，板上按负责方排好"
      onClose={onClose}
      wide
      foot={
        <>
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="primary" disabled={busy || !title.trim() || (mode === "ask" && !to)} onClick={() => void make()}>
            开
          </button>
        </>
      }
    >
      <div className="bd-refkinds" role="radiogroup" aria-label="哪种事项">
        <button type="button" role="radio" aria-checked={mode === "work"} className={`small ${mode === "work" ? "primary" : ""}`} onClick={() => setMode("work")}>
          要做的事
        </button>
        <button type="button" role="radio" aria-checked={mode === "ask"} className={`small ${mode === "ask" ? "primary" : ""}`} onClick={() => setMode("ask")} disabled={!others.length}>
          请人确认
        </button>
      </div>
      <Field label="标题">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={mode === "ask" ? "比如：过热后射速怎么回落？" : "比如：数值表加字段、导表"} autoFocus />
      </Field>
      <Field label="说明">
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={4} placeholder={mode === "ask" ? "变化：从什么改成什么\n例子：一两个具体的\n不确认会怎样：" : "要做成什么样、做到哪算完（支持 Markdown）"} />
      </Field>
      {hosts.length > 0 && (
        <Field label="关于哪件事项（可以空着）" hint="小事（确认一下、请人看一眼）挂在那件事项的卡上作一行，不单独占一张卡">
          <select value={about} onChange={(e) => setAbout(e.target.value)} aria-label="关于哪件事项">
            <option value="">不挂，单独一张卡</option>
            {hosts.map((x) => (
              <option key={x.id} value={x.id}>
                {matterLabel(x)}「{x.title}」
              </option>
            ))}
          </select>
        </Field>
      )}
      {mode === "work" ? (
        <div className="cw-two">
          <Field label="负责方" hint="哪一方的主控推进它">
            <select value={side} onChange={(e) => setSide(e.target.value)} aria-label="负责方">
              {people.map((n) => (
                <option key={n} value={n}>
                  {show(n)}
                  {n === me ? "（我这一方）" : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field label="在等谁（可以空着）">
            <select value={waiting} onChange={(e) => setWaiting(e.target.value)} aria-label="在等谁">
              <option value="">没有在等谁</option>
              {others.map((n) => (
                <option key={n} value={personParty(n)}>
                  {show(n)}
                </option>
              ))}
              {cowork.agents
                .filter((a) => a.role !== "worker")
                .map((a) => (
                  <option key={a.mark} value={`agent:${a.mark}`}>
                    {a.role === "lead" ? `${show(a.owner)}的主控` : a.name}
                  </option>
                ))}
            </select>
          </Field>
        </div>
      ) : (
        <>
          <Field label="请谁确认">
            <select value={to} onChange={(e) => setTo(e.target.value)} aria-label="请谁确认">
              {others.map((n) => (
                <option key={n} value={n}>
                  {show(n)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="要逐条回答的问题（可以没有）">
            <div className="cw-qs">
              {qs.map((q, i) => (
                <div key={i} className="cw-q">
                  <input value={q.text} onChange={(e) => setQs((l) => l.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} placeholder={`问题 ${i + 1}`} aria-label={`问题 ${i + 1}`} />
                  <input value={q.options} onChange={(e) => setQs((l) => l.map((x, j) => (j === i ? { ...x, options: e.target.value } : x)))} placeholder="选项，用逗号隔开（可以空着）" aria-label={`问题 ${i + 1} 的选项`} />
                </div>
              ))}
              <button type="button" className="small" onClick={() => setQs((l) => [...l, { text: "", options: "" }])}>
                ＋ 加一个问题
              </button>
            </div>
          </Field>
        </>
      )}
    </Dialog>
  );
}

export type { GateKind };
