# 启动窗口和 Host 启动卡顿（R3-11）

状态：做完（2026-12-04）

## 起因

R3-10：一位同事升级到 0.9.110 后 Studio 打不开，弹「Studio 的后台（Host）没能启动：Host did not start in time」，降级后又好了。壳（`app/src/host-link.ts`）固定等 20 秒，Host 没在这之前答上 `/api/health` 就被杀掉；失败的那几次 host.log 里一行都没有（「Host stalled」那行是卡完才写的，卡到一半被杀就没有）。他的 host.log 里每次启动都在 listening 前后卡十几秒（11-17 12.5 s，11-19 13.7 s，12-04 8.3 s 和 11.2 s）。

## 用户定的（2026-12-04）

- 不是把 20 秒放宽，而是加一个启动窗口，让人看得到卡在哪一步。Host 每开始一步就告诉壳；事件循环卡住时报不了下一步，窗口停在那一步、秒数照常往上走。
- 壳不再固定等：还在往前走就一直等，很久没有新的一步才放弃；放弃时说卡在哪一步、记录在哪，不直接杀掉。
- 窗口的样子、等多久放弃、放弃后给什么按钮：做了样稿（三种版式），用户选了 C（一行进度，可展开全部步骤；慢了、放弃时自动展开）。

## 样子和规则（用户 12-04 定：版式 C，下面几条都按推荐的来）

- 版式 C：平时一行（这一步、这一步等了多久、进度条、第几步共几步），「看全部步骤」展开成清单（做完的带用时）；慢了、卡住、出错时自动展开。
- 要新开 Host 时立刻出窗口；连已经开着的 Host，1 秒内连上就不出。
- 一步超过 15 秒出黄条「这一步比平时慢……后台还在运行，不用关」。
- 90 秒没有新的一步：「启动卡住了」，按钮「继续等」（再等 90 秒）、「打开记录」（在资源管理器里选中 host.log）、「退出」（结束这次启动的 Host 和 Studio）。不再自己杀掉 Host。
- Host 自己出错退出：同一个窗口说它在哪一步退出了（Host 用话说了原因的，比如数据被更新的版本用过，原样显示），按钮「重试」「打开记录」「退出」，不再弹系统错误框。
- 窗口的 × 等于「退出」。跟随系统的浅色/深色（Host 没起来，读不到人在 Studio 里选的主题），和首次设置窗口一样。
- 测试（`AMO_STUDIO_TEST=1`）里默认不出这个窗口（e2e 的 `launchStudio` 拿第一个窗口当工作台），只记下收到了哪些步骤；`AMO_STUDIO_TEST_START_WINDOW=1` 时出。`AMO_STUDIO_TEST_HOLD_START=<步骤>:<毫秒>` 让 Host 在那一步卡住事件循环；`AMO_STUDIO_START_SLOW_MS`、`AMO_STUDIO_START_STALL_MS` 改两个时限。

## 做法

- 协议：`HOST_START_STEP`（IPC 消息）和步骤表 `HOST_START_STEPS`（load、database、credentials、channels、codex、claude、dsh、features、server）、中文名 `HOST_START_STEP_LABELS`（protocol `api.ts`）。
- Host：`bin.ts` 先写「AMO Studio Host <版本> starting」、报 `load`，再动态载入其余代码（新版本文件夹第一次启动时，载入几百个文件、被杀毒软件扫，可能就是大头）；`startHost` 的 `onStep` 在每一步开始时报一次并让出一次事件循环，保证消息在卡住的那一步之前发出去。每一步也写进 host.log（`Host start: 打开数据库 (database, +0.52 s)`），listening 那行带版本和总用时。
- 壳：`connectHost` 的 `onProgress` 收步骤，`stallMs`（默认 90 秒，没有窗口的调用方用，比如 Host 崩溃后的自动重启）多久没进展就放弃；主进程传 `stallMs: null`，由窗口和人决定，`signal` 取消。另一个 Host 占着数据目录（退出码 3）但还没答话时，按 host.lock 里的进程等它，不再马上报错。
- 窗口：`app/src/start-window.ts`（窗口和 IPC），页面在 `start-page.ts`（不依赖 Electron，可以单独在浏览器里看）。

## 卡顿查到的原因

在用户本机数据库的副本上量（816 MB，items 26 万行；`node --cpu-prof` 起一个 Host，只用 mock 模型）：

| 量过的 | 改前 | 改后 |
|---|---|---|
| Host 开始到 listening（数据在缓存里） | 8.6 s，事件循环卡 8.5 s | 第一次 2.2 s（含建索引 1.3 s），之后 1.0 s |
| `listUnfinishedItems`（每个会话找上次没结束的条目） | 5.8 s：Claude 每个会话查两遍，DSH、Gemini 各一遍，每遍把 5.6 亿字节的 JSON 全解析一次 | 部分索引 `items_unfinished`，所有会话一遍 16 ms |
| `findDesktopDsh`（同步运行 DSH 桌面版问版本） | 1.5 s | 0（判断能不能用只看在不在） |
| Codex `cancelStale`（按类型找挂着的提问） | 0.3 s | 走同一个索引 |
| 启动 20 秒后补 Claude 子 agent 统计 | 卡 1.2–1.3 s | 每看一个会话让出一次事件循环 |

- 索引不是迁移：`CREATE INDEX IF NOT EXISTS`，不改表、不升数据库版本，退回旧版本照样能打开（旧版本不知道它，SQLite 照样维护）。条件写在 `Store` 的 `UNFINISHED_ITEM`，查询必须和它一字不差 SQLite 才用索引（store.test.ts 查 query plan）。
- 推测（没有量）：同事 12-04 listening 之后那两次 8.3 s、11.2 s 的卡顿，时间上紧挨着 Codex 的「Full-history hydration is deprecated」：壳连上后 `resubscribe` 对每个活着的 Codex 会话 `thread/resume`，app-server 把整段历史发回来在事件循环上解析。现在带 `excludeTurns: true`（只用到了 status）。
- 推测（没有量）：「升级就起不来、降级就好」：新版本文件夹第一次启动没有磁盘缓存、杀毒软件要扫几百个新文件，加上冷盘读 800 MB 数据库做上面的扫描，超过了 20 秒；降级回已经跑过的文件夹，缓存是热的。启动窗口和 host.log 里的步骤时间以后能直接看出来。

## 后台没反应时（R4-11，2026-12-08）

来由：同事分支一个很长的会话，Host 卡住几分钟以上，再开 Studio 每次都等那个旧进程。用户：「我觉得我们的amo平台或者我们开始的loading页面应该能有host的管理功能」。平台的界面是 R4-12，见 `plans/amo-lan-platform.md`「Studio 的后台」。

- 等得久（15 秒）或起不来时写明 Host 的情况；等到 90 秒才有「结束后台并重新启动」，点了再确认一次。**从不自动结束**（10-27：忙的 Host 被当成死的换掉，打断了会话）。只结束 Host 这一个进程，Codex 的 app-server 留着，新 Host 接回来。「备份并升级数据」这一步不给这个按钮。
- 怎么认：同一时刻一个 pid 只属于一个进程，而 host.lock 是 Host 活着时写的。所以比锁早启动、看起来也是 Host 的，就是它；比锁晚 60 秒以上启动、不是 Host 的命令、数据库也没被谁开着的，是别的程序，旧 Host 已经没了，直接接手。其余都算拿不准：不接手，也不结束。两个 Host 开同一个数据库是最坏的结果。
- 数据库有没有被开着：把 studio.db 改名成它自己。SQLite 开着时 Windows 不让改，没开着时什么都不变。
- `host-owner.json`（pid、程序、版本）另放一个文件，不写进 host.lock：旧版 Studio 只认锁里的数字，读不出来就当失效的锁删掉。
