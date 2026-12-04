import { useEffect, useState } from "react";
import type { DeskInfo, StateSnapshot } from "@amo-studio/protocol";
import type { HostLink } from "../../host/client.js";
import { useHostState } from "../../host/useHostState.js";
import { useSettings } from "../../settings/useSettings.js";
import { experimentalOn } from "../../lib/features.js";
import { WindowPlaceholder } from "../../shell/WindowControls.js";
import { DeskFrame } from "../DeskFrame.js";
import { useDesk } from "../useDesk.js";
import { deskWinShell, restrictedWindow, unwrap, type DeskWinSpec } from "./shell.js";
import { setSwitches, WinBy, WinClose, WinSwitches } from "./WinHead.js";
import { SessionWindow } from "./SessionWindow.js";
import { LeadWindow } from "./LeadWindow.js";

// 工作台窗口 (R3-6, 2026-12-03, plans/done/desk-windows.md): one window loaded with #desk-win?id=…, showing what the shell
// says it is (its spec): an HTML page the 工作台 page (or another such window) opened with amo.window.open, a session's
// conversation (batch 2), or the 主控对话 (`_lead`, batch 2). The head is the opener's choice (AMO gives the mechanism,
// the opener the use, the user 12-03): the switches it gave, × always.

const NO_LINK = { url: "", token: "" };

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
  const settings = useSettings(link ?? NO_LINK);
  const on = !!link && experimentalOn(settings?.experimentalFeatures, "desk");
  const info = useDesk(link ?? NO_LINK, on);

  if (gone) return <WindowPlaceholder title="工作台窗口" maximize={false}>{gone}</WindowPlaceholder>;
  if (host.kind !== "ready") return <WindowPlaceholder title="工作台窗口" maximize={false}>{host.kind === "connecting" ? "正在连接 Host…" : `未连接：${host.reason}`}</WindowPlaceholder>;
  if (!spec) return <WindowPlaceholder title="工作台窗口" maximize={false}>正在打开…</WindowPlaceholder>;

  const onSet = (patch: { pin?: boolean; top?: boolean }) => setSwitches(patch, (i) => setSpec((s) => (s ? { ...s, pin: i.pin, top: i.top } : s)));
  if (spec.kind === "lead") return <LeadWindow link={host.link} state={host.state} info={info} spec={spec} onSet={onSet} />;
  if (spec.kind === "session") return <SessionWindow link={host.link} state={host.state} spec={spec} onSet={onSet} />;
  return <HtmlWindow link={host.link} state={host.state} on={on} info={info} spec={spec} loadN={loadN} onSet={onSet} />;
}

function HtmlWindow({ link, state, on, info, spec, loadN, onSet }: { link: HostLink; state: StateSnapshot; on: boolean; info: DeskInfo | null; spec: DeskWinSpec; loadN: number; onSet(patch: { pin?: boolean; top?: boolean }): void }) {
  const [pageTitle, setPageTitle] = useState("");
  const title = spec.title || pageTitle || spec.path?.split(/[\\/]/).pop() || "工作台窗口";
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <div className="desk-win" data-testid="desk-win" data-win-id={spec.id}>
      <div className="desk-win-head titlebar" data-testid="desk-win-head">
        <WinBy spec={spec} />
        <span className="desk-win-title" data-testid="desk-win-title">
          {title}
        </span>
        <WinSwitches spec={spec} onSet={onSet} />
        <WinClose />
      </div>
      <div className="desk-win-body">
        {!on ? (
          <div className="desk-win-empty">测试功能「工作台」没开：在 设置 → 测试功能 里打开。</div>
        ) : !info ? (
          <div className="desk-win-empty">正在读取工作台…</div>
        ) : (
          <DeskFrame key={loadN} link={link} info={info} sessions={state.sessions} path={spec.path} windowId={spec.id} restricted={restrictedWindow(info.folder, spec)} onTitle={setPageTitle} onOpen={(taskId, sessionId) => void window.amo?.openInWorkbench?.({ taskId, ...(sessionId ? { sessionId } : {}), show: true })} />
        )}
      </div>
    </div>
  );
}
