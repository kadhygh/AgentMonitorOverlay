# 全景和脉络（归档，2026-12-10）

> 状态：**已从主线拿掉**（R5-23，`plans/core-plugins.md` 第 0 版 0a）。用户 12-10：「推进的时候可以删，这两个过时了。但是做成归档。我觉得他们的展示方案还有一些价值。」
> 这页只管「原来是什么样、东西在哪、怎么找回来」。当时为什么做、谈过什么，看 `plans/later/tracks.md` 和 `plans/later/userlayer/`。

## 标签和怎么找回

- 标签 `archive/panorama-tracks`，指向拿掉之前的 master（`77cce81e`）。**本地标签，没推送**；要长期留在服务器上就自己 `git push origin archive/panorama-tracks`（拿掉的那次提交没有推）。
- 看某个文件原来的样子：`git show archive/panorama-tracks:studio/packages/ui/src/panorama/PanoramaPage.tsx`
- 把整个目录取回来看：`git checkout archive/panorama-tracks -- studio/packages/ui/src/panorama`（脉络是 `ui/src/tracks`、`host/src/features/tracks`、`host/src/core/tracks.ts`、`protocol/src/tower.ts`、`app/src/round-window.ts`、`round-rules.ts`、`ui/tower.html`）
- 想直接跑起来看：`git worktree add ../AMO-archive archive/panorama-tracks`，在那个目录里 `npm ci`，再照平常的办法开开发版；设置 → 测试功能里打开「全景」「脉络」。
- 不是拿回去就能合进现在的主线：之后改过的地方（任务页、设置页、`ExperimentalFeature`、白板的切换行）都对不上，要重新接。

## 全景（测试功能「全景」，id `panorama`）

**展示方案**：把所有专题和任务画成一张斜放的地图，Studio 里叫「全景」。

- 入口：左边栏「全部任务」下面多一行「全景」（11-04 从顶栏选项卡挪过来）；设置 → 测试功能里的开关，标「开发中」。
- 一个专题是一块区域，一个任务是一条直路（lane），会话是路上的节点，分支会话从某一轮 45° 分出去再并回来；同一个项目的路挨在一起成项目带。
- 远看是各专题（名字、一句目标、各项目的状态、几件等你）；中看是专题里面；近看是一个任务一轮一轮的节点，点节点出会话的卡片。
- 等你处理的会话立着牌子，工具栏「N 件等你」点一下依次飞过去。
- 视觉只做了冰白全息一种（风格参数在 `themes.ts` 一张表里），原型里还试过「地形岛」和「地铁」两种主题，字印在地上、跟着地图转。
- 只读，不改任何数据。代码用 deck.gl 画（`ui/src/panorama`：`datalayer.ts` 把 Studio 状态转成一份固定形状的数据、`layout.ts` 摆放、`engine.ts` 渲染、`PanoramaPage.tsx` 页面）；只有 `datalayer.ts` 读 Studio 的东西。
- 做到：P0、P1 进了 master；会话抽屉在分支 `studio/panorama`（比当时 master 多 4 个提交，没合）。

截图（路径都在 `studio/screenshots/` 下）：

- Studio 里的：`studio/panorama-entry.png`（左栏入口）、`panorama-far.png`（远看）、`panorama-metro.png`、`panorama-node.png`（近看一个节点）、`panorama-need-1.png`（等你的牌子）、`panorama-list.png`、`panorama-settings.png`（设置里的开关）
- 原型阶段的一大批：`userlayer/panorama-*.png`（`p1-*` 是 P1 的远中近三档，`world-metro-*` 和 `world-terrain-*` 是两个主题各档和旋转后的样子，`topics-*` 是专题区块，`text-terrain-max-compare.png` 是字的对比）

原型和方案：`plans/later/userlayer/`（`README.md` 讲三层架构，`panorama.md` 是全景的方案和阶段，`framework.md`，`panorama-preview.html` 是能直接打开的预览页，`panorama-build.mjs` 是它的打包脚本）。

## 脉络（测试功能「脉络」，id `tracks`）

脉络里有三块，都在同一个开关后面：

1. **事项清单**：任务页右边的侧栏最上面多一栏「还开着的事 / 已结束的事」——眼前这个会话经中转问了谁、等了多久，哪个子会话在跑，哪个审批、提问、决定在等你，还压着几条没送进去的消息；点一条跳到对话里的位置或去那个子会话。从 Studio 已有的记录里算出来，不花模型的 token（`ui/src/tracks/matters.ts`、`MattersPanel.tsx`）。
2. **脉络会话（楼）**：每个会话的对话上方多一行「对话 ｜ 脉络」和一个「脉络会话」勾选。点「脉络」，对话区换成一栋楼（`ui/tower.html`，three.js，放在 iframe 里）：一轮一层、最新在上；它开的子会话是开出那一层上的一块区域，回报是收到那一层的小卡，还没完的事在楼顶；输入框一直在下面。勾上「脉络会话」后，AI 每轮结束写一行标题和「要点」（MCP 工具 `track_note`，存在 kv `tracks:<会话 id>`）。楼本身是从会话的行现算的，不存。
3. **会话弹窗**：点楼里的卡片，开一个独立的系统窗口（`app/src/round-window.ts`，界面 `#round?…`，`ui/src/tracks/RoundApp.tsx`），里面是那个会话的对话和输入栏，能拖到主窗口外面、固定、点「到对话里看」回到主窗口那一行。远程任务的副本也能看楼（向任务所在的电脑要，命令 `rt.tracks`）。

另外，「打字时不插队」原来是脉络页下面的一个选项，现在留下来、单独一项，不在归档里。

用户用过之后的话（11-16）：「脉络可能没那么方便。但是顶楼其实还有必要」，11-19 定中间层先只试白板，11-20 冻结，12-10 拿掉。顶楼（楼只留最上面一层、用 CSS 3D 画白板同一份数据）只出过 HTML 原型，没进代码。

截图（`studio/screenshots/studio/` 下）：`tower-floor.png`、`tower-session.png`（楼）、`tower-popup.png`、`tower-popup-main.png`、`tower-popup-pinned.png`、`tower-popup-annotate.png`、`tower-popup-dark.png`（会话弹窗）、`remote-tower.png`、`remote-tower-popup.png`（远程）、`matters-panel.png`（事项清单）、`experimental-tracks-detail.png`（设置里脉络那一页）。

方案：`plans/later/tracks.md`（起因、验证、已定的事、楼的做法、顶楼画布方向）。

## 数据：留在数据库里、没人读写了

都在 `kv` 表里，没有自己的表，没迁移、没删：

| 键 | 是什么 |
|---|---|
| `tracks.on` | 勾了「脉络会话」的会话 id 列表 |
| `tracks:<会话 id>` | 每个会话一行：开没开、AI 写的每轮标题和要点 |
| `settings:experimental-features` | 里面可能还有 `"panorama"`、`"tracks"`：读的时候当成不存在的 id 丢掉，下次改测试功能时会被写掉 |

这几个键已经不在 `host/src/store/kv-keys.ts` 里，所以清除会话时 `tracks:<id>` 不会跟着删，留成没人读的小行。以后想清掉，写一条升级删它们（按「数据库只加不改」，要单独一版）。

## 拿掉时没动的

- `ui/package.json` 里的 `@deck.gl/core`、`@deck.gl/layers`、`three`：主线源码里已经没人 import，`plans/later/userlayer/` 的原型脚本还在用；要删依赖时连锁文件一起改。
- 远程的 `answerSession` / `askCopy` / 快照里的 `kinds`：脉络的 `rt.tracks` 是它的第一个用户，现在只剩「撤回等待送达的消息」在用。
- `review/highlights.ts` 的 `offsetDelta` 和 `task/revealRow.ts` 的 `offset` 参数：原来给会话弹窗的「到对话里看」用，现在没有调用方。
