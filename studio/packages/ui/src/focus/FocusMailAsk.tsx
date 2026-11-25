import { useState } from "react";
import type { MailMessage } from "@amo-studio/protocol";
import { HostApiError, type HostLink } from "../host/client.js";
import { fromName, toName, type Names } from "../collab/PendingPage.js";
import { DROP_HINT, dropIt, letIn, releaseOf } from "../collab/release.js";
import { StatusWord } from "./StatusWord.js";

/**
 * 等放行的留言 (2026-11-25, plans/mail-release.md): one entry each, 送进去 (or 开一个会话送进去) and 丢掉 in place, as on
 * the 「待我处理」 page; the row itself opens that page. A waiting 传话 has its own card (RelayCard).
 */
export function FocusMailAsk({ link, names, mail }: { link: HostLink; names: Names; mail: MailMessage }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const release = releaseOf(names, mail);
  async function act(what: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await what();
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="focus-entry open" data-tone="att" data-testid="focus-mail-ask">
      <button type="button" className="focus-row" onClick={() => void window.amo?.openInWorkbench?.({ view: "pending" })} title={`${fromName(names, mail)} → ${toName(names, mail.to)}（在工作台的「待我处理」页看）`}>
        <StatusWord tone="att" word="留言" />
        <span className="focus-row-text">
          <span className="focus-title">
            {fromName(names, mail)} → {toName(names, mail.to)}
          </span>
          <span className="focus-sub">
            {release.why} · {mail.text.replace(/\s+/g, " ").trim()}
          </span>
        </span>
      </button>
      <div className="focus-detail">
        {!release.button && <span className="focus-sub focus-wrap">{release.hint}</span>}
        {error && <span className="focus-error">{error}</span>}
        <div className="focus-actions">
          {release.button && (
            <button type="button" className="focus-approve" disabled={busy} title={release.hint} onClick={() => void act(() => letIn(link, names, mail))} data-testid="focus-mail-send">
              {release.button}
            </button>
          )}
          <button type="button" className="focus-btn" disabled={busy} title={DROP_HINT} onClick={() => void act(() => dropIt(link, mail))} data-testid="focus-mail-drop">
            丢掉
          </button>
        </div>
      </div>
    </div>
  );
}
