import type { ViewDef } from "../shell/views.js";
import { DeskPage } from "./DeskPage.js";

/**
 * 工作台 (设置 → 测试功能, 2026-12-02, plans/desk.md): one for the whole of AMO, opened from the left column under 全部任务
 * (as 全景). Only while the person has turned it on; turning it off takes the page, the entry and the new-task tab away
 * and leaves the folder and the task as they are. Once opened it is kept behind the other pages (R3-21 A, the user 12-05).
 */
export const deskView: ViewDef<"desk"> = {
  kind: "desk",
  experimental: "desk",
  keep: true,
  render: (_view, { link, state, setView, front }) => <DeskPage link={link} state={state} setView={setView} front={front} />,
};
