// How a viewer or Git Review window arrives (R4-20, 2026-12-08), as pure logic, so it can be tested without Electron. The
// person opened it: in front, with the focus. An AI did: nothing takes the focus or covers what the person is at, a
// minimised window stays minimised; its taskbar button flashes until the person goes to it.

export interface Arrival {
  /** `front`: shown, restored and focused. `aside`: a new window, in the taskbar but out of sight until gone to. `leave`: as it is. */
  show: "front" | "aside" | "leave";
  flash: boolean;
}

export function arrival(o: { background: boolean; isNew: boolean; focused: boolean }): Arrival {
  if (!o.background) return { show: "front", flash: false };
  if (o.isNew) return { show: "aside", flash: true };
  return { show: "leave", flash: !o.focused };
}

/** `wide` where the screen has it, never less than the usual width. */
export const roomyWidth = (usual: number, wide: number, screenWidth: number): number => Math.max(usual, Math.min(wide, screenWidth));

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const GAP = 60;
export const overlaps = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Where a window is out of sight: just off the edge of its own display (`own`), so Windows still counts it as that
 * display's (its taskbar, its scale), on a side where no other display is; else below them all.
 */
export function asideSpot(home: Rect, own: Rect, displays: readonly Rect[]): { x: number; y: number } {
  const spots = [
    { x: home.x, y: own.y + own.height + GAP },
    { x: home.x, y: own.y - home.height - GAP },
    { x: own.x - home.width - GAP, y: home.y },
    { x: own.x + own.width + GAP, y: home.y },
  ];
  const free = spots.find((s) => !displays.some((d) => overlaps({ ...home, ...s }, d)));
  return free ?? { x: home.x, y: Math.max(...displays.map((d) => d.y + d.height)) + GAP };
}
