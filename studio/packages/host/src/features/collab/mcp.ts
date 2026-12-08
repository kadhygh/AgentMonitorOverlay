import { z } from "zod";
import type { DecisionQuestion, Id } from "@amo-studio/protocol";
import { asksLeadFirst, askPersonNow, squadPlace } from "../../core/squads.js";
import { HostError } from "../../core/shared.js";
import { write, writeAsync, type AmoTool, type ToolContext } from "../../mcp/tool-kit.js";

/**
 * decision_request's question with the asker's pick and the background (R4-14): a card of one question, whose parts every
 * card already draws. Without them the card is the plain one, as before.
 */
function askedWith(args: Record<string, unknown>): { options: unknown; questions?: DecisionQuestion[] } {
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const recommend = text(args.recommend);
  const detail = text(args.background);
  const given = Array.isArray(args.options) ? args.options.map(text).filter(Boolean) : [];
  if (!recommend && !detail) return { options: args.options ?? [] };
  const options = given.length ? given : recommend ? [recommend] : [];
  if (recommend && !options.includes(recommend)) throw new HostError("bad_request", "recommend 要和 options 里的一个写得一样");
  return { options, questions: [{ text: text(args.question), options, ...(recommend ? { recommend } : {}), ...(detail ? { detail } : {}) }] };
}

/** A 知会 (R4-23) has nothing to pick: options given with one are refused, not dropped — they may be a real question's. */
function noOptions(args: Record<string, unknown>, why: string): void {
  if ((Array.isArray(args.options) && args.options.length) || args.recommend) throw new HostError("bad_request", why);
}

/** The AMO MCP tools of this feature (gathered in mcp/tools.ts). */
export function collabTools({ service, caller }: ToolContext): AmoTool[] {
  return [
    {
      name: "task_note_add",
      title: "记进度",
      description: "Add a short progress note to your own AMO task (what was done, what is next, what blocks). The person sees it on the task page. Cannot move the task between board columns.",
      inputSchema: { text: z.string() },
      readOnly: false,
      autoApprove: true,
      run: (args) => write(caller, (c) => service.collab.addSessionNote(c.sessionId, { text: args.text, kind: "progress" })),
    },
    {
      name: "handoff_submit",
      title: "提交交接",
      description:
        "Submit a handoff summary for your own AMO task: what is done, what is left, where the relevant files are, and anything the next session must know. stuck: true when you cannot go on (say where and why): a session that reports back only at a handoff wakes the one that started it now.",
      inputSchema: { summary: z.string(), stuck: z.boolean().optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        write(caller, (c) => {
          const note = service.collab.addSessionNote(c.sessionId, { text: args.summary, kind: "handoff" });
          // 叫醒条件 (R3-4 A3, plans/desk-squads.md): the one that started it hears of it now when it reports only at a
          // handoff (or this one is stuck); a 小队's session leaves a line of it in _amo/reports/.
          const stuck = args.stuck === true;
          const summary = typeof args.summary === "string" ? args.summary : "";
          const woke = service.sessions.reportHandoff(c.sessionId, summary, stuck);
          service.desk.noteHandoff(c.sessionId, summary, stuck, woke);
          return note;
        }),
    },
    {
      name: "mailbox_send",
      title: "留言",
      description:
        "A message to another AMO session (toSessionId), a task (toTaskId) or a topic (toTopicId) — find ids with board_list, task_get, topic_get or session_tree — as a message of a 事项 (numbered 「#12」; 事项 「事项 3」). replyTo: the #number of a message you answer — it goes back to whoever sent it, in the same 事项, no address needed, and that message counts as 处理了. matter: write in a 事项 (「事项 3」 or its id) — to its other side when you leave out to*. It goes into their conversation by itself — at once, or once their turn is over —, however far they are (another task, another topic); only a session set to 先问, or a task or topic with no session to go into, has it wait for the person to send it in. The answer says which (delivered / queued / waiting for the person). While it is still queued you can take it back (withdraw: its #number) or rewrite it (edit: its #number, with the new text); once it went in, send a new one that says it replaces #n.",
      inputSchema: {
        toSessionId: z.string().optional(),
        toTaskId: z.string().optional(),
        toTopicId: z.string().optional(),
        text: z.string().optional(),
        replyTo: z.union([z.string(), z.number()]).optional(),
        matter: z.union([z.string(), z.number()]).optional(),
        withdraw: z.union([z.string(), z.number()]).optional(),
        edit: z.union([z.string(), z.number()]).optional(),
      },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        writeAsync(caller, async (c) => {
          if (args.withdraw === undefined && typeof args.text !== "string") throw new HostError("bad_request", "text is required");
          const m = await service.collab.sendFromSession(c.sessionId, args);
          const matter = m.matter ? service.store.getMatter(m.matter) : undefined;
          const r = m.receipts?.[0];
          const state = m.withdrawnAt !== undefined ? "withdrawn" : m.ask ? "waiting for the person" : r?.state === "queued" && m.state === "forwarded" ? "queued" : r?.state ?? m.state;
          const note =
            m.withdrawnAt !== undefined
              ? `#${m.seq} 已撤回，没有送进去。`
              : m.editedAt && args.edit !== undefined
                ? `#${m.seq} 已改写，送进去的会是新的。`
                : m.ask
                  ? "对方的会话设了先问（或那里还没有会话）：等人在「待我处理」里送进去。"
                  : state === "queued"
                    ? "对方这一轮还没结束：等它停下就送进去。还没送到之前可以撤回（withdraw）或改写（edit）。"
                    : "已送进对方的会话。";
          return { seq: m.seq, matter: matter ? `事项 ${matter.no}「${matter.title}」` : null, matterId: m.matter ?? null, to: m.to, state, note: [note, askPersonNow(service.store, c.sessionId, m.to.kind === "session" ? m.to.sessionId : null)].filter(Boolean).join("") };
        }),
    },
    {
      name: "checklist_check",
      title: "勾清单",
      description: "Tick (or untick with done=false) a step of your own task's checklist; find the item ids with task_get. The person sees who ticked it.",
      inputSchema: { itemId: z.string(), done: z.boolean().optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        write(caller, (c) => {
          const item = service.collab.setChecklistDone(String(args.itemId), args.done !== false, c.sessionId);
          return { id: item.id, text: item.text, done: item.done };
        }),
    },
    {
      name: "decision_request",
      title: "请求决策",
      description:
        "Ask the person to decide what you should not decide alone (short options if you can). The answer comes in as a message once your turn is over. Your subagents (Claude's Task / Agent) hand back what needs the person's word, and you ask. Things changed: withdraw (the id) takes the card back, edit (the id, question, options) replaces it. recommend: your pick; background: a line or two; item: which work. notice: true (no options): they must know it but need not answer, not for reports; only what they write comes back.",
      inputSchema: { question: z.string().optional(), options: z.array(z.string()).optional(), recommend: z.string().optional(), background: z.string().optional(), item: z.string().optional(), notice: z.boolean().optional(), withdraw: z.string().optional(), edit: z.string().optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        write(caller, (c) => {
          // 撤回 / 改 (2026-11-27, plans/cowork.md「11-27 用下来要改的」1, the user: 「提问卡片允许 AI 撤回或者修改，今天遇到了收不掉
          // 的情况」): only an open card of this session; answered or declined, the error says to ask again.
          if (args.withdraw) {
            const d = service.collab.ownOpenDecision(c.sessionId, args.withdraw);
            if (d.cowork) throw new HostError("bad_request", `${d.id} 是协作里的卡片：用 cowork_ask 的 withdraw 撤回`);
            service.collab.withdrawDecision(d.id);
            return { id: d.id, state: "withdrawn", note: "Taken off the person's screen; no answer will come." };
          }
          if (args.edit) {
            const d = service.collab.ownOpenDecision(c.sessionId, args.edit);
            if (d.cowork) throw new HostError("bad_request", `${d.id} 是协作里的卡片：用 cowork_ask 的 edit 改`);
            if (args.notice === true && !d.notice) throw new HostError("bad_request", `${d.id} 是问题，改不成知会：撤回它，再发一张知会`);
            if (d.notice) noOptions(args, `${d.id} 是知会，没有选项：要问就撤回它，再问一张`);
            const { options, questions } = askedWith(args);
            const next = service.collab.editDecision(d.id, args.question, options, questions, undefined, args.item as string | undefined);
            return { id: next.id, state: next.state, note: d.notice ? "Changed in place (the card says 改过)." : "Changed in place (the card says 改过); the answer comes as before." };
          }
          const notice = args.notice === true;
          if (notice && squadPlace(service.store, c.sessionId)?.role === "lead") throw new HostError("bad_request", "你是领队：要人知道的事用 desk_tell");
          const toLead = asksLeadFirst(service.store, c.sessionId);
          if (toLead) throw new HostError("bad_request", toLead);
          if (notice) noOptions(args, "知会没有选项：要人选就不带 notice");
          const { options, questions } = askedWith(args);
          const d = service.collab.requestDecisionFromSession(c.sessionId, args.question, options, undefined, questions, args.item as string | undefined, notice);
          if (notice) return { id: d.id, state: d.state, note: "Shown to the person. Go on: nothing comes back unless they write something." };
          return { id: d.id, state: d.state, note: "The answer comes into this conversation as a message once your turn is over." };
        }),
    },
    {
      // 2026-11-25 (plans/mail-release.md): mailbox_read went — every message goes into the conversation by itself, so
      // there is nothing left to read; marking is all that is left of it (as cowork_mark).
      name: "mailbox_mark",
      title: "标看过 / 处理了",
      description:
        "Mark messages to you 处理了 (default) or seen: seqs (#7, #9...), or matter 「事项 3」 for all of it (upTo: up to that #seq). Before you end a turn, mark what you dealt with and will not answer — 「收到」 needs no reply, a reply would wake the other side. What you answered with replyTo, or after which you wrote in the same 事项, is marked already. Returns what is still 待你处理 (messages to you not 处理了, 事项 waiting on you), each message as a line; full: true gives each in full (e.g. one still queued for you, not in your conversation yet). sent: true also lists your own messages still queued (you can withdraw or edit them with mailbox_send).",
      inputSchema: {
        seqs: z.array(z.union([z.string(), z.number()])).optional(),
        matter: z.union([z.string(), z.number()]).optional(),
        upTo: z.union([z.string(), z.number()]).optional(),
        mark: z.enum(["handled", "seen"]).optional(),
        sent: z.boolean().optional(),
        full: z.boolean().optional(),
      },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        write(caller, (c) => {
          const matterOf = (id: Id | undefined) => {
            const m = id ? service.store.getMatter(id) : undefined;
            return m ? `事项 ${m.no}「${m.title}」` : null;
          };
          const session = service.store.getSession(c.sessionId);
          if (!session) throw new HostError("not_found", "your session is not there");
          const marking = args.seqs !== undefined || args.matter !== undefined;
          const marked = marking ? service.collab.matters.markBy(session, args) : [];
          // full (R3-4 第二批 e, asked by the AMO 维护 领队): a message still queued is not in the conversation yet — the
          // line alone did not let it read what it was to deal with.
          const bodyOf = (matter: Id | null | undefined, seq: number | null | undefined) => (args.full && matter && seq ? service.store.listMailInMatter(matter).find((m) => m.seq === seq)?.text : undefined);
          return {
            ...(marking ? { marked: marked.map((n) => `#${n}`), mark: args.mark ?? "handled" } : {}),
            pending: service.collab.matters.pendingOf(c.sessionId).map((p) => ({ kind: p.kind, matter: matterOf(p.matter ?? undefined), ...(p.seq ? { seq: p.seq } : {}), text: bodyOf(p.matter, p.seq) ?? p.text })),
            ...(args.sent ? { queued: service.collab.matters.queuedFrom(c.sessionId).map((m) => ({ seq: m.seq, to: m.to, matter: matterOf(m.matter), text: m.text.slice(0, 200), at: m.createdAt })) } : {}),
          };
        }),
    },
  ];
}
