import { viewerHash, type ViewerTarget } from "./logic.js";
import { sessionHere } from "./owner.js";

// Opening the viewer window (查看器, stage 13), and 固定 (pin) from inside one.

type ViewerBridge = {
  openViewer?(target: Omit<ViewerTarget, "nonce">): Promise<void>;
  pinViewer?(): Promise<boolean>;
  viewerState?(): Promise<{ pinned: boolean; others?: number }>;
};

const bridge = () => window.amo as ViewerBridge | undefined;

/** The browser's name for a session's preview tab: window.open reuses a tab of that name; a pinned tab renames itself. */
const previewTab = (sessionId: string | undefined) => (sessionId ? `amo-viewer-of-${sessionId}` : "amo-viewer");

let tabs = 0;

/**
 * Opens a file in the viewer: its session's preview window (reused until it is pinned; R4-20) at the line or range.
 * Outside Electron, the same page in a browser tab that plays the same role.
 */
export function openViewer(asked: Omit<ViewerTarget, "nonce">): void {
  const session = asked.sessionId ?? sessionHere();
  const target = session ? { ...asked, sessionId: session } : asked;
  const b = bridge();
  if (b?.openViewer) {
    void b.openViewer(target);
    return;
  }
  window.open(`${location.pathname}${location.search}${viewerHash({ ...target, nonce: String(Date.now()) })}`, previewTab(target.sessionId));
}

/** 固定 this viewer window: the next file opens in a new one. Resolves whether it is pinned now. */
export async function pinViewer(): Promise<boolean> {
  const b = bridge();
  if (b?.pinViewer) return b.pinViewer();
  // A browser tab: take another name, so openViewer's window.open makes a new tab next time.
  window.name = `amo-viewer-pinned-${Date.now()}-${++tabs}`;
  return true;
}

/** Whether this viewer is pinned, and how many others 关掉其他查看器 would close. */
export async function viewerState(): Promise<{ pinned: boolean; others: number }> {
  const b = bridge();
  if (b?.viewerState) return { others: 0, ...(await b.viewerState()) };
  return { pinned: window.name.startsWith("amo-viewer-pinned-"), others: 0 };
}

/** 关掉其他查看器 (R4-20): `kept` had comments that would have been lost. Only Studio's windows have it. */
export async function closeOtherViewers(): Promise<{ closed: number; kept: number }> {
  return (await window.amo?.closeOtherViewers?.()) ?? { closed: 0, kept: 0 };
}
