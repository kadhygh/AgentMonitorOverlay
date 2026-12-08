import { latestMain, type Id, type MailMessage, type MailRecipient, type ModelProfile, type Session, type Task } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { defaultProfile, pickable } from "../lib/profiles.js";
import { writeSessionDraft } from "../task/sessionDraft.js";

// 等放行的留言 (2026-11-25, plans/mail-release.md「放行只剩两种」): why one waits, where 「送进去」 puts it, and the two
// things the person does with it — the same on the task page's side column and in Focus (the 「待我处理」 page that had them too was taken away 11-25).

/** What it is read from: the window's own state. */
export interface ReleaseState {
  sessions: readonly Session[];
  tasks: readonly Pick<Task, "id" | "firstMessage" | "remote">[];
  profiles: readonly ModelProfile[];
}

/** The session a message to `to` goes into now: the Host's targetSession (collab/matters.ts). */
export function mailTarget(sessions: readonly Session[], to: MailRecipient): Session | null {
  if (to.kind === "session") return sessions.find((s) => s.id === to.sessionId && !s.archivedAt) ?? null;
  if (to.kind === "task") return latestMain(sessions.filter((s) => s.taskId === to.taskId)) ?? null;
  return latestMain(sessions.filter((s) => s.topicId === to.topicId && !s.taskId)) ?? null;
}

export interface Release {
  /** Why it waits, as said under the message. */
  why: "对方设了先问" | "没有会话可送" | "发来时要你放行" | "没有自己送进对话";
  /** The session 「送进去」 puts it into; null: there is none. */
  target: Session | null;
  /**
   * With no session, the one 「开一个会话送进去」 opens: on `profile`, or (a 传话) on whatever the Host picks. Absent:
   * none can be opened from here, the message can only be dropped.
   */
  opens?: { profile: ModelProfile | null };
  /** The button that lets it in; null: only 「丢掉」. */
  button: "送进去" | "开一个会话送进去" | null;
  /** What that button does, or why there is none. */
  hint: string;
}

/** `named`: the session in front on a task's page, which takes a message left for that task. */
export function releaseOf(state: ReleaseState, mail: MailMessage, named?: Id): Release {
  const target = (named ? state.sessions.find((s) => s.id === named && !s.archivedAt) : undefined) ?? mailTarget(state.sessions, mail.to);
  if (target) {
    return {
      why: !mail.ask ? "没有自己送进对话" : target.askFirst ? "对方设了先问" : "发来时要你放行",
      target,
      button: "送进去",
      hint: "作为一条消息送进对方的会话：它在忙就等这一轮做完再读到",
    };
  }
  const none = { why: "没有会话可送" as const, target: null };
  // A 传话 for a task without a session: delivering it opens one (relays/service.ts).
  if (mail.relayId) return { ...none, opens: { profile: null }, button: "开一个会话送进去", hint: "在那个任务里用发来一方的模型开一个会话，把传话送进去" };
  const to = mail.to;
  if (to.kind === "session") return { ...none, button: null, hint: "收的会话已经不在了" };
  // A copy of another computer's task: its sessions are made there, from its own page.
  if (to.kind === "task" && state.tasks.find((t) => t.id === to.taskId)?.remote) return { ...none, button: null, hint: "远程任务：先到任务页开一个会话，再回来送进去" };
  // The sender's model when it can still start sessions (as a 传话 does), else the one 新会话 would pick.
  const sender = state.sessions.find((s) => s.id === mail.fromSessionId)?.profileId;
  const profile = pickable(state.profiles).find((p) => p.id === sender) ?? defaultProfile(state.profiles);
  if (!profile) return { ...none, button: null, hint: "还没有可用的模型，开不了会话" };
  return { ...none, opens: { profile }, button: "开一个会话送进去", hint: `用 ${profile.label} 开一个新会话，把这条送进去` };
}

/** 「送进去」 / 「开一个会话送进去」. */
export async function letIn(link: HostLink, state: ReleaseState, mail: MailMessage, named?: Id): Promise<void> {
  if (mail.relayId) {
    await call(link, "POST /api/relays/:id/deliver", { id: mail.relayId });
    return;
  }
  const release = releaseOf(state, mail, named);
  // Left to the Host to pick unless a session is named here or made here.
  let sessionId = named;
  const profileId = release.opens?.profile?.id;
  const to = mail.to;
  if (profileId && to.kind !== "session") {
    if (to.kind === "topic") sessionId = (await call(link, "POST /api/topics/:id/sessions", { id: to.topicId }, { profileId })).id;
    else {
      sessionId = (await call(link, "POST /api/tasks/:id/sessions", { id: to.taskId }, { profileId })).id;
      // A task filed with a first sentence (放进待办): its first session's composer starts with it (TaskPage newSession).
      const first = state.tasks.find((t) => t.id === to.taskId)?.firstMessage;
      if (first) {
        writeSessionDraft(sessionId, first);
        await call(link, "PATCH /api/tasks/:id", { id: to.taskId }, { firstMessage: "" }).catch(() => undefined);
      }
    }
  }
  await call(link, "POST /api/mail/:id/forward", { id: mail.id }, sessionId ? { sessionId } : {});
}

/** 「丢掉」: it never goes in (a 传话 through its Relay, so the 主控 hears of it). */
export async function dropIt(link: HostLink, mail: MailMessage): Promise<void> {
  if (mail.relayId) await call(link, "POST /api/relays/:id/dismiss", { id: mail.relayId });
  else await call(link, "PATCH /api/mail/:id", { id: mail.id }, { state: "dismissed" });
}

export const DROP_HINT = "不送进去：这条就此作罢（传话会告诉发来的主控）";

/** The switch that makes messages wait, wherever a session is made (and, shorter, in its ⋯ menu). */
export const ASK_FIRST_LABEL = "先问：别的会话发来的留言先给我看";
export const ASK_FIRST_HINT = "勾上后，别的会话发给它的留言和传话先在任务页侧栏（小队的会话在小队页的对话上面）和 Focus 里等你送进去；不勾就直接进它的对话。之后在会话的 ⋯ 菜单里随时可以改。";
/** The mark on a session that says 先问. */
export const ASK_FIRST_ON = "先问：别的会话发给它的留言等你在任务页侧栏、小队页或 Focus 里送进去（⋯ 菜单里可以关掉）";
