import { useState } from "react";
import type { DecisionRequest } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";

// 知会 (R4-23, 2026-12-08, the user: 「像刚才这种需要我知会的问题，我点确定后，不消耗token不发给你」): what an agent needs the person
// to know, with nothing to answer (decision_request notice). Over the composer, lighter than a question and below those.

const ROWS = 3;
/** What is being written on one, kept while another session is looked at. */
const drafts = new Map<string, string>();

/** `about`: whose and which work, over a 领队's composer; in the session's own conversation it goes without saying. */
export function Notices({ link, notices, about }: { link: HostLink; notices: readonly DecisionRequest[]; about?: (d: DecisionRequest) => string }) {
  const [all, setAll] = useState(false);
  if (!notices.length) return null;
  const shown = all ? notices : notices.slice(0, ROWS);
  return (
    <section className="notices" aria-label="知会" data-testid="notices">
      {shown.map((d) => (
        <Notice key={d.id} link={link} d={d} about={about?.(d)} />
      ))}
      {shown.length < notices.length && (
        <button type="button" className="notice-more" onClick={() => setAll(true)} data-testid="notices-more">
          还有 {notices.length - shown.length} 条知会
        </button>
      )}
    </section>
  );
}

function Notice({ link, d, about }: { link: HostLink; d: DecisionRequest; about: string | undefined }) {
  const [open, setOpen] = useState(false);
  const [text, setTextState] = useState(() => drafts.get(d.id) ?? "");
  const [writing, setWriting] = useState(!!text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setText = (v: string) => {
    setTextState(v);
    if (v) drafts.set(d.id, v);
    else drafts.delete(d.id);
  };
  // Gone once the Host says it is put away.
  const send = (go: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    go().then(
      () => drafts.delete(d.id),
      (err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
        setBusy(false);
      },
    );
  };
  const reply = () => text.trim() && !busy && send(() => call(link, "POST /api/decisions/:id/answer", { id: d.id }, { answer: text.trim() }));
  const detail = d.questions?.[0]?.detail;
  return (
    <div className="notice" data-testid="notice" data-session={d.sessionId}>
      <div className="notice-line">
        <button type="button" className="notice-text" data-open={open || undefined} aria-expanded={open} onClick={() => setOpen(!open)} title={open ? "收起" : "看全文"} data-testid="notice-text">
          <span className="notice-tag">知会</span>
          {about && <b>{about}</b>}
          {d.editedAt && <span className="notice-tag">改过</span>}
          <span>{d.question}</span>
          {open && detail && <span className="notice-detail">{detail}</span>}
        </button>
        {!writing && (
          <>
            <button type="button" className="btn-ghost small dim" disabled={busy} onClick={() => setWriting(true)} title="写一句发给它" data-testid="notice-write">
              回一句
            </button>
            <button type="button" className="btn-ghost small" disabled={busy} onClick={() => send(() => call(link, "POST /api/decisions/:id/seen", { id: d.id }))} title="收起，不发给它" data-testid="notice-seen">
              知道了
            </button>
          </>
        )}
      </div>
      {writing && (
        <div className="notice-own">
          <textarea
            className="field"
            rows={1}
            autoFocus={!text}
            value={text}
            disabled={busy}
            placeholder="写一句，发进它的对话"
            aria-label="回一句"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.key !== "Enter" || e.shiftKey) return;
              e.preventDefault();
              reply();
            }}
          />
          <button type="button" className="btn-ghost small" disabled={busy || !text.trim()} onClick={reply} data-testid="notice-send">
            发送
          </button>
          <button
            type="button"
            className="btn-ghost small dim"
            disabled={busy}
            onClick={() => {
              setText("");
              setWriting(false);
            }}
          >
            取消
          </button>
        </div>
      )}
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
