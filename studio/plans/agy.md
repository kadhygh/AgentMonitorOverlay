# Gemini 接入：经 Antigravity CLI（`agy acp`）做第四种会话运行时（2026-11-24）

> 状态：进行中。11-24 用户定主做 `agy`、先按实测到的接口接好，账号验证回头再测。第 1 段（Host 运行时、设置页、界面分支，测试功能「Gemini（Antigravity）」后面，默认关）、第 2 段（平台环境页装 / 更新 agy）、第 3 段（中转服务的 agy 镜像）做完（11-24 用户：「第二第三都做完，回头我再让别人试」）。第 4 段（真模型）**暂停**：11-25 和 ybf 拉了协作「gemini优化」在他的机器上测了一轮（结果见下面「真机测过的」），dhy 11-25 决定暂停这个协作，等他本机的 Google 账号能用了再在本机接着测。代码里叫 agy（运行时 `agy`、Host `runtime/agy`），界面上叫「Antigravity · Gemini」（渠道名 Gemini，运行时标签 Antigravity）。12-01 用户定仍是测试功能；**12-09 用户定转成常规渠道**（R5-18：「比较稳定了」）：设置 → 测试功能里不再有它，Gemini 和 GPT、Claude、DeepSeek 一样一直列着，没装 agy 时照它们的做法列成「用不了」并说怎么装；人设置里存着的 "agy" 读的时候丢掉。12-01 同一天开始做多账号和「自动的 agy 调用绝不开浏览器」，见下面「多账号和登录（12-01）」。

## 用户说的（11-24）

- 「我期望是类似我们的这几个渠道一样，增加一个完整的 gemini 渠道。且服务器的自动下载之类的全都支持。我会用官方的 gemini 账号来使用。」
- 「我现在没订阅任何东西」：用免费的个人 Google 账号。
- 「那就主做 agy」；「今天应该不好登录了，设备不在身边，我们是否可以先按照相关内容先接好，回头在测试登录验证」。

## 为什么是 agy，不是 Gemini CLI（11-24 实测 + 网上查的）

- Gemini CLI 0.71.1（npm `@google/gemini-cli`，11-24 当天还在发版）：ACP 握手正常，Google 登录也成功，但服务器拒绝：「This client is no longer supported for Gemini Code Assist for individuals … migrate to the Antigravity suite」。GitHub 上的说法（转述 Google 博客，原文未读）：2026-06-18 起个人账号（免费、AI Pro、Ultra）不能再用 Gemini CLI，只剩付费 API Key、Vertex、Code Assist Standard / Enterprise。
- Antigravity CLI 1.5.16（winget `Google.AntigravityCLI`，闭源 Go 单文件约 240 MB）：有 `agy acp`；免费个人账号能登录（11-24 实测）；一个账号里能选 Gemini 3.8 Flash、Claude Sonnet 4.6 / Opus 4.6、GPT-OSS 120B。免费额度按周、很紧，具体数字 Google 没公布（第三方文章说的，未验证）。
- 本机这个 Google 账号第一次发消息时被挡：`PERMISSION_DENIED 403: Verify your account to continue`，要用户自己在浏览器里做一次账号验证（11-24 用户手边没设备，回头做）。所以本机的真模型一直没跑通过；11-25 在 ybf 的机器上测过的见下面「真机测过的」。

## 实测到的 `agy acp`（spikes/gemini/a00–a02，11-24）

| 项 | 结果 |
|---|---|
| initialize | protocolVersion 1；loadSession；sessionCapabilities：resume、close、load、list、additionalDirectories；图片输入有、音频无；`_meta.antigravity`：`tier`、`systemPrompt.append`；**没声明 mcpCapabilities** |
| 登录方式 | `oauth-personal`（Google 账号）、`oauth-business`（Gemini Enterprise）、`gemini-api-key`、`agent-platform`（Vertex，ADC）；还声明了 `auth.logout` |
| authenticate(oauth-personal) | 开浏览器授权，约 12 s 返回 `{}`；之后的进程不用再 authenticate。没登录时 session/new 报 `Authentication required` |
| session/new | 返回 models（6 个）、modes（default / accept-edits / plan）、configOptions（model、thought_level、mode）；上下文 1048576 |
| 选项 | `session/set_config_option` 改 model、mode 都行；thought_level 只对 Gemini 有（对 Claude Sonnet 报「not offered」）；`session/set_mode`、`session/set_model` 也有 |
| MCP | session/new 带一个 HTTP、一个 stdio 的 MCP 都收了，日志「Preloading 2 MCP servers」；HTTP 的真能不能连上**未验证**（当时那个地址没有服务） |
| 续接 | 新进程里 session/load 和 session/resume 都能接回原会话；session/list 列得出 |
| 进程环境 | 登录状态和会话在 `~/.gemini/antigravity-cli/`，MCP 设置在 `~/.gemini/config/mcp_config.json`；凭据在 Windows 凭据管理器的 `gemini:antigravity`（12-01 查到，11-24 写的「没看到」不对，见「多账号和登录」）。它的终端沙盒在本机用不了（要 Win11 24H2 + 2026-08 更新） |
| 自动更新 | 默认后台自更新；二进制里有 `AGY_CLI_DISABLE_AUTO_UPDATE`，**效果未验证** |
| 官方安装 | `install.ps1`：读 `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json`（version、url、sha512），下 exe 到 `%LOCALAPPDATA%\agy\bin\agy.exe`，校验 sha512 后跑 `agy install` 配 PATH。winget 装到 `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Google.AntigravityCLI_…\agy.exe` |

## 做法（11-24 用户确认「按建议来」）

一句话：照 DSH 的样子（它也是 ACP）加一种运行时 `agy`，登录只用本机 `agy` 自己的 Google 登录（和 Claude 只用本机 Claude Code 登录一样），平台环境页负责装和更新，团队服务器做镜像。

1. **Host 运行时**（`runtime/agy/`）
   - `runtime/dsh/acp.ts` 挪成共用的 `runtime/acp.ts`（错误文字里的「DSH」改成参数 `label`），DSH 和 agy 都用它。
   - `AgyRuntime extends RuntimeBase`：spawn `agy acp`（带 `AGY_CLI_DISABLE_AUTO_UPDATE=1`、`withoutHostEnv`、`shellHelpEnv`）→ initialize → session/new（AMO MCP 用 HTTP，连不上再做 stdio 转接）→ set_config_option（模型、思考强度、模式）→ session/prompt；续接用 session/load 或 resume；停止用 session/cancel + 宽限后杀进程；审批走 `session/request_permission` → Studio 的审批卡。
   - 会话行：从 DshTranscript 抽出通用的 ACP 部分（消息、思考、工具调用、用量），工具的显示按 ACP 标准字段（kind、locations、diff）写，不套 DSH 的工具名。agy 可能按 token 增量推送，按 messageId 累加要验证。
   - 不支持的先关掉：分支（ACP 没有）、Codex 的「终端接管」、手动压缩（agy 有 `/compact`，以后再接）。
   - 内置模型 `agy-gemini`；没装 agy 时这个模型在选择器里灰掉，写明「在 AMO 平台的环境页装 Antigravity CLI」。
   - 权限（Studio 的只读 / 可写 / 完全 → agy）：只读 = `plan`；可写 = `accept-edits`（改文件不问，命令问）；完全 = `--dangerously-skip-permissions`（见下面「沙盒和自动审批」）。agy 自己的终端沙盒在本机用不了，「可写」里的命令照样逐条问。
   - 内置模型只列 Gemini；agy 报的 Claude / GPT-OSS 默认藏起来，设置里能勾出来（11-24 用户定）。
2. **设置 → 模型 → Antigravity**：装了没有、版本、登录状态（登录方式、`tier`）、「登录 Google 账号」（走 ACP authenticate，开浏览器）、「退出登录」、「检查」（开一个会话不发消息，同 DSH 的检查）。API Key 登录先不做。
3. **平台环境页**：加「Antigravity CLI」一项：找已装的（PATH、`%LOCALAPPDATA%\agy\bin`、winget 的位置，`--version`）、显示最新版（官方清单）、安装 / 更新（团队服务器或官方，二选一，同 Claude Code）：下 exe 到 `%LOCALAPPDATA%\agy\bin\agy.exe`、校验 sha512、`agy install` 配 PATH。找 exe 的代码放进 `packages/locate`，Host 和平台共用。
4. **团队服务器镜像**（`packages/relay/src/mirror.ts`）：第三个来源 `antigravity-cli`：定时读官方清单，下 exe、校验 sha512，留最新几个；管理页加一张卡。部署要重启中转几秒，部署前问用户。
5. **测试**：testkit 的 fake ACP agent 加 agy 模式（增量推送、session/load、modes）；Host 集成测试、Studio e2e（`AMO_STUDIO_TEST_AGY_AGENT`）、平台环境页单测和 e2e、中转镜像单测。真模型测试等账号验证后再跑，记进 `budget.json` 的 `gemini`（11-24 设 30 轮，已用 1）。

## 分几段

| 段 | 内容 | 需要真账号吗 |
|---|---|---|
| 1 | Host 运行时 + 内置模型 + 界面分支 + 设置页（状态 / 登录 / 检查），用 fake agent 测 | 不要 |
| 2 | 平台环境页：检测、安装、更新 agy（官方来源） | 不要 |
| 3 | 中转服务镜像 + 环境页「团队服务器」来源 | 不要（部署要问用户） |
| 4 | 账号验证后：真模型跑一遍工具、审批、MCP、取消、续接、额度；按结果修 | 要 |

## 真机测过的（11-25，ybf 的机器，agy 1.5.16，Gemini 4 Neon；协作「gemini优化」，#号是那里的消息）

- **委派回报「内容同上」修好了**（ybf 在 0.9.88 上实测，#418）：执行会话中途发了 #617，最后的回报 #618 开头是「这一轮做完了（这一轮里它还发给你 #617）。它最后的回复：」，后面是完整的汇报。
- **agy 对所有 MCP 服务器的工具有一个共用的总预算，超了从最大的工具开始挤掉，被挤掉的工具模型完全看不见**（ybf 的探测 4 轮 #437，真实会话 #439）。
  - 探测（`out/agy-tools-probe/`，一个 stdio 服务器带合成工具）：

    | 轮 | 挂的工具 | 结果 |
    |---|---|---|
    | 2 | 9 个合成工具，最大 4033 B，最多 17 个参数 | 全看得到 |
    | 3 | 只挂 cowork_post / cowork_matter / session_start 的副本，加一个小工具 | 全看得到 |
    | 4 | AMO 69 个工具的副本全挂，task_get 的说明撑到 5609 B 成最大 | 只缺 task_get，原来缺的 3 个都在 |

    所以既不是按单个工具的体积，也不是按参数个数。
  - 真实会话（0.9.88，3 个 MCP 服务器）：amo 看得到 66 个，pencil 看得到 11 个（缓存了 13 个）。把两边的缓存文件放在一起按字节排，缺的正好是最大的 5 个：pencil/batch_design 13228、amo/session_start 4242、pencil/batch_get 3978、amo/cowork_matter 3794、amo/cowork_post 2880；第 6 个 amo/duty_save 2632 起都在。
  - 上限按缓存字节估在 58.5～61.2 KB 之间：真实会话总量 86641 B，挤掉 5 个后剩 58519 B 放得下，再加 cowork_post 的 61399 B 放不下；探测第 4 轮 55646 B 放得下，61254 B 放不下。agy 可能是按 token 算的（推断）。
  - 看得到的工具都在系统提示 `<mcp_servers>` 的 Eager 组里，没有 Lazy 组，也没有 `call_mcp_tool`：被挤掉的不是改成按需加载，而是彻底看不见。
- **enum 里有空串会让整轮报 400**（#437 第 1 轮，原文）：`INVALID_ARGUMENT (code 400): * GenerateContentRequest.tools[0].function_declarations[23].parameters.properties[gate].enum[0]: cannot be empty`。0.9.88 的 cowork_matter 的 gate 就有 `""`，只是它当时被挤掉了才没报错；`58c599cf` 已改成 `"none"`，`mcp/tool-schemas.test.ts` 拦住任何工具的 enum 里出现 `""`。
- **一次额度用完的原话**（#414，生图工具报的，这一轮没有停）：`RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Your quota will reset after 4h24m40s.`。重置时间是相对时长（`reset after 4h24m40s`），额度按模型算（`on this model`）。
- **默认思考强度显示成 high，是 ybf 自己在 agy 设置里设的**（#398），不是 Studio 改的。
- **AMO 的 HTTP MCP 连得上**（#418）：新开的 Gemini 会话里能用 66 个 amo 工具，agy 把 69 个工具的 schema 都缓存到了 `~/.gemini/antigravity-cli/mcp/amo/`。所以不用做 stdio 转接。

## 11-25 查 agy 二进制得到的（1.5.16，`rg -a`；没写「推断」的都有原文）

- **eager 开关**：`~/.gemini/config/mcp_config.json` 里每个服务器条目有 `tools`（`tools.<工具名>.eager`、`.background`）、`enabledTools`、`disabledTools`、`disabled`、`timeoutSeconds`、`url` / `serverUrl`（Go 结构体的 json tag）。更新说明原文：“MCP tools that are loaded up front (marked eager in `mcp_config.json`)”。
  - `force_all_tools_eager`（`McpServerSpec`）和 `enable_lazy_load`（`McpToolConfig`）只出现在内部 protobuf 里，没有对应的配置键。推断：用户配不了，由服务端实验开关决定。
  - 和 MCP、eager 有关的环境变量或启动参数：没有（看过所有 `AGY_*`、`ANTIGRAVITY_*`）。
  - ACP `session/new` 的 mcpServers 条目里加 `tools: {名: {eager: true}}`、`_meta`、`forceAllToolsEager`：本机试过（`out/agy-tools-probe/eager-test.mjs`，不发 prompt），都不报错，缓存文件和日志都没有变化。有没有生效**未验证**。
  - 用户自己的 `mcp_config.json` 不去改（要改先问人）。
  - eager 的工具是不是不计入预算：看不出来。推断：eager 只是「一开始就作为函数声明加载」，照样计入预算。
- **预算的数字**：没找到 MCP / customization 预算的具体数字（字节、token 都没有）。只有给规则的 “a dedicated 20,000-token budget”，以及 protobuf 字段 `customization_token_budget`（没有默认值的文字）。
- **超预算时给模型的说法**：“The following items were excluded due to context budget limits: ”。`acp-server-*.log` 里没有 evict 一类的字样。
- **AMO 在 agy 会话里的总量**（按 agy 缓存的格式量：name + description + 带 `$schema` 的 parameters，duty_save 量出 2632，和 ybf 读到的一样）：
  - 主控和执行拿到的工具一样，都是 69 个。0.9.88 是 59037 B（ybf 读到 59219 B），其中说明占 34779 B，`$schema` 占 69 × 52 B；`58c599cf` 换成简短说明后是 53487 B。
  - 最大的 15 个（`58c599cf` 之后）：duty_save 2632、view_open 2230、cowork_read 2206、cowork_matter 2096、cowork_post 1940、cowork_ask 1669、task_plan_propose 1552、cowork_board 1415、mailbox_send 1402、team_ask 1293、mcp_server_save 1285、session_send 1224、review_open 1202、session_start 1201、canvas_items_post 1107。
  - 再压的估算（只在 agy 会话里做）：

    | 做法 | 总量 |
    |---|---|
    | 所有说明截到 300 B 以内，全文放进 amo_guide 对应的节 | 41038 B |
    | 去掉管理类 16 个工具 | 41741 B |
    | 两条一起做（主控，53 个工具） | 32758 B |
    | 再去掉只有主控用的 15 个（执行，38 个工具） | 22146 B |

    - **管理类**：issue_* 5 个、duty_* 3 个、prompt_template_* 3 个、project_add / project_remove / project_group_save / project_group_delete、mcp_server_save，都是「人要求时才用」。
    - **只有主控用的**：cowork_matter / cowork_ask / cowork_conclude / cowork_board、task_plan_propose、topic_doc_write、task_message、canvas_* 8 个。cowork_conclude 是 cowork_matter close 的旧名，agy 会话里可以直接不给。
    - **不能去掉的**：amo_whoami、amo_guide、cowork_read / cowork_post / cowork_mark、mailbox_send / mailbox_read / mailbox_mark、decision_request（agy 没有自己的提问通道）、task_get、board_list、task_note_add、handoff_submit、checklist_check、view_open / review_open；主控另外还要 cowork_matter、cowork_ask、session_start、session_send。

## 还没做（修法方向，等第 4 段接着测时定）

- 把 agy 会话里 amo 的总量压到 35～40 KB，给用户的其他 MCP 服务器留余量（ybf 的建议，#439）。做法是上面那张表：说明统一截短、全文进 amo_guide；管理类工具不给；执行不给只有主控用的工具。改动在 `mcp/agy-tools.ts`，按角色卡区分主控和执行；`tool-schemas.test.ts` 改成断言总字节数。
- 如果 `session/new` 能带 eager 或优先级，就把 amo 的工具标成优先（要先验证 ACP 能不能传，见下）。
- 会话开始后，按缓存目录 `~/.gemini/antigravity-cli/mcp/` 和估出的预算算出哪些工具会被挤掉，在 Studio 里提示（ybf 的建议，#439）。

## 还没验证

- `58c599cf` 把 3 个工具换成简短说明后，真机能不能看到它们（预算是共用的：要看 amo 的总量和用户别的服务器有多大）。
- ACP `session/new` 条目里带 `tools.<名>.eager` 有没有用、eager 了是不是就不被挤（测法：在探测第 4 轮的配置上给 copy_task_get 加 eager，看它还缺不缺）。
- 用量和额度：每一轮的 usage 在哪个消息里、两个口径对不对、流式块推送的粒度（决定速度估得准不准）、套餐名在哪个响应的 `_meta`、免费额度一周多少，以及一轮本身因为额度用完停下时 agy 怎么说、在哪个消息里（#414 那次是工具报的，这一轮没停）。事项 5 的 /usage 截图和 `out/agy-usage/turn-probe.mjs` 都还没跑。
  - 已经先做了的（11-25，协作事项 6，调查见 `out/agy-usage/report.md`）：按 ACP 草案和 t3code 的记录做，都是「agy 给了才显示」，没调 Google 的接口。`session/prompt` 返回的 `usage` 写进这一轮（`inputTokens` 当作含缓存读取，`outputTokens` 当作不含思考；`totalTokens` 对不上时按它改口径；`runtime/agy/usage.ts` turnUsage）；轮尾速度按流式块的时长估（`TurnDecode.basis: "chunks"`）。（用量口径、速度、撞额度的说法 12-01 按本机 1.5.20 改了，见下面「本机 agy 1.5.20 查到的」。）refusal 或 prompt 报错里带 `QUOTA_EXHAUSTED` / `RESOURCE_EXHAUSTED` / `out of quota` 时，说「Gemini 额度用完了」加重置时间，左下角被动标满、到点清掉。重置时间按 #414 的相对时长算（绝对时刻的写法也认）；额度按模型算（左下角只在用完的那个模型正在用时标满，认不出是哪个模型就不标，文字里没写模型时取这一轮会话用的模型）；只看这一轮自己的结束（refusal、prompt 报错），工具结果里的不算；`_meta.antigravity` 里有套餐名时，设置页显示出来。
- 工具调用的 ACP 形态和审批选项（option 的 kind、id）；MCP 工具调用会不会经 request_permission 问。
- 一轮在跑时再发消息（排队）、取消、进程退出后续接。
- `AGY_CLI_DISABLE_AUTO_UPDATE` 真的关掉了自更新。
- ~~通过 agy 用 Claude / GPT-OSS 模型是否也吃同一份 Google 额度。~~ 不是（11-26 本机实测 `agy -p /usage`）：「Gemini Models」和「Claude and GPT models」各有一份 5 小时、一份每周的额度。

## 左下角额度：agy 自己的 `/usage`（11-26）

用户 11-26：「gemini的额度追踪接上来吗」→「接着做」。agy 不经 ACP 报额度，但它交互界面的 `/usage`（「View model quota usage」）在打印模式也能用：`agy -p /usage` 按行输出「模型组 \t 窗口 \t 剩余% \t 重置时刻」（1970 年 = 这个窗口还没开始用）。本机 1.5.16 实测：约 6.5 秒，不跑模型，不在 agy 里留会话，额度不变。跑的是 agy 自己的命令，Studio 仍然不读 agy 的令牌、不自己调 Google 的接口（「条款」那条不变）。

- 做法（`runtime/agy/agy-runtime.ts` usage、`usage.ts` parseAgyUsage）：读数存 kv `agy:usage`；从没读过时等它读完；左下角「刷新」（打开着每 5 分钟一次）距上次满 1 分钟才再跑；普通读取满 5 分钟在后台跑、先给上次的；读失败也记下，免得每次都跑。在 `probe` 目录里跑，环境和会话一样（关自更新、去掉 Google 的变量）；Host 关闭时停掉还在跑的那次。
- 显示：「Gemini 5 小时」「Gemini 每周」；「Claude/GPT …」只在设置里勾了这些型号时出现。一轮碰到额度用完、而且比上次读数新时，照旧标满那个模型（读数会滞后）；读不出时也退回到这个。
- ~~没验证：agy 没登录时 `/usage` 实际输出什么~~ 12-01 查到：它打开 Google 登录网页、等 60 秒（见「多账号和登录」，这就是「反复弹登录页」）；付费账号的行会不会多出别的窗口（认不出的窗口名原样显示）。
- **12-03 改用 `agy usage --json`**（用户：「usage 更一下」）。agy 1.5.22 的更新说明：「Added the `agy usage` subcommand to check account quota from the command line without starting a conversation…`--json`」。本机 1.5.23 实测（当前账号，不开浏览器的跑法）：`command.data.groups[]`，每组 `name`（「Gemini Models」「Claude and GPT models」）和 `buckets[]`，每个 bucket 有 agy 自己的 `id`（`gemini-weekly`、`gemini-5h`、`3p-weekly`、`3p-5h`）、`window`（`weekly`、`5h`）、`remaining_fraction`（0.9535…，比 `/usage` 的整数百分比细）、`reset_time`（1970 年照旧表示没开始）；`response` 里还是原来的制表符文本。做法（`usage.ts` parseAgyUsageJson、usageArgs）：agy 1.5.22 及以后跑 `agy usage --json`，更早的照旧 `agy -p /usage`（老版本没有这个子命令，可能把 `usage` 当提示词，所以按版本选，不靠试）；JSON 认不出时退回读 `response` 的文本。测试用的假 agy 没有版本，按最新的答。
- **12-03 读失败不再清空**（用户：「刷新额度之类的显示有点问题」）：读失败时 kv 里记下上次读到的（`last`），左下角照旧显示那些数字，注明「HH:MM 读到的；这次没读到（原因）」（`usage.ts` usageShown）。多个 Gemini 账号的读取同时跑（以前一个等一个），各渠道的额度也同时读（`features/config/service.ts` usage）。

## 本机 agy 1.5.20 查到的（12-01，会话 s-0ccbdfcd 的三个问题）

用户 12-01 报：agy 自己的子 agent / 多线程在 AMO 里看不到；token 速度不显示；撞额度后没有像 Claude 那样到点自动继续。本机用真 agy 1.5.20 探了两轮（`out/agy-subagent/workflow-probe.mjs`、`quota-probe.mjs`，留下 agy 会话 `eb5d0f2e…`、`1b42ec19…`），结论：

- **子 agent 看不到，是 agy 不经 ACP 说**：模型调 `run_workflow`（参数 `Description`、`Script` 或 `ScriptPath`），这个工具调用立刻「completed」、没有输出，里面的 agent 在 agy 自己另开的隐藏会话里跑，ACP 上一条消息都没有；跑完后 agy 再告诉模型。`manage_task`（`Action`、`TaskId`）停止或查看这种后台任务。和版本无关：Claude 的子 agent 是 Claude Code 自己报的，DSH 的是它的 ACP 扩展报的，agy 没有对应的东西。
- **速度不显示 / 不准，是 agy 推得太粗**：一轮的回复只分一两块推过来（一次 577 token 是一整块），按块的时长估出 248～2830 tok/s，没意义。
- **用量口径**：`totalTokens = inputTokens + outputTokens + cachedReadTokens`（30305 = 14506 + 577 + 15222）：缓存读取不在 input 里，思考（459）在 output 里。原来的猜法把思考多加了一次、input 全算成缓存。
- **撞额度是一句多出来的回复**：最后一个 `agent_message_chunk` 是 `"\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h46m35s.\n"`，然后 `{stopReason: "end_turn"}`，没有 usage、不是 refusal、也不是报错，所以原来只认 refusal 和报错的代码没接上（两次探测原话一样，只有时长不同）。重置时长从收到这一句的时刻算。

### 这次修了的（12-01 用户：「能修的先修，需要真模型额度验证的等额度恢复后再做」）

- 用量按上面的口径算（`usage.ts` turnUsage：先找能凑出 total 的那种加法）。
- agy 的轮尾不再显示速度（旧的 `basis: "chunks"` 记录界面也不显示）。
- 方案 A：`run_workflow` 显示成「后台工作流 · <Description>」，脚本折在输入里，写明「完成」只表示启动了；它是最后一个工具时，运行行写「在等后台工作流」。`manage_task` 显示成「后台任务 · 停止 task-7」这样。一轮结束时还没结果的工具标「失败」加一句「这一轮结束时它还没有结果」，不再算「拒绝」（只改 agy 的会话行，Claude、DSH 不动）。
- 撞额度：认出这句 ⚠（`usage.ts` isQuotaWarning：以 ⚠ 开头且带额度的词），不再当回复显示，改成一条提示「Gemini 额度用完了，约 HH:MM 重置（agy：原话）」，左下角照旧标满。会话进入和 Claude 一样的「等额度」（`session.wake.limit`：输入框上的条、会话树的「等额度」、「恢复后自动继续」默认开）。到重置时刻再过 1 分钟，Studio 发「额度已恢复…」那条消息（`runtime/agy/wake.ts`，和 Claude 共用文字和「两次至少隔 10 分钟」）；人先发了消息、会话在跑、归档了都不发；Host 重启后接着等。话里没有时长时，用 `/usage` 上次读到这一组为 0% 的那个窗口的重置时刻；都没有就不自动继续。

### 额度提前重置了（12-01）

agy 03:58:02Z 说「Resets in 3h53m40s」（= 07:51:42Z），`/usage` 03:56:38Z 也记着 5 小时窗口 07:51:43Z 重置；但用户 12-01 下午发现提前恢复了，原因不知道。`agy -p /usage` 的读数：

| 时刻（UTC） | Gemini 5 小时 | Gemini 每周 |
|---|---|---|
| 03:56:38 | 剩 3%，07:51:43 重置 | 剩 45%，12-03 07:19:09 重置 |
| 06:37:11 | 剩 100%，11:27:09 重置 | 剩 100%，12-08 06:27:09 重置 |

两个窗口都在 06:27:09Z 重新开始，**每周的也提前了两天、从 45% 回到 100%**，所以不是 5 小时窗口按时到期，像是 Google 那边把额度整个重置了（推断，没有原文）。也就是说 agy 说的重置时间不一定准：可能提前，会不会推后不知道。

**12-01 用户定：不做**（下面的建议留作记录，等额度照旧按 agy 说的时刻）：
- 等额度时，Host 已经每 5 分钟（左下角打开时）或每次读用量时跑 `/usage`：读到这个模型组的窗口不再是 0%（或重置时刻变了），就把等的时间改成「现在 + 1 分钟」或新的重置时刻。这样提前重置能提前接上，推后也不会白发一条。
- 到点发消息之前再读一次 `/usage`：还是 0% 就按新的重置时刻再等，不发。
- 宽限 1 分钟够不够还没测到（这次是提前恢复，没有到点的那一刻可看）；有了上面两条，宽限就不那么要紧了。

### 真模型验证（12-01 14:40，本机，agy 1.5.20，32beb701 / 0.9.98）

用自己的 Studio（独立数据目录，照 e2e 的 launchStudio，脚本在 `out/agy-verify/real.spec.ts`），一轮、思考强度低：让模型跑一个两个 flash_lite agent 的小 `run_workflow`。
- **后台工作流**：行显示「工具调用 · 后台工作流 · probe」，脚本在输入里，旁边是「已在后台启动（「完成」只表示启动了）…」；工具一开始，运行行就换成「在等后台工作流（里面的 agent 由 agy 自己跑，这里看不到），用时 5秒」，一直到这一轮结束。时间线（从建任务算）：8 s 工具开始，15.7 s 工具「完成」，17 s 回复「Started the workflow; waiting for it to finish.」，约 20 s 同一条回复里接上结果 ``['Alpha', 'Beta']``，这一轮从 06:40:13 到 06:40:32 共 19 s。**跑完的结果在同一轮里接着说，没有开新的一轮**（早上的探测也一样）。截图和记录在主工作区 `studio/out/agy-verify/`（`real-workflow-waiting.png`、`real-after.png`、`run.json`、`real.spec.ts`；out 不提交）。
- **用量**：Studio 记的这一轮是 输入 46918（其中缓存 26774）、输出 328（其中推理 216）。agy 自己的 `brain/<会话>/.system_generated/logs/transcript.jsonl` 三步加起来 `input_tokens` 20144、`cache_read_tokens` 26774、`output_tokens` 328：20144 + 26774 = 46918，对得上（agy 的 input_tokens 不含缓存读取；它的记录里没有思考数，216 来自 ACP 的 thoughtTokens）。早上那轮也一样对得上（9381+2502+2623 = 14506 等）。
- **没算进这一轮的**：工作流里的两个 agent 是 agy 另开的会话（这次 `75f67192…`、`ae93a43d…`），一共约 36k 输入、24k 缓存、260 输出，吃同一份额度，但 ACP 不报，Studio 这一轮的用量里没有。`/usage` 只到整数百分比（这一轮前后 100% → 98%，中间还有一次误跑），对不出一轮的数。要显示可以并进方案 B。
- 撞额度没有为测去耗光，等自然碰到（见下）。
- 顺带：在 Git Bash 里直接跑 `agy -p /usage` 会被改成 `C:/Program Files/Git/usage` 当成提示词发给模型（MSYS 路径转换），要加 `MSYS_NO_PATHCONV=1`。Host 用 execFile 直接传参，不受影响（左下角的读数 06:36:37Z 照常）。

### 待真额度验证（等自然撞到额度时，本机）

- 撞额度的那句 ⚠ 是否照旧，Studio 进入「等额度」、到点（或提前恢复时）自动继续能不能接上，Studio 那条消息发出后模型能不能从中断处接着做。
- 别的写法的 ⚠ 行（二进制里还有 `exhausted your capacity`、`usage limit reached` 等，只按「⚠ 开头 + 这些词」认，没见过真的）；每周额度用完时的原话、时长格式（会不会是几天）。
- 跑得久的工作流（比这次的几秒长得多）：agy 是不是还在同一轮里等它，还是这一轮先结束、跑完再开新的一轮（`run_workflow` 有 `WaitMsBeforeAsync` 参数，这次没设）。

### 以后做（12-01 定的先不做）

- **方案 B**：把后台工作流里的 agent 列出来（连同它们的用量，见上）。agy 自己的文件里有：每个 agent 是一个会话，`~/.gemini/antigravity-cli/brain/<会话>/.system_generated/logs/transcript.jsonl` 每步有 `model`、`input_tokens`、`cache_read_tokens`、`output_tokens`、`created_at`；父子关系要从会话库的 protobuf 里找（或 `task-N.log`）。格式没文档、随版本变，等「Gemini 转正式」那一轮再定。（12-01 做了，见「多账号和登录（12-01）」的「子 agent」。）
- **速度方案 (a)**：从 agy 自己的会话记录里按时间算真实的生成速度，同样留给「Gemini 转正式」那一轮。注意 transcript 里的 `created_at` 只到秒，一步几十到几百个 token，按它算误差很大，要另找时间来源。（12-01 用户定：不可靠就继续不显示，不再花时间；查到的见下。）**12-03 找到了时间来源，用户定做**，见下面「每轮速度（12-03）」。

### 每轮速度（12-03）

用户 12-03：「token速度计算针对agy更新一下」。ACP 这条路还是不行（1.5.22、1.5.23 的更新说明里没有改流式推送的）。时间来源在 agy 自己的会话库：`<.gemini>/antigravity-cli/conversations/<会话>.db`（文件名就是 ACP 的会话 id，添加的账号的目录链接回默认的），表 `gen_metadata` 每次模型调用一行（idx 0、1…），`data` 是 protobuf。本机 2099 次有输出的调用（agy 1.5.16–1.5.23，Gemini 4 Neon、3.5 Flash Lite）对出来的字段，含义是按数据规律推的，agy 没有文档：
- `1.4.3` 这次调用的输出 token（`1.4.9` 思考 + `1.4.10` 正文 = `1.4.3`）；
- `1.11` 一个 Duration（秒 + 纳秒）：不论长短都在 4–10 秒，像是等第一段输出的时间；
- `1.12` 一个 Duration：随输出量增长，长回复约 100 tok/s（20220 token / 189.83 秒、17863 / 170.10、12793 / 130.75、5383 / 48.90），短回复只有 0.01–0.5 秒（整段一块到），像是第一段到最后一段的时间。

做法（`runtime/agy/speed.ts`，TurnDecode `basis: "agy"`）：发消息前记下库里最后一次调用的 idx，这一轮结束后读它之后的调用，速度 = 输出 token 之和 ÷ 各次（`1.11` + `1.12`）之和，含等第一个 token 的时间（和 Claude 子 agent 的 "request" 口径一样），轮尾显示「约 N tok/s」，悬停说明比 Claude / DSH 主会话的偏低、不能直接比。不用 `1.12` 单独算：整段一块到的回复，token 在 `1.12` 开始前就到了。agy 可能在回答之后才写最后一次调用：结束后 0.3、1、2.5 秒读，调用的输出加起来够 ACP 报的输出就停，到最后有多少算多少；没有调用（没写、文件不在）就不显示。本机一个 109 次调用的会话算出来约 83 tok/s。

没验证：字段含义是推的，agy 升级可能改；1.5.16 到 1.5.23 之间每个版本都有没逐个核对；思考模型的 `1.11` 里含不含服务端思考的时间（推断含）。

## 多账号和登录（12-01，事项 24）

### 查到的（agy 1.5.20，本机，临时目录里试的，没动本机的登录；脚本在主工作区 `studio/out/agy-accounts/`，不提交）

- **凭据在 Windows 凭据管理器**（`gemini:antigravity`，go_keyring），每个 Windows 用户只有一份：只换 `USERPROFILE` / `APPDATA` 启动 `agy acp`，日志照样「ChainedAuth: authenticated via keyring」。
- agy 自带的 **`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`**（日志原文「Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set」）让它不碰凭据管理器、改存文件；**`agy acp --gemini-dir <绝对路径>`** 把 agy 的数据整个挪过去，家目录不用改（改 `USERPROFILE` 的话 agent 跑的命令也拿到假家目录）。t3code 伪造 `SSH_CONNECTION` 也生效，不用。
- 打印模式（`agy -p /usage`）不认 `--gemini-dir`（「flags provided but not defined」），只能给这一个进程改 `USERPROFILE` / `HOME`；它不跑 agent 命令，没有上面的问题。
- ACP 登出方法叫 `logout`（返回 `{}`；`auth/logout`、`_agy/logout` 是 Method not found）。
- **「反复弹登录页」主要是 Studio 间接造成的**：没登录时 `agy -p /usage` 用 `rundll32 url.dll,FileProtocolHandler <Google 登录网址>` 开浏览器，stderr「Authentication required. Please visit the URL to log in … Waiting for authentication (timeout 60s)」；Studio 30 秒杀掉它，左下角每 5 分钟再读一次，就每隔几分钟弹一次（PATH 最前放一个假 `rundll32` 只记网址测到的）。账号「已登录但不合格」时也会这样是**推断**：二进制里「Print mode: eligibility check failed: %v」「Print mode: triggering interactive OAuth」两句挨着，没有不合格的账号复现不了。
- **本机 11-26 状态刷不对**：4 次点「登录」（ACP `authenticate`）都直接复用凭据管理器里的旧令牌（「authenticated via keyring」），没开浏览器；账号本身一直 `403 Verify your account to continue`。「检查」只开会话，这一步在要验证时也成功，403 到发消息才出来。14:33 那次之前令牌没了，于是开了浏览器、之后就好了；12:00 到 14:33 之间令牌怎么没的**原因未明**。所以「重新登录」要先 `logout` 再 `authenticate`；账号本身用不了时登出再登录还会卡在同一个账号上（浏览器自动选已登录的那个），要在网页上「使用其他账号」、用无痕窗口，或先打开 agy 给的验证链接。

### 用户定的（12-01，#781）

1. 多账号照建议：**默认账号就是 agy 自己那份**（`~/.gemini` + 凭据管理器，和终端里的 agy 共用；界面写明登出默认账号终端里的 agy 也会退出）；**添加的账号**各一个目录（`~/.gemini-accounts/<id>/.gemini`），启动带 `--gemini-dir` 和 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`。照 Claude 的规矩：只由人手动切，有 Gemini 会话在跑时不能切或登出当前账号，额度用完不自动换号。
2. 不转正式（见开头）。
3. **只有人在设置里点「登录 / 重新登录」才开浏览器**。没登录、已知用不了时不读额度；所有自动的 agy 调用（读额度、检查、探测）绝不开浏览器；会话碰到「要登录 / 账号用不了 / Verify your account」不自动重新登录，显示原话、验证链接和「登出 / 换账号」。
4. 子 agent：**和现有的子 agent 显示一样**（照 Claude 的：会话列表里挂在父会话下的子行、Focus 的 ▸ N、轮尾「子 agent +token」）；读 agy 内部库失败就安静退回现在的「后台工作流」行。
5. 速度：不可靠就继续不显示，不再花时间。（12-03 找到 agy 会话库里的时长，用户定做，见「每轮速度（12-03）」。）
6. 真登录验证（约 2 分钟）用户说时间再做，先做不用真登录的部分。

### 做法

- 账号（`runtime/agy/accounts.ts` AgyAccounts）：列表存 kv `settings:agy-accounts`，id `ga-<hex>`；默认账号的 id 是 `default`，kv 键沿用原来的（`agy:check`、`agy:tier`、`agy:usage`），添加的账号是 `<键>@<id>`。添加的账号目录里把 `antigravity-cli/conversations`、`brain` 链接（junction）回默认的 `.gemini`（会话记录共用，切换后原会话能接着用，待真登录验证），`config`、`skills` 等有就链接，`antigravity-cli/settings.json` 复制一份；删除时先 ACP `logout` 再删目录，只拆链接不碰链接指向的东西（`runtime/account-dirs.ts`，和 Claude 的账号共用）。
- 登录状态（`runtime/agy/signin.ts`）：每个账号 `未知 / 已登录 / 没登录 / 用不了`，带 agy 原话和验证链接（只取 accounts.google.com、support.google.com 的，排除 `/o/oauth2/` 登录网址）。由检查、读额度、会话开始和每一轮的结果更新；登录状态不再看 `acp-auth-state.json`。认的话：用不了 = `Verify your account`、`not eligible for Antigravity`、`ACCOUNT_NOT_ELIGIBLE…`、`GEMINI_ENTERPRISE_LICENSE_REQUIRED` 等，先于没登录；没登录 = `Authentication required`、`not logged into Antigravity`、`Please visit the URL to log in` 等。
- 不开浏览器：自动跑的 agy（`/usage`、检查的探测）PATH 最前放 Studio 数据目录下 `no-browser/rundll32.bat`（什么都不做），同时盯 stdout / stderr，一出现上面的话就杀掉，记下状态。只有「已登录」的账号读额度；「未知」的先检查一次；没登录、用不了的左下角写原因、不读。读额度时说要登录、但检查（ACP）能用的，记成「用不了」（agy 存着登录却又要求登录）。
- 会话：报错或 ⚠ 行里是上面的话时，不重试，换成「agy 没有登录 Google 账号（Gemini 账号「X」）…」或「这个 Google 账号现在用不了 Gemini（…agy：原话）。在浏览器里打开 <验证链接>…「重新登录」…「登出」」；之后这个账号成功的一轮把它标回已登录。
- 设置 → 模型 → Antigravity：账号列表（✓ 正在使用、本机默认；状态 ✓ ○ ! ◐ 加文字；邮箱从 agy 日志「authenticated successfully as」读；套餐），每行 切换 / 登录或重新登录 / 登出 / 检查 / 改名 / 删除，用不了的账号显示原话、「打开 Google 的验证页」和换账号的做法；「添加账号」。左下角每个 Gemini 账号一张卡，「切换」也走 `PUT /api/agy/accounts/current`。

### 子 agent（方案 B，12-01 用户定照 Claude 的子 agent 显示）

agy 1.5.20 的文件（12-01 14:40 那次真跑，本机）：
- 父会话的 `brain/<父>/.system_generated/logs/transcript.jsonl` 里，run_workflow 之后一步写着「Tool is running as a background task with task id: <父>/task-2」「Task Description: probe」；
- 工作流日志 `brain/<父>/.system_generated/tasks/task-N.log`：`- [phase] Echo`、每个结束的 agent 一行 `- [agent:self] Echo beta: done (75f67192-…): "Beta"`、最后 `Output:`。跑着的 agent 在不在里面不知道（只见过结束后的）；
- 每个 agent 的 `brain/<agent>/.system_generated/logs/transcript.jsonl`：USER_INPUT（提示词，包在 `<USER_REQUEST>` 里）、PLANNER_RESPONSE（model、input_tokens、cache_read_tokens、output_tokens、thinking、content、tool_calls，参数值是 JSON 文本）、GENERIC（工具输出），最后调 `finish`（参数 result）交回结果；
- 每个 agent 的会话库 `conversations/<agent>.db` 的 `gen_metadata` 里有父会话 id（root_cascade_id），从它第一次调模型起就有；`parent_references` 表是空的。

做法（`runtime/agy/workflow-agents.ts`）：会话里出现 run_workflow 就开始每 2 秒读一次。agent 从两处找：工作流日志列出的（带角色名和结束状态），和改动时间在工作流开始之后、`gen_metadata` 里含父会话 id 的会话库（只用 SQLite 的 `instr` 比字节，不解 protobuf；只读打开，马上关）——后者让跑着的 agent 一开始就出现，名字先用提示词第一行，日志列出后换成角色名。每个 agent 一个子会话（`kind: "sub"`、`runtimeRef = <父>/agent/<id>`，Host 重启后按它找回），步骤变成行（提示词、思考、回复、工具，`finish` 的结果当回复），用量 = 各步 input_tokens + cache_read_tokens（输入，含缓存）、output_tokens（输出），记在子会话的一个 turn 上，父会话里一行 `subagent` 带同样的用量——界面上的子 agent 行、会话列表的子行、Focus 的 ▸ N、轮尾「子 agent +N」都是现成的。一轮结束后还有 agent 在跑就接着读（30 分钟没有新东西才停），进程结束时再读一次，还在跑的标「已中断」。读不到（没有这些文件、库打不开、格式变了）只记一次日志，界面照旧只有「后台工作流」那一行。

没验证：真 agy 下跑着的 agent 是不是这样被找到（假 agy 按上面的格式写；12-01 的真跑只留下了结束后的文件）、`task-N.log` 里失败 / 取消的写法（按常见的词猜的）、agent 里再开 agent 的样子（都按根会话挂在父会话下）。下次真跑工作流时顺便看一眼。速度（方案 a）12-01 用户定不做。

### 待第二个 Google 账号时验证（真登录，约 2 分钟）

12-01 用户（#782）：「暂时没有第二个号，这个回头再测」——先不约，有第二个 Google 账号时再跑。在那之前下面几点都是**未验证**：

- 文件模式下令牌写在 `--gemini-dir` 里（不在家目录下）；登录添加的账号时凭据管理器里默认那份不变。
- 每个账号各读各的 `/usage`（打印模式改 `USERPROFILE` 后读的是那个目录的文件令牌）。
- 切换账号后原来的会话能接着用（`conversations` / `brain` 链接回默认目录）。
- 「重新登录」在同一个 ACP 进程里先 `logout` 再 `authenticate` 会真的开浏览器。

怎么跑（脚本在主工作区 `studio/out/agy-accounts/`，不提交：`real-login.mjs` 和它用的 `cred-stamp.ps1`；不调模型，不动本机 agy 的登录和 `~/.gemini` 的设置）：

1. 在 `studio/out/agy-accounts/` 下，PowerShell 里跑 `node real-login.mjs "<agy.exe 的路径>"`（winget 装的在 `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Google.AntigravityCLI_…\agy.exe`）；要同时验「重新登录」加 `--relogin`（浏览器会再开一次），想留下临时目录查看加 `--keep`。
2. 它在临时目录里照 Studio 的样子摆一个添加的账号（`--gemini-dir` + `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`，`conversations` / `brain` 链接回 `~/.gemini`），然后浏览器打开一次：登录**第二个** Google 账号（选「使用其他账号」）。
3. 输出每步一行 JSON（邮箱打码、令牌不打印），看这几行：`1 token files in --gemini-dir` 有文件、`1 token-ish files written in ~/.gemini during the run` 为空；`2 default sign-in` 的 `unchanged: true`（凭据管理器 `gemini:antigravity` 的写入时间没变）；`usage` 两行，added 和 default 各有额度行；`4 session/resume of a default session` 为 ok；`5 token files after logout` 为空、之后的 session/new 报 Authentication required。
4. 最后它登出这个账号、先拆链接再删临时目录。结果记回这一节，对不上的改 `runtime/agy/accounts.ts`。

## 「User location is not supported」和 Google IPv4 开关（12-01，事项 26）

12-01 下午起 agy 时好时坏地报 `FAILED_PRECONDITION (code 400): User location is not supported for the API use`（日志 `Detected location: CN`、fetch_config 403 LOCATION_NOT_ELIGIBLE），两个账号都中。用户怀疑 Google 走了 IPv6 出口，做了一套「Google 域名只用 IPv4」的脚本（`NODE_OPTIONS=--require google-ipv4.cjs`，改 `dns.lookup`）。本机查到的：

- **agy.exe 是 Go 程序**（1.5.20，二进制里 `Go buildinf: go1.28-20261102-RC01`，没有内嵌 Node），`NODE_OPTIONS` 对它不起作用；跑会话时也没有 Node 子进程替它发 Google 请求。
- **本机 IPv6 根本连不出去**：只有 Tailscale 的 `fd7a:…` 地址，没有 `::/0` 路由，连 Google 的 IPv6 地址立刻「向一个无法连接的网络尝试了一个套接字操作」。Google 的域名有 AAAA，但所有程序（agy、Node）都只能走 IPv4。所以不是 IPv6 出口的问题，这套脚本在本机对 Node 程序也不改变什么。
- **出口是 IPv4，而且去 Google 和去别处的出口不同**：Cloudflare trace 看到 38.181.86.102（SG），Google 的 DNS（`dns.google` 解 `o-o.myaddr.l.google.com` 的 edns-client-subnet）看到的是 54.169.89.0/24（AWS 新加坡）。公司网络按目的地分了线路，Google 把去它那里的出口时而判成 CN（推断：判定在 Google 那边、按那条线路的 IP，原因未明）。
- 能管到 agy 的「只走 IPv4」做法（hosts 写死 IPv4、`netsh interface ipv6 set prefixpolicy` 让 IPv4 优先、关网卡 IPv6）都要管理员、全机生效，而且在本机都不会有效果（本来就只有 IPv4）。真正能换掉被判 CN 的出口的是网络层：请 IT 让 Google 走另一条线路，或者给 agy 一个出口在别处的代理（Go 默认认 `HTTPS_PROXY`，agy 是否用默认 Transport 未验证）。

**这个开关没有做**（等用户在上面几条里选）。

## 条款

用个人 Google 账号经第三方程序驱动 agy，Google 是否允许没查到明确说法（Zed、JetBrains 有 ACP 接入，是不是 Google 官方认可的没查）。现在只是用户自己和团队内部用；对外公开前要再查，和 Anthropic 条款那条同样处理。

## 用户定的（11-24，批注）

- agy 里的 Claude / GPT-OSS 模型：**默认不可选**，设置里能把它们勾出来（Gemini 默认可选）。
- 合进 master：按建议，放在测试功能开关后面、默认关，每段做完就合，自动打包照常发。（12-09 起不再是测试功能，见开头。）
- 第 4 段（真模型）：用户做完账号验证后，可能请别人协助跑，到时拉一个协作（cowork）会话。真模型跑在哪台机器，那台机器上的 agy 就要登录好、验证过（登录状态在本机 `~/.gemini/antigravity-cli/`）。

## 沙盒和自动审批（11-24 查的，二进制里的说明文字 + `agy acp --help`）

- 不用沙盒照常能用：沙盒是可选的（`--sandbox`），本机那条日志只是警告，session/new 照样成功。命令直接在本机跑，和 Studio 里的 Codex、Claude 一样，安全靠审批。
- agy 有 `auto` 模式：「auto-approve edits and safe commands, prompt on irreversible actions」，但它**要系统终端沙盒**（「Auto mode is not available: it needs the OS terminal sandbox」），所以本机的 ACP 只给 default / accept-edits / plan。另有一句「--mode %s is not available for this account」，可能还和账号档位有关（未验证）。
- 它自己还有几条不问就放行的：空命令、只连本机的命令、它判断为无副作用的命令（日志里叫 PolicyGuardian 的 inert fast path）。
- 全部放行：`agy acp --dangerously-skip-permissions`（启动参数，整个进程有效）。
- `agy acp --login`：在终端里交互登录 Google 后退出，可以给设置页「登录」用（另一条路是 ACP authenticate）。

## 参考 t3code 的 agy 接法（11-24 子 agent 读源码，HEAD `ae45e009`，MIT）

pingdotgg/t3code 也是经 `agy acp` 接 Gemini（`apps/server/src/provider/acp/AntigravityAcpSupport.ts`、`antigravityAuthSupport.ts`、`AntigravityAuth.ts`）。打算照着做的：
- initialize 里声明 `fs.writeTextFile: false`（他们注释说声明了写能力，agy 会改成整文件写，不用 diff 编辑）。
- 启动环境：去掉继承来的 `GEMINI_API_KEY`、`GOOGLE_*`；设 `AGY_CLI_DISABLE_AUTO_UPDATE=1`。
- 系统提示走 session/new 的 `_meta.antigravity.systemPrompt.append`（initialize 里声明了才用），AMO 的角色卡可以放这里。
- 版本门槛：他们要 1.5 以上；1.5.0 起「一轮在跑时再发 prompt」是插进当前轮（steer），1.5.1 起不再只给白名单客户端（如 Zed）开非 Gemini 模型。
- 取消：发 session/cancel 后等 prompt 自己返回；续接用 session/resume；agy 回不了自己的对话，所以不做回退和分支。
- 状态检查要被动：查装没装、登没登录时不开会话。

和本机实测对不上、先不照搬的：他们说 agy 是带 Python 的单文件、每次启动解包约 1 GB 要一分钟，所以给每次启动单独的 TEMP；本机 1.5.16 的 initialize 几秒就回了，TEMP 里也没看到解包目录（版本不同？未验证）。他们伪造 `SSH_CONNECTION` 让 agy 不把登录放进系统钥匙串、用伪装的 User-Agent 读额度：都是绕 CLI 内部行为或涉及条款，不做。

- 界面上叫「Antigravity · Gemini」（11-24 用户：「这两件就按你的建议来」）。
- 权限对应：只读 = plan；可写 = accept-edits；完全 = `--dangerously-skip-permissions`（一个会话一个进程，换到或换出「完全访问」时换进程）。等系统升到 24H2 后再看要不要加「auto」。

## 第 2、3 段里自己定的（没问过用户）

- 镜像照 Claude Code、Codex 的做法（`packages/relay/src/mirror.ts` 的 `AGY_SOURCE`，工具名 `antigravity-cli`）：读 Google 的 `manifests/windows_<arch>.json`，下它给的 exe，按 sha512 校验，存成 `agy.exe`，默认开、每小时、只 x64、留 3 版。
- 平台（`packages/platform/src/agy-install.ts`）照 Google 的 install.ps1 装：exe 放 `%LOCALAPPDATA%\agy\bin\agy.exe`，再跑 `agy install`。`agy install` 失败不算装失败（install.ps1 也这样），只在结果里说一句。正在跑的 agy.exe 先改名挪开再放新的（同 Claude Code 的启动器）。
- Google 的清单只给最新版：从团队服务器装比 Google 旧的版本时，按服务器下载时记下的 sha512 校验（服务器当时按 Google 清单校验过）。
- winget 装的 agy：平台不替它装，「更新」跑 `winget upgrade --id Google.AntigravityCLI --exact --silent …`；「最新」照样从 Google 清单读。
- `agy install` 具体改了什么（PATH、PowerShell profile 里的别名）只看过 `--help`，**没在真机上跑过**；平台的安装只用假服务器和假 `agy install` 测过，真的 240 MB 下载没在平台上跑过（镜像部署后在服务器上会真下一次）。

## 第 1 段里自己定的（没问过用户）

- 角色卡和 AMO 的说明走 AMO MCP 的 instructions（和 DSH 一样），没用 `_meta.antigravity.systemPrompt.append`。agy 会不会把 MCP 的 instructions 放进提示词**未验证**，第 4 段看；不会的话改用 systemPrompt.append。
- AMO 的工具：除了要人先点头的那几个（`PROMPTED_WRITE_TOOLS`），agy 来问时 Studio 直接同意；真的标题是 `Run mcp_amo_<工具>`（12-09 从真实会话的审批卡看到）。R5-7 起（`runtime/agy/amo-call.ts`）要全对上才算：agy 说的 kind 是 `other`，整个标题是固定的几种写法之一，工具是 AMO 真有的，没有别的 MCP 服务器能读成同一个名字（`mcp_amo_task_get` 也可以是服务器 `amo_task` 的 `get`）。别的服务器看 Studio 给的、`config/mcp_config.json` 里的和 `antigravity-cli/mcp/` 下的文件夹。拿不准就弹审批卡。之前是在标题里任意位置找 `amo/` 这类字样，命令里带 `amo/` 也会被当成 AMO 工具直接同意。
- 「登录 Google 账号」走 ACP `authenticate`（oauth-personal），最多等 5 分钟；「退出登录」和 `tier` 没做。设置页把「检查能开会话」也算作已登录（在 agy 终端里登录的不会留下 Studio 读得到的记录）。
- 不能手动压缩，自动压缩点那页写「Antigravity 自己管理」；上下文提示里不给「现在压缩」。
- 审批卡上命令显示命令本身（`dir` 在会话行里会被读成「查看目录 · .」）。
