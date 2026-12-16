import { useState } from "react";
import { SQUAD_DECIDED_IN_CARD, SQUAD_DECIDED_MAX, type DeskSquads, type SquadDecided } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Modal } from "../lib/Modal.js";
import { showToast } from "../lib/toast.js";
import { BackgroundInput } from "../desk/SquadStart.js";

// 小队背景 (R5-27, 2026-12-13, plans/squad-plan.md; the user: 起小队时写一段背景…之后能改，只放进领队的角色卡): seen and changed
// from the 小队's page head. 人定的 below it: what the 领队 wrote down of the person's own words (领队沟通规矩 7), one a line;
// the person may rewrite or delete them. The 领队 gets its card again with its next message.

export function SquadBackgroundButton({ link, squadId, name, background, decided, onData }: { link: HostLink; squadId: string; name: string; background: string | undefined; decided: readonly SquadDecided[] | undefined; onData(data: DeskSquads): void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [lines, setLines] = useState("");
  // 人定的 as the dialog opened: the 领队 may add to it meanwhile, and saving must not take those out (R6-25).
  const [seen, setSeen] = useState<readonly SquadDecided[]>([]);
  const written = !!background?.trim() || !!decided?.length;
  const show = () => {
    setText(background ?? "");
    setLines((decided ?? []).map((d) => d.text).join("\n"));
    setSeen(decided ?? []);
    setOpen(true);
  };
  async function save() {
    setBusy(true);
    try {
      const list = lines.split("\n").map((l) => l.trim()).filter(Boolean);
      onData(await call(link, "PATCH /api/desk/squads/:id", { id: squadId }, { background: text.trim(), decided: list, decidedSeen: [...seen] }));
      setOpen(false);
    } catch (err) {
      showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true });
    } finally {
      setBusy(false);
    }
  }
  const tip = written ? [background?.trim() ?? "", ...(decided?.length ? [`人定的 ${decided.length} 条`] : [])].filter(Boolean).join("\n") : "还没写背景：这个小队做什么，只放进领队的角色卡";
  return (
    <>
      <button type="button" className={written ? "btn-ghost small squad-background is-in" : "btn-ghost small squad-background"} onClick={show} title={tip} data-testid="squad-background">
        {written ? "背景" : "写背景…"}
      </button>
      {open && (
        <Modal className="squad-background-modal" labelledBy="squad-background-title" testId="squad-background-dialog" busy={busy} onClose={() => setOpen(false)}>
          <span className="modal-title" id="squad-background-title">
            小队「{name}」的背景
          </span>
          <span className="settings-hint">只放进领队的角色卡；队员要的背景由领队派活时交代。改了，领队下一条消息时会收到。</span>
          <label className="squad-background-field">
            <span className="fork-label">背景</span>
            <BackgroundInput value={text} disabled={busy} onChange={setText} testId="squad-background-text" rows={4} />
          </label>
          <label className="squad-background-field">
            <span className="fork-label">人定的</span>
            <textarea
              className="fork-input new-session-text"
              rows={5}
              aria-label="人定的"
              value={lines}
              placeholder="领队把你说过的偏好、定位的原话记在这里，派活前和压缩后先读。一行一条，可以改、删"
              disabled={busy}
              onChange={(e) => setLines(e.target.value)}
              data-testid="squad-background-decided"
            />
            <span className="settings-hint">
              一行最多 {SQUAD_DECIDED_MAX} 字。全部保留，领队的角色卡里放最新的 {SQUAD_DECIDED_IN_CARD} 条。
            </span>
          </label>
          <div className="squad-topic-actions">
            <span className="spacer" />
            <button type="button" className="btn-ghost small" disabled={busy} onClick={() => setOpen(false)}>
              取消
            </button>
            <button type="button" className="btn-primary small" disabled={busy} onClick={() => void save()} data-testid="squad-background-save">
              保存
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
