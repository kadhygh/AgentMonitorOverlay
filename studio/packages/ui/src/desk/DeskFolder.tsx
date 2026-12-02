import { useState } from "react";
import { inTurn, type DeskInfo, type StateSnapshot } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Modal } from "../lib/Modal.js";
import { showToast } from "../lib/toast.js";
import { pickDirectory } from "../folders/FolderPicker.js";

// 工作台文件夹 (R3-1, 2026-12-02; the user: 默认用 amo 的 data 文件夹，但是可以设置成别的): where it is, and 换位置… — in
// 设置 → 测试功能 under 「工作台」, and on the new-task page's 「工作台」 tab before the 主控 is made. Not set up yet, the
// place is only remembered; set up, the Host moves it there whole (host/src/features/desk/move.ts), or takes up a
// 工作台 already there, and the 主控 goes on in a new session (DeskMove).

/** The folder and 换位置…; `compact`: one line (the new-task tab). */
export function DeskFolderRow({ link, info, state, compact = false }: { link: HostLink; info: DeskInfo; state?: StateSnapshot; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <span className={compact ? "desk-folder-row compact" : "desk-folder-row"} data-testid="desk-folder-row">
      {!compact && <span className="settings-label">工作台文件夹</span>}
      <code className="desk-folder-path" title={info.folder} data-testid="desk-folder-path">
        {info.folder}
      </code>
      <button type="button" className="btn-ghost small" onClick={() => setOpen(true)} data-testid="desk-folder-change">
        换位置…
      </button>
      {open && <DeskMoveDialog link={link} info={info} {...(state ? { state } : {})} onClose={() => setOpen(false)} />}
    </span>
  );
}

function DeskMoveDialog({ link, info, state, onClose }: { link: HostLink; info: DeskInfo; state?: StateSnapshot; onClose(): void }) {
  const [to, setTo] = useState(info.folder);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // What the move will do to the 主控's sessions (they ran in the old folder).
  const working = state && info.workspaceId ? state.sessions.filter((s) => s.workspaceId === info.workspaceId && !s.archivedAt && s.kind !== "sub") : [];
  const running = working.filter((s) => inTurn(s.status));
  const same = to.trim().toLowerCase() === info.folder.toLowerCase();

  async function pick() {
    const path = await pickDirectory(to.trim() || info.folder);
    if (path) setTo(path);
  }
  async function move() {
    setBusy(true);
    setError("");
    try {
      const r = await call(link, "PUT /api/desk", {}, { folder: to.trim() });
      const m = r.moved;
      showToast({
        text: m
          ? `${m.adopted ? `工作台换成了 ${m.to}（那里原来就是一个工作台，没有搬文件）` : `工作台搬到了 ${m.to}`}${m.archived.length ? `；旧的 ${m.archived.length} 个会话已归档，主控在新会话里接着做` : ""}${m.leftover ? `。原来的文件夹没删掉，在 ${m.leftover}，确认新位置没问题后可以手动删` : ""}`
          : `工作台文件夹改成了 ${r.folder}`,
      });
      onClose();
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal portal className="desk-move-modal" labelledBy="desk-move-title" testId="desk-move-dialog" busy={busy} onClose={onClose}>
      <span className="modal-title" id="desk-move-title">
        工作台文件夹
      </span>
      <span className="settings-hint">
        现在在 <code>{info.folder}</code>
        {info.folder.toLowerCase() === info.defaultFolder.toLowerCase() ? "（默认位置）" : ""}
      </span>
      <div className="desk-move-to">
        <input className="field mono" value={to} spellCheck={false} onChange={(e) => setTo(e.target.value)} aria-label="新位置" placeholder={info.defaultFolder} data-testid="desk-move-to" />
        <button type="button" className="btn-ghost small" onClick={() => void pick()} disabled={busy}>
          选择文件夹…
        </button>
        {to.trim().toLowerCase() !== info.defaultFolder.toLowerCase() && (
          <button type="button" className="link-btn" onClick={() => setTo(info.defaultFolder)} disabled={busy} title={info.defaultFolder}>
            用默认位置
          </button>
        )}
      </div>
      {info.ready ? (
        <ul className="desk-move-notes">
          <li>整个文件夹搬过去，带着它的 git 历史；新位置要是空的或者还不存在。搬不过去时原样留在这里，什么都不会丢。</li>
          <li>新位置已经是一个工作台（有 AGENTS.md 和 .git）时，直接用那一个，两边的文件都不动。</li>
          {working.length > 0 && <li>主控的会话是在现在的位置里开的，换了位置接不上：搬之前把它们归档（在任务页还能看），搬完在主控任务里开一个新会话接着做，用最近那个会话的模型。</li>}
          <li>资源管理器、编辑器、终端开着这个文件夹时搬不动，先关掉。</li>
        </ul>
      ) : (
        <span className="settings-hint">工作台还没建：只改位置，第一次开始时建在这里。</span>
      )}
      {running.length > 0 && (
        <span className="form-error" role="alert">
          主控的会话「{running[0]!.title || "会话"}」还在跑：等这一轮做完，或者在对话里停下，再搬。
        </span>
      )}
      {error && (
        <span className="form-error" role="alert" data-testid="desk-move-error">
          {error}
        </span>
      )}
      <div className="settings-row end">
        <button type="button" className="btn-ghost small" onClick={onClose} disabled={busy}>
          取消
        </button>
        <button type="button" className="btn-primary small" onClick={() => void move()} disabled={busy || same || !to.trim() || running.length > 0} data-testid="desk-move-go">
          {busy ? "正在搬…" : info.ready ? "搬过去" : "改位置"}
        </button>
      </div>
    </Modal>
  );
}
