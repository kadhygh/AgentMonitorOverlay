# panchangxin/amo 调查：手机端能不能对接、amo-base 能借鉴什么（R6-19）

> 状态：调查做完（用户 12-16 看过）。2026-12-16，只读调查，没改任何项目的代码。对方代码克隆在 `G:\PROJECT\_research\pcx-amo\amo`（分支 `feat/voice-ios-native`，HEAD `0018cff1`），通读版 `pcx-amo-review.html`（同目录，不提交）。能借进 amo-base 的逐条整理在 [pcx-amo-for-amo-base.md](pcx-amo-for-amo-base.md)。

## 结论

1. **对方已经把 AMO 改成另一个独立产品「AMO Studio Next」**：从我们 11-23 的 `a8a9b37a` 分出，12-08～12-16 共 643 个提交，删了平台、便签、中转客户端和独立 Reviewer，Studio 自己登录、自己更新，中转也改了名字。它的 AGENTS.md 写明「不做跨产品登录、数据迁移或兼容」。所以两边不是一个产品的两个分支，没法整体合并。
2. **问题 1：它的 iOS / Android 能连我们现在的 master，但只能用基础功能。** 设备通道（v1 信封、登录、配对接口）和我们一样，30 种 `rt.*` 两边同名。挡路的主要是一处：App 登录时只认 `app == "amo-studio-next-relay"`，改几行就能过。改完以后，任务、对话、审批、提问、新建、分支、文件、上传这些能用。它的卖点（语音主控、侧聊、小队派活、跨模型交接、整机访问）靠的是我们电脑端没有的功能，要补得按周算。另外 iOS 最低要 26。
3. **建议：手机端继续用我们自己的 KMP（R6-18 刚接上 TestFlight），不换成它的 App**，只挑几样搬：iOS 的同步做法（按会话缓存、补缺口按修订号去重）、系统听写和 VAD 这类独立语音部件、Widget。
4. **问题 2：它的架构本身对 amo-base 没有新东西**（Host 还是我们原来的 feature 环），**但有几个具体做法值得借**：发消息带「期望状态」防止按过期画面操作、会话事件订阅（限范围、限数量、靠续约回收）、跨模型交接的绑定代次和挡迟到写入、语音主控用「普通会话 + 订阅 + 插话」拼出来、Pi 扩展桥接 MCP。另外，对端版本不齐时的降级（每种能力标「从哪版起」，再加能力位）也该带进 amo-base，但这是我们自己 11-12 起就有的做法（`926949df`），他只是沿用。（12-16 更正：第一版报告把它算成了他的做法。）各条细节见 [pcx-amo-for-amo-base.md](pcx-amo-for-amo-base.md)。
5. **amo-base 和新 Studio 做完后，它的手机端接过去不算快**：amo-base 缺中转隧道、设备配对和按任务授权、任务、文件和上传、分支。补齐这些以后，会话类操作写一个兼容桥约几天，其余要几周（推测）。更干净的做法是让手机直接说 amo-base 的协议，到时可以参考它的连接层和数据层重写。

## 用户定的（12-16）

| # | 事 | 我当时的推荐 | 用户定的（原话） |
|---|---|---|---|
| 1 | 手机端换不换成对方的原生 iOS / Android | 不换。继续 KMP，只挑上面三样搬 | 先不换：「按你建议，先不换，我们先试着让 ios 跑起来，但是后续知道他的思路来」 |
| 2 | 要不要先跟 panchangxin 谈：两边怎么分工，以后借他的代码和做法行不行 | 谈。他已经声明不兼容，借代码前最好当面说清楚 | 已经谈过：「我已经和他说好了，未来等新 amo 之后再讨论多端的问题。」 |
| 3 | 「amo-base 可借鉴」的几条，要不要转给「AMO 基础」小队 | 转 | 先不转。各条收进一份文档 [pcx-amo-for-amo-base.md](pcx-amo-for-amo-base.md)：「你列的这些内容都进一个文档，回头我再 amobase 那边的执行再专门每项细聊」 |
| 4 | 要不要先试接一次：放宽对方 iOS 的 health 检查，接我们的测试中转，只用基础功能 | 可以不做 | 不做：「是的，先不做」 |

## 一、分叉概况（看代码确认）

- **从哪分出来**：`git merge-base` 是 `a8a9b37a`（2026-11-23 16:14，「AMO 中转 0.9.13」）。这之后对方有 643 个提交，我们 master 有 393 个，没有一个相同的提交标题，对方也从没合过我们的改动。
- **提交和作者**：PCX 598、QUANCHAO 44、pcx-home 1。按天数：12-08 3、12-09 41、12-10 177、12-11 303、12-12 5、12-14 71、12-15 35、12-16 8。
  - 大量是 DeepSeek 会话在 `t3/*` 分支里并行开发后合进来的。
  - 12-14 有几个大合包：`8d17ee12` 改了 819 个文件，`5f8729a3` 改了 268 个，逐条历史看不出来。
- **改动规模**：3497 个文件，+229682 / −70895。分包看：

| 位置 | 改动 |
|---|---|
| `packages/ui` | 842 个文件，+67744 / −26902 |
| `packages/host` | 440 个文件，+52816 / −4211 |
| `studio/ios`（新） | 128 个文件，+25835 |
| `studio/android`（新） | 101 个文件，+16732 |
| `packages/app` | +11293 / −1430 |
| `packages/protocol` | +6665 / −395 |
| `packages/relay` | +5514 / −1234 |
| `packages/locate` | +3258 |
| 整包删掉 | `relay-ui` −11902、`platform` −8173、`relay-app` −2754、`notes` −2246、`reviewer` −869 |
| `studio/mobile`（我们的 KMP） | +114 / −56，基本没动 |

- **主线**（代表提交）：
  1. **收成独立产品**。删平台 `e76aefe9`、便签 `595da579`、中转客户端 `4fbf48d2`；Reviewer 只留在 Studio 里 `d85004ab`。Studio 自己更新、自己搬数据 `79b1a7ee`；Windows 用 NSIS 安装包 `c716a05f`；Mac 自动更新 `22b5c9b8`。Windows 和 iOS 用新身份，中转用自己的库 `340c0d31`。
  2. **新界面**。12-08/09 QUANCHAO 先换成 Orca 风格（`8f920b80`、`e6aa23df`）。12-10 PCX 改成自己的控件库 `kit/` 和新外壳 `shell2/`（`ec3dcb34`）。12-14 删掉 orca（`1dd40286`）。设置单独开窗口（`9ea444c1`），两个会话可以并排（`56d11811`）。
  3. **语音主控和整机访问**。语音主控在 Pi 上跑（`1c98f13d`、`358d229d`）。整机访问用 `rt.fleet-*`（`85e9eae5`）。会话事件订阅 `a262eed6`；同账号配对后双向授权 `eaa89fe4`。
  4. **原生 iOS**（`42124953` 起）和**原生 Android**（`230d7d80`、`7e225a87`）。
  5. **账号空间和面向公网的独立中转**：项目权限、角色、审计、加密备份，Caddy 配 HTTPS/WSS（`ea3522dc`，`studio/deploy/independent/`）。
  6. **模型接入**。Antigravity 走 ACP（`e0840ed9`）；跨模型交接 `5f8729a3`；Pi 渠道 `1a0361fd`；CC Switch `5575a883`；FastShell（默认关，`dcccfd6d`）。我们 `plans/later/fastshell.md` 里收的「别人那份 AMO 的交接文档」就出自这个分叉。
  7. **会话协作**：侧聊 `sideOf`（`6fb447d8`）、项目直接对话（`7718bab7`）、小队和工作台（`f590a126`）。
  8. **macOS**：钥匙串 `2aa21b90`，Apple 芯片打包 `42999aca`。
- **Host 结构基本没动**：还是 `core/feature.ts` + `features/*` + `runtime/*`。features 多了 voice、fleet、antigravity、teamAccount、fastShell 等，runtime 多了 `pi/`、`antigravity/`。我们 11-23 之后加的 accounts、agy、scratchpad、readonlyBatch，对方没有。

## 二、问题 1：它的 iOS / Android 能不能对接我们的 master

### 技术栈（看代码确认）

| | iOS `studio/ios` | Android `studio/android` | 我们的 KMP `studio/mobile` |
|---|---|---|---|
| 语言 / 界面 | Swift 6.0（严格并发）、SwiftUI，xcodegen 生成工程，不用第三方库 | Kotlin 2.4.10、Compose Material3，OkHttp 5.3、kotlinx-serialization、Media3、Glance | Kotlin Multiplatform |
| 最低系统 | iOS 26（`project.yml:7`） | minSdk 29，target 36 | iOS 16（`project.pbxproj:158`），minSdk 28 |
| 规模 | 25238 行，47 个提交（12-10～12-16） | 15966 行，4 个提交（12-15～12-16），照 iOS 一比一复刻 | 约 3700 行 |
| 模块 | AMOKit：AMOProtocol / AMOLink（`HostLink`、`RTLink`、`MockLink`）/ AMOStore（`AppStore` 1276 行）/ AMOVoice（`CallController` 1170 行）；App；Widgets | core-protocol / core-link / core-store / core-voice（纯 JVM）+ app | shared + iosApp + app |

- **功能**：此刻、任务和项目、会话目录、聊天（侧聊多标签、附件、图片、视频、文件、Markdown）、电脑页（配对、小队编辑）、审批和提问、语音通话（系统或 OpenAI 格式的识别和合成、VAD、插话、语音审批），还有「等你处理」小组件和通话实时活动。
- **没有远程推送**：代码里没有 APNs 和 FCM，`plans/ios-native.md` 里推送还开着（阶段 3）。
- **为什么不用 KMP**：对方 `plans/android-native.md` §1.1 说，旧 KMP 是 11 月的架构、有同步缺口，「80% 以上要重写」。12-15 他们定 Android 照 iOS 重做，`studio/mobile` 留着不动。

### 怎么通信（看代码确认）

- **只经中转**：先 HTTP 登录，再连 WebSocket `/api/devices/ws?device=&name=`，带 `Authorization: Bearer <key>`。没有局域网直连。
  - 断线重连按 1s<<n 退避，最多 30 秒，±20% 抖动。
  - 401、403、4001 不重连。
- **信封和我们一样**：
  - 发出 `{type:"relay", to:{account,device}, id, kind, body}`；回答是 `rt.ok` 带 `re`，电脑主动推送是 `rt.push`。
  - 另有 `hello`（检查 `version==1`）、`relay-error`、`ping`/`pong`、`presence`。
  - 对方对 `devices-protocol.ts` 只改了 3 行注释。
- **只有 TLS，没有端到端加密**，这点和我们一样：中转能看到帧的内容。
- **本机存储**：iOS 放钥匙串，Android 用 Keystore AES-GCM，`allowBackup=false`。

### 消息对照（从三个版本的 `REMOTE_KINDS` 里提出来比的）

| | 11-23 基线 | 对方 | 我们 master |
|---|---|---|---|
| `rt.*` 种数 | 31 | 39 | 34 |
| 相对基线新增 | — | `rt.side-chat` `rt.studio` `rt.inbox` `rt.model-choices` `rt.handoff` `rt.voice-open` `rt.voice-watch` `rt.fleet-watch` | `rt.decisions` `rt.decision-answer` `rt.squads` `rt.withdraw-waiting` |
| 相对基线删掉 | — | 无 | `rt.tracks` |
| 两边同名 | 30 种 | | |

- **App 实际用到的命令**：iOS 26 种，其中 18 种我们也有（list、task、items、send、approve、answer、interrupt、rename、archive、start、create、catalog、file、upload、fork、fork-turns、mcp、mcp-set），另 8 种只有对方有。Android 25 种（少 archive）。我们新增的 4 种，它们一个没用。
- **推送**：两边各 12 种，同名 10 种。只有对方有：`studio-changed`、`fleet-report`；只有我们有：`decisions`、`squads`。
- **同名但内容变了的**：
  - `rt.list`：对方加了 `{all, standalone}`，回答多 `projects`；我们的回答多 `decisionShare` / `squadShare`。
  - `rt.task`：对方加了 `sideChats`。
  - `rt.send`：对方加了 `expectedProfile` / `expectedModel` / `expectedHandoff`。
  - `rt.start`：对方加了 `workspaceId`，配合特殊任务号 `studio-standalone`。
  - 审批的 `decision`：对方多一种 `{optionId}`，我们只有 accept / decline。
- App 读 JSON 很宽松（`RemoteShape.swift` 缺字段就给默认值），多出或缺少的字段一般不会崩（推测）。

### 登录和配对（看代码确认）

- **登录**：App 直接 `POST /api/login {name,password,deviceName}` 拿 `key`。我们中转的 `store.login` 返回同样的 `{name,role,key}`。手机不经过平台，我们的 KMP 也是这样，不算违反约束 7（它管的是电脑上的工具）。
- **登录设备管理**：对方多了 `GET /api/sessions` 和 `POST /api/sessions/revoke`，我们没有。App 遇到 404 会提示「中转还没更新」，只影响设置里这一页。
- **配对**：照旧，`POST /api/devices/pair` 申请，电脑那边同意。
- **同账号自动放权**（`eaa89fe4`，12-16）：删掉了原来的整机开关检查 `this.ctx.fleet()`，现在 `fleetPeer` 只看「同账号、在配对表里」（`host/src/features/remote/grants.ts:330`）。
  - 结果是同账号的设备自动能看、能操作全部任务、项目和模型，新建也不用确认。
  - 我们 master 是「授权一台、同步给同账号的其他设备」，`rt.list` 只给授权过的任务；整机远程默认关（`plans/later/remote-machine.md`）。

### 要接我们 master，改哪几层（工作量都是推测）

| 层 | 改什么 | 粗估 |
|---|---|---|
| 手机连接层 | ① 放宽 health 检查：iOS `RTLink.swift:191`，Android `core-link/.../RTLink.kt:213`，或者在我们中转的 health 里加个别名；② 换成我们的 Bundle ID 和签名；③ Tailscale 的 100.x 地址用 http 会被拒（`AppStore.swift:343-347`，Android `AppStore.kt:1610`），szk 的 portproxy 走的就是 http | 约 0.5 天 |
| 只用基础功能 | 任务、对话、发消息、审批、提问、中断、新建、分支、MCP、文件、上传能用，但只看得到授权过的任务；要确认 iOS 审批不发 `{optionId}`；「项目直接对话」在我们这边会报找不到任务 | 1～2 天（含联调） |
| 手机补我们新增的协议 | `rt.decisions`、`rt.decision-answer`、`rt.squads`、`rt.withdraw-waiting`，以及 `decisions` / `squads` 推送（KMP 已经在用前三种） | 每端 2～4 天 |
| 电脑端补对方独有的 8 种 | 侧聊、跨模型交接、选型规则、`rt.studio`、收件箱、语音主控（对方 `features/voice` 3056 行，`runtime/pi` 1426 行，`features/fleet` 1294 行） | 数周 |
| 中转服务 | 设备通道不用改；只有 health 名字，`/api/sessions` 可选 | 很小 |

**反过来把对方的 Host 和中转远程部分搬进我们 master，不建议**：远程 feature 一共 +1225 / −297 行，牵着它的 desk、voice、fleet、pi；账号目录改成了 `%APPDATA%\AMO Studio Next Identity`；平台删了；整机开关也删了。这些都和我们的约束、决定冲突。最多按需挑几个协议字段搬（推测）。

### 能直接拿来用的

- **最值得拿**：AMOProtocol / AMOLink / AMOStore 和对应的 `core-*`，都是纯逻辑，能单测，还有 `MockLink` 演示模式。同步比我们 KMP 扎实：按会话分 `HistoryBox`，LRU 缓存 30 个会话，补缺口时按修订号去重。我们的 KMP 可以照这个改，不用换语言。
- **独立的语音部件**：`ChatDictation`（系统听写）、`VoiceActivity`（VAD）、`OpenAIAudio`、`SystemSpeech`，约 1300 行，不依赖 AppStore。`CallController` 绑着语音主控，单独拿不走。
- **Widgets**：只读 App Group 里的 `widget.json`，不链接 AMOKit，好搬；真机要开 App Group。

## 三、问题 2：amo-base 能借鉴什么

先说结论：对方的 Host 结构、界面和插件方式没有新东西（它根本没有插件机制，新功能就直接加 feature），amo-base 的分层（核心、模块进程、清单、适配器）比它好，不用换。值得借的是下面几个具体做法。

| 主题 | 对方怎么做的 | amo-base 现在 | 建议 | 理由 |
|---|---|---|---|---|
| 对端版本不齐时降级 | 每种能力一个「从哪版起」常量（`REMOTE_*_SINCE`），快照里带能力位（如 `fork?: true`）。**这套是我们 master 11-12 起就有的**（`926949df`，我们的 `protocol/src/remote.ts:524-536`），他沿用了，只新加了 `REMOTE_VIDEO_SINCE` 和语音的 `voice: 1` | `packages/client/src/protocol.ts` 有 `CoreInfo.protocol` 版本号；设计稿写了「只加不改」，没写对端是旧版时怎么降级 | **借** | 手机、几台电脑版本不齐是常态，远程协议定型前就该有 |
| 防止按过期画面操作 | `rt.send` 带 `expectedProfile/expectedModel/expectedHandoff`，和电脑上现在的不一样就拒 | 只有 `opId` 防重发（`protocol.ts:421`），没有「期望状态」 | **借** | 手机画面常常落后几秒，换了模型、交接以后照旧发会发错地方 |
| 会话事件订阅 | `features/sessions/hooks.ts`：只在状态跳变时出事件；可按 session/task/workspace/squad 限范围，带 batch/ttl/once；只能订自己派出去的会话，每个接收者最多 32 个，24 小时到期；通话期间每 12 秒续约，45 秒没续就回收（对方 `plans/done/session-hooks.md`） | 核心有「回报给上级」开关和可续读的事件流，没有通用订阅 | **借，做成模块** | 模块按 seq 续读核心事件，重启不漏；上限和续约回收正好适合手机和多端 |
| 跨模型交接 | `SessionBinding`（bindingId、generation、namespaceFingerprint）、`SessionHandoff`（full/delta、包含和省略的条目、payloadHash），`WriteGuard` 丢掉旧绑定迟到的写入 | 设计稿：会话固定一个适配器，带着历史换过去由模块做 | **借思路，不进核心** | 等做交接模块时，记录字段和「旧代次的回调一律丢弃」可以直接照用 |
| 语音主控 | 就是一个普通会话（Pi 渠道，放在「工作台主控」任务里）。手机 `rt.voice-open` 拿 sessionId，`rt.send now:true` 插话，`rt.voice-watch` 订阅（`protocol/src/voice.ts`） | 没有 | **借抽象** | 不用加特殊会话类型；amo-base 已有 steer/inject 投递，加上订阅模块就拼得出来 |
| 没有 MCP 的 agent 怎么用 AMO 工具 | `runtime/pi/amo-extension.ts` 在 Pi 扩展里把 Host 的 `/mcp` 工具一个个注册进去；口令经环境变量传，读一次就删 | 第 5 步设计 MCP 由核心开、四家接同一地址（`docs/design/step5-tools.md`，没实现） | **借，接 Pi 时用** | 做 `adapters/pi/` 时直接用；口令经环境变量这一点要过 step5「它跑的命令看不到」的测试 |
| 多空间 | `studioSpace()`：站点加账号算 sha256，定 `spaces/<id>`；没登录用 `local` | 一个数据目录配一个核心加独占锁，团队账号归应用 | **借到应用层** | amo-base 不用改，amo-studio 按登录状态挑数据目录再起核心 |
| 读额度、子代理轨迹 | Antigravity 用官方 CLI 读额度（`usage-cli.ts`），子代理活动挂在发起它的工具步骤下（`subagent-trajectory.ts`） | gemini 只用本机 agy 登录 | **部分借** | 读额度走官方 CLI 合规；CLI 的安装和更新不借（设计里归应用） |
| 侧聊、项目直接对话 | `Session.sideOf`；会话可以不挂任务、直接挂项目 | 本来就是「项目-会话」；分支还没进协议 | **以后借** | 等核心有了分支，侧聊在应用层做成一个组件 |
| Host 模块划分、FastShell、CC Switch、Studio 自更新和自登录 | — | — | **不借** | Host 结构和我们原来的一样；后几样价值小，或者违反我们的约束 |

## 四、amo-base 和新 Studio 做完后，它的手机端能不能快速接过去

**手机依赖电脑提供什么**（看代码确认）：
- **中转层**：`POST /api/login`、设备配对、`ws /api/devices/ws` 帧转发（kind 只能是 `[a-z0-9._-]`，最长 40，单帧最大 1 MiB）。
- **命令层**：上面列的 26 种 `rt.*`。
- **推送**：task、session、item、delta（不带 offset）、usage、fleet-report、granted、revoked。
- **授权**：按任务授权；同账号开整机访问时直接看对方电脑的视图。

**amo-base 里已经有的**：会话、条目、审批和提问、收件箱和四档投递、撤回和改写、可续读的事件流，Caller 里预留了 `external` 和「哪台设备」。设计稿写的「远程就是连到另一台电脑的核心」和它的整机访问是一个思路。

**还缺的**：
1. 中转隧道（把核心的 HTTP + 事件流装进中转帧）；
2. 设备身份、配对、按任务或项目给的低权限授权（access-credentials 现在只发同一个人的全权凭据）；
3. 任务、小队、事项、语音主控、交接，在 amo-studio 里都还没有（现在只有 projects、sidebar 等几个模块）；
4. 协议里没有附件、上传、读文件内容，也没有分支；
5. Pi 适配器和订阅模块；
6. 增量格式不一样（amo-base 带 offset），手机这边要改。

**快不快**（推测）：
- **兼容桥**：在 amo-studio 里写一个「rt 兼容桥」模块，把 `rt.*` 翻成 amo-base 的方法。会话类的那几种（list、items、send、approve、answer、interrupt、rename、archive、start）约几天，前提是隧道和设备授权先做好；任务、小队、收件箱、交接、语音、文件要跟着迁移进度走，按周算。
- **直连**：让手机直接说 amo-base 协议，连几台核心，在手机上合并列表，符合设计稿「手机走同一个入口」。代价是 iOS / Android 的连接层和数据层要重写，界面可以留。
- **建议**：将来走直连。现在只做一件事：设计 amo-base 远程那一段时，参考它的 `AMOLink` / `AMOStore` 和上面两条协议做法，并且从协议类型直接生成 Swift / Kotlin 类型（对方现在是手抄一份 `RemoteShape.swift`）。

## 五、Pi 是什么，他的技术选型是怎么定的（12-16 用户问的）

### Pi 是什么（看代码确认）

- **一个开源的编程 agent 命令行**，npm 包 `@earendil-works/pi-coding-agent`，版本写死 0.74.2，MIT 许可（`studio/packages/host/package.json:25`）。它下面是同一组的 `pi-agent-core`、`pi-ai`、`pi-tui`，都是 0.74.2。锁文件里还带着 `@mariozechner/clipboard`，所以它多半出自 Mario Zechner 的 pi-mono 项目（推测，没联网核对）。
- **是的，他在 Claude、Codex、DSH、Antigravity 之外加了第五种运行程序 `pi`**：代码在 `packages/host/src/runtime/pi/`（`pi-runtime.ts`、`rpc.ts`、`launch.ts`、`transcript.ts`、`amo-extension.ts`），第一个提交是 `1c98f13d`（12-10「语音主控第 1 段：Pi 运行程序……」）。
  - **进程**：每个会话起一个 `pi --mode rpc` 进程，从标准输入收一行一条的 JSON 命令，从标准输出发事件。用 Host 自带的 Electron Node 跑（`ELECTRON_RUN_AS_NODE`）。
  - **数据**：Pi 的配置和会话放在 Studio 数据目录的 `pi/agent`、`pi/sessions`，和用户自己的 `~/.pi` 分开（`launch.ts` 开头的注释）。
  - **打包**：Pi 跟着 AMO 一起打包。提交信息写的是「Pi 依赖约 147 MB」。
- **Pi 渠道**：新加一种渠道「Pi」，填地址、接口格式（`openai-completions` / `openai-responses` / `anthropic-messages` 三选一）、模型名和 Key。
  - Host 把渠道写成 Pi 的 `models.json`。Key 只放进那个会话的进程环境（`launch.ts` 的 `PiProviderDef`）。
  - 这种渠道「不出现在模型选择里」（`1c98f13d`），只给语音主控用；`1a0361fd` 加了推理强度、上下文窗口、最大输出。
- **Pi 自己没有 MCP、子代理和审批弹窗**（对方 `plans/voice-dispatcher.md` 第 4 节 P9）。
  - AMO 的工具靠 `amo-extension.ts` 在 Pi 扩展里逐个登记。
  - Pi 会话只有一个权限档「只用 AMO 的工具」（`--no-builtin-tools`：没有命令行，不能读写文件）。
- **和我们 DSH 里的 pi-ai 是一家，但不是一回事**：
  - DSH 的模型提供方 `@deepseek-ai/dsh-llm-pi-ai` 包的是 `@earendil-works/pi-ai`（`G:\PROJECT\deepseek-harness` 的 `packages/llm/llm-pi-ai/package.json:46`）。pi-ai 是这一组里「接各家模型」的库，Pi 这个 agent 建在它上面。
  - DSH 只把 pi-ai 当模型层用，agent 还是 DSH 自己的；他用的是整个 Pi agent，单独起一个进程。
  - 两边版本号对不上：DSH 克隆（10-17）声明 `^1.1.0`，他锁的是 0.74.2。原因没查。
  - 他的方案里也记了：用户 DSH 里的快速模型 `deepseek-flash` 就是用 `llm-pi-ai` 配的，和 Pi `models.json` 的写法「是同一套」（`voice-dispatcher.md` 第 4 节 P8）。

### 为什么语音主控用 Pi（有原话）

- **先定的是 DSH，同一天改成了 Pi**：`plans/voice-dispatcher.md` 第 1 节「用户定的」12-10 一行写着「主控改用 Pi。（『帮我修改计划文档，总控改用 Pi Agent』）12-10 早些时候定的是固定用 DSH；查到 AMO 接 DSH 用的接口不逐字输出之后改的」。
- **第 5 节「为什么是 Pi 不是 DSH」**，列了 DSH 经 ACP 接进来的四个问题：

| # | DSH 经 ACP 的问题 | Pi 怎么样 |
|---|---|---|
| D1 | 不逐字输出：一段回复整段生成完才给 AMO，TTS 没法边出字边念 | 逐字（`message_update` 带 `text_delta`） |
| D2 | 一轮没结束时新消息进不去，要马上说只能先取消这一轮 | `steer`（当前工具做完、下次调模型前送进去）、`follow_up`、`abort` |
| D3 | DSH 的语音 preset 在 ACP 下不能原样用 | 人设、工具直接用启动参数定（`--system-prompt`、`--tools`） |
| D4 | 版本不受 AMO 控制（用本机桌面版，会自己更新）；AMO 的 DSH 渠道只支持 Anthropic 格式 | 版本由 AMO 锁定；三种接口格式都支持 |

- **前提**是同一节「用户定的」里的两条（12-10）：「接电话的主控固定用一个程序跑，模型可以换，程序不换来换去」；用户手里有「语音模式专用的快速 LLM」的 API。
- **代价他也写了**：「Pi 的代价：没有 MCP，AMO 里没有现成的接入」。审批的问题他的处理是主控不给命令行，所以没有要审批的调用。

### 他其他技术选型的依据

| 选型 | 找到的依据 | 有没有写理由 |
|---|---|---|
| 只留 Studio，删平台、便签、中转客户端、独立 Reviewer | 对方 `plans/studio-redesign.md`「用户定的（都是 2026-12-10）」第 1 条「只留 Studio 的功能。便签、中转客户端、独立 Reviewer、平台不再交付。」第 4 条「登录、更新、数据位置、后台启停、开机启动都在 Studio 的设置里；不留 AMO 平台。」`e76aefe9` 的「为什么」也只引这一条 | **只记了是用户定的，为什么只留 Studio 没写** |
| 一步到位、不兼容旧版 | 同上第 5 条「一步到位：不考虑过渡期和还在用旧版的人，不做新旧并存的开关。」；对方 AGENTS.md「不做跨产品登录、数据迁移或兼容」 | 没写理由 |
| 新界面照 macOS 27 | 同上第 2、3 条：「界面、美术、交互不参考原版，照 macOS 27 的设计指南」「做法是换壳，不重做」 | 没写理由 |
| Studio 自己登录 | `69cc4493`「这个分支不再有 AMO 平台（用户 2026-12-10 定），登录……都要在 Studio 的 设置 → 远程 里做」；`plans/redesign/account.md`「用户定的」：凭据不进环境变量、密码不存 | 是删平台的连带结果；凭据为什么留在 `account.json` + DPAPI、不挪进凭据管理器，提交里写了理由 |
| Studio 自己更新 | `79b1a7ee`；`plans/redesign/self-update.md`「为什么选 1」：正在跑的程序文件一个不动（新版装进自己的文件夹，`current` 指过去）、只下变了的、回到上一版不用再下载；还和 Squirrel、electron-updater 比过 | **自更新本身是删平台的连带结果；用哪种更新方式，理由写得很清楚** |
| 原生 iOS | 对方 `plans/ios-native.md`「用户定的」12-10「照设计稿和计划开发全新的原生 iOS App，和语音主控一起做；设计稿第 09 节『要你定的五件事』……都『按推荐』」；设计稿 `design/ios-native/src/body.html` 技术选型表「最新的原生写法；状态变化自动驱动界面」，开头说「全部用 iOS 的系统控件，没有参考现有的安卓版和 KMP 版」 | **没留下和 KMP 比较的理由**，只说了原生的好处 |
| 最低 iOS 26 | 设计稿 `body.html:264`「iOS 26 起系统控件自带玻璃材质；团队内部用，不用照顾旧系统」；「要你定的五件事」里「iOS 26（我的建议），还是直接 iOS 27」 | 有，一句 |
| Android 也改原生、不用 KMP | 对方 `plans/android-native.md` §1.1：旧 KMP 是 11 月的架构，「80% 以上的代码都需重写」；12-15「弃用旧 KMP 安卓工程，按当前原生 iOS App 1:1 复刻」 | 有 |
| 语音主控用 Pi | 见上 | 有，最完整 |
| 会话事件订阅 | 对方 `plans/done/session-hooks.md`「2026-12-15 用户要求通话期间自动关注所有有权访问的会话，挂断即取消。监听和唤醒由 Host 管理，空闲时不需要模型反复查询。」 | 有 |
| 同账号自动双向授权、删掉整机开关 | `eaa89fe4` 的提交信息只写了做了什么。`voice-dispatcher.md` 12-10「用户定的」反而是「整机开关默认关，每台电脑由人在那台电脑上手动开一次」 | **没留下依据**，和他自己 12-10 定的相反 |
| 手机协议照哪边 | `ios-native.md` 12-10「协议以当前分支（master 系）为准」。设计稿的风险表写了「QC_master 比 origin 落后三百多个提交」，还有「origin 的整机远程方案里写的是『手机改用同一套网页界面』，和原生 App 是两条路，要有人拍板」 | 有。他读过我们的 `plans/later/remote-machine.md`，知道方向不一样 |

### 他怎么做决策（归纳，依据同上）

- **和我们是同一套习惯**：方案开头一张「用户定的」表，带日期和原话；AI 读代码写「为什么是 X 不是 Y」的对比（Pi 对 DSH、三种更新方式），人回「按推荐」。这里的「用户」是那个仓库的使用者（推测是 PCX 本人），不是你。
- **12-11 下午起，待定的事整体交给他的主会话定**：`studio-redesign.md` 记着原话「所有需要决定的事情你来决定，功能方面参考原项目逻辑，如果还是无法定夺 就选择你认为正确 你推荐的方式」。同一节还有：12-11 起「剩下的开发任务都交给 DeepSeek 的模型」，最多 3 个并发，「先全部开发完，最后集中校验一次」。12-11 一天 303 个提交就是这么来的。之后的取舍多数是 AI 定的，写在「12-11 主会话定的」里。
- **12-14 以后提交信息变短**，只写做了什么、不写为什么（`340c0d31`、`eaa89fe4`）。所以越往后，越找不到选型的依据。

## 六、他的网络怎么连（12-16 用户问的）

用户的问题：「他那边的网络连接是如何实现的？我们早期为了保证环境稳定安全用的是局域网，即使有需求，也是用 tailscale 打的。他是直接部署服务器加了新的（入口）吗？」

**一句话**：他设计的是「一台独立的公网服务器，绑一个 HTTPS 域名，Caddy 反向代理在前面，中转只听本机回环」，手机和电脑都填这个域名。**代码和文档都写明还没部署**，没有真实的域名和主机。他不用我们的 Mac mini，也没有 Tailscale 或内网穿透。局域网直连 http 的用法还留着。

### 连的是哪个服务器（看代码确认）

- **没有写死的地址**：电脑和手机都由人在登录页填服务器地址。
  - 电脑：设置 → 远程，规则在 `packages/account/src/account.ts:57-74` 的 `normalizeServer`。
  - iOS：`ios/AMOKit/Sources/AMOStore/AppStore.swift:333-352`；Android：`AppStore.kt` 里的同名函数。
  - 代码和文档里出现的 `amo.example.org` 只是示例，测试里的 IP 都是假地址。
- **不用团队那台 Mac mini**：
  - 除了从我们这里继承的历史文档，代码里没有 `172.16.8.85`，也没有 `mac` 这个 SSH 别名。
  - 他的 App 登录前要求 `/api/health` 返回 `app == "amo-studio-next-relay"`（`RTLink.swift:191`），我们的中转返回 `amo-relay`，所以他的 App 连不上我们的团队服务器。
  - 他的 `plans/release.md` 写着「当前仓库中已有的发布脚本默认值、SSH 别名、定时值守和自动打包任务均不适用于本产品。不能用这些脚本探测线上状态」。
- **现在的部署状态**：
  - 他的 HANDOFF 写「独立中转：尚未分配正式域名和部署主机。测试使用本地夹具」。
  - `plans/release.md` 写「状态：待配置……尚无指定的生产服务器、网站、下载页或发布通道」。
  - `deploy/independent/README.md` 写「当前尚未部署，`amo.example.org` 仅为示例」。
  - 他实际连过哪台服务器联调，代码里看不出。
- **没有 Tailscale，也没有内网穿透**：他新写的代码（`ios/`、`android/`、`packages/relay`、`deploy/`）里搜不到 Tailscale、frp、ngrok、cloudflared、ZeroTier。仓库里出现的 Tailscale 都在我们原来的 KMP 版（`mobile/README.md`、`mobile/iosApp/Info.plist`）和继承下来的方案里。

### 他设计的公网入口（看代码和文档确认）

| 层 | 做法 | 出处 |
|---|---|---|
| 入口 | 独立主机，A / AAAA 记录指向它，防火墙只对外开 80 / 443。Caddy 自动申请 HTTPS 证书，反向代理（含 WebSocket）到本机 `127.0.0.1:47121` | `deploy/independent/Caddyfile`、`README.md`「域名和加密入口」 |
| 中转 | 绑了域名（`--site https://…`）就强制只听回环，而且必须配注册邀请口令，否则拒绝启动 | `packages/relay/src/server.ts:196`、`:1513` |
| 站点绑定 | `publicSite()` 只收 HTTPS 域名（不收 IP、不带路径）。第一次启动把域名写进数据库，以后换了域名、换了数据库都拒绝启动 | `packages/relay/src/public-site.ts:8-31` |
| 只信代理 | `acceptsSite()`：只认 Caddy 写的 `X-Forwarded-Proto: https`，Host 和 Origin 要和站点一致；URL 里带登录密钥的请求一律拒绝 | `public-site.ts:34-42` |
| 管理页 | 公网一律 403（Caddy 和中转各拦一道），只能在本机访问；异地管理用 `ssh -L` 转发 | `Caddyfile`；`README.md` 第 4 步 |
| 认证 | 账号密码登录换 key，之后带 `Authorization: Bearer`。每次登录是一个能单独注销的会话（`GET /api/sessions`、`POST /api/sessions/revoke`），注销会同时断开 WebSocket。设备之间要配对，电脑端按任务授权；同账号设备自动全权（见第二节） | 对方 `plans/done/account-internet.md` 第二阶段；`server.ts:748-749` |
| 加密 | 只有 TLS，到 Caddy 为止。文档自己写了「代理和中转进程能够看到解密后的」内容，没有端到端加密 | `README.md`「域名和加密入口」 |
| 备份 | 每天 SQLite 快照，用 scrypt + AES-256-GCM 加密，异地保存，每月做一次恢复演练 | `README.md`「备份、校验和恢复演练」、`snapshot.sh` |
| 客户端规则 | 公网地址必须 `https://`。10.x、172.16–31.x、192.168.x、127.x、`.local`、不带点的主机名算局域网，可以用 http | 电脑 `account.ts:68-72`；iOS `AppStore.swift:343-347` |
| 局域网 | 不带 `--site` 时，中转照旧监听 `0.0.0.0` 走 http，和我们现在一样（「保留本机测试和局域网能力」） | `server.ts:1513`；`account-internet.md:14` |

- **为什么做成公网**：他的方案只写了要做什么（「新域名和新数据根目录独立配置……公网统一 HTTPS / WSS，保留本机测试和局域网能力」，`account-internet.md` 第三阶段），没写为什么不用 Tailscale 或局域网：**没留下依据**。12-14 他把 AMO Studio 定成「按全新应用开发」，公网站点是同一天（`ea3522dc`、`340c0d31`）一起做的。
- **Tailscale 在他的 App 里的情况**：100.64/10 的 Tailscale 地址和 `*.ts.net` 的 MagicDNS 名字都不算局域网，用 `http://` 会被拒（iOS `AppStore.swift:343-347`，电脑 `account.ts:68-72`）。所以照我们现在 szk 那条 http 端口转发是连不上的；要用 Tailscale，得给服务器配上 HTTPS（例如 Tailscale 自带的证书）。这是代码里的规则，没实测。

### 和我们的做法差在哪

| | 我们 | 他 |
|---|---|---|
| 服务器 | 团队 Mac mini（`172.16.8.85:47120`），只在局域网 | 一台独立的公网主机加域名，还没部署 |
| 外网 | 走 Tailscale（这台电脑做端口转发给 szk、al20） | 直接从公网进，靠 HTTPS 加账号；没有 Tailscale |
| 传输 | 局域网和 Tailscale 上用 http（Tailscale 那段由它的 WireGuard 加密） | 公网强制 https；局域网仍可 http |
| 远程默认 | 关，按账号开（10-30） | 设备配对后按任务授权；同账号设备 12-16 起自动全权，没有开关 |
| 管理页 | `http://…:47120/admin`，局域网里能打开 | 公网 403，只能本机或 `ssh -L` |
| 备份 | （这次没查我们的） | 每天加密快照加恢复演练 |

### 安全风险（推测，按代码和文档推断）

1. **暴露面变了**：中转从「局域网里的人才碰得到」变成「全网都能连上来试」。挡在前面的只有账号密码、注册邀请口令和 TLS。在他的 relay 包里搜「rate / attempt / too many / 429」，搜不到登录失败限速或锁号的代码（看代码确认，只搜了关键词）。我们的中转也没有，但我们的只在局域网里。我们的 Tailscale 先要进 tailnet，才谈得上碰到 AMO 的登录。
2. **能远程操作电脑**：手机可以让电脑上的 agent 干活、批命令（第二节）。再加上同账号设备自动全权、没有开关，账号密码一旦泄露，攻击者登录后配对一台设备，就能指挥这个账号所有电脑上的 agent。我们这边远程默认关，而且要先进局域网或 tailnet。
3. **中转能看到明文**：TLS 到 Caddy 为止，中转进程和服务器管理员能看到所有对话、命令和文件。这点和我们一样，但服务器放在公网云主机上，看到的人可能更多。
4. **他做对了的几处**：管理页不对公网开、只信同机代理的头、URL 不收登录密钥、登录会话能注销、域名绑数据库、备份加密。将来我们要开公网入口，这几条可以照着做。

## 七、风险

### 许可证和归属
- 仓库的 `LICENSE` 还是我们的 MIT（Copyright (c) 2026 kadhygh，`d6e10dcc`），对方没改。他新加的第三方组件都写进了 `THIRD_PARTY_NOTICES.md`：Orca MIT、Lobe Icons MIT、Geist OFL 1.1。
- 对方新写的代码没有另外声明许可，按仓库算是 MIT，但作者是同事、放在公司 GitLab。要拿他的代码，先跟他说一声（见「要你定的」第 2 条）。
- 对方仓库带着我们 11-23 之前的完整历史，包括 `docs/history/` 里团队服务器的内网地址和 SSH 别名。都在公司 GitLab 里，风险低，知道就行。

### 安全
- **同账号设备自动拿全部权限，没有开关**（`eaa89fe4`）。这比我们 master 宽得多，也和我们「远程默认关」（10-30）的决定冲突。借代码时不能带上这一段。
- **语音审批的危险分级只在手机上按命令文字判断**，对方自己写了「电脑端还没有危险分级」。
- **iOS 开了 `NSAllowsArbitraryLoads: true`**（`project.yml:60`）；Android 允许明文（`network_security_config.xml:4`），但代码里只对局域网放行 http；Android release 用 debug 签名（`app/build.gradle.kts:36`）。
- **没有硬编码的密钥、服务器地址或证书**：`DEVELOPMENT_TEAM: ""`，Team ID 从打包机的配置文件读。iOS 有 `RelayRedirectPolicy`，防止跟着重定向把令牌发出去。
- 中转只有 TLS、没有端到端加密，这点和我们一样。

### 和我们 7 条架构约束对照

| # | 对方 | 依据 |
|---|---|---|
| 1 工具不依赖平台 | 平台整个删了，工具和平台的分工跟着作废；`%APPDATA%\AMO\` 下的几个文件都不用了，数据目录变量改名 `AMO_STUDIO_NEXT_DATA_DIR` | `e76aefe9`、对方 AGENTS.md |
| 2 数据不放程序目录 | **遵守，还更严**：删了解压版写在 exe 旁边的默认 | `13a3f586`、`d70956f5` |
| 3 更新只由平台做 | **违反**：Studio 自己检查、下载、安装，Mac 版退出时安装 | `79b1a7ee`、`22b5c9b8`、`app/src/upkeep/update.ts`、`mac-update.ts` |
| 4 Reviewer 只有一份 | 只有一份，但不能单独用了 | `d85004ab` |
| 5 各自的版本号和改动说明 | 只剩 Studio 和中转两份，照做 | — |
| 6 重启由人点 | **遵守**：有会话在跑时拒绝重启后台，自更新也有保护 | `app/src/upkeep/host-admin.ts` |
| 7 登录只在平台 | **违反**：Host 自带登录和注册（`/api/account`，`69cc4493`），凭据在 `%APPDATA%\AMO Studio Next Identity\account.json`；「凭据不经环境变量传」保留了 | `packages/account/src/paths.ts:11` |

这些冲突只影响「把它的电脑端搬过来」。借手机端代码和协议做法不受影响。

## 八、没查清的

- 12-14 那几个大合包（`8d17ee12`、`5f8729a3`）里具体混了哪些改动，没逐个文件拆。
- iOS 审批实际发的是哪种 `decision`；我们的 Host 收到 `{optionId}` 会怎样。
- App 遇到 `rt.studio`、`rt.side-chat` 返回 `unknown_kind` 时，界面是不是都能退回不显示入口（对方 README 说会，没逐个核对）。
- 同账号设备是不是仍受远程权限上限 `permissionFor` 的约束，没追到底。
- 两端能不能编译、能不能在真机上跑：按要求没构建，对方 HANDOFF 也写明真机和公网都还没验收。
- Pi 用环境变量传 MCP 口令、读完就删，能不能过 amo-base step5 的测试，没验。

## 怎么查的

- 克隆到 `G:\PROJECT\_research\pcx-amo\amo`，没装依赖，没跑对方的任何脚本、构建或测试。把我们的 master 拉进同一个克隆的 `refs/ours/master`，用 `git merge-base`、`git diff --shortstat`、`git log` 对照。
- `REMOTE_KINDS` 的三方对照，是从 `a8a9b37a`、对方 HEAD、我们 master 的 `protocol/src/remote.ts` 用脚本提出来比的（31 / 39 / 34，同名 30）。
- 下面几处是我亲手对过的：health 检查（`RTLink.swift:191`，对方 `RELAY_APP = "amo-studio-next-relay"`，我们 `relay/src/protocol.ts:9` 是 `"amo-relay"`）、`eaa89fe4` 删了 `fleet()`、`app/src/upkeep/update.ts` 和 `mac-update.ts`、对方 AGENTS.md 的「不做跨产品登录、数据迁移或兼容」、amo-base `client/src/protocol.ts` 的 `opId`。
- 手机端和架构两部分，由两个子代理分头读代码，结论我抽查后汇总。其余文件位置出自子代理的报告，没有一条条复核。
