import type { PickerVersion } from "./SessionPicker.js";

// 各处的版本 (2026-11-26, plans/cowork.md「通用的选会话 / 新建会话窗口」 — the user: 根据需要弹不同的版本，和不同版本的专属功能):
// which ways a place offers, which comes first, their words, what a new session starts with. A dialog takes one and puts
// SessionPickerFields into itself with its own title, hint, extras and buttons.

/**
 * 转到我的会话 (a 子会话 handed over from the 中转 client): an existing session first — usually the one that talked it
 * through — or a new one. What the person writes for a new one goes in with the 子会话 (the Host sends both together).
 */
export function handoffVersion(subTitle: string): PickerVersion {
  return {
    modes: ["existing", "new"],
    first: "existing",
    words: { existing: { title: "已有的会话", hint: "选一个会话接手，搜任务名、会话名、项目、专题，或贴会话引用。" }, new: { title: "新开一个会话", hint: "建在新任务里或某个任务里，选模型；子会话的全文会作为它收到的第一条消息。" } },
    taskTitlePlaceholder: `任务名：可不填，就叫「协作：${subTitle}」`,
    sessionTitlePlaceholder: `可不填：就叫「${subTitle}」`,
    textLabel: "交代",
    textPlaceholder: "可不写：要它先注意的，和子会话一起送进去",
  };
}

/**
 * 开这一方的主控 (the 中转 client's 「在我的 Studio 里开这一方的主控」): a new session by default (the user 11-26: 协作任务肯定会
 * 单独配一个 Agent), or an existing one.
 */
export function coworkLeadVersion(coworkTitle: string): PickerVersion {
  return {
    modes: ["new", "existing"],
    first: "new",
    words: { new: { title: "新开一个会话当主控（建议）", hint: "主控要管这个协作好几天，单独一个会话最清楚。选建在哪和模型。" }, existing: { title: "用已有的会话", hint: "它会以主控加入，收到目标、已定的事和开着的事项。" } },
    taskTitlePlaceholder: `任务名：可不填，就叫「协作：${coworkTitle}」`,
    sessionTitlePlaceholder: `可不填：就叫「${coworkTitle} · 主控」`,
    textLabel: "交代",
    textPlaceholder: "可不写：要主控先注意的，和协作的目标、事项一起送进去",
  };
}

/**
 * 协作主控版 (for 从对话里拉起协作, plans/cowork.md「这一批怎么做」第 3 块): the conversation that talked the design through
 * starts a 协作; this side's 主控 is a new session by default, prefilled with the design summary and goal the AI wrote,
 * or that conversation itself (「就用现在这个会话」), or another. Pass the current session to useSessionPicker as
 * `currentSessionId` (without it 「就用现在这个会话」 is not offered).
 */
export function coworkLeadFromChatVersion(prefill: { coworkTitle: string; firstMessage: string }): PickerVersion {
  return {
    modes: ["new", "current", "existing"],
    first: "new",
    words: { new: { title: "新开一个会话当主控（建议）", hint: "第一句话是聊定的设计摘要和目标，可以改。" }, current: { title: "就用现在这个会话", hint: "和你聊设计的这个会话自己当主控。" }, existing: { title: "用别的已有会话", hint: "搜任务名、会话名、项目、专题，或贴会话引用。" } },
    init: { title: `${prefill.coworkTitle} · 主控`.slice(0, 100), text: prefill.firstMessage },
    taskTitlePlaceholder: `任务名：可不填，就叫「协作：${prefill.coworkTitle}」`,
  };
}
