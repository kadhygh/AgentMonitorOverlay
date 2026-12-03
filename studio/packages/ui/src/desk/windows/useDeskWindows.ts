import { useEffect, useRef } from "react";
import { call, type HostLink } from "../../host/client.js";
import { onHostEvent } from "../../host/events.js";
import { deskWinShell, unwrap } from "./shell.js";

/**
 * 工作台窗口 (R3-6, 2026-12-03, plans/done/desk-windows.md) from the workbench: once 工作台 is on and its 主控 is there
 * (`leadId`), the pinned windows of the last run come back; 测试功能「工作台」 turned off, every window goes (the shell
 * keeps its record, so they come back when it is on again). `on` is null until the settings are read.
 * 第 3 批: a session's window_open / window_close / window_list (the `window` tool group) come as desk.window events;
 * asked of the shell and acked to the Host, which waits 3 s for it. Without a shell (the UI in a browser) nothing is
 * acked: another workbench that has one may, and if none does the session hears that nothing showed.
 */
export function useDeskWindows(link: HostLink | null, on: boolean | null, leadId: string | undefined): void {
  useEffect(() => {
    if (leadId) void deskWinShell()?.restore();
  }, [leadId]);
  const was = useRef<boolean | null>(null);
  useEffect(() => {
    if (on === null) return;
    if (was.current === true && !on) void deskWinShell()?.off();
    was.current = on;
  }, [on]);
  const linkNow = useRef(link);
  linkNow.current = link;
  useEffect(
    () =>
      onHostEvent((e) => {
        if (e.type !== "desk.window" || Date.now() - Date.parse(e.at) > 60_000) return;
        const shell = deskWinShell();
        const l = linkNow.current;
        if (!shell || !l) return;
        unwrap(shell.agent({ op: e.op, ...(e.spec ? { spec: e.spec } : {}), ...(e.id ? { id: e.id } : {}), by: e.by, ...(e.focus ? { focus: true } : {}) })).then(
          (value) => call(l, "POST /api/desk/windows/ack", {}, { request: e.request, ok: true, value }),
          (err: Error) => call(l, "POST /api/desk/windows/ack", {}, { request: e.request, ok: false, error: err.message }),
        ).catch(() => undefined);
      }),
    [],
  );
}
