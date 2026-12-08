import { useLayoutEffect, useRef, useState } from "react";
import { SQUAD_MODE_LABEL, SQUAD_MODES, type SquadMode, type SquadSession } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { ContextMenu } from "../lib/ContextMenu.js";
import { showToast } from "../lib/toast.js";
import { MODE_WHAT, MODE_WORD, ModeFace, ModeIcon, modeTitle } from "./ModeMark.js";
import { personName } from "./model.js";

/** A 队员's 档位 where it is named, changed with a click (R4-14, the user 12-08: 能在面板上看到，能直接切换它让它生效). Wakes nobody. */
export function ModeButton({ link, p }: { link: HostLink; p: SquadSession }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // Worked with the keyboard too: the focus goes to the one it is on, and back to the button.
  useLayoutEffect(() => {
    if (at) menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
  }, [at]);
  if (p.role !== "member" || !p.mode) return null;
  const close = () => {
    if (menu.current?.contains(document.activeElement)) button.current?.focus({ preventScroll: true });
    setAt(null);
  };
  const set = (mode: SquadMode) => {
    close();
    if (busy || mode === p.mode) return;
    setBusy(true);
    call(link, "PATCH /api/desk/members/:sessionId", { sessionId: p.sessionId }, { mode })
      .then(
        () => showToast(`「${personName(p).main}」改成 ${MODE_WORD[mode]} 了：${MODE_WHAT[mode]}`),
        (err: unknown) => showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="sq-mode"
        aria-busy={busy}
        aria-haspopup="menu"
        aria-expanded={!!at}
        aria-label={`档位：${MODE_WORD[p.mode]}（${SQUAD_MODE_LABEL[p.mode]}）`}
        title={`${modeTitle(p.mode)}。点一下换；有问题问谁马上按新的，其余从它下一轮起`}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.left, y: r.bottom + 3 });
        }}
        data-testid="squad-mode"
        data-mode={p.mode}
      >
        <ModeFace mode={p.mode} />
      </button>
      {at && (
        <ContextMenu
          label="档位"
          at={at}
          onClose={close}
          className="sq-mode-menu"
          testId="squad-mode-menu"
          boxRef={menu}
          onKeyDown={(e) => {
            const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
            if (!step) return;
            e.preventDefault();
            const all = [...e.currentTarget.querySelectorAll("button")];
            all.at((all.indexOf(document.activeElement as HTMLButtonElement) + step) % all.length)?.focus();
          }}
        >
          {SQUAD_MODES.map((m) => (
            <button key={m} type="button" role="menuitemradio" aria-checked={m === p.mode} onClick={() => set(m)} data-mode={m}>
              <span className="menu-check" aria-hidden="true">
                {m === p.mode ? "✓" : ""}
              </span>
              <ModeIcon mode={m} />
              <b>{MODE_WORD[m]}</b>
              <span className="sq-mode-what">{MODE_WHAT[m]}</span>
            </button>
          ))}
        </ContextMenu>
      )}
    </>
  );
}
