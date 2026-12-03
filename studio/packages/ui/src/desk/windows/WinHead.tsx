import { IconX } from "../../chat/icons.js";
import { showToast } from "../../lib/toast.js";
import { deskWinShell, unwrap, type DeskWinSpec } from "./shell.js";

// 工作台窗口's head, the part every kind shares (R3-6, 2026-12-03, plans/done/desk-windows.md): 钉住 and 置顶 when the opener
// gave them (controls; none unless given — the user 12-03), and × always.

/** The head's 钉住 / 置顶 asked of the shell; the window's spec follows what it answers. */
export function setSwitches(patch: { pin?: boolean; top?: boolean }, then: (now: { pin: boolean; top: boolean }) => void): void {
  void unwrap<{ pin: boolean; top: boolean }>(deskWinShell()!.set(patch)).then(then, (err: Error) => showToast({ text: err.message, error: true }));
}

export function WinSwitches({ spec, onSet }: { spec: DeskWinSpec; onSet(patch: { pin?: boolean; top?: boolean }): void }) {
  return (
    <>
      {spec.controls.includes("pin") && (
        <button type="button" className={`desk-win-btn${spec.pin ? " on" : ""}`} aria-pressed={spec.pin} onClick={() => onSet({ pin: !spec.pin })} title={spec.pin ? "已钉住：点回 AMO、工作台页面关了都留着，AMO 重启后也回来。再点取消" : "钉住：点回 AMO 不收起，工作台页面关了也留着，AMO 重启后回来"} data-testid="desk-win-pin">
          {spec.pin ? "已钉住" : "钉住"}
        </button>
      )}
      {spec.controls.includes("top") && (
        <button type="button" className={`desk-win-btn${spec.top ? " on" : ""}`} aria-pressed={spec.top} onClick={() => onSet({ top: !spec.top })} title={spec.top ? "已置顶：盖在所有程序上面，AMO 最小化也留着。再点取消" : "置顶：盖在所有程序上面，AMO 最小化也留着"} data-testid="desk-win-top">
          {spec.top ? "已置顶" : "置顶"}
        </button>
      )}
    </>
  );
}

/** Opened by a session (window_open, 第 3 批): which one, before the title, so the person knows where it came from. */
export function WinBy({ spec }: { spec: DeskWinSpec }) {
  if (!spec.by) return null;
  return (
    <span className="desk-win-by" title={`${spec.by} 弹的窗口`} data-testid="desk-win-by">
      {spec.by}
    </span>
  );
}

export function WinClose({ title = "关闭" }: { title?: string }) {
  return (
    <button type="button" className="desk-win-btn icon" aria-label="关闭" title={title} onClick={() => void deskWinShell()?.close(null)} data-testid="desk-win-close">
      <IconX />
    </button>
  );
}
