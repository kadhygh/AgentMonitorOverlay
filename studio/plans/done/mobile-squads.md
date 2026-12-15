# 手机端扩展小队（mobile-squads）

> 状态：做完。2026-12-15，R6-17。沿用现有 Kotlin 手机端和 `rt.*`，支持回答决策卡和只读小队。`plans/later/remote-machine.md` 的整机远程仍暂缓。

## 用户定的（2026-12-15）

- 本次是 12-08「`rt.*` 不再加能力」的有限例外。iOS 为主，Android 共用 KMP，不等整机远程；不做领队对话、小队动态或整机控制。
- 电脑对**同账号、已配对**的控制端逐台开放，默认关闭。开启后可处理本机小队和普通任务的决策卡（包括没单独授权的任务），第二段可看全部小队的只读状态及「领队告诉你」。不因此授权任务、会话、文件或审批，也不自动分享给其他同账号设备。解除配对即失效。
- App Store Connect API Key 在开发期间安排，时间另告。编译验证可先做；本次不打包、不上传，TestFlight 和真机验收见 `plans/ios.md`。
- 维持 12-09 的决定：不做系统通知。人打开 App 看，前台接收更新，重连补取。

## 分段实施

1. **决策卡**。电脑远程页为已配对设备加开关；Host 在配对记录中保存选择，每次请求和推送都核对账号、配对方向及开关。protocol 的 `REMOTE_KINDS` 加 `rt.decisions` 和 `rt.decision-answer`，`rt.list` 告知能力，`rt.push` 提醒刷新。沿用 collab 的回答、不答和知会处理，桌面和手机谁先答谁生效。`mobile/shared` 在「等你」按电脑列卡，支持选项、自由输入和多问，处理撤回、已答、断连、收权和旧电脑。iOS、Android 共用 Compose 界面，外壳不另写一份。
2. **只读小队**。复用开关，工作台开启时 Host 从 desk 提取进行中的小队、队员状态、事项、卡住原因和「领队告诉你」。`rt.squads` 先取摘要，打开一队才取详情，两者都分页。只给每件事最新的领队消息；不传对话、路径字段、后台命令或等放行的留言正文。`desk.changed` 的 `_amo/squads.json` 有变化时提示刷新，`desk_tell` 不写这个文件，另行提醒。`mobile/shared` 的列表、详情两端共用，不开放会话操作或标已读。

两段都走设备通道的现有小写 `rt.*` 转发，不改中转服务。分别做类型检查、相关单测和 e2e、Windows Android 编译、打包机可用时做 iOS 编译。分支提交，每段交接，不合主线。

## R6-16 调查原文（2026-12-15）

以下是实施前的代码现状和建议，取舍以上面的决定为准。

用户原话（12-15）：「咱们现在手机端如果想扩展 小队相关的好扩展么，调查一下，主要是 ios」

标注：**[码]** 看代码确认的；**[推]** 推测（工作量都是推测，没量）；**[建议]** 写这份的会话的建议。

## 结论

1. **现在不好直接扩**。手机能碰到的只有「A 一张张授权的任务」，而小队的领队和队员从 12-07 起不属于任何任务（`taskId` 为空），按任务授权的那套根本选不中它们；小队的数据（列表、队员状态、领队告诉你、小结、决策卡）也全都只走本机的 HTTP 接口，`rt.*` 里一样都没有 [码]。
2. **iOS 还没到能扩的那一步**：iOS 版一次都没发过（`mobile/iosApp/Version.xcconfig` 是 0.0.0，没有 `ios-v*` tag），卡在 App Store Connect 的 API Key 上；`mobile/` 的代码最后一次改是 11-08，之后的远程新能力（分支、撤回、排序、选 MCP）手机都没跟 [码]。
3. **技术上不难**：手机是 Kotlin Multiplatform，界面和数据层 Android、iOS 共用一份，加一样小队功能只写一次；中转按 `rt.` 前缀原样转发，新命令不用改中转服务 [码]。难的是**方向**：12-08 用户定了「手机以后改用和桌面同一套界面、`rt.*` 不再加能力」（`remote-machine.md`），在现在这套上加小队等于往要换掉的路上加东西。
4. 最值得先做、也最小的是**手机上回答决策卡**（连带看小队列表和队员状态），估 4–6 天 [推]；先要用户定走哪条路，以及 iOS 先发出第一版。

## 一、手机端现在是什么样

| 事 | 现状 | 依据 |
|---|---|---|
| 技术 | Kotlin Multiplatform + Compose Multiplatform：`shared/` 里是协议、数据层和全部界面（commonMain），`app/` 是 Android 外壳，`iosApp/` 是手写的 Xcode 工程（SwiftUI 外壳 + 静态框架 Shared）。iOS 只能在打包机（Mac mini）上编 | `mobile/README.md`、`plans/ios.md` [码] |
| 数据从哪来 | 手机自己就是远程里的「B」，没有 Host：登录团队服务器（`/api/login`），连中转的设备通道 `/api/devices/ws`，向配对过的电脑发 `rt.*` 命令、收 `rt.push` 推送。不直连本机 Studio | `StudioRepository.kt`（`take`、`command`、`push`）[码] |
| 用了哪些命令 | `rt.list` `rt.task` `rt.items` `rt.send` `rt.approve` `rt.answer` `rt.interrupt` `rt.start` `rt.create` `rt.catalog` `rt.file`（协议里一共 31 条，`rt.fork`、`rt.withdraw-waiting`、`rt.order`、`rt.mcp*`、`rt.rename`、`rt.archive` 等没用） | `grep '"rt\.' StudioRepository.kt` [码] |
| 能看能做 | 设备列表和配对；被授权的任务和它的会话；对话（收发消息、停止）；会话里的审批和提问（AskUserQuestion）；在电脑上新建任务；打开回复里的文件（20 MiB 上限）。没有：后台推送、附件上传、Focus、工作台、小队、决策卡 | `mobile/README.md`「实现和边界」、`ChatUi.kt` [码] |
| 登录和授权 | 账号是团队服务器的账号（手机自己有登录页，凭据存 Keychain / Android Keystore）；手机从同账号在线设备里挑电脑申请配对，电脑上点允许；之后电脑在远程页一张张把任务授权给它（`RemoteGrant { taskId, account, device }`），或手机在电脑上新建任务 | `mobile/README.md`「使用」、`protocol/src/remote.ts:227` [码] |
| 发布 | Android：APK 发团队服务器；真手机和 Tailscale 实网没测过。iOS：签名、导出 ipa 11-03 跑通，**等 API Key 才能传 TestFlight**，没发过版 | `HANDOFF.md`、`plans/ios.md` [码] |
| 以后 | 12-08 用户定：手机改用和桌面同一套网页界面，`mobile/` 只留外壳（登录配对、推送、装网页的壳）；整机远程 12-09 放一周，没开工 | `plans/later/remote-machine.md`「手机」 |

## 二、小队在桌面上是什么

数据都在 A 的 Host 里，界面经本机 HTTP + 事件流拿 [码]：

| 东西 | 存在哪 / 怎么算 | 接口和推送 | 远程有没有 |
|---|---|---|---|
| 小队列表、队员状态（在跑 / 等你批准 / 在问你 / 卡住 / 交接了…、事项、角色预设、等你的事） | kv `desk:squads`、`desk:squad-members`（`core/squads.ts`）；`SquadView` / `SquadSession`（`protocol/src/desk.ts:343–392`）由 `features/desk/squads.ts` 现算 | `GET /api/desk/squads`；`GET /api/state` 里带 `squads`；变了靠 `desk.changed`（路径含 `_amo/squads.json`）提示界面重读（`ui/src/host/useHostState.ts:97`），没有专门的小队事件 | 没有 |
| 领队对话 | 领队就是一个普通会话（无任务，`squadId` 记归属）。「哪一轮是人和领队聊的、哪一轮是队员回报引起的」由 `protocol/src/lead-talk.ts`（9.5 KB）的 `splitLeadTalk` 分，**在界面里分** | 会话接口 `/api/sessions/:id/items` 等 | 没有：`grants.ts:353` `sessionFor` 要求会话有 `taskId` 且任务被授权 |
| 领队告诉你（`desk_tell`） | kv `desk-told:<小队>`，每队最多 50 张、每张 2000 字（`features/desk/lead-words.ts`） | 随 `SquadView.lead.told` 一起给 | 没有 |
| 小结（人回来时那张） | Host 从记录里拼，不调模型（`lead-words.ts`） | `GET /api/desk/squads/:id/recap?since&until` | 没有 |
| 决策卡（`decision_request`，领队或队员问人） | `DecisionRequest`，带 `squad: { id, name, item, role }`（`protocol/src/desk.ts:317`）；`features/collab/service.ts` | `GET /api/decisions`、`POST /api/decisions/:id/answer` / `decline` / `seen`；事件 `decision.upserted` | 没有。普通任务的决策卡在远程里也没有（`remote.ts` 里没有 decision 相关的命令） |
| 小队动态 | 界面里现算：读领队和每个队员会话的行，拼出「派了什么 / 回了什么 / 领队怎么说」（`ui/src/squads/leadTalk.ts`、`LeadFeed.tsx`） | 没有单独接口，要几个会话的全部行 | 没有 |
| 进度摘要（发给领队的「AMO 更新」） | Host 在人对领队说话时附在消息后面（`plans/squad-plan.md` 第一批）；远程设备发的消息也算「人说的」 | 不是给人看的界面 | 无关 |

另外两道闸 [码]：小队整个在测试功能「工作台」后面；工作台不让远程任务当领队或开队员（`features/desk/service.ts:505`），`desk/snapshot.ts:22` 把远程任务滤掉。`plans/squad-view.md:141` 明写「不做：小队的会话给远程设备用」。

## 三、手机端要加的几样：差距表

按价值排 [建议]。「改哪几层」的缩写：**H** = A 的 Host（`features/remote/` + 小队那边给数据）、**P** = protocol（`remote.ts` 加命令和类型）、**R** = 中转服务、**S** = `mobile/shared`（Kotlin 数据层 + Compose 界面）、**I** = iOS 外壳。中转按 `FRAME_KIND_RE` 转发小写的 `rt.*`，新命令都**不用改 R** [码]；`shared` 是两端共用的 Compose，iOS 外壳一般也不用改，但每次都要在打包机上编一遍 [码]。

| # | 功能 | 现在的通道够不够 | 改哪几层 | 粗估 [推] | 风险 |
|---|---|---|---|---|---|
| 1 | **回答决策卡**（领队 / 队员问人的问题，普通任务的也一起） | 不够：缺「列出等你的卡」「回答 / 不选」两条命令和推送；缺授权范围——小队的卡挂在无任务的会话上，按任务授权选不中 | H：`rt.decisions`、`rt.decision-answer`（含 decline），A 收到 `decision.upserted` 推给手机；P；S：卡片（单选 / 多问 / 打字）和一个「等你」列表 | 4–6 天 | 授权范围要新定（见下面「授权怎么给」）；回答是写操作，要和桌面「先答的算」一致（Host 本来就是先到先得，`collab/service.ts:280` 的 `answerDecision`） |
| 2 | **看小队列表和队员状态**（只读） | 不够：缺 `rt.squads` 和推送；`SquadView` 只在本机接口里 | H：`rt.squads` 回精简的 `SquadView`（名字、档、每个会话的状态 / 事项 / 卡住原因 / 等你的事），变化时推；P；S：小队列表 + 小队详情两屏 | 3–4 天（和 1 一起做共用授权和推送，合计 6–8 天） | 小队跨项目，手机看到的项目名、文件夹路径比一张任务多；大小没量（一队的 `told` 最多约 100 KB，帧上限 1 MiB） |
| 3 | **看「领队告诉你」** | 随 2 的 `SquadView.lead.told` 就有；标已读要再加一条 | H/P：带上 `told`；S：一块卡片列表 | 1 天（在 2 之上） | 低 |
| 4 | **和领队对话** | 不够：领队会话无任务，`sessionFor` 拒；手机要么把 `splitLeadTalk` 用 Kotlin 再写一份，要么 A 先分好再给 | H：会话的授权从「按任务」改成「按任务或小队」（R5-21 的甲方案那一串：`sessionFor`、snapshot、`onHostEvent`、文件根）；P；S：领队对话页（只显示人和领队的轮次）+ 回来时的小结 | 5–8 天 | 最大的一条：手机给领队发话等于间接让领队开队员，而小队里开会话不经过远程的模型和权限上限（`sessions/service.ts` 的 `limitDelegation`，R5-21 已指出）；一个会话可能同时在授权的任务和小队里 |
| 5 | **看小队动态** | 不够：现在是界面读几个会话的全部行现拼，手机这样拼太重 | H：把 `leadTalk.ts` 的拼法挪进 Host 出一个只读接口（本机界面也能用）；P；S：动态列表，点开看全文 | 4–6 天 | 低（只读），但要先做 4 的授权 |

### 授权怎么给（1、2 共同的前置）

现在授权的单位是任务，小队选不中 [码]。三种 [建议]：

- **按设备给「小队和决策卡」一个开关**：只给同账号、已配对的设备，A 的远程设置里加一项「这台设备能看小队、回答等你的问题」（默认关，和「远程默认关闭」一致）。只开放只读的小队状态和决策卡的回答，不开放会话。最小，也最贴近 12-08 定的「同账号默认全权」的方向。
- **把小队当一张任务授权**（R5-21 的甲）：要做 4 时躲不开；但只为 1、2 不必走这么远。
- **等整机远程**：小队页、卡片、动态都自然在，但要先做隧道、设备令牌、窄屏界面，工作量没估，用户 12-09 定先放着。

## 四、推荐的第一步

**手机上的「等你」：决策卡 + 小队状态（上表 1 + 2，按设备开关授权）** [建议]，合计约 6–8 天 [推]，分两段：

1. 先只做决策卡（4–6 天）：A 上加设备开关和两条命令、推送；手机加一个「等你」入口和卡片。普通任务的卡也一起有，不依赖工作台。做完就能「出门用手机批一下」（`remote-machine.md` 12-09 画的场景之一）。
2. 再加只读的小队列表和队员状态、领队告诉你（3–4 天）。

不先做「和领队对话」：它要改会话授权、补远程的上限，风险和工作量都最大，而整机远程一来就白做。

**前置**：

- **iOS 先发出第一版**：要 App Store Connect 的 API Key（打包机 `~/.amo-ios/config` 两个 ID 和 .p8，`plans/ios.md`），validate、问过用户后第一次传 TestFlight，真机走一遍。不然 iOS 上做什么都没法用。
- 手机代码先跟上一次：11-08 之后没动过，第一次改前在 Windows 编 Android、在打包机编 iOS，确认现状能过（`mobile/build.ps1`、`npm run release -- ios --no-upload` 这类）。
- 用户先回答下面第 1 个问题：方向不定，这一步可能和 12-08 的决定冲突。

## 五、调查时的问题（已决定，见开头）

1. **在现在这套（Kotlin 手机端 + `rt.*`）上加小队，还是等整机远程？** 12-08 定了「手机改用同一套界面、`rt.*` 不再加能力」，整机远程 12-09 放一周、至今没开工。建议：只加决策卡和只读小队状态这一小块（命令少、只读为主，整机远程上线后丢掉的也少），会话类的（和领队对话、小队动态）等整机远程。
2. **授权方式**：按设备开一个「小队和决策卡」开关（只给同账号的设备），还是走 R5-21 的「小队当一张任务授权」？建议前者。
3. **只给自己的设备吗？** 小队跨项目，建议只给同账号的设备，别的账号不给。
4. **iOS 的 API Key 什么时候能拿到**（用户或 wunaiyu 在 App Store Connect 里生成，App Manager 权限）？这是 iOS 上做任何事的前提。
5. **要不要通知**：12-09 定了「手机先不做通知」。决策卡最有用的时候是人不在电脑前，没有通知就要人自己打开 App 看。iPhone 的推送要经苹果、Mac mini 要能出外网；先不做也能用，只是要人自己想起来看。

## 依据（读过的）

- 代码：`mobile/shared/src/commonMain/kotlin/dev/amo/studio/StudioRepository.kt`、`ChatUi.kt`；`packages/protocol/src/remote.ts`（`REMOTE_KINDS`、`RemoteGrant`）、`desk.ts`（`SquadView`、`SquadSession`、`SquadTold`、`DecisionSquad`）、`lead-talk.ts`；`packages/host/src/features/remote/grants.ts`（`sessionFor`）、`features/desk/routes.ts`、`squads.ts`、`lead-words.ts`、`service.ts`、`snapshot.ts`、`features/collab/routes.ts`、`service.ts`、`core/squads.ts`；`packages/ui/src/host/useHostState.ts`、`ui/src/squads/`。
- 方案：`mobile/README.md`、`plans/ios.md`、`plans/later/remote-machine.md`、`plans/squad-view.md`、`plans/desk-squads.md`、`plans/squad-plan.md`、`plans/done/lead-talk.md`、`plans/callers.md`、`HANDOFF.md`。
- 导航：`node scripts/nav.mjs --query 手机 / iOS / 远程`（主题 `tool.mobile`、`studio.remote`）。
