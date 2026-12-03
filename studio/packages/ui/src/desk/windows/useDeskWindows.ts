import { useEffect, useRef } from "react";
import { deskWinShell } from "./shell.js";

/**
 * 工作台窗口 (R3-6, 2026-12-03, plans/desk-windows.md) from the workbench: once 工作台 is on and its 主控 is there
 * (`leadId`), the pinned windows of the last run come back; 测试功能「工作台」 turned off, every window goes (the shell
 * keeps its record, so they come back when it is on again). `on` is null until the settings are read.
 */
export function useDeskWindows(on: boolean | null, leadId: string | undefined): void {
  useEffect(() => {
    if (leadId) void deskWinShell()?.restore();
  }, [leadId]);
  const was = useRef<boolean | null>(null);
  useEffect(() => {
    if (on === null) return;
    if (was.current === true && !on) void deskWinShell()?.off();
    was.current = on;
  }, [on]);
}
