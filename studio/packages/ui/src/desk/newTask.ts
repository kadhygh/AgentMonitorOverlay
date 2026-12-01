import { call, type HostLink } from "../host/client.js";
import type { TaskDraft } from "../newtask/draft.js";

// The new-task page's 「工作台」 tab (2026-12-02, the user: 创建工作台任务，要用专门的任务创建选项卡): the folder made ready
// first, the task made in its project like any other, then marked as the 工作台主控. Kept here so the page only calls in.

/** The draft as the 工作台主控's: in the 工作台 project, no topic, named 工作台主控 unless named. */
export async function deskDraft(link: HostLink, draft: TaskDraft): Promise<TaskDraft> {
  const info = await call(link, "POST /api/desk/setup");
  if (!info.workspaceId) throw new Error("工作台的文件夹没有准备好，再试一次");
  return { ...draft, projectId: info.workspaceId, topicId: null, lead: false, title: draft.title.trim() || "工作台主控" };
}

export async function markDesk(link: HostLink, taskId: string): Promise<void> {
  await call(link, "POST /api/desk/task", {}, { taskId });
}
