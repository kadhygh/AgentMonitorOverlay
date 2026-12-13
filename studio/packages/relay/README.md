# AMO 中转（amo-relay）

局域网里的小工具：人和人互相发消息；人或 AI 也能给某个人发一个「会话」，请他处理一件事，对方逐条回答后返回。聊天记录都存在中转服务上。计划见 `plans/done/relay.md`（阶段 1）和 `plans/done/relay-tasks.md`（阶段 2：会话、团队任务、文件和批注）。

界面用的是 AMO Studio 的设计：主题变量直接引用 `packages/ui/src/styles/base.css`（支持浅色和深色），顶栏、左栏、会话列表和弹窗的做法也照 Studio 来。

由四个包组成：

| 包 | 是什么 |
|---|---|
| `packages/relay` | 服务（HTTP + WebSocket，`node:sqlite`）、命令行、MCP。打包成单文件 `amo-relay.mjs` |
| `packages/relay-ui` | 客户端界面（React）：登录 / 注册、请求、回复表单、私聊、复制用法、接入 AI。**由服务器下发，热更新** |
| `packages/relay-app` | 桌面客户端外壳（Electron，固定不变）：读条、检查版本、下载界面、托盘、通知、记住密码、给本机 AI 用的身份。有自己的版本号（`package.json`）和 `CHANGELOG.md`，从 AMO 平台发布 |
| `scripts/relay-release.mjs` | 生成发布目录 `release/relay/`，服务直接在这个目录里跑 |

## 发布与更新

中转分两部分发布（2026-10-28 起）。**发布都走 `npm run release`**（2026-10-31 起，`scripts/release.mjs`）：它只从提交过的 master 打包，跑测试、升版本、把改动说明并进 `CHANGELOG.md` 的版本那一节、提交、打 tag，再调用下面的底层命令。不要直接跑底层命令发没提交的改动，下一次 `release` 会把它冲掉。

| 部分 | 怎么发 | 谁来更新 |
|---|---|---|
| 服务 + 客户端界面（`relay`、`relay-ui`） | `npm run release -- relay-service`（会重启中转几秒） | 服务器下发，在线的客户端几秒内自己更新（下面） |
| 桌面程序（外壳，`relay-app`） | `npm run release -- relay`（或 `auto`），试过后 `npm run release -- promote relay <版本>` | AMO 平台：「工具」里的 AMO 中转，和别的工具一样安装、更新、回滚、卸载 |

`release -- relay-service` 部署前先跑所有起中转服务的 e2e（`scripts/relay-e2e.mjs`，别的目录在跑 e2e 时等它），挂了不部署、列出挂了哪几条；`--skip-e2e` 只在排查时用（`plans/release.md`「部署前的 e2e」）。

过了以后内部依次跑的底层命令（只在排查时单独用）：

```
npm run relay:release              # 界面 + 服务，生成 release/relay/
npm run relay:release -- --shell   # 再加上桌面客户端的 portable zip（只给自己解压用的旧客户端，见下）；release 在外壳的包改过时自动加
npm run relay:mac -- deploy        # 传到 Mac
```

`release/relay/` 里有：

- `amo-relay.mjs`：服务、命令行、MCP 都在这一个文件里，需要 Node 22.13 或更新。
- `client/`：界面和 `manifest.json`。
- `downloads/AMO-Relay-win.zip`：桌面客户端的 portable zip（带 `--shell` 时才有）。

服务每次请求都现读这些文件，所以更新界面不用重启服务；它每 5 秒检查一次 `manifest.json`，版本变了就推送给所有在线的客户端。客户端在不会丢东西的时候自己更新：窗口在托盘里或没有焦点，也没有正在写的内容。更新就是重新载入窗口，登录状态和打开的对话都保留。正在用的人会在左上角看到「有新版本」，可以点「立即更新」。只有改了服务本身（`packages/relay/src`）才要重启。

### 改了外壳时

1. 改了 `shell-api.ts`（外壳给界面的接口）时，先把 `SHELL_VERSION` 加一；只改了外壳内部的不用。
2. 改动说明写成 `packages/relay-app/changes/` 里的一个小文件（写法见那里的 `README.md`；平台上显示的就是它；版本号由 `release` 升）。
3. `npm run release -- relay`（默认发到测试通道，试过再 `npm run release -- promote relay <版本>`）。
4. 要用新接口的界面，等平台上的新外壳发出去以后再 `npm run release -- relay-service`。比 `minShell` 旧的外壳会提示：平台装的写「在 AMO 平台的「工具」里更新 AMO 中转」，自己解压的写「需要重新下载客户端」。

**平台装的中转不自己更新外壳**（`relay-app/src/build-mode.ts`，看 `resources/app/package.json` 的 `amoBuild.mode`）：不检查、不下载、不改写自己程序文件夹里的文件（平台装的工具共用硬链接的 Electron 文件，改一个就改到别的工具），「更新桌面程序」的提示和按钮都不出现；`updateShell` 直接拒绝。接入 AI 的配置和 `amo-relay.cmd` 指向 `apps\relay\current\AMO Relay.exe`，平台清掉旧版本文件夹后照样能用。从平台打开时，平台用 `--server` 传它登录的服务器地址，中转第一次打开就不用再填。

**portable zip 还打不打**：下载页 10-28 起只给平台，新同事都从平台装。`--shell` 只是给已经在用自己解压的客户端的人：它们照旧在「更新桌面程序」里一键换成服务器上的 zip。外壳有改动、而且还有人在用解压版时，`relay:release -- --shell` 再 `deploy` 一次；所有人都换到平台以后就不用再打了（不打时 deploy 照旧传本机 `release/relay/downloads` 里上次那个 zip；删掉它再 deploy，服务的 `/api/health` 里 `shell` 就是空，解压版也不会再提示）。解压版换到平台装的：在平台里装好 AMO 中转、从平台打开，新的会接替正在跑的那个，账号和记录都在 `%APPDATA%\AMO Relay`，不用重新登录。

## 在这台 Windows 上跑服务

10-28 起团队用的服务在 Mac 上（下一节），本机这份 10-28 已经停了。脚本留着当退路：Mac 出问题时可以临时在本机起服务。

```
powershell -File scripts/relay-service.ps1 start|stop|restart|status [-Passphrase <邀请口令>] [-Name <服务名>]
```

数据在 `%APPDATA%\AMO Relay\server\relay.db`，上传的文件在同一目录的 `files` 下，日志也在这个目录。默认监听 `0.0.0.0:47120`，不设邀请口令，同一网络里谁都能注册。

## 在 Mac 上跑服务（团队用的这台，2026-10-28 起）

服务在团队的 Mac mini 上：`http://172.16.8.85:47120/`。在这台 Windows 上用 `scripts/relay-mac.mjs` 通过 SSH 管它（`~/.ssh/config` 里的别名 `mac`，换机器时设 `SSH_HOST`）：

```
npm run release -- relay-service      # 发布：生成 release/relay 再 deploy（下面两行是它的底层步骤）
npm run relay:release                 # 在本机生成 release/relay
npm run relay:mac -- deploy           # 传到 Mac；只改了界面不重启，服务本身变了会先备份数据库再重启
npm run relay:mac -- status | start | stop | restart | logs [行数] | backup
npm run relay:mac -- passwd <名字> [新密码]          # 忘了密码：重设并打印新密码（不填就随机生成 8 位）
npm run relay:mac -- admin-password [密码]           # 管理页 http://172.16.8.85:47120/admin 的密码（不填就随机生成）
npm run relay:mac -- rename <旧名字> <新名字>       # 改登录名（会重启服务；管理页上改不用重启）
npm run relay:mac -- migrate --from <数据目录> [--force]   # 一次性把另一台的数据搬过来（先备份 Mac 上的）
```

Mac 上的位置：

- 程序 `~/Services/amo-relay/app`（每次 deploy 整个换掉）
- 数据 `~/Services/amo-relay/data`（relay.db、上传的文件、`backup-*.db`；deploy 不碰）
- 平台目录 `~/Services/amo-relay/platform`（AMO 平台的工具，见下一节；deploy 只保证它存在，plist 用 `--platform-dir` 传给服务）
- 开机自启 `~/Library/LaunchAgents/com.amo.relay.plist`（登录后启动，退出了自动拉起）
- 日志 `~/Library/Logs/AMO Relay/`

Mac 用的是 Homebrew 的 Node（需要 22.13 或更新），防火墙是关着的，也不会睡眠。重设密码后，这个人之前的登录会全部失效。

## AMO 平台的发布（2026-10-28 起）

中转服务顺带给 AMO 平台（`plans/amo-lan-platform.md`）提供工具的文件。服务只读一个平台目录，内容由本机的发布命令写：

```
platform/
  objects/<sha256 前两位>/<sha256>     文件内容，按 sha256 存，同一个文件只存一份：原样存，
  objects/<sha256 前两位>/<sha256>.gz  或者 gzip 后存（10-29 起；sha256 永远是原文件的）
  tools/<tool>/<version>.json          一个工具一个版本的清单
  channels.json                        { "stable": { "studio": "0.9.0", … }, "test": { "studio": "0.9.1", … } }
  downloads/AMO-Platform-win.zip       平台自己的下载（可选）
```

- 平台目录用 `serve --platform-dir <目录>` 或环境变量 `AMO_RELAY_PLATFORM_DIR` 指定；没指定时下面三个接口返回 404 和一句说明。Mac 上是 `$ROOT/platform`。
- 清单：`{ tool, name, version, builtAt, exe, runtime, notes, files: [{ path, size, sha256 }] }`。`path` 用 `/` 分隔、相对程序文件夹；`exe` 是主程序（如 `AMO Studio.exe`）；`runtime` 是打包用的 Electron 版本（如 `44.7.0`，10-29 起，之前的清单没有）；`notes` 是这次的改动说明（Markdown）；`builtAt` 是打包时间（毫秒）。
- 工具 id 是小写字母开头的小写字母、数字和 `-`（`studio`、`reviewer`、`notes`、`relay`、`platform`）；版本号像 `0.9.1` 或 `0.9.1-test.1`。`relay` 是中转的桌面程序（10-28 起，版本从 0.9.0 起，取 `packages/relay-app`），它的界面不在这里，照旧是 `client/`。

接口（都要登录，`Authorization: Bearer <key>`；objects 也接受 `?key=`，方便直接下载）：

| | |
|---|---|
| `GET /api/platform/channels` | `channels.json` 的内容；还没发布过时是 `{ "stable": {}, "test": {} }` |
| `GET /api/platform/tools/<tool>/<version>` | 这个版本的清单；没发布过是 404 |
| `GET /platform/objects/<sha256>` | 文件内容（`application/octet-stream`，可以长期缓存）；sha256 是 64 位小写十六进制。存的是 `.gz` 时：请求带 `Accept-Encoding: gzip`（平台、浏览器都会带）就原样发 `.gz`，加 `Content-Encoding: gzip`；不带的（比如不加 `--compressed` 的 curl）由服务边解压边发原文，这时没有 `Content-Length` |

工具 id、版本号、sha256 不合格式时返回 400，不会去读磁盘；读到的文件一定在平台目录里面。同一个 sha256 两种都有时（`platform-compress` 做到一半）先用 `.gz`，两种都是对的。下载页（`/`）在 `downloads/AMO-Platform-win.zip` 存在时（客户端的 `downloads/` 里，或者平台目录的 `downloads/` 里）显示「下载 AMO 平台」，这个 zip 不用登录就能下载。放在平台目录里更稳：deploy 换客户端 zip 时会整个换掉 `app/downloads`。

发布（在本机，通过 SSH，不开 HTTP 写接口）。平时用 `npm run release -- <工具…>` / `auto` 和 `npm run release -- promote <工具> <版本>`，它们调用下面的底层命令；`platform-status`、`platform-compress`、`platform-prune` 照旧直接用：

```
npm run package:platform -- --only notes               # 先用平台模式打包：release/platform/AMO Notes/
npm run relay:mac -- publish notes [--channel test|stable] [--notes "…"] [--release <目录>] [--keep <n> | --keep-all]
npm run relay:mac -- promote notes 0.9.1               # 把稳定通道指向一个已经发布过的版本
npm run relay:mac -- platform-status                   # 两个通道各工具的版本、发布过的版本、存了多少文件（几个压缩存放）
npm run relay:mac -- platform-compress                 # 把服务器上原样存放的文件压成 .gz（10-29 之前发布的）
npm run relay:mac -- platform-prune [--dry-run] [--keep 3]   # 删各工具的旧版本（先 --dry-run 看会删什么）
```

- 平台模式打包（10-29 起，共用 Electron）：`npm run package:platform` 和 `package:portable` 用同一个脚本，区别只在 exe：平台模式只改名、不用 rcedit 写图标和版本信息，所以各工具的 Electron 文件（连 exe）逐字节相同，平台在每台电脑上只存一份，用硬链接放进各工具的文件夹，第二个工具只下载它自己的那部分。代价是资源管理器里这些 exe 显示 Electron 的图标（窗口和托盘图标是程序自己设的，不受影响）。portable zip（不装平台单独用）照旧用 `npm run package:portable`，exe 写各自的图标。两种产物分开放：平台模式在 `release/platform/<Name>/`，portable 在 `release/<Name>/`。`resources/app/package.json` 里的 `amoBuild: { mode, runtime }` 记着是哪种打的，`publish` 只收 `mode: "platform"` 的，拿到 portable 的（或者 10-29 之前打的，没有这一项）会拒绝并提示先用平台模式打包。实测（Studio + 便签 0.9.1，本机）：装 Studio 下载 372.4 MB（传输 162.7 MB），再装便签只下载 3 个文件 908 字节，两个工具在磁盘上一共 372.4 MB（不共用时 714.0 MB）；便签改一个文件发新版，更新只下载 2 个文件 19972 字节（传输 6719 字节）。
- `publish`：版本号取工具自己的 `package.json`（Studio 是 `packages/app`），读 `release/platform/<Name>/`，算每个文件的 sha256，先问服务器缺哪些，只把缺的用 tar 经 SSH 传过去（到了那边按 sha256 校验后再放进 `objects/`），再写清单，最后改通道。不写 `--channel` 时发到测试通道。`--notes` 不给时取该工具 `CHANGELOG.md` 里这个版本那一节（`## 0.9.1（2026-10-29）`）。打包的版本和现在的版本号不一样时拒绝（先重新打包）；同一个版本号已经发布过：文件相同就只改通道，文件不同就拒绝（先升版本号）。
- 压缩（10-29 起）：`publish` 在本机用 gzip -6 压每个要传的文件，比原来小 10% 以上的就传 `.gz`，其余原样传；到了服务器那边 `.gz` 解开后校验 sha256。问「缺哪些」时两种名字都算已有。实测 AMO Notes 0.9.0：1854 个文件 337.9 MB，存的是 153.6 MB（729 个 `.gz`），平台安装时实际传了 155.0 MB；Studio 的 exe 246 MB 压到 109 MB。图片、字体这类本来就压过的文件原样存。
- `platform-compress`：把已经在服务器上、原样存放的文件压成 `.gz`：每个先压到临时文件，解开校验 sha256，确实变小才改名成 `<sha256>.gz`，然后删掉原文件；服务一直能找到其中一份，所以服务在跑时也可以做。内容和名字对不上的文件不动，最后报错列出来。打印压缩前后的大小；再跑一次只会跳过已经压过的。在 Mac 上用 bash 3.2 和系统自带的 gzip、shasum。
- 旧版本清理（10-28 起，用户定）：每个工具只留版本号最新的 3 个，加上稳定、测试通道正指向的版本（哪怕更旧也留，不然那个通道的人装不上）。`publish` 成功后自动清理这个工具（`--keep-all` 不清理，`--keep <n>` 改留几个）；`platform-prune` 对所有工具清理一次，打印每个工具留哪些、删哪些，以及删了几个清单、几个文件、多少 MB，`--dry-run` 只列不删。删一个版本：先删它的清单 `tools/<tool>/<version>.json`，再删它用到、而剩下的清单（所有工具的，共用 Electron 后不同工具共用文件）都不再用的 object（原样的或 `.gz`）；先删清单是因为服务先读清单再读 object。没有被删掉的清单列出的 object（比如以前留下的）不动，`downloads/` 等别的目录也不碰。平台本机自己保留上一版做回滚，不靠服务器。不要同时跑两个 `publish` / `platform-prune`：清理只看它读到的清单，另一个正在上传、还没写清单的版本如果复用了要删的文件，会缺文件。
- 稳定通道不会比测试通道旧：发到稳定或 `promote` 时，如果测试通道的版本更旧（或没有），测试通道也指过去。
- 清单和 `channels.json` 都先写临时文件再改名，平台不会读到写了一半的文件，也不会读到文件还没传完的清单。
- 这几个命令都可以加 `--target-dir <本机目录>`：不走 SSH，直接发布到这个目录。用来测试，也可以在本机起一个带平台目录的服务做联调：`node release/relay/amo-relay.mjs serve --port 47130 --data <临时目录> --platform-dir <同一个目录>`。
- 核心逻辑在 `scripts/platform-publish.mjs`（测试 `scripts/platform-publish.test.mjs`），工具表在 `scripts/amo-tools.mjs`。

## 工具镜像：Claude Code、Codex（2026-11-03 起）

服务定时从官方下好 Claude Code 和 Codex，AMO 平台的「环境」页可以从这里安装、更新（也可以选从官方下）。方案在 `plans/done/claude-code-mirror.md`，代码在 `src/mirror.ts`。

- 带 `--platform-dir` 启动的服务默认开（团队服务器就是）；`--mirror` 强制开，`--no-mirror` 关。第一次检查在启动 30 秒后。
- 设置和状态在管理页 `/admin`，每个工具一张卡片（「Claude Code 镜像」「Codex 镜像」）：开关、检查间隔（默认 60 分钟）、平台（默认只要 win32-x64）、保留几版（默认 3），各管各的，改了马上生效；「现在检查」立刻查一次。
- **Claude Code**：每次检查 GET `https://downloads.claude.ai/claude-code-releases/latest`；有新版就拿它的 `manifest.json`，下 `<版本>/<平台>/claude.exe.zst`（约 120 MB）。解压后 sha256 和大小对上清单才算备好。
- **Codex**：每次检查 GET `https://registry.npmjs.org/@openai%2fcodex/latest`（npm 的正式版）；有新版就拿平台包 `@openai/codex@<版本>-<平台>` 的 `dist.integrity`，下 `@openai/codex/-/codex-<版本>-<平台>.tgz`（约 180 MB，原样存）。sha512 对上才算备好。
- 两个都是断了用 Range 接着下（60 秒没数据算卡住，一轮最多 6 次）。
- 文件在 `<数据目录>/mirror/`：`settings.json`（`{"claude-code": …, "codex": …}`）、`<工具>/index.json`、`claude-code/<版本>/manifest.json`、`<工具>/<版本>/<平台>/<文件>`（下载中是 `.part`）。Mac 上就是 `~/Services/amo-relay/data/mirror/`。
- 接口（要登录，和平台的文件一样）：
  - `GET /api/platform/mirror/<工具>`：备好的版本、官方最新、正在准备的进度；
  - `GET /platform/mirror/claude-code/<版本>/manifest.json`；
  - `GET /platform/mirror/<工具>/<版本>/<平台>/<文件>`：支持 Range。
- 管理页的接口：`GET /api/admin/mirror`（`{tools: [...]}`）；`POST /api/admin/mirror/settings` 和 `POST /api/admin/mirror/check`，body 里带 `tool`。
- 日志里以 `[Claude Code 镜像]`、`[Codex 镜像]` 开头：备好、断了重试、删旧版本、检查失败。

## 给同事用

把 `http://<服务机器的 IP>:47120/` 发给他们。这个页面 10-28 起只给 **AMO 平台** 的下载：装好平台、登录后，在「工具」里安装 AMO 中转，从平台打开（服务器地址已经填好），然后在中转里登录或注册。客户端会记住账号和密码（用系统加密保存），关掉窗口后留在托盘里，来新消息会提醒。服务器连不上时，登录页和对话上方会显示离线和下次重试的时间，服务恢复后会自己连上。

中转现在还有自己的登录页（账号和平台是同一个团队服务器的账号，但要在中转里再登录一次）；以后改成读平台存的 `%APPDATA%\AMO\account.json`（`AGENTS.md` 约束第 7 条），还没做。

浏览器版（`/app/`）和解压版 zip（`/downloads/AMO-Relay-win.zip`）的地址还在，只是页面上不再给链接。

## 接入 AI（MCP）

在客户端里点「接入 AI」，会给出 Claude Code、Codex 和通用 JSON 三种配置，都能一键复制。MCP 用客户端自带的运行时启动（`ELECTRON_RUN_AS_NODE=1`），本机不用装 Node，身份就是客户端当前登录的账号。

不支持 MCP 的 agent：在客户端里点「复制用法」，会复制一段说明，里面带着命令行 `%APPDATA%\AMO Relay\amo-relay.cmd` 的用法。

MCP 提供这几个工具：

- `relay_people`：能找的人
- `relay_session_open`：发会话
- `relay_session_wait`：等对方返回
- `relay_session_get`：取会话（含逐条回答）
- `relay_session_reply`：继续追问（`then: "ask"`）、标记完成（`then: "done"`）或补充
- `relay_session_handoff`：交给本人
- `relay_queue`：待我这边处理的会话
- `relay_task_list` / `relay_task_get` / `relay_task_create` / `relay_task_update` / `relay_task_transfer`：团队任务
- `relay_file_put` / `relay_file_get`：传文件到任务或会话、读文件和它的批注
- `relay_file_download`（2026-11-12）：把文件（对方发的图片等附件）存到本机，返回完整路径；1 MB 以内的 PNG / JPEG / GIF / WebP 同时作为图片返回。默认存在 `%TEMP%\amo-relay-files\<fileId>\<文件名>`，`dir` 指定别的文件夹（已有同名的别的文件时另存成「名字 (2)」）。最大 20 MB，下载后核对 sha256。会话里有哪些文件，`relay_session_get` / `relay_inbox` / `relay_session_wait` 的最后列着（`src/download.ts`，`usage.ts` 的 `filesAsText`）

阶段 1 的旧名（`relay_ask`、`relay_replies`、`relay_wait`、`relay_send`）还能用。

**会话的规则**：会话在谁手里就由谁处理。AI 发出的会话一定要回复，收到的人不能直接标记完成，只有发起方（人或者他的 AI）能标记完成。发起人的 AI 取过返回的会话后，界面上会显示「AI 已取回」；回复到了 10 分钟 AI 还没取，或者取回后 30 分钟没有动作，发起人的待处理里会高亮，可以「复制取回指令」或者「我来处理」。本人接手后，AI 再操作这个会话会被拒绝，直到本人点「交还给 AI」。

工具的说明、「复制用法」的内容和 `amo-relay prompt` 打印的内容，都由同一处生成（`src/usage.ts`）。

## 命令行

```
amo-relay serve | passwd | admin-password | rename | register | login | whoami | people | prompt | mcp | ask --json <file|-> | replies [id] | wait <id>
          | send <id> --body … [--then ask|done] | queue | handoff <id> --note …
          | put <本机文件> --thread <id> | file <fileId> | download <fileId> [--dir <文件夹>]
```

## 接口

除了 `/api/health`、`/api/register`、`/api/login` 和静态文件，其余接口都要带 `Authorization: Bearer <key>`。

| | |
|---|---|
| `GET /` | 下载页（发给同事的链接） |
| `GET /app/` | 浏览器版客户端 |
| `GET /client/*` | 客户端界面和 `manifest.json`（桌面客户端热更新用） |
| `GET /downloads/*` | 桌面客户端 zip |
| `GET /api/health` | 服务名、版本、注册是否要邀请口令、客户端版本、桌面程序构建（`shell`，给「更新桌面程序」用） |
| `POST /api/register` `{name, password, role, passphrase}` | 注册并登录，返回 `{key}` |
| `POST /api/login` `{name, password}` | 登录，每台设备拿一个 key |
| `POST /api/logout` | 当前 key 失效 |
| `GET/PATCH /api/me` | 我是谁，改「负责什么」 |
| `GET /api/members` | 所有人，带是否在线 |
| `GET/POST /api/tasks`，`GET/PATCH /api/tasks/:id` | 团队任务（列表带 `unseen`），新建、看（带记录）、改标题/说明/状态 |
| `POST /api/tasks/:id/transfer` `{to, status, reason, threadId?, closeSession?}` | 流转；带 `threadId` 时同时回复或结束那个会话 |
| `POST /api/tasks/:id/archive` `{archived}`、`/seen` | 归档（只限已完成、已搁置）、看过交给我的任务 |
| `GET/PUT /api/settings` | 团队设置：流程、流程速查的说法、AI 提醒时间 |
| `POST /api/files?task=…` 或 `?thread=…&name=…` | 上传（请求体就是文件内容，最多 20 MB），同名是新版本 |
| `GET /api/files?task=…`、`/api/files/:id`、`/versions`、`/notes` | 文件列表、内容（`?download=1` 下载）、版本、批注 |
| `POST /api/files/:id/notes` `{quote, prefix, suffix, body}`、`DELETE /api/notes/:id` | 写批注、删自己的批注 |
| `GET /api/threads` | 我参与的对话，带未读数和最后一条消息 |
| `POST /api/threads/direct` `{with}` | 打开和某人的普通聊天，没有就新建 |
| `POST /api/threads/topic` `{with, title}` | 和某人新开一个话题 |
| `POST /api/threads/:id/archive` `{archived}` | 在我自己的列表里归档或放回；普通聊天不能归档，有新消息会自动放回 |
| `POST /api/requests` `{to, title, body, questions, needsReply, via}` | 发会话，单独开一个对话 |
| `POST /api/threads/:id/session` `{action, note, via}` | `done` 标记完成 / `reopen` 重新打开 / `handle` 我来处理 / `toAi` 交还给 AI / `handoff` AI 交给本人 |
| `GET /api/threads/:id/messages?after=&via=ai` | 读消息；`via=ai` 表示发起方的 AI 在取，返回的会话记为「AI 已取回」 |
| `POST /api/threads/:id/messages` `{kind: text\|reply, body, answers, verdict, pass}` | 发消息或回复；回复会把会话还给发起方，`pass` 让一条普通消息也换手（继续追问） |
| `POST /api/threads/:id/read` `{seq}` | 标记已读 |
| `GET /api/wait?thread=&after=&timeout=` | 等对方的新消息，最多 10 分钟 |
| `WS /ws?key=[&device=&deviceName=]` | 推送 `hello` / `message` / `thread` / `archived` / `members` / `read` / `client` / `tick` / `transfer`；带设备（新版桌面客户端，传文件用）时记下这台设备，连着就算在线 |

### 设备和配对（远程会话第 1 步，2026-10-29）

Studio 的 Host 用平台登录的 key、以「账号 + 设备编号」（`%APPDATA%\AMO\device.json`）连上来。服务只存：谁在线（内存）、没处理的配对请求（7 天作废）、配对关系的副本（只在配对过的两台设备之间转发）。不存任务内容，转发的帧只看信封（发给谁、编号、类型），不看内容。格式见 `src/devices-protocol.ts`，`/api/health` 里的 `devices` 是这套接口的版本（旧服务没有这个字段，Studio 据此提示「中转服务要更新」）。

| | |
|---|---|
| `POST /api/devices/pair` `{device, deviceName, to, toDevice?}` | B 向账号 `to` 发配对请求（同一台设备重复发只续期）；带 `toDevice` 时只发给那个账号的这一台设备 |
| `GET /api/devices/online?device=` | `{devices: [{device, name, since}]}`：同一个账号下现在在线的其他设备（不含自己），给 Studio 远程页的「配对设备」弹窗选 |
| `GET /api/devices/pair?device=` | `{incoming, outgoing}`：发给我这个账号的（指定了别的设备的不算）、这台设备发出去的 |
| `POST /api/devices/pair/:id/answer` `{device, deviceName, allow}` | `to` 账号的某台设备（指定了设备时只能是那台）允许 / 拒绝；允许就建立配对（这台是 owner） |
| `DELETE /api/devices/pair/:id?device=` | B 撤回请求，或收起已看过的回复 |
| `GET /api/devices/pairs?device=` | 这台设备的配对，带对方是否在线、离线多久 |
| `POST /api/devices/unpair` `{device, peerAccount, peerDevice}` | 解除配对（两个方向都删），告诉对方 |
| `WS /api/devices/ws?device=&name=` | key 放 `Authorization` 头或 `?key=`。推送 `hello` / `pair-request` / `pair-request-closed` / `pair-answered` / `unpaired` / `presence` / `relay` / `relay-error`；收 `relay {to, id, kind, re?, body}`（只转给配对过、在线的设备）和 `name`。服务每 15 秒 ping 一次，60 秒没回应就断开；同一台设备再连上来，旧连接以 4001 关掉 |

### 待办（便签的待办窗口，2026-11-01）

每个账号：每台设备一张表（`device:<设备编号>`）和一张共通的表（`shared`），同账号的设备都能看、能改。便签程序留一份副本和没发出去的改动，连上就补交。格式和冲突规则见 `src/todo-protocol.ts`，方案见 `plans/done/todo.md`。

| | |
|---|---|
| `GET /api/todo?device=&deviceName=&since=` | `{rev, items, devices, full}`：`since` 之后改过的（删掉的带 `deleted`）；`since` 是 0 或早于留着的删除标记时给全部（`full`） |
| `POST /api/todo/ops` `{device, deviceName, ops}` | 按顺序应用改动：`put` 只写它带的字段（新的要有 `list`、`text`），`delete` 留 30 天标记；删掉的不会被 `put` 救回来。不合规的跳过，在 `rejected` 里按位置说明 |

### 传文件（2026-11-23）

文件或文件夹发到选定的设备（自己的或同事的），经服务中转。方案和做法在 `plans/done/relay-file-transfer.md`，格式在 `src/transfer-protocol.ts`，服务这边在 `src/transfers.ts`。内容存在数据目录的 `transfers/<传送号>/<文件序号>`（Mac 上 `~/Services/amo-relay/data/transfers`）：所有目标设备收完或拒绝、发送方取消、或者建立满 1 天就删，记录再留 7 天；服务启动时和每 10 分钟清一次。一次最多 2 GB、10000 个文件、50 台设备；建传送时磁盘要留得下所有进行中的传送还没传完的量再加 5 GB，不然拒绝。

| | |
|---|---|
| `GET /api/transfer-devices` | `{devices: [{account, id, name, online, lastSeen}]}`：30 天内带设备连过 `/ws` 的设备 |
| `GET /api/transfers`、`/api/transfers/:id` | 我发的和发给我（任一台设备）的，新的在前 |
| `POST /api/transfers` `{device, deviceName, entries: [{path, size}], dirs, targets: [{account, device}]}` | 建一次传送，只带清单（`path` 用 `/` 分隔，Windows 认的名字），不带内容 |
| `POST /api/transfers/:id/answer` `{device, accept}` | 这台设备接收或拒绝（接收后再拒绝 = 停止接收） |
| `PUT /api/transfers/:id/files/:index?device=&offset=&sha256=` | 发送方那台设备传一块（最多 8 MB，请求体就是内容）；`offset` 要等于服务已有的字节数，不然 409，问 `GET /api/transfers/:id` 再接着传。`sha256` 是整个文件的，收完核对，对不上从头再传。至少一台设备接收了才收 |
| `GET /api/transfers/:id/files/:index?device=` | 接收了的设备下载传完的文件，支持 `Range` |
| `POST /api/transfers/:id/progress` `{device, got, done}` | 接收方报进度；`done` = 全部存好并核对过 |
| `POST /api/transfers/:id/cancel` | 发送方取消 |

### 协作（2026-11-23）

人和各自拉进来的 agent 一起推进一件事。方案在 `plans/cowork.md`；类型、上限、/ws 事件和规则写在 `src/cowork-protocol.ts` 开头；服务这边是 `src/cowork.ts`（协作、成员、agent 和角色、待送、事件）、`src/cowork-matters.ts`（事项、回执、待我处理，2026-11-24）和 `src/cowork-board.ts`（白板）。事项、回执、角色的类型和规则在 `@amo-studio/protocol/matters`（`packages/protocol/src/matters.ts`），Host 本机的事项表也用它。客户端方法在 `RelayClient`（`src/api.ts`）。群聊是 kind `cowork` 的会话（协作的 id 就是它的 id），消息、已读、`/api/wait`、/ws 的 `message` 照旧走；子会话是带 `coworkId` 的会话（request），协作里的人都在里面。这两种会话走 `/api/threads/:id/messages`，效果和 `/api/cowork/:id/messages` 一样；`/api/requests` 带 `coworkId` 就是新开子会话。agent 的调用都用主人的 key，加 `via: { kind: "ai", conv: <会话标记> }`。只有协作里的人能调用，别人一律 403。

| | |
|---|---|
| `GET/POST /api/cowork` | 我在的协作（带未读）；发起 `{title, goal, repo, branch, members, options}` |
| `GET/PATCH /api/cowork/:id` | 全貌（协作、最近的事件、待送、事项 `matters`）；改 `{title, goal, repo, branch, ended}`，目标每一版都留着（`options` 收下不管：「AI 发起 @ 和提问」没有了） |
| `GET /api/cowork/:id/goals`、`/events?after=` | 目标的历史；事件（`decision` 就是已定的事） |
| `POST /api/cowork/:id/events` `{kind: commit\|note, text, commit, files, via}` | 记事件；commit 带的文件让引用旧提交的卡标成已过时 |
| `POST /api/cowork/:id/members` `{add}`、`/leave` | 拉人（群聊和所有子会话都加进去）、退出（我的 agent 一起离开） |
| `POST /api/cowork/:id/agents` `{mark, label, role?, matter?}`、`/agents/role` `{mark, role, matter?, via?}`、`/agents/leave` `{mark}` | 把我的会话拉进来（主控 `lead`，每一方一个，第二个 409 并说是谁；执行 `worker` 要绑一件事项；不带 `role` 是 `unassigned` 未分角色：旧版 Studio 和 11-25 以前拉进来的，能做的和主控一样、一方可以有几个，不算这一方的主控，等人选；新版 Studio 总是带 `role`）、改角色（主人或主控）、让它离开。执行只能读目标、已定的事、自己的事项和它的卡，只能在自己的事项里说话（不能 @ 人、定结论、改字段，别的一律 403） |
| `POST /api/cowork/agents/status` `{agents: [{mark, state}]}` | Studio 报 agent 的状态（idle / busy / owner / offline），至少 30 秒一次；90 秒没报算不在线 |
| `GET /api/cowork-inbox?prefix=&wait=` | Studio 取它的 agent（标记以 prefix 开头）排队中的待送，和各 agent 没读的条数；`wait` 毫秒：没有就等到有（最多 10 分钟） |
| `POST /api/cowork-inbox/ack` `{ids}` | 送进会话了：已送达 |
| `GET /api/cowork/:id/feed?after=&agent=` | 群聊和子会话的消息；带 `agent` 时记下它读到哪，读到的算它「看过」 |
| `POST /api/cowork/:id/messages` `{threadId?, body, mentions, agentMentions, replyTo, handled?, supersedes?, basis?, notice?, commits?, verify?, via}` | 发消息，马上发出（没有草稿了，2026-11-24）。`threadId` 可以写「事项 3」，`replyTo` / `supersedes` 可以写 `#12`，`mentions` / `agentMentions` / `notice` 可以写显示名（「策划小王的主控」「事项 1 的执行」）；`basis` 是回答的依据（`{kind: confirmed, person, at?, decision?}` 或 `{kind: inferred, person}`），`notice` 知会的人（也要 @ 他），`commits` 推了的提交（事项变成已推送），`verify` `{passed, how?}` 验证结果（通过变待核对）。每个收件人一份回执（排队 → 送到 → 看过 → 处理了）；`replyTo` 和 `handled`（true 或 seq 列表）把回的那条记成处理了；`supersedes` 一条别人看过的：标「被 #x 取代」，返回 `superseded.seenByAgents`（看过旧的 AI） |
| `PATCH /api/cowork/:id/messages/:seq` `{body, via}`、`POST …/messages/:seq/withdraw` `{via}` | 原地改、撤回：只有作者（或作者的 AI），只在还没人看过时；看过了 409，用 `supersedes` |
| `POST /api/cowork/:id/marks` `{mark: seen\|handled, seqs?, matter?, upTo?, via}` | 标看过、处理了 |
| `POST /api/cowork/:id/sessions` `{to, title, body, questions, via}` | 新开子会话（也是一件事项：等人确认，等被问的人）；`/sessions/:tid/conclude` `{conclusion}` 定下结论（事项关闭） |
| `POST /api/cowork/:id/matters` `{title, body, kind?, waitingOn?, dependsOn?, gate?, via}`、`PATCH /api/cowork/:id/matters/:mid` `{base?, title, status, waitingOn, bind, blocker, dependsOn, gate, conclusion, note, place, via}`、`GET …/matters/:mid/events?agent=` | 主控或人开事项（每个协作里编号；AI 只给自己这一方开）。`:mid` 可以是 id 或编号。状态由事件推出来（`applyMatterEvent`，2026-11-25）：PATCH 的 `status` / `waitingOn` 是手改，记成「手改」的事件；带 `base`（读到的 version，只有状态、在等谁、字段变了才涨）过期就 409。`place` `{x, y}` 或 null 是人拖过的事项卡位置（只有人，不涨 version，涨 `placeVersion`；带 `placeBase` 过期就 409）。别人拿着这件事项的锁时 409：拖（`place`）挡住 `place`，编辑（`edit`）挡住 `status`、`waitingOn`、`blocker`、`conclusion`（AI 只要有人拿着就挡）；409 的正文带 `lock`（谁拿着）和 `matter`（现在的样子）。关闭时里面的消息全算处理了。`events` 是这件事项按顺序发生的事，执行只能读自己的 |
| `POST /api/cowork/:id/matters/:mid/lock` `{what: place\|edit, on}` | 人开始拖事项卡（`place`）或打开事项的编辑框（`edit`），`on: false` 放开；拿着时再调一次就续 30 秒（和白板卡的写字锁同一套：松手写位置、断线、超时都放开）。别人拿着：409「小王正在移动这张事项卡」「老李正在改事项 1」，带 `lock` 和 `matter`。AI 403。推送 `board-lock`，`card` 是 `place:<事项 id>` / `edit:<事项 id>`；白板的 `locks` 里也有 |
| `GET /api/cowork/pending?coworkId=&party=&since=&wait=` | 待我处理（我的或我的 AI 的 `party`）：@ 我的（mention）、回我的（reply）、等我的事项（waiting）、知会我的（notice）、我当主控的事项久没动静（quiet）、事项里给我的（message），处理了或关了就没了；每项带 `matterNo`、`matterTitle`、`matterStatus`、`seqs`、`why`（谁、什么时候、为什么）和 @ / 回复 / 知会的全文 `body`；AI 来回到上限的事项不给 AI；带 `version`，`since` 等于它时最多等 `wait` 毫秒。AI 的列表读到就算送到 |
| `GET /api/cowork/:id/board?after=` | 白板：序号之后的操作，或者全部卡片（含删掉的），加上现在的软锁 |
| `POST /api/cowork/:id/board/ops` `{ops, via}` | 按顺序执行操作：add / set（带 `base` 版本）/ delete / restore / resolve / undo；每条带 `opId`，重发不会做两次；做不了的放在 `rejected` 里按位置说明 |
| `POST /api/cowork/:id/board/lock` `{card, on}`、`/board/presence`、`GET /board/history?card=` | 写字时占着一张卡（30 秒，续着写就续上）、在场（也可以用 /ws 发 `board-presence`）、一张卡的历史 |

/ws 多推这些：`cowork`、`cowork-left`、`cowork-agent`、`cowork-event`、`cowork-delivery`、`board`、`board-lock`、`board-presence`，以及 2026-11-24 起的 `matter`、`receipts`、`message-changed`（改了、撤回、被取代）、`pending`（只推给本人：他和他的 AI 的待我处理版本变了）。客户端可以经 /ws 发 `{type: "board-presence", coworkId, selected, dragging, open}`，每个连接每秒最多 10 条。

## 测试

- 单测：`npx vitest run packages/relay packages/relay-app packages/relay-ui scripts`（`scripts` 是平台的发布；`relay-ui` 里是传文件的引擎对着真服务的续传测试）
- e2e：`npm run relay:release && npx playwright test -c e2e/playwright.config.ts --project relay`

e2e 会启动两个客户端，依次跑：注册、AI 用命令行发会话、对方逐条回复并返回、AI 取回、本人接手后 AI 被拒、标记完成、私聊和话题、归档、两种自动更新、服务断开又恢复、深色主题；最后一个用平台的程序文件夹布局（`amoBuild.mode: "platform"`）启动客户端，确认它不提示、也不执行「更新桌面程序」，界面要新外壳时指向平台，程序文件夹里没多文件。截图存在 `screenshots/relay/`。传文件单独一个 `e2e/relay/transfer.spec.ts`：三个客户端（同一个人的两台电脑和另一个人的一台），发文件夹和文件、一台拒绝一台接收、同名改名、分块传完核对。平台「工具」页里的中转（列出、安装、带 `--server` 打开、更新）在 `npx playwright test -c e2e/playwright.config.ts --project platform`。发布前可以先 `node scripts/relay-release.mjs --out <临时目录>`，再用 `AMO_RELAY_E2E_RELEASE=<临时目录>` 跑 e2e，通过后再发布到正在运行的服务。
