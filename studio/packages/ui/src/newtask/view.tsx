import { NewTaskPage } from "./NewTaskPage.js";
import { backTo, type ViewDef } from "../shell/views.js";
import { openDeskLead } from "../desk/LeadPop.js";

/** The draft task page (top bar 新任务, the canvas's 新任务, Ctrl Shift N). "←" returns where it was opened from. */
export const newTaskView: ViewDef<"new"> = {
  kind: "new",
  render: (view, { link, state, scope, setView }) => {
    const back = backTo(view.back);
    return (
      <NewTaskPage
        link={link}
        workspaces={state.workspaces}
        topics={state.topics}
        tasks={state.tasks}
        sessions={state.sessions}
        profiles={state.profiles}
        scope={view.topicId ? { kind: "topic", id: view.topicId } : scope}
        {...(view.back?.kind === "canvas" && view.topicId ? { canvasTopicId: view.topicId } : {})}
        backLabel={back.label}
        onBack={() => setView(back.view)}
        {...(view.squad ? { squadFirst: true } : {})}
        onSquad={(squadId, sessionId) => setView({ kind: "squad", squadId, sessionId })}
        // The task page returns to the same place; a task only filed goes back there right away.
        onCreated={(task, session) => setView(session ? { kind: "task", taskId: task.id, sessionId: session.id, created: true, ...(view.back ? { back: view.back } : {}) } : back.view)}
        // 远程创建 (2026-10-29): the device card's 「在它上面新建任务」 picks the device; the copy opens once it is here.
        {...(view.remote ? { remoteDevice: view.remote } : {})}
        // 工作台 (2026-12-02): opened in its tab from the 工作台 page; the 主控 made, the 工作台 page opens with the 主控弹窗.
        {...(view.desk ? { deskTab: true } : {})}
        onDesk={() => {
          setView({ kind: "desk" });
          openDeskLead();
        }}
        onOpenRemote={(taskId, sessionId) => setView({ kind: "task", taskId, ...(sessionId ? { sessionId } : {}), created: true, ...(view.back ? { back: view.back } : {}) })}
      />
    );
  },
};
