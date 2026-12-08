import type { ReactElement } from "react";
import { SQUAD_MODE_LABEL, type SquadMode } from "@amo-studio/protocol";

// A 档位 as people see it (R4-31, 2026-12-08, the user picked 「图标格 + 词」 and 「都控制在4个字母内」): four letters each, so the
// three fill boxes of one width and line up down the list. Hand as on a Hand / Auto switch. Only what is shown: templates,
// role cards and tools keep SQUAD_MODE_LABEL and the ids.
export const MODE_WORD: Record<SquadMode, string> = { manual: "Hand", semi: "Semi", auto: "Auto" };
export const MODE_WHAT: Record<SquadMode, string> = { manual: "你直接在它的会话里和它聊，一起推进", semi: "它自己做，要拍板时直接问你", auto: "它自己做，有问题找领队，不直接问你" };
/** 「Semi（半自动）：它自己做，要拍板时直接问你」 */
export const modeTitle = (mode: SquadMode): string => `${MODE_WORD[mode]}（${SQUAD_MODE_LABEL[mode]}）：${MODE_WHAT[mode]}`;

// A hand, words, a robot: no circle, as how a session stands is drawn with those.
const DRAWN: Record<SquadMode, ReactElement> = {
  manual: <path d="M18 11V6a2 2 0 0 0-4 0M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />,
  semi: <path d="M4 4h16a1.5 1.5 0 0 1 1.5 1.5v10A1.5 1.5 0 0 1 20 17h-8l-5 4.5V17H4a1.5 1.5 0 0 1-1.5-1.5v-10A1.5 1.5 0 0 1 4 4z" />,
  auto: <path d="M5.5 8h13A2.5 2.5 0 0 1 21 10.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 18.5v-8A2.5 2.5 0 0 1 5.5 8zM12 8V3M9 13.5v2M15 13.5v2" />,
};

export function ModeIcon({ mode }: { mode: SquadMode }) {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {DRAWN[mode]}
    </svg>
  );
}

/** The icon's cell and the word's, inside a `.sq-mode` box. */
export function ModeFace({ mode }: { mode: SquadMode }) {
  return (
    <>
      <span className="sq-mode-icon">
        <ModeIcon mode={mode} />
      </span>
      <span className="sq-mode-word">{MODE_WORD[mode]}</span>
    </>
  );
}

/** Only shown, in a line of text (队员默认 …). */
export function ModeMark({ mode }: { mode: SquadMode }) {
  return (
    <span className="sq-mode" title={modeTitle(mode)} data-mode={mode}>
      <ModeFace mode={mode} />
    </span>
  );
}
