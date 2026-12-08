import { useEffect, useState } from "react";
import type { GitStatus } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { sessionHere } from "../viewer/owner.js";
import { reviewHash, type ReviewTarget } from "./logic.js";

// Opening the Git Review window, and whether a project can be reviewed at all.

type ReviewBridge = { openReview?(target: ReviewTarget): Promise<void>; switchReview?(target: { workspaceId: string; commit: string; remote?: string }): Promise<void> };

/** Opens (or brings forward) the session's review window on the project; outside Electron, the same page in a new tab. */
export function openReview(asked: ReviewTarget): void {
  const session = asked.sessionId ?? sessionHere();
  const target = session ? { ...asked, sessionId: session } : asked;
  const bridge = window.amo as ReviewBridge | undefined;
  if (bridge?.openReview) void bridge.openReview(target);
  else window.open(`${location.pathname}${location.search}${reviewHash(target)}`, "_blank");
}

/** A commit's window: shows another commit of the same project in this window (2026-10-16). */
export function switchReview(target: { workspaceId: string; commit: string; remote?: string }): void {
  const session = sessionHere();
  const bridge = window.amo as ReviewBridge | undefined;
  if (bridge?.switchReview) void bridge.switchReview(target);
  else location.hash = reviewHash({ ...target, ...(session ? { sessionId: session } : {}) });
}

// Asked once per project while the window lives: a folder rarely becomes (or stops being) a repository.
const known = new Map<string, Promise<GitStatus | null>>();

export function gitStatus(link: HostLink, workspaceId: string): Promise<GitStatus | null> {
  let p = known.get(workspaceId);
  if (!p) {
    p = call(link, "GET /api/workspaces/:id/git/status", { id: workspaceId }).catch(() => null);
    known.set(workspaceId, p);
  }
  return p;
}

/** Whether the project is a git repository (false until known). */
export function useIsGitRepo(link: HostLink, workspaceId: string | null | undefined): boolean {
  const [repo, setRepo] = useState(false);
  useEffect(() => {
    setRepo(false);
    if (!workspaceId || !link.url) return;
    let live = true;
    void gitStatus(link, workspaceId).then((s) => live && setRepo(!!s?.repo));
    return () => {
      live = false;
    };
  }, [link, workspaceId]);
  return repo;
}
