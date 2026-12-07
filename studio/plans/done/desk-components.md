# 工作台组件：页面留着、快照直接给、AMO 托管工作台服务（R3-21）

> 状态：**做完**（2026-12-07，A、B、C、D 四批）。「第 4 步：组件」只画了形状，要做时另写方案。调度还要在工作台里改：desk-data 认 `AMO_SERVICE_PORT`、`AMO_SERVICE_TOKEN`，页面换用 `amo.data`、`amo.services`，`服务/README.md` 改成由 AMO 起停。2026-12-05 出的方案（R3-21），要用户定的 10 条（A1、B1–B3、C1–C4、D1、E1）当天都定了，写在「用户定的」；四批见最后的表。

需求来自工作台文件夹里的 `讨论/工作台组件与服务.md`（调度 12-04 写，用户批注 16–18），对应里面「建议的路线」的第 2、3、4 步。

第 1 步调度 12-05 做完了（不改 AMO）：`服务/desk-data/`（`server.mjs`，Node，不用第三方包）由调度用 `start.ps1` / `stop.ps1` 手动起停，约定在 `服务/README.md`：只听 `127.0.0.1`、只认本机 Host 头、除 `health` 外要口令；口令每次启动重新生成，和端口、pid 一起写进 `connect.json`（不进 git），页面 `amo.read` 读到它再带 `X-Desk-Token`（或 `?token=`）去取；回 CORS `*`；服务没开时页面退回 `amo.read`。实测拼一次数据 3.9 ms、取 `/board` 12 ms，推送（SSE `/events`）收得到。**没解决的**：切回工作台时 AMO 重建页面那一下，要第 2 步去掉。它的 `service.json` 是这里说明文件的第一个样例。

## 用户定的

- 12-05：第 2、3 步出方案，第 4 步只画形状，不细化；重点是第 2、3 步的接口和文件格式不要挡住第 4 步。（领队派活时转达）
- 12-05 A1：藏起来的工作台页面**不卸**，开过就一直留着，直到关掉测试功能；页面要省电听 `amo.on("visible")` 自己停轮询。
- 12-05 B1：快照**和 `_amo/` 下的文件一模一样**，按文件名分（`amo.data["tasks.json"].tasks`），沿用 `_amo/` 的对外接口规则（只加字段）。
- 12-05 B2：页面用 **`amo.data` 加 `amo.on("data")`** 接：第一行脚本就能同步读到，变了推变的那几份；和 `amo.on("files" | "amo")` 一个写法。
- 12-05 B3：页面自己的数据文件**先不预先给**：页面留着以后只在第一次打开时慢；数据多的交给服务（第 1 步 desk-data 取一次 12 ms），以后由 AMO 托管。
- 12-05 C1：服务进程**跟着 Host**：关 Studio 窗口服务照跑；人重启 Studio（Host）时一起停，再起要自动启动的。
- 12-05 C2：**每个服务只问一次**：第一次起要人批准，之后说明文件怎么改（包括命令）都不再问。用户知道代价：调度改一行命令就能在本机跑别的东西。
- 12-05 C3：服务的口令**AMO 托管时由 AMO 生成**：经环境变量 `AMO_SERVICE_TOKEN` 给服务（没有就照旧自己生成，手动起不受影响），经 `amo.services.list()` 给页面，受限页面拿不到；`connect.json` 照旧写。以后远程服务也是这个形状。
- 12-05 C4：AMO 托管的服务，日志**由 AMO 写到 Studio 数据目录**的 `logs/desk-services/<名字>.log`：不碰工作台文件夹，单个 2 MB 滚动，状态条里能看最近的。
- 12-05 D1：服务状态条**由 AMO 在工作台页头画**：「小队」旁边一个「服务 2/3」，点开是每个服务的状态、起停、批准、最近的日志、自动启动开关；挂了或等批准时按钮上标出来。页面写坏了也看得到；页面自己想画也能用 `amo.services`。
- 12-05 E1：受限页面读 `服务/*/connect.json` **现在不挡**：服务约定只做读和推送，要改工作台的事走 `amo.write`；页面都换到 `amo.services` 拿口令后，托管的服务可以不再写 `connect.json`。

## 现在的代码（核对过的）

| 事 | 在哪 | 现在怎样 |
|---|---|---|
| 工作台页面 | `ui/src/desk/view.tsx` → `DeskPage.tsx` → `DeskFrame.tsx` | `App.tsx` 的 `<main>` 只渲染当前视图（`def?.render(shown)`），切到任务页时 `DeskPage` 整个卸载，回来重建 iframe，`DeskFrame` 的 `load()` 再 `GET /api/desk/file?path=page.html`，拿到之前是空白：这就是「闪一下」 |
| 页面的桥 | `ui/src/desk/frame.ts` 的 `BRIDGE`（ES5 文本）和 `deskFrameDoc`（把 CSP、主题变量、桥插进 `<head>`，作为 `srcdoc`） | `amo.read / write / list / say / open / window.* / on(files, amo, window, message)`；每次 `amo.read` 是 iframe → postMessage → 外层 → HTTP → Host → 回来 |
| 页面调用的外层 | `ui/src/desk/frameCall.ts` 的 `deskCall`（R3-17） | 受限页面（`windows/shell.ts` 的 `restrictedWindow`）`write`、`say` 被拒 |
| `_amo/` 快照 | `host/src/features/desk/service.ts` 的 `writeSnapshot`（内容来自 `snapshot.ts` 的 `deskSnapshot` 和 `SquadKeeper.snapshot()`） | Host 内存里本来就算出 `projects.json`、`tasks.json`、`sessions.json`、`squads.json` 四份，变了 1.5 秒内写文件，只对内容变了的发 `desk.changed { paths: ["_amo/tasks.json", …] }`；页面收到 `amo.on("amo")`（不带内容），再自己 `amo.read` |
| 工作台窗口 | `ui/src/desk/windows/DeskWindowApp.tsx`（每个窗口是一个 BrowserWindow，自己连 Host、自己有 `StateSnapshot`） | 开窗口要等：连 Host → 设置 → `GET /api/desk` → 读 HTML，才有 iframe |
| 白板的做法 | `ui/src/whiteboard/frame.ts` | 页面先进 iframe，壳脚本收到 `board.data` 后设 `window.BOARD` 再调 `renderBoard(board)` |
| 起进程的现成写法 | `host/src/features/duty/service.ts` 的 `exec` | `spawn(command, { shell: true, windowsHide: true, env: withoutHostEnv(process.env) })`、`lowerAgentPriority(child.pid)`、Windows 上 `taskkill /T /F` 停整棵进程树 |
| Host 的寿命 | `app/src/main.ts` 的 `before-quit` | Host 常驻：关 Studio 不停 Host（测试除外）；重启 Host 由人点 |
| 盯文件夹 | `service.ts` 的 `startWatching` | 除了 `.git` 这类隐藏的、写到一半的、`_amo/`，文件夹里任何文件变了都发 `desk.changed`，5 秒后提交一次 |

## 第 2 步：页面留着，快照直接给

### 批 A：切走时工作台页面不卸载

做什么：
- 工作台视图第一次打开后一直挂着：`App.tsx` 在 `<main>` 里把它和当前视图并排渲染，不是当前视图时藏起来（`hidden`，不是卸载）。`ViewDef` 加一个可选的 `keep: true`，只有工作台用；关掉测试功能「工作台」、换工作台文件夹时卸掉。
- 藏起来时 iframe 照常跑（定时器、和本机服务的连接都在）；页面多一个事件 `amo.on("visible", (shown) => …)`，要省电的页面自己停轮询。
- 工作台窗口本来就不卸载（一个窗口一个页面），不用改。

做的时候定的（12-07）：
- 藏的办法不是 `hidden`（`display: none` 会让 iframe 的大小变成 0：页面收到一次 resize，滚动位置也可能丢），是原大小叠在当前页面后面，`visibility: hidden` 加 `content-visibility: hidden`（`shell.css` 的 `.main.kept`）：不画、点不到、Tab 到不了。
- 「离开工作台」的规则不变（`plans/done/desk-windows.md`）：切走时照旧告诉壳「页面走了」，页面开的没钉住的窗口一起关，`amo.window.send("page")` 报「工作台页面没开着」，虽然页面还在后面跑。
- 「小队」按钮和它的对话框只在工作台在前面时有：对话框盖着整个窗口，换页面时要跟着走。
- `page.html` 在藏着的时候改了：在后面就重新加载，加载完收到 `visible` 的 `false`。

改哪些包：`ui`（`App.tsx`、`shell/views.ts`、`desk/view.tsx`、`desk/DeskFrame.tsx`、`desk/frame.ts` 的桥加一个事件名）。

工作量：小，半天。

怎么验证：e2e `desk.spec.ts` 加一段：页面在 `window` 上记一个随机数，切到任务页再切回来，随机数还在、`page.html` 没有再读（数 Host 的请求）；截图不用（界面没变）。

要定的：
- **A1 藏起来的页面要不要过一阵卸掉**：用户 12-05 定了**不卸**（见「用户定的」）。没选的另一种是藏起来 10 分钟后卸掉。

### 批 B：开页面、开窗口时把快照直接给进去

做什么：
- Host 加 `GET /api/desk/snapshot`：回 `writeSnapshot` 算的那四份（就是现在 `_amo/` 下的文件内容，按文件名分），从内存拿，不读盘。`writeSnapshot` 拆出一个 `snapshotFiles()` 共用。
- 界面（主窗口和每个工作台窗口各一份）有一个快照的缓存：第一次用时取一次，之后跟着 `desk.changed` 里 `_amo/` 的路径只取变了的那几份。
- `deskFrameDoc` 生成 `srcdoc` 时把当时的快照写进桥（`amo.data`，页面第一行脚本就能同步读到，不用等消息），所以**第一帧就有数据**；之后变了推 `amo.on("data", (changed) => …)`，`changed` 是变了的那几份（整份替换，不做 JSON 补丁），同时 `amo.data` 已经是新的。
- 现在的 `amo.on("amo")` 照旧发（老页面不用改）；`_amo/*.json` 文件照旧写（主控和别的程序读文件）。
- 告诉调度：`seed.ts` 的 AGENTS.md 那一节加一行「页面用 `amo.data` 不用读 `_amo/`」（已有工作台的 AGENTS.md 不会被改写，要调度自己补）。
- 做的时候定的（12-07）：缓存就在 `DeskFrame` 里（`ui/src/desk/data.ts` 的 `DeskPageData`，每个框一份）：A 批以后工作台页面的框一直在，不用再单放一份。`_amo/` 变了先更新 `amo.data`、发 `data`，再发 `amo`，所以在 `amo` 里用 `amo.data` 画也是新的。快照取不到时页面照样打开，`amo.data` 是空的。
- R3-17 受限的页面：它本来就能 `amo.read("_amo/…")`，所以快照**一样给**，不多放开什么。

改哪些包：`host`（`features/desk/service.ts`、`routes.ts`、`seed.ts`）、`protocol`（`api.ts` 加路由的类型）、`ui`（`desk/frame.ts`、`DeskFrame.tsx`、新的 `desk/snapshot.ts` 缓存、`windows/DeskWindowApp.tsx` 开窗口时和读 HTML 一起取快照）。

工作量：中，一天。动了 protocol，合并前跑全量 e2e。

怎么验证：单测 `frame.test.ts`（桥在 vm 里跑：`amo.data` 第一行就有、`data` 事件替换）、`desk.test.ts`（`/api/desk/snapshot` 和 `_amo/` 文件内容一样）；e2e `desk.spec.ts`：页面第一次画时就用 `amo.data` 画出任务数，建一个任务后 `data` 事件到、数字变；`desk-windows.spec.ts`：窗口里的页面也有。

要定的：
- **B1 快照的形状**：用户 12-05 定了**和 `_amo/` 的文件一模一样**（见「用户定的」；格式规则照 `plans/desk-squads.md`「对外接口」）。没选的另一种是合成一个新对象（`amo.data.tasks`…）。
- **B2 页面怎么接**：用户 12-05 定了 **`amo.data` + `amo.on("data")`**（见「用户定的」）。没选的另一种是照白板先设 `window.DESK` 再调 `renderDesk(data)`。
- **B3 页面自己的文件要不要也预先给**：用户 12-05 定了**先不做**（见「用户定的」）。没选的另一种是页面在 `<head>` 里声明要预读的文件（总共不超过 2 MB），AMO 和快照一起塞进 `srcdoc`。

## 第 3 步：AMO 托管工作台服务

### 说明文件 `服务/<名字>/service.json`

照 desk-data 的样例定，加几项给托管和第 4 步用的（带 * 的是新加的）：

```json
{
  "schema": 1,
  "name": "desk-data",
  "title": "工作台数据服务",
  "brief": "把看板要的数据拼好放在内存里，页面一次取走，文件一变就推过去",
  "command": "node server.mjs",
  "cwd": ".",
  "port": 47810,
  "health": "/health",
  "autostart": false,
  "restart": "on-failure",
  "connect": "connect.json",
  "log": "desk-data.log"
}
```

- `schema`*：格式的版本，现在是 1；不认识的版本 AMO 不起，状态写「说明文件的格式太新，更新 AMO」。
- `name`：只能小写字母、数字、`-`，和文件夹名一样（不一样时 AMO 报错不起），是 `amo.services.*` 里用的 id。
- `command`、`cwd`：`cwd` 只能在这个服务的文件夹里（出不去）。命令照 `shell: true` 跑。
- `port`：服务听的本机端口。AMO 起它时把端口放进环境变量 `AMO_SERVICE_PORT`（desk-data 现在认的是自己的 `DESK_DATA_PORT`，要加一行也认这个），并在起之前查端口有没有被占：被占时不起，状态写「端口 47810 被别的程序占着」——**手动起的那份还在跑也算被占**，状态写明「已经有一份在跑（可能是手动起的）」，让人先停掉它，AMO 不去杀不是自己起的进程。
- `health`：HTTP 路径，AMO 每 10 秒 `GET http://127.0.0.1:<port><health>`，回 2xx 算活着；不写就只看进程在不在。
- `autostart`：Host 起来时（或工作台打开、换文件夹后）跟着起。
- `restart`*：`on-failure`（默认，进程退出码不是 0 或健康检查连续 3 次不过时重启）/ `never`。连着重启有退避（1、5、30 秒，之后每 5 分钟一次），10 分钟内挂 5 次就停下、状态写「挂得太多，停了」，等人点。
- `connect`：服务自己写的连接文件（desk-data：名字、端口、口令、pid、开始时间）。AMO 停服务时在 Windows 上是 `taskkill /F`，服务的 `SIGTERM` 处理跑不到、删不掉它，所以 **AMO 停完后替它删掉这个文件**（只删说明里写的这一个，必须在服务的文件夹里）。口令怎么给见要定的 C3。
- `log`：AMO 托管时不用，日志由 AMO 写（见下面「日志」和 C4）；手动起（`start.ps1`）时照旧。
- 留给第 4 步、现在不认的字段（`version`、`source`、`remote`、`ops`）AMO 读到时忽略，不报错。

### 批 C：Host 里的托管

做什么：
- 新的 `host/src/features/desk/services.ts`（`ServiceKeeper`，`DeskFeature` 持有，和 `SquadKeeper` 一样）：
  - 找：只扫工作台文件夹里的 `服务/*/service.json`，文件变了（`desk.changed` 里有它）重读；别的地方的说明文件一概不认。
  - 起、停：照值守的 `exec` 写法（`withoutHostEnv`、低优先级、`windowsHide`、Windows 上 `taskkill /T /F` 停整棵树）；进程跟着 Host：Host 退出时全停，Host 起来时起 `autostart` 的。关掉测试功能、换工作台文件夹时全停。Host 被强杀时服务会留下来占着端口：AMO 把自己起的进程号和开始时间记在 KV 里，下次启动两样都对得上才停掉它（12-07 开工时补的）。
  - 守：健康检查、按 `restart` 重启和退避，状态 `stopped / starting / running / unhealthy / crashed / blocked`（`blocked` = 等人批准、端口被占、格式太新），每次变了发一个 Host 事件 `desk.services`（带全部服务的状态，个数少；不带口令：事件会存进数据库）。
  - 日志：AMO 把服务的 stdout、stderr 写到**数据目录**的 `logs/desk-services/<名字>.log`（滚动，单个 2 MB、留 2 份），不写进工作台文件夹。
- 批准：第一次起某个服务（不管是人点的、页面点的还是 `autostart`）要人批准，批准记在 Host 的 KV 里（`desk:service-ok:<名字>`，按名字记，用户 12-05 定的 C2：每个服务只问一次），**不在工作台文件夹里**（调度能写那里）。之后说明文件改了也不再问；批准框和状态条的详情里照样列出现在的命令和目录，人想看能看到。服务改名算新服务，要再批准。批准同时记下是在哪个工作台文件夹里给的（12-07 开工时补的）：工作台搬家照旧算数，改用另一个已有的工作台时，那里面同名的服务是别的代码，要再批准。`autostart` 碰到没批准的：不起，状态 `blocked`「等你批准」。
- 接口：`GET /api/desk/services`、`POST /api/desk/services/:name/start | stop | restart`、`POST /api/desk/services/:name/approve`（只从 AMO 自己的界面调，页面调不到：页面的 `deskCall` 没有这一项）、`GET /api/desk/services/:name/log?tail=200`。
- 调度：工具不加（先只用提示词，和 `plans/desk.md` 一样），AGENTS.md 那一节写清说明文件的格式、日志在哪看（日志路径在 `GET /api/desk/services` 里，调度读不到数据目录时让人看）。第 1 步的 `start.ps1` / `stop.ps1` 留着给没有托管的时候用；托管上线后由调度把 `服务/README.md` 改成「AMO 起停，脚本只在排查时用」，desk-data 加认 `AMO_SERVICE_PORT`、`AMO_SERVICE_TOKEN` 两行（这是工作台里的改动，归调度，不在这几批里）。

改哪些包：`host`（新 `features/desk/services.ts`、`service.ts`、`routes.ts`、`seed.ts`）、`protocol`（`desk.ts` 的 `DeskService` 类型、`api.ts` 的路由和事件）。

工作量：大，两天。动了 protocol，合并前跑全量 e2e。

怎么验证：单测 `services.test.ts` 用一个临时工作台和一个几行的 `node` 服务：只认 `服务/*/service.json`、名字不对或 `cwd` 出去的拒绝、没批准不起（`autostart` 也不起）、批准后能起、改了命令不再问（C2）、改名要再批准、健康检查不过重启、挂太多停下、端口被占 `blocked`（另起一个占着端口的进程，当作手动起的那份）、停了之后 `connect` 文件被删、`AMO_SERVICE_PORT` / `AMO_SERVICE_TOKEN` 传到了、关测试功能全停、日志在数据目录。

要定的：
- **C1 服务跟着谁**：用户 12-05 定了**跟着 Host**（见「用户定的」）。没选的另一种是服务脱离出去跑、Host 重启不打断。
- **C2 批准的粒度**。
  - 用户 12-05 定了**每个服务只问一次**（见「用户定的」）。没选的是推荐的那种：命令、目录、端口改了再问。
- **C3 口令由谁生成、怎么给页面**：用户 12-05 定了 **AMO 托管时由 AMO 生成**（见「用户定的」）：每次起服务生成一个，经环境变量 `AMO_SERVICE_TOKEN` 给服务（服务有它就用它，没有就照旧自己生成，手动起不受影响），经 `amo.services.list()` 的 `token` 给页面——**受限页面（R3-17）拿不到 `token`**。`connect.json` 照旧写（手动起、老页面还用它）。理由：口令归 AMO 管，第 4 步远程时页面本来就拿不到对方的口令，现在就是同一个形状；受限页面也不能再靠它连服务（`amo.read` 还读得到 `connect.json`，要全挡见 E1）。没选的另一种是照第 1 步，服务自己生成、页面读 `connect.json`。
- **C4 日志放哪**：用户 12-05 定了 **AMO 写到 Studio 数据目录**的 `logs/desk-services/<名字>.log`（见「用户定的」）。没选的另一种是还放在服务的文件夹里、Host 盯文件夹时跳过 `*.log`。

### 批 D：页面接口、状态条、批准对话框

做什么：
- 桥加 `amo.services`：`list()` → `[{ name, title, brief, state, port, url, token?, where, from, error? }]`（`url` = `http://127.0.0.1:<port>`；`token` 见 C3；`where`、`from` 见第 4 步）、`start(name)`、`stop(name)`、`amo.on("services", (list) => …)`。**页面连服务用这里给的 `url` 和 `token`，不要自己写死端口、不读 `connect.json`**；在没有 `amo.services` 的 AMO（老版本）里退回第 1 步的做法。服务没在跑时页面照旧退回 `amo.read`（`服务/README.md` 的约定不变）。
- `deskCall` 加这几个 op；受限页面（R3-17）只能 `list` 和听事件，`start`、`stop` 被拒（和 `write` 一样：在本机跑代码）。
- 页面调 `start` 而服务没批准：AMO 在**外层**弹批准框（不在 iframe 里，页面碰不到），写明服务名、命令、目录、端口，「允许并启动 / 不允许」；不允许时 `start` 报错「你没有允许启动…」。框出来 0.6 秒后「允许并启动」才能点（页面能在人正要点页面时把框弹出来）；一次只问一个；工作台页面在后面时不弹，直接报错。
- 状态条：工作台页头（`DeskPage.tsx` 的 `desk-head`，`SquadsButton` 旁边）一个「服务 2/3」按钮（没有服务时不显示），点开列出每个服务：状态（✓ 运行中 / ◐ 启动中 / ! 挂了 / ○ 停着，带文字）、起停、批准、看最近的日志、自动启动开关（改的是说明文件里的 `autostart`，经 `PUT /api/desk/file`）。有挂了或等批准的时按钮上标出来。页面自己想画也能用 `amo.services` 画。
- 工作台窗口里的页面一样能用接口；状态条只在工作台页头上。

改哪些包：`ui`（`desk/frame.ts`、`frameCall.ts`、`DeskFrame.tsx`、新的 `desk/ServicesPanel.tsx` 和批准框、`desk.css`）。

工作量：中，一天到一天半。

怎么验证：单测 `frameCall.test.ts`（受限页面 `start`、`stop` 被拒、`list` 可以）、`frame.test.ts`（桥）；e2e 新的 `desk-services.spec.ts`：临时工作台里放一个几行的 node 服务 → 页面 `start` → 外层批准框 → 允许 → 页面收到 `services` 事件、`fetch(url + "/health")` 通 → 停 → 改了命令再起不再问；状态条浅色、深色截图。

要定的：
- **D1 状态条放哪**：用户 12-05 定了 **AMO 的工作台页头画**（见「用户定的」）。没选的另一种是只给接口、状态条由调度写进 `page.html`。

### 风险

- **本机服务对所有页面敞开**：iframe 的 CSP 允许连 `127.0.0.1` 的任何端口，受限页面（R3-17）也能直接连服务；只要它能 `amo.read` 到 `connect.json`，就有口令。desk-data 现在只答 `GET`（只读），所以眼下没事；但服务**不能靠口令文件挡写操作**。方案：AGENTS.md 和 `服务/README.md` 写明「服务只做读和推送；要改工作台的事走 `amo.write`」；C3 定了 AMO 给口令，受限页面从 `amo.services` 拿不到口令；要连 `connect.json` 也挡住见 E1。
- 服务是在本机跑调度写的代码：批准框必须写清命令和目录，批准记在工作台文件夹外。批准按名字只问一次（C2），之后调度改了命令不会再问人，这是用户知道并接受的；状态条的详情里一直列出当前的命令，第 4 步装别人的组件时另外定（升级换了命令要不要再问）。
- 跑重的服务会让桌面卡：照值守降低优先级；健康检查每 10 秒一次，量很小。

## 第 4 步：组件（只画形状）

组件 = 界面（一个或几个 HTML）+ 服务（零个或几个）+ 说明（`component.json` 和给人看的 README）。三种用法：

| 用法 | 界面从哪来 | 服务在哪跑 | 页面怎么连服务 | 信任和权限 |
|---|---|---|---|---|
| 本机 | 自己工作台里 | 本机，AMO 托管（第 3 步） | `amo.services.list()` 给的 `url`（本机端口） | 第一次起要人批准（第 3 步） |
| 装别人的 | 从 AMO 服务器下载，装进工作台的 `组件/<名字>/` | 本机，AMO 托管 | 同上 | 装的时候看来源、版本，人批准；升级换了命令再批准 |
| 远程（例：打包机） | 本机工作台里，或服务器给 | 别的机器上，那台的 AMO 托管 | `amo.services.list()` 给的 `url`：**AMO 在本机开的转发地址**，经 AMO 服务器转到那台机器 | 登录用平台账号（架构约束第 7 条）；谁能点「打包」由**服务所在的那台机器**按账号判断 |

为了第 2、3 步不挡住它，现在就定下来的几条：
1. **页面只认 `amo.services` 给的地址和口令**，不写死端口、不读 `connect.json`（D 批的接口和 AGENTS.md 都这么写）。以后远程服务的 `url` 是 Host 在本机开的转发地址、`token` 是 AMO 给这个页面的，页面代码不用改；服务的接口照第 1 步的约定（`/health` 不要口令，其余带 `X-Desk-Token` 或 `?token=`），转发也照这个转。
2. **`amo.services` 的形状本地、远程共用**：列表里每项留 `where`（`local` / `remote`）和 `from`（装自哪里）两个字段，现在总是 `local` 和空；`start`、`stop` 对远程服务以后改成「问那台机器」，没权限就报错。
3. **说明文件不能给自己授信**：说明里写的东西只描述服务，批准、信任、权限都记在 AMO 自己的数据里（第 3 步的 KV），远程的权限在服务所在的机器上。`service.json` 留着 `schema`，以后加 `version`、`source`、`remote`、`ops`（远程能调哪些操作、各要什么权限）只加字段。
4. **页面拿不到人的 AMO**：远程组件的页面一样跑在沙箱 iframe 里，只能用 `amo.*`；转发只转到声明过的服务，不转 Host 的接口。
5. **转发走现有的设备通道**：远程会话已经有 A、B 两台经团队服务器的设备通道（`host/src/features/remote/link.ts` 的 `DeviceLink`，中转按 `kind` 转发帧），远程服务的请求可以作为一种新的帧走它，中转服务大概不用改（只核对过远程会话那一套，转发 HTTP 的细节没设计）。
6. 「通过 AMO 服务器的网址来用」（不装 AMO，直接浏览器打开）是另一条路：服务器要能出页面、做登录，属于中转服务的活，和这里的接口无关，到时候单独谈。

第 4 步以后谈的：组件的打包格式和签名、服务器上怎么上架和分发、远程权限的模型（用打包机流程当第一个例子，见讨论文档「要和用户谈的」第 3 条）、团队共享工作台（`plans/later/desk-team.md`）。

### 要定的

- **E1 受限页面能不能读 `connect.json` 这类口令文件**：用户 12-05 定了**现在不改**（见「用户定的」）。没选的另一种是现在就让受限页面读不到 `服务/*/connect.json`。

## 分批和顺序

| 批 | 做什么 | 包 | 工作量 | 动 protocol |
|---|---|---|---|---|
| A | 切走时页面不卸载 | ui | 半天 | 否 |
| B | 快照直接给（`amo.data`） | host、protocol、ui | 一天 | 是 |
| C | Host 托管服务（说明文件、起停、守护、批准、日志） | host、protocol | 两天 | 是 |
| D | `amo.services`、状态条、批准框 | ui | 一天到一天半 | 否 |

A、B 可以一起做（第 2 步），C、D 一起做（第 3 步）；A 最先，单独就能去掉「闪一下」。每批做完写 CHANGELOG「下一版」、改 `plans/desk.md` 和 nav 的 `studio.desk`、`studio.deskWindows`。
