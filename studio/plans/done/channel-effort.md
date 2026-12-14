# 渠道里给型号填思考强度（R6-10）

状态：做完（2026-12-14 出方案，用户定了文末三件、说开工；同日写完。下面的「做法」是照做的样子。同日 R6-11 加了 Fast，见「R6-11」那一节）

## 起因和用户的话

- R6-9（2026-12-14）：「GPT-Dxx-Fast」渠道开 gpt-6.3-astra，一请求就 `{"error":{"message":"Upstream request failed","type":"upstream_error"}}`。查下来的原因是：供应商（Sub2API）给 Codex 的型号目录（`网址/models?client_version=…`）把 6.3 标成只有 `none` 一档，Codex 于是发 `reasoning.effort: "none"`；这个渠道的 key 在供应商的「codex 极速版」分组（透传账号），这个分组遇到 `none` 就回 400。同一份请求改成 `low`、`xhigh`，或者去掉 reasoning，都能通；主 key 的分组发 `none` 也能通。cc-switch 那边能用，是因为它写了 `model_reasoning_effort="high"`，而且本机 cc-switch 里根本没有极速版这把 key。
- 用户定（2026-12-14，领队转述）：出方案，**渠道设置里能给型号填思考强度**（可以改数据格式）。先出方案、谈定再写代码。

## 先验掉的一点：AMO 带上强度，会不会被模型默认盖掉

会，在真实环境里会。下面是 2026-12-14 的实测，Codex 0.177.3。V 开头的几条用假上游，只抓请求体、不真发；标「真」的是真实请求。

| 条件 | 怎么带强度 | 实际发出去的 / 结果 |
|---|---|---|
| 假上游 + `model_catalog_json`（6.3 只有 none） | 不带 | `none`（和 AMO 现在一样） |
| 同上 | turn/start `effort: high` | `high`，而且后面几轮不带也沿用 high |
| 同上 | thread/start `config.model_reasoning_effort: high` | `high` |
| 同上 | 启动参数 `-c model_reasoning_effort="high"` | `high` |
| 同上 | config.toml 里写 `xhigh` | `xhigh` |
| **真**：AMO 正在跑的极速版 app-server（共用 `~/.codex`，6.3 的目录来自 `~/.codex/models_cache.json` 这份缓存） | thread/start config 和 turn/start 都带 `high` | rollout 的 turn_context 记的是 **`effort: none`**，400 upstream_error |
| **真**：自己起的 app-server，共用 `~/.codex`，另加 `model_catalog_json`（6.3 写上 low…xhigh、默认 medium） | 不带 | 发了 `xhigh`（config.toml 里的值，现在在档位里了），200 通 |

结论：

- 目录走「缓存的供应商目录」这条路时，Codex 会把强度压到目录给的档位里（只有 none 就压成 none）。不管 AMO 在哪一层带强度，都会被盖掉。
- 换成 `model_catalog_json` 给的目录，Codex 就按目录给档位，带什么发什么。所以光让 AMO 多带一个强度不够，得**给这个渠道的 app-server 一份自己的目录，在里面写上人填的档位**。
- `model_catalog_json` 是**替换整个型号列表**，不是合并：目录里只有 6.3，model/list 就只剩 6.3。所以目录里得有这个渠道全部的型号，不能只放人填的那几个（除非就想要那样，见「要定的事」第 3 件）。
- 供应商的 `网址/models?client_version=<Codex 版本>`（带 key 的 GET，不算模型轮次）返回的是完整目录：极速版分组 16 个型号，主 key 14 个，字段齐全。Codex 自己的 `/models` 缓存用的也是这个格式，`model_catalog_json` 直接认。

## 做法

### 数据格式

只给 Codex 渠道加一个字段（`StoredChannel`、`ModelChannel`、`ChannelInput` 都加）：

```ts
/** Codex（R6-10）：人填的型号思考强度，盖过供应商目录。没有这个字段 = 和现在一样。 */
modelEfforts?: Array<{ model: string; efforts: string[]; defaultEffort?: string }>;
```

- `efforts`：这个型号能用的档位，从 Codex 认的值里选（`low medium high xhigh max ultra`，顺序固定），至少一个；`none` 不让填（填它正是这次的问题）。
- `defaultEffort`：可空；空的时候取档位里的 `medium`，没有 medium 就取第一个。
- 一个渠道最多 30 个型号（同 `CHANNEL_MODELS_MAX`），型号名的校验同 `modelId`（一个词，不带空格）。
- 存在 kv 的 `modelChannels` 里，跟别的字段一样。旧数据没有这个字段，读出来就是「没填」，行为和现在一模一样，不用迁移。

### 和目录（model/list）怎么合

- **人填的优先**：填了的型号，档位和默认档整个用人填的，目录里给的（包括只有 `none` 的）不看。
- 没填的型号，照供应商目录原样。
- 人填的型号不在供应商目录里：照样加进去，字段用一份内置模板（照 Codex 对不认识的型号的默认值：unified_exec、context_window 272000、只认文字），档位和默认档用人填的。
- 渠道一个型号都没填：不生成目录、不额外请求，和现在完全一样。改动只影响填了的渠道。

### 目录怎么生成、怎么交给 Codex

- 新文件 `host/src/runtime/codex/channel-catalog.ts`：在这个渠道的 app-server 启动前（`server-manager.ts` 的 `start`，本来就是 async），用渠道的 key 去 GET `网址/models?client_version=<codexVersion()>`（10 秒超时）。拿到后把人填的型号改掉或加上，写进数据目录的 `codex/catalogs/<渠道 id>.json`，再把路径放进这个渠道 `CodexProviderDef.catalog`。`profiles.ts` 已经会把它变成 `-c model_catalog_json=…`，而且只加在默认 provider 是这个渠道的那台服务器上，不影响别的渠道。
- 拿不到（断网、供应商没有这个接口、渠道没 Key、读不出 Codex 版本）：用上一次拿到的那份（同一个目录下另存的 `<id>.site.json`）。一份都没有：目录里只放人填的型号，这个渠道新开的会话里提示一句「没拿到…的 Codex 型号目录（原因），这个渠道这次只有你在渠道设置里填了强度的型号」（`server-manager.ts` 的 `catalogNotice`）。目录写不出来（磁盘问题）：服务器照旧不带目录启动，记一行日志。
- thread/start、turn/start 不用改：目录里有了档位，Codex 不再压强度，AMO 现在的「会话选了强度就在 turn/start 带上」照常起作用，没选的走默认档（实测见上表最后一行）。
- 改了 `modelEfforts` 算 `routingChanged`：目录只在服务器启动时读，改完要重启这个渠道的 app-server。现在的逻辑就是没有会话在跑才重启，有会话在跑就提示「等它们停下后或下次启动 Studio 时生效」，照用。
- AMO 自己的型号缓存（codex-runtime 的 `modelCache`，10 分钟）在服务器重启后清掉，界面立刻看到新档位。

### 设置页怎么摆（只写描述，不做）

在「编辑渠道」对话框里，Codex 渠道「模型」那一栏下面加一块：

```
型号的思考强度（可选）                         [从网址读型号]
┌──────────────────────────────────────────────────────────────┐
│ gpt-6.3-astra   [低][中][高][超高][ 极高 ][ Ultra ]  默认 [中 ▾]  × │
│ 目录里：只有「无」                                              │
├──────────────────────────────────────────────────────────────┤
│ + 加一个型号                                                    │
└──────────────────────────────────────────────────────────────┘
第三方的型号目录有时会把型号的强度标错（比如只给「无」），会话一发就报错。
在这里填它真正能用的档位，填了的型号按这里的来；没填的照第三方的目录。
```

- 档位是一排可以点亮的小块，复用现有的强度叫法（`effortLabel`），加一个型号时默认点亮 低/中/高/超高。「默认」下拉只列点亮的档位。
- 「从网址读型号」：向网址要 Codex 目录，列出型号和目录里给的档位，点一个就加一行，并按目录预填档位。目录只给「无」的，预填 低/中/高/超高，旁边用 `!` 标「目录里只有『无』」。
- 浅色、深色都用现有的 token：小块点亮是 `--accent` 的浅底加深字，没点亮是 `--surface-2` 底加 `--text-3` 字，「目录里…」那行提示用 `--text-3`。状态靠文字和 `!` 表达，不只靠颜色。

### 远程副本

不用跟。远程那边看到的是 `RemoteProfileView`（只有 id、名字、runtime），会话能选的型号和强度是从渠道所在的电脑上问来的（`ModelOption.efforts`，字段已经有了）。渠道设置一直留在本机，所以不用加 `REMOTE_*_SINCE` 那样的版本判断。`PROTOCOL_VERSION` 也不用升：只加了可选字段，旧窗口读不到它也不会出错。

### 其它渠道类型

我的建议是先只做 Codex，理由：

- 第三方 Claude：Claude Code 不按目录压强度，渠道型号本来就给全套 `CLAUDE_EFFORTS`（`channels.ts` 的 `channelModels`），没有这次的问题。
- 第三方 DeepSeek（DSH）：强度来自 DSH 自己，渠道已经有 `models` 列表，也没见过这个问题。
- Gemini（Antigravity）：不是渠道，是内置的那一个。

数据格式写成按型号的一组，以后别的类型要用，直接接着用。

## 改哪几处

| 处 | 改什么 |
|---|---|
| `protocol/src/channels.ts` | `ModelChannel`、`ChannelInput` 加 `modelEfforts`；导出 Codex 的档位常量（`CODEX_EFFORT_LEVELS`） |
| `host/src/runtime/channels.ts` | 存、校验（`modelEffortsInput`）、`view`、create/update、`routingChanged`；`rebuild` 时给填了的渠道的 `CodexProviderDef` 加 `catalog` |
| `host/src/runtime/codex/channel-catalog.ts`（新） | 拿供应商目录、合人填的、写文件、拿不到时退路、内置模板 |
| `host/src/runtime/codex/server-manager.ts` | 启动前先准备好目录（只对有 `modelEfforts` 的渠道） |
| `host/src/runtime/codex/codex-runtime.ts` | 服务器重启后清这个渠道的 `modelCache` |
| `ui/src/settings/ChannelDialog.tsx` | 上面那一块；「从网址读型号」走新的 `POST /api/channels/codex-catalog`（草稿的网址和 key，跟现在的 models-test 一样） |
| `host/src/features/channels/routes.ts`、`service.ts` | 上面那个路由 |
| `docs/nav/studio.json` | `studio.channels` 加三个锚点 |
| `app/changes/R6-10-channel-effort.md` | 改动说明 |

## 怎么测

- vitest：
  - `channels.test.ts`：存取、校验（空档位、`none`、默认档不在档位里、超过 30 个、非 Codex 渠道带了这个字段）、旧数据没有字段、`routingChanged`。
  - `channel-catalog.test.ts`：用 testkit 的假服务器给目录，测合并（盖掉、加新型号、没填的不动）、拿不到时用上一份、一份都没有时只放人填的。
  - `profiles.test.ts`：填了的渠道的服务器带 `model_catalog_json`，别的渠道不带。
- e2e：`model-channels.spec.ts` 加一条：编辑 Codex 渠道 → 加型号、点档位、选默认 → 保存 → 重新打开还在。截图浅色深色放 `studio/screenshots/settings/`。
- 真实请求（最多再 10 次，先 `countTurn`）：用极速版渠道的配置，在临时数据目录里起 Host 那一套（或者直接用 `channel-catalog` 生成的文件起 app-server），6.3 不选强度、选「高」各发一句，看到 200。不动用户正在用的 Studio。
- `npm run typecheck`、相关 vitest、`npm run e2e:related -- --run`（先看 e2e 锁，用 BelowNormal）。

## 估时

写代码和单测大约半天：Host 2–3 小时，界面 1.5–2 小时。e2e、截图、真实验证再加 1–2 小时。合计 4–6 小时。

## 要定的事（用 decision_request 问用户）

1. 填到多细：**已定（2026-12-14，用户）：按型号填「能用的档位 + 默认档」**。
2. 范围：**已定（2026-12-14，用户）：只做 Codex 渠道**。
3. 目录从哪来：**已定（2026-12-14，用户）：启动时向网址要完整目录，只改人填的型号**。

## R6-11：型号也能配 Fast（2026-12-14）

用户定（12-14，领队转述）：配强度的那一行也能配「有 Fast」，前提是先确认供应商认。

- 先试过（真实请求 4 次，`budget.json` 里记作 R6-11），都是 gpt-6.3-astra、强度 low：
  - 极速版的 key：不带 `service_tier` 和带 `service_tier: "priority"` 都是 200、正常回复；回包里两次都写着 `"service_tier":"priority"`，看起来这个分组本来就一直走 Fast。
  - 主 key：不带时回包里没有 `service_tier`，带 `priority` 时回 `"priority"`，说明 Fast 是认的、生效的。
- Codex 怎么发（假上游实测，Codex 0.177.3）：会话开 Fast 时 turn/start 的 `serviceTier: "priority"`，变成请求体里的 `service_tier: "priority"`；**只有目录里这个型号的 `service_tiers` 列了 priority 才发**，没列的照样不带。Codex 自己目录里写的是 `{ id: "priority", name: "Fast" }`。
- 做法：`CodexModelEffort` 加可选的 `fast: true`（旧数据没有这个字段，照旧读；只有 true 才存）。合目录时，勾了的型号的 `service_tiers` 里放上 `{ id: "priority", name: "Fast", description: "Priority processing for lower latency." }`（`CODEX_FAST_TIER`；目录里原有的别的档位留着，同 id 的换成这个），没勾的照目录。会话里的 Fast 开关本来就看 model/list 的 `serviceTiers`（`account.ts` 的 `fastTier`），所以勾了才出开关，开不开是会话自己选。
- 界面：每一行默认强度后面一个「Fast」勾。

## 顺带记一笔（这次不做）

AMO 的 Codex 服务器没有设 `CODEX_HOME`，和本机的 Codex 共用 `~/.codex`：`config.toml` 的顶层设置（verbosity、service_tier、强度）都会被继承，`models_cache.json` 也是共用的。这次 6.3 只有 `none` 的目录，就是从这份共用的缓存进来的；用临时 `CODEX_HOME` 起的服务器不读它，档位是 Codex 内置的默认。另一个表现（12-14 实测）：会话没选强度时，Codex 用的是 `~/.codex/config.toml` 里的 `model_reasoning_effort`（本机是 xhigh），不是目录里的默认档；界面上写的「默认（中）」和实际发的对不上，所有型号都这样，不是 R6-10 带来的。这件事牵扯 skills、插件、会话记录放哪，要另开一件来谈。
