# Claude 官方账号用 AMO：后续改动

> 状态：以后推进（2026-12-09，用户定：报告里的 8 条建议「都先不做，报告留着」，「后面有时间再做」）。还没开工。

来由：R5-12 的报告 [claude-account-safety-report.md](claude-account-safety-report.md)（给人读的版本：同名 `.html`，不进 git）。报告查了三件事：用 Claude 订阅跑 AMO 违不违反 Anthropic 的条款，AMO 碰不碰 Claude 的登录凭据，和 t3code 的做法对比。条款原文、代码位置、t3code 对照都在报告里，这里只记要改什么、为什么、怎么验。行号按 master `f2c17a1f`（0.9.134），开工时先重新核对。

## 用户定的

- 2026-10-24：「回头正式对外时我们再做调整」，个人开发自己用先照旧。
- 2026-12-09：AMO 已经在测试通道给同事用，不再完全是「个人自己用」。报告列了 8 条建议，用户定「都先不做，报告留着」，以后有时间再做。

## 要改的（按要紧排）

### 1. 额度那一格不再读用户的令牌

- 现状：`host/src/runtime/claude/claude-usage.ts:28-39` 从 `.credentials.json` 读 `claudeAiOauth.accessToken`，用它去 `GET https://api.anthropic.com/api/oauth/usage`（`:52-56`）。多账号时每个账号都读（`usage-tracker.ts:32-40`）。
- 为什么改：这是全篇唯一明确碰到条款原文的地方。法律与合规页写 "developers may not collect, store, or intermediate Claude.ai credentials or session tokens"，Agent SDK 概览写第三方产品不得提供 "claude.ai login or rate limits"。
- 做法：改用 SDK 自带的 `query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })`，由 Claude Code 自己去问（SDK 0.3.304 已有，`sdk.d.ts:3108`；t3code 的额度主要就走它，`apps/server/src/provider/ClaudeProvider.ts:547-556`），再加上会话里的 `rate_limit_event`（`usage-tracker.ts:116`）。
- 没定的：
  - 这个接口要有一个活着的 Claude 进程才能问。没有会话在跑时，是起一个不发模型请求的探针进程（t3code 的做法，`ClaudeProvider.ts:478`、`:514-528`），还是只显示最近一次的结果？
  - 多账号时每个账号都要各起一个探针吗？
  - 接口标着实验性。它变了或没了时，退回读令牌（做成设置开关、默认关、写清楚会读什么、发给谁，像 t3code 的 usage access，`ClaudeDriver.ts:112`），还是干脆不显示百分比？
- 怎么验：单测换成假的 SDK 回答；host.log 里确认不再出现读 `.credentials.json` 内容的调用（`localAccessToken` 不再被调用，或只在开关打开时调用）；额度栏、远程额度（`features/remote/usage.ts`）照常有数。

### 2. 挡住「别人用他的 Claude 订阅」

- 现状：
  - 协作里，别人 @ 拉进来的会话，消息会在会话空闲时自动送进去开跑（`host/src/features/teamrelay/cowork.ts:1-12`）。
  - 远程里，别的账号的设备可以在这台电脑上建任务。默认先确认（`protocol/src/remote.ts:870`），界面有提醒（`ui/src/remote/RemoteDialog.tsx:641`、`PairDialog.tsx:76`），但代码没按模型挡。
- 为什么改：Consumer Terms §2 "You also may not make your Account available to anyone else."，Usage Policy 也不许 "provide access to Claude through unauthorized means"。
- 做法（待定，选一种）：
  - a. 别的账号的设备建的任务、协作里被 @ 开跑的会话，不许用 Claude / ChatGPT 个人订阅，只能用 API key 渠道；
  - b. 照旧允许，但在拉进协作、同意远程请求时明写「别人 @ 它（或这个任务）会花你的订阅额度」，让人自己决定；
  - c. a 和 b 组合：远程按 a 做，协作按 b 做。
- 先查清：远程建任务的流程（`features/remote/create.ts` 全文）里，现在到底能不能选订阅模型。报告里这一点没核对完。

### 3. 设置 → 模型 → Claude 的说明改写

- 现状：`ui/src/settings/ClaudeAccountsSection.tsx:83` 只写「用本机 Claude Code 的登录。可以登录多个账号……」。
- 要写清：AMO 只是启动你本机的 Claude Code，用你自己的订阅，额度和网页、终端、桌面版共用；AMO 与 Anthropic 无关联；给团队或对外用推荐 API key 渠道（帮助中心 13189465："If you're building a product, application, or tool for others, use API key authentication"）。这几条 10 月就说过要做。
- 改了界面要截图看。

### 4. 「额度重置后自动继续」默认改成不继续

- 现状：碰到额度上限后默认在重置后自动继续（`host/src/runtime/claude/wake-control.ts:46`：`?? true`）。
- 为什么改：法律页写 "Advertised usage limits … assume ordinary, individual usage"；Consumer Terms §3(7) 限制非 API key 的自动化访问。无人值守地连跑最像异常用量。
- 没定的：只改 Claude 订阅的默认，还是所有订阅一起改？值守、长循环要不要提示「建议用 API key 渠道」？

### 5. 多账号登录改在终端里完成

- 现状：加账号时 AMO 后台跑 `claude auth login`，登录页给的代码由人填进 AMO、再写进它的输入（`host/src/runtime/claude/accounts.ts:330`、`:370-376`）。
- 为什么改：条款写 "sign-in to a Claude account must complete through Anthropic's own flow"。t3code 是在它内置的终端里跑 `claude auth login`，代码由人在终端里贴。
- 做法：打开一个终端窗口跑 `claude auth login`（带好 `CLAUDE_CONFIG_DIR`），登录完 AMO 再去看登录状态（`auth status`）。设置页的登录框改成「在终端里登录」的说明和按钮。

### 6. 团队服务器上 HTTPS

- 现状：团队服务器地址是 `http://…:47120`（`account/src/account.ts:13`、`:55`）。远程、协作、中转的内容在局域网里是明文；走 Tailscale 时由 Tailscale 加密。
- 做法：至少远程和协作走 HTTPS 或 WSS，或者先在说明里写清楚局域网内是明文。证书怎么发（内网自签、平台分发信任）到时另起方案。

### 7. 工具镜像分发 Claude Code

- 现状：团队服务器从 Anthropic 下载 Claude Code，按官方清单校验 sha256 后在局域网分发，平台从这里装（`relay/src/mirror.ts:1-12`）。文件没改。
- 要做的：确认条款是否允许在团队内部再分发。确认不了的话，改成只代下载、不长期保存，或者让平台直接从 Anthropic 装。

### 8. 小事

- `host/src/runtime/credentials.ts:5-6` 的注释还写着「the one entry it writes is the Claude subscription token」，10-27 以后已经不对。
- Studio 包里放一份第三方声明，列上 `@anthropic-ai/claude-agent-sdk` 和它的许可（「© Anthropic PBC. All rights reserved.」）。仓库根的 `THIRD_PARTY_NOTICES.md` 是老 AMO 时期的，没列 SDK，也没核对 Studio 包里带不带它。
- `host.log` 里多账号排查记的邮箱打码（日志包可能会发给别人；`runtime/claude/claude-runtime.ts:675`、`usage-tracker.ts:89-94`）。

## 开工前先补的核对

报告里没核对完的几项，开工时一起查：远程建任务时按模型有没有限制；AMO 全部网络请求里有没有别的遥测；日志包有没有滤掉对话内容；「自动起名」默认用哪个模型。
