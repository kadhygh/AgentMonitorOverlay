# DSH 的电脑操作（Computer Use）接进 AMO

> 状态：以后推进（2026-12-16，R6-28 调查做完。用户定：「放到后续可能会开发的功能里面就行」）。没写代码。停在调查结论；重新开工的第一步见文末。

## 背景

用户 12-16 问：「DSH 现在应该加了类似 computer use 的东西，我们有没有办法在 AMO 里也用上」。11-12 和 11-16 查过一次，那时所有发布版的 Computer Use（下称 CUA）都只支持 macOS，Windows 版和 `cua-mcp` 只在 master 上。这次按 DSH 最新的 tag 和 0.3.0-rc.2 的安装包重查了一遍。

## 结论

- **DSH 0.3.0 起，CUA 在 Windows 上能直接用。** 桌面版自带签了名的操作程序（helper），不用 .NET SDK，也不用配 `helperPath`（那只给源码构建用）。Windows 上不用授予系统权限，桌面保持解锁就行。
- **`cua-mcp` 进了发布版，桌面版里带着。** `dsh --profile cua-mcp` 是一个 stdio 的 MCP 服务器，提供 `cua_get_api_reference`、`cua_run_code`、`cua_reset` 三个工具，自己不用 DSH 的模型。
- 0.3.0-rc.2 起，CUA 在 DSH 桌面版和网页版里默认开着；AMO 的 DeepSeek 会话用的是 `--profile acp`，里面没有 CUA，升级后不会突然多出来。
- 在 AMO 里最省事的用法：把 `cua-mcp` 当作 MCP 服务器，给 Codex、Claude 会话用（下面的路 ②）。

## 前提

- **要先装上 DSH 0.3.0。** 本机装的桌面版还是 0.2.1-rc.3，里面没有 `cua-mcp` 和 Windows 的 helper（列过它的 app.asar）。0.3.0-rc.2 的安装包早就下到了 `%LOCALAPPDATA%\@deepseek-aidsh-desktop-updater\pending\`，因为 Studio 和平台占着桌面版的 app.asar 一直没装上。R6-27（54df329b）修了这个问题，要等它发版、用户更新后，DSH 才能装上 0.3.0。
- 截图要能看图的模型。走 MCP 时图交给 Claude、Codex，它们本来就能看；走 DeepSeek 会话时只有 deepseek-flash 能看图。

## 三条路和推荐

### ① 在 AMO 的 DeepSeek 会话里打开 CUA（`--patch`）：不推荐

- ACP 的配置（`dsh-acp-app/cordis.patch.yml`、`dsh-base/cordis.patch.yml`）里没有 CUA，要自己用 `--patch` 加进 `ui-cua`、`cua-windows`、`computer-use` 这些行（照 `dsh-web-app/cua.patch.yml`，去掉只给桌面版预览用的 `app-cast`、`frame-forwarding`）。
- **应用授权在 ACP 下没人接。** CUA 用 `ctx.userQuestions.ask` 问人（`dsh-cua/src/application-access.ts`），没有应答方时直接报 `NO_PROVIDER`（`dsh-user-questions/src/index.ts`）。dsh-acp 只把 `approval/request` 转成 `session/request_permission`，不转 user-questions。所以还要写一个 DSH 插件（.mjs，经 `--patch` 加载）去接 `user-questions/request`，转给 AMO，Host 和界面也要跟着改。
- DSH 每个版本都在改 CUA 的配置（0.3.0-rc.1 去掉 `dsh-cua-bundle`，rc.2 改成默认开），这条路很脆。估计 2–3 天以上，以后还要反复适配。
- 把 `cua-mcp` 交给 DeepSeek 会话用也不行：DSH 的 MCP 客户端不支持 elicitation（`dsh-mcp-client/src` 里没有），只能用 `DSH_CUA_CONSENT=allow` 全部自动允许。

### ② `cua-mcp` 当 MCP 服务器给 Codex、Claude 会话用：推荐

- **配置**：在设置的 MCP 页粘贴 JSON 就能加（`ui/src/mcp/shared.tsx`；`McpServerSpec` 支持 stdio 的 command、args、env）。没装 `dsh` 命令时，照桌面版自己的 `resources/runtime/cli/bin/dsh.cmd` 的写法：
  - command：`<桌面版目录>\DeepSeek Harness.exe`
  - args：`["--expose-internals", "<桌面版目录>\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js", "--profile", "cua-mcp"]`
  - env：`{"ELECTRON_RUN_AS_NODE": "1", "DSH_CUA_CONSENT": "elicit"}`

  在桌面版的「应用 → 管理 dsh 命令…」里装了 `dsh` 命令的，可以照 DSH 文档写成 `cmd /c dsh --profile cua-mcp`。
- **授权**：`elicit` 模式下，每个应用第一次被操作前，`cua-mcp` 发一条 MCP 表单（form elicitation），只有一个字段 `decision`，是 string enum，四个选项：`Allow for this session` / `Deny` / `Always allow` / `Always deny`（实测抓到的原样）。客户端不支持 elicitation 时报错；客户端回 decline 等于选了 Deny（`dsh-cua-mcp/src/consent.ts`）。
- **Codex 会话**：AMO 已经会把带表单的 `mcpServer/elicitation/request` 显示成题卡（`host/src/runtime/codex/asks.ts` 的 `onServerRequest`、`onQuestion`），string enum 显示成下拉框（`protocol/src/questions.ts` 的 `fieldOf`）。按代码看不用改，没拿真 Codex 试过。
- **Claude 会话**：AMO 调 Claude Agent SDK 的 `query` 时没传 `onElicitation`。SDK（0.3.304）的 `sdk.d.ts` 写着没有这个回调时 elicitation 会被自动拒绝，也就是对任何应用都选了 Deny，模型拿到 `APP_ACCESS_DENIED`。要补这个回调，复用 Codex 那张题卡，加上测试，估计 0.5–1 天。也能设 `DSH_CUA_CONSENT=allow` 绕过，但那样这条连接里的所有应用都自动放行，不推荐。
- 可选：在 MCP 页加一个「电脑操作（DSH）」预设，按 `@amo-studio/locate` 的 `dshDesktopIn` 找到桌面版，自动填好路径，估计半天。

### ③ 什么都不改

用户直接在 DSH 桌面版 0.3.0 里用：默认开着，有授权卡、实时预览和操作动画。只想试一试的话最快。

### 推荐的顺序

1. 发 R6-27，用户把 DSH 桌面版更新到 0.3.0。
2. 拿一个 Codex 会话手动加上这个 MCP 试一遍，不用写代码，顺便验下面「没验的」里两条 Codex 的风险。
3. 补 Claude 会话的 `onElicitation`（0.5–1 天）。
4. 再看要不要做 MCP 页的预设（半天）。

## 风险

- **授权**：按应用一个个批。选 Always allow 会存进 `$DSH_HOME/storages/cua_permissions_*.json`。不设 `DSH_HOME` 时用 `~/.dsh`，可能和桌面版共用已保存的授权，这样就能在桌面版的插件页里重置（没验）。设成全部自动允许时，本机正在跑的微信、企业微信等也会被放行。
- **认不出程序**：实测 AMO Studio 在授权卡上显示成 “Electron”，别的 Electron 程序可能也一样，看名字分不清是哪个。
- **子 agent 不能申请授权**：报 `APP_APPROVAL_UNAVAILABLE`，要回到根 agent 申请。
- **跑的是任意代码**：`cua_run_code` 跑的是任意 TypeScript；实测返回里写着「File sandbox enforcement is partial on this host」，文件沙箱在 Windows 上只是部分生效。它本身也算一次 MCP 工具调用，会走会话自己的工具审批。
- **和用户抢鼠标键盘**（来自 `cua_get_api_reference` 的 Windows 说明，实测拿到的）：
  - 默认 `systemInput: false`，不动真实的鼠标键盘：键盘和鼠标都是用 PostMessage 发到目标窗口，真实光标不动。要用系统鼠标键盘得在设置里打开，再按会话申请。
  - `activate()` 会抢焦点，先等键盘空闲 1000 ms，最多等 4000 ms。
  - `typeText`、`paste`、`scroll` 先等 500 ms 没有输入，最多等 1000 ms；用户一直在操作就报 `USER_ACTIVE`，不执行。
  - `paste()` 会覆盖剪贴板，而且不还原。
  - 以管理员权限运行的窗口操作不了；锁屏或弹出 UAC 时被挡住。
  - UWP、WPF、WinUI 收不到后台鼠标，UWP 收不到后台键盘；Chromium 系的可以。
- **几个会话同时用**：每个 MCP 连接（也就是每个会话）起自己的 helper。几个会话同时操作时，后来的会收到「窗口被别的 agent 或外部输入动过」的提示。

## 实测、只读、没验

- **实测**（12-16，用 0.3.0-rc.2 安装包解到 `%TEMP%` 的副本加一个临时的 `DSH_HOME`；没运行安装器，没动用户装的 DSH）：
  - `--profile cua-mcp` 1.4 s 完成 initialize，serverInfo 是 `dsh_cua 0.3.0-rc.2`，列出上面三个工具。
  - `getCapabilities` 返回 platform windows、`systemInput: false`、键盘只有窗口级、`sessionLocked: false`；`listApps` 列出 23 个正在跑的应用。
  - `getApp` 收到上面那条授权表单，回 decline 后得到 `APP_ACCESS_DENIED`。
  - 回 `Allow for this session` 后截了 Studio 窗口一张图：2048×1081，用时 925 ms。
  - 除截图外没点击、没输入，没调模型。
- **只读**：DSH 的源码和文档、AMO 的 Codex/Claude 会话代码、Claude Agent SDK 的 `sdk.d.ts`。
- **没验**：
  - 真 Codex 会话接 `cua-mcp` 的完整流程。「完全访问」是 Codex 的 never，可能把 elicitation 自动拒掉；Codex 的 MCP `tool_timeout_sec` 默认 60 s，而 `cua_run_code` 默认 120 s，AMO 也不传超时。
  - 真 Claude 会话里自动拒绝的实际表现。
  - `~/.dsh` 下的授权是否和桌面版共用。
  - rc.3 只看了源码的 diff，没解它的安装包。

## 出处

- DSH 源码克隆 `G:\PROJECT\DeepSeekHarness`，12-16 `git fetch` 到的最新 tag `dsh-v0.3.0-rc.3`（181d6850ad，12-16），origin/master d87fa15ef2。0.3.0-rc.2 到 rc.3 之间 `packages/computer-use/cua-mcp` 的源码和 patch 没变。
- 安装包 `deepseek-harness-0.3.0-rc.2-win-x64.exe`（在上面的 pending 目录），解出来看了：
  - helper：`resources\app.asar.unpacked\dsh\node_modules\@deepseek-ai\dsh-cua-windows\native\bin\win-x64\dsh-cua-windows.exe`
  - asar 里的 `dsh/node_modules/@deepseek-ai/`：`dsh-cua-mcp`（`cordis.patch.yml`、`src/consent.ts`、`src/server.ts`）、`dsh-acp-app/cordis.patch.yml`、`dsh-web-app/cua.patch.yml`、`dsh-cua/src/application-access.ts`、`dsh-user-questions/src/index.ts`、`dsh-acp/src/index.ts`
- DSH 文档（rc.3）：
  - `docs/user/guide/computer-use.zh.md`、`docs/user/guide/computer-use-mcp.zh.md`
  - `docs/upgrade-guide/v0.3.0-rc.1/cua-bundle-retired/`、`docs/upgrade-guide/v0.3.0-rc.2/cua-default-enabled/`、`docs/upgrade-guide/v0.3.0-rc.2/computer-use-skill/`
- AMO：
  - `studio/packages/host/src/runtime/codex/asks.ts`、`studio/packages/protocol/src/questions.ts`（`elicitationForm`、`fieldOf`）
  - `studio/packages/host/src/runtime/claude/claude-runtime.ts`（`query` 的选项里没有 `onElicitation`）
  - `studio/packages/host/src/runtime/mcp-launch.ts`、`studio/packages/locate/src/index.ts`（`DSH_DESKTOP_CLI`）

## 停在哪、怎么重新开工

停在调查结论，没写代码。重新开工的第一步：确认 R6-27 已发版、用户的 DSH 桌面版已到 0.3.0（或更新）；然后在设置的 MCP 页按路 ② 加上 `cua-mcp`，开一个 Codex 会话，让它截一个窗口、点一个按钮，看授权题卡能不能出、能不能答，同时验「完全访问」和 60 s 超时这两条风险。验过再决定要不要做 Claude 的 `onElicitation` 和 MCP 页的预设。
