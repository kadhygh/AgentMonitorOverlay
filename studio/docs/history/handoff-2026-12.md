# 交接记录：2026-12-08 瘦身之前的 HANDOFF 原文

> **已归档（2026-12-08）**：`studio/HANDOFF.md` 从 11-06 的 8.4 KB 长到了 24 KB，R4-33 把它瘦回每件事一两句（`plans/architecture-review.md` 建议 6），并加了大小检查（`scripts/handoff.test.mjs`）。下面是瘦身之前的全文，原样留着：各件事的经过、当时的版本号、没验的细节在这里和各自的方案里查。现在的状态以 `studio/HANDOFF.md` 为准。

---

新会话先读这份。长期有效的规则在仓库根目录的 `AGENTS.md`；这里只写**现在**的状态和还开着的事，不记改动流水（2026-11-06 用户定）：改了什么看 `git log` 和各包 `CHANGELOG.md`。做完一段，只改下面受影响的行（状态变了、事做完了就删掉那一行、新开的事加一行）。

找功能在哪：`node scripts/nav.mjs --query 关键词`（导航索引，`docs/nav/`）。查某个功能当初为什么这么做：先看 `plans/` 里对应方案开头的状态和正文的决定，再在 `docs/history/`（11-06 之前的交接记录：`handoff-2026-10.md`、`handoff-2026-10-late.md`、`handoff-2026-11.md`）、`plans/done/`、`docs/archive/`（/loop 时期）里搜。文档怎么分层见 `plans/doc-architecture.md`。

## 在哪、怎么跑

| 项目 | 内容 |
|---|---|
| 开发目录 | `G:\PROJECT\AgentMonitorOverlay\studio`（桌面快捷方式「AMO Source」指这里的 `start-studio.cmd`） |
| 分支 | `master` 是主线；旧版 AMO 在标签 `amo-legacy-final` |
| 常设 worktree | 都是 master 的 detached worktree：值守目录 `G:\PROJECT\AgentMonitorOverlay-duty`（值守修问题、`release land`）、打包目录 `G:\PROJECT\AgentMonitorOverlay-release`（自动打包跑 `release auto --if-due`）。别的 worktree 是各任务自己的（`git worktree list` 看） |
| 用户在用的 Studio | 平台装的版本（`D:\TOOLS\AMO Platform\apps\studio\<版本>`），不是这个开发目录：在这里改代码、build 都不影响它；提交进 master 且写了「下一版」的会被自动打包发到测试通道，用户自己选装 |
| 开发版 | `npm start`（先 build 再开窗口），数据在 `studio\.data`。Host 常驻在 47900 端口；改了 Host 代码要先 `npm run host:stop` 再 `npm start` |
| 帮用户重启开发版 | **先问用户，而且只在没有会话运行时做**。`npm run build` → `npm run host:stop` → 结束 `electron.exe packages/app` 主进程（命令行不含 `--type=`）→ 备份 `.data\studio.db*` 到 `.data\backup-before-<名字>-<日期>` → 在 PowerShell 里先删掉匹配 `^(CLAUDE|ANTHROPIC_|AMO_STUDIO_|NO_COLOR$|FORCE_COLOR$|COLOR$|TERM$)` 的环境变量（Claude Code 工具 shell 带的，Studio 会传给维护终端）→ `Start-Process node_modules\electron\dist\electron.exe packages/app`（工作目录 `studio`）→ 用 `.data/host-token` 在 node 脚本里查 `GET /api/state` 核对任务和会话数（不打印令牌）。只改界面时让用户按 Ctrl+R 即可 |
| 验证 | `npm run verify`（typecheck + vitest + build）；`npm run e2e`（Playwright project：`studio`、`notes`、`reviewer`、`relay`、`platform`）。都用 BelowNormal 优先级、`--maxWorkers=6` |
| 发布 | 都走 `npm run release`（用法在 `scripts/release.mjs` 开头，节奏见 `plans/release.md`）。自动打包每 60 秒跑 `release auto --if-due`，只发「下一版」里有条目的工具。各工具现在的版本：`npm run release -- status` |
| AMO 中转 | 服务在 Mac mini `http://172.16.8.85:47120/`（SSH 别名 `mac`）。部署：`npm run release -- relay-service`（会重启中转几秒，先问用户）；底层命令和服务器上的位置见 `packages/relay/README.md` |

## 规则补充（`AGENTS.md` 之外的细节）

- 不改 `~/.codex/config.toml`、`~/.claude/` 设置、用户已有的凭据条目（Studio 只写用户在 设置 → 模型 加渠道时的 `channel-<id>` / `channel-<id>-access`）。
- 测试只在 `%TEMP%\amo-studio-sandbox\` 和临时目录；端口只用 47900–47999；测试窗口不抢焦点、不开终端/浏览器、不碰剪贴板。
- 不 reset --hard、不删分支。密钥不打印、不写日志/文件/命令行。
- **真实模型额度**（`budget.json`，用 `spikes/lib.mjs` 的 `countTurn(note, provider)` 先计数再调用，以文件为准）。平时测试用 mock。
- 工具坑：heredoc 里的 Python 会吃掉 `\n`、`\v` 等转义 → 有转义的改动用 Edit/Write 或 scratchpad 里的 `.py` 文件；Windows 文件名不分大小写（`Transcript.tsx` 和 `transcript.ts` 会撞）；跑完 e2e 用 `git checkout -- studio/screenshots/` 丢掉无意的截图变化；清理 `%TEMP%\amo-studio-test-*`、`amo-studio-e2e-*`。

## 还开着的事

| 事项 | 状态（2026-11-06 核对） |
|---|---|
| 文档整理（Archify 三层） | 11-06 用户审过，合进 master：HANDOFF 瘦身、导航索引 `docs/nav/`（`node scripts/nav.mjs`）+ 锚点测试、plans 只留决定、`plans/later/` 放以后推进的。维护办法和对比实验在 `plans/doc-architecture.md`；以后每批文档改动后用里面的 3 个问题复测 |
| Host 结构 | `plans/host-structure.md`：8a–8c 已合进 master；剩一个 feature 环组 {collab、gitreview、projects、remote、review、sessions、tasks、viewpacks}，拆法写在方案里，没开工。项目梳理总表 `plans/done/cleanup-2026-11.md` |
| 中间层主线（11-19 定） | 用户定「AI 写结构化状态、人看和批注」先只试白板，别的版本停下或并进白板（盘点在主工作区 `out/html/amo-iteration-inventory.html`，不进仓库）。由「AMO迭代」专题的主控会话推进，决定记在专题文档「决定记录」。全景挪进了 `plans/later/userlayer/`（分支 `studio/panorama` 多 4 个提交，不合、不删） |
| 脉络（tracks） | **11-20 冻结**：楼的开关和代码留着、不再加东西，删不删等用户说；顶楼画布并进白板（`plans/tracks.md` 开头）。以下是冻结前的记录。11-09 开工，`plans/tracks.md`。第 0 步（测试功能「开发中」标签、「脉络」开关）合进 master，随 Studio 测试版发；之后在 worktree 里用开发界面目录迭代（worktree 和分支 12-07 删了）。11-15：界面示例 v7（楼）和 alt（并排立面）做完，成品在主工作区 `studio/out/tracks/proto-v7.html`、`proto-alt.html`（原型脚本在主工作区 `studio/out/tracks/prototypes-from-worktree/`，不提交）。同一天用户定直接走 v7：「脉络会话」第一版合进 master（对话上方「对话 | 脉络」+「脉络会话」勾选；楼是 Host 从会话记录现算的，AI 用 `track_note` 写每轮标题和「要点」；楼的页面是 `packages/ui/tower.html`，在 iframe 里），11-16 用户用过之后：点卡片改成会话弹窗、导航和坐标挪了位置，并说「脉络可能没那么方便，顶楼有必要，先不删、再用一段时间」——楼先留着不再加东西。同一天用户又要弹窗能拖出主窗口：会话弹窗改成独立的系统窗口（`app/src/round-window.ts`、`ui/src/tracks/RoundApp.tsx`；对话的接线从 `TaskPage.tsx` 抽成了两边共用的 `task/SessionThread.tsx`），随 Studio 0.9.74 发到测试通道。等用户在真屏幕上用：拖到别的显示器、记住的位置、和主窗口的前后关系、焦点都只有 e2e（窗口在屏幕外）验过；开着弹窗退出会卡住的原因没查到，现在是退出前先关弹窗（`before-quit`）。没做的列在 `plans/tracks.md`「脉络会话（楼）」末尾。**11-16 晚用户换了方向**：楼层去掉，只留顶楼，顶楼改成 CSS 3D 的画布，数据用白板的节点（`plans/tracks.md`「顶楼画布」）；HTML 原型在 `studio/out/tracks/roof-canvas.html`，等用户看过、答完原型页末尾的五个问题再接进 Studio |
| 白板（whiteboard） | **中间层主线**（11-19），「AMO迭代」主控会话 11-19 起在用，摩擦记进专题文档。11-16 用户提的：AI 写、人只看和批注的会话工作白板，`plans/whiteboard.md`（代码里叫 whiteboard，board 是看板）。第一版在测试功能「白板」后面（Studio 0.9.73 起）：AI 用 `whiteboard_update` 写节点、`whiteboard_view` 可以自己给画它的 HTML，人在节点上或任意位置写批注、随下一条消息带给 AI。入口：设置 → 测试功能 →「白板」，会话对话上方那一行的「白板」→「开白板」（用户 11-16 问过入口，已答，还没说用得怎么样）。等用户用真任务试，要定的几条在方案「还要用户用过再定的」（最要紧：真模型会不会勤快地写、多花多少 token，没验证）；之后是任务级的白板 |
| 工作台（desk） | 12-01/02 用户提的：整个 AMO 一张工作台，一个专门的工作台主控写页面、替人在各个项目里派活，`plans/desk.md`。第 1–3 步（文件夹 + git + `_amo/` 快照、页面和 `window.amo`、主控的 5 个 `desk_*` 工具）12-02 合进 master，在测试功能「工作台」后面；真模型场景 `spikes/desk-scenario/`（Sonnet、DSH 内置 DeepSeek 各 20/20）。等用户真用；下一步是把 AMO 维护搬进来（第 4 步）和兜底检查（第 5 步）。小队（调度 / 领队 / 队员，`plans/desk-squads.md`）两批都合进 master（12-03、12-04）：人也能在会话菜单、新建任务页起小队，提问卡片标小队，三档默认只在交接或卡住时叫醒领队；真模型下的角色卡、工具清单刷新没验。团队共享的那份在 `plans/later/desk-team.md`。工作台窗口（`plans/done/desk-windows.md`）12-03 四批都合进 master：页面和会话（工具组 `window`，要 `amo_tools` 加载）能开独立窗口（HTML 或会话的对话，钉住、置顶、重启恢复、窗口之间传 JSON），主控对话改成窗口（Ctrl J）；还在测试功能「工作台」后面，等用户用；「没钉住时点回 AMO 收起」和拖动、改大小只有手动看过。worktree `AgentMonitorOverlay-desk`（分支 `studio/desk`）已合进 master。工作台组件（页面留着、快照直接给、AMO 托管工作台服务）12-07 四批都合进 master，`plans/done/desk-components.md`：等调度让 desk-data 认 `AMO_SERVICE_PORT`、`AMO_SERVICE_TOKEN`，页面换用 `amo.data`、`amo.services`；用户真实的 desk-data 还没由 AMO 起过。小队改版（R3-25，`plans/squad-view.md`）：会话可以没有任务，小队当 task 的变种（归档不解散），先只在测试通道，什么时候转正式由用户定；小队界面（第 3 批，R4-2：小队页、左栏「小队」、列表成组、Focus 一块）12-07 做完，等用户用。工作台开放（R4-26，`plans/desk-open.md`）：12-08 晚改成更短的一条路（服务借小队领队的身份调 AMO 工具），等用户定 3 条，没写代码 |
| 协作（cowork） | 11-23 用户从「步长太大、审核爆炸」谈出来的：中转上一个协作，人和各自拉进来的 Studio 会话一起推进一件事（群聊、子会话弹窗、@ 才叫醒 AI、白板弹窗多人同时改），中转客户端同时整体换成原型 A 的布局。`plans/cowork.md`；11-23 第一版合进 master、中转服务部署、测试包发出（用户授权做完直接发，回来一起审）。真模型场景 `spikes/cowork-scenario/`（报告在主工作区 `studio/out/cowork-scenario/`）。11-24/25 换成事项架构（见下一行），中转服务 0.7.20 + Studio 0.9.85 发测试通道，用户 11-26 装来试；怎么测在 `plans/collab-round-report.md`（旁边有 HTML）。11-26 用户看了「gemini优化」的分析后定「a b c d 都做」（问自己的人走会话卡片、撤掉推断自动知会、板和群聊瘦身、事项默认展开对话），`plans/cowork.md`「11-26 定」；四条都做完、合进 master，中转服务 0.7.22（`cowork: 3`）+ Studio 0.9.91 发了测试通道（11-26）。同天用户重捋常规流程（`plans/cowork.md` 开头「从对话里拉起协作」，以它为准）：通用的选会话 / 新建会话组件（`ui/src/sessionpick/`）、问人（cowork_ask 问任何人、多题卡片、没 AI 的人在中转答）、从对话里拉起协作（`cowork_start` + 开启协作窗口 + 邀请），加中转头像（按对话分色、AI 带主人角标），都合进 master，中转服务 0.7.23（`cowork: 4`）+ Studio 0.9.93 发了测试通道。11-27 用下来又改（`plans/cowork.md`「11-27 用下来要改的」）：问题卡片人能「不答了」、AI 能撤回和修改；30 条暂停看得见（横条、是谁的 AI、让 AI 继续、还剩 N 条点了清零）；协作列表的数字改成「要你看」、结束的协作不算——中转服务 0.7.24（`cowork: 6`）+ Studio 0.9.95（自动打包发的）。都还没用真模型跑。分支 `studio/collab-gates`、`collab-view`、`cowork-avatars`、`session-picker`、`ask-people`、`cowork-start`和更早的 `studio/cowork` 那几个都已合进 master，分支和 worktree 都删了 |
| 会话和文件怎么存（R4-13） | 12-08 查完，`plans/session-storage.md`：大数据下还有哪些操作会卡住 Host、和 t3code 的对照、修法 A–F。A–F 12-08 都做了。保留时间、自动归档、自动删除 12-08 做完（R4-19，`plans/done/retention.md`）。新的「Host stalled」行攒几天后，用它判断要不要只读工作线程。 |
| 多账号切换和额度栏（R4-9） | 代码做完，`plans/multi-account.md`。还差用真的 Gemini 账号验一次切换后接着原来的会话（等用户方便，怎么验写在方案最后）。 |
| 领队对话分流（R4-14） | 12-08 用户选定，`plans/done/lead-talk.md`：队员和领队的来往移到聊天上面一条「小队动态」，问题钉在输入框上面，人回来有小结。三步都做完了，等用户在真的小队里用：看领队会不会把问题只写在回复里（那样会留在动态里，人看不到）。 |
| 协作「要你看」降噪（R3-14） | 12-04 用户定，`plans/cowork-attention.md`：自己的 AI 回了、标了处理了、在事项里说了话的，不再算人的「要你看」，折在面板底下「你的 AI 处理了 N 条」；知会、提问、闸门、手改的等人、AI 暂停照旧叫人；「事项 N 关了」有主控的只给主控。中转服务 0.7.25 已部署（`cowork: 7`，12-04）；Studio 只多主控卡一句话，随下次发布。R3-19（问你的问题被自己 AI 的回复盖成「叫你来看」）已修，只改中转服务和客户端，中转服务 0.7.26 已部署（12-04）。**真协作里还没用过**，用过没问题就把方案挪进 `plans/done/` |
| 交流框架（事项 / 消息 / 板） | 11-20 起后面几步等白板升到任务级再定，第一版照常用（`plans/collab-framework.md` 开头）。11-15 和用户谈定概念，`plans/collab-framework.md`；第一版合进 master（消息带来源 `origin`、对话里折叠成一行、「脉络」开关后的事项清单；打字时不插队用户当天说先去掉，改成设置里脉络那一页默认关的选项；这条线上做到一半的东西以后都先放那一页）。11-24/25 用户定「趁现在落完整的交流架构」，分六步（方案「本轮分六步」），11-25 全部合进 master 并发测试（中转服务 0.7.20、Studio 0.9.85）：事项状态由事件推、回执、待我处理（人看的页面、Focus 那一行 11-25 用户又让去掉，有要看的在中转里看；接口和巡检留着，等中转稳定再定放不放进 Focus，方案「Studio 里「待我处理」的接口」开头）、主控 / 执行 / 任务主控的角色卡、巡检、闸门、AI 之间带来源问答、板由事项算出来、拖卡和改事项的锁；本机留言成了事项里的消息。AI 这边的规格 `plans/collab-agent-spec.md`（真模型改到 v6，再按真 Host 联调改了几处，记在它「v6 之后定的」「11-25 联调」）；成果和怎么测 `plans/collab-round-report.md`。等用户真用后的反馈；已知：gpt 当主控 token 高、常不写来源（建议主控用 Claude），对方主控回执行贴的提交会白叫醒执行一次。后续 AMO 怎么借鉴这套：`plans/amo-collab-next.md`（待确认，末尾三个问题）。顺带谈的审阅进度见下一行 |
| 留言直接送达（mail-release） | 11-25 用户定、当天做完，Studio 0.9.88 发测试通道，等用户用：留言一律直接送进对方的对话，放行只剩「会话设了先问」和「没有会话可送」两种，「先问」从任务挪到会话，`mailbox_read` 换成 `mailbox_mark`，0.9.85 迁移误标的旧留言改成「旧留言、没送到」。真模型（sonnet、dxx-ds、gpt6.2sol）各跑一遍全过（`spikes/mail-release-scenario/`）。没做完的在 `plans/mail-release.md` 末尾 |
| 审阅进度（review-progress） | `plans/review-progress.md`，对话这一块在测试功能「审阅进度」后面。11-16 一天里换成第二版，在 master（`153a3139`），等自动打包发测试版（「下一版」里有条目）：回复右边一条竖线，左键标读到哪一块、右键标「!」有问题，复盘里没读的块带底色，不自动记、没有「审过」按钮；新标的「!」和最后一条回复读到哪随下一条消息告诉 AI。是用户看了两版演示定的（演示页在主工作区 `studio/out/review-progress/read-marks-demo*.html`，不进仓库）。等用户用过再调；没问过用户、先按推荐做的几处列在方案「第二版」里「做的时候自己定」：右键「!」只是记号不弹批注框、各条回复各记各的位置、底色只在复盘里、带给 AI 的那几行、每轮右边留的宽度。11-16 晚用户用过后：去掉复盘，竖线挪到对话区右边缘、从头到尾连成一条（演示里的方案 A），修了悬停时变灰；已提交（`f6ed17f4`，见方案「第二版用过之后」）。测试功能里它的说明还在讲已删掉的「复盘」（`packages/protocol/src/api.ts`），没改。已知问题：远程副本上标的「!」带不到 AI；回复跳转按钮盖住竖线最上面一小段。文档按节记、查看包和 Git 改动的「已看」、批注卡片还没做 |
| Gemini（Antigravity） | 11-24 开工，`plans/agy.md`。第 1 段（Host 运行时 `runtime/agy`、设置页、界面分支，测试功能「Gemini（Antigravity）」后面，默认关）、第 2 段（平台环境页装 / 更新 agy）、第 3 段（中转服务的 agy 镜像）都在 master。第 4 段（真模型）11-25 和 ybf 在协作「gemini优化」里试了一轮后**暂停**（用户：等他本机的 Google 账号能用，在本机接着测）：真机查清的（agy 对所有 MCP 工具有共用的总预算、超了从最大的挤掉；enum 空串会让整轮 400；额度用完的原话）、已合进 master 的修复（Gemini 会话里缩短 3 个长工具的说明、每轮用量 / 速度估算 / 额度用完提示 / 套餐）、还没验证的和下一步（把 agy 会话里 amo 的总量压到 35～40 KB）都在方案「真机测过的」「还没做」「还没验证」几节。协作里碰到的 cowork 问题记在 `plans/cowork.md`「协作『gemini优化』里碰到的」。12-01 本机 agy 1.5.20 查清三个问题（后台工作流的 agent 不经 ACP、推送太粗测不了速度、撞额度是一句 ⚠ 回复），修了用量口径、去掉速度、后台工作流的显示、撞额度后等额度并到点自动继续；12-01 下午用真 agy 验过后台工作流的显示（跑完的结果在同一轮里接着说）和用量（和 agy 自己的记录对得上）；额度那天提前重置了（每周的也提前），提前继续 12-01 用户定不做；撞额度后的续接、别的额度写法、跑得久的工作流**待自然撞到时验证**，见方案「本机 agy 1.5.20 查到的」。12-01 用户定**仍是测试功能**（不转正式）；多账号、自动的 agy 调用不开浏览器、账号用不了时显示原话和验证链接已合进 master；后台工作流的 agent 照 Claude 的子 agent 显示（读 agy 自己的 `brain/` 和会话库，读不到退回原来的一行）也已合进 master，真 agy 下跑着的 agent 能不能被找到待下次真跑工作流时看；速度不做；**待真登录验证**（约 2 分钟，脚本备好了；12-01 用户：暂时没有第二个号，回头再测），见方案「多账号和登录（12-01）」。worktree 和分支（连 GitHub 上的 `studio/agy`）12-07 都删了 |
| AMO MCP 瘦身 | 11-25 复盘：AMO 的工具定义一个月从 7 KB 涨到 59 KB（69 个工具，每个会话都拿全部），Gemini 会话因此丢工具，别的会话每轮也带着。`plans/mcp-size.md`：明细、版本曲线、涨的原因、分四步的做法和估算。**第一批做完、在 master 上**（11-26）：工具按组给（`mcp/groups.ts`）、`amo_tools`、`session_start` 的 `tools`、每条消息前换清单；普通会话 17 KB、协作主控 40 KB、Gemini 协作主控 34 KB。Claude、Codex、DSH 用真模型验过；agy（Gemini）换清单、协作里的会话没用真模型跑，偏离和没验证的见方案「第一批实测」。还没做：说明写短（协作那两组最大）、界面和模板 |
| 中转「传文件」 | 11-23 做完（`plans/done/relay-file-transfer.md`）：服务 + 界面随中转服务发、外壳随 AMO 中转桌面程序发（版本见各自 `CHANGELOG.md`）。自动测试是本机的单测和三个客户端的 e2e；两台真电脑之间、经 Mac 上的服务传大文件、真实断网续传都还没试过，等用户用 |
| 远程会话 | 功能都在 master、已发布（`plans/done/remote-session.md`、`plans/done/remote-page-and-new-task.md`；11-06 加了远程任务页的被控端额度）。等用户用两台真电脑验收；会话级授权、模型细到型号、远程权限上限等用户 10-29 定先不做。12-08 谈了以后的方向「整机远程」（同账号的设备经中转直接用这台的 Host 接口，手机改用同一套界面）：`plans/remote-machine.md`，待确认、没开工 |
| Android Studio | 工程在 `mobile/`（KMP：`shared` + `app`），调试 APK 在 `mobile/out/`。真实手机和 Tailscale 实网没测（`plans/done/android-studio.md`） |
| iOS Studio | `plans/ios.md`：签名 11-03 通了（jenkins-build 钥匙串），**等 App Store Connect API Key**（打包机 `~/.amo-ios/config` 两个 ID 空着、没有 .p8），之后 validate、问过用户再第一次上传。打包机上 LaunchAgent `com.amo.ios-build` 的残留没卸（等用户点头删 Mac 上的文件） |
| AMO 平台 | 方案 `plans/amo-lan-platform.md`。11-03 的「用完整包更新」还没在用户机器上真点过（11-04 时）。11-06 起清单带更新记录（`history`）；便签、Reviewer、中转要等各自下次发布才有完整历史。展示站统一的更新记录页没做 |
| @ 子会话 | 11-05 合进 master。没验证：真 Claude 开 Fast、真模型会不会照着带 `setup`（`plans/done/subsession-mention-2026-11-05.md`） |
| 以后推进 | 谈过、现在不做的在 `plans/later/`（`README.md` 有清单）：教程第 2、5 章和产品内引导、文件快传、画布工作流、全景和三层架构（`userlayer/`）、agent 协作方向，以及几件用户定了以后再说的小事 |

## 已知问题

- `packages/host/src/runtime/codex/server-manager.test.ts` 以前偶发失败：app-server 启动后在后台 `git fetch` OpenAI 的插件市场，这个 git 继承了监听端口，`taskkill /T` 可能漏掉它。11-03 起这个测试用 `-c features.plugins=false` 启动；自动打包时还是把它排除在外（`release.mjs`），等它稳定一阵再定要不要放回去。同一个 git 也会拿着 Electron 的输出管道，让 e2e 的 `app.close()` 等到超时：11-05 起 e2e 的 `launchStudio` 在每个用例的 `codex-home` 写 `[features] plugins = false`。Studio 实际运行时照旧同步插件，碰到端口被占会换个端口重启。
- `packages/host/src/runtime/dsh/dsh-runtime.integration.test.ts` 的「session_start with write in a folder not set up」在全量 vitest 负载下偶尔超时，单独跑能过（11-05、11-06 都见过），原因没查。
- 端到端里 Claude 的 mock 配置没法向 Claude Code 要型号列表（会超时），所以测试模式给 mock 配了内置列表（`packages/host/src/bin.ts`）。
- Studio 里 agent 的命令 PATH 去掉了 WindowsApps，用不到应用商店版的 `pwsh`、`python3`、`winget`（本机 `python`、`node`、`git` 不受影响）。
