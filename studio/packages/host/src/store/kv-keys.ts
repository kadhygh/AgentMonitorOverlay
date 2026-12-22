// Every key the Host keeps in the kv table (2026-11-04, 架构整理第 6 步: about 60 keys had no list, and the ones
// per session were never deleted with the session). The features keep their own constants; kv-keys.test.ts reads the
// Host's sources and fails when a key is used that is not here, or listed here and no longer used.
//
// scope: what one value belongs to. "global": one value for the Host. "session" / "task" / "workspace": the key is
// the prefix + that id, and Store.purge deletes it with what it belongs to. "folder" / "token": the prefix + a folder
// path or an MCP token (the token's key goes with its session, see Store.purge). "outside": the prefix + the id of a
// Claude session started outside Studio (接续已有会话, 2026-11-05). "service": the prefix + a 工作台服务's name.

export type KvScope = "global" | "session" | "task" | "workspace" | "folder" | "token" | "outside" | "service";

export interface KvKey {
  /** The whole key, or for a scope other than global the prefix the id is appended to. */
  key: string;
  scope: KvScope;
  /** Where it is read and written (under packages/host/src). */
  owner: string;
  what: string;
}

export const KV_KEYS: readonly KvKey[] = [
  // Settings (设置)
  { key: "settings:presets", scope: "global", owner: "core/shared.ts", what: "常用预设" },
  { key: "settings:disabled-features", scope: "global", owner: "core/shared.ts", what: "设置 → 功能：关掉的功能" },
  { key: "settings:experimental-features", scope: "global", owner: "core/shared.ts", what: "设置 → 功能：打开的实验功能" },
  { key: "settings:team-auto-send", scope: "global", owner: "core/shared.ts", what: "中转：会话发的问题不等「发送」直接发" },
  { key: "settings:agent-shell-help", scope: "global", owner: "runtime/agent-env.ts", what: "设置 → 功能 → 命令行适配：关掉时为 0（默认开）" },
  { key: "settings:quota-display", scope: "global", owner: "core/shared.ts", what: "设置 → 额度：各账号的额度显示在哪" },
  { key: "settings:quick-models", scope: "global", owner: "core/shared.ts", what: "设置 → 模型 → 快速选择" },
  { key: "settings:subsession-notes", scope: "global", owner: "core/shared.ts", what: "设置 → 子会话：人写的模型用法" },
  { key: "settings:project-groups", scope: "global", owner: "core/shared.ts", what: "左栏的项目分组" },
  { key: "settings:topic-groups", scope: "global", owner: "core/shared.ts", what: "左栏的专题分组" },
  { key: "settings:show-board", scope: "global", owner: "core/shared.ts", what: "设置 → 任务：显示看板页签（\"0\" 是关）" },
  { key: "settings:nav-sections", scope: "global", owner: "core/shared.ts", what: "左栏专题、小队、项目三块的顺序（R5-10，JSON 列表；设置 → 任务 → 左栏）" },
  { key: "settings:quick-filters", scope: "global", owner: "core/shared.ts", what: "任务列表的快捷标签" },
  { key: "settings:nav-pins", scope: "global", owner: "core/shared.ts", what: "左栏置顶的项目、任务、小队和会话，按显示顺序" },
  { key: "settings:pinned-tasks", scope: "global", owner: "core/shared.ts", what: "任务列表里钉住的任务" },
  { key: "settings:attention", scope: "global", owner: "core/shared.ts", what: "关注（R6-37）：任务或小队会话的追踪 / 我也关心 / 不打扰" },
  { key: "settings:auto-title", scope: "global", owner: "core/shared.ts", what: "设置 → 任务 → 自动命名" },
  { key: "settings:common-workspace", scope: "global", owner: "core/shared.ts", what: "结构 v2 以前的公共空间（只在迁移时读）" },
  { key: "settings:model-prefs", scope: "global", owner: "core/model-prefs.ts", what: "各模型上次选的选项" },
  { key: "settings:auto-compact-tokens", scope: "global", owner: "runtime/compact.ts", what: "自动压缩点" },
  { key: "settings:auto-compact-profiles", scope: "global", owner: "runtime/compact.ts", what: "按模型的自动压缩点" },
  { key: "settings:claude-accounts", scope: "global", owner: "runtime/claude/accounts.ts", what: "Claude 账号" },
  { key: "settings:claude-login", scope: "global", owner: "runtime/claude/claude-login.ts", what: "Claude 的登录方式" },
  { key: "settings:dsh-path", scope: "global", owner: "runtime/dsh/install.ts", what: "DSH 源码克隆的位置" },
  { key: "settings:dsh-desktop-path", scope: "global", owner: "runtime/dsh/install.ts", what: "DSH 桌面版的位置" },
  { key: "settings:dsh-source", scope: "global", owner: "runtime/dsh/install.ts", what: "DSH 用桌面版还是克隆" },
  { key: "settings:dsh-auth", scope: "global", owner: "runtime/dsh/install.ts", what: "DSH 用账号还是 API Key" },
  { key: "settings:agy-models", scope: "global", owner: "runtime/agy/install.ts", what: "Antigravity 里除 Gemini 外人打开的型号" },
  { key: "settings:scratchpad-shortcut", scope: "global", owner: "features/scratchpad/service.ts", what: "便签窗口的全局快捷键" },
  { key: "settings:scratchpad-safe-newlines", scope: "global", owner: "features/scratchpad/service.ts", what: "便签「复制」是否合并换行" },
  { key: "chat.settings", scope: "global", owner: "runtime/chat-settings.ts", what: "设置 → 界面：对话的设置（会话开始时 runtime 读）" },
  { key: "modelChannels", scope: "global", owner: "runtime/channels.ts", what: "模型渠道" },
  { key: "hiddenProfiles", scope: "global", owner: "runtime/channels.ts", what: "藏起来的模型" },
  { key: "prompt-templates", scope: "global", owner: "features/prompttemplates/service.ts", what: "提示词模板" },
  { key: "mcp:servers", scope: "global", owner: "features/mcp/service.ts", what: "Studio 自己的 MCP 服务器" },
  { key: "mcp:global", scope: "global", owner: "features/mcp/service.ts", what: "MCP 服务器默认开关" },
  { key: "mcp:status", scope: "global", owner: "features/mcp/service.ts", what: "MCP 服务器上次的状态" },
  // State the Host keeps
  { key: "scratchpad", scope: "global", owner: "core/shared.ts", what: "便签第 2 阶段的纯文本（只在没有 scratchpad:doc 时读）" },
  { key: "scratchpad:doc", scope: "global", owner: "features/scratchpad/service.ts", what: "便签的文档" },
  { key: "scheduler:task", scope: "global", owner: "core/shared.ts", what: "调度任务的 id" },
  { key: "dsh:check", scope: "global", owner: "runtime/dsh/install.ts", what: "DSH 上次「检查」的结果" },
  { key: "dsh:config-options", scope: "global", owner: "runtime/dsh/install.ts", what: "DSH 上次给的模型和选项（API Key）" },
  { key: "dsh:config-options:account", scope: "global", owner: "runtime/dsh/install.ts", what: "同上，用桌面版账号时" },
  { key: "claude.models", scope: "global", owner: "runtime/claude/claude-runtime.ts", what: "Claude Code 上次报的型号，按渠道和登录分（问不到时用它，不退回别名列表，R6-41）" },
  { key: "agy:check", scope: "global", owner: "runtime/agy/install.ts", what: "Antigravity 上次「检查」的结果" },
  { key: "agy:config-options", scope: "global", owner: "runtime/agy/install.ts", what: "agy 上次给的型号、思考强度和模式" },
  { key: "agy:tier", scope: "global", owner: "runtime/agy/install.ts", what: "agy 在 _meta.antigravity 里报的套餐名（设置页显示）" },
  { key: "agy:quota", scope: "global", owner: "runtime/agy/install.ts", what: "Gemini 额度用完的时间和重置时间（左下角额度标满，到点清掉）" },
  { key: "agy:usage", scope: "global", owner: "runtime/agy/install.ts", what: "agy 自己的 /usage 上次读到的各窗口剩余和重置时间（左下角额度）；agy:check / agy:tier / agy:usage / agy:quota 是默认账号的，添加的 Gemini 账号是 <键>@<账号 id>（2026-12-01）" },
  { key: "settings:agy-accounts", scope: "global", owner: "runtime/agy/accounts.ts", what: "Gemini（agy）账号：添加的账号、正在用的、名字和邮箱（2026-12-01）" },
  { key: "agy:sign-in", scope: "global", owner: "runtime/agy/accounts.ts", what: "默认 Gemini 账号的登录状态（未知 / 已登录 / 没登录 / 用不了，agy 原话、验证链接）；添加的账号是 agy:sign-in@<账号 id>" },
  { key: "duty.items", scope: "global", owner: "features/duty/service.ts", what: "值守项" },
  { key: "duty.runs", scope: "global", owner: "features/duty/service.ts", what: "值守的运行记录" },
  { key: "duty.found", scope: "global", owner: "features/duty/service.ts", what: "值守检查上次找到的" },
  { key: "duty.sessions", scope: "global", owner: "features/duty/service.ts", what: "值守开的会话 → 值守项（留最近 300 个）" },
  { key: "issues.sessions", scope: "global", owner: "features/issues/service.ts", what: "问题页：每个问题最后写它的会话（留最近 300 个）" },
  { key: "sessions.inbox", scope: "global", owner: "features/sessions/inbox.ts", what: "收件箱里有待送消息的会话" },
  { key: "sessions.peer-queue", scope: "global", owner: "features/sessions/inbox.ts", what: "收件箱以前 session_send 的队列（启动时迁进收件箱，过一两个版本删）" },
  { key: "desk:folder", scope: "global", owner: "features/desk/service.ts", what: "工作台：人换过的文件夹（没有就是默认的 <数据目录>\\desk）" },
  { key: "desk:squads", scope: "global", owner: "core/squads.ts", what: "工作台的小队：领队、能力、模板的文字（R3-4）" },
  { key: "desk:squad-members", scope: "global", owner: "core/squads.ts", what: "工作台的小队：队员会话 → 小队、档位、哪件事" },
  { key: "desk:squad-last", scope: "global", owner: "core/squads.ts", what: "工作台的小队：各会话最后一轮的时间和状态（_amo/squads.json 用）" },
  { key: "desk:services-running", scope: "global", owner: "features/desk/services.ts", what: "工作台服务：正在跑的进程号和开始时间（Host 被强杀后，下次启动时停掉留下的）" },
  { key: "desk:service-ok:", scope: "service", owner: "features/desk/services.ts", what: "工作台服务：人批准过的，值是在哪个工作台文件夹里批准的" },
  { key: "desk:task", scope: "global", owner: "features/desk/service.ts", what: "工作台：工作台主控的任务 id" },
  { key: "whiteboard.on", scope: "global", owner: "features/whiteboard/service.ts", what: "开了白板的会话的 id" },
  { key: "teamrelay.sends", scope: "global", owner: "features/teamrelay/service.ts", what: "中转：会话要发的（等人确认、已发出）" },
  { key: "teamrelay.threads", scope: "global", owner: "features/teamrelay/service.ts", what: "中转：会话发出的中转会话" },
  // 协作 (2026-11-23)
  { key: "teamrelay.cowork.joined", scope: "global", owner: "features/teamrelay/cowork.ts", what: "协作：这台电脑拉进协作的会话（上次从服务读到的，带报的状态）" },
  { key: "teamrelay.cowork.handoffs", scope: "global", owner: "features/teamrelay/cowork.ts", what: "协作：中转客户端交过来、还没接手的子会话（转到我的会话）" },
  { key: "teamrelay.cowork.starts", scope: "global", owner: "features/teamrelay/cowork-start.ts", what: "拉起协作：AI 用 cowork_start 交的草稿，等人在「开启协作」窗口里开启或取消（每个会话一份）" },
  { key: "teamrelay.cowork.read", scope: "global", owner: "features/teamrelay/cowork.ts", what: "协作：每个 agent 的 cowork_read 读到哪（序号）" },
  { key: "teamrelay.cowork.tell", scope: "global", owner: "core/cowork.ts", what: "协作：人下一条消息要带给会话的话（被拉进协作、协作里有 N 条新的）" },
  { key: "teamrelay.cowork.cards", scope: "global", owner: "core/cowork.ts", what: "协作：每个会话在各协作里的角色和角色卡（amo_whoami 读）" },
  { key: "pending.told", scope: "global", owner: "features/pending/service.ts", what: "待我处理：每个主控会话已经被告诉过的几条（巡检只叫醒新的）" },
  // 远程
  { key: "remote.enabled", scope: "global", owner: "features/remote/service.ts", what: "远程为哪个账号打开（默认关闭）" },
  { key: "remote.pairs", scope: "global", owner: "features/remote/service.ts", what: "配对的设备" },
  { key: "remote.unpairs", scope: "global", owner: "features/remote/service.ts", what: "服务器还不知道的解除配对" },
  { key: "remote.grants", scope: "global", owner: "features/remote/grants.ts", what: "授权给别的设备的任务" },
  { key: "remote.allowed", scope: "global", owner: "features/remote/grants.ts", what: "授权：允许的设备" },
  { key: "remote.allowedProjects", scope: "global", owner: "features/remote/create.ts", what: "别的设备可以在哪些项目里开任务" },
  { key: "remote.security", scope: "global", owner: "features/remote/create.ts", what: "远程的安全设置" },
  { key: "remote.usageShare", scope: "global", owner: "features/remote/usage.ts", what: "能看这台电脑模型额度的别的账号的设备（远程额度）" },
  { key: "remote.taskRequests", scope: "global", owner: "features/remote/requests.ts", what: "别的设备要开的任务" },
  { key: "remote.asks", scope: "global", owner: "features/remote/requests.ts", what: "别的设备的开任务请求（本机这边）" },
  { key: "remote.asks.hidden", scope: "global", owner: "features/remote/requests.ts", what: "藏起来的开任务请求" },
  { key: "remote.dismissed", scope: "global", owner: "features/remote/copies.ts", what: "不再显示的远程任务副本" },
  { key: "remote.images", scope: "global", owner: "features/remote/copy-images.ts", what: "远程会话里的图片 → 本机的附件" },
  { key: "retention.settings", scope: "global", owner: "core/retention.ts", what: "设置 → 数据管理 → 保留时间：自动归档、自动删除、Claude 的天数（R4-19）" },
  { key: "retention.drafts", scope: "global", owner: "features/retention/service.ts", what: "输入框里有没发的草稿的会话 id（界面报来的，只有 id）；从没报过就不自动归档、删除" },
  { key: "retention.auto-archived", scope: "global", owner: "core/retention.ts", what: "自动归档了、列表里还在提示的任务" },
  { key: "permissions.groups-off", scope: "global", owner: "features/permissions/service.ts", what: "审批规则：关掉的「总是问我」自带分组" },
  { key: "data.purging", scope: "global", owner: "core/purging.ts", what: "彻底删除还没做完的：要删的东西和要清的图片，Host 中途停了下次启动接着删（R4-15）" },
  { key: "sessions.forking", scope: "global", owner: "features/sessions/service.ts", what: "正在复制对话的分支：没复制完 Host 就停了的，下次启动时删掉（R4-11）" },
  // Per session, task, project: deleted with it (Store.purge)
  { key: "role-stamp:", scope: "session", owner: "core/role.ts", what: "会话上次看到的角色卡" },
  { key: "role-card:", scope: "session", owner: "core/role.ts", what: "Claude 会话拿到过完整的角色卡没有（R3-28）" },
  { key: "teamrelay.cowork.compacted:", scope: "session", owner: "core/cowork.ts", what: "协作：压缩后提醒重读协作，已提醒到哪次压缩" },
  { key: "annotation-seq:", scope: "session", owner: "features/review/service.ts", what: "批注编号" },
  { key: "report-turn:", scope: "session", owner: "features/sessions/service.ts", what: "已汇报过的那一轮" },
  { key: "report-person:", scope: "session", owner: "features/sessions/service.ts", what: "人直接对它说的话，告诉派它的会话告诉到了哪一条（seq）" },
  { key: "report-when:", scope: "session", owner: "core/shared.ts", what: "叫醒条件：只在交接或卡住时（handoff）；没有就是每轮" },
  { key: "desk-handoff:", scope: "session", owner: "features/desk/squads.ts", what: "工作台的小队：会话最后一次 handoff_submit 在哪一轮、是不是卡住（R3-25）" },
  { key: "desk-told:", scope: "session", owner: "features/desk/lead-words.ts", what: "小队领队：「领队告诉你」的卡片，一件事一张（R4-14）" },
  { key: "desk-lead-chat:", scope: "session", owner: "features/desk/lead-words.ts", what: "小队领队：在聊天里最后说的话和时间（Focus 用，R4-14）" },
  { key: "desk-digest:", scope: "session", owner: "features/desk/digest.ts", what: "小队领队：上次随人的消息告诉它小队进度是什么时候（R5-27）" },
  { key: "desk-report-turn:", scope: "session", owner: "features/desk/squads.ts", what: "工作台：写进 _amo/reports/ 的最后一轮" },
  { key: "desk-report-person:", scope: "session", owner: "features/desk/squads.ts", what: "工作台：人直接对队员说的话，写进 _amo/reports/ 写到了哪一条（seq）" },
  { key: "matters.relay-report:", scope: "session", owner: "features/collab/matters.ts", what: "传话（委派）读完那一轮要回报给主控" },
  { key: "sessions.for-person:", scope: "session", owner: "features/collab/matters.ts", what: "forPerson 开的会话是谁开的（它的背景更新随人的下一条消息带进去）" },
  { key: "claude.login:", scope: "session", owner: "runtime/claude/claude-login.ts", what: "会话用的 Claude 登录方式" },
  { key: "subsession-setup:", scope: "session", owner: "features/sessions/setups.ts", what: "@ 开子会话… 的设定（session_start 的 setup）" },
  { key: "review-progress:", scope: "session", owner: "core/reviewprogress.ts", what: "审阅进度：这个会话每条回复读到第几块、哪几块标了有问题" },
  { key: "whiteboard:", scope: "session", owner: "core/whiteboard.ts", what: "白板：开没开、AI 写的节点、人的批注" },
  { key: "whiteboard-view:", scope: "session", owner: "core/whiteboard.ts", what: "白板：AI 自己给的画它的页面（whiteboard_view）" },
  { key: "claude-handoff-seen:", scope: "session", owner: "runtime/claude/transcripts.ts", what: "已读过的子会话交回" },
  { key: "claude-adopted:", scope: "outside", owner: "runtime/claude/outside.ts", what: "接续已有会话：已经接过的原会话 → 接着做的 Studio 会话" },
  { key: "amo-tools:", scope: "session", owner: "mcp/groups.ts", what: "AMO 工具：会话自己用 amo_tools 加载的组" },
  { key: "mcp-identity:session:", scope: "session", owner: "mcp/identity.ts", what: "会话的 MCP token" },
  { key: "mcp-identity:token:", scope: "token", owner: "mcp/identity.ts", what: "MCP token → 会话（跟着会话删）" },
  { key: "remote.review-comments:", scope: "task", owner: "features/remote/comments.ts", what: "远程任务的 Review 批注" },
  { key: "mcp:project:", scope: "workspace", owner: "features/mcp/service.ts", what: "项目的 MCP 开关" },
  { key: "dsh-folder:", scope: "folder", owner: "runtime/dsh/dsh-runtime.ts", what: "DSH 改过权限的文件夹（按路径，不随会话删）" },
];

/** The prefixes Store.purge deletes `prefix + id` of, by what is deleted. */
export const kvPrefixes = (scope: "session" | "task" | "workspace"): string[] => KV_KEYS.filter((k) => k.scope === scope).map((k) => k.key);

/** The session's key that holds its MCP token; the token's own key is `MCP_TOKEN_PREFIX + token`. */
export const MCP_SESSION_PREFIX = "mcp-identity:session:";
export const MCP_TOKEN_PREFIX = "mcp-identity:token:";
