# 交接：AMO 的当前状态

新会话先读这份。长期有效的规则在仓库根目录的 `AGENTS.md`；这里只写**现在**的状态和还开着的事，不记改动流水（2026-11-06 用户定）：改了什么看 `git log` 和各包 `CHANGELOG.md`。

**这份有大小检查**（2026-12-08，`scripts/handoff.test.mjs`）：整份不超过 12 KB，一行不超过 600 字符，超了单测会挂。每件事最多两句：现在什么状态、下一步等谁；经过、版本号、细节写在它的方案里，这里只指过去。做完一段，只改受影响的行：事做完了删掉那一行，新开的加一行。

找功能在哪：`node scripts/nav.mjs --query 关键词`（导航索引，`docs/nav/`）。查某件事当初为什么这么做：先看 `plans/` 里对应方案开头的状态和正文的决定，再搜 `docs/history/`（以前的交接原文，最新一份 `handoff-2026-12.md`）、`plans/done/`、`docs/archive/`。文档怎么分层见 `plans/doc-architecture.md`。

## 在哪、怎么跑

| 项目 | 内容 |
|---|---|
| 开发目录 | `G:\PROJECT\AgentMonitorOverlay\studio`（桌面快捷方式「AMO Source」指这里的 `start-studio.cmd`） |
| 分支 | `master` 是主线；旧版 AMO 在标签 `amo-legacy-final` |
| 常设 worktree | 都是 master 的 detached worktree：值守目录 `G:\PROJECT\AgentMonitorOverlay-duty`（值守修问题、`release land`）、打包目录 `G:\PROJECT\AgentMonitorOverlay-release`（自动打包）。别的 worktree 是各任务自己的（`git worktree list` 看） |
| 用户在用的 Studio | 平台装的版本（`D:\TOOLS\AMO Platform\apps\studio\<版本>`），不是开发目录：在这里改代码、build 都不影响它。提交进 master 且写了「下一版」的会被自动打包发到测试通道，用户自己选装 |
| 开发版 | `npm start`（先 build 再开窗口），数据在 `studio\.data`。Host 常驻在 47900 端口；改了 Host 代码要先 `npm run host:stop` 再 `npm start` |
| 帮用户重启开发版 | **先问用户，而且只在没有会话运行时做**。步骤见下面「重启开发版的步骤」。只改界面时让用户按 Ctrl+R 即可 |
| 验证 | `npm run verify`（typecheck + vitest + build）；`npm run e2e`。都用 BelowNormal 优先级、`--maxWorkers=6`，细则在 `AGENTS.md` |
| 发布 | 都走 `npm run release`（用法在 `scripts/release.mjs` 开头，节奏见 `plans/release.md`）。各工具现在的版本：`npm run release -- status` |
| AMO 中转 | 服务在 Mac mini `http://172.16.8.85:47120/`（SSH 别名 `mac`）。部署：`npm run release -- relay-service`（会重启中转几秒，先问用户）；细节见 `packages/relay/README.md` |

### 重启开发版的步骤

1. `npm run build` → `npm run host:stop` → 结束 `electron.exe packages/app` 主进程（命令行不含 `--type=`）。
2. 备份 `.data\studio.db*` 到 `.data\backup-before-<名字>-<日期>`。
3. 在 PowerShell 里先删掉匹配 `^(CLAUDE|ANTHROPIC_|AMO_STUDIO_|NO_COLOR$|FORCE_COLOR$|COLOR$|TERM$)` 的环境变量（Claude Code 工具 shell 带的，Studio 会传给维护终端）。
4. `Start-Process node_modules\electron\dist\electron.exe packages/app`（工作目录 `studio`）。
5. 用 `.data/host-token` 在 node 脚本里查 `GET /api/state` 核对任务和会话数（不打印令牌）。

## 规则补充（`AGENTS.md` 之外的细节）

- 不改 `~/.codex/config.toml`、`~/.claude/` 设置、用户已有的凭据条目（Studio 只写用户在 设置 → 模型 加渠道时的 `channel-<id>` / `channel-<id>-access`）。
- 测试只在 `%TEMP%\amo-studio-sandbox\` 和临时目录；端口只用 47900–47999；测试窗口不抢焦点、不开终端/浏览器、不碰剪贴板。
- 不 reset --hard、不删分支。密钥不打印、不写日志/文件/命令行。
- **真实模型额度**（`budget.json`，用 `spikes/lib.mjs` 的 `countTurn(note, provider)` 先计数再调用，以文件为准）。平时测试用 mock。
- 工具坑：heredoc 里的 Python 会吃掉 `\n`、`\v` 等转义，有转义的改动用 Edit/Write 或 `.py` 文件；Windows 文件名不分大小写（`Transcript.tsx` 和 `transcript.ts` 会撞）；跑完 e2e 用 `git checkout -- studio/screenshots/` 丢掉无意的截图变化；清理 `%TEMP%\amo-studio-test-*`、`amo-studio-e2e-*`。

## 还开着的事

2026-12-08 整理。每行：现在的状态，下一步等谁，去哪看。

| 事项 | 状态 |
|---|---|
| R4-33（进行中） | 八条维护建议 + 工作台开放 + 整机远程，一起排、分批做，领队审过节点才合：`plans/r4-33.md`。流程上的几条和调用方身份第 1 步做了（12-09）；之后换人推进，还没做的每一件怎么接在它的「交接」一节 |
| 审批规则（R5-3） | 第 1 步在分支 `studio/r5-3`（四家接上、审批卡、设置页），交领队审，没合 master：`plans/permissions.md`。第 2 步（领队提议）用过再做 |
| 架构和维护流程评估 | 12-08 出了报告，结论是不做大的整理、改流程：`plans/architecture-review.md` |
| 架构调整（R5-22） | `plans/core-plugins.md` 是草稿（12-10 谈的），按小迭代推进。第 0 版做完（R5-23，四个数见 `plans/core-plugins.md`），下一步第 1 版会话基础；普通会话的工具说明离上限（18400）只剩 18 字节，第 1 版要先处理 |
| 文档整理 | 11-06 做完。每批文档改动后照 `plans/doc-architecture.md` 的 3 个问题复测 |
| Host 结构 | 8a–8c 在 master；剩一个 8 个 feature 的环组没开工，拆法在 `plans/host-structure.md` |
| 中间层主线 | 11-19 定先只试白板，由「AMO迭代」专题的主控推进；全景的原型在 `plans/later/userlayer/` |
| 全景和脉络 | 12-10 从主线拿掉（R5-23），原样在标签 `archive/panorama-tracks`（本地，没推送），说明在 `docs/archive/panorama-tracks.md` |
| 白板 | 在测试功能「白板」后面，等用户用真任务试；要定的在 `plans/whiteboard.md`「还要用户用过再定的」 |
| 工作台（desk） | 都在测试功能「工作台」后面，等用户真用：`plans/desk.md`、`plans/desk-squads.md`、`plans/squad-view.md`、`plans/done/desk-windows.md`、`plans/done/desk-components.md` |
| 工作台开放 | `plans/desk-open.md`（R4-26）：服务借小队领队的身份调 AMO 工具，用户 12-08 定了照建议做第 1 步，服务这边没写代码。它接在 `plans/callers.md`（调用方身份）上，那边第 1 步做了（12-09），下一步见 `plans/r4-33.md`「交接」的 E |
| 领队对话分流 | 三步做完（`plans/done/lead-talk.md`），等用户在真的小队里用 |
| 小队计划 | `plans/squad-plan.md`：第一批（背景、角色预设、沟通规矩、进度摘要，R5-27）做完，等在真的小队里用，看领队照不照新规矩做。计划引擎在出规格，和用户细聊后再做 |
| 协作（cowork） | 到 11-27 的改动都发了测试通道，还没用真模型跑过，等用户真用（`plans/cowork.md`） |
| 协作「要你看」降噪 | 已部署，真协作里还没用过；用过没问题就把 `plans/cowork-attention.md` 挪进 `plans/done/` |
| 交流框架 | 六步 11-25 都发了测试通道，等用户用后的反馈；后面几步等白板升到任务级（`plans/collab-framework.md`，`plans/amo-collab-next.md` 待确认） |
| 留言直接送达 | 11-25 做完，等用户用；没做完的在 `plans/mail-release.md` 末尾 |
| 审阅进度 | 第二版在测试功能「审阅进度」后面，等用户用过再调；已知问题和没做的在 `plans/review-progress.md` |
| 会话和文件怎么存 | 修法 A–F 和保留时间都做完（`plans/session-storage.md`、`plans/done/retention.md`）；攒几天「Host stalled」的记录，再判断要不要只读工作线程 |
| 多账号和额度栏 | 代码做完；还差用真的 Gemini 账号验一次切换后接着原来的会话（`plans/multi-account.md` 最后） |
| Gemini（agy） | 12-09 起是常规渠道（R5-18，不再在测试功能里）。真模型那一段暂停，等用户有第二个 Google 账号；待验证的在 `plans/agy.md` |
| AMO MCP 瘦身 | 第一批（工具按组给）在 master；说明写短、界面和模板没做（`plans/mcp-size.md`） |
| 中转「传文件」 | 做完；两台真电脑之间、大文件、断网续传没试过，等用户用（`plans/done/relay-file-transfer.md`） |
| 远程会话 | 已发布，等用户用两台真电脑验收（`plans/done/remote-session.md`）。以后的方向「整机远程」：`plans/later/remote-machine.md`，12-09 照成品谈了一轮后用户定以后推进（先用一周、先铺好底层），没开工 |
| Android | 工程在 `mobile/`；真手机和 Tailscale 实网没测（`plans/done/android-studio.md`） |
| 手机端小队（R6-17） | 12-15 定在现有 KMP + `rt.*` 上先做决策卡，领队审过后再做只读小队，见 `plans/mobile-squads.md` |
| iOS | 等 App Store Connect API Key；打包机上 LaunchAgent 的残留等用户点头删（`plans/ios.md`） |
| AMO 平台 | `plans/amo-lan-platform.md`。「用完整包更新」没在用户机器上真点过；展示站统一的更新记录页没做 |
| @ 子会话 | 在 master，小队里也有（领队设定队员的模型，R6-8）。真 Claude 开 Fast、真模型会不会带 `setup`（领队用 `desk_session_start` 带）没验证（`plans/done/subsession-mention-2026-11-05.md`、`plans/done/squad-mention.md`） |
| 以后推进 | 谈过、现在不做的在 `plans/later/`，`README.md` 有清单 |

## 已知问题

偶发的测试失败记在 `plans/maintenance.md`。下面是长期留着的：

- `runtime/codex/server-manager.test.ts`：自动打包时排除在外（`release.mjs`），等它稳定一阵再定要不要放回去。原因（app-server 后台的 git 继承了监听端口）见 `docs/history/handoff-2026-12.md`「已知问题」。
- `runtime/dsh/dsh-runtime.integration.test.ts` 的「session_start with write in a folder not set up」在全量 vitest 负载下偶尔超时，单独跑能过，原因没查。
- 端到端里 Claude 的 mock 配置没法向 Claude Code 要型号列表（会超时），所以测试模式给 mock 配了内置列表（`packages/host/src/bin.ts`）。
- Studio 里 agent 的命令 PATH 去掉了 WindowsApps，用不到应用商店版的 `pwsh`、`python3`、`winget`（本机 `python`、`node`、`git` 不受影响）。
