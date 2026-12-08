import { z } from "zod";
import { nameLine, type CoworkStart, type CoworkStartConfirm, type CoworkStartDraft, type Id, type NewSessionTarget } from "@amo-studio/protocol";
import type { Cowork } from "@amo-studio/relay/light";
import { Feature, type FeatureHost } from "../../core/feature.js";
import { HostError } from "../../core/shared.js";
import { coworkHint } from "../../core/cowork.js";
import { fail, type AmoTool, type ToolContext } from "../../mcp/tool-kit.js";
import type { TeamCowork } from "./cowork.js";
import type { TeamRelayFeature } from "./service.js";

// 从对话里拉起协作 (2026-11-26, plans/cowork.md「从对话里拉起协作」, the user: 策划先和一个普通 agent 聊要做什么；设计内容和基本
// 框架定下来后决定开始协作，这时 agent 加载协作的工具，由 agent 拉起协作；拉起时弹一个窗口让人确认开不开、选人；人确认后协作自动
// 建好，并把对应的人拉进来). The AI that talked the design through calls cowork_start with a draft; nothing is made then —
// the 开启协作 window (a window of its own: 「这样比较好处理，而且这时可以选人」) shows the draft for the person to change and
// confirm, and that click is the person's word (not asked again in the conversation). On 开启 the 协作 is made with the
// person's own account, the people are brought in with an invite (the first sentence for them), and this side's 主控
// joins — a new session by default (「协作任务肯定会单独配一个 Agent」), the conversation itself, or another. The AI is
// told what was made and what the person changed, or that they cancelled.

const STARTS_KEY = "teamrelay.cowork.starts";
/** The line the 中转 client copies for a 协作 (relay-ui refs.ts coworkRef): an AI pastes it into cowork_read. */
const coworkRefLine = (c: Pick<Cowork, "id" | "title">) => `协作「${nameLine(c.title)}」 cowork:${c.id}`;
const LIMITS = { title: 200, goal: 20_000, repo: 500, branch: 200, why: 300, invite: 4_000, leadBrief: 20_000, people: 20 };

export class CoworkStarts extends Feature<"config" | "sessions" | "attachments" | "tasks" | "pending" | "collab"> {
  constructor(
    host: FeatureHost<"config" | "sessions" | "attachments" | "tasks" | "pending" | "collab">,
    private readonly cowork: TeamCowork,
    private readonly team: TeamRelayFeature,
  ) {
    super(host);
  }

  list(): CoworkStart[] {
    try {
      return JSON.parse(this.store.getKv(STARTS_KEY)?.value ?? "[]") as CoworkStart[];
    } catch {
      return [];
    }
  }

  private save(next: CoworkStart[], added?: string): void {
    this.store.setKv(STARTS_KEY, JSON.stringify(next));
    this.publish({ type: "cowork.starts.changed", starts: next, ...(added ? { added } : {}) });
  }

  private get(id: unknown): CoworkStart {
    const s = this.list().find((x) => x.id === id);
    if (!s) throw new HostError("not_found", "这个拉起协作的草稿已经处理过了（开启或取消了），或被同一个会话的新草稿换掉了");
    return s;
  }

  /** The team to pick from (not me). */
  async people(id: unknown): Promise<{ me: string; members: Array<{ name: string; nick: string; role: string; online: boolean }> }> {
    this.get(id);
    const { me } = this.team.relayLogin();
    return { me, members: await this.team.members() };
  }

  /**
   * cowork_start: keeps the draft and opens the window (the workbench does, on the event). One per conversation: asking
   * again replaces its draft (the window shows the new one). Names the AI gave that are nobody on the team are said.
   */
  async ask(sessionId: Id, input: Record<string, unknown>): Promise<string> {
    const s = this.cowork.joinable(sessionId);
    const { me } = this.team.relayLogin();
    const members = await this.team.members();
    const asked = Array.isArray(input.people) ? (input.people as Array<{ name?: unknown; why?: unknown } | string>) : [];
    const unknown: string[] = [];
    const people: CoworkStartDraft["people"] = [];
    for (const p of asked.slice(0, LIMITS.people)) {
      const raw = (typeof p === "string" ? p : typeof p?.name === "string" ? p.name : "").trim();
      if (!raw || raw === me) continue;
      const m = members.find((x) => x.name === raw || (x.nick && x.nick === raw));
      if (!m) {
        unknown.push(raw);
        continue;
      }
      if (people.some((x) => x.name === m.name)) continue;
      people.push({ name: m.name, why: clip(typeof p === "string" ? "" : p?.why, LIMITS.why) });
    }
    const ws = s.taskId ? this.store.getTask(s.taskId)?.workspaceId : undefined;
    const draft: CoworkStartDraft = {
      title: clip(input.title, LIMITS.title),
      goal: clip(input.goal, LIMITS.goal),
      repo: clip(input.repo, LIMITS.repo) || (ws ? (this.store.getWorkspace(ws)?.name ?? "") : ""),
      branch: clip(input.branch, LIMITS.branch),
      people,
      invite: clip(input.invite, LIMITS.invite),
      leadBrief: clip(input.leadBrief, LIMITS.leadBrief),
    };
    if (!draft.title) throw new HostError("bad_request", "title is required: 协作的标题，一行");
    const was = this.list().find((x) => x.sessionId === sessionId);
    const start: CoworkStart = { id: was?.id ?? `cs-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, sessionId, sessionTitle: nameLine(s.title) || "会话", at: new Date().toISOString(), draft };
    this.save([...this.list().filter((x) => x.sessionId !== sessionId), start], start.id);
    return [
      `${was ? "已经换成这份草稿，" : ""}弹出了「开启协作」窗口给 ${me}：标题、目标、仓库分支、拉谁、给对方的第一句话、这一方的主控（默认新开一个会话，第一句话是 leadBrief），${me} 都可以改。窗口里点「开启」就是 ${me} 的确认，不用在对话里再问一遍。`,
      ...(unknown.length ? [`没勾上：${unknown.join("、")} 不是团队里的账号（团队成员：${members.map((m) => (m.nick ? `${m.name}（${m.nick}）` : m.name)).join("、") || "（没有别人）"}）。${me} 可以在窗口里自己选。`] : []),
      `${me} 点了开启或取消后，结果（建好了什么、改了什么）会作为一条消息送进这个对话。这一轮到这里结束。`,
    ].join("\n");
  }

  cancel(id: unknown): { ok: true } {
    const s = this.get(id);
    this.save(this.list().filter((x) => x.id !== s.id));
    const { me } = this.team.relayLogin();
    const body = [`【协作「${s.draft.title}」· ${me} 没有开启】`, `${me} 在「开启协作」窗口里点了取消：没有建协作，也没有拉任何人。要不要改了再拉起，听 ${me} 的。`].join("\n\n");
    void this.tell(s.sessionId, body, { title: s.draft.title, where: "没有开启协作" });
    return { ok: true };
  }

  /** 开启: the 协作, its people with the invite, this side's 主控; the AI that asked is told. The workbench goes to the 主控. */
  async confirm(id: unknown, input: CoworkStartConfirm): Promise<{ coworkId: string; taskId: Id; sessionId: Id }> {
    const s = this.get(id);
    const { client, me } = this.team.relayLogin();
    const title = clip(input?.title, LIMITS.title);
    if (!title) throw new HostError("bad_request", "协作要有标题");
    const goal = clip(input.goal, LIMITS.goal);
    const repo = clip(input.repo, LIMITS.repo);
    const branch = clip(input.branch, LIMITS.branch);
    const people = [...new Set((Array.isArray(input.people) ? input.people : []).filter((p): p is string => typeof p === "string" && !!p.trim() && p !== me).map((p) => p.trim()))];
    const invite = clip(input.invite, LIMITS.invite);
    const lead = input.lead;
    if (!lead || (lead.kind !== "new" && lead.kind !== "current" && lead.kind !== "existing")) throw new HostError("bad_request", "lead is required: 这一方的主控（current / existing / new）");
    // The 主控's session is checked before anything is made: a bad pick makes no 协作.
    const leadId = lead.kind === "current" ? s.sessionId : lead.kind === "existing" ? lead.sessionId : null;
    if (leadId) this.cowork.joinable(leadId);
    const why = new Map(s.draft.people.map((p) => [p.name, p.why]));
    const made = await this.team.relayCall(() => client.createCowork({ title, goal, repo, branch, members: people, ...(invite && people.length ? { invites: people.map((to) => ({ to, text: invite, why: why.get(to) ?? "" })) } : {}) }));
    this.save(this.list().filter((x) => x.id !== s.id));
    // An older service keeps no invites (Cowork.invites missing): the word goes into the 群聊 to them instead.
    if (invite && people.length && made.invites === undefined) await this.team.relayCall(() => client.postCowork(made.id, { body: invite, mentions: people })).catch((err: unknown) => this.log(`cowork start: invite in the 群聊 of ${made.id}: ${err instanceof Error ? err.message : String(err)}`));
    const now = { title, goal, repo, branch, people, invite };
    const leadOut = await this.lead(s, made, lead, me, now);
    const changes = changed(s.draft, now, lead.kind === "new" ? lead.start : null);
    const ref = coworkRefLine(made);
    if (leadOut.sessionId !== s.sessionId) {
      const where = leadOut.taskTitle ? `任务「${leadOut.taskTitle}」里的会话「${leadOut.name}」（${leadOut.sessionId}）` : `会话「${leadOut.name}」（${leadOut.sessionId}）`;
      const body = [
        `【协作「${title}」· ${me} 确认开启了】`,
        `${me} 在「开启协作」窗口里开启了${ref}${people.length ? `，拉进了 ${people.join("、")}（${invite ? "他们收到了邀请和给他们的第一句话" : "他们收到了邀请"}；各自点「让我的主控接手」后，他们那一方的主控才进来）` : "，还没拉别人"}。`,
        `${me} 这一方的主控是${leadOut.made ? "新开的" : ""}${where}：${leadOut.made ? "设计摘要和目标作为它的第一条消息交过去了" : "它以主控加入，收到了设计摘要和目标"}。协作里的事（开事项、问对方、派执行）由它推进；这个会话不在协作里。${me} 在这里还要补充给主控的，用 mailbox_send（toSessionId ${leadOut.sessionId}）转给它。`,
        changes.length ? `和你的草稿不一样的（${me} 改的）：\n${changes.map((c) => `- ${c}`).join("\n")}` : `${me} 没改你的草稿。`,
      ].join("\n\n");
      void this.tell(s.sessionId, body, { id: made.id, title, where: "确认开启了协作" });
    }
    this.publish({ type: "ui.open", taskId: leadOut.taskId, sessionId: leadOut.sessionId, at: new Date().toISOString() });
    return { coworkId: made.id, taskId: leadOut.taskId, sessionId: leadOut.sessionId };
  }

  /** This side's 主控 joins and is given the design summary, its card and the 协作 (as cowork_read shows it). */
  private async lead(s: CoworkStart, c: Cowork, lead: CoworkStartConfirm["lead"], me: string, now: Edited): Promise<{ sessionId: Id; taskId: Id; taskTitle: string; name: string; made: boolean }> {
    const current = lead.kind === "current";
    const people = now.people;
    const take = lead.kind === "new" ? { start: lead.start } : { sessionId: lead.sessionId };
    const { target, made, said } = await this.cowork.takeTarget(take, { taskTitle: `协作：${c.title}`, sessionTitle: `${c.title} · 主控` });
    const named = lead.kind === "new" && !!lead.start.session?.title?.trim();
    const join = await this.cowork.join(target.id, c.id, made ? (named ? target.title : "主控") : undefined, { role: "lead" });
    const hint = coworkHint(this.store, target.id);
    const overview = await this.cowork.read(target.id, { coworkId: c.id }, me);
    // A new one's first sentence (the window's, prefilled with leadBrief) is the design summary; an existing one gets
    // the AI's leadBrief; the conversation itself talked it through and needs no summary of its own talk.
    const brief = made ? said : current ? "" : s.draft.leadBrief;
    const who = people.length ? `拉进来的人：${people.join("、")}（他们收到了邀请；各自点「让我的主控接手」后，他们那一方的主控才进来）。` : "还没拉别人。";
    const body = [
      `【协作「${c.title}」· ${me} 开启了协作，你当这一方的主控】`,
      current
        ? `${me} 在「开启协作」窗口里确认开启了你拉起的${coworkRefLine(c)}，就让这个会话当 ${me} 这一方的主控。${who}先读下面的角色说明、目标和事项，和 ${me} 对一下接下来怎么推进（先开哪几件事项、先问谁）。`
        : `${me} 在会话「${s.sessionTitle}」里和 AI 聊定了设计，开启了${coworkRefLine(c)}，让这个会话当 ${me} 这一方的主控。${who}先读下面的设计摘要、角色说明和目标，和 ${me} 在这个对话里对一下接下来怎么推进（先开哪几件事项、先问谁）；之后有人 @ 你、有事项在等你时，Studio 会把待你处理的送进这个对话。设计的来龙去脉在会话「${s.sessionTitle}」（${s.sessionId}）里，要问它用 mailbox_send。`,
      ...(hint?.lines ?? []),
      ...(brief ? [`设计摘要和目标（${made ? `${me} 在窗口里确认的` : `会话「${s.sessionTitle}」交过来的`}）：\n\n${brief}`] : []),
      ...(current ? [resultLines(s.draft, now, me)] : []),
      overview,
    ].join("\n\n");
    await this.f.sessions.inbox.put(target.id, body, { kind: "cowork", from: me, cowork: { id: c.id, title: c.title, where: current ? "确认开启了协作，你当主控" : "开启了协作，让你当这一方的主控" } });
    hint?.told();
    const task = target.taskId ? this.store.getTask(target.taskId) : null;
    return { sessionId: target.id, taskId: target.taskId ?? "", taskTitle: task ? nameLine(task.title) : "", name: join.label || nameLine(target.title) || "主控", made };
  }

  private async tell(sessionId: Id, body: string, cowork: { id?: string; title: string; where: string }): Promise<void> {
    const { me } = this.team.relayLogin();
    try {
      await this.f.sessions.inbox.put(sessionId, body, { kind: "cowork", from: me, cowork: { id: cowork.id ?? "", title: cowork.title, where: cowork.where } });
    } catch (err) {
      this.log(`cowork start: telling ${sessionId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** The window's fields as the person left them. */
type Edited = { title: string; goal: string; repo: string; branch: string; people: string[]; invite: string };

/** The person's changes to the AI's draft, in words. */
function changed(d: CoworkStartDraft, now: Edited, start: NewSessionTarget | null): string[] {
  const out: string[] = [];
  if (now.title !== d.title) out.push(`标题：「${d.title}」→「${now.title}」`);
  if (now.goal !== d.goal) out.push(`目标改了，现在是：\n${indent(now.goal || "（空）")}`);
  if (now.repo !== d.repo || now.branch !== d.branch) out.push(`仓库和分支：${[d.repo, d.branch].filter(Boolean).join(" · ") || "（空）"} → ${[now.repo, now.branch].filter(Boolean).join(" · ") || "（空）"}`);
  const asked = d.people.map((p) => p.name);
  const added = now.people.filter((p) => !asked.includes(p));
  const dropped = asked.filter((p) => !now.people.includes(p));
  if (added.length) out.push(`多拉了：${added.join("、")}`);
  if (dropped.length) out.push(`没拉你建议的：${dropped.join("、")}`);
  if (now.invite !== d.invite) out.push(`给对方的第一句话改成：${now.invite || "（没写）"}`);
  const text = typeof start?.session?.text === "string" ? start.session.text.trim() : null;
  if (text !== null && text !== d.leadBrief) out.push("给主控的设计摘要改过（新主控收到的是改过的）");
  return out;
}

/** For the conversation that is itself the 主控: what was made, and what the person changed. */
function resultLines(d: CoworkStartDraft, now: Edited, me: string): string {
  const c = changed(d, now, null);
  return c.length ? `和你的草稿不一样的（${me} 改的）：\n${c.map((x) => `- ${x}`).join("\n")}` : `${me} 没改你的草稿。`;
}

const indent = (t: string) =>
  t
    .split("\n")
    .map((l) => `  ${l}`)
    .join("\n");

function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** cowork_start (group coworkstart, not given by default: the AI loads it with amo_tools when the design is settled). */
export function coworkStartTools({ service, caller }: ToolContext): AmoTool[] {
  return [
    {
      name: "cowork_start",
      title: "拉起协作",
      description:
        "Start a 协作 on AMO 中转 from this conversation, once the design is settled and the person wants others in. Opens the 开启协作 window with your draft; nothing is made until the person confirms there (that is their word, do not ask again here), and how it went comes back as a message. Draft from what was settled: title, goal (目标说明, Markdown), repo and branch, people (team accounts, team_members; each with why), invite (the first sentence they read: what they are wanted for), leadBrief (design summary and goal for this side's 主控, a new session by default). Then end your turn.",
      inputSchema: {
        title: z.string(),
        goal: z.string().optional(),
        repo: z.string().optional(),
        branch: z.string().optional(),
        people: z.array(z.object({ name: z.string(), why: z.string().optional() })).optional(),
        invite: z.string().optional(),
        leadBrief: z.string().optional(),
      },
      readOnly: false,
      // The window is the person's approval: asking here first would be asking twice.
      autoApprove: true,
      run: async (args) => {
        if (!caller) return fail("这次调用没有 AMO 会话身份。");
        try {
          return { content: [{ type: "text" as const, text: await service.teamRelay.coworkStart.ask(caller.sessionId, args) }] };
        } catch (err) {
          if (err instanceof HostError) return fail(err.message);
          throw err;
        }
      },
    },
  ];
}
