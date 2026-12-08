import { useEffect } from "react";
import { call, type HostLink } from "../host/client.js";
import { sessionsWithDraft } from "../task/sessionDraft.js";

/**
 * Tells the Host which sessions have something unsent in their composer (R4-19): drafts are in the window's storage, and
 * 自动归档 / 自动删除 must leave those sessions alone. Ids only. Looked at once a minute; days are what it decides on.
 */
export function useDraftReport(link: HostLink | null): void {
  useEffect(() => {
    if (!link) return;
    let told = "";
    const tell = () => {
      const sessionIds = sessionsWithDraft();
      const now = JSON.stringify(sessionIds);
      if (now === told) return;
      call(link, "PUT /api/retention/drafts", {}, { sessionIds })
        .then(() => (told = now))
        .catch(() => undefined);
    };
    tell();
    const t = setInterval(tell, 60_000);
    return () => clearInterval(t);
  }, [link]);
}
