import { nameLine, type Session, type StateSnapshot } from "@amo-studio/protocol";
import { personName } from "../squads/model.js";

// Whose a viewer or Git Review window is (R4-20, 2026-12-08): each session has its own; the window says which.

/** The session a window belongs to: a subagent's is its main session's; a branch or a delegated session has its own. */
export function mainSessionId(sessions: readonly Pick<Session, "id" | "kind" | "parentId">[], id: string): string {
  const seen = new Set<string>();
  for (let at = id; !seen.has(at); ) {
    seen.add(at);
    const s = sessions.find((x) => x.id === at);
    if (s?.kind !== "sub" || !s.parentId) return at;
    at = s.parentId;
  }
  return id;
}

/** The session as its window names it: a 小队's 队员 by its 事项, any other by its title; null when it is not known here. */
export function sessionLabel(state: Pick<StateSnapshot, "sessions" | "squads">, id: string | null | undefined): string | null {
  if (!id) return null;
  for (const q of state.squads ?? []) {
    const p = q.sessions.find((x) => x.sessionId === id);
    if (p?.item) return personName(p).main;
  }
  const s = state.sessions.find((x) => x.id === id);
  return s ? nameLine(s.title, "未命名会话") : null;
}

const MAX = 16;
/** The window's title, as the taskbar shows it: the session first, cut so that what the window shows still fits. */
export function windowTitle(session: string | null, rest: string): string {
  if (!session) return rest;
  const c = [...session];
  return `${c.length > MAX ? `${c.slice(0, MAX).join("")}…` : session} · ${rest}`;
}

/** In a viewer or Git Review window: the session it belongs to; what is opened from there is that session's too. */
export function sessionHere(hash: string = location.hash): string | null {
  const m = /^#(?:viewer|review)\?(.*)$/.exec(hash);
  return m ? new URLSearchParams(m[1]).get("session") : null;
}
