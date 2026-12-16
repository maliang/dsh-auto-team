# 06 任务流转图时间线「四问题」修复设计（r9 · UI/UX）

- 任务：r9 时间线四问题设计；**只写本文件，不改代码/测试**。
- 基线：`src/client/viewmodel.ts:2833-3111`（常量/类型）、`:3224-3252`（`flowTickPlan`）、`:3278-3366`（`flowEdgePointsOf`）、`:3388-3689`（`flowLayoutOf`）；`src/client/views/FlowCanvas.tsx:341-448`（渲染）；`src/client/styles.ts:2293-2520`（样式）。
- 本文件中的坐标单位均为 px（CSS 像素）；时间单位 ms（epoch，本地时区仅用于刻度/空档文案格式化，格式化仍只走 `flowTickViewOf` 一处）。
- 改的是什么：四类问题一次迁到同一套布局契约里。**② 行装箱、④ 压缩、③ 边路由都只读同一份 `FlowLayoutNode.x/y/row/laneIndex`**，不允许在渲染层再算一遍。

## 0. 一页结论

| 问题 | 根因（现状） | 修复一句话 |
|---|---|---|
| ① 节点没有所属角色名 | r70 v1 把角色名从节点删掉，只保留在泳道头（`FlowCanvas.tsx` 两行结构、`styles.ts` 无 `data-flow-node-role`）；`flowNodeViewOf` 的 `roleText` 已存在但只进 `title`/`aria-label` | 节点改三行：标题 / meta / 角色行；新增 `flowRoleNameOf` 统一节点与泳道名；`data-flow-node-role` 行带 `title` 与截断，节点 `aria-label` 追加角色 |
| ② 节点分布不整齐 | `flowLayoutOf` 按**计划序**扫描，`rows.findIndex(o => o.right <= x && o.end <= start)` 直接取第一个可用行，于是同一泳道出现「后开始任务落在上行、先开始任务落在下行」的锯齿行；`FLOW_ZONE_GAP=8` 让同行首尾相接的任务视觉粘连 | 同泳道 time 节点先按 `(startAt asc, endAt asc, planIndex asc)` 排序，再按开始时间升序贪心取「最小可行行」；同行保留 `FLOW_NODE_GAP_X=32` 的像素间隙；泳道顺序保持「计划序首次出现」不变 |
| ③ 流向看不清、箭头被挡 | 边层与节点层无 `z-index`，SVG 在 DOM 中先于节点 → 节点盖住边与 marker；边 `stroke-width:1 / stroke-opacity*.45` 太淡；done/undone 与箭头单色 `border-l3`；端点贴节点边缘（gap=0），marker 被节点盖住一半；同/跨泳道路由只绕右缘 10px，不避让其它卡片 | 明确层序（view z 0 / lane 0 / axis+backlog 1 / edges 2 / nodes 3）；线宽 2、done 实线业务色、undone 虚线次级色，marker 按同名状态双色；源/目标 stub 8/24px、水平轨落在行间隙（行顶 +72）、终段直行 ≥16px、箭头尖端离卡 8px；竖向走「全局自由走廊」；保留 hover 聚焦（off 0.2 / on 2.5） |
| ④ 长时任务中间大片空白 | `xOfTime` 全域线性 `(at-t0)/(t1-t0)`，`t0..t1` 由所有节点起止的 min/max 决定；长时任务（如空档 3 小时）之间没有任务也按同一比例铺满，横向浪费几千 px 且左右任务不可同屏 | 以全部节点起止时刻为事件点切区间：**无任务覆盖且时长 > 3h** 的空档压成固定 96px，时间轴内画 `⋯ 间隔 3 小时` 断轴带；有任务时段按比例线性映射；`FlowAxisView` 增加 `segments`/`gaps`，`xOfTime` 分段；总宽只取决于线性段总时长 + 空档数 |

新增/改动的导出常量（全部放 `src/client/viewmodel.ts` 常量区，紧邻 `FLOW_NODE_WIDTH` 等）：

| 常量 | 值 | 说明 |
|---|---|---|
| `FLOW_ZONE_GAP` | **32**（原 8） | 泳道头与固定区/时间轴之间的安全带；也让 ③ 的 stub 有空间 |
| `FLOW_NODE_GAP_X` | **32** | 新增；同行相邻节点最小像素间隙（时间不重叠但像素相撞仍换行） |
| `FLOW_GAP_THRESHOLD_MS` | **10_800_000** | 新增；空档 > 3h 才压缩（`>`，等于 3h 不压缩） |
| `FLOW_GAP_WIDTH` | **96** | 新增；一个被压缩空档在时间轴上的固定像素宽 |
| `FLOW_TICK_GAP_CLEARANCE` | **16** | 新增；刻度标签与压缩带左右各 16px 的禁入区 |
| `FLOW_EDGE_GAP` | **8** | 新增；箭头尖端到目标卡边界的距离 |
| `FLOW_EDGE_SOURCE_STUB` | **8** | 新增；源卡侧边到竖向出线的水平距离 |
| `FLOW_EDGE_TARGET_STUB` | **24** | 新增；目标卡侧边到竖向入线的水平距离（让出角标圆角） |
| `FLOW_EDGE_RAIL_BELOW_ROW` | **8** | 新增；水平走线轨在行底下方 8px（= 行顶 +72） |
| `FLOW_EDGE_ARROW_LENGTH` | **8** | 新增；marker 8×8，尖到尾 8px |
| `FLOW_EDGE_CHANNEL_OFFSET` | 10（deprecated） | 旧导出保留给尚未迁移的契约检查；不再参与路由（实现完成后由 QA 决定是否删除导出与旧断言） |
| `FLOW_EDGE_CHANNEL_MIN_X` | 保留 | `= FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP / 2` 自动变 156 |

其余不动：`FLOW_NODE_WIDTH=180`、`FLOW_NODE_HEIGHT=64`、`FLOW_ROW_STEP=80`、`FLOW_PADDING=12`、`FLOW_NODE_TOP=54`、`FLOW_AXIS_TOP=12`、`FLOW_AXIS_HEIGHT=32`、`FLOW_LANE_HEAD_WIDTH=128`、`FLOW_LANE_HEAD_HEIGHT=32`、`FLOW_BACKLOG_WIDTH=196`、`FLOW_BACKLOG_PAD=8`、`FLOW_TICK_SPACING=112`、`FLOW_TIMELINE_MIN_WIDTH=320`、`FLOW_TICK_TARGET_MIN=2`、`FLOW_TICK_TARGET_MAX=10`、`FLOW_TICK_STEPS_MS`、`FLOW_EDGE_RADIUS=8`、`FLOW_ROLE_FALLBACK='角色未记录'`。

派生坐标（新常量代入后的确定值）：

| 量 | 无 backlog | 有 backlog |
|---|---|---|
| `backlogX` | — | `12+128+32 = 172` |
| backlog 节点 `x` | — | `172+8 = 180` |
| `timeX0`（= 时间轴 `axis.x`） | `12+128+32 = 172` | `172+196+32 = 400` |
| 画布最小宽（title 无时间域，全 backlog） | — | `172+196+12 = 380`（原 356） |
| 单个 timed 节点画布宽 | `172+320+180+12 = 684` | `400+320+180+12 = 912` |
| 单 backlog 节点画布宽 | — | `380` |
| 单 backlog 节点 x | — | `180`（原 156） |

> 320px 窄宽：画布本身固定高 600 且 `overflow:hidden`，可拖动/方向键平移（不改），节点固定 180×64（角色行内容宽 158 放得下 11px 中文 14 字）；不引入缩放。320 宽下用户看到 1.7 张卡宽，靠平移看全；不裁切角色行文字、不重叠、点击区仍是 180×64 ≥ 24px（AGENTS 规则与既有画布契约不变）。

---

## 1. 区域与信息层级（一块区域只回答一个问题）

| 区域 | 回答的问题 | 只放这些 | 不放这些 |
|---|---|---|---|
| 泳道头 `data-flow-lane-head` | 「这一行是谁、这行有几个任务」 | 角色名（12/18 700）+ `×N` 计数；`title`/`aria` | 不放具体任务、不放时间 |
| 固定区头 `data-flow-backlog-head` | 「这里是什么、有几个」 | `未开始 / 无时间记录` + `×N` | 不放时间轴刻度 |
| 节点 `data-flow-node` | 「这是哪项任务、状态/消耗、属于谁」 | 标题行（tN+标题+状态胶囊）、meta 行（token·用时）、角色行（新增） | 不放依赖、不放坐标说明 |
| 时间轴 `data-flow-axis` | 「现在对齐的是哪个时刻、哪里被省略了」 | 刻度（HH:mm + title 完整日期）、压缩带（`⋯ 间隔 3 小时` + title） | 不放任务名 |
| 边层 `data-flow-edges` | 「谁依赖谁、上游是否完成」 | 连线 + 箭头（实线/虚线 + 同色箭头） | 不放文字标签 |
| 图例 `data-flow-legend` | 「实线/虚线什么意思」 | 既有两条图例文字 | 不新增图例项 |
| 画布工具条 | 「怎么重置视图」 | 既有重置按钮 | 不加新按钮 |

**角色名在泳道头与节点内各出现一次是否违反「同一信息不在两处」**：不违反——泳道头是「移动视图后仍随行定位的泳道身份」，节点内角色名是「卡片被单独看/被读屏单独读时的归属」，两者回答的是不同问题（行归属 vs 卡片归属，且节点 `aria-label` 与卡片是一组，泳道头不进 tab 序）。除此之外不再有第三处（图例/空态/工具提示都不重复角色名）。

---

## 2. 问题①：节点内显示所属角色名

### 2.1 根因

- r70 v1 设计与测试显式删掉了节点角色名：`test/client-ui.test.ts:1189`、`test/r16-flow-canvas.test.ts:659`、`test/r16-styles.test.ts:449` 三处断言 `data-flow-node-role` 不存在；`styles.ts` 里无该选择器。
- `flowNodeViewOf`（`viewmodel.ts:2928-2951`）已产出 `roleText = (node.roleName ?? '').trim() || '角色未记录'`，但只用于 `title`，`label` 不含角色；节点渲染（`FlowCanvas.tsx:430-446`）仅两行，所以用户看图必须回看泳道头。
- 角色名在节点与泳道头可能不一致的风险：泳道名现规则是 `roleName || roleId || FLOW_ROLE_FALLBACK`（`flowLayoutOf` 内联），节点是 `roleName || FLOW_ROLE_FALLBACK`（漏了 roleId）。两者必须同一个函数。

### 2.2 数据层：`flowRoleNameOf`

```ts
/** 节点/泳道共用的角色显示名（唯一来源）。 */
export function flowRoleNameOf(node: Pick<FlowNodeView, 'roleId' | 'roleName'>): string {
  return (node.roleName ?? '').trim() || (node.roleId ?? '').trim() || FLOW_ROLE_FALLBACK
}
```

- `flowNodeViewOf`：`const roleText = flowRoleNameOf(node)`；`title`/`label`/`roleText` 全部用它。
- `flowLayoutOf` 建泳道：`name = flowRoleNameOf(laneFirstNode)`（roleId 为 `'dev'`、roleName 为空时得 `'dev'`，与旧测试 ⑨ 兼容；roleName 仅空白时回落 roleId；都空回落 `角色未记录`）。
- 不改 `FlowNodeCellView` 字段名与既有字段值（`roleText` 保留）；`tokenText`/`durationText`/`text`/`statusText`/`tone`/`taskTitle` 不变。

### 2.3 节点 `aria-label` 与 `title`

- `cell.label = `${id}：${title}，角色 ${roleText}，${status.text}，token ${full}${tokenNote}，用时 ${durationText}``
  - 例：`t3：写门禁探针，角色 测试，已通过，token 1.23K，用时 2 分 14 秒`。
  - 旧断言 `/^t3：写门禁探针，/` 与 `/token 1\.23K/` 仍成立；新增断言角色段在 `，已通过` 之前。
- `cell.title` 保持现状（`… · 角色 ${roleText} · token …`）；按钮 `title={jump.title}` 不变；角色行自身 `title={cell.roleText}`（行被截断时 hover 可读全名）。
- `aria-label` 由 `button` 自带，角色行不设 `aria-hidden`（它是按钮内容，读屏合并进按钮可访问名；按钮 aria-label 覆盖后，内部文本不再逐段读，避免重复朗读角色）。**内外不重复朗读**：按钮有 `aria-label` 时，内部 span 不参与可访问名计算；不需要额外 `aria-hidden`。

### 2.4 DOM（`src/client/views/FlowCanvas.tsx` 节点 button 内，第三行）

现有两行之后追加：

```tsx
<span data-flow-line="role">
  <span data-flow-node-role title={cell.roleText}>{cell.roleText}</span>
</span>
```

- `data-flow-node-role` 是稳定选择器；`data-flow-line="role"` 供样式定位行。
- 不新增按钮/不绑定事件；角色行不改变节点点击行为。

### 2.5 节点几何取值表（180×64 不变）

| 项 | 旧值 | 新值 |
|---|---|---|
| 节点 padding | `8px 10px` | `4px 10px` |
| 节点 gap（行距） | `4px` | `2px` |
| `[data-flow-line="title"]` 高 | `20px` | `18px` |
| `[data-flow-line="meta"]` 高 | `16px` | `16px`（不变） |
| `[data-flow-line="role"]` 高 | — | `16px` |
| 行高合计 | 20+4+16=40（含 padding 16 → 56） | 18+2+16+2+16=54（+ padding 上下 8 + border 2 = 64 ✓） |
| 角色行内容区 | — | `left = node.x + 1 + 10 = x+11`；`top = node.y + 1 + 4 + 18 + 2 + 16 + 2 = y+43`；`width = 180−2−20 = 158`；`height = 16`；`right = x+169`；`bottom = y+59` |
| 角色行字号 | — | `font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)`；`font-weight: 500`；`line-height: 16px`（由简写给出） |
| 角色行颜色 | — | `var(--dsw-alias-label-secondary, inherit)`；与泳道头角色名（`label-primary` 600）区分主次：卡片内角色是次级身份信息 |
| 截断 | — | `display:block; width:100%; height:16px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;`（不设 `flex:1`，行不吸收剩余高度） |
| 节点 title 行内部 | `gap:4px; height:20px` | `gap:4px; height:18px`；`[data-flow-node-id]` 高 18 不变，`[data-flow-node-title]` 11/16 行内居中 |

- 角色行可容纳 158px ÷ 11px ≈ 14 个半角字符或 14 个 CJK 全角字（每字约 11px）；超出按 `ellipsis` 截断，完整名在 `title` 与 `aria-label`。
- CSS 精确新增（插入 `styles.ts` 既有节点块末尾、`[data-flow-line="meta"]` 规则之后）：

```css
[data-region="task-flow"] [data-flow-line="role"] {
  display: block;
  flex: 0 0 auto;
  height: 16px;
  min-width: 0;
  overflow: hidden;
}
[data-region="task-flow"] [data-flow-node-role] {
  display: block;
  width: 100%;
  height: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary, inherit);
  font: var(--dsw-font-xxxs-11, 11px/16px sans-serif);
  font-weight: 500;
}
```

- 既有节点规则改动：`[data-flow-node] { gap: 2px; padding: 4px 10px; }`、`[data-flow-line="title"] { height: 18px; }`（其余不动）。
- 状态矩阵（节点控件，全状态角色行都在；角色行本身无禁用/失败态）：

| 状态 | 触发 | 角色行呈现 | 下一步 |
|---|---|---|---|
| 默认 | 无 hover/focus | 次级色 11/500；截断时 title 可读 | 点击选中任务 |
| hover | 指针在节点上 | 节点背景/边框高亮（既有），角色行颜色不叠加变化 | — |
| pressed | 按下未抬起 | 既有 active 背景 | — |
| focus-visible | 键盘 Tab 到节点 | 既有 2px 业务色 outline（向内不受影响） | Enter/Space 选中 |
| 空（无角色数据） | roleName/roleId 都缺 | 显示「角色未记录」，仍可读可点 | 无 |
| 加载/失败 | 数据未到/读取失败 | 不渲染本节点（由父容器占位/报错，见 §7） | 重试（父容器） |
| 禁用 | — | **无禁用态**：历史 run 节点仍可选中（`FlowCanvas` 无 disabled 属性）；本设计不加禁用态 | — |

- 需同步改的旧断言（逐条给替换口径）：

| 文件:行 | 现状 | 改为 |
|---|---|---|
| `test/client-ui.test.ts:1189` | `code.includes('data-flow-node-role') === false` | 断言 `true`，并断言节点 JSX 内 `cell.roleText` 被渲染（`data-flow-node-role` + `title={cell.roleText}`），注释改为「角色名同时进泳道头与节点」 |
| `test/r16-flow-canvas.test.ts:659` | `CANVAS_CODE.includes('data-flow-node-role') === false` | 断言存在 `data-flow-node-role`、`data-flow-line="role"`、`title={cell.roleText}`；保留「角色名只在泳道头」的反断言删除 |
| `test/r16-styles.test.ts:449` | `has('[data-region="task-flow"] [data-flow-node-role]') === false` | `has(...) === true`（同时确保 §2.5 的两条新规则存在） |
| `test/r16-styles.test.ts:255-289` | 节点 `gap: 4px`、`padding: 8px 10px`、title line `height: 20px` | 分别改 `gap: 2px`、`padding: 4px 10px`、`height: 18px`；追加 role 规则与 `[data-flow-line="role"]` 断言（height 16、font 简写、weight 500、color label-secondary、ellipsis/nowrap） |
| `test/r16-flow-canvas.test.ts:590-614`（AC-13） | `cell.label` 不含角色 | 增加 `assert.match(cell.label, /角色 测试/)` 且位置在 `，已通过` 之前；原 `/^t3：写门禁探针，/` 保留 |
| `test/viewmodel.test.ts:1437` 附近 `flowNodeViewOf` title 断言 | title 含角色 | title 不变继续通过；新增 `roleText` 断言与 label 角色断言 |

- 角色行验证点：`node --test test/r16-flow-canvas.test.ts test/r16-styles.test.ts`（迁移后）+ 新增测试见 §6。

---

## 3. 问题②：分布整齐（同泳道按开始时间升序贪心排行）

### 3.1 根因

`flowLayoutOf` 的泳道内遍历是**计划序** `for (const entry of lane.timed)`（`viewmodel.ts:3551` 起），随后 `row = rows.findIndex((o) => o.right <= x && o.end <= start)`，找不到才 `rows.push`。后果：

1. 后开始但计划序靠前的任务先占用 row0，先开始的任务可能被挤到 row1 → 同一泳道「左卡在下、右卡在上」的锯齿；
2. 像素判断 `o.right <= x` 无缓冲：时间上首尾相接的两卡（x == right）零间隙贴合，视觉连成一块，分不清是两张卡还是同一张。

泳道顺序不存在问题（按计划序首次出现，稳定），保持。

### 3.2 规则（精确）

- **泳道顺序（稳定规则）**：`flow.nodes` 计划序遍历，`key = node.roleId ?? node.roleName ?? FLOW_ROLE_FALLBACK`（与现状完全一致，**不按开始时间、不按任务数、不按完成度排序**）；首次出现即建道，`lane.index` 为出现序号，`lane.name = flowRoleNameOf(node)`，`count` = 该道全部任务数（timed + backlog），`rows` = 该道最终最大行号 + 1。压缩开关/时间变化不改变任何泳道顺序与 y。
- **时间线任务排序（每泳道内）**：`timed.sort((p, q) => start(p) - start(q) || end(p) - end(q) || p.planIndex - q.planIndex)`。
  - `start = flowStartOf(node)`（已有）；`end = max(start, flowEndOf(node, start))`（已有）。
  - `planIndex` = 节点在 `flow.nodes` 中的下标（既有字段）。
  - 三键全等时顺序不变（稳定）。
- **贪心装箱（最小可行行）**：维护每行 `occupied[r] = { right: number, end: number }`，初值 `-Infinity`。对排序后的每个任务 i：

```
x = xOfTime(start_i)
row = -1
for r in 0..rows.length-1:                       // 从小到大
  if rows[r].right + FLOW_NODE_GAP_X <= x && rows[r].end <= start_i:
    row = r; break
if row === -1: row = rows.length; rows.push({ right: -Infinity, end: -Infinity })
rows[row].right = x + FLOW_NODE_WIDTH
rows[row].end   = max(end_i, rows[row].end)
node.x = x; node.y = laneTop + row * FLOW_ROW_STEP; node.row = row
```

  - 时间上不重叠但像素上相撞（如 `x < right + 32`）也必须换行——这正是 `FLOW_NODE_GAP_X` 的作用；反之时间重叠必然换行（`end_i <= start_next` 不成立）。
- **不变量**：① 行内按 x（即开始时间映射）从左到右单调递增；② 任意同行相邻两卡 `next.x − prev.x >= 180 + 32 = 212`，且 `prev.end <= next.start`；③ 同一任务行号只由其开始时间与之前任务决定，与计划序无关（计划序只在同时刻同时长时破平）；④ 有空档压缩时 x 仍单调（见 §5 的段内单调 + 跨段累加）。
- **行高**：行底 = `laneTop + (rows.length−1)*80 + 64`；泳道 `height = max(1, laneRows) * FLOW_ROW_STEP − 16`（不变，`laneRows = max(1, timedRows.length, backlog.length)`）；`headY = laneTop + (height − 32) / 2`；下一泳道 `laneTop += laneRows * 80`。
- **backlog**：不进 timed 排序，保持计划序、每任务占一行（`row = 0,1,2…`）、`x = backlogX + 8`、`y = laneTop + row*80`；`laneRows` 含 backlog 行数（不变）。若 timed 与 backlog 在同一泳道，backlog 从 row0 起占，与现状一致（backlog 走独立 x 区，不参与 timed 行避让）。

### 3.3 复算夹具（验证取值）

r70 ③ 夹具（时间域 10:00–10:55，step 10m，plotWidth 616，`timeX0` 新常量自动为 400）：排序后 `T1(10:00-10:20)、T2(10:10-10:30)、T3(10:30-10:40)、T6(10:41-10:42)、T4(10:50-10:55)`。

| 任务 | start→x | 检查行 0 (`right+32 <= x` 且 `end<=start`) | 结果行 |
|---|---|---|---|
| T1 | 10:00 → timeX0 | 空行 | 0（right=timeX0+180, end=10:20） |
| T2 | 10:10 → +112 | 行 0：212 > 112 | 1（right=+292, end=10:30） |
| T3 | 10:30 → +336 | 行 0：212 ≤ 336 且 10:20≤10:30 | 0（right=+516, end=10:40） |
| T6 | 10:41 → +459.2 | 行 0：548 > 459.2；行 1：324 ≤ 459.2 且 10:30≤10:41 | 1（right=+639.2, end=10:42） |
| T4 | 10:50 → +560 | 行 0：548 ≤ 560 且 10:40≤10:50 | 0 |

→ `rows = [0,1,0,0,0,1]`（与旧断言一致），`lanes[0].rows = 2`，`height = 144`，`layout.height = 54+144+12 = 210`，`axis.width = 616`，`axis.x = 400`，`layout.width = 400+616+180+12 = 1208`。注意：`T4.x` 表述仍是 `timeX0 + 560`，测试用常量公式不需要改数字。
r52 r70① 夹具（qa 5 个、dev 3 个，全部 `span(10,0,10,20)` 同刻同长）：排序后仍计划序 `d1..d5`，贪心各占一行 `[0..4]`（同 y 不可行，因 x 全相等），断言不变。

### 3.4 旧测试影响（恒等式/夹具）

- 无硬编码「计划序行号」可保留的测试均通过：`r70 ③`（复算一致，仅注释里 `timeX0 148` 改 400）、`r52 r70①`（相同起止，按 planIndex 破平）、`r70 ②`（同刻开始 ⇒ 同 x、行 0/1）。
- `r70 ①/④/⑦/⑧` 中使用 `FLOW_ZONE_GAP` 常量公式的期望值自动变（`timeX0 172/400`、backlog `x 180`、全 backlog 宽 `380`）；注释/标题里的旧数字（148/156/352/356）需要同步改（见 §5.5 的 ④⑦）。
- 不再「有数据即计划序」的测试：任何断言「节点 row 等于计划序」且起止时间不同的夹具——目前 `test/r70-flow-timeline.test.ts` 与 `test/r52-flow-clarity.test.ts` 未见此类（r52 r70① 已核同刻同长），若 `test/viewmodel.test.ts` 旧 flow 相关测试有则改为按新规则重算期望（QA 迁移时 `grep -n "rows\?"` 核对）。

---

## 4. 问题③：流向清晰（层序、线宽/对比、同色箭头、留 gap、不穿卡）

### 4.1 根因

1. `styles.ts` 中 `[data-flow-edges]` 与 `[data-flow-node]` 都没有 `z-index`；DOM 顺序 edges 在 nodes 之前（`FlowCanvas.tsx` 341-448：lanes → axis → backlog → svg edges → nodes buttons），同为 `position:absolute`，后出现的节点盖住先出现的边与 marker → 箭头被卡片遮住。
2. `[data-flow-edge]`：`stroke-width:1; stroke-opacity:.45`；`[data-edge-focus=on]` 1.75；`[data-flow-arrow]` 统一 `fill: border-l3`。done 边是业务色实线、undone 是三级文字色虚线，但箭头始终浅灰 → 「线有状态、箭头没状态」。
3. `flowEdgePointsOf` 端点贴边（`rightA` / `b.x` / `rightB` / `a.x`），marker 以 `refX=7` 落在节点边界/内部；且无 `FLOW_EDGE_GAP` 与 stub。
4. 同/跨泳道路由只绕 `rightA+10` 或 `max(rightA,rightB)+10` 的 10px 竖道，未检查是否与其它卡片相交 → 线穿卡（`r52` 的 `segmentHitsNode` 测试断言「逐段不得入节点」现状部分夹具能过，只因夹具没有阻挡卡）。

### 4.2 层序（z-index 与绘制顺序）

| 层 | 选择器 | 位置/z-index | DOM 顺序（`FlowCanvas.tsx`） |
|---|---|---|---|
| 画布根 | `[data-flow-canvas]` | `position:relative; isolation:isolate` | 1 |
| 平移视口 | `[data-flow-viewport]` | `position:absolute; top:0; left:0; will-change:transform; isolation:isolate;`（不设 z-index，自成层叠上下文，内部 z 值不外泄） | 2（canvas 内） |
| 泳道带 | `[data-flow-lane]` | `position:absolute; z-index:0` | viewport 内 1 |
| 时间轴 / 固定区 | `[data-flow-axis]`、`[data-flow-backlog]` | `position:absolute; z-index:1` | viewport 内 2、3 |
| 边层 | `[data-flow-edges]`（`<svg>`） | `position:absolute; z-index:2; overflow:visible; pointer-events:none` | viewport 内 4 |
| 节点 | `[data-flow-node]`（`<button>`） | `position:absolute; z-index:3` | viewport 内 5 |
| 空态 | `[data-flow-empty]` | 不在 canvas 内 | — |
| 重置按钮 / 图例 | `[data-canvas-reset]` / `[data-flow-legend]` | 保持 canvas 内 `z-index:2`（视口兄弟，视口没有 z-index，故在其上） | canvas 内后置 |

- 绘制顺序仍为 lanes → axis → backlog → edges → nodes（不调 DOM 顺序，避免影响既有测试的 source hook 断言）；靠 `z-index` 保证 edges(2) < nodes(3)、edges(2) > axis/backlog(1) > lane(0)。
- `isolation:isolate` 在 viewport 上，使内部 z 只在视口内比较，永远不会压过重置按钮/图例；节点内 `position:static` 的 span 不创建新层，不参与比较。
- 断言：`getComputedStyle(edgesSvg).zIndex === '2'`、`getComputedStyle(node).zIndex === '3'`（or 样式常量测试），渲染时 `document.elementsFromPoint(节点右上角外 2px)` 命中 edges 而不是 node 的遮挡层。

### 4.3 边样式取值表（含对比与状态）

| 状态 | `stroke` | `stroke-width` | `stroke-opacity` | `opacity`（整个 path 元素，含 marker） | `stroke-dasharray` | `markerEnd` |
|---|---|---|---|---|---|---|
| 有数据 · done · 无聚焦 | `var(--dsw-alias-state-business-primary, currentColor)` | 2 | 1 | 1 | 无（实线） | `url(#auto-team-flow-arrow-<instanceId>-done)` |
| 有数据 · undone · 无聚焦 | `var(--dsw-alias-label-secondary, currentColor)` | 2 | 1 | 1 | `6 4` | `url(#auto-team-flow-arrow-<instanceId>-undone)` |
| 聚焦命中（`data-edge-focus="on"`，当前节点是 from 或 to） | 同上按 `upstreamDone` | **2.5** | 1 | 1 | 同上 | 同上 |
| 聚焦非命中（`data-edge-focus="off"`） | 同上按 `upstreamDone` | 2 | 1 | **0.2** | 同上 | 同上（随 opacity 压暗） |

- `data-edge-focus` 的派生保持现状（`focusNodeId` 为空时 `undefined`；否则 `related ? 'on' : 'off'`），hover/focus 高亮行为不变：命中边加粗 2.5、非命中边整条（含箭头）降到 0.2。
- 过渡 `transition: stroke-opacity 160ms ease, opacity 160ms ease, stroke-width 160ms ease`（既有，160ms 在 150–200ms）。
- 对比度自查（WCAG）：正文文本（节点标题/角色/meta/刻度/gap 文案）按 AA ≥ 4.5:1；边/箭头/虚线与空档边框是非文本图形，按 ≥ 3:1。本设计不自造颜色，只用宿主语义 token：
  - 文本：`--dsw-alias-label-secondary` on `--dsw-alias-bg-layer-1`（节点/图例）/`bg-layer-2`（胶囊）→ 宿主 token 的 AA 语义对；**交付前 QA 必须在真机用 `getComputedStyle` 取值计算一次并把结果写回测试报告**；若实测 <4.5:1，角色行/meta 统一升级为 `--dsw-alias-label-primary`（唯一允许的替换，不改语义）。
  - 图形：done 边 `state-business-primary` 在 `bg-layer-1` 上目标 ≥3:1；undone 边 `label-secondary` 目标 ≥3:1；若实测不足，两者统一改用 `--dsw-alias-label-primary` 并把线宽加到 3（虚线段长/间隔同步改为 `8 4`，保持三条非文本差异：色/线宽/虚实）。**未测前不标通过**（见 §9 验收清单）。
- 禁用/失败/加载无「边控件的禁用」；边不可聚焦、不可点击（svg `pointer-events:none`），无 disabled 态。

### 4.4 箭头 marker（同色、不被卡遮挡）

- 定义两个 marker（写在 `FlowCanvas.tsx` `<defs>`，`id` 前缀仍为 `auto-team-flow-arrow-${instanceId}`）：

```tsx
<marker id={`${markerId}-done`} data-flow-arrow="done" viewBox="0 0 8 8"
  refX="8" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse"
  orient="auto-start-reverse">
  <path d="M 0 0 L 8 4 L 0 8 Z" />
</marker>
<marker id={`${markerId}-undone`} data-flow-arrow="undone" ...同上 ... />
```

  - 几何：marker 8×8、箭头实长 8、`refX=8` 使**尖端=path 终点**；`markerUnits="userSpaceOnUse"` 使箭头不随线宽缩放（线宽 2→2.5 时箭头不变形、不被节点遮）。
  - 颜色：`fill` 继承给 `<path>`，由 CSS 按 marker 状态设：
    - `[data-region="task-flow"] [data-flow-arrow="done"] { fill: var(--dsw-alias-state-business-primary, currentColor); }`
    - `[data-region="task-flow"] [data-flow-arrow="undone"] { fill: var(--dsw-alias-label-secondary, currentColor); }`
    - 删除旧的 `[data-flow-arrow] { fill: var(--dsw-alias-border-l3, currentColor) }`（单色是根因之一）；不再使用 `context-stroke`（宿主 WebKit/Safari 兼容性不确定）。
  - `markerEnd`：`url(#${markerId}-${edge.upstreamDone ? 'done' : 'undone'})`。
- 箭头完整可见的证明：终点=箭头尖端，尖端到目标卡边界 `FLOW_EDGE_GAP=8`；末段直线长度 = `dstStubX → dstTipX` = 24−8 = **16px**，其中圆角收弧最多占 8px（`FLOW_EDGE_RADIUS`），直线余量 8px ≥ 箭头长 8px；所以整个 8px 箭头落在直线上且距卡片 8px，不会被节点卡或圆角裁切。源端同理出线 stub 8px 后进圆角。
- 箭头只有出口方向指示：`markerEnd` 在目标端（进入目标卡），与「终点离节点边界留 gap」一致。

### 4.5 新路由 `flowEdgePointsOf`（不穿卡）

几何事实（由 §2、§3 保证）：同行相邻卡之间 ≥32px 的横向空隙；行与行之间 16px 的纵向空隙（卡高 64、步进 80）；泳道头右缘 `12+128=140` 与 `backlogX=172` 之间是 32px 无卡安全带，走廊下界 `FLOW_EDGE_CHANNEL_MIN_X=156` 落在其中（距泳道头 16、距 backlog 卡 24）；固定区与时间轴之间 32px。

- **锚点与 stub**（按泳道/行/卡位置，全部只用 `layout` 里的像素值，不用时间）：

```
// 两侧卡相对位置只有三种，按「整卡」判断，避免重叠时 stub 落进对方卡里
targetOnRight = b.x >= a.x + FLOW_NODE_WIDTH          // 目标整卡在源卡右方
targetOnLeft  = b.x + FLOW_NODE_WIDTH <= a.x          // 目标整卡在源卡左方
enterLeft  = targetOnRight                            // 只有目标在右才从目标左侧进
exitRight  = !targetOnLeft                            // 目标在右或水平重叠 → 右侧出
srcAnchorX = exitRight ? a.x + 180 : a.x
srcStubX   = exitRight ? a.x + 188 : a.x - 8          // 右侧出 +8；左侧出 −8
dstStubX   = enterLeft ? b.x - 24 : b.x + 204         // 左侧进 −24；右侧进 +24
dstTipX    = enterLeft ? b.x - 8  : b.x + 188         // 尖端距目标卡 8
cyA = a.y + 32; cyB = b.y + 32
railA = laneYOf(a) + a.row * 80 + 72                  // 行顶 + 64 + 8
railB = laneYOf(b) + b.row * 80 + 72
```

  - 三种相对位置的入口/出口一览：

| 场景 | 条件 | 源出口 | 目标入口 |
|---|---|---|---|
| 目标在右 | `targetOnRight` | 右出（`a.x+180`→`a.x+188`） | 左进（stub `b.x−24`，tip `b.x−8`） |
| 目标在左 | `targetOnLeft` | 左出（`a.x`→`a.x−8`） | 右进（stub `b.x+204`，tip `b.x+188`） |
| 水平重叠 | 其余（`¬targetOnRight ∧ ¬targetOnLeft`） | 右出 | 右进（stub `b.x+204`，tip `b.x+188`） |

  - 为什么重叠时必须「右出右进」：若重叠时从目标左侧进（`b.x−24`），当 `b.x−24 < a.x+180` 时 stub 落在源卡内部；取右侧进后 stub/尖端都在目标右侧 8/24px 的自由区。源侧 `exitRight` 时永远在 `a.x+180..a.x+188`，该 x 段在任何同行的卡右邻（左缘 ≥ `a.x+212`）之前，自由。
- **竖向走廊 `c`（全局自由呼吸位）**：

```
cardIntervals = 所有 layout.nodes 的 [x, x+180]（跨全部泳道、含 backlog；按 x 排序并合并）
freeGaps      = [156(=FLOW_EDGE_CHANNEL_MIN_X), width-4] 减去 cardIntervals 后的开区间（宽 ≥4 才算）
candidates    = 每个 freeGap 的中点（四舍五入）+ 156 + (width-4)
c = exitRight ? min { x ∈ candidates | x >= max(srcStubX, dstStubX) }
              : max { x ∈ candidates | x <= min(srcStubX, dstStubX) }
若集合为空：exitRight 取 width-4；否则取 156
```

  - `width-4` 恒 ≥ 所有 `srcStubX` 的上界（`a.x+188 ≤ width-4`）且不在任何卡内；`156` 恒 ≤ 所有 `srcStubX`/`dstStubX` 下界（最小 `dstStubX = 180−24 = 156`）⇒ 集合永不为空，fallback 只是防御。
  - 走廊是**整张图所有卡的自由竖向线**，所以竖向段（除 stub 的 24px/8px 段外）不穿任何卡。
- **路径点**（每点 `round2` 后交既有 `orthoEdgePath`，圆角半径 `FLOW_EDGE_RADIUS=8` 不变）：

```
points = [
  [srcAnchorX, cyA],          // 1 从源卡侧边沿中心高出发
  [srcStubX,   cyA],          // 2 水平 8px（源 stub）
  [srcStubX,   railA],        // 3 竖直到源行下方的轨
  [c,          railA],        // 4 横穿到走廊（y=行顶+72，位于 16px 行间隙）
  [c,          railB],        // 5 走廊内竖移到目标行
  [dstStubX,   railB],        // 6 横穿到目标 stub
  [dstStubX,   cyB],          // 7 竖直到目标卡中心高
  [dstTipX,    cyB],          // 8 尖端：距目标卡 8px（目标 stub→tip 16px）
]
```

  - 不需要「同泳道不同行绕右缘」特判：以上通用路径覆盖同泳道/跨泳道/backlog，`FLOW_EDGE_CHANNEL_OFFSET` 不再使用（保留导出值为兼容）。
  - 相邻共线点去重与圆角由 `orthoEdgePath` 既有实现处理；若某段长度 <8，圆角自动收缩（既有 `min(8, inLen/2, outLen/2)`）。
- **不穿卡证明**（「卡」= `[x, x+180] × [laneY+row*80, laneY+row*80+64]`）：
  1. **水平 stub 段**：源侧右出 `[a.x+180, a.x+188]` / 左出 `[a.x−8, a.x]`，位于源卡紧邻的外侧 8px；由 §3 装箱规则，同一行内源卡该侧若有其它卡，空隙 ≥32px（右邻居左缘 ≥ `a.x+212`，左邻居右缘 ≤ `a.x−32`），所以这 8px 段自由。目标侧左进 `[b.x−24, b.x−8]` / 右进 `[b.x+188, b.x+204]` 同理在目标卡外侧 8–24px，同行邻卡到卡边至少 32px 远，自由。
  2. **竖直 stub 段**：源 stub 的 y 区间 `[cyA, railA]` 全在源卡所在行的带内（`cyA=行顶+32 → railA=行顶+72`，卡底 64、行底 80）；该 x 由 1. 已在源卡所在行自由，因此整段不穿同行的卡；其它行 y 带不与 `[行顶, 行顶+72]` 相交（上一行底 ≤ 行顶−16，下一行顶 = 行顶+80，本行卡底 行顶+64），也不穿。目标 stub 的 `[cyB, railB]` 同理。两卡同行相邻时 `srcStubX = dstStubX = 空隙中央（如 a.x+188）`，两段 y 区间分别为 `[cyA, 行顶+72]` 与 `[行顶+72, cyB]`，仅端点相接，不重叠。
  3. **水平轨**：`y = 行顶+72` 落在本行卡底（+64）与下一行顶（+80）之间的 16px 空隙中，`x` 从 stub 到走廊 `c` 任意；该 y 上不存在任何卡，所以水平段不穿卡（可越过其它卡的上/下方）。
  4. **竖向走廊**：`[c, railA] → [c, railB]`，`c ∈ candidates` 按定义（或兜底 156 / `width−4`）不在任何卡的 `[x, x+180]` 内，因此不穿任何卡。`c` 的取法保证了走廊位于两条 stub 的同一侧（右出时 `c ≥ max(stub)`；左出时 `c ≤ min(stub)`），水平轨不需穿越卡片列。
  5. 水平尖端段 `[dstStubX, dstTipX]` 在目标行中心高 `cyB`，与目标卡右/左侧相距 8–24px（同 1.），自由；`dstTipX` 距目标卡边恒为 8。
  - 覆盖：同泳道相邻/重叠、跨泳道、backlog 与 timed 混排（backlog 卡宽 180 与其他一致；`x=180`、右缘 360、`srcStub` 168/368 都在 32px 安全带内；目标右缘 stub `360+24=384` 与时间轴首卡 400 相距 16，仍自由）。
- **round2 与 `orthoEdgePath`**：所有点先 `round2`；生成的 `d` 必须只含 `M/L/Q`、无 `C`、无 `NaN|Infinity`（沿用既有断言）；`points` 去重/去共线交给 `orthoEdgePath`。
- **对 `flowLayoutOf` 的改动点**：调用 `flowEdgePointsOf(from, to, layoutNodes, laneY)` 传入全部节点与泳道 y；边遍历与 `key`/`upstreamDone` 透传不变；`from`/`to` 缺失、自环、空路径仍跳过（旧 ⑧ 语义保留）。

### 4.6 旧测试影响（边相关）

| 文件:行 | 现状 | 迁移 |
|---|---|---|
| `test/r52-flow-clarity.test.ts:234-298`（r70②） | 期望端点 `rightA`/`rightB`、`verticalX = max(rightA,rightB)+10`、`segmentHitsNode` | 重写：端点= `[a.x+180, cyA]` / `[b.x−8, cyB]`（按 targetOnRight/overlapX 判定）；断言 tip 距目标卡 8、stub 24、每段 `segmentHitsNode` 为 false、软段长（终点前的直段）≥8、`verticalX` 落在全局自由走廊（用同一 helper 或简化 `c` 断言在空隙内） |
| `test/r52-flow-clarity.test.ts:299-341`（r70③） | 同一通道多边共用（5 条边竖段 x 相同或共享） | 改为断言：同源多条边共享 `srcStubX`；同行相邻卡最小 gap 212 时共享空隙中线；无穿卡；`c` 属于候选集 |
| `test/r52-flow-clarity.test.ts:406-417`（r52⑤） | base `opacity .45`、`stroke-width 1`；off `opacity .12`/width 1；on opacity 1/width 1.75 | 改为 §4.3 表值：base `opacity 1`、`stroke-opacity 1`、width 2；off `opacity .2`、width 2；on `opacity 1`、width 2.5；并断言无旧 `stroke-opacity: .45` |
| `test/r52-flow-clarity.test.ts:430-437`（组件钩子） | hover 事件/data-from/data-to/data-edge-focus/data-upstream-done | 保留；新增 `data-flow-arrow` 双 marker（done/undone）与 markerEnd 状态表达式断言、z-index 常量断言 |
| `test/r16-flow-canvas.test.ts:535-588` | 同上旧端点/`verticalX=max(rightA,rightB)+10` | 重写为 §4.5 新路由（同泳道不同行 wrap 已删除，改走通用 corridor；跨泳道 targetOnRight 时 `dstTipX=b.x−8`、stub 24；`verticalX` 断言落在自由空隙） |
| `test/viewmodel.test.ts:1291-1370`（2 条） | `wrap = max(rightA,rightB)+10`、`channel = rightA+10`、`rightA + 180 + 2*10` 等 | 重写为 free-corridor 规则、gap 8/24、目标 tip 距 8；删除 `FLOW_EDGE_CHANNEL_MIN_X/OFFSET` 的旧断言（保留 `FLOW_EDGE_CHANNEL_MIN_X` 作为 lower bound 断言可选） |
| `test/r16-flow-canvas.test.ts:590-614` | AC-13 cell | 见 §2.5 表（label 增角色） |

---

## 5. 问题④：长时任务空白压缩

### 5.1 根因

`flowLayoutOf` 中 `t0=min(startAt)`、`t1=max(end)`，`plotWidth = max(320, ceil((t1−t0)/stepMs*112))`，`xOfTime(at) = timeX0 + ((at−t0)/(t1−t0))*plotWidth`。整段线性，空档（例如两个任务结束/开始相差 3 小时）也按比例占宽；`t1−t0` 越大，任务越窄或画布越宽，两端的任务无法同屏。`flowTickPlan` 也按同一线性域生成刻度，空档段内全是没有任何事件的刻度。

### 5.2 模型：事件点与区间分类

- **事件点**：对每个 timed 节点取 `start = flowStartOf(node)` 与 `end = max(start, flowEndOf(node,start))`。域 `[t0, t1]` 仍为 `t0 = min(start)`、`t1 = max(end)`；若 `t1 <= t0`，沿用现状 `t1 = t0 + 60_000`。收集 `E = sortedUnique([t0, t1, ...所有 start/end])`（升序、去重、均有限）。
- 相邻区间 `I_i = [E_i, E_{i+1}]`，`d_i = E_{i+1} − E_i > 0`。
- `active_i = 覆盖 I_i 的任务数（可为 0）`（覆盖 = 存在任务 `start <= E_i && end >= E_{i+1}`）。**长任务自身的连续时段 active>0，不压缩**——只有当整段 `[E_i, E_{i+1}]` 没有任何任务（active=0）且 `d_i > FLOW_GAP_THRESHOLD_MS(10_800_000)` 时，才是「压缩空档」。
- 区间 `kind = 'gap' | 'linear'`；gap 区间固定宽 `FLOW_GAP_WIDTH = 96`，linear 区间按全局比例缩放。
- `T_lin = Σ_{linear} d_i`（无任务覆盖的短空档 ≤3h 也属于 linear，照常按比例）；`k = |gaps|`。
- **比例尺** `scale = linearWidth / T_lin`（px/ms；无 gap 时 `linearWidth = ceil((t1−t0)/stepMs*112)` 与旧式逐位一致）。

### 5.3 常量、宽度公式与上界

- 刻度步长 `stepMs = flowTickPlan(t0,t1).stepMs`（无 gap 时与原算法一致；有 gap 时用「全线性域」选出的 step，见 5.5 刻度规则，可能为容纳压缩带而更稀）。
- `minLinearWidth(stepMs, k) = max(0, FLOW_TIMELINE_MIN_WIDTH − k * FLOW_GAP_WIDTH)`（≥0）。
- `linearWidth = max(minLinearWidth(stepMs, k), ceil(T_lin / stepMs * FLOW_TICK_SPACING))`。
- `plotWidth = linearWidth + k * FLOW_GAP_WIDTH`，且 `plotWidth >= 320`（因 `minLinearWidth + k*96 >= 320` 且 `T_lin>0` 给 `linearWidth>=1`）。
- **总宽**：`layout.width = hasTimeline ? timeX0 + plotWidth + FLOW_NODE_WIDTH + FLOW_PADDING : backlogX + FLOW_BACKLOG_WIDTH + FLOW_PADDING`。
- **上界**：事件点 `|E| ≤ 2n+2`（n=timed 节点数），区间数 ≤ `2n+1`，故 `k ≤ 2n+1`（实际 k ≤ 2n−1 若任务都成对；用 2n+1 作安全上界）；`T_lin ≤ t1−t0`；`plotWidth ≤ max(320, ceil((t1−t0)/stepMs*112) + k*96) ≤ max(320, ceil((t1−t0)/stepMs*112) + (2n+1)*96)`；`layout.width ≤ timeX0 + max(320, ceil((t1−t0)/stepMs*112) + (2n+1)*96) + 192`。空档再长也不增加宽度（只固定 96px），即 **总宽与最长空档时长无关**。
- **下界**：`plotWidth ≥ 320`；单个 timed 节点最小宽 `684`（无 backlog，见 §0 表）→ 320px 视口内至少一张卡 180px 完整可点。

### 5.4 分段 x 映射（`xOfTime` 伪码）与 `FlowAxisView` 新字段

```ts
export interface FlowTimeSegment {
  from: number        // 区间起点（epoch ms）
  to: number          // 区间终点（epoch ms），to > from
  x: number           // 绝对视口 px（相对画布左缘），round2
  width: number       // px，round2；'gap' 恒 96；'linear' 为 d_i*scale
  kind: 'linear' | 'gap'
}
export interface FlowGapView {
  from: number
  to: number
  durationMs: number  // to - from
  x: number           // 带左缘绝对 px，round2
  width: number       // 恒 96
  label: string       // `⋯ 间隔 ${formatDuration(durationMs)}`
  title: string       // `已压缩的时间空档：${fmt(from)} → ${fmt(to)}，间隔 ${formatDuration(durationMs)}`
}
export interface FlowAxisView {
  x: number; y: number; width: number; height: number
  from: number; to: number; stepMs: number
  ticks: FlowTickView[]
  segments: FlowTimeSegment[]   // 新增，必填；无时间域时 axis=null、无此字段
  gaps: FlowGapView[]           // 新增，必填；无压缩时为 []
}
```

- 分段构建（伪码）：

```
segments = []; cursorX = timeX0
for i in 0..E.length-2:
  d = E[i+1] - E[i]; active = coveredCount(E[i], E[i+1])
  isGap = active === 0 && d > FLOW_GAP_THRESHOLD_MS
  w = isGap ? FLOW_GAP_WIDTH : d * scale       // scale 用 linearWidth/T_lin
  segments.push({ from:E[i], to:E[i+1], x:round2(cursorX), width:round2(w), kind:isGap?'gap':'linear' })
  cursorX += w
// 断言 cursorX ≈ timeX0 + plotWidth（误差 ≤ round2 舍入的 0.01*n）
```

- 注意不用「四舍五入后累加」以免漂移：`cursorX` 用未舍入值累加，写入时 `round2`；`width` 以 `round2(x_{i+1}) − round2(x_i)` 回填另一可选实现，二选一并测试逐段 `x_{i+1} == x_i + width_i`（在 0.01 容差内）。**本规格采用**：先算未舍入 `ux[i]` 累加，`x=round2(ux[i])`、`width=round2(ux[i+1]−ux[i])`，保证 `Σwidth == plotWidth`（按 round2 舍入）。
- **`xOfTime` 伪码**（`viewmodel.ts` 内，导出 `export function flowXOfTime(at: number, segments: readonly FlowTimeSegment[]): number` 供 QA）：

```
function flowXOfTime(at, segments):
  first = segments[0]; last = segments[segments.length-1]
  if at <= first.from: return first.x
  if at >= last.to:   return last.x + last.width
  // 二分找最后一个 seg.from <= at 的段
  lo = 0; hi = segments.length - 1
  while lo < hi:
    mid = (lo + hi + 1) >> 1
    if segments[mid].from <= at: lo = mid else hi = mid - 1
  s = segments[lo]
  return round2(s.x + ((at - s.from) / (s.to - s.from)) * s.width)
```

  - gap 段内除端点外**不产生**任何事件点（所有起止都在 `E` 里），因此节点不会落在 gap 内部；`xOfTime` 在 gap 段内线性只为边界定义完备（`at==s.from → s.x`、`at==s.to → s.x+s.width` 由下一段首 x 连续相接）。
  - gap 段的 `xOfTime` 对中间时刻采用压缩后线性（不是时间真值），刻度据此跳过（5.5）。
- **节点/依赖边/backlog 兼容**：
  - 节点 `x=flowXOfTime(start, segments)`、`y` 与行装箱完全不变（行判断仍用时间 `rows[r].end <= start` 与像素 `rows[r].right + 32 <= x`；压缩后同一行相邻卡仍保证 ≥32px，因为每对相邻卡要么在 linear 段按时间/像素，要么跨 gap 带（至少 96px），不会让原本时间重叠的卡变同行）；`x` 仍单调（段内线性增、跨段累加）。
  - 依赖边只读 `node.x/y/row/laneIndex` → §4 的路由/不穿卡证明对压缩后的坐标同样成立（所有证明只依赖像素与行高）；`segments` 不进 `flowEdgePointsOf` 签名。
  - backlog 固定区与压缩无关（`backlog.x=172` 不变，节点 x=180）；`axis.gaps` 只在 `axis!=null` 时存在；全部 backlog/无时间 → `axis=null`、`gaps=[]` 不绘制；空计划早返回 24×24 不变。
  - `FlowLayoutNode.x` 是 gap 压缩后的 x，不再满足 `x=timeX0+((start−t0)/(t1−t0))*plotWidth` 的旧线性恒等式——旧测试里任何按旧全线性公式重算 x 的断言需迁移（r70 ③ 的 T4 `timeX0+560` 是在无 gap 夹具下，仍成立；有 gap 夹具的新测试用 `flowXOfTime` 或分段表算期望）。
- **确定性**：输入不变 → 输出 deepEqual 逐字段一致（`E` 排序去重后顺序固定；`segments`/`gaps` 顺序=时间序；`label`/`title` 只由数值与本地时区格式化决定（同一进程同一 TZ 下稳定）；不依赖 `Date.now()`、随机数、对象 key 遍历序）。`JSON.parse(JSON.stringify(flow))` 克隆后 `flowLayoutOf` 结果逐字相同（既有深等契约）。
- **边界用例**：单个 timed 任务（start<end）：`E=[t0,t1]`，interval active=1，无 gap；`t0==t1` 零跨度：`t1=t0+60000`，单区间 active=1（start=t0、end=t0+60000），无 gap；两任务间空档恰 3h → 不压缩（`>` 严格）；3h+1ms → 压缩；多个连续空档（相邻区间均无任务且各自 >3h）→ 各自 96px，不合并（E 已按所有起止点切分，若中间无事件点则本就是一个区间，若中间有事件点但仍有空档则分别压缩）；任务跨空档（长任务覆盖）→ active>0 不压缩；无活动区间的总线性时长 `T_lin` 为 0 不会发生（至少区间 active=1 或整段为 gap，gap 不计入 T_lin 时 `T_lin=0` 只在零时长域可能，零时长域已被扩成 60s 且 active=1）。

### 5.5 刻度与压缩带的避让（`flowTickPlan` 改动）

- 目的：压缩带是 96px 的「假宽度」区，刻度若落在带内或紧贴带边会误导（用户会把刻度读成时间比例）。规则：
  1. 先用「无 gap」域 `[t0,t1]` 走现有 `flowTickPlan(t0,t1)` 得 `stepMs`（A/B/C/D 四步不变：第一档步长给 2–10 个对齐刻度；仅 1 个则取它；最大步长仍 >10 个则 stride=ceil(n/10)；域内无对齐点给 `[t0]` 且 stepMs 取第一档）。
  2. 生成候选刻度 `ats`（原算法同款 `alignUp(t0,step)` 起、`at <= t1`、含 `t0` 与至多一个 `> t1` 的末刻度），逐个映射 `x=flowXOfTime(at, segments)`；剔除满足以下任一者：`at` 严格落在 `(g.from, g.to)`（gap 带内）；或 `x` 落在 `[g.x − 16, g.x + g.width + 16]`（带左右各 `FLOW_TICK_GAP_CLEARANCE=16` 的禁入区）——保留需离带边界 ≥16px。
  3. 若剔除后保留数 n'：若 `n' > 10`，`stride = ceil(n'/10)` 对**已保留列表**按索引每 stride 取一个（保持原「抽稀」语义：等距取、首尾尽量保）；若 `n' < 2` 且原候选 >1，则回退输出仅 `[t0]`（一个起点刻度）且不加任何落入禁入区的刻度；若 `n'==0` 同 `[t0]`（`t0` 总在第一个段起点、不在任何禁入区）。——即**至少 1 个、至多 10 个**刻度；被剔除区间不补新刻度（避免把 3h 空档做成假刻度）。
  4. 对齐/标签：`at==t0 → align:'start'`；`at` 为最后一个保留且 x + 文本宽接近轴右缘 → `align:'end'`（沿用原「单刻度/首刻度 start、末刻度 end、其余 center」规则：`ticks[0].align='start'`、`ticks[last].align='end'`（若仅 1 个则 'start'）、中间 `'center'`；`title`/`label` 仍由 `flowTickViewOf` 生成，未变）。
  5. 无 gap 时：`xOfTime` 为旧线性（`segments` 仅一个 linear 段，宽度=`plotWidth`，因 `k=0` 时 `linearWidth=plotWidth`）→ 刻度输出与旧实现逐位一致（r70 ⑤ 的 epoch 对齐/2–10/HH:mm 断言不变）。
- 压缩带上渲染：
  - `[data-flow-axis]` 内、刻度之后追加 `axis.gaps.map((g) => <span key={\`gap-${g.from}\`} data-flow-gap data-gap-from={g.from} data-gap-to={g.to} data-gap-duration-ms={g.durationMs} style={{ left: g.x - layout.axis.x, width: g.width }} title={g.title}>{g.label}</span>)`（`axis` 坐标原点 = `axis.x`，故 left 需减 `axis.x`；`axis.x === timeX0`）。
  - `data-flow-axis` 的 `aria-hidden="true"` 保持；视觉文本 `⋯ 间隔 3 小时`；可访问性：canvas 根 `aria-label` 末尾追加 `axis.gaps.length > 0 ? \`，时间轴省略了 ${axis.gaps.length} 段空白\` : ''`（无 gap 时逐字不变，保住旧测试的 aria 断言）。
  - 文案：gap 边界含分钟时也显示，如 `⋯ 间隔 3 小时 5 分钟`、`⋯ 间隔 1 天 2 小时`、`⋯ 间隔 3 小时`。格式函数（导出 `flowGapDurationLabel(durationMs)` 供测试）：
    - `totalMin = Math.max(1, Math.round(durationMs / 60_000))`；`days=floor(totalMin/1440)`、`hours=floor(totalMin%1440/60)`、`mins=totalMin%60`；
    - `days>0 → \`${days} 天` + (hours>0 ? \` ${hours} 小时\` : '')`；否则 `hours>0 → \`${hours} 小时` + (mins>0 ? \` ${mins} 分钟\` : '')`；否则 `\`${mins} 分钟\``。
    - `label=\`⋯ 间隔 ${flowGapDurationLabel(g.durationMs)}\``；`title=\`已压缩的时间空档：${fmtGapDate(g.from)} → ${fmtGapDate(g.to)}，间隔 ${flowGapDurationLabel(g.durationMs)}\``，`fmtGapDate` = `YYYY-MM-DD HH:mm`（本地时区；实现上复用 `flowTickViewOf` 的日期格式化，不新增时区约定）。
- CSS（`styles.ts` 时间轴块之后）：

```css
[data-region="task-flow"] [data-flow-gap] {
  position: absolute;
  top: 0;
  height: 32px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 0 4px;
  border-left: 1px dashed var(--dsw-alias-border-l2, currentColor);
  border-right: 1px dashed var(--dsw-alias-border-l2, currentColor);
  background: var(--dsw-alias-bg-layer-2, transparent);
  color: var(--dsw-alias-label-secondary, inherit);
  font: var(--dsw-font-xxxs-11, 11px/16px sans-serif);
  font-weight: 500;
  white-space: nowrap;
  text-overflow: ellipsis;
  user-select: none;
  pointer-events: auto;
  cursor: default;
}
```

  - 宽度 96 内 `padding 0 4px` → 内容宽 88px：「⋯ 间隔 3 小时」约 11px×7+空格 ≈ 84px 放得下；更长的（`⋯ 间隔 1 天 2 小时` ≈ 11 字 ≈ 121px）按 `ellipsis` 截断，`title` 给完整 `已压缩的时间空档：…`；断轴视觉用左右 `1px dashed` 边 + 带内文字，`pointer-events:auto` 仅为了 `title` hover（`pointerdown` 冒泡到 canvas，不影响拖动平移；不绑 click，键盘不可聚焦，不新增 tab 停靠点）。

### 5.6 旧测试 `test/r70-flow-timeline.test.ts` ①–⑩ 逐条更新

| # | 行（约） | 现状断言 | 更新 |
|---|---|---|---|
| ① | `:86` | 两角色两泳道、首次出现顺序、bounds、stages 别名 | 泳道顺序/命名规则不变；若夹具含具体 x/rows/width 字面量，按 §0 新常量（timeX0 172/400、x 180、全 backlog 宽 380）更新；若含以 `FLOW_ZONE_GAP` 公式的断言自动通过；补一句 `roleText` 来源一致 |
| ② | `:147` | 同刻开始 x 相同、分道 | 仍成立（同刻 ⇒ 排序相等后按计划序；同 x 贪心第二任务因像素相撞进 row1）；不变；可补 `x` 相同 + 行 0/1 注释 |
| ③ | `:165-213` | rows `[0,1,0,0,0,1]`、`T4.x=timeX0+560`、`T6.x=timeX0+459.2`、`axis.width 616`、`stepMs 600000`、`height 210` | **行序结果已复算不变**（§3.3）；仅注释/标题中的 `timeX0 148/156` 改 `400/180`；`T6.x` 用 `flowXOfTime` 或 `timeX0+459.2` 仍成立；`axis.width` 616 仍成立（无 gap，无 >3h 空档） |
| ④ | `:214-280` | backlog 顺序/坐标：硬编码 `156`、节点 x 用 `backlogX+8`、`allBacklog.width = 148+196+12 == 356`、标题「356」 | 改：`x=180`、`backlogX=172`、全 backlog 宽 `380`；标题/注释「356」→「380」；`timeX0` 断言若硬编码 `148/352` → `172/400` |
| ⑤ | `:281-331` | 刻度 2–10、HH:mm、epoch 对齐、首尾 align | 无 gap 域下逐位不变（5.5-5 证明）；保留，并补「有 gap 时刻度不落入带±16px」的新用例（新文件 §6） |
| ⑥ | `:332-362` | 确定性 deepEqual、克隆输入 deepEqual | 不变；由于 `segments`/`gaps` 进入 layout，仍自动覆盖；可补断言 `layout.axis.gaps` 深等 |
| ⑦ | `:363-429` | 空计划 24×24、单 backlog 宽 356 高 130 x 156、solo timed `height=54+64+12`、`width=axis.x+axis.width+180+12`、零跨度 `t1=t0+60_000` | `356→380`、`156→180`、标题/注释同步；其余仍成立（`width` 公式用常量自动对）；补 `axis.gaps` 长度 0 |
| ⑧ | `:430-516` | 边 d 合法正交圆角、无 NaN、跳过缺端点/自环、环独立、夹具 rows dev[a0,b0,c1] qa[e0,d0]；注释「timeX0 148 旧值、5m→plotWidth 672」 | rows/keys/upstreamDone/跳过规则保留；注释 `timeX0 148→400`；若断言 `verticalX`/端点/`FLOW_EDGE_CHANNEL_OFFSET` 按 §4.6 迁移；`plotWidth 672` 在无 gap 域不变 |
| ⑨ | `:517-546` | roleId 缺失回退、空白名回落 roleId、都缺「角色未记录」 | 规则不变但实现改用 `flowRoleNameOf`；断言保留并补「节点 roleText 与泳道 name 相同」 |
| ⑩ | `:547-582` | key 以 roleId 为准、同名不同 roleId 不并道、同 roleId 名取首节点 | 不变；补 `roleText` 从节点取（而非泳道头取）断言 |

> 该文件本身不改超范围：只改上述期望/注释；新增有 gap 的用例放新文件 `test/r71-flow-timeline-fix.test.ts`（见 §6），避免 ①–⑩ 变成 30 条难读。

### 5.7 新增测试矩阵（`test/r71-flow-timeline-fix.test.ts`，示意用例名与断言）

| 组 | 用例 | 输入 | 断言 |
|---|---|---|---|
| 布局·排序 | 乱序计划排齐 | dev 泳道 4 个 timed，计划序 [b(10:30-40), a(10:00-20), d(10:50-55), c(10:41-42)] | `a.row===0, b.row===0, c.row===1, d.row===0`；按 x 升序全 `row0` 的 `next.x - prev.x >= 212`；同行 `prev.end <= next.start` |
| 布局·像素间隙 | 时间不重叠但像素<212 必换行 | a(10:00-10:01) + b(10:01-10:02) 在小 plotWidth（显式 step/plotWidth 夹具或大域） | `b.x < a.x+212 ⇒ b.row=1`；`b.x >= a.x+212 ⇒ b.row=0` |
| 布局·时间重叠 | 重叠必换行 | a(10:00-10:30) b(10:20-10:40) | b.row=1（无论像素） |
| 布局·稳定 | 泳道顺序不随排序改变 | nodes 计划序 [qa,q, dev,q, qa] | lanes keys 仍按首次出现；`lane.name` 与节点 `roleText` 同源 |
| 布局·破平 | 同 start 按 end、再 planIndex | 三任务同 start 不同 end | 行号与排序键一致且两次调用 deepEqual |
| 边·端点 | 目标在右 | a.x < b.x−180 | 首点 `[a.x+180,a.y+32]`、末点 `[b.x−8,b.y+32]`、stub 24、tip gap 8 |
| 边·相邻最小 | 两卡 gap 恰 32 | b.x=a.x+212 | srcStub=dstStub=a.x+188（空隙中线）且 `segmentHitsNode` 全 false；末段直段 ≥8 |
| 边·重叠水平 | b.x 在 (a.x, a.x+180) | 各种错位 | 右出右进，tip=`b.x+188`、stub=`b.x+204`；无 segmentHitsNode |
| 边·目标在左 | b.x+180 <= a.x | 反向 | 左出右进；tip=`b.x+188`（右侧）；stub=`b.x+204`；无穿卡 |
| 边·跨泳道 + 阻挡 | dev 卡与 qa 卡在 x 上交错 | layout.nodes 全量 | 竖段 `c` 不在任何 `[x,x+180]` 内；`c ∈ candidates`；`segmentHitsNode` 全 false |
| 边·backlog 混排 | backlog 卡与 timed 卡有边 | 混排 3+3 | 端点/stub 规则同；`tip` 距卡 8；无穿卡 |
| 边·marker 同色 | 两条边 done/undone | upstreamDone true/false | `markerEnd` 分别以 `-done`/`-undone` 结尾；源码含两 marker 且 CSS fill 用 business-primary / label-secondary；无单色 `[data-flow-arrow]` 旧规则 |
| 边·层序 | 源码/CSS 常量 | `styles.ts` 抽取 | edges z-index 2、node z-index 3、axis/backlog 1、lane 0、viewport isolation；edges 在 DOM 中仍先于 nodes（用 z-index 纠正） |
| 边·hover | `data-edge-focus` 派生 | focusNodeId 命中/非命中 | on：width 2.5 opacity 1；off：opacity .2 width 2；markerEnd 不变（仍 done/undone） |
| 边·圆角/性能 | round2、无 NaN、Q 收弧 | 任意合法边 | `^M … L` 含 Q、无 C、d 不含 NaN/Infinity；点均有限；100 节点/150 边布局耗时 <50ms（性能阈值，dev 机） |
| 压缩·阈值 | 3h 恰不压、3h+1ms 压 | 两任务空档 3h / 3h+1ms | gap 数 0 / 1；`plotWidth` 分别按线性公式 / +96 |
| 压缩·长任务不压 | 一个长任务覆盖整个空档区间 | 任务 A 10:00-14:00 + 周边 | A 内部的区间 active>0，gaps=[]（不被切成 3h 段） |
| 压缩·多空档 | 三个 5h 空档 | 4 个任务首尾相距 5h | gaps=3、每个 width 96、`axis.width` 只看线性段 |
| 压缩·分段表 | `segments` 连续覆盖 | 任意含 gap 夹具 | 首段 from=t0、末段 to=t1；`seg[i].to===seg[i+1].from`；x 连续（误差 ≤0.01）；`Σwidth ≈ plotWidth`；gap 段宽恒 96 |
| 压缩·xOfTime | 边界与中间 | 选点 at=t0、gap.from、gap.to、t1、linear 中点 | `t0→timeX0`；`gap.from→g.x`；`gap.to→g.x+96`（= 下一段 x）；`t1→xLast+widthLast`；单调不减 |
| 压缩·总宽上界 | n=20 极端夹具 | 空档总长达数天 | `plotWidth ≤ max(320, ceil((t1−t0)/step*112)+(2n+1)*96)`；`width === timeX0+plotWidth+192`；构造 100 个 10h 空档 → width 与空档总时长无关 |
| 压缩·刻度避让 | 带±16px 禁入 | gap 夹具 | 每个 tick 的 x 不在 `[g.x−16, g.x+g.width+16]`；tick 数 1–10；无 gap 时与旧 `flowTickPlan` 输出逐字节相同（用旧夹具） |
| 压缩·文案 | 时长格式 | 3h、3h5m、1d2h、1d2h5m、3h59m | `⋯ 间隔 3 小时`、`⋯ 间隔 3 小时 5 分钟`、`⋯ 间隔 1 天 2 小时`、`⋯ 间隔 1 天 2 小时 5 分钟`、`⋯ 间隔 3 小时 59 分钟`；title 含两端 `YYYY-MM-DD HH:mm` 与「已压缩的时间空档」 |
| 压缩·DOM | gap 渲染钩子 | 源码/CSS | `data-flow-gap`、`data-gap-from/to/duration-ms`、`left:g.x−axis.x`、`width:g.width`、`title=g.title`、文本 `g.label`；gap 在 `data-flow-axis` 内；无 gap 不渲染；aria-label 在 gaps>0 时追加「，时间轴省略了 N 段空白」否则逐字不变 |
| 压缩·兼容 | backlog/无线/空 | 全 backlog、空计划、无时间域 | axis=null；无 gap DOM；空计划 24×24；backlog 宽 380/x 180 |
| 兼容·确定性 | 同输入两次/克隆 | 含 gap 夹具 | `flowLayoutOf` deepEqual；`JSON.parse(JSON.stringify(flow))` 后 deepEqual；`segments`/`gaps` 顺序稳定 |
| 角色·节点 | 角色行 DOM/CSS/文案 | `roleName='测试'`、空白、全缺 | cell.roleText；节点第三行；`title`；label 含「角色 测试」；CSS 精确值；截断 |
| 角色·一致性 | 节点 roleText 与泳道 name | 三态（有 roleName / 仅 roleId / 都无） | 两者逐字相等 |

---

## 6. 状态矩阵（本组改动的全部界面状态）

> 数据 owner：`TasksTab`/`HistoryTab`/`LibraryPage` 持有 `FlowView` 并挂载 `FlowCanvas`；组件只渲染。下表是「任务流转」区域的作品级契约；标「既有」的文案不改。

| 状态 | 触发 | 呈现（精确） | 下一步 |
|---|---|---|---|
| 空（无任务） | `layout.nodes.length === 0`（flow.nodes 为空或全部缺 id/过滤后 0） | 既有 `[data-flow-empty]`：`计划里还没有任务，落盘后这里会画出依赖关系`（12/18，`label-tertiary`，padding `12px 0`）；**不渲染** canvas/axis/edges | 等待落盘后重试/切页 |
| 空（有任务但全部算不出时间） | 全部 backlog：`hasTimeline=false`, `axis=null`, `gaps=[]` | 仅泳道 + 固定区；无刻度/无压缩带；宽 380（单任务高 130）；节点角色行仍显示 | 无；用户可看固定区 |
| 加载 | FlowView 数据未到（由容器持有；`FlowCanvas` 不挂载） | 容器在 `[data-region="task-flow"]` 显示文本 `读取流转图…`（`label-tertiary`，12/18，padding `12px 0`）；**不显示上一次的旧图/旧快照** | 完成后自动渲染；无按钮 |
| 有数据 | 正常 timed 流 | 渲染泳道/轴/边/节点；本设计四问变化 | 点节点选中任务；拖动/方向键平移；R 重置 |
| 失败 | 读取 FlowView 失败（容器持有） | 容器在 `[data-region="task-flow"]` 显示 `流转图读取失败：${reason}`（`var(--dsw-alias-state-danger-primary, currentColor)`，12/18）+ 可点文本按钮 `重试`（命中区 ≥24px 高：`min-height:24px; padding:0 8px; border:1px solid var(--dsw-alias-border-l2)`；点击重新请求）；**不渲染半截画布** | 点「重试」；失败原因留同一处，不弹窗 |
| 禁用 | — | **本区域无禁用态**：节点（含历史 run）、重置按钮、平移/键盘始终可用；不新增 disabled | — |
| 边不可用（无依赖） | 无 `flow.edges` | 不画边/marker；节点/轴正常 | — |
| 空档（有 gap） | `axis.gaps.length>0` | 时间轴内 `⋯ 间隔 X` 带（96px）；canvas aria-label 追加说明 | hover 看 title；不可点击 |

- 失败与加载、禁用视觉可分（非单色差异）：加载只有一行灰字无边框；失败用 danger 色 + 重试按钮（描边）；空态是既有无边框说明文字。三者都无 spinner 动画 → 不涉及动效；有数据变化仍由既有 160ms transition 表达。
- 破坏性操作：**无**（本组不改任何写操作/删除/重置数据；画布「重置」只是视图平移归零，无二次确认需求）。
- 动效：仅既有边 hover 的 `opacity/stroke-width` 160ms；节点 hover 背景/边框 160ms；新增角色行与空档带无动效（状态变化即时）。`prefers-reduced-motion` 既有块保持。

---

## 7. 取值总表（实现方可直接采用）

| 项 | 值/表达式 |
|---|---|
| 节点盒 | `180 × 64`，`border:1px`，`border-radius:8px`，`padding:4px 10px`，`gap:2px` |
| 节点三行 | title `18px`、meta `16px`、role `16px`；角色行内容宽 `158px`、左 `node.x+11`、顶 `node.y+43` |
| 角色行字体 | `font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)`、`font-weight:500`、颜色 `var(--dsw-alias-label-secondary, inherit)`、单行 ellipsis |
| 行步进/行间隙 | `FLOW_ROW_STEP=80`；行间隙 `16px`（轨 y=行顶+72） |
| 同行横向最小间隙 | `FLOW_NODE_GAP_X=32`（同行相邻节点 `Δx ≥ 212`） |
| 泳道高度 | `laneRows*80 − 16`；`laneTop` 初值 54，下一道 `+= laneRows*80` |
| zone gap | `32`；`backlogX=172`；backlog 节点 `x=180`；`timeX0=172`（无 backlog）/`400`（有） |
| 画布宽 | 有轴：`timeX0 + plotWidth + 180 + 12`；无轴：`380`；最小 plotWidth `320` |
| 画布高 | 末泳道 `y + height + 12`；单 timed 节点 `54+64+12=130` |
| 空计划 | `24 × 24` |
| 边 | width 2；done `state-business-primary` 实线；undone `label-secondary` `6 4` 虚线；focus-off `opacity .2`（width 2）；focus-on `width 2.5`；均 `stroke-opacity 1`、`opacity 1`（除 off）；transition 160ms |
| 箭头 | marker 8×8，`refX=8 refY=4`，`markerWidth=8 markerHeight=8`，`userSpaceOnUse`，两枚（`-done`/`-undone`）同色 CSS |
| 路由 | 源 stub 8、目标 stub 24、tip gap 8、圆角 8、rail +72、自由走廊（`[156,width−4]` 的卡片空隙中点 + 156 + width−4） |
| 压缩 | 阈值 `>10_800_000`ms（3h）、带宽 `96px`、刻度禁入 `16px`、`items` 见 §5.4 类型 |
| 刻度 | `HH:mm`，title `YYYY-MM-DD HH:mm`；2–10 个、`start/center/end` 对齐；被 gap 带 ±16px 剔除 |
| 空档文案 | `⋯ 间隔 3 小时` / `⋯ 间隔 3 小时 5 分钟` / `⋯ 间隔 1 天 2 小时`；title `已压缩的时间空档：<from> → <to>，间隔 <dur>` |
| 空档带样式 | 高 32、左右 `1px dashed var(--dsw-alias-border-l2)`、背景 `var(--dsw-alias-bg-layer-2)`、文本 `label-secondary`、`font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)` weight 500、padding `0 4px`、ellipsis、pointer-events auto（仅 title） |
| 文本对比 | 正文 ≥ 4.5:1（`label-secondary` on `bg-layer-1`；不足则统一升 `label-primary`）；图形 ≥ 3:1（§4.3 待实测） |
| 复用的既有 token | 业务色 `--dsw-alias-state-business-primary`；`--dsw-alias-label-primary/secondary/tertiary`；`--dsw-alias-border-l1/l2/l3`；`--dsw-alias-bg-layer-1/2`；`--dsw-alias-state-warn/danger-primary`；`--dsw-font-xxxs-11`。**不新增 `--dsw-*` 定义、不写 `font-size: var(--dsw-font…)`** |
| 320px 取舍 | 省的是留白，不是信息：节点/泳道/固定区/轴/边全部按上表不变；不缩放（缩放会让 11px 文字不可读）、不隐藏角色行（任务①要解决的就是归属）；画布 600 高 `overflow:hidden` + 平移/键盘导航；空档带在 96px 内 ellipsis 但 title 完整；节点/重试图例命中区 ≥24px |

---

## 8. 改动文件与拆分建议（执行方照此建卡）

### 8.1 改动文件清单

| 文件 | 改动 |
|---|---|
| `src/client/viewmodel.ts` | 常量（§0）；`flowRoleNameOf`；`flowNodeViewOf` 的 `roleText`/`label`；`flowLayoutOf` 排序+装箱、新常量坐标、`segments`/`gaps` 构建、`flowTickPlan` 避让（或新 `flowTickPlanWithGaps`，保留旧签名兼容）；`flowXOfTime`、`flowGapDurationLabel`；`flowEdgePointsOf` 新签名/新路由；`FlowAxisView` 类型；`FlowTimeSegment`/`FlowGapView` 类型 |
| `src/client/views/FlowCanvas.tsx` | 节点第三行 `data-flow-line="role"` + `data-flow-node-role`；`<defs>` 双 marker + `markerEnd` 状态；`data-flow-edge` 不变钩子；axis 内 `gaps.map`（`data-flow-gap` 等）；canvas `aria-label` 追加空档数；给 viewport 加 `isolation:isolate`（或纯 CSS）；**不改** DOM 顶层顺序、不改平移/缩放/重置逻辑 |
| `src/client/styles.ts` | 节点 `gap/padding/title 高`；role 规则；edges/arrow z-index 与 §4.3 样式；lane/axis/backlog 的 z-index；viewport isolation；gap 规则；删旧 `[data-flow-arrow]` 单色 |
| `test/r70-flow-timeline.test.ts` | ①–⑩ 按 §5.6 更新（仅期望/注释，不新增大量用例） |
| `test/r52-flow-clarity.test.ts` | 边路由 r70②/③ 重写；r52⑤ 线宽/opacity 期望更新；§4.6 |
| `test/r16-flow-canvas.test.ts` | `:535-588` 旧路由重写；`:659` 角色正向；`:590-614` label 加角色；新增 `data-flow-arrow` 双 marker/`data-flow-gap` 源码钩子断言 |
| `test/r16-styles.test.ts` | `:255-289` 节点几何新值；`:449` 角色选择器正向；新增 role/gap/z-index/arrow 规则断言 |
| `test/client-ui.test.ts` | `:1189` 角色选择器正向 |
| `test/viewmodel.test.ts` | `:1291`/`:1322` 旧通道断言重写；`flowNodeViewOf` 加角色断言；`flowXOfTime`/gap 纯函数用例（或放新文件） |
| `test/r71-flow-timeline-fix.test.ts`（新） | §5.7 矩阵：排序/装箱/新路由/不穿卡/marker/层序/压缩阈值/分段/xOfTime/刻度避让/文案/确定性/兼容 |
| 其他含 `148/156/352/356` 旧 backlog 字面量的测试 | `grep -rn "148\|156\|352\|356" test/` 逐个迁移（QA 执行前核对） |

### 8.2 拆分建议（3 张任务卡 + QA，各自验收）

**卡 A：布局引擎（`src/client/viewmodel.ts`）**——1 个文件。

- 内容：常量、类型（`FlowTimeSegment`/`FlowGapView`/`FlowAxisView` 字段）；`flowRoleNameOf`；`flowNodeViewOf` 的 `roleText`/`label`；`flowLayoutOf` 的排序+贪心装箱+新常量坐标+`segments/gaps`；`flowTickPlan` 避让（或新函数）；`flowXOfTime`、`flowGapDurationLabel`；`flowEdgePointsOf` 新路由（同文件）。
- 依赖：无（可先落常量与类型，渲染卡并行读类型）。
- 验收（定向）：`pnpm typecheck`；`node --test test/viewmodel.test.ts test/r70-flow-timeline.test.ts`（迁移后绿）；`node --test test/r71-flow-timeline-fix.test.ts` 的布局/压缩组绿。回执写实际退出码与 pass/fail 计数。
- 建议任务卡标题带 `path:line`，如 `src/client/viewmodel.ts:3224 时间线分段/刻度避让、:3278 边路由、:3388 排序装箱与 segments/gaps、:2915 roleText/label`。

**卡 B：画布渲染（`src/client/views/FlowCanvas.tsx` + `src/client/styles.ts`）**——2 个文件，依赖卡 A 的类型/字段。

- 内容：节点第三行；双 marker+markerEnd；`data-flow-gap` 渲染与 aria 追加；CSS（节点几何、role、z-index/isolation、edges 样式、gap 规则、删旧单色 arrow）。
- 验收：`pnpm typecheck`；`node --test test/r16-flow-canvas.test.ts test/r16-styles.test.ts test/client-ui.test.ts test/r52-flow-clarity.test.ts`（迁移后绿）；**真机/无头浏览器主路径一次**：打开任务流转画布，截图确认（a）节点内可见角色名且截断有 title（b）乱序开始时间任务同行不锯齿且最小间隙 32（c）箭头完整伸出且 done/undone 同色、箭头没有被卡片遮住（d）长空档显示 `⋯ 间隔 3 小时` 且左右任务同屏。回执写「改了哪个挂载面（`TasksTab.tsx:272` / `HistoryTab.tsx:61` / `LibraryPage.tsx:604`）+ 实际看到什么 + 未验项」。
- 若一个卡 >40 步：拆成 B1（FlowCanvas.tsx）与 B2（styles.ts），B1 依赖 A、B2 依赖 B1 或并行（写域互斥）。

**卡 C：QA 测试与旧断言迁移（`test/**`）**——依赖 A、B。

- 内容：§5.6、§4.6、§2.5 的旧断言迁移 + `test/r71-flow-timeline-fix.test.ts` 新矩阵 + 真机一次走查记录。
- 验收：`pnpm typecheck`；定向 `node --test test/r70-flow-timeline.test.ts test/r52-flow-clarity.test.ts test/r16-flow-canvas.test.ts test/r16-styles.test.ts test/client-ui.test.ts test/viewmodel.test.ts test/r71-flow-timeline-fix.test.ts`；收尾**一次** `pnpm test`（记 `# pass/# fail` 总数与退出码）；`pnpm build` 不在本设计验收范围（任务只改文档；实现卡收尾由队长决定是否跑全量门禁）。

### 8.3 每步验收（命令可直接执行，均需实际跑并贴退出码）

1. 文档验收（本任务，立即执行，见下）。
2. 卡 A 后：`pnpm typecheck` + `node --test test/viewmodel.test.ts test/r70-flow-timeline.test.ts test/r71-flow-timeline-fix.test.ts 2>&1 | tail -20`。
3. 卡 B 后：`node --test test/r16-flow-canvas.test.ts test/r16-styles.test.ts test/client-ui.test.ts 2>&1 | tail -20` + 真机主路径 4 项。
4. 卡 C 后：定向 7 文件 + 全量 `pnpm test` 一次 + `git status --porcelain` 仅含预期文件。

---

## 9. 交付前自检

- [ ] 四问题各有一节：根因（带 `path:line`）+ 规则/常量/伪码 + 旧断言迁移 + 新测试。
- [ ] 每个值都可直接采用：节点 180×64/padding/gap/行高/角色行坐标；z-index 0/1/2/3；边 width 2/2.5、opacity 1/.2；stub 8/24、gap 8、rail +72、圆角 8；阈值 3h、带宽 96、禁入 16；无「合适即可」。
- [ ] 每个控件在 §6 状态矩阵有行：节点、空态、画布、gap、重置/重试；禁用态明确写「无」。
- [ ] `data-flow-node-role`、`压缩`、`箭头`、`z-index` 四个关键词均出现在有意义的设计段（不是只出现在自检清单/验收命令里）。
- [ ] 对比度：文本 ≥4.5、图形 ≥3，已写实测方法；**未实测前不标通过**（QA 在实现卡 B/C 回执补）。
- [ ] 破坏性操作：本组无；既有画布「重置」只复位视图，无数据影响。
- [ ] 320px：不缩放/不裁角色行/命中区 ≥24px/平移可用（§0 末、§7 表）。
- [ ] 确定性：同一输入 `flowLayoutOf` 深等（r70 ⑥ + 新矩阵），无 `Date.now()`/随机/对象 key 序依赖。
- [ ] 不改代码/测试：本任务只落盘本文件；`git status` 仅本文件新增。

### 9.1 本任务验收命令与预期

```bash
test -s docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/06-flow-timeline-fix-design.md \
 && grep -q 'data-flow-node-role' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/06-flow-timeline-fix-design.md \
 && grep -q '压缩' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/06-flow-timeline-fix-design.md \
 && grep -q '箭头' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/06-flow-timeline-fix-design.md \
 && grep -q 'z-index' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/06-flow-timeline-fix-design.md
# 预期：退出码 0
```

---

## 10. 风险与未决（交给队长/实现方）

1. **对比度实测依赖宿主 token 的真实色值**（`state-business-primary`、`label-secondary`、`bg-layer-1`）；本文件只给出语义色与 fallback 规则（不足则升 `label-primary`/加宽虚线到 3），QA 必须在真机 `getComputedStyle` 实测一次并写进回执。
2. **`FLOW_ZONE_GAP` 8→32 会改所有含 backlog 的画布宽度**（+24px 每个区）与 `timeX0`（+24/48）；除 r70/r52/r16/viewmodel 已列断言外，实现前 QA 先 `grep -rn "148\|156\|352\|356" test/ src/` 核对全部硬编码；已确认 r70 ④⑦ 有，r70 ③⑧ 注释有。
3. **`flowEdgePointsOf` 签名可能变**（需传全部节点与 lane y 以找自由走廊）；`test/viewmodel.test.ts:772` 直接 import 的常量/函数若在外部被引用，保留兼容签名或仅导出新 helper（`flowCorridorOf`）供测试。实现卡 A 设计时确认 `viewmodel.ts` 内除 `flowLayoutOf` 外的调用点（`grep -n "flowEdgePointsOf" src/`），其他地方仅测试。
4. **`flowTickPlan` 返回类型若加 `gaps` 字段会破坏现有深等断言**（`test/r70-flow-timeline.test.ts:281-331` 可能 deepEqual 整个 plan）；优先做「新函数 `flowTickPlanWithGaps(t0,t1,segments)` 返回 `{stepMs, ats}`，旧 `flowTickPlan(t0,t1)` 保留且对无 gap 域逐位一致」，`flowLayoutOf` 内部调新函数；避免无谓改旧断言。
5. **压缩后 `xOfTime` 的 gap 段线性**仅对边界有意义；若 QA 未来加 at 落在 gap 中的采样，预期 `x` 是段内线性（§5.4 伪码），不是时间真值。
6. **并列/重复时间**：同 start 不同 end 时排序键 `(start,end,planIndex)` 使短任务先；行号可能随 end 改变，但同为确定值、非计划序——旧 r52 r70① 为同起同止所以不受影响；若实现者希望「同 start 保计划序」可改成 `(start, planIndex)` 两键，但会与「行长任务优先」的常规甘特习惯略有出入——本规格采用三键（先短后长在同样起点下少浪费行）。
