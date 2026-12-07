import type { Id, Session } from "@amo-studio/protocol";

// Whose a session is (R3-25, 2026-12-07, plans/squad-view.md): a task's, a topic's, a 小队's, or nobody's — at most one,
// and it never changes. Several features ask whether two sessions stand together.

export type Owned = Pick<Session, "taskId" | "topicId" | "squadId">;

/** The owner's id, or null for a session without one (自由). */
export const ownerOf = (s: Owned): Id | null => s.taskId ?? s.topicId ?? s.squadId ?? null;

/** Both the same task's, topic's or 小队's (two without an owner stand together too: only a tree of forks tells them apart). */
export const sameOwner = (a: Owned, b: Owned): boolean => ownerOf(a) === ownerOf(b);

/**
 * Whether `from` goes on with a session it started (session_send, session_rename, session_archive): one beside it, or one
 * it sent off into its 小队 — a 领队 may still be in a task of its own. One the 调度 started in another task is not (desk_message).
 */
export const startedPeer = (from: Session, s: Session): boolean => s.startedBy === from.id && (sameOwner(from, s) || !!s.squadId);
