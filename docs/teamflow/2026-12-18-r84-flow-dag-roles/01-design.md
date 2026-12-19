# R84 依赖层级流程图（角色容器 + 容器级箭头）设计规格

- 需求：r84 流程图改版为「依赖层级分行 + 层内角色容器」布局（版本策略 patch，`0.3.9` → `0.3.10`，版本号/README 基线由发布任务同步）。
- 状态：d1 定稿；实现方按本规格可直接写代码，QA 按 §11 写独立验收。
- 改动边界：只改 `src/client/viewmodel.ts`（`flowLayoutOf` 及其纯函数/类型/常量）、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts`（task-flow 样式）、`test/**`。**不改** `src/shared/**`、`src/host/**`、`FlowView`/`FlowNodeView`/`FlowEdgeView` 契约、`FlowCanvas` props、三个挂载面（`HistoryTab.tsx` / `TasksTab.tsx` / `LibraryPage.tsx`）传参、卡片 DOM 文案结构与宿主状态色映射。
- 不变量：`src/client/viewmodel.ts` 的 `flowLayoutOf(flow, width)` 仍是几何唯一真值；`FlowCanvas` 只量宽、渲染 `layout`、派发点击/平移；`src/client/styles.ts` 是样式唯一 owner。

## 0. 用户截图要点（需求原文摘要，实现与 QA 以本节为场景基准）

三行示意，同角色可在不同层/不同列重复成块，**不跨层合并**：

| 层（自上而下） | 角色容器（自左向右） | 任务与容器内网格 |
|---|---|---|
| 第 1 层 | 角色1 容器（列 0） | 任务1、任务2：单列竖排 |
| 第 1 层 | 角色2 容器（列 1） | 任务3、任务4：两列并排（第 1 行）；任务5：下一行第 1 列 |
| 第 2 层 | 角色3 容器（列 0，在角色1 正下方） | 任务6、任务7（两列并排） |
| 第 2 层 | 角色3 容器（列 1，在角色2 正下方） | 任务8（单卡） |
| 第 3 层 | 角色1 容器（列 0） | 任务9、任务10 |
| 第 3 层 | 角色4 容器（列 1） | 任务11、任务12 |
| 第 3 层 | 角色5 容器（列 2） | 任务13、任务14 |

箭头（容器级，每条依赖边归并到容器对后去重成一条）：
`角色1→角色3(6,7)`、`角色2→角色3(8)`、`角色3(6,7)→角色1(9,10)`、`角色3(8)→角色4`、`角色3(8)→角色5`。前一容器在源列向下，跨列走列间隙折线；`角色3(8)` 同容器底边分别向下一层两个容器顶边各一根。

## 1. 信息层级与区域职责

| 区域 | 只回答的问题 | 内容 | 不承担 |
|---|---|---|---|
| 画布（`[data-flow-canvas]`） | 整个计划的任务如何按依赖分层、按角色成组 | 层行 + 层内角色容器 + 容器级箭头 | 不显示任务详情、不显示操作按钮（平移控件在画布上方工具条） |
| 层头（`[data-flow-tier-head]`，每层一个） | 这是第几层、本层有多少容器/任务 | 可见文本 `第 {n} 层`（n=level+1）+ 图标点；`aria-label` 含数量 | 不在容器或卡片里重复层级；不显示依赖源名称 |
| 角色容器（`[data-flow-stage]`，每层每列最多一个） | 本层这一列属于哪个角色、这一组的任务 | 容器头：16px 角色图标 + 角色显示名 + `×N`（N>1 才显示）；容器边框/底色；内部卡片网格 | 不显示层号、不显示容器序号、不显示箭头数量 |
| 任务卡（`[data-flow-node]`，button） | 单个任务的标题、角色、状态、时长 | 两行既有结构：`角色 · 标题` / `时长 · ↑N · 状态胶囊 · ↗` | 不显示层级/列号；角色名按 §3 保留 r71 可见前缀（**既有回归契约，见下注**） |
| 箭头（`[data-flow-edges]` 内 path） | 上游容器到下游容器的依赖方向与是否上游已完成 | 实线（全部贡献边 `upstreamDone !== false`）/虚线；8×8 箭头 | 不标数量、不在两容器间画多条平行边 |
| 图例（`[data-flow-legend]`） | 怎么读层、容器、线型 | 见 §7 文案；按需显示分段 | 不重复容器操作说明 |
| 平移工具条（`[data-flow-toolbar]`） | 画布可平移时怎么复位 | `拖动平移` 提示 + `复位视图` 按钮 | 不放在画布里遮挡内容 |

注（角色重复显示的既定例外）：容器头显示角色名，卡片首行仍保留 `roleText ·` 前缀（r71 回归锁定「可见角色名前缀」），因为卡片获得焦点/被读屏单独播报时角色是卡片身份的一部分；本次不改 r71 卡片内容。

## 2. 数据输入、有效边与层级算法

### 2.1 输入

- `flow: FlowView`（`src/shared/types.ts:879-905`，不改）：`nodes: FlowNodeView[]`、`edges?: FlowEdgeView[]`、`columns/rows` 不参与布局。
- `width`：`flowLayoutWidthOf(width)`：非有限数字（含 `NaN`/`Infinity`/`null`）→ `FLOW_MIN_WIDTH`（240）；否则 `Math.max(240, Math.floor(width))`。记 `W`。
- 常量 `FLOW_ROLE_FALLBACK = '角色未记录'`。角色显示名 `flowRoleNameOf(node) = (node.roleName ?? '').trim() || (node.roleId ?? '').trim() || FLOW_ROLE_FALLBACK`；角色键 `flowRoleKeyOf(node) = (node.roleId ?? '').trim() || (node.roleName ?? '').trim() || FLOW_ROLE_FALLBACK`。图标 `flowStageIconOf(node.roleId ?? '', roleKey)` 沿用既有 16 项表与兜底 `generic`。
- 计划内顺序 `planIndex`：`flow.nodes` 数组下标（0 起）。节点 id 重复时以首次出现为准（`byId = Map(id → node)` 先到先得）。
- 时间：`startAt` 有限数字才算有效；`endAt` 有限且 ≥ `startAt` 才采用，否则 `startAt + (usage ms 有限 ? ms : 0)`；结束不早于开始（沿用 `flowStartOf`/`flowEndOf`）。`byTime(a,b)`：有 `startAt` 者在无 `startAt` 者之前；两者都有/都无时依次比较 `startAt`（仅有效时）、`endAt`、`planIndex`，升序。时间**只**用于层内顺序，绝不影响层号与列号。

### 2.2 有效边

```
rawEdges = Array.isArray(flow.edges) ? flow.edges : []
validEdges = []   // 保序：rawEdges 顺序
seenPair = Set<string>()
for e of rawEdges:
  if (!e || !byId.has(e.from) || !byId.has(e.to)) continue
  if (e.from === e.to) continue
  pair = `${e.from}->${e.to}`
  if (seenPair.has(pair)) continue
  seenPair.add(pair)
  validEdges.push({ from: e.from, to: e.to, upstreamDone: e.upstreamDone })
```

- `edges` 缺失/`null`/`undefined`/非数组/`[]` → `validEdges = []`，不抛错。
- 卡片 `upstream` / `upstreamPending`（上游数 / 未完成上游数）与 `node` 字段仍按既有口径从 `rawEdges` 计算（跳过自环与悬空，不按 pair 去重；`upstreamDone === false` 计 pending）；本规格不改该口径，只新增 `validEdges` 供层级、容器、容器级箭头使用。
- `validEdges` 的 `upstreamDone !== false`（缺省/`true`）视为上游已完成。
- **三处消费口径（r84 修订）**：`validEdges` 同时服务三处、规则各不相同——**层级**（§2.3）由全部有效边按最长路计算；**主父容器候选**（§3.1）只取紧邻上一层（`levels.get(u) === level - 1`）的有效边父容器；**容器级箭头与 `upstreamDone`**（§5）仍按全部有效边归并（含越层 `span` 边与同层 `same` 边）。越层父边（`levels.get(u) < level - 1`）不进入主父候选，但不会从层级与箭头中删除。

### 2.3 依赖层级（Kahn 最长路 + 环兜底）

层号 `level: Map<nodeId, number>`，0 起，root = 0；`level[v] = 1 + max{ level[u] | 存在有效边 u→v }`。实现：

```
indeg = Map(id → 0); adj = Map(id → [])
for e of validEdges: indeg[e.to]++; adj[e.from].push(e.to)
queue = nodes with indeg 0, sorted by planIndex asc (数组或最小堆)
levels = Map(); queue 中项 level 先置 0
while queue not empty:
  u = pop smallest planIndex
  for v of adj[u] (按 validEdges 中首现顺序):
    levels[v] = max(levels[v] ?? 0, levels[u] + 1)
    indeg[v] -= 1
    if indeg[v] === 0:
      levels[v] = max(levels[v] ?? 0, levels[u] + 1)   // 已是最终值，因所有上游都已处理
      insert v into queue keeping planIndex asc
leftover = flow.nodes.filter(n => !levels.has(n.id))    // 环内节点 + 被环阻塞的下游
if leftover.length > 0:
  tailLevel = (levels.size > 0 ? max(levels.values()) : -1) + 1
  for n of leftover (planIndex 升序): levels.set(n.id, tailLevel)
tierCount = (max levels.values()) + 1     // 非空计划 ≥ 1；空计划 0
```

- 有环时：Kahn 能确定的节点保持最长路层；**所有未定层节点（环及被环阻塞的下游）统一放入最后一行** `tailLevel`，行内按计划序稳定。该行内任务间有效边一律为同层边（`kind: 'same'`）；不会有从 `leftover` 指向已定层节点的有效边（Kahn 性质），也不会产生向上箭头。
- 复杂度 O((V+E)²) 上限可接受（计划规模 ≤ 数百）；禁止递归、禁止无限循环。同一输入输出逐字节确定（不依赖对象键遍历顺序之外的 Set/Map 插入序，插入序即上述代码的确定序）。
- 例（环兜底）：`R→A, A→B, B→A, B→C`（R 计划序 0，A/B/C 为 1/2/3）：Kahn 定 `R=0`；A/B/C 未定 → `tailLevel=1`；第 0 层 `[R]`，第 1 层 `[A,B,C]`；边 `R→A` 跨层，`A→B`、`B→A`、`B→C` 同层（第 1 层上方走线）。

## 3. 层内角色容器算法（精确步骤）

对 `level = 0 … tierCount-1` 自上而下**依次**执行（这样父容器键与列号已就绪）。记前面已生成容器列表 `placedContainers`，`containerOf(nodeId)` 由已放置容器成员任务反查。

设本层任务集合 `tierTasks = flow.nodes.filter(levels.get(id) === level)`，按 `byTime` 升序排成 `rowTasks`（同时间按 `planIndex`）。

1. **候选分组**（按 `rowTasks` 扫描，组首次出现顺序 = 插入顺序）：
   - 对 `task = rowTasks[i]`：
     - 主父候选集合 `mainCandidates`：**只取紧邻上一层（`level - 1`）的有效边父容器**——所有有效边 `u→task` 且 `levels.get(u) === level - 1`，映射 `u → containerOf(u)`，按容器身份去重。更早层（`levels.get(u) < level - 1`）的父边**不进入候选**，但仍参与容器级箭头与 `upstreamDone`（§5）；同层上游（`levels.get(u) === level`）忽略，不参与定位。
     - 主父容器 `main`：从 `mainCandidates` 中取 `(c.col 升序, c.orderKey 升序, c.key 升序)` 最小者；**候选为空则 `null`**。为空有两种情形：没有任何更早层父边；或只有更早层（`≤ level - 2`）父边、没有紧邻上一层父边（如环兜底尾行任务）。`main = null` 时列分配从 `want = 0` 起（§3.2）；`level = 0` 时 `mainCandidates` 恒空。
     - 分组键 `gkey = roleKey + '\u0000' + (main ? main.key : '')`。
     - 若 `groups` 无此键，新建组 `{ roleKey, main, tasks: [], firstOrder: i }`（`roleKey` 取该任务 `flowRoleKeyOf`；容器 `name`/`icon` 取组内首任务的显示名与图标）；把 task 追加到 `group.tasks`。
   - 分组结果：**同层 + 同角色 + 同主父容器** 的任务合并进同一个角色容器（如截图第 2 层 `角色3[6,7]`）；**同角色但主父容器不同**为两个容器（`角色3[8]`）；不同层同角色永不合并。**主父只由紧邻上一层（level-1）的有效边父容器决定**：越层父边（`level ≤ level - 2`，或更一般地 `levels.get(u) < level - 1`）只进层级、箭头与 `upstreamDone`，不改变本层任务的合并归属与列对齐（`want`）。
   - `orderKey` = 容器内任务的最小 `planIndex`。
2. **列分配**（按组的 `firstOrder` 升序，即首次出现顺序）：维护本层已占列集合 `occ`。
   - 起始首选列 `want = group.main ? group.main.col : 0`（无父/根任务从最左列 0 起）。
   - `col = want; while (occ.has(col)) col++`（只向右找最左可用列；不向左回填、不跨层继承空列）。
   - `occ.add(col)`；建容器：
     - `key = stage:${level}:${col}:${roleKey}`（层内每列至多一个，键全局唯一且确定）。
     - `level`、`col`、`roleKey`、`mainKey = main ? main.key : null`、`name`、`icon`、`tasks = group.tasks`（已是 `byTime` 顺序）、`orderKey`。
   - 例：`角色4` 主父 `角色3b`（第 2 层列 1）→ 列 1 空 → 列 1；`角色5` 主父同为 `角色3b` → 列 1 已占 → 列 2（截图第 3 层）。同层 `角色3a` 主父 `角色1`（列 0）→ 列 0；`角色3b` 主父 `角色2`（列 1）→ 列 1。
   - 注：以上例子与 §4.5 夹具 `F` 的有效边全部连接相邻层，故新旧口径结果一致；§11 A13 追加的越层边 `T1→T9` 是验证新口径的关键用例（越层边不进 `mainCandidates`，但仍产生 `span` 链接）。
3. 本层容器按 `col` 升序排列；本层结束。
4. 全部层结束后 `K = max(所有容器.col) + 1`（非空计划 K ≥ 1），作为全画布统一列数；每行可有少于 K 个容器（空列留白）。DOM/`stages`/`index` 顺序 = 层升序 → 列升序；`index` 为全局容器序号（0 起）；`layout.nodes` = 按层 → 容器 → 容器内 `tasks`（即卡片网格 row-major）顺序展开。

## 4. 几何与尺寸取值表

### 4.1 常量（`src/client/viewmodel.ts` 导出；旧 `FLOW_LANE_*` / `FLOW_LANE_MIN_WIDTH` 删除或不再用于布局）

| 常量 | 值 | 用途 |
|---|---:|---|
| `FLOW_PADDING` | 12 | 画布四边内边距；列 0 `x=12`，最右容器右边距 12 |
| `FLOW_MIN_WIDTH` | 240 | 画布宽度下限 / 非有限宽度回落 |
| `FLOW_CARD_MIN_WIDTH` | 240 | 卡片最小宽度（容器最小宽与两列阈值由它推导） |
| `FLOW_CARD_GAP` | 6 | 卡片水平间距（两列之间）；网格内水平间距 |
| `FLOW_CARD_HEIGHT` | 56 | 卡片高（含边框，`box-sizing:border-box`） |
| `FLOW_CARD_ROW_GAP` | 12 | 卡片行间距（垂直） |
| `FLOW_CARD_ROW_STEP` | 68 | 行步进 = 56 + 12 |
| `FLOW_CARD_BAR_WIDTH` | 3 | 卡片左色条宽（既有） |
| `FLOW_STAGE_BORDER` | 1 | 容器边框宽 |
| `FLOW_STAGE_PAD_X` | 8 | 容器左右内边距（边框内侧） |
| `FLOW_STAGE_HEAD_HEIGHT` | 32 | 容器头高（含下边框，border-box） |
| `FLOW_STAGE_HEAD_GAP` | 8 | 容器头下沿到首行卡片顶的距离 |
| `FLOW_STAGE_PAD_BOTTOM` | 8 | 末行卡片底到容器内底的距离 |
| `FLOW_CONTAINER_MIN_WIDTH` | 258 | 容器最小宽 = 2×1 + 2×8 + 240 |
| `FLOW_CONTAINER_TWO_COL_MIN` | 504 | 容器宽 ≥ 504 且任务数 ≥ 2 时 2 列（504 = 2×1 + 2×8 + 2×240 + 6） |
| `FLOW_LEVEL_HEAD_HEIGHT` | 20 | 层头高 |
| `FLOW_LEVEL_HEAD_GAP` | 6 | 层头底到容器顶 |
| `FLOW_TIER_LEAD` | 26 | 层内容器顶偏移 = 20 + 6（`stage.y - tier.y`） |
| `FLOW_COL_GAP` | 28 | 列间距 |
| `FLOW_TIER_GAP` | 28 | 层（行）间距 |
| `FLOW_ROUTE_INSET` | 14 | 折线通道/走廊中线到边界距离 = `FLOW_COL_GAP/2` |
| `FLOW_PAD_ROUTE_X` | 6 | 顶部/底部内边距走线中线（= `FLOW_PADDING/2`） |
| `FLOW_ARROW_SIZE` | 8 | 箭头 8×8（既有） |
| `FLOW_BADGE_MIN_WIDTH` | 26 | 容器头 `×N` 徽标最小宽（既有） |
| `FLOW_BADGE_HEIGHT` | 18 | 容器头 `×N` 徽标高（既有） |
| `FLOW_STAGE_ICON_SIZE` | 16 | 角色图标 16×16（既有） |
| `FLOW_DRAG_THRESHOLD` | 4 | 拖拽起手阈值 px（保留 r82） |
| `FLOW_KEY_STEP` | 24 | 方向键平移步长 px（保留 r82） |
| `FLOW_ROLE_FALLBACK` | `'角色未记录'` | 角色键/名兜底（既有） |

派生值（不另立常量，实现直接按公式）：`headInnerTop = FLOW_STAGE_BORDER = 1`；`cardsTop = 1 + 32 + 8 = 41`；`containerMinH = 2×1 + 32 + 8 + 56 + 8 = 106`（rows=1）。

### 4.2 列宽、列 x 与画布宽（全局 K 列统一宽）

```
W = flowLayoutWidthOf(width);  C = W - 2*FLOW_PADDING = W - 24
minTotal = K*FLOW_CONTAINER_MIN_WIDTH + (K-1)*FLOW_COL_GAP      // = 258K + 28(K-1)
if (C >= minTotal) {
  colWExact = (C - (K-1)*FLOW_COL_GAP) / K
  colW = round2(colWExact)
  layout.width = W
} else {
  colWExact = FLOW_CONTAINER_MIN_WIDTH = 258
  colW = 258
  layout.width = 2*FLOW_PADDING + K*258 + (K-1)*28     // = 24 + 258K + 28(K-1)
}
colX(j) = round2(FLOW_PADDING + j*(colWExact + FLOW_COL_GAP))   // j = 0..K-1
```

- 放得下阈值（`W ≥ 24 + 258K + 28(K-1)`）：K=1 → W≥282；K=2 → W≥568；K=3 → W≥854；K=4 → W≥1140；通式 `W ≥ 282K + 28(K-1)`。
- 放不下时列宽恒 258（单列卡片恰好 240），画布横向撑宽为 `layout.width`，靠拖拽平移查看；**不竖排、不缩卡片、不出现原生横向滚动条**（`[data-flow-canvas]` `overflow:hidden` 保留）。
- 所有容器 `x = colX(col)`, `width = colW`, `height = 38 + 68*rows`；容器右缘最后列 `colX(K-1)+colW` 在 0.01 舍入内等于 `layout.width-12`。
- 数值辅助：`round2(n) = Math.round(n*100)/100`（与既有实现一致；测试断言用同一公式或固定夹具字面值）。

### 4.3 容器内网格与卡片几何

```
n = container.tasks.length
cols = (n >= 2 && colW >= 504) ? 2 : 1
rows = Math.ceil(n / cols)
innerW = colW - 2*FLOW_STAGE_BORDER - 2*FLOW_STAGE_PAD_X        // = colW - 18
cardW = cols === 1 ? round2(innerW)
                  : round2((innerW - FLOW_CARD_GAP) / 2)        // = round2((colW - 24)/2)
container.height = 2 + 32 + 8 + rows*56 + (rows-1)*12 + 8 = 38 + 68*rows
```

- 任务按 `byTime` 顺序 `i = 0..n-1` **row-major**：`card.row = Math.floor(i / cols)`，`card.col = i % cols`。
- 容器内相对坐标：`dx(col) = 1 + 8 + col*(cardW + 6) = 9 + col*(cardW+6)`；`dy(row) = 1 + 32 + 8 + row*68 = 41 + row*68`。
- 绝对坐标：`card.x = round2(stage.x + dx(card.col))`；`card.y = round2(stage.y + 41 + card.row*68)`；`card.width = cardW`，`card.height = 56`。
- FlowCanvas 渲染卡片时相对容器定位：`left = round2(card.x - stage.x)`，`top = round2(card.y - stage.y)`，`width = card.width`，`height = 56`。
- 两列阈值只看**取整后的容器宽** `colW`：`colW=504.00` → 2 列（`cardW=240.00`）；`colW=503.99` → 1 列（`cardW=485.99`）。`n=1` 永远 1 列（`cardW = colW-18`，宽卡也不拆）。容器内最多 2 列（无 3 列档）。

### 4.4 层行与总高

```
tier.y[0] = FLOW_PADDING = 12
tier.height[l] = 26 + max(container.height in tier l)          // = FLOW_TIER_LEAD + maxH
tier.y[l+1] = tier.y[l] + tier.height[l] + FLOW_TIER_GAP(28)
container.y = tier.y[level] + 26
layout.height = 24 + Σ tier.height[l] + 28*(tierCount-1)
              = tier.y[last] + tier.height[last] + 12
```

- `layout.height = 0`、`width = W`、`nodes/stages/stageLinks/levels = []` 当 `flow.nodes` 为空（非数组也按空处理）。空态不画层/容器/箭头，不应用 padding；`layout.width = W`（`flowLayoutWidthOf` 后）。
- 最小值示例：单层单容器单卡 `height = 24+106 = 130`（容器 y=38，底 144，下边距 12）。

### 4.5 黄金样例（截图映射夹具 `F`，W=1600 与 W=320）

夹具 `F`（`planIndex` 即下列顺序；角色 a=角色1、b=角色2、c=角色3、d=角色4、e=角色5；依赖）：

| 任务 | 角色 | 有效依赖边（任务级） |
|---|---|---|
| T1 (0), T2 (1) | a | — |
| T3 (2), T4 (3), T5 (4) | b | — |
| T6 (5), T7 (6) | c | T1→T6, T2→T7 |
| T8 (7) | c | T3→T8, T4→T8 |
| T9 (8), T10 (9) | a | T6→T9, T7→T10 |
| T11 (10), T12 (11) | d | T8→T11, T8→T12 |
| T13 (12), T14 (13) | e | T8→T13, T8→T14 |

层级：T1..T5=0；T6,T7,T8=1；T9..T14=2。容器（`stages` 顺序 / index / key / level / col / x / y / width / height / cols / rows / count）：

| idx | key | 角色 | 层 | 列 | x | y | width | height | cols | rows | count |
|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 | `stage:0:0:a` | 角色1 | 0 | 0 | 12 | 38 | 506.67 | 106 | 2 | 1 | 2 |
| 1 | `stage:0:1:b` | 角色2 | 0 | 1 | 546.67 | 38 | 506.67 | 174 | 2 | 2 | 3 |
| 2 | `stage:1:0:c` | 角色3 | 1 | 0 | 12 | 266 | 506.67 | 106 | 2 | 1 | 2 |
| 3 | `stage:1:1:c` | 角色3 | 1 | 1 | 546.67 | 266 | 506.67 | 106 | 1 | 1 | 1 |
| 4 | `stage:2:0:a` | 角色1 | 2 | 0 | 12 | 426 | 506.67 | 106 | 2 | 1 | 2 |
| 5 | `stage:2:1:d` | 角色4 | 2 | 1 | 546.67 | 426 | 506.67 | 106 | 2 | 1 | 2 |
| 6 | `stage:2:2:e` | 角色5 | 2 | 2 | 1081.33 | 426 | 506.67 | 106 | 2 | 1 | 2 |

层级行：`level 0 y=12 height=200`（maxH=174）；`level 1 y=240 height=132`；`level 2 y=400 height=132`；`layout.height=544`；`K=3`，`C=1576`，`colWExact=1520/3=506.666…`，`colW=506.67`；两列 `cardW=round2((506.67-24)/2)=241.34`；单列（idx3，T8）`cardW=round2(506.67-18)=488.67`。

卡片绝对几何（width=cardW，height=56）：

| 卡 | 容器 idx / row / col | x | y | width |
|---:|---|---:|---:|---:|
| T1 | 0 / 0 / 0 | 21 | 79 | 241.34 |
| T2 | 0 / 0 / 1 | 268.34 | 79 | 241.34 |
| T3 | 1 / 0 / 0 | 555.67 | 79 | 241.34 |
| T4 | 1 / 0 / 1 | 803.01 | 79 | 241.34 |
| T5 | 1 / 1 / 0 | 555.67 | 147 | 241.34 |
| T6 | 2 / 0 / 0 | 21 | 307 | 241.34 |
| T7 | 2 / 0 / 1 | 268.34 | 307 | 241.34 |
| T8 | 3 / 0 / 0 | 555.67 | 307 | 488.67 |
| T9 | 4 / 0 / 0 | 21 | 467 | 241.34 |
| T10 | 4 / 0 / 1 | 268.34 | 467 | 241.34 |
| T11 | 5 / 0 / 0 | 555.67 | 467 | 241.34 |
| T12 | 5 / 0 / 1 | 803.01 | 467 | 241.34 |
| T13 | 6 / 0 / 0 | 1090.33 | 467 | 241.34 |
| T14 | 6 / 0 / 1 | 1337.67 | 467 | 241.34 |

容器级箭头（10 条任务边 → 5 条链接；顺序 = 有效边首现；`edges` 为贡献边 keys）：

| # | key | kind | 角色对 | fromStage → toStage | fromIndex→toIndex | edges | d | upstreamDone |
|---:|---|---|---|---|---|---|---|---|
| 0 | `stage:0:0:a->stage:1:0:c` | straight | 角色1→角色3 | idx0→idx2 | 0→2 | T1->T6, T2->T7 | `M 265.34 144 L 265.34 266` | 贡献边全 true |
| 1 | `stage:0:1:b->stage:1:1:c` | straight | 角色2→角色3 | idx1→idx3 | 1→3 | T3->T8, T4->T8 | `M 800.01 212 L 800.01 266` | 同上 |
| 2 | `stage:1:0:c->stage:2:0:a` | straight | 角色3→角色1 | idx2→idx4 | 2→4 | T6->T9, T7->T10 | `M 265.34 372 L 265.34 426` | 同上 |
| 3 | `stage:1:1:c->stage:2:1:d` | straight | 角色3→角色4 | idx3→idx5 | 3→5 | T8->T11, T8->T12 | `M 800.01 372 L 800.01 426` | 同上 |
| 4 | `stage:1:1:c->stage:2:2:e` | down | 角色3→角色5 | idx3→idx6 | 3→6 | T8->T13, T8->T14 | `M 800.01 372 V 386 H 1334.67 V 426` | 同上 |

（`edges` 中 `T1->T6` 等为 `from->to` 任务键；路径坐标为 JS `round2` 结果，末尾 ±0.01 属舍入）

`F` 在 **W=320** 时：`W=320,C=296`，`minTotal=3*258+2*28=830 > 296` → 溢出模式 `colW=258`，`colX=[12,298,584]`，`layout.width=24+3*258+2*28=854`；`colW=258 < 504` → 所有容器单列（`cols=1, rows=n`），`cardW=240`，`dx=[9,255]`；容器高：角色1(L0) n=2→rows2→174、角色2(L0) n=3→rows3→242、角色3a(L1) n=2→rows2→174、角色3b(L1) n=1→rows1→106、角色1/角色4/角色5(L2) n=2→rows2→174；层高：L0=26+242=268，L1=26+174=200，L2=26+174=200；`tier.y=[12,308,536]`；`layout.height=24+268+200+200+56=748`（=536+200+12）。`F` 在 W=1600 中 `colW≥504` 才有 2 列；W=560 时 `K=3` 溢出（`W<854`），W=854 时 `C=830` 恰好放得下、`colW=round2(258)=258` 退回单列卡片（宽卡两列开关仍由 504 独立控制）。

主父口径核对（r84 修订）：`F` 的 10 条有效边全部是相邻层（`level → level+1`）边，因此 §3 的 level-1 候选集合 = 全部更早层父容器，§4.5 上述容器表/卡片表/链接表数值不受本次口径修订影响。§11 A13 追加的 `T1→T9` 为 `level 0 → level 2` 越层边：不进入 T9 的主父候选（T9 的 level-1 父容器只有 `T6` 所在的 `stage:1:0:c`，T10 的 level-1 父容器为 `T7` 所在的同一个 `stage:1:0:c`），T9/T10 仍同角色 + 同主父合并于 `stage:2:0:a`（列 0）；该越层边只新增第 6 条 `span` 链接并计入其 `upstreamDone`。若误把越层边当主父候选，T9 主父会变成 `stage:0:0:a`（col0，orderKey 0），与 T10 拆容器，A13 的路径断言即失败。

## 5. 容器级箭头与路由

### 5.1 归并

按 `validEdges` 顺序遍历，得到 `containerOf(edge.from)` / `containerOf(edge.to)`（每任务恰属一个容器）：

- 若 `fromStage.key === toStage.key`（同容器内任务依赖，含自环/环）→ **跳过，不产生箭头**（关系仍体现在卡片 `↑N` 与 pending 文案上）。
- 否则按容器对 `pairKey = fromStage.key + '->' + toStage.key` 归并；已存在则把边键 `${from}->${to}` 追加到该链接的 `edges`，并 `upstreamDone = upstreamDone && (edge.upstreamDone !== false)`；首次出现则新建链接：
  - `key = pairKey`、`fromStage`、`toStage`、`fromIndex = fromStage.index`、`toIndex = toStage.index`、`fromLevel = fromStage.level`、`toLevel = toStage.level`、`fromCol = fromStage.col`、`toCol = toStage.col`、`fromTask = edge.from`、`toTask = edge.to`（首条贡献边）、`edges = [\`${from}->${to}\`]`、`upstreamDone = edge.upstreamDone !== false`。
- 链接顺序 = 容器对首次出现顺序。`kind`：
  - `toLevel > fromLevel + 1` → `'span'`
  - `toLevel === fromLevel + 1` 且 `toCol === fromCol` → `'straight'`
  - `toLevel === fromLevel + 1` 且 `toCol !== fromCol` → `'down'`
  - `toLevel === fromLevel` → `'same'`（仅环兜底行内可出现；`fromStage !== toStage` 保证同行不同列）
  - `toLevel < fromLevel` 在上面的层级算法下不可达；防御性按 `toLevel === fromLevel` 处理为 `'same'`（路由公式仍以两端实际坐标为准，不抛错）。

### 5.2 几何（全部取绝对值，坐标 `round2`）

记源容器 `s`（`sx = round2(s.x + s.width/2)`、`sTop = round2(s.y)`、`sBottom = round2(s.y + s.height)`），目标容器 `t`（`tx = round2(t.x + t.width/2)`、`tTop = round2(t.y)`）。容器坐标为 §4.4 的绝对坐标（`container.y = tier.y + 26`）。

| kind | 条件 | path `d` | 说明 |
|---|---|---|---|
| `straight` | 相邻层同列 | `M {sx} {sBottom} L {tx} {tTop}`（`sx = tx` 同列同宽） | 容器底边中点垂直向下到目标容器顶边中点 |
| `down` | 相邻层不同列 | `yc = tier.y[fromLevel] + tier.height[fromLevel] + 14`；`M {sx} {sBottom} V {yc} H {tx} V {tTop}` | 先下行到源层下方行间隙中线，再水平到目标列中心，再下行穿过目标层头到目标容器顶 |
| `span` | 跨 ≥2 层 | `y1 = tier.y[fromLevel] + tier.height[fromLevel] + 14`；`y2 = tier.y[toLevel] - 14`；`gx = toCol > 0 ? colX(toCol) - 14 : (K > 1 ? colX(0) + colW + 14 : layout.width - 6)`；`M {sx} {sBottom} V {y1} H {gx} V {y2} H {tx} V {tTop}` | 从源底垂直下到源层下行间隙 → 沿列间隙/侧边走廊竖直穿过中间各层 → 到目标层上方行间隙 → 水平到目标列中心 → 下行进入目标顶 |
| `same` | 同层不同列 | `yA = tier.y[fromLevel] === 12 ? 6 : tier.y[fromLevel] - 14`；`M {sx} {sTop} V {yA} H {tx} V {tTop}` | 从源容器顶边中点向上进入本层上方走廊（首层走顶部内边距中线 y=6；其余层走上一层与本层间 28px 间隙中线），水平到目标列中心后向下进入目标容器顶 |

- 走廊安全性：`y1`、`yc` 落在行间隙（28px 带的中线，上下各余 14px）；`y2` 落在目标层上方行间隙中线；`yA` 落在层上方间隙中线或顶部 12px 内边距中线（y=6）。`gx` 落在两个等宽列之间 28px 列间隙中线（`toCol>0` 取目标列左侧间隙），或 K>1 时列 0 与列 1 之间间隙中线，或 K=1 时画布右内边距中线 `layout.width-6`（容器右缘 = width-12，走廊在其右 6px，远离卡片）。路径只走“容器外 + 间隙/内边距”，不穿过任何卡片/容器内部。
- 同层多箭头共用同一 `yA` 水平线可能重叠（如 A→B 与 B→A），方向由 `marker-end` 箭头区分，允许；不额外分配车道。
- `straight` 的垂直段穿过源行下方间隙与目标层头区域；`down`/`span` 的末段（`V {tTop}`）也穿过目标层头区域。层头文字块 `[data-flow-tier-head]` 以 `z-index:4` + 画布底色背景**盖在**箭头之上（见 §8），箭头可从文字背后经过后被恢复显示，保证层头可读。
- 每条容器级链接只画一条 `<path>`；箭头用既有 marker（`auto-team-flow-arrow-${instanceId}-done/-undone`，8×8，`orient="auto-start-reverse"`，`refX=8, refY=4`，userSpaceOnUse）。`upstreamDone=true` 实线 + done 箭头（成功色），`false` 虚线 `6 4` + undone 箭头（次文字色）；线宽 2、`fill:none`、圆头圆角。
- 无效/缺失 `flow.edges` → `stageLinks=[]`；未定义/空 `upstreamDone` 按已完成。

## 6. 平移、键盘与焦点（保留 r82，新增焦点可见性修正）

- 视口 `[data-flow-viewport]` 宽高 = `layout.width` × `layout.height`，`transform: translate3d(pan.x, pan.y, 0)` 由命令式 paint 写入；`[data-flow-canvas]` 量宽高、`max-height:480px`、`overflow:hidden`、`touch-action:none`、`user-select:none`、`cursor:grab`（可平移时）。
- `bounds = flowPanMaxOf(layout.width, layout.height, size.width, size.height)`；`canPan = nodes.length>0 && size.width>0 && size.height>0 && (maxX>0 || maxY>0)`；`pan` 始终 `clampFlowPan(pan, maxX, maxY)`。数据刷新/尺寸变化只夹紧，不重置；`empty` 时重置为 `{0,0}`。
- **保留** `flowDragMoved`（累计位移 ≥4px 才起手；<4px 不写 transform、不抑制点击）、指针 1:1 跟随、仅抑制拖动后一次 `click`（`onClickCapture` 捕获阶段 + 0ms 兜底）、超过阈值时 `[data-can-pan][data-dragging]`，未移动时不吞卡片 click。
- **保留** `flowPanByKey`：画布 `tabIndex=canPan?0:-1`；仅 `event.target === currentTarget` 时 ArrowLeft/Right/Up/Down 每步 24px、Home/r/R 复位；`Escape` 不处理；双击空白复位；`flowDragMoved(dx,dy)`/`clampFlowPan` 语义不变。
- **保留** 复位：`复位视图` 按钮（`disabled={!panned}`；panned 时可用），`resetPan(animate)` 置 0，`animate` 时 180ms `[data-resetting]` 过渡（`prefers-reduced-motion: reduce` 无过渡），复位后焦点回画布 `[data-flow-canvas]`。
- **r84 新增（a11y 修正，纯函数 + onFocus 调用）**：多行/横向溢出后，Tab 到视口外的任务卡会因 `overflow:hidden` 而不可见。新增 `flowRevealPan(pan, bounds, target, size)` 在视口尺寸 `size.width>0 && size.height>0` 时把目标平移进可视区（`target = { x, y, width, height }` 为卡片绝对值；余量 4px；非有限 target/size 时直接返回 `clampFlowPan(pan, bounds.maxX, bounds.maxY)`）：
  ```
  // 与 flowPanByKey 一致：pan ∈ [-bounds.maxX, 0] × [-bounds.maxY, 0]
  revealX:
    lo = 4 - target.x                                   // 下限：左缘至少露出 4px
    hi = size.width - (target.x + target.width + 4)     // 上限：右缘至少露出 4px（hi < lo 表示目标比视口宽）
    if (hi < lo) want = lo                              // 目标超宽：左对齐 4px
    else if (pan.x < lo) want = lo
    else if (pan.x > hi) want = hi
    else want = pan.x
  revealY 同构：lo = 4 - target.y; hi = size.height - (target.y + target.height + 4)
  return clampFlowPan({ x: wantX, y: wantY }, bounds.maxX, bounds.maxY)
  ```
  `flowRevealPan` 返回 `FlowPan`；`FlowCanvas` 在卡片 `onFocus` 时调用 `flowRevealPan(pan, bounds, cardRect, size)`，若结果与当前 pan 任一坐标差 >0 则更新 pan 并 `paint`（不改变点击/拖动逻辑，不抢焦点）。单测：焦点进视口外右侧/下侧卡片后 `pan` 变化使卡片（含 4px 余量）落入 `[-pan.x, -pan.x+size.width] × [-pan.y, -pan.y+size.height]`；可见卡片不变；目标宽/高超过视口时按 lo 左/上对齐后再 clamp；`size` 任一为 0 返回当前 clamp 后的 pan；`bounds` 全 0 时返回 `{0,0}`。迁移 `r82` 文件保留既有「只夹紧不重置」断言，r84 QA 覆盖触发路径。
- `HOST` 验证边界：本设计为真机/无头验证提供选择器、坐标与文案；实现方/QA 需在可用无头浏览器实际渲染 `F` 夹具（或挂载面）至少走一遍：点击卡片、拖动平移、方向键平移、Home 复位、Tab 聚焦并触发 reveal，记录截图或断言（无法实跑时标注「未验证」）。

## 7. 文案、ARIA 与状态矩阵

### 7.1 文案表（可见文本逐字；变量用 `{}`）

| 位置 | 条件 | 可见文本 | `aria-label` / `title` |
|---|---|---|---|
| 区块 | 恒有 | — | `section[data-region="task-flow"]` `aria-label="依赖流程图"` |
| 画布 `[data-flow-canvas]` | 空计划（无任务） | — | `role="group"`，`aria-label="依赖流程图，暂无任务"` |
| 画布 | 非空 | — | `依赖流程图，共 {R} 层（依赖层级）、{C} 个角色容器、{N} 个任务；每层自上而下，同一层内角色容器从左到右` +（`stageLinks.length>0`）`；实线箭头表示上游已完成，虚线表示上游未完成` +（`canPan`）`；可拖动平移，方向键移动，Home 键复位` |
| 层头 | 每层 | `第 {level+1} 层` | `role="heading" aria-level="3"`，`aria-label="第 {level+1} 层：{containerCount} 个角色容器，{count} 个任务"` |
| 容器头 | 每个容器 | 16px 角色图标（`aria-hidden`）+ 角色显示名（`title=name`）+（`count>1`）`×{count}` | `role="heading" aria-level="4"`，`aria-label="第 {level+1} 层角色容器：{name}，共 {count} 个任务{，全部完成}"`（`allDone` 为 true 追加 `，全部完成`） |
| 卡片 | 每个任务 | 既有两行结构不变：`{roleText} · {taskTitle}` / `{durationText}`、`↑{upstream}`（>0）、状态胶囊（`statusIcon` + `statusText`）、`↗`（跳转可用时） | 既有 `title` 与 `aria-label` 不变；`aria-label` 需含任务标题与状态（沿用现有）；`data-flow-row/col` = 容器内网格行列；不可跳转时 `↗` `visibility:hidden` |
| 图例 | `R>1` 时含层段；`stages.length>1` 时含容器段；`stageLinks.length>0` 时含线型段；三者皆否不渲染 `[data-flow-legend]` | `自上而下 = 依赖层级` / `同层同一角色的任务 = 一个角色容器` / `实线 = 上游已完成` / `虚线 = 上游未完成` | `title` 拼接同文本，接缝空格，例：`自上而下 = 依赖层级；同层同一角色的任务 = 一个角色容器；实线 = 上游已完成；虚线 = 上游未完成`（仅当 ≥2 段） |
| 空态 `[data-flow-empty]` | `nodes` 空 | `计划里还没有任务，落盘后这里会按依赖层级列出任务` | — (`<p>`) |
| 平移工具条（`canPan`） | 恒显 | 提示 `拖动平移`；按钮 `复位视图` | 提示 `title="方向键平移 24px"`；按钮 `title="复位视图（Home）"`、`disabled={!panned}` |

禁止残留旧文案（FlowCanvas 与 viewmodel 流程图区 grep 为 0）：`角色流程`、`角色列`、`同一角色的任务在同一列`、`按角色列出任务`、`链路流程`、`按链路列出任务`、`第 {n} 列`、`上一阶段`、`上一波次`、`并排的多个角色列`、`[data-legend-lanes]`、`[data-flow-lane-index]`、`laneRoles`、`laneIndex`。

### 7.2 状态矩阵

| 控件/区域 | 空 | 加载 | 有数据 | 失败 | 禁用 |
|---|---|---|---|---|---|
| 画布/整体 | `nodes=[]`：仅 `<p data-flow-empty>`「计划里还没有任务，落盘后这里会按依赖层级列出任务」；无层/容器/箭头/图例/工具条；`tabIndex=-1` | 不归 FlowCanvas：`flow` 由挂载面同步传入。数据加载/失败由 `HistoryTab`/`TasksTab`/`LibraryPage` 既有分支负责，本次不改；若挂载面在加载/失败期传空或部分 `flow`，照实渲染传入数据，不伪造空态文案，不新增 loading/error 文案 | 渲染 §4/§5/§8 | 同加载；FlowCanvas 无异步、无失败态 | 整体无禁用态；局部禁用见下 |
| 任务卡（button） | 不渲染 | 不归本组件 | 可点；hover 底色 layer-2 + 边框；active layer-2；focus-visible 2px business 轮廓；`↗` 可跳转可点，不可跳转 `visibility:hidden`；`status` 胶囊按 tone 色 + 文字 + 图标 | 不适用 | 仅「跳转不可用」用既有隐藏 `↗`，卡片本身不禁用（点击仍 `selectTask`） |
| 复位按钮 | 不渲染工具条 | — | `panned=true` 可用：点击复位，focus-visible 2px business 轮廓，`title="复位视图（Home）"` | — | `panned=false`：`disabled`，`not-allowed` 指针，透明度 0.5，仍占位不跳版；文案不变 |
| 拖拽/平移 | 不可平移（`canPan=false`，tabIndex=-1，cursor 默认） | — | 可平移时 `grab`；拖动 ≥4px 起手 `grabbing`；<4px 不触发 click 抑制、不写 transform；松手回 `grab`；平移被 clamp；键盘/Home/双击空白复位 | — | 无 |
| 箭头 | 无 path、无图例线型段 | — | 每条容器对 1 条 path；`upstreamDone=true` 实线 + done 箭头；`false` 虚线 6 4 + undone 箭头；hover/active 无（不可交互） | — | 无 |
| 层头/容器头 | 不渲染 | — | 层头为静态文本；容器头静态；容器 `allDone` 仅影响 `aria-label` 后缀 | — | 无 |

视觉区分：禁用 = `opacity .5` + `not-allowed` + `disabled` 属性；失败不归本组件；加载不归本组件（由挂载面各自既有骨架/文案）。本组件内不新增加载/失败态，避免复制 owner。

### 7.3 颜色与可达性

| 语义 | 用途 | 必须使用的 token | 约束/自查 |
|---|---|---|---|
| 正文/标题 | 卡片标题、容器名 | `--dsw-alias-label-primary` on `--dsw-alias-bg-layer-1/2` | 对比度 ≥ 4.5:1（WCAG AA 正文） |
| 次级说明 | 层头、图例、卡片角色/时长/`↑N`、状态 neutral 文字 | `--dsw-alias-label-secondary` on `--dsw-alias-bg-base/layer-1/2` | ≥ 4.5:1；11px/12px 小字不得使用更低的 tertiary 作为信息文字 |
| 分隔符/装饰 | `·`、不可用 `↗` 占位 | `--dsw-alias-label-tertiary` | 非信息内容；`↗` 仍用 secondary |
| 容器/卡片面 | 面板与分组边界 | 容器/卡片 `--dsw-alias-bg-layer-1` + 1px `--dsw-alias-border-l2`；容器头/层头底 `--dsw-alias-bg-layer-2`；画布 `--dsw-alias-bg-base` | 表面/分隔对比不承担唯一信息；容器与画布另由边框与圆角区分 |
| 成功/已完成 | 实线箭头、done 箭头、success 胶囊 | `--dsw-alias-state-success-primary`（文字 tone 及 10% tint/40% 边） | 文字 ≥ 4.5:1；图形对底色 ≥ 3:1 |
| 业务/运行 | business 胶囊、focus 轮廓 | `--dsw-alias-state-business-primary` | focus 2px solid offset 2px，对相邻色 ≥ 3:1 |
| 警示/待处理 | warn 胶囊、pending `↑N` 文字 | `--dsw-alias-state-warning-primary` | 文字 ≥ 4.5:1；`↑N` 仍带数字不只颜色 |
| 错误/危险 | danger 胶囊 | `--dsw-alias-state-danger-primary` | 文字 ≥ 4.5:1 |
| 未完成虚线/undone 箭头 | 虚线 | `--dsw-alias-label-secondary` | 对底色 ≥ 3:1；同时以虚线 6 4 区别于实线（不仅靠颜色） |

- 状态胶囊仍由 `node.tone` + `statusIcon` + `statusText` 三者共同表达（颜色不是唯一信息）。
- 动效只用于状态变化：卡片 hover/active 背景/边框 160ms；复位平移 180ms ease（`[data-resetting]`，到时移除）；`prefers-reduced-motion: reduce` 时全部为 0/无 transition（含 reset）；不新增循环/脉冲/入场动画。
- 窄宽 320px：不依赖横向滚动条；`W=320` 时 K=1 画布宽 320（`colW=296, cardW=278`，单列无溢出），K≥2 画布宽 `24+258K+28(K-1)`（K=2→568、K=3→854）由拖拽平移 + 焦点 reveal 查看；所有按钮/卡片命中区 ≥ 24px（卡片 56 高、复位按钮 min-height 24、宽 ≥ 48）；文本单行省略并给 `title`（容器名、卡片标题）；K 很大时层内空列只留白不渲染占位。

## 8. DOM 结构、data 钩子与样式契约（`FlowCanvas.tsx` / `styles.ts`）

### 8.1 结构（`data-*` 钩子全部须在 FlowCanvas 产出，`styles.ts` 不得有孤立选择器）

```
section[data-region="task-flow"][aria-label="依赖流程图"]
├─ (canPan) div[data-flow-toolbar]
│   ├─ span[data-flow-pan-hint][title="方向键平移 24px"] 拖动平移
│   └─ button[data-flow-reset][disabled=!panned][title="复位视图（Home）"] 复位视图
├─ div[data-flow-canvas][data-can-pan][data-dragging][data-resetting][tabindex][role=group][aria-label]
│   ├─ (empty) p[data-flow-empty]
│   ├─ div[data-flow-viewport][style: width/height/transform] ref
│   │   ├─ svg[data-flow-edges][aria-hidden="true"][focusable="false"]
│   │   │   ├─ defs > marker#auto-team-flow-arrow-{instanceId}-done[data-flow-arrow="done"]
│   │   │   ├─ defs > marker#auto-team-flow-arrow-{instanceId}-undone[data-flow-arrow="undone"]
│   │   │   └─ path[data-flow-stage-link={link.key}][data-flow-link-kind={kind}]
│   │   │        [data-flow-link-from-stage={fromStage}][data-flow-link-to-stage={toStage}]
│   │   │        [data-flow-link-from-level={fromLevel}][data-flow-link-to-level={toLevel}]
│   │   │        [data-flow-link-from={fromTask}][data-flow-link-to={toTask}]
│   │   │        [data-upstream-done={String(upstreamDone)}][d={link.d}][marker-end=url(#markerId)]
│   │   └─ layout.levels.map(level) →
│   │       div[data-flow-tier={level}][style: left:0; top:tier.y; width:layout.width; height:tier.height]
│   │         ├─ div[data-flow-tier-head][role=heading][aria-level=3][aria-label=…] 第 {level+1} 层
│   │         └─ level.stages.map(stage) →
│   │             div[data-flow-stage={key}][data-flow-stage-index={index}][data-flow-level={stage.level}]
│   │                [data-flow-container-col={stage.col}][style: left:stage.x; top:26; width:stage.width; height:stage.height]
│   │               ├─ div[data-flow-stage-head][role=heading][aria-level=4][aria-label=…]
│   │               │   ├─ span[data-flow-stage-icon] (16px svg, aria-hidden)
│   │               │   ├─ span[data-flow-stage-name][title={name}] {name}
│   │               │   └─ (count>1) span[data-flow-stage-count] ×{count}
│   │               └─ stage.nodes.map(card) →
│   │                   button[data-flow-node={id}][data-status={status}][data-tone={tone}]
│   │                     [data-flow-stage-index={stage.index}][data-flow-row={card.row}][data-flow-col={card.col}]
│   │                     [data-flow-node-text? 既有][data-member-jump][data-member-id]
│   │                     [title][aria-label][style: left:round2(card.x-stage.x); top:round2(card.y-stage.y); width:card.width; height:56]
│   │                     > [data-flow-node-title] {roleText}{sep}{taskTitle} / [data-flow-node-meta] {durationText} ↑{upstream} status ↗
│   └─ (R>1 || stages.length>1 || links>0) p[data-flow-legend][title=…]
│       ├─ (R>1) span[data-legend-levels="rows"] 自上而下 = 依赖层级
│       ├─ (stages.length>1) span[data-legend-containers="role"] 同层同一角色的任务 = 一个角色容器
│       ├─ (links>0) span[data-legend-line="solid"] 实线 = 上游已完成
│       └─ (links>0) span[data-legend-line="dashed"] 虚线 = 上游未完成
```

- 既有卡片内部子钩子（`data-flow-node-title` / `meta` / `dep` / `status` / `jump` / `member-jump` 等）与 `KEY_ACTIONS` 键盘语义保持原样；移除 `[data-flow-lane-index]`；新增 `[data-flow-tier]`、`[data-flow-tier-head]`、`[data-flow-level]`、`[data-flow-container-col]`、`[data-flow-link-from-stage]`、`[data-flow-link-to-stage]`、`[data-flow-link-from-level]`、`[data-flow-link-to-level]`；`[data-flow-stage]` 的 `data-flow-stage-index` 仍为全局容器序号。
- React 列表 key：层 `tier.key`、容器 `stage.key`、卡片 `card.node.id`、链接 `link.key`；SVG marker 的 id 以既有 `instanceId` 隔离，避免多实例冲突；`url(#…)` 同实例。
- 滚动/裁切：`[data-flow-viewport]` 绝对定位的层行/容器/卡片全部在其内；画布 `overflow:hidden`，由 pan 打开可见区域；`[data-flow-edges]` 覆盖视口 `inset:0`，`overflow:visible`，`pointer-events:none`，坐标与层/容器坐标系一致（视口左上为原点）。toolbar 在画布外不随 pan 移动。
- 选中/点击：卡片 `onClick` 仍优先跳转成员（可跳时），否则 `onSelectTask(node.id)`；不含假乐观状态。
- 重渲染与焦点：既有「轮询重绘后原聚焦卡片若不在 layout 中则焦点回画布」保留；卡片 key 稳定（任务 id），DOM 顺序按层→容器→卡片 row-major（Tab 顺序即此顺序）。

### 8.2 样式改动（`src/client/styles.ts` task-flow 段）

- 必改：
  - `[data-flow-canvas]` 既有属性保留（`border 1px border-l1`、`radius var(--dsw-radius-sm,8px)`、`bg var(--dsw-alias-bg-base)`、`max-height:480px`、`overflow:hidden`、`touch-action:none`、`user-select:none`）；`[data-can-pan="true"]` → `cursor:grab`，`[data-dragging="true"]` → `grabbing`；focus-visible 2px business offset -2px。
  - `[data-flow-viewport]` `position:relative`（transform 内联）。
  - `[data-flow-tier]` `position:absolute; left:0;` 无 z-index（不建层叠上下文，保证卡片可盖住箭头、层头可盖箭头）。
  - `[data-flow-tier-head]` `position:absolute; left:12px; top:0; height:20px; display:inline-flex; align-items:center; z-index:4; padding-right:8px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-secondary); font:var(--dsw-font-xxxs-11, 11px/16px sans-serif); font-weight:500;`（`font:` 简写 token，禁止 `font-size`；背景与画布同色用来遮挡穿过的箭头，保持层头可读）。
  - `[data-flow-stage]` `position:absolute; box-sizing:border-box; border:1px solid var(--dsw-alias-border-l2); border-radius:var(--dsw-radius-sm,8px); background:var(--dsw-alias-bg-layer-1);`（不设 z-index）。
  - `[data-flow-stage-head]` `position:absolute; left:0; top:0; width:100%; height:32px; box-sizing:border-box; display:flex; align-items:center; gap:6px; padding:0 8px; z-index:1; border-bottom:1px solid var(--dsw-alias-border-l1); border-radius:var(--dsw-radius-sm,8px) var(--dsw-radius-sm,8px) 0 0; background:var(--dsw-alias-bg-layer-2);`（旧 36px 高改为 32px）。
  - `[data-flow-stage-icon]` 16×16 `color:var(--dsw-alias-label-secondary)`，flex 0 0 auto；`[data-flow-stage-name]` `font:var(--dsw-font-xs-13, 13px/20px sans-serif); font-weight:600; color:var(--dsw-alias-label-primary); flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;`；`[data-flow-stage-count]` `height:18px; min-width:26px; box-sizing:border-box; display:inline-flex; align-items:center; justify-content:center; padding:0 6px; border-radius:999px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-secondary); font:var(--dsw-font-xxxxs-12, 12px/18px sans-serif); font-weight:600; flex:0 0 auto;`（旧 `.stage-badge` 选择器替换为 `[data-flow-stage-count]`，删除编号徽标）。
  - `[data-flow-edges]` `position:absolute; inset:0; z-index:2; overflow:visible; pointer-events:none;`；`[data-flow-stage-link]` `fill:none; stroke:var(--dsw-alias-label-secondary); stroke-width:2; stroke-dasharray:6 4; stroke-linecap:round; stroke-linejoin:round;`；`[data-flow-stage-link][data-upstream-done="true"]` `stroke:var(--dsw-alias-state-success-primary); stroke-dasharray:none;`；`[data-flow-arrow="undone"] path` fill secondary；`[data-flow-arrow="done"] path` fill success。
  - 卡片 `[data-flow-node]` 既有规则保留（absolute、z-index:3、hover/active/focus-visible、`:disabled` 不需新增、色条 `::before`、两行布局、状态 tone 规则）；只确保 `box-sizing:border-box` 与高度 56 一致。
  - `[data-flow-legend]` 既有规则保留；`[data-legend-line="solid"]` success 实线，`[data-legend-line="dashed"]` dashed 中性色；新增 `[data-legend-levels]`/`[data-legend-containers]`/`[data-flow-tier-head]` 同用 `font:var(--dsw-font-xxxs-11, 11px/16px sans-serif)`、secondary、不换行溢出用 `flex-wrap:wrap` 在 legend 上（已有）。删除 `[data-legend-lanes]` 规则。
  - 空态 `[data-flow-empty]` 保留（`margin:0; padding:12px 0; color:var(--dsw-alias-label-tertiary)` 改为 `--dsw-alias-label-secondary` 以满足正文 4.5:1；字号沿用 `font:var(--dsw-font-xxxxs-12, 12px/18px sans-serif)`；`data-flow-empty` 在画布内 padding 12；若实现把空态放在 padding 内，保持视觉可读即可——值固定为 `padding:0 0 0 12px`? 采用旧值 `padding:12px 0; margin:0` 并在空态容器补 `padding:12px`? 结论：`[data-flow-empty]{margin:0;padding:12px;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxxxs-12, 12px/18px sans-serif)}`）。
  - toolbar / pan hint / reset 按钮规则沿用 r82（min-height 24、1px border-l1、radius xs、12px xxs、`font:` 简写、transition 160ms、disabled opacity .5 not-allowed、focus-visible 2px business、reset `[data-resetting="true"]` 180ms ease；reduced-motion 关闭过渡）。
- 全局约束：不新增 `font-size` 声明；只用宿主 token（颜色/圆角/字体/间距 token 已存在者）；卡片和容器不使用魔法 px 以外的运行时计算（几何内联 style 由 layout 给）；所有新增选择器都须在 FlowCanvas DOM 命中（`test/r62-ui-hygiene` 风格检查）。

## 9. 退化规则（逐项）

| 场景 | 行为（精确） |
|---|---|
| 空计划（`flow.nodes` 空/缺失/非数组） | `width=W`（`flowLayoutWidthOf`，最小 240）、`height=0`、`nodes/stages/stageLinks/levels=[]`；仅空态文案；无工具条、无层/容器/箭头/图例；`flowLayoutOf` 不抛错 |
| 无边 / `edges` 缺失 / 非数组 / `null` / 全无效 | `validEdges=[]` → 所有节点 level 0（单层 `tierCount=1`）；每个任务无主父，按 `(roleKey, null)` 分组：同角色一个容器；容器顺序 = 角色在 `rowTasks`（`byTime`）首现顺序，列 0,1,2… 依次占位（根 want=0 扫描右移）；`stageLinks=[]`；图例仅在容器数 >1 时显示容器段，不显示层段/线型段；仍渲染层头「第 1 层」与容器框（**不是** r82 的独立角色列，保留容器头/网格/边框） |
| 单角色（无环 DAG，任意多任务/多依赖） | 每层一个容器，全部 `col=0`，`K=1`；无环时每个非根任务都有紧邻上一层父容器，且该层唯一容器即其 `main`（同层同主父同角色合并）；宽度 `W`（放得下时 `colW=W-24`），`W<282` 时 `colW=258, layout.width=282`；所有箭头为同列垂直/跨层 span（gx = `layout.width-6`，画布右内边距走廊）。**环兜底尾行例外**：主父仍只取 level-1 候选，同一角色在尾行可能因 `main` 不同（有 level-1 父容器 vs 候选为空 `null`）拆成多容器，按 §3 与「有环」行处理，不保证每层一个容器 |
| 有环 / 环+下游 | Kahn 已定层保持；剩余节点（环内 + 被环阻塞下游）统一放 `tailLevel = max(已定层, -1)+1` 作为最后一层，行内按 `planIndex` 稳定；该层内任务有效边为同层 `kind:'same'`（走本层上方走廊 `yA`），同容器内的依赖不产生箭头；不抛错、不递归、不死循环；确定性可重复 |
| 无时间 / 仅部分有 `startAt` | 不影响层号、容器分组、列与容器几何；仅影响层内 `rowTasks` 排序与容器内卡片顺序/`row/col`：有 `startAt` 在前、无时间排后按 `planIndex`；同一容器顺序变化只改变卡片位置/容器 rows（当 cols 固定）不改变跨容器归属（主父/角色键不变） |
| 窄宽 `<240px` / `W=240` | `flowLayoutWidthOf` 夹到 240；`C=216`。K=1 且 `216<258` → 溢出模式 `colW=258, layout.width=282`，卡片 240，画布可横向/纵向拖拽平移（`canPan` 由实测视口与 layout 差决定） |
| 窄宽 `W=320`（K=1 / K≥2） | K=1：`C=296≥258` → `colW=296`，`cardW=278`（单列），`layout.width=320`；K=2：`C=296<544` → `colW=258, colX=[12,298], layout.width=568`，`cardW=240`；K=3：`layout.width=854`（见 §4.5）；不缩到 240 以下、不重叠、不竖排、不触发原生横向滚动；超出部分由拖拽 + 方向键 + 焦点 reveal 查看 |
| 容器宽不足 504 / 任务数 1 | 一律单列：`cols=1, cardW=colW-18`；`n=1` 永远单列 |
| 无角色字段 / 字段全空白 | `roleKey=roleName=FLOW_ROLE_FALLBACK='角色未记录'`；同层同主父的此类任务合并进“角色未记录”容器；`roleId` 有空白差异先 `trim()` 再判空 |
| 重复边 / 悬空边 / 自环 | 不进入 `validEdges`（重复 pair 留首条；`from===to`、任一端不在 `byId` 丢弃）；不影响层/容器/容器箭头；卡片 `upstream` 仍按既有 raw 规则（自环/悬空跳过，重复未去重） |
| 全部取消/跳过 | 节点仍保留在层/容器/卡片中，`count` 不变，`allDone` 仅当全部状态为 done 才 true；箭头 `upstreamDone` 按边输入；不因非 done 删除节点 |
| 超大任务数 | `rows=Math.ceil(n/cols)` 线性；`layout.height` 线性增长；无栈溢出/无 NaN；数值均 `Number.isFinite` |
| 非有限宽度/坐标 | `flowLayoutWidthOf` 回 240；平移 `flowPanMaxOf`/`clampFlowPan` 沿用非有限按 0 处理（保留 r82） |

## 10. 改动清单（实现方直接照做）

1. `src/client/viewmodel.ts`：
   - 常量区（当前 :2877-2905）：按 §4.1 增改；删除不再用的 `FLOW_LANE_MIN_WIDTH`、`FLOW_LANE_GAP`、`FLOW_LANE_ROW_GAP`（若其它文件引用，用 grep 验证后一并迁移；`FlowCanvas` 只应引用 `FLOW_DRAG_THRESHOLD`/`FLOW_KEY_STEP`/`FLOW_*` 新常量/`flowDragMoved`/`flowPanMaxOf`/`clampFlowPan`/`flowPanByKey`/`flowRevealPan`）。`FLOW_CARD_MIN_WIDTH` 保留（240）。
   - 类型（当前 :2946-3108）：按 §2/§4 修改 `FlowStageView`（新增 `roleKey/level/col/mainKey?`，移除 `laneIndex/laneRoles/displayIndex`；`headHeight=32`、`headWidth=width`、`cols:1|2`）、`FlowStageLinkView`（§5 新字段与 kind）、`FlowCardView`（必要字段保持；`level` 可加可不加，若加须同步测试）、`FlowLayout` 增加 `levels: FlowLevelView[]`，新增 `FlowLevelView`、`FlowStageLinkKind`；`FlowStageLinkView.fromIndex/toIndex` 变为容器 `stage.index`（语义文档化）。保留 `FlowView` 类型不变。
   - `flowLayoutOf(flow, width)`（:3220）：完全按 §2–§5 重写（分层 → 分组/列 → 宽度/几何 → 卡片 → 层行 → 容器链接与路由；空输入早退）。`flowLayoutWidthOf`、`flowRoleNameOf`、`flowStartOf`、`flowEndOf`、`byTime`、`round2`、图标表沿用。新增纯函数 `flowRevealPan`（§6）并导出；`flowDragMoved`/`flowPanMaxOf`/`clampFlowPan`/`flowPanByKey` 语义保持（如常量换名不影响它们）。
2. `src/client/views/FlowCanvas.tsx`：
   - 按 §8.1 改渲染结构（层行/层头/容器/容器头 ×徽标/箭头属性/图例分段/空态文案/aria 文案，删 `data-flow-lane-index` 与旧文案）。
   - 保留全部平移逻辑（refs、rAF paint、ResizeObserver、指针事件、click 捕获抑制、键盘、双击、复位、empty 重置、卸载清理、焦点回落）；卡片 `onFocus` 调 `flowRevealPan` 并 paint（§6）。保持 props 签名不变，不新增 `useEffect` 依赖漏项。
   - `useMemo` 依赖仍 `[flow, size.width>0 ? size.width : FLOW_DEFAULT_WIDTH]`；`bounds` 由 layout 与实测 size 得；`canPan` 判定按 §6。
3. `src/client/styles.ts`（task-flow 段 :2241 起）：按 §8.2 增改/删除选择器；空格/缩进跟随邻段。
4. 测试：
   - 新增（实现方）：`test/r84-flow-dag-layout.test.ts`（纯函数，§11 A 全项）、`test/r84-flow-dag-canvas.test.ts`（DOM/aria/交互/样式钩子，§11 B/C）。
   - 新增（QA 独立）：`test/r84-flow-dag-qa.test.ts`（独立夹具 `r84q-*`，不 import 实现方测试 helper，§11 D）。
   - 迁移既有 flow/UI 测试（不删覆盖，按新契约改 fixture/期望）：`test/r82-flow-vertical-pan.test.ts`、`test/r82-flow-vertical-pan-qa.test.ts`、`test/r81-flow-parallel-lanes.test.ts`、`test/r81-flow-parallel-lanes-qa.test.ts`、`test/r80-flow-wave-parallel.test.ts`、`test/r80-flow-wave-parallel-qa.test.ts`、`test/r78-flow-role-recurrence.test.ts`、`test/r78-flow-role-recurrence-qa.test.ts`、`test/r75-vertical-flow-layout.test.ts`、`test/r75-vertical-stage-flow.test.ts`、`test/r71-flow-timeline-fix.test.ts`、`test/r70-flow-timeline.test.ts`、`test/r16-flow-canvas.test.ts`、`test/r16-styles.test.ts`、`test/r52-flow-clarity.test.ts`、`test/r54-library-drawer-jump.test.ts`、`test/client-ui.test.ts`、`test/client-contract.test.ts`、`test/r19-flow-height.test.ts`、`test/r33-jump-to-member.test.ts`、`test/viewmodel.test.ts`。迁移时凡断言旧 `laneIndex/laneRoles/displayIndex/角色列/角色流程/上一阶段/上一波次` 的用例改写为对应新容器断言，不整文件删除。
5. 文档/门禁：本设计落盘；实现后由发布流程更新版本/README/基线（不属于本设计文件任务）。

## 11. 测试矩阵

### A. 纯布局（实现方 `test/r84-flow-dag-layout.test.ts`，均调用 `flowLayoutOf`）

| # | 用例 | 断言要点 |
|---:|---|---|
| A1 | 最长路 vs 最短路 | `A→B→C` 且 `A→C`：level C=2（max(1,0)+1），非 1；越层直达仍进最深层 |
| A2 | 菱形/多父 | `A→{B,C}→D`：B,C=1，D=2；D 的 `mainCandidates` 只取紧邻上一层（level-1）的 B/C 容器，`main` 按 `(col, orderKey, key)` 最小；同层无父任务根列规则 |
| A3 | 有效边过滤 | 自环、悬空、重复 pair 被剔除；`edges` undefined/null/非数组 → 与 `[]` 一致；`upstream` 仍按 raw 口径（可保留自环/悬空跳过但重复不合并） |
| A4 | 黄金夹具 F @1600 | 容器表（§4.5 7 行）、层级行 y/height、`layout.height=544`、`K=3/colW=506.67`、14 张卡 x/y/width、5 条链接 key/kind/edges/d/upstreamDone 与 §4.5 完全一致；容器 2 列（角色2 3 卡 2 行：T5 在 row1 col0）；角色3 同层两容器不合并；角色4/5 列 1/2 |
| A5 | F @320 | `layout.width=854`、`colX=[12,298,584]`、`colW=258`、全单列 `cardW=240`、各容器 rows/height =（角色1 L0: 2/174，角色2 L0: 3/242，角色3 双容器 L1: 2/174 与 1/106，L2 三个均 2/174）、层级行 `tier.y/height` =（12/268, 308/200, 536/200）、`layout.height=748` |
| A6 | 两列阈值 | 构造 colW=504（如 K=1,W=528→C=504,colW=504）：n≥2 → cols2、cardW=240；colW=503.99（或 W=527→colW=503）→ cols1；colW≥504 但 n=1 → cols1 cardW=colW-18；n=3 两列 → rows2，i→（row,col）=[(0,0),(0,1),(1,0)]；n=5 两列 rows3 |
| A7 | 宽度分档/溢出 | K=1：W=282→colW258,width282；W=281→C257<258→colW258,width282；W=240/0/NaN→W240,width282；W=320→colW296,width320。K=2：W=568 放得下 colW258；W=567 溢出 width=568 colW258。K=3：W=854 放得下 colW258；W=853 溢出 width=854。W 足够大（如 K=2,W=1100）→colW=round2((1076-28)/2)=524、colW≥504→2 列 cardW=250；容器右缘≤width-12+0.01 |
| A8 | 空与退化 | 空 nodes → `{width:W,height:0,nodes:[],stages:[],stageLinks:[],levels:[]}`；`width=NaN` → 240；无边/无依赖全部 level0，同角色一容器，根列按角色首现顺序 0,1…；容器仍渲染；`stageLinks=[]`、`levels.length=1` |
| A9 | 单角色 | 无环 DAG 任意依赖链/多任务：每层一个容器 col0、K=1、边界宽按 A7；同层同主父合并且卡片顺序 byTime；`allDone` 仅全 done；取消/跳过保留。环兜底尾行的例外不纳入本行，按 §3 与 §9「有环」行（主父仍只取 level-1 候选） |
| A10 | 环兜底 | `R→A, A→B, B→A, B→C`：levels R0/A,B,C1；`levels.length=2`；同层链接 `A→B`、`B→A`、`B→C` 均 kind same；`R→A` 跨层；无向上链接、无抛错、两次调用深相等；纯环（无 root）时全放第 0 层；容器内环依赖（同容器两任务互指）不产生链接但卡片 `upstream` 仍计 |
| A11 | 容器级归并/去重 | 同容器对多任务边合并 1 条链接（F 的 10→5）；`fromTask/toTask`=首条贡献边；`edges` 保序；同容器内边不出链接；`fromIndex/toIndex` 为容器全局 index；kind 四档判定（straight/down/span/same） |
| A12 | upstreamDone 合并 | 3 条贡献边：全缺省/true→true；任一 false→false；首条 false 其余 true→false；`fromTask` 仍取首条；缺省按已完成；`data-upstream-done` 后续由 canvas 测 |
| A13 | 路由几何 | F 的 straight/down 路径等于 §4.5；在 F 的边列表末尾追加 `T1→T9`：该边为 level 0→level 2 越层边，不进入 T9 的 `mainCandidates`（T9 的 level-1 父容器只有 T6 所在的 `stage:1:0:c`；T10 的 level-1 父容器 T7 同在 `stage:1:0:c`）→ T9/T10 仍合并在 `stage:2:0:a`（col0），F 既有 7 容器/14 卡/5 链接的几何全部不变，T1→T9 按首现顺序成为第 6 条链接（下标 5）`stage:0:0:a->stage:2:0:a`，kind span，`d='M 265.34 144 V 226 H 532.67 V 386 H 265.34 V 426'`；gx 三档：toCol>0 左间隙中线、toCol=0,K>1 `colX(0)+colW+14`、K=1 `layout.width-6`；同层链接两方向路径（yA=6 首层；非首层 `tier.y-14`）与不穿容器/卡片；所有 path 坐标有限且不以 NaN 开头。反证：若把更早层父容器也纳入候选，T9 主父会取到 `stage:0:0:a`（col0，orderKey 0）而与 T10 拆成两容器，本行断言必判红 |
| A14 | 同层走线上走廊 | 纯环两容器（列0/1，level0）→ `yA=6`；把环任务放到有前驱的层（尾行 level>0）→ `yA=tier.y[level]-14`；反向边均走顶边入目标 |
| A15 | 时间只排序 | 同层同角色同主父任务改变 `startAt` 颠倒顺序 → 容器/层/列不变、`tasks` 与卡片坐标随序交换；无 `startAt` 任务排在同容器末尾按 planIndex；`endAt < startAt` 时按 `start+ms`（沿用 `flowEndOf`）但不影响层；`startAt` 仅 `0` 有效（非 falsy 误判） |
| A16 | 顺序与索引 | `stages` = 层升序→col 升序；`index` 0..S-1 连续；`nodes` = 层→容器→row-major 卡片；`stages[i].nodes` 与 `nodes` 对应；`levels` 数量=`tierCount`、每层 `count/containerCount` 正确；`stage.nodes[].stageKey/stageIndex` 指向容器；`card.row/col` 网格正确 |
| A17 | 角色键/显示名 | `roleId` 优先 trim；`roleId` 空用 `roleName`；都空 → `'角色未记录'`；同层不同 main 的同 roleKey 不合并；图标按 `flowStageIconOf` 映射并兜底 `generic` |
| A18 | 数值完整性/大规模 | 200 任务链/宽度 296/320/1600 下所有坐标/宽高有限、无负宽高、卡片在容器边界内、容器在层行内、容器右缘不超过 layout.width-12+0.01、高度公式一致；重复调用结果 deepEqual |
| A19 | 主父只取紧邻上一层（level-1） | 夹具 G：A(plan0,角色a,根)、B(plan1,角色b,边 A→B)、C(plan2,角色r,边 A→C,B→C)、D(plan3,角色r,边 B→D)。A=0层，B=1层，C/D=2层；C 的 level-1 候选只有 B 容器（A 为 level0 不候选）→ 容器 `mainKey='stage:1:0:b'`，D 同 → C/D 合并为单容器 `stage:2:0:r`（col0，count2，K=1）；若按旧口径把 A 容器当 C 主父则 C/D 拆两容器（col0/col1）、K=2，必判红。边 `A→C` 仍进箭头：新增链接 `stage:0:0:a->stage:2:0:r`（span，edges=[A->C]，`upstreamDone` 只由 A→C 决定）；`B→C`/`B→D` 归并为 `stage:1:0:b->stage:2:0:r`（straight，edges=[B->C,B->D]）。夹具 H（只有更早层父边的环兜底）：节点 A(plan0,角色a)、B(plan1,角色b)、C(plan2,角色c)、D(plan3,角色d)，边按序 `A→B`、`A→C`、`C→D`、`D→C`；A=0层，B=1层，C/D 落尾行第 2 层；C 的 level-1 候选为空（A 为 level0，D 为同层）→ 容器 `mainKey=null`（不是 `stage:0:0:a`），D 同为 null；按行序 C 取 col0、D 取 col1（K=2） |

### B. 渲染/交互（实现方 `test/r84-flow-dag-canvas.test.ts`，沿用 r82 的 Fake DOM + 假 React 钩子/假 canvas 调度器，真调渲染函数与事件 handler）

| # | 用例 | 断言要点 |
|---:|---|---|
| B1 | 结构与钩子 | 渲染 F：`[data-flow-tier]` 3 个、`[data-flow-tier-head]` 3 个、`[data-flow-stage]` 7 个、`[data-flow-node]` 14 个、`[data-flow-stage-link]` 5 个；各 `data-flow-stage` 带 `data-flow-stage-index/level/container-col`；无 `[data-flow-lane-index]`；卡片 `data-flow-row/col` 正确、无 `data-flow-lane-*` 残留 |
| B2 | aria/标题 | 画布 aria 完整串（R=3,C=7,N=14；含依赖层级、角色容器、实线/虚线说明、可平移后缀按 canPan 条件）、层头 aria（第 1/2/3 层数量）、容器头 aria（含「第 N 层角色容器」「共 X 个任务」「全部完成」分支：某容器全员 done 时追加、含取消时不追加）、空态 aria「依赖流程图，暂无任务」、图例 title 分段拼接 |
| B3 | 空态/图例条件 | 空 flow：`[data-flow-empty]` 文案新文案、无 tier/stage/path/legend/toolbar、`tabIndex=-1`；单层单容器无边：无 legend、无线的 path；无边多容器：legend 只有容器段；R>1：层段出现；有 links：两线型段出现顺序 = 层→容器→solid→dashed（按各条件） |
| B4 | 路径与箭头 | F：5 条 path `d` 与链接一致、`data-flow-link-kind` 分布 straight×4/down×1、`data-upstream-done` true 时 marker-end 指向 done、false→undone；混入 false 合并边则链接虚线（upstreamDone false）且 data 属性 false；同容器环边无额外 path |
| B5 | 点选/跳转 | 卡片 click 无 `data-member-jump` 时 `onSelectTask(id)` 一次；有 jump 时走既有 jump 回调且不触发 select；点击 `↗` 同既有；不可跳转 `↗` 隐藏；`title`/`aria-label` 保持 r71 角色前缀（可见 roleText） |
| B6 | 拖拽/键盘/复位（r82 保留 + reveal） | 位移 <4px：不写 transform、click 不被吞、卡片 onClick 触发；≥4px：`data-dragging`、transform 跟随且 clamp；松手后仅吞一次 click（后续 click 恢复）；方向键每次 ±24 且 clamp、Home/r/R→0；双击空白复位；复位按钮 `disabled` 与 `[data-resetting]` 180ms 后在假定时器后移除；焦点回画布；数据刷新/尺寸变化只夹紧不重置；空计划重置 |
| B7 | 焦点 reveal（新增） | 构造 `pan={0,0}`、size=(300,480)、layout 底右卡片在视口外：触发卡片 onFocus → pan 变为 clamp 后使卡片（含 4px 余量）进入视口；focus 可见卡片不变；size=0 不变；reveal 后继续拖动/键盘 clamp 正常；`flowRevealPan` 纯函数单测（右/下边界、pan 越界先夹紧、目标大于视口时对齐左上） |
| B8 | 键盘顺序与 focus 回落 | DOM 顺序/Tab 顺序 = 层→容器→卡片（row-major）；layer 变更（flow 换新）卡片消失时焦点回画布；容器/卡片 key 稳定（同 id 不重建）；`tabIndex` 仅 canPan 时 0 |
| B9 | 样式卫生 | 扫描 `styles.ts` task-flow 段：新增/修改选择器均为 `[data-…]` 或既有类且被渲染产物命中（无孤立钩子）；禁止 `font-size`；`font:` 简写 token；`font:` 行数不为 0；旧 `lane`、`并发`、`波次`、`阶段` 选择器/文案清理；`[data-flow-stage-head]` 高 32、`[data-flow-tier-head]` z-index 4 + bg-base、`[data-flow-level]` 不建 z-index 层级 |

### C. 颜色与动效（并入 B 或独立小测试）

- 断言 styles 文本使用指定 token 语义（success/business/warning/danger/secondary/primary/bg-layer-1/2/bg-base）；胶囊规则保留三态；reduced-motion 规则覆盖 reset 过渡；reset 过渡 180ms、hover/active 160ms。
- 对比度：由 QA 在真实宿主主题计算（`getComputedStyle` 无法在 fake DOM 得出）；若环境无法计算，在设计/QA 报告明确标注“未验证”，不得凭 token 名称声称已测。设计自查表见 §7.3（正文 primary/secondary ≥ 4.5:1；图形/焦点 ≥ 3:1）。

### D. QA 独立验收（`test/r84-flow-dag-qa.test.ts`，独立夹具 `r84q-*`，不 import 实现方测试工具）

1. 独立重算并锁定黄金夹具 F（W=1600 与 W=320）全部几何（容器/层/卡片/链接/路径字面值）。
2. 独立验证最长路分层（含 shortcut）、重复/悬空/自环边过滤、`edges` 缺省退化全部第 0 层容器化、主父候选只取紧邻上一层（level-1）有效边父容器（夹具 G/H：越层父边不进候选、仅更早层父边时 `main=null`、越层父边仍进 `span` 链接与 `upstreamDone`）。
3. 独立验证截图语义：同层同角色不同主父 → 两容器（角色3×2）；同容器多卡 2 列 row-major（任务5 落下一行第 1 列）；根/子列对齐与向右溢出（角色5 列 2）。
4. 独立验证归并：10 任务边 → 5 容器箭头、箭头端点/kind、容器内边不画；`upstreamDone` 多边合并（全 true→实线；任一 false→虚线；缺省按 true）。
5. 独立验证环兜底：Kahn 剩余全入尾行、同层 same 路由 `yA`（首层 6、其余层前间隙中线）、无循环/无抛错/确定性。
6. 独立验证 span/down/straight 三档路由与走廊中线（`toCol>0` / `toCol=0,K>1` / `K=1`；`y1/y2`）以及不穿容器坐标的抽样检查。
7. 独立验证宽度分档与溢出：W=240/281/282/320/567/568/853/854（K=1..4 的放得下阈值）、两列阈值 colW=504 边界、n=1 单列、`layout.height` 公式、无横向滚动条依赖（overflow hidden 由样式断言）。
8. 独立验证退化：单角色、无时间（含 `startAt=0`）、全取消/跳过保留与 `allDone`、缺失角色字段、空 plan（width/height/arrays/空态文案）。
9. 独立验证 DOM/aria/图例分段/空态/旧文案清除（grep FlowCanvas 与 viewmodel 流程图段）、`flowRevealPan` 行为与 clamp。
10. 独立验证平移保留（r82 核心：阈值 4px、click 抑制一次、键盘 24、Home/r/R、复位 180ms/reset 焦点、数据刷新只夹紧）+ 本地不删旧覆盖。

QA 变异自检至少覆盖 M1–M8：层号改为 BFS 最短距、容器按角色全局合并（忽略主父）、列分配改为从左回填/不右溢、两列阈值 504 改 480、`upstreamDone` 取首条边而非 every、span 不走列间隙（直穿容器）、环兜底删除（留未定层/死循环）、宽度最小容器 258 改 240。每个变异须被定向测试判红后恢复（记录文件 sha256 前后一致）。另须覆盖 M9：把 `mainCandidates` 改回所有更早层父容器（`levels.get(u) < level`）——A19 与 A13 必须判红。

### E. 验证命令

- 实现期定向：`node --test test/r84-flow-dag-layout.test.ts test/r84-flow-dag-canvas.test.ts`；迁移文件逐组 `node --test test/<file>.test.ts`；全过程 `pnpm typecheck`。
- QA：`node --test test/r84-flow-dag-qa.test.ts` 与全量 `pnpm test`（收尾一次）；`pnpm build` 双产物与 `node --input-type=module -e "await import('./lib/index.js')"`、`... ./lib/client.js`；`npm pack --dry-run`；真机/无头浏览器渲染校验（可用则跑，不可用则如实写未验证）。
- 全量基线（设计时）：2115 例（2113 通过 / 0 失败 / 2 例缺省 skip 的真机可选钩子）；r84 后基线数值由 w/QA 实测登记，不在本设计预写。

## 12. 交付前自检

- [x] 每个控件/区域都能在 §7.2 状态矩阵找到行：画布、任务卡、复位按钮、拖拽/平移、箭头、层头/容器头；空/加载/有数据/失败/禁用边界与 owner 已写明（加载/失败归挂载面既有分支，未另造）。
- [x] 每块区域只回答一个问题，重复信息仅保留 r71 回归锁定的卡片角色前缀（已注明既定例外）。
- [x] §4.1/§4.2/§4.3/§4.5 所有尺寸、间距、字号/行高、阈值、示例坐标均为可直接采用的数字或确定公式；无「合适即可」。
- [x] 窄宽 320 与 <240 取舍明确（最小容器 258、卡片 240、溢出画布宽公式、拖拽+键盘+焦点 reveal、无原生滚动条）。
- [x] 颜色语义固定（primary/secondary 仅信息文字；success/business/warning/danger 各自唯一语义；虚线同时用线型区分非仅颜色；对比度阈值与自查表在 §7.3，真机核验项标注）。
- [x] 动效仅状态变化（160ms/180ms），reduced-motion 覆盖。
- [x] 破坏性操作：本组件无破坏性动作（无删除/覆盖/清空）；唯一复位为视图平移复位、可逆、非数据操作，不设二次确认。
- [x] 容器级箭头归并、路由、环兜底、无依赖/无时间/单角色/空/窄宽退化逐项给出。
- [x] 测试矩阵覆盖纯函数、渲染/交互、样式卫生、迁移与 QA 变异；验收 grep 关键词「依赖层级」「角色容器」「退化」均在文内。
