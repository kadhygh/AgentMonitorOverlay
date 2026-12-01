import type { DutyItem, Task } from "@amo-studio/protocol";
import { dutyOfTask, useDuty } from "../duty/duty.js";
import type { CopyStatus } from "../remote/remote.js";
import { MarkTag } from "./MarkTag.js";

// 任务标记 (2026-12-01, the user: 主控 值守 还有远程任务，重新设计一下标记……应该能够支持同时显示多个，也方便未来开发更多标记):
// every small mark before a task's name is defined here once — its word, what it says on hover, when it shows, and its
// place in the row (the order of TASK_MARKS) — and drawn by one component, so a mark looks the same in the list, on
// the board's cards, on the canvas and in the task's head. A new mark is one more entry; its look is one more
// `.amo-mark[data-mark="…"]` rule in styles/base.css. One mark alone is lib/MarkTag.tsx.

/** What the marks are decided from. `copy`: a remote task's state where the place knows it (offline greys the mark). */
export interface TaskMarkFacts {
  task: Task;
  duty: readonly DutyItem[];
  copy?: CopyStatus | null;
  /** 工作台 (测试功能, 2026-12-02): the task is the 工作台主控's — the place knows it (ui/src/desk/useDesk.ts), the task does not. */
  desk?: boolean;
}

export interface TaskMarkDef {
  id: string;
  /** The word on the mark: short, two characters where it can be. */
  label: string;
  /** Words after the label (the remote's device), left out where the place says them already (`brief`). */
  detail?(f: TaskMarkFacts): string | undefined;
  /** What it says on hover: what the mark means for this task. */
  title(f: TaskMarkFacts): string;
  when(f: TaskMarkFacts): boolean;
  /** Greyed: the mark holds but cannot act now (the remote's device away, the grant taken back). */
  off?(f: TaskMarkFacts): boolean;
}

const remoteOff = ({ task, copy }: TaskMarkFacts) => task.remote?.state === "revoked" || copy?.state === "offline" || copy?.state === "revoked";

/** In the order they stand before the task's name. */
export const TASK_MARKS: readonly TaskMarkDef[] = [
  {
    id: "desk",
    label: "工作台",
    title: () => "工作台主控：整个 AMO 的工作台，替你在各个项目里派活。点开进工作台（测试功能）",
    when: ({ desk }) => !!desk,
  },
  {
    id: "lead",
    label: "主控",
    title: () => "主控：协调这个专题的任务（不在专题里时是它的项目）。在任务页的 ⋯ 里可以取消",
    when: ({ task }) => !!task.lead,
  },
  {
    id: "remote",
    label: "远程",
    detail: ({ task }) => task.remote?.name,
    title: (f) => {
      const r = f.task.remote!;
      const state = f.copy && f.copy.state !== "online" && f.copy.state !== "unknown" ? `\n现在：${f.copy.label}` : r.state === "revoked" ? "\n现在：授权已收回" : "";
      return `在「${r.name}」上运行（${r.account}）：模型调用和命令都在那台电脑上${state}`;
    },
    when: ({ task }) => !!task.remote,
    off: remoteOff,
  },
  {
    id: "duty",
    label: "值守",
    title: ({ duty }) => `值守开着：${duty.map((i) => i.title).join("、")}。到点（检查到有事）会在这个任务里开会话`,
    when: ({ duty }) => duty.length > 0,
  },
];

/** The marks a task shows, in order. */
export function taskMarks(f: TaskMarkFacts): TaskMarkDef[] {
  return TASK_MARKS.filter((m) => m.when(f));
}

/**
 * A task's marks side by side (nothing when it has none). `brief`: without the details, where the place says them
 * already (the task head's 「在 X 上」). `skip`: marks the place shows its own way.
 */
export function TaskMarks({ task, copy, desk, brief, skip, testId }: { task: Task; copy?: CopyStatus | null; desk?: boolean; brief?: boolean; skip?: readonly string[]; testId?: string }) {
  const duty = dutyOfTask(useDuty(), task.id);
  const facts: TaskMarkFacts = { task, duty, copy, desk };
  const shown = taskMarks(facts).filter((m) => !skip?.includes(m.id));
  if (!shown.length) return null;
  return (
    <span className="amo-marks" data-testid={testId ?? "task-marks"}>
      {shown.map((m) => (
        <MarkTag key={m.id} id={m.id} label={m.label} detail={brief ? undefined : m.detail?.(facts)} title={m.title(facts)} off={m.off?.(facts)} />
      ))}
    </span>
  );
}
