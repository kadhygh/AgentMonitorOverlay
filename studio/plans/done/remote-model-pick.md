# 远程选渠道、型号、思考强度，远程额度加 Fable（R6-35）

> 状态：做完（2026-12-19 用户定「按建议全做」；第 1 步 Fable 额度先合进 master，第 2、3 步和 3b 一起合）。手机先不跟（字段都是可选的，手机照旧能用）。下面「做法」「分几步」是动手前写的，落地时的差别：版本标记叫 `pickModel`（`REMOTE_PICK_MODEL_SINCE`），不叫 `models`；A 的开关存在 `RemoteAllowed.pickModel`。
>
> **一句话**：B（控制端）上远程任务的会话现在拿不到 A（被控端）的型号目录，只能选「渠道」，型号和强度都用 A 的默认；方案是加两条小命令（`rt.choices` 取型号目录、`rt.options` 改已有会话），`rt.start` 带上型号、强度、Fast，A 照本机会话的规则校验；Fable 每周额度 A 早就推给 B 了，是 B 的远程横条自己滤掉的，只改 B 的界面。

标注：**[码]** 读代码得到的；**[推]** 推测；**[建议]** 写这份的会话的建议，用户没确认。

## 用户 12-19 原话

「调整一个功能，远程功能在勾选了远程设置之后允许其他机器切换这个对话具体使用的模型。现在处理远程任务时，比如说使用 Claude，它其实是用默认的模型。我希望那边能直接拿到具体的细节，比如说选 Haiku 还是 Sonnet 之类的。其他电脑上的额度显示，Claude 里面 fable 的额度也加上。这里注意，其实是因为把整个 task 授权过去的，所以在 task 里面开 session，所以，在新开 session 里面选择模型，也要能支持选择具体的渠道、模型类型，还有思考强度。」

拆成三件：

1. B 能改已有会话的型号（Claude 的 Haiku / Sonnet / Opus / Fable…）和思考强度，只在 A 开了远程、授权了这个任务时。
2. B 在授权的任务里新开会话时，能选渠道、型号、思考强度。
3. B 的额度显示加上 Claude 的「Fable 每周」。

## 用户 12-19 定的

用户：「按建议全做（这次例外加两条远程命令）」。下面「要用户定的」七条都照建议：

| 事 | 定的 |
|---|---|
| `rt.*` 加新命令 | 这次例外加 `rt.choices`、`rt.options`（12-08 定过整机远程做好后「不再给 `rt.*` 加新能力」，整机远程还在 `plans/later/`，见 `plans/later/remote-machine.md`） |
| 已有会话换渠道 | 不换，照本机：只换型号、强度、Fast；要换渠道就新开会话 |
| 限制 | A 的远程设置一个总开关「允许控制端选型号和思考强度」，缺省开，不限强度、不设型号白名单 |
| 权限 | B 不能改，照 A 的远程设置 |
| Fable 额度 | 远程横条折叠和展开都显示，不看 B 的「设置 → 额度」开关 |
| 远程新建任务（3b） | 也能选型号、强度、Fast |
| 手机 | 先不跟（加的都是可选字段，手机照旧能用，型号用默认） |
| 旧版 | B 遇到旧 A（没有 `models` 标记）明确提示对方版本旧、不能选型号，不能悄悄丢掉 |

## 现在是怎样的

### 为什么只能用默认

- **B 看到的只有渠道**：A 发给 B 的是 `RemoteProfileView { id, label, runtime }`（`protocol/src/remote.ts` 的 `RemoteProfileView`），一个渠道一条，没有型号和强度 [码]。
- **B 上取不到型号目录**：B 问自己的 Host `GET /api/profiles/remote:<设备>:<id>/choices`，`config/service.ts:503` 对远程的渠道 id 直接回空列表（「its list is that device's; here it has none to offer」）。所以 B 的会话头（`ui/src/chat/SessionOptionsBar.tsx`）没有型号格子，也没有强度条 [码]。
- **已有会话改不了**：`PATCH /api/sessions/:id/options` 没有标 `remoteCopy`（`host/src/features/sessions/routes.ts:13`），B 的 Host 在 `RemoteFeature.guardRoute`（`remote/service.ts:946`）把它挡掉：「这是 X 上的远程任务：这一项要在那台电脑上操作」[码]。
- **新会话只带渠道**：B 的新会话弹窗（`ui/src/sessionpick/SessionSetup.tsx:187`）远程时只列 A 允许的渠道，下面写「思考强度和审批按那台电脑的设置」；`rt.start` 只有 `{ taskId, profileId, text?, uploads?, mcp?, title?, by? }`（`RemoteCommandBodies`）[码]。
- **A 开会话时怎么定型号**：`grants.ts:518` 的 `rt.start` 只把权限（A 远程设置里的）和 MCP 放进 options，交给 `tasks.addSession`；`TasksFeature.withDefaults`（`tasks/service.ts:312`）用 A 的「设置 → 模型」里这个渠道的默认型号和强度补上，没设就是 CLI 自己的默认（Claude Code 的 `default`）[码]。这就是用户说的「其实是用默认的模型」。
- **已有会话**：用 A 上开它时选的型号。A 推给 B 的 `Session` 里带着 `options.model / effort`（`copies.ts:261` 的 `putSession` 原样保留 options），只是 B 没有目录，显示不出型号名和强度 [码]。
- **分支**：B 发起的分支用原会话的型号，`copies.ts:573` 明确拒绝带型号（「远程任务的分支用原会话的模型和设置」）[码]。这次不动。

### 本机会话能选什么（远程要对齐的）

- 会话头：**同一个渠道里**换型号、强度、Fast（Codex）、权限，`PATCH /api/sessions/:id/options`；Claude 立即生效，Codex 下一轮生效 [码]。
- **已有会话本机也不能换渠道**：会话头写着「要换到别家的模型，新开一个会话」（`SessionOptionsBar.tsx:146`）。跨渠道接着做是 `plans/later/model-switch.md`（R3-27，12-07 用户定以后再做）[码]。
- 型号目录：`ProfileChoices { models: ModelOption[] (每个带 efforts、defaultEffort、fast), permissions, defaultPermission }`，Claude 的来自 Claude Code `supportedModels()`，问不到时用内置的 default / opus / sonnet / fable / haiku（`runtime/choices.ts`）；Codex 渠道的来自 app-server `model/list` 加 R6-10 人填的强度档、R6-11 的 Fast（`codex/channel-catalog.ts`）；再按「设置 → 模型」的顺序和默认排（`applyModelPrefs`）[码]。

### 额度：Fable 为什么没显示

- A 推给 B 的是 A 缓存里的整份 `AccountUsage`（`remote/usage.ts` 的 `collect`，只去掉是哪个 Claude 账号），Claude 用本机登录时缓存来自 `fetchClaudeUsage`，里面有 `{ label: "Fable 每周", model: "Fable" }` 这一格 [码]。B 收下时 `RemoteUsageCopies.receive` 按对象原样留着窗口，`model` 字段还在 [码]。
- B 的远程横条 `remoteQuota`（`ui/src/task/RemoteBanner.tsx:38`）主动 `windows.filter((w) => !w.model)`，注释：「A model's own weekly limit (Fable 每周…) stays out of this line (2026-11-13: shown only where 设置 → 额度 turns it on)」。折叠的一行和展开的都用它，所以两处都没有 Fable [码]。
- e2e `e2e/studio/remote-usage.spec.ts:83` 断言 A 读到的有「Fable 每周 48%」，`:95` 断言 B 折叠行只有 2 格——是有意滤掉的，不是没传 [码]。
- 本机的「设置 → 额度」按渠道有个「显示每个型号自己的每周额度」开关（`QuotaDisplay.modelWeekly`，11-13 用户定默认关）[码]。

## 做法 [建议]

### 协议（`protocol/src/remote.ts`）

| 加什么 | 内容 |
|---|---|
| `REMOTE_KINDS.choices = "rt.choices"` | B → A：`{ taskId, profileId }` → `RemoteChoices`：A 的 `ProfileChoices` 去掉 `permissions`，带上 A 这个渠道的默认（`ModelPrefs` 的 model / effort）。不带任何 key、地址。 |
| `REMOTE_KINDS.options = "rt.options"` | B → A：`{ sessionId, model?: string \| null, effort?: string \| null, fast?: boolean \| null }` → `{ session }`。**不带权限**。 |
| `rt.start` 加字段 | `model?`、`effort?`、`fast?`（和 `NewSessionInput.options` 里的同名）。 |
| 快照 / `task` 推送加标记 | `models?: true`：A 认这两条命令、认 `rt.start` 的新字段；B 存进 `TaskRemote.models`。加 `REMOTE_MODELS_SINCE`（这次发的版本号）。 |
| `RemoteAllowed.models?: boolean` | A 的远程设置「允许控制端选型号和思考强度」，缺省 = 允许（和 `mcp` 一样）。关掉时 `RemoteChoices` 带 `locked`，B 只看不改；A 拒绝带型号的 `rt.start` 和 `rt.options`。 |

命令名都是小写，中转按 `FRAME_KIND_RE = /^[a-z][a-z0-9._-]{0,39}$/`（`relay/src/devices-protocol.ts:28`）转发，**中转不用改** [码]。

### A（被控端）上改的

- `remote/grants.ts` 的 serve 里加两个 case，`rt.start` 那段加校验。三处共用一条校验 [建议]：
  1. 会话 / 任务确实授权给发命令的这台设备（`sessionFor`，现有的）；
  2. 渠道在 `allowedFor(taskId)` 里（和 `rt.start`、`rt.fork` 现在的规则一样；远程设置没勾渠道时就是任务自己会话用的那几个）；
  3. `RemoteAllowed.models !== false`；
  4. 型号在 A 的 `config.choices(profileId).models` 里；强度在那个型号的 `efforts` 里；`fast` 只给有 `fast` 档的型号；不认的回 `bad_request`，用中文说哪一项不行。
  - 通过后：`rt.options` 调 `sessions.updateSessionOptions(sessionId, { model, effort, fast })`，权限照旧不动；`rt.start` 把 model / effort / fast 和现有的 permission、mcp 合进 options 交给 `addSession`（`withDefaults` 补没选的）。
- 快照和 `task` 推送带 `models: true`。
- 远程对话框（`ui/src/remote/RemoteDialog.tsx`）的远程设置加一个勾「允许控制端选型号和思考强度」，放在「允许控制端选 MCP」旁边。

### B（控制端）上改的

- `config/service.ts:503`：远程渠道 id 不再回空，交给 `RemoteCopies.choices(profileId)`：找这台设备授权过来、还 active、`profiles` 或 `allowed` 里有这个渠道的任务，问 `rt.choices`；结果在内存里留几分钟（`useProfileChoices` 每个会话头、弹窗都会问）。A 旧（没有 `models` 标记）时照旧回空。
- `sessions/routes.ts`：`PATCH /api/sessions/:id/options` 标 `remoteCopy: "forward"`，远程副本走 `copies.setOptions` → `rt.options`；带了 `permission` 的拒绝（「权限按 X 的远程设置」）。A 回的 session 照常 `putSession`。
- `copies.ts` 的 `start`：把 `input.options` 里的 model / effort / fast 发进 `rt.start`；A 没有 `models` 标记时带了就拒绝，**不能悄悄丢掉**——旧 A 不认识这几个字段会直接忽略，会话就用默认型号跑，界面上却写着选的 Haiku。
- 界面：
  - `SessionOptionsBar`：远程副本时型号格子、强度条照本机的显示和点；Fast 按 A 的 `runtime`（`RemoteProfileView.runtime`，`capabilitiesOf("remote")` 没有 fast）判断；权限按钮只显示、不能点，提示「按 X 的远程设置」；A 旧时写「X 上的 Studio 要更新到 `REMOTE_MODELS_SINCE`」，A 关了开关时写「X 没有允许这台电脑改型号」。
  - `SessionSetup.tsx` 的远程分支：渠道 chips 下面加型号格子、强度条、Fast，用远程渠道的 `choices`（现在 `useProfileChoices(link, remote ? "" : …)` 直接跳过）；`input()` 远程时带上 model / effort / fast；那行「思考强度和审批按那台电脑的设置」改成「审批按那台电脑的远程设置」。
- 额度（第 3 件）：`remoteQuota` 不再滤掉 `model` 窗口；折叠的一行多一格「Fable 每周」（窄的时候照现在先去掉条再截断），展开的照本机额度栏的样子列出来。e2e `remote-usage.spec.ts` 的 2 格改 3 格。**协议、A 都不用改**；只要 A 的 Claude 是本机登录、读过一次额度就有（只靠会话里 `rate_limit_event` 的那种没有 Fable）[码]。

### 中转、手机

- **中转**：不用改（见上面命令名）[码]。
- **手机**（`studio/mobile`，用 `rt.start` 只带 `profileId`，`StudioRepository.kt:497`）：加的都是可选字段和新命令，手机照旧能用，型号还是默认 [码]。**建议先不跟** [建议]：手机 11-09 以后只在 R6-17 动过，12-08 定的方向是手机改用同一套界面，等整机远程时一起做。

### 版本

按 12-09 的口径不做兼容：旧 A 配新 B，B 上这几个控件变灰，写明 A 要更新到哪一版；新 A 配旧 B，什么都不变。没有退回到「用默认」的分支逻辑。只保留一个 `models` 标记，原因是上面那条：旧 A 会悄悄忽略 `rt.start` 的新字段，不拦就会跑错型号。新命令旧 A 自己就会回 `unknown_kind`，B 已经会说「X 上的 Studio 版本太旧，先在那台电脑上更新」（`copies.ts:118`）[码]。

### 安全和成本

- **渠道**：照旧由 A 的「远端允许的模型」管（`RemoteAllowed.profiles`），B 选不到 A 没勾的渠道。
- **型号和强度**：12-08 用户对同账号定过「给全吧。模型之类的都能设置」（`plans/later/remote-machine.md`）。别的账号的设备也走同一个 `RemoteAllowed`（它是全局的，不分设备）[码]。建议只加一个总开关、缺省开，不做强度上限和型号白名单 [建议]：B 能看到 A 的额度（包括这次加上的 Fable），用超了自己看得见；真要限可以以后在开关下面加「最高强度」。
- **权限**：不让 B 改，照旧是 A 远程设置里定的那一档 [建议]。改权限等于让别的电脑把 A 上的会话调成「全部允许」，和型号的成本不是一回事。
- **不带出去的**：`rt.choices` 只给型号的 id、名字、说明、强度、Fast 档，渠道的 key、地址、`model_catalog_json` 原文都不出 A。

## 分几步

| 步 | 内容 | 改动面 | 工作量 [推] | 两台都要升？ |
|---|---|---|---|---|
| 1 | 远程额度加 Fable 每周 | B 的 `RemoteBanner.tsx` 一处过滤 + e2e 断言和截图 | 半天 | 只升 B |
| 2 | 型号目录 + 已有会话换型号 / 强度 / Fast | protocol（2 条命令、标记、开关）；A：`grants.ts` 两个 case + 校验、远程设置一个勾；B：`config.choices`、`copies.ts`、一条路由的 `remoteCopy`、`SessionOptionsBar` 远程模式；vitest（`remote-tasks.test.ts`：没授权、渠道不在允许里、型号或强度不认、带权限、开关关掉、旧 A）+ 一条 e2e | 1.5–2 天 | A、B 都要 |
| 3 | 新会话选型号 / 强度 / Fast | `rt.start` 字段 + A 的校验（复用第 2 步）；B：`copies.start`、`SessionSetup` 远程分支；vitest + e2e 接在第 2 步那条后面 | 1 天 | A、B 都要 |
| （3b） | 远程新建任务（`rt.create`）的第一个会话也能选 | `rt.catalog` 带型号目录或复用 `rt.choices`、`create.ts`、新任务页远程模式 | 半天到 1 天 | A、B 都要 |

第 1 步和后面不相干，可以先合。第 2、3 步同一版发，免得出现「新会话能选、会话头不能改」的中间状态。每步照常在 `studio/packages/app/changes/` 放改动说明。

## 要用户定的

1. **`rt.*` 再加两条命令**：12-08 定过整机远程做好后「不再给 `rt.*` 加新能力」，现在整机远程放在 `plans/later/` 里。建议这次照加（两条小命令），在 `remote-machine.md` 记一笔。
2. **已有会话换「渠道」**：本机的已有会话也不能换渠道，只能在同一渠道里换型号（跨渠道是 `model-switch.md`，以后推进）。建议远程照本机：已有会话只换型号、强度、Fast，换渠道就新开会话（新会话能选渠道）。
3. **要不要限制**：建议 A 的远程设置只加一个「允许控制端选型号和思考强度」，缺省开，不做强度上限和型号白名单。另一种是缺省关、要 A 上勾了才行。
4. **权限**：建议 B 不能改，照 A 的远程设置。
5. **Fable 在 B 上怎么显示**：建议远程横条一直显示（折叠的一行和展开的都有）。另两种：只在展开时显示；跟 A「设置 → 额度」里那个渠道的开关走（要在推送里带上 A 的开关，多改 A）。
6. **远程新建任务也要能选吗**（3b）：用户原话说的是任务里开会话，建议一起做，多半天到一天。
7. **手机**：建议先不跟。

## 没查清的

- Fable 额度已由 `remote-usage.spec.ts` 断言 B 的折叠行和展开行都有「Fable 每周」。
- Claude 的型号目录 A 上有缓存（`claude-runtime.ts:778` 的 `modelCache`，旧于 10 分钟先答旧的、后台再问）[码]；但 A 从没问过这个渠道时第一次要起一次 Claude Code，多慢没量过（测试只用了假的 Claude、Codex，没对真的渠道跑过）。B 这边当时把 A 答的列表缓存 5 分钟；12-22 改成先答旧的、后台再问（R6-41，`model-lists.ts`）。
