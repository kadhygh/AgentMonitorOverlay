# AMO 项目说明（给在这个仓库里工作的 AI 会话）

每个新会话都会先读这份。它只写长期有效的事：项目由什么组成、架构上的约束、怎么干活。进度和历史不写在这里：当前状态看 `studio/HANDOFF.md`，具体计划看 `studio/plans/`。

## 这是什么

AMO 是一组给「有 AI 参与的项目」用的 Windows 桌面工具。代码全在 `studio/` 下，是一个 npm workspace。`master` 就是主线。

| 工具 | 是什么 | 主要的包 |
|---|---|---|
| AMO Studio | 工作台：看板、任务、和模型的会话（Codex / Claude / DeepSeek）、画布 | `app`（Electron 主进程）、`host`（常驻后台，会话都在里面）、`protocol`（共用类型和接口）、`ui`（全部界面） |
| AMO Reviewer | Git Review 和查看器（含 HTML 批注），可以单独用，Studio 里也带着 | `reviewer`（独立程序的入口），界面在 `ui/src/gitreview` 等，后台用 `host` |
| AMO 便签 | 托盘常驻的随手记，可以单独用，Studio 会顺带启动它 | `notes` |
| AMO 中转（Relay） | 局域网服务 + 桌面客户端：策划的 AI 把要确认的事发给程序，人和人聊天 | `relay`（服务、命令行、MCP）、`relay-ui`（客户端界面，从服务器热更新）、`relay-app`（客户端外壳） |
| AMO 平台 | 托盘常驻：从团队服务器安装、更新、设置上面这些工具，登录 | `platform`（界面在 `ui/src/platform`），方案见 `studio/plans/amo-lan-platform.md` |

`testkit` 是测试用的假服务器和工具。团队服务器是一台 Mac mini（`http://172.16.8.85:47120/`，SSH 别名 `mac`），上面跑着中转服务，以后也是平台的发布点。

## 架构约束（2026-10-28 定，新功能不要违反）

用户定的方向：在本机开发 → 确认没问题 → 推送到团队服务器 → 其他人自己选怎么更新。为了让这条路走得通：

1. **工具不依赖平台**。不装平台也必须能单独运行（需要登录的功能除外，见第 7 条）。平台只通过工具已经支持的方式和它们打交道：环境变量、启动参数、工具自己的设置文件、只读的健康检查接口，以及平台在 `%APPDATA%\AMO\` 下写、工具只读的几个文件（`programs.json`、`updates.json`、`account.json`，还有平台的设置 `platform.json`：Studio 从里面读数据目录 `studioDataDir`）。例外是本机的设备号 `device.json`（`packages/account/src/device.ts`）：平台或 Studio、便签谁先用到谁创建，之后共用。工具运行时在自己的目录里记下进程号和程序路径（Studio 数据目录的 `shell.json`，便签、中转、Reviewer 家目录的 `running.json`，退出时删掉），平台只读它们来判断工具开着没有（2026-11-04，`platform/src/running.ts`）。不要为平台去改工具的内部逻辑。
2. **数据不放在程序文件夹里**。平台按版本给每个工具一个文件夹，升级就是换一个文件夹。所以数据、设置、日志都要放在程序文件夹外面：比如 `%APPDATA%\AMO …`，或者数据目录由 `AMO_STUDIO_DATA_DIR` 这类变量指定。不要新增「写在 exe 旁边」的东西。portable 版现在默认把数据放在 exe 旁边的 `data/`，平台装的版本会用变量改掉这一点，不要再加类似的默认。
3. **更新只由平台做**。工具自己不检查、不下载、不安装更新。平台把更新状态写进 `%APPDATA%\AMO\updates.json`，工具只读它，然后在「设置」入口旁亮一个点，设置里有一页「更新」，操作交给平台。不要在顶栏或主界面另占地方放更新按钮。**中转**（2026-10-28 晚改）：也从平台安装和更新外壳；它的界面内容照旧由服务器热更新。平台装的中转不做自己的「一键更新外壳」（它会改写程序文件夹里的文件，而平台装的工具共用硬链接的 Electron 文件）。
4. **Reviewer 只有一份**。别的程序要用 Reviewer 时，去找已经装好的那份（Studio 里带的，或者独立版），不要自己再打包一份。中转以后通过 `%APPDATA%\AMO\programs.json` 找它。
5. **每个工具有自己的版本号和改动说明**（各自包的 `package.json` 和 `CHANGELOG.md`），发布时写清这次改了什么，平台会显示给用户。
6. **重启要由人点**。尤其是 Studio：重启 Host 会打断正在跑的会话。任何更新或修改都不能在有会话运行时自己重启 Host。
7. **登录只在平台**（2026-10-28 定）。账号是团队服务器的账号，登录界面只有平台有，登录代码是共用模块，不要在别的工具里再做一套。需要登录的功能（中转、以后的远程会话）读平台存的 `%APPDATA%\AMO\account.json`（按当前 Windows 用户加密），没有就提示「在 AMO 平台里登录」。登录凭据**不通过环境变量传**：Studio 会把环境变量传给 agent 跑的命令；也不明文写进 agent 读得到的设置文件（中转给 AI 用的 `settings.json` 只记「用平台的账号」，用时从 `account.json` 解密，2026-11-04）。过渡例外：手动解压、没装平台的中转客户端还留着自己的登录框（平台装的只显示「在 AMO 平台里登录」），所有人换到平台后再删。

## 怎么干活

- **改一个功能前先查导航索引**（在 `studio/` 下）：`node scripts/nav.mjs --query 关键词`（无参数列目录，`--id 主题` 看全文）。它给出功能在哪、常见改动要改哪几处、代码锚点、下一步读哪份文档；查到后至少读一份它指的代码或文档再动手，不要停在索引这一层。查不到不等于没有这个功能：去搜代码（`git grep`），确认是索引的缺口就在 `studio/docs/nav/` 补一个主题。锚点失效（`scripts/nav.test.mjs` 会报）就改指到现在的代码或删掉。分层的做法见 `studio/plans/doc-architecture.md`。
- 用中文和用户交流。界面文字也是中文，用户看得到的写法要具体、直白。
- **用户要求才提交、推送**。不要自己合并或删除别人的分支和 worktree。
  - 例外（2026-10-31 用户定，维护节奏见 `studio/plans/release.md`），只限这两条车道：
    - **维护值守**（提示词模板「问题页值守」）：在值守目录 `G:\PROJECT\AgentMonitorOverlay-duty`（master 的 detached worktree）里修问题页上的小问题，验证通过后自己提交，`npm run release -- land` 合进 master。测试包不用它打：挂在它下面的值守项「自动打包」不开模型，在打包目录 `G:\PROJECT\AgentMonitorOverlay-release` 里跑 `release.mjs auto --if-due`（改动放够 30 分钟、或人点了「发布打包」就发，修好的问题自己标已发布）；没成功时值守去查。大的先在问题里写清楚打算怎么做，标「需要确认」，和人谈定再做（人点了「前往讨论」的问题值守不碰）；合不进、验证不过就停下，标「卡住了」。
    - **维护迭代**（当天维护任务里的会话，模板「维护迭代」）：在主工作区改，只 add 自己改的文件，验证通过就自己提交到 master，带上改动说明（见下一条）；不打包、不发布。
- **提交信息**（2026-12-08，R4-22 的建议 2）：第一行只写标题，不超过 100 字符，`类型(工具): R编号 做了什么`（没有编号就不写编号）；空一行；正文写为什么、怎么做的、怎么验的、没验的，内容和以前一样多。12-08 之前的提交把整段都写在第一行（中位 408 字符），不要照那个写法：`git log --oneline` 一条就是一屏，每个新会话开头带的最近几条提交也跟着变长。编号要留在标题开头，`scripts/desk-release.mjs` 靠它认是哪件事。
- **改动说明**（2026-12-08，R4-33，`studio/plans/done/change-notes.md`）：一件事一个小文件，放在这个工具的 `CHANGELOG.md` 旁边的 `changes/` 里，叫 `<编号>-<短名>.md`，比如 `studio/packages/app/changes/R4-28-squad-sidebar.md`（Studio 的包是 `app`，别的见 `studio/scripts/amo-tools.mjs`；中转服务是 `studio/packages/relay`，iOS 是 `studio/mobile/iosApp`）。第一行以 `- ` 开头，下面可以带缩进的小条，不写 `## ` 标题；给用户看的，具体、直白。涉及两个工具就各放一个。和改动一起提交；发布时并进 `CHANGELOG.md`，小文件自动删掉。**不要自己往 `CHANGELOG.md` 里加**：大家都加在「## 下一版」同一处，老是冲突（已经写在那里的照样会发）。Android 版不走 `npm run release`，照旧写 `studio/mobile/CHANGELOG.md`。
- 代码风格跟周围保持一致；注释写「为什么」，可以带日期和用户的决定。仓库里是长行，**不要跑 prettier**（没有配置，它会把文件改成 80 列）。
- 跑重的任务（vitest、e2e、打包）用低优先级：`BelowNormal`，加 `--maxWorkers=6`。普通优先级会让用户的桌面卡。
- **测试里的端口**（2026-11-16 用户定）：只用 47900–47999。要起服务器用 `listenInStudioRange`（testkit 的假服务器都这样：在 47950–47999 里随机拿一个空闲的）；要一个没人监听、由测试自己回答的假地址，用 testkit 的 `standInPort(真服务器的地址…)`。不要写死 47950–47999 里的端口：50 次里有 1 次和随机拿到的撞上，自动打包因此停过两次。`studio/scripts/test-ports.test.mjs` 会拦。
- **测试失败先分清是不是偶发**（2026-11-16 用户定）：自动打包带 `--retry=1`。超时类、重试能过的，才是机器忙时的偶发。同一条用例重试也失败、换一次运行又过的不是：这次运行里有个定下来就不变的东西出了问题（`beforeAll` 起的服务器、随机拿到的端口、临时目录），照这个方向复现出来，找到原因再改。记进 `studio/plans/maintenance.md` 时写清怎么复现的；没复现出来就写「原因未明」，不要把猜的原因当结论写上去。
- 常用命令（在 `studio/` 下）：
  - `npm run verify`：类型检查、单测、构建；
  - `npm run e2e`：先构建再跑 Playwright。e2e 按程序分成几个 Playwright project：`studio`、`notes`、`reviewer`、`relay`、`platform`。默认 4 个 worker（`relay` 同时最多 2 个：一条用例开好几个客户端；`platform`、`relay` 排在最前面跑：它们的长文件一条接一条跑，排在最后时最后 1–1.5 分钟只有一个 worker 在忙，2026-12-04 挪前后量的是 9.0–9.5 分钟，之前 9.6–9.7）、失败的重试一次（2026-12-03 用户定；重试才过的在最后列为 flaky，照下面「测试失败先分清是不是偶发」处理），命令行给了 `--workers`、`--retries` 就按给的。每个 worker 只在 47950–47999 里自己那一段拿端口（testkit 的 `workerPortRange`，按 `TEST_PARALLEL_INDEX` 分）。**本机同一时间只跑一套 e2e**（2026-12-04，R3-13）：两个目录的 e2e 用的是同样的端口段，所以 Playwright 开跑前（`globalSetup`，`npm run e2e`、`e2e:related --run`、直接 `npx playwright test` 都算）在 `%TEMP%\amo-e2e.lock` 拿锁，里面写目录、进程号、开跑时间；别的目录拿着锁时打印「X 在跑 e2e（进程 N，几点开始），等它跑完」然后等，`npm run e2e -- --no-wait`（或 `e2e:related --run --no-wait`、环境变量 `AMO_E2E_LOCK=nowait`）不等、直接退出；拿锁的进程不在了、或 3 分钟没更新的锁不算数（`scripts/e2e-lock.mjs`）。vitest 不拿锁（各目录随时都在跑，自动打包也跑它；它的服务器只拿空着的端口），跑 vitest 前照旧自己看一眼有没有别的目录在跑 e2e；
  - 合并前只跑窄的（2026-12-09 用户定，`studio/plans/done/e2e-flow.md`）：`npm run typecheck`、vitest（相关的，或全量）、`npm run e2e:related -- --run`。全量 `npm run e2e`（4 个 worker 也要 9–10 分钟）交给打包前的车道关卡，只在查车道挂了的、或自己想看时跑。rebase 没有冲突就不重跑；冲突落在自己改的文件上，解完后重跑上面这几样。
  - `npm run e2e:related`：列出直接用到改动的 spec（改了的 spec、用到改动界面的 test id 的、以改动的功能命名的），`--why` 带原因，末尾打印 master 在车道上的最近结果（车道上挂着的那条，在你这里也挂，不是你的）。`--wide` 连只是间接相关的一起（整个程序的、调它的路由或 MCP 工具的）。它说「影响面广」（protocol、Host 的 core 和 runtime、界面的 shell、e2e/support…）也不用自己跑全量，想先看一眼用 `--run --wide`。`-- --run` 构建后低优先级跑它们，worker 和重试同 `npm run e2e`，`-- --base master` 连分支上已提交的一起算。`npm run e2e:timings` 读上一次运行留下的 `test-results/e2e-report.json` 和 `e2e-load.json`（每条用例的 CPU、内存、机器忙不忙，`scripts/e2e-load-reporter.mjs` 记的），列出最慢、最吃 CPU 和内存的用例和文件；`-- --flaky [--since 14d]` 列本机各目录跑 e2e 时哪些用例挂过、重试才过（每次运行记进 `%LOCALAPPDATA%\amo-dev\e2e\flaky.jsonl`）。relay 的 spec 用的是 `release/relay/client`，`npm run build` 不更新它，旧的客户端会让 relay 的用例成片失败：`npm run e2e` 和 `e2e:related --run` 跑得到 relay 时会先 `npm run relay:release`（只在本机构建，不发布）；直接 `npx playwright test` 跑 relay 的 spec 前要自己先跑它；
  - `npm run e2e:lane`：看全量 e2e 车道的记录（2026-12-08，R4-33，`studio/plans/e2e-lane.md`）：最近 10 次在 master 上跑出了什么，`-- --since 7d` 按用例汇总挂过、重试过几次。车道本身是值守命令 `e2e-lane.mjs --if-due`，会 `git checkout --detach master`，只在它专用的 `-lane` 目录里跑，不要在会话的目录里用。master 安静了 10 分钟才跑，人点了「发布打包」时不等（2026-12-14，R6-13）。它也是打包前的关卡（2026-12-09，R5-16，`studio/plans/done/e2e-flow.md`）：自动打包的命令带 `--lane-dir` 时，只发车道过了的 master；挂了值守去查，确认不是那批提交的问题用 `node scripts/e2e-lane.mjs --accept <sha> --why "<原因>"` 放行。`npm run e2e:timings -- --runs [--since 7d]` 看本机每次跑 e2e 跑了多久、等别的目录多久（`runs.jsonl`）；
  - `npm run package:portable`：打 portable 包；
  - 发布都走 `npm run release`（`scripts/release.mjs` 开头有全部用法）：`status` 看各工具和两个通道；`<工具…>` 或 `auto` 发到平台的测试通道（跑测试、升版本、改动说明并进 `CHANGELOG.md` 的版本那一节、提交进 master、打包、发布、打 tag `<工具>-v<版本>`）；`relay-service` 部署中转服务（会重启中转几秒；部署前自己先跑起中转服务的那些 e2e，挂了不部署，`--skip-e2e` 只在排查时用；服务器上只有一份，**不要绕过它直接 deploy 没提交的中转改动**，下一次部署会把它冲掉）；`promote <工具> <版本>` 转正式版。只从提交过的 master 打包：主工作区有没提交的改动时到值守目录里发。没写改动说明的不发。工具 id 见 `studio/scripts/amo-tools.mjs`。
  - `relay:release`、`relay:mac -- deploy | publish`、`package:platform` 是 `release` 调用的底层步骤，只在排查时单独用。每次发布（底层是 `relay:mac -- publish`）之后会自动删这个工具的旧版本（留最新 3 个和两个通道指向的，`--keep-all` 不删），`platform-prune [--dry-run]` 对所有工具清理。
- **不要擅自重启用户正在用的 Studio**（`host:stop` 会杀掉进行中的会话）。要重启先问，而且只在没有会话运行时做。
- 改了界面就截图看一遍。e2e 的截图放在 `studio/screenshots/<程序>/`。
- 计划和方案写在 `studio/plans/<主题>.md`：开头写状态，正文写用户定的事（带日期）、做法和原因，不写进度流水；做完了在开头标「做完」，挪进 `plans/done/`（`git grep` 把指向它的路径都改掉）。谈过但现在不做、或做到一半停下的，放进 `plans/later/`（开头标「以后推进」，写清停在哪，更新它的 `README.md` 清单；2026-11-06 用户定），重新开工再挪回 `plans/`。做完一段：改动说明写成 `changes/` 里的小文件（见上面「改动说明」），怎么做的、怎么验证的写在提交信息里；`studio/HANDOFF.md` 只改「当前状态 / 还开着的事」里受影响的行（事做完了删掉那一行，新开的加一行），**不再一条条记改动**（2026-11-06 用户定：它和提交信息、CHANGELOG 重复，rebase 时反复出现重复条目）。每行最多两句：现在什么状态、下一步等谁，其余写进方案；`scripts/handoff.test.mjs` 卡着大小（整份 12 KB、一行 600 字符，2026-12-08）。
- 在 Windows 上用 shell 改含中文的文件容易出乱码，用编辑工具改。

## 文档在哪

| 位置 | 内容 |
|---|---|
| `studio/HANDOFF.md` | 当前状态和还开着的事，新会话先读 |
| `studio/docs/nav/` | 导航索引（`node scripts/nav.mjs` 查）：功能在哪、要改哪几处、代码锚点、下一步读什么 |
| `studio/plans/` | 各个主题的方案：开头一行状态（进行中 / 做完 / 被取代 / 待确认），正文只留决定和原因，进度看 git log 和 CHANGELOG；`amo-lan-platform.md` 是平台方案；做完的在 `plans/done/`，以后推进的在 `plans/later/` |
| `studio/docs/history/`、`studio/docs/archive/` | 11-06 之前 HANDOFF「最近的改动」的原文；/loop 时期的 STATUS、ROADMAP 等（只查历史时看） |
| `studio/packages/relay/README.md` | 中转的部署、发布、命令 |
| `studio/README.md`、根目录 `README.md` | 给用户看的介绍 |
| `studio/design/` | 早期架构文档（2026-10-13，部分已过时） |
