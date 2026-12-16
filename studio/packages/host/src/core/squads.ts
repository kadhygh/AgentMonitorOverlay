import { createHash } from "node:crypto";
import { join } from "node:path";
import { whoSaid, DESK_CAPABILITIES, DESK_CAPABILITY_LABEL, DISPATCH_SQUAD, SQUAD_MODE_LABEL, type DecisionSquad, type DeskCapability, type Id, splitRoleUpdate, type SessionItem, type SquadItem, type SquadMode, type Topic, type SquadDecided, type MemberRole, MEMBER_ROLE_LABEL, SQUAD_DECIDED_IN_CARD } from "@amo-studio/protocol";
import type { Store } from "../store/store.js";
import { EXPERIMENTAL_FEATURES_KEY } from "./shared.js";

// 小队 (R3-4 第一批, 2026-12-03, plans/desk-squads.md; the user: 调度 / 领队 / 队员, 一个领队加上它的队员叫一个小队): the
// records, kept in the Host's kv (not in the 工作台 folder: what a 领队 may do is a permission, and any session that can
// write the folder could otherwise give itself more), and the part of a session's role card they make. Here in core and
// on the store alone, as cowork.ts's cards are: the role card (guide/role.ts) and its updates (core/role.ts) read it
// without reaching into the desk feature, which writes it (features/desk/squads.ts).

export const SQUADS_KEY = "desk:squads";
export const SQUAD_MEMBERS_KEY = "desk:squad-members";
export const SQUAD_LAST_KEY = "desk:squad-last";

export interface SquadRecord {
  id: Id;
  /** What it is called, nothing else (R4-6, 2026-12-08): who is in it, its area, reports and template go by its id. */
  name: string;
  /** The name it was started with, kept once it is 改名: the 队员's stamp goes by it (squadStamp). */
  firstName?: string;
  /** Its 小队模板, relative to the 工作台 folder. */
  template: string;
  /** The 队员's default 档 (a 领队 may give another per 队员). */
  mode: SquadMode;
  /** What its 领队 may do (A2): desk_* tools, one each. */
  grants: DeskCapability[];
  /** AMO tool groups its 领队 has from the start. */
  groups: string[];
  leadSessionId: Id;
  /** The template's texts as last read well: the card is built from these, so a template broken later keeps the last good. */
  leadText: string;
  memberText: Partial<Record<SquadMode, string>>;
  /** Absolute: its area in the 工作台 (records), and its folder of reports (_amo/reports/<id>). */
  area: string | null;
  reports: string;
  createdAt: string;
  /** Since when it is archived (R3-25, 2026-12-07: 小队不解散，归档; one 解散 before counts as archived). */
  endedAt: string | null;
  /** What its 领队 had when it was archived, given back with it (absent: 解散 before — the template's). */
  archivedGrants?: DeskCapability[];
  /**
   * The topic it was put into (R5-10, 2026-12-09; the person: 允许小队加到专题里): at most one, its card on that topic's
   * canvas. Kept while it is archived (the card too, greyed); a topic deleted since counts as none.
   */
  topicId?: Id | null;
  /**
   * 小队背景 and 人定的 (R5-27, 2026-12-13, plans/squad-plan.md; the user: 只放进领队的角色卡): absent, none written. 人定的
   * is added to by the 领队 (desk_squad_update decided) and rewritten whole by the person or the 调度; every line is kept
   * (R6-21), the card carries the newest.
   */
  background?: string;
  decided?: SquadDecided[];
}

export interface SquadMemberRecord {
  squad: Id;
  mode: SquadMode;
  /** When the person last changed its 档 (R4-14). */
  modeAt?: string;
  /** Which piece of work, as its 领队 named it (e.g. 「R3-4 · 小队方案」): the one it is on. */
  item: string | null;
  since: string;
  /** The pieces of work so far (R3-25), the last one `item`; absent: from before, only `item`. */
  items?: SquadItem[];
  /** Named with messages that wait for its turn to end: it is on them from then. */
  next?: string[];
  /** 队员角色预设 (R5-27): what kind of work its 领队 gave it; absent, none named (its card has no such line). */
  preset?: MemberRole;
}

/** The 事项 a 队员 had, oldest first. */
export const itemsOf = (m: Pick<SquadMemberRecord, "item" | "items" | "since">): SquadItem[] => m.items ?? (m.item ? [{ item: m.item, since: m.since }] : []);

/** Its last handoff_submit (kv, per session): in which turn, and whether it was stuck. */
export interface SquadHandoff {
  at: string;
  stuck: boolean;
  turn: Id | null;
  /** Where it is stuck, its first words (R4-14). */
  text?: string;
}
export const SQUAD_HANDOFF_KEY = "desk-handoff:";

/** A session's last turn as written to the reports (for _amo/squads.json). */
export interface SquadLastTurn {
  at: string;
  turn: number;
  state: string;
}

function readJson<T>(store: Store, key: string, fallback: T): T {
  try {
    const raw = store.getKv(key)?.value;
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export const deskOn = (store: Store): boolean => readJson<unknown[]>(store, EXPERIMENTAL_FEATURES_KEY, []).includes("desk");
export const readSquads = (store: Store): SquadRecord[] => readJson<SquadRecord[]>(store, SQUADS_KEY, []);
export function writeSquads(store: Store, list: SquadRecord[]): void {
  store.setKv(SQUADS_KEY, JSON.stringify(list));
}
export const readMembers = (store: Store): Record<Id, SquadMemberRecord> => readJson<Record<Id, SquadMemberRecord>>(store, SQUAD_MEMBERS_KEY, {});
export function writeMembers(store: Store, map: Record<Id, SquadMemberRecord>): void {
  store.setKv(SQUAD_MEMBERS_KEY, JSON.stringify(map));
}
export const readLast = (store: Store): Record<Id, SquadLastTurn> => readJson<Record<Id, SquadLastTurn>>(store, SQUAD_LAST_KEY, {});

/** The live 小队 a session leads. */
export const squadLedBy = (store: Store, sessionId: Id): SquadRecord | null => readSquads(store).find((s) => !s.endedAt && s.leadSessionId === sessionId) ?? null;

/**
 * 领队 about to start (R5-6, 2026-12-09), by their 小队's id, as they will be: a Codex thread is given its card, and a DSH
 * process lists its tools, before the session exists. Gone once it does — the 小队 is on record then, and a 队员 started in
 * it is not one. In memory: nothing to clean up after a Host that stopped meanwhile.
 */
export const startingLeads = new Map<Id, SquadRecord>();
export const startingLead = (s: { id?: Id; squadId?: Id }): SquadRecord | null => (!s.id && s.squadId ? startingLeads.get(s.squadId) : null) ?? null;

/**
 * Where a session stands in the 小队 while 工作台 is on: 领队 of one, 队员 of one (DISPATCH_SQUAD: the 调度's), or
 * neither. A 队员 of an archived 小队 is in none.
 */
export function squadPlace(store: Store, sessionId: Id): { role: "lead"; squad: SquadRecord } | { role: "member"; squad: SquadRecord | null; member: SquadMemberRecord } | null {
  if (!deskOn(store)) return null;
  const led = squadLedBy(store, sessionId);
  if (led) return { role: "lead", squad: led };
  const member = readMembers(store)[sessionId];
  if (!member) return null;
  if (member.squad === DISPATCH_SQUAD) return { role: "member", squad: null, member };
  const squad = readSquads(store).find((s) => s.id === member.squad && !s.endedAt);
  return squad ? { role: "member", squad, member } : null;
}

/**
 * The topic a session's 小队 is in (R5-10): its 领队's and 队员's, to read (topics group, role card). null: in no 小队,
 * the 小队 in no topic, or that topic archived or gone. It never makes the session the topic's 主控.
 */
export function squadTopicOf(store: Store, sessionId: Id | null | undefined): Topic | null {
  const squad = sessionId ? squadPlace(store, sessionId)?.squad : null;
  const topic = squad?.topicId ? store.getTopic(squad.topicId) : undefined;
  return topic && !topic.archivedAt ? topic : null;
}

/**
 * What the person typed in a message, as stored (R3-4 第二批 a), or null when it is not theirs (whoSaid): another
 * session's, a report, mail, a 传话, Studio's own 自动继续. A row from before `by` counts as theirs.
 */
export function personTyped(item: SessionItem): string | null {
  if (item.type !== "user" || whoSaid(item) === "other") return null;
  // What Studio added to it (a role card's change, 背景更新…) is not theirs.
  const text = splitRoleUpdate(item.text).text.trim();
  return text || null;
}

/**
 * Whether the person's own words are in what the session is on now (R4-14): among the messages that came together with the
 * newest one — since the last turn that had ended by then, so what they typed into a running turn counts, and a turn with
 * no message (a command ended) goes with the one before. Its first message is its starter's.
 */
function personInTurn(store: Store, sessionId: Id): boolean {
  const reached = store.findItems(sessionId, "user", {}, { newest: true, limit: 20 }).flatMap((u) => (u.type === "user" && !u.delivery ? [u] : []));
  // `newest` gives the newest first; by time all the same, a held one keeps its place from when it was queued.
  const at = reached.reduce((t, u) => (u.createdAt > t ? u.createdAt : t), "");
  // Codex tells a turn's end in whole seconds: what came within that second was still of that turn.
  const since = store
    .findItems(sessionId, "turn", {}, { newest: true, limit: 10 })
    .reduce((t, x) => (x.type === "turn" && x.endedAt && x.endedAt <= at && x.endedAt > t ? x.endedAt : t), "")
    .replace(".000Z", ".999Z");
  const first = store.findItems(sessionId, "user", {}, { limit: 1 })[0]?.id;
  return reached.some((u) => (u.createdAt === at || u.createdAt >= since) && u.id !== first && personTyped(u) !== null);
}

/**
 * 自动 asks its 领队 first (R4-14, 2026-12-08, the user: 队员的档位…直接切换它让它生效): what a 队员 on 自动 is told when it asks
 * the person — by decision_request, AskUserQuestion, request_user_input — or null when it may: another 档, the person is
 * talking to it themselves, or there is no 领队 to ask. Read as it asks, so a 档 changed during its turn counts at once.
 * Approvals, plan reviews, MCP forms and a 协作's 闸门 are not questions of this kind.
 */
export function asksLeadFirst(store: Store, sessionId: Id): string | null {
  const place = squadPlace(store, sessionId);
  if (place?.role !== "member" || place.member.mode !== "auto") return null;
  const leadId = place.squad?.leadSessionId ?? store.getSession(sessionId)?.startedBy ?? null;
  const lead = leadId ? store.getSession(leadId) : undefined;
  if (!lead || lead.archivedAt || personInTurn(store, sessionId)) return null;
  return `你是自动档的队员，这个问题没有给人看。先用 mailbox_send 问${place.squad ? "领队" : "调度"}（toSessionId: ${lead.id}）：它能定就定，定不了的由它去问人，再告诉你。`;
}

/** Its 档 went from 自动 to another during the turn it is in, and it writes to its 领队: that it may ask the person now. */
export function askPersonNow(store: Store, sessionId: Id, to: Id | null): string | null {
  const place = squadPlace(store, sessionId);
  if (place?.role !== "member" || !place.squad || place.squad.leadSessionId !== to || place.member.mode === "auto" || !place.member.modeAt) return null;
  const [turn] = store.findItems(sessionId, "turn", {}, { newest: true, limit: 1 });
  if (turn?.type !== "turn" || turn.endedAt || turn.startedAt > place.member.modeAt) return null;
  return `人刚把你的档位改成了${SQUAD_MODE_LABEL[place.member.mode]}：要人拍板的事，现在直接用 decision_request 问人。`;
}

/** Which 小队 a session asks from (A4, DecisionRequest.squad): its name and 哪件事 (a 队员's item, else its task's title). */
export function squadTag(store: Store, sessionId: Id): DecisionSquad | null {
  const place = squadPlace(store, sessionId);
  if (!place) return null;
  const s = store.getSession(sessionId);
  const task = s?.taskId ? store.getTask(s.taskId)?.title.split("\n")[0] ?? null : null;
  if (place.role === "lead") return { id: place.squad.id, name: place.squad.name, item: task, role: "领队" };
  return { id: place.squad?.id ?? DISPATCH_SQUAD, name: place.squad?.name ?? "调度", item: place.member.item ?? task, role: "队员" };
}

/** The live 小队 whose 队员 a session is, and that 小队's 领队 — for what a 领队 may do to its own 队员 (archive them). */
export function memberOfLead(store: Store, sessionId: Id, leadId: Id): boolean {
  const led = squadLedBy(store, leadId);
  return !!led && deskOn(store) && readMembers(store)[sessionId]?.squad === led.id;
}

/**
 * What each 档 means to a 队员, before what its template adds. When it wakes its 领队 is not the 档's (the user 12-04, R3-4
 * 第二批 b: 自动 woke the 领队 every turn, too often): at a handoff or when stuck by default, each turn only when started
 * with report: each — its first message says which (sessions/service.ts).
 */
export const MODE_DUTY: Record<SquadMode, string> = {
  manual: "人会直接在这个会话里和你一起推进，细节听人的，不用每件事都去问领队。做完用 handoff_submit 交接（做了什么、怎么验证的、还剩什么），领队这时才会收到；卡住了也用 handoff_submit，带 stuck: true 写清卡在哪。",
  semi: "要人拍板的事用 decision_request 直接问人，不经过领队。做完用 handoff_submit 交接（做了什么、怎么验证的、还剩什么），领队这时才会收到；卡住了也用 handoff_submit，带 stuck: true 写清卡在哪。出错停下、碰到额度上限时 Studio 会自己告诉领队。",
  auto: "有问题先用 mailbox_send 问领队，不直接问人：超出领队交代的范围的，由领队去问人（这时用 decision_request 会被挡回来；人自己在这个会话里跟你说话的那一轮除外，可以直接问）。做完用 handoff_submit 交接（做了什么、怎么验证的、还剩什么）；卡住了也用 handoff_submit，带 stuck: true 写清卡在哪。出错停下、碰到额度上限时 Studio 会自己告诉领队。",
};

const LEAD_DUTY =
  "你管这个方向的活：收需求，找空闲的目录或 worktree（git worktree list、_amo/sessions.json），派给队员，记录。具体的活交给队员做，不要自己全做。队员是你用 desk_session_start 开的会话（用 session_start、desk_task_create 开的也算）。desk_session_start 不填 taskId：队员归你的小队，不用任务；活在别的目录（worktree、值守目录）时，workspace 填那个目录登记的项目。开的时候用 mode 定档 —— manual 手动（人直接和队员聊，队员交接或卡住时才叫醒你）、semi 半自动（要拍板时队员直接问人，交接或卡住时才叫醒你）、auto 自动（队员有问题找你，不直接问人）；档位由人提需求时说，你可以给建议。三档都只在队员交接、卡住（出错、碰到额度上限也算）时叫醒你；要它每一轮都叫醒你，开的时候带 report: each。item 写这是哪件事（如「R5-3 · 一句话」），人问到时一眼看得出；给已有的队员派下一件活时，desk_message、session_send 也带上 item。role 选队员的角色：execute 执行、review 审查、verify 复验、investigate 调查（各有一张固定的短卡进它的角色卡），再在第一段话里交代这件事和它要的背景（队员看不到小队背景）；给已有的队员换一种活时 desk_message 也带 role。人可以在小队页改队员的档位，以 _amo/squads.json 为准。";

/**
 * 领队沟通规矩 (R5-27, 2026-12-13, plans/squad-plan.md; the user confirmed all 11): the AMO 基础 小队's 领队 answered the
 * person from its own queue, behind its 队员's reports, in its own words, with process for status, and re-ran 验证 itself
 * — which filled its context. 10 replaces that 「队长亲自重跑关键验证」.
 */
const LEAD_TALK = `和人说话的规矩（人定的，和别处说的不一样时以这里为准）：
1. 先答再做：第一段直接给答案或判断；要核实就说一句，在同一轮给结果，不单发「我先核对……」。
2. 人的消息和队员回报都在等时，先回人。
3. 用人的原词，不换成内部说法；内部编号等人用过之后再用。
4. 汇报状态只讲三件事：现在能用什么、还差什么、要人做什么；流程证据放链接。
5. 限定条件只说一次，放在最后一行。
6. 随口一问就在对话里答：人没要求，不出报告、不开队员、不发决策卡、不加编号。
7. 人说过的偏好和定位，原话用 desk_squad_update 的 decided 记进「人定的」；派活前和上下文压缩后先读小队背景，和它冲突时先问人。
8. 人默认会有、计划里没有的东西（比如 exe 是不是独立窗口），发现了就主动说。
9. 讨论收尾时先复述：这次定了什么、影响哪几件事、打算怎么派；人确认了再派。
10. 你不亲自跑验证（测试、构建、e2e、重跑队员的验收）：派 role: verify 的队员去跑。别处写着派活方自己复跑的，在小队里也照这条。
11. 队员的回报不需要你动作时，不回。`;

/** 队员角色预设 (R5-27; the user: 固定的短卡…复验卡要写明只回三样): the line of its card, after what it is on. */
export const MEMBER_ROLE_CARD: Record<MemberRole, string> = {
  execute: "照派活写的做完这件事：改、验证、按派活的要求提交。交接写清改了什么、怎么验证的（自动的、只看了的、没验的分开）、还剩什么。",
  review: "只看不改：审派给你的改动或方案，找错的、漏的、和规矩冲突的，按严重程度排，每条写位置和理由；没问题就说没问题，不顺手修。",
  verify: "照派活写的命令跑验证，不改代码、不修、不分析原因（派活要求的除外）。交接只回三样：跑了什么（命令原文）、关键数字（通过和失败的条数等）、过没过；没过附第一条失败的原文。",
  investigate: "查清派给你的问题，不改产品代码。交接写结论、依据（文件位置、命令输出、数字）、还没查清的；建议另列，标明是建议。",
};

/** 小队背景 and 人定的 in the 领队's card (R5-27); null: neither written. */
function backgroundPart(s: Pick<SquadRecord, "id" | "reports" | "background" | "decided">): string | null {
  const text = s.background?.trim();
  const decided = s.decided ?? [];
  if (!text && !decided.length) return null;
  const shown = decided.slice(-SQUAD_DECIDED_IN_CARD);
  // reports is <工作台>/_amo/reports/<id>: squads.json is beside reports/, at its right place after the folder moved too.
  const head = decided.length > shown.length ? `人定的（人的原话，共 ${decided.length} 条，这里是最近 ${shown.length} 条；前面的在 ${join(s.reports, "..", "..", "squads.json")} 里这个小队（${s.id}）的 decided）：` : "人定的（人的原话）：";
  return [
    "小队背景：",
    text || "（还没写）",
    ...(shown.length ? [head, ...shown.map((d) => `- ${d.at.slice(5, 10)} ${d.text}`)] : []),
  ].join("\n");
}

/** Asking the person (R4-14, 2026-12-08, plans/done/lead-talk.md; the user: 「多次重复说xxxx等3个问题再等你」). */
const LEAD_ASKS =
  "要人拍板的事用 decision_request 问，一件事一张：item 写哪件事，options 写选项，recommend 写你建议的那个，background 写一两句背景。卡片钉在人和你对话的输入框上面，人没答之前一直在。所以不要把问题只写在回复里，也不要在别的回复里再催、再数一遍还有几个在等。人在对话里直接答了，用 withdraw 撤掉那张；情况变了用 edit 改。手动、半自动的队员直接问人的问题也显示在那里，人的回答直接回给队员，不用你转述、也不叫醒你；问了什么、答了什么在回报的 asked、answered 行。自动档的队员来问你、你定不了的，由你发卡片问人，答了再转给它。";

/** What the person is told without asking (R4-14 第 3 步). */
const LEAD_TELLS =
  "队员的消息引起的那几轮，你的回复不在人和你的聊天里，在「小队动态」里，人默认不看。人必须知道的用 desk_tell 说：做完了可以看、可以验的，影响到人的问题，要人动手的。写结论，几句话。同一件事用同一个编号，情况变了再发一次就是改原来那张。平常的进度不用发，人回来时 Studio 会列出做完了哪些。人正在和你说话的那一轮，直接回复就行，不用再发卡片。";

/**
 * The head of the role card of a 执行 session in a 小队 (R3-15, 12-04): 「你在 AMO Studio 里的角色：执行」 and its duty
 * (ask the person with decision_request…) had a 领队 read itself as 执行 above 「你是领队」, and told an 自动 队员 the
 * opposite of its 档. Each points to the 小队 part, which says the rest.
 */
export const SQUAD_ROLE: Record<"lead" | "member", { name: string; duty: string }> = {
  lead: { name: "小队领队", duty: "你是小队的领队：收需求、派活给队员、记录，具体的活交给队员做。能用的工具、队员怎么回报、什么时候叫醒你，照下面「小队」那一节。需要人拍板用 decision_request；人让你记进度时用 task_note_add。" },
  member: { name: "小队队员", duty: "你是小队的队员：专注做好派给你的这件事。有问题找谁、怎么交接，照下面「小队」那一节和你的档位做，和别处说的不一样时以那一节为准。不要去改别的任务的内容。" },
};

/**
 * R3-16 (the 领队 took C, 12-04): a Claude session's instructions are made before it joins (startPeer starts it, then
 * desk marks it), so their head can still say 执行 — and the 任务主控 when it is the first session of a new task (its
 * startedBy not set yet). The 小队 part says those do not count. Starting it marked is for when the start changes anyway.
 */
const MEMBER_FIRST = "角色卡开头写的「执行」，或者说你是这个任务的「任务主控」的那段，都不算：你是小队队员，照这一节做。";

/**
 * What a 队员 that is its task's 主控 by the routing (a 手动 队员, forPerson, first in a new task) is told instead of the
 * 任务主控's card (R3-16): only that, its duty being its 小队 part's. The routing is as before.
 */
export const MEMBER_TASK_LEAD = "这个任务里别的执行会话的结果、别的任务给这个任务的来信，会先交到你这里（按路由你是这个任务的任务主控）；你要做的照下面小队那一节。";

/** The 小队 part of a session's role card; null: not in one. */
export function squadCard(store: Store, sessionId: Id): string | null {
  const place = squadPlace(store, sessionId);
  if (!place) return null;
  return place.role === "lead" ? leadCard(place.squad) : memberCard(store, place.squad, place.member);
}

/** A 领队's part (also the head of its first message, written before the session exists). */
export function leadCard(s: SquadRecord): string {
  const background = backgroundPart(s);
  const has = DESK_CAPABILITIES.filter((c) => s.grants.includes(c));
  const lacks = DESK_CAPABILITIES.filter((c) => !s.grants.includes(c));
  const lines = [
    `## 小队「${s.name}」：你是领队`,
    "",
    ...(background ? [background, ""] : []),
    LEAD_DUTY,
    "",
    LEAD_ASKS,
    "",
    LEAD_TELLS,
    "",
    LEAD_TALK,
    "",
    `- 你能用的派活工具：${has.length ? has.map((c) => `${DESK_CAPABILITY_LABEL[c]}（desk_${c}）`).join("、") : "还没有"}${lacks.length ? `；没有 ${lacks.map((c) => DESK_CAPABILITY_LABEL[c]).join("、")}：要用时请调度补，或者人在工作台的小队面板里勾上` : ""}`,
    `- 队员默认的档：${SQUAD_MODE_LABEL[s.mode]}（${s.mode}）`,
    ...(s.area ? [`- 你们在工作台里的区域（记录写这里）：${s.area}`] : []),
    `- 回报：你的队员每一轮结束，Studio 都往 ${s.reports} 里当天的 .jsonl 写一行（不经过模型，不一定叫醒你）；交接、卡住、能力的改动也在里面。先看 _amo/squads.json 里各队员最后一轮的时间和状态，要细节再读那一天的文件。`,
    `- 模板：${s.template}（改模板找调度；改了你的角色卡跟着变）`,
  ];
  if (s.leadText.trim()) lines.push("", s.leadText.trim());
  return lines.join("\n");
}

/** A 队员's part (`squad` null: the 调度's). */
export function memberCard(store: Store, squad: SquadRecord | null, member: Pick<SquadMemberRecord, "mode" | "item" | "preset">): string {
  const leadId = squad?.leadSessionId ?? null;
  const leadTitle = leadId ? (store.getSession(leadId)?.title || "领队").split("\n")[0] : null;
  const lines = [
    squad ? `## 小队「${squad.name}」：你是队员（档位：${SQUAD_MODE_LABEL[member.mode]}）` : `## 你是调度派出去的队员（档位：${SQUAD_MODE_LABEL[member.mode]}）`,
    "",
    MEMBER_FIRST,
    squad ? `领队是会话「${leadTitle}」（${leadId}）。${member.item ? `这件事：${member.item}。` : ""}` : `派你的是调度（工作台主控），下面说的「领队」就是它。${member.item ? `这件事：${member.item}。` : ""}`,
    member.preset ? `你这件事的角色：${MEMBER_ROLE_LABEL[member.preset]}。${MEMBER_ROLE_CARD[member.preset]}` : "",
    MODE_DUTY[member.mode],
    "不要改工作台（调度和领队的文件夹）里的东西，除非派活时写明了要你改哪个文件。",
  ].filter(Boolean);
  const extra = squad?.memberText[member.mode]?.trim();
  if (extra) lines.push("", extra);
  return lines.join("\n");
}

/**
 * What the card's 小队 part is now, short (core/role.ts's stamp: told again when it changes). Without the 事项 (R3-25): the
 * message that gives a 队员 its next one says so itself, and the whole card need not come with it. Nor does a 改名 (R4-6)
 * send every 队员 its card again; the 领队 is told its 小队's new name.
 */
export function squadStamp(store: Store, sessionId: Id): string {
  const place = squadPlace(store, sessionId);
  const card = place?.role === "member" ? memberCard(store, place.squad && { ...place.squad, name: place.squad.firstName ?? place.squad.name }, { ...place.member, item: null }) : place ? leadCard(place.squad) : null;
  return card ? createHash("sha1").update(card).digest("hex").slice(0, 16) : "";
}
