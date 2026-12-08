import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Session } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { noteSeen } from "../lib/sessionSeen.js";
import { SESSION_LOOK } from "../lib/status.js";
import { ackStuck } from "../squads/ack.js";
import { isStuck, personName, STAND_LABEL, STAND_TONE, stuckKey, type Person } from "../squads/model.js";
import { FocusDetail, TO_REVIEW } from "./FocusEntry.js";
import { Row } from "./FocusWorking.js";
import { sessionWord, type Tone } from "./StatusWord.js";

// 追踪 of a 小队's session (R4-30, 2026-12-08, the user: 有时候我可能要高强度和一些队员互动): its own entry under 置顶, its latest
// reply and a line to answer it always out, also while it rests; folded by hand.

/** More than elsewhere in Focus: read here, in a box that scrolls. */
const TRACKED_MAX = 3000;

export function TrackedEntry({
  link,
  x,
  session,
  squadName,
  words,
  asking,
  toReview,
  subs,
  subsOpen,
  onToggleSubs,
  open,
  onFold,
  onUntrack,
  goTo,
  onTyping,
  children,
}: {
  link: HostLink;
  x: Person;
  session: Session;
  squadName: string;
  /** Instead of its last reply: what a 领队 last said in the chat. */
  words?: string | undefined;
  /** A question card of its own waits (among `children`). */
  asking: boolean;
  /** Its reply ended and the person has not looked. */
  toReview: boolean;
  subs: readonly Session[];
  subsOpen: boolean;
  onToggleSubs(): void;
  open: boolean;
  onFold(): void;
  onUntrack(): void;
  goTo(sessionId: string, taskId: string | null | undefined): void;
  /** Its field has the keyboard, or not any more. */
  onTyping(on: boolean): void;
  /** What else of it waits: its questions, 领队告诉你. */
  children?: ReactNode;
}) {
  // A card just asked or answered: its 小队 is read again a moment later.
  const stand = asking ? "asking" : x.stand === "asking" && session.status !== "awaiting-answer" ? (session.status === "running" ? "running" : "idle") : x.stand;
  const stuck = stand === "stuck";
  const look = toReview ? TO_REVIEW : SESSION_LOOK[session.status];
  const word: { tone: Tone; word: string } = stuck ? { tone: "bad", word: "卡住" } : stand === "background" || stand === "subs" ? { tone: "run", word: "等待" } : stand === "asking" ? { tone: "att", word: "回答" } : sessionWord(session.status, { toReview });
  const label = toReview && !stuck ? TO_REVIEW.label : STAND_LABEL[stand];
  const name = personName(x.p).main;
  return (
    <div className={open ? "focus-entry open pinned" : "focus-entry pinned"} data-tone={word.tone} data-testid="focus-tracked" data-session={session.id}>
      <Row
        session={session}
        title={x.p.role === "lead" ? `领队 · ${name}` : name}
        line={`${label} · 小队「${squadName}」`}
        look={STAND_TONE[stand] === "rest" || STAND_TONE[stand] === "done" ? { ...look, text: toReview ? look.text : "var(--text-dim)" } : look}
        ring={false}
        word={word}
        subs={subs}
        subsOpen={subsOpen}
        onToggleSubs={onToggleSubs}
        pinned
        onPin={onUntrack}
        goTo={goTo}
        extra={
          <button type="button" className="focus-subs-toggle" aria-expanded={open} aria-label={open ? "收起最新回复" : "展开最新回复"} title={open ? "收起最新回复" : "展开最新回复"} onClick={onFold} data-testid="focus-tracked-fold">
            {open ? "▴" : "▾"}
          </button>
        }
      />
      {stuck && isStuck(x) && (
        <div className="focus-row-line focus-tracked-stuck">
          <span>{x.p.stuck || "它卡住了"}</span>
          <button type="button" className="focus-subs-toggle" onClick={() => ackStuck(stuckKey(x))} title="不算在要你处理的里了；它再卡住时会再出现" data-testid="focus-squad-ack">
            知道了
          </button>
        </div>
      )}
      {children}
      {open && <FocusDetail link={link} session={session} max={TRACKED_MAX} words={words} rowOpens {...(toReview ? { onDone: () => noteSeen([session.id]) } : {})} />}
      {open && <FocusReply link={link} session={session} onTyping={onTyping} />}
    </div>
  );
}

/** What was typed and not sent, while Focus is open (an entry folded or Focus as a tile unmounts the field). */
const drafts = new Map<string, string>();

/**
 * A line to the session. Focus never takes the keyboard from what the person types in, so it may activate only from a
 * press on the field until the field or the window is left (`onTyping`).
 */
function FocusReply({ link, session, onTyping }: { link: HostLink; session: Session; onTyping(on: boolean): void }) {
  const [text, setText] = useState(() => drafts.get(session.id) ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const typing = useRef(onTyping);
  typing.current = onTyping;
  useEffect(() => {
    const away = () => typing.current(false);
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("blur", away);
      away();
    };
  }, []);
  const write = (v: string) => {
    setText(v);
    if (v) drafts.set(session.id, v);
    else drafts.delete(session.id);
  };
  const send = async () => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    setError(null);
    try {
      await call(link, "POST /api/sessions/:id/messages", { id: session.id }, { text: value });
      write("");
      noteSeen([session.id]);
    } catch (err) {
      setError(err instanceof HostApiError && err.code === "memory_gone" ? "模型不记得这个会话了：在工作台打开，那里会问你要不要从头开始" : err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const readOnly = session.writer === "terminal-handoff";
  return (
    <form
      ref={form}
      className="focus-reply"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      data-testid="focus-reply"
    >
      <textarea
        rows={Math.min(5, text.split("\n").length)}
        value={text}
        readOnly={readOnly}
        placeholder={readOnly ? "这个会话在终端里继续，这里只读" : "回复它，回车发送"}
        aria-label="回复"
        onPointerDown={() => !readOnly && onTyping(true)}
        onBlur={(e) => !form.current?.contains(e.relatedTarget) && onTyping(false)}
        onChange={(e) => write(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") e.currentTarget.blur();
          if (e.key !== "Enter" || e.shiftKey) return;
          e.preventDefault();
          void send();
        }}
      />
      <button type="submit" className="focus-btn" disabled={busy || !text.trim()}>
        发送
      </button>
      {error && (
        <span className="focus-error" role="alert">
          {error}
        </span>
      )}
    </form>
  );
}
