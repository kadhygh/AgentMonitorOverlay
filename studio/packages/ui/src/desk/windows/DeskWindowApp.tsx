import { useEffect, useState } from "react";
import { useHostState } from "../../host/useHostState.js";
import { useSettings } from "../../settings/useSettings.js";
import { experimentalOn } from "../../lib/features.js";
import { showToast } from "../../lib/toast.js";
import { WindowPlaceholder } from "../../shell/WindowControls.js";
import { IconX } from "../../chat/icons.js";
import { DeskFrame } from "../DeskFrame.js";
import { useDesk } from "../useDesk.js";
import { deskWinShell, unwrap, type DeskWinSpec } from "./shell.js";

// 工作台窗口 (R3-6, 2026-12-03, plans/desk-windows.md): one window the 工作台 page (or another such window) opened with
// amo.window.open, loaded with #desk-win?id=…. Its head: the title, the switches its opener gave it (钉住, 置顶; none
// unless given — AMO gives the mechanism, the opener the use, the user 12-03) and × (always). Inside, the HTML in the
// 工作台 page's own frame with the same amo (DeskFrame).

export function DeskWindowApp() {
  const host = useHostState();
  const [spec, setSpec] = useState<DeskWinSpec | null>(null);
  const [gone, setGone] = useState("");
  // Loaded again only when its page is to be (opened again under its id, a new path or args), not for a pin.
  const [loadN, setLoadN] = useState(0);
  useEffect(() => {
    const shell = deskWinShell();
    if (!shell) return setGone("这个窗口要在 AMO Studio 里开。");
    unwrap<DeskWinSpec>(shell.spec()).then(
      (s) => {
        setSpec(s);
        setLoadN(s.n);
      },
      (err: Error) => setGone(err.message),
    );
    return shell.onSpec((s) => {
      setSpec(s);
      if (s.reload) setLoadN(s.n);
    });
  }, []);

  const link = host.kind === "ready" ? host.link : null;
  const settings = useSettings(link ?? { url: "", token: "" });
  const on = !!link && experimentalOn(settings?.experimentalFeatures, "desk");
  const info = useDesk(link ?? { url: "", token: "" }, on);
  const [pageTitle, setPageTitle] = useState("");
  const title = spec?.title || pageTitle || spec?.path.split(/[\\/]/).pop() || "工作台窗口";
  useEffect(() => {
    document.title = title;
  }, [title]);

  if (gone) return <WindowPlaceholder title="工作台窗口" maximize={false}>{gone}</WindowPlaceholder>;
  if (host.kind !== "ready") return <WindowPlaceholder title="工作台窗口" maximize={false}>{host.kind === "connecting" ? "正在连接 Host…" : `未连接：${host.reason}`}</WindowPlaceholder>;
  if (!spec) return <WindowPlaceholder title="工作台窗口" maximize={false}>正在打开…</WindowPlaceholder>;

  const set = (patch: { pin?: boolean; top?: boolean }) =>
    void unwrap<{ pin: boolean; top: boolean }>(deskWinShell()!.set(patch)).then(
      (i) => setSpec((s) => (s ? { ...s, pin: i.pin, top: i.top } : s)),
      (err: Error) => showToast({ text: err.message, error: true }),
    );
  const close = () => void deskWinShell()?.close(null);

  return (
    <div className="desk-win" data-testid="desk-win" data-win-id={spec.id}>
      <div className="desk-win-head titlebar" data-testid="desk-win-head">
        <span className="desk-win-title" data-testid="desk-win-title">
          {title}
        </span>
        {spec.controls.includes("pin") && (
          <button type="button" className={`desk-win-btn${spec.pin ? " on" : ""}`} aria-pressed={spec.pin} onClick={() => set({ pin: !spec.pin })} title={spec.pin ? "已钉住：点回 AMO、工作台页面关了都留着，AMO 重启后也回来。再点取消" : "钉住：点回 AMO 不收起，工作台页面关了也留着，AMO 重启后回来"} data-testid="desk-win-pin">
            {spec.pin ? "已钉住" : "钉住"}
          </button>
        )}
        {spec.controls.includes("top") && (
          <button type="button" className={`desk-win-btn${spec.top ? " on" : ""}`} aria-pressed={spec.top} onClick={() => set({ top: !spec.top })} title={spec.top ? "已置顶：盖在所有程序上面，AMO 最小化也留着。再点取消" : "置顶：盖在所有程序上面，AMO 最小化也留着"} data-testid="desk-win-top">
            {spec.top ? "已置顶" : "置顶"}
          </button>
        )}
        <button type="button" className="desk-win-btn icon" aria-label="关闭" title="关闭" onClick={close} data-testid="desk-win-close">
          <IconX />
        </button>
      </div>
      <div className="desk-win-body">
        {!on ? (
          <div className="desk-win-empty">测试功能「工作台」没开：在 设置 → 测试功能 里打开。</div>
        ) : !info ? (
          <div className="desk-win-empty">正在读取工作台…</div>
        ) : (
          <DeskFrame key={loadN} link={host.link} info={info} path={spec.path} windowId={spec.id} onTitle={setPageTitle} onOpen={(taskId, sessionId) => void window.amo?.openInWorkbench?.({ taskId, ...(sessionId ? { sessionId } : {}), show: true })} />
        )}
      </div>
    </div>
  );
}
