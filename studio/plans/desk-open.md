# 工作台开放：服务借领队的身份调 AMO（R4-26）

> 状态：**第 1 步可以开工，没写产品代码**。用户 2026-12-08 晚在卡片上定了「开工，都按建议」（领队转述，见「要你定的」）；排在 `plans/r4-33.md` 第 4 批，接在 `plans/callers.md` 的 `service` 调用方上，不另做一套认人的办法。2026-12-08 晚改写成更短的一条路，取代当天的第一版（分 5 步、给服务另造身份；原文 `git show 70904ff0:studio/plans/desk-open.md`）。相关：`plans/desk.md`、`plans/desk-squads.md`、`plans/done/desk-components.md`。
> 标记：[码] 看过代码；[试] 在沙箱 Host 上跑过；[推] 推断，没验。

用户 12-08：「这些接口应该都是现成的吧，都开也用不了多久是不是？因为现在ai调用的也是这些」「先出个plan」。

## 结论

**接口是现成的，通道可以一次打通，不用给服务另造身份。但不能 70 多个工具原样全放开**：有些会改到领队自己头上（改的是领队的名字、交接算成领队交接），有些是用你的名义发给别人。所以用一张名单，先放 3 个，够跑一条完整流程；以后加一个多半是加一行。

做法：

1. **你在「服务」面板里给服务选一个小队**，它就借这个小队领队的身份。只有你能选，AI 没有这个工具。
2. 服务用 AMO 发的口令调一个入口：`{ tool, args, key }`。跑的是会话现在用的同一份工具。
3. **服务怎么知道谁交接了**：读小队的回报文件 `_amo/reports/`，现在就有，不用另做事件接口。
4. **服务开的、发的都标「服务『名字』」**，不算你说的，不叫醒领队。
5. **每小时最多开 10 个会话、叫醒 30 次**。到了就停，告诉你。

沙箱里已经用假模型走通整条：交接 → 开审核 → 打回 → 改 → 再审 → 通过 → 知会你。中途把服务杀掉再起，没有重复开会话；领队一次没被叫醒。入口是脚本里临时搭的 [试]。

## 分步

估时是 [推]，含测试，不含你试用的时间。

| 步 | 做什么 | 估 | 做完你能用上什么 |
|---|---|---|---|
| 1 | 入口、口令、选小队；放开开会话、传话、告诉人；来源标记；上限；`key` | 1 天 | 队员交接后自动开审核，打回自动发回去，通过了你收到一张卡 |
| 2 | 服务能发问题卡片（回答给服务，不叫醒领队）、停和归档它开的会话、给领队留一句；「连会话一起停」 | 1 天 | 「打回 3 次，继续还是停」点一下就接着走；排队一件件做 |
| 3 | 放开读取、建任务、给你开文件和窗口；页面按钮的样例 | 半天到 1 天 | 工作台页面上放按钮，点了就派活 |
| 4 | 自定义角色（见后面） | 2～3 天 | 自己写「策划、程序、审核」，不用套领队、队员 |
| 5 | 中转、协作、问题页：每次先问你再发 | 2～3 天，做之前单独谈 | 别人从中转发来需求，你点一下才开工 |

**第 1 步怎么算试通**（真模型，在一个试用小队里）：

- 一件事自己走完「交接 → 审核 → 打回 → 改 → 通过」，你只收到最后那张卡；领队一轮没多跑。
- 中途重启服务、重启 Host 各一次，没有多开会话，也没漏。
- 连着 5 件，审核的结论服务都认得出来；认不出来的会告诉你，不会闷着。

**什么情况说明这条路不行，退回第一版的办法（服务有自己的身份）**：

- 领队和服务总在管同一件事，靠约定分不开。
- 要标来源、要绕开领队的地方越补越多：第 1 步超过 2 天还没合，就停下来重谈。
- 你需要一个服务管好几个小队，或者没有小队也要跑。

## 要你定的

**用户定了（2026-12-08 晚，卡片上：「开工，都按建议」，领队转述）**：三条都照建议。做第 1 步；服务只能动它借的那个小队；交给服务接手的队员，交接时不叫醒领队。先做 `plans/callers.md` 的第 1、2 步，再做这里的第 1 步。同意的范围只到这里的第 1 步：对外发消息每次先问用户，值守、MCP 设置不对服务开放；第 2 步起到了再问。

1. **先做第 1 步？** 建议做。1 天，做完就能真用，不行也没多花。
2. **服务能动多大范围？** 建议只能动借的那个小队。现在领队其实能给任何任务的会话传话、能归档它们 [试]，服务写错一行就会动到别处。
3. **交给服务接手的队员，交接时还叫不叫醒领队？** 建议不叫。叫的话每次交接领队多跑一轮，还可能和服务抢着派审核。代价：服务停着的时候没人接，交接留在小队页上，服务起来后接着办。

其余按你说过的来：对外发每次先问你，不管「直接发出」开没开；值守、MCP 设置这类不开。

---

## 细节

### 哪些工具能用

入口只认名单，新工具默认不在里面。光用 `amo_tools` 的 `call` 那道检查不够：它只拦「要人批准」的 10 个，`handoff_submit`、`issue_reply`、`duty_stop` 都不在其中 [码]，`handoff_submit` 试过，能过 [试]。直接走 `/mcp` 则一道检查都没有，连 `project_add` 也直接执行了 [试]：批准是各模型的运行时在调用之前问的。

| 工具 | 原样借会怎样 | 怎么办 |
|---|---|---|
| `desk_session_start` | 审核一交接就叫醒领队 [试] | **第 1 步，改一下**：服务开的固定 `report: none`；第一条消息写是服务开的 |
| `desk_message` | 显示成领队传话；能发给任何会话 [试] | **第 1 步，改一下**：写明是服务；只能发给这个小队的 |
| `desk_tell` | 显示「领队告诉你」；同一编号会改掉领队那张 [试] | **第 1 步，改一下**：写明是服务说的。一件事一张卡，照旧 |
| `decision_request` | 你的回答进领队的对话，叫醒它 [试]。知会被拒，领队用 `desk_tell` [试] | 第 2 步，改一下：回答只写进回报文件 |
| `desk_session_archive` | 能归档别的任务的会话 [试]；归档不了领队自己 [试] | 第 2 步，改一下：只能归档它自己开的 |
| `desk_task_create` | 没问题，领队有这项能力才行 | 第 3 步，照用，标来源 |
| 看板、任务、专题、画布、值守、MCP 列表的读取 | 没问题 | 第 3 步，照用 |
| `view_open`、`review_open`、`window_*` | 会换掉领队给你开的那个查看器 | 第 3 步，改一下：服务有自己的窗口 |
| `team_*`、`issue_*`、`cowork_*` | 用你的名义；`issue_reply` 现在不问就发 [码]。读取会带进别人写的字 | 第 5 步，改一下：写的每次先问你。协作的发言不开，让拉进协作的会话去说 |
| `handoff_submit`、`task_note_add`、`checklist_check` | 算成领队交接 [试]、领队记的 [码] | 挡掉 |
| `mailbox_*` | 在领队的事项里写一句，别人给领队的信就算「处理了」，领队会漏事 [码] | 挡掉，用 `desk_message` |
| `session_rename`、`task_rename`、`task_describe` | 不写 id 就改领队自己的名字 [试] | 挡掉 |
| `amo_tools` | `load` 改领队的工具，`call` 能绕过名单 | 挡掉 |
| `session_start`、`session_send`、`session_archive` | 和 `desk_*` 重复 | 挡掉 |
| `desk_task_archive`、起小队、改小队 | 带走整个任务的会话；改的是权限 | 挡掉 |
| 白板、脉络、画布和专题文档的写、主控提案 | 是某个会话自己的，或你定过只在你要求时用 | 挡掉 |
| `duty_save`、`duty_stop`、`mcp_server_save`、`project_*`、提示词模板的存和删 | 在本机长期跑命令、关掉你的值守，或悄悄改以后的提示词 | 挡掉。服务自己能定时，不需要值守；真要加，让领队去调，你照常批准 |

**永远不开**（照第一版）：批准权限请求、替你回答卡片、改授权和上限、读凭据和账号、彻底删除、重启 Host、发布正式版、改 AMO 的设置、装或更新程序、操作别的电脑上的远程任务。

### 授权和口令

- 记在 Studio 数据库，照现在「批准服务」的样子：服务名 + 工作台文件夹。换了工作台就不算；服务文件夹删掉，授权也删。
- 授权只认那个领队会话。领队换了、归档了，小队归档了，就失效，面板上提示重新选。
- `AMO_CALL_TOKEN` 每次起服务新发一个，走环境变量；停了就作废。AMO 不写文件、不打日志、不放进给页面的服务列表。AMO 开的会话由 Host 启动，拿不到服务的环境变量。服务自己把它打印出来会进服务日志，但停了就没用。
- 没授权的服务也发口令，调了只会得到「没授权」。这样你选完小队不用重启服务。
- 一个口令对一个服务，入口不看「是哪个会话」的头，所以冒充不了别的会话。它开不了 `/mcp` 和 `/api`。
- **不直接让服务连 `/mcp`**：除了没有检查，连接和列工具时 Host 会记下「这个会话已经看过角色卡、工具表」[码]，领队是 Codex、DeepSeek、Gemini 时可能因此少收到更新 [推]。
- 服务的代码改了，授权还算：能做的都在小队里，有上限。第 5 步对外发的再单独谈。

### 你怎么看到服务做了什么

- **领队对话里**：只有 `desk_tell` 的卡，标「服务『review』」。别的不插进去。
- **小队动态里**：它开的会话、传的话在各自的事项下面，标同样的名字。
- **回报文件里**：每次调用一行（什么时候、哪个服务、调了什么、成没成），留 14 天。
- **领队自己**：角色卡加一句「服务『review』会在你的小队里开会话、传话」，随下一条消息带到，不专门叫醒它。
- **停了一定要说**：到上限、服务反复挂掉、做没做说不清，AMO 在领队对话里放一张知会。没有模型盯着，闷着停是这条路最大的坑。

标记的做法：消息的 `by`（R4-27）加一个可选的 `service` 名字，`kind` 仍是 `session`。`whoSaid` 判成「不是人说的」，沙箱里服务传的话已经是这样 [试]。

### 不漏、不重复

- **不漏**：AMO 往 `_amo/reports/<小队>/<日期>.jsonl` 一行行加，留 14 天。服务记着读到哪个字节，断了从那里接着读；第一次从现在开始，不翻旧账。交接、卡住、一轮结束、出错、碰到额度、你说的话、卡片答了，都已经在里面 [码]。
- **不重复**：每次调用带 `key`（那一行的位置）。同一个 `key` 再来，AMO 还上次的结果，不再做 [试，临时入口]。Host 正好在执行中途被杀、说不清做没做的：不重做，停下告诉你。
- **第一版说这个文件不能当依据**，因为能写工作台的会话都能改它。这条在这里不成立：能改它的，也能改旁边 `服务/` 里的代码，换成数据库并不更安全。
- 不够的地方：没有「结果」字段，通过还是打回看第一行字；认不出来就告诉你。真常出错再给 `handoff_submit` 加 `result`。

### 上限和停

- 按服务算，记在数据库，重启不清零。到了就不再接新调用，你点「继续」才接着。你自己说话、在跑的会话不受影响。
- 一键停就是现在的「停止」：进程没了，口令也没了。第 2 步加「连它开的会话一起停」。

### 领队正在跑一轮，服务也在调，会不会打架

- **数据不会乱** [推]：Host 一次处理一件，调用不看领队是不是在跑。沙箱里给领队发话的同时服务开会话，正常 [试]。
- **意思会打架**：两边都能给同一个队员派活。靠一条约定：事项名带 `[审]` 的，审核归服务管；领队开它时写 `report: none`。写进小队模板就行。
- 要顺手补一处：`report: none` 的队员现在没列 `handoff_submit` [试]，得给它。
- 审核会话是自动档，有问题会去问领队，这时会叫醒领队。

### 安全

- **受限页面读得到 `服务/*/connect.json`：还成立** [码]，第 1 步一起挡。以前服务只读，读到口令也没事；现在外来的 HTML 拿到口令就能让服务开一个有写权限的会话，等于在你电脑上跑命令。做法：受限页面不许读 `服务/` 下面的东西，几行代码。第 1 步的样例不开端口，本来也碰不到。
- **服务用的是你的 Windows 账号：还成立，挡不住**。它本来就能读 Host 的令牌、做你在界面上能做的一切，你批准它启动时就是这样。这条路没让它更危险，也没更安全。名单、上限防的是写错和跑飞，不防存心使坏。
- **新多出来的**：能改 `服务/` 代码的 AI，等于能用领队的派活能力。调度和领队本来就有；别的会话要有工作台文件夹的写权限才行。服务开的会话权限不会比领队宽（你在设置里给子会话定的默认权限除外，照旧）[码]。
- **绕一道还是能对外发**：「直接发出」是全局开关 [码]。开着的话，服务开的会话自己去发中转不会问你。第 1 步一起补：服务开的会话发中转，每次都问。服务传话给别的队员、队员自己去发，这一道不拦，和现在领队传话一样。

### 页面上的按钮

能用同一条路，不另开接口：按钮 → 服务（页面用 `amo.services` 给的地址和口令）→ AMO。授权还是服务那一份，上限和记录也是同一套。代价是服务要开个端口，并且每个请求都验口令。

不做页面直接调 AMO：页面是 AI 写的，你点的和脚本自己点的分不出来，还得再管一份授权。

### 和整机远程（`plans/later/remote-machine.md`）碰到的

只列出来，等那边定了再谈：

- 那边定了自己的设备全权，所以从 B 也能给 A 的服务选小队。路由表要给这条标「可用 / 不可用」。
- 在 B 上看 A 的工作台页面，按钮连的是 B 自己的 `127.0.0.1`，连不到 A 的服务。
- `GET /api/desk/services` 带着页面用的服务口令，经团队服务器那一跳是明文。`AMO_CALL_TOKEN` 不在里面。
- 那边要做「每台设备一把令牌」，这边是「每个服务一把」。谁后做，谁接前面的。

## 样例

`amo.mjs` **建议 AMO 给**：读文件、记位置、重试每个服务都一样，AI 每次重写容易写漏。起服务时放一份在 Studio 数据目录，地址在 `AMO_KIT`，跟着 AMO 更新。不是 Node 的服务自己发 HTTP 就行。`state` 也在数据目录：放工作台里，它一变就会触发页面刷新和 git 提交。

### `服务/review/server.mjs`

沙箱里跑的就是这两份。

```js
const { call, listen } = await import(process.env.AMO_KIT);

// s：写代码的会话 → { item, reviewer, back, at }
listen(async (e, s, id) => {
  if (e.session?.role !== "队员") return;
  const who = e.session.id;
  const tell = (item, text) => call("desk_tell", { item, text }, `${id}:tell`);
  const coder = Object.keys(s).find((k) => s[k].reviewer === who);

  if (!coder) {
    // 写代码的：事项名带 [审] 的才管
    const item = e.session.item ?? "";
    if (!item.includes("[审]")) return;
    if (e.type === "stuck" || (e.type === "turn" && ["failed", "limit"].includes(e.state))) return tell(item, `卡住了：${e.text ?? e.error ?? "碰到额度上限"}`);
    if (e.type !== "handoff") return;
    const it = (s[who] ??= { item, back: 0 });
    it.at = "审核";
    const text = `审核「${item}」，只看不改。第一行只写「通过」或「打回」，下面写理由。\n\n对方的交接：\n${e.text}`;
    if (it.reviewer) return call("desk_message", { sessionId: it.reviewer, text }, id);
    it.reviewer = (await call("desk_session_start", { item: `审核 · ${item.replace("[审]", "")}`, mode: "auto", permission: "read-only", text }, id)).id;
    return;
  }

  // 审核的：结论在交接里，或者在这一轮最后的回复里
  const it = s[coder];
  if (it.at !== "审核") return;
  const said = e.text ?? e.reply ?? "";
  const verdict = ["handoff", "turn"].includes(e.type) && /^\W*(通过|打回)/u.exec(said)?.[1];
  if (!verdict) return e.type === "turn" || e.type === "stuck" ? tell(it.item, `审核没有给出结论，你看一下：${said.slice(0, 200)}`) : undefined;
  if (verdict === "通过") {
    it.at = "通过";
    return tell(it.item, "审核通过，可以看了。");
  }
  it.at = "打回";
  if (++it.back >= 3) return tell(it.item, `打回 3 次了，停在这里。最后一次：${said.slice(0, 500)}`);
  return call("desk_message", { sessionId: coder, text: `审核打回，改完再交接一次：\n${said}` }, id);
});
```

`service.json`：`{ "schema": 1, "name": "review", "title": "自动审核", "command": "node server.mjs", "autostart": true }`

### `amo.mjs`

```js
import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { AMO_CALL_URL: url, AMO_CALL_TOKEN: token } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 调一个 AMO 工具。key 一样的第二次调用，AMO 不再做，把上次的结果还回来。没授权、到上限时等着。 */
export async function call(tool, args = {}, key) {
  for (;;) {
    const r = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ tool, args, key }) });
    const out = await r.json();
    if (r.ok) return out;
    if (r.status !== 429) throw new Error(`${tool}: ${out.error}`);
    await sleep(30_000);
  }
}

/** 小队的每一行回报给 handle 一次。s 是服务自己的记录，和读到哪里一起存盘。第一次从现在开始，不翻旧账。 */
export async function listen(handle) {
  const { reports, state } = await call("me");
  const days = () => readdirSync(reports).filter((n) => n.endsWith(".jsonl")).sort();
  const size = (d) => statSync(join(reports, d)).size;
  const save = () => (writeFileSync(`${state}.tmp`, JSON.stringify(st)), renameSync(`${state}.tmp`, state));
  const st = existsSync(state) ? JSON.parse(readFileSync(state, "utf8")) : { at: Object.fromEntries(days().map((d) => [d, size(d)])), s: {} };
  save();
  for (;; await sleep(1000)) {
    for (const day of days()) {
      let from = st.at[day] ?? 0;
      if (size(day) <= from) continue;
      const buf = readFileSync(join(reports, day));
      for (let end; (end = buf.indexOf(10, from)) >= 0; from = end + 1) {
        await handle(JSON.parse(buf.toString("utf8", from, end)), st.s, `${day}:${from}`);
        st.at[day] = end + 1;
        save();
      }
    }
  }
}
```

## 自定义角色（第 4 步，单独做）

前 3 步用不着它：角色的提示词可以先写在服务里。想让人也能照角色开会话时再做。第一版的设计留着，要点：

- 还是 `小队模板/*.md`，加 `## 角色 · 名字`：`model`、`effort`、`permission`（不写是只读）、`groups`（能用哪些工具组）、`can`（能派谁），正文是提示词。开头的 `top` 写顶层角色，就是你平时找它说话的那个。
- `desk_session_start` 加 `role`，服务也用它开会话。
- 下一级不能比上一级宽。权限以起小队时你点头的为准，AI 之后改模板不能给自己加权限。
- 老模板照旧。

## 没验的

- 真模型：会不会老实把「通过 / 打回」写在第一行；领队会不会照约定写 `report: none`。
- Claude 的只读是计划模式，在里面能不能调 `handoff_submit`。样例不靠它：没交接就看最后一句回复。
- 沙箱里的入口是临时搭的。口令、上限、来源标记、限定小队都还没写；重启 Host 没试。
