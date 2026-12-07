import { Fragment } from "react";
import { mailByTask } from "../collab/useInbox.js";
import { experimentalOn, featureOn } from "../lib/features.js";
import { useDesk } from "../desk/useDesk.js";
import { useSettings } from "../settings/useSettings.js";
import type { BoardPanel, ViewContext, ViewDef } from "../shell/views.js";
import { useStuckAcks } from "../squads/ack.js";
import { askedBy } from "../squads/parts.js";
import { squadsNow } from "../squads/model.js";
import { TaskList } from "./TaskList.js";

// 列表 (2026-12-01, plans/done/task-list.md): the first tab and the home page; the board stays beside it (设置 → 任务 can hide it).

function ListPage({ ctx, panels }: { ctx: ViewContext; panels: readonly BoardPanel[] }) {
  const { link, state, data, setView } = ctx;
  const settings = useSettings(link);
  // 等你 counts open decisions and unread mail too.
  const asks = new Map(data.decisionsByTask);
  for (const [id, n] of mailByTask(data.unreadMail, state.sessions)) asks.set(id, (asks.get(id) ?? 0) + n);
  // 工作台 (测试功能, 2026-12-02): its 主控 task is marked in the list (钉住 when it was made) and opens as any task does — its
  // task page, the other door onto the sessions the 主控弹窗 shows (the user 12-02: 留在常规任务列表里…合理).
  const deskTaskId = useDesk(link, experimentalOn(ctx.experimental, "desk"))?.taskId ?? null;
  // 小队 (R4-2, 2026-12-07): a block each, there with 工作台 on.
  const squads = squadsNow(state, useStuckAcks());
  return (
    <>
      {panels.map((panel, i) => featureOn(ctx.disabled, panel.feature) && <Fragment key={i}>{panel.render(ctx)}</Fragment>)}
      <TaskList link={link} state={state} settings={settings} asks={asks} deskTaskId={deskTaskId} squads={squads} asked={askedBy(data.openDecisions)} onOpenSquad={(squadId, sessionId) => setView({ kind: "squad", squadId, ...(sessionId ? { sessionId } : {}), nav: Date.now() })} onOpen={(task, sessionId) => setView({ kind: "task", taskId: task.id, ...(sessionId ? { sessionId } : {}), nav: Date.now() })} />
    </>
  );
}

export function listView(panels: readonly BoardPanel[]): ViewDef<"list"> {
  return {
    kind: "list",
    tab: { label: "列表", open: () => ({ kind: "list" }), alsoFor: ["task"] },
    render: (_view, ctx) => <ListPage ctx={ctx} panels={panels} />,
  };
}
