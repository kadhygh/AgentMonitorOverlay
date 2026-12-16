# 以后推进

谈过、但现在不做的功能放在这里（用户 2026-11-06 定：讨论出的功能可能做到一半，或者直接放到这个区域里，作为后续推进内容）。

- 每个功能一份 `<主题>.md`，开头一行写 `> 状态：以后推进（日期，为什么先不做）`，接着写做到哪了、剩什么，正文照 plans 的规矩只留决定和原因。
- 谈出了新功能但这一轮不做：直接在这里建一份，写清用户说了什么、谈定了哪些、还没定的问题。
- 做到一半停下：从 `plans/` 挪进来（`git mv`，用 `git grep` 把指向它的路径改掉），状态写清停在哪一步。
- 重新开工：挪回 `plans/`，状态改成「进行中」；做完照常进 `plans/done/`。
- `HANDOFF.md`「还开着的事」只写正在推进的，这里的不列，一行指过来。
- 新增或挪动时更新下面的表。

| 方案 | 是什么 | 停在哪 |
|---|---|---|
| [tutorial-onboarding.md](tutorial-onboarding.md) | 教程和产品内引导 | 教程和展示页 11-05 已上 GitHub Pages；教程第 2、5 章和产品内引导没做 |
| [lan-file-transfer.md](lan-file-transfer.md) | AMO 文件快传（局域网传文件） | 10-31 首轮调查做完。11-23 中转里做了经服务器的「传文件」（`plans/done/relay-file-transfer.md`）；独立工具和局域网直传没开工 |
| [canvas-workflow.md](canvas-workflow.md) | 画布工作流 canvasflow | 10-30 谈定方向，细节等用户想，没开工；11-20 起不另做模块，规矩留给任务级白板 |
| [turn-changes-commands.md](turn-changes-commands.md) | 本轮改动把命令改的文件也列进来 | 11-06 谈了三种做法、实测了开销，用户定先维持现状，没开工 |
| [plan-review-window-later.md](plan-review-window-later.md) | 计划窗口：远程设备和手机、和上一版对比 | 11-09 第一版（本机工作台）做完，这两项用户定先放着，没开工 |
| [mcp-sse-bridge.md](mcp-sse-bridge.md) | SSE 的 MCP 在 DeepSeek、Codex 会话里也能用（本地转接） | 11-09 先做了带不上就跳过并说明，转接没开工 |
| [agent-collab-direction.md](agent-collab-direction.md) | 后续方向：agent 协作层、任务管家 + 全景、中转协作信道、协作模板 | 11-13 只聊了方向，11-15 整理成文；第一刀和协作模板的 4 个问题没定。方向 1 的 session 卡 = 白板（11-20） |
| [desk-team.md](desk-team.md) | 团队共享工作台（放在团队服务器上） | 12-02 只提了想法；先做单机的工作台（`plans/desk.md`），没开工 |
| [model-switch.md](model-switch.md) | 换模型接着做（R3-27）：分支到别家的模型，带一份挑过的对话记录 | 12-07 方案和草图做完，三条推荐用户同意过；当天用户定四家之间切换先不做，没写代码 |
| [claude-account-safety-fixes.md](claude-account-safety-fixes.md) | Claude 官方账号用 AMO：额度不再读令牌、挡住别人用订阅、说明改写等 8 条（R5-12 的报告 [claude-account-safety-report.md](claude-account-safety-report.md) 和它的建议） | 12-09 报告做完，用户定先不做，没开工 |
| [fastshell.md](fastshell.md) | 快速命令：Host 里的 `shell_run` / `shell_batch`，常驻 Git Bash 并行跑一批命令（别人那份 AMO 的交接文档 [fastshell-implementation.md](fastshell-implementation.md)） | 12-09 用户定先登记不搬；12-16 R6-29 查了 pcx 的新版（内置 fastsh Rust 核心），推荐在「Codex 只读合批」上补一个小切片，用户定放以后推进；没写代码，5 个点待用户定 |
| [remote-machine.md](remote-machine.md) | 整机远程：自己的另一台电脑和手机用这台的整个 Studio（一个窗口按电脑筛，手机合并列表），成品预览 `remote-machine-preview.html`（不提交） | 12-08 定了方向，12-09 照成品谈了一轮；用户定先用一周、先铺好底层再想，没开工。`plans/callers.md` 第 1 步已合 |
| [codex-account-switch.md](codex-account-switch.md) | 换了 GPT 账号后看不到额度（R5-24）：换号后自动换掉空闲的 Codex 进程，GPT 那一行写「邮箱 · 套餐」 | 12-12 原因查清（Codex 后台进程只在启动时读一次登录，重启 Studio 就好）；12-13 用户定先不做，回头在新版里处理 |
| [pcx-amo-review.md](pcx-amo-review.md) | 调查同事改过的 AMO（panchangxin/amo，R6-19）：它的 iOS / Android 能不能接我们的 master，amo-base 能借鉴什么 | 12-16 调查做完，用户看过：手机端先不换（继续 KMP，先让 iOS 跑起来，借他的思路），不试接；多端等新 amo 做完后再和他谈 |
| [pcx-amo-for-amo-base.md](pcx-amo-for-amo-base.md) | 从 panchangxin/amo 能借进 amo-base 的做法，一条一节（R6-19） | 12-16 整理完；用户定先不转给「AMO 基础」小队，以后和 amo-base 那边逐条细聊 |
| [dsh-computer-use.md](dsh-computer-use.md) | DSH 的电脑操作（Computer Use）接进 AMO（R6-28）：把 DSH 0.3.0 的 `cua-mcp` 当 MCP 服务器给 Codex、Claude 会话用 | 12-16 调查做完，用户定放进以后推进；没写代码。前提是先装上 DSH 0.3.0（R6-27 修了占着 app.asar 的问题） |
| [tracks.md](tracks.md) | 脉络：会话里同时推进几件事时记台账、楼、事项清单、会话弹窗 | 11-20 冻结，12-10 归档（R5-23）：代码从主线拿掉，留在标签 `archive/panorama-tracks`，说明在 `docs/archive/panorama-tracks.md` |
| [userlayer/](userlayer/README.md) | 三层架构和 9 种表达（`README.md`）、全景（`panorama.md`）、全景的框架（`framework.md`），连同原型和预览脚本 | 11-20 从 `plans/userlayer/` 挪来：11-19 用户定中间层先只试白板。全景停在 P1，测试功能开关留着，会话抽屉在分支 `studio/panorama` 没合 |

还没写成方案的小事（用户定了以后再说）：

- 位置批注的截图（10-28：用一段时间再定；记录在 `docs/history/handoff-2026-10-late.md`）。
- 中转进会话的终端会话、普通聊天、超时提醒（10-30）。
- 类似 DSH 的插件架构（10-31，到时另起方案）。
