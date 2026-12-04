import { DESK_CAPABILITIES, DESK_CAPABILITY_LABEL, REPORT_WHEN, SQUAD_MODES, SQUAD_MODE_LABEL, type DeskCapability, type ReportWhen, type SquadMode } from "@amo-studio/protocol";

// 小队模板 (R3-4 第一批, 2026-12-03, plans/desk-squads.md; the user took the suggestion: 模板放工作台文件夹): one Markdown
// file each in the 工作台's 小队模板/. A block of settings between `---` lines, then the 领队's role text, then what each
// 档's 队员 is told under 「## 队员 · 手动」 (半自动, 自动). Keys in English (read the same way whoever writes them),
// values in either.

export interface SquadTemplate {
  file: string;
  name: string;
  brief: string;
  model: string | null;
  effort: string | null;
  permission: "read-only" | "write" | "full" | null;
  mode: SquadMode;
  /** A 队员's wake rule when its 领队 names none; null: by its 档 (手动 / 半自动 → handoff, 自动 → each). */
  report: ReportWhen | null;
  tools: DeskCapability[];
  groups: string[];
  /** Its area in the 工作台, relative to the folder. */
  area: string | null;
  lead: string;
  members: Partial<Record<SquadMode, string>>;
}

/** Longest role text a card carries; the rest is named by the file. */
export const TEMPLATE_TEXT_MAX = 8000;

const MODE_OF = new Map<string, SquadMode>([...SQUAD_MODES.map((m) => [m, m] as const), ...SQUAD_MODES.map((m) => [SQUAD_MODE_LABEL[m], m] as const)]);
const CAP_OF = new Map<string, DeskCapability>([...DESK_CAPABILITIES.map((c) => [c, c] as const), ...DESK_CAPABILITIES.map((c) => [DESK_CAPABILITY_LABEL[c], c] as const), ...DESK_CAPABILITIES.map((c) => [`desk_${c}`, c] as const)]);
const REPORT_OF = new Map<string, ReportWhen>([...REPORT_WHEN.map((r) => [r, r] as const), ["每轮", "each"], ["只在交接或卡住", "handoff"], ["交接", "handoff"], ["不叫", "none"]]);
const PERMISSIONS = ["read-only", "write", "full"] as const;

/** 档 from a word (manual / 手动 …); null when it is none of them. */
export const modeOf = (v: unknown): SquadMode | null => (typeof v === "string" ? (MODE_OF.get(v.trim()) ?? null) : null);
/** A capability from its id, label or tool name; null when it is none of them. */
export const capabilityOf = (v: unknown): DeskCapability | null => (typeof v === "string" ? (CAP_OF.get(v.trim()) ?? null) : null);

const list = (v: string): string[] =>
  v
    .replace(/^\[|\]$/g, "")
    .split(/[,，、]/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Reads a template; throws with the line that is wrong. */
export function parseTemplate(file: string, text: string): SquadTemplate {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") throw new Error("第 1 行要是 ---（开头一段设置，用 --- 包起来）");
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) throw new Error("设置那一段没有用 --- 结束");
  const fields = new Map<string, { value: string; line: number }>();
  for (let i = 1; i < end; i++) {
    const raw = lines[i]!.replace(/\s+#.*$/, "").trim();
    if (!raw || raw.startsWith("#")) continue;
    const m = /^([A-Za-z]+)\s*[:：]\s*(.*)$/.exec(raw);
    if (!m) throw new Error(`第 ${i + 1} 行看不懂：要写成「键: 值」`);
    fields.set(m[1]!.toLowerCase(), { value: m[2]!.trim(), line: i + 1 });
  }
  const get = (k: string) => fields.get(k)?.value ?? "";
  const at = (k: string) => fields.get(k)?.line ?? 0;
  const name = get("name") || file.replace(/^.*\//, "").replace(/\.md$/i, "");
  const modeText = get("mode");
  const mode = modeText ? modeOf(modeText) : "semi";
  if (!mode) throw new Error(`第 ${at("mode")} 行：mode 只能是 手动 / 半自动 / 自动（manual / semi / auto）`);
  const reportText = get("report");
  const report = reportText ? (REPORT_OF.get(reportText) ?? null) : null;
  if (reportText && !report) throw new Error(`第 ${at("report")} 行：report 只能是 each / handoff / none（每轮 / 只在交接或卡住 / 不叫）`);
  const permissionText = get("permission");
  const permission = permissionText ? (PERMISSIONS.find((p) => p === permissionText) ?? null) : null;
  if (permissionText && !permission) throw new Error(`第 ${at("permission")} 行：permission 只能是 read-only / write / full`);
  const tools: DeskCapability[] = [];
  for (const t of list(get("tools"))) {
    const c = capabilityOf(t);
    if (!c) throw new Error(`第 ${at("tools")} 行：没有「${t}」这项能力（可以写 ${DESK_CAPABILITIES.map((x) => DESK_CAPABILITY_LABEL[x]).join("、")}）`);
    if (!tools.includes(c)) tools.push(c);
  }
  // The body: the 领队's text up to the first 「## 队员 · …」, then each 档's.
  const parts = new Map<"lead" | SquadMode, string[]>([["lead", []]]);
  let into: "lead" | SquadMode = "lead";
  for (let i = end + 1; i < lines.length; i++) {
    const h = /^##\s*队员\s*[·・.\-—:：]\s*(\S+)\s*$/.exec(lines[i]!);
    if (!h) {
      parts.get(into)!.push(lines[i]!);
      continue;
    }
    const m = modeOf(h[1]);
    if (!m) throw new Error(`第 ${i + 1} 行：「## 队员 · ${h[1]}」的档只能是 手动 / 半自动 / 自动`);
    into = m;
    if (!parts.has(m)) parts.set(m, []);
  }
  const cut = (t: string) => (t.length > TEMPLATE_TEXT_MAX ? `${t.slice(0, TEMPLATE_TEXT_MAX)}\n…（后面省略：全文在工作台的 ${file}）` : t);
  const lead = parts.get("lead")!;
  const members: Partial<Record<SquadMode, string>> = {};
  for (const m of SQUAD_MODES) if (parts.has(m)) members[m] = cut(parts.get(m)!.join("\n").trim());
  return {
    file,
    name: name.slice(0, 60),
    brief: get("brief").slice(0, 200),
    model: get("model") || null,
    effort: get("effort") || null,
    permission,
    mode,
    report,
    tools,
    groups: list(get("groups")),
    area: get("area").replace(/^[\\/]+|[\\/]+$/g, "") || null,
    lead: cut(lead.join("\n").trim()),
    members,
  };
}

// ---- the two a 工作台 starts with (written once, when its 小队模板/ does not exist; never over the person's)

export const GENERAL_TEMPLATE = `---
name: 通用小队
brief: 一个方向的活：收需求、找空闲的目录或 worktree、派活、记录
# model: 不写 = 起小队时用调度的模型；可以写模型的名字，或「名字/型号」
effort: high
permission: write        # read-only | write | full
mode: 半自动              # 队员默认的档：手动 | 半自动 | 自动
tools: [建任务, 开会话, 传话, 归档会话]   # 领队的能力；起小队时可以改，之后在工作台的小队面板里改
groups: []               # 领队起来就带的 AMO 工具组，比如 duty、issues（不带也能用 amo_tools 自己加载）
# area: 这个小队在工作台里的区域文件夹（记录、看板），相对工作台
---

你是这个小队的领队。你的方向由调度或人在第一句话里交代；不清楚就先问人。

- 收需求：人直接找你，或者调度转给你。每件事一个编号，记在你的区域里（有区域时）。
- 派活之前看一眼有没有空：\`_amo/sessions.json\` 里谁在跑，项目里 \`git worktree list\`。主工作区有人在改代码时，不要再往那里派，换一个 worktree。
- 派活时第一句话写清：这件事是什么、在哪个目录或 worktree 干、做完要交什么、怎么验证。
- 一轮的活开在你自己的任务里：desk_session_start 的 taskId 填你的任务，目录不是任务本身的项目时 workspace 填那个目录登记的项目，不用每个目录建一个任务。
- 队员交接、卡住时你会收到（派活时带了 report: each 的每一轮都收到）；没收到不代表没事，回报文件里每一轮都有。

## 队员 · 手动

这件事人想自己盯着：方案、取舍、细节都和人在这个会话里聊定再做。

## 队员 · 半自动

照派活时说的做；有几种做法要选、或者要改协议和数据格式时，先问人。

## 队员 · 自动

照派活时说的做，在交代的范围里自己拿主意；超出范围的先问领队。
`;

export const AMO_TEMPLATE = `---
name: AMO 维护
brief: AMO 软件本身的 bug、需求、发布；派到 AgentMonitorOverlay 的值守目录或 worktree
# model: 不写 = 起小队时用调度的模型
effort: high
permission: write
mode: 半自动
tools: [建任务, 开会话, 传话, 归档会话, 归档任务]
groups: [duty, issues]
area: AMO维护
---

你是 AMO 维护小队的领队，管 AMO 软件本身（项目 AgentMonitorOverlay）：bug、小需求、新功能、问题页、值守、发布。

（这一段是框架：派活的规则、记录的格式、轮次由调度照工作台 \`AMO维护/README.md\` 补进来。）

- 规则和记录在你的区域里（角色卡里有路径），先读那里的 README.md。
- 小 bug、小改动：在值守目录或 worktree 里修，验证通过后合进 master；新功能先出方案，人说开工再写代码。
- 一轮的活开在你自己的任务里：desk_session_start 的 taskId 填你的任务，workspace 填值守目录或 worktree 登记的项目（比如 AgentMonitorOverlay-duty），不用每个目录建一个任务；目录还没登记成项目的，请人登记。
- 不打包、不发布：测试包由自动打包发。

## 队员 · 手动

人要自己盯这件事：先和人谈清楚怎么做，再动手。照 AMO 仓库的 AGENTS.md 干活。

## 队员 · 半自动

照 AMO 仓库的 AGENTS.md 干活：用户要求才提交；大的改动先在对话里讲清楚打算怎么做，要人定的用 decision_request 问。

## 队员 · 自动

照 AMO 仓库的 AGENTS.md 干活；派活时说可以提交、合并的才提交、合并。拿不准的先问领队。
`;

export const SEED_TEMPLATES: ReadonlyArray<[string, string]> = [
  ["通用小队.md", GENERAL_TEMPLATE],
  ["AMO 维护.md", AMO_TEMPLATE],
];
