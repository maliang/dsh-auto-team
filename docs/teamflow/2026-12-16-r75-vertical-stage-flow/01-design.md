# r75 · 竖向阶段流程（Vertical Stage Flow）UI/UX 设计 v1

- 任务：`docs/teamflow/2026-12-16-r75-vertical-stage-flow/`（v1 设计；v2 布局在 `src/client/viewmodel.ts`；v3 渲染在 `src/client/views/FlowCanvas.tsx` + `src/client/styles.ts`）
- 形态：把 r70/r71 的「横向时间轴 + 角色泳道」流程画布改为 **纵向阶段分组**：阶段头（序号徽标 + 图标 + 阶段名 + 数量徽标）→ 阶段内任务卡栈 → 亮绿箭头连接下一阶段。整体自上而下，适配右栏约 320px 宽，也支持更宽面板的多列排布。
- 基线（已读）：`src/client/viewmodel.ts` 2921-3943（`FLOW_*`、`FlowNodeCellView`、旧 `FlowLayout`/`FlowLaneView`/`FlowStageView`、`flowLayoutOf`）、`src/client/views/FlowCanvas.tsx` 1-509、`src/client/styles.ts` 2241-2665、`src/shared/types.ts` 879-906、`src/client/viewmodel.ts` 4414-4468（`buildFlow`）、三个调用方 `src/client/tabs/HistoryTab.tsx:61` / `src/client/tabs/TasksTab.tsx:272` / `src/client/LibraryPage.tsx:604`。
- 本文不改既有实现；所有取值可直接落到 v2/v3。

---

## 0. 一屏结论

| 问题 | 结论 |
|---|---|
| 谁拥有数据 | `viewmodel.ts` 的纯函数 `flowLayoutOf(flow, width)` 拥有唯一布局（阶段分组、排序、坐标、高度、箭头几何）；`FlowCanvas` 只量宽度、渲染、派发点击；`memberJumpOf` / `memberStatusOf` 仍拥有跳转文案与颜色（不改）。 |
| 布局输入 | 只读 `FlowView` 的 `nodes` / `edges`（`FlowView` 没有 `stages/lanes` 字段；旧 `FlowLayout` 的 `stages/lanes/stageLinks/backlog` 是旧 `flowLayoutOf` 的产物，不是输入）。 |
| 核心退化 | 无角色信息 → 单阶段「角色未记录」；无 `startAt` → 不设 time backlog，排到同阶段已计时任务之后按计划序；跨阶段依赖 → 不改变阶段顺序，仅进卡片 `↑N` 提示；空计划 → 只留空态文案。 |
| 高度 | 由内容决定：`12 + Σ(阶段高) + 28×(阶段数-1) + 12`，不再有固定 600px 画布、没有平移/复位。 |
| 宽度 | `< 240px` 布局按 240 画并横向滚动；`240–509px` 单列；`≥510px` 起多列（每列 ≥240px）。320px 右栏（扣掉区域左右内边距 24px 后画布 296px）恒为单列，卡片宽 272px。 |
| 箭头 | 任务级 SVG 依赖连线全部删除；改为相邻阶段间唯一一条竖向连接线（`stageLinks`，阶段数-1 条），上一阶段 `allDone` 时亮绿实线，否则中性虚线，8×8 同色箭头。任务级依赖降到卡片第二行 `↑N` 徽标。 |
| 时间 | 不再有横轴、时间刻度、长空白压缩带；开始时间只用于**阶段内排序**（早的在前），时长仍显示在卡片第二行。 |

---

## 1. 信息层级（每块区域只回答一个问题）

| # | 区域 | 回答的问题 | 内容 | 不放在这里的东西 |
|---|---|---|---|---|
| 0 | 区域顶栏（既有任务页自有权，不在 FlowCanvas 内） | 这条流程属于哪个 run | 既有标题/元信息 | 不新增 |
| 1 | `[data-region="task-flow"]` 画布 | 任务整体按什么阶段推进、已推进到哪 | 阶段列表 + 任务卡 + 阶段箭头 | run id、token 明细、时间刻度、操作按钮 |
| 1a | 阶段头 `[data-flow-stage-head]` | 这是第几阶段、叫什么、有几个任务、是否全完成 | 序号徽标 · 图标 · 阶段名 · `×N`（N>1）；全完成由下一阶段连接线颜色表达，不重复写「已完成」 | 单个任务标题/时长 |
| 1b | 任务卡 `[data-flow-node]` | 这个任务是什么、花了多久、状态如何、点它去哪 | 标题（角色前缀 · 任务标题）、时长、`↑N` 依赖数、状态胶囊（图标+文案）、`↗`（有成员时可跳） | 阶段名（在阶段头，不重复；卡片标题行前缀是角色名，不是阶段名）、token、`tN` id（仅进属性/title/aria） |
| 2 | 图例 `[data-flow-legend]` | 实线与虚线分别代表什么 | `实线 = 上一阶段全部完成` · `虚线 = 上一阶段未全部完成` | 时间说明、拖拽说明（平移已删） |
| 3 | 空态 `[data-flow-empty]` | 为什么这里没有东西 | 一句空态文案 | 加载/失败（父级负责，见 §7） |

- 阶段名在阶段头出现一次；卡片只留「角色名 · 任务标题」，不再带阶段名（r70 时阶段名/角色名本就在每张卡上；新形态头已常驻，卡片只保留角色前缀是为了卡片独立可读且不与阶段头重复）。**注意**：用户附图中卡片标题行是「阶段名 · 任务标题」，而本产品现有 `cell.roleText` 就是角色名（阶段按角色分组时两者通常同名，如「开发 ×3」= 角色「高级全栈工程师」）；当阶段名与角色名不同（用户自定义角色名），卡片显示角色名、阶段头显示阶段名，两者各出现一次不重复。若 v2 决定让「阶段名」与「角色名」取同一真值（`flowRoleNameOf`），则两处文案自然一致。这是本设计对「阶段名 · 任务标题」的落法：**标题行前缀取 `cell.roleText`（同源 `flowRoleNameOf`），阶段头名称取同一字段**。

---

## 2. 取值表（尺寸 / 间距 / 字号 / 颜色 / 动效）

### 2.1 新常量（v2 在 `src/client/viewmodel.ts` 导出）

| 常量 | 值 | 用途 |
|---|---:|---|
| `FLOW_PADDING` | 12 | 视口四边内边距（保留旧值） |
| `FLOW_MIN_WIDTH` | 240 | 布局最小宽；量到的宽度更小时画 240 并横向滚动 |
| `FLOW_CARD_MIN_WIDTH` | 240 | 单张卡片最小宽（决定列数） |
| `FLOW_CARD_GAP` | 6 | 同阶段卡片行/列间距 |
| `FLOW_CARD_HEIGHT` | 56 | 任务卡高（定值） |
| `FLOW_STAGE_HEAD_HEIGHT` | 36 | 阶段头高 |
| `FLOW_STAGE_HEAD_GAP` | 8 | 阶段头底到首行卡片顶 |
| `FLOW_STAGE_GAP` | 28 | 相邻阶段块间距（含 20px 箭头线段 + 4px 两端留白） |
| `FLOW_CONNECTOR_INSET` | 4 | 连接线两端离阶段块/阶段头的留白 |
| `FLOW_ARROW_SIZE` | 8 | 箭头三角 8×8（与旧 marker 一致） |
| `FLOW_BADGE_MIN_WIDTH` | 26 | 序号徽标最小宽 |
| `FLOW_BADGE_HEIGHT` | 18 | 序号徽标高（数量徽标高亦 18） |
| `FLOW_STAGE_ICON_SIZE` | 16 | 阶段图标 16×16 |
| `FLOW_CARD_BAR_WIDTH` | 3 | 卡片左竖条宽（left 4px，top/bottom 8px） |
| `FLOW_ROLE_FALLBACK` | `'角色未记录'` | 无角色信息时的阶段名（保留旧值） |

保留导出：`flowRoleNameOf`、`flowNodeViewOf`、`flowStartOf`、`flowEndOf`（若现为内部函数可继续不导出，但排序必须复用同一 `endAt` 回退规则）、`FLOW_PADDING`、`FLOW_ROLE_FALLBACK`。
**删除**：`FLOW_NODE_WIDTH/NODE_HEIGHT/ROW_STEP/NODE_TOP/AXIS_TOP/AXIS_HEIGHT/LANE_HEAD_WIDTH/LANE_HEAD_HEIGHT/ZONE_GAP/NODE_GAP_X/BACKLOG_WIDTH/BACKLOG_PAD/EDGE_RADIUS/EDGE_CHANNEL_OFFSET/EDGE_CHANNEL_MIN_X/EDGE_SOURCE_STUB/EDGE_TARGET_STUB/EDGE_TIP_GAP/EDGE_RAIL_OFFSET/GAP_THRESHOLD_MS/GAP_WIDTH/TICK_GAP_CLEARANCE/TICK_SPACING/TIMELINE_MIN_WIDTH/TICK_TARGET_MIN/TICK_TARGET_MAX/TICK_STEPS_MS/COLUMN_STEP/STAGE_TOP/STAGE_HEIGHT/STAGE_LINK_Y/STAGE_LINK_INSET/WRAP_LANE_OFFSET/EDGE_LANE_GAP` 以及 `flowGapDurationLabel`、`flowXOfTime`、tick/segment/edge 路由辅助函数（含 `flowTickPlan`/`flowTickRange`/`orthoEdgePath` 等）。

### 2.2 字号 / 字重（**字号一律 `font:` 简写**，禁止 `font-size`）

| 用处 | 声明 | 字重 | 颜色 |
|---|---|---|---|
| 卡片标题（角色前缀 + 任务标题） | `font: var(--dsw-font-xs-13, 13px/20px sans-serif)` | 500 | 前缀 `label-secondary`；标题 `label-primary` |
| 阶段名 | `font: var(--dsw-font-xs-13, 13px/20px sans-serif)` | 600 | `label-primary` |
| 卡片第二行（时长、依赖 `↑N`） | `font: var(--dsw-font-xxs-12, 12px/18px sans-serif)` | 400（依赖 500） | `label-secondary`（依赖待完成 `warn-primary`） |
| 序号徽标 `01` | `font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)` | 600 | `label-secondary` |
| 数量徽标 `×3` | `font: var(--dsw-font-xxs-12, 12px/18px sans-serif)` | 500 | `label-secondary` |
| 状态胶囊 | 沿用现有胶囊声明 `font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)` | 500 | 5 种 tone（§2.4） |
| `↗` 图标 | `font: var(--dsw-font-xxs-12, 12px/18px sans-serif)` | 400 | `label-secondary` |
| 空态 | `font: var(--dsw-font-xxs-12, 12px/18px sans-serif)` | 400 | `label-tertiary` |
| 图例 | `font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)` | 400 | `label-secondary` |

数字（序号、数量、时长、依赖计数）一律 `font-variant-numeric: tabular-nums`。

### 2.3 盒子尺寸

| 元素 | 尺寸 | 圆角 | 边框 | 底色 |
|---|---|---|---|---|
| 画布 `[data-flow-canvas]` | `width:100%`；高度由 viewport 撑开 | `var(--dsw-radius-sm, 8px)` | `1px solid var(--dsw-alias-border-l1)` | `var(--dsw-alias-bg-base)` |
| 阶段头 | 高 36；宽 C（=W−24） | `var(--dsw-radius-sm, 8px)` | `1px solid border-l1` | `var(--dsw-alias-bg-layer-2)` |
| 序号徽标 | `min-width:26px; height:18px; padding:0 4px` | `var(--dsw-radius-xs, 4px)` | `1px solid border-l1` | `var(--dsw-alias-bg-layer-1)` |
| 阶段图标 | 16×16 SVG | — | — | — |
| 数量徽标（仅 count>1） | `height:18px; padding:0 6px` | `999px` | `1px solid border-l1` | `var(--dsw-alias-bg-layer-1)` |
| 任务卡 | 高 56；宽 cardW（§4）；`padding: 8px 10px 8px 14px`，`gap:2px` | `var(--dsw-radius-sm, 8px)` | `1px solid border-l2`（hover `border-l3`） | `var(--dsw-alias-bg-layer-1)`（hover `interactive-bg-hover`，active `interactive-bg-active`） |
| 卡片左竖条 | `left:4px; top:8px; bottom:8px; width:3px` | `2px` | — | 按 tone（§2.4） |
| 状态胶囊 | 高 18，`padding:0 6px`，`max-width:76px`，icon 文案 `gap:2px` | `999px` | `1px solid` 40% 同色 | 10% 同色（沿用现有 `color-mix` 规则） |
| `↑N` 依赖徽标 | 高 16，无底色/边框（纯文字） | — | — | — |
| `↗` | `width:16px; height:18px; line-height:18px` 居中 | — | — | — |
| 阶段头内间距 | `padding: 0 10px; gap: 6px` | — | — | — |
| 卡片内间距 | 行1 高 20；行2 高 18；行间距 2；上/下 8 | — | — | — |
| 阶段头 ↔ 首行卡 | 8 | — | — | — |
| 卡片列距 / 行距 | 6 / 6（= `FLOW_CARD_GAP`） | — | — | — |
| 阶段块 ↔ 阶段块 | 28（线两端各留 4，线长 20，箭头 8 在顶端留白内） | — | — | — |
| 画布内边距 | 12（视口四周） | — | — | — |
| 图例 | 在画布下方正常文档流：`margin-top:8px; display:flex; gap:6px; flex-wrap:wrap` | — | 无框 | 无底 |
| 画布底部 ↔ 图例 | 8 | — | — | — |

### 2.4 颜色语义（只用宿主 token；无新色值）

| 语义 | token | 用在哪 |
|---|---|---|
| 正文主 | `--dsw-alias-label-primary` | 任务标题、阶段名 |
| 正文次 | `--dsw-alias-label-secondary` | 角色前缀、时长、序号、数量、`↗`、图例、默认连接线/箭头、中性 tone 文字 |
| 弱/装饰 | `--dsw-alias-label-tertiary` | 分隔点 `·`、中性左竖条、`duration-state` 非 running 的时长、空态文字 |
| 边/底 | `--dsw-alias-border-l1` / `-l2` / `-l3`、`--dsw-alias-bg-base` / `bg-layer-1` / `bg-layer-2`、`--dsw-alias-interactive-bg-hover` / `-active` | 画布/卡片/阶段头/徽标 |
| 业务/进行中 | `--dsw-alias-state-business-primary` | tone=business 的胶囊与左竖条；焦点描边 |
| 成功/完成 | `--dsw-alias-state-success-primary` | tone=success 的胶囊与左竖条；**上一阶段全部完成**的连接线与箭头 |
| 警示/阻塞 | `--dsw-alias-state-warn-primary` | tone=warn 的胶囊与左竖条；`↑N` 且 `pending>0` |
| 错误/失败 | `--dsw-alias-state-error-primary` | tone=danger 的胶囊与左竖条 |

- 胶囊 5 tone 的精确 token 与现有样式完全一致（business/success/warn/danger 文字用 `state-*-primary`，边框 40%、底 10%；neutral 用 `label-secondary` + `border-l1` + `bg-layer-2`）；**不新增颜色**，tone 由 `statusBadge(status).tone` 决定。
- 阶段左竖条按卡片的 `data-tone` 取值：`business→state-business-primary`，`success→state-success-primary`，`warn→state-warn-primary`，`danger→state-error-primary`，`neutral→label-tertiary`。
- 阶段连接线：`data-upstream-done="true"` → `stroke: var(--dsw-alias-state-success-primary); stroke-dasharray: none; stroke-width: 2`；否则 `stroke: var(--dsw-alias-label-secondary); stroke-dasharray: 6 4; stroke-width: 2`。箭头 marker `fill` 与线同 token（`data-flow-arrow="done"` → success-primary；`data-flow-arrow="undone"` → label-secondary），二者必须互不相同（r71 的「双色 done/undone」不变量保留，颜色从 business+secondary 改为 success+secondary，以符合「亮绿」与「成功」语义）。
- 状态胶囊渲染 `statusBadge(node.status).icon + statusBadge(node.status).text`（新增 `statusIcon` 字段，见 §6），共用 `gap:2px`；`done` 文案沿用 `TASK_STATUS_LABELS.done`（不另写中文）。

**对比度自查（WCAG AA）**

- 正文（13px/500 标题、12px 时长、11px 徽标）目标 ≥ 4.5:1：`label-primary on bg-layer-1`、`label-secondary on bg-layer-1`、`label-primary on bg-layer-2`、`label-secondary on bg-layer-2`、`state-*-primary on bg-layer-2`（胶囊文字）、`warn-primary on bg-layer-1`（依赖徽标）。
- 非文本提示（左竖条、连接线、箭头、焦点描边、胶囊边框）目标 ≥ 3:1 对相邻底色；连接线/箭头属信息图元，须 3:1。
- **未实测前不标通过**。落地时在真机用 `getComputedStyle` 取上述配对的实际 RGB 算对比度；不足时的固定退路（不得自行发明新色）：
  - 文字不足 → 升 `label-primary`；
  - 图形不足 → 升 `label-primary`、线宽 2→3、undone 虚线改 `8 4`；
  - 焦点描边不足 → 改 `label-primary` 2px。
- 禁用态与失败态视觉可分：本画布没有禁用态；失败态由父级 EmptyState 独占，不与空态同文（见 §7）。

### 2.5 动效

- 只做状态变化：卡片 `transition: background-color 160ms ease, border-color 160ms ease`；`:active` 立即切换。
- 不做：布局过渡、阶段入场、滚动/平移动画、resize 动画。宽度变化后布局下一帧直接重排（`ResizeObserver` → setState）。
- 焦点描边不参与过渡；`prefers-reduced-motion: reduce` 下可保留颜色过渡（不影响布局）。

### 2.6 窄宽取舍（按画布宽 W 而非面板宽；右栏 320 = W 296）

| 画布宽 W | 面板宽（+24） | 列数 | cardW | 取舍 |
|---:|---:|---:|---:|---|
| ≤239 | ≤263 | 1 | 216（按 W=240 布局） | **优先不裁切/不重叠**：内容按 240 画，画布 `overflow-x:auto` 横向滚动；不缩字号、不隐藏状态/`↗` |
| 240–296 | 264–320 | 1 | 216–272 | 单列满宽；角色前缀最多 45%，标题剩余省略号；状态胶囊不换行 |
| 297–509 | 321–533 | 1 | 273–485 | 单列但卡片变宽，标题可见字数增加；不强行挤双列 |
| ≥510 | ≥534 | ≥2 | ≥240 | `floor((C+6)/246)` 列，等分 C，余数按 round2 摊在 cardW；最后一行按左对齐补齐，不拉伸 |

- 窄宽下任何文字不得溢出卡片或被裁切而无省略号：标题单行省略 + `title`；阶段名单行省略 + `title`；状态胶囊 `max-width:76px` 内文案超长省略（现状如此，`title` 补全）；`↗` 不可用时 `visibility:hidden` 但保留 16px 占位，保证胶囊右缘对齐稳定。
- 长文本不换行（第二行、第一行均 `white-space:nowrap`）；标题省略号是唯一裁切手段。
- 画布不足 240 时不得出现纵向嵌套滚动；外层页面滚动照旧。

---

## 3. 阶段分组与卡片元素规格

### 3.1 阶段分组（`[data-flow-stage]`）

- 每个分组 = 一个角色（`key = node.roleId ?? node.roleName ?? FLOW_ROLE_FALLBACK`，与旧泳道 key 一致），按**该 key 在 `flow.nodes` 中首次出现的顺序**排布，阶段序号从 1 起。
- DOM：`<div data-flow-stage={key} data-flow-stage-index={String(i)}>`（`position:absolute; left:12; top:y_i; width:W-24; height:H_i`），内含阶段头 + 若干卡片按钮。wrapper 不加 z-index（不建层叠上下文），保证 head/svg/card 的层级在画布 stacking context 内可比。
- 阶段头 `[data-flow-stage-head]`：`<div role="heading" aria-level={3} aria-label="阶段 01：{name}，共 {count} 个任务{，全部完成}">`；内部（视觉）：
  1. 序号徽标 `[data-flow-stage-badge]`：`stage.displayIndex`（两位补零 `String(i+1).padStart(2,'0')`；i+1 ≥100 时为三位，宽度自动增长），`aria-hidden="true"`；
  2. 图标 `[data-flow-stage-icon]`：16×16 inline SVG，`aria-hidden="true" focusable="false"`，`fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"`，`path d` 取 §3.3；
  3. 阶段名 `[data-flow-stage-name]`：`title={stage.name}`，单行省略；`aria-hidden` 不加（但 aria-label 已整体给可读名，内部文字可全部 `aria-hidden="true"` 避免重复朗读；建议内部所有可视 span/svg 都 `aria-hidden="true"`，语义只靠 `aria-label`）；
  4. 数量徽标 `[data-flow-stage-count]`：**仅 `count > 1` 时渲染**，文案 `×{count}`，`aria-hidden="true"`（aria-label 已含数量）。`count === 1` 不渲染节点。
- 阶段头**不可点击、不可聚焦**（不是 button，不响应 hover），状态只有「静态」；不读 `pointer`。

### 3.2 任务卡（`[data-flow-node]`，整卡一个 `<button type="button">`）

DOM 结构（属性即钩子，见 §8）：

```tsx
<button type="button" data-flow-node={node.id} data-status={node.status}
        data-tone={cell.tone} data-flow-stage-index={String(stage.index)}
        data-flow-row={String(card.row)} data-flow-col={String(card.col)}
        data-member-jump={jump.available ? 'available' : 'unavailable'} data-member-id={jump.memberId}
        style={{ left, top, width: cardW, height: 56 }} title={titleText} aria-label={labelText}>
  <span data-flow-line="title">
    <span data-flow-node-role title={cell.roleText}>{cell.roleText}</span>
    <span data-flow-sep aria-hidden="true"> · </span>
    <span data-flow-node-title title={node.title}>{cell.taskTitle}</span>
  </span>
  <span data-flow-line="meta">
    <span data-cell="duration" data-duration-state={node.duration.state} title={durationTitleOf(node.duration)}>{cell.durationText}</span>
    {card.upstream.length > 0 && (
      <span data-flow-dep data-pending={String(card.upstreamPending)} title={depTitle} aria-hidden="true">↑{card.upstream.length}</span>
    )}
    <span data-flow-status data-tone={cell.tone}>
      <span data-flow-status-icon aria-hidden="true">{cell.statusIcon}</span>{cell.statusText}
    </span>
    <span data-flow-node-jump aria-hidden="true">↗</span>
  </span>
</button>
```

- 位置：`left = card.x − stage.x = col×(cardW+6)`；`top = card.y − stage.y = 36 + 8 + row×62`；`width = cardW`；`height = 56`。`card.x/y` 的绝对坐标见 §4。
- 标题行（20px）：`display:flex; align-items:center; white-space:nowrap`。角色前缀 `flex:0 0 auto; max-width:45%; overflow:hidden; text-overflow:ellipsis`（`title` 给全文）；分隔 `·` `flex:0 0 auto`（`white-space:pre`）；标题 `flex:1 1 0; min-width:0; overflow:hidden; text-overflow:ellipsis`（`title` 给全文）。顺序固定：角色 → `·` → 标题。**超过宽度截断的是标题**（角色最多占 45%）。
- 第二行（18px）：`display:flex; align-items:center; gap:6px; white-space:nowrap`：
  1. 时长 `[data-cell="duration"]`：文本 `cell.durationText`（host 给的 `DurationCell`，`2m18s` / `—` / `计时中…` 等原样）；`title={durationTitleOf(node.duration)}`（现有文案，如「进行中 2m18s」）；`data-duration-state` 沿用；非 running 状态文字色 `label-tertiary`、running `label-secondary`（现有样式）。
  2. 依赖徽标 `[data-flow-dep]`：仅 `card.upstream.length > 0` 时渲染，文案 `↑{N}`；`data-pending={pending}`；`pending > 0` 时色 `warn-primary`，否则 `label-secondary`；`title = \`上游：${ids.join('、')}（${pending > 0 ? `${pending} 项未完成` : '均已完成'}）\``；`aria-hidden="true"`（完整信息在卡片 title/aria-label 里补充）。
  3. 状态胶囊 `[data-flow-status]`：`margin-left:auto` 靠右；图标 `cell.statusIcon` + 文案 `cell.statusText`（同源于 `statusBadge`；`done` 显示 `✓ 已完成`、`running` `● 进行中` 等）；`data-tone` 上色。
  4. 跳转图标 `[data-flow-node-jump]`：`↗`，`aria-hidden="true"`；**不单独设 tabindex/点击**，点击整卡即触发跳转；`jump.available === false` 时 CSS 隐藏（`visibility:hidden`），仍占 16px。
- 点击行为（保持不变，v3 只搬 DOM）：`onClick`：`jump.available ? onJump?.(jump) : (onJump?.(jump), onSelectTask(node.id))`；`jump` 仍由 `memberJumpOf(node.id, jumpIndex?, members)` 产出，`title` 用 `jump.title`，`aria-label` 用 `jump.label`。`titleText` / `labelText` 在 `jump.title` / `jump.label` 后追加依赖摘要：`；上游 t1、t2（1 项未完成）` / `，上游 2 项，1 项未完成`（无上游则不追加）。`data-member-jump` / `data-member-id` 保留，现有跳转测试沿用选择器即通过。
- 缺失/不可用成员：仍显示卡片，`↗` 隐藏，点击按现有分支选中任务并滚到任务行；无新文案。

### 3.3 阶段图标（新增，16×16，无外部依赖）

- `flowStageIconOf(stage)` 返回 kind：`'doc' | 'design' | 'code' | 'check' | 'review' | 'generic'`，查表键 = `node.roleId ?? stage.key`；未命中 → `generic`。同阶段所有节点 key 相同，取首个节点的 `roleId`。
- 映射表：

| roleId / key | kind |
|---|---|
| `prd-writing`, `pm`, `docs` | `doc` |
| `ui-ux-design`, `designer` | `design` |
| `architecture`, `architect`, `implementation`, `dev`, `frontend`, `frontend-ui`, `backend`, `backend-api`, `data-modeling`, `devops-release`, `security-audit` | `code` |
| `testing`, `qa` | `check` |
| `review`, `reviewer` | `review` |
| 其他 | `generic` |

- `path d`（viewBox `0 0 16 16`）：
  - `doc`: `M3.5 2.5h6l3 3v8h-9z M9.5 2.5v3h3`
  - `design`: `M3 13l1-4 6-6 3 3-6 6z M9 4l3 3`
  - `code`: `M5.5 5L2.5 8l3 3 M10.5 5l3 3-3 3 M9 3.5L7 12.5`
  - `check`: `M2.5 8.5l3 3 7-7`
  - `review`: `M2.5 3.5h11v8h-6l-2.5 2v-2h-2.5z`
  - `generic`: `M8 2.5l5.5 5.5L8 13.5 2.5 8z`
- 图标颜色 `label-secondary`（`stroke="currentColor"`），只作装饰（阶段名文字已给足信息），不单独承担语义 → 对比度按非文本图形 ≥3:1 检查。

---

## 4. 纵向布局规则与坐标公式（v2 `flowLayoutOf(flow, width)` 唯一实现）

### 4.1 输入归一化与网格

```
W   = !Number.isFinite(width) ? FLOW_MIN_WIDTH : Math.max(FLOW_MIN_WIDTH, Math.floor(width))
C   = W - 2*FLOW_PADDING                      // 阶段块（= 阶段头）宽；12px 两侧内边距
cols = Math.max(1, Math.floor((C + FLOW_CARD_GAP) / (FLOW_CARD_MIN_WIDTH + FLOW_CARD_GAP)))
cardW = round2((C - (cols - 1)*FLOW_CARD_GAP) / cols)
```
- 恒有 `cardW ≥ 240`（推导：`cols*(240+6) ≤ C+6 → cols*240 + (cols-1)*6 ≤ C`）。
- 所有坐标、宽高、`cardW` 统一 `round2(x) = Math.round(x*100)/100`；输入为整数宽度时 y 均为整数。
- 列数阈值：`C ≥ 486` ⇔ `W ≥ 510` 起 2 列；`W ∈ [240,509]` 恒 1 列。**320px 右栏**：面板 320 − 区域左右 padding 24 = 画布 **296**，`cols=1, cardW=272`。

### 4.2 阶段内卡片排序与定位

- 阶段内显示顺序（= `stage.nodes` 顺序 = DOM 顺序 = Tab 顺序）：
  `sortKey(k) = (hasStart ? 0 : 1, hasStart ? startAt : 0, hasStart ? endAt : 0, planIndex)` 升序。
  - `startAt = node.duration.startAt`，`endAt = node.duration.endAt`（≥ startAt，否则 `startAt + ms`；与旧 `flowEndOf` 一致；**不读当前时钟**）。
  - `hasStart = typeof startAt === 'number' && Number.isFinite(startAt)`。无 `duration` 或 `startAt` 缺失 → 归入「无时间组」，排在所有已计时任务之后，保持 `planIndex` 顺序。
  - `planIndex` = 节点在 `flow.nodes` 中的原始下标（用于稳定决胜）。
  - 不修改输入数组；`flow.nodes` 的 `column/row` 字段不再参与布局。
- 网格（k = 0..n-1，row-major）：
  ```
  n    = stage.count
  rows = Math.max(1, Math.ceil(n / cols))
  row  = Math.floor(k / cols)
  col  = k % cols
  x(k) = round2(FLOW_PADDING + col * (cardW + FLOW_CARD_GAP))
  y(k) = round2(yStage + FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + row * (FLOW_CARD_HEIGHT + FLOW_CARD_GAP))
  ```
- 阶段块高：`H_i = FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + rows_i*FLOW_CARD_HEIGHT + (rows_i - 1)*FLOW_CARD_GAP`
  （`n=1 → 100`；`cols=1, n=3 → 224`；`cols=2, n=3 → 162`；`n=2, cols=2 → 100`）。
- 阶段自下而上堆叠：`y_0 = 12`；`y_{i+1} = y_i + H_i + FLOW_STAGE_GAP (28)`。
- 布局总高：`height = y_{last} + H_last + FLOW_PADDING`；空计划 `height = 0`。
- 布局总宽：`width = W`；空计划 `width = W`。
- 阶段头矩形：`{ x: 12, y: y_i, w: C, h: 36 }`；卡片绝对矩形：`{ x: x(k), y: y_i + 44 + row*62, w: cardW, h: 56 }`。卡片相对阶段 wrapper：`left = col*(cardW+6)`，`top = 44 + row*62`。
- 同阶段「并排/换行」规则：`cols` 由宽度决定；一行 `cols` 张，第 `cols+1` 张起换行；最后一行左对齐，不满行不拉伸、不居中。**无**卡片重叠可能（每格 240×56 + 6 间距，固定定位）。
- 卡片 DOM 顺序必须按 `k` 升序（阶段内显示顺序），这样 Tab 顺序与视觉阅读顺序（行优先）一致。
- 阶段顺序 = 首次出现顺序（不按时间/不按名称）；阶段之间不插入空白占位。

### 4.3 阶段间连接线（`stageLinks`）

- 数量：`max(0, stages.length - 1)`，只连接相邻阶段 `i → i+1`（不画跨阶段跳跃线，不画依赖线）。
- 几何：
  ```
  cx      = round2(W / 2)                    // 画布水平中线
  yStart  = round2(y_i + H_i + FLOW_CONNECTOR_INSET)      // 上一阶段块底 + 4
  yEnd    = round2(y_{i+1} - FLOW_CONNECTOR_INSET)        // 下一阶段块顶 − 4
  d       = `M ${cx} ${yStart} L ${cx} ${yEnd}`
  ```
  `yEnd − yStart = 28 − 8 = 20`；marker 8×8 的尖端在 `(cx, yEnd)`，底边在 `yEnd − 8`（= 下一阶段顶 − 12），整条线（含箭头）都在 28px 间距内，不压阶段头/卡片。
- `upstreamDone = stages[i].allDone`（`allDone = 所有成员节点 status === 'done'`；cancelled/skipped/running 都不算完成）。
- `key = `${from.key}->${to.key}``（角色 key 在布局内唯一；同 key 阶段不会有两个）；`fromIndex = i`，`toIndex = i + 1`。
- 渲染：SVG `<path data-flow-stage-link={key} data-upstream-done={String(upstreamDone)} d={d} markerEnd={`url(#${markerId}-${upstreamDone ? 'done' : 'undone'})`} />`；marker 沿用 8×8 `userSpaceOnUse`、`refX=8 refY=4 orient="auto-start-reverse"`、`viewBox="0 0 8 8"`、`path d="M0 0 L8 4 L0 8 Z"`，`data-flow-arrow="done" | "undone"`。
- 层级：`viewport{position:relative; isolation:isolate}`；`[data-flow-stage-head]{z-index:1}`；`[data-flow-edges]{position:absolute; inset:0; z-index:2; pointer-events:none}`；`[data-flow-node]{z-index:3}`；`[data-flow-stage]` 不设 z-index/opacity/transform/isolation（不建层叠上下文）。连接线因 28px 间距本来就不与任何盒子相交，z 序只是保证箭头/线在阶段头之上、卡片之下（与 r70/r71 的「边 2 / 节点 3」心智一致）。
- 没有悬停降亮（旧 `data-edge-focus` 删除）：任务级边已不存在，卡片 hover 不驱动连接线变化。

### 4.4 宽度自适应与高度计算（面板宽度不固定）

- 布局是纯函数 `layout(W)`；`W` 变化时全量重算（无增量、无缓存跨宽度）。
- FlowCanvas 量测：
  - 观察 `[data-flow-canvas]`（`clientWidth` 即画布内容宽 W；画布无 padding，`box-sizing:border-box`，`clientWidth` 不含 2px 边框）。
  - `React.useLayoutEffect`：挂载时立即 `setWidth(el.clientWidth)`；随后 `new ResizeObserver(entries => setWidth(entries[0].contentRect.width))` 观察；清理时 `disconnect()`。空态分支不渲染 canvas 时 effect 依赖 `[empty]`，从空态变为有数据时重新绑定。
  - 首帧未量到（0）时用 `FLOW_DEFAULT_WIDTH = 296` 代入，避免先画 240 再跳；`useLayoutEffect` 在绘制前替换为真实宽度。
  - 宽度变化只 `setState(width)`，不动滚动位置；卡片折叠/展开无（所有卡片定高）。
- 外层滚动：任务页/历史详情的外层滚动容器负责纵向滚动；画布自身 `overflow-x:auto; overflow-y:hidden`，只在 `W < 240` 时出现水平滚动条。画布高度随 viewport 高度（`layout.height + 2px border`），不再有固定 600px。
- 页面返回/切 run：FlowCanvas 卸载重挂，宽度重新量；布局是纯函数，无残留状态。

### 4.5 算例（直接可写进单测）

| W | C | cols | cardW | 阶段计数 | 各阶段 H | 各阶段 y | 总高 |
|---:|---:|---:|---:|---|---:|---|---:|
| 240 | 216 | 1 | 216 | [1] | 100 | 12 | 124 |
| 296 | 272 | 1 | 272 | [1,3,2] | 100,224,162 | 12,140,392 | 566 |
| 296 | 272 | 1 | 272 | [1,1,3,1,1] | 100,100,224,100,100 | 12,140,268,520,648 | 760 |
| 509 | 485 | 1 | 485 | [3] | 224 | 12 | 248 |
| 510 | 486 | 2 | 240 | [3] | 162 | 12 | 186 |
| 760 | 736 | 3 | 241.33 | [4] | 162（2 行） | 12 | 186 |
| 1000 | 976 | 3 | 321.33 | [3] | 100 | 12 | 124 |

- 空计划：`{ width: W, height: 0, nodes: [], stages: [], stageLinks: [] }`（无论 W）。
- 例：W=296、[1,3,2]：阶段 0 卡片 `(12,56,272,56)`；阶段 1 三张 `y=184,246,308`（=140+44+row×62），`x=12`；阶段 2 两张 `y=436,498`（=392+44+row×62）；连接线 0：`M 148 116 L 148 136`（yStart=12+100+4=116，yEnd=140−4=136）；连接线 1：`M 148 368 L 148 388`。

---

## 5. 数据来源与映射（`FlowView` → `FlowLayout`）

### 5.1 输入事实

- `FlowView`（`src/shared/types.ts:901-906`）只有 `{ nodes: FlowNodeView[]; edges: FlowEdgeView[]; columns; rows }`。`buildFlow`（`src/client/viewmodel.ts:4414-4468`）按计划顺序生成 `nodes`：
  - `id`、`title`、`status`、`roleId?`、`roleName?`、`usage`、`duration`（`DurationCell`：`state/ms/startAt?/endAt?`）、`column/row`（依赖深度，本设计不用）；
  - `flowRoleNameOf` 解析角色名，缺省 `FLOW_ROLE_FALLBACK`；
  - `edges` 由 `dependsOn` 生成（只保留 `byId` 里存在的上游），`upstreamDone = 上游.status === 'done'`。
- 旧 `FlowLayout` 的 `stages/lanes/stageLinks` **不是** `FlowView` 字段：旧 `stages` = 旧 `lanes`（角色泳道），旧 `stageLinks` 恒为 `[]`（占位），旧 `backlog` = 无 `startAt` 任务的固定区。新设计让这三个名字承担新语义，v2 同步改类型，避免实现方误读。

### 5.2 映射表

| 输出 | 来源 | 规则 |
|---|---|---|
| 阶段（`stages[]`） | `flow.nodes` 的 `roleId ?? roleName ?? '角色未记录'` | 首次出现顺序；同 key 合并为一个阶段；阶段名取组内首个节点的 `roleName ?? key`；`icon` 见 §3.3；`count` = 成员数；`allDone` = 全部 `status==='done'`（空组不存在） |
| 阶段内卡片（`stage.nodes[]`） | 阶段成员 `FlowNodeView` | §4.2 排序；`row/col` 按网格；`cell = flowNodeViewOf(node)`；`cell.statusIcon` 新增（§6.2） |
| 卡片 `upstream` / `upstreamPending` | `flow.edges`（`to === node.id`，`from` 在 `byId` 中） | 保持 `flow.edges` 原顺序；`upstream` = `from` 的 id 列表；`upstreamPending` = 其中 `upstreamDone === false` 的条数；自环/悬空边忽略（`buildFlow` 已滤）。**跨阶段依赖同样记录**，但不改变阶段顺序 |
| 阶段连接线（`stageLinks[]`） | 相邻阶段 + `allDone` | §4.3；与 `flow.edges` 无关 |
| 卡片状态文案/色调 | `statusBadge(node.status)`（`TASK_STATUS_LABELS` + `TASK_BADGES` / `memberStatusOf` 同一来源） | `statusText/tone/statusIcon`；不在布局层写中文 |
| 时长文案 | `flowNodeViewOf` → `durationText` + `durationTitleOf(node.duration)` | 布局层不放回退文案；`duration.state` 直接透传到 `data-duration-state` |
| 跳转信息 | `memberJumpOf` + `members`（组件层，不进布局） | 卡片 `data-member-jump` / `data-member-id` / `title` / `aria-label` |
| 宽度 `width` | FlowCanvas 量测（组件层） | §4.4 |

### 5.3 退化场景（逐条可测）

| 场景 | 阶段/顺序 | 尺寸/箭头 | 渲染 |
|---|---|---|---|
| 正常多阶段 | 首次出现顺序；阶段内已计时按开始时间升序 | 全公式 | 全部元素 |
| 无阶段信息（所有节点 `roleId/roleName` 皆缺） | 单阶段，name=`角色未记录`，`key=FLOW_ROLE_FALLBACK`，`icon=generic` | 单阶段 `stageLinks=[]`，总高按该阶段 | 阶段头仍显示 01 + generic 图标 + 名 + 数量 |
| 同角色名不同 roleId / 同 roleId 不同角色名 | 按 key 分组：前者拆成多个阶段（可能同名），后者合并为一个阶段、名取首节点 | 同上 | 同名阶段各自有序号徽标可区分 |
| 无开始时间（部分或全部） | 已计时在前（start 升序、end 升序、计划序），无时间在后按计划序 | 无时间不影响高度；不设 backlog 区、不设空白补偿 | 时长仍显示 `cell.durationText`（如 `—`）；不画刻度/压缩带 |
| 跨阶段依赖（`edge.from` 与 `edge.to` 不同阶段） | 不改变阶段顺序、不画跨阶段线 | 无额外高度 | 目标卡 `↑N` / `pending` 按 `edge.upstreamDone`；来源卡不受影响 |
| 单阶段 | 1 个阶段，`stageLinks=[]`，`height=12+H+12` | — | 无箭头、无图例中的连线说明？图例保留（静态说明），见 §9 |
| 全取消（所有节点 `cancelled`/`skipped`） | 阶段照常有 `count`，`allDone=false` | 连接线为中性虚线（`undone`） | 胶囊 neutral「已取消」；左竖条 `label-tertiary`；不放宽/不折叠 |
| 空计划（`flow.nodes.length === 0`） | `stages=[]`、`nodes=[]`、`stageLinks=[]` | `width=W, height=0`；FlowCanvas 改渲染空态分支 | `[data-flow-empty]` 文案「计划里还没有任务，落盘后这里会按阶段列出任务」；不渲染画布/图例 |
| 阶段数 ≥100 | `displayIndex` 为 3 位（`100`） | 徽标超 min-width 不裁切 | `title`/aria 照常 |
| 任务很多（如 30 张单阶段） | 行数 = ceil(30/cols) | 高度线性增长，无虚拟化（v1 不做；外层页面滚动） | 全部渲染 |
| 长标题/长角色名/长阶段名 | 不改排序 | 不改高度（定值） | 省略号 + `title`；aria-label 给全文/不含标题（见 §6.2 说明） |

---

## 6. 既有信息取舍（r70/r71 四项 + 附加两项）

### 6.1 取舍表

| 既有项 | 旧形态 | 新形态 | 为什么 | 可验证 |
|---|---|---|---|---|
| 节点角色名（r71 修复） | 每张卡第三行 `[data-flow-node-role]`（11px，独立行，高 16） | 阶段头常驻阶段名（角色名），**且**卡片标题行前缀 `角色名 · `（`[data-flow-node-role]`，`max-width:45%` 省略）；第三行删除 | 阶段分组让角色名在头上出现；但卡片可能被单独截屏/单读，标题前缀保留角色信息；与附图「阶段名 · 任务标题」形态一致；标题行比三行省 16px 卡高 | `layout.nodes[i].cell.roleText === flowRoleNameOf(node)`；渲染后的按钮 `aria-label`（`cell.label`）与 `title`（`cell.title`）含角色名；`data-flow-node-role` 仍在每张卡内 |
| 按开始时间有序（r71） | 同泳道内按 `startAt` 升序从左到右；无时间进 backlog | 同阶段内排序键 `(hasStart?0:1, start??0, end??0, planIndex)`：已计时升序在前、无时间按计划序在后；row-major 阅读顺序与 Tab 顺序一致 | 横轴消失后顺序仍要表达「最早开始的在前」；不发明时间缺口 | 单测：两卡 `startAt 10/5` → 后者排在 k=0；部分无时间 → 无时间在末尾且保持计划序；DOM/`layout.nodes` 顺序等于排序后顺序 |
| 边/箭头层级可见（r71） | 每任务对一条 SVG 折线（`data-flow-edge`，2px，z2，done 实线/undone 虚线）；hover 聚焦降亮其余边（`data-edge-focus`）；marker 双色 | **删任务级折线**；保留两层层级语义：相邻阶段间一条连接线 `data-flow-stage-link`（2px，z2，位于 28px 间距带；done `success-primary` 实线，undone `label-secondary` 虚线；8×8 同色箭头），卡片 z3、阶段头 z1，`viewport` isolation；任务依赖降级为卡片 `↑N` 徽标（`data-flow-dep`/`data-pending`，pending>0 用 `warn-primary`，`title`/`aria-label` 补全上游 id 与未完成数） | 296px 单列里任务卡占满整行，没有走线走廊；穿卡折线会不可读；阶段级箭头已表达「流程推进到哪」；依赖强度（数量/未完成）用徽标+文案表达 | 静态/单测：`stageLinks.length === max(0, stages.length-1)`；每条 `d` 的 x 恒为 `W/2`，`yStart/End` 落在 28px 间隙；`upstreamDone` 两态 marker fill 分别 `success-primary`/`label-secondary` 且互不相同；`upstreamPending === edges.filter(to===id && !upstreamDone).length`；`data-flow-edge` 源码计数 0 |
| 长空白压缩与时间刻度（r71） | 轴刻度（2–10 个、HH:mm、13px 等）、>3h 空档压成 96px `[data-flow-gap]`、`flowXOfTime`/tick 辅助、固定 600px 画布 | **全部删除**：无轴、无 tick、无 gap、无 `flowXOfTime`/tick 常量；开始/结束时间只用于排序；时长保留在卡片第二行（`cell.durationText` + `durationTitleOf`） | 纵向阶段流不再靠横向距离表达时间，长空白没有占用空间，压缩带也无对象；时间只作为「谁先开始」的次序与卡片时长 | 源码断言：viewmodel 不再导出/包含 `flowXOfTime`、`FLOW_GAP_WIDTH`、`FLOW_TICK_STEPS_MS`、`data-flow-tick`/`data-flow-gap`/`data-flow-axis`；`data-cell="duration"` 仍在；排序单测覆盖 `startAt/endAt` |
| *(新增取舍 1)* token 明细 | 卡片第二行 `[data-cell="token"]` + `·` 与时长并列 | 从可见第二行移除（`data-cell="token"` 删除）；保留在 `cell.title` / `cell.label`（`jump.title` / 卡片 `title`、`aria-label` 均含），`node.usage` 数据仍透传 | 第二行在 296px 已承载 时长+依赖+状态+↗；token 属低频核对信息，放悬停/读屏即可，避免挤掉状态 | 卡片 `title`/`aria-label` 断言含 `formatUsage(node.usage)`；第二行无 token 文本 |
| *(新增取舍 2)* `tN` 可视徽标 | 第一行 `[data-flow-node-id]` 小徽标 | 不再可见；保留在 `data-flow-node` 属性、`cell.title`（`t1 标题 · …`）与 `aria-label`（`t1：标题，…`）；点击仍选中任务并滚到任务行 | 附图的标题行只有「阶段名 · 任务标题」；`tN` 与任务表对应仍可通过 title/点击选中完成；同名列不至于混淆（`title` 含 id） | `data-flow-node-id` 源码计数 0；`node.id` 在 `title`/`aria-label` 中 |
| *(新增取舍 3)* 平移与复位 | 拖拽平移、方向键 ±24、`Home`/`R` 复位、`data-canvas-reset`、固定 600px、`data-resetting` 180ms | 全删；画布在文档流中按内容定高，页面滚动容器负责纵向；仅 `W<240` 时画布横向滚动 | 所有内容都在宽度内（≥240），纵向由页面滚动；平移与复位在小面板里制造「点了没反应」；高度不再固定 | `FlowCanvas` 源码无 `FLOW_PAN_LIMIT`/`FLOW_DRAG_THRESHOLD`/`FLOW_KEY_STEP`/`RESET_MS`/`data-canvas-reset`/`data-dragging`/`data-resetting`；`[data-flow-canvas]` 无 `height:600px` |
| *(新增取舍 4)* 图例 | 绝对定位左下叠在画布上，写「实线=上游已完成 / 虚线=上游未完成」 | 移到画布下方正常文档流；文案「实线 = 上一阶段全部完成」「虚线 = 上一阶段未全部完成」；单阶段（无箭头）时不渲染图例 | 不再遮挡卡片；文案与新语义（阶段完成）一致 | `[data-flow-legend]` 非 absolute；`stageLinks.length > 0` 才渲染 |

### 6.2 `FlowNodeCellView` 增量

- 新增 `statusIcon: string`（来自 `statusBadge(node.status).icon`；`done: '✓'`、`running: '●'`、`cancelled: '⊘'` 等，随 `TASK_BADGES` 单一来源）。
- 其余字段（`tokenText`、`durationText`、`roleText`、`taskTitle`、`text`、`title`、`label`、`statusText`、`tone`）**保持不变**，其中 `text` 旧值（`token · duration`）不再用于卡片第二行，但保留字段以免破坏其它引用；`title` / `label` 仍由 `flowNodeViewOf` 产出（含 `tN`、标题、角色、状态、时长、token），卡片直接复用再加依赖摘要。

---

## 7. 状态矩阵（每个控件五态，含文案与下一步）

### 7.1 区域：`[data-region="task-flow"]` 画布

| 状态 | 触发条件 | owner | 画面 | 文案 | 下一步动作 |
|---|---|---|---|---|---|
| 空 | `flow.nodes.length === 0` 且父级已提供 flow | FlowCanvas（布局返回空）+ 父级详情壳 | 只渲染 `<p data-flow-empty>`，不渲染画布/图例 | **计划里还没有任务，落盘后这里会按阶段列出任务** | 等队长落盘计划；页面既有轮询会自动刷新。无需点击 |
| 加载 | 详情尚未到达（`TasksTab`: `detail === null`；`HistoryTab`: `detailView === null` 且无错误） | **父级页面**（`FlowCanvas` 不挂载） | 父级既有 `EmptyState`（骨架/加载文案） | 沿用现有文案（TasksTab `tasksEmptyStateOf`；HistoryTab `正在读取历史详情…`） | 无操作；等轮询返回 |
| 有数据 | `flow.nodes.length > 0` | FlowCanvas | 阶段头 + 卡片 + 阶段连接线（≥2 阶段时）+ 图例（≥2 阶段时） | 卡片 `标题行 / 时长 / 状态胶囊`；阶段头 `01 图标 名称 ×N` | 点击卡片：可跳成员 → 打开成员会话；不可跳 → 选中任务并滚到任务行（必要时显示不可跳原因，沿用现有 `memberJumpOf` 文案） |
| 失败 | 父级 `libraryError !== null`（或 tasks detail 读取失败走既有失败态） | **父级页面**（`FlowCanvas` 不挂载） | 父级 `EmptyState` + 重试/返回 | 沿用父级（如「读不到这条历史」「返回列表换一条试试」；TasksTab 既有失败提示） | 沿用父级：返回列表换一条/重试既有刷新 |
| 禁用 | 不适用 | — | FlowCanvas 不接收 `disabled`，也没有写操作 | — | — |

- 关键：FlowCanvas 内部没有加载/失败态；它只在父级已拿到 `flow` 且非空时绘制。空态只在 `flow` 已加载且 `nodes=[]` 时出现。三者视觉互斥且文案不同，不只靠颜色区分。
- 1200px 等无数据边界：父级 `detail.flow` 缺省可能是 `undefined` → 组件先按「无 flow」处理（空态或父级判断），不得抛错（v3 保底 `flow ?? EMPTY_FLOW` 或由父级保证；与现状一致，调用方已保证传入 `FlowView`）。

### 7.2 阶段头

| 状态 | 条件 | 画面 | 文案 | 动作 |
|---|---|---|---|---|
| 有数据 | 总有（阶段由节点派生） | 徽标 + 图标 + 名称 + 可选 `×N` | role=heading aria-label：`阶段 {displayIndex}：{name}，共 {count} 个任务`（全完成追加 `，全部完成`） | 无（非交互） |
| 空/加载/失败/禁用 | 不适用（阶段必有 ≥1 节点；空计划不渲染阶段；加载/失败父级接管） | — | — | — |

### 7.3 任务卡按钮 `[data-flow-node]`

| 状态 | 条件 | 外观 | 文案/反馈 | 动作 |
|---|---|---|---|---|
| 有数据 · rest | — | 底 `bg-layer-1`、边框 `border-l2`、左竖条按 tone | 标题行、`时长`、`↑N`（若有）、状态胶囊、`↗`（若可跳） | — |
| hover | 指针悬停 | 底 `interactive-bg-hover`、边框 `border-l3`，160ms 过渡 | 不变 | — |
| active（按下） | mousedown | 底 `interactive-bg-active` | 不变 | — |
| focus-visible | 键盘聚焦 | `outline: 2px solid business-primary; outline-offset: 1px` | `aria-label` = `jump.label` + 依赖摘要 | Enter/Space = 点击 |
| 禁用 | 不适用（卡无 disabled 语义；取消的任务仍可点开查看/跳转） | — | — | — |
| 加载/空/失败 | 不适用（父级不挂载 / 空态无卡片） | — | — | — |
| 子态 · 可跳成员 | `jump.available` | `↗` 可见；`data-member-jump="available"` | `title=jump.title`（+依赖摘要） | click → `onJump?.(jump)`（现有分支：`onJump` 缺省时无动作，保持现状 `if (onJump) onJump(jump)`）；命中区=整卡 56px 高 |
| 子态 · 不可跳成员 | `!jump.available` | `↗` `visibility:hidden`；`data-member-jump="unavailable"` | `title/aria-label` 给不可用原因（来自 `memberJumpOf`） | click → `onJump?.(jump)`（如提供，用于展示原因）+ `onSelectTask(node.id)` |
| 子态 · 依赖待完成 | `upstream.length>0 && pending>0` | `↑N` 为 `warn-primary`；`data-flow-dep data-pending="k"` | `title="上游：t1、t2（1 项未完成）"` | 无单独动作（卡整体点击） |
| 子态 · 依赖已完成 | `upstream.length>0 && pending===0` | `↑N` 为 `label-secondary` | `title="上游：t1、t2（均已完成）"` | 同上 |

### 7.4 阶段连接线 `[data-flow-stage-link]`（非交互）

| 状态 | 条件 | 画面 | 语义 |
|---|---|---|---|
| 已完成 | `upstreamDone === true` | 实线 2px `success-primary`，箭头同色 | 上一阶段全部任务 status=done |
| 未全部完成 | `upstreamDone === false` | 虚线 `6 4` 2px `label-secondary`，箭头同色 | 上一阶段存在未完成任务 |
| 空/加载/失败/禁用 | 不适用（SVG `aria-hidden="true"`，语义由图例与卡片状态承担；无 `stageLinks` 时不渲染） | — | — |

### 7.5 其他

- `↗` 图标：包含在卡片按钮内，不可单独聚焦/点击；可用=可见，不可用=`visibility:hidden`；无独立空/加载/失败/禁用态。
- 序号/数量徽标、图标、左竖条、分隔符：纯装饰 `aria-hidden`，无状态。
- 图例：仅 `stageLinks.length > 0` 时出现；无状态。
- 焦点恢复：轮询重绘后若原焦点卡片已从 `layout.nodes` 消失（任务被删/重排后 id 不存在），`FlowCanvas` 在 effect 中把焦点移到 `[data-flow-canvas]`（`tabIndex={-1}`、`role="group"`、`aria-label`），不丢到 body；若仍在则 `key={node.id}` 保焦点。「焦点返回」不单独占用状态矩阵行，但列入 v3 验收。

---

## 8. `data-flow-*` 钩子清单（保留 / 新增 / 删除）

> 原则：钩子只留渲染测试与样式需要的；语义合并后旧钩子不保留空壳。v3 同批更新样式与测试；`test/r62-ui-hygiene.test.ts` 的「样式所引钩子必须在 TSX 存在」仍要绿。

### 8.1 保留（名字不变，含义按新形态）

| 钩子 | 位置 | 新含义/变化 |
|---|---|---|
| `data-region="task-flow"` | `<section>` | 不变（区域外层） |
| `data-flow-empty` | `<p>` | 文案改「计划里还没有任务，落盘后这里会按阶段列出任务」 |
| `data-flow-canvas` | 画布 div | 不再有拖拽/复位属性；`tabIndex={-1}`、`role="group"`、aria-label 更新；可 `:focus-visible` |
| `data-flow-viewport` | 内容层 | `position:relative`（不再是 absolute + translate），内联 `width/height` |
| `data-flow-edges` | SVG | 改为阶段连接线层；`width/height/viewBox = layout.width/height`；`aria-hidden`、`pointer-events:none` |
| `data-flow-arrow="done" | "undone"` | `<marker>` | 保留名字；`done` fill 改 `success-primary`，`undone` `label-secondary`；`fill:none;stroke:none` 不变 |
| `data-flow-node={id}` | 卡片 button | 整卡按钮；新增 `data-col`/`data-tone` 等 |
| `data-status={node.status}` | 卡片 button | 不变 |
| `data-member-jump`、`data-member-id` | 卡片 button | 不变，取值语义不变 |
| `data-flow-line="title"`、`data-flow-line="meta"` | 卡片内两行 | 保留；`title` 行现含角色前缀+标题+省略号；`meta` 行为时长+依赖+胶囊+↗ |
| `data-flow-node-role` | 卡片 title 行前缀 | 由第三行移入 title 行，其余不变；`title` 属性保留全文 |
| `data-flow-node-title` | 卡片 title 行 | 不变（单行省略 + `title`） |
| `data-flow-sep` | title 行 ` · ` | 由 meta 行移到 title 行 |
| `data-flow-status`、`data-tone` | 状态胶囊 | 保留；新增内部 `data-flow-status-icon` |
| `data-cell="duration"`、`data-duration-state` | meta 行时长 | 保留（`title=durationTitleOf(...)`） |
| `data-flow-row` | 卡片 button | **含义改为**阶段内网格行（0 起），不再是旧泳道子行 |
| `data-flow-legend`、`data-legend-line="solid" | "dashed"` | 图例 | 改为文档流下方；文案与颜色更新；`stageLinks.length>0` 才渲染 |

### 8.2 新增

| 钩子 | 位置 | 说明 |
|---|---|---|
| `data-flow-stage={key}` | 阶段 wrapper | 阶段唯一 key（角色 key）；替换旧 `data-flow-lane={key}` |
| `data-flow-stage-index` | 阶段 wrapper 与卡片 button | 0 起阶段下标（卡片上替换旧 `data-flow-lane-index`） |
| `data-flow-stage-head` | 阶段头 div | `role="heading" aria-level=3` + aria-label |
| `data-flow-stage-badge` | 序号徽标 | 文本 `01`…；`aria-hidden` |
| `data-flow-stage-icon` | 16×16 SVG | `data-icon={kind}`；`aria-hidden` |
| `data-flow-stage-name` | 阶段名 | `title` 给全文 |
| `data-flow-stage-count` | 数量徽标 | 仅 count>1 渲染；文本 `×N` |
| `data-flow-stage-link={key}` | 连接线 `<path>` | `from->to`；配 `data-upstream-done="true|false"`；`markerEnd` |
| `data-flow-status-icon` | 状态胶囊内 | 文本 `cell.statusIcon`；`aria-hidden` |
| `data-flow-node-jump` | meta 行 `↗` | `aria-hidden`；不可跳时 CSS `visibility:hidden` |
| `data-flow-dep` | meta 行 `↑N` | 配 `data-pending="0..n"`；仅 `upstream.length>0` 渲染；`aria-hidden`（信息在按钮 title/aria-label） |
| `data-flow-col` | 卡片 button | 阶段内网格列（0 起） |

### 8.3 删除（源码计数必须为 0，样式与测试同步清理）

`data-flow-lane`、`data-flow-lane-index`、`data-flow-lane-head`、`data-flow-lane-name`、`data-flow-lane-count`、`data-flow-zone`、`data-flow-line="role"`（值删除；`data-flow-line` 仍用于 title/meta）、`data-cell="token"`、`data-flow-node-id`、`data-flow-axis`、`data-flow-tick`、`data-flow-tick-align`、`data-flow-tick-at`、`data-flow-tick-line`、`data-flow-gap`、`data-gap-from`、`data-gap-to`、`data-gap-duration-ms`、`data-flow-backlog`、`data-flow-backlog-head`、`data-flow-backlog-count`、`data-flow-edge`、`data-from`、`data-to`、`data-edge-focus`、`data-canvas-reset`、`data-dragging`、`data-resetting`。

> 说明：`data-flow-stage` 前缀的旧钩子（旧列箭头 `data-flow-stage*`、`data-stage-gap-*` 等）已在 r70 删除；本次新增 `data-flow-stage` 系同名族但语义是角色阶段（不是 column），测试里旧的「`data-flow-stage(?!-)` 不得出现」断言必须翻转为新契约（见 §10.3）。

---

## 9. 参考样式（CSS 规格，v3 直接落 `src/client/styles.ts` 的 flow 段）

以下为新增/改写关键规则；旧的 `.flow` 段（2241-2665）中与 lane/axis/tick/gap/backlog/edge/pan/reset 相关规则一并删除。所有 `font` 用简写 token；颜色只引宿主 token，`currentColor` 仅作 fallback。

```css
[data-region="task-flow"] { padding: 8px 12px 10px; border-top: 1px solid var(--dsw-alias-border-l1); }

[data-region="task-flow"] [data-flow-canvas] {
  position: relative; isolation: isolate; box-sizing: border-box;
  width: 100%; overflow-x: auto; overflow-y: hidden;
  border: 1px solid var(--dsw-alias-border-l1, currentColor);
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-base, transparent);
}
[data-region="task-flow"] [data-flow-canvas]:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, currentColor);
  outline-offset: -2px;
}
[data-region="task-flow"] [data-flow-viewport] { position: relative; }
[data-region="task-flow"] [data-flow-edges] {
  position: absolute; inset: 0; z-index: 2; overflow: visible; pointer-events: none;
}
[data-region="task-flow"] [data-flow-stage-link] {
  fill: none; stroke-width: 2; stroke: var(--dsw-alias-label-secondary, currentColor);
  stroke-dasharray: 6 4; stroke-linecap: round;
}
[data-region="task-flow"] [data-flow-stage-link][data-upstream-done="true"] {
  stroke: var(--dsw-alias-state-success-primary, currentColor); stroke-dasharray: none;
}
[data-region="task-flow"] [data-flow-arrow="done"] { fill: var(--dsw-alias-state-success-primary, currentColor); stroke: none; }
[data-region="task-flow"] [data-flow-arrow="undone"] { fill: var(--dsw-alias-label-secondary, currentColor); stroke: none; }

[data-region="task-flow"] [data-flow-stage] { position: absolute; }
[data-region="task-flow"] [data-flow-stage-head] {
  position: absolute; left: 0; top: 0; z-index: 1; box-sizing: border-box;
  display: flex; align-items: center; gap: 6px; padding: 0 10px; overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l1, currentColor);
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-layer-2, transparent);
}
[data-region="task-flow"] [data-flow-stage-badge] {
  flex: 0 0 auto; box-sizing: border-box; min-width: 26px; height: 18px;
  display: inline-flex; align-items: center; justify-content: center;
  padding: 0 4px; overflow: hidden; white-space: nowrap;
  border: 1px solid var(--dsw-alias-border-l1, currentColor);
  border-radius: var(--dsw-radius-xs, 4px);
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-secondary, inherit);
  font: var(--dsw-font-xxxs-11, 11px/16px sans-serif);
  font-weight: 600; font-variant-numeric: tabular-nums;
}
[data-region="task-flow"] [data-flow-stage-icon] {
  flex: 0 0 auto; width: 16px; height: 16px; color: var(--dsw-alias-label-secondary, inherit);
}
[data-region="task-flow"] [data-flow-stage-name] {
  flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--dsw-alias-label-primary, inherit);
  font: var(--dsw-font-xs-13, 13px/20px sans-serif); font-weight: 600;
}
[data-region="task-flow"] [data-flow-stage-count] {
  flex: 0 0 auto; box-sizing: border-box; height: 18px; padding: 0 6px;
  display: inline-flex; align-items: center; white-space: nowrap;
  border: 1px solid var(--dsw-alias-border-l1, currentColor); border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-secondary, inherit);
  font: var(--dsw-font-xxs-12, 12px/18px sans-serif);
  font-weight: 500; font-variant-numeric: tabular-nums;
}

[data-region="task-flow"] [data-flow-node] {
  position: absolute; z-index: 3; box-sizing: border-box; margin: 0;
  display: flex; flex-direction: column; justify-content: space-between; gap: 2px;
  padding: 8px 10px 8px 14px; overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2, currentColor);
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: inherit; text-align: left; cursor: pointer; user-select: none;
  transition: background-color 160ms ease, border-color 160ms ease;
}
[data-region="task-flow"] [data-flow-node]::before {
  content: ""; position: absolute; left: 4px; top: 8px; bottom: 8px; width: 3px;
  border-radius: 2px; background: var(--dsw-alias-label-tertiary, currentColor);
}
[data-region="task-flow"] [data-flow-node][data-tone="business"]::before { background: var(--dsw-alias-state-business-primary, currentColor); }
[data-region="task-flow"] [data-flow-node][data-tone="success"]::before  { background: var(--dsw-alias-state-success-primary, currentColor); }
[data-region="task-flow"] [data-flow-node][data-tone="warn"]::before     { background: var(--dsw-alias-state-warn-primary, currentColor); }
[data-region="task-flow"] [data-flow-node][data-tone="danger"]::before   { background: var(--dsw-alias-state-error-primary, currentColor); }
[data-region="task-flow"] [data-flow-node]:hover {
  background: var(--dsw-alias-interactive-bg-hover, transparent);
  border-color: var(--dsw-alias-border-l3, currentColor);
}
[data-region="task-flow"] [data-flow-node]:active { background: var(--dsw-alias-interactive-bg-active, transparent); }
[data-region="task-flow"] [data-flow-node]:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, currentColor); outline-offset: 1px;
}
[data-region="task-flow"] [data-flow-line="title"] {
  display: flex; align-items: center; height: 20px; min-width: 0; white-space: nowrap;
  font: var(--dsw-font-xs-13, 13px/20px sans-serif);
}
[data-region="task-flow"] [data-flow-node-role] {
  flex: 0 0 auto; max-width: 45%; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--dsw-alias-label-secondary, inherit); font-weight: 500;
}
[data-region="task-flow"] [data-flow-line="title"] [data-flow-sep] {
  flex: 0 0 auto; white-space: pre; color: var(--dsw-alias-label-tertiary, inherit);
}
[data-region="task-flow"] [data-flow-node-title] {
  flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--dsw-alias-label-primary, inherit); font-weight: 500;
}
[data-region="task-flow"] [data-flow-line="meta"] {
  display: flex; align-items: center; gap: 6px; height: 18px; min-width: 0; white-space: nowrap;
  color: var(--dsw-alias-label-secondary, inherit);
  font: var(--dsw-font-xxs-12, 12px/18px sans-serif); font-variant-numeric: tabular-nums;
}
[data-region="task-flow"] [data-flow-line="meta"] [data-cell="duration"] { flex: 0 0 auto; }
[data-region="task-flow"] [data-flow-line="meta"] [data-cell="duration"][data-duration-state]:not([data-duration-state="running"]) {
  color: var(--dsw-alias-label-tertiary, inherit);
}
[data-region="task-flow"] [data-flow-dep] {
  flex: 0 0 auto; color: var(--dsw-alias-label-secondary, inherit);
  font: var(--dsw-font-xxxs-11, 11px/16px sans-serif); font-weight: 500;
}
[data-region="task-flow"] [data-flow-dep][data-pending]:not([data-pending="0"]) {
  color: var(--dsw-alias-state-warn-primary, currentColor);
}
[data-region="task-flow"] [data-flow-line="meta"] [data-flow-status] {
  flex: 0 0 auto; margin-left: auto; box-sizing: border-box; height: 18px; max-width: 76px;
  display: inline-flex; align-items: center; gap: 2px; padding: 0 6px; overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l1, currentColor); border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2, transparent);
  font: var(--dsw-font-xxxs-11, 11px/16px sans-serif); font-weight: 500; white-space: nowrap;
}
[data-region="task-flow"] [data-flow-status-icon] { flex: 0 0 auto; }
[data-region="task-flow"] [data-flow-node-jump] {
  flex: 0 0 auto; width: 16px; height: 18px; line-height: 18px; text-align: center;
  color: var(--dsw-alias-label-secondary, inherit);
  font: var(--dsw-font-xxs-12, 12px/18px sans-serif);
}
[data-region="task-flow"] [data-flow-node][data-member-jump="unavailable"] [data-flow-node-jump] {
  visibility: hidden;
}
/* 状态胶囊 5 tone 的上色沿用现有规则（business/success/warn/danger：文字 state-*-primary、border color-mix 40%、bg 10%；neutral：label-secondary + border-l1 + bg-layer-2） */

[data-region="task-flow"] [data-flow-legend] {
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
  margin: 8px 0 0; padding: 0; border: 0; background: none;
  color: var(--dsw-alias-label-secondary, inherit);
  font: var(--dsw-font-xxxs-11, 11px/16px sans-serif);
}
[data-region="task-flow"] [data-flow-empty] {
  padding: 12px 0; color: var(--dsw-alias-label-tertiary, inherit);
  font: var(--dsw-font-xxs-12, 12px/18px sans-serif);
}
```

- 旧 `[data-flow-legend]` 的 `position:absolute; left:8px; bottom:8px; z-index:2; padding:4px 8px; border:1px solid; border-radius` 全部删除，改上面的正常流样式。
- 旧 `[data-flow-canvas]` 的 `height:600px; min-height`、`cursor:grab`、`touch-action:none`、`[data-resetting]` transition、`[data-dragging]` cursor 全部删除；`[data-flow-viewport]` 的 `position:absolute; top:0; left:0; transform: translate3d(...)` 删除。
- `[data-legend-line="solid"]` 的色由 `business-primary` 改 `success-primary`；`dashed` 仍 `label-secondary`。图例文字「实线 = 上一阶段全部完成」「虚线 = 上一阶段未全部完成」。

---

## 10. 实现要点与验收清单

### 10.1 v2（`src/client/viewmodel.ts`）

类型与函数签名（可增不可改名除非注明）：

```ts
export const FLOW_MIN_WIDTH = 240
export const FLOW_CARD_MIN_WIDTH = 240
export const FLOW_CARD_GAP = 6
export const FLOW_CARD_HEIGHT = 56
export const FLOW_STAGE_HEAD_HEIGHT = 36
export const FLOW_STAGE_HEAD_GAP = 8
export const FLOW_STAGE_GAP = 28
export const FLOW_CONNECTOR_INSET = 4
export const FLOW_ARROW_SIZE = 8
export const FLOW_BADGE_MIN_WIDTH = 26
export const FLOW_BADGE_HEIGHT = 18
export const FLOW_STAGE_ICON_SIZE = 16
export const FLOW_CARD_BAR_WIDTH = 3
export type FlowIconKind = 'doc' | 'design' | 'code' | 'check' | 'review' | 'generic'

export interface FlowCardView {
  node: FlowNodeView
  cell: FlowNodeCellView              // 含新增 statusIcon
  stageKey: string; stageIndex: number
  row: number; col: number             // 阶段内网格坐标（0 起）
  x: number; y: number; width: number; height: number   // 绝对坐标（视口内）
  upstream: string[]; upstreamPending: number
}
export interface FlowStageView {
  key: string; index: number; displayIndex: string    // '01'…
  roleId?: string; name: string; icon: FlowIconKind
  count: number; allDone: boolean
  x: number; y: number; width: number; height: number // 阶段块绝对矩形
  headWidth: number; headHeight: number                // 36
  cols: number; rows: number
  nodes: FlowCardView[]               // 显示顺序（row-major）
}
export interface FlowStageLinkView {
  key: string                          // `${from.key}->${to.key}`
  fromIndex: number; toIndex: number
  d: string; upstreamDone: boolean
}
export interface FlowLayout {
  width: number; height: number
  nodes: FlowCardView[]                // 阶段→显示顺序展平（DOM/Tab 顺序）
  stages: FlowStageView[]
  stageLinks: FlowStageLinkView[]
}
export function flowStageIconOf(roleId: string | undefined, stageKey: string): FlowIconKind
export function flowLayoutOf(flow: FlowView, width: number): FlowLayout
```

- 步骤：① 建 `byId`、`upstreamOf`（按 `flow.edges` 顺序）；② 分组（key/首次出现）；③ 每组排序（§4.2）；④ 逐阶段按 §4 公式算 `cols/rows/y_i/H_i/cards`；⑤ 生成 `stageLinks`（§4.3）；⑥ 空计划早退；⑦ 不修改输入；不使用 `Date`/`Math.random`/window。
- `flowNodeViewOf` 增加 `statusIcon: statusBadge(node.status).icon`；`FlowNodeCellView` 加字段。`statusBadge` 仍唯一状态文案来源。
- 保留 `flowRoleNameOf`、`flowStartOf`、`flowEndOf`（`endAt` 回退：无/无效且 ms 有值 → `startAt+ms`，否则 `startAt`）；`FLOW_PADDING`、`FLOW_ROLE_FALLBACK`。
- 删除旧时间轴/泳道/路由/backlog/tick 类型与函数及旧常量（§2.1 列表）；`FlowLaneView`、`FlowAxisView`、`FlowBacklogView`、`FlowTickView`、`FlowGapView`、`FlowTimeSegment`、`FlowLayoutNode`、`FlowLayoutEdge`、`FlowPlacement` 等一并删除。
- `FlowLayout` 不再有 `edges/axis/ticks/backlog/lanes` 字段。

**v2 单测**（新建 `test/r75-vertical-flow-layout.test.ts`；不依赖 DOM）：
1. 分组：首次出现顺序、key 合并（同 roleId 不同名、同名不同 roleId）、无角色单阶段名「角色未记录」、`count/allDone/displayIndex`、图标查表（已知 roleId 与未知回退）。
2. 排序：已计时按 `startAt` 升序、同 start 按 end、再按计划序；无 `startAt` 全排在后且保持计划序；部分无时间；空计划。
3. 几何：W=240/296/509/510/760/1000 的 `cols/cardW/W`；`counts=[1,3,2]` 与 `[1,1,3,1,1]` 的 H/y/总高；各卡片绝对坐标与阶段内 `row/col/x/y`；无重叠；`layout.nodes` 展平顺序。
4. 连接线：`stageLinks.length = stages.length-1`；`d` 的 x=`W/2`、yStart/yEnd；`upstreamDone` 在 allDone/done+undone 混合下取值；单阶段为 []。
5. 依赖：`upstream/upstreamPending` 计数与顺序（含跨阶段、`upstreamDone=false`）；自环/悬空边忽略；不影响阶段顺序。
6. 确定性：同输入两次 deepEqual；输入数组与节点对象未被修改（`structuredClone` 比较）。
7. `cell.statusIcon` 与 `statusBadge(node.status).icon` 一致；`done` 为 `✓`。
8. 非有限宽度（`NaN`/`undefined`）→ 按 240 布局。
9. 旧导出清理：源码不再出现 `flowXOfTime` / `FLOW_GAP_WIDTH` / `FLOW_TICK_STEPS_MS` / `FLOW_LANE_HEAD_WIDTH`。

### 10.2 v3（`src/client/views/FlowCanvas.tsx` + `src/client/styles.ts`）

- props 不变（`flow, onSelectTask, members?, onJump?, closedRun?`），三个调用方零改动；`closedRun` 的现有处理保持不变（若现用于阻止跳转，逻辑别动）。
- 删除：`FLOW_PAN_LIMIT`、`FLOW_DRAG_THRESHOLD`、`FLOW_KEY_STEP`、`RESET_MS`、`clampPan`、`edgeEndpointsOf`、`FLOW_DRAG_START…`/pan 状态与 ref、pointer/key 处理器、`data-canvas-reset` 按钮、`hoverNodeId`/`data-edge-focus`、`data-dragging`/`data-resetting`、`translate3d` 内联 style；保留 `markerId` 生成与 marker 定义（改两色）与 `memberJumpOf` 逻辑。
- 宽度量测（§4.4）：`canvasRef`、`const [width, setWidth] = React.useState(0)`、`useLayoutEffect` + `ResizeObserver`，effect 依赖 `[empty]`；`const layout = React.useMemo(() => flowLayoutOf(flow, width > 0 ? width : 296), [flow, width])`；空计划提前返回空态分支（`[data-flow-empty]` 新文案）。`FLOW_DEFAULT_WIDTH = 296` 定义在组件文件。
- 渲染（§3/§4）：viewport `style={{ width: layout.width, height: layout.height }}`；SVG 置 `width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`}`；先 `defs` 两 marker（done/undone）再遍历 `layout.stageLinks` 画 path；然后 `layout.stages.map(stage => wrapper)`；wrapper 内 header + `stage.nodes.map(card => button)`。所有绝对定位坐标用 `style`。`aria-label` 字符串：canvas `阶段流程，共 ${stages.length} 个阶段、${nodes.length} 个任务，自上而下${stageLinks.length ? '；实线箭头表示上一阶段全部完成，虚线表示未全部完成' : ''}`；`section` 的 aria-label 改「阶段流程」。
- 卡片内容见 §3.2；`titleText = [jump.title, depSummary].filter(Boolean).join('；')`，`labelText = jump.label + (depSummary ? `，上游 ${N} 项，${pending} 项未完成` : '')`（不重复 `jump.title` 中已有的 id 列表；具体拼接以实现为准，但两条都要含上游信息）。
- 焦点恢复：`focusedNodeIdRef`（onFocus 记录）；`useEffect` 监听 `layout.nodes`：若 ref 非空且 `layout.nodes.every(c => c.node.id !== ref.current)` → `canvasRef.current?.focus()` 并清空 ref。
- 图例：仅 `layout.stageLinks.length > 0` 时渲染在 `[data-flow-canvas]` 之后；`solid`/`dashed` 两段 + 新文案；`title` 同语义。
- 样式：按 §9 的 CSS；删除所有旧 lane/axis/tick/gap/backlog/edge/pan/reset 规则；更新胶囊 `max-width:76px`、`gap:2px`、`margin-left:auto`；旧 `[data-flow-node-role]` 绝对行规则删除；star状 `data-flow-status-icon` 无独立颜色（继承胶囊文字色）。
- 测试更新（同一提交）：`test/r16-flow-canvas.test.ts`、`test/r16-styles.test.ts`、`test/r19-flow-height.test.ts`、`test/r70-flow-timeline.test.ts`、`test/r71-flow-timeline-fix.test.ts`、`test/r52-flow-clarity.test.ts`、`test/r54-library-drawer-jump.test.ts`、`test/r33-jump-to-member.test.ts`、`test/client-ui.test.ts` 中旧钩子/旧文案/旧平移复位断言改为新契约；`r70/r71` 的时间轴测试文件整体替换为「新形态保留项」断言（§6.1 可验证列）。不要只删测试。

**v3 验收清单（必须逐项跑/看）**
1. `pnpm typecheck` 退出 0；`node --test test/<改过的测试文件>` 定向通过；收尾 `pnpm test` 全绿（仅真机可选钩子可 skip）。
2. `src/client/viewmodel.ts` / `FlowCanvas.tsx` / `styles.ts` 源码：§8.3 删除钩子 0 命中；`data-font-size` 式 `font-size: var(` 在 flow 段 0 命中；新钩子在 TSX 与 CSS 同时存在（`r62-ui-hygiene`）。
3. 320px 宽：走 `Layout` 单测/静态检查——单列（cols=1）、卡片宽 272、阶段头 36、卡高 56、无横向滚动（W≥240）、文字省略号 + `title` 存在、状态胶囊含图标+文字、`↗` 在可跳时可见。
4. 键盘：Tab 顺序 = 阶段顺序 → 阶段内 row-major 卡片；Enter/Space 触发点击；focus-visible 有 2px 描边；轮询删掉当前聚焦卡后焦点在 `[data-flow-canvas]` 而非 `document.body`。
5. 主路径真机/无头浏览器：HistoryTab、TasksTab、Library 抽屉三处各看一遍（或在宿主隔离 profile 跑）：有数据渲染阶段/卡/箭头；点击可跳成员打开成员会话；不可跳时选中任务；空计划见新空态文案；加载/失败仍是父级文案；`[data-flow-legend]` 在 1 阶段时不出现、≥2 阶段出现。
6. 对比度：在真机 `getComputedStyle` 取 §2.4 配对实测并记录；不达标按退路修正。**v1 未做实测，不得写「已通过」**。
7. 回执写清：「改了哪个挂载面（HistoryTab / TasksTab / Library 抽屉共用的 FlowCanvas）+ 实际看到什么 + 哪项未验」。

### 10.3 与旧测试的契约翻转（提醒）

- 旧 `test/r16-flow-canvas.test.ts` 断言 `data-flow-stage(?!-)` 不存在、`data-flow-lane` 存在、无 `data-flow-edge` 时无「边」；新契约正好相反（`data-flow-stage` 存在、lane/edge 不存在），这些断言需重写为新拒绝条件（§8.3）。
- `edgeEndpointsOf` 只被本文件与 `test/r52` 引用；随 §8.3/§10.2 删除后 `test/r52` 相应删除该断言。
- `test/r71-flow-timeline-fix.test.ts` 的 tick/gap/`flowXOfTime`/`edgeEndpoints` 断言全部作废，改为 §6.1 的「保留项」与 §10.1 的排序/依赖/连接线断言。

---

## 11. 风险与未验证项（v1 如实记录）

- **未做浏览器实测**：本设计只基于源码与既有测试；§2.4 对比度、320px 真实渲染、`ResizeObserver` 首帧、焦点恢复均需 v3 在宿主隔离 profile 实测后回填证据。
- **风险 1**：`W < 240` 时画布横向滚动；父级滚动容器若设 `overflow:hidden` 不影响画布自身 `overflow-x:auto`，但触摸板横滚体验需真机确认。
- **风险 2**：极长角色名（自定义角色 30+ 字）在标题行被压到 45% 省略；完整角色名在 `title` 与阶段头可读（阶段头名也有 45% 限制？不——阶段头只和序号/图标/数量分宽，名字 flex:1 可占剩余，长名仍省略，`title` 可读）。
- **风险 3**：`statusText` 过长（自定义标签？状态文案固定 13 态，最长「等待写域」4 字）在 `max-width:76px` 内不溢出；若宿主改长文案则胶囊省略 — 现有 `title` 无，v3 可补 `title={cell.statusText}`（低成本建议一并加，不改变本设计）。
- **风险 4**：旧 `test/r54-library-drawer-jump`、`r33-jump-to-member`、`r52-flow-clarity` 若含旧行位置/`data-flow-node-role` 第三行断言，需在 v3 按 §3.2 同步；本设计不修改任何测试。
- **范围外**：不改 `buildFlow`、`memberJumpOf`、`detailView.flow` 装配、三个调用方组件、父级加载/失败文案；不新增角色图标资源文件；不做虚拟化；不做卡片展开；不做阶段折叠。
