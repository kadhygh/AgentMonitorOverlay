import { desktopCapturer, screen, type BrowserWindow } from "electron";
import { arrival, asideSpot, overlaps } from "./window-rules.js";

// Shows the viewer and Git Review windows as window-rules.ts says (R4-20). A new window an AI opened is shown just off
// its display and put in its place when the person goes to it (taskbar, Alt+Tab). Tried on a desktop of its own
// (12-08), with another window of the program in use: showInactive() on the display covers that window, minimize()
// takes the focus from it (hidden or shown inactive before), and Electron puts a window above another, never below all.

/** Windows out of sight, and where each belongs. */
const aside = new WeakMap<BrowserWindow, { x: number; y: number }>();
/** Not drawn yet: whether an AI opened it (a click of the person's meanwhile shows it at once). */
const coming = new WeakMap<BrowserWindow, boolean>();

function putInPlace(win: BrowserWindow): void {
  const home = aside.get(win);
  if (!home || win.isDestroyed() || win.isMinimized()) return;
  aside.delete(win);
  const { width, height } = win.getBounds();
  // Its display may be gone since.
  if (screen.getAllDisplays().some((d) => overlaps({ ...home, width, height }, d.workArea))) win.setPosition(home.x, home.y);
  else win.center();
}

/**
 * A window shown without the focus is still the next one Windows goes to when the person closes or minimises the one in
 * use. Down to just above the lowest window there is (the list is in that order), it is the last but one.
 */
async function lower(win: BrowserWindow): Promise<void> {
  const all = await desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 0, height: 0 } });
  if (win.isDestroyed() || !aside.has(win)) return;
  const lowest = all.filter((s) => s.id !== win.getMediaSourceId()).at(-1);
  if (lowest) win.moveAbove(lowest.id);
}

function front(win: BrowserWindow): void {
  coming.delete(win);
  if (win.isMinimized()) win.restore();
  putInPlace(win);
  win.show();
  win.focus();
}

/** Tests cannot see focus or the taskbar (their windows never take it): what would have been done is noted. */
function note(win: BrowserWindow, what: unknown): void {
  ((globalThis as { __amoArrivals?: unknown[] }).__amoArrivals ??= []).push({ id: win.id, ...(what as object) });
}

/** A window just made (with show: false): shown once it is drawn. */
export function showNew(win: BrowserWindow, background: boolean, testMode: boolean): void {
  if (testMode) {
    note(win, arrival({ background, isNew: true, focused: false }));
    win.once("ready-to-show", () => win.showInactive());
    return;
  }
  coming.set(win, background);
  win.on("focus", () => {
    win.flashFrame(false);
    putInPlace(win);
  });
  win.on("restore", () => putInPlace(win));
  win.once("ready-to-show", () => {
    if (!coming.has(win)) return;
    const how = arrival({ background: coming.get(win)!, isNew: true, focused: false });
    coming.delete(win);
    if (how.show === "front") return win.show();
    const home = win.getBounds();
    const spot = asideSpot(home, screen.getDisplayMatching(home).bounds, screen.getAllDisplays().map((d) => d.bounds));
    aside.set(win, { x: home.x, y: home.y });
    win.setPosition(spot.x, spot.y);
    win.showInactive();
    if (how.flash) win.flashFrame(true);
    // Best effort: a window of the list may be gone by then.
    lower(win).catch(() => undefined);
  });
}

/** A window there already got something new to show. */
export function showAgain(win: BrowserWindow, background: boolean, testMode: boolean): void {
  const how = arrival({ background, isNew: false, focused: win.isFocused() });
  if (testMode) return note(win, how);
  if (how.show === "front") front(win);
  else if (how.flash && !coming.has(win)) win.flashFrame(true);
}
