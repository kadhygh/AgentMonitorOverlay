import type { ReactNode } from "react";
import type { ChecklistItem, DecisionRequest, ExperimentalFeature, MailMessage, OptionalFeature, ScheduleProposal, StateSnapshot, TodoItem } from "@amo-studio/protocol";
import type { HostLink, Passage } from "../host/client.js";
import type { Scope } from "../board/Board.js";
import type { ReadPlace } from "../task/readPlace.js";

// What a feature hands the shell (ui/src/features.ts lists them): its pages ("views"), the top-bar tab that opens
// one, and panels it adds to other pages. The shell keeps the view in state and renders the one in front.

// `nav` changes when Focus asks for a session, so an already open task page re-opens on that session.
// `back`: the page the new-task or task page was opened from, where its "←" returns (the board when absent).
export type View =
  /** 任务列表 (2026-12-01): the home page. */
  | { kind: "list" }
  | { kind: "board" }
  /** `callout`: a question on the canvas to open (from Focus, 画布审阅 2026-10-27); `nav` changes with each ask. */
  | { kind: "canvas"; callout?: string; nav?: number }
  /** 全景 (设置 → 测试功能, 2026-11-01): the topic in scope as a tilted map, one lane per task. */
  | { kind: "panorama" }
  /** 工作台 (设置 → 测试功能, 2026-12-02, plans/desk.md): the 工作台主控's page and conversation. */
  | { kind: "desk" }
  /** 小队页 (R4-2, 2026-12-07): `sessionId` the one whose conversation shows, else the 领队; "" when there is none yet. */
  | { kind: "squad"; squadId: string; sessionId?: string; nav?: number; passage?: Passage; scroll?: ReadPlace }
  /** `remote` (远程创建, 2026-10-29): opened in 「在别的设备上」 with that device picked. `desk`: opened in its 「工作台」 tab. `squad`: with 「小队」 picked. */
  | { kind: "new"; topicId?: string; back?: View; remote?: { account: string; device: string }; desk?: boolean; squad?: boolean }
  /**
   * `created`: opened right after the task was made (its session list starts folded). `passage`: a bookmarked passage
   * of `sessionId` to scroll to and flash (书签). `scroll`: where its conversation was read (后退 back to it).
   */
  | { kind: "task"; taskId: string; sessionId?: string; nav?: number; back?: View; created?: boolean; passage?: Passage; scroll?: ReadPlace };

const BACK_LABEL: Partial<Record<View["kind"], string>> = { list: "列表", board: "看板", canvas: "画布", panorama: "全景", desk: "工作台", squad: "小队" };

/** The home page (2026-12-01: the task list; the board before). */
export const HOME: View = { kind: "list" };

/** Where a page's "←" goes and what it says: the page it came from when that is the list, the board, a canvas or 全景, else the list. */
export function backTo(back: View | undefined): { view: View; label: string } {
  return back && BACK_LABEL[back.kind] ? { view: back, label: BACK_LABEL[back.kind]! } : { view: HOME, label: "列表" };
}

/**
 * Where a task or new-task page opened now returns (stage 14): the board or canvas in front, or the place the page in
 * front was itself opened from. A page that says where it returns keeps that.
 */
export function withOrigin(next: View, current: View): View {
  if ((next.kind !== "task" && next.kind !== "new") || next.back) return next;
  const origin = current.kind === "list" || current.kind === "board" || current.kind === "canvas" || current.kind === "panorama" || current.kind === "desk" || current.kind === "squad" ? current : current.kind === "task" || current.kind === "new" ? current.back : undefined;
  return origin ? { ...next, back: origin } : next;
}

/** Live data several pages share, loaded once by the shell. */
export interface AppData {
  unreadMail: readonly MailMessage[];
  openDecisions: readonly DecisionRequest[];
  /** Open decisions per task. */
  decisionsByTask: ReadonlyMap<string, number>;
  checklist: readonly ChecklistItem[];
  proposals: readonly ScheduleProposal[];
  todos: readonly TodoItem[];
}

export interface ViewContext {
  link: HostLink;
  state: StateSnapshot;
  scope: Scope;
  data: AppData;
  /** Optional features turned off (设置 → 功能). */
  disabled: readonly OptionalFeature[];
  /** Features being tried out that are turned on (设置 → 测试功能). */
  experimental: readonly ExperimentalFeature[];
  setView(view: View): void;
  /** The page is the one in front; false only for a kept one (ViewDef.keep) while another page is. */
  front: boolean;
}

export interface ViewDef<K extends View["kind"] = View["kind"]> {
  kind: K;
  /** The optional feature it belongs to: gone while that is turned off. */
  feature?: OptionalFeature;
  /** The feature being tried out it belongs to: there only while that is turned on (设置 → 测试功能). */
  experimental?: ExperimentalFeature;
  /** A tab in the top bar: the view it opens in this scope, or null when it does not apply there. */
  tab?: {
    label: string;
    open(scope: Scope): View | null;
    /** Other views during which the tab shows as current. */
    alsoFor?: View["kind"][];
    /** A number beside the label (待我处理: what waits), none when 0. */
    count?(data: AppData): number;
  };
  /**
   * Once opened it stays mounted, hidden behind the other pages, until its feature is turned off (工作台, R3-21 A, the
   * user 12-05: 开过就一直留着): coming back shows it at once, as it was left. Its `ctx.front` says whether it is in front.
   */
  keep?: true;
  render(view: Extract<View, { kind: K }>, ctx: ViewContext): ReactNode;
}

/** Any one feature's view, whatever its kind. */
export type AnyViewDef = { [K in View["kind"]]: ViewDef<K> }[View["kind"]];

/** Something a feature shows above the board. */
export interface BoardPanel {
  feature?: OptionalFeature;
  render(ctx: ViewContext): ReactNode;
}
