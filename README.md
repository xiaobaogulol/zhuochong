# 桌宠 / Desktop Pet

一只常驻 Windows 桌面的透明置顶小宠物。Electron + **纯代码绘制**的精灵，不需要任何图片素材。

![预览](build/preview.png)

## 特性

- 透明、无边框、置顶、**不进任务栏、不抢焦点**（点它不会打断你正在打的字）
- **透明区域点击穿透**到桌面，只有宠物身体挡鼠标（命中区域带滞回，边缘不抖）
- 拖拽移动；松手按重力**掉到任务栏上沿**并带落地压缩
- 自己发呆、走动、眨眼、甩头发、打盹（3 分钟没人理会睡，鼠标靠近会醒）
- 眼睛跟着鼠标转
- 单击互动：跳一下 + 冒爱心 + **一句气泡**（`吃什么？` / `好困…` / `摸摸头`…）；右键原生菜单
- **能看见屏幕**（默认关闭，右键开启）：每 3 秒看一眼低分辨率缩略图，只在本机算亮度和画面变化——你在看视频或深夜还在忙，它会有反应
- 托盘图标：左键显示/隐藏，右键完整菜单（大小 / 置顶 / 自由走动 / 开机自启 / 退出）
- 位置与设置持久化，**原子写入**（配置损坏不会导致下次起不来）
- 单实例：重复启动只会把已有的宠物叫出来，不会出现两只
- 多屏 / 125% 等高 DPI / 显示器热插拔：宠物会被夹回有效工作区，不会"走丢"
- 空闲降帧（发呆 30fps、睡觉 8fps），锁屏/隐藏时不跑帧循环

## 形象（来自 dsh-pet 素材包）

角色用的是 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet) 的官方素材（MIT）：蓝发鲸鱼女仆。**是真实动画，不是程序化绘制**——每个状态对应一段带透明通道的 10 秒 WebM。

**114 段全部接入**（55 MB），按仓库自己的分组：待机/转向/拖拽 3、点击回应 5、移动 5、小动作 18、玩耍 27、吃什么 12、时节 21、文字 2、事件动画 15、其它 6。

| 状态 | 播放内容 |
|---|---|
| 待机 | 待机呼吸休闲（循环）；空闲 8–24 秒后随机做一件事 |
| 走动 | 从 5 段移动动画里随机（开心小跑 / 螃蟹走路 / 原地漂浮踏步 / 原地左转奔跑 / 侧身急躁跑） |
| 随机动作 | 从 **80 段动作里等概率抽一段**（写代码、撸猫、放烟花、吃白饭、中秋赏月…），播完回待机 |
| 拖拽 / 下落 | 被鼠标拖拽悬空反馈（循环） |
| 睡觉 | 睡觉-开始 → 睡觉-循环 → 睡觉-起来 |
| 点击 | 5 段「点击回应-*」随机 |

**性能上的关键设计**：114 个 `<video>` 同时解码会把 Chromium 的解码器耗尽，所以只把 `idle` 阻塞预载，其余热点（点击/移动/睡觉）在启动后 400ms 后台预热，剩下 100 段**第一次播到才加载**。启动耗时因此从 8 秒降到 0.25 秒。

**每段动画有自己的取景框**（`manifest.js` 的 `clipBounds`）。这一点很容易做错：一段统一裁剪框对"待机呼吸"够用，但很多互动会把道具举到头顶之外（源画面 y=0）、或者横扫整个画面（放烟花 x=24..610），统一框会把它们切掉一半。

所以先用 `PET_MEASURE=1` 跑一遍测量：把每段视频按时间轴采样约 8 帧，在 canvas 上读回不透明像素的并集，得到每段自己的真实范围，写进 manifest。渲染时：

- **垂直严格**：窗口只有一格高，内容更高的片段（21 段，如放烟花 h=360）按需要轻微缩小，保证完整入画；
- **水平放宽**：窗口有 3 格宽且全透明，宽特效（蝴蝶环绕 632px）向两侧溢出到窗口空白处，不缩小角色。

实测结果：114 段**零裁切**。

| 想改什么 | 改哪里 |
|---|---|
| 换/加动画 | WebM 丢进 `assets/clips/`，跑 `.tmp/make-manifest.py` 重新生成清单 |
| 重新测取景框 | `PET_MEASURE=1` 启动，然后跑 `.tmp/bake-bounds.py` |
| 动作分池/权重 | `manifest.js` 的 `actions`（按类别分组）、`moves`、`clicks` |
| 角色大小/位置 | `manifest.js` 的 `crop`（源像素坐标，作为兜底与统一缩放基准） |
| 动作触发时机 | `src/renderer/main.js` 的 `enterState` 与 `pet.js` 的 `decide()` |

**素材许可**：dsh-pet 为 MIT，动画随仓库发布。二次分发请保留 `assets/clips/manifest.js` 顶部的 `source` 字段作为署名。

## 看见屏幕（屏幕感知）

右键菜单 → **看见屏幕**，第一次开启会弹一个确认框。开启后宠物左上角会出现一只小眼睛，表示它正在看；关掉立刻消失。

**它看到的不是截图，是一组数字**：每 3 秒取一张 320×180 的缩略图，在本机算亮度、饱和度、冷暖、细节和画面变化，然后归纳成场景。**像素不离开主进程**，渲染进程只收到这几个数。

| 场景 | 判据 | 宠物反应 |
|---|---|---|
| `night` | 亮度 < 16%，且本地时间 22:00–06:00 | 偶尔打个哈欠 |
| `video` | 变化的格子 > 22% | 偶尔东张西望 |
| `dark` | 亮度 < 16%，白天（深色模式） | — |
| `bright` | 亮度 > 80% | — |
| `colorful` | 饱和度 > 34% | — |
| `calm` | 其他 | — |

动作 3 分钟最多一次；其它场景只是"看见了"，不打扰桌面。想让它把看到的说出来，用菜单里的「看一眼现在的屏幕」——弹窗会给出场景描述和截图路径。

**隐私设计**（这块比功能本身更需要解释）：

- **默认关闭**，开关在右键菜单；第一次开启要过一次确认框，说明采样频率和用途。关掉立即停止。
- 缩略图只在主进程内存里存在，**发给渲染进程的只有数字**。
- **平时不落盘**。只有你点「看一眼现在的屏幕」才会存一张 `look-YYYYMMDD-HH-mm-ss.png` 到数据目录（只保留最近 8 张），并弹窗告诉你它看到了什么、存在哪。
- 左上角小眼睛常驻表示"正在看"；宠物隐藏 / 锁屏 / 休眠时停止采样。

**为什么场景要"连续 2 次才认"**：3 秒一采样，光标闪一下就能让全屏平均亮度变化越过阈值，第一版场景会在 `video` / `bright` 之间来回跳。现在改用「变化格子占比」（>22% 才算视频），并且新场景连续出现 2 次才切换；另外启动后的前 2 帧只预热不报告——首帧常常是黑的，拿它做差分会被误判成整屏视频。

**验证**：`PET_SCREEN_TEST=1` 用 1 秒间隔采样，日志里有特征值、`describe` 文案和 `look-*.png`，再注入一个"视频"场景验证动作触发；`PET_SCREEN=1` 模拟"设置里已允许"的启动路径。实测：默认关闭时 `screen vision ready {enabled:false}` 且零采样；开启后 320×180 采样、look 全屏 2560×1440、眼睛指示均正常。

## 为什么窗口比宠物宽 3 倍

这是踩出来的，不是设计洁癖：

**透明窗口只要被移动，Windows 就会重新合成一次；逐帧移动 = 逐帧闪。** 更糟的是在 125% 这类非整数缩放下，`setPosition` 每次还会把窗口宽度改掉 1–2px（实测 0.7 秒内 32 次 resize，宽度从 176 涨到 260），于是"走动闪烁"和"变大后缩不回去"是同一个根因。

所以架构是：**窗口 = 3 个宠物的宽度，宠物在窗口内部平移**。只有宠物快到窗口边界时，窗口才整体挪一格（约每走 176px 一次，0.5 次/秒），并同步把精灵偏移量减掉同样的值——画面上完全连续。改完之后窗口尺寸一动不动，resize 事件为 0。

还有第二层：**窗口位置必须落在物理像素网格上**。125% 这类缩放下，整数 DIP 坐标换算成物理像素会出现 .5，Windows 就会把窗口尺寸报成 1px 大或小——于是"每移动一次就 resize 一次"。

所以：窗口位置吸附到 4 DIP 的网格（4 × 1.25 = 5 物理像素），零头交给精灵偏移 `offX / offY` 承担，画面依然连续。窗口尺寸也刻意取了在 100% / 125% / 150% 下都是整数物理像素的值（宽 3×176+2、高 176+16）。

对应代码：`window.js` 的 `WINDOW_SPAN` / `WINDOW_SLACK`、`pet.js` 的 `placeSprite()` / `placeSpriteY()`、`main.js` 的 `snapStepFor()`。**下落（FALL）也必须走 `placeSpriteY`**——早期版本在那里直接改 `pos.y`，绕过了吸附，竖直拖拽时就会抖。

## 接入 DSH（已实现）

桌宠会读取 DSH 里**所有** Agent 的实时状态，并在空闲时改为播放对应的工作动画。

**架构**：DSH 是独立进程，宠物读不到它的事件，所以中间有一个只读桥：

```
DSH Host                         桌宠渲染进程
┌──────────────────────┐         ┌──────────────────────┐
│ dsh-fleet-bridge 插件 │  HTTP   │ fleet.js  (SSE+轮询) │
│  api-session/*       │ ──────► │ fleet-view.js (折叠) │
│  approval/request    │ :17301  │ main.js → 播片段     │
└──────────────────────┘         └──────────────────────┘
```

| 组件 | 位置 | 作用 |
|---|---|---|
| `dsh-fleet-bridge` | [dsh-bridge/](dsh-bridge/) | DSH Host 插件，把状态汇总后开在 `127.0.0.1:17301` |
| `fleet.js` | `src/renderer/pet/fleet.js` | SSE 订阅 + 2 秒轮询兜底 |
| `fleet-view.js` | `src/renderer/pet/fleet-view.js` | 把原始计数折叠成一个"编队态" |

**接口**：`GET /snapshot`（全量）、`GET /stream`（SSE）、`GET /health`。详见 [dsh-bridge/docs/DETAIL.md](dsh-bridge/docs/DETAIL.md)。

**状态 → 动画映射**：

| 编队态 | 触发 | 播放 | 徽章 |
|---|---|---|---|
| `alert` | 有 approval / 提问在等你 | 工作状态-原地踱步张望 | **红色**，数字 = 等待数 |
| `error` | 有 Agent 出错 | 工作状态-垂头叹气冒汗 | 橙色 |
| `busy` | 有 Agent 在跑 | 工作状态-忙碌点按 | 深色，数字 = 运行数 |
| `idle` | 都没有 | 恢复待机呼吸 / 随机小动作 | 隐藏 |

**可见读数**（`fleet-indicator.js`）：宠物右上角一个数字徽章，表示"几个 agent 在跑"；有人等你确认时变红、数字变成等待数，并在宠物右侧弹一句「有 1 件事等你确认」。气泡放在**右侧**而不是上方——窗口只有一格高，放上面会被裁掉，右边有 177px 空白可用。

**点徽章看是谁**：点那个数字会弹一个原生菜单，逐条列出正在运行 / 等待 / 出错的 Agent：

```
在忙 / 等你确认
  ⏳  ZCode·子  任务C          等你确认
  ⚠  ZCode·主  zhuochong
  ▶  DSH·主    zhuochong
──────────────
  复制全部 ID
```

每行 = 状态标记 + 来源(DSH/ZCode) + 主/子 + 目录名 + 等待原因。点某一行把该会话的 session id 复制到剪贴板，方便拿去定位。

实现上的两个必要细节：

1. **徽章必须自己进入命中区**。窗口在透明区是穿透的，如果不把徽章矩形算进 `hitCell`，鼠标在那上面仍然穿透到桌面，徽章永远点不到。所以 `hitCell` 额外判断了徽章的 DOM 矩形。
2. **徽章上的 `pointerdown` 不能启动拖拽**。否则手势会抢走 click，徽章收不到点击。所以在 `pointerdown` 里用 `event.target.closest('#fleet-badge')` 提前返回。

用原生菜单而不是窗口内面板，是因为宠物窗口只有一格高（192px），放不下列表；原生菜单可以画到窗口外，并且自己管理关闭。

三条设计约束（都是踩出来的）：

1. **只读**：桥不写任何东西回 DSH；`approval/request` 是 waterfall，监听器只观察并 `next()` 透传，绝不拦截审批。
2. **粘滞**：`busy → idle` 要静默 1.5 秒才切。否则两个 agent 交替干活时，宠物会在两个动画之间闪。
3. **拖拽/点击优先**：编队态只覆盖待机类状态；被抓住或点击时永远是即时反馈，不能等 DSH。

**怎么判断"在跑"**：用 `ctx.agents.turnBoundaryOf(session).openTurnStartSeq != null`——"回合开了没结束"，这是插件在会话中途被装上时唯一可靠的全量判据。（`api-session/*` 只描述变化，不补历史。）

**approval 链路的验证方式**：真实审批不好制造（session 级提权不走 `approval/request`），所以 `.tmp/test-approval.js` 直接驱动监听器：断言 `next()` 被调用、结果原样返回、审批挂起期间 `waiting=1`、完成后清零。8 项全过。

**离线降级**：桥没装/没启动时，`link offline`，宠物回到纯陪伴模式，不报错、不弹窗。

## 接入 ZCode（已实现）

ZCode 保持**零侵入**：不改它、不装插件、不需要它提供任何接口。

**难点在于它什么都不给**：桌面版没有任何监听端口（实测 `3030/5173/3000/8080` 全部关闭），也没有事件流。状态只落在本地 SQLite 里（`~/.zcode/cli/db/db.sqlite`，220+ MB）。所以只能**读库 + 推断**。

```
ZCode                    桌宠主进程              渲染进程
┌──────────────┐         ┌──────────────┐       ┌──────────────┐
│ db.sqlite    │ 只读轮询 │ zcode.js     │  IPC  │ fleet-view   │
│  session     │ ──────► │ node:sqlite  │ ────► │  多源合并     │
│  message     │  2 秒   │ 推断状态阶梯  │       │              │
│  presence    │         └──────────────┘       └──────────────┘
└──────────────┘
```

**推断阶梯**（每条都在真实数据上验过）：

| 判据 | 得出 | 说明 |
|---|---|---|
| `time_compacting` 非空 | running | 正在压缩上下文，绝对是活动 |
| 有 `time_updated ≈ time_created` 的 assistant 消息，且最近 60s 内写过 | running | **消息还没收尾 = 正在生成**，最接近实时 |
| `last_outcome IS NULL` 且 `time_updated` 在 60s 内 | running | 回合没结束 |
| `last_outcome = 'error'` 且在 60s 内 | error | 出错 |
| 其他 | idle | |

**`session_runtime_presence` 不能单独信**：实测同一会话有 4 行来自不同进程、其中多个 PID 已被回收，`time_updated` 甚至是 24 天前。它只能作为"这一轮有没有存活进程"的辅助证据。

**两条关键实现细节**：

1. **`zone:sqlite` 是懒加载的**——`require` 放在 `openDb()` 里。这样在没有该模块的 Node 上，整个源降级为"不可用"，而不是让宠物启动崩溃。
2. **首帧会丢**：主进程第一次轮询往往早于页面加载完成，`webContents.send` 发出去没人收。所以渲染进程启动时额外 `invoke('pet:zcode-latest')` 主动拉一次当前快照，之后才依赖推送。

**能力声明**：ZCode 源报 `waiting: false`（读不到审批状态），所以 `alert` 状态只可能来自 DSH。

| 文件 | 作用 |
|---|---|
| `src/main/zcode.js` | 主进程：只读轮询 + 推断阶梯 |
| `src/renderer/pet/fleet-view.js` | 多源合并（每源独立粘滞） |

**粘滞按源区分**：DSH 是事件，`busy→idle` 只等 1.5 秒；ZCode 是推断，等 **10 秒**才敢回落——因为它本来就有滞后，跟 DSH 一样快会抖。

## 锁屏 / 休眠后的恢复

**症状**：锁屏回来之后，宠物有时拖不动。

**试过但不够的三条路**（记下来，别再走一遍）：

1. 只清手势状态（`press`、pointer capture）——不够，窗口在 OS 层面仍然是穿透的。
2. 解锁时调 `setIgnoreMouseEvents(true)` 重置——**有害**。这是 OS 级的 layered 窗口属性，在锁屏这种窗口状态切换的时机设置它，标志会卡死，之后连 `setIgnoreMouseEvents(false)` 都清不掉。
3. 让宠物在鼠标靠近时停下（`pauseWander`）——顺手修掉了"宠物走过光标、交互态翻转、点击落在穿透帧被丢弃"这个真实问题，但**单独不足以**解决锁屏后的卡死。

**最终方案：解锁后重建窗口。**

`powerMonitor` 监听 `lock-screen` / `suspend` / `unlock-screen` / `resume`（Windows 上这两对事件不一定都发，四个都接）。解锁后延迟 250ms 调用 `rebuildWindow()`：保存位置 → 销毁旧窗口 → 建新窗口 → 重新加载动画。**只有全新窗口能保证穿透标志和输入路由是干净的**，代价是约 0.4 秒重载。

**实现上有个坑**：`destroy()` 最后一个窗口会触发 `window-all-closed` → `app.quit()`，重建流程半路把进程杀了。必须先建新窗口、再销毁旧的（这样窗口数从不为 0）。

实测重建日志：

```
power: test-unlock
rebuilding window  {位置 1600,920}
window created     {why: power-test-unlock, 同位置}
clips loaded: 114          ← 重建耗时约 0.4 秒
fleet busy (zcode+dsh)     ← 两个源自动重连
window state {visible:true, topmost:true}
```

**验证局限**：`PET_POWER_TEST=1` 能模拟锁屏/解锁路径（验证重建逻辑），但真实锁屏下的 OS 窗口状态只能实测。

**2026-12-01 实测通过**：真实锁屏→解锁后 `pet.log` 里出现 `rebuilding window {"why":"power-unlock-screen"}` → 新窗口创建 → 约 0.4 秒后 `clips loaded: 114`，随后拖拽正常。结论：解锁重建这条路是对的，一次就够，不用再往「清手势状态」方向找。

## 真正让点击丢掉的那一层（后来才查清）

解锁重建解决的是「窗口状态被 OS 搞坏」。但"有时点不动"还有第二个原因，和锁屏无关，只是锁屏让它更容易撞上：

1. 判断「光标在不在宠物身上」有两套坐标来源——主进程每 30ms 轮询一次 `screen.getCursorScreenPoint()`，以及渲染进程收到的转发 `PointerEvent`（`clientX/clientY`）。**两者对同一个光标位置会差 40~50 像素**（日志实测：`via poll x=57 y=60` 与 `via move x=94 y=9` 同时成立）。
2. 于是 `interactive` 在 30~150ms 的周期里来回翻转，日志里能数到 5 次/秒。每次翻转都是一次 `setIgnoreMouseEvents` 的 OS 调用。
3. `pointerdown` 处理器里有 `if (!interactive) return`。点击正好落在「刚翻成穿透」的那一帧时，`pointerdown` 其实已经收到了，却被这个变量拦掉 → 按不下去 → 表现为"拖不动"。日志原文：

   ```
   10:02:10.190  interactive=false via move  x=51 y=69
   10:02:10.192  pointerdown interactive=false buttons=1   ← OS 送进来了，被自己丢掉
   ```

**修法（已打包部署到 `app\`，2026-12-01）**：

- `pointerdown` **不再看 `interactive`**：事件既然到得了，就说明 OS 认为可交互，`interactive` 只是落后了一步。右键菜单同理。
- 进入交互可以用转发事件（快），**离开只由轮询决定**（单一坐标系）；`pointerleave` 在最近 120ms 内轮询还判定「在宠物身上」时忽略。翻转从 5 次/秒降到 0。
- 菜单加 **「修复拖动」（Ctrl+Alt+Shift+R）**：直接重建窗口。这是最后的安全阀——穿透标志是 OS 状态，Electron 读不回来，所以必须有一个「按一下就干净」的入口，而不是只能重启程序。
- 主进程加了指针健康计数：`interactive=true/false via poll|move|leave`、`pointerdown/up`、`input beat: buttons` 全部进 `pet.log`。下次再出问题，看一眼就知道是「OS 吞了点击」还是「手势卡住」。
- 解锁重建后会回读页面状态（`post-rebuild input state`），不再只是"重建了，应该好了"。
- 另加了楔死自动检测（按住左键、光标在宠物身上、页面 500ms 内没收到 `pointerdown` → 先重置标志，8 秒后仍复现就重建窗口）。**这条没有实测验证**，只做过代码路径检查。注意判据里那 500ms：它防的是「点击被页面自己忽略掉」（比如点的是数字徽章）被误判成楔死。


## 隐藏 / 恢复

- **`Ctrl+Alt+Shift+P`** 切换显示隐藏（`Ctrl+Alt+P` 在多数机器上已被占用，程序会依次尝试 `Ctrl+Alt+P` → `Ctrl+Alt+Shift+P` → `Ctrl+Alt+O`，实际生效的那个写在 `pet.log` 里）
- 托盘图标（Win11 默认在任务栏 `^` 溢出区，可拖到任务栏固定）
- 隐藏时会弹一个托盘气泡提示恢复方式
- 重复执行 `pnpm start` 也会把隐藏中的实例叫出来（单实例机制）

**实现上有个坑，别改回去**：隐藏用的是 `win.setOpacity(0)`，**不是** `win.hide()`。Electron 在 Windows 上 `hide()/show()` 之后会把 `WS_EX_TRANSPARENT`（点击穿透标志）永久留在窗口上，之后连显式 `setIgnoreMouseEvents(false)` 都清不掉——表现就是"恢复显示后再也拖不动"。窗口保持存活、只改不透明度就没有这个状态。

## 打包成 exe

```powershell
pnpm dist          # 只出便携版（默认）
pnpm dist:all      # 便携版 + NSIS 安装包
```

产物在 `dist\`：

| 文件 | 说明 |
|---|---|
| `zhuochong-0.1.0-portable.exe` | **单文件绿色版**（约 111 MB），双击即用，不需要装 Node |
| `dist\win-unpacked\` | 打包中间产物（同内容的目录版，便于排查） |

**这台机器上打包踩到的坑（都已在配置里处理）：**

1. **`electronDist` 指向本地 Electron**：electron-builder 默认会去下载 Electron，而它的下载代码要求 `@electron/get` 的某个枚举，该枚举在装到的版本里不存在（`Cannot read properties of undefined (reading 'ReadWrite')`）。因为二进制已经解压在 `node_modules/electron/dist`，直接让它用本地这份就绕过了整条下载路径。
2. **`@electron/get` 版本冲突**：`electron` 要 v5、`app-builder-lib` 要 v3，扁平安装只剩一份。已把 v3 装到根，并给 `app-builder-lib/out/util/electronGet.js` 打了 3 处小补丁（把那个不存在的枚举替换成字面量）。**重装依赖后这些补丁会丢**，构建若再报同一个错，重新打一次即可。
3. **NSIS 安装包出不来**：electron-builder 生成安装包时要**实际执行一次安装程序**来提取卸载器，在受限/无桌面会话的环境里会失败（`process failed 2`）。要出安装包，请在普通桌面会话里跑 `pnpm dist:all`。
4. **pnpm 的两个设置**：`nodeLinker: hoisted` 和 `storeDir` 必须写在 `pnpm-workspace.yaml` 里（pnpm 11 不再从 `.npmrc` 读它们），否则会撞 "Maximum call stack size exceeded"。

未签名是预期行为：首次运行会弹 SmartScreen，选"更多信息 → 仍要运行"。

### 部署到 `app\`（正在跑的那份）

```powershell
# 1. 出包（必须在普通桌面会话里跑，见下面第 5 条）
node node_modules\electron-builder\cli.js --win portable

# 2. 关掉正在跑的宠物（托盘右键 → 退出，或 Stop-Process -Name ZhuochongPet）

# 3. 把新产物覆盖到 app\，保留 app\data（那是打包版的配置和日志）
robocopy dist\win-unpacked app /E

# 4. 用启动器拉起来
wscript.exe app\启动桌宠.vbs
```

`app\` 就是 `dist\win-unpacked` 的副本，**不要**把 `app\data` 覆盖掉——打包版的 `settings.json` 和 `pet.log` 都在里面。

验证部署成功的标志：`app\data\pet.log` 里出现 `repair shortcut registered Control+Alt+Shift+R`（这一行只有新代码才会打）。

5. **构建要能 spawn 子进程**：`@electron/rebuild` 会用管道 stdio 去 fork，受限沙箱里直接 `spawn EPERM`，`electron-builder` 连第一步都过不去。同理，Electron 自己也跑不起来（`platform_channel.cc ... 拒绝访问`）。所以「打包」和「启动」这两步必须在普通/完全权限的 shell 里做，而 `node --check` 这种没输出的命令受限也能跑。

## 排查开关

| 环境变量 | 作用 |
|---|---|
| `PET_DATA_DIR=D:\dir` | 指定数据目录（绿色版/多开） |
| `PET_PROBE=1` | 启动后把画布尺寸、像素采样、窗口状态写进 `pet.log`，并截一张窗口自身合成图到 `capture.png` |
| `PET_OPAQUE=1` | 用不透明绿底启动，用来二分"是没画还是没上屏" |
| `PET_DRAG_TEST=1` | 在页面内合成一次拖拽，检查窗口是否漂移 |
| `PET_SCALE_TEST=1` | 依次切 1.35× → 1× → 0.75×，检查能否还原 |
| `PET_POWER_TEST=1` | 模拟锁屏→解锁（含窗口重建），不用真的锁屏 |
| `PET_WEDGE_SIM=soft` | 强制把窗口设成穿透但页面仍认为可交互，复现"点击被吞"；`hard` 会反复重设，逼出重建那一档 |
| `PET_PROBE_RECT=1` | 每 2.5 秒把宠物真身矩形写进 `pet.log`（外部脚本驱动鼠标时用来定位） |
| `PET_WANDER_OFF=1` | 关掉自由走动，让宠物待在原地便于测试（不改 `settings.json`） |
| `PET_NO_FLEET=1` | 关掉 DSH/ZCode 状态覆盖，拍宠物自己的动画用 |
| `PET_SCREEN=1` | 跳过菜单，直接按"已允许看屏幕"启动（用于验证开启路径） |
| `PET_SCREEN_TEST=1` | 1 秒采样一次，跑屏幕感知自检：特征值、`describe`、`look-*.png`、注入视频场景看气泡 |

## 运行

```powershell
pnpm install        # 首次
pnpm start          # 启动
```

`pnpm start` 走的是 `scripts/start.js` 而不是直接 `electron .`，原因见下面「环境坑」。

停止：托盘右键 → 退出，或在终端 `Ctrl+C`。

## 环境坑（都已处理）

| 现象 | 原因 | 处理 |
|---|---|---|
| 启动即报 `Cannot read properties of undefined (reading 'isPackaged')` | 环境里有 `ELECTRON_RUN_AS_NODE=1`，electron.exe 退化成纯 Node 跑脚本 | `scripts/start.js` 启动前删掉这个变量 |
| 双击启动器只闪一下，`launcher.log` 里 `exit code = 9`，`start-output.log` 写 `bad option: --no-sandbox` | 同一件事，但发生在**打包版**：`ELECTRON_RUN_AS_NODE=1` 是从 VS Code / 嵌了 Node 的终端继承来的 | `app\启动桌宠.vbs` 里也加了一句 `sh.Environment("PROCESS").Remove "ELECTRON_RUN_AS_NODE"` |
| 进程一闪而过，stderr 里有 `platform_channel.cc Check failed: 拒绝访问` | Chromium 子进程通信要创建**命名管道**，受限沙箱会禁止 | 在受限环境里加 `--no-sandbox`：`node scripts/start.js --no-sandbox` |
| `electron-builder` 报 `spawn EPERM` | 它用管道 stdio fork 子进程，受限沙箱禁止 | 打包在普通/完全权限的 shell 里跑 |
| 双击无反应，`%APPDATA%` 写不进去 | Chromium 的 profile 锁文件创建失败，且发生在我们的代码之前 | 启动时探测数据目录可写性，不可写则自动回落到 `%TEMP%\zhuochong-data`，并记进 `pet.log` |
| Electron 二进制没下载 | pnpm 默认拦截安装脚本 | 见下 |

补下载 Electron 二进制：

```powershell
$env:ELECTRON_MIRROR = 'https://registry.npmmirror.com/-/binary/electron/'
$env:ELECTRON_CUSTOM_DIR = '{{ version }}'
node node_modules/.pnpm/electron@45.5.0/node_modules/electron/install.js
```

## 操作

| 操作 | 效果 |
|---|---|
| 鼠标移到宠物身上 | 变成抓取光标，窗口变可交互（其余区域继续穿透） |
| 左键拖 | 抓起来；松手自由落体 |
| 单击 | 互动（跳一下 + 爱心） |
| 右键 | 菜单 |
| 右键菜单「修复拖动」/ `Ctrl+Alt+Shift+R` | 重建窗口。宠物点不动、拖不动时按这个，不用重启程序 |
| 右键「看见屏幕」 | 开/关屏幕感知（第一次开启有确认框） |
| 右键「看一眼现在的屏幕」 | 立刻截一张全屏存到数据目录，并弹窗告诉你它看到了什么 |
| 托盘左键 | 显示 / 隐藏 |
| 托盘右键 | 完整菜单 |

## 数据位置

- 默认：`%APPDATA%\zhuochong\`（`settings.json` + `pet.log` + Chromium profile）
- 覆盖：设 `PET_DATA_DIR=D:\some\dir` 即可做绿色版/多开
- 自动兜底：上面两个都不可写时回落 `%TEMP%\zhuochong-data`
- `pet.log` 里记录了启动、窗口状态、托盘、渲染进程错误，排查问题先看它
- 只有点过「看一眼现在的屏幕」才会有 `look-*.png`（最近 8 张，旧的自动删）

## 结构

```
scripts/
  start.js        启动器：清理 ELECTRON_RUN_AS_NODE、继承 stdio、转发参数
assets/
  clips/          13 段透明 WebM + manifest.js（裁剪框、循环标记、状态映射）
src/
  main/
    main.js       生命周期、单实例、IPC、托盘、光标轮询、数据目录兜底
    window.js     宠物窗口：透明/置顶/穿透/不抢焦点/多屏夹取（3 倍宽的格子带）
    menu.js       托盘与右键共用的一份菜单
    settings.js   配置原子读写
    log.js        文件日志（常驻程序的排查入口）
    vision.js     屏幕感知：320×180 缩略图 → 亮度/颜色/变化 → 场景（像素不出主进程）
  preload/
    preload.cjs   contextBridge 白名单（渲染进程拿不到 Node）
  renderer/
    index.html
    main.js       状态→片段映射、手势、IPC 接线、屏幕反应
    pet/
      clips.js    透明 WebM 播放器（预载、交叉淡入、裁剪布局）
      pet.js      状态机 + 物理（idle/walk/drag/fall/land/react/sleep）
      painter.js  旧的程序化绘制（未加载，兜底用）
build/
  icon.png / icon.ico / tray.png / tray-16.png / preview.png
```

## 验证状态（诚实清单）

**已经验证**（有日志或截图证据）：

- 启动 → 窗口创建 → 页面加载 → 显示，`visible=true`、`topmost=true`、Z 序无遮挡
- 渲染正确：窗口自身合成截图见 `build/preview.png`
- 配置持久化：`settings.json` 按预期写入位置与开关
- 托盘图标对象创建成功（16×16）
- 多屏/DPR：主屏 2560×1440 @125%，窗口按 DIP 落位正确
- 真实锁屏 → 解锁触发窗口重建（`power-unlock-screen`），重建后拖拽正常（2026-12-01 实测，用户确认）
- 新版本已打包部署到 `app\`：`pet.log` 出现 `repair shortcut registered Control+Alt+Shift+R`（新代码特征）
- 屏幕感知：默认关闭时 `screen vision ready {enabled:false}` 且零采样；开启后 320×180 采样、场景判定、眼睛指示正常；`look` 全屏 2560×1440 截图与 `describe` 文案一致

**未验证**（需要真人交互，无法自动化）：

- 交互态翻转 churn 的修复效果：代码里已改成「进入可快、离开只认轮询」，日志会把每次翻转的来源写下来，但"翻转是否真的降到 0"要在真实使用里数
- 楔死自动检测：只做过代码路径检查。它的判据是「左键按住、光标已在宠物身上、页面在 500ms 内没收到过 `pointerdown`」——真出问题时看 `pet.log` 里有没有 `input wedge detected`
- 拖拽手感、单击/右键、透明区点击穿透、重开后的位置恢复、托盘菜单视觉

## 已知限制

- 独占全屏的游戏一定盖不住（Windows 的系统限制）
- 远程桌面 / 个别核显驱动下透明可能失效（可用 `PET_OPAQUE=1` 启动做二分排查）
- 开机自启只在打包后生效（开发模式下会把 electron.exe 注册进去，已加 `app.isPackaged` 保护）
- 托盘图标建议用 16×16 原生图（`build/tray-16.png`），放大图会被 Windows 缩得很糊
- BitBlt 类截图工具（含部分录屏软件）拍不到透明的 Electron 窗口，属正常现象
- 屏幕感知：独占全屏的 DX 游戏可能截到黑屏（系统限制）；「看一眼」的截图会存进数据目录（只保留最近 8 张），共享屏幕/演示前记得关掉

## 下一步

还剩的真事：

- 观察一段时间 `pet.log` 里的 `interactive=` 行：确认翻转 churn 真的消失了（目标：不动鼠标时 0 行），以及楔死检测有没有误报。
- 楔死自动检测需要一个「真实卡住」的样本才算验证过；目前只有代码路径检查。
- NSIS 安装包（`pnpm dist:all`）还没出过，需要普通桌面会话。
