import { useEffect, useMemo, useState } from "react";
import { FilesList, FileViewer, loadNotedFiles, useThreadFiles, useUpload } from "./Files.js";
import { AvatarScope, sessionStatus, timeText, waitedText, Who } from "./bits.js";
import { SideBlock, SidePanel, useSidePanel } from "./Layout.js";
import { Dialog, Field } from "./Dialog.js";
import { copyText, shell } from "./env.js";
import { Composer, MessageList, errorText, useMessages } from "./Messages.js";
import { useSession, type Session } from "./session.js";
import { carriedNotes, fileNotesText, filesAsText, newRepliesText, notePlaces, sinceLastWord, threadAsText, VERDICT_LABEL, type Answer, type FileNote, type NotePlaces, type Question, type RelayFile, type SessionAction, type ThreadView, type Verdict } from "./shared.js";
import { writeUsageFile } from "./usageFile.js";
import { copyRef } from "./RefChips.js";
import { messageRef, requestRef } from "./refs.js";

// A session (stage 2a): someone — often their AI — asks a person to handle one thing. It is always in someone's hands:
// the person asked answers it one question at a time and returns it (回复并返回); back with the asker, their AI takes it
// up by itself, or the asker does (我来处理), and asks again (继续追问) or closes it (标记完成). A session that needs a
// reply — every one from an AI — cannot be closed by the person asked.

export function SessionView(props: {
  session: Session;
  thread: ThreadView;
  toast: (text: string) => void;
  /** Shown inside its task's page: no crumb. */
  embedded?: boolean;
  /** 接手任务… for a session under a task. */
  onTakeover?: (thread: ThreadView) => void;
  onOpenTask?: (taskId: string) => void;
  /** The 说明 page at a section (the ? by the status). */
  onHelp?: (section: string) => void;
}) {
  const { session, thread, toast } = props;
  const { settings, tasks } = useSession(session);
  const me = session.me.name;
  const r = thread.request!;
  const { messages, error } = useMessages(session, thread.id);
  const [againOpen, setAgainOpen] = useState(false);
  const status = sessionStatus(thread, me, Date.now(), settings);
  const task = r.taskId ? tasks.find((t) => t.id === r.taskId) : undefined;
  const takeover = r.taskId && props.onTakeover && r.to === me && r.state !== "done" ? () => props.onTakeover!(thread) : undefined;
  const questions = messages?.find((m) => m.kind === "request")?.questions ?? [];
  // The open round (the request's, or a follow-up's); none after a plain follow-up, which is answered in words.
  const askQuestions = r.askSeq == null ? null : (messages?.find((m) => m.seq === r.askSeq)?.questions ?? []);
  const lastQuestions = [...(messages ?? [])].reverse().find((m) => m.kind !== "reply" && m.questions?.length)?.questions ?? questions;
  const asker = `${r.from}${r.byAi ? " 的 AI" : ""}`;
  const myTurn = r.waitingOn === me && r.state !== "done";
  const files = useThreadFiles(session, thread.id, thread.updatedAt);
  const [viewing, setViewing] = useState<string | null>(null);
  const { upload, busy: uploading } = useUpload(session, { threadId: thread.id }, toast);
  // The 信息栏 on the right (layout A, 2026-11-23): the session's files, and who asked whom.
  const side = useSidePanel("session");

  const act = async (action: SessionAction, done: string) => {
    try {
      await session.client.session(thread.id, action);
      toast(done);
    } catch (err) {
      toast(errorText(err));
    }
  };
  // 已接手，不用回复 (2026-11-05, the user): for the person asked, while it is in their hands — even when a reply is needed.
  const [taking, setTaking] = useState(false);
  const take = myTurn && r.to === me && r.state === "open" ? () => setTaking(true) : undefined;
  // 在 Studio 里打开 (J1): a session one of this computer's Studio sessions sent, while Studio runs.
  const [inStudio, setInStudio] = useState(false);
  useEffect(() => {
    let alive = true;
    setInStudio(false);
    if (r.from === me && r.conv && shell?.studioHas) void shell.studioHas(r.conv).then((v) => alive && setInStudio(v));
    return () => {
      alive = false;
    };
  }, [r.from, r.conv, me]);
  const openStudio = async () => {
    const why = r.conv ? await shell?.openInStudio?.(r.conv) : "这个会话不是 AMO Studio 发的";
    toast(why ?? "已在 Studio 里打开发起这个会话的对话");
  };
  // The notes on the session's files go along (2026-11-05, the user: 复制给 AI 里没有我的批注): before, only the ones a
  // reply carried did, so the asker's own, ones written after replying or before it, and unticked ones were left out.
  // Each with its place (文件:行), its words and what was said, as Reviewer copies them.
  // `since`: only notes written after it (复制新回复). `body(places)` writes the messages, the carried notes with their lines.
  // The session's files are listed after the messages, with their fileId and how an AI saves one (2026-11-16, the user:
  // relay 里有附件，但是 ai 说拿不到 — a session pasted into a conversation said 「写在附件里」 and named no file), the ones
  // sent since `since` marked 新.
  const withNotes = async (carried: ReadonlySet<string>, body: (places: NotePlaces) => string, since = 0) => {
    const noted = (await loadNotedFiles(session, files)).map((f) => ({ ...f, notes: f.notes.filter((n) => n.at > since || carried.has(n.id)) }));
    const rest = fileNotesText(noted, carried);
    const count = noted.reduce((s, f) => s + f.notes.filter((n) => !carried.has(n.id)).length, 0);
    const listed = filesAsText(files, FILES_HOW, since ? (f) => f.at > since : undefined);
    return { text: body(notePlaces(noted)) + (listed ? `\n\n${listed}` : "") + (rest ? `\n\n${rest}` : ""), count };
  };
  const notesSaid = (n: number) => (n ? `，带上附件上的 ${n} 条批注` : "");
  const copyAll = async () => {
    if (!messages) return;
    const carried = carriedNotes(messages);
    // Back with me: my AI ended its turn after asking, so the reply goes over by hand, with what to do next.
    if (r.from === me && r.state === "returned") {
      const usage = await writeUsageFile(session);
      const head = `${r.to} 回复了你发的会话（threadId ${thread.id}），内容在下面。按回复接着推进：还没问清楚，就在这个会话里追问；已经敲定，就把会话标记完成，再按敲定的方案改文档、继续开发。${usage ? `命令见 ${usage.file}。` : ""}\n\n`;
      const out = await withNotes(carried, (places) => head + threadAsText(thread, messages, undefined, places));
      await copyText(out.text);
      toast(`已复制回复${notesSaid(out.count)}，贴给你的 AI（原来的对话或新对话都行）`);
      return;
    }
    const out = await withNotes(carried, (places) => threadAsText(thread, messages, undefined, places));
    await copyText(out.text);
    toast(`已复制整个会话（含逐条回答${out.count ? `和附件上的 ${out.count} 条批注` : ""}），可以贴给 AI`);
  };
  // 复制新回复 (2026-10-30, the user): pasted back into the conversation that asked, the AI has seen the earlier rounds —
  // only what came after my last word (mine or my AI's), with the questions it answers; and the notes written since.
  const sinceMine = useMemo(() => (messages ? sinceLastWord(messages, me) : null), [messages, me]);
  const copyNew = async () => {
    if (!sinceMine || !messages) return;
    const usage = await writeUsageFile(session);
    const lastWord = messages[messages.length - sinceMine.fresh.length - 1]?.createdAt ?? 0;
    const out = await withNotes(carriedNotes(messages), (places) => newRepliesText(thread, sinceMine, `用 relay_session_get 或命令行 relay replies ${thread.id}${usage ? `，命令见 ${usage.file}` : ""}`, places), lastWord);
    await copyText(out.text);
    toast(`已复制新回复${notesSaid(out.count)}，贴回原来的对话`);
  };
  const copyPickup = async () => {
    await copyText(`用 AMO 中转取会话 ${thread.id} 的回复（命令行 relay replies ${thread.id}，或 MCP 的 relay_session_get），按回复接着推进：没问清楚就追问（send --then ask / relay_session_reply then="ask"），已经敲定就标记完成（--then done / then="done"）。`);
    toast("已复制取回指令，贴给任何 agent 都行");
  };

  let dock;
  if (myTurn && r.to === me && r.state === "open" && askQuestions === null) {
    // A follow-up in words: answered in words, like a chat.
    dock = (
      <Composer
        session={session}
        threadId={thread.id}
        pass
        sendLabel={`回复并返回给 ${asker}`}
        placeholder={`回答 ${asker} 的追问…（发出后会话回到对方手里）`}
        hint={r.needsReply ? "直接用话回答就行" : "直接用话回答；不用回的话也可以标记完成"}
        onSent={() => toast(`已返回给 ${asker}`)}
        extra={
          <>
            {takeover && (
              <button type="button" onClick={takeover}>
                接手任务…
              </button>
            )}
            {take && (
              <button type="button" onClick={take} title="看过了，不需要回复：会话结束，事情由你来做">
                已接手，不用回复
              </button>
            )}
            {!r.needsReply && (
              <button type="button" onClick={() => void act("done", "会话已完成")}>
                标记完成
              </button>
            )}
          </>
        }
      />
    );
  } else if (myTurn && r.to === me && r.state === "open") {
    dock = <ReplyForm session={session} thread={thread} questions={askQuestions ?? []} files={files} onOpenFile={setViewing} onDone={() => toast(`已返回给 ${asker}`)} onMarkDone={() => void act("done", "会话已完成")} onTakeover={takeover} onTake={take} />;
  } else if (r.to === me && againOpen) {
    dock = <ReplyForm session={session} thread={thread} questions={lastQuestions} files={files} onOpenFile={setViewing} again onDone={() => (setAgainOpen(false), toast(`已再次返回给 ${asker}`))} onCancel={() => setAgainOpen(false)} />;
  } else if (myTurn && r.state === "returned" && r.handler === "person") {
    dock = <FollowUp session={session} thread={thread} onDone={() => void act("done", "会话已完成")} toast={toast} />;
  } else if (myTurn && r.state === "returned") {
    dock = (
      <div className="dock">
        <div className="acts">
          <span className="why">这个会话由你的 AI 接着处理；要自己处理，点上面的「我来处理」</span>
        </div>
      </div>
    );
  } else if (r.state !== "done") {
    dock = (
      <Composer
        session={session}
        threadId={thread.id}
        placeholder={`补充内容给 ${r.waitingOn === r.to ? r.to : r.from}…（会话仍在对方手里）`}
        hint={status.text}
        sendLabel="补充"
        extra={
          <>
            {r.to === me && r.status === "answered" && (
              <button type="button" onClick={() => setAgainOpen(true)}>
                再回复一次
              </button>
            )}
            {r.from === me && (
              <button type="button" onClick={() => void act("done", "会话已撤回并完成")} title="不用对方再处理了">
                撤回并标记完成
              </button>
            )}
          </>
        }
      />
    );
  } else {
    dock = (
      <div className="dock">
        <div className="acts">
          <span className="why">{r.takenAt ? `${r.to === me ? "你" : r.to}已接手，不用回复，会话已结束` : "已完成"}</span>
          <button type="button" onClick={() => void act("reopen", `已重新打开，会话回到 ${r.to} 手里`)}>
            重新打开
          </button>
        </div>
      </div>
    );
  }

  return (
    <section className="view session-view" aria-label={thread.title}>
      <div className="session-main">
      <header className="page-head">
        <div className="head-main">
          <h1 className="head-title">{thread.title}</h1>
          <div className="head-meta">
            {!props.embedded && (
              <span className="page-crumb">
                待处理
                {!props.onOpenTask ? null : task ? (
                  <>
                    {" / "}
                    <button type="button" className="link" onClick={() => props.onOpenTask?.(task.id)}>
                      任务 · {task.title}
                    </button>
                  </>
                ) : (
                  " / 单独会话"
                )}
              </span>
            )}
            <span>
              {asker} → {r.to}
            </span>
            <span className={`chip ${status.warn ? "attn" : ""}`}>{status.text}</span>
            {props.onHelp && (
              <button type="button" className="help-q" title="这个状态是什么意思" aria-label="这个状态是什么意思" onClick={() => props.onHelp!("states")}>
                ?
              </button>
            )}
            {r.verdict && <span className={`chip v-${r.verdict}`}>{VERDICT_LABEL[r.verdict]}</span>}
            {r.needsReply && r.takenAt == null && <span className="chip">需要回复</span>}
            {/* Moved left from the head's right end, where the files side now is (2026-11-10, the user: 把复制给 ai 左移). */}
            <span className="head-tools">
              <button type="button" className="small" onClick={() => void copyAll()} title="复制整个会话（含逐条回答和附件上的批注），贴给 AI">
                复制给 AI
              </button>
              <button type="button" className="small ghost" onClick={() => copyRef(requestRef(thread), `中转会话「${thread.title}」`, toast)} title="复制一行引用（标题和 thread:<id>），贴进聊天或 AI 会话里都认得">
                复制引用
              </button>
              {inStudio && (
                <button type="button" className="small" onClick={() => void openStudio()} title="这个会话是这台电脑上的 AMO Studio 发的：去 Studio 里发起它的那个对话">
                  在 Studio 里打开
                </button>
              )}
            </span>
          </div>
        </div>
        <div className="head-actions">
          <button type="button" className="side-toggle" aria-pressed={side.open} onClick={() => side.setOpen(!side.open)} title={side.open ? "收起右边的信息栏" : "打开信息栏：双方在这个会话里发的文件"}>
            {side.open ? "收起信息栏" : `信息栏${files.length ? ` · 文件 ${files.length}` : ""}`}
          </button>
        </div>
      </header>
      <AiBand thread={thread} me={me} limits={settings} onPickup={() => void copyPickup()} onCopy={() => void copyAll()} onCopyNew={sinceMine ? () => void copyNew() : undefined} onAct={(a, t) => void act(a, t)} />
      {viewing && <FileViewer session={session} fileId={viewing} onClose={() => setViewing(null)} toast={toast} />}
      {taking && <TakeDialog session={session} thread={thread} onClose={() => setTaking(false)} toast={toast} />}
      {/* (the asker first, then whom it went to: two colours, 2026-11-26) */}
      <AvatarScope names={[r.from, r.to, ...thread.members]}>
        <MessageList messages={messages} error={error} me={me} questions={questions} empty="还没有消息" refOf={(m) => ({ text: messageRef(m.seq, { name: requestRef(thread) }), what: `这条消息（#${m.seq}）` })} />
      </AvatarScope>
      {dock}
      </div>
      {side.open && (
        <SidePanel label="信息栏" title="会话信息" onClose={() => side.setOpen(false)} className="info-panel">
          <SideBlock title="文件" count={files.length}>
            <FilesList session={session} files={files} onOpen={setViewing} onFiles={r.state !== "done" ? (fl) => void upload(fl) : undefined} uploading={uploading} />
          </SideBlock>
          <SideBlock title="来往">
            <dl className="facts">
              <dt>发起</dt>
              <dd>
                <Who name={r.from} />
                {r.byAi ? " 的 AI" : ""}
              </dd>
              <dt>交给</dt>
              <dd>
                <Who name={r.to} />
              </dd>
              <dt>开始</dt>
              <dd>{timeText(thread.createdAt)}</dd>
              {task && (
                <>
                  <dt>任务</dt>
                  <dd className="ellipsis">{task.title}</dd>
                </>
              )}
            </dl>
          </SideBlock>
        </SidePanel>
      )}
    </section>
  );
}

/** How an AI the session is pasted to saves one of its files: Studio's own tool, the relay's MCP, its command line. */
const FILES_HOW = { download: "AMO Studio 里的 team_file_get（threadId, fileId），或 AMO 中转的 relay_file_download（fileId）、命令行 relay download <fileId>" };

const agoText = (ms: number) => (ms < 60_000 ? "刚刚" : `${waitedText(ms)}前`);

/** Back with me and handled by my AI: copy it over to it, has it taken it, is it stuck — and ways to take it myself. */
function AiBand({ thread, me, limits, onPickup, onCopy, onCopyNew, onAct }: { thread: ThreadView; me: string; limits: { aiLateMinutes: number; aiStuckMinutes: number }; onPickup: () => void; onCopy: () => void; onCopyNew: (() => void) | undefined; onAct: (a: SessionAction, toast: string) => void }) {
  const r = thread.request!;
  if (r.from !== me || r.state !== "returned" || r.waitingOn !== me) return null;
  if (r.handler === "person") {
    if (!r.byAi) return null;
    return (
      <div className="aiband">
        你已从 AI 手里接手，这个会话之后由你处理；AI 再碰它时会被告知。
        <span className="grow" />
        <button type="button" className="small" onClick={() => onAct("toAi", "已交还给 AI")}>
          交还给 AI
        </button>
      </div>
    );
  }
  const now = Date.now();
  const tools = (
    <>
      {onCopyNew && (
        <button type="button" className="small primary" onClick={onCopyNew} title="只复制你上次发言之后的回复和接下来怎么做，贴回原来的对话">
          复制新回复
        </button>
      )}
      <button type="button" className={onCopyNew ? "small" : "small primary"} onClick={onCopy} title="复制整个会话和接下来怎么做，贴给新对话">
        复制整个会话
      </button>
      <button type="button" className="small" onClick={onPickup} title="一行提示词，贴给 agent，它自己去取这条回复并继续">
        复制取回指令
      </button>
      <button type="button" className="small" onClick={() => onAct("handle", "你接手了：可以继续追问或标记完成")}>
        我来处理
      </button>
    </>
  );
  if (r.pickedAt && now - r.pickedAt <= limits.aiStuckMinutes * 60_000) {
    return (
      <div className="aiband">
        ✓ 你的 AI 已取回回复（{waitedText(now - r.pickedAt)}前），正在处理，之后会继续追问或标记完成。
        <span className="grow" />
        <button type="button" className="small" onClick={() => onAct("handle", "你接手了：可以继续追问或标记完成")}>
          我来处理
        </button>
      </div>
    );
  }
  if (r.pickedAt) {
    return (
      <div className="aiband warn">
        ! 你的 AI 取回回复后 {waitedText(now - r.pickedAt)}没有动作，可能卡住了（对话结束了，或者在等你）。
        <span className="grow" />
        {tools}
      </div>
    );
  }
  return (
    <div className="aiband warn">
      ! {r.to} 回复了（{agoText(now - (r.returnedAt ?? now))}）。贴回原来的对话用「复制新回复」，开新对话用「复制整个会话」，你的 AI 会接着推进。
      <span className="grow" />
      {tools}
    </div>
  );
}

function ReplyForm(props: {
  session: Session;
  thread: ThreadView;
  questions: Question[];
  files: RelayFile[];
  onOpenFile: (id: string) => void;
  again?: boolean;
  onDone: () => void;
  onMarkDone?: () => void;
  onCancel?: () => void;
  onTakeover?: () => void;
  /** 已接手，不用回复. */
  onTake?: () => void;
}) {
  const { session, thread, questions } = props;
  const me = session.me.name;
  // My notes on this session's files: sent along with the reply unless unticked.
  const [myNotes, setMyNotes] = useState<FileNote[]>([]);
  const [attach, setAttach] = useState(true);
  const notesKey = props.files.map((f) => `${f.id}:${f.notes}`).join(",");
  useEffect(() => {
    let alive = true;
    void Promise.all(props.files.map((f) => session.client.notes(f.id).catch(() => [] as FileNote[]))).then((all) => {
      if (!alive) return;
      const seen = new Set<string>();
      setMyNotes(all.flat().filter((n) => n.author === me && !seen.has(n.id) && seen.add(n.id)));
    });
    return () => {
      alive = false;
    };
  }, [session, notesKey, me]); // eslint-disable-line react-hooks/exhaustive-deps
  const r = thread.request!;
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const answers = useMemo<Answer[]>(
    () =>
      questions
        .map((q) => ({ questionId: q.id, choice: choice[q.id] || undefined, text: texts[q.id]?.trim() || undefined }))
        .filter((a) => a.choice || a.text),
    [questions, choice, texts],
  );
  const sendNotes = attach ? myNotes.map((n) => n.id) : [];
  const empty = !answers.length && !note.trim() && !verdict && !sendNotes.length;

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await session.client.send(thread.id, { kind: "reply", answers, body: note.trim(), verdict: verdict ?? undefined, notes: sendNotes.length ? sendNotes : undefined });
      props.onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dock reply-form">
      <div className="dock-head">
        <b>{props.again ? "再回复一次" : "处理这个会话"}</b>
        <span className="muted tiny">逐条回答（不需要的可以空着）→ 写说明 → 选结论</span>
      </div>
      {questions.map((q, i) => (
        <div key={q.id} className="rq">
          <div className="rq-text">
            <span className="rq-n">{i + 1}</span>
            {q.text}
          </div>
          <div>
            {q.options && (
              <div className="options">
                {q.options.map((o) => (
                  <button key={o} type="button" className={`opt ${choice[q.id] === o ? "on" : ""}`} onClick={() => setChoice((c) => ({ ...c, [q.id]: c[q.id] === o ? "" : o }))}>
                    {o}
                  </button>
                ))}
              </div>
            )}
            <input value={texts[q.id] ?? ""} onChange={(e) => setTexts((t) => ({ ...t, [q.id]: e.target.value }))} placeholder={q.options ? "补充说明，或写自己的答案" : "你的回答"} />
          </div>
        </div>
      ))}
      <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="补充说明（支持 Markdown）" rows={2} />
      <div className="dock-foot">
        <div className="verdicts">
          {(Object.keys(VERDICT_LABEL) as Verdict[]).map((v) => (
            <button key={v} type="button" className={`small vbtn v-${v} ${verdict === v ? "on" : ""}`} onClick={() => setVerdict(verdict === v ? null : v)}>
              {VERDICT_LABEL[v]}
            </button>
          ))}
        </div>
        {props.files.length > 0 && (
          <>
            <label className="check tiny">
              <input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} />
              附上我的批注（{myNotes.length}）
            </label>
            <button type="button" className="link tiny" onClick={() => props.onOpenFile(props.files[0]!.id)}>
              打开附件批注
            </button>
          </>
        )}
        {error && <span className="error tiny">{error}</span>}
      </div>
      <div className="acts">
        <span className="why">{r.needsReply ? `${r.byAi ? "AI 发来的会话要回复" : "发起人要求回复"}；看过了不用回，点「已接手，不用回复」` : "不需要回复的话，也可以直接标记完成"}</span>
        {props.onCancel && (
          <button type="button" onClick={props.onCancel}>
            取消
          </button>
        )}
        {props.onTakeover && (
          <button type="button" onClick={props.onTakeover} title="把任务流转到你手里，弹窗里写状态和原因">
            接手任务…
          </button>
        )}
        {props.onTake && (
          <button type="button" onClick={props.onTake} title="看过了，不需要回复：会话结束，事情由你来做">
            已接手，不用回复
          </button>
        )}
        {!r.needsReply && props.onMarkDone && (
          <button type="button" onClick={props.onMarkDone}>
            标记完成
          </button>
        )}
        <button type="button" className="primary" disabled={busy || empty} onClick={() => void send()}>
          回复并返回给 {r.from}
          {r.byAi ? " 的 AI" : ""}
        </button>
      </div>
    </div>
  );
}

/**
 * 已接手，不用回复 (2026-11-05, the user): the person asked has seen it, needs to say nothing back and takes it from here;
 * the session ends. A note can go along; to the asking AI only when ticked — most sessions an AI sent after a round of
 * work (a review asked for) need no message back, and one would make it run again.
 */
function TakeDialog({ session, thread, onClose, toast }: { session: Session; thread: ThreadView; onClose: () => void; toast: (t: string) => void }) {
  const r = thread.request!;
  const toAi = r.byAi && r.handler === "ai";
  const [note, setNote] = useState("");
  const [tell, setTell] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await session.client.session(thread.id, "take", { note: note.trim() || undefined, tellAi: toAi && tell && !!note.trim() });
      toast(toAi && tell && note.trim() ? `已接手，附言转给了 ${r.from} 的 AI` : `已接手，会话结束；${r.from}${toAi ? " 的 AI" : ""}不用再等回复`);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="已接手，不用回复"
      sub={thread.title}
      onClose={onClose}
      foot={
        <>
          {error && <span className="error tiny">{error}</span>}
          <span className="grow" />
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="primary" disabled={busy} onClick={() => void go()}>
            已接手
          </button>
        </>
      }
    >
      <p className="muted tiny take-what">看过了、不需要回复时用：会话就此结束，后面的事由你来做。{r.from} 那边会看到「{session.me.name} 已接手」；需要时任何一方都能重新打开。</p>
      <Field label="附言" hint="可以不写">
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="比如：接口我来改，改完在群里说" autoFocus />
      </Field>
      {toAi && (
        <label className="check tiny" title={note.trim() ? undefined : "先写附言"}>
          <input type="checkbox" checked={tell && !!note.trim()} disabled={!note.trim()} onChange={(e) => setTell(e.target.checked)} />
          把附言转给 {r.from} 的 AI（它会收到这条附言，再跑一轮）
        </label>
      )}
    </Dialog>
  );
}

/** The asker's turn: ask again in words (answered in words), or add a new round of questions to answer one by one. */
function FollowUp({ session, thread, onDone, toast }: { session: Session; thread: ThreadView; onDone: () => void; toast: (t: string) => void }) {
  const r = thread.request!;
  const [text, setText] = useState("");
  const [qs, setQs] = useState<Array<{ text: string; options: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const round = qs
    .filter((q) => q.text.trim())
    .map((q) => {
      const options = q.options
        .split(/[,，/、]/)
        .map((o) => o.trim())
        .filter(Boolean);
      return options.length ? { text: q.text.trim(), options } : { text: q.text.trim() };
    });
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await session.client.send(thread.id, { kind: "text", body: text.trim(), pass: true, questions: round.length ? round : undefined });
      setText("");
      setQs([]);
      toast(round.length ? `已追问 ${round.length} 个问题，会话回到 ${r.to} 手里` : `已追问，会话回到 ${r.to} 手里`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="dock followup">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && (e.preventDefault(), void send())}
        placeholder={`继续追问 ${r.to}…（发出后会话回到对方手里）`}
        rows={2}
      />
      {qs.length > 0 && (
        <div className="qs">
          {qs.map((q, i) => (
            <div key={i} className="q-row">
              <span className="rq-n">{i + 1}</span>
              <input value={q.text} onChange={(e) => setQs((l) => l.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} placeholder="问题" autoFocus={i === qs.length - 1} />
              <input className="opts" value={q.options} onChange={(e) => setQs((l) => l.map((x, j) => (j === i ? { ...x, options: e.target.value } : x)))} placeholder="选项，用逗号隔开（可不填）" />
              <button type="button" className="x" title="去掉这个问题" onClick={() => setQs((l) => l.filter((_, j) => j !== i))}>
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="acts">
        <span className="why">
          {error ? <span className="error">{error}</span> : round.length ? `对方会看到这 ${round.length} 个新问题，逐条回答` : "直接用话追问，对方用话回答；也可以加几个逐条回答的问题"}
        </span>
        <button type="button" className="link" onClick={() => setQs((l) => [...l, { text: "", options: "" }])}>
          ＋ 加逐条回答的问题
        </button>
        <button type="button" onClick={onDone}>
          标记完成
        </button>
        <button type="button" className="primary" disabled={busy || !text.trim()} onClick={() => void send()}>
          继续追问
        </button>
      </div>
    </div>
  );
}
