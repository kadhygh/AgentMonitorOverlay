# 快速命令（fastshell）

> 状态：以后推进（2026-12-09 先登记不搬；2026-12-16 R6-29 调查做完，用户定「也放到后续待做里面」）。停在：调查和推荐切片写完（下文），这个仓库里没写代码，没做小试，pcx 的数字没复跑；下面 5 个要用户拍板的点都没定。

## 用户说的

- 12-09：用户拿来别人那份 AMO 的交接文档（原样收在 [fastshell-implementation.md](fastshell-implementation.md)），定先登记成「以后推进」，不动代码。
- 12-16（R6-29）：「前面说的 panchangxin amo，做了个快速命令行，看下他怎么做的，我们能不能做个测试功能拿过来用。以及加上需要用的模型」。看过调查结论后：「也放到后续待做里面」。

## pcx 的做法和演进（R6-29 只读查的）

panchangxin/amo（本机克隆 `G:\PROJECT\_research\pcx-amo\amo`，查时 origin/HEAD = `7447e79a`，分支 feat/voice-ios-native）。快速命令是 Host 里的一组 AMO MCP 工具，给 agent 用，不是人用的命令框；「设置 → 测试功能 → 快速命令」默认关。

- `dcccfd6d`（12-09）首版：`shell_run`、`shell_batch`，每会话常驻最多 4 个 Git Bash，Windows 上一个常驻 PowerShell broker 用 Job Object 管进程树。就是 12-09 收进来的那份交接文档。
- `33b5c105`（12-16）：加 `shell_slice`（Host 内存里按行读多段，不经 shell）、`shell_analyze`（TS 提纲、关键词计数）、`shell_output`（截断输出分页续读）、`shell_batch` 的 `jobs`（after / after_any / stdin_from 依赖）、`shell_session`（后台任务，最长 1 小时）、文件缓存。
- `f0e6f4d5`（12-16）：把 fastsh 1.5.0 的 Rust 核心（上游 QwinkleTee/fastsh `79660f3`，MIT，依赖里有 deno_task_shell）编进 Host 的 `dist/native/amo-fastshell.exe`，启动前核 SHA-256；简单命令（cat、head、wc、`sed -n`、rg、printf…）在 Rust 里直接跑，管道、重定向、变量展开仍走 Git Bash。Rust 37,621 行，Host 侧 TS（不算测试）2,575 行。构建要 Rust 1.96+ 和 MSVC（本机 12-16 是 rustc 1.93.1，不够）；最终用户不用 Rust。
- 怎么接进模型：只靠 AMO 的 MCP 服务，不替换 shell。Codex 额外在服务器说明里给出代码模式下的完整调用名示例（pcx `studio/packages/host/src/mcp/instructions.ts` 的 `CODEX_FASTSHELL_INSTRUCTIONS`），让模型在同一次 `functions.exec` 里直接调，不先查 ALL_TOOLS——实测去掉多出来那一轮的就是这一条。
- 审批：所有工具 `autoApprove: true`（pcx `features/fastshell/mcp.ts`）。按会话权限分档（pcx `features/fastshell/permission.ts` 的 `accessMode`）：Claude 全部允许、Codex never + danger-full-access、DSH 完全访问 → 原样 Bash；只读、计划 → 不给；其余 → 白名单简单读（git status/diff/log/show 带安全参数、rg、fd、cat、head、wc、ls）。不经过我们这种审批规则。
- 给哪些模型：一个总开关，不按模型或渠道开关。给 Claude、Codex、DSH；Pi、Antigravity、只读会话、远程副本不给（pcx `features/fastshell/service.ts` 的 `offeredDuringDiscovery`）。
- 没有 native 程序时，进程清理服务仍退回 PowerShell `-EncodedCommand`（pcx `features/fastshell/windows-jobs.ts:138`）。

## pcx 自己量的数字（没复跑）

都出自 pcx `studio/plans/fastshell-eval.md`，样本都小：

| 时间 | 测的是什么 | 结果 |
|---|---|---|
| 12-09 | Codex，同一任务 126 条命令，每组 1 次 | 原生 8 分 24 秒，快速命令 4 分 43 秒 |
| 12-09 | 代码清点，gpt-6.2-sol low，每组 3 次 | 快速命令更慢：11.04 s，原生加并行提示 8.23 s（模型先查了一次 ALL_TOOLS） |
| 12-16 | 加调用示例后指定工具，gpt-6.3-astra high，每组 5 次 | `shell_slice` 8,617 ms，原生 10,880 ms |
| 12-16 | 只切开关、模型自己选工具，8 对 | 整轮中位 9,562.5 → 8,118.5 ms（−15.1%），工具耗时 272 → 16 ms；开启组 7/8 用了 `shell_slice` |
| 12-16 | Rust 核心对 Git Bash，不经模型 | 单条 printf 41.18 → 7.52 ms，三条并行 sed 91.76 → 8.35 ms；独立 fastsh 0.70 ms |

读法：省下的主要是模型少来回一轮（整轮 8–10 秒），执行快几十毫秒对人等的时间影响很小。Claude 的对照矩阵设计了没跑（周额度满），DSH 没测。

## 对模型的建议

- 默认只给本地 Codex 主会话（和「Codex 只读合批」一样），实测只覆盖了 Codex。
- Claude 先不给：原生就能一条消息并行发几条 Bash；而且 `autoApprove` 的工具进 `allowedTools`，不再经过 canUseTool（`packages/host/src/runtime/claude/claude-runtime.ts` 的 `callable(...).filter((t) => t.autoApprove)`）。
- DSH 有数据再说（pcx 给 DSH 单条上限 45 秒）。
- 小试用用户平时的 Codex 型号和强度，开 / 关至少 8 对（16 轮真 Codex），轮次用 `spikes/lib.mjs` 的 countTurn 记进 budget。

## 推荐的第一个切片（约 0.5–1 天）

不新开开关，扩展已有的「Codex 只读合批」（R5-25，`6fe4216d`，`plans/readonly-batch.md`，`packages/host/src/features/readonlybatch/`）：它已经按审批规则逐项放行、不经 shell、输出不落盘。

1. 按行读取从最多 4 项提到 16 段，共用输出预算；同一路径只读一次、去掉开头 BOM，可参照 pcx `features/fastshell/slice.ts`（148 行，MIT，注明出处）。
2. 开关开着时，Codex 的服务器说明带上 `tools.mcp__amo__readonly_batch(...)` 的完整调用示例。注意 `packages/host/src/mcp/groups.test.ts` 卡着 `CODEX_MCP_INSTRUCTIONS` ≤ 240 字符，要和原说明一起压。
3. 小试脚本放 `spikes/`，照 pcx `studio/spikes/fastshell-eval/codex-live.mjs` 的开关对照（`ranges-toggle`）写（MIT）。结果写回这份方案。

以后（1–2 天以上）：审批规则门控的命令合批——每条命令先过 R5-3 规则的 preview，全部允许才跑，每条单独 spawn Git Bash，不要常驻池和 broker。

**不搬**：Rust 核心（3.7 万行，打包机要装 Rust 1.96 和生成许可清单）；完全访问档的原样 Bash 和 `shell_session` 后台任务；截断输出落盘（临时目录最多 32 个文件，可能有密钥）；`-EncodedCommand` 的 broker。和 AGENTS.md 的架构约束没有硬冲突（临时文件在 %TEMP%），麻烦在打包链和杀毒软件。

## 风险

- **审批被绕过**：照 pcx 那样标 `autoApprove: true`，Claude 的 canUseTool、Codex 的执行策略、我们的 R5-3 规则都不经过。白名单读里的 git 虽带了 `core.fsmonitor=false`、`core.hooksPath=/dev/null`、空的全局配置，我们的只读合批方案里还是把 Git 整个排除了（hook、fsmonitor 这类可执行入口）。完全访问档虽然没多放出权限，但命令不过 Claude 的 PreToolUse hook，界面上是 MCP 工具卡不是命令卡，审计口径变了。
- **我们自己的审批缺口（没核实）**：审批规则只自动回答 Codex 的 commandExecution 请求，不回答 MCP 的请求（`packages/host/src/runtime/codex/asks.ts` 里 `plain` 只在 `item/commandExecution/requestApproval` 时算）。只读合批是 `autoApprove: false`，所以 Codex「逐条询问」档下可能每调一次都弹一张卡给人，快的那点就没了。它的 run() 已要求每项都有规则允许，在 Codex 层改成自动批准不会多放出权限——要用户定。
- **一批里有要问人的**：只读合批现在是整批不跑、回原生工具；命令合批照这个走，不做「一次问一批」。
- **时限**：Codex 单次 MCP 调用 300 秒取消；长构建、e2e 仍走原生命令。
- **依赖 Git for Windows**：找不到真实的 `usr/bin/bash.exe` 时要说清为什么用不了，不悄悄换别的 shell。
- **日志**：pcx 只记会话、调用号、耗时、退出码，不记命令和输出，可照搬。

## 要用户拍板的

1. 扩展「Codex 只读合批」（推荐），还是新开「快速命令」开关、搬 pcx 的 TS 部分？
2. 只读合批要不要在 Codex 层改成自动批准，只靠规则在内部把关？
3. Claude、DSH 给不给？
4. 小试花多少真 Codex 轮次（建议 16 轮）？
5. 以后要不要做审批规则门控的命令合批？

## 12-09 的评估（仍有效的部分）

- 早先数据只有一组、各一次，原版 fastsh 那组最后一段模型输出有 JSON 语法错误；工具卡耗时含并行重叠。
- 常驻 4 个 Bash 加一个 broker 的机器负担没量过；第一个切片不用常驻进程，绕开这一条。
- `-EncodedCommand` 被杀毒软件当木马的经过见 `packages/host/src/runtime/credentials.ts` 开头。

## 重新开工时

1. 先让用户定上面 5 点（至少第 1、2 点）。
2. 定了就挪回 `plans/`，状态改成「进行中」，按「推荐的第一个切片」做：先第 2 步的调用示例和第 3 步的小试脚本，跑完开 / 关对照再决定第 1 步和以后的命令合批。
