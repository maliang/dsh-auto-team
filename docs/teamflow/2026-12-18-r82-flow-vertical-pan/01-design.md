# r82 流程图：角色泳道纵向单列流转 + 画布拖拽平移 UI/UX 设计规格（按用户截图更正）

- 任务夹：`docs/teamflow/2026-12-18-r82-flow-vertical-pan/`
- 基线：r81（v0.3.7，`docs/teamflow/2026-12-17-r81-flow-parallel-lanes/01-design.md`）
- 需求更正（2026-12-18 10:03，用户截图）：**流程图按角色分列（角色泳道）**——同一角色（如截图里「01 DevOps 工程师 新建 deploy/res…」「02 DevOps 工程师 版本 bump 与发…」「03 DevOps 工程师 deploy/install.sh…」）的全部任务进**同一列**，列内恒定单列、自上而下按时间（无时间按计划序）排列；不再按依赖链路 / 根 / 分叉 / 波次拆成多列。用户原话：「如上图所示，同一个角色一段时间内的连续任务应该一列就行」。截图对应 run `run-mxsc6hy5-mqz`：`r1`、`m1` 是 DevOps 根任务，`r1→a1/u2` 分叉使 `a1` 又另开链路，导致 DevOps 被拆三列——r82 必须让 `r1/m1/a1` 同列。
- 范围：`src/client/viewmodel.ts`（`flowLayoutOf` + 纯函数/常量）、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts`、测试、文档。**host、`src/shared/**`、`FlowView`/`FlowLayout` 字段、`FlowCanvas` props、挂载面 `HistoryTab.tsx`/`TasksTab.tsx`/`LibraryPage.tsx` 全部零改动。**
- 一句话：每一列 = 一个角色（角色泳道）；所有同角色任务进同一列，列内一卡一行、按时间从上到下；列与列横向并排，列序 = 角色首次出现顺序；跨角色依赖连线画在列间；画布固定最大高度、可拖拽平移（替代原生滚动），支持复位与键盘。

---

## 1. 信息层级（每块只回答一个问题）

| 区域 | 只回答的问题 | 不重复承载 |
|---|---|---|
| 工具栏 `[data-flow-toolbar]`（新增，仅可平移时渲染） | 「这张图能不能拖、怎么回到起点」 | 不重复角色/任务信息 |
| 画布 `[data-flow-canvas]` | 「同一时刻能看到流程图的哪一块」 | 不展示状态文案 |
| 视口 `[data-flow-viewport]`（内容层） | 「角色列、卡、线在坐标系里的位置」 | 不承载交互语义 |
| 角色列头 `[data-flow-stage-head]` | 「这是哪个角色、共几个任务」 | 不显示平移信息 |
| 任务卡 `[data-flow-node]`（原生 button） | 「这个任务是谁、什么状态」 | 不解释图例 |
| 图例 `[data-flow-legend]` | 「同角色一列 / 实线 / 虚线是什么意思」 | 不承载平移说明（平移说明在工具栏 + 画布 aria） |

主次仍由既有三层区分：列头名称 `600 13px/20px`、卡标题 `13px/20px`、元信息 `12px/18px`；r82 不新增字号层级。

---

## 2. 角色泳道布局（`flowLayoutOf`，唯一定义点 `src/client/viewmodel.ts:3157`）

### 2.1 常量（`src/client/viewmodel.ts:2883-2905` 一带）

| 常量 | 值 | 状态 |
|---|---|---|
| `FLOW_PADDING` | `12` | 保留 |
| `FLOW_MIN_WIDTH` | `240` | 保留 |
| `FLOW_LANE_MIN_WIDTH` | `240` | 保留（并排列最小宽） |
| `FLOW_LANE_GAP` | `28` | 保留（并排列间距 / 跨列连线走廊） |
| `FLOW_LANE_ROW_GAP` | `28` | 保留（列内行间距 / 反向边走廊） |
| `FLOW_CARD_HEIGHT` | `56` | 保留 |
| `FLOW_STAGE_HEAD_HEIGHT` | `36` | 保留 |
| `FLOW_STAGE_HEAD_GAP` | `8` | 保留 |
| `FLOW_ARROW_SIZE` | `8` | 保留 |
| `FLOW_ROLE_FALLBACK` | `'角色未记录'` | 保留 |
| `FLOW_CARD_MIN_WIDTH` | `240` | **保留导出值，但 `flowLayoutOf` 不再引用**（列内恒定单列，列数不随宽变）；删除会破坏既有导入，本迭代不删 |
| `FLOW_CARD_GAP` | `6` | **保留导出值，但 `flowLayoutOf` 不再引用**（无同列多卡并排即无列间距） |
| `FLOW_DRAG_THRESHOLD`（新，导出） | `4` | 拖动进入阈值（累计位移 px） |
| `FLOW_KEY_STEP`（新，导出） | `24` | 键盘方向键单步（px） |
| 最大视口高度 | — | **不建 TS 常量**；`480px` 只写在 `styles.ts` 的 `max-height`（单一 owner） |

### 2.2 角色列（角色泳道）定义与列序

**角色键 `roleKeyOf(node)`（同角色判定的唯一依据）**

```
id   = (node.roleId ?? '').trim()
name = (node.roleName ?? '').trim()
roleKeyOf(node) = id !== '' ? id : (name !== '' ? name : FLOW_ROLE_FALLBACK)
```

- 同一 `roleKey` 的所有任务 → **同一个角色列**；与依赖边、根/子、分叉、汇合、时间波次、计划位置**全部无关**。
- 显示名 `name = flowRoleNameOf(列首卡.node)`（既有函数 `:2966`：`roleName.trim() || roleId.trim() || '角色未记录'`）；同一 `roleId` 下若 `roleName` 不一致，取列内排序第一张卡的 `flowRoleNameOf`（确定性）。
- 列头 `icon = flowStageIconOf(列首卡 roleId(trim, 空则 undefined), roleKey)`（既有函数）；`stage.roleId` 仅当列首卡 `roleId.trim()` 非空时写入（值为 trim 后 roleId）；`laneRoles = [name]`（单元素，保留字段）。
- 跨列连线 `kind='cross'` 指跨角色列；同列连线 `kind='same'` 指同角色列。列头不再表达「链路」，只表达「角色 + 任务数」。

**列序（角色首次出现顺序）与列内顺序**

1. 先对全部任务做既有时间排序 `sorted`（`src/client/viewmodel.ts:3208-3223` 的 `byTime`，不改）：
   - 有 `startAt`（有限数字）的任务排在无 `startAt` 的任务之前；
   - 都有 `startAt`：先 `startAt` 升序，再 `endAt` 升序（`flowEndOf`，沿用），再 `planIndex` 升序；
   - 无 `startAt`：`planIndex` 升序。
2. 按 `sorted` 顺序遍历任务：`roleKeyOf` 首次出现时在末尾新建一列，之后同 `roleKey` 的任务依次追加到该列。→ **列序 = 角色在时间序（无时间任务仅在末尾参与）中的首次出现顺序**；**列内顺序 = 该过滤后的时间序**（自上而下）。
3. 结果：每个角色恰一列、每任务恰出现一次；`stages.length = L = 不同 roleKey 数`（`1 ≤ L ≤ 任务数`）。**分叉不再新开列、根任务不再各占一列、diamond 不再移动卡片归属、波次不再参与分组。**

示例（截图场景，见 §9.1 R82-02）：`r1(roleId=devops, 时间 1000)`、`m1(devops, 2000)`、`a1(devops, 3000)`、`u2(qa, 4000)`，依赖 `r1→a1`、`r1→u2`：
- `sorted = [r1, m1, a1, u2]` → 列序 `[devops, qa]`；
- 列 0（DevOps）：`nodes = [r1, m1, a1]`，三卡 `x = 12`（W=320、L=2 时 `laneW=240`），`y = [56, 140, 224]`；
- 列 1（QA）：`nodes = [u2]`，`x = 280`，`y = [56]`；
- 连线：`r1→a1` 同列竖直；`r1→u2` 跨列走列间走廊（§2.5）。

### 2.3 列内单列几何（每列恒定单列）

沿用 r81 的 `W = flowLayoutWidthOf(width)`、`C = W − 2×FLOW_PADDING = W − 24`、`L = stages.length`（角色列数）、`n = 该列任务数（≥1）`、`round2(v) = Math.round(v*100)/100`。

对**每个角色列**（`flowLayoutOf` 不再按 `FLOW_CARD_MIN_WIDTH` 算 `cols`）：

- `cols = 1`（恒为 1，所有宽度/所有 L）
- `rows = n`（恒等于该列任务数，≥1）
- `cardW = laneW`（卡宽 = 列宽，整列占满）
- 列内第 `i` 张卡（`i = 0..n−1`，即 `stage.nodes` 顺序）：
  - `row = i`、`col = 0`
  - `card.x = round2(lane.x)`（同列所有卡 `x` 完全相同，`col` 恒 0）
  - `card.y = round2(lane.y + FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + i × (FLOW_CARD_HEIGHT + FLOW_LANE_ROW_GAP))` = `round2(12 + 36 + 8 + i × 84)` = `56 + 84×i`（`lane.y=12` 时）
  - `card.width = cardW = laneW`；`card.height = 56`
  - `card.stageKey / stageIndex` 指向所属角色列；`row` 严格递增，`y` 严格递增（每卡 +84）
- 列高：`H = FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + n × FLOW_CARD_HEIGHT + (n − 1) × FLOW_LANE_ROW_GAP` = `44 + 56n + 28(n−1)` = `16 + 84n`
- 整图高：`layout.height = round2(FLOW_PADDING + max_l(H_l) + FLOW_PADDING)` = `24 + max_l(16 + 84×n_l)` = `40 + 84×maxN`（`maxN` = 最多任务那个角色列的卡数）
- 节点展平顺序：`layout.nodes = stages.flatMap(s => s.nodes)`（角色列从左到右、列内自上而下），Tab 顺序 = 此顺序；`stage.nodes` 与 `layout.nodes` 顺序一致。

**单列取值表（`lane.y = 12`，`x` 由 §2.4 给出）**

| 角色列卡数 n | `cols` | `rows` | 卡顶 y 序列 | 列高 `H` | 单列整图高 `layout.height` |
|---|---|---|---|---|---|
| 1 | 1 | 1 | `[56]` | `100` | `124` |
| 2 | 1 | 2 | `[56, 140]` | `184` | `208` |
| 3 | 1 | 3 | `[56, 140, 224]` | `268` | `292` |
| 4 | 1 | 4 | `[56, 140, 224, 308]` | `352` | `376` |
| 6 | 1 | 6 | `[56 … 476]`（末卡顶 476、底 532） | `520` | `544` |
| 10 | 1 | 10 | `[56 … 812]` | `856` | `880` |

（末卡底 = `56 + 84(n−1) + 56 = 28 + 84n` = `lane.y + H` = `12 + (16+84n)`，贴边对齐。）

### 2.4 宽度、并排与放不下（规则沿用 r81 §3.2）

- `L` = **角色列数**（`stages.length`，不再由依赖链路决定）。
- `L = 1`：`laneW = C`，`x = 12`，`layout.width = W`。
- `L ≥ 2`：
  - `minTotal = L×240 + (L−1)×28`
  - `C ≥ minTotal`（放得下）：`laneWExact = (C − (L−1)×28)/L`，`laneW = round2(laneWExact)`，`x_j = round2(12 + j×(laneWExact + 28))`，`layout.width = W`（末列右缘 = `W−12`）。
  - `C < minTotal`（放不下）：**不退化为竖排、不缩列**；`laneW = 240`，`x_j = round2(12 + j×268)`，`layout.width = 24 + L×240 + (L−1)×28 = 268L − 4`；宽度不变，超出视口的部分由**拖拽平移**看到（不再用 `overflow-x:auto` 原生滚动，见 §3）。
- 所有角色列顶对齐 `lane.y = 12`、`lane.headWidth = laneW`、`lane.headHeight = 36`；各列宽度相等（同一公式，L=1 例外为 C）。各列高度可不同（随各自 n），`layout.height` 取最长列。
- 并排阈值表（`C = W−24`）：

| L（角色列数） | 并排最小 W | 恰好放下 `laneW` | 放不下时 `layout.width` | 放不下时 `x` |
|---|---|---|---|---|
| 1 | 任意（W≥240） | `W−24` | — | `[12]` |
| 2 | `24+2×240+28 = 532` | `240` | `532` | `[12, 280]` |
| 3 | `24+3×240+56 = 800` | `240` | `800` | `[12, 280, 548]` |
| 4 | `24+4×240+84 = 1068` | `240` | `1068` | `[12, 280, 548, 816]` |
| L | `24+240L+28(L−1)` | `240` | `268L−4` | `12+268j` |

示例（逐值复核，`n=3` 指该列 3 张卡）：

| 输入 W | L（角色列数） | `laneW` | `x` | `cols/rows` | `cardW` | `layout.width` / `layout.height` |
|---|---|---|---|---|---|---|
| NaN / 0 / 100 / 240 | 1 | 216 | `[12]` | 1 / 3 | 216 | 240 / 292 |
| 296 | 1 | 272 | `[12]` | 1 / 3 | 272 | 296 / 292 |
| 320 | 1 | 296 | `[12]` | 1 / 3 | 296 | 320 / 292 |
| 509 | 1 | 485 | `[12]` | 1 / 3 | 485 | 509 / 292 |
| 510 | 1 | 486 | `[12]` | 1 / 3 | 486 | 510 / 292（**不再 cols=2**） |
| 760 | 1 | 736 | `[12]` | 1 / 3 | 736 | 760 / 292（**不再 cols=3**） |
| 532 | 2 | 240 | `[12, 280]` | 1 / 3 | 240 | 532 / 292 |
| 560 | 2 | 254 | `[12, 294]` | 1 / 3 | 254 | 560 / 292 |
| 800 | 3 | 240 | `[12, 280, 548]` | 1 / 3 | 240 | 800 / 292 |
| 1000 | 3 | 306.67 | `[12, 346.67, 681.33]` | 1 / 3 | 306.67 | 1000 / 292 |
| 320 | 2 | 240 | `[12, 280]` | 1 / 3 | 240 | 532 / 292（横向放不下） |
| 320 | 3 | 240 | `[12, 280, 548]` | 1 / 3 | 240 | 800 / 292 |
| 1000 | 4 | 240 | `[12, 280, 548, 816]` | 1 / 3 | 240 | 1068 / 292 |

> 宽屏不再把同一角色的多卡并排（W=1000、L=1、n=3 时 `cardW=976`，三张卡 y=56/140/224）；空计划仍返回 `{ width: W, height: 0, nodes: [], stages: [], stageLinks: [] }`。

### 2.5 连线几何（`FlowStageLinkView`，全部 `round2`，键/顺序/`upstreamDone` 沿用 r81）

记 `s = cardsById.get(edge.from)`、`t = cardsById.get(edge.to)`；`fromIndex = s.stageIndex`（源角色列序号）、`toIndex = t.stageIndex`（目标角色列序号）；`kind = fromIndex === toIndex ? 'same' : 'cross'`。连线仍**每条有效边一条**（有效边过滤：两端存在、`from !== to`、同 `(from,to)` 保留首条；顺序=有效边首现顺序），与时间排序/角色归列互不影响；依赖边与时间共同决定箭头指向（同列内向上/向下、跨列向左/向右）。

**同角色列 `kind='same'`（竖直线段，卡缘中点）**

- `cx = round2(s.x + s.width / 2)`（= `t.x + t.width/2`）
- 向下（`t.y > s.y`，正常方向）：起点 = 源卡**底缘中点** `(cx, round2(s.y + 56))`，终点 = 目标卡**顶缘中点** `(cx, round2(t.y))` →
  `d = "M cx sy L cx ty"`
- 向上（`t.y < s.y`，反向/无时间或子任务早于父任务）：起点 = 源卡**顶缘中点** `(cx, round2(s.y))`，终点 = 目标卡**底缘中点** `(cx, round2(t.y + 56))` →
  `d = "M cx sy L cx ty"`（箭头落在目标卡底缘）
- 单列下两张不同卡不可能同一 `y`（`row` 唯一），r81 的「同一行绕行缝折线」分支在合法布局中**不再产生**；保留为防御分支（`t.y === s.y` 时：`sy = s.y+56`，`midY = round2(sy + 14)`，`M cx sy V midY H cx V t.y+56`，退化为同一竖线路径），不得因它改变正常路径的直线形式。**正常路径不出现 `H`/`V`。**

**跨角色列 `kind='cross'`（走 28px 列间隙中线，卡侧缘中点）**

- 侧缘中点 y：`sy = round2(s.y + 56/2) = round2(s.y + 28)`；`ty = round2(t.y + 28)`（取卡高一半）
- 向右（`toIndex > fromIndex`）：
  - `sx = round2(s.x + s.width)`（源卡右缘）
  - `tx = round2(t.x)`（目标卡左缘）
  - `gx = round2(stages[fromIndex].x + stages[fromIndex].width + FLOW_LANE_GAP/2)`（源列右缘 +14）
  - `d = "M sx sy H gx V ty H tx"`
- 向左（`toIndex < fromIndex`）：
  - `sx = round2(s.x)`（源卡左缘）、`tx = round2(t.x + t.width)`（目标卡右缘）
  - `gx = round2(stages[fromIndex].x − FLOW_LANE_GAP/2)`（源列左缘 −14）
  - `d = "M sx sy H gx V ty H tx"`
- 跨多列（如列 0→列 2，中间隔一个角色列）沿用同一公式：`H gx V ty H tx` 的水平段可能从中间列卡片背后穿过；卡片 `z-index:3` 在连线 `z-index:2` 之上（既有层级），不穿卡面、箭头仍在目标卡缘可见（见 §10 风险）。
- 逐值示例（W=320，L=2，`x=[12,280]`、`laneW=240`，列 0 源卡 y=56、列 1 目标卡 y=140）：向右 `M 252 84 H 266 V 168 H 280`；向左（列 1→列 0，源卡 y=56、目标卡 y=140）`M 280 84 H 266 V 168 H 252`。
- 逐值示例（W=1000，L=3，`x=[12,346.67,681.33]`、`laneW=306.67`；列 0 源卡 y=56、列 2 目标卡 y=140；反向取列 2 源卡 y=56、列 0 目标卡 y=140）：
  - 列0→列2：`M 318.67 84 H 332.67 V 168 H 681.33`
  - 列2→列0：`M 681.33 84 H 667.33 V 168 H 318.67`
- 同列示例（W=320，L=1，`laneW=296`，`cx=160`，r1 y=56 → m1 y=140）：`M 160 112 L 160 140`。

**保留不变**：`key = "${from}->${to}"`、顺序 = 有效边首现顺序、`kind/fromTask/toTask/fromIndex/toIndex`、`upstreamDone = edge.upstreamDone !== false`；`fromIndex/toIndex` 为角色列序号（= `stage.index`）。

### 2.6 退化、无 edges、无时间、无 role、取消/跳过

- **`edges` 缺失 / `undefined` / 非数组 / `[]` / 过滤后有效边为 0**：分组本来就是按角色，所以与有边时的**角色列、列序、列内顺序、坐标、高度完全一致**；仅 `stageLinks = []`；不抛错、不改 `flow`；缺 `edges` 与 `edges: []` 输出深度相等。
- **无时间**：所有任务无 `startAt` → 按 `planIndex` 排序 → 列序 = 角色按计划序首次出现、列内按计划序；不产生 NaN、不读时钟。
- **部分无时间**：有时间的任务在前（时间序），无时间的按 `planIndex` 排在最后的角色/列内末尾；若某角色只有无时间任务且该角色键在已有时间任务中未出现，该列在末尾按计划序首次出现排。
- **无 roleId/无 roleName/空串/纯空白**：`roleKeyOf` 回退顺序 `roleId.trim()` → `roleName.trim()` → `'角色未记录'`（fallback 列）；不丢卡；`name` 用 `flowRoleNameOf`（roleName 优先用于展示），`key = lane:i:角色未记录`（fallback 时）。
- **`cancelled/skipped/done`**：仍保留在所属角色列中，计入 `count`；`allDone` 仅整列全部 `done` 为 true；取消不改变列归属/顺序。
- **同一 roleId 但 roleName 不一致**：仍是一列（key 用 roleId）；列名取列内排序第一张卡的 `flowRoleNameOf`。
- **环 / diamond / 多父**：不参与分组，不会造成死循环或重复卡；环只体现为连线（可能向上）。
- **closeRun 只读**：布局与平移不变（平移是阅读行为，不属写操作）。

### 2.7 契约（不改字段，只改值语义）

- `FlowView`（`src/shared/types.ts`）：**零改动**。
- `FlowLayout`（`src/client/viewmodel.ts:3094`）：字段 `width/height/nodes/stages/stageLinks` **不变**；空布局对象形状不变。
- `FlowStageView`（`:3045`）：字段**不变**；值语义：一条 stage = 一个角色列；`key = lane:${columnIndex}:${roleKey}`、`index = laneIndex = columnIndex`、`displayIndex = pad2(i+1)`、`name = 角色显示名`、`laneRoles = [name]`、`icon = flowStageIconOf(roleId, roleKey)`、`roleId`（仅当列首卡 roleId 非空）、`cols = 1`、`rows = n`、`count = n`、`allDone` 按整列、`x/y/width/height/headWidth/headHeight/node` 按 §2.2–§2.4。
- `FlowStageLinkView`（`:3072`）：字段**不变**；`kind`：`same`=同角色列、`cross`=跨角色列；`fromIndex/toIndex` = 源/目标角色列序号；`d` 按 §2.5。
- `FlowCardView`（`:3027`）：字段**不变**；`row=i, col=0, x=lane.x, y=56+84i, width=laneW, height=56`。
- 删除：**无**（不删任何字段/导出常量）。新增：`FlowPan` 接口、`FLOW_DRAG_THRESHOLD`、`FLOW_KEY_STEP`、4 个纯函数（§3.3）。
- **被本需求取代的 r81 语义**：`lane` 不再等于「依赖链路」——不再做「按父/子归属分链路」「分叉新开链路」「同角色跨链路分列不合块」「无有效边才按角色分泳道」；改为「角色列」，同角色永远同列。`FlowStageView` 字段名保留以缩小改动面（`stage` 语义 = 角色列）。

---

## 3. 画布拖拽平移交互（需求不变）

### 3.1 结构（`FlowCanvas.tsx`，非空分支）

```
<section data-region="task-flow" aria-label="角色流程">
  <div data-flow-toolbar>                         ← 仅 canPan 时渲染
    <span data-flow-pan-hint>拖动平移</span>
    <button type="button" data-flow-reset disabled={!panned}>复位视图</button>
  </div>
  <div data-flow-canvas
       role="group" tabIndex={canPan ? 0 : -1}
       data-can-pan={canPan ? 'true' : 'false'}
       data-dragging={dragging ? 'true' : 'false'}
       data-resetting={resetting ? 'true' : 'false'}
       aria-label={canvasLabel + (canPan ? '；可拖动平移，方向键移动，Home 键复位' : '')}
       ref={canvasRef}>
    <div data-flow-viewport ref={viewportRef} style={{ width: layout.width, height: layout.height }}>
      …既有 svg[data-flow-edges] + 角色列/卡（DOM 结构、data-* 钩子不变）…
    </div>
  </div>
  …既有图例（文案按 §5 更新）…
</section>
```

- 空态分支不变：只渲染 `<p data-flow-empty>`（文案按 §5），无工具栏/画布/图例。
- 工具栏在文档流中位于画布上方；画布宽度仍 `width:100%`、`box-sizing:border-box`，量到宽度 `Wm = canvas.clientWidth`（不含 2px 边框）作为 `flowLayoutOf(flow, Wm)` 的入参（沿用现有量测）。
- `[data-flow-viewport]` 的 `style` prop **只放 `width`/`height`**；`transform` 由 ref 命令式写入（见 §3.4），React 不声明 `transform`，避免 `setDragging` 重渲染把它覆盖回 0。

### 3.2 状态与坐标系

- `pan = { x, y }`（px，CSS 像素与布局同坐标系，无缩放）：`x ∈ [−maxX, 0]`、`y ∈ [−maxY, 0]`。`0` = 内容与视口左上角对齐；负值 = 内容向左/上移、露出右侧/下侧。
- `maxX = max(0, layout.width − viewW)`；`maxY = max(0, layout.height − viewH)`；`viewW = canvas.clientWidth`、`viewH = canvas.clientHeight`（实测，含 `max-height:480px` 的裁切与 2px 边框后内高最大 478；不读常量硬算）。未完成首帧量测（`viewW/viewH === 0`）时取 `{maxX:0, maxY:0}`、`canPan=false`，不渲染工具栏。
- `canPan = maxX > 0 || maxY > 0`；`panned = pan.x !== 0 || pan.y !== 0`。
- 应用：`viewport.style.transform = \`translate3d(${pan.x}px, ${pan.y}px, 0)\``；`[data-flow-stage]`/`[data-flow-node]` 的 `left/top` 保持布局坐标（`card.x − stage.x` 仍恒 0），**不**用 `left/top` 平移。
- 状态归属（唯一 owner = `FlowCanvas`）：
  - `panRef: MutableRefObject<FlowPan>` 已生效 pan（也是拖动起点 base 的读取源）；
  - `dragRef: { pointerId, startX, startY, base: FlowPan, moved: boolean } | null`；
  - `frameRef` / `pendingRef`：rAF 合帧（一帧最多写一次 DOM）；
  - `suppressClickRef: boolean`；`resetTimerRef`；
  - React state：`dragging: boolean`、`panned: boolean`、`resetting: boolean`、`size: { width, height }`（`width>0 ? width : FLOW_DEFAULT_WIDTH` 决定布局宽，初始 `{0,0}`）。
  - `boundsRef` 每次渲染写入 `{ maxX, maxY }`，事件处理器只读 ref，不闭包旧值。
- 尺寸联动：`ResizeObserver` 同时读 `contentRect.width` 与 `contentRect.height`（并保留非正数忽略守卫）；首次 `measure()` 读 `canvas.clientWidth/clientHeight`。

### 3.3 纯函数（`src/client/viewmodel.ts` 导出；`FlowCanvas` 只调用，不内联数学）

```ts
export interface FlowPan { x: number; y: number }
export const FLOW_DRAG_THRESHOLD = 4
export const FLOW_KEY_STEP = 24
export function flowDragMoved(dx: number, dy: number): boolean
export function flowPanMaxOf(contentW: number, contentH: number, viewW: number, viewH: number): { maxX: number; maxY: number }
export function clampFlowPan(pan: FlowPan, maxX: number, maxY: number): FlowPan
export function flowPanByKey(pan: FlowPan, key: string, maxX: number, maxY: number): FlowPan | null
```

| 函数 | 规则（逐值） |
|---|---|
| `flowDragMoved(dx, dy)` | 任一参数非有限数字 → `false`；否则 `Math.hypot(dx, dy) >= FLOW_DRAG_THRESHOLD(4)`。用**从 pointerdown 起的累计位移**，不是单帧位移。例：`(3,0)→false`、`(2,2)→false`（2.828）、`(0,4)→true`、`(3,3)→true`（4.243）、`(−4,0)→true`、`(NaN,4)→false`。 |
| `flowPanMaxOf(cw, ch, vw, vh)` | 每个入参先归一：非有限数字 → `0`；`maxX = Math.max(0, cw − vw)`、`maxY = Math.max(0, ch − vh)`。例：`(532,400,320,480)→{maxX:212,maxY:0}`；`(318,544,318,478)→{maxX:0,maxY:66}`；`(100,100,320,480)→{0,0}`；`(NaN,544,318,478)→{0,66}`。 |
| `clampFlowPan(pan, maxX, maxY)` | `mx = finite(maxX) > 0 ? finite(maxX) : 0`（`my` 同理）；`x' = finite(pan.x)`、`y' = finite(pan.y)`（非有限 → 0）；返回 `{ x: Math.min(0, Math.max(-mx, x')), y: Math.min(0, Math.max(-my, y')) }`。例：`({x:50,y:-500},212,200)→{x:0,y:-200}`；`({x:-300,y:20},212,200)→{x:-212,y:0}`；`({x:-10,y:-10},0,0)→{0,0}`；`({x:NaN,y:Infinity},212,200)→{0,0}`。 |
| `flowPanByKey(pan, key, maxX, maxY)` | `ArrowLeft` → x + 24；`ArrowRight` → x − 24；`ArrowUp` → y + 24；`ArrowDown` → y − 24（视口朝方向键方向移动：`ArrowDown` 露出下方内容 → y 更负）；`Home` / `r` / `R` → `{x:0,y:0}`；其余键 → `null`（调用方不得 `preventDefault`）。返回值一律经 `clampFlowPan`。例：`({x:-100,y:-50},'ArrowRight',212,200)→{x:-124,y:-50}`；`ArrowDown→{x:-100,y:-74}`；`ArrowUp→{x:-100,y:-26}`；`ArrowLeft→{x:-76,y:-50}`；x=0 时 `ArrowLeft→x:0`；x=−212 时 `ArrowRight→x:-212`；`Home→{0,0}`；`'a'→null`。 |

### 3.4 指针拖动（鼠标/触摸/笔同一套 Pointer Events，无 `pointerType` 分支）

| 阶段 | 行为（精确） |
|---|---|
| `pointerdown`（画布，冒泡） | 忽略条件（任一命中即 return，不改变任何状态）：`event.button !== 0`（非主键）、`event.isPrimary === false`（多指）、`dragRef.current !== null`（已在拖）、`!canPan`。否则记 `dragRef = { pointerId, startX: clientX, startY: clientY, base: { ...panRef.current }, moved: false }`；`suppressClickRef.current = false`。**不调用 `preventDefault`、不立即 `setPointerCapture`**（保留卡片原生 mousedown 聚焦与点击）。 |
| `pointermove` | 无活动拖动或 `pointerId` 不等于 `dragRef.pointerId` → return。`dx = clientX − startX`、`dy = clientY − startY`。若 `!moved`：`!flowDragMoved(dx, dy)` 时 return（**未过阈值前不写 transform、不设 dragging、不捕获指针**）；否则 `moved = true`、`setDragging(true)`、`setResetting(false)` 并清 `resetTimerRef`、`try { event.currentTarget.setPointerCapture(pointerId) } catch {}`。随后 `next = clampFlowPan({ x: base.x + dx, y: base.y + dy }, boundsRef.current.maxX, maxY)` → `schedulePaint(next)`。过阈值后按**全量位移**（含阈值内那 4px）1:1 跟随，无「跳 4px」。 |
| `schedulePaint(x,y)` | 写 `pendingRef = {x,y}`；若 `requestAnimationFrame` 不可用则同步 `paint`；否则同一帧已有 `frameRef` 就只更新 pending（rAF 合帧）。`paint(x,y)`：`panRef.current = {x,y}`；`viewport.style.transform = translate3d(...)`；仅当「是否为零」翻转时 `setPanned(x!==0 || y!==0)`。 |
| `pointerup` / `pointercancel` / `lostpointercapture` | 无活动拖动或 `pointerId` 不匹配 → return。清 `dragRef = null`。若 `moved === false`：什么都不做（**正常 click 照常落到任务卡**）。若 `moved === true`：`suppressClickRef.current = true`，并用 `setTimeout(0)` 兜底清为 `false`（`click` 在 `pointerup` 同任务内同步派发，0ms 定时器在其后）；`setDragging(false)`；`try { if (event.currentTarget.hasPointerCapture(pointerId)) event.currentTarget.releasePointerCapture(pointerId) } catch {}`；`setPanned(panRef.current.x !== 0 || panRef.current.y !== 0)`。`pointercancel` 同样进入此分支（保留当前位置、下一 click 仍抑制一次）。 |
| `onClickCapture`（画布 capture 阶段） | `suppressClickRef.current === true` → 置 `false`、`event.preventDefault()`、`event.stopPropagation()`；否则放行。任务卡 `onClick`（`onJump/onSelectTask`）因此只在**未发生拖动**时触发；键盘 Enter/Space 产生的 `click` 前面没有拖动，`suppressClickRef` 为 false，不受影响。 |
| 拖动期间视觉 | `data-dragging="true"` → CSS `cursor: grabbing`、`user-select:none`（画布常态已 `user-select:none`，见 §4）；`data-dragging="false"` 且 `canPan` → `cursor: grab`；不可平移时默认光标。 |
| 触摸/笔 | 同一 handler；`touch-action:none` 在画布上（§4）阻止浏览器原生滚动/缩放手势抢占；`setPointerCapture` 在过阈值后让移出画布仍持续拖动；无双击缩放（画布 `touch-action:none`）。 |

**卡片点击不误触规则（可测的机械保证）**

1. 位移 `< 4` 时 `flowDragMoved === false` → 不设 `suppressClickRef`、不捕获指针 → click 正常到卡。
2. 只有 `dragRef.moved === true` 的 `pointerup` 才写 `suppressClickRef = true`（源码结构断言：该赋值位于 `moved` 分支内）。
3. 抑制严格一次：capture 处理器消费后立即清 false；兜底 0ms 定时器在同步 click 之后清 false，不吞下一次真实点击。
4. `pointerdown` 不 `preventDefault` → 键盘焦点仍由原生行为落在按下的卡片/画布上（不抢焦点、不丢到 body）。

### 3.5 键盘（仅画布自身聚焦时）

- `[data-flow-canvas]` 的 `tabIndex = canPan ? 0 : -1`；`role="group"`。`canPan` 时画布进入 Tab 序（工具栏复位按钮 → 画布 → 卡片按钮）；`canPan=false` 时仍可程序化 `.focus()`（r81 的「聚焦卡片消失 → 焦点回画布」逻辑保留）。
- `onKeyDown`：**仅当 `event.target === event.currentTarget`**（画布自身聚焦）才处理；从卡片按钮冒泡上来的按键一律忽略（不抢卡片 Enter/Space）。`flowPanByKey(panRef.current, event.key, maxX, maxY)` 返回 `null` → return（不 `preventDefault`）；否则 `event.preventDefault()`；若结果 `{0,0}`（Home/r/R）→ `resetPan(true)`；否则 `schedulePaint(next)`。
- 键位表：`ArrowLeft` 视口左移 24（x+24）；`ArrowRight` x−24；`ArrowUp` y+24；`ArrowDown` y−24；`Home` / `r` / `R` → 复位到 `{0,0}`（走复位动效）。到达边界时继续按键值不变、无报错。
- 键盘平移后 `setPanned` 翻转使复位按钮可用；焦点留在画布。

### 3.6 复位（三种入口共享同一 `resetPan(animate=true)`）

| 入口 | 触发条件 | 行为 |
|---|---|---|
| 工具栏按钮 `[data-flow-reset]` | `canPan` 时渲染；`disabled={!panned}`（pan 为零时禁用，按钮仍在 DOM，避免布局跳动）；可点时点击 | `resetPan(true)`；随后 `canvasRef.current?.focus()`，避免按钮变 disabled 后焦点停在禁用控件或落 body |
| 画布双击 `onDoubleClick` | `canPan && panned` 且 `event.target.closest('[data-flow-node]') === null`（双击卡片/连线背景**不**复位，避免与卡片点击冲突）；双击列头等空白区可复位 | `resetPan(true)` |
| 键盘 `Home`/`r`/`R` | 仅画布自身聚焦（§3.5） | `resetPan(true)` |

`resetPan(animate)`：清 rAF（`cancelAnimationFrame` + `frameRef=null`、`pendingRef=null`）；`panRef={x:0,y:0}`、`paint(0,0)`、`setDragging(false)`；`animate` 时 `setResetting(true)`，清旧定时器后 `setTimeout(() => setResetting(false), 180)`（与 CSS 过渡 180ms 同值）；`animate=false` 时直接 `setResetting(false)`。卸载时清 rAF 与定时器。复位后 `panned=false`，复位按钮 disabled，`data-resetting` 180ms 后回 `"false"`（`prefers-reduced-motion` 下过渡被禁用，状态仍按时清除）。

### 3.7 数据刷新 / 尺寸变化

- `layout` 或 `size` 变化后（`useLayoutEffect`）：`bounds = flowPanMaxOf(layout.width, layout.height, size.width, size.height)`；`next = clampFlowPan(panRef.current, bounds.maxX, bounds.maxY)`；若与 `panRef` 不同 → `paint(next)`（并同步 `panned`）。**不因轮询刷新把 pan 重置回 0**（避免轮询/快照刷新导致视图跳动），只做夹紧；内容缩短/变窄时自动回夹到合法范围。
- 角色列顺序/列数随新快照可能变化（新角色首次出现、时间变化）→ 布局重算后 pan 仍按上一条夹紧保持，不重置。
- 组件重挂载（切 run/切页签导致 unmount→mount）时 pan 自然从 `{0,0}` 开始；不持久化到 store/存储。
- `empty` 从有数据变空态再变有数据：按上一条重新量测/夹紧，pan 从 0 开始（空态分支不渲染 canvas，refs 置空）。

### 3.8 非目标（明确不做）

- 不做滚轮平移/触控板双指平移（`wheel` 不拦截，v1 只支持拖拽 + 方向键 + 复位；后续如需再立项）。
- 不做惯性滑动、缩放/捏合、minimap、滚动条替身、虚拟化。
- 不改卡片点击/跳转语义、不做乐观更新（平移纯本地视觉状态，无服务端写）。

---

## 4. 样式取值与规则（`src/client/styles.ts` 唯一 owner）

### 4.1 取值表（可直接采用）

| 项 | 值 |
|---|---|
| 画布最大可见高度 | `max-height: 480px`（`box-sizing:border-box`，含上下 1px 边框 → 内高 `clientHeight` 最大 478） |
| 画布溢出 | `overflow: hidden`（删除 `overflow-x:auto`、`overflow-y:hidden`；横向也不再原生滚动） |
| 画布 `touch-action` | `none` |
| 画布文本选择 | `user-select: none`（常态；卡片自身已 `user-select:none`） |
| 光标（可平移、未拖） | `grab`（`[data-flow-canvas][data-can-pan="true"]`） |
| 光标（拖动中） | `grabbing`（`[data-flow-canvas][data-dragging="true"]`，同优先级后声明覆盖 grab） |
| 不可平移光标 | 不写（`default`） |
| 工具栏 | `display:flex; align-items:center; justify-content:space-between; gap:8px; min-height:24px; margin:0 0 6px;` |
| 平移提示 `[data-flow-pan-hint]` | `font: var(--dsw-font-xxs-12, 12px/18px sans-serif); color: var(--dsw-alias-label-secondary, inherit);` |
| 复位按钮 `[data-flow-reset]` | `box-sizing:border-box; min-height:24px; padding:0 8px; border:1px solid var(--dsw-alias-border-l1, currentColor); border-radius:var(--dsw-radius-xs, 4px); background:var(--dsw-alias-bg-layer-1, transparent); color:var(--dsw-alias-label-primary, inherit); font:var(--dsw-font-xxs-12, 12px/18px sans-serif); cursor:pointer;` |
| 复位按钮 hover / active（`:not(:disabled)`） | `background: var(--dsw-alias-bg-layer-2, transparent)` |
| 复位按钮 focus-visible | `outline: 2px solid var(--dsw-alias-state-business-primary, currentColor); outline-offset: 2px` |
| 复位按钮 disabled | `cursor: not-allowed; opacity: 0.5`（禁用态对比度不受 WCAG AA 约束；同时有原生 `disabled` 属性，不只靠颜色） |
| 复位过渡 | `[data-flow-canvas][data-resetting="true"] [data-flow-viewport] { transition: transform 180ms ease; }`（150–200ms 内） |
| 画布 focus-visible | 沿用既有 `outline: 2px solid var(--dsw-alias-state-business-primary, currentColor); outline-offset: -2px;` |
| `prefers-reduced-motion: reduce` | 新增规则把上述复位过渡设 `transition: none` |
| 字号 | 仅 `font: var(...)` 简写；新增规则块**不得出现 `font-size`** |
| 颜色 | 不新增任何 hex/rgb；只用宿主既有语义 token（见上） |

### 4.2 规则变更（`styles.ts` task-flow 段，`:2241-2262` 附近；其余既有规则不动）

```css
[data-region="task-flow"] [data-flow-canvas] {
  /* 既有 position:relative; isolation:isolate; box-sizing:border-box; width:100%;
     border; border-radius; background 保留；删 overflow-x:auto / overflow-y:hidden */
  max-height: 480px;
  overflow: hidden;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
}
[data-region="task-flow"] [data-flow-canvas][data-can-pan="true"] { cursor: grab; }
[data-region="task-flow"] [data-flow-canvas][data-dragging="true"] { cursor: grabbing; }
[data-region="task-flow"] [data-flow-toolbar] {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 24px;
  margin: 0 0 6px;
}
[data-region="task-flow"] [data-flow-pan-hint] {
  color: var(--dsw-alias-label-secondary, inherit);
  font: var(--dsw-font-xxs-12, 12px/18px sans-serif);
}
[data-region="task-flow"] [data-flow-reset] {
  box-sizing: border-box;
  min-height: 24px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l1, currentColor);
  border-radius: var(--dsw-radius-xs, 4px);
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  font: var(--dsw-font-xxs-12, 12px/18px sans-serif);
  cursor: pointer;
}
[data-region="task-flow"] [data-flow-reset]:hover:not(:disabled),
[data-region="task-flow"] [data-flow-reset]:active:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2, transparent);
}
[data-region="task-flow"] [data-flow-reset]:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, currentColor);
  outline-offset: 2px;
}
[data-region="task-flow"] [data-flow-reset]:disabled { cursor: not-allowed; opacity: 0.5; }
[data-region="task-flow"] [data-flow-canvas][data-resetting="true"] [data-flow-viewport] {
  transition: transform 180ms ease;
}
@media (prefers-reduced-motion: reduce) {
  [data-region="task-flow"] [data-flow-canvas][data-resetting="true"] [data-flow-viewport] {
    transition: none;
  }
}
```

- `[data-flow-viewport]` 既有 `position:relative` 保留（不加常态 `transition`；不加 `will-change`）。
- 既有 `[data-flow-canvas]:focus-visible` 保留；`[data-flow-edges]`/`[data-flow-stage]`/`[data-flow-node]`/`[data-flow-legend]`/`[data-flow-empty]` 规则全部不动。
- 颜色语义：正常=既有 label token；警示/错误不新增（本组件无新语义状态）；可平移/拖动仅靠光标 + 工具栏提示文字 + 画布 aria 表达，不只靠颜色。对比度：提示文字 `label-secondary`、按钮文字 `label-primary` 对 `bg-layer-1/base` 沿用宿主既有配对，维持 WCAG AA 4.5:1；按钮禁用态透明度 0.5 只作用于禁用控件（WCAG 1.4.3 豁免）。
- 动效只表达「状态变化」：复位 180ms `ease`；拖动实时跟手无过渡；hover/active 即时变色；reduced-motion 关闭过渡。

---

## 5. 文案与 aria 清单（精确；「链路」文案改为「角色列」）

| 位置 | 精确文案 / 属性 |
|---|---|
| section `aria-label` | `角色流程`（空态/有数据均如此；原 `链路流程` 废弃） |
| 空态 `<p data-flow-empty>` | `计划里还没有任务，落盘后这里会按角色列出任务`（原「按链路列出任务」废弃） |
| 画布 `aria-label` 基础段 | `角色流程，共 {L} 个角色列、{N} 个任务，同一角色的任务在同一列按时间自上而下排列`（L = 角色列数） |
| 连线后缀（`stageLinks.length>0`） | `；实线箭头表示上游已完成，虚线表示上游未完成`（不变） |
| 并行后缀（`L>1`） | `；并排的多个角色列相互独立`（原「并排的多条链路相互并行、各自独立」废弃） |
| 平移后缀（**仅 `canPan === true`**） | `；可拖动平移，方向键移动，Home 键复位` |
| 画布 `data-dragging` / `data-can-pan` / `data-resetting` | 始终输出 `"true"` 或 `"false"` |
| 画布 `tabIndex` | `canPan ? 0 : -1`；`role="group"` |
| 工具栏 `[data-flow-toolbar]` | 仅 `canPan` 渲染；可见提示 `拖动平移`（`[data-flow-pan-hint]`） |
| 复位按钮 | 可见文本 `复位视图`（即可及名称，不加额外 aria-label）；`type="button"`；`disabled={!panned}` |
| 角色列头 aria | `角色列 {displayIndex}：{name}，共 {count} 个任务`，`allDone` 时追加 `，全部完成`（原 `链路 {displayIndex}：…` 废弃） |
| 列头可见内容 | 序号徽标 `{displayIndex}`、图标、`name`（`title={name}`）、`×{count}`（仅 count>1）；不变 |
| 图例同列段（仅 `L>1`）｜`hasLanes` | `同角色的任务在同一列 = 按时间自上而下`（`<span data-legend-lanes="parallel">` 钩子保留、文案替换） |
| 图例实线段（仅 `hasLinks`） | `实线 = 上游已完成`（不变） |
| 图例虚线段（仅 `hasLinks`） | `虚线 = 上游未完成`（不变） |
| 图例 `title` | 上述可见段按 `；` 连接（例：`同角色的任务在同一列 = 按时间自上而下；实线 = 上游已完成；虚线 = 上游未完成`） |
| 旧 r81 文案 | `链路流程`、`按链路列出任务`、`链路 {displayIndex}`、`并排的多条链路 = 并行流转，各自独立`、`并排的多条链路相互并行、各自独立` 全部从 canvas/图例/列头/空态移除（源码 grep 不再出现） |

- 可访问性结构：工具栏提示为普通文本；复位按钮原生 button（disabled 时不入 Tab 序）；画布 `role="group"` 可聚焦（`tabIndex=0`）承载方向键/Home；卡片为原生 button，Tab 序 = 工具栏复位（启用时）→ 画布（可平移时）→ `layout.nodes` 顺序卡片。
- 无隐藏的「仅鼠标可用」路径：拖拽的每一项能力都有键盘等价（方向键/Home）与按钮等价（复位视图）。
- ARIA 冗余：纯色线段 span `aria-hidden`；状态图标 `aria-hidden` 但状态文本可见；角色列头是 `role="heading" aria-level="3"` 并带完整 `aria-label`；装饰性箭头 SVG `aria-hidden="true" focusable="false"`；SVG 连线路径不单独进入可达性树，连线语义由卡片 `↑N` 的 `title/aria` 与画布 `aria-label` 承载（沿用 r75）。

---

## 6. 状态矩阵（控件 × 空/加载/有数据/失败/禁用）

| 控件 | 空（`flow.nodes=[]`） | 加载（`size` 首帧前 / 挂载面未取得快照） | 有数据 | 失败 | 禁用 |
|---|---|---|---|---|---|
| `section[data-region="task-flow"]` | 只渲染空态文案「计划里还没有任务，落盘后这里会按角色列出任务」+ `aria-label="角色流程"`；无工具栏/画布/图例；下一步：等任务落盘 | 挂载面未取得快照时不渲染 FlowCanvas，由挂载面显示既有加载态 | 渲染工具栏（可平移时）+ 画布 + 视口 + 图例 | 挂载面请求失败：不渲染 FlowCanvas，由挂载面显示错误与重试；本组件不吞错、不显示半成品 | 历史 run/closedRun：全部只读展示；平移仍可用（阅读行为） |
| 工具栏 `[data-flow-toolbar]` | 不存在 | `size` 未量到（0）→ `canPan=false` → 不存在，不闪烁 | `canPan=true`：显示提示 `拖动平移` + 复位按钮 | 不存在 | 不适用 |
| 复位按钮 `[data-flow-reset]` | 不存在 | 不存在 | `canPan && panned`：enabled，点击复位并聚焦画布；`canPan && !panned`：disabled（仍占位，文案 `复位视图`） | 不存在 | `canPan && !panned` 即禁用态：原生 disabled + `opacity .5` + `cursor:not-allowed`；点击无效果；Tab 跳过 |
| 画布 `[data-flow-canvas]` | 不渲染 | 不渲染（挂载面加载） | 无平移需求：`data-can-pan="false"`、默认光标、`tabIndex=-1`、aria 无平移后缀，高度=layout.height（<480）；可平移：`data-can-pan="true"`、`cursor:grab`、`tabIndex=0`、aria 带平移后缀、高度 `min(layout.height, 480px)` 裁切、`overflow:hidden` | 不渲染 | 无原生 disabled；closedRun 仍可聚焦/拖动/方向键/Home；卡片不可用跳转规则沿用 r81 |
| 画布拖动中 | 不适用 | 不适用 | `data-dragging="true"`、`cursor:grabbing`、`touch-action:none`、文本不可选、rAF 写 `translate3d`；pointerup 后抑制一次尾随 click；不阻塞卡片仅点击（<4px） | 不适用 | 不适用 |
| 视口 `[data-flow-viewport]` | 不存在 | 不存在 | `style.width/height = layout.width/layout.height`；`transform: translate3d(pan.x, pan.y, 0)`，pan 在 `[−maxX,0]×[−maxY,0]`；`data-resetting="true"` 的 180ms 内带过渡 | 不存在 | 不存在 |
| 任务卡 `[data-flow-node]`（button） | 不存在 | 不存在 | 每卡一行：`row=i, col=0`、`x=lane.x`、`y=56+84i`、`w=laneW`、`h=56`；同角色所有卡同列；角色/标题/时长/`↑N`/状态胶囊/`↗` 不变；点击（或键盘 Enter/Space）执行既有 `onJump/onSelectTask`；拖动 ≥4px 起手则本次 click 被抑制 | 不存在 | 只读/无成员：`data-member-jump="unavailable"`，仍可聚焦选中（沿用 r81）；拖动平移不改变该语义 |
| 连线 `[data-flow-stage-link]` | 无有效边 → 无连线 | 不存在 | 每条有效边一条，`d` 按 §2.5；`same`=同角色列竖直线；`cross`=跨角色列走 28px 列间走廊；`upstreamDone` 决定实/虚线；非交互、随视口平移 | 不存在 | 同有数据 |
| 图例 `[data-flow-legend]` | 隐藏 | 不存在 | `hasLinks \|\| hasLanes`（`hasLanes = stages.length > 1`）时显示：同列段（L>1）+ 实/虚线段（有连线时）；非交互；平移提示不在图例重复 | 不存在 | 同有数据 |
| 空态 / 加载 / 失败 视觉可分 | 空态 = 明确文字空态，无画布 | 加载 = 挂载面既有加载态，无本组件骨架 | 有数据 = 画布 + 工具栏（可平移时） | 失败 = 挂载面错误 + 重试，无画布 | 禁用 = 原生 disabled + 透明度 + 光标 + 不可点，非仅颜色差异 |

---

## 7. 窄宽（320px）与可达性

量到 `W = canvas.clientWidth`；容器 320px 宽时因左右各 1px 边框，实际 `W=318`（下表同时给出纯函数输入示例，便于单测逐值断言）。L = 角色列数。

| 容器宽 → 量到 W | 角色 / 列卡数 | 布局结果（`flowLayoutOf(flow, W)`） | 视口与平移 |
|---|---|---|---|
| 320 → W=318 | 1 个角色，n=3（DevOps：r1,m1,a1） | `laneW=294`、`cardW=294`、`x=[12]`、`cols=1/rows=3`、`y=[56,140,224]`、`H=268`、`layout.height=292`、`layout.width=318` | `viewH=292`（<478）、maxY=0、maxX=0 → `canPan=false`；无工具栏；`tabIndex=-1`；三卡同列同 x、宽 294 可点 |
| 320 → W=318 | 1 个角色，n=6 | `laneW=294`、`cardW=294`、`layout.width=318`、`layout.height=544`、`y=[56…476]` | `viewW=318`、`viewH=478` → `maxX=0`、`maxY=66` → `canPan=true`；工具栏出现；竖向拖拽/↑↓ 键可达末卡；`tabIndex=0` |
| 320 → W=318 | 2 个角色（DevOps n=3 + QA n=1） | `C=294<532` → 放不下：`laneW=240`、`x=[12,280]`、`cols=1/rows=3`（DevOps 高 268）、QA `cols=1/rows=1`（高 100）；`layout.width=532`、`layout.height=292` | 宽 `532>318` → `maxX=214`；`maxY=0`；工具栏出现；横向拖拽/←→ 键看到 QA 列；不再有原生横向滚动条 |
| 320 → W=318 | 3 个角色 | `laneW=240`、`x=[12,280,548]`、`layout.width=800` | `maxX=482`；横向拖拽可达右末列（右内边距 12 不裁切） |
| 320 → W=318 | 2 个角色、各 n=6 | `laneW=240`、`x=[12,280]`、各列 `H=520`、`layout.height=544`、`layout.width=532` | `maxX=214`、`maxY=66`；双向可拖 |

- 窄宽优先级：不重叠/不裁切 > 卡片可点 > 留白。角色列内恒定单列 + `cardW=laneW` 保证 320 下每卡 ≥240（单列 W=240 时 `laneW=216` 仍 ≥24 命中区），不压缩、不叠字；标题/角色/列名仍单行省略 + `title`（沿用 r81）。
- 命中区：卡片高 56、宽 ≥216；复位按钮 `min-height:24px`、`padding:0 8px`（宽约 64px）≥24×24；画布本体 320×≤480。
- 键盘主路径：Tab → 复位按钮（启用时）→ 画布（可平移时）→ 卡片（`layout.nodes` 顺序）→ 继续 Tab；画布聚焦后方向键平移、Home 复位；卡片聚焦后 Enter/Space 选中/跳转；方向键在卡片上不触发平移（target≠currentTarget）。焦点环 2px；卡片消失时焦点回画布（既有逻辑，`tabIndex=0/-1` 均可程序化聚焦）；复位按钮点击后焦点移到画布，不落 body。
- 触摸：画布 `touch-action:none`；在画布上拖动=平移、在卡片上轻点=选中；页面滚动从画布外的区域进行（在 320px 宽屏上画布高最多 480，占屏大，这是「固定最大视口 + 拖拽代替原生滚动」的明确取舍，见 §10 风险）。
- 对比度：不新增颜色/字号；提示与按钮文字用 `label-secondary`/`label-primary`，对画布底/层 1 底色沿用宿主主题既有配对，维持 AA 4.5:1；可点击性不只靠颜色（按钮有描边 + 文本；拖拽有 grab 光标 + 提示文字 + aria）。

---

## 8. 改动清单（实现方可直接照做）

| 文件 | 改动 |
|---|---|
| `src/client/viewmodel.ts` | ① `flowLayoutOf` **重写第 4 步分组**：删除 `parentIds`/`childIds`/`laneOf` 与「按主父归属分链路/分叉新开链路/无有效边才按角色分泳道」全部分支；改为对 §2.2 的 `sorted` 顺序扫描 `roleKeyOf` 建角色列（首次出现建列、同 key 追加），列内顺序即 `sorted` 顺序。② 几何（`:3274-3297`）：`cols = 1`、`rows = n`、`cardW = laneW`；卡循环（`:3343-3353`）`renderRow = i`、`renderCol = 0`、`cardX = round2(x)`、`cardY = round2(y + 36 + 8 + i*(56+28))`；`height = 16 + 84n`。③ 列头字段：`key = lane:${colIndex}:${roleKey}`、`index/laneIndex = colIndex`、`displayIndex = pad2(colIndex+1)`、`name = flowRoleNameOf(列首卡.node)`、`laneRoles=[name]`、`icon = flowStageIconOf(col首卡 roleIdTrim || undefined, roleKey)`、`roleId` 仅非空时写入。④ 连线（`:3377-3438`）：`fromIndex = s.stageIndex`、`toIndex = t.stageIndex`、`kind = fromIndex===toIndex ? 'same':'cross'`；同列向下 `M cx (s.y+56) L cx t.y`、向上 `M cx s.y L cx (t.y+56)`（保留 t.y===s.y 防御分支）；跨列 `sy=round2(s.y+28)`、`ty=round2(t.y+28)`、`gx=源列右/左缘±14`、`M sx sy H gx V ty H tx` 不变。⑤ 新增 `FlowPan`、`FLOW_DRAG_THRESHOLD=4`、`FLOW_KEY_STEP=24`、`flowDragMoved`、`flowPanMaxOf`、`clampFlowPan`、`flowPanByKey`（导出，纯函数，不 import React/宿主）。⑥ 更新 `flowLayoutOf` JSDoc（角色列、cols 恒 1 等）。**不改** 有效边过滤、`upstreamOf` 口径、连线 `upstreamDone`、空计划返回。 |
| `src/client/views/FlowCanvas.tsx` | ① 量测：`width` state → `size {width,height}`（`clientWidth/clientHeight` + ResizeObserver `contentRect.width/height`）；`layout` 仍 `flowLayoutOf(flow, width>0?width:FLOW_DEFAULT_WIDTH)`。② 平移状态/handlers 按 §3.2–3.7（refs/rAF/阈值/捕获/click 抑制/双击/键盘/复位/夹紧 effect/卸载清理）；import 纯函数。③ 非空渲染加 `[data-flow-toolbar]`（仅 canPan）与画布新属性/aria/`tabIndex`；`viewport` 加 ref、style 仍只放 width/height。④ 文案按 §5 更新（section/canvas aria/空态/列头 aria/图例同列段），`data-legend-lanes="parallel"` 钩子保留；其余渲染与 `onSelectTask/onJump/closedRun/focus 恢复` 不动。 |
| `src/client/styles.ts` | 按 §4.2 改 `[data-flow-canvas]` 规则并新增工具栏/提示/复位/拖动光标/复位过渡/reduced-motion 规则；其余 task-flow 规则不动；无 `font-size`；无新色值。 |
| `src/shared/**`、`src/host/**`、`HistoryTab.tsx`、`TasksTab.tsx`、`LibraryPage.tsx`、`lib/**` | **零改动**（`lib/` 由构建产物更新，不在本设计阶段手改）。 |
| `test/r82-flow-vertical-pan.test.ts` | 新增（§9.1）。 |
| 既有测试 | 迁移（§9.2），不删覆盖。 |
| `docs/teamflow/2026-12-18-r82-flow-vertical-pan/` | 本设计；后续 QA/发布文档由对应角色产出。 |


---

## 9. 测试计划

### 9.1 新增 `test/r82-flow-vertical-pan.test.ts`

直接构造 `FlowNodeView[]` / `FlowEdgeView[]` 夹具（不依赖真实磁盘），沿用 r75/r80/r81 的 `flowLayoutOf` + `renderToStaticMarkup` 辅助。编号对应断言（R82-xx）：

| 编号 | 断言（精确） |
|---|---|
| R82-01 角色泳道基本规则 | 构造多个角色（如 dev/qa/pm）各多张卡：每个不同 `roleKey` 恰一列（`stages.length === 不同 roleKey 数`）；同 roleKey 的所有卡在同一 `stage`；没有任何角色出现在两列；每列 `cols===1`、`rows===count`、每卡 `col===0`、`row===i`、`card.width===stage.width`、`card.x===stage.x`、`card.height===56`；**依赖边不改变列归属**：同一组 nodes 分别用 `edges:[]`、链式边、分叉边、diamond 边、环边、缺 `edges`，`stages.map(s=>s.nodes.map(c=>c.node.id))`、所有 `x/y/width/height` 完全一致（仅 `stageLinks` 与卡 `upstream/upstreamPending` 变）。 |
| R82-02 截图场景（阻断级） | 夹具（plan 顺序）`r1(roleId='devops',roleName='DevOps 工程师',start=1000,end=1100)`、`m1(devops,2000,2100)`、`a1(devops,3000,3100)`、`u2(roleId='qa',roleName='测试',4000,4100)`；`edges=[r1→a1(upstreamDone:true), r1→u2(true)]`。断言：`stages.length===2`；列 0 为 DevOps 且 `nodes` 恰 `[r1,m1,a1]`（顺序=时间），三卡 `x` 全等（W=320 时 `x=12`）、`y=[56,140,224]` 严格递增、`data-flow-stage-index` 全为 `'0'`、`laneIndex=0`、`count=3`、`name='DevOps 工程师'`、`laneRoles=['DevOps 工程师']`、`allDone=false`；列 1 为 QA 且 `nodes=[u2]`、`x=280`、`y=56`；`r1→a1`：`kind='same'`、`d='M 132 112 L 132 224'`（`cx=12+240/2=132`；r1 底缘 y=112 → a1 顶缘 y=224）；`m1` 无入边；`r1→u2`：`kind='cross'`、`fromIndex=0,toIndex=1`、`d='M 252 84 H 266 V 84 H 280'`（u2 y=56 → ty=84；`sx=252,gx=266,tx=280`，sy=84）；不存在把 DevOps 拆成多列的情况（`stages.filter(s => s.nodes.some(c=>c.node.roleId==='devops')).length === 1`）；每任务恰出现一次。 |
| R82-03 列序=角色首次出现 | ① 计划序 `[r1(devops,start=3000), m1(devops,start=1000), a1(qa,start=2000), p1(pm,无时间)]`：`stages` 角色键顺序 `[devops, qa, pm]`（devops 首现于 start=1000 的 m1）；② 无任何时间：按 planIndex 首次出现顺序排角色列；③ 部分无时间：有时间任务的角色先按首现，仅无时间任务的新角色在末尾按 planIndex；④ 列内顺序同 `sorted`（byTime）：`[m1,r1]` 在 devops 列内 y=56/140（m1 早于 r1）；同一 start 时 `endAt` 小者在前；全相同则 planIndex 升序。 |
| R82-04 单列几何/高度 | 对 `W ∈ [0, NaN, 100, 240, 296, 320, 509, 510, 532, 560, 760, 800, 1000, 1600]` × 列内 `n ∈ [1,2,3,4]`：`cols===1`、`rows===n`、`card.col===0`、`card.row===i`、`card.x===stage.x`、`card.width===stage.width`、`card.height===56`、`card.y===round2(56+84i)`、相邻 y 差 84、同列 y 两两不等；`H===16+84n`（1→100/2→184/3→268/4→352/6→520）；`layout.height===40+84*maxN`（n=1→124、2→208、3→292、4→376、6→544）；W=1000、L=1、n=3 → 三卡 `x` 全等 12、`cardW=976`、`y=[56,140,224]`（互不重叠、无多列）；空计划 `{width:W,height:0,nodes:[],stages:[],stageLinks:[]}`。 |
| R82-05 宽度/并排/放不下（r81 规则沿用，L=角色列数） | `W=320,L=2 → laneW=240,x=[12,280],layout.width=532`；`W=510,L=2 → 532`；`W=532,L=2 → laneW=240,x=[12,280],width=532`；`W=560,L=2 → laneW=254,x=[12,294],右缘=548`；`W=800,L=3 → laneW=240,x=[12,280,548],width=800`；`W=1000,L=3 → laneW=306.67,x=[12,346.67,681.33],cardW=306.67,width=1000`；`W=1000,L=4 → 240,x=[12,280,548,816],width=1068`；`W=240,L=1 → laneW=216,cardW=216`；`W=760,L=1 → laneW=736,cardW=736`（不再 241.33×3）；相邻列 x 差 = `laneWExact+28`；放不下时恒 268；右侧末列右缘 = `layout.width−12`（容差 0.01）；每卡矩形两两无交集、不越出列/画布。 |
| R82-06 同角色列连线向下/向上 | W=320,L=1,n=3（`laneW=296`，`cx=160`，A y=56、B y=140、C y=224）：A→B `kind='same'`、`d==='M 160 112 L 160 140'`；A→C `d==='M 160 112 L 160 224'`；同列反向边 C→A（`t.y<s.y`）：`d==='M 160 224 L 160 112'`（源卡顶缘中点→目标卡底缘中点）；所有端点有限、至多两位小数；同列正常路径**不含 `H`/`V`**；环 `A→B→C→A` 不死循环、每任务恰一次、3 条连线且至少 1 条向上。 |
| R82-07 跨角色列连线（右/左/跨多列） | W=320,L=2（列0 卡 y=56、列1 卡 y=140）：列0→列1 `d==='M 252 84 H 266 V 168 H 280'`；列1→列0（源卡 y=56、目标卡 y=140）`d==='M 280 84 H 266 V 168 H 252'`；W=1000,L=3（列0 源卡 y=56、列2 目标卡 y=140）列0→列2 `d==='M 318.67 84 H 332.67 V 168 H 681.33'`；列2→列0（列2 源卡 y=56、列0 目标卡 y=140）`d==='M 681.33 84 H 667.33 V 168 H 318.67'`；起点在源卡侧缘中点（x=卡左/右缘、y=卡顶+28）、终点在目标卡侧缘中点；`fromIndex/toIndex`、`kind='cross'`、`key='from->to'`；每条有效边一条、顺序=首现顺序。 |
| R82-08 退化与角色键 | `edges:[]` / `undefined` / 缺字段 / `'x' as any`：不抛错、不改入参；角色列与有边时完全相同、`stageLinks=[]`；缺 edges 与 `[]` 输出 `deepEqual`；无时间全按 planIndex；部分无时间有时间在前；`roleId` 缺省有 `roleName` → 按 roleName 归列、`name` 用 roleName；`roleId`/`roleName` 都缺或空串/纯空白 → 单一 fallback 列、`name='角色未记录'`、`key='lane:i:角色未记录'`；不丢卡。 |
| R82-09 状态/边语义不回归 | `cancelled/skipped` 仍在角色列且计入 `count`、`rows`；含非 done 的列 `allDone=false`，全 done 才 true；`upstreamDone` 严格取 `edge.upstreamDone !== false`（false→虚线、true/undefined→实线）；自环/悬空/重复边过滤后连线数=有效去重边数、顺序=首现顺序；`upstream/upstreamPending` 口径不变（卡片 `↑N` 数据）。 |
| R82-10 纯函数：阈值 | `flowDragMoved(3,0)===false`、`(2,2)===false`、`(0,4)===true`、`(3,3)===true`、`(−4,0)===true`、`(0,−4)===true`、`(NaN,4)===false`、`(Infinity,0)===false`、`(4,0)===true`（恰等于阈值进入拖动）；`FLOW_DRAG_THRESHOLD===4`。 |
| R82-11 纯函数：夹紧 | `flowPanMaxOf(532,400,320,480)` 深等于 `{maxX:212,maxY:0}`；`(318,544,318,478)→{0,66}`；`(100,100,320,480)→{0,0}`；`(NaN,544,318,478)→{0,66}`；`(532,544,320,478)` 各项非负。`clampFlowPan({x:50,y:-500},212,200)→{0,-200}`；`({x:-300,y:20},212,200)→{-212,0}`；`({x:-10,y:-10},0,0)→{0,0}`；`({x:NaN,y:Infinity},212,200)→{0,0}`；结果恒满足 `−maxX≤x≤0`、`−maxY≤y≤0`。 |
| R82-12 纯函数：按键与复位 | `flowPanByKey({x:-100,y:-50},'ArrowRight',212,200)→{x:-124,y:-50}`；`ArrowLeft→{x:-76,y:-50}`；`ArrowDown→{x:-100,y:-74}`；`ArrowUp→{x:-100,y:-26}`；`Home/r/R` 均 → `{x:0,y:0}`；x=0 时 `ArrowLeft→0`；x=−212 时 `ArrowRight→−212`；`y=0` 时 `ArrowUp→0`；`y=−200` 时 `ArrowDown→−200`；`'a'/'Enter'/' '→null`；入参非有限分量按 0 处理；`FLOW_KEY_STEP===24`；复位结果即 `clampFlowPan({0,0},...)` 恒 `{0,0}`。 |
| R82-13 渲染：画布/视口/空态/文案 | `renderToStaticMarkup(<FlowCanvas …/>)`（node 下无布局效应 → `size={0,0}` → `canPan=false`）：section `aria-label="角色流程"`、空态文案 `计划里还没有任务，落盘后这里会按角色列出任务`；非空：`[data-flow-canvas]` 存在，`role="group"`、`tabIndex===-1`、`data-can-pan==='false'`、`data-dragging==='false'`、`data-resetting==='false'`、`aria-label` 基础段 `角色流程，共 {L} 个角色列、{N} 个任务，同一角色的任务在同一列按时间自上而下排列` + 既有连线/并行后缀、**不含** `可拖动平移`；`[data-flow-viewport]` inline style 宽/高 = `layout.width/layout.height`；`[data-flow-toolbar]`/`[data-flow-reset]` 不出现；卡片 `data-flow-row/col`、`style.left/top/width/height` 与角色列单列布局一致；空态无 canvas/toolbar；源码/渲染不再含 `链路流程`、`按链路列出任务`、`链路 01`、`并排的多条链路`。 |
| R82-14 源码结构：工具栏与 aria/光标 | 读 `FlowCanvas.tsx` 源码断言：含 `data-flow-toolbar`、`data-flow-pan-hint`、`data-flow-reset`、文案 `拖动平移`/`复位视图`、`角色流程`、`角色列 ${stage.displayIndex}`、`同角色的任务在同一列 = 按时间自上而下`、`const canPan =`（由 `flowPanMaxOf(` 结果驱动）、`canPan ? 0 : -1`（tabIndex）、`canPan ? '；可拖动平移，方向键移动，Home 键复位' : ''`、`data-can-pan`、`data-dragging`、`data-resetting`、`translate3d(`、`onPointerDown/onPointerMove/onPointerUp/onPointerCancel/onLostPointerCapture`、`setPointerCapture/releasePointerCapture`、`onClickCapture`、`onDoubleClick`、`onKeyDown`、`flowDragMoved(`、`clampFlowPan(`、`flowPanByKey(`、`requestAnimationFrame`、`cancelAnimationFrame`；`FlowCanvas.tsx` 不得内联 `Math.hypot(` 或自写 clamp 常量；`data-flow-reset` 的 `disabled={` 绑定 `!panned`；不再含旧文案（§5）。 |
| R82-15 源码结构：卡片点击不误触 | `suppressClickRef.current = true` 只出现在 `moved` 为真的分支（`if (!drag.moved) return` 之后）；`pointerdown` 处理器内无 `preventDefault()`；`onClickCapture` 中消费即置 `false` 且有 `setTimeout(..., 0)` 兜底清 false；键盘 click 路径不经过 `suppressClickRef` 赋值；`onKeyDown` 以 `event.target !== event.currentTarget` 提前 return；`onDoubleClick` 以 `closest('[data-flow-node]')` 排除卡片。 |
| R82-16 样式守卫 | 取 styles.ts 的 task-flow 段：`[data-flow-canvas]` 规则含 `max-height: 480px`、`overflow: hidden`、`touch-action: none`、`user-select: none`，**不含** `overflow-x: auto`；`[data-can-pan="true"]` 含 `cursor: grab`、`[data-dragging="true"]` 含 `cursor: grabbing`；`[data-flow-toolbar]`、`[data-flow-pan-hint]`、`[data-flow-reset]`（含 hover/active/focus-visible/disabled）、`[data-resetting="true"] [data-flow-viewport]` 过渡 `180ms ease`、`prefers-reduced-motion` 下 `transition: none` 均存在；该段**无 `font-size`**、所有 `font:` 为 `var(--dsw-font-*…)` 简写、颜色仅 `var(--dsw-…)`/`currentColor`/`transparent`/`inherit`（无 hex/rgb）；新钩子（`data-flow-toolbar`/`data-flow-pan-hint`/`data-flow-reset`/`data-can-pan`/`data-dragging`/`data-resetting`）在 FlowCanvas 源码中均有产出、无孤立 CSS 钩子（r62 卫生检查通过）。 |
| R82-17 纯函数/确定性 | 深拷贝 `flow` 前后 `deepEqual`；同输入两次调用 `deepEqual`；不读 `Date/Math.random`；非法 `width`（`undefined as any`、NaN、−1、0、1e9）不产生 NaN/Infinity；不同 `edges` 顺序只影响 `stageLinks` 顺序，不影响角色列几何；同角色多根/分叉/diamond/环 finite 坐标。 |

> 说明：node 无布局，`renderToStaticMarkup` 下 `size` 初始为 `{0,0}`，因此 `canPan=false` 的分支可静态断言；`canPan=true` 的 DOM 输出（工具栏、`tabIndex=0`、aria 平移后缀）由 R82-13/14 的「纯函数 + 源码结构」组合覆盖。**真实浏览器中拖拽/触摸/点击抑制的执行结果不在 node 测试覆盖范围**：实现/QA 交付说明中须写明「已在无头/真机浏览器走主路径」或明确标注「未验证」，不得用源码断言冒充真机验证。

### 9.2 需迁移的既有测试（不删覆盖，只改锁定旧契约的断言）

原则：保留每条断言的原始覆盖面（时间排序、角色/列宽、行距、高度、连线、legend、aria、CSS 钩子、变异自检、键盘/焦点），把期望从 r81 的「按依赖链路分列 / 同角色跨链路分列不合块 / 宽屏同链路多列 cols / 原生横向滚动 / 无平移画布 / 链路文案」改到 r82 的「角色泳道同角色同列 / 列内单列 / 竖直与跨列连线 / 拖拽平移 / 固定最大高视口 / 角色列文案」。**凡 r81 测试中锁定「A(前端)→C1(测试)、B(后端)→C2(测试) 得两条链路 [A,C1]/[B,C2]」「分叉新开链路」「C1/C2 同角色但分列」的断言，一律改写为角色列断言：前端列 [A]、后端列 [B]、测试列 [C1,C2]（同列，按时间上下），不删这些场景**。箱宽常量 `FLOW_CARD_MIN_WIDTH`/`FLOW_CARD_GAP` 不再被布局使用，相关导入的测试改为断言单列。

| 文件 | 需迁移的断言（当前行号/位置） | 保留/新增覆盖 |
|---|---|---|
| `test/r81-flow-parallel-lanes.test.ts` | ① 全部「按依赖链路分列」用例（`:1-190` 场景 A/B/C、diamond、分叉、环、汇合、主父选取、`key=lane:i:入口角色`）→ 改为角色列断言：同角色全部同列、列数=角色数、列序=角色首现、列内按时间；测试文件保留场景数并逐条给出角色列期望；② 宽屏多列 `:308-309`（W=510,L=1 cols=2,cardW=240 → cols=1,cardW=486）、`:590-600`（cols 公式 → cols=1,rows=n,cardW=laneW,col=0）、`:642-662`（cols 1/2/3 → 全 1）、`:676-695`（cols=3 同排折线 → 单列 n 行竖直连线）、`:729`；③ `name='开发 → 测试 → 开发'`/`laneRoles` 多元素断言 → `name=角色显示名`、`laneRoles=[name]`；④ canvas aria/legend/空态文案与「链路」词（§5） | 时间/无时间排序、有效边过滤、`upstreamDone`、退化、key 唯一性、跨列连线/走廊/箭头、CSS 卫生、纯函数/确定性全保留；新增「edges 不改变列归属」断言（R82-01） |
| `test/r81-flow-parallel-lanes-qa.test.ts` | 同上的 QA 场景 A/B/diamond/同角色下游（`:1-350` 等）按角色列重写；`:312,382,573-653,686,742`（cols/cardW/row-major）→ 单列几何；`:952-972`（rows=ceil(n/cols)、card.row/col）→ rows=n、row=i/col=0；`:1137-1139`（canvas tabIndex −1 在 canPan=false 渲染下保留，另补源码断言 canPan 时 0）；`:1491-1492`（`overflow-x:auto` → `overflow:hidden`+max-height 480）；`:1132` 一带 section/aria/legend 文案按 §5 | 用户场景/跨列路径/别名/退化/图例/CSS 卫生/变异自检全保留；新增「截图场景 r1/m1/a1 同列」独立断言 |
| `test/r80-flow-wave-parallel.test.ts` | `:138,:205` cols 仍 1；`:159-160` 等 L3@1000 x 值随「角色数=L」仍同公式（若夹具角色数不变则保留）；`:179-181`（L5@1000 的 x）按角色列数重算；`:187` rows 按角色任务数；`name`/key（`lane:...` 前缀保留，键中 roleKey 改为角色 key） | 链路波次场景改写为角色列场景（不删场景数），几何/legend/变异自检保留 |
| `test/r80-flow-wave-parallel-qa.test.ts` | `:131,:194` cols 仍 1；`:147-151` 并排 x 按角色列；`:205-216`（L=1@510 cols2/cardW240、L=2@560 cols1/cardW254）→ 单列 cardW=laneW（L=1@510 cardW=486、L=2@560 laneW=254,x=[12,294]）；`:553-606` canvas/legend/CSS 断言按 §5/§9.2 规则更新 | QA 场景/变异自检保留；夹具角色数不变处断言语义不变 |
| `test/r78-flow-role-recurrence.test.ts` | `:102` cols 仍 `[1,1,...]`（每角色列）、`:105` rows=角色任务数、`:147` 有限性、`:255-256` 多列 x=12+268j（若列数=角色数同前）；**同角色跨链路不合并/分列断言 → 同角色同列断言** | 同角色归位/角色重复/退化/无时间/row-major 覆盖保留 |
| `test/r78-flow-role-recurrence-qa.test.ts` | `:136`（不同角色列 x 不等仍过）、`:183`（solo cols=3→1、rows=n、cardW=laneW）、`:271-281`（510/760/240 cols/cardW/row/col 表 → 单列） | 角色重复/波次场景重写为角色列场景，变异自检保留 |
| `test/r75-vertical-flow-layout.test.ts` | `:243-264` 宽度表（cols/cardW/row-major → cols=1, cardW=W−24（L=1）或 laneW、row=i/col=0、y=56+84i、H/高数值更新）；key/角色块顺序按角色列重写 | 行距 28、高度、宽度退化、空布局深等、不重叠覆盖保留 |
| `test/r75-vertical-stage-flow.test.ts` | `:788-791,:944-946`（canvas tabIndex −1：canPan=false 渲染下保留，补源码 canPan 时 0）、`:903-937`（卡片 button/键盘断言保留并补画布 tabIndex 条件）、section/canvas aria、空态、图例、列头 aria「角色列」文案、CSS/几何按角色列单列更新 | 列头/卡/图例/焦点/命中区/键盘覆盖保留 |
| `test/r16-flow-canvas.test.ts` | `:663-683`（「不再有平移/拖拽/复位」removed 列表：删除对 `FLOW_DRAG_THRESHOLD/FLOW_KEY_STEP/RESET_MS/clampPan/data-canvas-reset/data-dragging/data-resetting/translate3d/onPointerDown…/setPointerCapture` 的禁止，改为断言新平移契约存在且旧 `FLOW_PAN_LIMIT`（±20000 固定上限）不回归）；`:671` `tabIndex={-1}` 正则 → 条件 tabIndex；`:772-774` 样式 forbidden `data-canvas-reset/data-dragging/data-resetting` → 允许新钩子并要求存在；`:698` 旧钩子清单按需保留 | 量测/ResizeObserver/flowLayoutOf/焦点恢复/空态/旧钩子计数等全部保留 |
| `test/r19-flow-height.test.ts` | `:145-152`（禁止 `translate3d`/`scrollTop`、禁止 `overflow:hidden`、`overflow-y:hidden`、禁止固定高度 → 改为断言 `max-height:480px` + `overflow:hidden` + 允许 `translate3d` + `clientHeight` 量测存在；保留 `clientWidth`/`position:relative`/`isolation:isolate`/`data-flow-stage-count` 断言；不得出现写死 `height:600px`） | 画布定位/隔离/钩子覆盖保留 |
| `test/r71-flow-timeline-fix.test.ts` | `:78-79` 快照字段含 cols/rows（值按角色列单列更新）；`:190-201`（高度、row/col、列间距 28 → 单列公式）；`:324-326`（禁止 translate3d → 允许，断言新平移；仍不得 `height:600px`）；链路名「开发 → 测试 → 开发」→ 角色名 | 时间排序/轴压缩/可读性/确定性覆盖保留 |
| `test/r70-flow-timeline.test.ts` | `:85` 列 x 间距 28（按角色列数）、`:116-120`（row/col/rows 公式 → 单列 y 公式）、`:149-150` 快照、`:220` x=12；图例/链路文案 | 时间排序、无时间退化、legend、空形状覆盖保留 |
| `test/r52-flow-clarity.test.ts` | `:102` 多列 x 间距、`:138-143`（cols/rows 公式 → cols=1,rows=n,cardW=laneW,高度公式）、`:156` 行断言（按 y 重写）、`:220/:237`（同列 `H/V` → 直线；跨列路径按新 y）；角色列场景重写 | 可读性/不重叠/端点/图例覆盖保留 |
| `test/viewmodel.test.ts` | `:1070-1210` 一带：多链路/角色块 `cols/rows/x/y/height`（如 `:1153-1154`、`:1161-1167`、`:1180-1199`）、`:1210+`「列数随宽（240/509 单列、510 双列、760/1000 三列）」→ **全宽单列、列数只随角色数**、cardW=W−24（L=1）或 laneW；行深 `cols` 断言迁移；角色/链路 key 语义 | 排序稳定性/不修改入参/空输入/角色键/退化覆盖保留 |
| `test/client-ui.test.ts` | `:1145-1199` 源码正则：`data-flow-viewport` 保留；`:1170-1172` 的 `data-canvas-reset/data-dragging/data-resetting/translate3d` 从「禁止」改「必需」；画布/空态/图例/列头文案按 §5（旧「链路流程」等移除） | 其它 UI 契约断言保留 |
| `test/r62-ui-hygiene.test.ts` | 新样式钩子（`data-flow-reset`、`data-flow-toolbar`、`data-flow-pan-hint`、`data-can-pan`、`data-dragging`、`data-resetting`）须在 FlowCanvas 源码中存在；无孤立钩子 | 既有卫生规则保留 |
| `test/r14-mutation-probes.mjs` | 探针引用 `FLOW_DRAG_THRESHOLD`（`:117/:123`）；若探针仍被收尾脚本调用，改为对新符号/变异；不删除其断言语义 | 探针脚本同步 |
| 其它 grep 引用 | 全仓 `grep -rn "overflow-x: auto\|translate3d\|FLOW_DRAG_THRESHOLD\|链路流程\|链路 \|并排的多条链路\|cols === 2\|cols, 2\|cols, 3\|lane:\|laneRoles" test` 逐条核对；`test/r54-library-drawer-jump.test.ts`、`test/r57-run-scoped-jump.test.ts` 等若断言画布文案/几何按同规则迁移；`test/r81-*` 之外仍有「画布不可平移/无 translate3d/高度不设上限/按链路分列」断言按上表同规则迁移 | 不删覆盖，只更新锁旧契约的断言 |

- 迁移后基线由实现/QA 实测记录（新增文件用例数 + 迁移文件净变化）。
- 建议同步新增 QA 独立验收文件 `test/r82-flow-vertical-pan-qa.test.ts`（从用户场景出发：截图 run 的 r1/m1/a1 同列同 x 且 y 递增、多角色列序、同角色多根/分叉不拆列、跨列连线、宽度退化、长列平移看末卡、点击与拖动互不误触的源码/纯函数证据、aria/光标/复位），与实现方测试互补；真实浏览器拖拽验证单列在 QA 报告写结果或「未验证」。
- 推荐变异自检（QA，判红后恢复）：M1 恢复「按依赖链路分列」（同角色被拆多列 → 应红 R82-01/02）；M2 `cols` 改回按宽度计算（应红 R82-04）；M3 同角色列内仍用 `H/V` 折线（应红 R82-06）；M4 跨列 `gx` 取列中心/卡片中心（应红 R82-07）；M5 列内按 planIndex 而非时间排序（应红 R82-03）；M6 列序按计划序而非时间首现（应红 R82-03）；M7 阈值 4→1 或改单帧位移（应红 R82-10）；M8 `clampFlowPan` 允许正值/不夹紧（应红 R82-11）；M9 `pointerdown` 里 `preventDefault` 或 pointerup 无条件设 suppress（应红 R82-15）；M10 复位不清 pan/按钮始终 enabled（应红 R82-12/14）；M11 画布 aria 缺平移后缀或 canPan 时 tabIndex 仍 −1（应红 R82-13/14）；M12 CSS 仍 `overflow-x:auto`（应红 R82-16）。
- 定向命令：`node --test test/r82-flow-vertical-pan.test.ts test/r81-flow-parallel-lanes.test.ts test/r81-flow-parallel-lanes-qa.test.ts test/r80-flow-wave-parallel.test.ts test/r80-flow-wave-parallel-qa.test.ts test/r78-flow-role-recurrence.test.ts test/r78-flow-role-recurrence-qa.test.ts test/r75-vertical-flow-layout.test.ts test/r75-vertical-stage-flow.test.ts test/r16-flow-canvas.test.ts test/r19-flow-height.test.ts test/r52-flow-clarity.test.ts test/r70-flow-timeline.test.ts test/r71-flow-timeline-fix.test.ts test/viewmodel.test.ts test/client-ui.test.ts`
- 收尾一次：`pnpm typecheck`、`pnpm test`、`pnpm build`、两产物 `node --input-type=module -e "await import('./lib/index.js')"` 与 `client.js`、`npm pack --dry-run`（以实测退出码/例数为准；基线记入 QA/发布文档）。

---

## 10. 风险与回滚

| 风险 | 说明 / 缓解 |
|---|---|
| 长角色列变很高 | 单列后每卡占 84px；n=10 → 880px，画布最大 480px → 只能看到约 5 张卡。靠拖拽/方向键/Home 可达，工具栏常驻提示 + 可平移时复位按钮；**不做**动态密度压缩（避免重新造成并排混看）。方向键单步 24px，一次拖拽可跨屏。 |
| 角色列数可能多于原链路数 | 每个不同角色一列；同角色跨原链路合并后列数 = 角色数（可能新增角色列，如测试场景 A/B 由 2 列变 3 列）→ 并排更宽（放不下时 `layout.width=268L−4` 增大），靠横向拖拽查看；这正是用户要求的「同角色一列」的代价。 |
| 跨多列连线穿中间列 | 角色列按首现排序，依赖可能跨多列；r81 公式 `H gx V ty H tx` 的水平段可能从中间列卡片背后穿过。卡片 `z-index:3` 盖在连线 `z-index:2` 上（既有层级），不穿卡面、箭头在目标卡缘可见；若后续需要绕行，另立项（本迭代不改几何公式）。 |
| 同列反向/向上箭头 | 列内按时间排；无时间的父任务会排在末尾，可能出现「父在下、子在上」或子任务早于父任务 → 向上竖线（`M cx s.y L cx t.y+56`，箭头落在目标底部），语义仍正确；依赖边不重排时间序（用户要求时间优先）。 |
| 角色键口径 | 同一 `roleId` 但 `roleName` 不一致仍一列（key 用 roleId、列名取列内首卡）；有 `roleId` 与只有 `roleName` 的同名角色可能被分两列（无法可靠合并）——按 §2.2 的 `roleId.trim()`→`roleName.trim()`→fallback 规则确定性处理，写入文档。 |
| 端点定义 | 同列连线在 `x=lane.x+laneW/2`；跨列 `sy/ty` 取 `y+28`；所有值 `round2`；卡片宽=laneW 使同列 cx 与卡宽无关；端点落在卡缘中点。 |
| 原生滚动被替代 | 横向/纵向原生滚动（`overflow-x:auto`、页面内滚动）改为拖拽；触控板横向手势、鼠标滚轮不再滚动画布（§3.8 非目标）。风险：用户「滚轮不动」可能困惑 → 工具栏可见 `拖动平移` 提示、光标 `grab`、画布 aria 明确说明；页面滚动可在画布外进行。 |
| 触摸屏页面滚动冲突 | `touch-action:none` 让画布内触摸全部用于平移/点击；画布高最多 480、窄屏占屏大，用户在画布区域竖滑不会滚动页面（需从画布外滑）。这是固定视口取舍；后续可改 `touch-action:pan-y` 但会破坏纵向拖拽一致性，v1 不做。 |
| 复位按钮状态与焦点 | 复位后按钮变 disabled：规范要求把焦点移到画布（`canvasRef.current?.focus()`），避免焦点停在禁用按钮/掉 body；方向键/Home 不依赖按钮。 |
| 轮询刷新与平移 | 数据刷新不重置 pan（防跳），只按新 layout 夹紧；若快照使内容缩小到 pan 非法，自动回夹。角色列序/列数随新快照变化时同理只夹紧。切 run 若组件被复用（非重挂载），pan 可能保留且仅被夹紧——可接受；若需强制归零，应由挂载面以 `key` 重挂（本次挂载面零改动，不做）。 |
| 同列连线重叠 | 同角色列所有边 `x = 列中线`；同列任务多时多条竖线可能共线/部分重叠（尤其同角色内多依赖）；卡片 `z-index:3` 盖在连线 `z-index:2` 上，箭头落点仍在目标卡缘；不新增颜色/不改变层级。 |
| 宽屏卡宽过大 | L=1、W=1000 时 `cardW=976`，卡内单行文本可读但横向空；仍满足「不裁切/可读/可点」，不限制最大卡宽（保持 `cardW=laneW` 单一公式，避免再引入每卡宽度上限分支）。 |
| 文案变化 | 「链路」→「角色列/角色流程」；旧 r81 图例/空态/列头/aria 串被换掉，锁定旧文案的测试同批迁移（§9.2）；不改任何数据字段/协议。 |
| 测试面大 | r81/r80/r78/r75/r71/r70/r52/viewmodel/r16/r19/client-ui 均锁定旧几何/旧链路分组/旧「无平移」守卫，必须同批迁移（§9.2 列到行号）；**r81 中「按依赖链路分列、同角色跨链路分列不合块」的用例全部改写为角色列断言，不删除用例/场景**。 |
| 范围 | 仅 `src/client/viewmodel.ts`、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts` 与测试/文档；host、`src/shared/**`、`FlowView`/`FlowLayout` 字段、props、挂载面零改动；无协议/存储/权限变化。 |
| 回滚 | 纯 client 改动：`git revert` 该次提交（viewmodel.ts / FlowCanvas.tsx / styles.ts / 测试 / 文档）即可恢复 r81（按依赖链路分列、同角色跨链路分列、宽屏多列、原生横向滚动、高度随内容/页面滚动）；无数据迁移、无 schema、无宿主依赖；pan 为组件本地瞬态，无需清理。回滚后重跑 r81 定向测试 + typecheck。 |

---

## 11. 交付前自检

- [x] 需求更正已落实：**按角色分列（角色泳道）**——同角色全部任务同列（不再按依赖链路/根/分叉/波次拆列）；截图场景 r1/m1/a1 全 DevOps 同列同 x、y 递增；列序=角色首次出现（时间→计划序）；列内按时间（无时间按计划序）单列纵向；跨角色连线保留在列间；cancelled/skipped 保留；无 edges/无时间退化按角色首现列（§2.2、§9.1 R82-01/02/03/08）。
- [x] 每块区域只回答一个问题（§1）：工具栏=能否平移/怎么复位；画布=当前可见区；角色列头=哪个角色几个任务；卡=任务状态；图例=同角色一列/线语义；平移说明不在两处重复（工具栏提示可见 + 画布 aria 为可达性冗余，不对屏重复）。
- [x] 每个控件在 §6 状态矩阵都有行：section、工具栏、复位按钮、画布、拖动中、视口、任务卡、连线、图例、空态；空/加载/有数据/失败/禁用全部给出文案与下一步动作；禁用/失败/加载视觉可分。
- [x] 尺寸/间距/字号在 §2.3/§2.4/§4.1 取值表逐值给出，无「合适即可」：`cols=1/rows=n/cardW=laneW/x=lane.x/y=56+84i/H=16+84n/layout.height=40+84×maxN`；`480px / 24px / 180ms / 4px / 24px / 8px 6px / 12px/18px`。
- [x] 窄宽 320 的取舍在 §7 给出（W=318 实测、单角色单列 294、两角色横向平移 214、长列纵向平移 66）；320 下不重叠/不裁切/卡片 ≥216px 可点。
- [x] 颜色语义固定、不新增色值；正文/次级文字沿用宿主 `label-primary/secondary` 对 `bg-base/layer-1` 配对，AA 4.5:1 口径与禁用豁免说明见 §4.2。
- [x] 破坏性操作：本迭代无破坏性操作/无新写动作；新增的「复位视图」是只读视图复位，无二次确认必要（不改变任何数据，影响范围仅当前视口 pan → 0）；按钮文案说明结果（`复位视图`），disabled 时不可点。
- [x] `FlowLayout`/`FlowStageView`/`FlowStageLinkView`/`FlowView` 字段全部不变（只改值语义：stage=角色列、cols=1、key/name/laneRoles/d）；`FlowCanvas` props 零改动；host/挂载面零改动；已列出（§2.7、§8）。
- [x] 测试计划（§9.1）逐条覆盖：截图场景 r1/m1/a1 同列同 x/y 递增（R82-02）、角色列序与列内时间序（R82-03）、跨列/同列连线（R82-06/07）、宽度退化（R82-04/05/08）、阈值/夹紧/复位纯函数（R82-10/11/12）、卡片点击不误触（R82-15 源码结构 + 阈值纯函数）、aria/光标（R82-13/14/16）；迁移清单（§9.2）逐文件到行号、不删覆盖（r81「链路分列/同角色跨链路」断言改写为角色列断言）；明确「真实浏览器拖拽未在 node 验证」的口径。
- [x] 风险/回滚见 §10：长角色列、角色列数增多、跨多列连线穿中间列、同列向上箭头、角色键口径、原生滚动替代、触摸冲突、焦点、轮询/切 run、同列连线重叠、宽屏卡宽、文案变化、测试面、回滚步骤。
- [x] 验收命令（交付时实际执行）：`test -f docs/teamflow/2026-12-18-r82-flow-vertical-pan/01-design.md && grep -q '纵向' docs/teamflow/2026-12-18-r82-flow-vertical-pan/01-design.md && grep -q '拖动' docs/teamflow/2026-12-18-r82-flow-vertical-pan/01-design.md && grep -q '单列' docs/teamflow/2026-12-18-r82-flow-vertical-pan/01-design.md && grep -q '角色泳道' docs/teamflow/2026-12-18-r82-flow-vertical-pan/01-design.md`
