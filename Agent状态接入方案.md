# 桌宠接入 DSH Agent 状态 — 可行性结论与设计（v1）

> 配套文档：[桌宠制作方案.md](E:\zhuochong\桌宠制作方案.md) 第 8 节「和 DSH 联动」
> 全部 API 事实来自本机 `cordis_inspect_query`（Host `Service` / `Event` 实测，2026-11-26），非记忆推测。

---

## 1. 结论

**能。** DSH 不是"没有对外状态"，它内部本来就有一套完整的事件面：每个 agent 的 `idle ⇄ running` 切换、agent 的创建/销毁、子代理起停、workflow 阶段、审批与提问请求、错误——全都有对应的 Event 或 Service 可读。

缺的只有一件事：**这些都在 DSH 进程内存里，桌宠是另一个进程**。所以工作量的重心不是"能不能拿到状态"，而是"怎么把状态安全地送出去"——这需要写一个很小的 DSH Host 插件做桥。

给个量级：**插件侧约 150–250 行，桌宠侧约 200 行**，一天内能跑通"宠物头上顶个气泡显示 `3 running / 1 等你确认`"。

> **补充（接入 ZCode 后）**：以上只对 DSH 成立。ZCode 属于**另一类源**——没有事件流、没有本地端口（实测无任何监听端口），只能只读它的 SQLite 做采样推断，时效与权威性都低一档。所以桌宠的 `fleet` 层必须做成**多源适配器**（`Source` 接口 + `capabilities`），不能绑死在 DSH 的事件模型上。详见 [ZCode接入方案.md](E:\zhuochong\ZCode接入方案.md)。

---

## 2. 能拿到什么（实测数据源）

### 2.1 Agent 状态变化（核心）

```ts
'agent/status'(this: Scoped<Agent>, payload: { agent: Agent; status: AgentStatus }): void
// Agent        = { readonly id: SessionId }
// AgentStatus  = 'idle' | 'running'
```

只有两个值，但正好是桌宠要的。语义（照抄本机文档）：`running` 是"有 driver 被调度或正在执行"，`idle` 是"没有 driver 还在跑"。**不是"这次对话说完没"**——`idle` 判定比"看起来干完活了"更严格，这点对桌宠有利（不会提前收工）。

### 2.2 会话编排面（跨会话、含冷会话）

| 事件 / 方法 | 给什么 | 用途 |
|---|---|---|
| `'api-session/status'(sessionId, running: boolean)` | 某会话的 agent 运行态变了 | 跨会话主来源 |
| `'api-session/added'(summary: SessionSummary)` | 会话出现，或它的 Agent 被创建/销毁 | 动态增减宠物要显示的对象 |
| `'api-session/removed'(sessionId)` | 会话离开 Host 注册表 | 同上 |
| `'api-session/activity'(sessionId, updatedAt)` | 用户消息推进了会话活跃时间 | 排序、"最近在忙哪个" |
| `'api-session/error'(sessionId, message)` | agent 在 turn 之外失败 | 报错表现 |
| `ctx.agents.list(): Agent[]` | **本进程全部活着的 agent**（含子代理） | 快照 |
| `ctx.sessionQuery.listSessions(): Promise<SessionRecord[]>` | 会话记录（活 + 冷磁盘） | 冷会话显示"上次活动" |
| `ctx.sessionController.list(...)` | 会话列表（Remote 版） | 带 GUI 语义的列表 |
| `ctx.sessionController.control(signal)` | `AsyncIterable<SessionControlFrame>` | 全量控制流（GUI 就用它） |

### 2.3 子代理与 workflow

```ts
'subagent/start'(info: SubagentRunInfo)     // 子代理起来了
'subagent/end'(info: SubagentRunEndInfo)    // 子代理结束了
'workflow/start' / 'workflow/phase' / 'workflow/log' / 'workflow/end'
'workflow/agent-start' / 'workflow/agent-end'   // 脚本里每个 agent() 调用
ctx.subagents.listDescendants(rootSessionId)     // 树形结构
```

子代理本身就是 Agent，所以也走 `agent/status`——**同一个事件就覆盖了整棵树**，不用为每层单独订阅。

### 2.4 "卡在等人"的状态（桌宠最该表现的那一个）

| 来源 | 说明 |
|---|---|
| `'approval/request'` (waterfall) | 有工具调用要你批；监听器必须 `return next()`，只读观察安全 |
| `'user-questions/request'` (waterfall) | 有选择题要你答 |
| `ctx.actionCards.view(session): ActionCardView` | 该会话当前待处理的卡片（拉取式，不用挂 waterfall） |

这块是桌宠的真正价值点：**你现在必须切回 DSH 窗口才知道有东西在等你。**宠物举牌比系统通知更难被忽略。

### 2.5 其他可顺手接的

- `'agent/error'` / `'goal/changed'` / `'tools/result'` / `'agent/assistant-stream'`（实时 token，做"打字中"表现很带感，但流量大，v1 不接）
- `ctx.tokenMeter.contextPressure(session)` → 上下文压力，可以做成宠物"喘气"

---

## 3. 拿不到的 / 边界（先说清楚，免得做完发现不对）

| 边界 | 影响 | 处理 |
|---|---|---|
| **只覆盖同一个 DSH 进程** | 多个 DSH 实例（不同端口/profile）互相看不到 | 插件配置里带 `sources` 列表，桌宠连多个端点；v1 先单实例 |
| **冷会话没有 running 态** | 磁盘里的历史会话只能显示"上次活动" | 灰显 + 时间戳，不参与活跃计数 |
| 子代理/workflow 的 agent 常常**没有人类可读名字** | 只能显示 `agent-3` | 用 `parentId` 折算成"主任务 › 分支3" |
| `agent/status` 是**进程内**事件，不落盘 | 重启后历史状态不可回放 | 桌宠重启即拉一次 `/snapshot`，不依赖增量 |
| 事件是 transition-only，**没有"当前全量"** | 单靠订阅拼不出初始状态 | snapshot（拉）+ delta（推）双轨，这是协议设计的硬要求 |
| GUI 的 `/api` 需要鉴权 | 外部进程拿不到 token（token 在页面 boot payload 里） | 不碰 `/api`，插件自己开端口，见 §4 |

---

## 4. 架构：谁当服务端

三条路线，推荐 A。

| 路线 | 谁当服务端 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| **A. 插件开只读 SSE 端口** | DSH 插件 | 不受 GUI 鉴权约束；用 Node 原生 `http` + SSE，**零额外依赖**；桌宠只管连，重连逻辑简单；多视图（宠物/菜单栏小件）可复用 | 多占一个本地端口 | **推荐** |
| B. 复用 DSH 的 web server 注册路由 | DSH 自身 | 不新开端口 | 自定义 route 要过信任/admission 模型；`/api` 走的是内部 RPC 协议（Remote over stream），外部实现成本极高 | 不推荐 |
| C. 桌宠开端口，插件 push | 桌宠 | 插件侧只是发 HTTP POST，最省事 | 桌宠没开时插件要吞错误；心跳/端口发现都要自己做 | 备选 |
| D. 直接 tail 磁盘 session log | 无 | 零耦合 | **拿不到 running/idle**（那是内存态）；格式是内部结构，随时变 | 排除 |

选 SSE 不选 WebSocket 的原因：单向、原生 `EventSource`（渲染进程不用引库）、自动重连、过代理无坑。桌宠不需要反向通道。

```
┌──────── DSH 进程 ────────┐              ┌──────── 桌宠 (Electron) ────────┐
│ Host 插件                 │              │ 主进程                           │
│  ├ 订阅 agent/status 等   │   SSE        │  fleet-client  (EventSource)    │
│  ├ 维护内存状态表         │ ──────────►  │  fleet-state   归一化 + 粘滞     │
│  └ http 127.0.0.1:17301   │  /snapshot   │        │                         │
│     ├ GET /snapshot       │ ◄──────────  │        ▼ IPC                     │
│     ├ GET /stream (SSE)   │              │ 渲染进程 state-machine           │
│     └ GET /health         │              │   + 气泡 / 徽章 / 分身            │
└──────────────────────────┘              └─────────────────────────────────┘
```

安全底线：**只绑 `127.0.0.1`、只读、无任何写接口、不带会话正文**（标题可选、本地显示）。端口 17301 被占就试 17310。

---

## 5. 协议草案

### 5.1 `GET /snapshot` → 全量

```json
{
  "rev": 42,
  "ts": 1764136800123,
  "harness": { "origin": "http://127.0.0.1:12526", "profile": "default" },
  "counts": { "running": 2, "waiting": 1, "error": 0, "idle": 5 },
  "agents": [
    {
      "id": "sess_01ABC",
      "role": "root",
      "parentId": null,
      "label": "桌宠",
      "status": "waiting",
      "waiting": "approval",
      "cwd": "E:\\zhuochong",
      "activityAt": 1764136799000
    },
    {
      "id": "sess_01ABD",
      "role": "subagent",
      "parentId": "sess_01ABC",
      "label": "reviewer",
      "status": "running",
      "waiting": null,
      "activityAt": 1764136800000
    }
  ]
}
```

`status` 已归一化：`running | waiting | error | idle`。原始 `AgentStatus` 只有两值，`waiting`/`error` 由插件按 §2.4 的证据折算——**归一化放在插件里，桌宠不做业务推断**，这样以后 DSH 加状态不用改桌宠。

### 5.2 `GET /stream`（SSE）

```
event: hello
data: {"rev": 42}

event: patch
data: {"id":"sess_01ABC","status":"running","rev":43}

event: counts
data: {"running":2,"waiting":1,"error":0,"idle":5,"rev":43}

event: gone
data: {"id":"sess_01ABD","rev":44}
```

- `id:` 用 `rev` 做 Last-Event-ID 续传；断线后桌宠先拉 `/snapshot` 再重连，不依赖补发。
- 心跳 `: ping` 每 15s，防止中间层掐断。

### 5.3 节流（必须做，不是优化项）

workflow 里几十个 agent 同时起停会产生状态风暴。插件侧**合并窗口 200 ms** + 全局 `rev` 递增去重，只发最终态。不做这一步，宠物会抽风。

---

## 6. 状态 → 宠物表现

宠物侧不直接消费 6 种原始状态，先归一成"编队态"（fleet state），再叠事件脉冲：

```ts
function foldFleet(s): 'alert' | 'error' | 'busy' | 'idle' {
  if (s.counts.waiting > 0) return 'alert'      // 最高优先级
  if (s.counts.error > 0)   return 'error'
  if (s.counts.running > 0) return 'busy'
  return 'idle'
}
```

| 编队态 | 触发条件 | 宠物表现 | 优先级 |
|---|---|---|---|
| `alert` | 有 approval / question 待处理 | 举牌 + 气泡「有 1 件事等你确认」+ 轻微抖动；去重后每 30s 再提醒一次 | 5（最高，可打断一切） |
| `error` | 最近 60s 内出现 agent 错误 | 摔倒 + 头顶「!」3 秒，然后回到上一层态 | 4 |
| `busy` | 有 agent running | 敲键盘 / 搬砖循环动画；头顶数字徽章显示 running 数 | 3 |
| `idle` | 全部 idle | 打盹 / 发呆 / 随机小动作 | 1 |
| 脉冲 `done` | 有 agent 从 running→idle | 跳一下 + 比心 1.5 秒（一次性，不改变编队态） | 2（叠加层） |
| 脉冲 `spawn` | 新 agent 出现 | 冒出来一个小分身 | 2 |

### 6.1 两个必须的设计细节

**① 粘滞（sticky）**：编队态切回 `idle` 前至少驻留 1.5 s，否则"两个 agent 交替干活"会让宠物在 busy/idle 之间疯狂闪。规则：`busy → idle` 需要"持续 idle ≥ 1.5s"，`busy → alert` 立即切（提醒不能等）。

**② 分身而不是只报数**：running 的 agent 在宠物周围飘小光点/小跟班，一个光点一个 agent，最多 5 个，超出显示 `+3`。这比一个数字有"活着的多 agent"感，成本却很低（就是几个 sprite 偏移）。

### 6.2 桌宠侧改动清单

| 文件 | 改动 |
|---|---|
| `src/main/sources/types.ts` | **新增**：`Source` 接口 + `capabilities`（声明本源支不支持 waiting / subagents / 实时性等级） |
| `src/main/sources/dsh-source.ts` | **新增**：EventSource + `/snapshot` 兜底 + 重连退避（1s→30s） |
| `src/main/sources/zcode-source.ts` | **新增**：只读 SQLite 轮询 + 推断阶梯（见 [ZCode接入方案.md](E:\zhuochong\ZCode接入方案.md)） |
| `src/main/fleet-state.ts` | **新增**：多源合并、rev 去重、编队态 fold、**per-source 上升/下降延迟** |
| `src/shared/types.ts` | 加 `FleetSnapshot` / `FleetPatch` |
| `src/renderer/pet/state-machine.ts` | 加外部信号输入 `external: { fleet, pulse }`，与自发行为求并集（人给的指令优先） |
| `src/renderer/pet/fleet-badge.ts` | **新增**：数字徽章 / 分身光点 |
| `src/renderer/pet/bubble.ts` | **新增**：气泡（alert 用，含点击→打开 DSH） |
| `src/main/settings.ts` | 加 `fleet: { enabled, endpoints: ["http://127.0.0.1:17301"], showTitles }` |

**离线降级**：DSH 没开 / 插件没装 → `fleet = offline`，宠物回到纯陪伴模式，**绝不弹错误**。这是桌宠这类"背景常驻软件"的底线。

---

## 7. 插件侧要点（实现时会踩的坑）

1. **挂载点决定视野**：事件是 scope-filtered dispatch——注册在 profile 根上下文的监听器收全量，注册在某 agent 的 `agent.ctx` 上只收该 agent。要"所有 agent"就必须挂根，且**不能**在 `agent/created` 里往 `agent.ctx` 注册（那是单 agent 视角）。
2. **监听器里不许做重活**：`agent/status` 是同步 emit，回调阻塞会拖慢调度。只做"写内存表 + 标脏"，广播交给 `setTimeout(200ms)` 的合并定时器。
3. **卸载要干净**：所有注册走 `ctx.effect()`；HTTP server 在 disposer 里 `close()`，否则插件重载后端口被自己占死（典型症状：改代码后端口一直 EADDRINUSE）。
4. **waterfall 事件必须 `return next()`**：`approval/request`、`user-questions/request` 是 waterfall，观察者也要透传，否则审批链断。
5. **不要轮询 `agent/status`**（DSH 文档明确禁止），也**不要用 `whenIdle()` 判定"干完了一件事"**——一次 running 区间可能包含多轮输入。状态只信事件。
6. **别往 session log 里塞自定义事件**：`append()` 不接受新 `type`，会污染会话导致无法重新打开。
7. 端口、合并窗口、是否显示标题，全放插件 `Config`（用户能在 `cordis.patch.yml` 里改，且能扛升级）。

**待验证项（写第一版时先验，不要假设）**：
- 根上下文监听是否真能收到**全部** agent 的 `agent/status`（我按 `Scoped<Agent>` 的分发描述推断是能，需实测计数）。
- 自定义 Host 插件是否允许直接 `http.createServer` 绑本地端口（Node 侧应该没问题，但要确认没有插件级网络策略）。
- `actionCards.view(session)` 与 `approval/request` 哪个更适合做 waiting 判定（前者拉取更省，后者实时）。

---

## 8. 里程碑与工作量

| 阶段 | 内容 | 验收 | 预估 |
|---|---|---|---|
| **F1 数据面** | Host 插件：订阅 + 内存表 + `/snapshot` + `/stream` + `/health`，`curl` 能看 | `curl 127.0.0.1:17301/snapshot` 返回真实 counts；起一个子代理能看到 2 个 agent | 0.5–1 天 |
| **F2 连通** | 桌宠 `fleet-client` + 编队态 fold + 控制台打印 | 插件重启/桌宠重启/DSH 重启三种情况都能自愈 | 0.5 天 |
| **F3 表现** | 映射动画、徽章、分身、alert 气泡、粘滞 | 真跑一个长任务：宠物进入 busy，等你审批时立刻举牌，批完继续忙，结束跳一下 | 1 天 |
| **F4 打磨** | 离线降级、多端点、设置项、点击打开对应会话 | 关掉 DSH 不报错；点气泡跳到 GUI | 0.5 天 |

**F1–F3 约 2 天**，不能只做 F1 就宣布"接入了"——没人看得见的接入等于没接。

---

## 9. 风险

| 风险 | 症状 | 对策 |
|---|---|---|
| 状态抖动 | 宠物在 busy/idle 间狂闪 | 200ms 合并 + 1.5s 粘滞 + alert 立即切 |
| 端口被占 | 插件起不来 | 17301→17310 顺延，实际端口写进 `~/.dsh-pet/port` 或由插件在 `/health` 暴露；桌宠扫 10 个端口 |
| 多实例 | 只看到一台 DSH | v1 单实例；v2 配置 `endpoints[]` 多连 |
| 隐私 | 会话标题含用户输入 | 默认不传 title；插件 `Config.showTitles` 默认 false |
| 插件拖慢 DSH | 打字变卡 | 监听器只写表；HTTP 在独立回调里；合并窗口 |
| 插件重载端口泄漏 | 一直 EADDRINUSE | disposer 里 `server.close()` + `unref()` |
| 桌宠把 DSH 拖崩 | 进程级耦合 | 桌宠只读、独立进程、断连就降级；**永远不能让显示层影响被显示的系统** |

---

## 10. 一句话给设计定调

桌宠接 DSH 状态，本质不是"给宠物加个功能"，而是**给 DSH 加一个 0 学习成本的、永远在余光里的状态指示灯**：你不需要切窗口就知道"有 agent 在跑 / 有 agent 卡在等你 / 全闲了"。这个方向对，才值得那两天。
