# r81 流程图：并行流转链路分线（泳道）UI/UX 设计规格

- 任务：r81-flow-parallel-lanes（v1）
- 角色：UI/UX 设计师
- 产物：仅本文件 `docs/teamflow/2026-12-17-r81-flow-parallel-lanes/01-design.md`
- 改动范围：纯 client 布局（`src/client/viewmodel.ts`、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts`）+ 测试；host、`FlowView`、挂载面零改动
- 需求原话：「并行角色将任务完成后如果传递给了同一个角色，这时这个角色的任务卡会混在一起，看不出并列角色的任务流转情况，并列的角色的任务应该每个都是一条单独的线，这样才能看到不同角色的任务的具体流转情况」
- 设计一句话：**流程图从「时间波次 → 角色块（可并排/可堆叠）」改为「并行流转链路 → 泳道列」；每一列是一条独立的链路，列内自上而下按时间流转，列间并排表示并行；同角色但属于不同上游的卡片绝不并入同一列。**

---

## 1. 链路（lane）定义与推导

### 1.1 术语

| 术语 | 定义 |
|---|---|
| 链路 / 泳道（lane） | 一条独立的纵向任务流转序列；渲染为一列，拥有唯一的 `laneIndex` 与 `key`。一个任务只属于一条链路。 |
| 入口任务 | 一条链路的第一张卡（根任务、分叉后的分支首任务、环入口等）。 |
| 有效依赖边 | `flow.edges` 中 `from` 与 `to` 都存在、`from !== to` 的边；同一 `(from,to)` 只保留首次出现的一条。`upstreamDone` 取保留边。 |
| 角色键 | `roleKeyOf(node) = node.roleId ?? node.roleName ?? FLOW_ROLE_FALLBACK`（`FLOW_ROLE_FALLBACK = '角色未记录'`）。 |
| 计划顺序 | `flow.nodes` 数组顺序（`planIndex`）。 |
| 时间排序 | 先按 `duration.startAt` 升序、再 `duration.endAt` 升序、再 `planIndex` 升序；无 `startAt`（无时间任务）恒排在有时长任务之后。`duration` 缺省或 `startAt` 非有限数均视为无时间。 |

### 1.2 输入（只读，不改入参）

- `flow.nodes: FlowNodeView[]`（`src/shared/types.ts:879`）
- `flow.edges: FlowEdgeView[]`（`:895`，依赖 `from → to`）
- `flowLayoutOf(flow: FlowView, width: number)`（`src/client/viewmodel.ts:3182`）内部完成全部推导；纯函数，不修改 `flow`/`nodes`/`edges` 及其元素，不依赖当前时间/随机数/全局状态。
- `FlowView` / `FlowLayout` 契约不变（见 §5.1）。

### 1.3 有向依赖模式（有效边 ≥ 1）

按时间排序后的顺序遍历全部任务（保证确定性；每个任务恰处理一次）：

1. 取该任务在有效边中的 `parents`（`to === task` 的 `from`）与 `children`（`from === task` 的 `to`）。
2. **可归属父**：`parents` 中已被分配到链路的任务（遍历顺序保证入度为 0 或首个环节点的父尚不在；环里先遇到的节点没有可归属父）。
3. 若无 `parents`（根任务）或无任何已分配的父 → **新开一条链路**，`laneIndex = 当前链路数`（追加在末尾）。
4. 否则取 `primary` = 可归属父中 `(laneIndex, 父的 planIndex)` 最小者：
   - `primary` 的 `children` 去重后 **恰好 1 个** → 本任务**追加到 `primary` 所在链路末尾**（单链延续；即使本任务另有来自其他链路的入边，也以 `primary` 的链路为准，其余入边画成跨链路连线）。
   - `primary` 的 `children` 去重后 **≥ 2 个**（分叉）→ 本任务不塞入父链路，**新开一条链路**。于是同一个父的每个分支各自成线；一个父有 `k` 个孩子会产生 `k` 条新分支链路（父仍在自己的链路）。
5. 无有效边的任务（`parents=[]` 且 `children=[]`）是独立根 → 新开一条链路。
6. 环：遍历到成环回边指向的节点时，其父未分配，按第 3 条新开链路，节点仍只出现一次；不递归死循环。完全无根的环每个节点各自成为链路的入口（保守且确定）。

**结论模式（全部为硬断言）**

- 链式 `R → A → B → C`：1 条链路 `[R, A, B, C]`，同链路连线依次向下，不是 4 条并排。
- 分叉 `R → A`、`R → B`：3 条链路并排：`[R]`、`[A]`、`[B]`。
- **用户核心场景 A**：`A(前端) → C1(同一角色 测试)`、`B(后端) → C2(同一角色 测试)`，A、B 是并列根/并列上游 → 2 条链路并排：`[A, C1]` 与 `[B, C2]`。两张测试卡分别落在两条不同的链路列（`laneIndex` 不同、`x` 不同），**绝不在同一列/同一块**。
- **用户核心场景 B（同一父分叉到同角色）**：`R → A`、`R → B`，且 `A → C1(测试)`、`B → C2(测试)` → 3 条链路：`[R]`、`[A, C1]`、`[B, C2]`；`C1`/`C2` 各自的 `primary` 是 A/B（两条不同链路），不合并。
- 汇合（diamond）`A → C1`、`B → C2` 且 `C1 → D`、`C2 → D`：`D` 的可归属父为 C1、C2，取 `(laneIndex, planIndex)` 小者为主 → `[A, C1, D]`、`[B, C2]`；`C2 → D` 渲染为跨链路连线（起点 C2 卡右/左缘 → 目标 D 卡左/右缘，走泳道间隙），`D` 的 `upstream`/`upstreamPending` 仍按两条入边计算。
- 汇合但不相同任务 `A → C1(测试)`、`B → C1`（两条链都指向同一张测试卡）：`C1` 是一个任务，入两条边：主链 `[A, C1]` + `[B]`；`B → C1` 为跨链路连线。**同一张卡不可能出现在两条列里**；用户想要的「分别可见」通过两条边与 D 的单卡双上游（↑2）表达。
- 并行根（无依赖边）：`A(前端)`、`B(后端)`、`C(测试)` → 各为一条链路，按计划顺序并排。
- 多上游 + 多下游：`P1 → X`、`P2 → X`、`X → Y`、`X → Z` → X 新开一条独立链路（无已分配父？若 P1/P2 均已分配且 `primary` 的 children 只有 X 一个 → X 并入 P1 链路；若 `primary` 还有别的孩子 → 新开）。无论哪种，`children` 是 X 的每个后继都因 `X.children ≥ 2` 各自新开链路；Y、Z 不并入 X 列。

### 1.4 退化：无有效边 / 旧快照无 edges

- `flow.edges` 不存在、`undefined`、非数组、`[]`，或过滤后有效边为 0 → **按角色分组泳道**：以计划顺序遍历任务，按 `roleKeyOf` 首次出现顺序建泳道（每角色一条），同角色任务按 §1.1 时间排序追加到该角色泳道。
  - 缺 `roleId`：先用 `roleName`；仍缺/空串用 `FLOW_ROLE_FALLBACK = '角色未记录'` 作为同一角色泳道合并（与 r78 的 `FLOW_ROLE_FALLBACK` 一致），不丢卡。
  - 无时间任务排在各自泳道末尾（时间排序自然结果）。
  - 该退化分支 `stageLinks = []`（没有有效依赖边就不画任务级连线）；`upstream` / `upstreamPending` 仍按原始边计算（空即无）。
- 有有效边时**不再**把多角色拆块/堆叠：角色不同的任务只要在同一条流转链上，就依次上下排在同一条泳道；链路名以「→」连接角色（见 §2.3）。
- cancelled / skipped 任务仍是任务卡、照常参与链路归属与排序（它们不因状态被丢弃；卡片状态胶囊显示既有状态文案/图标）。`allDone` 只对 `status === 'done'` 为真。
- 旧快照缺 `edges`：走 §1.4 角色泳道，等同「无依赖并行」视图，不崩溃、不产生连线。

### 1.5 同角色跨波任务

- 不按时间波次切块/拆泳道；随其依赖链流动。同一条链上同角色多次出现 → 同一列上下排列；不同链路上的同角色任务 → 各自在自己列的相应位置，**不合并**。角色名只作为链路头展示，不是分组键。

---

## 2. 布局数据模型与命名

### 2.1 `FlowLayout`（字段名不变，值语义更新）

```ts
interface FlowLayout {
  width: number
  height: number
  nodes: FlowCardView[]        // 仍为 lane → 卡顺序（DOM/Tab 顺序）
  stages: FlowStageView[]      // 一条 = 一个链路/泳道（保留 stages 字段名以缩小改动面）
  stageLinks: FlowStageLinkView[] // 有效依赖边连线
}
```

### 2.2 `FlowStageView`（r81 字段表）

| 字段 | 类型 | r81 值 | 说明 |
|---|---|---|---|
| `key` | string | `lane:${laneIndex}:${entryRoleKey}` | 全局唯一；`entryRoleKey` = 入口任务（该列第一个任务）的角色键。前缀 `lane:` 与 r78 的 `wave:roleKey` 区分。 |
| `index` | number | 0..L-1 | 链路序号，即列从左到右的序。 |
| `laneIndex` | number | 同 `index` | 新字段；语义自解释，避免「stage」误读。与 `index` 恒等。 |
| `displayIndex` | string | `String(index+1).padStart(2,'0')` | 链路头序号徽标，如 `01`、`02`。 |
| `roleId` | string \| undefined | 入口任务的 `roleId`（可缺） | 沿用，用于图标回退。 |
| `name` | string | 链路角色名串联（见 §2.3） | 头部标题；太长时单行省略并用 `title` 给全文。 |
| `icon` | string | `flowStageIconOf(入口任务.roleId, entryRoleKey)` | 沿用既有角色图标选择器。 |
| `count` | number | 该链路任务总数 | 含 cancelled/skipped。 |
| `allDone` | boolean | 该链路所有卡片 `status === 'done'` | 空链路不存在；恒有 ≥1 张卡。 |
| `x,y,width,height` | number | §3 几何公式 | `height` = 头部 + 卡行 + 行间距 + 上下内边距（见 §3）。 |
| `headWidth` | number | `= width` | 沿用（头部横跨整个泳道）。 |
| `headHeight` | number | `FLOW_STAGE_HEAD_HEIGHT = 36` | 沿用。 |
| `cols` | number | `max(1, floor((width + FLOW_CARD_GAP) / (FLOW_CARD_MIN_WIDTH + FLOW_CARD_GAP)))` | 泳道内一行最多卡数；等价 `floor((width+6)/246)`、至少 1。 |
| `rows` | number | `ceil(count / cols)` | 泳道内行数，至少 1。 |
| `nodes` | FlowCardView[] | 该链路卡片，行优先顺序 = 时间排序顺序 | `rows` 行时最后一行左对齐。 |
| `laneRoles` | string[] | 相邻去重后的角色展示名序列（入口→末尾卡片顺序；角色变更才追加） | 新字段；头部 `name = laneRoles.join(' → ')`。 |
| ~~`waveBlocks`~~ | — | **删除** | r80 字段移除。 |
| ~~`waveLayout`~~ | — | **删除** | r80 `'single'\|'parallel'\|'stacked'` 移除，不再有堆叠退化分支。 |

### 2.3 链路头文案与取名

- `laneRoles`：按该链路卡片显示顺序遍历，角色展示名取 `roleName`（空则 `roleId`，再空则 `FLOW_ROLE_FALLBACK`）；与上一个已收录名不同才追加。
- `name = laneRoles.join(' → ')`。例：`产品经理 → 开发 → 测试`；同角色全程：`开发`；角色来回（开发→测试→开发）：`开发 → 测试 → 开发`。
- 头部可见内容：序号徽标 `displayIndex` → 角色图标（`[data-flow-stage-icon]`，沿用既有 span 结构）→ `name`（`[data-flow-stage-name]`，单行省略，`title={name}`）→ `count > 1` 时数量徽标 `×${count}`（`[data-flow-stage-count]`）。
- **删除** `data-flow-stage-concurrent` 徽标与「同时」文案（不再存在 stacked 波次块）。
- 头部 `aria-label`（role=heading aria-level=3）：
  `链路 ${displayIndex}：${name}，共 ${count} 个任务${allDone ? '，全部完成' : ''}`
  （与 r80 相同结构，只把前缀「阶段」换成「链路」；`allDone` 仅对 true 追加。）

### 2.4 `FlowCardView`（r81 值语义）

| 字段 | r81 值 |
|---|---|
| `node, cell` | 不变 |
| `stageKey` | 所在泳道 `lane.key` |
| `stageIndex` | 所在泳道 `lane.index`（= `laneIndex`） |
| `row,col` | 在该泳道网格中的行/列，行优先：`row = floor(i / cols)`、`col = i % cols`（`i` 为时间排序后下标） |
| `x,y,width,height` | §3 公式；`height = 56` 恒定；`x`/`width` 泳道内卡宽；`y` 绝对画布坐标 |
| `upstream, upstreamPending` | 不变：由**原始**入边（忽略自环/悬空目标？沿用 r75-r80 既有算法；r81 不改该算法）计算 |

`layout.nodes`：按 `stages` 顺序逐泳道展平其 `nodes`，即 DOM/Tab 顺序 = 行优先的泳道→卡片顺序。每张任务卡在 `layout.nodes` 中只出现一次。

### 2.5 `FlowStageLinkView`（r81 字段表）

| 字段 | 类型 | 值 |
|---|---|---|
| `key` | string | `${fromTask}->${toTask}`（有效边去重后全局唯一） |
| `kind` | `'same' \| 'cross'` | 源/目标在同一泳道为 `same`，否则 `cross` |
| `fromTask, toTask` | string | 有效边的 `from`/`to` 任务 id |
| `fromIndex, toIndex` | number | 源/目标所在泳道的 `index` |
| `d` | string | SVG path（§4） |
| `upstreamDone` | boolean | `edge.upstreamDone !== false`（沿用 r80 语义；不取源卡/源泳道状态） |
| `fromWave,toWave` | — | **删除**（连同 r78/r80 波次字段一起移除；用 `fromIndex/toIndex`） |

`stageLinks` 顺序 = 有效边在 `flow.edges` 中首次出现的顺序；只保留通过有效边过滤的边，无有效边时 `[]`。

### 2.6 新增 / 删除常量（`src/client/viewmodel.ts`，导出值固定）

| 常量 | 值 | 用途 |
|---|---|---|
| `FLOW_LANE_MIN_WIDTH`（新） | `240` | 多泳道并排时每条泳道最小宽（px）。 |
| `FLOW_LANE_GAP`（新） | `28` | 相邻泳道水平间距（px）；跨泳道连线走其中线（左右各 14px）。 |
| `FLOW_LANE_ROW_GAP`（新） | `28` | 同泳道相邻卡行垂直间距（px）；同泳道折线走其中线（上下各 14px）。 |
| `FLOW_ARROW_SIZE`（保留） | `8` | 箭头 marker 8×8（不变）。 |
| `FLOW_STAGE_PARALLEL_MIN` | **删除** | 被 `FLOW_LANE_MIN_WIDTH` 取代。 |
| `FLOW_WAVE_BLOCK_GAP` | **删除** | 被 `FLOW_LANE_GAP` 取代。 |
| `FLOW_STAGE_GAP` | **删除** | 不再堆叠阶段块。 |
| `FLOW_CONNECTOR_INSET` | **删除** | 连线现在直连卡片边缘，不再缩进。 |
| `FlowWaveLayoutKind`（类型） | **删除** | 无 `waveLayout` 字段。 |

保留不变：`FLOW_PADDING=12`、`FLOW_MIN_WIDTH=240`、`FLOW_CARD_MIN_WIDTH=240`、`FLOW_CARD_GAP=6`、`FLOW_CARD_HEIGHT=56`、`FLOW_STAGE_HEAD_HEIGHT=36`、`FLOW_STAGE_HEAD_GAP=8`、`FLOW_ROLE_FALLBACK='角色未记录'`。

---

## 3. 几何与尺寸取值表

### 3.1 画布归一

- `roundedWidth = flowLayoutWidthOf(width)` 沿用现有实现：非有限/NaN → `240`；否则 `max(FLOW_MIN_WIDTH, floor(width))`（`FLOW_MIN_WIDTH=240`）。
- 记 `W = roundedWidth`，`C = W - 2×FLOW_PADDING = W - 24`，`L = stages.length`，`n = 泳道内任务数`（≥1）。
- `flow.nodes.length === 0`：`flowLayoutOf` 返回 `{ width: W, height: 0, nodes: [], stages: [], stageLinks: [] }`（沿用空态；不渲染画布）。
- 所有坐标 `round2(v) = Math.round(v*100)/100`（沿用现有精度）。

### 3.2 泳道列宽、x 与整图宽度

- **L = 1（单链路）**：`laneW = C`；`x = FLOW_PADDING = 12`；`layout.width = W`（与 r75/r78 单块一致；即使 `W=240` 时 `laneW=216 < 240`，也按单列 216 渲染，保持单链路既有行为）。
- **L ≥ 2**：
  - 并排所需最小宽：`minTotal = L×240 + (L-1)×28`。
  - 若 `C ≥ minTotal`（放得下）：`laneWExact = (C - (L-1)×28) / L`；`laneW = round2(laneWExact)`；`x_j = round2(12 + j×(laneWExact + 28))`；`layout.width = W`。
  - 若 `C < minTotal`（放不下）：**不退化为竖排/堆叠，整图横向滚动**：`laneW = FLOW_LANE_MIN_WIDTH = 240`；`x_j = round2(12 + j×(240 + 28))`；`layout.width = 24 + L×240 + (L-1)×28 = 268L - 4`。`layout.width > W`，由 `[data-flow-canvas]` 的 `overflow-x:auto` 提供滚动（见 §7）。
- 位置与宽度各自由上述公式一次 `round2` 得到；**不做二次 round 累乘**，因此不会出现末列右缘越出 `W-12` 的累计误差（例：`W=1000,L=3` 时 `laneWExact=306.666…`、`laneW=306.67`、`x=[12,346.67,681.33]`，`681.33+306.67=988.00=W-12`）。
- 所有泳道**顶对齐**：`lane.y = FLOW_PADDING = 12`；`lane.headHeight = 36`；`lane.headWidth = lane.width`。
- 各泳道宽度相等（同一公式）；`L=1` 例外宽度 `C`。

**并排阈值示例表（`C=W-24`）**

| 泳道数 L | 并排所需最小 `W` | 恰好放下时 `laneW` | 不足时布局宽 `layout.width` |
|---|---|---|---|
| 1 | 任意（240 起） | `W-24` | — |
| 2 | `24 + 2×240 + 28 = 532` | `(W-24-28)/2` | `532` |
| 3 | `24 + 3×240 + 56 = 800` | `(W-24-56)/3` | `800` |
| 4 | `24 + 4×240 + 84 = 1068` | `(W-24-84)/4` | `1068` |
| L | `24 + 240L + 28(L-1)` | `(W-24-28(L-1))/L` | `268L - 4` |

例：`W=510`、L=2 → `C=486 < 532` → 横向滚动，`layout.width=532`、`x=[12,280]`、`laneW=240`。`W=532`、L=2 → `laneW=240`、`x=[12,280]`、`width=532`。`W=560`、L=2 → `laneW=254`、`x=[12,294]`、右缘 `548=W-12`。`W=320`、L=2 → `width=532`（滚动）。`W=800`、L=3 → `laneW=240`、`x=[12,280,548]`、`width=800`。

### 3.3 泳道内卡片网格

- `cols = max(1, floor((laneW + FLOW_CARD_GAP) / (FLOW_CARD_MIN_WIDTH + FLOW_CARD_GAP)))` = `max(1, floor((laneW+6)/246))`。
  - `laneW ∈ [240, 485.99]` → `cols=1`；`[486, 731.99]` → `cols=2`；`[732, 977.99]` → `cols=3`…（`cols=2` 需 `laneW ≥ 486`，即 `W ≥ 510 + 28(L-1)`）。
- `cardW = round2((laneW - (cols-1)×6) / cols)`；`cardX(j, col) = round2(lane.x + col×(cardW + 6))`。
  - 例：`W=510, L=2, laneW=240` → `cols=1, cardW=240, cardX=lane.x`。
  - 例：`W=800, L=3, laneW=240` → `cols=1, cardW=240`。
  - 例：单链路 `W=510, C=486` → `cols=2, cardW=240, cardX=12 / 258`。
  - 例：`W=760, L=1, C=736` → `cols=floor(742/246)=3`，`cardW=round2((736-12)/3)=241.33`，`cardX=[12,259.33,506.66]`（末卡右缘 747.99 ≤ 748）。
- `rows = max(1, ceil(n / cols))`。
- 卡片高度恒 `56`；行间距恒 `FLOW_LANE_ROW_GAP = 28`（**所有宽度统一 28**，不再有 r75 的 6px 行距；旧测试迁移）。
- 卡行顶：`cardY(row) = round2(lane.y + 36 + 8 + row×(56 + 28)) = 56 + 84×row`（`lane.y=12` 时首行 `y=56`，第二行 `y=140`，第三行 `y=224`）。
- 泳道高：`H = FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + rows×56 + (rows-1)×28 = 16 + 84×rows`。
  - `rows=1 → 100`；`rows=2 → 184`；`rows=3 → 268`。
  - `lane.height = H`；`lane` 上边界 `y=12`、下边界 `12+H`；最后一行卡底 `56+84(row_last)+56`，与泳道底一致（如 rows=2：卡底 196 = 12+184）。
- 整图高：`layout.height = FLOW_PADDING + max_l(H_l) + FLOW_PADDING = 24 + max_l(16 + 84×rows_l) = 40 + 84×maxRows`。
  - 全部泳道 1 行 → `layout.height = 124`；有泳道 2 行 → `208`；有泳道 3 行 → `292`。
  - 空 `nodes` → `height=0`（§3.1）。
- 卡内排序：按 §1.1 时间排序后的顺序依次填入 `row-major`：`i` 从 0 起，`row=floor(i/cols)`、`col=i%cols`；最后一行不足 `cols` 时左对齐。
- `lane.nodes` 与 `layout.nodes` 展平顺序一致。

### 3.4 尺寸取值表（实现直接采用）

| Token / 常量 | 值 | 适用 |
|---|---|---|
| `FLOW_PADDING` | 12px | 画布四边内边距；所有泳道 `y=12` |
| `FLOW_MIN_WIDTH` | 240px | 量宽归一的最小宽 |
| `FLOW_CARD_MIN_WIDTH` | 240px | 决定 `cols` 与卡宽下限 |
| `FLOW_CARD_GAP` | 6px | 泳道内同排卡间距；`cols` 公式分子 |
| `FLOW_CARD_HEIGHT` | 56px | 卡片高 |
| `FLOW_STAGE_HEAD_HEIGHT` | 36px | 链路头高 |
| `FLOW_STAGE_HEAD_GAP` | 8px | 链路头底 → 首行卡顶 |
| `FLOW_LANE_MIN_WIDTH` | 240px | 多泳道并排单列最小宽 |
| `FLOW_LANE_GAP` | 28px | 并列泳道水平间距；跨泳道连线走廊中线各 14px |
| `FLOW_LANE_ROW_GAP` | 28px | 泳道内卡行垂直间距；同泳道折线走廊中线各 14px |
| `FLOW_ARROW_SIZE` | 8px | 箭头 marker 宽高 |
| 头部序号徽标 | 24×18px，`font: 600 12px/18px` 继承宿主 mono/数字字体；右距 8px | `[data-flow-stage-badge]` |
| 头部图标 | 16×16px，右距 6px | `[data-flow-stage-icon]` |
| 头部名称 | `font: 600 13px/20px`（宿主 `--dsw-font-xs-13` 简写）；`min-width:0; flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap` | `[data-flow-stage-name]` |
| 数量徽标 | `×N` 高 18px，左右 padding 6px，圆角 9px；`font: 500 11px/18px`；右距 6px | `[data-flow-stage-count]` |
| 卡片 | 宽 `cardW`（≥240 的公式值），高 56px；圆角/描边/内边距沿用 r75 既有 `[data-flow-node]` 规则；内部 `gap:6px` 不变 | `[data-flow-node]` |
| 连线 | `stroke-width:1.5`（沿用）；实线=`upstreamDone=true`、虚线=`stroke-dasharray:4 3`（沿用 r80 既有规则）；箭头 8×8 | `[data-flow-stage-link]` |

- 字号全部使用既有 token 的 `font:` 简写；不新增 `font-size` 声明。
- 颜色：不新增任何色值。沿用宿主既有语义 token：正文 `--dsw-alias-label-primary`、次级文字 `--dsw-alias-label-secondary`、线/边框 `--dsw-alias-border-*`、完成态成功色（r75/r80 已用的 success token）。完成/未完成既由实/虚线线型区分，也由图例文字与 `data-upstream-done` 区分，不只靠颜色；状态胶囊沿用图标+文案双编码。
- 对比度自查口径：正文与次级文字对画布底色沿用宿主主题既有配对，要求维持 WCAG AA 4.5:1；本迭代不引入新色值或新字号，若实现时新加任何文字元素必须用 `label-primary/secondary` 而不是低对比色。线是图形对象（非正文），不靠其颜色单独传达语义。
- 动效：无新增动画。状态切换即时；hover/focus 过渡沿用既有 `150ms ease`（≤200ms）；`prefers-reduced-motion: reduce` 下禁用过渡（沿用既有全局规则）。

---

## 4. 连接线几何（SVG `d`，全部 `round2`）

记卡片矩形 `s`（源）、`t`（目标）；`scx=s.x+s.width/2`、`t cx=t.x+t.width/2`、`sMidY=s.y+28`、`tMidY=t.y+28`；泳道 `L_s`、`L_t`。

### 4.1 同泳道（`kind='same'`，`fromIndex === toIndex`）

- 卡片中心 x：`scx = round2(s.x + s.width/2)`、`tcx = round2(t.x + t.width/2)`。
- **目标在源下方**（`t.y > s.y`，常见顺序）：
  - 起点 `(scx, s.y+56)`（源卡下缘中点），终点 `(tcx, t.y)`（目标卡上缘中点）。
  - `scx === tcx` → 直线：`M ${scx} ${s.y+56} L ${tcx} ${t.y}`。
  - `scx !== tcx` → 折线走廊 `midY = round2(s.y + 56 + 14)`（行间距中线）：`M ${scx} ${s.y+56} V ${midY} H ${tcx} V ${t.y}`。
- **目标在源上方**（`t.y < s.y`，如反向依赖/回指）：
  - 起点 `(scx, s.y)`，终点 `(tcx, t.y+56)`；`midY = round2(t.y + 56 + 14)`（目标行下缘缝隙中线）。
  - 同 x 直线 `M ${scx} ${s.y} L ${tcx} ${t.y+56}`；不同 x：`M ${scx} ${s.y} V ${midY} H ${tcx} V ${t.y+56}`。
- **同一行**（`t.y === s.y`，如并列分支互指或同排多列卡）：
  - 起点 `(scx, s.y+56)`，终点 `(tcx, t.y+56)`；`midY = round2(s.y + 56 + 14)`（该行下方走廊）。
  - `M ${scx} ${s.y+56} V ${midY} H ${tcx} V ${t.y+56}`（`scx===tcx` 时是一条向下再返回的线段，仍按同排折线输出；正常不存在同卡同排自边）。
- 同泳道连线始终限制在源/目标泳道宽度内（`x ∈ [lane.x+?, lane.x+laneW]`）；从卡片边缘出发、箭头指向目标卡边缘，满足 `marker` 可见。

### 4.2 跨泳道（`kind='cross'`）

- **目标泳道在源右侧**（`tIndex > sIndex` 时目标列必定在右，因为列序=index）：
  - `sx = s.x + s.width`、`sy = round2(s.y + 28)`（源卡右缘中点）；
  - `tx = t.x`、`ty = round2(t.y + 28)`（目标卡左缘中点）；
  - `gx = round2(L_s.x + L_s.width + FLOW_LANE_GAP/2) = L_s 右缘 + 14`（两条泳道之间的垂直走廊中线）。
  - `d = M ${round2(sx)} ${sy} H ${gx} V ${ty} H ${round2(tx)}`
- **目标泳道在源左侧**（`tIndex < sIndex`）：
  - `sx = s.x`、`sy = round2(s.y + 28)`（源卡左缘中点）；`tx = t.x + t.width`、`ty = round2(t.y + 28)`（目标卡右缘中点）；
  - `gx = round2(L_s.x - FLOW_LANE_GAP/2) = L_s 左缘 - 14`（源泳道左侧走廊中线）。
  - `d = M ${round2(sx)} ${sy} H ${gx} V ${ty} H ${round2(tx)}`
- 走廊宽度 28px：`gx` 距左泳道右缘 14px、距右泳道左缘 14px；水平段先进入走廊、在走廊内垂直走到目标卡中线高度、再水平进入目标卡边缘。跨泳道连线始终走相邻泳道之间的真实间隙，不穿过链路头文字；垂直段可能被源/目标之间其他泳道的卡片遮挡（连线层 `z-index:2` < 卡片层 `z-index:3`，与 r75/r80 相同），这是可接受的分层（箭头落在目标卡边缘，不被卡片盖住；走廊 x 不在任何卡内）。
- 实/虚线：`data-upstream-done={link.upstreamDone}`，真=实线+成功色，假=虚线+中性色（沿用 r80 的 `[data-flow-stage-link]` 与 `[data-upstream-done="true"]` CSS，不改色值）。`upstreamDone = edge.upstreamDone !== false`。
- 箭头方向：`marker-end` 指向 `to`（目标卡），沿用既有 `url(#flow-arrow)` 与 `url(#flow-arrow-done)`。若 marker 定义仅按 done 切换，保持现状；一条边只有一个箭头终点。

### 4.3 连线绘制层

- 单个 `<svg>` 覆盖整个 `viewport`（与 r75 相同），先画所有 `stageLinks`（DOM 顺序 = 有效边顺序），再画泳道与卡片（`[data-flow-edge-layer]` z-index 2；链路头 z-index 1；节点卡 z-index 3，沿用既有 CSS）。SVG 设 `aria-hidden`、`focusable="false"`、`pointer-events:none`、`overflow:visible`（沿用）。
- 每条 `<path>` 属性：`d={link.d}`、`data-flow-stage-link={link.key}`、`data-flow-link-kind={link.kind}`、`data-flow-link-from={link.fromTask}`、`data-flow-link-to={link.toTask}`、`data-upstream-done={link.upstreamDone ? 'true' : 'false'}`、`markerEnd={...}`。

---

## 5. 契约、DOM、文案与样式改动清单

### 5.1 `FlowView` / `FlowLayout` 契约

- `FlowView`（`src/shared/types.ts:901`）：**零改动**；`nodes`/`edges` 读取语义不变。
- `FlowLayout` 接口字段名：**不变**（`width/height/nodes/stages/stageLinks`）。`stages` 的元素语义由「阶段/角色块」变为「泳道」，消费方只有 `FlowCanvas.tsx`（grep 确认：`src/client/views/FlowCanvas.tsx` 与测试）。`FlowLayout` 仍由 `flowLayoutOf(flow,width)` 单一 owner 产出，组件不二次计算坐标/分组。
- 删除：`FlowStageView.waveBlocks`、`waveLayout`；`FlowStageLinkView.fromWave`、`toWave`；`FlowWaveLayoutKind`；§2.2/§2.5/§2.6 所列常量。新增：`laneIndex`、`laneRoles`、`FlowStageLinkView.kind/fromTask/toTask/fromIndex/toIndex`、`FLOW_LANE_MIN_WIDTH/FLOW_LANE_GAP/FLOW_LANE_ROW_GAP`。
- 不保留 r80 字段别名/兼容层：两个渲染点与测试同批迁移；外部快照只暴露 `FlowView`，不含布局字段，故无跨端兼容问题。

### 5.2 `FlowCanvas.tsx` 改动点（行号以当前源为准）

| 位置 | 改动 |
|---|---|
| `:98` 附近 `hasConcurrent` | 删除；改为 `const hasLanes = layout.stages.length > 1`、`const hasLinks = layout.stageLinks.length > 0`；两者都不再依赖 `waveBlocks/waveLayout`。 |
| 空态分支 `<section data-region="task-flow" aria-label="阶段流程">` | `aria-label="链路流程"`；空态文案改为 `计划里还没有任务，落盘后这里会按链路列出任务`（`<p data-flow-empty>`）。 |
| `[data-flow-canvas]` 的 `aria-label` | `canvasLabel = "链路流程，共 " + stages.length + " 条链路、" + nodes.length + " 个任务，每条链路自上而下流转" + (hasLinks ? "；实线箭头表示上游已完成，虚线表示上游未完成" : "") + (hasLanes ? "；并排的多条链路相互并行、各自独立" : "")`。空态不渲染画布（沿用）。 |
| 视口 `<div style={{width: layout.width, height: layout.height}}>` | 不变；`layout.width` 可大于量宽（§3.2），由 canvas 的 `overflow-x:auto` 滚动。 |
| 泳道 wrapper | 保留 `data-flow-stage={stage.key}`、`data-flow-stage-index={String(stage.index)}`；**删除** `data-flow-wave-layout`；**新增** `data-flow-lane-index={String(stage.laneIndex)}`。位置/尺寸仍 `left: stage.x; top: stage.y; width: stage.width; height: stage.height`（style 不变）。 |
| 链路头 `[data-flow-stage-head]` | role=heading aria-level=3；`aria-label` 按 §2.3；可见：序号徽标、图标、名称（`title={stage.name}`）、`×count`（count>1）。**删除** stacked 态的 `data-flow-stage-concurrent`「同时」徽标。 |
| 卡片按钮 `[data-flow-node]` | 结构与 r75-r80 相同（角色前缀、标题、时长、`↑N` 上游、状态胶囊、成员跳转 `↗`）；`data-flow-row/col`、`data-flow-stage-index`、`data-status`、`data-tone`、`data-member-jump`、`memberId` 全保留；`row/col` 取新网格值。点击/跳转逻辑不变（`onSelectTask`、`onJump`、closedRun 只读规则不变）。 |
| 连线 `<path>` | 字段与属性按 §4.3；删除 `fromWave/toWave` 依赖（原本未输出到 DOM）；保留 `data-flow-stage-link`、`data-upstream-done`。 |
| 图例 `<p data-flow-legend title={...}>` | 渲染条件由 `links>0 \|\| hasConcurrent` 改为 `hasLinks \|\| hasLanes`。内容顺序：先（若 `hasLanes`）`<span data-legend-lanes="parallel">并排的多条链路 = 并行流转，各自独立</span>`；再（若 `hasLinks`）既有实线段 `[data-legend-line="solid"]` + `实线 = 上游已完成`、虚线段 `[data-legend-line="dashed"]` + `虚线 = 上游未完成`。`title` 为可见文本段按 `；` 连接：无连线时只有 `并排的多条链路 = 并行流转，各自独立`，无并行列时只有 `实线 = 上游已完成；虚线 = 上游未完成`。图例对屏幕阅读器可见（不设 aria-hidden）；色块 span 维持既有 aria-hidden。 |
| 其余 | 成员跳转、focus 恢复、ResizeObserver、键盘可达、closedRun 只读逻辑零改动。 |

### 5.3 `styles.ts` 改动（唯一样式 owner）

- **删除** `[data-region="task-flow"] [data-flow-stage-concurrent]` 整条规则（当前约 `:2358` 起，`font:` 简写块）；不新增其它规则。
- 保留：`[data-flow-stage]` 绝对定位、`[data-flow-stage-head]` z-index 1、`[data-flow-stage-link]` z-index 2/虚线/完成态、`[data-flow-node]` z-index 3、`[data-flow-legend]` z-index 4、`[data-flow-canvas]` `overflow-x:auto; overflow-y:hidden`（横向滚动即多泳道退化通道，无需改 CSS）。
- 行距变化（行间距统一 28px）只作用于布局坐标生成的 inline `top/height`，不改卡片 CSS。
- 保留文件顶部 `/* ── 阶段流程画布（r75）` 注释不改（避免 r19-flow-height 对注释横幅的多余迁移）；若实现方选择同步改注释，必须同批迁移该测试并保持其它 CSS 不动。本规格推荐**不改注释**。

### 5.4 文案与 aria 清单

| 位置 | 精确文案 |
|---|---|
| section `aria-label` | `链路流程` |
| 空态 | `计划里还没有任务，落盘后这里会按链路列出任务` |
| 画布 `aria-label` 基础段 | `链路流程，共 {L} 条链路、{N} 个任务，每条链路自上而下流转` |
| 画布 aria 连线后缀（仅 `stageLinks.length>0`） | `；实线箭头表示上游已完成，虚线表示上游未完成` |
| 画布 aria 并行后缀（仅 `L>1`） | `；并排的多条链路相互并行、各自独立` |
| 链路头 aria | `链路 {displayIndex}：{name}，共 {count} 个任务`，`allDone` 时追加 `，全部完成` |
| 数量徽标可见文案 | `×{count}`（`count>1` 才渲染） |
| 图例并行段（仅 `L>1`） | `并排的多条链路 = 并行流转，各自独立` |
| 图例实线段（仅 `hasLinks`） | `实线 = 上游已完成` |
| 图例虚线段（仅 `hasLinks`） | `虚线 = 上游未完成` |
| 图例 title | 上述可见段按 `；` 连接（如 `并排的多条链路 = 并行流转，各自独立；实线 = 上游已完成；虚线 = 上游未完成`） |
| 旧「阶段」「上一波次」「同时」文案 | 全部删除（canvas/图例/头部/数据属性）；源码 `grep` 不再出现 `上一波次`、`data-flow-wave-layout`、`waveBlocks`、`waveLayout`、`fromWave`、`toWave`、`data-flow-stage-concurrent` |

- ARIA 精简规则：纯色线段 span 继续 `aria-hidden`；状态图标 `aria-hidden` 但状态文本可见；卡片是原生 `<button type="button">`；链路头是 `role="heading" aria-level="3"` 并带完整 `aria-label`；装饰性箭头 SVG `aria-hidden="true" focusable="false"`；SVG 连线路径不单独进入可达性树，连线语义由卡片 `↑N` 的 `title/aria` 与画布 `aria-label` 承载（沿用 r75）。图例不设 aria-hidden（它是文字说明）。
- 键盘/Tab：顺序 = `layout.nodes` 展平顺序（泳道从左到右，泳道内行优先）；可聚焦元素仍只有卡片按钮（以及 closedRun 下 disabled 规则不变）；焦点环 `outline: 2px solid`（既有样式）；Esc 无浮层语义不变。

---

## 6. 状态矩阵（控件 × 空/加载/有数据/失败/禁用）

> 画布是纯展示组件：数据获取/加载/失败由挂载面（HistoryTab/TasksTab/LibraryPage 与 store）拥有；FlowCanvas 只在拿到 `flow` 后渲染（或空态）。下表明确每个控件在所有状态下的归属、文案与下一步动作，禁止出现「默认应该有」的隐含态。

| 控件 | 空 | 加载 | 有数据 | 失败 | 禁用 |
|---|---|---|---|---|---|
| 任务流区块 `section[data-region="task-flow"]` | `flow.nodes=[]`：渲染空态 `p data-flow-empty`「计划里还没有任务，落盘后这里会按链路列出任务」+ `aria-label="链路流程"`；不渲染画布/图例/连线；下一步：等待任务落盘（无按钮） | 挂载面未取得快照：不渲染 FlowCanvas，由挂载面显示既有加载态；无本组件加载骨架 | 渲染 `[data-flow-canvas]` + 视口 + 泳道/卡/连线/图例 | 挂载面请求失败：不渲染 FlowCanvas，由挂载面显示既有错误与重试；本组件不静默吞错、不展示半成品 | 历史 run/closedRun 只读视图：仍渲染全部数据；卡片跳转降级见下；无其它禁用 |
| 画布 `[data-flow-canvas]` | 不可见（空态分支） | 不可见（挂载面加载） | 宽度=量宽或内容宽（横向滚动），高=`layout.height`；`aria-label` 按 §5.4 | 不可见（挂载面错误） | 只读：可横向/纵向滚动与聚焦卡片，无写动作 |
| 泳道列 `[data-flow-stage]` | 不存在（每列至少 1 卡） | 不存在 | 恒有 ≥1 列；`data-flow-stage` / `data-flow-stage-index` / `data-flow-lane-index`；左→右 = `laneIndex` 升序 | 不存在 | 与有数据相同（只读） |
| 链路头 `[data-flow-stage-head]` | 不存在 | 不存在 | 恒可见：序号+图标+`name`+`×count`（>1）；`title`=name；`aria-label` 按 §5.4；`allDone` 仅追加 aria 文本，不新增可见完成标记 | 不存在 | 同有数据；不可点击（非控件） |
| 任务卡 `[data-flow-node]`（button） | 不存在 | 不存在 | 每卡恰一个 button；`row/col` 新网格；角色前缀/标题/时长/`↑N`/状态胶囊/`↗`；状态文案沿用既有状态映射（pending/running/blocked/done/failed/cancelled/skipped…不新增文案）；hover/focus/pressed 沿用既有样式；点击触发 `onSelectTask(node)` | 不存在 | 只读/无可用成员：`data-member-jump="unavailable"`（沿用既有），按钮不设原生 disabled，仍可聚焦并选中任务；点击/Enter → 仅选中任务，并调用既有 `onJump(jump)`（由挂载面决定提示「记录里没有可跳转的成员」等既有文案）；`aria-label`/title 仍说明为任务卡 |
| 连线 `[data-flow-stage-link]`（path） | 无有效边 → 无连线 | 不存在 | 每条有效边一条 path，`d` 按 §4；`data-upstream-done=true` 实线成功色 / `false` 虚线中性色；`data-flow-link-kind/from/to`；`upstreamDone` 缺省按 true | 不存在 | 同有数据（非交互，无禁用态） |
| 图例 `[data-flow-legend]` | 隐藏（`hasLinks=false && hasLanes=false`） | 不存在 | `hasLinks || hasLanes` 时显示：并行段（L>1）+ 实/虚线段（有连线时）；`title` 为可见文本以 `；` 连接 | 不存在 | 同有数据；无交互 |
| 横向滚动条（canvas 原生） | 不适用 | 不适用 | 仅 `layout.width > 客户端量宽` 时出现（L≥2 放不下时必现）；`overflow-x:auto`；可拖/轨迹板/键盘滚动；不遮挡卡片与链路头（容器高度=layout.height，滚动条在内容区下方由 overflow 生成） | 不适用 | 可滚动 |
| 卡片跳转 `↗`（卡内状态区） | 不适用 | 不适用 | `onJump` 可用且成员存在：可点，点击跳转对应成员；`title`/`aria-label` 沿用既有「查看成员」类文案不新增 | 不适用 | `data-member-jump="unavailable"`：仍可点但只选中任务；外观与可用态区分（既有灰色/无箭头或既有不可用样式），不依赖颜色单一差异（带 title 说明） |

- 三种状态视觉可分：加载/失败只由挂载面呈现（本组件不渲染）；空态是明确的文字空态，不画空画布；有数据才出现画布；禁用跳转通过 `data-member-jump` 属性 + 既有样式 + title 三重区分，非颜色单一编码。

---

## 7. 窄宽、滚动与可读性

### 7.1 宽度分档行为

| 量到宽度 W | 单链路 L=1 | 多链路 L≥2（例 L=2 / L=3） |
|---|---|---|
| `< 240`（含 320 容器内测到更小/0/NaN） | 归一到 `W=240`；`laneW=216`；`cols=1`；`layout.width=240`，内部横向滚动 | 归一到 240；放不下 → `laneW=240`、`layout.width = 532`（L2）/ `800`（L3），整图横向滚动 |
| `W=240`（含归一后的 `<240`） | `laneW=216`，`cols=1`，`cardW=216`，`layout.width=240` | L=2：`layout.width=532`，`laneW=240`，`cols=1`，`cardW=240`，`x=[12,280]`，横向滚动；L=3：`layout.width=800`，`x=[12,280,548]`，横向滚动 |
| `W=320`（目标窄宽） | `laneW=296`，`cols=1`，`cardW=296`，`layout.width=320`，单列自上而下 | L=2：`layout.width=532`、`x=[12,280]`；L=3：`layout.width=800`、`x=[12,280,548]`；canvas 横向滚动，纵向不截断（整图高按内容，纵向由挂载面滚动） |
| `W=509` | `laneW=485`，`cols=1`，`cardW=485` | L=2：`C=485<532` → 横向滚动 532；L=3 → 800 |
| `W=510` | `laneW=486`，`cols=2`，`cardW=240`，卡 x=12/258 | L=2：`C=486<532` → 横向滚动 532 |
| `W=531` | `laneW=507`，`cols=2`，`cardW=round2((507-6)/2)=250.5`，x=12/268.5 | L=2：`C=507<532` → 横向滚动 532 |
| `W=532` | `laneW=508`，`cols=2`，`cardW=251`，x=12/269 | L=2 恰好 `laneW=240`、`x=[12,280]`、`width=532`，无滚动；L=3 → 滚动 800 |
| `W=760` | `laneW=736`，`cols=3`（`floor(742/246)=3`），`cardW=241.33` | L=2：`laneW=(736-28)/2=354`，`cols=1`，`x=[12,394]`；L=3：`C=736<800` → 横向滚动 800 |
| `W=800` | `laneW=776`，`cols=3`（`floor(782/246)=3`），`cardW=round2((776-12)/3)=254.67` | L=2：`laneW=374`，`x=[12,414]`；L=3：`laneW=240`、`x=[12,280,548]`、无滚动 |
| `W=1000` | `laneW=976`，`cols=3`（`floor(982/246)=3`），`cardW=321.33` | L=2：`laneW=474`，`x=[12,514]`；L=3：`laneW=306.67`，`x=[12,346.67,681.33]`；L=4：`C=976<1068` → 横向滚动 `1068`，`laneW=240`、`x=[12,280,548,816]` |

- 窄宽优先级：不重叠/不裁切 > 卡片可点 > 留白。320px 下多链路必然横向滚动（每列 240 是下限，不是压缩到 100 多 px），因为把并行链路压进一屏会重新造成卡片混看；单链路 320 下正常单列 296px 卡宽。
- 横向滚动容器只由 `[data-flow-canvas]` 承担（既有 CSS）；视口宽度 `layout.width` 作为滚动内容宽；`[data-flow-viewport]` 绝对定位子元素均在其内部，右/下内边距 12px 保证末列不被裁切。
- 大图：`layout.height` 随 `maxRows` 增长（每多一行 +84px），纵向滚动由挂载面既有容器承担；不设固定 600px 画布、不做虚拟化（任务数量级沿用既有）。
- 长文本：卡标题、角色前缀、链路头名称全部单行省略（`min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap`）并带 `title` 全文；链路头 `title={name}`、卡内标题 `title={node.title}`（沿用既有）。

### 7.2 可访问性自查

- 卡片按钮命中区高 56px、宽 ≥240（单链路 216 例外时仍 >24）；链路头非交互；图例非交互。
- 聚焦顺序=视觉顺序（泳道左→右、行优先）；焦点环 2px outline；焦点不落到 body（沿用 FlowCanvas 的焦点保存/恢复；resize 不抢焦点）。
- 文本对比度：沿用宿主 token（正文 `label-primary` / 次级 `label-secondary` / 画布底），不新增颜色；状态胶囊/图例/虚线实线均有文字或线型/图标冗余，不靠颜色单独传达。
- `prefers-reduced-motion`：无新增动效。

---

## 8. 与 r80（及 r78/r75）的关系与兼容策略

1. **并排语义替换**：r78/r80 是「同一波次内按角色块并排，放不下时竖向堆叠（stacked）」；r81 是「链路列并排，放不下时整图横向滚动」，**不再有 stacked 分支**。因此删除：`waveBlocks`、`waveLayout`、`FlowWaveLayoutKind`、`data-flow-wave-layout`、`data-flow-stage-concurrent` 徽标、`FLOW_STAGE_PARALLEL_MIN`、`FLOW_WAVE_BLOCK_GAP`、`FLOW_STAGE_GAP`、`FLOW_CONNECTOR_INSET`，以及 `FlowStageLinkView.fromWave/toWave`。
2. **保留并复用**：`FlowView`、`FlowLayout` 字段名、`FlowCanvas` 的 DOM 钩子（`data-flow-stage`、`data-flow-stage-head`、`data-flow-stage-badge/icon/name/count`、`data-flow-node`、`data-flow-row/col`、`data-flow-legend`、`data-flow-stage-link`、`data-upstream-done`）、卡片内部结构、按钮与 `onSelectTask/onJump`、焦点/resize 逻辑、CSS 布局层叠、`FLOW_PADDING/FLOW_MIN_WIDTH/FLOW_CARD_MIN_WIDTH/FLOW_CARD_GAP/FLOW_CARD_HEIGHT/FLOW_STAGE_HEAD_HEIGHT/FLOW_STAGE_HEAD_GAP/FLOW_ARROW_SIZE`。
3. **key 变更**：`key` 从 r78/r80 的 `${waveIndex}:${roleKey}` 改为 `lane:${laneIndex}:${entryRoleKey}`；`displayIndex` 仍全局顺延，`count` 仍只算本块（=泳道），但块边界改为链路而非波次角色块。
4. **不提供旧字段兼容垫片**：`FlowLayout` 只在 client 内部使用（`FlowCanvas` + 测试）；`FlowView` 快照契约未变，旧快照缺 `edges` 走 §1.4 退化，不依赖旧布局字段。所有消费旧字段的测试同批迁移（§9.2），不保留两套几何。
5. **r78 波次/角色重复能力**：不再按时间波次分块；「同角色跨波各自成块不合并」由「同角色跨链路各自成列」替代；同一链路上同角色跨波自然上下相接。r80 的用户可见收益（并行角色并排）保留并强化为链路列并排。
6. **挂载面**：`HistoryTab.tsx`、`TasksTab.tsx`、`LibraryPage.tsx` 仍只传 `{flow, onSelectTask, members, onJump, closedRun}`，零改动；host/API/`FlowView` 零改动。

---

## 9. 测试计划

### 9.1 新增 `test/r81-flow-parallel-lanes.test.ts`

所有用例使用直接构造的 `FlowNodeView[]` / `FlowEdgeView[]` 夹具（不依赖真实磁盘状态），断言 `flowLayoutOf` 与 `FlowCanvas` 渲染（沿用 r75/r80 的 `renderToStaticMarkup` / 组件树辅助）。必须覆盖（编号对应验收项）：

| 编号 | 断言（必须精确） |
|---|---|
| R81-01 顺序链不拆 | `R→A→B→C`（同角色或混角色）：仅 1 条 `stage`，`key='lane:0:<入口角色键>'`，`nodes` 按时间排序 `[R,A,B,C]`；`laneRoles` 按出现去重；`stageLinks` 含 3 条 `kind:'same'`，连线各自向下直线或折线且 `fromIndex=toIndex=0`。 |
| R81-02 并列根 | 无 edges、3 个角色根：3 列并排，`x` 严格递增且每列 `laneW` 相同；`laneIndex=[0,1,2]`、`displayIndex=['01','02','03']`；`layout.nodes` 展平 = 泳道→卡；无 `stageLinks`、图例只显示并行段。 |
| R81-03 用户场景 A | `A(前端)→C1(测试)`、`B(后端)→C2(测试)`（A、B 无入边，C1/C2 同 `roleId='qa'` 同 `roleName='测试'`）：2 列；`C1.stageIndex !== C2.stageIndex`（分别 0/1）；`C1.x !== C2.x`；两列 `key` 不同；**不存在任何一列同时含 C1、C2**（`stages.every(s => !(ids(s).includes('C1') && ids(s).includes('C2')))`）；每列卡 ids 为 `[A,C1]`、`[B,C2]`；`y(C1)=y(C2)`（同为首列第二行，验证并排对齐）；`stageLinks` 2 条 `same`，`upstreamDone` 按边值。 |
| R81-04 用户场景 B（分叉到同角色） | `R→A`、`R→B`、`A→C1(测试)`、`B→C2(测试)`：3 列 `[R]`、`[A,C1]`、`[B,C2]`；`R` 的 `children` 去重 2 → A/B 各新列；C1/C2 各自并入 A/B 列（因为 A/B 各自 children 唯一）；C1、C2 `x` 不同、分列。 |
| R81-05 diamond 汇合 | `A→C1`、`B→C2`、`C1→D`、`C2→D`：D 的主父按 `(laneIndex,planIndex)` 取 C1 列；D 只出现一次且在 C1 列；`C2→D` 为 `kind:'cross'`、`fromIndex=1,toIndex=0`，`d` 从 C2 卡左缘 `(C2.x, C2.y+28)` 出发，`gx = lane[1].x - 14`，垂直到 `D.y+28`，终点 `(D.x+D.width, D.y+28)`；`C1→D` 为 `same`。 |
| R81-06 分叉多孩子 | `R→A`、`R→B`、`R→C`：3 条新链 + `R` 列 = 4 列（R 的 children=3 ≥2）；每个孩子列单卡；3 条 `same?`（R→A/B/C 均 `cross`，因孩子都在新列；R 列与孩子列不同）。若 `R→A→A2`：`A2` 并入 A 列（A 的 children=1）。 |
| R81-07 汇入同角色不同上游 | 两个父 `P1/P2` 各自 `→ C`（同一张 C 卡，C 同角色）：C 只出现一次（在 `primary` 较小 laneIndex 的父列）并新列/并入规则按 §1.3；另一父→C 为 `cross`；不存在 C 被复制到两列。 |
| R81-08 同角色跨波归位 | 同一链 `A(开发)→B(测试)→C(开发)`：1 列 `[A,B,C]`，`name='开发 → 测试 → 开发'`，`cols` 下按时间 row-major；无按角色/波次拆列；另一链同角色的 `B2` 在自己的列，不与 B 同列。 |
| R81-09 退化：无 edges/旧快照 | `edges: []` 与 `edges: undefined as any` / 缺字段 / 非数组：按角色键分泳道（同角色一列），同列按时间排序；`stageLinks=[]`；不抛错、不改 `flow`；输出与纯无依赖角色泳道一致（缺 edges 与 `[]` 布局深度相等）。 |
| R81-10 缺 roleId/空串/无 roleName | `roleId` 缺省有 `roleName` → 用 roleName；`roleId`/`roleName` 都缺 → `FLOW_ROLE_FALLBACK` 列名；不丢卡、键为 `lane:i:角色未记录`。 |
| R81-11 无时间/部分无时间 | 有 edges 时：无 `duration`/`startAt` 非有限的任务排在链路上/角色列的末尾（时间排序最后），仍参与依赖归属；全部无时间时链内按 `planIndex` 稳定；无时间不进入 `startAt` 计算、不产生 NaN 坐标。 |
| R81-12 cancelled/skipped/done/allDone | cancelled/skipped 仍出现在其链路且 `count` 计入；`allDone` 仅全 `done` 为 true（含 cancelled 的链路为 false）；取消不改变其他任务的链路归属；`upstreamDone` 严格取 `edge.upstreamDone !== false`（不取源卡状态/源泳道 allDone）——边 `upstreamDone:false` 显示虚线，`undefined/true` 实线。 |
| R81-13 有效边过滤/自环/悬空/重复 | 自环 `A→A`、悬空 `to`/`from`、重复 `(from,to)`（保留首次 `upstreamDone`）不产生重复连线/死循环；`stageLinks` 数量=有效去重边数；`key='from->to'` 唯一且顺序=有效边出现顺序；`upstreamPending` 仍按原始规则不回归。 |
| R81-14 环 | `A→B→C→A`：不死循环、有限时间完成；每任务恰出现一次；`stages.length ≥ 1` 且每个 stage ≥1 卡；`stageLinks` 3 条（有效边）；无 NaN。 |
| R81-15 宽度与几何（参数化 `W=[0,NaN,100,240,296,320,509,510,532,560,760,800,1000]`）：L=1、L=2、L=3、L=4 断言 `columns/rows/x/y/width/height` 逐值（§3.2/§3.3 公式化期望，不写死单点）；特别断言：`W=320,L=2 → layout.width=532, laneW=240, x=[12,280]`；`W=510,L=2 → 532`；`W=532,L=2 → laneW=240, x=[12,280], width=532`；`W=560,L=2 → laneW=254, x=[12,294]`；`W=800,L=3 → laneW=240, x=[12,280,548]`；`W=240,L=1 → laneW=216, cols=1`；`W=510,L=1 → cols=2, cardW=240`；`W=760,L=1 → cols=3, cardW=241.33`。 |
| R81-16 行高/总高/不重叠 | 所有宽度下：`lane.height = 16+84×rows`；`layout.height = 24+max(H)`；`rows×cols ≥ n`、最后一行左对齐；卡片矩形两两不重叠（容差 0.01）、不越出泳道/画布；卡片 `height===56`、`width===round2(cardW)`；相邻泳道水平间距=28（放得下时）或=28（滚动时）；`x_j` 严格递增。 |
| R81-17 同泳道连线 | 同列上下不同卡：`M scx sy L tcx ty` 或 `V midY H tcx V ty`（`midY = 源底 + 14`）；同列同列跨列（cols=2）时折线；目标在上方用 `t.y+56+14`；同一行用源底下方走廊；所有端点落在卡片边缘、`d` 可被解析为 `M/L/V/H` 且所有数值有限、已 `round2`。 |
| R81-18 跨泳道连线 | L=3 中 lane0→lane2（右侧）：起点 `(s.x+s.width, s.y+28)`，`gx=lane0.x+lane0.width+14`，终点 `(t.x, t.y+28)`，`d` 精确等于 `M sx sy H gx V ty H tx`；反向（lane2→lane0）：`gx=lane2.x-14`，起点左缘、终点右缘；箭头 `markerEnd` 存在、`data-upstream-done` 与 `edge.upstreamDone` 一致（true 实线 false 虚线）；SVG 在 DOM 中先于卡片层（`[data-flow-edge-layer]` 在节点 wrapper 之前）。 |
| R81-19 键/序号/计数/key 唯一性 | 每条 stage：`key=lane:${i}:${入口角色键}`、`index=laneIndex=i`、`displayIndex=pad2(i+1)`、`count=lane.nodes.length`、`nodes.length===count`、`allDone` 正确；跨不同入口角色/不同 laneIndex 的 key 全局唯一；`layout.nodes` 每张卡只出现一次；`stageKey/stageIndex` 与所属 stage 一致；`layout.nodes` 展平顺序 = stages 顺序→卡序。 |
| R81-20 FlowCanvas 渲染（DOM） | `renderFlow` 断言：section `aria-label="链路流程"`；空态文案精确；单链路无连线/无并行时无图例；多链路+无 edges：图例含并行段、不含实/虚线；多链路+有 edges：图例含三段且 title 为 `并排的多条链路 = 并行流转，各自独立；实线 = 上游已完成；虚线 = 上游未完成`；画布 `aria-label` 精确（含后缀组合 3 种）；链路头 aria 精确（allDone 有无两种）；`×count` 仅 count>1 出现；**不存在** `data-flow-wave-layout`、`data-flow-stage-concurrent`、`同时`、`上一波次`、`阶段 ` 文案；每条 path 带 `data-flow-stage-link/from-link-kind/from-link-from/to-link-to/upstream-done`；卡片 `data-flow-row/col/stage-index/node` 与布局一致；`hasConcurrent` 不再定义。 |
| R81-21 320px 窄宽渲染 + 滚动 | 以 `width=320` 布局并渲染：L=3 时 `viewport` style 宽=800（>320），canvas 规则含 `overflow-x:auto`；L=1 时 viewport 宽=320；卡片/头部文本 `text-overflow:ellipsis` 的既有规则存在；`data-flow-stage-count` 存在（r19 守卫不回归）；无 `[data-flow-stage-concurrent]` 样式规则残留（`styles.ts` 源码不含该钩子；无孤立 CSS 钩子，r62 卫生校验通过）。 |
| R81-22 纯函数/确定性 | 深拷贝 `flow` 前后 `deepEqual`；重复调用同输入返回 `deepEqual`；不修改 `nodes/edges` 元素；不依赖 `Date/Math.random`；不同输入顺序中无关泳道不互相影响；缺省/非法 `width`（`undefined as any`、`NaN`、`-1`、`0`、`1e9`）按归一化处理不产生 NaN/Infinity。 |

（R81-03、R81-04、R81-05、R81-15、R81-18、R81-20 为阻断级：任一失败不得合入。）

### 9.2 需迁移的既有测试（不删覆盖）

迁移原则：保留每一条断言的原始覆盖面（时间排序、列宽、行距、高度、连线、legend、aria、CSS 钩子、变异自检），只把期望值从 r78/r80 的波次-角色块契约改写到 r81 泳道契约；不得以「删除旧断言」代替迁移。新增/调整夹具当沿用旧字段空 `edges` 时改为显式 `edges`（要测依赖连线/分叉/汇合的用例必须给依赖边；纯角色/无时间退化用例保留无 edges）。

| 文件 | 需要迁移的内容 | 保留/新增覆盖 |
|---|---|---|
| `test/r80-flow-wave-parallel.test.ts` | 全部 `waveBlocks/waveLayout/stacked/parallel`、`fromWave/toWave`、波次 key、`waveH/stacked` 退化、分叉连线预期、legacy 字段断言 | 改写为 r81 的「同波次横向并排→链路列并排」「宽度不足→横向滚动」「分叉→新链路」「跨链路连线」用例；旧 r80 场景按新契约重新断言，不减少场景数 |
| `test/r80-flow-wave-parallel-qa.test.ts` | 同上 + 变异自检（M1–M7） | 变异改为 r81 契约（如：不新开分叉链路、把同角色下游合并同列、宽度不足改竖排、跨线路径 `gx` 偏移、key 无 `lane:` 前缀、`upstreamDone` 取源泳道 allDone、行距 6 等），每个变异须被新测试或迁移测试判红；保留「变异后恢复 sha256 一致」检查 |
| `test/r78-flow-role-recurrence.test.ts` | `wave` 前缀 key、波次/角色块分组、同角色跨波拆块、空 edges 场景 | 改为链路契约：同链同角色上下相接不拆；不同链同角色分列；无 edges 角色泳道；同角色跨波断言映射为跨链路/跨链路不合并 |
| `test/r78-flow-role-recurrence-qa.test.ts` | `assertGeometry` 的波次模型、`waveBlocks/waveLayout`、`stageLinks` 波次连线、键序 | 改为泳道模型；保留 12 例结构与变异自检（M1–M5 对应 r81 变异） |
| `test/r75-vertical-flow-layout.test.ts` | 单角色块高度（旧 6px 行距→28）、key（`0:r0`→`lane:0:r0`）、`stageLinks` 的 `fromWave/toWave`、`FLOW_STAGE_GAP/FLOW_CONNECTOR_INSET` 相关常量与间距、宽度表、空态深等值对象（保持 `{height,nodes,stageLinks,stages,width}`） | 改为泳道单列断言 + 行高/总高/跨链几何新场景；旧「阶段内 cols/row-major/不重叠」覆盖完整保留 |
| `test/r75-vertical-stage-flow.test.ts` | key `0:prd-writing` 等、阶段→阶段间距/不叠、`阶段 N：` 头部 aria、section/canvas `阶段流程`、legend `上一波次`、head 文案、CSS 选择器在源码中的存在性 | 改为 `lane:...` key、泳道并排/滚动不重叠、`链路 N：`/`链路流程` 文案、新 legend；CSS 钩子检查改为新规则（保留 z-index/layer/命中区/`data-flow-stage-count` 等不变量） |
| `test/r16-flow-canvas.test.ts` | 无 edges 夹具仍按旧「阶段」竖排/宽度；`data-flow-stage-index` key；legend/画布 aria；FlowCanvas 源码正则（`data-flow-wave-layout`、`hasConcurrent`） | 改为泳道布局（无 edges 角色泳道并排/横向滚动）；依赖场景显式加 edges；更新 DOM 断言与源码正则；渲染/键盘/空态覆盖不删 |
| `test/r52-flow-clarity.test.ts` | `sampleFlow` 无 edges 下的阶段块序/y 递增/几何；`stageLinks` 波次分叉；legend 文案 | 改为 `sampleFlow` 显式依赖边（或分拆角色泳道断言）；y 递增改为「列内行 y 递增 / 泳道顶 y 相同」；links 按有效边；legend 三段新文案 |
| `test/r70-flow-timeline.test.ts` | key `0:dev` 等、`withEdges.stageLinks === withoutEdges.stageLinks`、legend 文案、CSS | 改为 lane key；有/无 edges 的 `stageLinks` 差异断言（有有效边才出线）；保留空对象形状断言；legend/CSS 新契约 |
| `test/r71-flow-timeline-fix.test.ts` | 同波多角色块并排/堆叠断言（`:155-210`）、`waveLayout`、阶段 y 递增、legend、links | 改为泳道列不重叠/行优先/时间顺序断言；无 edges 的时间/无时间退化改为角色泳道 + 链内末尾；保留 r71 时间排序/轴压缩等不变量（若涉及布局期望按新坐标更新） |
| `test/viewmodel.test.ts` | `flowLayoutOf` 相关：keys、`fromWave/toWave`、`waveBlocks`、高度/列宽期望、链接 deepEqual | 迁移为泳道期望；保留排序稳定性/不修改入参/空输入等既有断言 |
| `test/client-ui.test.ts` | `:1145-1199` 源码/DOM 正则：legend 文案 `实线 = 上一波次全部完成`/`虚线 = 上一波次未全部完成`、canvas `阶段流程…`、`实线箭头表示上一波次…`、`data-flow-wave-layout` 等 | 改为新文案（§5.4）并断言旧字符串不存在；保留其它 UI 契约断言 |
| `test/r19-flow-height.test.ts` | 若改 CSS 顶部横幅注释需同步；否则不改 | 推荐不动注释；确保 `data-flow-stage-count` 仍在源码出现（r81 DOM 保留） |
| `test/r54-library-drawer-jump.test.ts`、`test/r57-run-scoped-jump.test.ts`、`test/r16-flow-canvas*.test.ts` 等其它引用 | 搜索 `阶段流程`、`上一波次`、`waveBlocks`、`waveLayout`、`fromWave`、`toWave`、`data-flow-stage-concurrent`、`FLOW_STAGE_GAP`、`FLOW_CONNECTOR_INSET`、`FLOW_STAGE_PARALLEL_MIN`、`FLOW_WAVE_BLOCK_GAP` 的测试 | 逐文件迁移至新文案/新字段；不删除这些测试，只更新锁定旧契约的断言；新增 `grep` 守卫（可见文案/源码不再含旧词）放在 r81 测试里 |

- 迁移后全量基线预期变化由实现/QA 实测记录；建议新增 `test/r81-flow-parallel-lanes-qa.test.ts`（QA 独立验收，从用户场景 A/B 出发，不引用实现内部中间量，直接断言「C1/C2 在两条不同列、x 不同、无同列」以及 diamond、跨线路径、320 横向滚动、aria/图例/键）。实现方测试（上表 `R81-01..22`）与 QA 独立测试互补，不互删。
- 推荐变异自检（QA）：M1 分叉不新开链路（应红 R81-04/06）；M2 同角色跨链合并可归入同列（应红 R81-03）；M3 宽度不足改竖排/缩小列宽（应红 R81-15/21）；M4 跨线 `gx` 取泳道中心/卡片中心（应红 R81-18）；M5 key 不带 `lane:` 前缀（应红 R81-19）；M6 `upstreamDone` 取源 stage `allDone`（应红 R81-12/18）；M7 行间距改回 6（应红 R81-16）；M8 legend/aria 保留「上一波次/阶段」（应红 R81-20）。

### 9.3 回归与收尾命令（实现/QA 执行）

- 定向：`node --test test/r81-flow-parallel-lanes.test.ts test/r80-flow-wave-parallel.test.ts test/r80-flow-wave-parallel-qa.test.ts test/r78-flow-role-recurrence.test.ts test/r78-flow-role-recurrence-qa.test.ts test/r75-vertical-flow-layout.test.ts test/r75-vertical-stage-flow.test.ts test/r16-flow-canvas.test.ts test/r52-flow-clarity.test.ts test/r70-flow-timeline.test.ts test/r71-flow-timeline-fix.test.ts test/viewmodel.test.ts test/client-ui.test.ts`（按实际迁移清单补全）
- 收尾一次：`pnpm typecheck`、`pnpm test`、`pnpm build`、两产物 `node --input-type=module -e "await import(...)"`、`npm pack --dry-run`（验收以实测退出码/用例数为准；基线见 AGENTS.md 变更记录）。
- 旧契约残留守卫：`grep -rn 'waveBlocks\|waveLayout\|fromWave\|toWave\|data-flow-wave-layout\|data-flow-stage-concurrent\|上一波次' src test | head` 应无命中（迁移完成后）。

---

## 10. 风险与范围

| 项 | 说明 / 缓解 |
|---|---|
| 改动面 | 仅 `src/client/viewmodel.ts`、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts` 与测试/文档；host、`src/shared/types.ts`、挂载面 `HistoryTab/TasksTab/LibraryPage` 零改动。 |
| 兼容 | `FlowView` 快照契约不变；旧快照缺 `edges` 走角色泳道退化；不保留 r80 布局字段；无跨端协议变更。 |
| 行为变化 | 行距 6→28、块高/总高变化、key/文案变化；所有锁定旧布局的测试必须同批迁移（§9.2）。 |
| 大图/窄宽 | 多链路 320px 下整图横向滚动（这是设计选择，避免压缩导致混看）；泳道按 240px 下限；高随 `maxRows` 线性增长（+84/行）。 |
| 连线遮挡 | 跨泳道垂直线段位于泳道间 28px 走廊（不穿卡片）；同泳道折线位于 28px 行缝（不穿卡片头）；若跨多列且垂直段经过中间列卡片，卡片 z-index 在上（既有分层），箭头落点在目标卡边缘可见。 |
| 语义边界 | 同一张卡被多条链路指向时只归属主链，其它入边为跨线箭头 + `↑N`；这是「任务唯一属一列」的必然；设计已用场景 A/B/diamond 锁定核心验收。 |
| 回滚 | 纯 client 改动，回滚 `viewmodel.ts/FlowCanvas.tsx/styles.ts` 与测试即可恢复 r80 行为；无数据迁移。 |
| 验收前必须真实验证 | 类型检查、r81 定向测试与迁移测试、全量测试（仅收尾一次）、渲染级断言（DOM/aria/图例）；未实际跑过的项在交付说明中标「未验证」。 |

## 11. 交付前自检

- [x] 每块区域只回答一个问题：每条泳道回答「这一条并行流转链路上各任务按时间怎么走」；链路头只回答「这是哪条链路、几个任务」；图例只回答「并排/实线/虚线含义」；同信息不在两处重复（角色名只在头部与卡内角色前缀各司其职；状态只在卡内；连线语义在画布 aria 与图例各一处，不重复到卡内说明）。
- [x] 每个控件在 §6 状态矩阵中都有一行（区块/画布/泳道/链路头/任务卡/连线/图例/滚动条/跳转），无隐含态。
- [x] 尺寸、间距、字号均为可取值表（§3.4、§3.2/§3.3），无「合适即可」；窄宽 320 行为列于 §7.1。
- [x] 颜色语义固定并复用既有 token；实/虚线、图标+文字、`data-*` 多编码；对比度口径见 §3.4/§7.2。
- [x] 破坏性操作：本迭代无任何破坏性操作/新按钮；既有卡片跳转/只读行为不变。
- [x] `FlowLayout` 字段变更（删 `waveBlocks/waveLayout/fromWave/toWave`，增 `laneIndex/laneRoles/kind/fromTask/toTask/fromIndex/toIndex`）与 `FlowView` 零改动已明确；r80 删改与兼容策略见 §8。
- [x] 测试计划含 22 组新用例与 13+ 迁移文件，不删覆盖；核心用户场景 A/B/diamond 有阻断断言。
- [x] 范围：纯 client 布局+测试；host/FlowView/挂载面零改动。
- 验收命令（交付时执行）：`test -f docs/teamflow/2026-12-17-r81-flow-parallel-lanes/01-design.md && grep -q '链路' docs/teamflow/2026-12-17-r81-flow-parallel-lanes/01-design.md && grep -q '泳道' docs/teamflow/2026-12-17-r81-flow-parallel-lanes/01-design.md`
