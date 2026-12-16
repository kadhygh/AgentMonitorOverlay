import type { HostEvent } from "@amo-studio/protocol";

// In-page bus for Host events, fed by the single event socket in useHostState. Views that need session items
// (task page, chat) subscribe here instead of opening their own sockets.

type Listener = (event: HostEvent) => void;
const listeners = new Set<Listener>();

export function onHostEvent(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emitHostEvent(event: HostEvent): void {
  for (const l of listeners) l(event);
}

/** Fired when the event socket reconnects, so views reload what they may have missed (host/live.ts does it for them). */
const reconnectListeners = new Set<() => void>();
export function onHostReconnect(listener: () => void): () => void {
  reconnectListeners.add(listener);
  return () => reconnectListeners.delete(listener);
}
export function emitHostReconnect(): void {
  for (const l of reconnectListeners) l();
}

/**
 * The event socket's first open in this window (2026-12-16, 车道 4186a6b3, remote-requests.spec:101). A window is
 * "ready" (its views load) before the socket is open, and events not kept in the Host's event log (remote.updated…)
 * that happen in between are never sent to it: the socket's backlog only replays logged ones. Views that loaded
 * before then read again once it is open (host/live.ts); after that, a reconnect does it (onHostReconnect).
 */
let openedOnce = false;
const firstOpenListeners = new Set<() => void>();
export const hostOpenedOnce = (): boolean => openedOnce;
export function onHostFirstOpen(listener: () => void): () => void {
  if (openedOnce) return () => undefined;
  firstOpenListeners.add(listener);
  return () => firstOpenListeners.delete(listener);
}
export function emitHostFirstOpen(): void {
  if (openedOnce) return;
  openedOnce = true;
  const ls = [...firstOpenListeners];
  firstOpenListeners.clear();
  for (const l of ls) l();
}
