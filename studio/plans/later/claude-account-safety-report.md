# 用 Claude 官方账号（Pro / Max）跑 AMO 安不安全

> 状态：以后推进（2026-12-09，R5-12 的报告；里面的建议用户定先不做）。只出结论和建议，没改代码。代码按主仓库 master `f2c17a1f`（AMO Studio 0.9.134）核对；官方页面 2026-12-09 查看。给人读的版本：同名 `.html`。
> 2026-12-09 用户定：最后 8 条建议「都先不做，报告留着」，以后有时间再做，已记进 [claude-account-safety-fixes.md](claude-account-safety-fixes.md)；也不整理转给朋友的话。

## 结论（先看这段）

1. **他现在这样用（在自己电脑上、用自己装的 Claude Code、自己登录的订阅、做自己的事），风险低。** AMO 起的是 Anthropic 发布的原版 Claude Code（经官方 Agent SDK），登录走 Anthropic 自己的页面，AMO 不存、不转发他的 Claude 登录。官方页面明写「不妨碍最终用户用自己的订阅登录未修改的 Claude Code」。2026 年被 Anthropic 封掉的是另一类工具：拿订阅令牌、冒充 Claude Code 直接调接口的（OpenCode 之类），AMO 不是这样做的。
2. **但不是零风险，有一处灰色、几处会变成「给别人用」。** 灰色：Agent SDK 的页面写着第三方产品不能提供 claude.ai 登录和订阅额度，「额度」这一格 AMO 是自己读他本机的登录令牌去问 Anthropic 的，这是全篇最贴近条款红线的一处（只读、只发给 Anthropic、不存不外传，但「第三方读令牌」本身就是条款点名的事）。会变成「给别人用」的：协作里别人 @ 他的 AI、远程里别的账号的设备在他电脑上建任务，这时是别人在用他的订阅，个人订阅不允许。
3. **封号这件事，官方保留不经通知处理的权利，但我们没查到「本人登录 + 原版 CLI + Agent SDK 桌面壳」被封的公开案例**（没查到不等于没有）。更现实的是额度：AMO 里的用量和他在终端、网页里用的是同一份 5 小时和每周额度。
4. **建议他**：照旧用没问题；不要把用订阅的会话拉进协作或授权给别人的设备；无人值守的长跑（额度重置后自动继续、值守、循环）少开。**建议我们**：额度那一格改成不读令牌或加开关，远程和协作里挡住「别人用 Claude 订阅」，设置页把说明写清楚（见最后一节）。

## 怎么看这份报告

- 每条结论后面写了在哪里核对的：代码写 `文件:行`（路径相对 `studio/packages/`，行号按 `f2c17a1f`），官方页面写链接。
- 「没核对」的明写「没核对」。网上的说法单列在「传闻」里，不当结论。
- 官方页面全部 2026-12-09 查看；页面上没有写日期的，写「页面无日期」。

## 先把官方条款摆出来

| 页面 | 关键原文（英文原样） | 对 AMO 的意思 |
|---|---|---|
| Claude Code「Legal and compliance」<br>https://code.claude.com/docs/en/legal-and-compliance（页面无日期） | "OAuth authentication is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications." | 订阅登录是给「正常使用 Claude Code」的。 |
| 同上 | "Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider." | 做产品的开发者应该用 API key。AMO 就是基于 Agent SDK 的产品。 |
| 同上 | "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users." | AMO 没有自己的 Claude.ai 登录框（登录由 Claude Code 自己完成），请求也不是 AMO 代发，是他本机的 Claude Code 发。 |
| 同上 | "Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow." | **最要紧的一条**。AMO 不存令牌，但额度显示会**读**本机令牌（见 A3）；多账号登录时登录页给的代码经 AMO 转交给 Claude Code（见 A2）。 |
| 同上 | "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code as described under Can customers offer Claude Code in their products? above." | **对他最有利的一条**：本人用自己的订阅登录原版 Claude Code，是允许的。 |
| 同上 | "Customers may not pay for, resell, or intermediate Claude usage on their end users' behalf. Each end user must authenticate with their own Anthropic API key, Claude subscription plan credentials, or 3P inference provider credential …" | 每个人用自己的登录。AMO 正是这样：谁的电脑用谁的 Claude Code 登录。 |
| 同上 | "The Claude Code binary must not be modified. Claude Code must be installed and run as published by Anthropic …" | AMO 不改 Claude Code（见 A1）。 |
| 同上 | "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK." | 额度按「个人、正常使用」设计；无人值守的长跑是灰色。 |
| 同上 | "Anthropic reserves the right to take measures to enforce these restrictions and may do so without prior notice." | 可以不通知就处理。 |
| Agent SDK 概览<br>https://code.claude.com/docs/en/agent-sdk/overview（从 platform.claude.com 跳转过来，页面无日期） | "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK. Use the API key authentication methods described in the Quickstart instead." | **和上面那条「允许本人登录」放在一起读就是灰色地带**：AMO 是基于 Agent SDK 的第三方产品，又显示订阅额度。 |
| 同上 | "Your product should maintain its own branding and not appear to be Claude Code or any Anthropic product." | AMO 有自己的名字；界面上写「Claude Code · Claude 订阅」是说明用的什么，不是冒充。 |
| Claude Code 认证说明<br>https://code.claude.com/docs/en/authentication（页面无日期） | "On Windows, credentials are stored in %USERPROFILE%\.claude\.credentials.json and inherit the access controls of your user profile directory …" | 他的登录在这个文件里，AMO 读它的地方见 A3、B1。 |
| 同上 | "If you've set the CLAUDE_CONFIG_DIR environment variable, Claude Code keeps the .credentials.json file under that directory instead" | AMO 的多账号就是靠这个（官方的多账号做法）。 |
| 帮助中心 13189465「Log in to your Claude account」里的「Authenticating to subscription plans」<br>https://support.claude.com/en/articles/13189465（页面写「Updated today」） | "Subscription plans can only be used by subscribers, and the usage included in these plans is designed to support ordinary use of native Anthropic applications, including the Claude web, desktop, and mobile applications and Claude Code." | 订阅只给订阅者本人用。 |
| 同上 | "Use of third-party tools that misrepresent their identity to Anthropic's servers … attempt to route third-party traffic against subscription limits … is prohibited and such use may be enforced against."（引文按查看结果分段摘录，中间有省略） | 明确会处理的是「冒充身份」「把第三方流量算到订阅上」。AMO 发出的请求标的是 Agent SDK（见 A1），不冒充。 |
| 同上 | "If you're building a product, application, or tool for others, use API key authentication through Claude Console or a supported cloud provider." | AMO 给同事用，按这句，我们推荐的应该是 API key。 |
| 帮助中心 15036540「Use the Claude Agent SDK with your Claude plan」<br>https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan（2026-10-30） | "Update June 15, 2026: We've paused the previously-announced changes to Claude Agent SDK usage. For now, nothing has changed: Claude Agent SDK, `claude -p`, and third-party app usage still draw from your subscription limits." 以及 "when you're signed in with your Claude plan, the Claude Agent SDK and `claude -p` still draw from your subscription limits." | 用订阅登录跑 Agent SDK，算订阅额度。这页也说明官方知道「第三方应用用订阅额度」这件事存在。 |
| 帮助中心 17154008「Monthly API credits for Max, Ultra, and Team plans」<br>https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-and-team-plans（页面写「Updated over 3 weeks ago」） | "Available on Max, Ultra, and Team plans, including discounted Team plans. Free, Pro, and Enterprise plans aren't eligible." 以及 "When you're signed in with your Claude plan instead, `claude -p` and Agent SDK usage still draw from your plan's usage limits and don't use your API credits." | Max 每月送一笔 API 额度（表里 Max $100），但要用 API key 才走它；用订阅登录不走。Pro 没有。 |
| 帮助中心 11145838「Use Claude Code with your Pro, Max, or Ultra plan」<br>https://support.claude.com/en/articles/11145838（2026-10-30） | "These limits are shared across Claude and Claude Code, meaning all activity in both tools counts against the same limits." | 网页、桌面版、终端、AMO 共用一份额度。 |
| Consumer Terms（Pro / Max 适用这份）<br>https://www.anthropic.com/legal/consumer-terms（Effective Oct 8, 2025） | §2 "You may not share your Account login information, Anthropic API key, or Account credentials with anyone else." "You also may not make your Account available to anyone else." | 不能让别人用他的账号（协作、远程那几处要注意）。 |
| 同上 | §3(7) "Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it, to access the Services through automated or non-human means, whether through a bot, script, or otherwise."（查看结果按两段摘录） | 「自动化访问」要 API key 或官方明许。Claude Code 本身是官方许可的；AMO 安排的无人值守连跑是灰色。 |
| 同上 | §12 "We may suspend or terminate your access to the Services (including any Subscriptions) at any time without notice to you" | 封号不需要通知。 |
| Commercial Terms<br>https://www.anthropic.com/legal/commercial-terms（Effective Jun 17, 2025） | "Services under these Terms are not for consumer use." "Our consumer offerings (e.g., Claude.ai) are governed by our Consumer Terms of Service instead." | Pro / Max 是个人订阅，走 Consumer Terms，不走这份。Agent SDK 这个库本身按 Commercial Terms 授权（Agent SDK 概览原文："Use of the Claude Agent SDK is governed by Anthropic's Commercial Terms of Service"）。 |
| Usage Policy<br>https://www.anthropic.com/legal/aup（Effective Dec 8, 2026） | "Resell, proxy, or otherwise provide access to Claude through unauthorized means" "including services that route requests through consumer subscriptions" "or misrepresent the product or client being used" | 不能转卖、代理、冒充。AMO 不做这些；但「别的人通过他的 AMO 用他的订阅」会碰「provide access」。 |

**条款没回答的地方**：这些页面都没有直接说「一个桌面程序用 Agent SDK 启动用户本机的原版 Claude Code、用用户自己的登录」算哪一边。一边是「本人登录原版 Claude Code 不受限制」，一边是「基于 Agent SDK 的第三方产品不能提供 claude.ai 登录和额度、应该用 API key」。所以只能说**灰色偏安全**，不能说「明确允许」。

## A. 账号会不会出事

### A1. AMO 是怎么用他的账号的

- **跑的是他自己装的 Claude Code，原版、不改**。测试版是平台装的 Studio 包，包里不带 Claude Code（`../README.md:18`；`host/src/runtime/claude/executable.ts:9-12` 注释：「The portable build leaves Claude Code out (it is Anthropic's, not Studio's to hand out…)」）。找 Claude Code 的顺序：`AMO_STUDIO_CLAUDE` 变量 → SDK 自带的那份（只有源码运行才有）→ 本机装的（`executable.ts:69-75`）。AMO 用 Agent SDK 的 `query()` 启动它，把路径传给 `pathToClaudeCodeExecutable`（`host/src/runtime/claude/claude-runtime.ts:1063-1099`）。代码里没有改 Claude Code 二进制的地方（搜过 claude runtime 目录，没核对全仓库每一处）。
  - 附带一点：团队服务器有个「工具镜像」，从 Anthropic 下载 Claude Code、按官方清单校验 sha256 后在局域网分发，平台从这里装（`relay/src/mirror.ts:1-12`）。文件没改，但「在团队内部再分发 Anthropic 的程序」条款没明说允许，见最后「建议」第 7 条。
- **用的是他自己的登录**。Claude 订阅这个模型的登录方式在测试环境以外永远是「local」：本机 Claude Code 的登录（`host/src/runtime/claude/claude-login.ts:18-21`：`if (env.AMO_STUDIO_TEST !== "1") return "local";`）。启动时：
  - 不设 `CLAUDE_CONFIG_DIR`（他自己设过才带上），Claude Code 就和在终端里一样去找 `~/.claude`（`claude-env.ts:91`）；
  - 不给任何密钥（`claude-env.ts:77`：本机登录时 `key` 为空）；
  - 继承来的环境变量里，`ANTHROPIC_` 和 `CLAUDE` 开头的全部去掉（`claude-env.ts:84`），避免把别处的 Key 或令牌带进来；
  - 另加 `DISABLE_AUTOUPDATER=1`、`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`（让 AI 跑的命令拿不到认证变量）、`CLAUDE_CODE_BASH_EDIT_DIFF=0`（`claude-env.ts:100-108`）。
- **请求怎么标身份**：AMO 不设 `CLAUDE_CODE_ENTRYPOINT`（继承的 `CLAUDE*` 都去掉了），Agent SDK 自己设成 `sdk-ts`（在 `node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs` 里看到 `CLAUDE_CODE_ENTRYPOINT="sdk-ts"`；SDK 版本 0.3.304，对应 Claude Code 2.1.304）。也就是说 Anthropic 那边看到的是「Agent SDK 调的 Claude Code」，不是冒充终端里的 Claude Code。
- **模型请求不经过 AMO**：模型的请求是 Claude Code 进程自己发给 Anthropic 的，AMO 只在本机和这个进程通过 SDK 对话（没有 `ANTHROPIC_BASE_URL`，`claude-env.ts:89` 只在第三方渠道时设）。

### A2. 登录是谁做的

- **默认账号**：AMO 不做登录。没登录时提示「在终端运行 claude 登录一次」（`claude-env.ts:74-76`）。
- **加第二个账号（多账号，11-03 加的）**：AMO 在 `~/.claude-accounts/<id>` 下给每个账号一个配置目录，在里面跑 `claude auth login`（`host/src/runtime/claude/accounts.ts:15-18`、`:330`）。登录页是 Anthropic 的，在浏览器里打开。**有一处经过 AMO**：Claude Code 没终端时会让人「Paste code here」，AMO 设置页让人把登录页给的那串代码填进来，再写进 `claude auth login` 的输入（`accounts.ts:370-376` `loginCode`）。代码只是转交、不保存，但严格读「sign-in … must complete through Anthropic's own flow」，这一步可以挑。朋友只用一个账号就碰不到这里。
- 加的账号目录和默认目录共用对话记录、技能等（目录链接），复制 `CLAUDE.md`、`settings.json`、`keybindings.json`；**不复制 `.credentials.json`**（`accounts.ts:35-37`）。每个账号的登录文件是 Claude Code 自己写在它的目录里的。

### A3. 额度怎么算、AMO 怎么读额度

- **怎么算**：AMO 里的 Claude 会话和他在终端、网页、桌面版里用的是**同一份**订阅额度（帮助中心 11145838、15036540，见上表）。AMO 另外会花额度的地方：「自动起名」如果选了「本机 Claude Code」，每次起名启动一次 Claude Code，用订阅额度（`ui/src/settings/TasksPage.tsx:18` 的说明文字；默认选哪个没核对）。
- **怎么读（这是最碰线的一处）**：左下角和额度页的百分比，是 AMO 自己去问 Anthropic 的：
  - 从他的配置目录读 `.credentials.json` 里的 `claudeAiOauth.accessToken`（`host/src/runtime/claude/claude-usage.ts:28-39`）。只读不写；过期了不自己续（「only Claude Code itself renews it」，`:24-26`），加的账号过期时让 Claude Code 自己跑一次 `auth status` 去续（`usage-tracker.ts:105-113`）。
  - 拿它 `GET https://api.anthropic.com/api/oauth/usage`（`claude-usage.ts:52-56`；地址来自 `usage-tracker.ts:88`，Claude 订阅没有 baseUrl，所以只会是 api.anthropic.com；只对 Claude 订阅这个模型问，`claude-runtime.ts:637-640`、`:1403-1404`）。最快 30 秒一次（`usage-tracker.ts:72`），有多个账号时每 5 分钟顺带问一次（`claude-runtime.ts:710-726` 的 account tick，`:119`）。
  - 令牌只在内存里用，不写盘、不进日志（日志只记认证变量的**名字**不记值，`host/src/runtime/claude/account-log.ts:6-19`），也不发给 Anthropic 以外的地方。
  - **但「第三方程序读 Claude.ai 令牌」本身就是条款里 "collect … Claude.ai credentials or session tokens" 最接近的情形**；Agent SDK 页面又说第三方产品不能提供「rate limits」。所以这一格是灰色里最该改的（建议第 1 条）。10 月就记过这一点，到现在没改。
- **另一路，不读令牌**：会话跑的时候 Claude Code 会发 `rate_limit_event`，AMO 也记它（`usage-tracker.ts:116`），只在接近上限时有百分比，平时只有重置时间。改法可以只用这一路。

### A4. 会不会被限制或封号

- **条款层面**：见上面的表。他「本人、原版 Claude Code、自己的订阅」这一块有官方原文撑着；AMO 是 Agent SDK 产品、显示额度、读令牌这几处是灰色。
- **官方说会处理的**：冒充客户端、把第三方流量算到订阅上、转卖代理、共享账号（13189465、Usage Policy、Consumer Terms §2）。AMO 的默认用法不属于这些；会变成「共享」的见 A5。
- **自动化**：Consumer Terms §3(7) 禁止非 API key 的「automated or non-human means」，除非官方明许。Claude Code 本身（包括它的 `/loop`、`claude -p`）是官方产品，算许可。AMO 加的几样无人值守：
  - 碰到额度上限后，**默认**在重置后自动继续（`host/src/runtime/claude/wake-control.ts:46`：`autoContinue = … ?? true`）；
  - 值守、循环、小队领队派活（人开的才跑）。
  这些都是他自己开的、在他自己电脑上做他自己的事，属于「重度个人使用」，不是给别人用；但「Advertised usage limits … assume ordinary, individual usage」，长时间无人值守地连跑是最可能被当成异常用量的样子。
- **实际被封的情况**：见文末「传闻」。我们没查到「本人登录 + 原版 CLI + Agent SDK 桌面程序」被封的公开报道。没查到不等于没有。

### A5. 「团队里给同事用」和「个人自己用」的区别

10 月的判断是「个人开发自己用，先照旧」。现在 AMO 在测试通道给同事用，朋友是其中之一。要分开看两件事：

- **AMO 发给同事**：每个人在自己电脑上，用自己装的 Claude Code、自己的订阅。这符合 "Each end user must authenticate with their own … Claude subscription plan credentials"，也不是 AMO「代表用户转发」。但按帮助中心「If you're building a product, application, or tool for others, use API key authentication」，**做给别人用的工具，官方推荐的是 API key**。我们现在的界面没这么推荐（建议第 3 条）。
- **同事之间互相用到对方的订阅**（这是真正要防的）：
  - **远程**：配对的设备可以在这台电脑上建任务、发消息，会话在这台电脑上跑、用这台电脑的模型账号。默认「同账号的设备」直接跑，「别的账号的设备」先等确认（`protocol/src/remote.ts:870`：`{ sameAccount: "run", otherAccount: "confirm" }`）。界面提醒了「只配对你自己的其他设备…个人订阅不能给别人用」（`ui/src/remote/PairDialog.tsx:76`、`ui/src/task/GrantDialog.tsx:69`），把「别的账号」改成直接跑时有红字提醒（`ui/src/remote/RemoteDialog.tsx:641`）。**但代码没拦**：别的账号的设备经他确认后，照样可以选他的 Claude 订阅跑（没找到按模型挡的地方；只读了 `create.ts` 的安全设置部分，没逐行核对整个远程建任务流程）。
  - **协作（cowork）**：他把一个会话拉进协作后，房间里别人 @ 他的 AI，消息会在会话空闲时自动送进去、开跑（`host/src/features/teamrelay/cowork.ts:1-12`）。也就是**别人的一句话会花他的订阅额度、让他电脑上的 AI 动起来**。这比远程更隐蔽。
  - **中转找人**：他的 AI 问同事、同事回复后自动送回他的会话继续（`host/src/features/teamrelay/service.ts` 开头注释）。这是他自己的 AI 在做他自己的事，回复只是输入，算正常。
  - **远程额度**：只推给同账号设备；别的账号的设备要他勾「让它看我的模型额度」才给（`host/src/features/remote/usage.ts:6-14`），给的是百分比，不是令牌。

## B. 凭据和数据安不安全

### B1. AMO 碰不碰他的 Claude 登录凭据

| 做什么 | 结论 | 在哪看到的 |
|---|---|---|
| 存 | **不存**。令牌模式 10-27 删了（`b58070a`）；Studio 能写进 Windows 凭据管理器的只有 `deepseek-v4` 这一项（`host/src/core/shared.ts:118`）和第三方渠道的 Key（`host/src/runtime/channels.ts:384`）。Claude 订阅这一项不可写。 | 如左 |
| 读 `.credentials.json` 是否存在 | 读（只看文件在不在，不读内容），判断有没有登录 | `host/src/runtime/claude/claude-login.ts:43-49` |
| 读 `.credentials.json` 内容 | **读**，只为额度那一格取 `accessToken` | `host/src/runtime/claude/claude-usage.ts:28-39` |
| 读 `~/.claude.json` 的 `oauthAccount` | 读名字、邮箱、套餐、账号 id（不是密钥），显示在账号列表；有多个账号时写进 `host.log` 排查 | `accounts.ts:423-443`、`account-log.ts:44-57` |
| 传给 Anthropic 以外 | **不传**。令牌只发给 `api.anthropic.com/api/oauth/usage` | `claude-usage.ts:53`、`usage-tracker.ts:88` |
| 写进日志 | 不写令牌；认证变量只记名字。**邮箱会进 `host.log`**（多账号时），他把日志包发给别人时会带出去 | `account-log.ts:12-19`、`usage-tracker.ts:89-94`、`claude-runtime.ts:675` |
| 打包日志 | 日志包存到他自己选的本地文件，不自动上传 | `platform/src/platform.ts:936`；内容过滤只看了注释（`platform/src/log-pack.ts:71`），没逐行核对 |

注：`host/src/runtime/credentials.ts:5-6` 的注释还写着「the one entry it writes is the Claude subscription token」，这是 10-27 以前的说法，已经不对（建议第 8 条）。

### B2. 第三方渠道的 Key 存在哪（和 Claude 订阅无关，顺带）

- 存在 Windows 凭据管理器，名字 `AgentMonitorOverlay/model-provider/<id>`，UserName `amo-studio`，`Persist = 2`（本机、当前 Windows 用户）（`host/src/runtime/credentials.ts:3-7`、`:20`、`:98`）。
- Key 交给 PowerShell 时走环境变量和标准输入，不上命令行（`credentials.ts:5-7`、`:26-29`）。会话里用 `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`，AI 跑的命令打印环境也看不到 Key（`claude-env.ts:101-103`）。
- 设置页只返回「存了没有」，不返回 Key 本身（`host/src/features/config/service.ts:509-519`）。

### B3. 对话内容去哪

- **默认只到 Anthropic**：模型请求由他本机的 Claude Code 直接发给 Anthropic（A1）。对话记录在 Claude Code 自己的 `~/.claude/projects/`（官方说明：明文存本地、默认留 30 天，https://code.claude.com/docs/en/data-usage）和 AMO 的数据目录里，都在他的电脑上。
- **会经过团队服务器的，都要他自己开**：
  - 中转找人：AI 要发给同事的话默认每条先等他确认（`host/src/features/teamrelay/service.ts` 开头注释，设置里可关）。消息存在团队服务器的中转数据库里。
  - 协作：拉进协作的会话，AI 发的话进协作房间，存在服务器上，房间里的人都看得到。
  - 远程：默认关，要他在 AMO 平台登录后手动打开（`host/src/features/remote/service.ts:31-35`）。授权出去的任务，整张任务的会话内容经团队服务器转给对方设备；服务器只转不存（`relay/src/devices.ts:22-23`：「Frames are never stored or read beyond their envelope」）。
  - 问题页：只有他自己去报问题、或开值守读问题时才有。
- **传输**：团队服务器地址是 `http://…:47120`（`account/src/account.ts:13`、`:55`），**局域网里是明文 HTTP**。走 Tailscale 时 Tailscale 自己加密。远程里的对话内容在办公室局域网上是能被抓包看到的（建议第 6 条）。
- **团队服务器的管理员**看得到中转、协作的内容（存在服务器上）。远程内容不落盘，但服务器进程理论上能读到。

### B4. 遥测

- **Claude Code 的遥测**：AMO 10-27 起不再设 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`（`e62f47f`），所以和他在终端用 Claude Code 一样（`claude-env.ts:92-99` 注释写了原因：关掉它会让 Claude Code 拿不到功能开关，auto 模式退回每条命令前扫 git，桌面卡）。官方说明：指标「never include your code, prompts, or file paths」；Pro / Max 登录时错误报告会发到第三方错误追踪服务；可以用 `DISABLE_TELEMETRY=1`、`DISABLE_ERROR_REPORTING=1` 各自关（https://code.claude.com/docs/en/data-usage）。他想关，可以在自己的 `~/.claude/settings.json` 的 `env` 里设，AMO 会跟着生效（AMO 让 Claude Code 照常读这份设置，`claude-runtime.ts:1067-1070`）。注意关 `DISABLE_TELEMETRY` 有上面说的卡顿副作用，只关错误报告没有。
- **AMO 自己的遥测**：没找到 AMO 往外发使用统计的代码。**没有逐个排查 AMO 的所有网络请求**，只确认了上面几处（额度、中转、协作、远程、问题页、平台检查更新）。

### B5. AI 在 AMO 里能做什么

- **权限档位**（`host/src/runtime/choices.ts:78-88`）：默认「每次询问」（Claude Code 的 `default`）；还有「帮我审批」（`auto`，Claude Code 的分类器代批）、「自动接受编辑」、「只做计划」、「全部允许」（`bypassPermissions`）。AMO 启动时总是带上 `allowDangerouslySkipPermissions: true`，这只是为了中途能切到「全部允许」，会话本身用它选的档（`claude-runtime.ts:1074-1076`）。子 agent 想自己要更高权限，会被钩子去掉（`claude-runtime.ts:124-125`）。
- **以他的 Windows 用户身份运行**：AI 能读他能读的所有文件，**包括 `~/.claude/.credentials.json`**。这和他直接在终端用 Claude Code 一样，不是 AMO 带来的新风险；但在「全部允许」下，被提示词注入的 AI 读走令牌是可能的。所以「全部允许」少用，尤其在会读外部内容（网页、别人发的协作消息）的会话里。
- **别的会话**：同一台电脑上 AMO 的会话之间可以互发消息（AMO 的 MCP 工具），领队能看队员的进展。都在他自己的电脑上、他自己的账号下。
- **本机别的程序**：Studio 后台只听 `127.0.0.1`，每个 `/api` 请求要带 Host 的令牌（`host/src/http/server.ts:22`）。局域网里别的电脑连不进来。
- **远程设备**：只能碰授权给它的那张任务（「a device reaches nothing else of this computer — no other task, project, setting or file」，`host/src/features/remote/grants.ts:16-19` 开头注释），授权分只读 / 可写 / 完全（`protocol/src/remote.ts:237`）。拿不到他的登录凭据（没有任何远程命令读凭据；按授权逐条检查的逻辑只读了注释，没逐行核对）。

## t3code 怎么做的（对照）

t3code 是一个开源的同类工具（桌面 / 网页 / 手机都能接同一台机器上的 agent）。本地源码 `G:\PROJECT\_ref\t3code`，提交 `54702074`（2026-12-05）。下面路径相对它的根目录。

| 项 | AMO | t3code |
|---|---|---|
| 怎么起 Claude | Agent SDK `query()` 启动本机的 Claude Code（包里不带 Claude Code）。`executable.ts:9-12`、`claude-runtime.ts:1063-1099` | 一样：Agent SDK `query()`（SDK 0.3.321），并且在依赖里**特意删掉 SDK 自带的 Claude Code**，「The SDK always receives the user's Claude executable」（`pnpm-workspace.yaml:160-168`）；起名之类直接跑 `claude -p`（`apps/server/src/textGeneration/ClaudeTextGeneration.ts:335-367`） |
| 用谁的登录 | 他本机 Claude Code 的登录（`~/.claude`），不设 `CLAUDE_CONFIG_DIR`。`claude-login.ts:18-21`、`claude-env.ts:91` | 一样：`~/.claude` 或 `CLAUDE_CONFIG_DIR`（`apps/server/src/provider/Drivers/ClaudeHome.ts:16-46`）；也可以用 API key |
| 自己有没有登录界面 | 没有。默认账号让人去终端 `claude` 登录；多账号时后台跑 `claude auth login`，登录代码经 AMO 转交（`accounts.ts:330`、`:370-376`） | 没有。在它内置的终端里跑 `claude auth login`（`apps/web/src/onboarding/providerReadiness.logic.ts:67-78`），代码由人在终端里自己贴，**不经过 t3code 的程序逻辑** |
| 多账号 | 有，可切换；不会自己换号（`accounts.ts:15-28`） | 有，按「实例」各指一个配置目录；**特意不做自动换号**：「T3 Code intentionally does not include an automatic multi-account switcher to avoid risking provider TOS bans.」（`docs/user/faq.md:54`） |
| 存不存令牌 | 不存（`core/shared.ts:118`） | 不存（只读，没找到写的地方） |
| 读不读令牌 | **读**，为了额度，**默认就读**（`claude-usage.ts:28-39`） | **读**，为了「重置额度」（reset credits），但**默认不读，要人在设置里同意「usage access」才读**（`apps/server/src/provider/Drivers/ClaudeDriver.ts:112` 默认 `false`；`apps/server/src/provider/claudeResetCredits.ts:194-201`） |
| 令牌拿去干什么 | `GET api.anthropic.com/api/oauth/usage`，不带特别的 User-Agent（`claude-usage.ts:53-55`） | 同一个接口，另外还会 `POST /api/organizations/{org}/reset_rate_limits` 兑换重置额度；而且**请求头冒充 Claude Code**：`"user-agent": \`claude-cli/${version} (external, cli)\``（`claudeResetCredits.ts:203-208`、`:281-295`） |
| 额度主要从哪来 | 读令牌问接口；会话里的 `rate_limit_event` 作补充（`usage-tracker.ts`） | 主要用 **SDK 自己的接口** `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET()`，由 Claude Code 自己去问，t3code 碰不到令牌（`apps/server/src/provider/ClaudeProvider.ts:547-556`）；加上会话里的限额事件 |
| 请求标识 | 不设，SDK 默认 `sdk-ts` | 设成 `CLAUDE_CODE_ENTRYPOINT: "t3-code"`（`ClaudeHome.ts:75-90`），自报家门 |
| 环境变量 | 去掉继承的 `ANTHROPIC_*` / `CLAUDE*`；设 `SUBPROCESS_ENV_SCRUB` 等（`claude-env.ts:84-108`） | 继承全部环境，只去掉 Claude 宿主会话的几个变量（`ClaudeHome.ts:51-64`）；都不设 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` |
| 默认权限 | 「每次询问」（`default`）（`choices.ts:78`） | **「Full access」，即 `bypassPermissions`**（`packages/contracts/src/providerPolicy.ts:32`、`docs/user/permission-modes.md:5`） |
| 远程 | 默认关；经团队服务器转，只给授权的那张任务；局域网明文 HTTP | 核心功能：局域网（`t3 serve --lan`）、Tailscale HTTPS、它自家的 T3 Connect 隧道、SSH；配对用一次性凭据，完整授权的客户端「Everything the server's OS user can do. This is the default grant.」（`SECURITY.md:28-29`） |
| 自己的遥测 | 没找到 | **默认开**（CI 以外），发到 `ingest.t3.codes`：模型、权限档、耗时、token 数等；写明不含提示词、回复、文件和凭据（`apps/server/src/telemetry/AnalyticsService.ts:70-83`、`docs/user/telemetry.md:3-7`）；可用 `T3CODE_TELEMETRY_ENABLED=false` 或 `DO_NOT_TRACK` 关 |
| 文档怎么说条款 | Studio 界面里没提条款，只在远程配对处写「个人订阅不能给别人用」 | 「**Your subscriptions.** T3 Code does not resell tokens. It drives the agents you are already signed in to.」（`README.md:32`）；FAQ「Will I get banned for using my subscription? — No. T3 Code stays within the TOS of Claude Code…」（`docs/user/faq.md:48-50`）。**没引用也没链接 Anthropic 的任何条款页**；这句「不会被封」是 t3code 自己的说法 |

**对照下来：**

- 两边的**主路径一样**：Agent SDK + 用户本机原版 Claude Code + 用户自己的登录。t3code 把这个当成卖点公开写（「bring-your-own-subscription」，`AGENTS.md:5`）。这说明这种做法在同类开源工具里是主流，但**不能当作 Anthropic 认可的证据**。
- **t3code 做得比我们好的**：读令牌要人先同意、默认不读；额度主要走 SDK 自己的接口，不碰令牌；不做自动换号并写明原因；请求自报 `t3-code`。
- **t3code 比我们更冒险的**：读令牌时冒充 `claude-cli` 的 User-Agent（正是帮助中心点名「misrepresent their identity」的做法）；还调「兑换重置额度」这种非公开接口；默认「全部允许」；远程是核心功能且默认授权就是整台机器；自己的遥测默认开。
- **AMO 能直接学的**：我们用的 SDK（0.3.304）里**已经有** `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`（`node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts:3108`，注释说返回「plan rate-limit utilization」，但标着实验性、随时可能改）。换成它，额度那一格就不用 AMO 自己读令牌了（建议第 1 条）。

## 10 月查过的结论（当时的记录，原样附上）

> 10-24 查过：法律与合规页、agent-sdk 概览、认证说明、帮助中心文章 13189465、Commercial Terms。结论：拿 Agent SDK 做产品给自己的客户用是允许的（Commercial Terms）；冲突在于 Anthropic 不允许第三方开发者提供 Claude.ai 登录、用 Free/Pro/Max 的凭据转发请求，也不许收集、存储、中转 Claude.ai 的令牌，给别人用的产品应该用 API key。当时 Studio 的「令牌模式」（存 claude setup-token）和从 ~/.claude 凭据读额度碰到这一条，用本机登录算灰色地带。确认框里写的「帮助中心 2026-06 起 Agent SDK 和第三方应用可以用订阅额度」和当时的帮助中心对不上。
>
> 用户 10-24 说：「回头正式对外时我们再做调整」，个人开发自己用先照旧。
>
> 10-27：令牌模式删了（b58070a），带那句话的确认框一起删了；Studio 的 Claude 会话不再设 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC（e62f47f），遥测和他自己用 CLI 一样。
>
> 那时留着没做、准备正式对外时做的：推荐用 API key 渠道；本机登录和额度显示的措辞；写明和 Anthropic 无关联；THIRD_PARTY_NOTICES 里列上 SDK。
>
> remote-session 方案里写过：远程配对只给「你自己的其他设备」，A 的 Claude 个人订阅不能给别人用（Anthropic 条款）。

**现在核对下来哪些变了：**

| 当时的说法 | 现在 | 依据 |
|---|---|---|
| 令牌模式存 setup-token，碰线 | **已去掉**。测试以外登录方式恒为本机登录；Claude 订阅凭据不可写 | `claude-login.ts:18-21`、`core/shared.ts:118`；`b58070a` |
| 从 ~/.claude 凭据读额度，碰线 | **没变**，仍然读 `accessToken` 问 `/api/oauth/usage`；11-03 起多账号时每个账号都读 | `claude-usage.ts:28-39`、`usage-tracker.ts:32-40` |
| 遥测和 CLI 一样 | 没变 | `claude-env.ts:92-99` |
| 「2026-06 起第三方应用可以用订阅额度」对不上 | 那个确认框已删。现在帮助中心 15036540 写的是：6 月的变化暂停，「Claude Agent SDK, `claude -p`, and third-party app usage still draw from your subscription limits」；10-07 起 Max / Ultra / Team 每月有 API 额度，但只在用 API key 时走 | 帮助中心 15036540、17154008 |
| 法律页的措辞 | 现在多了明确的一句「Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code…」，以及「Customers may not … intermediate Claude usage…」「binary must not be modified」。10 月记录里没有这几句，**是否 10 月后新加的没核对**（我们没存当时的原文） | 法律与合规页 |
| 推荐 API key 渠道 | **没做**。设置页 Claude 那段只写「用本机 Claude Code 的登录。可以登录多个账号…」 | `ui/src/settings/ClaudeAccountsSection.tsx:83` |
| 本机登录和额度显示的措辞 | **没做** | 同上 |
| 写明和 Anthropic 无关联 | Studio 界面里**没有**。仓库根目录 `THIRD_PARTY_NOTICES.md:44` 有一句「AMO is not affiliated with, endorsed by, or sponsored by those owners」（2026-08-15，老 AMO 时期的），Studio 包里带不带没核对 | `THIRD_PARTY_NOTICES.md:44` |
| THIRD_PARTY_NOTICES 列上 SDK | **没做**。Studio 包里带着 `@anthropic-ai/claude-agent-sdk`（它的 LICENSE：「© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements outlined here: https://code.claude.com/docs/en/legal-and-compliance.」） | `node_modules/@anthropic-ai/claude-agent-sdk/LICENSE.md` |
| 远程只给自己的设备 | 界面文字照旧这么写；**但 11 月以后加了「别的账号的设备」**（默认先确认），代码没挡 Claude 订阅 | `PairDialog.tsx:76`、`RemoteDialog.tsx:641`、`protocol/src/remote.ts:870` |
| 「个人开发自己用」 | **变了**：现在测试通道给同事用，另有协作、远程两条能让别人用到他订阅的路（A5） | — |

## 网上的说法（传闻，不当结论）

以下来自新闻和博客，2026-12-09 搜索，没有逐条核对 Anthropic 原始公告：

- 2026-01：有报道说 Anthropic 开始在服务器端拦第三方客户端用 Max 的 OAuth 令牌（例：https://news.creeta.com/en/claude-code-oauth-block-2026-third-party-tools/）。
- 2026-02-19 前后：法律与合规页加了「OAuth 只给 Claude Code 和 Claude.ai」的说明，多家媒体报道（https://www.theregister.com/software/2026/02/20/anthropic-clarifies-ban-on-third-party-tool-access-to-claude/5014546 、https://winbuzzer.com/2026/02/19/anthropic-bans-claude-subscription-oauth-in-third-party-apps-xcxwbn/ 、https://alternativeto.net/news/2026/2/anthropic-officially-bans-using-subscription-authentication-for-third-party-claude-use）。
- 2026-04：有博客说 OpenCode、Cline、RooCode 等用 Pro/Max OAuth 的被整体切断；来源是二手博客。
- 2026-05～06：宣布过 6-15 起 Agent SDK 和 `claude -p` 改走单独的月度额度，后来暂停（这一条帮助中心 15036540 证实了「暂停」）。
- 这些被拦的工具的共同点是**自己拿订阅令牌去调 Anthropic 接口、并让服务器以为是 Claude Code**。AMO 不是：它启动的是原版 Claude Code，请求由 Claude Code 发出并标为 Agent SDK。这一点是我们按代码得出的区别，不是官方说的。

## 建议 AMO 改的地方（只是建议，按要紧程度排）

1. **额度那一格不再读他的令牌**。做法：改用 SDK 已有的 `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET()`（让 Claude Code 自己去问，t3code 主要就这么做），加上会话里的 `rate_limit_event`；实验接口不可用时，读令牌那一路要么去掉，要么学 t3code 改成设置里的开关、默认关、写清楚「AMO 会读你本机 Claude Code 的登录去问 Anthropic 你的用量，只发给 Anthropic」。这是全篇唯一明确碰到条款原文（collect … tokens、offer … rate limits）的地方。
2. **挡住「别人用他的 Claude 订阅」**：远程里别的账号的设备建任务、协作里被 @ 自动开跑，遇到 Claude 订阅（以及 ChatGPT 个人订阅）的会话时，要么不许、要么只许 API key 渠道；至少在拉进协作时提示「别人 @ 它会花你的订阅额度」。
3. **设置 → 模型 → Claude 那段说明改写**：写明「AMO 只是启动你本机的 Claude Code，用你自己的订阅，额度和网页、终端共用；AMO 与 Anthropic 无关联」；给团队或对外用时推荐 API key 渠道（这是 10 月就定了要做的）。
4. **额度重置后自动继续的默认值改成「不继续」**，或者至少在 Claude 订阅上默认不继续；值守、长循环建议用 API key 渠道。降低「像机器人一样连跑」的样子。
5. **多账号登录时让人在终端里完成**（或打开一个终端跑 `claude auth login`），不再经 AMO 转交登录代码。
6. **团队服务器换成 HTTPS**（至少远程、协作这两条），或在说明里写清楚局域网内是明文。
7. **工具镜像分发 Claude Code**：确认条款是否允许团队内部再分发；不确定的话改成只代下载、不长期保存，或者让平台直接从 Anthropic 装。
8. **小事**：`host/src/runtime/credentials.ts:5-6` 的过时注释改掉；Studio 包里放一份第三方声明，列上 Agent SDK 和它的许可；`host.log` 里的邮箱打码（日志包会被发给别人）。

## 没核对的

- 远程「别的账号的设备」建任务时，按模型有没有限制：只读了安全设置和界面文字，没逐行核对建任务流程。
- AMO 全部网络请求有没有别的遥测：没逐个排查。
- 日志包的过滤是否把对话内容都去掉：只看了注释。
- 「自动起名」默认用哪个模型：没核对。
- 法律与合规页那几句是不是 10 月之后新加的：没有当时的原文可比。
- 朋友机器上的实际情况（装的哪个版本的 Claude Code、开没开协作或远程）：没看，也不该看。
