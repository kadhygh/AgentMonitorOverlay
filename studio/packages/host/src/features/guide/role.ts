import { isCommon, type Id, type Task } from "@amo-studio/protocol";
import type { FeatureHost } from "../../core/feature.js";
import { ROLE_DUTY, ROLE_NAME, roleFacts, subjectFacts, taskLeadCard, taskLeadOf, type RoleFacts } from "../../core/role.js";
import { coworkCards } from "../../core/cowork.js";
import { leadCard, MEMBER_TASK_LEAD, SQUAD_ROLE, squadCard, squadPlace, startingLead } from "../../core/squads.js";
import { sessionGroups, TOOL_GROUPS, type ToolsSubject } from "../../mcp/groups.js";

// Who a session is in AMO (stage 16, from the stage 15 design): its role card. Claude sessions get it in their MCP
// server's instructions (each Claude session has its own in-process server); Codex threads get it as developer
// instructions when they start (2026-10-17: their shared server's instructions cannot name the session). Both can ask
// again at any time with amo_whoami, and when the card changes later (the task joins a topic, is referenced on another
// canvas, becomes a 主控, gets a new 说明) the next message the session gets says so (roleUpdate).

// Who the session is and what it was last told live in core/role.ts (2026-11-06); they are passed on from here for
// the MCP server and the tests.
export { leadsTopic, noteOwnDescription, recordRole, refTopics, roleFacts, roleUpdate, type AmoRole, type RoleFacts } from "../../core/role.js";

/** What the card reads besides the store: the person's notes on models as sub-sessions (设置 → 子会话). */
type CardHost = FeatureHost<"config">;

const taskName = (t: Task) => t.title || "未命名任务";
const oneLine = (s: string, max: number) => s.replace(/\s+/g, " ").slice(0, max);

/** A topic's 主控 tasks, as text. */
function leadsOf(service: CardHost, topicId: Id): string {
  const leads = service.store.listTasks().filter((t) => t.topicId === topicId && !t.archivedAt && t.lead);
  return leads.length ? leads.map((t) => `${taskName(t)}（${t.id}）`).join("、") : "还没有（人可以在任务页标记）";
}

/** The role card as text (Markdown), for the instructions and amo_whoami. */
export function roleCard(service: CardHost, sessionId: Id): string {
  return cardOf(service, roleFacts(service, sessionId), service.store.getSession(sessionId)?.options?.tools);
}

/** The card for a session about to start (Codex's developer instructions). */
export function roleCardFor(service: CardHost, subject: ToolsSubject): string {
  return cardOf(service, subjectFacts(service, subject), subject.tools);
}

function cardOf(service: CardHost, f: RoleFacts, tools: ToolsSubject["tools"]): string {
  const ws = service.store.getWorkspace(f.session.workspaceId);
  // A 执行 session in a 小队 is named by its place there (R3-15): its 小队 part below says what it does.
  const begins = startingLead(f.session);
  const place = f.sessionId ? squadPlace(service.store, f.sessionId) : begins ? { role: "lead" as const } : null;
  const head = place && f.role === "worker" ? SQUAD_ROLE[place.role] : { name: ROLE_NAME[f.role], duty: ROLE_DUTY[f.role] };
  const lines: string[] = [`## 你在 AMO Studio 里的角色：${head.name}`, "", head.duty, ""];
  lines.push(`- 会话：${f.session.title || "（未命名）"}（${f.sessionId ?? "新会话"}，${f.session.runtime}）`);
  if (f.task) {
    lines.push(`- 任务：${taskName(f.task)}（${f.task.id}）· 状态 ${f.task.column}${f.task.lead ? " · 主控" : ""}`);
    // 任务主控 (2026-11-25, plans/collab-agent-spec.md §1): its card, or who it is.
    // A 队员 gets one line, not the 任务主控's card (R3-16): what it does is its 小队 part's.
    if (f.taskLead && place?.role === "member") lines.push(`- ${MEMBER_TASK_LEAD}`);
    else if (f.taskLead) lines.push("", taskLeadCard(f.task), "");
    else if (f.session.kind === "main") {
      const lead = taskLeadOf(service.store, f.task.id);
      if (lead) lines.push(`- 任务主控：会话「${oneLine((service.store.getSession(lead)?.title || "会话").split("\n")[0]!, 40)}」（${lead}）：给它的话用 mailbox_send 带 toSessionId`);
    }
    if (f.task.description) lines.push(`- 任务说明：${oneLine(f.task.description, 400)}`);
  }
  if (ws) lines.push(`- 项目：${isCommon(ws) ? "公共目录（未指定项目）" : ws.name}（${ws.path}）`);
  // 小队 (R3-4, 2026-12-03, plans/desk-squads.md): a 领队's or 队员's part, in the card rather than the first message so a
  // compaction keeps it.
  const squad = f.sessionId ? squadCard(service.store, f.sessionId) : begins ? leadCard(begins) : null;
  if (squad) lines.push("", squad, "");
  if (f.topic) {
    lines.push(`- 专题：${f.topic.title}（${f.topic.id}）${f.topic.description ? ` — ${oneLine(f.topic.description, 200)}` : ""}`);
    const tasks = service.store.listTasks().filter((t) => t.topicId === f.topic!.id && !t.archivedAt);
    lines.push(`- 专题的主控：${leadsOf(service, f.topic.id)}`);
    lines.push(`- 专题里的任务：${tasks.length} 个${tasks.length ? `（${tasks.slice(0, 12).map(taskName).join("、")}${tasks.length > 12 ? "…" : ""}）` : ""}`);
    const docs = service.store.listTopicDocs(f.topic.id);
    lines.push(`- 专题文档：${docs.length ? docs.map((d) => `「${d.title}」（${d.id}）`).join("、") : "还没有"}（topic_docs 读）`);
  }
  // R5-10: the topic its 小队 was put into. It reads it; arranging it is the topic's 主控's.
  if (f.squadTopic) {
    const docs = service.store.listTopicDocs(f.squadTopic.id).length;
    lines.push(`- 你所在的小队在专题「${f.squadTopic.title}」（${f.squadTopic.id}）里：那里的主控 ${leadsOf(service, f.squadTopic.id)}，专题文档 ${docs} 篇（topic_docs 读），画布用 canvas_read 读；你不是这个专题的主控`);
  }
  for (const t of f.refTopics) {
    const docs = service.store.listTopicDocs(t.id).length;
    lines.push(`- 也被引用在专题「${t.title}」（${t.id}）的画布上：那里的主控 ${leadsOf(service, t.id)}，专题文档 ${docs} 篇（topic_docs 加 topic 读）`);
  }
  if (f.role === "lead" || f.role === "topic") {
    const models = service.profiles.filter((p) => !p.hidden).map((p) => p.label);
    lines.push(`- 拆任务时可用的模型：${models.join("、")}（task_plan_propose 的 model，「名字/型号」可以指定具体型号；effort 设思考强度；不写就用你自己的模型和人设的默认强度）`);
    const open = f.sessionId ? service.store.listTaskPlans().filter((p) => p.fromSessionId === f.sessionId && p.state === "open").length : 0;
    if (open) lines.push(`- 你有 ${open} 个拆任务提案在等人确认`);
  }
  // 协作 (2026-11-24, plans/collab-agent-spec.md §1): its role in each 协作 it is in, and that role's card.
  for (const c of f.sessionId ? coworkCards(service.store, f.sessionId) : []) {
    lines.push(`- 协作「${c.title}」（cowork:${c.coworkId}）里的角色：${c.role}${c.pending ? ` · 待你处理 ${c.pending} 条（cowork_read 看）` : ""}`);
    lines.push("", c.card, "");
  }
  const marks = ws && !isCommon(ws) ? service.store.listFileMarks(ws.id).length : 0;
  if (marks) lines.push(`- 这个项目有 ${marks} 个书签里的文件（人标出的重要文件，list_file_marks 读）`);
  // AMO MCP 瘦身 (2026-11-26, plans/mcp-size.md): the session is listed only its groups' tools; the rest are a call of
  // amo_tools away, so the card says which it has and which it does not.
  const groups = sessionGroups(service, { ...f.session, tools });
  const lacking = TOOL_GROUPS.filter((g) => !groups.has(g.id)).map((g) => g.id);
  lines.push(`- AMO 工具组：带着 ${TOOL_GROUPS.filter((g) => groups.has(g.id)).map((g) => g.id).join("、")}${lacking.length ? `；没带 ${lacking.join("、")}` : ""}（amo_tools 看各组的工具、load 加载、call 代调一次）`);
  lines.push("- 完整用法：amo_guide。身份随看板变化，需要时再调 amo_whoami。");
  // Last (R3-28): the longest part, and the first to go where a card is cut (core/role.ts).
  // 设置 → 子会话 (2026-10-26): what the person wrote about models as sub-sessions, where this session may start some
  // (session_start) or split work into tasks (task_plan_propose).
  const notes = f.session.kind === "sub" ? [] : service.config.subsessionNotes();
  if (notes.length) {
    lines.push("- 人写的模型用法（开子会话 session_start、拆任务 task_plan_propose 时参考；model 照括号里的写）：");
    for (const n of notes) {
      const p = service.profiles.find((x) => x.id === n.profileId)!;
      // 2026-11-05: its defaults as a sub-session, which session_start applies when they are left out.
      const defaults = [n.effort ? `effort ${n.effort}` : "", n.fast === true ? "Fast 开" : n.fast === false ? "Fast 关" : "", n.permission ? `permission ${n.permission}` : ""].filter(Boolean);
      const tail = `${n.note ? oneLine(n.note, 1000) : "（没写用法）"}${defaults.length ? `（人设的默认：${defaults.join("、")}；session_start 不带这几项时自动用）` : ""}`;
      if (n.model) lines.push(`  - ${p.label}/${n.model}（model: "${p.label}/${n.model}"）：${tail}`);
      else lines.push(`  - ${p.label} 的所有型号（model: "${p.label}" 是它的默认型号，"${p.label}/型号" 指定型号；某个型号另有说明时以那条为准）：${tail}`);
    }
  }
  return lines.join("\n");
}

