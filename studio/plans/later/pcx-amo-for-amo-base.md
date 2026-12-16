# 从 panchangxin/amo 能借进 amo-base 的做法（R6-19）

> 状态：以后推进（2026-12-16 整理完。用户定先不转给「AMO 基础」小队，「回头我再 amobase 那边的执行再专门每项细聊」）。来源是调查报告 [pcx-amo-review.md](pcx-amo-review.md)。通读版 `pcx-amo-for-amo-base.html`（同目录，不提交）。

## 怎么读

- 路径简写：**对方** = `G:\PROJECT\_research\pcx-amo\amo\studio\`（HEAD `0018cff1`，分支 `feat/voice-ios-native`）；**base** = `G:\PROJECT\amo-base\`（读时 HEAD `1ccec8d`）。行号是 12-16 读的时候的，两边以后都会动。
- 每条分五段：他怎么做的、解决什么问题、amo-base 现在怎么做、借过去大概要改什么、要先定的问题。
- 「借过去要改什么」是推测。其余是看代码和文档确认的（git grep、git log -S、merge-base、读文件），没跑对方的任何东西。
- 第 1 条其实是我们自己的做法，放在这里是因为 amo-base 也该有。第 11 条出自调查报告第六节（网络）。

| # | 条目 | 建议 | 落在哪层（推测） |
|---|---|---|---|
| 1 | 对端版本不齐时降级（我们自己的做法） | 借 | 协议 + 客户端包 |
| 2 | 发消息带「期望状态」 | 借 | 协议 + 核心 |
| 3 | 会话事件订阅（限范围、续约回收） | 借，做成模块 | 模块 |
| 4 | 跨模型交接的绑定代次和挡迟到写入 | 借思路 | 核心补口子 + 模块 |
| 5 | 语音主控 = 普通会话 + 订阅 + 插话 | 借抽象 | 应用层 + 模块 |
| 6 | 没有 MCP 的 agent 用扩展桥接 AMO 工具（Pi） | 接 Pi 时借 | 适配器 |
| 7 | 按站点和账号分数据空间 | 借到应用层 | 应用层 |
| 8 | 读额度走官方 CLI；子代理活动挂回发起它的步骤 | 部分借 | 适配器 |
| 9 | 侧聊、分支 | 以后借 | 协议 + 模块 |
| 10 | 手机端同步做法；协议类型自动生成给 Swift / Kotlin | 借 | 客户端 + 工具链 |
| 11 | 公网入口的几道防线 | 要开公网时借 | 中转 / 部署 |

## 1. 对端版本不齐时降级

**他怎么做的**
- 每种远程能力一个「从哪版起」常量：对方 `packages/protocol/src/remote.ts:503-519`（`REMOTE_FORK_SINCE` … `REMOTE_ORDER_SINCE`，0.9.66–0.9.76）。
- 快照和推送里带能力位：授权 `:212-225`（`fork? / sendNow? / kinds? / attachedFiles? / mcp?`）、`RemoteTaskSnapshot` `:455-470`、推送帧 `:595`。
- 桌面端拿它把按钮变灰：`packages/ui/src/task/SessionThread.tsx:55`。
- **这一套是我们自己的**：最早是 `926949df`（2026-11-12，我们的「分支 in a remote task」），在分叉点之前。我们 master 现在在 `studio/packages/protocol/src/remote.ts:524-536`。
- 他新加的只有两样：`REMOTE_VIDEO_SINCE = "0.9.88"`（`:642`），以及 `RemoteCatalog.voice?: 1`（`:901-905`，`1c98f13d`）。
- 他的 iOS 有 `supportsVoice()`（`ios/AMOKit/Sources/AMOStore/AppStore.swift:152-154`），但界面没调它。`openVoice`（`:728-738`）是直接发，收到「不认识」才当电脑端是旧版。

**解决什么**：注释原话（`remote.ts:504`）「what a device says when the task's computer has an older one … 分支 is greyed there, with this to update to」。手机和几台电脑版本不齐是常态。

**amo-base 现在**
- `CoreInfo.protocol`：base `packages/client/src/protocol.ts:297-307`。`PROTOCOL_VERSION = 0`：`packages/client/src/index.ts:3-7`，健康检查带着它（`packages/core/src/http.ts:318`）。
- 适配器能力表 `capabilities`：`protocol.ts:290`。
- 设计稿「模型的能力：三档」（`docs/design/amo-base-design.md:143-160`）和「只加不改」（`:168`），都没写对端是旧版时怎么降级。

**借过去要改什么（推测）**：协议层加一份按名字列的核心能力（例如 `CoreInfo.features[]`），客户端包加 `supports()`。规模小。

**要先定**
- 按协议版本号判断、按能力名单判断，还是「先发，不认识再说」？
- 能力名单放 `CoreInfo` 里，还是每个请求自己报？

## 2. 发消息带「期望状态」

**他怎么做的**
- 协议：对方 `remote.ts:564-566`，`rt.send` 带 `expectedHandoff / expectedProfile / expectedModel`，`rt.handoff` 带同类字段。
- 核对：`packages/host/src/features/remote/grants.ts:513-521`（`checkSelection` / `checkRetry`）、`:576-584`（在会话锁里比对预选的交接 `pendingHandoff.requestedAt`）。
- 锁：`packages/host/src/features/sessions/service.ts:220-226` 的 `sendFromDevice`，先在会话锁里调 `check`。
- 不一致时回 `HostError("conflict")`，提示「电脑上的型号已变化，请刷新并核对后再试。」或「电脑上的模型或交接预选已变化，请刷新并核对后再发。」
- 手机端填这几个字段：iOS `ios/AMOKit/Sources/AMOLink/HostLink.swift:91-98`（调用处 `AppStore.swift:546`），Android `core-link/.../HostLink.kt:89-91`。
- 引入：`5f8729a3`（2026-12-14，跨模型交接）。

**解决什么**：协议注释原话「比较设备看到的交接和型号，避免按过期的状态发出」；`service.ts:220`「避免设备发送与本机改选之间的竞态」。手机画面常常落后几秒，电脑上刚换了模型或交接，手机照旧发出去就发错了地方。

**amo-base 现在**：`session.send` 只有 `opId` 防重发（base `protocol.ts:420-421`），没有前置条件。最接近的是 `session.interrupt` 带 `turnId`（`:422-426`），只打断指定的那一轮。

**借过去要改什么（推测）**：`session.send` 加可选的 `expect?: { adapter?, options? }`，核心入队前比对，不一致回 `conflict`。改协议和核心两层，规模小。最好在远程协议定型前加上。

**要先定**
- 核对哪些字段：全部可选项，还是只核模型和权限档？
- 只给远程和手机用，还是所有调用方都能带？

## 3. 会话事件订阅

**他怎么做的**
- `SessionHooks`：对方 `packages/host/src/features/sessions/hooks.ts`。事件列表 `SESSION_EVENTS` 在 `:8`，`subscribe / remove` 在 `:74-97`，`manage` 在 `:213-237`。
- 只在状态跳变时出事件。可按 session / task / workspace / squad 限范围，带 `batchMs`（默认 200 毫秒，通话 350）、`ttlMs`、`once`。
- 上限：每个接收者最多 32 个（`:227`），默认 24 小时到期（`:229`，`ttlMs: 86400000`）。
- 给模型用的 MCP 工具 `session_hook`：`features/sessions/mcp.ts:15`，属于工具组 `hooks`（`mcp/groups.ts:29`）。只允许监听自己派出去的本机会话。
- 通话续约：每 12 秒一次（iOS `AMOVoice/CallController.swift:358`、Android `core-voice/.../VoiceWatch.kt:12`、桌面 `ui/src/boss/call.ts:232`），45 秒收不到就回收（`features/voice/service.ts:373`）。`rt.voice-watch` 走 `voice/service.ts:439` → `callWatch`（`:352`）→ `listen`（`:383`）→ `hooks.subscribe`。
- `rt.fleet-watch` 没用这套，用的是 `grants.ts:336-345` 自己的 `watched` 表，最长 10 分钟，iOS 每 8 分钟重发（`AppStore.swift:788-797`）。
- 方案：对方 `plans/done/session-hooks.md`；引入：`a262eed6`（2026-12-15）。

**解决什么**：方案原话「2026-12-15 用户要求通话期间自动关注所有有权访问的会话，挂断即取消。监听和唤醒由 Host 管理，空闲时不需要模型反复查询。」「只允许向下监听自己派出的本机会话，避免会话互相唤醒」。

**amo-base 现在**
- 事件流的 seq / instance / reset：base `protocol.ts:300-305`、`:352-386`（`EventEnvelope`、`EventReset`）。
- 「回报给上级」只在设计里：设计稿 `:116`（第 3 样）、`docs/design/step5-tools.md` 第 5.5 节「结果怎么回」（`:736-766`）：`session.start { report: "turn" | "tree" | "off" }` 加 `tree.settled` 事件。「下级在等人回答」也归这个开关（设计稿 `:103`）。
- `docs/STATUS.md:86`：第 5 步「设计定了，还没实现」。

**借过去要改什么（推测）**：直属回报 5.5 已经设计了。他多出来的是「订阅不是自己直属的会话，带期限和续约」，适合做成模块：按核心事件流的 seq 续读，重启不漏，靠 opId 投递。核心不用动。规模中等。

**要先定**
- 5.5 的回报够不够，还要不要通用订阅？
- 通用订阅放核心，还是放模块（模块进程重启期间怎么不漏事件）？
- 上限和续约的数字照他的，还是另定？

## 4. 跨模型交接的绑定代次和挡迟到写入

**他怎么做的**
- 类型：对方 `packages/protocol/src/entities.ts`。`PendingHandoff` 在 `:262-267`；`SessionBinding` 在 `:270-284`（bindingId、generation、namespaceFingerprint、coveredItemVersions）；`SessionHandoff` 在 `:286-304`（strategy 是 `full` 或 `delta`，phase 有 prepared / submitted / accepted / uncertain……，记包含和省略的条目、payloadHash）。
- `WriteGuard`：`packages/host/src/runtime/runtime.ts:77-85`；`PrepareBindingInput`：`:46-56`。
- 流程：`features/sessions/handoff-orchestrator.ts`（252 行，`HandoffOrchestrator` 在 `:24`，策略选择 `:96-120`）；载荷和预算在 `handoff-budget.ts`。
- 导航条目 `host.modelHandoff`：`docs/nav/studio.json:38-72`。没有单独的方案文档。
- 引入：`5f8729a3`（2026-12-14）。

**解决什么**：导航原话「会话菜单预选目标，下一条消息才激活……旧渠道的回调不能写入新一代会话」；`runtime.ts:78`「a write from one that has since been replaced is dropped」。

**amo-base 现在**：`Session.adapter` 固定，`session.update` 只能改 options（base `protocol.ts:80`、`:419`）。设计稿 `:340`「换一家模型接着做……将来用『带着历史换过去』（用户要 t3code 同款）」。`STATUS.md:85`：t3code 的调查还没开始。

**借过去要改什么（推测）**：交接逻辑做成模块，因为载荷要从对话记录里拼。核心要补两样：一是允许换绑定（或新开会话、标 `continuedFrom`），二是代次守卫，旧进程晚到的回调一律丢弃。规模大。

**要先定**
- 同一个会话 id 换绑定，还是新开一个会话再连起来？
- 先读 t3code，还是直接照他的 full / delta？

## 5. 语音主控 = 普通会话 + 订阅 + 插话

**他怎么做的**
- 协议：对方 `packages/protocol/src/voice.ts`，`VoiceOpenAnswer`（`:54-64`）返回 `{ newSession?, taskId, sessionId, name, voice: 1 }`。桌面端自己的路由在 `voicedesk.ts`。
- 流程（`remote.ts:404-411`）：`rt.voice-open` 在「工作台主控」任务里准备好会话，把任务授权给手机。手机之后用 `rt.send` 发话，`now: true` 插话，靠 `delta` 推送逐字收回复，`rt.voice-watch` 订阅。
- Host 代码：`features/voice/`（service、desk、persona、routes、speech-api）。主控固定用 Pi 跑，因为 Pi 能逐字输出、能中途插话（为什么用 Pi 见调查报告第五节）。
- 方案：对方 `plans/voice-dispatcher.md`；引入：`1c98f13d`（2026-12-10）。12-11 去掉了「操作员」这个中间会话，用户原话「操作员成了传话太监了」。

**解决什么**：方案原话「手机 App 上一个通话页……发进电脑上 AMO 的『语音主控』会话；它固定用 Pi 跑，自己查 AMO、把活派给 AMO 的会话」。不用为语音加一种特殊会话。

**amo-base 现在**：投递方式 `Delivery`（queue / steer / inject / restart）在 base `protocol.ts:167-177`；设计稿 `:120`「会话之间不许插话」（这里指会话对会话，人插话不受限）。

**借过去要改什么（推测）**：核心已经够了：开会话、steer、文字增量事件。缺的是远程入口（手机或另一台电脑连核心）、逐字推送的转发，还有一个主控模块（人设、工具名单）。没有新协议。规模中等，主要在应用层。

**要先定**
- 手机插话用 steer 还是 restart？
- 主控固定用某一家（他是 Pi），还是可选？

## 6. 没有 MCP 的 agent 用扩展桥接 AMO 工具（Pi）

**他怎么做的**
- 对方 `packages/host/src/runtime/pi/amo-extension.ts:32-72`：Pi 扩展用 MCP SDK 连 Host 的 `/mcp`，`listTools` 拿到工具后逐个 `pi.registerTool`，调用时转回 `/mcp`。AMO 工具的 JSON Schema 原样登记。
- 口令走环境变量：变量名 `PI_MCP_ENV`（`:14`），读完就从 env 删掉（`:38`）。Host 写入在 `runtime/pi/pi-runtime.ts:385-390`。
- Pi 是 npm 包 `@earendil-works/pi-coding-agent` 0.74.2（MIT），每个会话起一个 `pi --mode rpc`，权限只有「只用 AMO 的工具」（`--no-builtin-tools`）。细节见调查报告第五节。
- 引入：`1c98f13d`（2026-12-10）。

**解决什么**：原话（`amo-extension.ts:4-8`）「Pi has no MCP; this extension … So a tool AMO adds needs no change here」。

**amo-base 现在**
- MCP 由核心起：base `docs/design/step5-tools.md` 第 3.1 节（`:275-320`）、第 3.2 节「四家各自的路」（`:321` 起）。
- 第 4.2 节「会话口令不能漏给别的会话」（`:479-496`）：数据目录里搜不到口令、它跑的命令看不到口令，测试叫 `attach.live.test.ts`。设计稿 `:139`。
- 命令行作为第二个出口「先不打开」（设计稿 `:138`）。

**借过去要改什么（推测）**：给通用 ACP 或适配器接口加一种「扩展桥」接法，只动适配器层，规模小到中等。要先确认一件事：口令在从 Pi 主进程删掉之前，会不会已经被它起的子进程继承。他没测「它跑的命令看不到」，我也没验。

**要先定**
- amo-base 要不要接 Pi（或别的没有 MCP 的 agent）？
- 桥接的口令是否按 4.2 的测试标准验收？

## 7. 按站点和账号分数据空间

**他怎么做的**
- 对方 `packages/account/src/studio-space.ts:7-28`：`studioSpaceId` 把「站点 origin + path」和账号名做 sha256，`studioSpace()` 返回 `spaces/<id>`；没登录用 `local`，地址解析不了用 `invalid`。
- 用在 `packages/app/src/main.ts:86`。换号检测 `watchSpace` 在 `:595-606`，启动时核对在 `:991`；Host 侧在 `packages/host/src/bin.ts:22`。
- 引入：`ea3522dc`（2026-12-14）。

**解决什么**：改动说明原话「按团队服务器和账号分开保存任务、会话、缓存与模型设置。换号前请结束运行中的会话，按提示重开 Studio」；`main.ts:594`「不能把旧窗口改连到另一个人的数据库」。

**amo-base 现在**：`defaultDataDir()` 在 base `packages/client/src/local.ts:10-16`（先看 `AMO_DATA_DIR`）；独占锁 `core/lock.db` 在 `packages/core/src/core.ts:80-90`、`:125`；设计稿「数据（定）」`:388-396`、`:459`。amo-studio 应用层这次没读。

**借过去要改什么（推测）**：放在应用层，启动核心时按登录状态挑 `--data`，核心不用动。规模小。

**要先定**
- 账号空间由 amo-studio 做，还是由平台做？
- 换号时重启核心，还是同时开多个核心（一个数据目录一个）？

## 8. 读额度走官方 CLI；子代理活动挂回发起它的步骤

**他怎么做的**
- 额度：对方 `packages/host/src/runtime/antigravity/usage-cli.ts:49-92` 的 `probeAntigravityUsage`。在隔离的 HOME 里写 OAuth token，跑 `agy usage --json`，要 agy ≥ 1.5.22，超时 30 秒；输出由 `parseUsageOutput`（`:21`）解析。引入：`ef8a633c`（2026-12-09）。
- 子代理轨迹：`subagent-trajectory.ts:76-114` 的 `readTrajectoryChildren`。只读打开 agy 的 SQLite `steps` 表，解 protobuf 里 step_type = 127 的记录。单个字段最多 1 MiB，合计 8 MiB，最多 1024 条；拿不准的不按到达顺序硬配。
- 视频输入：`prompt.ts:17`，`MAX_INLINE_VIDEO_BYTES = 20 MiB`。
- 后两样引入于 `bc064d6c`（2026-12-09）；方案 `plans/antigravity.md:15-16`。

**解决什么**：方案原话「子代理的活动显示在原发起工具步骤下」；轨迹注释「Missing/ambiguous data never assigns a child by arrival order」。

**amo-base 现在**：base `adapters/gemini/index.ts`（66 行，基于 `createAcpAdapter`），只有权限档和报错提示。`STATUS.md:147` 写着「额度读取（`agy usage --json`）……图片……没做」。协议里没有额度字段。

**借过去要改什么（推测）**：额度要先在协议里有「看额度」这个能力（设计稿 `:148` 列在中间那档）。轨迹是适配器内部的事，但读的是 agy 私有的 SQLite，格式随时会变，风险高。都在适配器层，规模中等。

**要先定**
- 额度在协议里长什么样（几个时间窗口的数组？）？
- 能不能接受读 agy 的私有数据库？

## 9. 侧聊、分支

**他怎么做的**
- `Session.sideOf`：对方 `packages/protocol/src/entities.ts:208-209`。回读主会话在 `features/sessions/side-chat.ts`（`sideChatMain`、`sideChatContext`，最近 16 条，上限 12000 字）。
- 项目直接对话：`STANDALONE = "studio-standalone"`（`features/remote/grants.ts:23-26`，带一份允许的命令名单）；`rt.start` 带 `workspaceId`（`remote.ts:571`）。
- 引入：`6fb447d8`（12-15，侧边多标签聊天）、`7718bab7`（12-15，项目直接对话）、`d60f1d86`（12-15，STANDALONE）。

**解决什么**：原话「侧边聊天只能回读这个主会话，不参与委派和自动回报」（entities）；「只在支持独立会话的手机与 Host 之间分组，不创建任务、绑定会话或保存授权」（grants）。

**amo-base 现在**：本来就是「项目 - 会话」，没有任务（设计稿 `:356-360`），所以「项目直接对话」就是默认形态，不用借。分支在设计稿 `:94`、`:148`，列在「有的家有」那档；协议里没有 `session.fork`，`Session` 只有 `parent`（base `protocol.ts:91`）。

**借过去要改什么（推测）**：侧聊可以做成模块，用 `parent` 加一个只读回读工具。分支要先在协议里加请求和能力名。规模中等。

**要先定**
- 侧聊做成独立会话加回读工具，还是用分支实现？
- 分支的协议长什么样：从第几轮开始，能不能跨家？

## 10. 手机端同步做法；协议类型自动生成给 Swift / Kotlin

**他怎么做的**
- 按会话分 `HistoryBox`：对方 `ios/AMOKit/Sources/AMOStore/AppStore.swift:38-44`。
- 内存里最多留 30 个会话（`keepBoxes = 30`，`:191`），挤掉最久没用的在 `trimBoxes`（`:1224-1244`）。磁盘缓存另有 60 个的上限（`HistoryCache.swift:11`）。
- 补缺口：推送来的条目 seq 比本地最后一条加 1 还大时，先不放进去，从缺口前补取（`:1146-1150`）。
- 按修订号去重：`itemRevisions` / `pushRevision`（`:1140-1142`、`:1042`）；逐字增量不抬修订号（`:1043-1045`）。
- 对比旧 KMP 的表：对方 `plans/android-native.md:16-22`（第 22 行是「同步缺陷」）。
- 协议的读法是手抄的：iOS `AMOProtocol/RemoteShape.swift`（107 行，注释写「照安卓版 StudioRepository.kt」），Kotlin 也有一份（104 行）。

**解决什么**：原话（`AppStore.swift:1147-1148`）「安卓版是先放进去再取，取的起点就成了这条之后，缺的那几条一直补不上」；`:17`「逐字增量只让看着这个会话的界面重画」。我们的 KMP 也可以照这个改（用户 12-16 定：先让我们的 iOS 跑起来，借他的思路）。

**amo-base 现在**：事件 seq 和 reset 已经有了（base `protocol.ts:378-386`），`session.items` 能往回翻页（`:430`）。设计稿 `:166`「协议文档从它的类型自动生成」，但仓库里没找到生成脚本。另外：`:64` 手机走同一个入口，`:396` 不做数据同步，`:515` 手机往后放。

**借过去要改什么（推测）**：手机如果按核心的 seq 续上，缺口问题核心已经解决了，只剩客户端的内存管理。要避免 Swift 和 Kotlin 手抄协议，就要把「从客户端类型生成 JSON Schema 或代码」做出来，这是协议和工具链的活。规模中等。

**要先定**
- 生成什么：JSON Schema、OpenAPI，还是直接出 Swift / Kotlin 代码？
- 手机直接连核心，还是经中转？

## 11. 公网入口的几道防线（要开公网时）

**他怎么做的**（详见调查报告第六节）
- Caddy 自动 HTTPS，反向代理到只听回环的中转：对方 `deploy/independent/Caddyfile`。中转绑了域名就强制只听回环、必须有邀请口令：`packages/relay/src/server.ts:196`、`:1513`。
- 域名绑定数据库，换域名、换库都拒绝启动：`packages/relay/src/public-site.ts:8-31`。
- 只信同机代理写的 `X-Forwarded-Proto`、Host 和 Origin 要和站点一致，URL 里带登录密钥一律拒绝：`public-site.ts:34-42`。
- 管理页公网 403，只能本机或 `ssh -L`：`Caddyfile`、`deploy/independent/README.md` 第 4 步。
- 每次登录是一个能单独注销的会话，注销同时断开 WebSocket：`server.ts:748-749`、对方 `plans/done/account-internet.md` 第二阶段。
- 每天加密快照（scrypt + AES-256-GCM）加恢复演练：`deploy/independent/snapshot.sh`、`README.md`。
- 客户端公网地址强制 https：电脑 `packages/account/src/account.ts:57-74`，iOS `AppStore.swift:333-352`。

**解决什么**：他的方案原话「公网统一 HTTPS / WSS，保留本机测试和局域网能力。外部入口不开放管理接口，内部管理走本机或受控隧道」（`account-internet.md` 第三阶段）。为什么要上公网，他没写。

**amo-base 现在**：本机授权交接用的是 60 秒单次开页码，加精确回环 / Host / Origin 校验和启动代次 Cookie（`docs/STATUS.md`「本机浏览器授权交接 R4-CONNECT1」那段）；附加访问凭据只存摘要（`docs/access-credentials.md`）。还没有远程或公网入口。

**借过去要改什么（推测）**：只在 amo-base 真要有远程入口时才用得上，落在中转和部署脚本上，核心不用动。他没有的，要另外补：登录失败限速（他和我们的中转都没有）。

**要先定**
- 远程只走局域网 + Tailscale（现在的做法），还是也开公网入口？
- 要开公网的话，同账号设备的权限要不要像我们现在这样默认关？
