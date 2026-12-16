# 05 任务流转图：横向时间轴 × 纵向角色泳道 — UI/UX 设计规格（方案 A）

- 任务卡：t13（只写文档，不改代码）
- 日期：2026-12-15
- 基线：`master` @ `45837f0`（v0.2.26）
- 裁决：用户 2026-12-15 采纳**方案 A**；**新行为取代 r16 AC-12「列 = 角色」**（历史任务夹 `docs/teamflow/<旧日期>/` 是冻结快照，不改写）
- 读者：t14（`viewmodel.ts` 布局）、t15（`FlowCanvas.tsx` DOM）、t16（`styles.ts`）、t17（测试迁移）。**本文件是钩子名、常量名、类型名的唯一来源**，t14–t17 照用，不得自行改名或增删语义；新增交互元素时同步更新 `test/r62-ui-hygiene.test.ts` 守卫。
- 数值约定：长度单位 px，时间单位 ms（epoch 毫秒）；颜色/字号只允许宿主 token，不新增 `--dsw-*` 定义；字号统一写 `font: var(--dsw-font-…)` 简写。
- 涉及文件（仅这三个产品文件 + 测试）：`src/client/viewmodel.ts:2834-3252`、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts:2235-2560`。`src/shared/types.ts` 与宿主侧 `flowOf` **不动**（`FlowNodeView.column/row` 保留在 API 里，布局不再使用）。
- `FlowCanvas` 的 props 不变（`flow / onSelectTask / members? / onJump? / closedRun?`），`TasksTab.tsx`、`HistoryTab.tsx`、`LibraryPage.tsx` 三个调用点**不需改动**。

## 0. 结论摘要

| 项 | 旧（r16） | 新（本卡） |
|---|---|---|
| 横轴 | 角色列，`x = 12 + col*208` | **时间轴**，`x = 覆盖 startAt` |
| 纵轴 | 任务行（重心排序） | **角色泳道**，泳道内为贪心子行 |
| 无时间任务 | 与有任务混排在同一列 | 左侧固定区「未开始 / 无时间记录」 |
| 旧钩子 | `data-flow-stage*`、列间箭头 | 删除；新钩子见 §6 |
| 画布尺寸 | 由角色列数决定 | 由时间跨度 + 泳道行数决定 |
| 交互 | 拖动/键盘平移、R 重置、点节点跳成员 | **全部不变** |

一句话布局契约：**x 回答「什么时候开始」，y 回答「谁做的」；没有开始时刻的任务不参与时间映射，统一进左侧固定区。**

## 1. 信息层级（一块区域只回答一个问题）

| 区域 | 只回答 | 不重复出现的信息 |
|---|---|---|
| 时间轴上带（`data-flow-axis`） | 任务开始于几点 | 天/日期只进 tick 的 `title`，不在画布重复 |
| 时间刻度标签（`data-flow-tick`） | 此刻是 HH:mm | 同一时刻只画一个标签 |
| 角色泳道头（`data-flow-lane-head`） | 这条泳道是谁、共几个任务 | 角色名**不在**节点上再显示一次（节点 `title/aria-label` 里的「角色 …」只是读屏/悬浮描述，不是视觉第二处） |
| 未开始固定区头（`data-flow-backlog`） | 有几个任务没有时间记录 | 计数只在头部出现一次 |
| 节点（`data-flow-node`） | 哪个任务、状态、token、用时 | 开始/结束时刻不写进节点文案，位置即答案 |
| 图例（`data-flow-legend`） | 实线/虚线的含义 | 只在图例出现一次 |
| 重置按钮（`data-canvas-reset`） | 把视图复位 | — |

角色名的唯一视觉位置是泳道头；节点内的 `cell.roleText` 只进 `title`/`aria-label`，不做可见文本（这是既有行为，保持）。

## 2. 布局契约

输入 `flow: FlowView`（`nodes` 已按计划序排列，`edges` 为依赖边），输出 `FlowLayout`。`flowLayoutOf(flow)` 仍是同步纯函数，签名不变。

### 2.1 输出类型（替换 `FlowStageView` / `FlowStageLinkView`）

```ts
export type FlowZone = 'timeline' | 'backlog'
export type FlowTickAlign = 'start' | 'center' | 'end'

export interface FlowLayoutNode {
  node: FlowNodeView
  cell: FlowNodeCellView
  x: number
  y: number
  laneIndex: number      // 取代旧 column
  row: number            // 泳道内子行，0 起（时间行与固定区行共用同一坐标系）
  zone: FlowZone         // 'timeline' | 'backlog'
}

export interface FlowLayoutEdge { key: string; d: string; upstreamDone: boolean }

export interface FlowLaneView {
  key: string            // roleId ?? roleName ?? FLOW_ROLE_FALLBACK
  index: number          // 首次出现顺序，0 起
  roleId?: string
  name: string
  count: number          // 该泳道任务数（时间行 + 固定区行）
  x: number              // = FLOW_PADDING
  y: number              // 第 0 行节点顶（绝对坐标）
  height: number         // rows*FLOW_ROW_STEP - (FLOW_ROW_STEP - FLOW_NODE_HEIGHT)
  rows: number
  headY: number          // 泳道头 top（绝对坐标）
}

export interface FlowTickView {
  at: number             // 该刻度时刻（epoch ms）
  label: string          // HH:mm（本地时区）
  title: string          // YYYY-MM-DD HH:mm（本地时区，消歧用）
  x: number              // 绝对坐标
  align: FlowTickAlign
}

export interface FlowAxisView {
  x: number              // = timeX0
  y: number              // = FLOW_AXIS_TOP
  width: number          // = plotWidth
  height: number         // = FLOW_AXIS_HEIGHT
  from: number           // t0
  to: number             // t1
  stepMs: number         // 选中的 nice 间隔
  ticks: FlowTickView[]
}

export interface FlowBacklogView {
  x: number; y: number; width: number; height: number; count: number
}

export interface FlowLayout {
  width: number
  height: number
  nodes: FlowLayoutNode[]
  edges: FlowLayoutEdge[]
  lanes: FlowLaneView[]          // 旧 stages
  axis: FlowAxisView | null      // 无任何带 startAt 的任务时 null
  backlog: FlowBacklogView | null // 无任何无 startAt 任务时 null
}
```

删除：`FlowStageView`、`FlowStageLinkView`；`FlowLayout.stages` / `FlowLayout.stageLinks`；`FlowLayoutNode.column`。`orthoEdgePath`（私有）与 `edgeEndpointsOf`（导出）保留，签名不变。

### 2.2 常量表（`src/client/viewmodel.ts:2834` 起）

| 常量 | 值 | 说明 |
|---|---|---|
| `FLOW_NODE_WIDTH` | `180` | 不变 |
| `FLOW_NODE_HEIGHT` | `64` | 不变 |
| `FLOW_ROW_STEP` | `80` | 子行行距，不变 |
| `FLOW_PADDING` | `12` | 画布外留白、泳道带左缘、内容右留白 |
| `FLOW_NODE_TOP` | `54` | 第一条泳道的 y |
| `FLOW_AXIS_TOP` | `12` | 时间轴上带 top（= 固定区盒子 top） |
| `FLOW_AXIS_HEIGHT` | `32` | 轴上带高度 |
| `FLOW_LANE_HEAD_WIDTH` | `128` | 泳道头宽 |
| `FLOW_LANE_HEAD_HEIGHT` | `32` | 泳道头高 |
| `FLOW_ZONE_GAP` | `8` | 泳道头↔固定区↔时间区之间 |
| `FLOW_BACKLOG_WIDTH` | `196` | 固定区宽 = 节点 180 + 左右各 8 |
| `FLOW_BACKLOG_PAD` | `8` | 固定区盒内左右内边距 |
| `FLOW_EDGE_RADIUS` | `8` | 圆角半径，不变 |
| `FLOW_EDGE_CHANNEL_OFFSET` | `10` | 节点右/左侧竖移 lane 的偏移 |
| `FLOW_EDGE_CHANNEL_MIN_X` | `144` | 左侧 lane 下限 = `FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP/2` |
| `FLOW_TICK_SPACING` | `112` | 每个 nice 间隔占的 px |
| `FLOW_TIMELINE_MIN_WIDTH` | `320` | 时间区最小绘制宽 |
| `FLOW_TICK_TARGET_MIN` | `2` | 刻度数目标下限 |
| `FLOW_TICK_TARGET_MAX` | `10` | 刻度数硬上限 |
| `FLOW_TICK_STEPS_MS` | `[10_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000, 7_200_000, 10_800_000, 21_600_000, 43_200_000, 86_400_000]` | 10s/30s/1m/2m/5m/10m/15m/30m/1h/2h/3h/6h/12h/24h，升序 |
| `FLOW_ROLE_FALLBACK` | `'角色未记录'` | 不变 |

删除常量：`FLOW_COLUMN_STEP`、`FLOW_STAGE_TOP`（由 `FLOW_AXIS_TOP` 取代）、`FLOW_STAGE_HEIGHT`（由 `FLOW_LANE_HEAD_HEIGHT` 取代）、`FLOW_STAGE_LINK_Y`、`FLOW_STAGE_LINK_INSET`、`FLOW_EDGE_LANE_GAP`、`FLOW_WRAP_LANE_OFFSET`（由 `FLOW_EDGE_CHANNEL_OFFSET` 取代）。

### 2.3 角色泳道

1. `key = node.roleId ?? node.roleName ?? FLOW_ROLE_FALLBACK`；**首次出现顺序 = 泳道顺序**（按 `flow.nodes` 的计划序扫一遍，稳定、不排序）。
2. `roleId` 取该泳道第一个节点的 `roleId`（有则写，无则省略，不写 `undefined` 进 DOM 属性）。
3. `name = (first.roleName ?? '').trim() || first.roleId || FLOW_ROLE_FALLBACK`（沿用旧口径，空串/全空白回落）。
4. `count` = 该泳道全部任务数（时间行 + 固定区行）。
5. 泳道几何：
   - `y` 从 `FLOW_NODE_TOP`（54）起，逐条累加 `rows * FLOW_ROW_STEP`；
   - `height = rows * FLOW_ROW_STEP - (FLOW_ROW_STEP - FLOW_NODE_HEIGHT)`，即 `rows*80 - 16`；
   - `rows = max(1, 时间区贪心行数, 固定区任务数)`；
   - `headY = y + (height - FLOW_LANE_HEAD_HEIGHT) / 2`（整数）；
   - `x = FLOW_PADDING`。

### 2.4 x 映射（时间 → 像素）

先判定每个任务是否有可用开始时刻（`DurationCell` 语义见 `src/shared/duration.ts`：`usable = Number.isFinite(v) && v >= 0`，0 合法）：

```ts
const startOf = (n) => usable(n.duration.startAt) ? n.duration.startAt : null
const endOf = (n, s) => {
  const e = usable(n.duration.endAt) && n.duration.endAt >= s
    ? n.duration.endAt
    : s + (usable(n.duration.ms) ? n.duration.ms : 0)
  return Math.max(e, s)           // 结束不早于开始
}
```

- 有 `startAt` → `zone='timeline'`；否则（`not-started` / `unavailable` / 旧 run 无记录）→ `zone='backlog'`。**判据只看 `startAt` 是否可用，不看 `state`**（`durationCellOf` 在缺结束时刻时仍可能返回带 `startAt` 的 `unavailable`，这类任务应进时间轴）。
- `running` 没有记录结束时刻时，`duration.ts` 已把 `endAt = now` 填进 cell，但布局**不使用这个 now**：结束取 `endAt ?? startAt + ms`（见上），且布局不读时钟。
- 时间域：`timed` 非空时 `t0 = min(startOf)`、`t1 = max(endOf)`；若 `t1 <= t0`（全部零时长/跨度 0）则 **`t1 = t0 + 60_000`**（跨度 0 视作 1 分钟）。
- 刻度规划给出 `stepMs` 后：
  - `plotWidth = max(FLOW_TIMELINE_MIN_WIDTH, ceil(((t1 - t0) / stepMs) * FLOW_TICK_SPACING))`；
  - `xOfTime(t) = round2(timeX0 + ((t - t0) / (t1 - t0)) * plotWidth)`（`round2 = Math.round(v*100)/100`）；
  - 节点 `x = xOfTime(startAt)`（不按结束时刻拉伸，节点宽度恒 180）；
  - `timeX0 = FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP + (backlog ? FLOW_BACKLOG_WIDTH + FLOW_ZONE_GAP : 0)`，即**无固定区 148 / 有固定区 352**。

### 2.5 时间刻度（nice 间隔）

**目标 2–10 个刻度，硬上限 10。** 刻度必须落在 nice 步长的整数倍上（epoch 对齐），标签 `HH:mm`（本地时区），单个标签宽约 35px，间隔最小 112px，因此标签不会互相覆盖，不截断、不旋转。

```ts
const rangeOf = (t0, t1, step) => {
  const first = Math.ceil(t0 / step) * step
  const last = Math.floor(t1 / step) * step
  return last < first ? null : { first, last, n: Math.floor((last - first) / step) + 1 }
}

function tickPlan(t0, t1) {
  // A. 最小步长里对齐且 2–10 个
  for (const step of FLOW_TICK_STEPS_MS) {
    const r = rangeOf(t0, t1, step)
    if (r && r.n >= FLOW_TICK_TARGET_MIN && r.n <= FLOW_TICK_TARGET_MAX)
      return series(step, r.first, step, r.n)
  }
  // B. 任何步长只能对齐出 1 个（如跨度 10–20s，落在两个对齐点之间）
  for (const step of FLOW_TICK_STEPS_MS) {
    const r = rangeOf(t0, t1, step)
    if (r && r.n === 1) return series(step, r.first, step, 1)
  }
  // C. 24h 仍超过 10 个：用最大步长抽稀（stride = ceil(n/10)，结果 ≤10）
  for (const step of [...FLOW_TICK_STEPS_MS].reverse()) {
    const r = rangeOf(t0, t1, step)
    if (r && r.n > FLOW_TICK_TARGET_MAX) {
      const stride = Math.ceil(r.n / FLOW_TICK_TARGET_MAX)
      const ats = []
      for (let at = r.first; at <= r.last; at += step * stride) ats.push(at)
      return { stepMs: step, ticks: ats }
    }
  }
  // D. 域内没有任何对齐点：只给起点 1 个刻度（不补假刻度、不读时钟）
  return { stepMs: FLOW_TICK_STEPS_MS[0], ticks: [t0] }
}
```

- 标签：`label = pad2(new Date(at).getHours()) + ':' + pad2(new Date(at).getMinutes())`；`title = YYYY-MM-DD HH:mm`（同为本地时区，跨天时用 title 消歧）。
- `align`：`ticks.length === 1` → `'start'`；第一个 → `'start'`；最后一个 → `'end'`；其余 → `'center'`。DOM 用 `translateX(0/-50%/-100%)` 实现，保证首尾标签不越过绘图区。
- 已知例外（写进实现注释，不视为 bug）：跨度极短且恰好只对齐出 1 个 tick 时，接受 1 个刻度；域内没有任何对齐点时，只有起点 1 个刻度。这两种情况都不可能超过 10 个。
- `axis = { x: timeX0, y: FLOW_AXIS_TOP, width: plotWidth, height: FLOW_AXIS_HEIGHT, from: t0, to: t1, stepMs, ticks }`；`timed` 为空时 `axis = null`（不画轴、不画网格线）。

### 2.6 无时间任务的固定区（left backlog zone）

- 触发：存在 `zone='backlog'` 的任务时才有 `layout.backlog`。
- 盒子：`x = FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP`（=148）、`y = FLOW_AXIS_TOP`（12）、`width = FLOW_BACKLOG_WIDTH`（196）、`height = layout.height - FLOW_AXIS_TOP`、`count = 无时间任务总数`。
- 盒内任务：按**所在泳道与计划序**竖排，`x = backlog.x + FLOW_BACKLOG_PAD`（156），`y = lane.y + row * FLOW_ROW_STEP`，`row = 该泳道内第几个无时间任务`（0 起、每个占一行）；`zone='backlog'`。
- 泳道头在盒子左侧（12–140），固定区盒子的左缘 148 与泳道头之间留 8px（`FLOW_ZONE_GAP`）。
- 只显示该盒子时（全部任务无时间）：`axis=null`，`layout.width = 148 + 196 + 12 = 356`。

### 2.7 画布尺寸公式（纯函数）

```
nodes 为空：width = 24, height = 24, lanes = [], nodes = [], edges = [], axis = null, backlog = null

lanesBottom = lastLane ? lastLane.y + lastLane.height : FLOW_NODE_TOP
height      = nodes 为空 ? 24 : lanesBottom + FLOW_PADDING
width       = nodes 为空 ? 24
            : axis ? timeX0 + plotWidth + FLOW_NODE_WIDTH + FLOW_PADDING
                   : backlog.x + FLOW_BACKLOG_WIDTH + FLOW_PADDING
```

校验两个端到端样例（与 §7 取值一致）：

| 用例 | 计算 | 结果 |
|---|---|---|
| 单任务、无时间（1 泳道 1 行，只有固定区） | `width = 148 + 196 + 12`；`lanesBottom = 54 + (1*80 - 16) = 118`；`height = 118 + 12` | `356 × 130` |
| 两个泳道各 1 行、有轴、有固定区（跨度 60 分钟 → step 10m、`plotWidth = ceil(6*112) = 672`） | `width = 352 + 672 + 180 + 12`；`lanesBottom = 54 + 80 + 64 = 198`；`height = 198 + 12` | `1216 × 210` |

> t17 断言请直接套公式，不抄本表的中间量。空 `flow` 一律 `24 × 24`。

## 3. 同泳道子行堆叠（贪心算法）

目标：同一泳道内，**时间重叠**或**卡片在像素上会相撞**的任务必须分到不同子行；其余尽量压到最小行号，保证「先计划先排」。

### 3.1 规则

按 `flow.nodes` 的计划序逐泳道处理；对每条泳道：

```
rows = []                               // 每行维护两个占用值
for (const n of 该泳道有时刻任务, 计划序) {
  x = xOfTime(startOf(n)); end = endOf(n)
  r = 最小行号，使 rows[r].right <= x  且  rows[r].end <= startOf(n)
  if (不存在) { r = rows.length; rows.push(...) }
  rows[r].right = x + FLOW_NODE_WIDTH
  rows[r].end   = max(rows[r].end, end)
  分配 n → { row: r, zone: 'timeline', x, y: laneY + r * FLOW_ROW_STEP }
}
for (const [i, n] of 该泳道无时间任务, 计划序) {   // 固定区：每个任务占一行
  分配 n → { row: i, zone: 'backlog', x: backlog.x + FLOW_BACKLOG_PAD, y: laneY + i * FLOW_ROW_STEP }
}
rows = max(1, rows.length, 无时间任务数)
```

判定说明（两条必须同时满足）：
- `rows[r].end <= start`：**严格区间重叠才换行**，`end == start`（首尾相接）允许同行；零时长任务（`end == start`）彼此也不重叠。
- `rows[r].right <= x`：**像素不重叠**。节点宽度恒 180 而 x 按时间比例缩放，若只按时间判定，前后脚开始的两个任务卡片会盖住彼此；因此以像素右缘为第二约束，保证同一子行卡片永不重叠。
- 贪心性质：行按首次占用顺序编号，「第一个可放的行」= 最小行号；同输入（含同计划序）输出完全确定。
- 该算法允许同一泳道内出现时间重叠（这正是要表达的信息），代价只是纵向增多；泳道高度由 `rows` 决定（§2.3），画布高度随之增长。

### 3.2 示例（可直接抄进测试夹具）

泳道「开发」5 个任务，计划序如下；时间域 10:00–11:00，step 10m → `plotWidth = ceil(6 * 112) = 672`，即 11.2px/分钟、180px ≈ 16.1 分钟：

| # | 任务 | 开始 | 结束 | x（相对 timeX0） | 判定 | 落位 |
|---|---|---|---|---|---|---|
| 1 | T1 | 10:00 | 10:20 | 0 | 首行 | row 0（`right=180, end=10:20`） |
| 2 | T2 | 10:10 | 10:30 | 112 | row0 时间重叠（10:20 > 10:10） | row 1（`right=292, end=10:30`） |
| 3 | T3 | 10:30 | 10:40 | 336 | row0：`end 10:20 <= 10:30` 且 `right 180 <= 336` | row 0（`right=516, end=10:40`） |
| 4 | T4 | 10:50 | 10:55 | 560 | row0：`10:40 <= 10:50` 且 `516 <= 560` | row 0（`right=740, end=10:55`） |
| 5 | T5 | — | — | — | 无 `startAt` | 固定区 row 0 |
| 6 | T6 | 10:41 | 10:42 | 459.2 | 与 T4 **时间不重叠**，但 row0 `right 740 > 459.2`（像素相撞） | row 1（`292 <= 459.2` 且 `10:30 <= 10:41`） |

结果：`rows = max(1, 2, 1) = 2`；T2、T6 在 row1，T1/T3/T4 在 row0，T5 在固定区 row0。T6 这一行专门用来锁「像素不重叠」规则：只按时间判会错放到 row0。

## 4. 依赖边（正交 + 圆角）

沿用 `orthoEdgePath(points)`：先丢非有限点/重复点，去掉共线中间点，每个拐角 `r = min(FLOW_EDGE_RADIUS, 入段长/2, 出段长/2)`，用二次曲线圆角；点不足返回 `''`（渲染时跳过该 path，不写 `NaN`）。

### 4.1 端点与通道定义

```
rightEdge(n)   = n.x + FLOW_NODE_WIDTH
rightChannel(n)= n.x + FLOW_NODE_WIDTH + FLOW_EDGE_CHANNEL_OFFSET      // 节点右侧 10px lane
leftChannel(n) = max(n.x - FLOW_EDGE_CHANNEL_OFFSET, FLOW_EDGE_CHANNEL_MIN_X) // 节点左侧 10px lane，不压泳道头
cy(n)          = n.y + FLOW_NODE_HEIGHT / 2                            // 节点垂直中心
```

`leftChannel` 的下限 `144` 保证竖线不进入泳道头（12–140）；`timeX0` 最小 148，故通道始终在节点左缘之外、泳道头右侧 ≥4px。

### 4.2 行走规则（按优先级，`a` = 上游，`b` = 下游）

| 关系 | 路径 | 说明 |
|---|---|---|
| 同一泳道、不同子行 | `[rightEdge(a),cyA] → [wrap,cyA] → [wrap,cyB] → [rightEdge(b),cyB]`，`wrap = max(rightEdge(a), rightEdge(b)) + 10` | **同泳道回绕**：一律从右侧绕，不穿自己泳道的卡片 |
| 同一泳道、同一子行、b 在右 | `[rightEdge(a),cyA] → [b.x,cyA]` | 直线（子行不重叠保证 `b.x >= rightEdge(a)`） |
| 同一泳道、同一子行、b 在左 | `[a.x,cyA] → [rightEdge(b),cyA]` | 从上游左缘直线进下游右缘 |
| 跨泳道、`b.x >= a.x` 且 `b.x >= rightEdge(a) + 20` | `[rightEdge(a),cyA] → [rightChannel(a),cyA] → [rightChannel(a),cyB] → [b.x,cyB]` | 竖移通道在两节点之间，上游右侧 10px lane，进下游左侧 |
| 跨泳道、`b.x >= a.x` 但间距 < 20 | `[rightEdge(a),cyA] → [rightChannel(b),cyA] → [rightChannel(b),cyB] → [rightEdge(b),cyB]` | x 太近：绕到下游右侧 10px lane，从右侧进 |
| 跨泳道、`b.x < a.x` 且 `a.x >= rightEdge(b) + 20` | `[a.x,cyA] → [rightChannel(b),cyA] → [rightChannel(b),cyB] → [rightEdge(b),cyB]` | 下游在左：从上游左侧出，到下游右侧 lane，从右侧进 |
| 跨泳道、`b.x < a.x` 且间距 < 20 | `[a.x,cyA] → [leftChannel(b),cyA] → [leftChannel(b),cyB] → [b.x,cyB]` | 下游在左且太近：绕下游左侧 lane，从左侧进 |

- 所有竖移通道都是「节点右/左侧 10px lane」；跨泳道通道位于两节点 x 之间（规则依赖 20px = `2 * FLOW_EDGE_CHANNEL_OFFSET` 的余量判断）。通道若被别的卡片盖住是可以接受的：SVG 在节点之下（§6 绘制顺序），边不绕卡片。
- **安全规则**：`from === to`（自环）跳过；任一端点不在 `byId`（缺失端点）跳过；端点坐标非有限跳过；同泳道同行时若 `b.x` 不满足「b 在右：`b.x >= rightEdge(a) + 2`」或「b 在左：`a.x >= rightEdge(b) + 2`」（防御分支，正常堆叠不变量下不会进入），返回 `[]`（`d=''`，不渲染）。环（A→B 与 B→A）各自独立布线，无递归、无节点数量上限。
- `d` 由 `orthoEdgePath` 生成，保证不含 `NaN`/`Infinity`。`key` 仍为 `<from>-><to>`；`upstreamDone` 原样透传。
- 同一通道被多条边共用时 v1 不做 lane 分散（旧 `FLOW_EDGE_LANE_GAP` 机制删除）；重叠边靠 hover/focus 高亮区分。这是有意的取舍：泳道布局下边数量远多于旧列布局，按通道分散会重新引入「边 → 行」的耦合。

### 4.3 示例

- 同泳道回绕：a 在 row0（y=54）、b 在 row1（y=134），`rightEdge(a)=180`、`rightEdge(b)=292` → `wrap=302`，路径四点 `(180,86)→(302,86)→(302,166)→(292,166)`，两个拐角各 8px 圆角。
- 跨泳道近距（b 只比 a 右 5px）：走上游右侧 `rightChannel(a)` 与下游右侧 `rightChannel(b)` 的两条候选：`b.x < rightEdge(a)+20` → 用 `rightChannel(b)`，终点从下游右缘进。
- 环：A(泳道1,row0)→B(泳道2,row0) 与 B→A 分别按跨泳道规则布线，两条边在两条通道上各自成形，互不递归。

## 5. 状态矩阵

### 5.1 数据五态（owner 单一）

`FlowCanvas` 是**无请求**的展示组件，仅拥有「空（无任何任务）」与「有数据」；`加载 / 失败` 由三个容器（`TasksTab.tsx`、`HistoryTab.tsx`、`LibraryPage.tsx` 的 run 抽屉）现有 `EmptyState` 拥有。**t14–t17 不得在 `FlowCanvas` 内新增请求、加载文案或错误文案**；`FlowCanvas` 仅当容器已有 `detail` 时挂载。

| 状态 | 触发 | 界面 | 文案（逐字） | 下一步动作 |
|---|---|---|---|---|
| 空 · 无任务 | `flow.nodes.length === 0` | 只渲染 `[data-region="task-flow"]` + `<p data-flow-empty>`，**不渲染 `[data-flow-canvas]`** | `计划里还没有任务，落盘后这里会画出依赖关系` | 无按钮；等计划落盘 |
| 有数据 · 仅时间轴 | 全部任务有 `startAt` | `axis` + 泳道；无 `[data-flow-backlog]` | — | 拖动/方向键平移；点节点选中或跳成员 |
| 有数据 · 仅无时间 | 全部任务无 `startAt` | 无轴、无网格线；只有泳道头 + 固定区盒 | 固定区头：`未开始 / 无时间记录` + `×N` | 同上 |
| 有数据 · 两者都有 | 混合 | 轴 + 泳道 + 固定区 | 同上 | 同上 |
| 加载 | 容器 `detail === null`（当前 run 未生成计划 / 历史 run 读取中） | 容器 `EmptyState`，`FlowCanvas` 未挂载 | ① 当前 run：`尚未生成计划` / `告诉队长要达成的目标，计划落盘后会自动开跑` / `对队长说一句话即可`；② 历史 run 读取中：`正在读取历史 run…` / `历史 run 详情会在加载完成后替换这一屏` / `读取中，不用重复点击` | 见对应 hint/next |
| 失败 | 历史 run `libraryError` | 容器 `EmptyState`，`FlowCanvas` 未挂载 | `读不到这条历史 run` / `<libraryError 原文>` / `返回当前 run 或换一条历史 run` | 返回当前 run 或换一条 |
| 禁用 | — | 不适用（流程区只读，无写操作） | — | — |

加载与失败都由容器 `EmptyState` 承担，但「标题 / 说明 / 下一步」三段文案与下一步动作不同，不靠单一颜色区分；两种状态都不会挂载 `FlowCanvas`，因此画布内不存在半渲染态。本视图无禁用态（只读、无写操作），故不设"灰色不可点"的伪状态。

### 5.2 控件状态矩阵

| 控件（钩子） | 默认 | hover | pressed / 过渡 | focus-visible | 禁用 |
|---|---|---|---|---|---|
| 画布 `[data-flow-canvas]` | `cursor: grab`，边框 `border-l1`、底 `bg-base` | — | 拖动中 `data-dragging="true"`：`cursor: grabbing`、`user-select: none`；复位中 `data-resetting="true"`：viewport `transform 180ms ease` | `outline: 2px solid business-primary; outline-offset: -2px` | 不存在 |
| 节点 `[data-flow-node]` | `bg-layer-1`、`border-l2`、`radius 8` | `bg interactive-bg-hover`、`border-l3`、`transition 160ms` | `:active` → `interactive-bg-active` | `outline: 2px solid business-primary; offset 1px` | 不存在（`unavailable` 成员跳转不是禁用态，见下） |
| 重置 `[data-canvas-reset]` | 28px 高、右上 8/8、`layer-2`、`label-secondary` | `label-primary` + `interactive-bg-hover` | 点击 → 复位（180ms） | `outline: 2px solid business-primary` | 不存在（pan 已为 0 时点击也复位到 0，无副作用、不报错） |
| 时间轴/刻度/泳道/固定区/图例 | 静态、`pointer-events: none` | — | — | 不可聚焦 | 不适用 |

`data-member-jump="unavailable"` 的节点仍可点（点击只 `onSelectTask`，不跳成员），**不设禁用态**；这类节点的视觉与可跳节点一致（既有行为，不改），避免把「成员未绑定」误读成「任务不可选」。

## 6. DOM 结构与固定钩子清单（本卡定死，t14–t17 照用）

### 6.1 绘制顺序（viewport 内，DOM 顺序即层叠顺序）

```
1. [data-flow-lane] × N        背景泳道带（只有下边线，透明底，pointer-events:none）
2. [data-flow-axis]            时间轴上带（仅有时刻任务时）：标签 + 网格线
3. [data-flow-backlog]         固定区盒子（仅有固定区任务时；opaque bg，盖住其下的泳道线）
4. svg[data-flow-edges]        依赖边（在卡片之下，端点被卡片边界遮住）
5. [data-flow-node] × N        任务卡片（opaque，最终压住边线）
```

`[data-canvas-reset]` 与 `[data-flow-legend]` 是 `[data-flow-canvas]` 的子元素、`[data-flow-viewport]` 的兄弟（不随平移移动），保持既有位置与 z-index 2。

### 6.2 结构骨架（JSX 语义）

骨架里的 `width` / `height` 指 `layout.width` / `layout.height`；`lanesBottom = 最后一条泳道的 y + height`；`empty = flow.nodes.length === 0`。

```jsx
<section data-region="task-flow" aria-label="任务流转">
  {empty && <p data-flow-empty>计划里还没有任务，落盘后这里会画出依赖关系</p>}
  {!empty && (
    <div data-flow-canvas data-dragging={dragging ? 'true' : undefined}
         data-resetting={resetting ? 'true' : undefined}
         tabIndex={0} role="group"
         aria-label="任务流转图，横向时间轴，纵向角色泳道，可拖动平移，方向键移动，R 键重置">
      <div data-flow-viewport style={{ width, height, transform }}>
        {lanes.map((lane) => (
          <div key={lane.key} data-flow-lane data-lane-index={String(lane.index)}
               data-role-id={lane.roleId} style={{ top: lane.y, width: width - 24, height: lane.height }}>
            <div data-flow-lane-head style={{ top: lane.headY - lane.y }}
                 title={`角色泳道 ${lane.name}，${lane.count} 个任务`}
                 aria-label={`角色泳道 ${lane.name}，${lane.count} 个任务`}>
              <span data-flow-lane-name title={lane.name}>{lane.name}</span>
              <span data-flow-lane-count>{`×${lane.count}`}</span>
            </div>
          </div>
        ))}
        {axis && (
          <div data-flow-axis aria-hidden="true"
               style={{ left: axis.x, top: axis.y, width: axis.width, height: axis.height }}>
            {axis.ticks.map((tick) => (
              <span key={tick.at} data-flow-tick data-tick-align={tick.align}
                    data-tick-at={String(tick.at)} title={tick.title}
                    style={{ left: tick.x - axis.x }}>{tick.label}</span>
            ))}
            {axis.ticks.map((tick) => (
              <span key={`line-${tick.at}`} data-flow-tick-line
                    style={{ left: tick.x - axis.x, height: lanesBottom - (axis.y + 28) }} />
            ))}
          </div>
        )}
        {backlog && (
          <div data-flow-backlog
               style={{ left: backlog.x, top: backlog.y, width: backlog.width, height: backlog.height }}
               title={`未开始 / 无时间记录，${backlog.count} 个任务`}
               aria-label={`未开始 / 无时间记录，${backlog.count} 个任务`}>
            <div data-flow-backlog-head>
              <span>未开始 / 无时间记录</span>
              <span data-flow-backlog-count>{`×${backlog.count}`}</span>
            </div>
          </div>
        )}
        <svg data-flow-edges aria-hidden="true" width={width} height={height}>
          <defs><marker id="dsh-flow-arrow" data-flow-arrow>…</marker></defs>
          {edges.filter((e) => e.d).map((edge) => (
            <path key={edge.key} data-flow-edge={edge.key} data-from={from} data-to={to}
                  data-edge-focus={…} data-upstream-done={edge.upstreamDone ? 'true' : 'false'}
                  d={edge.d} fill="none" markerEnd="url(#dsh-flow-arrow)" />
          ))}
        </svg>
        {nodes.map((item) => (
          <button key={item.node.id} data-flow-node={item.node.id} data-status={item.node.status}
                  data-flow-lane-index={String(item.laneIndex)} data-flow-zone={item.zone}
                  data-flow-row={String(item.row)} data-member-jump={…} data-member-id={…}
                  style={{ left: item.x, top: item.y }} …>…（节点内部结构不变，见 6.3）</button>
        ))}
      </div>
      <button data-canvas-reset aria-label="重置画布视图">重置视图</button>
      <p data-flow-legend title="实线：上游任务已完成；虚线：上游任务未完成。横轴是任务开始时间（本地时区），纵轴是角色泳道">
        <span data-legend-line="solid" />实线 = 上游已完成
        <span data-legend-line="dashed" />虚线 = 上游未完成
      </p>
    </div>
  )}
</section>
```

- `edgeEndpointsOf(edge.key)` 继续用于 `data-from` / `data-to`（key 未变）。
- `[data-flow-lane]` 的 `left` 与 `[data-flow-viewport]` 的 `transform` 由 CSS/内联分别负责：lane `left: 12px`（`FLOW_PADDING`）写死 CSS，`width: layout.width - 24` 内联；lane head 的 `top` 内联相对泳道带。
- `[data-flow-tick-line]` 的 `top: 28px` 由 CSS 固定（轴内 tick 标记 4px + 网格线），`height` 内联 = `lanesBottom - (FLOW_AXIS_TOP + 28)`。

### 6.3 钩子清单（**唯一命名表**）

| 钩子 | 元素 | 属性/条件 | 状态 |
|---|---|---|---|
| `data-region="task-flow"` | `section` | 固定 | 保留 |
| `data-flow-empty` | `p` | 仅空计划 | 保留（文案不变） |
| `data-flow-canvas` | `div` | 有数据时 | 保留 |
| `data-flow-canvas[data-dragging]` | 同上 | 拖动中为 `"true"`，否则无该属性 | 保留 |
| `data-flow-canvas[data-resetting]` | 同上 | 复位动画中为 `"true"`，180ms 后移除 | 保留 |
| `data-flow-viewport` | `div` | 内联 width/height/transform | 保留 |
| `data-flow-edges` | `svg` | `aria-hidden="true"` | 保留 |
| `data-flow-edge={key}` | `path` | `data-from` / `data-to` / `data-edge-focus` / `data-upstream-done` | 保留 |
| `data-flow-arrow` | `marker` | 任务边箭头（唯一箭头） | 保留 |
| `data-flow-node={id}` | `button` | `data-status` / `data-member-jump` / `data-member-id` | 保留 |
| `data-flow-node-id` / `data-flow-node-title` / `data-flow-status` / `data-tone` / `data-flow-line` / `data-flow-sep` / `data-cell="token"` / `data-usage-source` / `data-cell="duration"` / `data-duration-state` | 节点子元素 | 文案 `node.id` / `cell.taskTitle` / `cell.statusText` / `cell.tone` / `cell.tokenText` / `cell.durationText` | 保留 |
| `data-canvas-reset` | `button` | 文案 `重置视图`，`aria-label="重置画布视图"` | 保留 |
| `data-flow-legend` | `p` | `title` 新文案（见 §8） | 保留 |
| `data-legend-line="solid"` / `"dashed"` | `span` | 纯 CSS 画线 | 保留 |
| `data-flow-lane` | `div` | `data-lane-index` / `data-role-id`；内联 `top`/`width`/`height`；`pointer-events: none` | **新增** |
| `data-flow-lane-head` | `div` | 内联 `top`；`title`/`aria-label` = `角色泳道 ${name}，${count} 个任务` | **新增** |
| `data-flow-lane-name` | `span` | `title={name}`，单行省略 | **新增** |
| `data-flow-lane-count` | `span` | 文本 `×N` | **新增** |
| `data-flow-axis` | `div` | 仅 `axis !== null`；内联 `left/top/width/height`；`aria-hidden="true"` | **新增** |
| `data-flow-tick` | `span` | `data-tick-align="start|center|end"`、`data-tick-at={epochMs}`、`title`；内联 `left` | **新增** |
| `data-flow-tick-line` | `span` | 内联 `left`/`height`；网格线（无文字） | **新增** |
| `data-flow-backlog` | `div` | 仅 `backlog !== null`；内联 `left/top/width/height`；`title`/`aria-label` | **新增** |
| `data-flow-backlog-head` | `div` | 文本 `未开始 / 无时间记录` | **新增** |
| `data-flow-backlog-count` | `span` | 文本 `×N` | **新增** |
| 节点 `data-flow-lane-index={laneIndex}` | 节点 `button` | 字符串数字 | **新增（取代 `data-flow-column`）** |
| 节点 `data-flow-zone="timeline|backlog"` | 节点 `button` | 二值 | **新增** |
| 节点 `data-flow-row={row}` | 节点 `button` | 子行号（语义由「重心行」变为「子行」，名字不变） | 保留 |

**要删除的旧钩子（t14–t17 全链路清理，`styles.ts` 与测试同步）**：`data-flow-stage`、`data-flow-stage-badge`、`data-flow-stage-name`、`data-flow-stage-count`、`data-flow-stage-link`、`data-flow-stage-arrow="solid"|"dashed"`（两个 marker）、节点上的 `data-flow-column`，以及旧文案 `角色列 NN …`。`test/r62-ui-hygiene.test.ts` 要求「样式里的每个 `data-*` 钩子在 client 源码里存在」，所以旧钩子必须**两边都删**；新钩子必须在 `FlowCanvas.tsx` 里有真实 DOM。

## 7. 样式取值表（`src/client/styles.ts`，全部挂在 `[data-region="task-flow"]` 下）

### 7.1 尺寸与间距

| 元素 | 属性 | 值 |
|---|---|---|
| 画布 | `height` | `600px`（**唯一** height 规则，r19 守卫，不改） |
| 画布 | `padding` / `border` / `radius` / `background` | `0` / `1px solid var(--dsw-alias-border-l1, currentColor)` / `var(--dsw-radius-sm, 8px)` / `var(--dsw-alias-bg-base, transparent)` |
| 画布 | `overflow` / `touch-action` / `cursor` | `hidden` / `none` / `grab` |
| viewport | `position / top / left` | `absolute` / `0` / `0`；`will-change: transform` |
| 泳道带 | `left` / `top` / `width` / `height` / `border-bottom` | `12px` / 内联 / 内联 `layout.width - 24` / 内联 / `1px solid var(--dsw-alias-border-l1, currentColor)` |
| 泳道头 | `width` / `height` / `padding` / `gap` | `128px` / `32px` / `0 8px` / `6px` |
| 泳道头 | `border` / `radius` / `background` | `1px solid var(--dsw-alias-border-l1, currentColor)` / `var(--dsw-radius-sm, 8px)` / `var(--dsw-alias-bg-layer-2, transparent)` |
| 固定区盒 | `width` / `height` / `border` / `radius` / `background` | 内联 196 / 内联 / `1px solid var(--dsw-alias-border-l2, currentColor)` / `var(--dsw-radius-sm, 8px)` / `var(--dsw-alias-bg-layer-1, transparent)` |
| 固定区头 | `height` / `padding` / `gap` | `32px` / `0 8px` / `6px` |
| 轴上带 | `height` / `border-bottom` | 内联 32 / `1px solid var(--dsw-alias-border-l2, currentColor)` |
| tick 标签 | `top` / `height` / `line-height` | `0` / `20px` / `20px` |
| tick 网格线 | `top` / `width` | `28px` / `1px` |
| 节点 | `width` / `height` / `padding` / `gap` / `radius` | `180px` / `64px` / `8px 10px` / `4px` / `var(--dsw-radius-sm, 8px)` |
| 重置按钮 | `top` / `right` / `height` / `padding` / `radius` | `8px` / `8px` / `28px` / `0 8px` / `var(--dsw-radius-xs, 4px)` |
| 图例 | `left` / `bottom` / `gap` / `padding` / `radius` | `8px` / `8px` / `6px` / `4px 8px` / `var(--dsw-radius-sm, 8px)`（由 999px 改为 8px，配合换行） |
| 图例线 | `width` / `border-top` / `margin-right` | `14px` / `1px solid …` / `4px` |

### 7.2 字号与字重（只写 `font:` 简写）

| 文本 | `font` | 颜色 |
|---|---|---|
| 泳道名 | `font: var(--dsw-font-xs-13, 13px/20px sans-serif); font-weight: 600` | `label-primary` |
| 泳道计数 `×N` | `font: var(--dsw-font-xxxs-11, 11px/16px sans-serif); font-weight: 500` | `label-secondary` |
| 固定区头文案 | `font: var(--dsw-font-xxs-12, 12px/18px sans-serif); font-weight: 600` | `label-secondary` |
| 固定区计数 `×N` | `font: var(--dsw-font-xxxs-11, 11px/16px sans-serif); font-weight: 500` | `label-secondary` |
| tick 标签 | `font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)` + `font-variant-numeric: tabular-nums` | `label-secondary` |
| 节点正文/次要（既有） | `xxxs-11` / `xxs-12` / `xs-13` 组合 | 既有 token，不改 |
| 图例（既有） | `font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)` | `label-secondary` |

新增文本**不使用** `label-tertiary`；`label-tertiary` 只保留在既有节点次要 cell 与空态文案上。

### 7.3 新增/修改 CSS 规则（逐条可落盘）

```css
[data-region="task-flow"] [data-flow-axis] {
  position: absolute;
  height: 32px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, currentColor);
  pointer-events: none;
}
[data-region="task-flow"] [data-flow-tick] {
  position: absolute;
  top: 0;
  height: 20px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary, currentColor);
  font: var(--dsw-font-xxxs-11, 11px/16px sans-serif);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
}
[data-region="task-flow"] [data-flow-tick][data-tick-align="center"] { transform: translateX(-50%); }
[data-region="task-flow"] [data-flow-tick][data-tick-align="end"] { transform: translateX(-100%); }
[data-region="task-flow"] [data-flow-tick-line] {
  position: absolute;
  top: 28px;
  width: 1px;
  background: var(--dsw-alias-border-l1, currentColor);
  opacity: 0.5;
  pointer-events: none;
}
[data-region="task-flow"] [data-flow-lane] {
  position: absolute;
  left: 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, currentColor);
  pointer-events: none;
}
[data-region="task-flow"] [data-flow-lane-head] {
  position: absolute;
  left: 0;
  width: 128px;
  height: 32px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l1, currentColor);
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-layer-2, transparent);
  font: var(--dsw-font-xs-13, 13px/20px sans-serif);
}
[data-region="task-flow"] [data-flow-lane-name] {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary, currentColor);
  font: var(--dsw-font-xs-13, 13px/20px sans-serif);
  font-weight: 600;
}
[data-region="task-flow"] [data-flow-lane-count] {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-secondary, currentColor);
  font: var(--dsw-font-xxxs-11, 11px/16px sans-serif);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
[data-region="task-flow"] [data-flow-backlog] {
  position: absolute;
  border: 1px solid var(--dsw-alias-border-l2, currentColor);
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-layer-1, transparent);
  pointer-events: none;
}
[data-region="task-flow"] [data-flow-backlog-head] {
  height: 32px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary, currentColor);
  font: var(--dsw-font-xxs-12, 12px/18px sans-serif);
  font-weight: 600;
}
[data-region="task-flow"] [data-flow-backlog-count] {
  margin-left: auto;
  color: var(--dsw-alias-label-secondary, currentColor);
  font: var(--dsw-font-xxxs-11, 11px/16px sans-serif);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
[data-region="task-flow"] [data-flow-legend] {
  max-width: calc(100% - 16px);
  flex-wrap: wrap;
  border-radius: var(--dsw-radius-sm, 8px);
}
[data-region="task-flow"] [data-flow-legend] [data-legend-line="solid"] {
  border-top-color: var(--dsw-alias-state-business-primary, currentColor);
}
[data-region="task-flow"] [data-flow-legend] [data-legend-line="dashed"] {
  border-top-color: var(--dsw-alias-label-tertiary, currentColor);
}
[data-region="task-flow"] [data-flow-node] {
  transition: background-color 160ms ease, border-color 160ms ease;
}
[data-region="task-flow"] [data-canvas-reset] {
  transition: color 160ms ease, background-color 160ms ease;
}
```

删除：`[data-flow-stage]`、`[data-flow-stage-badge]`、`[data-flow-stage-name]`、`[data-flow-stage-count]`、`[data-flow-stage-link]` 全部规则（以及任何 `[data-flow-stage-arrow]` 相关样式）。`[data-flow-edge]`、节点、重置、图例的既有规则保留；图例只加 `max-width` / `flex-wrap` / `radius` 三条覆盖。

### 7.4 颜色语义（固定，不新增颜色）

| 语义 | token | 用在哪 |
|---|---|---|
| 业务/进行中/上游已完成 | `--dsw-alias-state-business-primary` | 实线边、图例实线 |
| 成功/通过 | `--dsw-alias-state-success-primary` | 既有状态药丸（不改） |
| 警示/等待 | `--dsw-alias-state-warn-primary` | 既有状态药丸（不改） |
| 错误/失败 | `--dsw-alias-state-error-primary` | 既有状态药丸（不改） |
| 中性/未开始/“无时间记录” | `border-l1` / `border-l2` + `label-secondary` + `bg-layer-1` | 固定区、泳道线、轴上带、网格线 |
| 文字主/次/弱 | `label-primary` / `label-secondary` / `label-tertiary` | 见 7.2；新增文本不用 tertiary |

### 7.5 对比度自查（WCAG AA 4.5:1）

- 新增前景/背景组合全部沿用宿主既有配对：`label-primary` on `bg-layer-2`、`label-secondary` on `bg-base` / `bg-layer-1` / `bg-layer-2`。这些 token 在 light/dark 主题下由宿主调色板提供，现有面板的图例、角色列计数已用同一组合上线。
- 本卡不引入 hex 色、不引入半透明正文、不在 `background-image` 上叠字；`opacity: 0.5` 只用于 1px 网格线（纯装饰，不承载信息），tick **文字**保持不透明。
- 复核口径：若需给出数值，解析 `--dsw-alias-label-{primary,secondary}` 与 `--dsw-alias-bg-{base,layer-1,layer-2}` 的实际值后计算对比度，要求两种主题均 `≥ 4.5:1`；不达标时**改 token 用法而不是改颜色值**（因为本插件无权定义颜色）。

### 7.6 动效

| 变化 | 时长/曲线 |
|---|---|
| 复位平移（viewport `transform`） | `180ms ease`（既有；`prefers-reduced-motion` 下取消，见既有媒体查询） |
| 边 hover/focus 透明度/线宽 | `160ms`（既有） |
| 节点 hover/active 底色/边框 | `160ms ease` |
| 重置按钮 hover | `160ms ease`（由 120ms 调齐） |

只表达状态变化，不做入场动画；刻度、泳道、固定区出现/消失不做过渡（避免布局抖动）。

### 7.7 窄宽（320px）取舍

| 项 | ≥ 480px | 320px |
|---|---|---|
| 画布视口 | 600px 高，可用横向拖动 | 不变（纯函数坐标与视口宽度无关，不重排、不压缩节点） |
| 图例 | 单行 pill | `max-width: calc(100% - 16px)` + `flex-wrap: wrap` + 8px 圆角；两行也不遮节点（节点在最上层，图例 `z-index: 2` 仍可点穿？**不可点穿**：图例 `pointer-events: none`，拖动照常） |
| 重置按钮 | 右上 8/8，28px 高 | 不变；命中区 28×≥56 ≥ 24 |
| 泳道头 | 128×32，名称单行省略 | **不缩字号**；`text-overflow: ellipsis` + `title`；`×N` 不省略；可见名约 6 个汉字 |
| 刻度 | 11px `HH:mm` | 不缩字号；由 §2.5 保证相邻 ≥112px，320px 视口下靠拖动查看，不裁字 |
| 固定区头 | 12px 单行 | 文案总宽约 146px < 196px，不截断；不换行 |
| 节点 | 180×64 | 固定，不缩放；长标题单行截断 + `title` |
| 重叠 | — | 任何新增元素都不得与重置按钮/图例/节点重叠；靠固定坐标（右上/左下）与 `pointer-events:none` 保证 |

## 8. 文案 / aria / legend（逐字）

| 位置 | 文案 |
|---|---|
| 画布 `aria-label` | `任务流转图，横向时间轴，纵向角色泳道，可拖动平移，方向键移动，R 键重置` |
| 区域 `aria-label` | `任务流转`（不变） |
| 泳道头 `title` / `aria-label` | `角色泳道 ${name}，${count} 个任务` |
| 固定区 `title` / `aria-label` | `未开始 / 无时间记录，${count} 个任务` |
| 固定区头文本 | `未开始 / 无时间记录`；计数 `×${count}` |
| 图例 `title` | `实线：上游任务已完成；虚线：上游任务未完成。横轴是任务开始时间（本地时区），纵轴是角色泳道` |
| 图例正文 | `实线 = 上游已完成`、`虚线 = 上游未完成`（各跟一个 `data-legend-line` span） |
| tick `title` | `YYYY-MM-DD HH:mm`（本地时区） |
| tick 文本 | `HH:mm`（本地时区，补零） |
| 重置按钮 | 文本 `重置视图`；`aria-label="重置画布视图"` |
| 空态 | `计划里还没有任务，落盘后这里会画出依赖关系`（不变） |
| 节点 `title` / `aria-label` | 沿用 `flowNodeViewOf` 现有拼装（`${id} ${title} · 角色 … · token … · 用时 …` / `${id}：…`），不改 |

`[data-flow-axis]` 整体 `aria-hidden="true"`：刻度是画布 `aria-label` 已概括的「横向时间轴」的视觉辅助，逐条朗读 10 条 `HH:mm` 只会制造噪音；tick 的 `title` 供鼠标悬浮看完整日期，不承担读屏信息。

## 9. 交互（保持现状，不在本卡重写）

- 指针：`pointerdown` 起候选拖动（忽略 `[data-canvas-reset]`），位移 > `4px` 才进入拖动；`clampPan` 上限 `±20000`；拖动后抑制一次 `click`；更新用 `requestAnimationFrame` 写 `style.transform`，不每帧 `setState`。
- 键盘（画布 `tabIndex=0`）：`Home`/`r`/`R` 复位；`ArrowLeft/Right/Up/Down` 每次 ±`24px`；复位动画 180ms，动画期间 `data-resetting="true"`。
- 边高亮：hover/focus 节点时相关边 `data-edge-focus="on"`，其余 `"off"`；用 `edgeEndpointsOf` 判定。
- 节点点击：`jump.available && onJump` → `onJump(jump)`；否则 `onJump?.(jump)` 后 `onSelectTask(node.id)`（既有行为）。
- 不做：缩放、滚轮横向滚动、拖拽节点、右键菜单、双击。触点/点击全部由既有按钮承担，命中区 ≥24px。

## 10. 纯函数与确定性约束（t14 必须满足）

1. `flowLayoutOf` 只读输入 `flow`，不读 `window`、`document`、`Date.now`、`performance.now`、`Math.random`，不访问时区以外的时间 API。
2. 唯一与本地时区相关的是 `tick.label` / `tick.title`（`new Date(at)` 的 `getHours/getMinutes/getFullYear/getMonth/getDate`）；`at` 全部来自输入时间戳。测试用 `new Date(y, m, d, h, min).getTime()` 构造夹具，断言就与机器时区无关。
3. 同一输入两次调用 `deepEqual` 相同；泳道顺序、子行号、边路径都只依赖 `flow.nodes`/`flow.edges` 顺序，不依赖对象键顺序。
4. 不使用宿主/浏览器模块，`viewmodel.ts` 仍是纯逻辑（现有单测可继续 `node --test` 直跑）。
5. 数值边界：所有坐标 `round2`；`t1 - t0` 在归一化后 > 0；`plotWidth ≥ 320`；`orthoEdgePath` 过滤非有限值，最终 `d` 不含 `NaN`/`Infinity`。

## 11. 受影响的既有测试清单与迁移口径

### 11.1 裁决

用户 2026-12-15 采纳方案 A：**新行为取代 r16 AC-12「列 = 角色」**。因此旧断言不是「修到新布局下还能过」，而是**按本文件的契约重写**；不保留旧角色列语义，也不为兼容旧测试保留 `data-flow-stage*`。**历史任务夹（`docs/teamflow/<旧日期>/…`，含 r16 原始验收文字）是冻结快照，不改写**；新口径以本文件为准。

### 11.2 逐文件处置

| 测试文件/位置 | 现有断言（行号） | 处置 | 新断言方向 |
|---|---|---|---|
| `test/r16-flow-canvas.test.ts` | 角色列/stage 块 `59-141`（stage name/count/index/roleId/x/y、节点 column/row、同名不同 roleId 分列、缺省 `FLOW_ROLE_FALLBACK`、空布局 24×24 与 `width 204`） | **重写** | 泳道 key/name/index/count/`headY`；节点 `laneIndex`/`zone`/`row`；无 `startAt` 进 backlog；`FLOW_ROLE_FALLBACK` 单泳道；空布局 `width=height=24, lanes/axis/backlog=[]/null` |
| 同上 | stageLinks `145-175` | **删除** | 旧列间箭头不再存在（`stageLinks` 成员移除）；改测 `data-flow-*` 里无 `-stage-link`，§11.3 的删除清单 |
| 同上 | 边 `177-199`、画布尺寸 `201-218`、节点 cell `222-238` | **改写期望值** | 用 §2.7 公式算 width/height；边用 §4 规则断言端点/`Q` 圆角/无自环/无 NaN |
| 同上 | 源码钩子 regex `242-283`（`data-flow-stage`、`-badge`、`-count>{×{stage.count}}`、`-link`、`layout.stageLinks.map`、`data-flow-column={String(column)}`、`data-flow-row` 等） | **重写** | 新钩子清单 §6.3；`data-flow-lane`/`-lane-head`/`-lane-name`/`-lane-count`/`-axis`/`-tick`/`-tick-line`/`-backlog`/`-backlog-head`/`-backlog-count`/`data-flow-lane-index`/`data-flow-zone`；保留 `data-flow-node-id`/`-node-title`/`-status`/`data-tone`/`data-flow-line="meta"`/无 `data-flow-node-role`/`data-flow-row` |
| `test/r52-flow-clarity.test.ts` | ① 重心排序 `142-178` | **删除**（无重心算法） | 改为：同计划序入参 → 确定性深等；泳道顺序 = 首次出现 |
| 同上 | ② 同列回绕 `182-224` | **改写** | 同泳道不同 row → 回绕 `wrap = max(rightA,rightB)+10`，路径不穿过同泳道卡片 |
| 同上 | ③ 多边分 lane 间距 ≥6 `228-262` | **删除** | v1 不分散；改断言同一通道多边路径合法（无 NaN、端点正确） |
| 同上 | ④ 环/缺端点/空布局 `266-294`（空 24×24、`stages []`） | **改写** | 空布局 24×24、`lanes/axis/backlog` 空；环不抛错、无 NaN；缺端点跳过 |
| 同上 | ⑤ 边 CSS `opacity 0.45/0.12/1`、`stroke-width 1/1.75`；`edgeEndpointsOf` `319-334` | **保留** | 不动（样式未改）；`edgeEndpointsOf` 仍可用 |
| `test/r54-library-drawer-jump.test.ts` | `285-305` 节点 `button`、`data-member-jump=available`、`data-member-id=m1` | **保留** | 夹具改用新布局即可通过；断言不改 |
| `test/client-ui.test.ts` | `1145-1173` 源码 regex 清单 | **重写** | 换成 §6.3 新钩子清单；`实线 = 上游已完成`/`虚线 = 上游未完成`、`data-canvas-reset`、`flowLayoutOf(` 保留 |
| `test/library-project.test.ts` | `342` `AC-5：flowOf 节点带上角色名与 roleId（客户端按角色分列的唯一依据）` | **行为不改**（`flowOf` 未动） | 断言仍应通过；可只改测试标题措辞（「按角色分列」→「按角色归泳道」），不改断言值 |
| `test/r62-ui-hygiene.test.ts` | 样式里每个 `data-*` 必须在 client 源码存在、禁 `font-size: var(--dsw-font-*)` | **保留守卫** | 旧 stage 钩子从 CSS+源码双删；新钩子必须有 DOM；新 CSS 不得写 `font-size` |
| `test/r16-styles.test.ts` | stage/badge/name/count/stage-link 声明 `124-158`；`data-flow-stage` 进入唯一性清单 `380` 附近 | **重写** | 改断言 `[data-flow-lane]`/`-lane-head`/`-lane-name`/`-lane-count`/`-axis`/`-tick`/`-backlog` 的关键声明；唯一性清单替换为 `[data-region="task-flow"] [data-flow-lane]` 等 |
| `test/r19-flow-height.test.ts` | 画布基础规则只能有 1 条 `height: 600px`、无 `300px` | **保留** | 本卡不改 600px（§7.1），无需改 |
| `test/viewmodel.test.ts` | `1097-1265` `flowLayoutOf` 旧断言（角色列 208、重心行、泳道等） | **重写** | 按 §2/§3/§4 新契约；新增 tick 算法、堆叠、边路由用例 |
| `test/r33-jump-to-member.test.ts` | `518-526` 源码 `data-flow-node={node.id}` | **保留** | 不受影响 |
| `test/client-contract.test.ts` | `494` `FlowCanvas.tsx` 必须调用 `flowLayoutOf` | **保留** | 不受影响 |
| `test/r16-mutation-probes.mjs` | 引用旧 `data-flow-stage*` 钩子 | **同步删除/重写** | 只保留仍存在的钩子；不新增失效探针 |

### 11.3 迁移检查清单（t17 收尾）

1. `grep -R "data-flow-stage\|stageLinks\|FlowStageView\|FlowStageLinkView\|FLOW_COLUMN_STEP\|FLOW_EDGE_LANE_GAP\|FLOW_WRAP_LANE_OFFSET" src test` 应只剩注释/历史文档命中（文档不改）。
2. `grep -R "data-flow-lane\|data-flow-axis\|data-flow-tick\|data-flow-backlog" src/client/views/FlowCanvas.tsx src/client/styles.ts` 三个文件必须同时出现（DOM + 样式）。
3. `node --test test/r16-flow-canvas.test.ts test/r52-flow-clarity.test.ts test/r54-library-drawer-jump.test.ts test/r62-ui-hygiene.test.ts test/r16-styles.test.ts test/r19-flow-height.test.ts` 定向全绿后，收尾再跑一次 `pnpm test`。
4. 视觉自查（真机或截图）：时间轴标签不重叠、固定区头部未被卡片压住、320px 下重置按钮/图例/节点不重叠、拖动与 `R` 复位可用。

## 12. 交付自检

- [x] 每块区域只回答一个问题（§1），角色名不在节点视觉上重复。
- [x] 每个控件/区域在 §5 状态矩阵里有对应行：空/加载/有数据/失败/禁用（禁用显式写「不存在」及原因）。
- [x] 尺寸、间距、字号、半径、动效全部给值（§2.2、§7），无「合适即可」。
- [x] 颜色语义固定（§7.4），新增文本无 hex、无低对比组合，AA 复核口径写明（§7.5）。
- [x] 破坏性操作：无（纯只读视图；重置视图不改变数据、无二次确认必要）。
- [x] 窄宽 320px 取舍逐项写明（§7.7）。
- [x] 钩子名唯一且定死（§6.3），旧钩子删除清单明确，r62 守卫可执行。
- [x] 迁移口径与历史任务夹冻结规则明确（§11）。
- [ ] 真机/截图验证：本卡只写文档，未运行界面；由 t15/t17 实现后按 §11.3 第 4 条执行。

## 附：验收命令

```bash
test -s docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/05-flow-timeline-design.md \
  && grep -q 'data-flow-tick' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/05-flow-timeline-design.md \
  && grep -q '未开始' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/05-flow-timeline-design.md
```
