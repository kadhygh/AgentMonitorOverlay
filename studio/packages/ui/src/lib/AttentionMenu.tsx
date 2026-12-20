import { useState } from "react";
import type { AttentionLevel } from "@amo-studio/protocol";
import { ContextMenu } from "./ContextMenu.js";

// 关注 (R6-37, 2026-12-19, plans/attention.md): one menu for 追踪 / 正常 / 不打扰 (and 我也关心 on a task granted to another
// device) — under the session bar's 关注 button, and on a right-click of a row in the left column. The levels are kept by
// lib/attention.ts.

export interface AttentionControl {
  level: AttentionLevel | null;
  set(level: AttentionLevel | null): void;
  /** The devices the task is granted to, by name ("szk、手机"): 我也关心 is offered. */
  granted?: string;
}

const AT: Record<"track" | "normal" | "quiet", { label: string; hint(what: string): string }> = {
  track: { label: "追踪", hint: (what) => `${what}放在 Focus 最上面${what === "这个任务" ? "，也放在左栏「置顶」" : ""}` },
  normal: { label: "正常", hint: () => "照常提醒" },
  quiet: { label: "不打扰", hint: () => "左栏不提醒，不进 Focus 和「需要你」，查看包和 Review 不弹窗" },
};

/** The items, for a menu of their own or among others'. `onDone` closes what they are in. */
export function AttentionItems({ control, what, onDone }: { control: AttentionControl; what: string; onDone(): void }) {
  const { level, set, granted } = control;
  const now = level === "track" || level === "quiet" ? level : "normal";
  const pick = (v: "track" | "normal" | "quiet") => () => {
    onDone();
    // 正常 keeps 我也关心: it is a tick under 正常.
    if (v !== now) set(v === "normal" ? null : v);
  };
  const alsoOn = level === "also" || level === "track";
  return (
    <>
      {(["track", "normal", "quiet"] as const).map((v) => (
        <button key={v} type="button" role="menuitemradio" aria-checked={now === v} className="attention-item" title={AT[v].hint(what)} onClick={pick(v)} data-testid={`attention-${v}`}>
          <span className="menu-check">{now === v ? "✓" : ""}</span>
          {AT[v].label}
          <span className="attention-hint">{AT[v].hint(what)}</span>
        </button>
      ))}
      {granted && (
        <>
          <div className="menu-sep" role="separator" />
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={alsoOn}
            className="attention-item"
            disabled={level === "track" || level === "quiet"}
            title={level === "track" ? "追踪着，这台照样提醒" : level === "quiet" ? "不打扰时这台不提醒" : `勾上后，${granted} 在线时这台电脑也照常提醒；它发消息引出的那一轮里 agent 打开的查看包和 Review 也在这台弹`}
            onClick={() => {
              onDone();
              set(level === "also" ? null : "also");
            }}
            data-testid="attention-also"
          >
            <span className="menu-check">{alsoOn ? "✓" : ""}</span>
            我也关心
            <span className="attention-hint">{granted} 在线时这台也提醒</span>
          </button>
        </>
      )}
    </>
  );
}

export function AttentionMenu({ at, control, what, onClose }: { at: { x: number; y: number }; control: AttentionControl; what: string; onClose(): void }) {
  return (
    <ContextMenu at={at} label="关注" onClose={onClose} className="attention-menu" testId="attention-menu">
      <AttentionItems control={control} what={what} onDone={onClose} />
    </ContextMenu>
  );
}

/** 不打扰: a bell struck through. */
export function QuietMark({ title = "不打扰：左栏不提醒，不进 Focus" }: { title?: string }) {
  return (
    <svg className="quiet-mark" viewBox="0 0 16 16" width="12" height="12" role="img" aria-label="不打扰" data-testid="quiet-mark">
      <title>{title}</title>
      <path d="M4.5 11.2V7.4a3.5 3.5 0 0 1 7 0v3.8l1.2 1.3H3.3z" />
      <path d="M6.7 14a1.4 1.4 0 0 0 2.6 0" />
      <path d="M2.3 2.3l11.4 11.4" />
    </svg>
  );
}

/**
 * The session bar's 关注 (it was 追踪, 2026-11-03): says the level — 追踪中, 不打扰, else 关注 — and opens the menu. `what`:
 * what 追踪 puts on top (这个任务, 这个会话).
 */
export function AttentionButton({ control, what }: { control: AttentionControl; what: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const { level } = control;
  const label = level === "track" ? "追踪中" : level === "quiet" ? "不打扰" : "关注";
  const title = level === "track" ? `追踪中：${what}置顶在 Focus 最上面。点开改关注` : level === "quiet" ? "不打扰：左栏不提醒，不进 Focus 和「需要你」。点开改关注" : `关注：追踪（把${what}置顶在 Focus 最上面）、正常、不打扰`;
  return (
    <>
      <button
        type="button"
        className={`bar-btn labeled track${level === "track" ? " on" : ""}${level === "quiet" ? " quiet" : ""}`}
        aria-haspopup="menu"
        aria-expanded={!!at}
        aria-label="关注"
        title={title}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.left, y: r.bottom + 4 });
        }}
        data-testid="session-track"
      >
        {level === "quiet" ? (
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4.5 11.2V7.4a3.5 3.5 0 0 1 7 0v3.8l1.2 1.3H3.3z" />
            <path d="M6.7 14a1.4 1.4 0 0 0 2.6 0" />
            <path d="M2.3 2.3l11.4 11.4" />
          </svg>
        ) : (
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="5.6" />
            <circle cx="8" cy="8" r="2.1" className={level === "track" ? "dot on" : "dot"} />
            <path d="M8 .9v2.2M8 12.9v2.2M.9 8h2.2M12.9 8h2.2" />
          </svg>
        )}
        <span className="bar-label">{label}</span>
      </button>
      {at && <AttentionMenu at={at} control={control} what={what} onClose={() => setAt(null)} />}
    </>
  );
}
