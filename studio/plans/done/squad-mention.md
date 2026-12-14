# 小队里的 @：领队设定队员的模型，队员设定子会话的模型（R6-8）

> 状态：做完（2026-12-14，AMO 维护第 6 轮 R6-8）。查过的代码：`ui/src/attach/useMentions.tsx`、`attach/mentions.ts`、`host/src/features/sessions/service.ts`（`startPeer`、`setupOf`）、`sessions/mcp.ts`（`session_start`）、`desk/mcp.ts`（`desk_session_start` 的 `startFields`）、`desk/service.ts`（`startSession`、起领队）、`mcp/groups.ts`（`sessionGroups`）、`ui/src/squads/SquadPage.tsx`、`squads/model.ts`。@ 子会话本身的方案见 `plans/done/subsession-mention-2026-11-05.md`，小队的会话不挂任务见 `plans/squad-view.md`。

用户原话（12-14）：
> 小队里，现在无法 @ 出子session，需要加类似的功能。

## 用户定的（12-14）

- 领队 @ 出来的设定是**指定队员用的模型**：领队照它用 `desk_session_start` 派队员；队员 @ 出来的是**指定队员开子会话用的模型**：队员照它用 `session_start`。
- 「@ 到小队里已有的会话」（下面「现在断在哪」最后一段那种理解）这次不做。

## 现在断在哪

小队页、领队对话窗、会话窗口的输入框都是任务页那一个（`PopThread` → `SessionThread` → `useComposerMentions`），@ 列表也是同一个。断在三处：

1. **界面不给「开子会话…」**：`useMentions.tsx:78` 只在当前会话有 `taskId` 时给。12-07 起新起的领队和领队派的队员归小队、不挂任务（`plans/squad-view.md`），所以这些会话里打 @ 看不到它。还留在旧任务里的领队（比如「AMO 维护」最早那个）看得到。
2. **领队派队员的工具不收设定**：消息末尾那段叫 agent 用 `session_start` 带 `setup`。领队用 `session_start` 开出来的是挂在它下面的子会话，不是队员（不进小队的队员清单、没有档位、不写回报）；派队员用的是 `desk_session_start`，它的参数（`desk/mcp.ts` 的 `startFields`）没有 `setup`、`fast`。Host 的 `startPeer` 本身认小队、认 `setup`，只是这个工具没把参数开出来。
3. **半自动、自动档的队员手上没有 `session_start`**：它们开出来时工具只给 base、ask、view、mail（`startPeer` 的 `tools.only`），要开子会话得先 `amo_tools` 加载 sessions 组（手动档的队员是 `forPerson`，有）。消息里没说这一句，agent 多半会找不到工具、改用自带的子 agent。

另一种理解「@ 到小队里已有的会话」也不通：@ 列表的「会话」组只列同一项目或同一专题的（`nearbySessions`），领队在工作台文件夹、队员多在各个 worktree，项目不同，互相 @ 不到。

## 做法

- **界面**：「开子会话…」改成看会话能不能开会话：不是子 agent、没归档、在任务里**或在小队里**（`mentions.ts` 的 `mayStartSubsessions`）。会话在小队里的位置由 `SessionThread` 从状态里的 `squads` 算（领队：`squads` 里 `lead.sessionId` 是它；队员：`squadId`，或 `squadOfSession` 找得到），经 `Thread` 交给 `useComposerMentions` 的 `squadRole`。
- **领队**：@ 列表里这一项叫「派队员…」，弹窗标题「派队员」，设定带 `member: true`，标签「@队员·模型·强度」。消息末尾一段「队员的设定（」：派队员时用 `desk_session_start` 带 `setup`，不要用 `session_start`。对话里的提示行写「AMO：已附上队员设定」。
- **队员**（和队员开的会话）：照旧「开子会话…」「@子会话·…」，消息那一段多一句「你是小队的队员：工具列表里没有 session_start 就先用 amo_tools 加载 sessions 组」（半自动、自动档的队员开出来只有 base、ask、view、mail）。不在小队里的消息一字不变。
- **Host**：`desk_session_start`（和共用 `startFields` 的 `desk_task_create`）加 `setup`、`fast`，照原样交给 `startPeer`，优先级、权限规则和 `session_start` 一样（设定 > AI 写的 > 设置里的默认；人定的权限不受「不比开它的会话宽」限制）。设定存在发消息的会话（领队）名下。补充的话接在第一句话后面，标题按设定名写「人对这个队员补充的话」或「…子会话…」。
- 没有新的接口和类型，只是 MCP 工具多两个可选参数。没给领队角色卡加话：消息末尾那段和工具说明已经说了，角色卡每轮都带，不值得多占。

## 改了哪几处

| 处 | 文件 |
|---|---|
| 能不能开、派队员…、两段消息、标签 | `ui/src/attach/mentions.ts`、`useMentions.tsx`、`SubSessionDialog.tsx` |
| 会话在小队里的位置 | `ui/src/task/SessionThread.tsx`、`Thread.tsx` |
| 提示行 | `ui/src/chat/Transcript.tsx` `mentionBrief` |
| `desk_session_start` 的 `setup`、`fast` | `host/src/features/desk/mcp.ts`、`desk/service.ts`；补充的话的标题在 `sessions/service.ts` `startPeer` |

## 怎么测的

- 单测：`attach/mentions.test.ts`「in a 小队 (R6-8)」；`desk/squads.test.ts`「a 领队's 「@队员·…」 (R6-8)」（工具的参数表里有 `setup`、`fast`，否则 MCP 层会丢掉；设定的模型、权限、补充的话胜过领队写的）。
- e2e：`e2e/studio/squad-view.spec.ts`「小队里的 @ (R6-8)」：小队页领队的输入框 @ 出「派队员…」，发出去的消息带设定，mock 领队照消息调 `desk_session_start` 带 `setup`，队员的第一句话里有人补充的话；队员的输入框 @ 出「开子会话…」。截图 `screenshots/studio/squad-mention-*.png`（浅色、深色）。
- 没法自动验的：真模型领队拿到「队员的设定」后会不会照着用 `desk_session_start` 带 `setup`，真模型队员会不会先加载 sessions 组（要在真的小队里跑一次）。
