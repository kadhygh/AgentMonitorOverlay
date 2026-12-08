import { useState } from "react";
import type { DecisionRequest } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";

/** A 知会 (R4-23, collab/Notices.tsx): 知道了 puts it away and tells the session nothing; writing back is the workbench's. */
export function FocusNotice({ link, notice, from, onOpen }: { link: HostLink; notice: DecisionRequest; from: string; onOpen(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seen = () => {
    setBusy(true);
    setError(null);
    call(link, "POST /api/decisions/:id/seen", { id: notice.id }).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    });
  };
  return (
    <div className="focus-entry" data-tone="wait" data-testid="focus-notice">
      <div className="focus-row-line">
        <button type="button" className="focus-row" onClick={onOpen} title={`${notice.question}\n\n在工作台打开`}>
          <span className="focus-row-text">
            <span className="focus-notice-text">{notice.question}</span>
            <span className="focus-sub">{error ?? from}</span>
          </span>
        </button>
        <button type="button" className="focus-subs-toggle" disabled={busy} onClick={seen} title="收起，不发给它" data-testid="focus-notice-seen">
          知道了
        </button>
      </div>
    </div>
  );
}
