# 工作台窗口（desk windows）：页面和主控开独立窗口，能拖出 AMO、能钉住、重启后恢复（2026-12-03）

> 状态：**做完**（R3-6，2026-12-03）：第 0 批（`DeskFrame`、`PopThread` 抽出来）、第 1 批（框架 + 页面开 HTML 窗口 + 重启恢复）、第 2 批（主控对话改窗口 + 会话窗口）、第 3 批（传话 + 工具组 `window`）都已合。还在测试功能「工作台」后面；用稳了再拿出来。原型 `studio/out/desk-windows/windows.html`。需求和已定的事在工作台的 `讨论/工作台窗口.md`；工作台本身见 `plans/desk.md`，小队见 `plans/desk-squads.md`。

## 用户定的（12-03，批注 11–13，转自 `讨论/工作台窗口.md`）

- 框架对：工作台页面（`page.html` 的脚本）能开**独立窗口**，窗口里放工作台的 HTML（同样的沙箱、同样的 `amo.*`）或某个会话的对话；开、管、关、窗口之间传话、位置大小按 id 记住。
- **主控（调度、领队）也能直接弹窗口**给用户，用 MCP 工具（12-03 第二轮改成通用的工具组，见下）。
- **主控对话（Ctrl J）改用这套**，能拖出 AMO。
- **pin、top 不是每个窗口都显示**：开窗口的一方按用途决定这个窗口有没有这两个开关、默认值是什么。
- **AMO 重启后，钉住的窗口要恢复。**

12-03 看了方案和原型后（批注 1–4）：

- **复用由调用的一方决定，和钉不钉无关**（「这个根据实际使用情况来，调用的 ai 应该知道是复用还是开新的」）：同一个 id 就是复用那个窗口，换个 id 就是开新的。AMO 不替它按「没钉住的只留一个」去复用。
- **没写就不钉、不置顶**（「没写，默认不钉不指定」）：`pin`、`top` 不写都是关，不按种类、不按谁开的分别给默认值。
- **窗口是通用功能，HTML 不限在工作台里**（「窗口是个通用功能，应该没有限制」）：本机任何地方的 HTML 都能开。
- **脉络的会话弹窗只借思路，不并进来。**
- 没批注的几条照建议：没钉住的点回 AMO 才收、切到别的程序不收；置顶的 AMO 最小化时留着、收进托盘时一起藏；主控弹的不抢焦点；顺序 0 → 1 → 2 → 3。

12-03 第二轮（批注 5–6）：

- **窗口的 MCP 工具放进一个工具组**（「放一个工具组吧」）：组 `window`「窗口」，`window_open` / `window_close` / `window_list`，任何会话加载了就能用；不再给领队单加一个能力。**谁都不默认带**，调度、领队也是要用时 `amo_tools` 加载（批注 7：「平时的问题弹窗已经足够」）。
- **开关显不显示也由开窗口的地方决定，AMO 不给默认、不替它补**。用户说的原因：「当工作台的一些工作稳定下来之后要有通用流程，就用接口写成代码。而这些弹窗是服务于这个的，这样就不用处理工作台有任何需求还要重新改 amo」。所以这一层只给机制，不带用途上的规矩：`controls` 没写 = 一个开关都不显示（只有 ×），`pin`、`top` 没写 = 关。

## 名词

- **工作台窗口**：本方案的独立窗口（Electron 的 `BrowserWindow`），和会话弹窗、画布小窗一样能拖出 AMO、拖到别的屏幕。
- **pin（钉住）**：留着。点回 AMO 不收起、页面关了不跟着关、AMO 重启后恢复。和复用无关（复用看 id）。
- **top（置顶）**：盖在所有程序上面（画布小窗的「置顶」），AMO 最小化时也留着。
- **开窗口的一方（opener）**：工作台页面 `page`、另一个工作台窗口、某个会话（加载了 `window` 组的，比如调度、领队）、AMO 自己（主控对话）。

## 窗口种类和头上的开关

| 种类 | 谁开 | 头上（从左到右） | pin 默认 | top 默认 |
|---|---|---|---|---|
| **HTML** | 页面、窗口（`amo.window.open`） | 标题 · 开窗口的一方写了的开关 · × | 没写 = 关 | 没写 = 关 |
| **HTML（会话弹的）** | 任何加载了 `window` 组的会话（`window_open`） | 来源标记（弹它的会话名）· 标题 · 写了的开关 · × | 没写 = 关 | 没写 = 关 |
| **会话** | 页面、窗口、会话 | 会话名 · 状态 · 「任务页」 · 写了的开关 · × | 没写 = 关 | 没写 = 关 |
| **主控对话**（id `_lead`） | Ctrl J、「主控」按钮 | 「主控」标记 · 会话名 ▾ · 状态 · 「任务页」 · 钉住 · 置顶 · × | 记住上次 | 记住上次 |

- **AMO 只给机制，用法由开窗口的地方定**（用户 12-03）：`pin`、`top` 没写都是关；`controls`（`["pin", "top"]` 的子集）没写 = 都不显示。AMO 不按窗口种类、谁开的另给默认值，也不替它补开关。
- 唯一不让开窗口的一方改的：**× 总在**。置顶的窗口没给置顶开关，人照样能 × 掉。
- 主控对话（`_lead`）是 AMO 自己开的，所以由 AMO 定：钉住、置顶两个开关都显示。
- 头可以拖动窗口，四边改大小；不能最大化、不能全屏（画布小窗那样）。没有系统标题栏（AMO 的样式）。

## 页面的接口：`amo.window.*`

页面 `page.html` 和 HTML 窗口里的页面用的是同一个 `amo`（`frame.ts` 的 `BRIDGE` 加一节）。会话窗口里没有页面，没有 `amo`。

```js
// 开：同一个 id 已经开着 → 就用那个窗口（内容换成这次给的、拿到前面），不开第二个；换个 id = 开新的。复用还是新开由调用的一方定，和 pin 无关
amo.window.open({
  id: "report",                 // [A-Za-z0-9_.-]{1,60}，下划线开头的留给 AMO（_lead）；不写 = path 或 "session:<id>"
  path: "views/report.html",    // .html / .htm：相对路径从工作台文件夹算，也可以是本机任何地方的绝对路径；和 page.html 一样的沙箱和 amo
  // session: "s-…",            // 或者某个会话的对话（二选一）
  title: "周报",                 // 不写 = 页面的 <title> / 会话名
  width: 520, height: 640,       // 只在这个 id 第一次开时用；之后按 id 记住的大小和位置
  pin: true, top: false,         // 开的时候的值；没写都是 false
  controls: ["pin"],             // 头上显示哪些开关；没写 = 都不显示（只有 ×）
  args: { week: 49 }            // 给窗口里页面的参数（amo.window.self().args），JSON，64 KB 以内
}) // → Promise<{ id, reused: boolean }>

amo.window.close(id?)            // 不写 id = 关自己（在窗口里）
amo.window.focus(id)
amo.window.update(id?, { title, pin, top, controls, path, session, args })
amo.window.list()                // → [{ id, kind: "html"|"session", path?, session?, title, pin, top, opener }]
amo.window.self()                // → { id, args, pin, top }；页面里是 { id: "page" }
amo.window.send(id, data)        // 发给另一个窗口；id "page" = 工作台页面。data 是 JSON，256 KB 以内

amo.on("message", function (m) { /* m = { from: "report", data } */ })
amo.on("window", function (e) { /* e = { type: "opened"|"closed"|"changed", id, pin, top } —— 人点了钉住、关了窗口都会收到 */ })
```

- 位置不开放（没有 `x`、`y`）：AMO 自己放，第一次在 AMO 右侧（会话弹窗那套 `placeRound` 的规则），之后按 id 记住；屏幕拔掉了拉回来（`keptOnScreen`）。
- 页面没开（人在别的页面）时 `send("page", …)` 失败：「工作台页面没开着」。状态要留住的照旧写文件、`amo.on("files")` 同步（共享工作台以后也走这条）。
- 窗口里的 HTML 文件被改了，那个窗口自己重载（和 `page.html` 一样）；`_amo/` 变了收到 `amo` 事件。

## 会话的接口：工具组 `window`

| 工具 | 参数 | 说明 |
|---|---|---|
| `window_open` | `id?`、`path?` / `session?`、`title?`、`width?`、`height?`、`pin?`、`top?`、`controls?`、`args?`、`focus?` | 和 `amo.window.open` 一样；`path` 可以是本机任何地方的 HTML（相对路径从调用的会话所在项目的文件夹算，和 `view_open` 一样）。返回 `{ id, opened: true }`，或「AMO 界面没开着，窗口没弹出来」 |
| `window_close` | `id` | 关一个（`_lead` 除外） |
| `window_list` | — | 开着的窗口，和 `amo.window.list()` 一样 |

- 工具组（用户 12-03）：`mcp/groups.ts` 的 `TOOL_GROUPS` 加 `{ id: "window", name: "窗口", brief: "给人弹独立窗口：HTML 或会话的对话，能钉住、置顶" }`。不进 `ALWAYS_GROUPS`（不占每个会话的工具表，12-01 批注 8 的担心）；**谁都不默认列着**，调度、领队也一样（用户 12-03 批注 7：「调度和领队也可以不带，平时的问题弹窗已经足够。都可以 amo_tools 加载」），要用时 `amo_tools` 加载。三个都进 `AUTO_APPROVED_WRITE_TOOLS`，不用人同意（和 `view_open` 一样，只是把东西摆到人面前）。不动 `DESK_CAPABILITIES`。
- 测试功能「工作台」关着时，三个工具回「测试功能「工作台」没开」：窗口这层第一版和工作台一起放在测试功能后面，回滚方便（12-02「做成测试功能、不要过度耦合」）；用稳了再拿出来。
- 不抢焦点：会话弹的窗口出现在最前面，但键盘还在人正打字的地方（`showInactive`）；`focus: true` 才抢。头上标出是哪个会话弹的。
- 怎么送到：Host 发事件 `{ type: "desk.window", request, op, spec, by }`；主窗口的界面听到（像 `viewpack.open`，60 秒前的不管）交给壳开窗口，开好后 `POST /api/desk/windows/ack` 回执。工具等回执最多 3 秒，没等到就报上面那句，主控知道人没看到。
- 主控用的说明写进工作台 `AGENTS.md` 的最后一节（`seed.ts`，已有的文件不覆盖：Host 在主控下一次开会话时的角色卡里提一句，或人让主控自己补）。

## 规则：复用、收起、托盘、重启

- **同一个 id 只有一个窗口**。
- **复用看 id，由调用的一方定**（用户 12-03）：同一个 id 再开 = 那个窗口换成这次的内容、拿到前面（钉住的也一样，钉住只管留不留）；换个 id = 开新的。想「一直用同一个窗口显示不同的东西」就用同一个 id；想并排看就给不同的 id。
- **没钉住的点回 AMO 就收起**：焦点到了 AMO 的主窗口或别的 AMO 窗口时收；切到别的程序（对照着看）不收。
- **页面关了**（人离开工作台页面、`page.html` 重载）：页面开的没钉住的窗口一起关；钉住的留着，里面的 HTML 照常跑。
- **置顶关**：窗口归 AMO 主窗口所有（`parent`）：在 AMO 上面、不盖别的程序、跟着 AMO 最小化。**置顶开**：不归它所有（`setParentWindow(null)`）+ `setAlwaysOnTop(true, "floating")`，AMO 最小化时也留着。开关一点就切。
- **AMO 收进托盘**（主窗口 ×）：所有工作台窗口藏起来（不关），主窗口出来时一起出来。**AMO 退出**：先记下钉住的，再关。
- **重启后恢复**：壳在 Studio 数据目录写 `desk-windows.json`（不在程序文件夹里）：`{ version: 1, bounds: { [id]: Rect }, open: [spec…] }`，`open` 只记钉住的；`bounds` 最多记 200 个 id，最久没开的先丢。主窗口的界面连上 Host、工作台开着、有主控任务时调一次 `restore()`，壳按记录重开（不抢焦点）。文件不在了、会话归档了：窗口照开，里面写「这个文件不在了」「这个会话归档了」，人 × 掉就从记录里删。
- **测试功能「工作台」关了**：工作台窗口全关，`desk-windows.json` 留着，再开时恢复。**工作台搬家**：路径是相对文件夹的，搬完照常；搬的时候窗口里的读写会失败一下，搬完收到 `files` 事件自己重读。
- 窗口个数：页面和主控开的加起来最多 12 个；同一个开窗口的一方 10 秒内最多开 5 次，多了拒绝（「窗口开得太多了」）。

写第 1 批时定的（方案没写到，照「AMO 只给机制」来）：
- 同一个 id 再开：路径、标题、`args` 换成这次给的（没写标题就用页面的 `<title>`）；`pin`、`top`、`controls` 只在这次写了时才换，没写就留着窗口现在的样子（人钉住的不会因为页面换内容被取消）。
- 「10 秒内最多 5 次」只数新开的窗口；同一个 id 换内容不算。
- 「点回 AMO 收起」：焦点到了 AMO 主窗口或别的 AMO 窗口（查看器、Focus 等）时收；到了另一个工作台窗口不收（一个窗口可能开了下一个）。收起 = 关掉（主控对话 `_lead` 第 2 批另说）。
- 工作台文件夹外的 HTML：Host 不盯它，窗口拿到焦点时再看一眼（带 mtime，没变不传内容），变了就重载。

写第 2 批时定的：
- 会话窗口没写 id 时叫 `session-<会话 id>`（方案写的 `session:<id>` 里的冒号不在 id 允许的字符里）。
- 主控对话 `_lead`：没钉住时点回 AMO 是**藏起来**（不关，Ctrl J 马上回来，对话停在原处）；Ctrl J、Esc（没钉住时）、× 是关掉，钉住的也一样（人自己收的，下次启动不再恢复）。页面碰不到 `_` 开头的窗口（关、改、拿到前面都拒绝）。
- 浮层兜底要有 e2e：只在测试里生效的环境变量 `AMO_STUDIO_DESK_LEAD_POP=1`（还要 `AMO_STUDIO_TEST=1`），preload 加载时同步问一次壳，开着就不给 `lead`，界面走浮层；`desk.spec.ts` 用它测浮层，主控窗口在 `desk-windows.spec.ts`。

写第 3 批时定的：
- 会话弹的窗口：开的一方记作 `session:<会话 id>`（频率限制按它算，和页面一样），头上的来源标记是那个会话当时的名字（`by`，只有 Host 转来的才有，页面给的 `by` 不认）。重启恢复时照样带着。
- `send("page")`：工作台页面的框架加载好时告诉壳「页面在」，离开、重载时「页面走了」；不在时报「工作台页面没开着」。只有 HTML 窗口收得到，发给会话窗口、主控对话报「不是 HTML 页面的窗口」。
- 三个工具一直在工具表里（测试功能关着也在），调用时回「测试功能「工作台」没开」；所以「认不出调用者时列出全部工具」多了三个。`window_list` 只读，也放进 `AUTO_APPROVED_WRITE_TOOLS`（和方案一致，Codex 不问）。
- 浏览器里打开的界面（没有壳）不回执：另一个有壳的界面可能会回；都没有就是 3 秒后「AMO 界面没开着，窗口没弹出来」。
- 已有工作台的 `AGENTS.md` 不改（`seed.ts` 只写新文件夹）：老的主控从 `amo_tools` 的分组列表里看得到「窗口」组；要写进说明就让主控自己补（没做角色卡提示）。

## 安全：窗口里的 HTML 能做什么

不变的：
- HTML 照旧在沙箱 iframe 里（`srcdoc`、`sandbox="allow-scripts allow-forms allow-modals"`、来源是 null），CSP 照旧只许本机地址，外链点了不跳。窗口外面那层是 AMO 自己的界面（带 preload），iframe 碰不到它：拿不到 `window.amo` 的壳接口，读不到外层的 DOM。
- 读写文件照旧走 Host 的规则：出不了工作台文件夹、碰不到 `.git`、`_amo/` 只读、单个 2 MB。
- 窗口里不能跳到别处（`will-navigate` 只许同源）、不能 `window.open`（`setWindowOpenHandler` 一律拒绝），和会话弹窗一样。

工作台以外的 HTML（用户 12-03：窗口是通用功能，不限位置）：
- Host 新开一个只读接口按绝对路径读 HTML（只认 `.html`/`.htm`、单个 2 MB），内容照样塞进同一个沙箱 iframe。页面借这个能让人**看到**本机任何一个 HTML，但页面自己**读不到**窗口里的内容（窗口和页面之间只有 `send` 传的 JSON），所以不会变成「页面读任意文件」的口子。
- 窗口里的 `amo` 读写仍然只在工作台文件夹里，项目里的文件改不了。工作台以外的页面默认还拿不到 `write`、`say`，见下面「受限的桥」。
- 限制：iframe 是 `srcdoc` 加 CSP，HTML 旁边的相对资源（`./img.png`、`./style.css`）加载不了，要单文件（CSS、脚本、图片内联）才显示得全。AI 出的 HTML 本来就是单文件；以后真要旁边的资源，再让 Host 按窗口给一个只读的目录地址。

受限的桥（R3-17，用户 12-04 定）：
- 起因：任何一个 HTML 只要被开成窗口，就拿到完整的 `amo`：`amo.write` 能改工作台的文件（包括 `page.html`），`amo.say` 能以人的名义对调度说话。工作台以外的 HTML（下载的、项目里 AI 出的报告）不该默认有这两样。
- 规则：窗口里是 HTML、文件在工作台文件夹外面、开它的一方没给 `trust: true` 的，`amo.write`、`amo.say` 一调就报错（报错写明原因和怎么放开），什么都不发给 Host；`read`、`list`、`open`（打开任务）、`amo.window.*`（开窗口、传话）照旧。页面用 `amo.window.self()` 能查到 `restricted`、`trust`。工作台文件夹里的 HTML 照旧是完整的桥，会话窗口没有页面、不涉及。
- 谁能给 `trust`：只有工作台页面（`amo.window.open`/`update` 从页面调）、调度和领队（`window_open` 写 `trust: true`，Host 查调用的会话是调度任务里的、或一个没结束的小队的领队）。别的会话写了直接报错，窗口不开；不写照样开、拿受限的桥。窗口（不管页面在哪）都不能给，哪怕它自己是完整的桥：不然受限的页面开一个工作台里的窗口转一手就绕过去了。
- 跟着窗口走：换了 `path` 或换成会话，`trust` 去掉，除非这次 `update` 是工作台页面调的、又写了 `trust: true`。同一个 id 再开，用这次给的（窗口开的就没有）。钉住的窗口重启后，开它的是工作台页面或会话时保留 `trust`，窗口开的一律不留。
- 查在外层界面（`ui/src/desk/frameCall.ts` 的 `deskCall`，`DeskFrame` 按 `windows/shell.ts` 的 `restrictedWindow` 传进去）：iframe 只能通过它碰 Host（Host 的接口要 token，iframe 拿不到），所以拦在这里就够了；谁能给 `trust` 在壳（`app/src/desk-win-rules.ts`）和 Host（`features/desk/windows.ts`）里查。
- 受限的页面还能 `send` 传话给工作台页面和别的窗口：收的一方要把它当外来的数据，`from` 说明是谁发的，别照着里面的话去 `write` 或 `say`。
- 窗口头上不标受限（用户 12-04：报告页这类只读的窗口最常见，标了每个都多一块）。

新加的能力，各处都限住：
- `open` 的参数在外层界面查一遍、壳里再查一遍：id 的格式、`path` 必须是存在的 `.html`/`.htm` 文件、`session` 必须存在没归档、标题去掉换行截到 80 字、大小夹在 280×200 到屏幕工作区之间；位置不开放（不能盖住某个地方、不能放到屏幕外）。
- 个数和频率限住（见上）；× 总在。默认置顶的窗口也不替它补置顶开关（照用户 12-03「AMO 不给默认、不替它补」；人用 × 关掉它）。
- 会话窗口：页面能把任何会话的对话弹给人看（本机的会话，任务页也看得到），**但页面碰不到它**：不能往里输入、读不到内容、发不了消息。人在里面打字和任务页一样。
- 传话只在工作台页面和 HTML 窗口之间，不进会话窗口、不进 AMO 自己的界面；只传 JSON（结构化克隆），256 KB 以内。
- 会话弹窗口默认不抢焦点（人打字时不会突然打到弹窗里），头上标来源。

## 和现有窗口代码怎么合

| 现有 | 怎么办 |
|---|---|
| `app/src/round-window.ts`（会话弹窗） | **不动**（用户 12-03：只借思路，不并进来）。工作台窗口在 `app/src/desk-windows.ts` 里照它的写法建窗口：无标题栏、置顶关时归主窗口所有、测试时放到屏幕外、记位置、拦跳转。工作台窗口自己的规则写在 `DeskWinSet`（只借 `round-rules.ts` 的 `RoundSet` 的写法：纯规则、单测；复用规则不一样，这里只按 id）。脉络的会话弹窗**只借思路，不并进来**（用户 12-03）。 |
| `app/src/canvas-window.ts`（画布小窗） | 借它的置顶做法（`setAlwaysOnTop(on, "floating")`）。本身不动。 |
| `app/src/placement.ts` | 新加 `placeDeskWin(saved, size, main, displays, open)`，用已有的 `keptOnScreen`、`clampInto`（导出来）和会话弹窗一样的「第一次放 AMO 右边、叠着的错开」；`placeRound` 不动。 |
| `ui/src/desk/DeskPage.tsx` 的 `DeskFrame` | 抽到 `ui/src/desk/DeskFrame.tsx`，参数加 `path`、`windowId`：页面和 HTML 窗口用同一个（桥、主题、`files`/`amo` 事件、报错条都一样）。 |
| `ui/src/desk/frame.ts` 的 `BRIDGE` | 加 `amo.window` 一节和 `message`、`window` 两个事件（还是 ES5 文本）。 |
| `ui/src/desk/LeadPop.tsx`（主控弹窗） | 里面的「会话切换 + SessionThread 接线」抽成 `LeadBody`，主控对话窗口用它。浮层 `LeadPop` **留作兜底**：没有壳的时候（浏览器里打开的界面、旧壳）Ctrl J 还是它。`localStorage` 的 `amo.desk.lead` 里钉住和每个主控任务上次看的会话搬进窗口的记录，浮层的位置不搬（坐标系不同）。 |
| `tracks/RoundApp.tsx` 和 `LeadPop` 里各一份的 `SessionThread` 接线 | 抽成一个 `PopThread`（`useSettings`、`useRemote`、`useOpenDecisions`、`useSessionData`、`run`/`busy`、`onPreview` 用查看器、`ForkDialog`），会话窗口、主控对话窗口、主控浮层共用（用户 12-02：核心逻辑和显示都用通用的，不然要改多份）。脉络的 `RoundApp.tsx` 这次不动（用户 12-03：会话弹窗只借思路），以后要换成 `PopThread` 再说。 |
| `ui/src/main.tsx` | 加一个窗口：`#desk-win?id=…` → `DeskWindowApp`（问壳要这个 id 的 spec，画头和里面）。 |

新文件：`app/src/desk-windows.ts`（IPC、建窗口、托盘跟随、记录）、`app/src/desk-win-rules.ts`（纯规则 `DeskWinSet`，单测）、`ui/src/desk/windows/`（`DeskWindowApp.tsx`、头、`bridge.ts` 接 `amo.window.*`）、`host/src/features/desk/windows.ts`（三个工具、事件、回执）。

## 和「工作台迭代」（R3-4 第二批）错开

R3-4 第一批已在 master `f52f0014`，本方案在它上面做。第二批要动 `ui/src/desk/`（新文件 `SquadStart.tsx`、`SquadsPanel.tsx`）、`newtask/NewTaskPage.tsx`、任务页会话菜单、`protocol/src/desk.ts`（A4 的 `asked`/`answered`）、`features/desk/service.ts`。

- 新东西都放**新文件**（上面列的），共用的文件只加几行接线。
- **先合一个小提交**：`DeskFrame` 从 `DeskPage.tsx` 挪到 `DeskFrame.tsx`、`PopThread` 抽出来，不改行为；合进 master 后由领队告诉「工作台迭代」先 rebase。之后两边改的地方就不重叠了。
- 会碰到同一处的只剩 `seed.ts` 的 AGENTS.md 文字（告诉调度有 `window` 组、怎么加载）。工具放在 `mcp/groups.ts` 的新组里，不动 `DESK_CAPABILITIES`。每批开工前 `git log master -- studio/packages/ui/src/desk studio/packages/host/src/features/desk studio/packages/protocol/src/desk.ts` 看一眼，后合的一方 rebase。
- 第 2 批（主控对话改窗口）要改 `LeadPop.tsx`：开工前问领队「工作台迭代」是不是正在动它，正在动就等它合了再开。

## 怎么测

- 单测
  - `app/src/desk-win-rules.test.ts`：同 id 再开是同一个窗口（换内容）、不同 id 开新的、钉不钉不影响复用、没写 pin/top 都是关、个数和频率上限、`controls` 没写就一个开关都没有、记录里只有钉住的、`bounds` 200 个上限、恢复时跳过坏记录。
  - `app/src/placement.test.ts`：`placeChild`（会话弹窗原来的用例照过）。
  - `host/src/features/desk/windows.test.ts`：`window_open` 发事件、等回执、超时报错；没加载 `window` 组的会话（调度、领队也一样）列表里没有、加载后有；相对路径从调用者的项目算；不是 HTML、文件不在、`session` 不在时拒绝；测试功能关着时拒绝。
  - `ui/src/desk/frame.test.ts`（新建，现在没有）：`BRIDGE` 里 `amo.window` 的消息形状。
- e2e：`e2e/studio/desk-windows.spec.ts`（测试模式下窗口放在屏幕外、不进任务栏、不抢焦点，和会话弹窗一样）
  - 页面调 `amo.window.open` → `electronApp.windows()` 多一个；同 id 再开还是一个；`send` 两边收到；
  - 钉住后关掉 Studio 再开（`desk-windows.json` 在临时数据目录）→ 窗口回来，没钉住的不回来；
  - mock 模型 `[[mcp: window_open …]]` → 窗口出来，工具结果是 `opened`；界面没连时报「没弹出来」；
  - Ctrl J → `_lead` 窗口出来；再按收起；钉住后点主窗口不收。
- 截图放 `studio/screenshots/studio/desk-windows-*.png`（HTML 窗口、主控对话窗口、浅色深色各一张）。
- 只跑相关的：`npm run e2e:related -- --run`；碰了 `protocol`，合并前跑一次全量。

## 回滚

- 整个停用：关测试功能「工作台」，工作台窗口全关、`amo.window.*` 报「工作台没开」、工具不列；Ctrl J 回到浮层（浮层一直留着当兜底）。
- 删代码，每批一个提交，按批 revert：
  - 第 1 批：删 `app/src/desk-windows.ts`、`desk-win-rules.ts`、`ui/src/desk/windows/`、`placement.ts` 的 `placeDeskWin`，撤 `main.ts`、`preload.cts`、`ui/src/main.tsx` 的接线、`BRIDGE` 的 `window` 一节、Host 读绝对路径 HTML 的接口。
  - 第 2 批：Ctrl J 改回只开浮层（`useDeskLead` 里一个判断）。
  - 第 3 批：删 `host/src/features/desk/windows.ts`，撤 `mcp/groups.ts` 的 `window` 组、`mcp/names.ts` 的三个名字。
- `desk-windows.json` 留在数据目录里无害，删不删都行。

## 分批和工作量（估计，没写过代码，按相近的功能估）

| 批 | 内容 | 估计 |
|---|---|---|
| 0 | 小提交：`DeskFrame` 挪出来、`PopThread` 抽出来（主控浮层改用它），行为不变 | 小，半个会话 |
| 1 | 框架 + 页面开 HTML 窗口：壳的窗口管理和规则、`#desk-win`、`amo.window.open/close/focus/update/list/self` 和 `window` 事件、pin/top/controls、按 id 记位置、托盘跟随、**重启恢复** | 大，一个会话一整段（约 800 行含测试） |
| 2 | 主控对话改窗口（Ctrl J → `_lead`）+ 会话窗口种类；浮层留兜底 | 中（约 400 行） |
| 3 | 传话 `send` / `message` + 工具组 `window`（三个工具）+ AGENTS.md 说明 | 中（约 400 行） |

先 0、1，再 2（用户最早提的痛点：主控对话拖不出 AMO），再 3。每批做完截图给用户看，用户用一两天再接下一批也行。

## 要用户定的

都定了（12-03 两轮，见开头「用户定的」）。写代码时碰到方案没写到的，照「AMO 只给机制，用法由开窗口的地方定」的意思来，拿不准再问。
