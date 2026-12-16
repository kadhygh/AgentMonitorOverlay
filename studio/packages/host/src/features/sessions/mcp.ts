import { z } from "zod";
import { answer, writeAsync, type AmoTool, type ToolContext } from "../../mcp/tool-kit.js";
import { dshPermissionMode } from "../../runtime/choices.js";
import { coworkCards } from "../../core/cowork.js";

/** The AMO MCP tools of this feature (gathered in mcp/tools.ts). */
export function sessionsTools({ service, caller, model }: ToolContext): AmoTool[] {
  return [
    {
      name: "session_tree",
      title: "会话树",
      description: "A task's sessions as a tree (main sessions, branches, subagents) with an excerpt of each one's latest reply.",
      inputSchema: { taskId: z.string() },
      readOnly: true,
      autoApprove: true,
      run: (args) => answer(() => model.sessionTree(String(args.taskId))),
    },
    {
      name: "session_start",
      title: "开会话",
      description:
        "Start another main session in your own task, at once (no approval), to work on a part in parallel or with a fresh context. text: its first message — enough to work on its own. model: a model's name or id from amo_whoami (default yours), or '<that name>/<one of its models>' for a particular model of it — e.g. a cheaper one to carry out a detailed plan of yours. title: its name in the session list (optional). It is a 委派事项 of yours (「事项 N」, the answer says which): each time one of its turns ends, its last reply comes back into your conversation as a message of that 事项 (or that the person stopped it, or its error) — by default (report: false when you do not want it) — and that message starts your next turn: once only its result is left to wait for, end your turn — do not sleep or poll for it. When it also sent you messages in that turn (mailbox_send in the 事项), the report still carries its last reply and names those messages (#n); it only says 「内容同上」 when the reply is empty or is what those messages already said. matter: put it on a 事项 you already have (「事项 3」 or its id) instead of a new one. workspace: another project to work in (its name, id or path from project_context) when the work is not in the task's own folder; it stays a session of your task. permission: read-only, write (its folder, asking beyond it) or full (no sandbox, no approvals — for long runs of commands); yours when left out (another CLI's model: its default). Never wider than your own: a wider one is refused. effort: its reasoning effort (low, medium, high, xhigh, max… — which ones depends on the model; a wrong one is refused with the list); the person's default when left out. fast: true for the model's Fast speed where it has one (Codex's Fast tier, Claude's fast mode — Claude's is billed as extra usage, so only when the person asked for it). setup: when the person's message names a sub-session they set up (「@子会话·模型·强度」, its line under 子会话的设定 gives the name), pass that name: the model, effort, Fast, permission and the person's own words for it come from there and win over yours; you still write text. Left out, what you leave out comes from the person's defaults for that model (设置 → 子会话), then the usual defaults. mcp: MCP servers to turn on or off in it, e.g. {\"playwright\": true, \"figma\": false} (names from mcp_server_list; amo always goes with it); left out, it has what the task's latest session has — name one when its work needs it (a browser, a design tool). Not for Codex, whose MCP is set when its app-server starts. It shows under you in the task's session list, where the person can watch or stop it; it is archived on its own. forPerson: true when the person asks for a session they will work in themselves (\"另起一个 session，我来处理…\"): it stands beside you in the list like one they opened, Focus tells them when it waits, and nothing comes back to you (no report); what you session_send it later is a 背景更新 that goes in with the person's next message, marked as yours, without interrupting. To tell it more later (the next stage, a correction), session_send. For another task use task_message (主控) or mailbox_send. In a 协作 (when this session is a 主控 there, or with coworkId), matter names the 协作's 事项 instead: the session is that 事项's 执行会话 in the 协作 (it gets the 执行's role card with its first message, posts facts only in that 事项, and its result comes back to you); coworkId when you are in several.",
      inputSchema: { text: z.string(), model: z.string().optional(), title: z.string().optional(), item: z.string().optional().describe("小队 领队 only: which piece of work, short (as desk_session_start's item)"), report: z.boolean().optional(), matter: z.union([z.string(), z.number()]).optional(), coworkId: z.string().optional(), workspace: z.string().optional(), permission: z.enum(["read-only", "write", "full"]).optional(), effort: z.string().optional(), forPerson: z.boolean().optional(), fast: z.boolean().optional(), setup: z.string().optional(), mcp: z.record(z.string(), z.unknown()).optional(), tools: z.array(z.string()).optional().describe("Groups of AMO tools it gets besides base, ask, view and mail, which every session has (amo_tools lists them), e.g. [\"tasks\", \"sessions\"]. Left out: only those. With forPerson: added to what any session gets.") },
      // mcp's values are any here (no typed additionalProperties, see tool-kit.ts clearable); chooseFor still takes only
      // true / false and says so.
      brief:
        "Start another main session in your own task, at once (no approval). text: its first message, enough to work on its own. model, title, workspace, permission (read-only / write / full, never wider than yours), effort, fast, setup, mcp {\"name\": true}, tools (groups of AMO tools besides base, ask, view, mail; left out: only those): optional. Each of its turns' last reply comes back to you as a message of its 委派事项 (report: false: not); then end your turn rather than poll. matter: an existing 事项 — in a 协作, that 事项's 执行会话 (coworkId when in several). forPerson: a session the person works in. Full usage: amo_guide section collab.",
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        writeAsync(caller, async (c) => {
          // 协作 (2026-11-24, plans/collab-agent-spec.md §3): an 执行 of one 事项, its card first; it joins once it exists.
          // matter (2026-11-25): a 协作's 事项 when this session is in one (or names coworkId), else a 事项 of its own task.
          const inCowork = args.matter !== undefined && (typeof args.coworkId === "string" || coworkCards(service.store, c.sessionId).length > 0);
          const plan = inCowork ? await service.teamRelay.cowork.workerPlan(c.sessionId, String(args.matter), args.coworkId) : null;
          // Without a title it is named after its 事项 (the 11-25 run: else it took its first message, the card's
          // 「【由本任务的会话…】【协作…】你是…」, as its name — and as its name in the 协作).
          // Its 协作 tools go with it from the start (plans/mcp-size.md): it joins only once it exists.
          const input = plan ? { ...args, matter: undefined, text: `${plan.card}\n\n${args.text}`, title: args.title || `事项 ${plan.matter.no}「${plan.matter.title}」`.slice(0, 100), tools: [...(Array.isArray(args.tools) ? args.tools : []), "cowork"] } : args;
          const since = new Date().toISOString();
          const s = await service.sessions.startPeer(c.sessionId, input);
          const joined = plan ? await service.teamRelay.cowork.join(s.id, plan.coworkId, s.title || `事项 ${plan.matter.no}`, { role: "worker", matter: plan.matter.id }, false).then(() => null, (err: unknown) => (err instanceof Error ? err.message : String(err))) : null;
          // A DeepSeek · DSH session sandboxed to its folder, where the folder is not set up for it (2026-10-23).
          const folder = s.runtime === "dsh" && dshPermissionMode(s.options.permission) === "workspace-write" ? await service.dsh.folder(s.workspaceId).catch(() => null) : null;
          const sandbox =
            folder && folder.state !== "ready"
              ? "这个项目还没为 DSH 的「工作区可写」沙箱设置过权限：它的命令可能一条条要人批准，项目里的 exe 也会降级运行。要跑很多命令就用 permission: full 重开；要沙箱就请人在 设置 → 项目与目录 → DSH 沙箱权限 里设置。"
              : null;
          service.desk.itemFor(c.sessionId, s.id, args.item, since)?.note(false);
          service.desk.assigned(c.sessionId, s.id, { via: "session_start", at: since, text: String(args.text) });
          const delegated = service.collab.matters.delegateOf(s.id, c.sessionId);
          return { sessionId: s.id, title: s.title, ...(delegated ? { matter: `事项 ${delegated.no}「${delegated.title}」`, matterId: delegated.id } : {}), model: s.options.model ? `${service.requireProfile(s.profileId).label}/${s.options.model}` : service.requireProfile(s.profileId).label, project: service.store.getWorkspace(s.workspaceId)?.name, permission: s.options.permission ?? "default", effort: s.options.effort ?? "default", ...(s.options.fast !== undefined ? { fast: s.options.fast } : {}), ...(typeof args.setup === "string" && args.setup ? { setup: args.setup } : {}), ...(args.mcp && Object.keys(args.mcp).length ? { mcp: s.options.mcp ?? {} } : {}), report: args.forPerson !== true && args.report !== false, ...(plan ? { coworkMatter: `事项 ${plan.matter.no}「${plan.matter.title}」`, cowork: joined ? `没能加进协作：${joined}` : "已作为这件事项的执行会话加进协作" } : {}), note: args.forPerson === true ? "已开会话，给人自己推进：它和你平级列在任务的会话列表里，结果不回到你这里；要补充背景，用 session_send（随人的下一条消息带进去）。" : args.report !== false ? "已开会话；它每一轮做完后，回复会作为这件事项的消息回到你这里（被人停下或出错也会告诉你）。" : "已开会话；它在任务的会话列表里。", ...(sandbox ? { sandbox } : {}) };
        }),
    },
    {
      // 2026-11-01 (a session running a staged test: 「让我能往自己开的子会话里继续发消息」).
      name: "session_send",
      title: "往会话里续发",
      description:
        "Send another message into a session you started with session_start (its id from session_start or session_tree), at once (no approval) — the next stage, a correction, an answer to what it asked. It arrives marked as from you, as a message (「#12」) of its 委派事项. Only sessions you started: not yourself, not the person's, not another session's, not an archived one. One still in a turn (running, or waiting on an approval or an answer) gets it when that turn is over — its report of that turn reaches you first; several sent meanwhile go in together, each saying when you sent it and what it did since. While it is still queued you can take it back (withdraw: its #number) or rewrite it (edit: its #number, with text); once it went in, send a new one. To a session you opened forPerson it is a 背景更新: it goes in with the person's next message, marked as yours, and does not interrupt. The person sees it in that session and can stop it.",
      inputSchema: { sessionId: z.string().optional(), text: z.string().optional(), item: z.string().optional().describe("小队 领队 only: the next piece of work this message gives it, short (as desk_session_start's item)"), withdraw: z.union([z.string(), z.number()]).optional(), edit: z.union([z.string(), z.number()]).optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        writeAsync(caller, async (c) => {
          // The 事项 it gives a 队员 (R3-25): here, not in sendPeer — the 工作台 uses sessions, not the other way round.
          const next = typeof args.sessionId === "string" && typeof args.text === "string" && args.text.trim() ? service.desk.itemFor(c.sessionId, args.sessionId, args.item) : null;
          const since = new Date().toISOString();
          const r = await service.sessions.sendPeer(c.sessionId, next ? { ...args, text: `这件事：${next.item}\n${args.text}` } : args);
          if (next && !r.withdrawn && !r.edited) {
            next.note(!r.delivered && !r.background);
            service.desk.assigned(c.sessionId, r.session.id, { via: "session_send", at: since, text: String(args.text), item: next.item });
          }
          const note = r.withdrawn
            ? `#${r.seq} 已撤回，没有送进去。`
            : r.edited
              ? `#${r.seq} 已改写，送进去的会是新的。`
              : r.background
                ? "这是给人开的会话：作为背景更新，随人的下一条消息带进去，不打断。"
                : r.delivered
                  ? "已发进会话。"
                  : service.sessions.inbox.waitsForPerson(r.session.id)
                    ? `没有送进去，留在会话里等人处理：${service.sessions.inbox.waitsForPerson(r.session.id)}急的话告诉人，或者另开一个会话。`
                  : `它这一轮还没结束（${r.session.status}），等它停下就送进去（排着 ${r.waiting} 条）。送到之前可以撤回（withdraw: ${r.seq}）或改写（edit: ${r.seq}）。`;
          return { sessionId: r.session.id, title: r.session.title, ...(r.seq ? { seq: r.seq } : {}), delivered: r.delivered, waiting: r.waiting, note };
        }),
    },
    {
      // 2026-11-11 (the user: 最好能直接修改 session 的名字): an AMO维护 session names itself by its number and what it does.
      name: "session_rename",
      title: "会话改名",
      description:
        "Rename a session, at once (no approval): yourself when sessionId is left out, or a session you started with session_start (as session_archive). The name shows in the task's session list and Focus; keep it short (at most 100 characters), e.g. what the session works on.",
      inputSchema: { sessionId: z.string().optional(), title: z.string() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        writeAsync(caller, async (c) => {
          const s = await service.sessions.renamePeer(c.sessionId, args);
          return { sessionId: s.id, title: s.title };
        }),
    },
    {
      // 问题 #6 (2026-11-01): what session_start opens, the session can put away again.
      name: "session_archive",
      title: "归档会话",
      description:
        "Archive a session you started with session_start, at once, when its work is done: its branches and subagents go with it; the person can unarchive it. Only sessions you started (not yourself, the person's, another session's, or forPerson ones). One still in a turn (running, or waiting on an approval or answer) is refused; stop: true stops it first. Or under (yourself or one you started) instead of sessionId: the finished subagents and delegated sessions below it, still for olderThanDays (default 3, 0 = any); branches, 小队 members and any at work stay; answers a count.",
      inputSchema: { sessionId: z.string().optional(), under: z.string().optional(), olderThanDays: z.number().optional(), stop: z.boolean().optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        writeAsync(caller, async (c) => {
          if (args.under !== undefined) return service.retention.under.byTool(c.sessionId, args, (under) => service.sessions.underScope(c.sessionId, under));
          const archived = await service.sessions.archivePeer(c.sessionId, args);
          return { archived: archived.map((s) => ({ sessionId: s.id, title: s.title, kind: s.kind })), note: "已归档；人可以在任务的会话列表里取消归档。" };
        }),
    },
  ];
}
