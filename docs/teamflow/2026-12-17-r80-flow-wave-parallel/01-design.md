# r80 设计稿：同一波次内并行角色块并排布局

> 状态：设计稿（v1，2026-12-17）。本任务只交付设计规格，**不修改任何产品源码与测试**；实现方按本稿落 `src/client/viewmodel.ts` 的 `flowLayoutOf`（含 `FlowStageView` / `FlowStageLinkView` 扩展、新常量）、`src/client/views/FlowCanvas.tsx` 文案/属性/图例渲染、`src/client/styles.ts` 一条新规则，以及测试迁移与新增 `test/r80-flow-wave-parallel.test.ts`。
>
> 范围：需求任务卡 w1（`docs/teamflow/2026-12-17-r80-flow-wave-parallel/`）。目标一句话：**一个波次内若有 m 个角色块，宽度够就同一 y 横向并排（每块等分内容宽、块宽 ≥ 240px），宽度不够该波退化为竖向堆叠（块全宽、y 递增）；连接线从上一波底中线分叉到下一波每一块（退化堆叠时只连首块）；单块波与 320px 窄宽结果与 r78 完全一致。**

---

## 1. 现状与决策总览

### 1.1 现状（r78 已实现，`src/client/viewmodel.ts:3152-3327`）

- `flowLayoutWidthOf(width)`（`:3126`）：非有限回退 `FLOW_MIN_WIDTH=240`，否则 `Math.max(240, Math.floor(width))`。
- 全局先算 `C = W - 24`、`cols = max(1, floor((C+6)/246))`、`cardW = round2((C-(cols-1)*6)/cols)`（`:3153-3156`）。
- 第 1 层时间波次 `waves`（`:3179-3213`）：半开区间 `[startAt,endAt)` 重叠连通分量，零时长达界/内部特例、无时间任务末尾「时间待定」波；**不改**。
- 第 2 层波内按角色归块 `byRole`（`:3221-3227`）：Map 插入序 = 本波计划序首次出现；`stage.key = `${waveIndex}:${roleKey}``，`roleKey = roleId ?? roleName ?? FLOW_ROLE_FALLBACK`；**不改**。
- 现状所有阶段块都是 `x = FLOW_PADDING`、`width = C`、`y = cursorY`（前一阶段 `y+H+28`），块内卡用全局 `cols/cardW`；连接线只连 `上一波最后一块 → 下一波第一块`，x 恒为 `W/2`。
- 结果：同一波次的多角色块被迫上下排（例如 510px 宽的「测试」与「开发」看起来像先后两个阶段），与时间波次语义不符。

### 1.2 r80 决策（实现与评审以本节为准）

| 决策 | 取法 | 理由 |
|---|---|---|
| 并排触发 | 仅当本波块数 `m > 1` 且 `C ≥ m×240 + (m-1)×6`（等价均分后块宽 ≥ `FLOW_STAGE_PARALLEL_MIN=240`） | 与 r75「每列 ≥240px」断点同源；`m=2` 时 `W ≥ 510`，与 r75 双列断点一致 |
| 块宽公式 | `blockW = round2((C - (m-1) × FLOW_WAVE_BLOCK_GAP) / m)`，`FLOW_WAVE_BLOCK_GAP = 6` | 与卡片 gap 同值，246 整除关系延续（`246 = 240+6`）；块间距和块内 gap 同视觉密度 |
| 并排块 x | `x_j = round2(FLOW_PADDING + j × (blockW + FLOW_WAVE_BLOCK_GAP))`，`j=0…m-1`；所有块 `y = waveY` | 与 r75 卡片列 x 公式同形；块高可不等时顶对齐 |
| 块内列数 | **按块宽重算**：`blockCols = max(1, floor((blockW + 6) / 246))`，`cardW = round2((blockW - (blockCols-1)×6) / blockCols)` | 块宽可能小于 486 → 单列；≥486 才双列；不能用全局 `cols` |
| 块高/波高 | 块 `rows = max(1, ceil(count / blockCols))`，`H = 36 + 8 + rows×56 + (rows-1)×6`；**波高 `waveH = max_j(H_j)`**（并排）；`y` 下一波 = `waveY + waveH + 28` | 波内并排顶对齐，下一波必须让过最高块 |
| 退化（竖向堆叠） | 该波 `m > 1` 但 `C < m×240 + (m-1)×6` → 该波所有块 `width=C, x=FLOW_PADDING`，首块 `y=waveY`，其后 `y = 上一块 y + 上一块 H + 28`；`waveH = ΣH_j + (m-1)×28`；下一波 `y += waveH + 28` | 块宽不足 240 时卡片内容会被裁切；**只退化该波**，同图其它足够的波仍并排；`m=1` 波永不受影响（逐字等同 r75/r78 几何） |
| 并行语义保质 | 退化波的块头渲染可见「同时」徽标；并排波靠空间并置 + 图例 + aria；两种多块波都进图例说明与 `data-flow-wave-layout` 属性 | 退化后竖向顺序会成为「伪先后」；必须用文字/aria 明示同一波同时进行（不能只靠位置） |
| 连线 | 相邻波次：源波底中线 `(round2(W/2), waveBottom + 4)` → 下一波**每一块**顶中线 `(round2(to.x + to.width/2), to.y - 4)`；下一波为退化堆叠时只连**首块**（后续块被首块遮挡，且同波本身同时）；同波块间零连线 | 分支线表达「上一波整体推进到下一波的每个并行块」；不穿过任何卡片（线只在 20px 波间带内斜向） |
| 数据契约 | 扩 `FlowStageView` 两个字段 `waveBlocks`/`waveLayout`；扩 `FlowStageLinkView` 两个字段 `fromWave`/`toWave`；`FlowLayout` 字段不变；`FlowView` 契约不变 | FlowCanvas 需要知道退化/并行以补「同时」文案与属性；连线需要明确源/目标波次（见 §5） |
| 单块波不变 | 所有波次都 `m=1` 时，输出几何、连线 `d/fromIndex/toIndex/key/upstreamDone` 与 r78 逐值一致（仅新增字段） | r78/r75/viewmodel 既有断言不删覆盖，只补新字段断言 |

---

## 2. 同波并排规则与精确几何（可直接照写）

### 2.1 常量（`src/client/viewmodel.ts`，唯一 owner）

| 常量 | 值 | 状态 | 用途 |
|---|---|---|---|
| `FLOW_STAGE_PARALLEL_MIN` | `240` | **新增导出** | 并排时单个角色块最小宽（px）；低于此宽度该波退化 |
| `FLOW_WAVE_BLOCK_GAP` | `6` | **新增导出** | 同一波并排角色块之间的水平间距（px）；与 `FLOW_CARD_GAP` 同值但语义独立，不互相替换 |
| `FLOW_PADDING` | `12` | 沿用 | 画布四边留白 |
| `FLOW_MIN_WIDTH` | `240` | 沿用 | 画布最小宽；`flowLayoutWidthOf` 不变 |
| `FLOW_CARD_MIN_WIDTH` | `240` | 沿用 | 卡片最小宽，用于块内 `blockCols` 计算 |
| `FLOW_CARD_GAP` | `6` | 沿用 | 卡片水平/垂直间隙 |
| `FLOW_CARD_HEIGHT` | `56` | 沿用 | 单卡高 |
| `FLOW_STAGE_HEAD_HEIGHT` | `36` | 沿用 | 块头高 |
| `FLOW_STAGE_HEAD_GAP` | `8` | 沿用 | 块头到首行卡片间距 |
| `FLOW_STAGE_GAP` | `28` | 沿用 | 相邻波次垂直间距；退化波内相邻块垂直间距同样用 28 |
| `FLOW_CONNECTOR_INSET` | `4` | 沿用 | 连线两端相对波底/目标块顶内缩 |
| `FLOW_ARROW_SIZE` | `8` | 沿用 | 箭头 8×8 |
| `FLOW_ROLE_FALLBACK` | `'角色未记录'` | 沿用 | 角色键兜底 |

> `flowLayoutWidthOf` **不改**；`FLOW_MIN_WIDTH`／`FLOW_CARD_MIN_WIDTH`／`FLOW_PADDING` **不改值**；不新增宽度归一化函数。

### 2.2 算法（把 r78 step 3 的逐块几何替换为「按波定块位 → 逐块算内部」）

```ts
// 前置与 r78 相同：W/C；空计划提前返回；byId/upstreamOf；waves 扫描。
const wavePlans: Array<{
  waveIndex: number
  layout: 'single' | 'parallel' | 'stacked'
  y: number
  height: number
  bottom: number
  blocks: Array<{ roleKey: string; entries: FlowGroupEntry[]; x: number; y: number; width: number; height: number }>
}> = []
let cursorY = FLOW_PADDING

for (let waveIndex = 0; waveIndex < waves.length; waveIndex += 1) {
  const wave = waves[waveIndex]!
  // 波内按角色归块：与 r78 完全相同（byRole = Map<roleKey, Entry[]>，entries 先按 planIndex 稳定归组，块序=首次计划序）
  // 逐块：block 内 entries.sort(compareCards r78/r75 既有比较器)；以下按 byRole 顺序得到 blocks[]
  const m = blocks.length
  const parallel =
    m > 1 && C >= m * FLOW_STAGE_PARALLEL_MIN + (m - 1) * FLOW_WAVE_BLOCK_GAP
  const layout = m === 1 ? 'single' : parallel ? 'parallel' : 'stacked'
  const blockW = layout === 'parallel'
    ? round2((C - (m - 1) * FLOW_WAVE_BLOCK_GAP) / m)
    : C
  const waveY = round2(cursorY)

  let stackY = waveY
  for (let j = 0; j < m; j += 1) {
    const block = blocks[j]!
    const x = layout === 'parallel'
      ? round2(FLOW_PADDING + j * (blockW + FLOW_WAVE_BLOCK_GAP))
      : FLOW_PADDING // single/stacked 均全宽左对齐；stacked 的第 2+ 块同样 x=12
    const y = layout === 'parallel' || m === 1 ? waveY : round2(stackY)
    const blockCols = Math.max(
      1,
      Math.floor((blockW + FLOW_CARD_GAP) / (FLOW_CARD_MIN_WIDTH + FLOW_CARD_GAP)),
    )
    const cardW = round2((blockW - (blockCols - 1) * FLOW_CARD_GAP) / blockCols)
    const n = block.entries.length
    const rows = Math.max(1, Math.ceil(n / blockCols))
    const height = FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + rows * FLOW_CARD_HEIGHT + (rows - 1) * FLOW_CARD_GAP
    // stage：key=`${waveIndex}:${roleKey}`，index 全局顺延，displayIndex、name、icon、count、allDone 同 r78
    // stage 新增：
    //   waveBlocks: m
    //   waveLayout: layout
    // stage 几何：x, y, width: blockW(parallel)/C(single|stacked), height, headWidth: 同上, headHeight: 36, cols: blockCols, rows
    // 卡片 k：row=floor(k/blockCols), col=k%blockCols
    //   x = round2(x + col * (cardW + FLOW_CARD_GAP))
    //   y = round2(y + FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + row * (FLOW_CARD_HEIGHT + FLOW_CARD_GAP))
    //   width = cardW, height = 56, stageKey=key, stageIndex=index, upstream/upstreamPending 同 r78
    if (layout === 'stacked') stackY = stackY + height + FLOW_STAGE_GAP
  }

  const waveH = layout === 'single'
    ? blocks[0]!.height
    : layout === 'parallel'
      ? Math.max(...blocks.map((b) => b.height))
      : blocks.reduce((sum, b) => sum + b.height, 0) + (m - 1) * FLOW_STAGE_GAP
  wavePlans.push({ waveIndex, layout, y: waveY, height: round2(waveH), bottom: round2(waveY + waveH), blocks })
  cursorY = round2(cursorY + waveH + FLOW_STAGE_GAP)
}
```

**精确说明（消除伪代码歧义）**：

1. `single`（`m === 1`）：`x = FLOW_PADDING`、`width = C`、`y = waveY`、`blockCols = 全局 r75/r78 cols`（因为 `blockW=C`）、`cardW = 全局 r75/r78 cardW`、`height`/`rows` 同 r78 —— **逐值不变**。
   - 归一化 `W` 下路径回退：`W<240` 被 `flowLayoutWidthOf` 抬到 240；`W=240 → C=216`，此时 `blockCols = max(1, floor(222/246)) = 1`、`cardW = 216`，与 r78 相同。
2. `parallel`（`m > 1` 且 `C ≥ m×240 + (m-1)×6`）：
   - `blockW = round2((C - (m-1)×6) / m)`；`x_j = round2(12 + j × (blockW + 6))`，`j=0…m-1`；所有块 `y = waveY`。
   - `blockCols = max(1, floor((blockW + 6) / 246))`；`cardW = round2((blockW - (blockCols-1)×6) / blockCols)`。
     （`blockW ∈ [240, 485.99] → blockCols=1, cardW=blockW`；`blockW ≥ 486 → blockCols≥2`，如 W=1006、m=2：C=982、blockW=488 → blockCols=2、cardW=241。W=760、m=2：blockW=365、blockCols=1、cardW=365。）
   - 卡片相对视口绝对坐标：`x = round2(block.x + col × (cardW + 6))`，`y = round2(block.y + 44 + row × 62)`；卡宽 = `cardW`、高 = 56。
   - 块高按本块行数：`rows = max(1, ceil(count / blockCols))`，`H = 36 + 8 + rows×56 + (rows-1)×6`。
   - 波高 `waveH = max_j(H_j)`；`waveBottom = waveY + waveH`（**取最高块底，不是最后一块**）；下一波 `y = waveBottom + 28`。
3. `stacked`（退化：`m > 1` 且 `C < m×240 + (m-1)×6`）：
   - 该波每块 `width = C`、`x = FLOW_PADDING`；首块 `y = waveY`；其后第 j 块 `y_j = y_{j-1} + H_{j-1} + 28`（逐块用各自 `H` 累加，非统一高度）；
   - 块内 `blockCols`/`cardW` 按 `blockW = C` 算，与单块波一致（`W=296 → C=272 → blockCols=1、cardW=272`；`W=510、m=3` 退化时 `C=486 → blockCols=1？` 注意：`floor((486+6)/246)=2`，`cardW=240` —— 退化为全宽块时块内仍可按 r75 规则双列，**不得因为退化把块内列数压成 1**）；
   - `waveH = Σ_j H_j + (m-1)×28`；`waveBottom = waveY + waveH`；下一波 `y = waveBottom + 28`。
4. **退化是逐波判定，不是全图开关**：`parallel`/`stacked` 只由该波自己的 `m`、`C` 决定；同图可同时存在 single/parallel/stacked 三种波。`m=1` 的波绝不退化/不受影响。
5. 展平 `stages` 顺序 = 波序升序 → 波内 `byRole` 块序；`index` 全局连续；`displayIndex = String(index+1).padStart(2,'0')`；`layout.nodes = stages.flatMap(s => s.nodes)`（每块内 row-major）。
6. 总高 `height = round2(lastWave.y + lastWave.height + FLOW_PADDING)`；空计划仍返回 `{ width: W, height: 0, nodes: [], stages: [], stageLinks: [] }`。

### 2.3 阈值与算例（取值为验证基准）

**并排阈值** `C ≥ 240m + 6(m-1) ⇔ W ≥ 246m + 18`（`W` 为归一化后宽度）：

| 块数 m | 并排最小 W | 最小 C | 并排块宽 | 临界退化示例 |
|---|---|---|---|---|
| 1 | 永不并排（single） | — | C | 无变化 |
| 2 | `≥ 510` | 486 | 240 | 509：C=485 → (485−6)/2=239.5 <240 → stacked |
| 3 | `≥ 756` | 732 | 240 | 760：C=736 → blockW=241.33（并排）；755：C=731 → (731−12)/3=239.67 → stacked |
| 4 | `≥ 1002` | 978 | 240 | 1000：C=976 → (976−18)/4=239.5 → stacked |
| m | `≥ 246m+18` | `240m+6(m-1)` | ≥240 | 低于即在该波 stacked |

> 注意：`W=510` 时 m=2 并排（块宽 240），但 m=3 仍退化（blockW=158<240）；两者可同图并存。

**算例 A（W=510，C=486，m=2 parallel）**：波 0 有 `dev` 4 卡、`qa` 3 卡，各张 `[0,10)`。
- blockW = round2((486−6)/2) = 240；`dev.x = 12`，`qa.x = round2(12+246) = 258`，`qa` 右缘 258+240=498 = `W−12`。两块 `y=12`。
- 块内 `blockCols=1`、`cardW=240`。`dev`: rows=4，H=36+8+224+18=286；`qa`: rows=3，H=36+8+168+12=224。
- 波高 = max(286,224)=286；总高 = 12+286+12=310；`dev` 卡 y = 56,118,180,242；`qa` 卡 y = 56,118,180。
- 块均不重叠：`dev` 右缘 252 < `qa` 左缘 258（间距 6）。
- 同图下一波若为 m=3：`waveY = 12+286+28 = 326`（stacked，块全宽 486、x=12，块间 28）。

**算例 B（W=760，C=736，m=3 parallel）**：
- blockW = round2((736−12)/3) = round2(241.3333) = 241.33；
- x = [12, round2(12+247.33)=259.33, round2(12+494.66)=506.66]；末块右缘 506.66+241.33=747.99 ≤ 748（round2 舍入 0.01px，绘制允许；测试容差 0.05px）；
- 每块 blockCols = 1、cardW = 241.33；块高按各自 count；波高 = max H。
- 中心 x = round2(x + width/2) = [132.67, 380, 627.33]（用于连线终点）。

**算例 C（W=296，C=272，m=2 stacked，320px 侧栏真实路径）**：
- 候选块宽 = (272−6)/2 = 133 < 240 → 退化；
- 两块 `x=12`、`width=272`；若 block0 4 卡 H=286、block1 3 卡 H=224：`y=[12, 12+286+28=326]`，总高 = 12+286+28+224+12=562；`waveH=286+28+224=538`，下一波 y = 12+538+28 = 578。
- 与 r78 在 296 下的既有几何（逐块全宽竖排）**完全相同**；差别只在 DOM/文案（`waveBlocks=2`、`waveLayout='stacked'`、同时徽标、aria 后缀、图例）。

**算例 D（W=1000，C=976，m=2 parallel）**：blockW=round2((976−6)/2)=485；x=[12, 503]；blockCols = floor((485+6)/246)=1、cardW=485；不进入双列（485 < 486）。

### 2.4 阶段块字段（`FlowStageView` 扩展与不变量）

现有字段全部保留语义：`key/index/displayIndex/roleId?/name/icon/count/allDone/x/y/width/height/headWidth/headHeight/cols/rows/nodes`。新增：

```ts
export interface FlowStageView {
  // …既有字段不变…
  /** r80：本块所属波次的角色块总数 m（single=1） */
  waveBlocks: number
  /** r80：本波次布局形态；single=单块，parallel=同一 y 横向并排，stacked=宽度不足退化的竖向堆叠 */
  waveLayout: 'single' | 'parallel' | 'stacked'
}
```

- `stage.key` 不变：`${waveIndex}:${roleKey}`；`index` 全局连续；`displayIndex` 两位数起（100 → `'100'`）；
- `stage.count` 只算本块；`stage.allDone` 只算本块；`name`、`icon`、`roleId` 取值规则同 r78（图标第二参传 `roleKey`，不是复合 key）；
- `stage.width = stage.headWidth = blockW`（single/stacked 为 C）；
- `stage.height` 是**块自身内容高**（不是波高）；并排时同一波各块 `y` 相同、`height` 可不等；`waveH` 不入 stage 字段（见 FlowLayout 说明）；`layout.height` 按末波 `y + waveHeight + 12`。
- 不变量：每个 stage 的 `x + width ≤ W − FLOW_PADDING + 0.02`；同波 parallel 块两两水平不重叠且间距 6（`x_{j+1} − (x_j + width_j) = 6`）；同波 parallel 块 `y` 相等；同波 stacked 块 `x` 相等且 `y` 严格递增、间距 28；跨波任意两块的 y 区间不重叠（下一波顶 ≥ 上一波底 + 28）；任意两张卡矩形不相交；任意卡片落在本块矩形内。

---

## 3. 退化（竖向堆叠）与「同时」语义

### 3.1 退化规则（逐波）

- 判定式：`m > 1 && C < m * FLOW_STAGE_PARALLEL_MIN + (m - 1) * FLOW_WAVE_BLOCK_GAP`。
- 结果：该波 `waveLayout='stacked'`；块全宽 `C`、`x=FLOW_PADDING`；首块 `y=waveY`，后续块 `y += 上一块 height + FLOW_STAGE_GAP`；`waveH = ΣH + (m-1)×28`。块内 `blockCols/cardW` 仍按全宽 C 走 r75 公式（`W=510、m=3` 退化时块内可双列）。
- `m=1` 波 `waveLayout='single'`，几何与 r78 **逐值相同**；并排波 `waveLayout='parallel'`。
- 退化不影响波次归属、块序、块内排序、`stage.key/index/displayIndex/count/allDone`、连接线的 `upstreamDone` 判定（仍=源波全部 entries `status==='done'`）。
- 典型宽度：所有 ≤509px 的 m=2 波退化；≤755px 的 m=3 波退化；320px 侧栏（W≈296）下**任何 m>1 波都退化**；但 760px 下 m=2、m=3 并排而 m=4 仍退化。

### 3.2 「同时」语义的承载（实现按此逐字落地）

| 承载面 | parallel（并排） | stacked（退化） | single（单块） |
|---|---|---|---|
| 空间 | 同 y 横向并列 | 竖向堆叠（同波仍有 `waveLayout='stacked'`） | 竖排 |
| 阶段块 wrapper 属性 | `data-flow-wave-layout="parallel"` | `data-flow-wave-layout="stacked"` | `data-flow-wave-layout="single"`（新增属性，值取 `stage.waveLayout`） |
| 阶段头**可见**元素 | 不加（并置已自明，避免 240px 块头挤掉角色名） | 新增 `<span data-flow-stage-concurrent aria-hidden="true">同时</span>`，位于 `[data-flow-stage-name]` 之后、`[data-flow-stage-count]` 之前（仅 `stage.waveLayout === 'stacked'` 时渲染） | 不渲染 |
| 阶段头 `aria-label` | 追加 `，与同波次其他 ${waveBlocks - 1} 块同时进行` | 同样追加 | 不追加（逐字不变） |
| 画布 `canvasLabel` | 若存在任一 `waveBlocks > 1` 的块，追加 `；并排或标「同时」的阶段块属于同一波次，同时进行`（排在箭头后缀之后） | 同左 | 不追加 |
| 图例 | 存在任一 `waveBlocks > 1` 的块就显示 `[data-flow-legend]`，并加文段 `并排或标「同时」的阶段块 = 同一波次同时进行`（无 `data-legend-line` 图标，纯文本） | 同左 | 仅在 `stageLinks.length>0` 时按既有图例显示 |

精确文案（逐字，测试按此断言）：

1. 阶段头 aria 模板（r80 最终）：
   `` `阶段 ${stage.displayIndex}：${stage.name}，共 ${stage.count} 个任务${stage.allDone ? '，全部完成' : ''}${stage.waveBlocks > 1 ? `，与同波次其他 ${stage.waveBlocks - 1} 块同时进行` : ''}` ``
   - 例（`W=296`，`waveBlocks=2`）：`阶段 01：开发，共 2 个任务，与同波次其他 1 块同时进行`；全部完成时：`阶段 01：测试，共 2 个任务，全部完成，与同波次其他 1 块同时进行`。
   - 单块波保持旧串：`阶段 01：开发，共 2 个任务`。
2. 阶段头「同时」徽标（仅 `stacked` 可见）：`<span data-flow-stage-concurrent aria-hidden="true">同时</span>`；文本精确两字 `同时`。
3. 图例文段（新增，仅 `hasConcurrent` 时渲染）：`并排或标「同时」的阶段块 = 同一波次同时进行`。
   - `hasConcurrent = layout.stages.some((s) => s.waveBlocks > 1)`。
   - 图例渲染闸门改为：`layout.stageLinks.length > 0 || hasConcurrent`。
   - 文字结构：`[hasConcurrent 文段]` → `[实线 line] 实线 = 上一波次全部完成` → `[虚线 line] 虚线 = 上一波次未全部完成`（后两段仅在 `stageLinks.length>0` 时渲染，保持既有两段/图标可被既有测试 `includes` 匹配）。
   - `title`：
     - 仅连线：`实线 = 上一波次全部完成；虚线 = 上一波次未全部完成`（不变）；
     - 仅同时（无连线）：`并排或标「同时」的阶段块 = 同一波次同时进行`；
     - 两者皆有：`实线 = 上一波次全部完成；虚线 = 上一波次未全部完成；并排或标「同时」的阶段块 = 同一波次同时进行`。
4. 画布 aria 后缀顺序：
   - 基础：`阶段流程，共 ${layout.stages.length} 个阶段、${layout.nodes.length} 个任务，自上而下`；
   - 有 `stageLinks.length>0` 追加：`；实线箭头表示上一波次全部完成，虚线表示未全部完成`；
   - 若 `hasConcurrent` 再追加：`；并排或标「同时」的阶段块属于同一波次，同时进行`；
   - 两者都无 → 基础串（逐字不变）。

---

## 4. FlowStageLinkView 扩展与跨波分叉连线

### 4.1 为什么现有 `fromIndex/toIndex` 不够

- 现状语义：`fromIndex` = 源块（也是几何起点所在块）、`toIndex` = 目标块，且 `toIndex === fromIndex + 1`、一条线一段。
- r80 并排后：源波底中线 `W/2` 不一定落在「最后一块」内（例如两块并排时 W/2 正好在 6px 间隙，三块并排时落在中间块）；一条分支线的几何起点是**波次**，且下一波并行时**多条线共享同一源波**；退化目标波又只连首块。`fromIndex/toIndex` 无法单独说明「属于哪两个波次、源锚点是整波」。
- 结论：**扩展字段而不改旧字段语义**——保留 `fromIndex` = 源波最后一块的 `stage.index`（锚点代表块，供测试/消费方定位源波），`toIndex` = 目标块 `stage.index`；新增 `fromWave`、`toWave`（相邻 `waveIndex`，`toWave === fromWave + 1`）。

```ts
/** r80：相邻波次间的连接线（一条线 = 一条从源波底中线到目标块顶中线的直线） */
export interface FlowStageLinkView {
  key: string
  /** r80：源波次序号（0 起） */
  fromWave: number
  /** r80：目标波次序号（= fromWave + 1） */
  toWave: number
  /** 源波最后一块的 stage.index（锚点代表块；几何起点是源波底中线 W/2，不是该块自身底中心） */
  fromIndex: number
  /** 目标块 stage.index（下一波 parallel 时每条分支一个；stacked 时仅该波首块 one per wave） */
  toIndex: number
  d: string
  upstreamDone: boolean
}
```

`FlowCanvas.tsx` 消费方影响：只读 `key`（React key 与 `data-flow-stage-link`）、`d`、`upstreamDone`（`data-upstream-done` 与 `markerEnd`）——**渲染代码零改动**；新增字段只供测试/未来消费方。既有 r75 全对象 `deepEqual` 断言需补 `fromWave/toWave`（见 §7）。

### 4.2 生成规则（精确）

```
for w = 0 .. waves.length-2:
  sourceWave = wavePlans[w]
  targetWave = wavePlans[w+1]
  cx = round2(W / 2)
  yStart = round2(sourceWave.bottom + FLOW_CONNECTOR_INSET)   // sourceWave.bottom = sourceWave.y + sourceWave.height
  fromStage = stages[sourceWave.blocks[last].stage.index]      // 源波最后一块（展平序）
  targets = targetWave.layout === 'stacked'
    ? [targetWave.blocks[0]]                                    // 退化堆叠：只连首块，不穿后续块
    : targetWave.blocks                                        // single / parallel：每块一条
  for toBlock of targets:
    toStage = toBlock.stage
    xEnd = round2(toStage.x + toStage.width / 2)
    yEnd = round2(toStage.y - FLOW_CONNECTOR_INSET)
    stageLinks.push({
      key: `${fromStage.key}->${toStage.key}`,
      fromWave: w,
      toWave: w + 1,
      fromIndex: fromStage.index,
      toIndex: toStage.index,
      d: `M ${cx} ${yStart} L ${xEnd} ${yEnd}`,
      upstreamDone: waves[w].entries.every((e) => e.node.status === 'done'),
    })
```

规则表：

| 源波形态 | 目标波形态 | 连线数 | 起点 | 终点 |
|---|---|---|---|---|
| 任意（single/parallel/stacked） | single | 1 | `(cx, sourceWave.bottom+4)`，`sourceWave.bottom = y + waveH`（single 即块底） | 目标块顶中线 `(blockCenterX, y−4)`（单块全宽即 `cx`） |
| 任意 | parallel（m 块） | m（每块一条分支） | 同上（同一锚点分叉） | 各目标块 `(x_j+width_j/2, waveY_{w+1}−4)` |
| 任意 | stacked（m 块退化） | 1（仅首块） | 同上 | 首块顶中线 `(FLOW_PADDING+C/2, waveY_{w+1}−4)`（全宽块）；其余堆叠块无入线 |
| 同波块间 | — | 0 | — | 不画线（并排与退化都同波无线） |

- `cx = round2(W/2)`：单块/退化全宽块中心恒等于 `cx`；并排多块时锚点位于整波内容水平中心（2 块时在两块间 6px 间隙上方；3 块时在中块上方）。
- 箭头：既有 marker 8×8、`orient="auto-start-reverse"` 自动沿斜线方向旋转；无需改 `FlowCanvas` 的 marker 或 CSS。由于 `FLOW_STAGE_GAP=28`、两端各内缩 4，线段的 y 跨度恒为 20，**整条线始终落在两波之间的空带内**（`yStart ≥ 源波底+4`、`yEnd ≤ 目标波顶−4`），不穿过任何卡片或块头；斜向水平跨度可大于 20px（如 W=760、m=3：源 cx=380 到目标块中心 132.67/380/627.33），仍只在空带内。
- `upstreamDone` 仍取**源波整波** `waves[w].entries.every(status==='done')`（不是源最后一个块的 `allDone`）。
- 锚点 y 用 `wavePlans[w].bottom = sourceWave.y + sourceWave.height`：并排波 = 最高块底；stacked 波 = 最后一块底；single = 块底。**注意**：并排源波下，源锚点 y 可能低于较短块底（例如 dev H286、qa H224：qa 底 236，波底 298；线从 302 起），因此源锚点不依赖 `fromStage.height`。
- 连线 key 唯一：fromStage.key 全局唯一、toStage.key 唯一。

---

## 5. 显示序号 / key / count / allDone / 图标 / 角色名（是否变化）

| 字段 | 规则 | 与 r78 对比 |
|---|---|---|
| `stage.key` | `${waveIndex}:${roleKey}` | 不变 |
| `stage.index` | 展平数组下标 0 起 | 不变（顺序=波序→波内 `byRole` 首次出现计划序；并排/退化不改变块序） |
| `stage.displayIndex` | `String(index+1).padStart(2,'0')`（≥100 自然三位） | 不变 |
| `stage.count` | 本波本角色块卡数 | 不变（跨波不累计） |
| `stage.allDone` | 本块全部卡 `status === 'done'` | 不变；连线 `upstreamDone` 不取它，取源波整波 |
| `stage.icon` | `flowStageIconOf(first.roleId, roleKey)` | 不变 |
| `stage.name`/`roleId` | 块内排序后首卡的 `flowRoleNameOf` / `roleId?` | 不变 |
| `stage.roleId` | 首卡有则带、无则省略字段 | 不变 |
| `stage.nodes` 顺序 | 块内 `(有 startAt, startAt, endAt, planIndex)` 升序；row-major | 不变（`cols` 改为块内 `blockCols`，但排序不变） |
| `stage.cols/rows/width/height/x/y` | 见 §2；并排/退化下改变 | 改变（仅多块波；单块波不变） |
| `stage.waveBlocks/waveLayout` | **新增**：本波块数 m、`'single'|'parallel'|'stacked'` | 新增字段 |
| `FlowCardView.*` | `node/cell/stageKey/stageIndex/row/col/x/y/width/height/upstream/upstreamPending` 字段不变；`col` 只在块内 0..blockCols−1 回绕 | 字段不变；多块波下 x/width 可能变 |
| `FlowLayout.*` | `{width,height,nodes,stages,stageLinks}` 字段不变 | 不变（不新增 `hasConcurrent` 等；组件自行 `some`） |

---

## 6. 文案、DOM 属性与 CSS 取值

### 6.1 `FlowCanvas.tsx` 精确改动清单（除下列外不改 DOM 结构/props/事件）

1. 读取并派生：`const hasConcurrent = layout.stages.some((stage) => stage.waveBlocks > 1)`。
2. 画布 `canvasLabel`：按 §3.2 第 4 条后缀。原串 `阶段流程，共 ${layout.stages.length} 个阶段、${layout.nodes.length} 个任务，自上而下` 保留；箭头后缀保留；`hasConcurrent` 时追加 `；并排或标「同时」的阶段块属于同一波次，同时进行`。
3. 阶段块 wrapper：在 `data-flow-stage-index` 旁加 `data-flow-wave-layout={stage.waveLayout}`。
4. 阶段头 `aria-label`：按 §3.2 第 1 条模板。
5. 阶段头内部：在 `[data-flow-stage-name]` 之后、`count > 1 ? <span data-flow-stage-count>…` 之前插入：
   ```tsx
   {stage.waveLayout === 'stacked' ? (
     <span data-flow-stage-concurrent aria-hidden="true">同时</span>
   ) : null}
   ```
6. 连接线 `<path>` 渲染保持 `layout.stageLinks.map((link) => …)` 原样（`key={link.key}`、`data-flow-stage-link={link.key}`、`data-upstream-done`、`d={link.d}`、markerEnd 两色）；因 fan-out 自然多 path。
7. 图例渲染闸门：`{layout.stageLinks.length > 0 || hasConcurrent ? ( … ) : null}`；内部按 §3.2 第 3 条生成 title 与文段；新增文段放在最前：`{hasConcurrent ? '并排或标「同时」的阶段块 = 同一波次同时进行' : null}`，随后原有实线/虚线 span 与文本仅在 `layout.stageLinks.length > 0` 时渲染。原实线/虚线文案逐字保留：
   - `实线 = 上一波次全部完成`
   - `虚线 = 上一波次未全部完成`
8. 不新增 props；三挂载面 `HistoryTab`/`TasksTab`/`LibraryPage` 继续只传既有 props。

### 6.2 新增 CSS（唯一 owner：`src/client/styles.ts`，追加在 `[data-flow-stage-count]` 规则之后）

只新增 1 条规则，沿用既有 token，不新配色、不改既有选择器/规则：

```css
[data-region="task-flow"] [data-flow-stage-concurrent] {
  flex: 0 0 auto;
  box-sizing: border-box;
  height: 18px;
  padding: 0 5px;
  display: inline-flex;
  align-items: center;
  white-space: nowrap;
  border: 1px solid var(--dsw-alias-border-l1, currentColor);
  border-radius: var(--dsw-radius-xs, 4px);
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-secondary, inherit);
  font: var(--dsw-font-xxxs-11, 11px/16px sans-serif);
  font-weight: 600;
}
```

- 颜色语义固定：success `state-success-primary`（done 竖条/实线）、business `state-business-primary`（running/焦点）、warn `state-warn-primary`（pending 上游 `↑N`）、danger `state-error-primary`（failed）、neutral `label-secondary`（同时徽标/数量/虚线/图例/时长）。「同时」是中性信息，用 `label-secondary` on `bg-layer-1`，不借用 warn。
- 对比度 WCAG AA：本稿不新增前景/背景组合（同时徽标复用序号徽标同族 `label-secondary` on `bg-layer-1`；正文组合沿 r75/r78）。r75 设计稿记录这些组合当时未做真机 `getComputedStyle` 实测；实现/验收若实测不达标按 r75 §2.4 既有退路，不得发明新颜色。
- 并排/退化几何全部走 `FlowCanvas` 内联 `style={{ left, top, width, height }}`（既有写法），**不需要**新增 CSS 布局规则（无 grid/flex 改造、无新 wrapper）。

### 6.3 尺寸/间距/字号取值表（r80 涉及项）

| 项 | 取值 | 说明 |
|---|---|---|
| 并排块宽 | `round2((C - (m-1)*6) / m)` | 仅当 ≥240（即 `C ≥ 246m - 6`）才并排 |
| 并排块 x | `round2(12 + j*(blockW + 6))` | 块间距 6px；末块右缘允许 ≤0.02px round2 舍入 |
| 并排块 y | `waveY`（同一波全部块同 y） | 顶对齐 |
| 退化块 x / width | `12` / `C` | 全宽堆叠 |
| 退化块 y | `waveY`；其后 `prev.y + prev.height + 28` | 与 r75 阶段堆叠同公式 |
| 波高 | parallel: `max(H)`；stacked: `ΣH + (m-1)*28`；single: `H` | 下一波 y = `waveY + waveH + 28` |
| 总高 | `末波 y + 末波 waveH + 12` | 空计划 0 |
| 块内列数/卡宽 | `blockCols = max(1, floor((blockW + 6)/246))`；`cardW = round2((blockW - (blockCols-1)*6)/blockCols)` | 按块宽重算（并排块宽≥240）；退化块按 C |
| 卡片坐标 | `x = block.x + col*(cardW+6)`；`y = block.y + 44 + row*62`（round2） | 卡高 56、行距 62 |
| 卡片字号 | 标题 `font: var(--dsw-font-xs-13, 13px/20px sans-serif)` 600；meta `font: var(--dsw-font-xxs-12, 12px/18px sans-serif)` | r75 原值，不改 |
| 阶段头字号 | 名字 `font: var(--dsw-font-xs-13, 13px/20px sans-serif)` 600；序号 `font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)` 600；数量 `font: var(--dsw-font-xxs-12, 12px/18px sans-serif)` 500；同时徽标 `font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)` 600 | 禁止 `font-size: var(...)` |
| 同时徽标高/内边距/圆角 | `height: 18px; padding: 0 5px; border-radius: var(--dsw-radius-xs, 4px)` | 与序号徽标同族，区别序号 `min-width:26px;padding:0 4px` |
| 阶段头内边距/间隔 | `padding: 0 10px; gap: 6px` | r75 原值 |
| 块内边距 | 无额外；头/卡相对块内定位 | r75 原值 |
| 连线 | 2px；源头 `waveBottom+4`；目标顶 `y-4`；实线 `none` / 虚线 `6 4`；箭头 8×8 | r75 原值；斜线由 `d` 两坐标决定 |
| 动效 | 仅状态变化 150–200ms（hover/focus/active 既有）；布局重排不做位移动画 | 不新增 |
| 命中区 | 唯一可点控件仍是卡片 `button`（最小 240×56 等，见退化下 216×56）；徽标/头/图例非交互 | 不新增控件 |

**320px 窄宽取舍（W≈296，C=272）**：
- 单块波：`blockCols=1、cardW=272`，与 r78 一致；块头角色名 `flex:1;min-width:0;ellipsis` + `title` 全名；
- 多块波：候选块宽 `(272−6m+6)/m`（m=2 → 133；m=3 → 86.67）均 <240 → **全部退化 stacked 全宽**；块内 `blockCols=1、cardW=272`，块间 28px；不产生横向滚动（`W=296≥240`），不裁切；
- 退化块头新增「同时」徽标固定占位 ≈ 2×11+10+2 = 34px；块头可用宽 272−20=252，序号 26+图标 16+同时 34+数量（仅 count>1，如 `×2`≈26）+gap 6×4=24 → 名字仍余 ≥126px（约 9 个汉字），超出省略 + `title`；`×N`/同时徽标 `flex:0 0 auto` 不收缩换行；
- 卡片标题单行截断 + `title`；角色前缀、状态胶囊、`↑N`、`↗` 沿用 r75 收缩顺序；
- 点击命中区：卡片整卡 `button`（退化 272×56；极窄 W=100 归一化 240 → C=216、card 216×56）≥24×24；无新增交互控件。

---

## 7. 状态矩阵（每控件全五态）

> Owner 约定与 r78 相同：`FlowCanvas` 仅持有「空计划」「有数据」两态；加载/失败由三挂载面持有且**不得渲染 FlowCanvas**（不得把空 flow 传成空态）；禁用不适用（全图只读、无写操作、无 disabled）。r80 不改变该所有权。

| 控件/区域 | 空 | 加载 | 有数据 | 失败 | 禁用 |
|---|---|---|---|---|---|
| 画布 `[data-region="task-flow"]` | `layout.nodes.length===0` → `<p data-flow-empty>`「计划里还没有任务，落盘后这里会按阶段列出任务」；无 svg/阶段/图例 | 挂载面既有加载态，不渲染 FlowCanvas | `layout.nodes.length>0` → 渲染 svg（有连线时）+ 并排/退化/单块阶段块 + 卡片；`canvasLabel` 按 §3.2 | 挂载面既有错误态 + 重试，不渲染 FlowCanvas（不显示空态） | 不适用：只读无禁用分支 |
| 阶段块 `[data-flow-stage]` | 不渲染 | 不渲染 | 每块一个：内联 `left/top/width/height` 取 `stage.x/y/width/height`；`data-flow-wave-layout={stage.waveLayout}`；parallel 同波同 y 并排，stacked 竖排，single 同 r78 | 不渲染 | 不适用（非交互） |
| 阶段头 `[data-flow-stage-head]` | 不渲染 | 不渲染 | `role=heading aria-level=3`；aria 含 `waveBlocks>1` 后缀「与同波次其他 N 块同时进行」；`stacked` 时在名字后渲染 `[data-flow-stage-concurrent]「同时」`；`count>1` 才渲染 `×N`；角色名 `title` 全名 | 不渲染 | 不适用（不可聚焦、不可点） |
| 「同时」徽标 `[data-flow-stage-concurrent]` | — | — | 仅 `stacked` 块头渲染，文本「同时」，`aria-hidden="true"`（语义由 head aria 承载）；样式见 §6.2 | — | — |
| 卡片 `button[data-flow-node]` | 不渲染 | 不渲染 | 每任务一张；坐标/宽高取 `card.x/y/width/height`；`stageKey/stageIndex/row/col` 取块内网格；点击/Enter/Space → `onSelectTask`；title/aria 同 r78；并排时列数按块宽 | 不渲染 | 不适用：无 disabled 属性 |
| 连接线 `path[data-flow-stage-link]` | 不渲染 | 不渲染 | 仅 `stageLinks.length>0` 渲染；每条独立 key/d；`upstreamDone=true` 实线 success，否则虚线 `6 4` secondary；并排目标每块一条分支；退化目标仅首块一条；同波零线 | 不渲染 | 不适用 |
| 图例 `[data-flow-legend]` | 不渲染 | 不渲染 | `stageLinks.length>0 || hasConcurrent` 时渲染一次（画布下方文档流）；含同时文段（有并行/退化波时）+ 实线/虚线两段（有连线时）；title 按 §3.2 | 不渲染 | 不适用（纯文本） |
| 空/加载/失败区分 | 成功且 0 节点 + 明确 `data-flow-empty` | 挂载面独立加载态 | 阶段/卡/线/图例 | 挂载面独立错误态 + 重试 | 无禁用分支 |

**交互补充**：Tab 顺序 = `layout.nodes`（波序 → 块序 → 块内 row-major）；并排块内按块序依次展平（不是视觉水平扫描顺序——即先完整第 1 块的卡，再第 2 块）；焦点留在画布/卡片、重绘消失回落画布（r75 既有 effect 不改）；本区域无破坏性操作、无二次确认，不涉及假乐观状态。

---

## 8. 测试计划

### 8.1 新增 `test/r80-flow-wave-parallel.test.ts`（`node:test` + `node:assert/strict`，直接调 `flowLayoutOf`，夹具显式 `startAt/endAt`）

建议 ≥28 条断言用例（每条至少锁定一个可被变异破坏的值）：

| # | 断言 |
|---|---|
| P01 同波两角色 W=510 并排 | 波0 dev+qa 同时间 → `stages.length=2`；`stage[0].x=12`、`stage[1].x=258`；两块 `y` 相同=12；`waveLayout='parallel'`、`waveBlocks=2` |
| P02 块宽均分公式 | 对 m=2@510/760/1000、m=3@760/1000：`asc.blockW == round2((C-(m-1)*6)/m)`；末块右缘 ≤ W−12+0.02；相邻块间隙 6±0.02；块两两矩形不相交 |
| P03 块内列/卡宽按块宽 | W=510 m=2：每块 cols=1、cardW=240（不是全局 cols=1/cardW=486）；W=1006 m=2：每块 cols=2、cardW=241；W=760 m=2：cardW=365；所有卡片在本块内且不越界、卡间不重叠 |
| P04 波高=最高块、总高 | W=510 m=2 dev(4卡,H=286)+qa(3卡,H=224) → 两块 y=12，`layout.height=310`；下一波 y=326；并排较短块底不推下一波（用 dev 4 卡/qa 1 卡再断言） |
| P05 同波三块并排 | W=760 m=3：x=[12,259.33,506.66]、blockW=241.33、y 同；`stages` 展平顺序=计划首次出现；`displayIndex` 01/02/03；W=1000 m=3 同理 blockW=321.33 |
| P06 跨波连线分叉 | 波0单块 → 波1 parallel 两块：`stageLinks.length=2`；两条 `fromIndex`=源块 index、`toIndex`=两个目标块 index、`fromWave=0/toWave=1`；起点均 `(cx,源波底+4)`，终点各自 `(块中心, 目标 y−4)`；`d` 逐字；同波块间无 link；`upstreamDone` 两条均等源波整体 done（源波有未完成 → 两条均 false） |
| P07 退化目标波只连首块 | 波0单块 → 波1 stacked（296 或 509 m=2）：`stageLinks.length=1`，`toIndex`=首块 index；后续堆叠块无入线；不出现穿过首块/卡片的线（线段 y 范围只在波间 20px 带内） |
| P08 并排源波 → 下一波 | 波0 parallel（不同块高）→ 波1 single/parallel/stacked：起点 y=波0 最高块底+4、x=cx；若目标 parallel 两条线共享同一源锚点；`fromIndex`=波0 最后一块 index；`key` 唯一 |
| P09 退化 vertical stack | W=296 m=2 / W=509 m=2 / W=510 m=3：该波 `waveLayout='stacked'`、每块 `x=12,width=C`、y 按 `上一块 H+28` 递增、块内 cols/cardW 按 C（W=510 m=3 时块内 cols=2、cardW=240 的反例断言）；`waveH=ΣH+28(m-1)`；总高按末块底+12 |
| P10 仅该波退化/同图混合 | W=510 同图：波0 m=2（parallel）→ 波1 m=3（stacked）→ 波2 single：断言三波 `waveLayout=['parallel','stacked','single']`，各自 y/height 衔接；W=760 同图波0 m=2 与 m=3 均 parallel，m=4 波不计入时不受影响；专门构造 m=4 在 W=1000 stacked 与 W=1002 parallel 断言阈值 |
| P11 单块波不变（回归） | 对 r78 算例（296：3 波单块）断言所有 stage `waveBlocks=1/waveLayout='single'`、`x=12,width=C`、y/height/总高/links 的 `d/fromIndex/toIndex/key/upstreamDone` 逐值等于 r78；`stage.x/width` 公式、cols/cardW 同旧 |
| P12 宽窄断点表 | m=2：W=509 stacked vs 510 parallel；m=3：W=755 stacked vs 756 parallel；m=4：W=1000 stacked vs 1002 parallel；m=5：W=1247 stacked vs 1248 parallel；每档断言 blockW（边界 =240）与布局形态 |
| P13 宽度归一化不变 | W<240（100/239.9）、NaN/Infinity/0/-50/undefined → 按 W=240 算（C=216；m=2 时 (216−6)/2=105 → stacked）；W=296.9 → 296 |
| P14 序号/key/count/allDone/图标 | 并排与退化下 `key` 仍 `wave:role` 全局唯一、`index` 连续、`displayIndex` 01…（含 100 波 `'100'`）、`count` 只算本块、`allDone` 只算本块、icon/name/roleId 同 r78；并行/退化不改变块序与块内卡序 |
| P15 320px 算例 | W=296 m=2 dev(4卡)+qa(3卡)：stacked、blockW=272、x=12、y=[12,326]、总高 562；cards 与块内网格不越界不重叠；`data-flow-stage-concurrent` 由组件层测试（见 P18） |
| P16 纯函数/不改入参/确定性 | W=510/760/1000 对深冻结/快照入参调用前后 `deepEqual` 不变；两次调用 `deepEqual`；`stages.flatMap(s=>s.nodes)` 与 `layout.nodes` 一致；`nodes.length===flow.nodes.length` |
| P17 空计划与边界 | 空 nodes → 精确 `{width:W,height:0,nodes:[],stages:[],stageLinks:[]}`；单任务 → single、无同时标注；全部无时间多角色（如 qa/dev/qa）在 296 stacked 与 W=1248 以上 m 足够时 parallel 均可复现 |
| P18 渲染/文案（用现有 JSX 求值辅助或源码断言） | 并排夹具：2 块 `data-flow-wave-layout="parallel"`、无同时徽标、head aria 含「与同波次其他 1 块同时进行」、legend 文段出现且 `legend.title` 为含同时文段的完整串、canvasLabel 同时后缀；退化夹具（296）：`data-flow-stage-concurrent` 数量=2、文本「同时」、aria-hidden；单块夹具：无同时徽标、无同时后缀、legend 条件与 r78 相同（仅连线时显示）；无 `上一阶段` 残留 |
| P19 连线不穿卡片 | 对并排/退化混合夹具，逐条 link：y 范围在 `[源波底+4, 目标块顶−4]` 且不落在任何卡片矩形内（包含斜线采样点或空带判定）；目标 stacked 时后续块无 link |
| P20 变异自检建议（QA 落） | M1 块宽忘减 gap 或除以 m−1；M2 用 `<` 与 `≤` 边界错（510/756/1002 临界）；M3 波高取首个块高或求和而非 max；M4 退化后块内 cols 误用全局 C（或误锁 1）；M5 目标 parallel 只连第一块；M6 退化目标也给每块连线；M7 `upstreamDone` 取源块 allDone 或目标状态；M8 `fromIndex` 取源波首块；M9 单块波误进并行分支（W≥510 单角色波）——均应判红 |

### 8.2 既有测试迁移清单（不删覆盖；以下按「会因并排失效的断言」逐文件列出，其余用例应原样通过）

> 通用迁移原则：宽度 < 阈值时多块波退化为全宽竖排，几何与 r78 相同；**失效只出现在测试夹具在宽屏（W≥510 等）产生 m>1 并排波并断言「全宽/x=12/y 递增/单条居中连线/toIndex=fromIndex+1/无同时徽标」的地方**；以及所有对 `FlowStageLinkView` 全对象 `deepEqual`（新增 `fromWave/toWave`）与新增 stage 字段的严格全字段断言。迁移时改断言为按 `waveLayout` 分支配公式，不降低覆盖。

| 文件 | 会失效的具体断言/位置 | 迁移方式 |
|---|---|---|
| `test/r78-flow-role-recurrence-qa.test.ts` | `assertGeometry`（`:70-137`）写死 `stage.x===12`、`stage.width===C`、`stage.y===expectedY` 逐 stage `H+28`、`cols` 全局、`link.toIndex===fromIndex+1` 与 `d` 两端 `W/2`；在 `:600+` 纯函数用例以 `width=510` 调用 `assertGeometry(first, 510)`，夹具首波 `x(dev)` 与 `y(qa)` 同波 `[0,20)`/`[10,30)` m=2 → W=510 并排，全部几何断言红 | 升级 `assertGeometry` 为波次感知：按 `stage.key.split(':')[0]` 分组；每组根据 `waveBlocks/waveLayout` 校验 single/parallel/stacked 的 x/y/width/height/cols/cardW/card 公式与波高；连线按「目标波 parallel → 每块一条，stacked → 仅首块」校验 `fromWave/toWave/key/d/toIndex`；保留原不重叠、展平、每卡恰一次等不变量 |
| `test/r78-flow-role-recurrence.test.ts` | 全部在 296/单块波：`map` 断言不含新字段、`deepEqual(layout.stageLinks, [])`、空计划 deepEqual 仍通过 | 无需改断言；可补一行断言 `waveLayout`/`waveBlocks` 以锁默认值（非必须） |
| `test/r52-flow-clarity.test.ts` | `r52③`（`:169-215`）`twoWave` 夹具：波0 pm+dev（m=2）、波1 qa×2+review+ops（m=3）。W=760/1000 时波1 并排 → `layout.stageLinks.length` 由 1 变 3；`link.key`/`fromIndex`/`toIndex`/`d` 四条断言仅对旧单线成立；另有「`points.length===4` 竖线」断言对分支斜线不再成立；W=240/296/320/509 退化仍单线通过（510 时波0 并排但目标波1 退化，仍 1 条，d 数值需按 waveBottom 复核：与旧相等见 §2.3） | 对两波样本按宽度分档断言：`W≤510` 保持 1 条线（但 `fromWave/toWave` 补字段或按字段比较）；`W=760/1000` 断言 `stageLinks.length=3`、keys `['0:dev->1:qa','0:dev->1:review','0:dev->1:ops']`、均 `fromIndex=1`、`toIndex=2,3,4`、共同起点 `(cx, 波0底+4)`、各自终点 `(目标块中心, 波1 y−4)`、斜线 `points.length===4` 与 y 跨度 20；`r52①/②` 的 `sampleFlow` 单波 5 块在测试宽度 ≤1000 < m=5 阈值 1248 → 退化堆叠，原断言（x=12、width=C、y 逐块 H+28）**可通过**，可额外加 W=1248 的并行断言（新文件亦可） |
| `test/r75-vertical-flow-layout.test.ts` | `:344-346` 对 `stageLinks` 全对象 `deepEqual`（缺 `fromWave/toWave` 会红）；`:341` `stageLinks.length === stages.length-1` 在夹具单块波下成立保持；`:291-300`、`:255` 单块波几何不变；`:475` 常量断言后新增常量校验 | `:344-346` 期望对象补 `fromWave:0,toWave:1` / `fromWave:1,toWave:2`（或改逐字段断言）；`§9` 常量用例补 `FLOW_STAGE_PARALLEL_MIN=240`、`FLOW_WAVE_BLOCK_GAP=6`；新增宽宽 m>1 夹具（或交由 r80 新文件）；既有断言不删 |
| `test/r75-vertical-stage-flow.test.ts` | 若任一夹具在测试宽（如 760/1000 多列循环）里同一波含多角色块则并排后 `stage.x`/`y`/`width` 与「块间距=28」类断言红（该文件多数夹具为单块波或 296 宽度下退化，需逐条 grep 夹具的 roleId 与时间窗确认）；渲染用例若夹具存在多块波（同波 2 角色）在任意宽度（含 296 退化的 stack）会新增 `data-flow-stage-concurrent`、head aria 同时后缀与 legend 同时文段 → 精确 `aria-label` 全串相等（如 `:940-944` legend title、head label）与 DOM 子元素计数/顺序断言需更新 | 先用 `node --test test/r75-vertical-stage-flow.test.ts` 定位失败用例；单块波夹具不改；多块波渲染期望按 §3.2 更新全串（如 legend title 加后缀、head aria 加「，与同波次其他 N 块同时进行」、新增「同时」徽标断言）；几何按波次公式分档；不删用例 |
| `test/r16-flow-canvas.test.ts` | `:127-145` untimed 3 角色（pm/dev/qa）单波 m=3 在 296 退化：y 单调不重叠断言仍成立（y 严格递增且差=H+28），`headHeight/height` 公式成立；`:181+` done/mixed 夹具 296 单块波；`:492-560` 三波夹具每波单块 → canvasLabel/head 模板/legend title 全串不变；`:650-657` 源码正则仍通过；**若加宽该 untimed 夹具或新增多块波夹具渲染**，需按 §3.2 断言新增属性/文案 | 原断言预期全部通过；复核 `:129-145` 若断言的是 `cur.y >= prev.y+prev.height+gap` 在 296 退化为等号成立；建议新增并排/退化渲染断言（放 r80 新文件，或在此文件追加不删旧） |
| `test/r70-flow-timeline.test.ts` | 现有夹具：`:66` 两例在 296（多块波退化），`:98` 三波为单块波（W=296/510/760 均单块），`:200` 单角色/宽 760 单块，`:237`/`:270` 等 296 单块/退化波 | 逐夹具核对后预期不改；若 `:98` 的 n4/n5 与 n2 同角色跨波仍单块、y 公式不变；不删断言 |
| `test/r71-flow-timeline-fix.test.ts` | `r71②` 网格用例（`:159-200`）夹具 7 卡全同波、dev(4)+qa(3) 两角色，宽度循环 `[240,296,510,760,1000]`：W=510/760/1000 时 m=2 并排（blockW=240/365/485），原 `:194` 「`stage.y >= 前一 stage.y + 前一 stage.height + 28`」对第二块（y=12）必红；W=240/296 退化仍过；`r71①`/`r71③`（296）/`r71④`（400，多角色若同波则 400 下退化）按夹具复核；`:216-253` 源码文案正则仍通过（未删旧文案） | 迁移 `:159` 用例为波次感知：按宽度判定 m=2 波 `waveLayout`：`W≤509` stacked 走原 y 递增断言；`W≥510` parallel 改为断言两块同 y、x 差 246/371/491、blockW 公式、各自高度/cols/cardW、块内卡片边界与全图卡片两两不重叠；不删除原不重叠/row-major 断言；`:175` 之后若断言 `stageLinks=[]` 保持（同波无连线） |
| `test/viewmodel.test.ts` | `flowLayoutOf` 用例（`:1135-1340`）多为 296 或单块波：`:1183` 单块波几何不变；`:1214` 宽度列数用例为单角色 dev 单块波（cols/cardW 按 C 不变）；`:1277` 全无时间多角色单波在 296 退化（keys/counts/allDone/icons 不变，仅 stage 多新字段）；`:1320` 跨波依赖 296 三波单块不变；若存在对 `stage` 全对象 `deepEqual` 或无新字段的 `Object.keys(stage)` 断言需补 `waveBlocks/waveLayout`（links 全对象补 `fromWave/toWave`） | 运行 `node --test test/viewmodel.test.ts` 定位；补新字段期望；不删断言 |
| `test/client-ui.test.ts` | `:1191-1199` 源码正则只查旧钩子存在与图例文案（`data-flow-legend`、`data-flow-stage`、`实线 = 上一波次全部完成` 等）——r80 保留旧文案与钩子，均通过 | 预期不改；可追加「含 data-flow-stage-concurrent / 旧「上一阶段」仍为 0」断言（可选） |
| `test/r16-styles.test.ts` | `:128-228` 既有选择器/声明断言不改即通过；新增 `[data-flow-stage-concurrent]` 规则位于 flow 段 | 不改旧断言；建议追加新规则存在与 token 断言（放新测试或本文件追加，不删旧） |
| `test/r54-library-drawer-jump.test.ts` / `test/r19-flow-height.test.ts` / `test/client-contract.test.ts` | 单节点 flow、`data-flow-stage-count` 源码存在性、`flowLayoutOf` 引用 | 预期不改，单节点仍 single、无同时文案；收尾全量确认 |
| 其余 flow 相关 | `test/r78-flow-role-recurrence*`、`r75*`、`r71*`、`r70*`、`r52*`、`r16*` 中 `stageLinks.length === stages.length-1` 类断言：仅当夹具全部波次单块时保持成立；遇到多块波改按「目标波 single/parallel 每块一条、stacked 仅首块」条数公式 | 逐条按 `waveLayout` 公式迁移，不删覆盖 |

### 8.3 迁移实施顺序（给实现方）

1. `src/client/viewmodel.ts`：新增 2 常量 + `FlowStageView`/`FlowStageLinkView` 字段 + 重写 `flowLayoutOf` step3/step4/height（§2.2/§4.2）。
2. `src/client/views/FlowCanvas.tsx`：按 §6.1 改 7 处；`src/client/styles.ts` 追加 1 条规则（§6.2）。
3. 定向跑：`node --test test/r80-flow-wave-parallel.test.ts test/r78-flow-role-recurrence.test.ts test/r78-flow-role-recurrence-qa.test.ts test/r52-flow-clarity.test.ts test/r71-flow-timeline-fix.test.ts test/r75-vertical-flow-layout.test.ts test/r75-vertical-stage-flow.test.ts test/r16-flow-canvas.test.ts test/viewmodel.test.ts`；按 §8.2 迁移失败断言。
4. 收尾一次全量：`pnpm typecheck`、`pnpm test`、`pnpm build`、双产物 `node --input-type=module -e "await import('./lib/client.js')"`、`npm pack --dry-run`（不把全量当探针）。

---

## 9. 风险与兼容

- **纯布局函数边界**：改动只在 `src/client/viewmodel.ts`（纯函数，无 React/host import）、`FlowCanvas.tsx`（只读 `flowLayoutOf` 结果 + 派生 `hasConcurrent`）、`styles.ts`（新增选择器规则）。`FlowView` / `FlowNodeView` / `FlowStageKey` 宿主契约不改；`src/host/**`、`adapters.ts`、`shared/types.ts` 零改动。
- **挂载面不变**：`HistoryTab`/`TasksTab`/`LibraryPage` 继续只传既有 props；不新增 slot/路由/入口；加载/失败 owner 仍为挂载面。
- **向后兼容**：所有波次单块（`m=1`）的计划，几何/连线/图例/aria 与 r78 逐值相同；`FlowStageView`/`FlowStageLinkView` 新增字段为加法变更，旧消费方忽略即可；`FlowCanvas` 既有 `data-*` 钩子全部保留，只加 `data-flow-wave-layout`、`data-flow-stage-concurrent` 与 legend 文段。
- **退化不丢语义**：320px 侧栏（W≈296）多块波必然退化；靠「同时」徽标 + head aria + 图例文段 + `data-flow-wave-layout='stacked'` 保证屏幕阅读器/视觉都不误读成先后阶段；并排与退化都保留同一 `stage.key`/序号/顺序。
- **测试迁移风险**：`r78 QA assertGeometry`、`r52③` 宽屏、`r71②` 宽屏是已知三类必红机械断言；须按波次公式迁移而非降低覆盖；`r75/r16/r70/viewmodel` 多为 296/单块夹具预期通过，以定向实跑为准。新增字段会让全对象 `deepEqual` 类断言失败，补字段即可。
- **渲染风险**：并排块头最窄 240px，内部可用宽 220px：序号 26 + 图标 16 + 同时(仅 stacked，不占并排宽) + 名称 flex + 数量(×N) + gap 20~24；并排时无同时徽标，名字可用宽 ≥ 220−26−16−26×?−gap ≈ 128px（并排不渲染同时徽标正是为保住角色名可读）；stacked 全宽 272 时同理 ≥126px；均 ellipsis+title。连线斜线在 20px 波间带内，z-index：卡片 3 > 连线 2 > 阶段头 1 不变，线 `pointer-events:none` 不拦截点击。
- **性能**：每波 O(m) 几何 + 每块 O(count) 卡片，总体仍线性于节点数；`round2` 只在坐标计算处；无新增依赖。
- **验收口径**：文档验收（本任务）：`test -f docs/teamflow/2026-12-17-r80-flow-wave-parallel/01-design.md && grep -q '并排' docs/teamflow/2026-12-17-r80-flow-wave-parallel/01-design.md && grep -q '退化' docs/teamflow/2026-12-17-r80-flow-wave-parallel/01-design.md`；本稿未运行源码/宿主/无头浏览器实测，实现阶段按 §8.3 补回执。

---

## 10. 交付前自检

- [x] 同波并排规则：块宽公式、块 x/y、块内 cols/cardW 按块宽重算、块高与波高=max、总高公式、阈值表与算例齐备（§2）。
- [x] 退化：逐波判定、块全宽 y 递增、波高公式、单块波不受影响；「同时」在阶段头徽标/图例/aria/属性四处承载且逐字给出（§3、§6）。
- [x] stageLinks：明确现有 `fromIndex/toIndex` 不够（共享源锚点、多分支、退化仅首块），扩展 `fromWave/toWave`；生成规则、几何、`upstreamDone` 整波判定、消费方 FlowCanvas 零改动说明齐备（§4）。
- [x] 序号/key/count/allDone/图标/角色名逐项标明变或不变（§5）。
- [x] 常量：新增 `FLOW_STAGE_PARALLEL_MIN=240`、`FLOW_WAVE_BLOCK_GAP=6`；`flowLayoutWidthOf`/`FLOW_MIN_WIDTH`/`FLOW_CARD_MIN_WIDTH`/`FLOW_PADDING` 不改（§2.1、§6.3）。
- [x] 文案逐字列出（画布 aria、阶段头 aria、同时徽标、图例文段与 title），DOM 属性与新增 CSS 完整（§3.2、§6）。
- [x] 测试计划：新文件断言清单 P01–P20 + 既有 r78/r75/r16/r52/r70/r71/viewmodel/client-ui 迁移点逐条给出，不删覆盖（§8）。
- [x] 状态矩阵：画布/阶段块/阶段头/同时徽标/卡片/连接线/图例 × 空/加载/有数据/失败/禁用，owner 与下一步明确（§7）。
- [x] 风险与兼容：纯函数+FlowCanvas+styles，host/挂载面不改；320px 取舍与颜色对比度沿用声明（§6.3、§9）。
- [x] 本任务只写本设计文档，未改产品源码与测试。
