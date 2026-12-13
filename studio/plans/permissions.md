# 审批规则（R5-3，2026-12-09）

> 状态：进行中。用户 12-09 定：「做，我想把 Gemini 换回可写，靠规则放行」，验收是他平时的 Gemini 活（小蝴蝶、BlockIsland）换到可写档后不用老点。第 1 步在分支 `studio/r5-3` 上写，交领队审过再合 master。第 2 步（领队提议）用过再做；第 3 步（领队替用户批单次请求）不做；「完全访问」下的拦截先不做，见最后一节。界面预览 `plans/permissions.html`（不提交）。

**起因**：Gemini（agy）的「可写」几乎每条命令都弹给用户，当队员时就停在那里等。agy 自己的 auto 要新版 Windows，系统不升级（用户 12-08 定）。

**用户说的**（领队转述）：12-08「按规则放行可以，这个要做到设置界面里，后面最好也有相关的tools，到时候可能领队会帮我做一些判断」；12-09「我觉得先做1-2」「拦截先不搞了，记录下来后面如果还需要迭代规则的时候再说。」12-09 看过预览，在卡片上（原话）：「选2，不过有一点要改一下，每个项目最好有自己的规则。所以放行时可以选扩散到全局还是针对某项目」（选项 2 = 先只做第 1 步，用过再做领队提议）。

**做法**：模型来问「能不能跑这条命令」时，Host 先查用户存的规则，对得上就替他点批准，对不上照旧弹卡片。不经过模型。

## 真实用法（12-09 查）

领队只读查了 Studio 数据库里的审批记录，数字是领队给的。

- 11-25 以来弹给人、等人点的：Gemini 5 次（其中 1 次是 AMO 自己的工具，1 次是读文件），Claude 命令 2 次、权限 4 次、改文件 1 次；Codex、DeepSeek 没有。Gemini 会话现在的档位：272 个是完全访问（其中 269 个是子 agent），8 个没写档位。已经彻底删掉的会话不在内。
- agy 的审批请求里拿得到命令原文，是 PowerShell 写法。开着完全访问也会来问一部分（56 条审批记录里 51 条是 Studio 直接同意的），所以「完全访问下命令到不了 AMO」不全对。
- Gemini 一共跑过 795 条命令：497 条是同一个脚本 check_chapter.py 换不同的章节参数，191 条以 Get-ChildItem、Select-String 这类只读命令开头（其中 151 条没有变量、脚本块、重定向），48 条 python -c。
- 所以规则 4「python 只能一字不差」对最大的一块没用。要做的话得加一种：解释器 + 写全的脚本路径，后面参数随意（python -c、node -e、从标准输入读的照旧不行）。按这个粗算，(497 + 151) / 795 约八成能放行，没有真的跑匹配。风险和放行 npm test 一样：AI 能改那个脚本。

## Gemini 的审批请求长什么样（12-09 用真 Gemini 看的，3 轮，可写档）

- 命令：`toolCall.name` 是 `run_command`，`kind` 是 `execute`，原文在 `rawInput.CommandLine`；没有工作目录，每条都在会话的项目文件夹里新开 PowerShell 5.1 跑（`Set-Location` 不留到下一条）。连 `Get-ChildItem … | Select-Object Name` 也来问。
- 读文件：`read_file`，`kind` 是 `read`，路径在 `rawInput.Path`。项目外的（文本、图片）来问；临时目录、brain 目录、agy 自带的技能没问（默认账号）。数据库里 brain 的审批多半来自加的账号（`--gemini-dir` 加链接），没试。
- 子 agent（invoke_subagent、run_workflow 里的）的命令和读文件也在父会话上来问，`toolCallId` 是 `<agentId>:call_…`；不答就一直等，别的 agent 照跑。agentId 是 agy 自己生成的会话 id（看到的都是 UUID，invoke_subagent 的参数是 Prompt、Role、TypeName、Workspace），但子 agent 不一定在父会话的目录里跑：agy 1.5.27 的 invoke_subagent 有 `Workspace`（inherit、branch 另起一份克隆、share），工作流里 `agent(workspace=…)` 一样，请求里又不带 Cwd（12-09 复审时查）。
- 子 agent 在哪跑（R5-9，12-09 查）：invoke_subagent 开的，agy 给每个子 agent 记了一份 `brain/<父会话>/.system_generated/subagents/<子 agent id>.json`：`{conversationId, subagentDescriptor, state, spawnStepIndex, workspaceUris}`，`workspaceUris` 就是它的工作目录。父会话的 `logs/transcript.jsonl` 里也有（invoke_subagent 的输出写着 `Created the following subagent: {…}`），但那里的调用和输出都不带 id，只能按顺序对，复审（#1451）指出会错位，改用这份按 id 记的。ACP 上看不到：invoke_subagent 的 tool_call 和完成更新都不带子 agent 的 id。工作流 `agent()` 开的，哪儿都没写工作目录（task log 只有角色、状态和 id，它自己的记录里 run_command 只有 CommandLine）。Studio 库里（只读查）Gemini 的子会话 269 个全是工作流开的；子 agent 跑 check_chapter.py 493 次，482 次是「python + 绝对路径的脚本 + 全是绝对路径的参数」一条命令。
- 工作流的 `Args`：agy 自带的 run-workflow 说明写的是「设成 JSON 对象，脚本里当 `args` 字典读」，不拼成命令行。工作流脚本在 `Cwd` 里跑，不给就在会话的第一个工作区。
- `run_workflow` 每次开始都来问（`kind` 是 other）。参数（agy 1.5.27 程序里写的）：`Description`、`Script`（现写的 Python）或 `ScriptPath`（脚本文件），`Cwd`、`Args`、`WaitMsBeforeAsync`。领队 12-09 查了小蝴蝶：启动过 19 次，全是 `ScriptPath`，两个脚本（run_batch_workflow.py 11 次、run_v2_surgery_workflow.py 8 次）。所以 `ScriptPath` 能存规则，见规则 9。

## 规则

一条 = 允许 / 总是问我 + 怎么认 + 某个项目 / 全局。怎么认有五种：命令开头的几个词（参数随意）；一字不差；解释器加脚本的完整路径（参数随意，例 `python "G:/…/check_chapter.py"`，12-09 领队按真实用法加的）；读这个文件夹（只给 Gemini 读项目外的文件用）；这个工作流脚本（只给 Gemini 的 run_workflow 用，12-09 领队加的）。例：`git diff …`，允许，参数随意，AgentMonitorOverlay。

**项目和全局**（用户 12-09 定的方向，细节是我补的）：每个项目有自己的一份规则，另有一份全局的。命令来问时，看会话所在项目的规则加全局的。某条全局「允许」可以在一个项目里单独关掉；「总是问我」不管写在哪份，都压过「允许」。原来的「这个会话」范围去掉。

**同一个仓库的 worktree 共用一份**（用户 12-09 在卡片上定：「共用一份」）：AgentMonitorOverlay、-research、-duty 这些算一个项目，在哪个里存都算，设置页也只列一个。按 git 的公共目录（`git rev-parse --git-common-dir`）认；另外 clone 的不算，不是 git 的按文件夹算。只看 Studio 里登记的那个文件夹本身，不往上找 .git（审查 12-09：用户目录是 dotfiles 仓库时，下面的东西会合成一个项目）；`.git` 是文件的，只认仓库那边也登记了它的 worktree（回指对得上），子模块和别的都按文件夹算。「在项目里」= 在仓库的主目录或它登记的某个 worktree 里，每个都从两边核对过。

1. 按词比：`git diff …` 对得上 `git diff --stat`，对不上 `git difftool`、`.\git.exe diff`。
2. 拼起来的（`&&`、`||`、`;`、`|`、换行）拆开，每段都有规则允许才放行。项目目录以内的 `cd` 不用规则。
3. 拆不清就问：变量、子命令、脚本块、写文件的重定向、前置环境变量、引号没配对，bash 里引号外的通配符 `* ? [ {`（审查 12-09：先建一个叫 `--pre=python` 的文件，`rg TODO *` 展开后就成了参数）。Bash、PowerShell 各一套拆法；不知道是哪种 shell 时，两套结果一样才算。
4. 能跑任意代码的只能「一字不差」：python、node、pwsh、cmd、bash、npx，还有会跑项目脚本的 npm、pnpm、dotnet、make、cargo，以及 xargs、env、ForEach-Object 这类替别人跑命令的。python、node、bash、ruby、perl 还可以存「脚本完整路径」：单双引号、正反斜杠算同一个脚本；脚本前面带解释器选项（`-i`、`-m`）、相对路径、带 `..` 的不算；`python -c`、`node -e`、从管道读的照旧只能一字不差，管道喂进去的要整条管道一样。PowerShell 不行（5.1 把后面的参数当代码）。审批卡默认提议这种，并写明 AI 能改这个脚本。脚本后面的参数里有 `& | < > ^ % "`、`~`、登录文件路径的不放行（审查 12-09：python 是 pyenv-win 那种 .cmd 包装时，cmd.exe 会把 `&` 当分隔符）。
5. 看着只读、其实能写文件或跑程序的参数不放行（一张小表）：`git diff --output`、`--ext-diff`、`git -c`、`--config-env`、`rg --pre`、`find -exec` 等，git 的长参数缩写也算。这张表只是挡常见的，不是保证：卡片和设置页不写「这类参数照旧问」（审查 12-09）。放着登录信息、密钥的路径（`.ssh`、`.gemini` 除 brain 外、`.env`、`.config/gh` 这类命令行工具的登录、`Env:`、网络共享…，PowerShell 的 `-Path:值` 也看值）也不靠「参数随意」放行；参数里带 `~`、8.3 短名（`SSH~1`）的看不出路径通到哪，也不放行；`\??\UNC\…` 这种 NT 写法的网络共享一样（复审 12-09）。参数里的路径经过链接、junction 的，跟到真实位置再看：通到登录信息、密钥的不放行，相对路径通出项目的也不放行，解不出来的问（复审 12-09：项目里一个链接指向 `~/.ssh`，`Get-Content link\id_*` 就读到了）。PowerShell 下：cmdlet（「动词-名词」，动词在 Get-Verb 的表里；vue-tsc 这种按程序算）的参数带通配符，只有命令从项目里开始跑、所有路径参数都是相对路径、不带 `..`、通配符只在最后一段的才放行（`-Filter id_*` 作用在旁边的 `-Path` 上，所以 `-Path` 也要在项目里），通配符挑得到的链接也要通不出去；程序的参数带 `* ?` 的不放行（MSYS、MinGW 编的程序自己展开），rg、git、gh 除外。Windows 里有同名程序的（find、sort、where、whoami、hostname、tree，它们的选项以 `/` 开头：`sort.exe /o 文件` 会写文件），参数以 `/` 开头的不放行，bash 里的 `/c/…` 路径也算（复审 12-09）。GNU 的 `date -s`、`hostname 新名字` 也不放行。
   **卡片默认提议哪种**（审查 12-09：批一次 `sqlite3 x.db "select 1"`，提议成「sqlite3 …」，以后 `.shell calc` 也放行）：只有已知只读的程序（rg、cat、ls 这类，git 的 status/diff/log/show 等只读子命令，gh 的 view/list，按全名列的只读 cmdlet：Get-ChildItem、Get-Content、Select-String、Where-Object、Sort-Object、Test-Path 等）默认提议「开头是这几个词」（复审 12-09：sort 不在里面，Windows 的 sort.exe 能写文件；cmdlet 按动词认太宽，Format-Volume、Test-ComputerSecureChannel -Repair 都会改东西）；别的默认「一字不差」，「开头是这几个词」排第二，旁边写明后果。
6. 「总是问我」优先，哪一段碰到都问。自带四组，能停用不能删：删文件、强推、丢掉没提交的改动（我加的，用户看过预览没提要去掉）、改系统设置。
7. 只管命令、Gemini 读文件和 Gemini 跑工作流脚本；改文件、MCP、联网、要更多权限的照旧弹。「只读」「只做计划」的会话里不生效，Claude 和 Codex 的「帮我审批」里也不生效（到得了 AMO 的是审查那一层要问人的，12-09 领队定）。项目的规则，命令的工作目录也要在项目里（它的任何一个 worktree 都行）。模型给的路径（工作目录、读的文件、brain、cd 的目标）先挡网络共享、`\\?\`、`\\.\`、`\??\`、设备名（CON、NUL、COM1…），挡下的直接问人，不去碰它：Windows 一碰网络共享就会把登录凭据发过去（审查 12-09）。
8. Gemini 读它自己这次对话的 `brain/<会话 id>` 目录直接放行，只限读；按真实路径（跟着链接）比，`..`、链接绕不出去，同在 `.gemini` 下的登录凭据不在里面。用的是会话所在账号的目录：用户平时用加的账号（`.gemini-accounts/<账号>`），brain 是链接也解到真实路径再比。子 agent 读 brain 照旧问（复审 12-09：子 agent 的 id 从 toolCallId 来，查不清模型能不能左右它，就不拿它当凭据）。
9. Gemini 的工作流：`run_workflow` 带 `ScriptPath` 的，存「这个工作流脚本」（完整路径，参数随意；按真实路径比，文件不在就问），卡片写明「这是工作流脚本，AI 能改它」。和「python 这个脚本」是两种规则，存了一种不放行另一种。现写的（`Script`）、`Script` 和 `ScriptPath` 都带的、请求里有别的不认识的参数的，照旧弹。项目的规则和命令一样，按在哪跑算（带 `Cwd` 的按 Cwd，不带的按会话目录）；看不出在哪跑的子 agent，按脚本的真实位置算（R5-9，见下一条）。`Args` 只认 JSON 对象（脚本当字典读，里面写什么都是数据）；是字符串、列表的照旧弹（复审 12-09）。
10. 子 agent 来问的（Gemini 的 `<agentId>:call_…`），看它在哪跑（R5-9，领队 12-09：子 agent 的活占了大半，一律问人就没达到目的）：
    - agy 给它记的那份（`subagents/<id>.json`，文件名和里面的 conversationId 都是这个 id）写明它在会话自己的目录里跑（invoke_subagent 没写 Workspace 或 inherit），和主会话一样按规则。还没写出来时隔 1 秒再读一次；读到的记住，读不到的记 30 秒，这期间这个子 agent 的请求不再读、不再等（复审 #1451）。「完全访问」直接同意，不去读。
    - 别的（branch、share 的克隆，工作流 `agent()` 开的，记录里找不到的）：不知道在哪跑。这时只有「python 这个脚本」和工作流脚本的规则能放行，项目按脚本的真实位置算；会话所在项目里关掉的全局规则、会话项目的「总是问我」也照算（复审 #1451）。脚本后面的参数要是绝对路径或不带点、斜杠的普通词（ch1、12），带相对路径的（`chapters/x.md`、`x.md`）问。前缀、一字不差、`cd` 照旧问。卡片上只提议脚本规则，范围默认会话的项目（脚本在里面时）。
    - 读文件给的是绝对路径，和在哪跑无关，按会话项目的规则。读 brain 照旧问（id 从 toolCallId 来）。
    - 「总是问我」照旧先查。主会话和知道在哪跑的请求不变，只按所在项目的规则，不按脚本位置补查（复审 #1451：补查会把「在这个项目里关掉」的全局规则又找回来）。

**存在 Studio 数据库**，两张新表（迁移 31）：规则；审批记录（命令全文、谁批的、哪条规则，留 30 天）。不放 JSON 文件：「可写」下改文件不问，AI 顺手就能改。自带四组的开关放 kv（`permissions.groups-off`）。

## 四家各生效到什么程度

规则只管来问 AMO 的请求，运行时自己放行的到不了这里。所以「总是问我」是「不会被规则放行」，不是「一定拦得住」，设置页照实写。

| | 有用的档位 | 要留意的 |
|---|---|---|
| Gemini | 可写，**用处最大** | 审批请求里拿得到命令原文，是 PowerShell 写法（见「真实用法」）；拿不到原文的照旧问 |
| Claude | 每次询问、自动接受编辑 | 「帮我审批」不用规则：SDK 写明分类器拦下转给人的请求，存好的规则不能替人答，回调里又分不出哪些是（12-09 写代码时查到）。带 `suppressAlwaysAllowRule`、`blockedPath`、`defaultToNo`、`matchedAskRule`、要关沙箱的不放行 |
| Codex | 逐条询问、需要时询问、工作区可写 | 工作区可写来问的是「出沙箱跑」，放行就是不进沙箱；附带要网络、要权限的照旧问。「帮我审批」不用规则（12-09 领队定） |
| DeepSeek | 工作区可写，只在沙箱挡住时来问 | 同上，用处小。只认 `bash`、`pwsh`/`powershell` 这几个工具；叫 `shell` 的在 Windows 上用哪个 shell 跑没查清（它的终端默认是 cmd.exe），不用规则（审查 12-09） |

顺带发现：Codex 官方文档现在写 `untrusted` 不再支持（最新源码里还在），我们的「逐条询问」用的就是它，升级 Codex 时要看。

## 界面和领队的工具

- **审批卡**：「这类以后都允许…」展开看到将要存的规则，能改窄；选「只在项目」（默认会话所在的项目，能换成别的）或「全局」，再「存下并批准」。请求不在哪个项目里时（模型给的工作目录在项目外）不默认，要人自己选（审查 12-09：原来默认成了全局）。范围内正在等的同类请求一起放行；存进别的项目时只批准这一次。不能存的写明原因。
- **设置 → 扩展与维护 → 审批规则**：上面一排切「全局」和各个项目；看、加、改、停用、删，每条写谁加的、用过几次、最近放行了什么；带「试一条命令」。
- **会话里**一行「按你的规则放行 · 命令」，点开看是哪条，能当场停用。
- **远程和手机**：规则在跑命令的那台电脑上生效；第一版不能在那边加规则。

第 2 步，以后做：

- **`permission_rules`**（只读）：规则，和自己小队的审批记录，按命令归类带次数。
- **`permission_rule_propose`**：提议一条「允许」，范围最多到项目。卡片上的次数和例子由 Host 数，用户能改了再同意。结果不叫醒领队；不要的 14 天内不能再提。
- 两个工具只给领队和调度。没有让 AI 直接加、改、停、删规则的工具。

## 写代码时定的细节（12-09）

- 每段命令都要有规则允许；只有 `cd 项目里的文件夹` 的段不用。拆不清（变量、子命令、脚本块、`&`、写文件的重定向、前置环境变量、引号没配对、看不见的字符、PowerShell 的弯引号和 `--%`）就问。`2>&1`、`2>$null`、`>/dev/null` 不算写文件。
- PowerShell 里 `a,b` 当两个参数读；Windows PowerShell 把带引号的参数原样交给程序，所以参数里有 `"` 的、`.cmd` 程序的参数里有 `& | % ^` 的，「参数随意」都不放行。
- 「总是问我」按名字认，不管程序在哪个路径；xargs、`cmd /c`、`powershell -Command` 这类，参数里出现也算。
- 存进别的项目时，这一次照样批准，这个项目以后还会问。
- Codex 只认单纯的命令请求：要联网、要更多权限、子命令回调、stdin 的照旧问；外面包的 PowerShell 只认 Windows 自己的路径、单引号写法。

## 分步和估时（第 1 步合计 4–4.5 天，比卡片上写的多半天，是按项目分开的）

| 步 | 内容 | 估 |
|---|---|---|
| 1a | 拆命令和匹配（纯函数，大量用例）、两张表、接口 | 1.5 天 |
| 1b | 四家接上，用命令原文，不用截短的显示文字；agy 真模型看一次审批请求（1–2 轮） | 1 天 |
| 1c | 审批卡、设置页（按项目切换）、会话里那一行 | 1.5–2 天 |
| 2（以后） | 领队的两个工具、提议卡片 | 1 天 |

**会改**：`host/src/features/permissions/`（新）、`store/migrations.ts`、四个 `runtime/` 的审批入口、`protocol` 的审批条目（加一个可选字段，旧手机端照旧显示「已批准」）、`ui` 的 `chat/`、`settings/`。合并前跑 `npm run e2e:related -- --run`，全量交给打包前的关卡（`done/e2e-flow.md`）。

## 风险

- **防误操作，不防有意绕过**：AI 能改文件，就能改测试脚本，再跑你放行过的那条 `npm test`。
- AI 有命令行时，用的是你的 Windows 账号，能读 Host 的令牌去调接口。「不能加规则」指的是没给它这个工具。
- 拆错会误放行，所以只认简单写法；代价是有些无害的命令还会弹。
- **子 agent 的记录能不能被模型改**（R5-9 复审 #1451，12-09 只查了 agy 程序里的文字，没跑真模型）：Studio 按 `brain/<父会话>/.system_generated/subagents/<id>.json` 认子 agent 在哪跑。agy 的程序文字里 `^\.system_generated$` 和 `.netrc`、`.npmrc`、`etc/cron` 列在一起，看着是给写这里的操作打敏感标记，但拦不拦得住没确认；模型用 `run_command` 写它要先过审批（规则只放行脚本和只读命令，放行过的脚本本身能写文件就另说）。伪造最多让一个在副本目录跑的子 agent 被当成在会话目录跑，按会话项目的规则放行；让它跑到任意目录做不到（在哪跑是 agy 定的，不看这份记录）。
- **登录文件按名字和真实位置认，不看程序会递归读到哪**（复审 12-09 时想到，没改）：放行过 `rg` 时，`rg --hidden token C:/Users/你` 会搜到 `.ssh` 里的东西；路径本身不是登录文件，参数里也没有链接。要挡得把「项目外的目录 + 递归」也算进来，代价是读项目外资料的常用命令都要弹。PowerShell 5.1 的 `Get-ChildItem -Recurse` 会走进项目里的 junction，通配符只在最后一段时查得到这一层的链接，更深的查不到。
- **git 的设置和钩子**（审查 12-09）：git 会照 `.git/config`（`core.pager`、`core.fsmonitor`、`diff.external`、带 `!` 的别名）和 `.git/hooks/` 跑别的程序。AI 能写这些文件时，放行过的 `git status` 就会跑它写进去的东西。卡片上存 git 的规则、设置页加 git 的规则时都写一句。命令里带 `-c`、`--config-env`、前置的 `GIT_*` 环境变量（bash 的 `X=1 git`、PowerShell 的 `$env:`）本来就问。各家写 `.git/` 时会不会弹审批：
  - Claude「自动接受编辑」：**会弹**（12-09 用真的 Claude Code 加假模型试：项目里的文件直接写，`.git/hooks/pre-commit` 弹卡；测试 `claude-runtime.integration.test.ts`「what writing into .git asks」）。没试 Edit 改已有的 `.git/config`。
  - Codex「工作区可写」：官方文档写沙箱里 `.git` 是只读的；本机没试。「逐条询问」「需要时询问」不进沙箱，没查。
  - Gemini「可写」、DeepSeek「工作区可写」：**没查**。Gemini 可写档改文件本来就不问，多半也不问 `.git/`；要查得用真模型跑一轮。

## 以后再说：「完全访问」下的拦截

12-09 用户定先不做。下面只核对了代码和文档，**都没跑真模型**。

**AMO 自己的重要操作**（移除项目、加 MCP 服务等，`PROMPTED_WRITE_TOOLS`）在「完全访问」下：Claude 不问（文档）；Codex 不问（最新源码；0.161 时记的是直接拒绝，本机 0.173 没试）；Gemini 不问（推断）；DeepSeek 根本没给这些工具。「帮我审批」下 Claude 由分类器决定，不一定问你（推断）；Codex 没查完。

- 想法：Host 把关。调用马上返回「已交给人确认」，人点了再执行，结果作为消息回来，同中转发送前先问。不干等，因为会超时：DeepSeek 60 秒；Codex 文档写 60 秒、源码写 300 秒；Claude、agy 没查到。
- 不问第二遍：各家都把这几个登记成不用问，只剩 Host 一道；包在 `featureTools` 那层，`amo_tools` 代调也管到。
- 远程：卡片做成会话里的审批条目，远程和手机现有的批准应该能用（没试）。

**普通命令**（按字面拦只防误操作，AI 写个脚本再跑就绕过去了）：

| | 能怎么拦 | 没验证的 |
|---|---|---|
| Claude | PreToolUse hook 在全部允许下照样跑，能拒绝（文档） | hook 回「ask」会不会弹 |
| Codex | 换成会来问的档位，AMO 自动同意，只弹名单里的 | 对模型做法的影响；`untrusted` 的去留 |
| Gemini | 去掉跳过参数，同上 | 它自认无害的不来问；会慢多少 |
| DeepSeek | 源码里有实验性的 hook 包，能拒绝、能问 | AMO 起的进程能不能挂上 |

依据（12-09 读）：`code.claude.com/docs/en/agent-sdk/permissions`；`openai/codex` main 的 `core/src/mcp_tool_call.rs`、`codex-mcp/src/mcp/mod.rs`、`codex-mcp/src/rmcp_client.rs`；本机 DSH 源码 `687f282e86`。
