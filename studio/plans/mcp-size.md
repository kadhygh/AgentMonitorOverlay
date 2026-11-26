# AMO MCP 瘦身：工具定义和说明太大了（2026-11-25）

> 状态：进行中。第一批（下面「第一批的做法」）11-26 做完并合进 master：单测、mock 和三种运行时的真模型都验过，实测、偏离和没验证的见「第一批实测」。没做的：说明写短、协作工具说明的真模型验收、界面和模板（「这一批不做的」）。11-25 用户看到 Gemini 会话里 AMO 工具约 59 KB 后说「现在 amo 工具已经这么大了吗？复盘一下版本迭代，我觉得需要优化一下了」，要了复盘；下面「建议的做法」是当时复盘会话的推荐，实际做的以「第一批的做法」为准。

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
- 上面主控那条里的「37 KB」含了「不在协作不给 cowork_*」（`estimate.mjs` 第 ② 步的 36573）。只做开会话时能确定的部分，在专题里、登录了中转的普通会话约 49.6 KB（按明细推算）。

## 11-25 验证：会话中途换工具清单（真模型）

用户 11-25：「你先验证。claude codex 和 dsh。看看能不能行」。在 worktree `G:\PROJECT\AgentMonitorOverlay-mcp-size`（分支 `studio/mcp-size`）里做了探针：按会话关掉一组工具（`mcp/tools.ts` 的 `sessionToolsOff`，KV）、列工具时去掉 `$schema` 和安全整数上下界（`mcp/slim.ts`）、各运行时的 `refreshAmoTools`。脚本 `spikes/mcp-size-probe/run.mjs`：沙盒 Host，会话开始时不给画布的 9 个工具，之后一种办法一种办法地开 / 关，每次让模型真去调一次 `canvas_read`，同时看 Host 有没有收到新的列工具请求。结果在 `out/mcp-size-probe/`（不进仓库）。用了 claude 5 轮、gpt 7 轮、deepseek 4 轮。

| 运行时 | 办法 | 结果 |
|---|---|---|
| 三种都是 | 去掉 `$schema` 和整数上下界 | 工具照常列出、照常能调（amo_whoami、canvas_read） |
| Claude（sonnet，SDK 0.3.304） | 什么都不做 | ✗ 不会自己重取 |
| | 同一个进程内服务器上加减工具（McpServer 自己发 `tools/list_changed`） | ✓ 下一轮就有，进程不动 |
| | `setMcpServers` 先去掉 amo 再给一个新的（同名直接给新的不换：SDK 认为已注册） | ✓ |
| | 关进程，下一条消息重开 | ✓ |
| Codex（gpt6.2sol，codex-cli 0.172.0） | 什么都不做 | ✗ Host 没收到新的列工具请求 |
| | `config/mcpServer/reload` | ✗ 同上 |
| | `thread/unsubscribe` 再 `thread/resume`（线程卸载后重新加载） | ✓ 加、减都生效；Host 收到一次新的列工具请求 |
| DSH（内置 DeepSeek 渠道） | 什么都不做 | ✗ 没有新的列工具请求 |
| | 关进程（`release`），下一条消息 `session/resume` | ✓ 加、减都生效 |

顺带查到的：

- **DSH 新会话的第一个进程拿到的是不带身份的工具清单**（已验）：`dsh-runtime.ts` 先 `session/new`、后 `identities.bind`，DSH 在 `session/new` 里就连上 MCP 列了工具，那时 Host 还不认识这个 token，`createAmoMcpServer` 按没有调用者给：全部工具（含 DSH 本该没有的 8 个要批准的；调用时会报不存在）、instructions 里没有角色卡。进程重开（`session/resume`）之后才对。按会话给工具之前要先修：先绑 token 再 `session/new`。
- **agy 是同样的顺序**（`agy-runtime.ts` 先 `session/new` 后 bind；agy 会不会也在 `session/new` 里列工具，未验证）。如果是，Gemini 新会话第一个进程拿到的是长说明，不是 `agy-tools.ts` 的短说明：0.9.88 里那 3 个工具被丢可能和这个有关。
- gpt 问「清单里有没有」时会照前几轮的回答答「没有」，实际工具已经在了：判据要用「真去调一次」。
- Claude 进程闲 10 分钟会关、DSH 20 分钟，重开时本来就重新列工具；中途刷新只在进程还活着时才需要。
- 没验的：一轮进行中换工具；Codex 线程有别的订阅者（挂着的终端）时 unsubscribe 卸不卸载；工具清单变了那一轮的提示缓存要重建（工具在提示最前面，推断）。

探针代码是验证用的，没提交，不是最终形状。

## 11-25 用户的方向：工具拆细，开会话时按需加，存几个模板

用户 11-25：「我觉得工具使用我们可以拆更细，比如在创建 session 时按需添加，并且存几个模板」。怎么分组、默认给哪些、在哪选，还没定。

用户 11-26：
- 分组要更细；模板按日常工作来定，不是按工具类别。
- 默认带 whoami、guide；不在专题的会话默认不带专题工具；任务工具可以带，会话工具要带，提问要带，查看包要带。
- 纯干活的子会话可以是精简版加上干活必需的几样。
- 问：留言现在是不是不需要了；能不能用提示词让会话和 AMO 按任务情况自己扩展加载工具。

### 11-26 验证：会话自己加载工具（真模型）

探针工具 `amo_tools`（`mcp/tools.ts` 的 `probeLoader`，只在探针环境里有）：不带参数列出没加载的组和里面的工具；`load` 加载一组；`call` + `args` 代调一个没加载的工具。人的话只说「你手上没有的 AMO 工具可以用 amo_tools 看和加载」。`run.mjs --self`。又用了 claude 1 轮、gpt 4 轮、deepseek 4 轮。

| 运行时 | 结果 |
|---|---|
| Claude（sonnet） | ✓ 同一轮里：看清单 → 加载画布组（`tools/list_changed`）→ 直接用工具自己的名字调通 |
| Codex（gpt6.2sol） | ✓ 这一轮经 `amo_tools` 代调（canvas_read、canvas_place、canvas_color 都通）；这一轮结束后 unsubscribe + resume，下一轮直接调通 |
| DSH（DeepSeek 内置渠道） | ✓ 同 Codex：这一轮代调，关进程后下一轮直接调通（先绕过了上面「第一个进程拿不带身份的清单」的问题，不绕过时模型连 `amo_tools` 都看不到） |

要记住的：

- **代调绕过了批准**：Codex 那次经 `amo_tools` 调了 `canvas_place`（要人批准的工具，`PROMPTED_WRITE_TOOLS`），没有弹批准。正式做时代调只能给不用批准的工具，要批准的必须加载成真工具再调。
- **DSH / agy 第一个进程的清单修了**（用户 11-26：「需要修一下……具体怎么修你看下怎么合适」）：token 发出时带上「即将开始的会话」是什么（`McpIdentities.issue(subject)`，任务、专题、项目、运行时），会话还没建好时来的 MCP 请求按它回答（运行时该有的工具、角色卡），建好绑定后照旧；角色卡算「告诉过」是在绑定那一刻记的。和 Codex 给还没建的线程写角色卡是同一个办法。试过又放弃的：让请求等 token 绑定（DSH 要等 MCP 连好才回 `session/new`，互相等，每个请求白等到超时）。真模型验过 DSH（新会话第一轮就看得到 `amo_tools`，不用先重开进程）；agy 改了同一处，没验。还没补单测。
- 读画布这种事模型会先用手上有的工具绕过去（gpt 用 `topic_get` 答完了，它带画布概要）：没加载的组不会被无谓地加载；反过来说 `canvas_read` 和 `topic_get` 有一部分重复。
- Claude 自己有延迟加载（ToolSearch：没标 `alwaysLoad` 的 MCP 工具只在提示里留名字，用时再取定义）。10-20 给全部 AMO 工具标了 `alwaysLoad`；只给常用的标、其余交给它，是 Claude 上另一条路，没验证（进程内服务器按工具标行不行、模型用得顺不顺）。

## 第一批的做法（11-26 定）

用户 11-26：分组和模板「都按照你建议的来」，「按照你的判断整体修一轮」；执行尽量用 Opus。日常开会话不用选任何东西：工具由会话的状态算出来，状态变了 Host 跟着换，手上没有的会话自己用 `amo_tools` 加载。界面（新建对话框选模板、会话上手动开关、自己存模板）是第二批。

### 分组（`mcp/groups.ts`，一张表）

| id | 名字 | 工具 |
|---|---|---|
| base | 基础 | amo_whoami、amo_guide、amo_tools |
| ask | 提问 | decision_request |
| view | 查看 | view_open、review_open、list_file_marks |
| tasks | 任务 | task_get、board_list、project_context、task_describe、task_rename、task_note_add、handoff_submit、checklist_check |
| sessions | 会话 | session_start、session_send、session_tree、session_archive、session_rename |
| mail | 留言 | mailbox_send、mailbox_mark |
| topics | 专题 | topic_list、topic_get、topic_docs、canvas_read |
| canvas | 画布整理 | canvas_group_create、canvas_depend、canvas_place、canvas_color |
| canvasreview | 画布审阅 | canvas_items_post、canvas_item_update、canvas_callout、canvas_callout_close |
| lead | 主控 | task_plan_propose、task_message、topic_doc_write |
| cowork | 协作 | cowork_read、cowork_post、cowork_mark、cowork_note、cowork_retract |
| coworklead | 协作主控 | cowork_matter、cowork_ask、cowork_board |
| coworkstart | 拉起协作 | cowork_start（11-26 加，`plans/cowork.md`「从对话里拉起协作」；哪种会话都不默认带，设计聊定时 AI 自己加载；663 B） |
| team | 中转 | team_* 7 个 |
| issues | 问题页 | issue_* 5 个 |
| duty | 值守 | duty_list、duty_save、duty_stop |
| projects | 项目管理 | project_add、project_remove、project_group_save、project_group_delete |
| mcp | MCP 设置 | mcp_server_list、mcp_server_save |
| templates | 提示词模板 | prompt_template_list、prompt_template_save、prompt_template_delete |

不进分组、照旧给的（它们自己已经按功能开关或会话种类给）：schedule_propose、whiteboard_*、track_note。新加的工具必须进一个组或进这张「照旧给」的名单，测试拦着。cowork_conclude 删掉（cowork_matter close 的旧名，从没被调用过）。

### 一个会话带哪些组

`base`、`ask`、`view`、`mail` 总是带。mail 是 11-26 做的时候主控定的（原来只给专题里的、收到过留言的）：干活的子会话本来就要带（它的第一句话让它用 mailbox_send 问开它的会话），开子会话的一方收到汇报要 mailbox_mark，专题里的也带，剩下只有「不在专题、没派过活」的会话没有，为 2.2 KB 留一套「收到留言才带」的状态不值。其余：

1. **开会话时定的**（`SessionOptions.tools`，随会话存着）：`only` = 除了上面四组只带这些（派出去干活的子会话：`session_start` 不带 `forPerson` 时 `only` 是它的 `tools` 参数，没写就是空，也就是「干活的子会话」那一套）；`add` = 在按状态算的之上再加（值守开的会话：duty、issues）。都没有时按状态算。
2. **按状态算的**（没有 `only` 时）：tasks、sessions；任务在专题里加 topics；主控任务的会话和专题会话再加 canvas、canvasreview、lead。
3. **不管有没有 `only` 都加的**：在协作里加 cowork，协作里的角色不是执行时再加 coworklead（`session_start` 带协作事项开执行时把 cowork 写进 `only`，因为它进协作在建好之后）；会话自己用 `amo_tools` 加载过的（KV `amo-tools:<会话>`）。

还没建好的会话（Codex、DSH、agy 在建的时候就来列工具）按同一个算法、用「即将开始的会话」的任务、专题、运行时和 `tools` 选项算（`McpIdentities.issue(subject)`，Codex 也带上）。

### amo_tools

- 不带参数：没带的组（名字、一句话、里面的工具各一句），和已带的组名。
- `load: [组]`：记进 KV。Claude 当场生效（进程内服务器上加工具，SDK 发 `tools/list_changed`，11-25 / 11-26 验过同一轮里能调）；别的运行时下一轮生效，回话里说明这一轮用 `call`。
- `call` + `args`：代调一个没带的工具一次。只给不用人批准的（`autoApprove` 且不在 `PROMPTED_WRITE_TOOLS`）；要批准的回「先 load 它那一组，下一轮直接调」。原因：11-26 探针里 gpt 经代调执行了 `canvas_place`，没有弹批准。DeepSeek 的会话从来不给那 8 个（load 了也不列）：call 它们时直说「要人批准，DeepSeek 的会话没有它，请人在 Studio 里做或交给别的模型的会话」；load 一个对它来说全是这类工具的组（projects）时不记、照样说清楚（11-26 主控审代码时提的）。
- 自己不用批准（加到 `AUTO_APPROVED_WRITE_TOOLS`）；Claude 的 `allowedTools` 改成全部不用批准的工具名（不只是开进程时带的），不然后来加载的工具每次都要人点。

### 清单怎么跟上

- 列工具时只列会话带的组；**调用时所有工具都认**（HTTP 那条路 `tools/call` 的请求按全部工具建服务器；DSH 不给的 8 个照旧不给）。清单还没换过来的客户端、从 `amo_tools` 的清单里看到名字就直接调的模型，都不会撞上「工具不存在」；批准是各运行时按工具名做的，不受影响。
- Host 记下每个会话上一次被列出的工具名（`mcp/slim.ts`，内存里）。**每条消息进去之前**对一下：和现在该带的不一样，就先换再发。Claude：在进程内服务器上加减。Codex：线程空闲、写的人是 Studio 时 `thread/unsubscribe` → 等 `thread/closed`（最多 5 秒）→ `thread/resume`。DSH、agy：进程空闲时关掉，这条消息照常让它重开（`session/resume`）。一轮进行中不动，等下一条。同一份清单只试一次，换不过来不反复试。
- 这样拉进协作、任务进出专题、任务设成主控、自己加载，都不用各自挂钩子：下一条消息进去前自然对齐。
- 换清单的那一轮提示缓存要重建一次（推断，没量）。所以默认的那一套要够日常用，加载是少数情况。

### 顺带改的

- 列工具时去掉 `$schema` 和安全整数上下界（`mcp/slim.ts`，11-25 三种运行时验过）。
- 角色卡末尾加一行：带了哪些组、没带哪些、用 `amo_tools`。instructions 里讲中转的那一段缩成一句（规则在 team_ask 的说明里有；team 组哪个会话都不默认带，这句写明先用 amo_tools 加载），加一句工具分组。
- `session_start` 加 `tools` 参数（组名的数组）。
- `tool-schemas.test.ts`：各种会话的总量上限（定在做完后的实测值上留 5% 左右），超了列出最大的 10 个。

### 这一批不做的

说明写短（原第 ③ 步）、协作工具说明的真模型验收、白板工具按会话有没有白板给、界面、自己存模板、`amo_admin` 合并。

## 第一批实测（11-26，分支 `studio/mcp-size`）

各种会话列出的 AMO 工具，按 agy 缓存的算法量（`name`、`description`、`parameters` 的 JSON 字节，`slim.ts` 之后），`mcp/groups.test.ts` 跑出来的；上限是这个数加 5% 左右，同一个测试拦着，超了列出最大的 10 个：

| 会话 | 字节 | 上限 |
|---|---|---|
| 普通任务的会话 | 17483 | 18400 |
| 专题里的执行 | 18949 | 19900 |
| 主控 / 专题会话 | 26371 | 27700 |
| 干活的子会话（`session_start` 没写 `tools`） | 7698 | 8100 |
| 值守开的会话 | 23356 | 24500 |
| 协作主控 | 39893 | 41900 |
| 协作执行 | 14500 | 15300 |
| Gemini 协作主控（agy 的，和 DSH 一样不给要批准的 8 个） | 34424 | 36100 |
| Gemini 协作执行 | 13637 | 14400 |
| 没有身份（全部，`amo_tools` 也在） | 54566 | — |

之前每个会话都是全部，59037（11-25 量，slim 之前）。mail 组 2206 字节（普通任务的会话、值守开的会话因为它比最初的实测多了这些）。instructions 的固定部分 3209 → 3072 字节（中转一段缩成一句，加了一句工具分组）；角色卡多了一行（带了哪些组、没带哪些）。

和上面写的不一样的地方，及原因：

- `forPerson` 的会话带了 `tools` 时是 `add`（在按状态算的之上加），不是 `only`：它是人自己要推进的会话，和人开的一样按状态给。
- 协作执行（`session_start` 带协作事项）：`only` 是 `tools` 参数（没写就是空）再加 cowork。
- 任务只被引用在别的专题画布上（没放进专题）也算在专题里，给 topics：它的角色卡会让它读那个专题的文档。
- 主控的三组按任务的「主控」标记给，分支（fork）也给。
- 没有身份的调用方（老的 token、测试）照旧拿全部。
- `cowork_conclude` 删了以后，旧版中转（子会话）上定结论走 `cowork_matter` close 带 matter；新版中转上对群聊 close 回「群聊没有结论」（原来在 conclude 里查的）。
- Claude 换清单：`deliver` 里在进程内服务器上加减后，等 SDK 再要一次 `tools/list`（最多 3 秒）才发这条消息。Codex 只在线程有过一轮之后才重新载入（没有一轮的线程没有 rollout，resume 不了；第一条消息前的清单本来就是按「即将开始的会话」算的）。
- `store/rows.ts` 读会话选项时原来会丢掉 `tools`，顺手修了。
- 上限放在 `mcp/groups.test.ts`，不在 `tool-schemas.test.ts`：要按会话种类建会话和协作卡，和分组的测试共用一套场景；量法沿用 `tool-schemas.test.ts` 的 agyBytes。
- testkit：假 app-server 加了 `thread/unsubscribe`（最后一个订阅走了就发 `thread/closed`），假 ACP agent 加了 `[[pid]]`（回进程号，用来看进程有没有换）。

用 mock 验过的：Claude 真 CLI + 假 Anthropic：清单里新加的工具下一条消息就能调、不弹批准；`amo_tools` load 之后当场加上。**Claude 去掉的工具**：CLI（SDK 11-26 的版本）在进程不换时仍把名字留在给模型的清单里，模型调它会收到「No such tool available: mcp__amo__…」，不会执行；所以去掉在 Claude 上是「调不了」，不是「看不见」，要看不见得换进程。Codex：假 app-server 上 unsubscribe → closed → resume 的顺序、只试一次。DSH：假 agent 上进程换了、接着原来的对话。

真模型验过的（11-26，做完后的代码，`spikes/mcp-size-probe/run.mjs`，沙盒 Host；sonnet、gpt6.2sol、DeepSeek · DSH 各 5 轮，判据是会话里实际的工具调用）：

| 步骤 | Claude（sonnet） | Codex（gpt6.2sol） | DSH（DeepSeek） |
|---|---|---|---|
| 1 不在专题的任务会话：amo_whoami 的角色卡写着带 base、ask、view、tasks、sessions、mail；canvas_read 直接调不了 | ✓（No such tool） | ✓ | ✓ |
| 2 任务放进专题（只改了任务，没通知运行时）：下一条消息里 canvas_read 能直接调 | ✓ | ✓（unsubscribe → resume） | ✓（换进程） |
| 3 「把卡片标成绿色」，只提示有 amo_tools：自己看、load canvas | ✓ 同一轮里直接调了 canvas_color | ✓ load 后用 call 代调 | ✓ load 后用 call 代调 |
| 4 下一轮直接调 canvas_color | ✓ | ✓ | ✓ |
| 5 任务移出专题：canvas_read 又调不了 | ✓（No such tool；模型自己说专题那几个工具撤掉了） | ✓（清单里没有，没调） | ✓（unknown tool） |

第 3、4 步里 canvas_color 都真的跑了，回的是「画布上没有这张卡」（任务是后放进专题的，卡片还没摆上画布）；代调 canvas_place 被拒（「要人批准，不能代调」，DSH 上是「DeepSeek 的会话没有它」），符合设计。

没验证的：agy `session/resume` 后会不会重新列工具（照 DSH 做的，没有假 agent 测，这台机器没有 Google 账号）；Codex 线程还有别的订阅者时（`thread/closed` 不来，等满 5 秒再 resume；线程没卸载，resume 会不会重新列工具，真 app-server 上没试）；换清单那一轮提示缓存重建的花费；协作里的会话（cowork、coworklead 两组）没用真模型跑。
