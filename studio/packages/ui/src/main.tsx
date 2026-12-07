import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { FocusApp } from "./focus/FocusApp.js";
import { BotApp } from "./focus/BotApp.js";
import { ReviewApp } from "./gitreview/ReviewApp.js";
import { MarksApp } from "./marks/MarksApp.js";
import { ViewerApp } from "./viewer/ViewerApp.js";
import { CanvasMiniApp } from "./canvas/CanvasMiniApp.js";
import "@fontsource-variable/noto-sans-sc";
import "@fontsource-variable/noto-serif-sc";
import "@fontsource-variable/jetbrains-mono";
// Styles live with their features; one bundle, so the order here is the cascade: base first, then the features.
import "./styles/base.css";
import "./styles/controls.css";
import "./styles/markdown.css";
import "./styles/code.css";
import "./shell/shell.css";
import "./board/board.css";
import "./board/nav.css";
import "./board/list.css";
import "./newtask/newtask.css";
import "./task/task.css";
import "./chat/chat.css";
import "./chat/pickers.css";
import "./chat/options.css";
import "./review/review.css";
import "./canvas/canvas.css";
import "./panorama/panorama.css";
import "./desk/desk.css";
import "./desk/windows/windows.css";
import "./squads/squads.css";
import "./collab/collab.css";
import "./planning/planning.css";
import "./settings/settings.css";
import "./settings/stats.css";
import "./remote/remote.css";
import "./scratchpad/scratchpad.css";
import "./gitreview/gitreview.css";
import "./attach/attach.css";
import "./folders/folders.css";
import "./marks/marks.css";
import "./files/files.css";
import "./chat/questions/questions.css";
import "./chat/cli/cli.css";
import "./viewer/viewer.css";
import "./viewpacks/viewpacks.css";
import "./taskplans/taskplans.css";
import "./relays/relays.css";
import "./teamrelay/teamrelay.css";
import "./sessionpick/sessionpick.css";
import "./tracks/tracks.css";
import "./whiteboard/whiteboard.css";
import { applyTheme, followThemeChanges } from "./lib/theme.js";
import { WindowBoundary } from "./lib/ErrorBoundary.js";
import { Toaster } from "./lib/toast.js";
import { PlanApp } from "./plan/PlanApp.js";
import { CoworkStartApp } from "./teamrelay/CoworkStart.js";
import { RoundApp } from "./tracks/RoundApp.js";
import { DeskWindowApp } from "./desk/windows/DeskWindowApp.js";
import { BookmarkNotePrompt } from "./marks/NotePrompt.js";
import { startResizeTrace, traceFocusInput } from "./lib/resizeTrace.js";

// One bundle, two windows: the workbench, and the Focus window (loaded with #focus).
const focus = location.hash === "#focus";
// The Git Review window (#review?workspace=…).
const review = location.hash.startsWith("#review");
// The saved theme before the first paint; the other window's changes follow.
applyTheme();
followThemeChanges();
if (focus) document.documentElement.classList.add("focus-mode");
// The 便签's windows (#scratchpad, #notes-settings, #notes-tray-menu) are notes.html's since 2026-10-23.

// The file marks window (文件标记, S12-D), loaded with #marks?workspace=….
const marks = location.hash.startsWith("#marks");
// The viewer window (查看器, stage 13), loaded with #viewer?path=….
const viewer = location.hash.startsWith("#viewer");
// 画布小窗 (2026-10-27), loaded with #canvas-mini?topic=….
const canvasMini = location.hash.startsWith("#canvas-mini");
// 计划窗口 (2026-11-09), loaded with #plan?session=…&item=….
const plan = location.hash.startsWith("#plan");
// 开启协作窗口 (2026-11-26), loaded with #cowork-start?id=….
const coworkStart = location.hash.startsWith("#cowork-start");
// 会话弹窗 (2026-11-16): a card of 脉络's building, its conversation in a window of its own (#round?task=…&session=…).
const round = location.hash.startsWith("#round");
// 工作台窗口 (R3-6, 2026-12-03): a window the 工作台 page opened (#desk-win?id=…).
const deskWin = location.hash.startsWith("#desk-win");
// The angry robot flying about the screen (2026-10-15 evening), loaded with #bot.
const bot = location.hash === "#bot";
if (bot) document.documentElement.classList.add("bot-mode");

// Each window drag, summarised into logs/resize-trace.log (2026-10-15: the main window flickered when dragged).
startResizeTrace();
if (focus) traceFocusInput();

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(
  <StrictMode>
    <WindowBoundary {...(focus || bot ? {} : { title: review ? "Git Review" : marks ? "书签" : viewer ? "查看器" : canvasMini ? "画布小窗" : plan ? "计划" : coworkStart ? "开启协作" : round ? "会话弹窗" : deskWin ? "工作台窗口" : "AMO Studio" })}>
      {focus ? <FocusApp /> : bot ? <BotApp /> : review ? <ReviewApp /> : marks ? <MarksApp /> : viewer ? <ViewerApp /> : canvasMini ? <CanvasMiniApp /> : plan ? <PlanApp /> : coworkStart ? <CoworkStartApp /> : round ? <RoundApp /> : deskWin ? <DeskWindowApp /> : <App />}
      <Toaster />
      <BookmarkNotePrompt />
    </WindowBoundary>
  </StrictMode>,
);
