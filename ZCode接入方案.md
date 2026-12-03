# 桌宠接入 ZCode 状态 — 可行性结论与设计（v1）

> 配套：[Agent状态接入方案.md](E:\zhuochong\Agent状态接入方案.md)（DSH 源）、[桌宠制作方案.md](E:\zhuochong\桌宠制作方案.md)
> 实测环境：ZCode **4.0.0** 安装于 `E:\ZCode`（Electron，Z.ai 出品），数据目录 `C:\Users\admin\.zcode`，2026-11-26 11:51 取样。

---

## 1. 结论：能接，但和 DSH 不是一个量级

| | DSH | ZCode |
|---|---|---|
| 通道 | Host 插件订阅进程内事件 | **读本地 SQLite**（只读轮询） |
| 时效 | 毫秒级，事件驱动 | 2 秒级，采样推断 |
| 状态权威性 | `agent/status` 是**事实** | 只有 `last_outcome` 是事实，"正在跑"是**推断** |
| 需不需要改被观察方 | 需要一个只读插件 | 不需要，零侵入 |
| 难点 | 写桥 | **判断"它到底在不在忙"** |

一句话：**ZCode 不给状态，只留下痕迹。** 桌宠要做的是从痕迹里推断——这决定了它在设计上必须比 DSH 源更保守（见 §4 推断阶梯）。

**硬事实（实测）**：
- ZCode 桌面版**没有任何监听端口**。`127.0.0.1:3030 / 5173 / 3000 / 8080` 全部 `listening=False`；对照组 DSH 的 `12526` 为 `True`（证明检测方法有效）。所以"直接连它"这条路不存在。
- 本机**没有安装 `zcode` CLI**（`.local\bin\zcode`、`npm\zcode.cmd`、`.zcode\runtime` 均不存在），只有桌面版。
- 状态全在文件里：`C:\Users\admin\.zcode\cli\db\db.sqlite`（**228 MB**，WAL 模式）+ `v2\tasks-index.sqlite` + 每日 JSONL 日志。

---

## 2. 能拿到什么（实测 schema）

### 2.1 `db.sqlite` 的 `session` 表（243 行）

```sql
id, project_id, workspace_id, parent_id, slug, directory, path, title, version,
summary_*, revert, permission, time_created, time_updated, time_compacting,
time_archived, task_type, title_source, ..., last_outcome, time_deleted
```

实测分布（243 个会话）：

| 字段 | 实测值 | 对桌宠的意义 |
|---|---|---|
| `task_type` | `interactive` 188 / **`subagent_child` 51** / `fork` 1 / `selection_side_chat` 3 | 区分主任务与子代理 |
| `parent_id` 非空 | **55** | 子代理树（`sess_subagent_agent_*`） |
| `last_outcome` | `<null>` 156 / `completed` 60 / `error` 16 / `interrupted` 11 | **终态是事实**，直接映射"完成/失败/被打断" |
| `time_compacting` 非空 | 0 | 正在压缩上下文 → 可当 busy 信号 |
| `time_updated` | 最近一次 = 85 分钟前 | 活跃度 |

### 2.2 `session_runtime_presence`（6 行的"登记簿"）

```sql
session_id, owner_id, process_id     -- owner_id = "<pid>:<instance-uuid>"
```

**这张表不能直接当"在跑"用。** 实测证据：
- 同一个会话 `sess_30137308…` 有 **3 行**，来自 3 个不同进程（34552 / 50456 / 78448），而它的 `time_updated` 是 **24 天前**。
- 6 行里 5 个 `process_id` 从 `Get-Process ZCode` 枚举不到（实际只有 48444 / 55796 / 64876 三个），PID 已被回收或属于其他会话。
- 结论：这是"谁碰过这个会话"的登记簿，**崩溃/强杀后会残留**，必须用 PID 存活 + 活跃新鲜度双重校验，否则桌宠会永远显示"ZCode 在忙"。

### 2.3 其他有用的表

| 表 | 行数 | 可读字段 | 用途 |
|---|---|---|---|
| `message` | 11 665 | `time_created`, `time_updated`, `data.time.completed` | **在途消息检测**（见 §4 L1） |
| `tasks-index.sqlite` → `tasks` | 280 | `task_id`(=sessionId), `title`, `task_status`, `cli_last_outcome`, `unread_at` | 桌面 UI 的权威任务状态 |
| `session_task_link` | 0 | `parent_session_id`, `child_session_id`, `depth`, `path`, `phase`, `status` | 子代理/workflow 树（当前空） |
| `workflow_run` | 0 | `name`, `status`, `current_phase`, `budget_spent` | workflow 进度 |
| `permission` | **0** | — | **待验证**：审批请求是否落这张表 |
| `session_input` | 553 | `status`（promoted 551 / cancelled 2） | 输入队列状态 |

`tasks.task_status` 分布：`completed` 173 / `<null>` 83 / `error` 13 / `interrupted` 11——和 `session.last_outcome` 基本一致，两个库可以互相校验。

---

## 3. 三条路线，选 A

| 路线 | 通道 | 延迟 | 需要用户改工作方式 | 结论 |
|---|---|---|---|---|
| **A. 只读轮询 SQLite** | 本地库 | ~2 s | 否，完全零侵入 | **推荐（v1）** |
| B. `zcode --web --port 3030` 的 `/api` + `/ws` | HTTP/WS | 实时 | 是：要另起一个 web 实例，且它是否共享桌面版的活动会话**未验证** | 备选 |
| C. ZCode UI Plugin | 插件 API | ? | 是：要装插件、升级可能被覆盖；渲染层插件能否拿 agent 生命周期**未知** | v2 待验证 |
| D. 读 JSONL 日志 | `cli\log\zcode-*.jsonl` | 实时 | 否 | **排除**：内容是心跳和内存采样（`zcode_protocol.process.memory_sample`），不是状态机 |

A 的最大好处：**不需要 ZCode 配合、不需要用户改变任何习惯**。代价是精度——这正是 §4 要解决的问题。

---

## 4. 状态推断阶梯（核心，别简化）

每个 session 每次轮询算出 `(state, confidence)`，**绝不把"最近活跃"当"正在跑"**：

| 级别 | 判据 | 得出 | 置信 |
|---|---|---|---|
| L0 | `presence` 行存在 **且** `process_id` 存活 **且** 该行对应 `time_updated` < 60 s | `running` | 高 |
| L1 | `message` 里存在 `role=assistant` 且 `time_updated ≈ time_created`（差值 < 10 s）的行 | `generating` | 高（正在吐 token） |
| L2 | `session.time_updated` 在 5 min 内，但无 L0/L1 | `recent`（显示"刚忙过"，**不是**忙） | 中 |
| L3 | 都不满足 | `idle` | 高 |
| L4 | `last_outcome ∈ {completed, error, interrupted}` 且 `time_updated` 在近期 | `done` / `failed` / `interrupted` | 高 |
| L5 | `time_compacting` 非空 | `busy`（压缩中） | 高 |

**L1 的原理（实测依据）**：`message` 行的 `time_updated` 与 `data.time.completed` 相等（例：`1795660035550`），说明完成时才写入完成时间。因此"`time_updated == time_created` 的 assistant 消息"就是**正在生成**——即使在无写入的静默推理期也能抓到一部分。这是 A 路线里最接近"实时"的信号。

**已知盲区（要如实告诉用户）**：
- 模型长时间思考、不写任何消息时，L0–L2 都抓不到 → 最长约 5 min 的"看起来空闲"。
- **"卡在等你审批"很可能读不到**：`permission` 表当前 0 行，无法证实审批请求会落库。若验证失败，ZCode 侧的 alert 功能必须明确标注"不支持"，而不是假装支持。
- 因此 ZCode 源的 `busy` 只能作为**弱信号**：桌宠可以用它做"轻微忙碌"的表现，但**不能**用它抢占 DSH 的 alert 优先级。

---

## 5. 工程要点

### 5.1 连接与查询（只读、不干扰 ZCode）

```ts
// 单连接复用 + 只读 + 忙等超时；失败即降级，绝不重试到卡死
const db = new DatabaseSync(dbPath, { readOnly: true })  // node:sqlite（Node 24 内置）
db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 2000;')
```

轮询 SQL（每次只查近 N 小时，避免全表）：

```sql
-- 1) 会话快照
SELECT id, parent_id, title, task_type, time_created, time_updated,
       time_compacting, last_outcome
FROM session
WHERE time_deleted IS NULL AND time_archived IS NULL
  AND time_updated > :since
ORDER BY time_updated DESC
LIMIT 80;

-- 2) 在途消息（判断 generating）
SELECT session_id, MAX(time_updated) AS last_write,
       SUM(CASE WHEN time_updated - time_created < 10000 THEN 1 ELSE 0 END) AS inflight
FROM message
WHERE time_updated > :since
GROUP BY session_id;

-- 3) 登记簿（仅作 L0 的一个条件）
SELECT DISTINCT session_id, process_id FROM session_runtime_presence;
```

`tasks-index.sqlite` 用同一个模式单独连，拿 `task_status` / `unread_at` / `title`（桌面 UI 的权威显示名）。

### 5.2 三个必须处理的坑

1. **WAL + 只读打开的边界**：ZCode 正常运行时 `mode=ro` 可读（已实测通过）；但如果 ZCode 被强杀、WAL 未 checkpoint，只读连接可能因无法创建 `-shm` 而失败。处理：失败 → 200 ms 重试 3 次 → 仍失败则把该源标 `degraded`，桌宠保持上次状态，不报错、不阻塞。
2. **轮询不能扫大表**：`part` 有 43 974 行、库 228 MB。只查 `session`（243 行）和近窗口的 `message` 聚合；`part` 一次都不要碰。
3. **2 s 轮询的开销**：SQLite 只读查询是毫秒级，但要避免每轮都开新连接（会不停 touch `-shm`）。单连接 + 2 s 间隔，实测开销可忽略；如果笔记本在意电，空闲时降到 5 s。

### 5.3 时间尺度不同 → 不能简单 OR

DSH 是事件（立刻为准），ZCode 是采样（有滞后）。合成编队态时，每个源要各自带**上升/下降延迟**：

| 源 | 升到 `busy` | 回落到 `idle` |
|---|---|---|
| DSH | 立即 | 1.5 s 粘滞 |
| ZCode | **连续 2 次轮询确认**（≈4 s） | 10 s（避免推断抖动） |

这条规则不写进设计，宠物会在两源之间反复闪。**编队态是"带参数的函数"，不是一次 `if`。**

### 5.4 展示上要能分清来源

用户需要一眼知道"是我的 DSH agent 在忙，还是隔壁 ZCode 在忙"。方案：宠物身边两组分身（或两种颜色），气泡里带来源前缀（`DSH · 3 running`、`ZCode · 1 刚完成`）。别把两个系统的状态混成一个数字——那会让人误判。

---

## 6. 对既有方案的改动

| 文件 | 改动 |
|---|---|
| `src/main/sources/dsh-source.ts` | 从 `fleet-client` 重构：DSH 作为 `Source` 适配器（推） |
| `src/main/sources/zcode-source.ts` | **新增**：SQLite 轮询 + 推断阶梯（拉） |
| `src/main/sources/types.ts` | 新增 `Source` 接口：`snapshot()` / `subscribe()` / `capabilities` |
| `src/main/fleet-state.ts` | 改成多源合并：per-source 上升/下降参数、置信度、来源标记 |
| `src/main/settings.ts` | `fleet.sources.zcode = { enabled, dbPath, tasksIndexPath, pollMs }` |

`Source` 接口的 `capabilities` 很关键——ZCode 源要声明 `{ waiting: false, subagents: 'partial' }`，UI 才能决定"ZCode 的 alert 不显示"，而不是永远等一个不会来的信号。

---

## 7. 里程碑

| 阶段 | 内容 | 验收 | 预估 |
|---|---|---|---|
| **Z1** | `zcode-source` + 推断阶梯，输出 jsonl 到控制台 | 在 ZCode 里发一条消息，2 s 内判定 `generating`；完成后 10 s 内切 `done` | 0.5 天 |
| **Z2** | 多源合并 + 展示分组 | DSH 与 ZCode 同时忙，宠物正确显示两组分身、不闪 | 0.5 天 |
| **Z3** | 降级与容错 | 关掉 ZCode / 强杀 ZCode / DB 被锁 三种场景都不崩、不误报 | 0.5 天 |

**合计约 1.5 天**，比 DSH 源（2 天）略少，因为不用写桥；但**精度更低**，这点要在最终 UI 上说清楚，不能靠实现掩盖。

---

## 8. 待验证（做 Z1 时先验，不要假设）

1. `permission` 表在 ZCode 弹出审批请求时是否写入（这是"等你确认"的唯一希望）。
2. `session.time_updated` 在纯思考期是否推进（决定 L2 的窗口该设 5 min 还是 30 s）。
3. `workflow_run` / `session_task_link` 在跑工作流时是否填充（当前都是 0 行，schema 存在但没样本）。
4. `zcode --web --port 3030` 是否共享桌面版的活动会话——若共享，B 路线会变成"精准实时"的升级选项。
5. ZCode 升级（4.0.0 → 4.x）是否会改 schema——**必须有 schema 版本检查**（`schema_migration` 表 26 行），版本不匹配时宁可只显示 `last_outcome` 也不猜。

---

## 9. 一句话定调

DSH 源是"仪表盘读数"，ZCode 源是"听隔壁房间的动静"。两者都能让宠物动起来，但**桌面宠物绝不能把推断当事实说出口**——不能显示"ZCode 正在忙碌"时其实人家已经空了 10 分钟。诚实的降级（"ZCode 最近活跃"）比漂亮的误报值钱。
