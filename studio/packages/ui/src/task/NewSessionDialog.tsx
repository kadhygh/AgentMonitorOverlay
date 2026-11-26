import type { ModelProfile, NewSessionInput, Task } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { Modal } from "../lib/Modal.js";
import { SessionSetupFields, useSessionSetup, type NewSessionRemote } from "../sessionpick/SessionSetup.js";

export type { NewSessionRemote };

// 新会话 (2026-11-17, the user: 统一迭代一下 task 下 session 的新会话，也用弹窗的形式吧，不在左侧了，然后创建时允许编辑名称，像常规新任务
// 一样选择模型、各种内容以及 mcp 选项。控制端 task 内开 session 也做成这样): a dialog instead of the form in the session list.
// Its name, an optional first message, and the session's setup as the new-task page has it — the model (tiles and the
// drawer), effort, Fast, permissions, 预设, MCP. A remote task's copy uses the same dialog: the models and MCP are those the
// computer it runs on offers (its 远程设置), its effort and permissions are that computer's; only where the choices come
// from and where the session goes differ.
// 2026-11-26 (plans/cowork.md「通用的选会话 / 新建会话窗口」): the fields are sessionpick/SessionSetup.tsx, shared with the
// 协作 dialogs; this one is the task page's version — no 「建在哪」, the session goes into this task.

export function NewSessionDialog({ link, task, profiles, remote, busy, onClose, onStart }: { link: HostLink; task: Task; profiles: readonly ModelProfile[]; remote?: NewSessionRemote; busy: boolean; onClose(): void; onStart(input: NewSessionInput): void }) {
  const setup = useSessionSetup({ link, profiles, remote, scope: { task: task.id } });
  const ready = setup.ready && !busy;

  function submit() {
    if (!ready) return;
    onStart(setup.input());
  }

  return (
    <Modal className="new-session-dialog" labelledBy="new-session-title" testId="new-session-dialog" busy={busy} onClose={onClose}>
      <div className="fork-head">
        <span className="modal-title" id="new-session-title">
          新会话
        </span>
        <span className="fork-from">{remote ? `在 ${remote.name} 上的「${task.title}」里` : `在「${task.title}」里`}</span>
      </div>
      <SessionSetupFields setup={setup} link={link} profiles={profiles} busy={busy} onSubmit={submit} />
      <div className="fork-actions">
        <span className="settings-hint">{remote ? `会话在 ${remote.name} 上跑，用那边的模型账号` : "同一任务里的会话共用任务的项目文件夹"}</span>
        <span className="spacer" />
        <button type="button" className="btn-ghost" onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={!ready} onClick={submit} data-testid={remote ? "remote-start" : "new-session-start"}>
          {remote ? `在 ${remote.name} 上开始新会话` : "开始新会话"}
        </button>
      </div>
    </Modal>
  );
}
