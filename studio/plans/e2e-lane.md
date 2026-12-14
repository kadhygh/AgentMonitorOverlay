# 全量 e2e 的车道：在 master 上统一跑（e2e-lane）

> 状态：第一步在跑（车道目录 `G:\PROJECT\AgentMonitorOverlay-lane`，值守项「全量 e2e 车道」，12-08 起）。第二步做了（`plans/done/e2e-flow.md`，R5-16 和 R6-4）：安静 10 分钟、只改文档的照上次记、`laneVerdict`、`--accept`、自动打包的关卡、合并前只跑窄的。「给 e2e 定门槛」那条没做。R4-33 第 2 批（`plans/r4-33.md`），出自 `plans/architecture-review.md` 建议 1。

## 为什么

- 12-08 的 23 个改动里 14 个写了跑过全量 e2e，一遍 9.5–10 分钟，本机一次只能跑一套，几个会话在排队。
- 全量跑出来的失败大多不是这次改动造成的，谁碰上谁查。
- rebase 之后要再验一遍：写好到落进 master 的间隔中位 19 分钟，最慢的一成超过 58 分钟。

## 第一步做成什么样

一条不开模型的值守命令，和自动打包一样每分钟跑一次，没事时什么都不输出：

```
node <车道目录>/studio/scripts/e2e-lane.mjs --if-due
```

**什么时候跑**（都满足才跑）：

1. master 的最新提交还没被车道跑过。
2. master 已经安静了 10 分钟（`--quiet`，默认 10）。第一步是 30：那时各会话还照旧自己跑全量，车道再频繁就是添堵；它成了打包前的关卡后（R5-16）降到 10，不然一天只有 3～4 个能过的窗口（`plans/done/e2e-flow.md`）。
   - 人点了「发布打包」时不等安静（R6-13，2026-12-14，用户定）：问题页上有发布请求（`release.requestedAt`，自动打包认的同一个，工作台的点击也由自动打包转给它），没安静够也马上在当前 master 上跑，过了自动打包照旧接着发。别的条件照旧。只在「只差安静」时才去问服务器（`releaseRequestedAt`，用本机的平台登录），没登录、服务器不通时照原来等 10 分钟。发布后请求被清掉，之后照常等安静。
   - 上次跑过之后的提交都只改了文档（`.md`、`changes/`、`plans/`、`docs/`、`screenshots/`）或是 `chore(release)` 发布提交的，不等安静、也不跑：马上记一行 `inherited`（照上次那次的结果，`flaky` 不抄），见 `docsOnly`、`shipsNothing`。合并提交、没有文件的提交、隔了 200 个以上提交的照常跑。
3. 现在没有别的目录在跑 e2e（`%TEMP%\amo-e2e.lock` 空着）。被占着就等下一分钟，不排队。
4. 车道自己上一次没在跑。

**怎么跑**：车道目录 `git checkout --detach master`，依赖变了就装（照 `release.mjs` 的 `ensureDeps`），然后 `node scripts/e2e-full.mjs --no-wait`。脚本一开始把自己降到 BelowNormal，子进程跟着降。worker 数和重试照 `npm run e2e` 的默认。

**防误切**：动手前确认所在目录是 `git worktree add` 出来的、detached HEAD、没有已跟踪文件的改动、名字以 `-lane` 结尾（或给了 `--dir-ok`）；不满足就打印原因、退出码 0。

**跑完收拾**：e2e 的截图会覆盖 `studio/screenshots` 里已跟踪的 PNG，不还原的话目录是脏的，下一次就不能切了。跑完按清单还原它们，并删掉这次新生成的未跟踪截图（跑之前就在的不碰）。只动 `studio/screenshots`：别的路径被改了就记一行 `stopped` 写明哪些文件，不动。进程被停掉的（值守超时、Studio 退出），凭它留在 git 文件夹里的「正在跑」记录，下一次开头补做，记一行 `stopped`；没有这条记录时目录是脏的就什么都不做。脚本自己限 50 分钟（`--timeout`），比值守项的 3600 秒短，超时也记得下来。

**退出码**：跑完了是 0（挂了用例也是 0），没跑完是 1。

**结果记在哪**：仓库和程序文件夹外面，本机所有目录共用：`%LOCALAPPDATA%\amo-dev\e2e\lane.jsonl`，一次一行：

```json
{ "sha": "…", "subject": "…", "startedAt": 0, "ms": 0, "passed": 0, "failed": ["文件:行 标题"], "flaky": ["…"], "skipped": 0, "stopped": null }
```

- 从 `test-results/e2e-report.json` 读（`e2e-timings.mjs` 已经会读）。
- `stopped`：没跑完时写原因（构建失败、被打断、超时），这种不算「跑过」。同一个提交隔 30 分钟（`--retry-after`）再试，master 有了新提交不受限。开跑后别的目录抢先占了 e2e 锁的不算一次运行：不写行、不计时，下一分钟再看。（实现时定的，R4-33 主导：原来写的是下一次就再跑，master 构建不过时会每分钟重来一次，`stopped` 行还会挤掉真结果。）
- 留最近 200 行。建议 5 的「偶发自己记」用同一个文件夹（`flaky.jsonl`）。

**怎么看**：`npm run e2e:lane`（不带 `--if-due`）列最近 10 次：哪个提交、过了几条、挂了哪几条、哪几条重试才过。`-- --since 7d` 按用例汇总这一周挂过、重试过几次。

**第一步不做的**：挂了不叫值守、不拦自动打包、不改 `AGENTS.md` 和 `e2e:related`。它只是多一份记录。

**给打包的结果**（R5-16）：`laneVerdict(sha)` 读这份记录和车道 git 文件夹里的「正在跑」记录，说这个提交是过了 / 挂了 / 放行了 / 在跑 / 没跑完一次 / 没跑完两次以上 / 还没跑；自动打包带 `--lane-dir` 时照它发（`plans/release.md`「全量 e2e 的关卡」）。挂了的那一行多记 `from`：上一个过了的提交，值守从 `from..sha` 里找是哪个提交。值守查过、确认不是这批提交的问题时 `node scripts/e2e-lane.mjs --accept <sha> --why "<原因>"` 记一行 `accepted`，`npm run e2e:lane` 里标「放行：原因」；`--since` 的汇总不把放行和照上次记的算作运行。

## 第一步要验证的问题

跑一周，然后对比两样：

- 车道抓到的失败，和各会话自己跑全量抓到的（提交信息里写的），是不是同一批。
- 车道一天能跑几次、每次离提交过去多久。

一样、而且离得不远，再做第二步。对不上就说明「合并前不跑全量」会漏东西，第二步不做或者改做法。

## 要用户做的

1. **一个专用的目录**。车道要自己切 master、自己构建，不能和会话共用（`-e2e` 平时有会话在里面干活）。建议新开 `G:\PROJECT\AgentMonitorOverlay-lane`（master 的 detached worktree），要用户同意并登记。
2. **加一个值守项**（设置 → 值守，挂在「日常值守」下面，每分钟，命令如上，超时 3600 秒）。脚本写好、测过之后请用户加，或者用户说可以由会话加。
3. 玩全屏游戏、要安静的时候把这个值守项关掉就行，开着的一次会跑完。

## 第二步（12-09 用户定，方案在 `plans/done/e2e-flow.md`）

- 会话合并前：类型检查、相关单测、`e2e:related --run`；「影响面广」的也只跑相关的。改 `AGENTS.md` 里 12-01、12-03 用户定的那几条。（R6-4 做了）
- 车道的安静时间降到 10 分钟；挂了叫值守；自动打包只发车道跑过并且没挂的提交。（R5-16 做了）
- 给 e2e 定门槛：只有要真窗口加 Host 加 CLI 一起才能验的才写 e2e。（没做）

## 实现的范围（给实现的会话）

- 新文件 `scripts/e2e-lane.mjs` 和 `scripts/e2e-lane.test.mjs`；`package.json` 加 `"e2e:lane"`。
- 可测的部分写成导出的纯函数并带单测：该不该跑的判断（给定 master、上次跑的提交、安静了多久、锁的状态）、从报告算出那一行、汇总。真的切分支、跑 Playwright 那一段不测。
- 上次跑的提交记在车道目录的 git 文件夹里（照 `release.mjs` 的 `amo-release-failed.json`），不写进工作区。
- 不改 `e2e-full.mjs`、`e2e-lock.mjs` 的行为；需要它们的函数就导入。
- 不碰 `release.mjs`（第二步才接）。
- 文档：`AGENTS.md` 常用命令里加一行 `e2e:lane`；`docs/prompt-templates/start-maintenance.md` 加这个值守项的写法；导航索引补一个主题。

估 1 天，sonnet 可以做；设计上拿不准的地方回来问主导。
