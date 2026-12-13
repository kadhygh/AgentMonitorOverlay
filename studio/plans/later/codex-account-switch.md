# 换了 GPT 账号后左下角看不到额度（R5-24）

> 状态：以后推进（2026-12-13 用户定：「先不做，可以先收起来，这个回头在新版里再处理」）。原因 12-12 已查清，用户用「完全退出」重启 Studio 解决了眼前的问题；长期的两项改动（下面「接下来」）没写代码，留给新版（`plans/core-plugins.md` 的渠道接入）。

## 用户说的（12-12）

> 我切换了一下 gpt 账号，现在看不到用量了，你看下原因，另外我觉得 gpt 要加个账号显示

## 结论

1. **是 Studio 的 Codex 后台进程还拿着旧账号。** Studio 用 GPT 时，Host 起一个常驻的 `codex app-server`（profile `codex-default`），额度也是问它的。它只在启动时读一次 `~/.codex/auth.json`，之后不再读。用户在 Studio 外面换了账号（`auth.json` 变了），这个进程还用旧账号的登录，旧账号的令牌已经作废，所以读额度被拒。
2. **新账号本身没问题。** 另起一个新的 app-server，读到的是新账号，额度正常。
3. **解决：托盘里「完全退出」再打开 Studio**，进程换新就好了。只关窗口不行，Host 的「保留会话重启」也不行（新 Host 会接着用旧进程）。

## 时间线（12-12，本机只读地查的）

| 时间 | 事 | 从哪看的 |
|---|---|---|
| 10:48:31 | Host 启动，「准备 Codex 会话」 | Studio 数据目录的 `host.log` |
| 10:48:32 | `codex-default` 的 app-server 起来（进程 82704） | `codex/codex-servers.json` 的 pid + 进程启动时间 |
| 11:33:19 | `~/.codex/auth.json` 被改写：用户换了 GPT 账号 | 文件修改时间（没读内容） |
| 之后（查的时候） | 两个 app-server 对比（见下） | 只读探测脚本 |

## 证据：同一台机器上两个 app-server 的回答

只调了 `account/read`（不续令牌）和 `account/rateLimits/read`；邮箱只看了首字母和域名，没打印任何令牌。

| | 账号 | 套餐 | 读额度 |
|---|---|---|---|
| Studio 正在用的（10:48 起） | q…@gmail.com | plus | 失败：`401 Unauthorized`，`Encountered invalidated oauth token for user, failing request` |
| 新起的一个（用完就关） | y…@gmail.com | pro | 正常（5 小时窗口用了 0%） |

## 为什么 Studio 自己恢复不过来

- 额度读取在 `host/src/runtime/codex/codex-runtime.ts` 的 `usage()`：读失败、像是令牌过期（`isTokenExpired`：401 + Unauthorized 也算）时，会让 app-server `account/read { refreshToken: true }` 续一次再读。续的是**进程里那份旧账号**的令牌，旧账号已经作废，续不上，所以还是读不到。这一步没有在用户的进程上实测（续令牌可能改写 `auth.json`，没敢碰），是按代码推的。
- 界面上（`ui/src/board/UsageFooter.tsx`）：读失败时这一行没有百分比，展开后写「读不到用量：…」加原文。按代码看的，没截图核对。
- Studio 没有任何地方注意到 `auth.json` 换了人：app-server 一直活着（Host 重启时还会接着用，`server-manager.ts` 的 `detachAll`），只有「完全退出」会把它关掉（`host-process.ts` 的 `shutdown`，默认 `stopAll`）。

## GPT 没有账号显示

GPT 不在 Studio 的多账号里（`plans/multi-account.md` 只管 Claude 和 Gemini），额度栏 GPT 那一行只写渠道名，不写是哪个账号，所以换号后看不出 Studio 用的到底是谁。app-server 的 `account/read` 能给出邮箱、套餐（如 pro）和工作区名，够用来显示。

## 接下来（等用户定）

1. **换号后自己换进程**：读额度或开新会话前，比一下 `auth.json` 的账号和进程启动时的是否一样（或者碰到这种 401），不一样时：没有 GPT 会话在跑就重启这个 app-server；有会话在跑就在额度栏写「GPT 登录换过了，空下来后生效」，不打断会话（照 `AGENTS.md` 第 6 条：不在会话运行时自己重启）。
2. **GPT 行显示当前账号**：照 Claude 的样子在额度栏写「邮箱 · 套餐」，取自 app-server 的 `account/read`，和额度一起读、一起缓存。
3. 两项都补单测（假 app-server 换账号）和额度栏的 e2e、截图。
