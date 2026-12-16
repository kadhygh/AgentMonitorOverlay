# 工作台小队（desk squads）：调度 / 领队 / 队员，A1–A4 的方案（2026-12-03）

> 状态：进行中（两批都做完，边用边改）。第一批（小队记录、模板文件和两份自带模板、`desk_squad_start` / `desk_squad_update`、角色卡那一节、A2、A3、最简的小队面板）12-03 做完；第二批（人在界面上起小队、A4、AMO 维护领队用下来提的五条）12-04 做完，见「第二批」一节。出自 AMO 维护第 3 轮 R3-4（调度派给「工作台迭代」任务）。依据：工作台 `讨论/改动清单.md` 的 A1–A4、`讨论/主控分工.md`、`讨论/命名.md`、`讨论/权限.md`；AMO 这边查的是 `features/desk/`、`features/sessions/service.ts`（`startPeer`、`checkReport`）、`mcp/groups.ts`、`core/role.ts`、`features/guide/role.ts`、`features/collab/`。界面原型：`studio/out/desk-iter/squads.html`（截图 `squads.png`）。工作台本身的方案在 `plans/desk.md`。

## 用户定的（12-03）

- **三层**：**调度**（现在的工作台主控，管入口分流、跨方向的事、整理 Studio）、**领队**（管一个方向，比如 AMO 维护，可以跨多个项目：收需求、找空闲的目录或 worktree、派活、记录）、**队员**（领队派出去干具体活的会话，不碰工作台）。一个领队加上它的队员叫一个**小队**。用户可以找调度，也可以直接找某个领队。
- **三档介入**，用户提需求时自己说，领队可以给建议：
  - **手动**：队员直接和用户聊，领队只在做完时被叫醒；
  - **半自动**：要拍板时队员直接问用户（`decision_request`），不经过领队；领队在做完或卡住时被叫醒；
  - **自动**：队员找领队，超出事先说好范围的才由领队问用户；~~领队每轮都被叫醒~~（12-04 改：和另外两档一样，只在交接或卡住时叫醒，见下）。
- **小队是干活的思路，不是写死的权限框**。缺什么能力，用户跟调度说，调度起小队时补；用户也可以自己起小队。
- **领队可以开在任何项目的任何任务里**（比如直接开在 project_mining 里跨 worktree 干活），不一定在工作台文件夹里。
- **「小队」直接包在工作台功能里**，是工作台的一部分，不在设置里另开一项（批注 7–9）。
- 过渡期 AMO 维护小队的领队用 Claude 的 write（auto）。多文件夹、规则表（改动清单 A5、A6）这次不做。
- **12-03 晚，方案末尾的 7 条全按建议**：模板放工作台 `小队模板/*.md`；角色说明进角色卡；调度给领队加能力不用人同意，但每次都写进回报、面板上看得到；回报留 14 天；「卡住」只认出错、额度上限、`handoff_submit` 带 `stuck: true`；先做第一批；自带模板我写框架，「AMO 维护」的具体规则由调度补（不照抄工作台的 `AMO维护/README.md`）。
- **小队面板保持最简**（12-03，批注 10）：只做必须由 AMO 管的事 —— 勾领队的能力、解散，看得到有哪些小队，模板坏了标红。小队卡片、队员进度、回报流水交给工作台页面，读 `_amo/squads.json` 和 `_amo/reports/` 自己画；面板上不做队员列表。（12-07 改：加一个最简单的队员清单；解散也改成归档，见 `plans/squad-view.md`，还没做。）
- **12-07 改了**（R3-25，`plans/squad-view.md`）：小队不解散，归档，能恢复；新起的领队和领队派的队员归小队，不用任务；面板上列队员（名字和状态，点了到小队页）。小队有自己的页面，左栏、任务列表和 Focus 里也有（R4-2）。下面写的「解散」「开在任务里」照这条看。
- **`_amo/` 的格式按「对外接口」定**（12-03）：工作台页面以后可能连本机别的服务，是共享工作台的雏形。格式见下面「对外接口」一节，改的时候升 `version`、只加不删。

## 用户定的（12-04）

- **第二批现在就做**，不等第一批先用一两天。
- **叫醒和档位分开**（AMO 维护领队嫌自动档每轮叫醒太碎：挂一条用例、重跑一条都要报一次）：三档默认都只在交接或卡住时叫醒（出错、额度上限、`handoff_submit`，带不带 `stuck` 都算），开队员时写 `report: each` 才每轮叫醒；调度直接派的会话也一样。三档剩下的区别照旧：手动 = 人直接和队员聊；半自动 = 队员直接问人；自动 = 队员问领队，不直接问人。每一轮照样写进回报文件。
- **`desk_session_start` 带 `workspace`**（调度定的，R3-16）：规则和 `session_start` 的一样，要登记过的项目（名字、id 或路径），会话还属于 `taskId` 的任务，只是在那个项目的文件夹里干活，第一句话写明在哪个文件夹（`startPeer` 那一行）。这样一轮的活留在领队自己的任务里，不用每个目录建一个任务。工具说明、领队角色卡、`seed.ts` 里调度的说明、两份自带模板各加了一句；已经在工作台文件夹里的模板和 `AGENTS.md` 不会被改写，要调度自己改。

## 总的做法

一个小队在 AMO 里由四样东西组成，各管一件事：

| 东西 | 放在哪 | 管什么 | 为什么放那里 |
|---|---|---|---|
| **小队模板** | 工作台文件夹 `小队模板/<名字>.md` | 领队的角色说明、给三档队员的话、默认的模型、权限、档位、回报方式、能力 | 调度改模板就是写文件，不用新工具；有 git 历史；人能在编辑器、工作台页面里看 |
| **小队记录** | Studio 数据库（KV `desk:squads`） | 这个小队是谁：领队是哪个会话、队员有哪些、各自什么档、**给了哪些能力** | 能力是权限：工作台文件夹里的文件，有写权限的会话都能改，不能让它给自己加权限 |
| **角色卡里的一节** | 领队和队员的 `amo_whoami` 角色卡（Claude 在 MCP 说明里，Codex 在开线程时的 developer instructions） | 让会话知道自己是谁、该怎么走 | 第一句话会被上下文压缩掉，角色卡压缩后还在；卡变了，下一条消息会告诉它（`roleUpdate`） |
| **回报文件** | 工作台 `_amo/reports/` | 每轮结束、交接、卡住、提问和答案、给了什么能力 | 由 Host 写，不经过模型；领队要看时去读，不用每轮被叫醒 |

全部在测试功能「工作台」后面：关掉后没有小队面板、角色卡里没有小队那一节、`desk_*` 工具不列、不写回报文件，已有的小队记录留着。

## 数据和协议

### 小队模板（文件）

`<工作台>/小队模板/AMO 维护.md`，开头一段设置，后面是正文：

```markdown
---
name: AMO 维护
brief: AMO 软件本身的 bug、需求、发布；派活到 AgentMonitorOverlay 的值守目录或 worktree
model: claude            # 默认模型：模型的名字或 id，或「名字/型号」；不写 = 起小队时选
effort: high
permission: write        # read-only | write | full
mode: 半自动              # 队员的默认档：手动 | 半自动 | 自动
tools: [建任务, 开会话, 传话, 归档会话, 归档任务]   # 领队默认的能力（A2）；起小队时可以改
groups: [duty, issues]   # 起来就带的 AMO 工具组（不带也能用 amo_tools 自己加载）
area: AMO维护             # 这个小队在工作台里的区域文件夹（记录、看板），角色卡里给出绝对路径
---

（领队的角色说明：进领队的角色卡）

## 队员 · 手动
（队员角色卡里的话：细节直接和用户聊，做完用 handoff_submit 交接……）

## 队员 · 半自动
（……要拍板用 decision_request 直接问用户，不经过领队……）

## 队员 · 自动
（……有问题用 mailbox_send 问领队，不直接问用户……）
```

- 键用英文（解析稳），值和正文用中文。正文超过 8000 字时，角色卡只放前面一段，后面写「全文在 <路径>」。
- 第一次建工作台时写两份自带的：`通用小队.md`、`AMO 维护.md`。已经建好的工作台（用户的 `G:\PROJECT\AMO-Desk`）在第一次打开小队面板（或调度第一次起小队）时补上。只在 `小队模板/` 这个文件夹还不存在时写：人删掉的模板不会再冒出来。
- Host 每次用到时读文件。改坏了（缺 `---`、档位写错）：小队面板和起小队对话框里标出哪一份、哪一行；已经起的小队用上一次读好的那份。

### 小队记录（Studio 数据库的 KV，`core/squads.ts`）

```ts
// KV desk:squads —— 小队，归档的也留着（endedAt）
interface SquadRecord {
  id: Id;                          // sq-…
  name: string;                    // 默认用模板的 name，可以改
  template: string;                // 模板文件，相对工作台的路径（小队模板/AMO 维护.md）
  mode: "manual" | "semi" | "auto";  // 队员默认的档
  grants: DeskCapability[];        // A2：领队有哪些派活工具
  groups: string[];                // 领队起来就带的 AMO 工具组
  leadSessionId: Id;               // 领队会话（任何项目的任何任务里）
  leadText: string; memberText: Partial<Record<"manual" | "semi" | "auto", string>>;  // 模板正文，模板改坏了用这一份
  area: string | null; reports: string;   // 绝对路径：区域文件夹、回报目录（换工作台位置时跟着改）
  createdAt: Timestamp; endedAt: Timestamp | null;   // 归档了：能力收回，记录和回报留着
  archivedGrants?: DeskCapability[];   // 归档时有的能力，恢复时还给它（12-07）
}
// KV desk:squad-members —— 队员：会话 id → { squad（小队 id，或 "desk"）, mode, item, since, items?（做过的事项，最后一件就是 item）, next?（随排队的消息派的，这一轮结束才算）}
// KV desk-handoff:<会话> —— 最后一次 handoff_submit：{ at, stuck, turn }（算「交接了」「卡住」用，12-07）
// KV desk:squad-last —— 小队里各会话最后一轮：会话 id → { at, turn, state }（squads.json 用）
type DeskCapability = "task_create" | "session_start" | "message" | "session_archive" | "task_archive";
```

- 调度不是小队，不在这张表里：调度 = 工作台主控任务里的会话，什么能力都有（和现在一样）。调度直接派出去的队员，记在一个特殊的小队 `"desk"` 下，回报文件照样写；它们默认是自动档，12-04 起和别的队员一样只在交接或卡住时叫醒调度（以前每轮）。
- 队员怎么进小队：领队（或调度）用 `desk_session_start` / `desk_task_create` 开出来的会话自动算它的队员（带 `mode`、`item`）；领队在自己任务里用 `session_start` 开的也算（看 `startedBy`，档位按它的叫醒条件算：每轮 = 自动，只在交接时 = 小队的档）；领队替人开的（`forPerson`，没有 `startedBy`，记在 KV `sessions.for-person:`）也算，手动档（12-04，第二批 c）。
- 会话进小队时，Host 记下它此刻最后一条消息（KV `desk-report-person:<会话>`）：之前人对它说的话不补进回报。
- 档位、叫醒条件用英文 id 存（`manual` / `semi` / `auto`，`each` / `handoff` / `none`），给人看时用中文（`SQUAD_MODE_LABEL`）；模板和工具参数里中文、英文都认。

### 会话上加的

- 叫醒条件（A3）存 KV `report-when:<会话>`，只在是 `handoff` 时有（不写 = 每轮，现在的样子）。原来想加一列 `report_when`，做的时候改成 KV：不用迁移，回滚时什么都不用删。
- 小队成员不放进会话表，查 `desk:squad-members`。

### 对外接口：`_amo/squads.json` 和 `_amo/reports/`（12-03 用户定，按对外接口来）

工作台页面（以后可能还有本机别的服务）读这两样自己画小队，AMO 的小队面板不画队员。约定：**只加字段不改不删**；要改不兼容的地方时升 `version`，旧字段留一个版本。路径都用 `/`，相对工作台文件夹。时间都是 ISO 8601（UTC）。

`_amo/squads.json`（Host 在小队、会话、模板变了时重写，内容没变不写；页面收到 `amo` 事件，路径里有 `_amo/squads.json`）：

```jsonc
{
  "version": 1,
  "generatedAt": "2026-12-03T08:12:30.000Z",
  "squads": [{                         // 没归档的小队
    "id": "sq-…", "name": "AMO 维护", "template": "小队模板/AMO 维护.md",
    "mode": "semi",                    // 队员默认的档：manual | semi | auto
    "grants": ["session_start", "message"],   // 领队能用的派活工具（task_create | session_start | message | session_archive | task_archive）
    "groups": ["duty", "issues"], "area": "G:\\…\\AMO维护" /* 绝对路径或 null */,
    "reports": "_amo/reports/sq-…", "createdAt": "…",
    "lead": Session,                   // 见下
    "members": [Member],
    "sessions": [Person]               // 12-07：没归档的会话排成树，每个后面跟着它开的；队员开的子会话也在
    "topic": { "id": "t-…", "title": "…", "archived": false }   // 12-09（R5-10）：加到的专题，没有就不写这个字段；归档的小队也带
    "background": "…",                 // 12-13（R5-27）：小队背景，没写就不带这个字段
    "decided": [{ "at": "…", "text": "…" }]   // 12-13（R5-27）：小队背景下的「人定的」，人的原话，全部都在（12-16 R6-21 起，领队的角色卡里只有最新 30 条）；没有就不带
  }],
  "archived": [{ "id": "sq-…", "name": "…", "archivedAt": "…", "sessions": 3 /* 恢复时一起回来几个 */ }],   // 12-07
  "dispatch": { "id": "desk", "reports": "_amo/reports/desk", "members": [Member] },   // 调度直接派的队员
  "templates": [{ "file": "小队模板/AMO 维护.md", "name": "AMO 维护", "brief": "…", "error": null /* 坏了：哪一行、为什么 */ }]
}
// Session: { sessionId, title, taskId, task, projectId, project, status, archived,
//            model /* 12-16（R6-23）：和 sessions.json 一样的写法；找不到会话是 null */, effort /* 12-16：思考强度，没选过是 null */,
//            lastTurn: { at, turn /* 第几轮 */, state: "done" | "stopped" | "failed" | "limit" } | null,
//            // 12-07 加的：
//            state: "approval" 等你批准 | "asking" 在问你 | "running" 在跑 | "stuck" 卡住 | "background" 等后台 | "handed" 交接了 | "idle" 空闲 | null /* 归档了 */,
//            stateLabel /* 上面的中文 */, folder /* 在哪个文件夹干活，绝对路径 */,
//            background: [{ command, description, startedAt }] /* 还在跑的后台命令 */, handoff: { at, stuck, turn } | null }
// Member:  Session + { mode, item /* 哪件事，可能是 null */, since, items: [{ item, since, handoffAt? }] /* 做过的，最后一件是现在的 */, startedBy,
//            preset? /* 12-13（R5-27）：角色预设 execute 执行 | review 审查 | verify 复验 | investigate 调查，领队没选就不带 */ }
// Person:  { sessionId, title, role: "lead" | "member" | "sub", parentId /* 谁开的 */, mode, item, items, state, stateLabel, background, folder, project, taskId }
```

`_amo/reports/<小队 id 或 desk>/<本地日期 YYYY-MM-DD>.jsonl`：一行一个 JSON，只追加，留 14 天（每天第一次写时删更早的）。每行都有 `type`、`at`；下面是第一批写的几种：

| type | 什么时候 | 其他字段 |
|---|---|---|
| `turn` | 小队里的会话（领队、队员）一轮结束 | `squad`、`session { id, title, role: "领队" \| "队员", mode?, item? }`、`task { id, title } \| null`、`project`、`turn`（第几轮）、`state`（`done` / `stopped` / `failed` / `limit`）、`error?`（出错时，最多 500 字）、`reply`（最后的回复，最多 4000 字）、`commits`（这一轮命令输出里 `git commit` 打出的提交号）、`woke`（这一行有没有叫醒派它的会话） |
| `handoff` / `stuck` | `handoff_submit`（`stuck: true` 时是 `stuck`） | `squad`、`session`、`task`、`project`、`text`（交接全文）、`woke` |
| `squad` | 起了、换领队、改名改档 | `event`（`started` / `lead` / `changed` / `ended` 归档 / `restored` 恢复 / `topic` 加到专题、换专题或移出专题，R5-10：`before`、`topic` 是专题 id 或 null；`background` 小队背景或「人定的」变了，R5-27：带 `background`（新的全文，"" 是删了）和 / 或 `decided`（新的整份））、`by`（调度的会话 id，或 `"person"`：人在面板上；`background` 也可能是领队的会话 id：它记「人定的」）、其他看 `event` |
| `grant` | 能力变了 | `by`、`before`、`after` |

| `assign` | 队员被派活（12-16，R6-22）：开出来的第一条消息（`desk_session_start`、`desk_task_create` 带 `text`、领队的 `session_start`），和带 `item` 派下一件活的 `desk_message`、`session_send` | `squad`、`session`（`item` 是派的这件）、`task`、`project`、`by`（写这条的领队或调度的会话 id）、`via`（用的工具名）、`text`（写的原文，不含角色卡和 Studio 加的那几行；最多 20000 字）、`truncated?`（截了才有：原来多少字）。排着队时又改写、撤回的不回写 |
| `person` | 人直接对**队员**说的话（12-04，第二批 a）：写在它这一轮的 `turn` 行前面，一条消息一行 | `squad`、`session`、`task`、`project`、`text`（原文，最多 2000 字）。不算的：别的会话发来的、回报和留言（有 `origin` 的）、调度和领队的「传话」（`【…传话：…】` 开头）、「设为领队」时那句（`【调度把你设为…】`）、Studio 附在消息后面的角色卡变化；它的第一句话（开它的人写的）也不算 |
| `asked` | 小队里的会话用 `decision_request` 问人（A4，12-04） | `squad`、`session`、`task`、`project`、`decision`（提问的 id）、`question`、`options` |
| `told` | 领队用 `desk_tell` 告诉人一件事（R4-14） | `squad`、`session`（`item` 是哪件事）、`task`、`project`、`text` |
| `mode` | 人在小队页改了队员的档位（R4-14） | `squad`、`session`、`task`、`project`、`by`、`before`、`after` |
| `answered` | 人答了、不答了，或者它自己撤回 | `squad`、`session`、`task`、`project`、`decision`、`state`（`answered` / `declined` / `withdrawn`）、`answer?`、`reason?` |

知会（`decision_request` 带 `notice`，R4-23）也写这两行，带 `notice: true`；人点「知道了」时 `state` 是 `seen`，写了字是 `answered` 带 `answer`。

模型用自带的工具提问（AskUserQuestion、Codex 的 request_user_input，R4-14）写同样的 `asked` / `answered`，用 `questionItem`（对话里那一条的 id）代替 `decision`；计划审阅和表单不写。

读的一方遇到不认识的 `type` 跳过。`asked` / `answered` 都不叫醒领队（`woke` 不写）。

### 提问卡片上加的（A4）

- `DecisionRequest.squad?: { id: Id; name: string; item: string | null; role: "领队" | "队员" }`：问的时候从小队记录里抄上（会话后来离开小队，卡片照样标得对；小队改名时还没回答的跟着改，12-08）。调度直接派的队员：`id` 是 `"desk"`，卡片上写「调度派的队员」。

### 回报文件（A3、A4）

`<工作台>/_amo/reports/<小队 id>/<YYYY-MM-DD>.jsonl`，一行一件事：

```json
{"type":"turn","at":"2026-12-03T08:12:30Z","squad":"sq-3f2a","session":{"id":"s-…","title":"R3-4 · 小队方案","role":"队员","mode":"半自动","item":"R3-4"},"task":{"id":"task-…","title":"工作台迭代"},"project":"AgentMonitorOverlay","turn":7,"state":"done","reply":"……（最后一段回复，最多 4000 字）","commits":["5b7e9ae3"],"woke":false}
```

- `type`：`turn`（一轮结束）、`handoff`（`handoff_submit`，带全文）、`stuck`（卡住，带原因）、`asked` / `answered`（A4 的提问和答案）、`grant`（能力变了，谁改的）、`squad`（起了、解散了、换了领队）。
- `state`（`turn` 的）：`done` 做完一轮、`stopped` 被人停下、`failed` 出错、`limit` 碰到额度上限在等。
- `woke`：这一行有没有叫醒领队（领队读文件时知道哪些已经在对话里见过）。

## A1 小队模板，起小队

**结论**：模板放工作台文件夹（`小队模板/*.md`），角色说明进角色卡；起小队有三个入口：调度的 `desk_squad_start`、新建任务页的「小队」一行、任务页会话菜单里的「起小队… / 设为领队」。

- **起一个领队会话** = 在某个任务里开一个会话（或者把已有的会话设为领队），记一条小队记录，角色卡里加小队那一节。第一句话是要它做的事，不是角色说明。
- **角色卡里小队那一节**（`features/guide/role.ts` 的 `cardOf` 加一段）：
  - 领队：「你是小队「AMO 维护」的领队」+ 模板正文 + 区域文件夹的绝对路径 + 回报文件在哪、怎么读 + 现在的队员（名字、档位、最后一轮的状态）+ 有哪些派活能力（没有的找调度补）。
  - 队员：「你是小队「AMO 维护」的队员，领队是会话 X，这件事是 R3-4，档位：半自动」+ 模板里这一档给队员的话。
  - 角色卡变了（换档、加能力、换领队、模板改了），下一条消息照现在的 `roleUpdate` 告诉它。
- **为什么不用第一句话交角色说明**：压缩后就没了；而且人自己起小队时第一句话要留给「要做的事」。代价是 Claude 的 MCP 说明变长：领队的角色说明控制在几 KB，只有领队和队员带，别的会话不变。
- **为什么模板不放数据库**：调度改模板就是写文件，不用新加「改模板」的工具和界面；有 git 历史；领队可以自己读全文。能力（权限）不跟着文件走，见 A2。

改哪些文件（第一批实际改的）：

- host：`core/squads.ts`（新：小队记录的 KV、`squadPlace`、领队和队员的那一节角色卡），`features/desk/templates.ts`（新：模板解析、两份自带模板的正文），`features/desk/squads.ts`（新：`SquadKeeper`，模板读取和种下、小队记录的增改、队员加入、回报行、`_amo/squads.json`），`features/desk/service.ts`（`desk_squad_start` / `update` 的做法、`caller` 按能力放行、开队员时带档位），`features/desk/mcp.ts`（两个新工具、开会话的三个工具加 `mode` / `item` / `report` 三选一），`features/desk/routes.ts`（`GET /api/desk/squads`、`PATCH /api/desk/squads/:id`），`features/guide/role.ts`（角色卡里小队那一节），`core/role.ts`（角色卡变了的判断带上小队）。
- protocol：`desk.ts`（`SquadMode`、`DeskCapability`、`ReportWhen`、`SquadView`、`DeskSquads`、`SquadTemplateInfo`），`api.ts`（两条路由）。
- ui：`desk/SquadsPanel.tsx`（新：最简的小队面板）、`desk/DeskPage.tsx`（头上的「小队」按钮）。
- 第二批（12-04）：protocol `desk.ts`（`SquadStartInput`、`DecisionSquad`，`SquadTemplateInfo` 加 `tools`、`mode`）、`api.ts`（`POST /api/desk/squads`）；host `features/desk/service.ts`（`startSquadByPerson`，和调度的 `startSquad` 共用 `squadSpec` / `makeLead` / `squadStarted`；`leadTask`：领队当它任务的主控）；ui `desk/SquadStart.tsx`（新：模板、小队名、领队能用的三行，「设为领队」「起小队」两个对话框，新建任务页的「小队」一行），`task/SessionHead.tsx` + `task/TaskPage.tsx`（会话菜单两项），`newtask/NewTaskPage.tsx` + `newtask/draft.ts`（「小队」一行：先建空任务，再 `POST /api/desk/squads` 开领队；被拒时把空任务归档掉）。

起小队时模板里的 `permission`、`effort` 只是默认：比调度自己的权限宽（不许），领队就用调度的；模型没有这个思考强度，就用模型默认的。调度自己写的照旧，不对就报错。新开的领队和队员，角色卡里小队那一节同时放在第一句话前面（Claude 的 MCP 说明在会话记录建好之前就生成了）；已有的会话设为领队时，那一节随这条消息的「角色变化」带进去。

界面（原型 `out/desk-iter/squads.html`；12-03 批注 10 之后只做了最简的那一部分）：

- **小队面板**（做了）：工作台页面头上「主控对话」旁边的「小队 N」，模板有坏的时带一个红点，点开一个对话框。每个小队一行：名字、模板、领队会话（点了打开它的任务）、项目 · 任务 · 队员默认档 · 队员数、五个能力的勾选（A2）、「解散…」（再点一次「解散」才生效）。下面是模板清单，坏了的标红写哪一行、为什么。勾选和解散都写进这个小队的回报（`by: "person"`）。截图 `screenshots/studio/desk-squads.png`、`desk-squads-dark.png`。
- **不做**（批注 10；队员列表 12-07 改成做，只有名字和状态）：每人在干什么、最后一轮、回报流水 —— 工作台页面读 `_amo/squads.json` 和 `_amo/reports/` 自己画。
- **起小队对话框**（12-04 做了）：任务页会话菜单「起小队…」。模板（单选，显示 `brief`，坏的灰掉标红）、小队名（不填用模板的）、领队能用（默认按模板的 `tools` 勾好），下面是和「新会话」一样的名称、交代领队（必填）、模型、审批、MCP。开出来的会话是领队，也是这个任务的主控。截图 `desk-squad-start-dialog(-dark).png`。
- **设为领队…**（12-04 做了）：会话菜单，对当前会话。模板、小队名、领队能用，加一句「顺带说」（可不写：不写就等人下次在对话里发消息，角色卡随那条消息进去）。它已经是领队时只说一句「已经是小队「X」的领队了」。截图 `desk-squad-lead-dialog(-dark).png`、菜单 `desk-squad-menu.png`。
- 会话菜单里这两项只在测试功能「工作台」开着、不是远程任务的副本、任务没归档、不是工作台主控自己的任务时有（主控任务里开的是调度的队员，Host 也会拒）。
- **新建任务页**（12-04 做了）：工作台开着、在「在这台电脑上」时，「先问」下面多一行「小队：不起 | 通用小队 | AMO 维护…」，选了模板下面出现领队能用的勾选；开始后第一个会话就是领队（角色卡在第一句话前面）。不能放进待办，接续已有会话时不显示。截图 `desk-squad-new-task(-dark).png`。

测：

- 单测（`desk/squads.test.ts`）：模板解析（好的、各种坏的、正文过长）；自带模板不覆盖已有文件；起小队（新会话、已有会话）；角色卡里有小队那一节、领队和队员的不一样；模板改了角色卡跟着变、改坏了用上一份。
- e2e（`desk.spec.ts` 加一段，或新的 `desk-squads.spec.ts`）：mock 模型照 `[[mcp: desk_squad_start …]]` 起小队；面板里出现这张卡；在新建任务页选「通用小队」开始，`amo_whoami` 的角色卡里有小队那一节；截图看面板和对话框（浅色、深色）。

回滚：删 `core/squads.ts`、`features/desk/squads.ts`、`features/desk/templates.ts`、`ui/src/desk/SquadsPanel.tsx` 和上面几处注册；KV `desk:squads`、`desk:squad-members`、`desk:squad-last` 和 `小队模板/` 留着不碍事。

## A2 派活工具按需给

**结论**：`desk_*` 从「只认调度一个任务」改成「调度全有，领队按小队记录里勾的给」。能力存在 Studio 数据库的小队记录里，不在模板文件里；界面在小队面板上勾；调度用 `desk_squad_update` 补，不用人同意，但每次改都写进回报文件、面板上看得到。

- 能力就是现在的 5 个工具，一个能力一个工具：建任务（`desk_task_create`）、开会话（`desk_session_start`，任何任务）、传话（`desk_message`）、归档会话（`desk_session_archive`）、归档任务（`desk_task_archive`）。不预设边界：勾了「建任务」就能在任何项目里建。
- 别的 AMO 工具组（值守、问题页、中转、项目管理……）本来就能用 `amo_tools` 自己加载，要人批的照样要人批；模板和小队记录里的 `groups` 只是起来就带上，省一次加载。
- `features/desk/service.ts`：`lead(sessionId)` 改成 `caller(sessionId, capability)`：调度的会话都行；小队领队看 `grants`；不然报「小队「X」没有「建任务」：找调度补，或者在工作台的小队面板里勾上」。`listedFor` 跟着改：领队只列它有的那几个，没有的不列（省 MCP 的大小）。现有的边界照旧：不在工作台自己的项目里建任务，不归档调度的任务，不归档自己。
- 新工具（只列给调度）：
  - `desk_squad_start`：`template`、`project`（新领队在哪个项目干活，归小队、不进任务，12-07 改）或 `sessionId`（把已有会话设为领队，留在原任务里）、`text`、`model` / `effort` / `permission`、`grants`（不写 = 模板的）、`name`；
  - `desk_squad_update`：`squadId`（写名字也行，重名时拒绝，12-08）、`grant` / `revoke`（能力）、`name`、`lead`（换领队）、`end: true` 归档、`end: false` 恢复（12-07）。
- 改了能力，领队下一条消息之前工具清单就会换（`mcp/slim.ts` 现在就这样），角色卡也说一句「你现在能……」。
- 队员不给 `desk_*`。要给的话以后再说。

改哪些文件：`features/desk/service.ts`（`caller`、`listedFor`）、`features/desk/mcp.ts`（说明里「工作台主控 only」改成「调度，或者给了这项能力的领队」，两个新工具）、`features/desk/squads.ts`（`grants`）、`mcp/groups.ts`（`GIVEN_AS_BEFORE` 加两个新工具名）、`mcp/names.ts`（`AUTO_APPROVED_WRITE_TOOLS` 加上）、ui 的小队面板。

测：单测，领队只列它有的工具、调用没给的报错、调度改了下一次列出来就变；e2e，在面板上取消「建任务」后 mock 领队调 `desk_task_create` 被拒，错误里写着去哪补。

回滚：`caller` 退回 `lead`（只认调度），删两个新工具。

## A3 每轮回报由平台写文件，叫醒条件可选

**结论**：小队里的会话（领队、队员）每轮结束，Host 往 `_amo/reports/<小队>/<日期>.jsonl` 追加一行，不经过模型。开会话的 `report` 从开 / 关改成三选一：**每轮**（`each`，现在的样子）/ **只在交接或卡住时**（`handoff`）/ **不叫**（`none`）。文件按小队分目录、按天一个，留 14 天。

- 起队员时不写 `report`：三档都是 `handoff`（12-04 用户定；以前自动档是 `each`）；手动档另外是 `forPerson`（会话像人自己开的，人直接在里面聊）。要每轮叫醒就写 `report: each`。
- `report` 照旧接受 `true` / `false`（= `each` / `none`），`session_start` 和 `desk_*` 三个开会话的工具都认。`forPerson` 现在不许带 `report`，改成可以带 `handoff`（手动档要这个）。
- **「卡住」怎么认**，满足一条就算，叫醒领队（`handoff` 档），写一行 `stuck`：
  1. 这一轮出错停了（`failed`）；
  2. 碰到额度上限在等（会话有 `wake.limit`；到点 Studio 自己接着跑的，也照样先叫醒领队，让它知道这件事停了多久）；
  3. 队员自己说卡住了：`handoff_submit` 加一个可选的 `stuck: true`（「卡住了：原因」）。
  - 人在对话里停下（`stopped`）不算卡住：人正在管它。等人批准（`awaiting-approval`）也不算，人那边有弹窗；以后真有「人一直没批」的情况再加超时。
- **叫醒**还是走现在的 `checkReport` → `matters.post`（委派事项里的一条消息），只是多一步判断要不要发；`handoff` 档平时只写文件，`handoff_submit` 或卡住时才发（发的内容是交接全文或卡住的原因，加最后一段回复）。
- **写哪些会话**：小队里的（领队、队员）和调度派出去的。别的会话不写（文件不是给所有会话记账的）。工作台没建或者关着：不写文件，叫醒条件照旧管用。
- **这轮的提交号**：这一轮里命令的输出中 `git commit` 打的那一行（`[分支 abc1234] …`，worktree 里提交的也抓得到）。抓不到就是空的，不会编。（原来还想加「项目文件夹这一轮开始和结束时 `HEAD` 之间的提交」，第一批没做：要在每轮开始时记 `HEAD`，跑 git 也有开销；只靠命令输出够用时就不加。）
- **保留**：每天第一次写的时候（和 Host 启动时）删掉 14 天前的文件。`_amo/` 不进 git，所以不会把历史撑大。
- 领队怎么读：角色卡里写明路径；`_amo/squads.json` 里每个队员有最后一轮的时间和状态，先看这个，要细节再读那一天的文件。

改哪些文件（第一批实际改的）：`features/sessions/service.ts`（`startPeer` 的 `report` 三选一、`forPerson` 可以带 `handoff`、`checkReport` 在 `handoff` 时只在卡住时发、`reportHandoff`，叫醒条件存 KV `report-when:`）、`features/collab/mcp.ts`（`handoff_submit` 的 `stuck`，交接时通知 `handoff` 档的派它的会话，小队的写一行）、`features/desk/squads.ts`（写行、提交号、清理）、`features/desk/mcp.ts`（三个开会话工具的 `report` 三选一、加 `mode`、`item`）。`session_start`（AMO 自己的，不是 `desk_*`）的 `report` 这一批没改，还是开 / 关。

测：单测，三种叫醒条件（每轮、只在交接或卡住、不叫）各走一遍；`failed`、额度、`stuck: true` 叫醒，人停下不叫醒；回报行的字段、提交号从命令输出里抓、超过 14 天的删掉；工作台关着不写文件。e2e：半自动的队员一轮做完领队对话里没有新消息、回报文件里有一行，`handoff_submit` 之后领队收到消息。

回滚：删掉对 KV `report-when:` 的读取就是每轮（原来的样子）；删 `features/desk/squads.ts` 里写行的部分。

## A4 队员直接问用户

**结论**：提问卡片上标「小队「AMO 维护」· R3-4 …」（弹窗和 Focus 都标），用户答完或不答，Host 往这个小队的回报文件里写一行 `answered`（问的时候写一行 `asked`），不叫醒领队。

- `requestDecisionFromSession` 问的时候查这个会话是不是小队成员（`core/squads.ts` 的 `squadTag`），是就把小队名、角色和「哪件事」（队员的 `item`，没有就用任务名）抄进 `DecisionRequest.squad`。
- 写行（做的时候改了地方）：不在 collab 里写，工作台听 `decision.upserted` 事件（`features/desk/service.ts` 的 `watch` → `SquadKeeper.decision`）：新开的写 `asked`，答了、不答、撤回写 `answered`；AI 改过问题（`editedAt`）不再写一行。collab 不依赖工作台这个功能。答案本身照旧回到问的那个会话。
- 卡片上（`collab/DecisionPanel.tsx` 的 `squadLabel`）：弹窗的小标「小队「AMO 维护」· R3-4 · 等你决定」，下面写「答了发回提问的会话，也记进小队的回报（不叫醒领队）」；会话里的记录、任务页右栏「其他会话待决策」、Focus 的卡片都标「小队「X」· 哪件事」（领队问的是「小队「X」的领队 · 任务名」）。截图 `desk-squad-decision(-dark).png`。
- 自动档的队员该问领队，这写在模板给自动档的话里，代码不拦。

改哪些文件：`features/collab/service.ts`（问和答的时候各多一步）、protocol `entities.ts`（`DecisionRequest.squad`）、ui `collab/DecisionPanel.tsx` 第 69 行那个来源小标（现在写「AMO MCP · 非阻断」或协作的名字）、Focus 里的那一行、`features/desk/reports.ts`。

测：单测，小队队员的问题带 `squad`、答完写一行、领队没收到消息；e2e，卡片上看得到小队名，截图。

回滚：删 `squad` 字段和两处写行；卡片退回原来的小标。

## 第二批：AMO 维护领队用下来提的五条（12-04）

调度转来的，每条我判断怎么做，(b) 问了用户。

- **(a) 领队看不到人直接对队员说的话**（它把照人的话做事的队员当成越权叫停了）：回报里写 `person` 行（见「对外接口」）；队员交接、卡住叫醒派它的会话时，消息末尾附「这段时间人直接对它说过的话（N 条）：它照这些做的，不算越权」，最多 8 条、每条一行最多 600 字，更早的写「前面还有 N 条，见它的对话」。哪些算人说的，两处一个判断（`core/squads.ts` 的 `personTyped`）；附在叫醒消息里的那部分对所有用 `session_start` 开的、交接时才叫醒的会话都管用，记到了哪一条在 KV `report-person:<会话>`。按消息的顺序（`seq`）记，不按时间：有的 runtime 把这条消息存在它那一轮的后面。
- **(b) 自动档每轮叫醒领队太碎**：用户定了，见「用户定的（12-04）」。改了 `desk_session_start` 的默认、角色卡里三档的话、`desk_*` 工具的说明、自带模板里的一句、`seed.ts` 里调度的说明。
- **(c) 领队归档不了它替人开的会话**：`session_archive` 放行「你小队里的队员」（`core/squads.ts` 的 `memberOfLead`），不只是自己用 `session_start` 开的；替人开的会话也算它的队员（手动档）。别人替人开的照旧拒。
- **(d) 换任务主控时小队会话收到「你不再是这个任务的主控」**，看不懂：领队起小队（人起或调度起）时，它就是它任务的主控（人在菜单里另选过、那个会话还在的不动）；任务主控换走时，小队里的会话收到的是「这个任务的主控换成了会话「X」：……你在小队里的角色没变，照角色卡小队那一节做」，当上主控时也说明这只管任务里的结果和来信先给谁。
- **(e) `mailbox_mark` 返回的待处理只有一行摘要**：加 `full: true`，待处理的消息给全文。改动小，就做了。

验证里补的第一批「没验」：额度上限算卡住、命令输出里抓提交号（单测）。真模型下的角色卡、工具清单刷新还是没验。

## 工作量和分批

| 项 | 工作量 | 依赖 |
|---|---|---|
| 小队记录 + `_amo/squads.json` + 角色卡那一节 | 中（半天） | 无 |
| A1 模板文件和两份自带、`desk_squad_start` / `update` | 中（半天） | 小队记录 |
| A1 界面：小队面板、起小队对话框、新建任务页一行、会话菜单 | 大（一天） | 上面两项 |
| A2 能力按需给 | 小到中（半天） | 小队记录 |
| A3 回报文件、三种叫醒条件、卡住、提交号、清理 | 中（一天） | 小队记录（写文件那部分）；叫醒条件本身不依赖 |
| A4 提问卡片标小队、写一行 | 小（两三个小时） | 小队记录、A3 的写行 |

合计三天多，每批都要再加上验证（单测、相关 e2e、截图）。

**建议分两批**：

1. **第一批：能派活、省 token**。小队记录 + 模板文件 + `desk_squad_start` / `update` + 角色卡 + A2 + A3 + 小队面板（只读加勾能力、解散）。做完后，调度就能把过渡期已经在跑的 AMO 维护领队「设为领队」、给它派活的能力，队员按档位叫醒它，回报都在文件里。这一批解决的是现在最卡的两件事：领队没有派活工具，以及每轮都把领队叫醒。
2. **第二批：人自己起小队，问题标来源**。起小队对话框、新建任务页的「小队」一行、会话菜单的「起小队… / 设为领队…」，A4。

第一批做完先让用户用 AMO 维护小队跑一两天，再做第二批，界面可以照用下来的情况改。

## 回滚（总的）

关测试功能「工作台」即停：小队面板、角色卡里小队那一节、`desk_*` 工具、回报文件都没有了，会话照常（已经开出去、叫醒条件是「只在交接时」的会话照旧，`handoff_submit` 时叫醒）。删代码：`core/squads.ts`、`features/desk/squads.ts`、`features/desk/templates.ts`、`ui/src/desk/SquadsPanel.tsx`，以及 A1–A4 各节列的那几处。数据：KV `desk:squads`、`desk:squad-members`、`desk:squad-last`、`report-when:`、`report-person:`、`desk-report-person:`、工作台里的 `小队模板/` 和 `_amo/reports/` 都可以留着。

## 要用户定的（带建议）—— 12-03 全按建议定了

1. **模板放哪**：工作台文件夹 `小队模板/*.md`（建议：调度改模板就是写文件，有 git 历史），还是 Studio 数据库（要另做改模板的界面和工具）。能力（权限）不管选哪种都放数据库。
2. **角色说明怎么交**：角色卡（建议：压缩后还在，变了会告诉它），还是第一句话（简单，但压缩后会丢）。
3. **调度给领队加能力要不要人同意**：建议不用（调度本来什么都能做，加能力等于把它的一部分活交出去），但每次都写进回报文件、面板上看得到。要同意的话，就是一张提问卡片。
4. **回报文件留多久**：建议 14 天（可选 7 / 14 / 30）。
5. **「卡住」**：建议只认出错、额度上限、队员自己说卡住这三种；人停下、等人批准不算。要不要加「等人批准超过 N 分钟也算」。
6. **先做哪一批**：建议先做第一批（领队能派活、省 token），用一两天再做第二批（人在界面上起小队、问题标来源）。
7. **自带的两份模板谁来写正文**：建议我写一版框架（三档给队员的话照上面），AMO 维护那份的具体规则由调度照工作台 `AMO维护/README.md` 补，因为那些规则在工作台里，经常变。
