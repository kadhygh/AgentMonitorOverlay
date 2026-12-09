import type { JSX } from "react";
import type { Session } from "@amo-studio/protocol";

/** What a session is, in the session list and what is picked from it. */
export const KIND_ICON: Record<Session["kind"] | "delegated", JSX.Element> = {
  main: (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5A1.5 1.5 0 0 1 11.5 11H7l-3 2.5V11a1 1 0 0 1-1-1z" />
    </svg>
  ),
  sub: (
    <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="3.5" y="5" width="9" height="7.5" rx="2" />
      <path d="M8 5V3M6.3 8.5h.01M9.7 8.5h.01" />
    </svg>
  ),
  fork: (
    <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="5" cy="4" r="1.5" />
      <circle cx="5" cy="12" r="1.5" />
      <circle cx="11" cy="6" r="1.5" />
      <path d="M5 5.5v5M11 7.5c0 2-3 2-5.5 3" />
    </svg>
  ),
  /** 委派会话: an arrow turning down and on, handed over from the session above. */
  delegated: (
    <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.5 3v3.5A2.5 2.5 0 0 0 6 9h7" />
      <path d="M10.5 6.5 13 9l-2.5 2.5" />
    </svg>
  ),
};
