// A session of another task or 小队 opened where it lives (R5-8, 2026-12-09, plans/done/lead-who.md): asked by a page that only
// knows its own sessions (the task page), answered by the workbench (App.tsx), as Focus's 「打开」 is.

const EVENT = "amo:go-session";

export function goSession(sessionId: string): void {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: sessionId }));
}

export function onGoSession(go: (sessionId: string) => void): () => void {
  const on = (e: Event) => go((e as CustomEvent<string>).detail);
  window.addEventListener(EVENT, on);
  return () => window.removeEventListener(EVENT, on);
}
