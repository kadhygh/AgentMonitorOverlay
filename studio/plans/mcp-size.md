# AMO MCP 瘦身：工具定义和说明太大了（2026-11-25）

> 状态：待开工。11-25 用户看到 Gemini 会话里 AMO 工具约 59 KB 后说「现在 amo 工具已经这么大了吗？复盘一下版本迭代，我觉得需要优化一下了」，要了复盘，并说「回头我会在别的 session 推进」。下面「建议的做法」是复盘会话的推荐，**用户还没定做哪几步**：开工前先和用户对一下第一批做什么。

## 为什么要做

- **Gemini（agy）会丢工具**：agy 给所有 MCP 服务器的工具一个共用的总预算，按缓存字节估在 58.5～61.2 KB 之间，超了从最大的工具开始丢，模型完全看不见。0.9.88 的真实会话里，AMO 的 session_start、cowork_matter、cowork_post 就是这样丢的（`plans/agy.md`「真机测过的」）。ybf 建议 agy 会话里 AMO 压到 35～40 KB，给用户别的 MCP 服务器留余量。
- **所有会话都在付这笔钱**：Claude、Codex、DSH 每一轮都带着全部工具定义。粗估 59 KB 约 1.6 万 token（推断），再加 instructions 和角色卡，一个 Claude 会话常驻约 64～76 KB。
- **只涨不降**：一个月里从 7 KB 涨到 59 KB，没有一次变小过。

## 量法

一个工具 = `JSON.stringify({ name, description, parameters: inputSchema })` 的 UTF-8 字节，也就是 agy 缓存在 `~/.gemini/antigravity-cli/mcp/<服务器>/<工具>.json` 的格式。代码里的量法在 `packages/host/src/mcp/tool-schemas.test.ts`（`agyBytes`），用它量 duty_save 是 2632 B，和 ybf 从 agy 缓存读到的一样。

复盘会话的脚本和原始数据在主工作区 `out/amo-mcp-size/`（`out/` 不进仓库，只在 dhy 这台机器上）：`report.md` 全文，`curve.csv` 是 80 个版本点，`tools-now.csv` 是每个工具的明细，`tool-calls.csv` 是调用次数，`estimate.mjs` 是下面各步的估算，`repeats.json` 是重复的段落。复测历史用的是 `run-tags.sh` + `tag.test.ts`：对每个版本 `git archive` 出源码，借现在的 node_modules，用 Proxy 代替 HostService 建出工具，经 SDK 列出再量。整个期间 MCP SDK 1.32.1、zod 4.6.6 没换过；在 HEAD 上和真 HostService 量的逐个字节一致。

## 现在（master 7958c299，11-25）

- **69 个工具，59037 B**：说明占 59%，参数 schema 占 34%（其中每个工具自动带的 `$schema` 一共 3588 B），名字和键占 6%。
- **工具和会话状态无关**：主控、执行、专题会话拿到的都一样。不在协作里也拿全部 9 个 cowork_*，没登录中转也拿 team_*，不在专题里也拿画布工具（调了会报错）。只有三处不同：调度会话多一个 schedule_propose；DSH 少 8 个要人先批的工具；agy 会话里 3 个最长的换成了简短说明（`mcp/agy-tools.ts`，53487 B）。测试功能「白板」多 3714 B，「脉络」多 899 B。
- **instructions 3854 B**（其中命令行适配 643 B），角色卡 1.6～2 KB，协作主控卡 7036 B（只有在协作里的会话才有）。
- **按组**：

  | 组 | 工具数 | 字节 |
  |---|---|---|
  | 协作 cowork_* | 9 | 15402 |
  | sessions | 5 | 6984 |
  | collab（mailbox 等） | 6 | 4006 |
  | 中转 team_* | 7 | 4001 |
  | duty | 3 | 3266 |
  | issues | 5 | 3243 |
  | 画布审阅 | 4 | 3211 |
  | projects | 5 | 3057 |
  | canvas | 5 | 2348 |
  | view_open | 1 | 2230 |
  | 其余 | 19 | 约 11.3 KB |

- **最大的 15 个**（字节，括号里是 10-13 到 11-25 的调用次数 / 用过的会话数）：session_start 4222（324 / 51）、cowork_matter 3792（17 / 1）、cowork_post 2870（47 / 6）、duty_save 2632（18 / 4）、view_open 2230（40 / 19）、cowork_read 2206（29 / 5）、cowork_ask 1669（4 / 2）、task_plan_propose 1552（1 / 1）、cowork_board 1415（0）、mailbox_send 1402（174 / 67）、team_ask 1293（27 / 13）、mcp_server_save 1285（10 / 4）、session_send 1224（241 / 25）、review_open 1202（10 / 7）、canvas_items_post 1107（6 / 4）。

## 怎么涨上来的

| 版本 | 日期 | 工具数 | 字节 |
|---|---|---|---|
| 1bf54005 | 10-14 | 19 | 7198 |
| ec2494b9 | 10-19 | 27 | 11911 |
| 8e91cd1d | 10-22 | 29 | 14363 |
| 5bcb4a60 | 10-28 | 34 | 20890 |
| 4cd2b38c | 10-30 | 40 | 24159 |
| 0.9.17 | 10-31 | 49 | 29801 |
| 0.9.35 | 11-04 | 53 | 34706 |
| 0.9.57 | 11-09 | 53 | 35518 |
| 0.9.64 | 11-11 | 55 | 36836 |
| 0.9.77 | 11-18 | 60 | 40351 |
| 0.9.78 | 11-23 | 66 | 46160 |
| 0.9.83 | 11-25 | 69 | 57572 |
| 0.9.89 | 11-25 | 69 | 59037 |

涨得最多的几次：

- **0.9.83，+9937 B**（`61add423`、`ce09967a`）：协作加了事项，新增 cowork_matter（3028 B）、cowork_mark、cowork_retract，cowork_post 重写后多了 1799 B。原因是把协作规格里的规则又写进了工具说明，和协作主控卡里的是同一批规则。
- **0.9.78，+5809 B**（`e666ce53`）：协作第 4 步，6 个 cowork_* 一次加上。
- **0.9.17，+5642 B**：值守、问题页、提示词模板一天加了 11 个工具；duty_save 后来又涨到 2632 B。
- **10-17 的 S16，+4713 B**：主控、拆任务、专题文档、传话。
- 10-27 画布审阅 +4118 B，10-30 中转 team_* +3269 B，0.9.77 project_* +2698 B。
- **session_start 慢慢变长**：分九次从 1416 B 涨到 4222 B，每加一个参数就加一段用法，从没删过。
- 11-18 以来 7 天涨了 18.7 KB，几乎全是协作。

## 实际用到多少（dhy 这台机器，只读查 `studio/.data/studio.db`）

- 11-11 以来 267 个会话里，用过各组的会话数：cowork_* 6 个、canvas_* 0 个、issue_* 6 个（全是维护值守）、duty_* 5 个、project_* 7 个、mcp_server_* 7 个。
- 全部历史里有 17 个工具一次都没调用过：画布写的 4 个和 callout 2 个、project_* 里 3 个、task_message、cowork_board / retract / conclude 等。
- 用得最多的：session_start 324、session_send 241、mailbox_send 174、session_archive 167、amo_whoami 123、session_tree 112。
- 只有这一台机器的数据，没有 agy 会话（ybf 的 Gemini 会话在他机器上）。

## 重复和不该放在说明里的

- **同一段参数说明写 9 遍**：coworkId 的说明在 9 个 cowork_* 里各一份，每份约 130 B，重复了 1040 B。
- **两个工具几乎同文**：cowork_mark / mailbox_mark（标处理了那段）、session_archive / session_send（「只对你开的会话」）、mailbox_send / session_send（撤回、改写排队消息）、session_start / task_plan_propose（model、effort 的写法）、review_open / view_open（「人复制批注」那段）、cowork_ask / team_ask（「然后结束这一轮」）。
- **规则写进了工具说明，和角色卡重复**：协作主控卡里已有收尾、没有新事实不发、basis、side、decided、闸门、状态由事件推。cowork_post、cowork_matter、cowork_ask 的说明又各写了一遍。`plans/collab-agent-spec.md` 第 3 节「工具对照表」讲的是什么事用哪个工具，规则在第 1、4、5 节，也就是角色卡。
- **写成了文档的说明**：session_start（说明 3602 B，report、matter、workspace、permission、effort、fast、setup、mcp、forPerson 各一段用法）、duty_save（2209 B，schedule、action、check 的完整语法）、view_open、mcp_server_save、task_plan_propose。
- **和 instructions 重复**：review_open 在 instructions 里有一段（约 350 B），工具说明又有 1202 B；canvas「人要求时才用」两边都写了；「the person approves first」一类的话出现在 11 个说明里。

## 建议的做法（复盘会话推荐，用户未定）

估算（字节）：

| 会话 | 现在 | ① | ② | ③ | ④ |
|---|---|---|---|---|---|
| Claude 执行，在专题里，不在协作（最常见） | 59037 | 54490 | 36573 | 29531 | 20988 |
| Claude 协作主控 | 59037 | 53450 | 49577 | 38677 | 33980 |
| Claude 协作执行 | 59037 | 53450 | 49577 | 38677 | 25688 |
| Gemini 协作执行 | 53487 | 47900 | 44027 | 38617 | 25661 |
| Gemini 协作主控 | 53487 | 47900 | 44027 | 38617 | 33920 |

（假设都在专题里；Gemini 会话不在专题里时，第 ② 步再少 5.6 KB。第 ④ 步把管理类算成一个约 900 B 的工具，是估的。）

1. **机械瘦身**（约 −4.5～5.6 KB，所有运行时，风险几乎为零）
   - 去掉每个 inputSchema 的 `$schema`（69 × 52 = 3588 B）。它是 SDK 列工具时自动加的，模型用不到。先确认 Claude SDK 的进程内服务器和 Codex 不要求它（未验证）。HTTP 那条路在 `mcp/amo-mcp.ts`；Claude 那条走 `createSdkMcpServer`，可能要包一层。
   - coworkId 的参数说明只留在 cowork_read 里（−1040 B）。
   - `z.number().int()` 生成的安全整数上下界（`maximum: 9007199254740991` 等，35 处，959 B）：换成不带上下界的写法，在处理函数里校验（推断：zod 4 的 `.int()` 自带这两个界）。
2. **按会话状态给工具**（普通会话 −18 KB，是最大的一步）
   - 不在任何协作里：不给 cowork_*（−15.4 KB）。
   - 不在专题里：不给 canvas_* 和画布审阅（−5.6 KB），这些工具在这种会话里本来就调不通。
   - issue_*：只给值守开的会话和 AMO 仓库里的会话（−3.2 KB）。
   - 删掉 cowork_conclude（cowork_matter close 的旧名，从没调用过）。
   - team_*：没登录中转时不给（估算里没算）。
   - **风险**：会话中途被拉进协作或专题，工具要能跟着出现。Claude 有现成的办法：`claude-runtime.ts` 改 MCP 设置时用 `setMcpServers` 把 amo 一起换掉。Codex 的 HTTP 服务器每次请求都新建，但 Codex 会不会重新取工具列表，未验证。agy 缓存工具定义，中途变了能不能生效，未验证。稳妥的顺序是：先只做开会话时就能确定的状态（专题、值守会话、中转登录），中途变化的等验证了再做；验证不了就在拉进协作的那条消息里说「工具下次启动才有」。
3. **说明只写「怎么调」**（−7～11 KB）
   - 工具说明只写这个工具做什么、每个参数的意思和取值；什么时候用、为什么、流程和规则，写在角色卡（协作规则已经在那里）或 amo_guide 的节里，说明末尾一句「用法见 amo_guide 的某节」。agy 的三个简短说明（`mcp/agy-tools.ts`）就是这个形状，可以先用到所有运行时。
   - 说明上限 600 B 时影响 18 个工具、省 10906 B；400 B 时 27 个、省 15270 B；300 B 时 35 个、省 18273 B。
   - 合并近似同文的：mailbox_mark / cowork_mark 的公共部分、session_send / session_archive。review_open 可能能并进 view_open（推断：review_open 带 file 时本来就是转成一个查看包项；合并前要确认用户在不在意「打开 Reviewer」和「打开查看包」的区别），instructions 里那段跟着改。
   - amo_guide 的 collab 节已经 13 KB（agy 版 20.7 KB），可以拆成「协作主控 / 协作执行 / 工具全文」几个小节，按需读。
   - **cowork_* 的风险要认真对待**：协作规则在协作主控卡里有原文（`collab-agent-spec.md` §1，v1→v6 真模型验收调过的），工具说明里是第二份。删掉说明里的规则，信息不丢；但 v2～v6 的修正（进度不 @ 人、没有新事实不回、关事项前先 @）是靠工具说明还是靠卡起的作用，现在分不清（推断）。所以动 cowork_* 的说明之前，先用 `studio/spikes/collab-spec-eval/` 的模拟环境把三种模型跑一遍，和 v6 的结果比（已验 2/2、3/3，空转条数，@ 人的进度条数）。这要花真模型 token，做之前问用户。
   - session_start 是调用最多的写工具（324 次，320 次在 Claude）：setup、forPerson、matter、permission 不比自己宽这几段，删了容易用错。参数的意思留在各参数的 describe 里（短句）；什么时候开子会话、回报怎么回来、结束这一轮别轮询，挪进 amo_guide 的 lead 节。
4. **按角色给 + 管理类合并**（再 −5～13 KB）
   - 执行不给：task_plan_propose、task_message、topic_doc_write、画布写的 4 个、cowork_matter / cowork_ask / cowork_board。主控和专题会话照给。
   - 管理类（duty_*、project_add / remove / group_*、mcp_server_save、prompt_template_save / delete）合成一个 `amo_admin`（action + 短说明，用法进 amo_guide 新开的 admin 节）；或者只给人在 Studio 里直接开的主会话，不给 session_start 开的子会话。
   - 风险同第 ② 步（会话中途换角色）；子会话被人要求做管理操作时没有工具，可以说「请在主会话或设置里做」。

**目标**：Gemini 协作会话做完 ①～③ 约 38.6 KB，进入 35～40 KB；做完 ④ 执行约 25.7 KB、主控约 33.9 KB。Claude / Codex 普通执行会话 ≤ 30 KB，协作主控 ≤ 40 KB。

**防止再涨回去**（加在 `tool-schemas.test.ts`）：
- 按会话类型设总量上限：普通执行会话 ≤ 30 KB、协作主控 ≤ 40 KB、agy 协作会话 ≤ 40 KB；超了测试失败，失败信息列出最大的 10 个。
- 单个工具：说明 ≤ 600 B（现在 18 个超）、整个定义 ≤ 1500 B（现在 8 个超）、参数的 describe ≤ 200 B；超了要在测试的白名单里写原因和日期。

## 开工时注意

- 主控（dhy 这边负责 Gemini 测试的会话）的建议：第一批做第 ① 步，加上第 ② 步里开会话时就能确定的部分（专题、值守会话、中转登录、删 cowork_conclude），连同测试里的上限一起。普通会话能从 59 KB 降到 37 KB 左右，风险低。中途进协作才给 cowork_*，等验证了 Codex 和 agy 能中途刷新工具再做。这一条用户还没确认。
- 改动在 worktree 里做，从 master 开；`mcp/agy-tools.ts` 现在只在 agy 会话里换 3 个说明，第 ③ 步做了以后它可能就不需要了，到时一起删。
- 每一步做完，用上面的量法重量一遍，把实际数字补进这份文档。
