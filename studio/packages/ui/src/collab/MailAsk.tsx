import { useState } from "react";
import { LOCAL_VIA_LABEL, type Id, type LocalPendingView, type MailMessage, type MailRecipient, type ModelProfile, type Session, type StateSnapshot } from "@amo-studio/protocol";
import { type HostLink } from "../host/client.js";
import { showError, showToast } from "../lib/toast.js";
import { DROP_HINT, dropIt, letIn, releaseOf } from "./release.js";

// 等你放行 (2026-11-25, plans/mail-release.md): a message that did not go in by itself — the session it is for says 先问,
// or there is no session to put it into — waits for the person to send it in or drop it, on the task page's side
// column and in Focus (FocusMailAsk). The user 11-25 took the 「待我处理」 page and the side column's 事项 lines away
// (「去掉这个待我处理。有要看的就还在 relay 里看」): only these cards are left of it here; the Host's GET /api/pending and
// its patrol stay for the AI side.

/** What the names on a card are read from, and where a waiting message could go (release.ts). */
export interface Names {
  sessions: readonly Session[];
  tasks: readonly StateSnapshot["tasks"][number][];
  topics: readonly StateSnapshot["topics"][number][];
  profiles: readonly ModelProfile[];
}

const firstLine = (title: string | null | undefined, fallback: string) => {
  const line = (title || "").split("\n").map((l) => l.trim()).find((l) => l && !/^【.*】$/.test(l)) ?? "";
  if (!line) return fallback;
  return line.length > 40 ? `${line.slice(0, 40)}…` : line;
};

export function taskName(n: Names, id: Id | null | undefined): string {
  return firstLine(n.tasks.find((t) => t.id === id)?.title, "未命名任务");
}

export function sessionName(n: Names, id: Id): string {
  const s = n.sessions.find((x) => x.id === id);
  if (!s) return "会话（已不在）";
  const own = firstLine(s.title, "会话");
  if (s.taskId) return `${taskName(n, s.taskId)} · ${own}`;
  if (s.topicId) return `专题「${firstLine(n.topics.find((t) => t.id === s.topicId)?.title, "未命名专题")}」· ${own}`;
  return own;
}

export const fromName = (n: Names, m: MailMessage) => (m.fromSessionId ? sessionName(n, m.fromSessionId) : "我");

export function toName(n: Names, to: MailRecipient): string {
  if (to.kind === "session") return sessionName(n, to.sessionId);
  if (to.kind === "task") return `任务「${taskName(n, to.taskId)}」`;
  return `专题「${firstLine(n.topics.find((t) => t.id === to.topicId)?.title, "未命名专题")}」`;
}

async function act(what: () => Promise<unknown>, done?: string) {
  try {
    await what();
    if (done) showToast({ text: done });
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  }
}

/** A message waiting for the person: where it comes from and goes, what it says, why it waits, 送进去 / 丢掉. */
export function AskCard({ link, names, mail, sessionId, compact }: { link: HostLink; names: Names; mail: MailMessage; sessionId?: Id; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const release = releaseOf(names, mail, sessionId);
  const run = (f: () => Promise<void>) => {
    setBusy(true);
    void f().finally(() => setBusy(false));
  };
  return (
    <div className={`mail-card unread${compact ? " compact" : ""}`} data-testid="mail-card">
      <span className="mail-route">
        {mail.seq ? `#${mail.seq} · ` : ""}
        {LOCAL_VIA_LABEL[mail.via ?? "mail"]} · 来自 {fromName(names, mail)} → {toName(names, mail.to)}
      </span>
      <span className="mail-text">{mail.text}</span>
      <div className="mail-actions">
        <span className="pending-why" data-testid="mail-why">
          {release.why}
          {release.button ? "" : `（${release.hint}）`}
        </span>
        <span className="spacer" />
        {release.button && (
          <button type="button" className="btn-ghost small" disabled={busy} title={release.hint} onClick={() => run(() => act(() => letIn(link, names, mail, sessionId), "已送进会话。"))}>
            {release.button}
          </button>
        )}
        <button type="button" className="link-btn" disabled={busy} title={DROP_HINT} onClick={() => run(() => act(() => dropIt(link, mail)))}>
          丢掉
        </button>
      </div>
    </div>
  );
}

/**
 * The task page's side column: the messages for this task waiting to be let in (送进去 puts a message for the task into
 * the session in front). 传话 waiting for the person have their own banner over the conversation, so they are not
 * repeated here. Nothing waits: nothing shown.
 */
export function AskPanel({ link, names, view, current }: { link: HostLink; names: Names; view: LocalPendingView; current: Session | null }) {
  const asks = view.asks.filter((m) => !m.relayId);
  if (!asks.length) return null;
  return (
    <section className="mail-panel" aria-label="等你放行">
      <div className="anno-head">
        <span className="anno-title">等你放行</span>
        <span className="anno-count" data-testid="mail-count">
          {asks.length}
        </span>
      </div>
      {asks.map((m) => (
        <AskCard key={m.id} link={link} names={names} mail={m} {...(m.to.kind === "task" && current && !current.archivedAt && current.taskId === m.to.taskId ? { sessionId: current.id } : {})} compact />
      ))}
    </section>
  );
}
