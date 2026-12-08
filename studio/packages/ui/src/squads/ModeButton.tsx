import { useState } from "react";
import { SQUAD_MODE_LABEL, SQUAD_MODES, type SquadMode, type SquadSession } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { ActionMenu } from "../lib/ActionMenu.js";
import { showToast } from "../lib/toast.js";
import { personName } from "./model.js";

const WHAT: Record<SquadMode, string> = { manual: "你在它的会话里和它一起推进", semi: "要定的直接问你", auto: "要定的先问领队" };

/** A 队员's 档位 where it is named, changed with a click (R4-14, the user 12-08: 能在面板上看到，能直接切换它让它生效). Wakes nobody. */
export function ModeButton({ link, p }: { link: HostLink; p: SquadSession }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);
  if (p.role !== "member" || !p.mode) return null;
  const set = (mode: SquadMode) => {
    setBusy(true);
    call(link, "PATCH /api/desk/members/:sessionId", { sessionId: p.sessionId }, { mode })
      .then(
        () => showToast(`「${personName(p).main}」改成${SQUAD_MODE_LABEL[mode]}了：${WHAT[mode]}`),
        (err: unknown) => showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <>
      <button
        type="button"
        className="sq-mode"
        disabled={busy}
        aria-haspopup="menu"
        aria-label={`档位：${SQUAD_MODE_LABEL[p.mode]}`}
        title={`档位：${SQUAD_MODE_LABEL[p.mode]}（${WHAT[p.mode]}）。点一下换；有问题问谁马上按新的，其余从它下一轮起`}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.left, y: r.bottom + 2 });
        }}
        data-testid="squad-mode"
        data-mode={p.mode}
      >
        {SQUAD_MODE_LABEL[p.mode]}
      </button>
      {at && <ActionMenu label="档位" at={at} onClose={() => setAt(null)} testId="squad-mode-menu" groups={[SQUAD_MODES.map((m) => ({ label: `${SQUAD_MODE_LABEL[m]}：${WHAT[m]}${m === p.mode ? "（现在）" : ""}`, disabled: m === p.mode, run: () => set(m) }))]} />}
    </>
  );
}
