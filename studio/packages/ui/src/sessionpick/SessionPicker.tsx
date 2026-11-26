import { useCallback, useMemo, useState } from "react";
import type { ModelProfile, NewSessionTarget, Session } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { findSessions, sessionRows, type PickWorld, type SessionRow } from "./rows.js";
import { SearchList, SessionRowView } from "./SearchList.js";
import { initialPlace, PlacePicker, placeReady, placeScope, placeTarget, type Place } from "./PlacePicker.js";
import { SessionSetupFields, useSessionSetup } from "./SessionSetup.js";

// 选会话 / 新建会话 (2026-11-26, plans/cowork.md「通用的选会话 / 新建会话窗口」 — the user: 「需要将创建 session 的一些内容统一一下，
// 然后根据需要弹不同的版本，和不同版本的专属功能，做成组件式，不然每次开发起来比较麻烦」): the parts put together. A caller picks
// a version — which ways are offered (已有的会话 / 就用现在这个会话 / 新开一个), which is first, their words, what the new one
// is prefilled with — and puts `SessionPickerFields` into its own dialog with its title, its hint, its own extras and
// its buttons; `picker.picked()` is what was chosen. Parts used alone: SearchList (+ rows.ts), PlacePicker,
// SessionSetupFields (the task page's 新会话 uses only that).

export type PickMode = "existing" | "current" | "new";

/** What was chosen: one of the person's sessions (`current`: the one the dialog was opened from), or a new one. */
export type PickedSession = { kind: "existing" | "current"; sessionId: string } | { kind: "new"; target: NewSessionTarget };

export interface PickerVersion {
  /** The ways offered, in the order shown. */
  modes: readonly PickMode[];
  /** The one picked at first (an empty 已有 list falls to the next way). */
  first: PickMode;
  /** Each way's words: a bold line and one under it. */
  words?: Partial<Record<PickMode, { title: string; hint?: string }>>;
  /** Which of the person's sessions the 已有 list keeps (main sessions and branches of live local tasks by default). */
  keep?(s: Session): boolean;
  /** The new session's name, first sentence, and the new task's name (blank: the Host's default for the caller). */
  init?: { title?: string; text?: string };
  taskTitlePlaceholder?: string;
  sessionTitlePlaceholder?: string;
  /** The first sentence's row: its label and hint (转到我的会话: it goes with what the Host sends). */
  textLabel?: string;
  textPlaceholder?: string;
}

const WORDS: Record<PickMode, { title: string; hint: string }> = {
  new: { title: "新开一个会话", hint: "选建在哪（新任务，或某个任务里），再像新会话一样选模型。" },
  current: { title: "就用现在这个会话", hint: "从哪个会话打开的，就是哪个。" },
  existing: { title: "已有的会话", hint: "搜任务名、会话名、项目、专题，或贴「复制会话引用」、任务编号。" },
};

export function useSessionPicker({ link, world, profiles, version, currentSessionId }: { link: HostLink; world: PickWorld; profiles: readonly ModelProfile[]; version: PickerVersion; currentSessionId?: string }) {
  const rows = useMemo(() => sessionRows(world, version.keep), [world, version.keep]);
  const modes = version.modes.filter((m) => m !== "current" || !!currentSessionId);
  const usable = (m: PickMode) => m !== "existing" || rows.length > 0;
  const [mode, setMode] = useState<PickMode>(() => (usable(version.first) && modes.includes(version.first) ? version.first : (modes.find(usable) ?? "new")));
  // 已有的 starts on the newest (as the drop-down did); a search or a pasted reference moves it.
  const [sessionId, setSessionId] = useState(() => rows[0]?.id ?? "");
  const [place, setPlace] = useState<Place>(() => initialPlace(world));
  const setup = useSessionSetup({ link, profiles, scope: placeScope(place), init: version.init });
  const ready = mode === "new" ? setup.ready && placeReady(place) : mode === "current" ? !!currentSessionId : !!sessionId && rows.some((r) => r.id === sessionId);
  /** What was chosen, null while it is not complete. Remembers the model picked when it is a new one. */
  const picked = (): PickedSession | null => {
    if (!ready) return null;
    if (mode === "current") return { kind: "current", sessionId: currentSessionId! };
    if (mode === "existing") return { kind: "existing", sessionId };
    return { kind: "new", target: placeTarget(place, setup.input()) };
  };
  return { version, world, rows, modes, mode, setMode, usable, sessionId, setSessionId, place, setPlace, setup, ready, picked };
}

export type SessionPicker = ReturnType<typeof useSessionPicker>;

/** The ways as cards, then the chosen way's part. `testId`: `<testId>-<way>` on each way's radio. */
export function SessionPickerFields({ picker, link, profiles, busy, onSubmit, testId = "spick" }: { picker: SessionPicker; link: HostLink; profiles: readonly ModelProfile[]; busy: boolean; onSubmit(): void; testId?: string }) {
  const { version, modes, mode, setMode, usable, rows } = picker;
  const find = useCallback((r: readonly SessionRow[], q: string) => findSessions(r, q), []);
  return (
    <div className="spick" data-testid="session-picker" data-mode={mode}>
      <div className="spick-modes" role="radiogroup" aria-label="用哪个会话">
        {modes.map((m) => {
          const w = { ...WORDS[m], ...version.words?.[m] };
          const ok = usable(m);
          return (
            <label key={m} className={`spick-mode${mode === m ? " on" : ""}${ok ? "" : " off"}`}>
              <input type="radio" name="spick-mode" checked={mode === m} disabled={!ok || busy} onChange={() => setMode(m)} data-testid={`${testId}-${m}`} />
              <span className="spick-mode-text">
                <b>{w.title}</b>
                <span className="cowork-dim">{ok ? w.hint : "这台电脑上还没有能选的会话"}</span>
              </span>
            </label>
          );
        })}
      </div>
      {mode === "existing" && <SearchList rows={rows} find={find} value={picker.sessionId} onPick={picker.setSessionId} renderRow={(r) => <SessionRowView row={r} />} label="会话" placeholder="搜任务名、会话名、项目、专题，或贴会话引用、任务编号" testId={`${testId}-session`} empty="这台电脑上还没有能选的会话" disabled={busy} autoFocus />}
      {mode === "new" && (
        <div className="spick-new">
          <PlacePicker world={picker.world} value={picker.place} onChange={picker.setPlace} taskTitlePlaceholder={version.taskTitlePlaceholder ?? "任务名：可不填"} disabled={busy} />
          <SessionSetupFields setup={picker.setup} link={link} profiles={profiles} busy={busy} onSubmit={onSubmit} autoFocus={false} {...(version.textLabel ? { textLabel: version.textLabel } : {})} {...(version.textPlaceholder ? { textPlaceholder: version.textPlaceholder } : {})} {...(version.sessionTitlePlaceholder ? { titlePlaceholder: version.sessionTitlePlaceholder } : {})} />
        </div>
      )}
    </div>
  );
}
