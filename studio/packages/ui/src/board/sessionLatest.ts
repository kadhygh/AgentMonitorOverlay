import { useEffect, useRef, useState } from "react";
import type { Session, SessionLatest } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";

// 任务列表 · 会话在前 (2026-12-01, plans/done/task-list-sessions.md): each shown session's row words (what it waits for, does,
// or last said), asked of the Host for the sessions on screen only: again when a session's status or time changes, and
// every few seconds for the running ones (what they do moves without the session changing).

const RUNNING_EVERY_MS = 5_000;
const CHUNK = 200;

export function useSessionLatest(link: HostLink, shown: readonly Session[]): ReadonlyMap<string, SessionLatest> {
  const [latest, setLatest] = useState<ReadonlyMap<string, SessionLatest>>(new Map());
  /** What each session was when its words were asked for. */
  const asked = useRef(new Map<string, string>());
  const stamp = (s: Session) => `${s.updatedAt}|${s.status}`;
  const fetchFor = (ids: string[]) => {
    for (let i = 0; i < ids.length; i += CHUNK) {
      void call(link, "POST /api/sessions/latest", {}, { ids: ids.slice(i, i + CHUNK) })
        .then((got) => setLatest((m) => new Map([...m, ...Object.entries(got)])))
        .catch(() => undefined);
    }
  };
  const key = shown.map((s) => `${s.id}|${stamp(s)}`).join(",");
  useEffect(() => {
    const want = shown.filter((s) => asked.current.get(s.id) !== stamp(s));
    if (!want.length) return;
    // A moment's wait: a burst of changes (a turn ending) is asked for once.
    const t = setTimeout(() => {
      for (const s of want) asked.current.set(s.id, stamp(s));
      fetchFor(want.map((s) => s.id));
    }, 250);
    return () => clearTimeout(t);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const running = shown.filter((s) => s.status === "running").map((s) => s.id);
  const runningKey = running.join(",");
  useEffect(() => {
    if (!running.length) return;
    const t = setInterval(() => fetchFor(running), RUNNING_EVERY_MS);
    return () => clearInterval(t);
  }, [runningKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return latest;
}
