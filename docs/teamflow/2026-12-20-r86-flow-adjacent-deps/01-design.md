# r86 设计：流程图只画相邻层箭头 + 任务编号 + 依赖标签

- 状态：**定稿**（d1 / UI·UX 设计师）
- 日期：2026-12-20
- 基线：`docs/teamflow/2026-12-18-r84-flow-dag-roles/01-design.md`（r84 定稿，本文件只写 r86 的增量；冲突处以本文件为准）
- 代码现状：`src/client/viewmodel.ts`（常量 :2877-2930、`FlowCardView` :3049、`FlowStageLinkKind` :3114、`flowLayoutOf` :3314、箭头归并 :3642-3684、路由 :3686-3717）、`src/client/views/FlowCanvas.tsx`（空态 :330-339、图例/aria :344-355、箭头 :398-451、层/容器头 :452-519、卡片 :520-653、图例 :660-680）、`src/client/styles.ts`（卡片 :2418-2617）。行号基于 r84+r85 合并后的工作树，实现时以符号名定位。
- 挂载面契约不变：`HistoryTab` / `TasksTab` / `LibraryPage` 仍只传 `flow` + `onSelectTask`（+ 既有可选 jump 回调）；`FlowView` / `FlowLayout` / `FlowNodeView` / `FlowEdgeView`（`src/shared/types.ts:879-905`）零改动；`src/host/**` 零改动。

## 0. 结论（先看这 8 条）

1. **箭头只画相邻层**：只有 `toStage.level === fromStage.level + 1` 的有效依赖边才进入 `stageLinks`；跨层（`toLevel > fromLevel+1`）与同层（`toLevel === fromLevel`，环/被阻塞节点的边）**不画线**。删除 `span` / `same` 两种 `kind`、对应两段路由代码与仅它们使用的导出常量 `FLOW_PAD_ROUTE_X`。
2. 卡片由两行变三行：**标题行**（新增可见任务编号 chip，`node.id`，如 `g3`）→ **依赖行**（新增：`↑N` 徽标 + `依赖 g1、g2`；无依赖时只写 `无依赖`）→ **元信息行**（时长、状态胶囊、`↗`，删除原来的 `↑N`）。
3. 依赖标签列出**全部有效上游 id**（`flow.edges` 首现顺序、按 id 去重、含跨层/同层上游），不截断数据；超宽只做单行 CSS 省略，完整文本在 `title` 与卡片 `aria-label`。
4. 卡片高度 `FLOW_CARD_HEIGHT` 56 → **76**，行距步长 `FLOW_CARD_ROW_STEP` 68 → **88**；容器高 = `38 + 88×rows`，层高 = `26 + 最高容器高`，整图高 = `24 + Σ层高 + 28×(层数−1)`。宽度与列几何不变。
5. `pending` 沿用既有表达：`↑N` 徽标带 `data-pending`，pending>0 时 `color: var(--dsw-alias-state-warn-primary, currentColor)`，`title` 写「N 项未完成」。口径收紧为「按上游任务数」：`upstream` 去重、`upstreamPending` 计「任一有效入边 `upstreamDone===false` 的唯一上游任务数」。
6. 便携测试只跑 3 个新文件；全量门禁由实现方收尾时跑一次（本设计只负责规格与验收文本命令）。
7. 图例与画布 aria 增加一句「箭头只连相邻层；跨层与同层依赖看卡片『依赖 …』」，仅当该图存在任意有效上游时出现；实线/虚线两段仍只在 `stageLinks.length>0` 时出现。
8. 320px：布局宽仍为 `24 + 258K + 28(K−1)`（K=3 → 854），画布 `overflow:hidden` + 拖拽平移；卡片最小 240 宽，三行文字全部单行省略、不撑高。

## 1. 信息层级与区域职责

| 区域 | 只回答一个问题 | 内容（自上而下/自左而右） | 明确不放 |
|---|---|---|---|
| 画布外壳 + 图例 | 这些形状怎么读？ | 图例（层级 / 容器 / 相邻层箭头 / 线型）；aria 给出总览 | 任务细节、状态统计 |
| 层头 | 这是第几层？ | `第 N 层` | 任务数（aria 里有，可见文字不重复） |
| 容器头 | 这一层里是哪个角色的一组任务？ | 角色图标（aria-hidden）+ 角色名 + `×N`（N>1） | 依赖、状态 |
| 任务卡·标题行 | 这是谁、在做什么？ | **任务编号 chip** + 角色名 + `·` + 任务标题（截断） | 状态、时长、依赖 |
| 任务卡·依赖行 | 它等谁、等的人齐了吗？ | `↑N`（有上游时）+ `依赖 g1、g2`；无上游时 `无依赖` | 状态胶囊、时长 |
| 任务卡·元信息行 | 它自己跑得怎样？ | 时长（截断）+ 状态胶囊（色点+图标+文字）+ `↗` | 依赖 id、编号 |
| 箭头 | 相邻两层的角色容器之间有没有流转？ | 一条 `<path>`：同列垂直实线/虚线，异列在层缝中线折一次 | 跨层/同层依赖线 |
| 卡片 `title` / `aria-label` | 完整信息（供悬停与读屏） | 既有 title/label + 完整依赖句子 | 不引入第二处可见文案 |

- 去重规则：任务编号只在标题行出现一次；依赖 id 列表只在依赖行出现一次（`title`/`aria-label` 是同一信息的无障碍镜像，不算可见第二处）；`pending` 数只在 `↑N` 的文字 + `title`/aria 镜像；自身状态只在状态胶囊；时长只在 meta。
- 主次三层：编号 = 11px/500 描边 chip（低饱和，可辨但不抢标题）；任务标题 = 13px/500 `label-primary`；依赖标签 = 11px/400 `label-secondary`；`↑N` = 11px/500（pending 时 warn 色）；时长 = 12px/400 `label-secondary`（**r86 同时删除 r84 遗留的「非 running 时长用 tertiary」例外规则**：时长是信息字，必须留在 AA 级 secondary）。**不再新增说明文字来解释重点。**

## 2. 数据口径：有效上游、依赖标签、pending

### 2.1 有效边与 `upstream`（`flowLayoutOf` 第 2 步改造）

- 有效边集合 `validEdges` **不变**：`flow.edges` 为数组；`from`/`to` 都是已存在的任务 id；`from !== to`；同一 `(from,to)` 只留首现；保持 `flow.edges` 原始顺序（层级 Kahn 最长路、列归属、容器主父全部沿用 r84，不改）。
- `upstreamOf(nodeId)` 改为：按 `flow.edges` 首现顺序遍历有效边，`edge.to === nodeId` 时取 `edge.from`，**同一 `from` 只收一次**。跨层边、同层（环）边**照样计入**（它们只是不画箭头，不是不存在）。
- 顺序 = `flow.edges` 首现顺序（不是层级序、不是字母序、不是 `upstreamDone` 序）。
- 例：`edges = [T3→T8, T4→T8, T1→T8]` → `T8.upstream = ['T3','T4','T1']`；`[A→B, A→B]` → `B.upstream = ['A']`；自环 `B→B`、指向不存在节点的边在 `validEdges` 阶段已被丢弃，不出现。

### 2.2 `upstreamPending`（口径变化）

- `upstreamPending = upstream.filter(id => 该 id→本任务 的任一有效边 upstreamDone === false).length`。
- `upstreamDone` 缺省/`undefined`/`true` = 已完成；只有严格 `false` 算未完成（沿用 r84）。
- 同一上游有重复边时：任一条 `false` 即算未完成（保守口径，不因另一条 `true` 被抵消）。例：`A→B(true), A→B(false)` → `B.upstream=['A']`，`B.upstreamPending=1`。
- 与 r84 的差别（有意）：r84 的 `upstream` 是 raw 边列表（可重复）、`upstreamPending` 是 raw 边计数；r86 改为「任务 id 去重 + 未完成任务数」，因为依赖行现在把 id 逐个列出来，`↑N`/「N 项未完成」必须与读到的 id 数一致。
- `FlowCardView` 字段最终形态（`node/cell/stageKey/stageIndex/row/col/x/y/width/height` 既有字段不变）：

| 字段 | 类型 | 取值/来源 |
|---|---|---|
| `upstream` | `string[]` | 2.1（去重、原序、含跨层/同层） |
| `upstreamPending` | `number` | 2.2（0..upstream.length） |
| `codeText` | `string` | `node.id.trim()==='' ? '（无编号）' : node.id`；可见编号文本 |
| `codeTitle` | `string` | `node.id.trim()==='' ? '该任务没有编号' : node.id`；编号 chip 的 `title` |
| `dependencyText` | `string` | 有上游 `依赖 g1、g2`；无上游 `无依赖`（依赖行可见文本） |
| `dependencyTitle` | `string` | 有上游 `依赖 g1、g2（共 2 项，1 项未完成）` / `…（共 2 项，均已完成）`；无上游 `无依赖`（依赖行 `title`、卡片 `aria-label` 后缀） |
| `dependencySummary` | `string` | 有上游 `依赖 g1、g2（1 项未完成）` / `依赖 g1、g2（均已完成）`；无上游 `无依赖`（卡片 `title` 后缀） |
| `depBadgeTitle` | `string` | 有上游 `上游：g1、g2（1 项未完成）` / `上游：g1、g2（均已完成）`；无上游 `无依赖`（`↑N` 徽标 `title`，沿用旧文案结构） |

- 纯函数（与 `FlowCardView` 同处导出，输入即上表口径，便于测试与复用）：
  - `flowCodeTextOf(id: string): string` → 上表 `codeText`
  - `flowCodeTitleOf(id: string): string` → 上表 `codeTitle`
  - `flowDependencyTextOf(ids: readonly string[]): string`
  - `flowDependencyTitleOf(ids: readonly string[], pending: number): string`
  - `flowDependencySummaryOf(ids: readonly string[], pending: number): string`
  - `flowDepBadgeTitleOf(ids: readonly string[], pending: number): string`
- 文案**逐字**：分隔符 `、`（U+3001，无空格）；`依赖` 与首个 id 之间恰好 1 个半角空格；括号是全角 `（）`；计数 `共 N 项` 只在 `dependencyTitle`；`dependencySummary` 不写「共 N 项」（id 列表自身可见数量）。
- 数据层**绝不截断** id 列表（不得 `slice`、不得只留首尾）；截断只发生在 CSS 的单行省略。

### 2.3 无依赖 / 单依赖 / 多依赖 / 长列表的显示规则

| 情形 | 依赖行 DOM | 可见文本 | `title` / aria |
|---|---|---|---|
| 无依赖（`upstream=[]`） | 仅 `span[data-flow-deps]`，无 `[data-flow-dep]` 徽标 | `无依赖` | `card.dependencyTitle='无依赖'`、`card.dependencySummary='无依赖'`；卡片 aria/title 后缀也是「无依赖」 |
| 1 个上游 | `[data-flow-dep]↑1` + `[data-flow-deps]依赖 g1` | `↑1 依赖 g1`（两元素 4px 间隔） | `依赖 g1（共 1 项，均已完成）` 等 |
| 多个上游 | 同上，`↑N` + 全部 id 原序 | `↑2 依赖 g1、g2` | `dependencyTitle` 带 `共 N 项`；`dependencySummary` 不带 |
| 长列表（超出内容宽） | 同一 DOM，不增加行数 | 单行，尾部 `…`（`text-overflow: ellipsis`）；`↑N` 徽标不被省略 | `[data-flow-deps]` 的 `title = dependencyTitle`；卡片 `title`/`aria-label` 含完整 id 列表；鼠标悬停与读屏均可取全 |
| 极长单个 id（> 内容宽） | 同上 | 只显示前缀 + `…` | 同上 |
| `upstreamPending>0` | `[data-flow-dep]` 加 `data-pending="{N>0 的数字}"`，文本仍是 `↑{upstream.length}`（不是未完成数） | 徽标 warn 色；依赖标签仍 `label-secondary` | 徽标 `title = depBadgeTitle`（「N 项未完成」）；卡片 aria 带「N 项未完成」 |
| `upstreamPending===0` 且有上游 | `data-pending="0"` | 徽标 `label-secondary` | `title`「均已完成」 |

## 3. 连接线：只画相邻层（`toLevel === fromLevel + 1`）

### 3.1 类型与产出

- `export type FlowStageLinkKind = 'straight' | 'down'`（删除 `'span'`、`'same'`）。
- 归并循环（替换 `flowLayoutOf` 第 10 步，现 :3642-3684）：
  1. 按 `validEdges` 首现顺序取 `edge`，解析 `fromStage = stageByTask.get(edge.from)`、`toStage = stageByTask.get(edge.to)`（任一缺失跳过，防御保留）。
  2. **`if (toStage.level !== fromStage.level + 1) continue`**（新增，唯一的相邻层门）。跨层边（0→2、0→3…）、同层边（环/被阻塞节点，`toLevel === fromLevel`）都在这里丢弃。
  3. 既有 `if (fromStage.key === toStage.key) continue` **删除**：容器 key 含 `level`（`stage:${level}:${col}:${roleKey}`），相邻层不可能同容器，该判断是死代码。
  4. `pairKey = `${fromStage.key}->${toStage.key}``；首见建条 `{ key: pairKey, kind, fromStage: fromStage.key, toStage: toStage.key, fromTask: edge.from, toTask: edge.to, edges: [edgeKey], fromIndex: fromStage.index, toIndex: toStage.index, fromLevel: fromStage.level, toLevel: toStage.level, fromCol: fromStage.col, toCol: toStage.col, upstreamDone: edge.upstreamDone !== false, d }`；再遇同 pair 只 `edges.push(edgeKey)` 且 `upstreamDone = upstreamDone && edge.upstreamDone !== false`。
  5. `kind = toStage.col === fromStage.col ? 'straight' : 'down'`（只有两种）。
- `kind`、`d` 在归并循环内最后计算一次（完成 `upstreamDone` 汇总后，`d` 不依赖它，顺序无所谓）。

### 3.2 路由（删除 span/same 分支后只剩两段）

- 记号：`W = layout.width`；`s = fromStage` 对象、`t = toStage` 对象（`x/y/width/height` 见 §4）；`sx = round2(s.x + s.width / 2)`、`tx = round2(t.x + t.width / 2)`、`sBottom = s.y + s.height`、`tTop = t.y`。
- `straight`（同列）：`` `M ${sx} ${sBottom} L ${tx} ${tTop}` ``（同列时 `sx===tx`）。
- `down`（不同列）：
  - `yc = round2(tierYs[fromLevel] + tierHeights[fromLevel] + FLOW_ROUTE_INSET)`，即**源层容器底 + 14**，正好落在源层与下一层之间 28px 空带的中线（下一层从 `tierYs[fromLevel]+tierHeights[fromLevel]+28` 开始，其容器顶 = `+26`）。
  - `` `M ${sx} ${sBottom} V ${yc} H ${tx} V ${tTop}` ``。
- **删除**（当前 :3686-3717）：`span` 段的列间隙/侧边走廊 `gx`（`toCol>0 ? colX(toCol)-14 : (K>1 ? colX(0)+colW+14 : layout.width-6)`）与 `FLOW_PAD_ROUTE_X` 内缩；`same` 段的 `yA = tierYs[fromLevel]===12 ? 6 : tierYs[fromLevel]-14` 顶部/层间走廊。
- `FLOW_PAD_ROUTE_X`：连同 :2917 的定义一起删（grep 全仓只此 3 处、无测试引用）。`FLOW_ROUTE_INSET=14`、`FLOW_COL_GAP=28`、`FLOW_TIER_GAP=28` 仍被 `down` 与列几何使用，保留；`K`、`colX`、`layoutWidth` 仍被列宽/列 x 计算使用，保留。
- 箭头 SVG：`marker`、`stroke-dasharray` 逻辑不变（`data-upstream-done` 决定 done/undone 线型）；`data-flow-link-kind` 现在只会出现 `straight` / `down`。

### 3.3 不变量（测试锁定）

- 每条 `stageLinks[i]` 满足 `toLevel === fromLevel + 1`、`fromStage !== toStage`、`toIndex > fromIndex`（全局顺延的容器 index 在相邻层必然更大）。
- `stageLinks` 顺序 =「有效边首现顺序」里各容器对首次出现顺序；每 pair 恰一条 path。
- 卡片依赖数据口径与箭头互相独立：跨层/同层上游只出现在 `upstream`（及依赖行、`↑N`、pending），不产生 path；相邻层上游两者都有。

## 4. 精确几何

### 4.1 常量（`src/client/viewmodel.ts` 导出）

| 常量 | 值 | 变化 | 说明 |
|---|---:|---|---|
| `FLOW_CARD_HEIGHT` | **76** | 56 → 76 | 卡片 border-box 高；三行内容 58 + 上下内边距 16 + 上下边框 2 |
| `FLOW_CARD_ROW_STEP` | **88** | 68 → 88 | `= FLOW_CARD_HEIGHT + FLOW_CARD_ROW_GAP`（76+12） |
| `FLOW_CARD_ROW_GAP` | 12 | 不变 | 同容器两行卡片间距 |
| `FLOW_STAGE_BORDER` | 1 | 不变 | |
| `FLOW_STAGE_HEAD_HEIGHT` | 32 | 不变 | |
| `FLOW_STAGE_HEAD_GAP` | 8 | 不变 | |
| `FLOW_STAGE_PAD_BOTTOM` | 8 | 不变 | |
| `FLOW_LEVEL_HEAD_HEIGHT` | 20 | 不变 | `FLOW_TIER_LEAD=26` = 20+6 |
| `FLOW_TIER_GAP` / `FLOW_COL_GAP` | 28 / 28 | 不变 | |
| `FLOW_ROUTE_INSET` | 14 | 不变 | `down` 折线落在层缝中线 |
| `FLOW_PAD_ROUTE_X` | — | **删除** | 仅 span/same 使用，删除后成死代码 |
| 其余（`FLOW_PADDING=12`、`FLOW_MIN_WIDTH=240`、`FLOW_CARD_MIN_WIDTH=240`、`FLOW_CARD_GAP=6`、`FLOW_STAGE_PAD_X=8`、`FLOW_CONTAINER_MIN_WIDTH=258`、`FLOW_CONTAINER_TWO_COL_MIN=504`、`FLOW_ARROW_SIZE=8`、`FLOW_BADGE_MIN_WIDTH=26`、`FLOW_BADGE_HEIGHT=18`、`FLOW_STAGE_ICON_SIZE=16`、`FLOW_CARD_BAR_WIDTH=3`、`FLOW_ROLE_FALLBACK='角色未记录'`、`FLOW_DRAG_THRESHOLD=4`、`FLOW_KEY_STEP=24`） | 不变 | — | — |

不新增其他布局常量；所有 76/88 必须从这两个常量推导（或公式推导），不得在组件里写死卡片高。

### 4.2 推导公式（r84 中写死 56/68 的位置全部换成常量，数值随上表变化）

- 容器高：`stage.height = 2×FLOW_STAGE_BORDER + FLOW_STAGE_HEAD_HEIGHT + FLOW_STAGE_HEAD_GAP + rows×FLOW_CARD_HEIGHT + (rows−1)×FLOW_CARD_ROW_GAP + FLOW_STAGE_PAD_BOTTOM` = **`38 + 88×rows`**（原 `38 + 68×rows`）。
- 层高：`tier.height = FLOW_TIER_LEAD + max(stage.height)` = `26 + maxH`（形式不变）。
- 层顶：`tierYs[0]=12`、`tierYs[l]=tierYs[l−1]+tierHeights[l−1]+28`（不变）。
- 容器顶：`stage.y = tierYs[level] + 26`（不变）；卡片：`x = round2(stage.x + 9 + col×(cardW+6))`、`y = round2(stage.y + 41 + row×FLOW_CARD_ROW_STEP)` = `stage.y + 41 + 88×row`、`width = cardW`、`height = FLOW_CARD_HEIGHT = 76`（不变的是公式形状，变的是步长）。
- 整图高：`layout.height = 24 + Σ tierHeights + 28×(tierCount−1)` = `tierYs[last] + tierHeights[last] + 12`（形式不变）。
- 宽 / 列 / 卡片宽：**完全不变**。`W=max(240, floor(width))`、`C=W−24`、`K=`最大列+1、`minTotal=K×258+(K−1)×28`、放得下 `colW=round2((C−(K−1)×28)/K)` 且 `layout.width=W`，否则 `colW=258`、`layout.width=24+258K+28(K−1)`、`colX(j)=round2(12+j×(colWExact+28))`；容器内 `cols = n≥2 && colW≥504 ? 2 : 1`、`rows=ceil(n/cols)`、单列 `cardW=round2(colW−18)`、双列 `cardW=round2((colW−24)/2)`。
- 箭头 `sx/tx` 用容器中心（不是卡片中心）：`sx=round2(stage.x+stage.width/2)`；`down` 的 `yc = tierYs[fromLevel]+tierHeights[fromLevel]+14`。

### 4.3 黄金夹具 `F`（沿用 r84 夹具：14 任务、5 角色、10 条相邻层边，全部真实；@1600 与 @320 两组）

F 节点：角色 a=`角色1`（T1,T2）、b=`角色2`（T3,T4,T5）、c=`角色3`（T6,T7,T8）、a=`角色1`（T9,T10）、d=`角色4`（T11,T12）、e=`角色5`（T13,T14），计划顺序 T1..T14；边：T1→T6、T2→T7、T3→T8、T4→T8、T6→T9、T7→T10、T8→T11、T8→T12、T8→T13、T8→T14，全部 `upstreamDone: true`。层级 A=0 / B=1 / C=2。

**@1600**：`layout.width=1600`、`layout.height=624`、W=1600、C=1576、K=3、colWExact=506.67、`colX = [12, 546.67, 1081.33]`。

| 层 l | tier y | tier h | 容器（stage x / y / h / cols×rows） |
|---:|---:|---:|---|
| 0 | 12 | 240 | a0 12/38/126/2×1（T1,T2） · b0 546.67/38/214/2×2（T3,T4,T5） |
| 1 | 280 | 152 | c0 12/306/126/2×1（T6,T7） · c1 546.67/306/126/1×1（T8） |
| 2 | 460 | 152 | a2 12/486/126/2×1（T9,T10） · d2 546.67/486/126/2×1（T11,T12） · e2 1081.33/486/126/2×1（T13,T14） |

| 卡片 | x | y | w | h | 卡片 | x | y | w | h |
|---|---:|---:|---:|---:|---|---:|---:|---:|---:|
| T1 | 21 | 79 | 241.34 | 76 | T8 | 555.67 | 347 | 488.67 | 76 |
| T2 | 268.34 | 79 | 241.34 | 76 | T9 | 21 | 527 | 241.34 | 76 |
| T3 | 555.67 | 79 | 241.34 | 76 | T10 | 268.34 | 527 | 241.34 | 76 |
| T4 | 803.01 | 79 | 241.34 | 76 | T11 | 555.67 | 527 | 241.34 | 76 |
| T5 | 555.67 | 167 | 241.34 | 76 | T12 | 803.01 | 527 | 241.34 | 76 |
| T6 | 21 | 347 | 241.34 | 76 | T13 | 1090.33 | 527 | 241.34 | 76 |
| T7 | 268.34 | 347 | 241.34 | 76 | T14 | 1337.67 | 527 | 241.34 | 76 |

**@320**：`layout.width=854`、`layout.height=888`、W=320、C=296、K=3、colW=258、`colX = [12, 298, 584]`、全部容器 `cols=1`、`cardW=240`。

| 层 l | tier y | tier h | 容器（stage x / y / h / rows） |
|---:|---:|---:|---|
| 0 | 12 | 328 | a0 12/38/214/2（T1,T2） · b0 298/38/302/3（T3,T4,T5） |
| 1 | 368 | 240 | c0 12/394/214/2（T6,T7） · c1 298/394/126/1（T8） |
| 2 | 636 | 240 | a2 12/662/214/2（T9,T10） · d2 298/662/214/2（T11,T12） · e2 584/662/214/2（T13,T14） |

| 卡片 | x | y | 卡片 | x | y | 卡片 | x | y |
|---|---:|---:|---|---:|---:|---|---:|---:|
| T1 | 21 | 79 | T6 | 21 | 435 | T11 | 307 | 703 |
| T2 | 21 | 167 | T7 | 21 | 523 | T12 | 307 | 791 |
| T3 | 307 | 79 | T8 | 307 | 435 | T13 | 593 | 703 |
| T4 | 307 | 167 | T9 | 21 | 703 | T14 | 593 | 791 |
| T5 | 307 | 255 | T10 | 21 | 791 | | | |

@320 所有卡片宽 `240`、高 `76`。

**F@1600 的 5 条箭头**（顺序即 list 顺序；`upstreamDone=true` → 实线）：

| pair | kind | fromLevel→toLevel | col | `d` |
|---|---|---|---:|---|
| a0→c0 | straight | 0→1 | 0→0 | `M 265.34 164 L 265.34 306` |
| b0→c1 | straight | 0→1 | 1→1 | `M 800.01 252 L 800.01 306` |
| c0→a2 | straight | 1→2 | 0→0 | `M 265.34 432 L 265.34 486` |
| c1→d2 | straight | 1→2 | 1→1 | `M 800.01 432 L 800.01 486` |
| c1→e2 | down | 1→2 | 1→2 | `M 800.01 432 V 446 H 1334.67 V 486` |

**F@320 的 5 条箭头**：

| pair | kind | `d` |
|---|---|---|
| a0→c0 | straight | `M 141 252 L 141 394` |
| b0→c1 | straight | `M 427 340 L 427 394` |
| c0→a2 | straight | `M 141 608 L 141 662` |
| c1→d2 | straight | `M 427 520 L 427 662` |
| c1→e2 | down | `M 427 520 V 622 H 713 V 662` |

（`down` 的 yc：@1600 = 280+152+14 = **446**；@320 = 368+240+14 = **622**。r84 旧值 544/748 高度下的 F 几何全部作废，测试按本节重写。）

### 4.4 平移范围（由新高度直接推出，公式不变）

- `maxX = max(0, layout.width − 视口宽)`、`maxY = max(0, layout.height − 视口高)`（`flowPanMaxOf` 不变；画布 `max-height:480px`）。受影响的值：F@1600 视口 1600×480 → `maxX=0, maxY=144`（旧 64）；F@320 视口 320×480 → `maxX=534, maxY=408`（旧 268）。
- 焦点揭示 `flowRevealPan`（余量 4px）在 F@320 中对 T14（`x=593,y=791,w=241.34,h=76`）从 `{x:0,y:0}` 应得 `{x:534, y:408}`：目标完全可见（左 59、右 300.34 ≤ 320；上 383、下 459 ≤ 480）。
- 其余平移/键盘/复位/拖拽阈值逻辑零改动（见 §6）。

## 5. 320px 窄宽取舍

- `W=320`、`C=296`。K=1 时放得下（296 ≥ 258）：`colW=296`、`cardW=278`、`layout.width=320`，无横向平移；K≥2 放不下 → `colW=258`、`layout.width=24+258K+28(K−1)`（K=2→568、K=3→854），画布 `overflow:hidden`，靠拖拽/方向键/焦点揭示平移查看（不引入原生横向滚动条）。视口比 240 更窄（<240）时 W 夹到 240 照旧，不压缩卡片文字。
- 卡片最小宽 240（F@320 实测）。盒模型：`border-box`、左右边框 1+1、内边距左 14 右 10 → 内容宽 = **214px**（240）；@F@1600 241.34 宽卡片内容宽 215.34。
- 标题行（高 20、gap 4）：`编号 chip ≤48` + 4 + `角色 ≤32%×214=68.48` + 4 + `·`（约 4） + 4 + 标题弹性 `flex:1 1 0; min-width:0`，即标题至少保留约 `81.5px` 再省略；角色 `角色1`（约 39px）时标题可用约 107px。标题永远单行省略（`title=node.title`）。
- 依赖行（高 16、gap 4）：`↑N` 徽标固定不缩（约 16–22px），`[data-flow-deps]` `flex:0 1 auto; min-width:0` 吃掉剩余约 188px，超出即尾部 `…`；**不换行、不增高卡片、不缩字号**。完整文本在 `title` 与 aria。
- 元信息行（高 18、gap 6）：时长改为可收缩省略（`flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap`，`title` 已是 `durationTitleOf` 给的完整时长），状态胶囊（`flex:0 0 auto; max-width:76px`）与 `↗`（flex 0 0 auto，宽 16）**永不被挤出**。
- 行高预算：内容 20+2+16+2+18=58，加内边距 8+8、边框 1+1 = 76，正好等于 `FLOW_CARD_HEIGHT`（`justify-content:flex-start; gap:2px` 下无剩余空间）。
- 命中区：整张卡是 `<button>`（240×76 ≥ 24×24）；编号 chip、依赖标签、`↑N`、`↗`（aria-hidden）都**不是**独立可交互元素，不增加 Tab 停靠点；重点按钮（`复位视图`）仍 ≥ 24 高。
- 文本可读性：11px 小字（编号、依赖行）只用 `label-secondary`（不进 tertiary）；时长也回到 `label-secondary`（删除 non-running tertiary 例外）；320px 下不缩小字号、不改 padding，只做省略。

## 6. 平移、焦点、键盘（只列受影响处）

- 不变：`FLOW_DRAG_THRESHOLD=4`、`FLOW_KEY_STEP=24`、方向键平移、`Home`/`r`/`R` 复位、双击空白复位、复位后焦点回画布、`data-resetting` 180ms、`prefers-reduced-motion` 去除过渡、`onFocus` 聚焦揭示、刷新只重夹 `pan` 不重置、`onClickCapture` 拖动后抑制一次 click、`canPan/aria 后缀` 条件逻辑。
- 唯一变化来源：卡片高 76、容器/层/整图更矮高 ⇒ `flowPanMaxOf` 的 `maxY` 变大（§4.4）；`flowRevealPan` 用 `card.height`（现在来自 `FLOW_CARD_HEIGHT=76`）判断可见与对齐，代码无需改。
- 焦点顺序不变：Tab 顺序 = 层头静态文字（不可聚焦）→ 容器内按 row-major 的卡片 button 顺序；卡片内部无新的可交互子元素。focus-visible 仍 2px `business` 轮廓 + 1px offset。
- 卡片 `aria-label` 变长（含完整依赖 id），读屏能够一次听全；其余 aria 规则见 §7。

## 7. 文案、标题、ARIA、图例、状态矩阵

### 7.1 文案表（可见文本逐字；变量 `{}`）

| 位置 | 条件 | 可见文本 | `title` / `aria-label` |
|---|---|---|---|
| 画布 `[data-flow-canvas]` | 空计划 | — | `role="group"`，`aria-label="依赖流程图，暂无任务"`（不变） |
| 画布 | 非空；`hasDeps = layout.nodes.some(c => c.upstream.length > 0)`、`hasLinks = layout.stageLinks.length > 0` | — | `依赖流程图，共 {R} 层（依赖层级）、{C} 个角色容器、{N} 个任务；每层自上而下，同一层内角色容器从左到右` +（hasDeps）`；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里` +（hasLinks）`；实线箭头表示上游已完成，虚线表示上游未完成` +（canPan）`；可拖动平移，方向键移动，Home 键复位` |
| 层头 / 容器头 | 不变 | 不变 | 不变（沿用 r84 §7.1） |
| 卡片 `title` | 恒有 | — | `{jump.title}；{card.dependencySummary}`，如 `g3 写测试 · 角色 测试 · token 1.2k · 用时 3 分钟；依赖 g1、g2（1 项未完成）`；无依赖时为 `…；无依赖` |
| 卡片 `aria-label` | 恒有 | — | `{jump.label}，{card.dependencyTitle}`，如 `g3：写测试，角色 测试，未开始，token 1.2k，用时 3 分钟，依赖 g1、g2（共 2 项，1 项未完成）`；无依赖 `…，无依赖`。**删除**旧后缀 `，上游 {N} 项，{M} 项未完成` |
| 编号 chip `[data-flow-code]` | 恒有 | `{card.codeText}`（node.id，空白时 `（无编号）`） | `title={card.codeTitle}`（node.id；空白时 `该任务没有编号`）；不单独设 aria-label |
| 角色 `[data-flow-node-role]` | 恒有 | `{cell.roleText}`（r71 角色前缀保留，排在编号后） | `title={cell.roleText}` |
| 分隔符 `[data-flow-sep]` | 恒有 | `·`（**去掉两侧空格**，间距由 gap 4px 给；加 `aria-hidden="true"`） | — |
| 任务标题 `[data-flow-node-title]` | 恒有 | `{cell.taskTitle}`（既有截断规则） | `title={node.title}` |
| 依赖行 `[data-flow-line="deps"]` | 恒有（三行中的第二行） | 见下 | — |
| `↑N` 徽标 `[data-flow-dep]` | 仅 `upstream.length>0` | `↑{upstream.length}` | `data-pending="{card.upstreamPending}"`；`title={card.depBadgeTitle}`（如 `上游：g1、g2（1 项未完成）`）；`aria-hidden="true"`（信息由卡片 aria 承担） |
| 依赖标签 `[data-flow-deps]` | 恒有 | `{card.dependencyText}`：`依赖 g1、g2` / `无依赖` | `title={card.dependencyTitle}`（如 `依赖 g1、g2（共 2 项，1 项未完成）`） |
| 元信息行 `[data-flow-line="meta"]` | 恒有 | 时长、状态胶囊（既有文字+图标+tone）、`↗` | 时长 `title={durationTitleOf}`（不变）；状态 `title={statusText}`（不变）；**不含 `↑N`** |
| 图例片段 | `R>1`：`自上而下 = 依赖层级`；`stages.length>1`：`同层同一角色的任务 = 一个角色容器`；**hasDeps**：`箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」`；`hasLinks`：`实线 = 上游已完成`、`虚线 = 上游未完成` | 按上述顺序以 `；` 相连 | `p[data-flow-legend]` 的 `title` = 片段 `join('；')`；有任意片段才渲染该 `<p>`；新片段带 `data-legend-adjacent="deps"` |
| 空态 `[data-flow-empty]` | `nodes=[]` | `计划里还没有任务，落盘后这里会按依赖层级列出任务`（不变） | `<p>`，无 aria |
| 平移工具条 | 不变 | `拖动平移` / `复位视图` | 不变 |

- 卡片子元素顺序（`data-flow-line="title"` 内）：`编号 chip` → `角色` → `·` → `任务标题`。
- 禁用旧文案（FlowCanvas/viewmodel 流程图区 grep 0）：`上游 {N} 项，{M} 项未完成` 后缀、`↑` 出现在 meta 行内、`'span'`/`'same'` 作为 link kind、`[data-flow-link-kind="span"]`、`[data-flow-link-kind="same"]`、`FLOW_PAD_ROUTE_X`。

### 7.2 状态矩阵（新增/受影响元素；未列元素沿用 r84 §7.2）

| 控件/区域 | 空 | 加载 | 有数据 | 失败 | 禁用 |
|---|---|---|---|---|---|
| 画布整体 | `nodes=[]`：空态 `<p data-flow-empty>`，无层/容器/箭头/图例/工具条（不变） | 不归 FlowCanvas：挂载面（`HistoryTab`/`TasksTab`/`LibraryPage`）既有分支负责，本次不改 | 渲染 §4/§5/§7 | 不归 FlowCanvas（无异步） | 不适用 |
| 任务卡 `<button>` | 不渲染 | — | 三行；点击语义、hover/active/focus 不变 | — | 仅「跳转不可用」：`↗` `visibility:hidden`，卡片仍可通过 `onSelectTask` 点选（不变） |
| 编号 chip | 随卡片不渲染 | — | 显示 `node.id`（例 `g3`）；空白 id → `（无编号）`；过长截断并 `title` 给出完整 id | — | 不适用（非交互、不可聚焦、不拦截点击） |
| 依赖行（无上游） | 卡片本身不渲染 | — | 仅 `无依赖`（secondary，无徽标）；卡片 title/aria 后缀同为 `无依赖`；无 `↑` | — | 不适用 |
| 依赖行（有上游、均完成） | — | — | `↑N`（`data-pending="0"`，secondary）+ `依赖 g1、g2`；title 写 `均已完成` | — | 不适用 |
| 依赖行（有上游、有未完成） | — | — | `↑N` warn 色 + `data-pending="{K>0}"`；label 仍 `依赖 …`；title/aria 写 `K 项未完成` | — | 不适用 |
| 依赖行（长列表） | — | — | 单行尾部 `…`，不换行不增高；`title=dependencyTitle` 给全量；aria 含全量 | — | 不适用 |
| `↑N` 徽标 | 无上游不渲染 | — | 文本 `↑{upstream.length}`（总上游数，**不是**未完成数）；`title=depBadgeTitle`；`aria-hidden` | — | 不适用 |
| 箭头 `<path>` | 空计划无 path | — | 仅相邻层容器对，每对一条；`kind` ∈ `straight`/`down`；实线/虚线由 `upstreamDone` | — | 不适用（不可交互） |
| 图例 | 无任何片段时不渲染 `<p>` | — | 片段按 §7.1 条件与顺序；新句 `data-legend-adjacent`；全部完成/未完成不显示在相邻层句中 | — | 不适用 |

- 视觉可分：禁用（复位按钮 `opacity .5` + `not-allowed` + `disabled` 属性，既有）≠ 失败（无）≠ 加载（无）——本组件不新增异步态；pending 的区分是「warn 色 + `data-pending` + title/aria 文案」三层，不只靠颜色。
- 加载/失败文案与骨架不在此新增，避免复制 owner；挂载面若传部分/空 `flow`，照实渲染传入数据（既有 r84 口径）。

### 7.3 颜色与对比度自查

| 语义 | 元素 | token（保持宿主 token，无新色） | 约束/自查 |
|---|---|---|---|
| 标题/正文 | 任务标题、容器名 | `--dsw-alias-label-primary` on `--dsw-alias-bg-layer-1` | 13px/500 属正文小字 → ≥ 4.5:1 |
| 次级信息 | 角色名、依赖行、`无依赖`、`↑N`（均完成）、时长（**含非 running，r86 移除 tertiary 例外**）、图例、新图例句 | `--dsw-alias-label-secondary`（fallback `inherit`） on `--dsw-alias-bg-layer-1` / `bg-base` | ≥ 4.5:1；11px 的依赖行**不得**用 tertiary |
| 任务编号 | `[data-flow-code]` 文字 | `--dsw-alias-label-secondary, inherit` on `--dsw-alias-bg-layer-2, transparent`；边 `--dsw-alias-border-l1, currentColor` | 11px → ≥ 4.5:1；编号内容本身有文字，不只靠边框色识别 |
| 装饰 | `·` 分隔符、不可用 `↗` 占位 | `--dsw-alias-label-tertiary` | 不承载信息 |
| 警示/pending | `↑N` pending 色、warn 胶囊 | `--dsw-alias-state-warn-primary`（保持 `styles.ts` 现有 `warn` 写法，不改名） | ≥ 4.5:1；另有 `data-pending`、title/aria「N 项未完成」文字 |
| 业务/focus | focus 2px 轮廓、business 胶囊 | `--dsw-alias-state-business-primary` | 对相邻色 ≥ 3:1（不变） |
| 线型 | 实线（done）/虚线（undone） | success-primary / label-secondary | 图形 ≥ 3:1；实虚区别（6 4）不只靠颜色（不变） |

- 自查结论：r86 未新增颜色；正文/编号/依赖小字/时长一律走 `label-primary`/`label-secondary`（r84 已按 WCAG AA 4.5:1 选定的一对 AA 级 token），不引入 tertiary 信息字（并移除 r84 的时长 tertiary 例外）；编号 chip 的文字对 layer-2 底的对比同样由 secondary token 保证。**精确对比度数值需真机取色**（源码不持有宿主最终色值），列入 QA 截图采样项，不在设计中虚报测量值。
- 不新增动效：卡片 hover/active 160ms、复位 180ms 与 `prefers-reduced-motion` 沿用 r84；新增元素没有动画。
- 命中区：整卡 240×76 起（≥24）；chip/label/徽标不响应点击。

## 8. DOM 结构、data 钩子与样式契约

### 8.1 卡片 DOM（`src/client/views/FlowCanvas.tsx`，替换现 :608-650 两行块）

```tsx
<span data-flow-line="title">
  <span data-flow-code title={card.codeTitle}>{card.codeText}</span>
  <span data-flow-node-role title={cell.roleText}>{cell.roleText}</span>
  <span data-flow-sep aria-hidden="true">{'·'}</span>
  <span data-flow-node-title title={node.title}>{cell.taskTitle}</span>
</span>
<span data-flow-line="deps">
  {card.upstream.length > 0 ? (
    <span data-flow-dep data-pending={String(card.upstreamPending)} title={card.depBadgeTitle} aria-hidden="true">
      {`↑${card.upstream.length}`}
    </span>
  ) : null}
  <span data-flow-deps title={card.dependencyTitle}>{card.dependencyText}</span>
</span>
<span data-flow-line="meta">
  <span data-cell="duration" data-duration-state={node.duration.state} title={durationTitleOf(node.duration)}>{cell.durationText}</span>
  <span data-flow-status data-tone={node.tone} title={cell.statusText}>
    <span data-flow-status-icon>{cell.statusIcon}</span>{cell.statusText}
  </span>
  <span data-flow-node-jump aria-hidden="true">{'↗'}</span>
</span>
```

- 卡片 `<button>` 的 `title`/`aria-label` 计算：`title = `${jump.title}；${card.dependencySummary}``；`aria-label = `${jump.label}，${card.dependencyTitle}``（删掉旧 depSummary/labelText 拼装）。
- 新钩子：`[data-flow-code]`（**不复用 r16 旧钩子 `data-flow-node-id`**：`test/r16-flow-canvas.test.ts` 的 forbidden 列表与 `test/r16-styles.test.ts:287` 明确要求流程段没有旧钩子；旧断言原样保留、继续为真；新名 `data-flow-code` 不在 forbidden 列表）、`[data-flow-line="deps"]`、`[data-flow-deps]`、`[data-legend-adjacent]`。保留：`[data-node-id]` 不存在（既有 `data-flow-node` 在按钮上，不改）、`data-flow-dep`、`data-flow-sep`、`data-flow-node-role/title`、`data-flow-line="title"/"meta"`、`data-cell="duration"`、`data-flow-status(-icon)`、`data-flow-node-jump`。
- 图例（作为 `legendParts` 旁路条件）：`hasDeps` 用 `layout.nodes.some(c => c.upstream.length > 0)`；`hasLinkLines` 仍 `layout.stageLinks.length > 0`。片段插入顺序：levels → containers →（hasDeps）adjacent →（hasLinks）solid、dashed。`[data-legend-adjacent]` 的可见文本逐字 `箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」`（其中 `「依赖 …」` 为书名式引号 + 省略号字符 `…` U+2026）。图例段间仍用 `；`。
- `reset 按钮`、工具条、pan 提示、`data-flow-stage-link`、`data-flow-link-*` 一律不动。
- 可访问性：卡片仍是唯一可聚焦元素；新增子节点无 tabindex、无 role、无 onClick；`↗`、`↑N` 仍 `aria-hidden="true"`；卡片 `aria-label` 含编号（沿用 `jump.label` 以 `node.id` 开头）、角色、状态、token、时长、依赖全量。

### 8.2 样式改动（`src/client/styles.ts` 卡片段 :2418-2617）

| 选择器（以下均带既有前缀 `[data-region="task-flow"] `） | 改动（精确声明） |
|---|---|
| `[data-flow-node]` | `justify-content: space-between` → **`flex-start`**（`gap: 2px`、padding `8px 10px 8px 14px`、border 1px、radius、z-index、focus/hover 等其余不动）。三行 20+2+16+2+18=58 填满内容高 |
| `[data-flow-line="title"]` | 增加 **`gap: 4px`**；其余保持（`display:flex; align-items:center; height:20px; min-width:0; white-space:nowrap; font: var(--dsw-font-xs-13, 13px/20px sans-serif)`） |
| `[data-flow-line="title"] [data-flow-code]`（新，整条） | `flex: 0 0 auto; box-sizing: border-box; display: inline-block; height: 16px; max-width: 48px; padding: 0 4px; border: 1px solid var(--dsw-alias-border-l1, currentColor); border-radius: 4px; background: var(--dsw-alias-bg-layer-2, transparent); color: var(--dsw-alias-label-secondary, inherit); font: var(--dsw-font-xxxs-11, 11px/14px sans-serif); font-weight: 500; font-variant-numeric: tabular-nums; line-height: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; vertical-align: middle;` |
| `[data-flow-node-role]` | `max-width: 45%` → **`32%`**（其余保持 `flex:0 0 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color: var(--dsw-alias-label-secondary, inherit); font-weight:500`；字号继承行） |
| `[data-flow-line="title"] [data-flow-sep]` | 保持 `flex:0 0 auto; white-space:pre; color: var(--dsw-alias-label-tertiary, inherit)`（内容改 `·`、无空格；装饰字不承载信息） |
| `[data-flow-line="deps"]`（新，整条） | `display: flex; align-items: center; gap: 4px; height: 16px; min-width: 0; white-space: nowrap; color: var(--dsw-alias-label-secondary, inherit); font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)` |
| `[data-flow-dep]` | 不改（`flex:0 0 auto; color: var(--dsw-alias-label-secondary, inherit); font: var(--dsw-font-xxxs-11, 11px/16px sans-serif); font-weight:500; font-variant-numeric: tabular-nums`）；`[data-flow-dep][data-pending]:not([data-pending="0"])` 的 warn 色不改 |
| `[data-flow-line="deps"] [data-flow-deps]`（新，整条） | `flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary, inherit); font: var(--dsw-font-xxxs-11, 11px/16px sans-serif); font-weight: 400`（必须写 `font: var(--dsw-font-…)` 简写，**不得写 `font: inherit`**：r16-styles 要求流程段每条 `font:` 都是 `var(--dsw-font-…)`） |
| `[data-flow-line="meta"]` | 不改（`display:flex; align-items:center; gap:6px; height:18px; min-width:0; white-space:nowrap; color: var(--dsw-alias-label-secondary, inherit); font: var(--dsw-font-xxs-12, 12px/18px sans-serif); font-variant-numeric: tabular-nums`）；只是不再包含 `↑N` |
| `[data-flow-line="meta"] [data-cell="duration"]` | `flex: 0 0 auto` → **`flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap`** |
| `[data-flow-line="meta"] [data-cell="duration"][data-duration-state]:not([data-duration-state="running"])`（现有 :2517-2519） | **删除整条规则**（r84 遗留的 tertiary 例外；删后时长继承 meta 行 `label-secondary`，running 与否一致，保住 AA） |
| `[data-flow-line="meta"] [data-flow-status]` | 不改（`flex:0 0 auto; margin-left:auto; …; max-width:76px; height:18px`） |
| `[data-flow-node-jump]` | 不改（`flex:0 0 auto; width:16px; height:18px; …`） |
| 图例规则（现有 :2600-2603 的 `[data-flow-legend] [data-legend-levels], … [data-legend-containers]`） | 选择器表**追加**一项 `[data-region="task-flow"] [data-flow-legend] [data-legend-adjacent]`，与另两项同声明（`color: var(--dsw-alias-label-secondary, inherit); font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)`），不新开声明块；图例整体 `[data-flow-legend]` 不改 |

- 全部字体只用 `font:` 简写 token（`--dsw-font-xs-13` / `--dsw-font-xxs-12` / `--dsw-font-xxxs-11`），新增/修改行**不得出现 `font-size:`**。颜色只用既有 `--dsw-alias-*`。不新增媒体查询（320 行为来自既有 flex + ellipsis）。

## 9. 退化规则（逐项，全部不得抛错）

| 输入/状态 | 期望 |
|---|---|
| `flow.edges` 缺失 / `undefined` / 非数组 / `[]` | 与无依赖相同：每卡 `upstream=[]`、`upstreamPending=0`、依赖行 `无依赖`、卡片 title/aria 后缀 `无依赖`；`stageLinks=[]`；`hasDeps=false` → 无相邻层图例句、无实线/虚线图例；卡片/chip/依赖行照常渲染；全部任务同层按角色分容器（r84 退化不变） |
| 自环 `A→A` | 在 `validEdges` 被丢弃；不占层级、不进 `upstream`、不画线 |
| 悬空边（`from`/`to` 不存在） | 丢弃；不进 `upstream`/`pending`/层级 |
| 重复边 `A→B` ×2 | 层级/箭头 pair 均只算一次；`B.upstream=['A']`（首现去重）；`upstreamPending` 任一条 `false` 即 1；依赖行只写一次 `A` |
| 环 / 环上边（同层） | 层级沿用 r84（环上节点统一尾行）；环边 `toLevel===fromLevel` → 不画线；但计入 `upstream`/`upstreamPending`，依赖行照常显示（如 `依赖 B`），可能 `↑1` |
| 仅跨层依赖（如 A→B→C→D 且 A→D） | 相邻边（A→B、B→C、C→D）照常画；A→D 不画线但 `D.upstream` 含 `A`（首现顺序 `[C, A]`），依赖行显示两者；层级仍按最长路（A→D 的层级后果保留） |
| 只有跨层/同层依赖、没有任何相邻边（如 A↔B 环，或全图 0 条相邻边） | `stageLinks=[]`：无 path、无实线/虚线图例；`hasDeps=true` → 相邻层图例句**仍显示**（解释「为什么没线」）；卡片依赖行/pending 正常 |
| 无任何依赖 | `hasDeps=false` → 不渲染 `[data-legend-adjacent]`，画布 aria 不含相邻层句；每卡依赖行 `无依赖`，无 `↑` |
| `upstreamDone` 缺省 / `undefined` | 视为已完成（不 pending）；`dependencyTitle` 写「均已完成」 |
| 节点 `id` 为空白字符串 | `codeText='（无编号）'`、`codeTitle='该任务没有编号'`；`data-flow-node`、`stageByTask`、层级、`upstream` 的 id 仍用原始 id（既有去重/键不变）；依赖行/箭头不因空 id 抛错 |
| 视口宽 `<240` | 沿用 r84：`W=240`；K=1 时仍 `layout.width=24+258=282`（列最小宽），画布横向可平移，不压缩卡片；宽高公式照旧 |
| 全部 done / 全部未完成 | 无特殊退化分支：箭头实/虚由 `upstreamDone`；依赖行 title 只为「均已完成/均…」；不新增「全部完成」图例句 |
| 单任务 / 单层 / 单容器 | 容器高 `38+88=126`（1 行）、层高 `152`、整图高 `176`、卡片 y=`79`（x 由列宽算）、高 76；无依赖 → `无依赖`；单层无箭头 |
| `cancelled` / `skipped` 任务 | 不改变依赖口径（与 r84 相同：仍参与层级/容器/依赖/箭头），只影响状态胶囊；不归本改动 |
| `nodes=[]` | 空计划返回 `{width:W,height:0,nodes:[],stages:[],stageLinks:[],levels:[]}`；渲染空态 `<p>`，无图例/工具条（不变） |

## 10. 改动清单（实现方直接照做）

**`src/client/viewmodel.ts`**
1. 常量：`FLOW_CARD_HEIGHT` 56→76、`FLOW_CARD_ROW_STEP` 68→88；删除 `FLOW_PAD_ROUTE_X` 及其注释；`FLOW_CARD_ROW_GAP` 等不变。
2. 类型：`FlowCardView` 增加 §2.2 的 `codeText/codeTitle/dependencyText/dependencyTitle/dependencySummary/depBadgeTitle`，`upstream`/`upstreamPending` 注释改口径；`FlowStageLinkKind = 'straight' | 'down'`。导出 §2.2 的 6 个纯函数（放 `FlowCardView` 定义之后、任何使用之前）。
3. `flowLayoutOf` 第 2 步：`upstreamOf` 按 `from` 去重（首现），`pending` 按唯一上游「任一有效入边 false」计数（§2.1/2.2）。
4. 第 9 步：`card.height = FLOW_CARD_HEIGHT`；行步长用 `FLOW_CARD_ROW_STEP`；卡片字段由 `upstreamOf` 结果生成 §2.2 全部字符串。
5. 第 10 步：加相邻层门 `toStage.level !== fromStage.level + 1 → continue`；删 `fromStage.key === toStage.key` 死判断；`kind` 两值；`fromLevel/toLevel/fromCol/toCol/fromIndex/toIndex/edges/upstreamDone` 归并逻辑保持。
6. 第 11 步：只留 `straight`/`down` 路由（§3.2）；删 `span`/`same` 分支、`gx`、`yA`、`FLOW_PAD_ROUTE_X`；更新注释、常量表。
7. 不改：层级算法、容器/主父、列宽、平移函数（`flowRevealPan`/`flowPanMaxOf`/`clampFlowPan`/`flowPanByKey`/`flowDragMoved`）、`FlowLayout/FlowStageView/FlowLevelView` 结构。

**`src/client/views/FlowCanvas.tsx`**
8. 卡片：按 §8.1 重建三行 DOM；`title`/`aria-label` 改为 `{jump.title}；{card.dependencySummary}` / `{jump.label}，{card.dependencyTitle}`；移除旧 depTitle/depSummary/labelText 计算。
9. 图例/aria：新增 `hasDeps`，`data-legend-adjacent` 片段与画布 aria 的相邻层句（§7.1）；保留 `hasLinks` 的实/虚线两段与平移后缀顺序（adjacent 在 levels/containers 之后、solid/dashed 之前）。
10. 其余（层头/容器头、pan 逻辑、onFocus/onClick/blur、空态、工具条）不动。

**`src/client/styles.ts`**
11. §8.2 改动：新增 `[data-flow-code]`、`[data-flow-line="deps"]`、`[data-flow-deps]` 三条规则（均写在 `[data-region="task-flow"]` 前缀下）；改 `[data-flow-node]`、`[data-flow-line="title"]`、`[data-flow-node-role]`、`[data-flow-line="meta"] [data-cell="duration"]`；**删除** `[data-flow-line="meta"] [data-cell="duration"][data-duration-state]:not([data-duration-state="running"])` 规则；`[data-legend-adjacent]` 并入图例字体选择器表；不写 `font-size:`。

**测试与文档**
12. 新增 3 个测试文件（§11）；迁移受影响旧测试（§11-E，不删覆盖，只改锁定旧契约的断言）。
13. 实现方完成后在任务夹补 `02-qa-report.md`（QA）与本设计的实现回执；本文件不写实现结论。

## 11. 测试矩阵

### A. 纯布局（实现方 `test/r86-adjacent-deps-layout.test.ts`，全部直接调 `flowLayoutOf` + 导出纯函数）

| 编号 | 断言（夹具自建/沿用 F 时写明） |
|---|---|
| R86-A1 | 常量：`FLOW_CARD_HEIGHT===76`、`FLOW_CARD_ROW_STEP===88`、`FLOW_CARD_ROW_STEP-FLOW_CARD_HEIGHT===FLOW_CARD_ROW_GAP(12)`；`FLOW_PAD_ROUTE_X` 不再是导出（`'FLOW_PAD_ROUTE_X' in viewmodel === false`）；类型层：`// @ts-expect-error` 下 `const k: FlowStageLinkKind = 'span'` 与 `'same'` 各一行必须被 `pnpm typecheck` 拒（移除分支后补回会编译失败） |
| R86-A2 | F@1600：`layout.width=1600`、`height=624`；tier y/h `(12,240)(280,152)(460,152)`；7 个 stage 的 x/y/height 按 §4.3；所有 card `height===76`；T1 `(21,79,241.34,76)`、T5 `(555.67,167)`、T8 `(555.67,347,488.67,76)`、T14 `(1337.67,527)` |
| R86-A3 | F@1600 全部 14 卡坐标/宽与 §4.3 表逐项相等（逐项 assert 或 `deepEqual` 映射表） |
| R86-A4 | F@1600：`stageLinks.length===5`，pair/kind/fromLevel→toLevel/col 与 `d` 表逐项相等；每条 `toLevel===fromLevel+1`、`kind∈{'straight','down'}`；无 `'span'`/`'same'` |
| R86-A5 | F@320：`layout.width=854`、`height=888`；tier `(12,328)(368,240)(636,240)`；stage 按 §4.3 表的 x/y/h；全部 card 宽 240、高 76，坐标表逐项；5 条 `d` 逐项相等（含 T14 `(593,791)`） |
| R86-A6 | 邻接门夹具 G：节点 A,B,C（角色 r1）、D（r2）、E（r1）、F（r2）；边按序 `A→B(true), B→C(true), C→D(true), A→C(true), E→F(false), F→E(true)`。层级 A0,B1,C2,D3、尾行 E/F；`stageLinks` 恰 3 条 `A→B`(straight)、`B→C`(straight)、`C→D`(down)；`C.upstream=['B','A']`（跨层 A→C 保留在后）、`D.upstream=['C']`；`E.upstream=['F']` 且 `E.upstreamPending===0`、`F.upstream=['E']` 且 `F.upstreamPending===1`；无 A→C / E→F / F→E 的 path；`C→D` 的 `d` 的 yc = `tierYs[2]+tierHeights[2]+14` |
| R86-A7 | 去重/pending 口径：边 `A→B(true), A→B(false), A→B(true), B→B(自环), X→B(悬空, X 不在 nodes)` → `B.upstream=['A']`、`B.upstreamPending===1`；仅 `A→B(true)` 重复 → pending 0；`B` 的 `dependencyText='依赖 A'`、`dependencyTitle='依赖 A（共 1 项，1 项未完成）'` |
| R86-A8 | 文案纯函数：对 `g3` 卡（`g1→g3, g2→g3`，pending 1 与 0 两态）逐字断言 `codeText='g3'`、`codeTitle='g3'`、`dependencyText='依赖 g1、g2'`、`dependencyTitle='依赖 g1、g2（共 2 项，1 项未完成）'` / `…均已完成）`、`dependencySummary='依赖 g1、g2（1 项未完成）'` / `…均已完成）`、`depBadgeTitle='上游：g1、g2（1 项未完成）'` / `…均已完成）`；无上游卡四项为 `无依赖` |
| R86-A9 | 长列表：8 个上游（edge 顺序故意 `g8,g2,g1,g3,g7,g4,g6,g5`）→ `upstream` 保持该顺序，`dependencyText='依赖 g8、g2、g1、g3、g7、g4、g6、g5'`（全量不截断），`dependencyTitle` 含 `共 8 项`；`length===8` |
| R86-A10 | 空白 id：节点 id `'  '` → `codeText='（无编号）'`、`codeTitle='该任务没有编号'`，`data-flow-node` 类字段仍为原始 id；不抛错；同类节点正常 |
| R86-A11 | 单节点无依赖（W=1600）：stage h=126、tier h=152、`layout.height=176`、card y=79、h=76、`upstream=[]`、`stageLinks=[]`、`levels.length=1` |
| R86-A12 | 空计划：`nodes=[]` → `{width:W,height:0,nodes:[],stages:[],stageLinks:[],levels:[]}`；`edges` 为 `undefined`/非数组时同无依赖且不抛错；`upstreamPending` 全 0 |
| R86-A13 | 平移后果：`flowPanMaxOf({width:1600,height:624},{width:1600,height:480})` → `{maxX:0,maxY:144}`；F@320 视口 320×480 → `{maxX:534,maxY:408}`；`flowRevealPan({x:0,y:0}, {width:320,height:480}, T14 的 {x:593,y:791,width:241.34,height:76}, {width:320,height:480})` → `{x:534,y:408}`；T1 目标在视口内 pan 不写（仍 0,0） |
| R86-A14 | 列/宽不回归：F@1600 `colW=506.67`、K=3、stage x `[12,546.67,1081.33]`、双列 card w 241.34、T8 宽 488.67；F@320 `colW=258`、cols 全 1；层级、容器主父与 r84 相同（逐 stage 的 `nodes/level/col/count/allDone` 断言语义） |
| R86-A15 | pair 归并 `upstreamDone` AND：同角色两容器（A 容器含 A0,A1；C 容器含 C0,C1；C0/C1 主父同 A 容器所以同容器）边 `A0→C0(true), A1→C0(false), A1→C1(true)` → 容器对恰 1 条 link，`edges.length===3`、`fromTask='A0'`、`toTask='C0'`、`upstreamDone===false`（`kind=down`）、`toLevel===fromLevel+1`；C0 `upstream=['A0','A1']` pending 1，C1 `upstream=['A1']` pending 0 |
| R86-A16 | 只有跨层/同层依赖无相邻线：2 节点环 A↔B（A→B true, B→A true）→ A、B 同层尾行，`stageLinks=[]`；A.upstream=['B']、B.upstream=['A']；不抛错；仅跨层：A→B→C→D + A→D → 3 条相邻 link、4 条里 `A→D` 不产出；`D.upstream=['C','A']` |

### B. 渲染/交互（实现方 `test/r86-adjacent-deps-canvas.test.ts`，沿用 r84：「自建最小 React hooks + 假 DOM 运行时真实调用 FlowCanvas 渲染与事件」）

| 编号 | 断言 |
|---|---|
| R86-B1 | 渲染 F：14 个 `[data-flow-code]`，每个 textContent 逐字等于 `node.id`（如 `T1`…`T14`），`title` 等于 `codeTitle`；标题行子元素顺序 = 编号 chip → 角色 → `·` → 标题；chip 数 = 卡片数；`T8` 标题 chip 存在且文本 `T8` |
| R86-B2 | 依赖标签（F）：`T6=依赖 T1`、`T7=依赖 T2`、`T8=依赖 T3、T4`、`T9=依赖 T6`、`T10=依赖 T7`、`T11/T12/T13/T14=依赖 T8`；`T1/T2/T3/T4/T5=无依赖`；`T1` 无 `[data-flow-dep]` 徽标（T6..T14 都有）；14 张卡都有 `[data-flow-line="deps"]` |
| R86-B3 | `↑N` 在依赖行（不在 meta）：`T8` 的 `[data-flow-dep]` 文本 `↑2`、`data-pending='0'`、`title='上游：T3、T4（均已完成）'`、`aria-hidden='true'`；`[data-flow-line="meta"]` 内无 `data-flow-dep`；pending 夹具（一条边 `upstreamDone:false`）→ `↑1`、`data-pending='1'`、title `上游：…（1 项未完成）`；styles 文本含 `[data-flow-dep][data-pending]:not([data-pending="0"])` 与 warn 变量 |
| R86-B4 | 卡片 title/aria：F 的 T8 `title` 以 `；依赖 T3、T4（均已完成）` 结尾、`aria-label` 以 `，依赖 T3、T4（共 2 项，均已完成）` 结尾；pending 夹具 aria 含 `1 项未完成`；T1 title 以 `；无依赖` 结尾、aria 以 `，无依赖` 结尾；全卡无旧后缀 `上游 2 项` / `项未完成` 旧拼接式；aria 含编号（以 `T8：` 开头，沿用 jump.label） |
| R86-B5 | 图例：F（有依赖且有线）→ 渲染顺序 levels、containers、`[data-legend-adjacent]`、solid、dashed；`[data-legend-adjacent]` 文本逐字 `箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」`；`p[data-flow-legend]` 的 `title` 为片段 `join('；')`；环夹具（有依赖无线）→ 有 adjacent 段、无 solid/dashed 段；无依赖夹具 → 无 adjacent 段、无 line 段（仍可能有 levels/containers 段）；空计划 → 无 `[data-flow-legend]` |
| R86-B6 | 画布 aria：F 含 `；箭头只连相邻层，跨层与同层依赖写在卡片「依赖 …」里；实线箭头表示上游已完成，虚线表示上游未完成`（两段都在，顺序）；环夹具含 adjacent 句不含实/虚线句；无依赖夹具两者都无；canPan 时 Home 复位后缀仍最后；空计划 aria 仍 `依赖流程图，暂无任务` |
| R86-B7 | 只画相邻层 path：F 渲染 5 条 `svg [data-flow-stage-link]`；每条 `data-flow-link-kind` ∈ `straight|down`、`data-flow-link-to-level − from-level === 1`；无 `[data-flow-link-kind="span"]`/`"same"`；夹具 G 画 3 条（A→B、B→C、C→D）且没有 A→C / 环边对应的 path；`d` 与 A4 的表一致 |
| R86-B8 | 样式守卫（读 `src/client/styles.ts`；下表选择器都带 `[data-region="task-flow"]` 前缀，测试可按既有 r84 `styleOf` 方式取块）：`[data-flow-code]` 规则含 `height: 16px`、`max-width: 48px`、`padding: 0 4px`、`border-radius: 4px`、`font: var(--dsw-font-xxxs-11`；`[data-flow-line="deps"]` 含 `height: 16px`、`gap: 4px`；`[data-flow-node-role]` 含 `max-width: 32%`；`[data-cell="duration"]` 所在块含 `min-width: 0` 与 `text-overflow: ellipsis`；`[data-flow-node]` 含 `justify-content: flex-start`；`[data-flow-deps]` 块含 ellipsis；`[data-legend-adjacent]` 出现在图例字体选择器表中；non-running 时长 tertiary 规则已不存在；本段无 `font-size:`；渲染出的卡片 inline style `height=76px`（跟随布局数据） |
| R86-B9 | 交互不回归：点击 F 卡片 → 既有 `onSelectTask(node.id)`/`onJump` 规则与旧测试一致；不可跳转时 `↗` 仍 `visibility:hidden`；拖动 <4px 不吞 click、≥4px 抑制一次 click；键盘 24px 步进、Home/r 复位、复位后焦点回画布；focus T14 @320 → 用新 `maxY=408` 平移（§4.4）；`prefers-reduced-motion` 无过渡；卡片内无新增可聚焦/可点击子节点（Tab 停靠点数不变） |
| R86-B10 | 禁止残留：FlowCanvas/viewmodel 流程图区无旧 dep 拼接 `，上游 ${…} 项`、无 `'span'`/`'same'` link kind 字面、无 `FLOW_PAD_ROUTE_X`、无 `[data-flow-link-kind="span"]`；`data-flow-stage-link`/`data-flow-link-*`/容器头/层头/空态/工具条原有断言在迁移后保持 |

### C. 颜色与可达性（并入 B 或小测试）

| 编号 | 断言 |
|---|---|
| R86-C1 | 依赖行/编号/`↑N`(done)/时长（含非 running）走 `label-secondary`、无 tertiary 信息字；`[data-duration-state]:not([data-duration-state="running"])` 的 tertiary 规则已删；`↑N` pending 走现有 warn 变量；chip 底 `bg-layer-2`、边 `border-l1`；不新增颜色 token；新规则中无 `font-size:`；无循环动画 |
| R86-C2 | 焦点/命中区：focus-visible 规则未变；卡片命中区仍整卡（240×76 起）；chip/label/徽标无 `role=button`、无 tabindex、无 onClick（源码 + 渲染 DOM 双查） |

### D. QA 独立验收（`test/r86-adjacent-deps-qa.test.ts`，**独立夹具 `r86q-*`，不 import 实现方测试工具**，自建 fake DOM/最小 hooks 调度）

| 编号 | 内容 |
|---|---|
| QA01 | 独立夹具（换 id/角色/边顺序的重算表：3 层、7 容器、21 卡以下规模）复算高度 `624/888` 换成自建值，断言 `height`、stage h、card h=76、row step=88 的一致性（用自建期望常数表，不复用实现方断言） |
| QA02 | 跨层捷径（r86q 自建：`Q1→Q2→Q3→Q4` + `Q1→Q4`）→ 3 条相邻 path、`Q4.upstream` 含 `Q1` 且次序正确；无 `span` |
| QA03 | 同层环（`Q5↔Q6`）→ 0 条对应 path、依赖行有 id、pending 口径按边 |
| QA04 | 重复边（同 pair 3 条，done/false/done 混合）→ `upstream` 1 项、pending 1、依赖行不重复 id；`↑` 文本 `↑1` |
| QA05 | 自环/悬空边 → 无新增 upstream/deps/path/层级副作用；`edges=undefined` → 全 `无依赖`、0 path、图例无 adjacent |
| QA06 | 可见标签逐字：`依赖 r86q-a、r86q-b`（换序断言原序）与 `无依赖`；`dependencyTitle`/`Summary`/badge title 三文案的 `共 N 项` 有无与括号 |
| QA07 | 空白 id → `（无编号）` + `该任务没有编号`，不抛错 |
| QA08 | 长列表（10 个上游）DOM 内 `[data-flow-deps]` 文本含全部 id（不 slice），`title` 完整；数据层 `upstream.length===10` |
| QA09 | 图例与 aria 条件：有依赖有线 / 有依赖无线（环）/ 无依赖 三种渲染；`data-legend-adjacent` 文案逐字；`title` 分隔为 `；` |
| QA10 | QA 自建 @320 夹具（K=3、3 容器）实测 `layout.width=24+258×3+28×2=854`、`maxY=layout.height−480` 与焦点揭示到 clamped pan；全部卡片可点、chip 文本可见 |
| QA11 | 用实现导出的 `flowPanMaxOf`/`flowRevealPan` 在 QA 夹具上验 §4.4 规则（新高度 → 新 maxY；揭示 T 末卡 pan 到 `{maxX,maxY}`） |
| QA12 | 死代码/禁止项：源码 grep `'span'`/`'same'` 作为 flow link kind 为 0、`FLOW_PAD_ROUTE_X` 为 0；`pnpm typecheck` 下 A1 的 `@ts-expect-error` 两行仍在（旧 kind 被类型拒） |
| QA13 | 变异自检：临时改源码 M1–M8（§F）每个至少 1 条上述/独立用例判红，随后按 sha256 还原并复核一致 |
| QA14 | 样式契约独立抽查：新规则无 `font-size:`、chip/deps/duration 关键声明存在、`[data-legend-adjacent]` 在图例字体表 |
| QA15 | 旧契约回归：`flowLayoutOf` 的层级/容器/列宽/平移函数与 r84 一致（迁移后既有 `r84-*` 全绿）；空态/单层/取消态不回归 |

### E. 迁移（不删覆盖，只改锁定旧契约的断言）

- 直接用 `FLOW_CARD_HEIGHT`/`FLOW_CARD_ROW_STEP` 的测试会自动跟随新值：`r16-flow-canvas`、`r52-flow-clarity`、`r70-flow-timeline`、`r71-flow-timeline-fix`、`r75-vertical-flow-layout`、`r75-vertical-stage-flow`、`r82-*`、`r84-flow-dag-*` 等；**字面高度**须重算：`544→624`、`748→888`、`106→126`、`174→214`、`182→222`、`200→240`、`132→152`、`400→460` 等（旧 F 值按新公式全部更新，不在测试里写旧值）。
- 链接断言：r84 测试中构造 `span`/`same` 场景的期望改为「不产出 path」；`kind` 字面只剩 `straight|down`；`stageLinks` 逐项 kind/d 用 §4.3 新表。
- `upstream`/`upstreamPending` 口径迁移点（r84 测试）：`test/r84-flow-dag-layout.test.ts:343-344`（`['A','A'] → ['A']`，pending 1 保持，因任一 false 即 pending）、`:809-811`（保持）；`test/r84-flow-dag-qa.test.ts:501`（顺序按新口径核对）、`:529-530`（`['A','A'] → ['A']`，pending 0 保持）、`:612`、`:623`、`:859-860`、`:2048`；`r80`/`r81` 等历史测试中的 span/same 期望按「不再画线」改；`r84-flow-dag-canvas` 的 dep 徽标位置（meta→deps 行）、旧后缀 `，上游…` 与图例片段数组同步。
- r84-QA/Canvas 逐行迁移点（实测 grep，均为旧契约断言）：`test/r84-flow-dag-qa.test.ts:1859`（卡片 title 旧前缀 `上游 ${…}（` → 新 `；依赖 …（` 与「均已完成」文案）、`:1885`（`data-flow-line` 条数 = 节点数×2 → ×3）、`:1887`（`[data-flow-sep]` 文本 `' · '` → `'·'`）、`:1891`/`:2045` 与 `test/r84-flow-dag-canvas.test.ts:652`（图例 4 段数组 → 5 段，在 containers 与 solid 之间插 `箭头只连相邻层；跨层与同层依赖看卡片「依赖 …」`）、`:2050`（D 卡 title/aria 的 `（1 项未完成）` 保持，但前缀与 `共 N 项` 按新 schema 改）；tabs 计数/标题断言统一 `×3`。
- 受影响的测试文件清单（grep 过 `FLOW_CARD_HEIGHT|FLOW_CARD_ROW_STEP|'span'|'same'|data-flow-link-kind|data-flow-dep|↑|上游`）：`client-ui`、`r16-flow-canvas`、`r16-styles`、`r19-flow-height`、`r33-jump-to-member`、`r52-flow-clarity`、`r54-library-drawer-jump`、`r70-flow-timeline`、`r71-flow-timeline-fix`、`r75-vertical-flow-layout`、`r75-vertical-stage-flow`、`r78-flow-role-recurrence(-qa)`、`r80-flow-wave-parallel(-qa)`、`r81-flow-parallel-lanes(-qa)`、`r82-flow-vertical-pan(-qa)`、`r84-flow-dag-layout/canvas/qa`、`viewmodel`。

### F. 变异点（QA 逐个注入确认判红，再按 sha256 还原）

| 变异 | 预期红 |
|---|---|
| M1 去掉相邻层门（恢复 `span`/`same` 产出） | A6/A16、B7、QA02/QA03 |
| M2 门写松（`toLevel >= fromLevel+1`，跨层也画） | A6、B7、QA02 |
| M3 `FLOW_CARD_HEIGHT` 76→56 或 `FLOW_CARD_ROW_STEP` 88→68（改一个） | A2/A3/A5/A11、B8、QA01 |
| M4 `upstream` 截断 `slice(0,2)` 或反序/按字典序 | A8/A9、B2、QA06/QA08 |
| M5 `upstreamPending` 改回 raw 边计数（重复边算两次） | A7、QA04 |
| M6 去重保留末尾而非首现（或同 pair pending 取 AND） | A6/A7、QA04/QA06 |
| M7 无依赖不渲染 `无依赖`（依赖行为空） | A8、B2/B4、QA06 |
| M8 移除编号 chip（或只留 title 不显示） | B1、QA（chip 断言） |
| M9 删相邻层图例句 / 画布 aria 相邻层句 | B5/B6、QA09 |
| M10 保留 `FLOW_PAD_ROUTE_X` 或 span/same 分支 | A1、QA12、typecheck 红（`@ts-expect-error` 未使用） |
| M11 依赖标签退回旧计数句（`上游 2 项`）或去掉 `共 N 项` | A8、B4、QA06 |

### G. 验证命令

```bash
pnpm typecheck
node --test test/r86-adjacent-deps-layout.test.ts test/r86-adjacent-deps-canvas.test.ts test/r86-adjacent-deps-qa.test.ts
grep -n "'span'\|'same'\|FLOW_PAD_ROUTE_X" src/client/viewmodel.ts src/client/views/FlowCanvas.tsx   # 期望 0 行
grep -n "font-size" src/client/styles.ts | head                                                    # 新规则不得新增
pnpm test    # 仅收尾一次
```

（本设计自身的验收文本命令见 §12。）

## 12. 交付前自检

- [x] 每个新增/受影响控件都有状态矩阵行（卡片、编号 chip、依赖行四态、`↑N`、箭头、图例、画布）；无「默认应该有」的隐含态。
- [x] 每个值可直接采用：常量表（76/88/12/…）、CSS 声明逐项、文案逐字（分隔符 `、`、空格、全角括号、`；`、`「…」`）、夹具表全部数值可由给定公式复算。
- [x] 320px 取舍写死：最小卡宽 240 → 内容 214；三行 20/16/18 + gap 2×2 + padding 16 + border 2 = 76；宽不足只单行省略，不换行、不缩字、不撑高；`layout.width=854` via 平移。
- [x] 颜色语义固定：正文 primary、次级 secondary、pending warn、focus business、done success、线型实/虚；新字不出 tertiary；对比度按 AA 4.5:1 采用既有 AA 级 token（数值取色复核列 QA 截图项，未虚报）。
- [x] 待删死代码列全：`span`/`same` 两种 kind、两段路由分支、`FLOW_PAD_ROUTE_X`、同容器 `fromStage.key===toStage.key` 死判断；不删 `FLOW_ROUTE_INSET`/`FLOW_COL_GAP`/`K`/`colX`。
- [x] 破坏性操作：本改动无删除数据/破坏性用户动作，无二次确认需求；其余按钮语义不变。
- [x] 与 r84 的冲突已声明：r84 §5.1 的 span/same 归并、§7.1 的两行卡片与旧后缀、§7.2 旧「↑N 在 meta」与旧图例数组均被本文件取代；r84 其余（层级/容器/列宽/平移/退化）继续有效。
- [x] 验收命令（设计文件存在且含四个关键词：`只画相邻层` / `依赖 g1` / `任务编号` / `退化`）：

```bash
test -f docs/teamflow/2026-12-20-r86-flow-adjacent-deps/01-design.md \
  && grep -q '只画相邻层' docs/teamflow/2026-12-20-r86-flow-adjacent-deps/01-design.md \
  && grep -q '依赖 g1' docs/teamflow/2026-12-20-r86-flow-adjacent-deps/01-design.md \
  && grep -q '任务编号' docs/teamflow/2026-12-20-r86-flow-adjacent-deps/01-design.md \
  && grep -q '退化' docs/teamflow/2026-12-20-r86-flow-adjacent-deps/01-design.md
```
