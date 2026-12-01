import type { ViewDef } from "../shell/views.js";
import { DeskPage } from "./DeskPage.js";

/**
 * 工作台 (设置 → 测试功能, 2026-12-02, plans/desk.md): one for the whole of AMO, opened from the left column under 全部任务
 * (as 全景). Only while the person has turned it on; turning it off takes the page, the entry and the new-task tab away
 * and leaves the folder and the task as they are.
 */
export const deskView: ViewDef<"desk"> = {
  kind: "desk",
  experimental: "desk",
  render: (_view, { link, state, data, setView }) => <DeskPage link={link} state={state} checklist={data.checklist} setView={setView} />,
};
