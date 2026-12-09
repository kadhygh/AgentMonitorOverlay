import type { AnyViewDef, BoardPanel } from "./shell/views.js";
import { boardView } from "./board/view.js";
import { listView } from "./board/listView.js";
import { canvasView } from "./canvas/view.js";
import { deskView } from "./desk/view.js";
import { squadView } from "./squads/view.js";
import { newTaskView } from "./newtask/view.js";
import { taskView } from "./task/view.js";
import { proposalsPanel } from "./planning/view.js";

// The UI's features, mirroring the Host's (host/src/features/index.ts): each folder declares its pages and panels in
// a view.tsx, and they are put together here. The top bar's tabs follow this order.

/** Panels shown above the list and the board, in order. */
export const BOARD_PANELS: readonly BoardPanel[] = [proposalsPanel];

// 待我处理 (a tab after the canvas, 2026-11-25) was taken away the same day (the user: 有要看的就还在 relay 里看).
// 工作台 (2026-12-02): a 测试功能, there only while turned on; opened from the left column (全景 went in R5-23).
// 小队页 (2026-12-07): the same.
// 任务列表 (2026-12-01) first: the home page; the board after it (设置 → 任务 can hide its tab).
export const VIEWS: readonly AnyViewDef[] = [listView(BOARD_PANELS), boardView(BOARD_PANELS), canvasView, deskView, squadView, newTaskView, taskView];
