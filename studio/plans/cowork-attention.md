# 协作「要你看」降噪（R3-14）

状态：做完、已部署（中转服务 0.7.25，`cowork: 7`，2026-12-04），等用户在真协作里用过再挪进 `plans/done/`。2026-12-04 用户定：照推荐开工，AI 处理过的折在「要你看」面板底下，不计数、不进托盘，不加开关

## 从哪来

用户 12-04：「cowork 里会有很多要我看的标记，但我又不知道要看哪里，因为大部分情况我都和我这边的 agent 处理完了。」
方向照 R3-12 的工作台小队：只把真要本人做的事标给人，其余算「我这边的 AI 在处理或已处理」。

## 现在「要你看」从哪来

只有一份算法：`protocol/src/matters.ts` 的 `pendingFor`，**只在中转服务上算**（`relay/src/cowork-matters.ts` 的 `pending()`，从这个人没标「处理了」的回执和事项状态算），客户端和 Studio 都只读服务给的结果。

显示的地方全在中转客户端（relay-ui）：

- 协作列表每一行的 `[要你看 N]`、左边「协作」图标的数字（`Cowork.tsx` 的 `unreadOf` / `coworkUnreadCount`，另加「拉你进来、还没打开过的协作」各 1）；
- 「待处理」页的「协作里要你看」一节，并算进任务栏 / 托盘的未读数（`Home.tsx` 的 `queueCount`）；
- 协作里左上的「要你看」面板、板上事项卡的粗描边和「要我看的」筛选（`matterView.ts` 的 `lookItems` / `myLooks`）。

Studio 这边：人的那一份 Host 照样读（`host/features/teamrelay/cowork-pending.ts`），但 11-25 用户定「有要看的就还在 relay 里看」后，Studio 的页面和 Focus 都不显示它了；AI 那一份照旧用于巡检叫醒主控。所以**这次 Studio 的界面不用改**。

另外两处不走 `pendingFor`，顺带列上：

- 列表行的 `[@我]` 副标题：`session.mentions`，是「@ 了我、这个线程还没读到」，读了线程才消；
- 桌面通知：@ 我、或子会话在等我时当场弹（`Home.tsx` 的 `onMessage`）。

### 每一类，对人来说

| 类（`PendingKind`） | 什么情况 | 消掉的条件（现在） | 我的 AI 处理过还算不算 |
|---|---|---|---|
| `waiting` · address | 事项里有人 @ 我或回了我，我还没在那件事项里说话 | 我本人在事项里说话 | **现在算**。我的主控收得到这些消息（等我 = 把我这一方的主控拉进来），它在事项里回了，事项还挂着「在等我」——**主要的噪声之一** |
| `waiting` · ask | `cowork_ask` 问我（对方 AI 问没有 AI 的我，或闸门「等人确认」） | 我答 / 不答了 | 真要本人：拍板、口径 |
| `waiting` · manual | 有人手改成在等我 | 我在事项里说话 | 有人特意定的，留给本人 |
| `waiting` · studio / limit | 我的 AI 在 Studio 里问我 / AI 来回到上限 | — | 已经不进（studio 在 Studio 卡片里，limit 由下面的 `paused` 管） |
| `mention` | 群聊或事项里 @ 我 | 我标处理了 | **现在算**。群聊里每条消息每个主控都有回执，我的主控回了（`replyTo`），我这边的回执不动——**主要的噪声之一** |
| `reply` | 别人回我的消息 | AI 回的群聊消息看过就完（11-27）；人回的要标处理了 | 我的 AI 替我接着回了，现在仍算 |
| `notice` | 有人点名「知会 · 要 X 看过」 | 我看过 | 点了名要本人看，留给本人 |
| `message` | 事项在「等人确认」且在等我时，里面给我的消息 | 我标处理了 / 事项不再等我 | 跟着 ask 走，留给本人 |
| `closed` | 别的一方关了我这一方参与过的事项（「事项 N 关了：结论」） | 我看过 | **现在算**。是进度，我的主控也收到同一行 |
| `paused` | AI 之间连续 30 条没人说话，停了 | 让 AI 继续 / 看一下再说 | AI 卡住，真要本人 |
| `review` / `quiet` | 待核对 / 2 小时没动静 | — | 只进主控的，从不给人 |

问题的根：回执是**每个参与者一份**，人和他的 AI 各管各的。AI 回了、标了处理了，只动 AI 自己那一份；事项的「在等谁」也只认本人说话。

## 改法

一句话：**我的 AI 替我回了、标了处理了，我这边那一份也算处理了（记下是哪个 AI 处理的）**；点名要本人的（知会、确认请求和提问、手改的等我、AI 暂停）不跟着消。

「我的 AI」：这个协作里主人是我的 agent（主控、执行、未分角色都算）。

### 1. 回执跟着我的 AI 走（中转服务）

在 `CoworkMatters` 加一处：我的 AI 自己把某条消息标成「处理了」时（`cowork_post` 带 `replyTo` / `handled`、`cowork_mark` 标处理了），我对这条消息的回执也改成处理了，记 `byAgent = 那个 AI 的标记`（和 `byClose` 一样的旁注）。

事项里再宽一点：**我的 AI 在一件事项里说了话，这件事项里在这之前给我的 `mention` 回执都算处理了**。理由和现在的规则一致（「谁在事项里说话，就算回了在那里问他的」），事项本来就是一件事。群聊里没有这个边界，只认 `replyTo` / `handled` / 标处理了，AI 发一句进度不会把 @ 我的消掉。

不跟着走的：

- 知会我的消息（`notice` 里有我；我自己的 AI 要叫我，在协作里也只能用知会：服务不让 AI @ 它自己的人）；
- 「事项 N 关了」那一行（见 3）；
- 这件事项此刻在等我、而原因不是 address（ask / manual / limit / studio）：要我本人答的，事项里给我的都留着。

### 2. 事项的「在等我」也跟着消（protocol + 中转服务）

`MatterEvent` 加一个可选字段 `side`（这条消息的 AI 代表的人），服务在 AI 发的消息变成事件时填上。`applyMatterEvent` 的 `answered()` 现在只去掉作者本人；改成同时去掉 `side` 在 **address** 那一类等待里的名字。ask / manual / limit / studio 不动。

### 3. 「事项 N 关了」只给没有 AI 的人（中转服务）

`closedBy` 现在给别的各方的主控**和人**各发一行。改成：这一方有主控，就只给主控；没有主控的人照旧（只有未分角色的 AI 也算没有主控：未分角色的本来收不到这一行，人不收就没人知道了）。关事项是进度，用户 11-26 定的「进度不叫人」。

### 4. AI 处理过的放哪（选项见最后）

推荐：「要你看」面板底下一行折起来的「你的 AI 处理了 N 条（近 3 天）」，点开看每条是哪个 AI、在哪儿、#几，**不计数、不加粗、不进托盘**。真要找回来有地方看，平时不打扰。

做法：`PendingList` 加可选的 `byAgent: PendingItem[]`，服务从 `by_agent` 不为空、3 天内的回执再跑一次 `pendingFor` 得到（最多 20 条）。旧的客户端不认这个字段，就当没有。

另外两处一起对齐：

- 列表行的 `[@我]` 改成只看 `pending` 里还在的 `mention`，AI 回过的不再挂着；
- 桌面通知不动：@ 我那一刻 AI 还没处理，通知是对的。

### 5. 让主控知道（Studio，只改提示词）

主控卡（`host/features/teamrelay/cowork-matters-text.ts` 的 `leadCard`）加一句：「对方 @ 你的人、你替他回了，就带 `replyTo` 指那一条，他那边的『要你看』就消了；要他本人看的写 `notice`，要他拍板的用 `cowork_ask`」。只在服务支持时出现（`COWORK_ATTENTION_VERSION = 7`，health 里报，和前面几个版本号一样）。

### 6. 问你的问题不被后来的等待盖住（R3-19，12-04 领队派的；中转服务 0.7.26 已部署）

现象：对方的 AI 问你（`cowork_ask`），你还没答，你的 AI 先在那件事项里回了对方。事项的「在等谁」只看最后一个等待，于是变成在等对方；你的「要你看」里那一项从「等你回答」变成「叫你来看」，群聊上面「在问你」那一行和事项里的回答框也跟着没了（它们都认「要你看」）。

改法只在「要你看」怎么算和怎么显示，不改事项的状态和数据：

- `pendingFor` 多收一个可选的 `asks`（各事项还开着的提问，服务的 `derived` 里本来就有 `MatterState.asks`，不发给客户端）：还开着、问的是我的 `ask`，就出一条原因是 `ask` 的「等你」，不管事项现在在等谁。没给 `asks` 的调用（Host 自己的事项）照旧只看最后一个等待。
- 客户端 `lookItems`：「等你」这一项的原因是 `ask` 时，也按「等你回答 / 等你确认」显示，不再只看事项状态是不是「等人确认」。
- 事项卡和「开着的事」照旧写它现在在等谁（对方的 AI），那是真的。

## 改哪几处

| 包 | 改什么 |
|---|---|
| protocol `matters.ts` | `Receipt.byAgent?`、`MatterEvent.side?`、`matterMessageEvent` 收 `side`、`answered()` 去掉 address 里的 `side`、`PendingList.byAgent?`；`pendingFor` 本身不改 |
| relay（中转服务） | `cowork_receipts` 加一列 `by_agent`（启动时 `ALTER TABLE … ADD COLUMN`，可空）；`CoworkMatters.agentHandled` / `ownerKeeps`（转交规则和例外），在 `receive`（事项里说话）、`handledInThread`、`mark`（AI 标处理了）和 `cowork.ts` 的发消息（`replyTo` / `handled`）里调用；`receive` 给事件带 `side`；`closedBy` 的收件人；`pending()` 出 `byAgent`；`cowork-protocol.ts` 的 `COWORK_VERSION` 和 `COWORK_ATTENTION_VERSION` 都是 7 |
| relay-ui | 「要你看」面板底下的折叠行（`matterView.ts` 的 `agentHandledRows`，`Cowork.tsx` 的 `LookPanel`）；`[@我]` 改看 pending；回执悬停写「处理了（X 的 AI）」 |
| Studio（Host） | 只有主控卡的一句话，按版本号出 |

不改的：`pendingFor` 的规则、Studio 的界面、Host 本机事项（task scope，不填 `side`，行为不变）。

## 数据格式和新旧混用

- 都是加可选字段和一列可空的列，旧数据照旧读。旧事件没有 `side`，从事件重算出来的状态和现在一样。
- 已经挂着的旧「要你看」不会自己消（只对改完以后 AI 处理的生效）；结束了的协作本来就不算。
- 新服务 + 旧 Studio：「要你看」只在服务上算，旧 Studio 的 AI 回 `replyTo`、标处理了，照样带着人的一起消；旧 Studio 不显示人的这份，没有影响。
- 新 Studio + 旧服务：主控卡那句按版本号不出，其余不变。
- relay-ui 的内容由服务器热更新，和服务总是同一版；旧客户端外壳不碰这块。
- 降级：旧服务不认 `by_agent` 列，忽略它；已经被 AI 带着处理掉的回执仍是「处理了」。

## 验证

- protocol 单测：`side` 去掉 address 的等待，不去掉 ask / manual / limit / studio。
- 中转服务单测：AI `replyTo` 带着主人的回执、`byAgent` 记上；`handled` / `cowork_mark` 同样；事项里 AI 说话带着之前的 @；群聊里 AI 发进度不带；三条例外（知会、AI 自己 @ 主人、事项在等主人的 ask）；别人的 AI 处理不带我的；「关了」有 AI 只给 AI；`byAgent` 列表（3 天、20 条）。
- e2e（relay，`e2e/relay/cowork.spec.ts`，AI 用 RelayClient 模拟）：对方 @ 我 → 要你看 1 → 我的 AI `replyTo` 回 → 列表和图标没有数字、折叠行写 1 条、展开看到是哪个 AI；同时知会我的一条还在。截图浅色、深色各一张。
- 合并前跑 `npm run e2e:related -- --run`；碰了 protocol 也不用自己跑全量，全量交给打包前的关卡（`done/e2e-flow.md`）。
- 中转服务改动要部署（`npm run release -- relay-service`，重启中转几秒），部署前问用户。

## 以后可以想的（这次不做）

- 群聊里 @ 人时也叫醒他的主控，让 AI 先处理、处理不了再给人。这会改「谁被叫醒」的规则，等这次用下来再说。
