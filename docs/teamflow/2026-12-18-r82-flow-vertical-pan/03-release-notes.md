# r82 流程图按角色泳道纵向单列 + 画布拖拽平移 · 发布记录（v0.3.8）

| 项 | 内容 |
|---|---|
| 版本 | `dsh-auto-team` 0.3.7 → **0.3.8**（patch，`package.json#version` 唯一来源） |
| 日期 | 2026-12-18 |
| 任务夹 | `docs/teamflow/2026-12-18-r82-flow-vertical-pan/` |
| 依据 | `01-design.md`（角色泳道规则 §2、拖拽平移 §3、样式 §4、文案 §5、测试计划 §9）、`02-qa-report.md`（q1 QA 独立验收，结论 **PASS**，15 例独立测试 `QA-R82-01`–`QA-R82-15`，5 个变异 M1–M5 均判红后恢复） |
| 记录人 | docs-w1-028ofg（技术文档工程师） |
| 状态 | **本地发布就绪（工作树）**：版本号、双语 README、AGENTS §5 与本记录已更新；`pnpm typecheck`、定向 r82 两文件 32 例、全量 `pnpm test` 为本任务实测（见 §3.1）；`pnpm build` / 双产物 import / `npm pack --dry-run` 证据来自 q1（`02-qa-report.md` §2）。未执行 `git commit`/`push`、未安装到任何 profile、未发布 npm。 |

## 1. 变更点（相对 v0.3.7）

### 1.1 流程图：角色泳道纵向单列（`src/client/viewmodel.ts` 的 `flowLayoutOf`，`:3220`）

- **分列依据从「依赖链路」改为「角色」**：`flowRoleKeyOf(node)`（`:3199`）= `roleId.trim()` 非空取它，否则 `roleName.trim()`，都空取 `'角色未记录'`。同一 `roleKey` 的全部任务进**同一列**；依赖边、根/分叉、汇合、diamond、环、时间波次、计划位置都不再影响分列。r81 的「同角色跨链路分列」契约撤销。
- **列序与列内序**：先按既有时间排序 `byTime`（有 `startAt` 在前；`startAt` 升 → `endAt` 升 → `planIndex` 升；无时间按计划序排在有时间之后），按该顺序扫描任务，角色**首次出现**时在末尾新建一列，之后同角色任务依次入列。列序 = 角色在时间序中的首现顺序，列内顺序 = 同一时间序（无时间任务按计划序），自上而下。
- **列内恒定单列**（与容器宽度无关）：`cols = 1`、`rows = n`、`cardW = laneW`、`col = 0`、`row = i`、`card.x = lane.x`、`card.y = round2(56 + 84 × i)`（`lane.y = 12` 时），列高 `H = 16 + 84 × n`，整图高 `layout.height = 40 + 84 × max(n)`（全 1 张 → 124，2 张 → 208，3 张 → 292，4 张 → 376）；空计划 `height = 0`。不再按宽度把同列卡排成多列。
- **列数与宽度**：`W = max(240, floor(width))`、`C = W − 24`、`L = 角色列数`（`1 ≤ L ≤ 任务数`）。`L = 1` 时 `laneW = C`；`L ≥ 2` 放得下（`C ≥ L × 240 + (L − 1) × 28`，即 `W ≥ 24 + 240L + 28(L − 1)`：L=2 → 532、L=3 → 800、L=4 → 1068）时均分 `laneW = round2((C − (L−1)×28) / L)`、`x_j = round2(12 + j × (laneWExact + 28))`；放不下时**不竖排、不缩列**：`laneW = 240`、`x_j = 12 + 268j`、`layout.width = 24 + 240L + 28(L − 1)`，撑宽的整图改由拖拽平移查看（r81 的 `overflow-x: auto` 原生横向滚动撤销）。
- **连线**：每条有效边一条 `<path>`（过滤自环/悬空端点、同 `(from,to)` 只留首条，顺序 = 有效边首现顺序）。同角色列内连线沿列中线竖直（源底缘中点 → 目标顶缘中点；反向向上）；跨角色列连线走 28px 列间走廊中线（`gx = 源列右缘 + 14` 或 `左缘 − 14`），起止于源/目标卡侧缘中点（`y + 28`）。`kind = same | cross`、`fromIndex/toIndex`、`upstreamDone = edge.upstreamDone !== false` 沿用 r81。
- **退化**：`flow.edges` 缺失 / `undefined` / 非数组 / `[]`（或过滤后 0 条有效边）不抛错，角色列与有边时完全一致，`stageLinks = []`；无任何时间时按 `planIndex` 首现排角色列；`roleId` 空白回退 `roleName`，都空归入 `'角色未记录'` 单列，不丢卡。`cancelled / skipped` 仍保留在角色列并计入 `count`，`allDone` 仅列内全部 `done` 才为真。
- **契约不变**：`FlowView`、`FlowLayout` 字段名、`FlowStageView` / `FlowStageLinkView` 结构、`FlowCanvas` props 均未改；`key` 仍为 `lane:${laneIndex}:${entryRoleKey}` 格式，`laneRoles = [角色显示名]`（单元素），`name` 为角色显示名。

### 1.2 画布拖拽平移（`src/client/viewmodel.ts` 纯函数 + `src/client/views/FlowCanvas.tsx` + `src/client/styles.ts`）

- **新增导出常量与纯函数**（`src/client/viewmodel.ts`）：`FLOW_DRAG_THRESHOLD = 4`（`:3139`，拖动起手阈值 px）、`FLOW_KEY_STEP = 24`（`:3141`，方向键单步 px）；`flowDragMoved(dx, dy)`（`:3155`，累计位移欧氏距离 ≥ 4）、`flowPanMaxOf(contentW, contentH, viewW, viewH)`（`:3167`，可平移范围）、`clampFlowPan(pan, maxX, maxY)`（`:3176`，夹到 `[−maxX, 0] × [−maxY, 0]`，非有限归零）、`flowPanByKey(pan, key, maxX, maxY)`（`:3187`，方向键 ±24、`Home/r/R` 复位、其余键返回 `null`）。`FlowCanvas` 只调用这些纯函数，不内联数学。
- **视口与结构**：`[data-flow-canvas]` 固定 `max-height: 480px`、`overflow: hidden`（不再原生滚动）、`touch-action: none`、`user-select: none`；内容层 `[data-flow-viewport]` 保留 `style.width/height = layout.width/layout.height`，平移由命令式 `translate3d(x, y, 0)` 写入；`data-can-pan / data-dragging / data-resetting` 恒输出 `"true"|"false"`。`canPan = flowPanMaxOf(...)` 有可平移空间时为真：此时 `tabIndex = 0`（否则 `-1`）、画布 aria 追加「；可拖动平移，方向键移动，Home 键复位」、渲染工具栏 `[data-flow-toolbar]`（提示 `拖动平移` + 按钮 `[data-flow-reset]` `复位视图`，`disabled={!panned}`）。无法平移时不渲染工具栏。
- **指针拖动**：鼠标/触摸/笔同一套 Pointer Events；`pointerdown` 记录原点，`pointermove` 累计位移达到 4px 才进入拖动（`data-dragging="true"`、`cursor: grabbing`），位移 1:1 跟随并夹紧到 `[−maxX, 0] × [−maxY, 0]`；未满阈值不写 `transform`、不捕获指针，卡片 click 语义不变；拖动后尾随的 click 只抑制一次（`onClickCapture` + 0ms 兜底清除）；`pointerup / pointercancel / lostpointercapture` 结束拖动。`requestAnimationFrame` 合并绘制。
- **键盘与复位**：仅画布自身聚焦时接管方向键（每步 24px，夹紧）、`Home / r / R` 复位；双击画布空白复位（`closest('[data-flow-node]')` 排除卡片）；工具栏复位按钮与键盘/双击共用同一复位路径，复位后焦点回到画布，`data-resetting="true"` 的 180ms 过渡（`prefers-reduced-motion: reduce` 时 `transition: none`）。数据刷新/尺寸变化只按新布局重新夹紧，不主动重置 pan。
- **样式**：`src/client/styles.ts` 的 task-flow 段新增 `[data-flow-canvas]` 视口规则（`:2250` 一带 `max-height: 480px`）、`[data-can-pan="true"]` `cursor: grab`、`[data-dragging="true"]` `cursor: grabbing`、`[data-flow-toolbar]` / `[data-flow-pan-hint]` / `[data-flow-reset]`（含 hover / active / focus-visible / disabled）、`[data-resetting="true"] [data-flow-viewport]` 180ms 过渡与 reduced-motion 规则；全部用宿主 `var(--dsw-…)` token 与 `font:` 简写，无 `font-size`。
- **文案**（`FlowCanvas.tsx`）：`链路流程` → `角色流程`；空态 `计划里还没有任务，落盘后这里会按角色列出任务`；画布 aria 基础段 `角色流程，共 {L} 个角色列、{N} 个任务，同一角色的任务在同一列按时间自上而下排列`；列头 aria `角色列 {displayIndex}：{name}，共 {count} 个任务`（`allDone` 追加 `，全部完成`）；图例 `同角色的任务在同一列 = 按时间自上而下`、`实线 = 上游已完成`、`虚线 = 上游未完成`；旧「链路」文案与 `data-flow-lane-index` 等 r81 词/属性清零。

### 1.3 测试与文档

- **新增**：实现方 `test/r82-flow-vertical-pan.test.ts`（17 例，设计 §9.1 的 R82-01–R82-17）；QA 独立验收 `test/r82-flow-vertical-pan-qa.test.ts`（15 例 `QA-R82-01`–`QA-R82-15`，独立夹具前缀 `r82q-*`，自带最小 React hooks 调度器 + 假 DOM 真调 `FlowCanvas.tsx` 的 pointer/key/click handler）。合计新增 **32 例**。
- **既有 flow 测试迁移**（不删覆盖，只把锁 r81 旧契约的断言改为角色列 / 单列 / 平移契约）：`test/client-ui.test.ts`、`test/r16-flow-canvas.test.ts`、`test/r16-styles.test.ts`、`test/r19-flow-height.test.ts`、`test/r33-jump-to-member.test.ts`、`test/r52-flow-clarity.test.ts`、`test/r54-library-drawer-jump.test.ts`、`test/r70-flow-timeline.test.ts`、`test/r71-flow-timeline-fix.test.ts`、`test/r75-vertical-flow-layout.test.ts`、`test/r75-vertical-stage-flow.test.ts`、`test/r78-flow-role-recurrence.test.ts`、`test/r78-flow-role-recurrence-qa.test.ts`、`test/r80-flow-wave-parallel.test.ts`、`test/r80-flow-wave-parallel-qa.test.ts`、`test/r81-flow-parallel-lanes.test.ts`、`test/r81-flow-parallel-lanes-qa.test.ts`、`test/viewmodel.test.ts`。
- **全量基线**：2049（v0.3.6）→ 2077（v0.3.7）→ **2109 例（2107 通过 / 0 失败 / 2 例缺省 skip 的真机可选钩子 `R24_REAL_RUN`、`R65_REAL_RUN`）**，新增 32 例、迁移净 0。
- **QA 变异自检**（5 个，均判红后恢复且 sha256 前后一致）：M1 恢复按链路拆列（`viewmodel.ts` `existing` 恒 `undefined`）、M2 列内横排（`col=i` 改 row-major 排布）、M3 去掉平移（`canPan=false`）、M4 去掉夹紧（`clampFlowPan` 不夹到 `[−max,0]`）、M5 阈值失效（`FLOW_DRAG_THRESHOLD = 0`）。
- **范围与边界**：`src/host/**`、`src/shared/**`、`FlowView`/`FlowLayout` 字段、`FlowCanvas` props、三个挂载面（`HistoryTab` / `TasksTab` / `LibraryPage`）零改动；`package.json` 只改 `version`，依赖 / lockfile 未动；`lib/client.js` 由 q1 执行 `pnpm build` 重新生成（`lib/index.js` 字节未变）；`README.md`、`README.en.md`、`AGENTS.md` 与本记录由 w1 同批更新，w1 **未改源码、未改 `lib/`**。工作树同时含未提交的并行改动，本记录只声明 r82 验收范围内的行为与证据。

## 2. 验收标准（AC）与判定方式

判定基线：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`，Node `v26.11.1`，pnpm `10.34.7`。AC-1～AC-17 对应设计 §9.1 的 R82-01–R82-17，由 `02-qa-report.md` §3 的独立用例判定；AC-18 为质量门禁（q1 证据 + w1 实测），AC-19 为发布元数据（w1 实测）。定向用例可复制执行：

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
node --test test/r82-flow-vertical-pan.test.ts test/r82-flow-vertical-pan-qa.test.ts
# 期望退出码 0：tests 32 / pass 32 / fail 0
```

| AC | 可观测结果（摘要） | 判定方式（QA 用例 / 命令，期望全 PASS） | 结果 |
|---|---|---|---:|
| AC-1 | 每个不同 `roleKey` 恰一列、同角色全部卡同列，列内 `cols=1/rows=n/col=0/row=i/x=stage.x/width=stage.width/height=56`；依赖形状（无/链式/分叉/diamond/环/缺 edges）不改变列归属与几何，仅 `stageLinks` 与卡片上游摘要变化 | `QA-R82-01`、`QA-R82-02`、`QA-R82-03` | PASS |
| AC-2 | 截图场景（阻断级）：`r1/m1/a1` 全为 devops，`r1→a1` 分叉；三卡同列同 x（`x=12`）、`y=[56,140,224]` 严格递增、`data-flow-stage-index` 全 `'0'`、`count=3`、`name='DevOps 工程师'`；`r1→a1` 同列直线 `M 132 112 L 132 224`；不存在把 DevOps 拆成多列的 stage；每任务恰出现一次 | `QA-R82-01` | PASS |
| AC-3 | 列序 = 角色在时间序（`startAt→endAt→planIndex`，无时间排后）中的首次出现；全无时间按 `planIndex` 首现；部分无时间仅无时间的新角色排末尾；列内同序（同 `startAt` 比 `endAt`，再比 `planIndex`） | `QA-R82-04` | PASS |
| AC-4 | 单列几何与高度（W 从 `0/NaN/100/240/296/320/509/510/532/560/760/800/1000/1600` × `n=1/2/3/4`）：`y=round2(56+84i)`、相邻差 84、`H=16+84n`、`layout.height=40+84×max(n)`；W=1000、L=1、n=3 三卡 x 全等、`cardW=976`；空计划 `{width:W,height:0,nodes:[],stages:[],stageLinks:[]}` | `QA-R82-05`、`QA-R82-01` | PASS |
| AC-5 | 多角色并排：放得下均分（W=560,L=2 → laneW=254、x=[12,294]；W=1000,L=3 → laneW=306.67、x=[12,346.67,681.33]）；放不下整图撑宽不竖排（W=320,L=2 → width=532、x=[12,280]；W=1000,L=4 → width=1068）；末列右缘 = width−12（容差 0.01）；卡不重叠、不越界 | `QA-R82-06` | PASS |
| AC-6 | 同角色列连线向下/向上：A→B `M 160 112 L 160 140`；反向 C→A `M 160 224 L 160 112`；同列正常路径不含 `H/V`；环不死循环、每任务恰一次、3 条连线且至少 1 条向上 | `QA-R82-07` | PASS |
| AC-7 | 跨列连线走列间 28px 走廊中线：列0→列1 `M 252 84 H 266 V 168 H 280`；列1→列0 反向同路径；跨多列同样走源列旁走廊；起止于源/目标卡侧缘中点、`kind='cross'`、`fromIndex/toIndex`、`key=from->to`、顺序 = 有效边首现顺序 | `QA-R82-08`、`QA-R82-01` | PASS |
| AC-8 | 退化与角色键：缺 `edges`/`undefined`/非数组/`[]` 不抛错、不改入参、角色列与有边时一致且 `stageLinks=[]`；`roleId` trim 后优先、空白回退 `roleName`、都空归 `'角色未记录'` 单列；不丢卡 | `QA-R82-02`、`QA-R82-04`、`QA-R82-09`、`QA-R82-05` | PASS |
| AC-9 | 状态/边语义：`cancelled/skipped` 留在角色列并计入 `count/rows`；`allDone` 仅全 done；自环/悬空/重复边过滤（同 `(from,to)` 留首条）；`upstreamDone` 严格取 `edge.upstreamDone !== false`（false 虚线，true/缺省实线）；卡片上游摘要口径不变 | `QA-R82-07`、`QA-R82-09` | PASS |
| AC-10 | 拖动阈值纯函数：`flowDragMoved(3,0)===false`、`(2,2)===false`、`(0,4)===true`、`(3,3)===true`、`(−4,0)===true`、`(NaN,4)===false`、`(Infinity,0)===false`、`(4,0)===true`；`FLOW_DRAG_THRESHOLD===4` | `QA-R82-10`、`QA-R82-12` | PASS |
| AC-11 | 平移夹紧纯函数：`flowPanMaxOf(532,400,320,480)` 得 `{maxX:212,maxY:0}`；`(318,544,318,478)` 得 `{0,66}`；`(100,100,320,480)` 得 `{0,0}`；`(NaN,544,318,478)` 得 `{0,66}`；`clampFlowPan` 结果恒在 `[−maxX,0]×[−maxY,0]`，非法分量归零 | `QA-R82-10`、`QA-R82-12` | PASS |
| AC-12 | 键盘/复位纯函数：方向键 ±24、`Home/r/R` 归零、`'a'/'Enter'/' '` 返回 `null`；`FLOW_KEY_STEP===24`；边界不越界；`flowPanByKey` 对非有限 `pan` 分量结果有限且在界内（可接受偏差见 QA 报告 §7：先步进再夹紧，非先归零） | `QA-R82-10`、`QA-R82-13` | PASS |
| AC-13 | 静态渲染：无布局（`size 0`）时 `tabIndex=-1`、`data-can-pan='false'`、无 `[data-flow-toolbar]`/`[data-flow-reset]`、aria 无「可拖动平移」；有数据时 `[data-flow-viewport]` 宽高 = layout、卡片 `data-flow-row/col` 与单列几何一致；画布/列头/图例/空态新文案逐字正确，旧「链路」文案/属性清零 | `QA-R82-11` | PASS |
| AC-14 | 源码结构：工具栏/复位按钮/`data-can-pan`/`data-dragging`/`data-resetting`/`translate3d`/Pointer 事件/`setPointerCapture`/`onClickCapture`/`onDoubleClick`/`onKeyDown`/`flowDragMoved`/`clampFlowPan`/`flowPanByKey`/rAF 均存在；无内联 `Math.hypot`/clamp 常量；`disabled={!panned}`；canPan 时 `tabIndex=0` 且 aria 带平移后缀 | `QA-R82-14`、`QA-R82-15` | PASS |
| AC-15 | 卡片点击不误触：`suppressClickRef.current = true` 只在 `moved` 为真的分支；`pointerdown` 无 `preventDefault`；`onClickCapture` 消费后置 false 且有 `setTimeout(..., 0)` 兜底；`onKeyDown` 对非画布目标提前 return；`onDoubleClick` 排除卡片；真调 handler：<4px 不写 transform/不捕获/不吞 click，≥4px 1:1 跟随并夹紧，反向越界夹回 0，click 只抑制一次 | `QA-R82-12`、`QA-R82-13`、`QA-R82-15` | PASS |
| AC-16 | 样式守卫：`max-height: 480px`、`overflow: hidden`（无 `overflow-x:auto`）、`touch-action: none`、`user-select: none`、`cursor: grab/grabbing`、工具栏/复位控件各态、`data-resetting` 过渡 `180ms ease`、reduced-motion `transition: none`；task-flow 段无 `font-size`、`font:` 为宿主 token 简写、颜色仅宿主 token/`currentColor`/`transparent`/`inherit`；新 CSS 钩子在 `FlowCanvas.tsx` 均有产出、无孤立钩子 | `QA-R82-14` | PASS |
| AC-17 | 纯函数确定性：不改入参、同输入两次调用深等、不读时钟/随机；非法宽度（`undefined/NaN/−1/0/1e9`）无 NaN/Infinity；不同 `edges` 顺序不影响角色列几何 | `QA-R82-09`、`QA-R82-05` | PASS |
| AC-18 | 质量门禁：`pnpm typecheck` 退出 0；全量 `pnpm test` 退出 0（2109 例 / 2107 通过 / 0 失败 / 2 skipped，w1 实测）；`pnpm build` 双产物；两产物 `import` 退出 0；`npm pack --dry-run` 9 文件含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml`；5 个变异均被独立测试判红后恢复（q1 证据） | `pnpm typecheck && pnpm test`（w1 §3.1）+ `02-qa-report.md` §2/§4（q1） | PASS |
| AC-19 | 发布元数据同批：`package.json#version` 为 `0.3.8`；`README.md` / `README.en.md` 顶部 `dsh-auto-team@0.3.8` 与测试基线（2107 通过 / 2109 例 / 2 skipped）双语一致，安装段写明本地 profile 升级必须重新 `add`/`install`（硬链 `lib` 不会更新 `package.json` 版本）；`AGENTS.md` 验证命令注释为 2109 例、§5 追加 2026-12-18 R82 条目；本记录含「纵向」「角色」 | `grep -q '"version": "0.3.8"' package.json`；`grep -q 'dsh-auto-team@0.3.8' README.md README.en.md`；`node --test test/r33-readme-guard.test.ts`（期望退出码 0） | PASS |

## 3. 验证命令与测试基线

### 3.1 本任务（w1）收尾实测

工作目录：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`。

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 通过（无输出） |
| `node --test test/r82-flow-vertical-pan.test.ts test/r82-flow-vertical-pan-qa.test.ts` | 0 | 32 例：32 pass / 0 fail / 0 skipped |
| `pnpm test > /tmp/r82-w1-full.log 2>&1` | 0 | 2109 例：2107 pass / 0 fail / 2 skipped（见下方尾部） |
| `node --test test/r33-readme-guard.test.ts` | 0 | 7 例：7 pass / 0 fail（双语 README 版本号/命令/结构守卫） |

全量尾部（`tail -8 /tmp/r82-w1-full.log`；w1 于 2026-12-18 11:11:52 起按任务卡验收命令整链实测，退出码 0）：

```text
ℹ tests 2109
ℹ suites 0
ℹ pass 2107
ℹ fail 0
ℹ cancelled 0
ℹ skipped 2
ℹ todo 0
ℹ duration_ms 14196.448542
```

全量门禁整链（任务卡验收命令原文，期望退出码 0）：

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
pnpm typecheck && test -f docs/teamflow/2026-12-18-r82-flow-vertical-pan/03-release-notes.md && grep -q '纵向' docs/teamflow/2026-12-18-r82-flow-vertical-pan/03-release-notes.md && grep -q '角色' docs/teamflow/2026-12-18-r82-flow-vertical-pan/03-release-notes.md && node -e "const v=require('./package.json').version;if(v!=='0.3.8')process.exit(1)" && pnpm test > /tmp/r82-w1-full.log 2>&1; rc=$?; tail -8 /tmp/r82-w1-full.log; exit $rc
```

### 3.2 可复现的最小验证路径

```bash
# 以下命令都在仓库根执行（前置：Node v26.11.1 / pnpm 10.34.7，已 pnpm install）
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team

# 1) 定向：r82 新增的两个测试文件，期望退出码 0、tests 32 / pass 32 / fail 0
node --test test/r82-flow-vertical-pan.test.ts test/r82-flow-vertical-pan-qa.test.ts

# 2) 类型检查，期望退出码 0、无输出
pnpm typecheck

# 3) 结构不变量：角色列 + 拖拽平移符号存在、r81 原生横向滚动已撤销，期望退出码 0
grep -q 'FLOW_DRAG_THRESHOLD = 4' src/client/viewmodel.ts \
  && grep -q 'FLOW_KEY_STEP = 24' src/client/viewmodel.ts \
  && grep -q 'export function flowLayoutOf' src/client/viewmodel.ts \
  && grep -q 'data-flow-toolbar' src/client/views/FlowCanvas.tsx \
  && grep -q 'data-flow-reset' src/client/views/FlowCanvas.tsx \
  && ! grep -q 'overflow-x: auto' src/client/styles.ts \
  && ! grep -q '链路流程' src/client/views/FlowCanvas.tsx

# 4) 发布元数据一致，期望退出码 0
grep -q '"version": "0.3.8"' package.json \
  && grep -q 'dsh-auto-team@0.3.8' README.md README.en.md \
  && node --test test/r33-readme-guard.test.ts

# 5) 全量：期望退出码 0，尾部 tests 2109 / pass 2107 / fail 0 / skipped 2
pnpm test > /tmp/r82-w1-full.log 2>&1; rc=$?; tail -8 /tmp/r82-w1-full.log; echo "exit=$rc"
```

### 3.3 构建与产物（证据来自 q1，`02-qa-report.md` §2）

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `pnpm build` | 0 | `lib/client.js` 693.46 kB（693457 B，gzip 177.43 kB）；`lib/index.js` 823.53 kB（823530 B，gzip 270.26 kB） |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 产物可加载（无输出、无异常） |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 产物可加载（`window.__ModuleLoader__` 守卫成立） |
| `npm pack --dry-run` | 0 | 9 个文件：`package.json`、`LICENSE`、`README.md`、`README.en.md`、`cordis.patch.yml`、`lib/index.js`、`lib/client.js`、`locale/en.json`、`locale/zh.json`；tarball 464.7 kB / unpacked 1.6 MB |

基线变化说明：r81（v0.3.7）基线 2077 例（2075 通过 + 2 skip）→ r82（v0.3.8）实测 **2109 例（2107 通过 + 0 失败 + 2 skip）**；r82 新增 32 例（实现方 17 + QA 15），既有测试迁移净 0。

## 4. 升级与回滚预案

### 4.1 升级本地 profile（**必须重新 add/install**）

`lib/` 是 `file:` 安装源；只把 `lib/` 硬链进 profile 不会更新 profile 里 `dsh-auto-team/package.json` 的版本（仍是旧版 `0.3.7`），宿主界面会继续读旧产物。本机 DSH 内置 pnpm `11.28.5`（PATH 上的 `pnpm --version` 实测为 `10.34.7`，`pnpm` 命令用哪个以本机 shell 为准）。最短路径（仓库先 `pnpm build` 已由 q1 完成，`lib/` 已是 r82 产物）：

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
export REPO="$(pwd)"
cd ~/.dsh/profiles/desktop
pnpm remove dsh-auto-team
pnpm add "file:$REPO"
grep -n '"version"' node_modules/dsh-auto-team/package.json   # 期望："version": "0.3.8"
```

之后重启宿主并刷新 GUI。若 `grep` 只剩 `dependencies` 一行（缺 `dsh.profile.bundles`），按 README「安装」段把 `"dsh-auto-team"` 补进数组再重启。

### 4.2 回滚目标：v0.3.7（r81）

r82 无数据迁移、无 schema 版本变化、无新增持久化字段、无新增 HTTP 路由；只改客户端布局纯函数 `flowLayoutOf`、平移纯函数、`FlowCanvas` 交互/文案、`styles.ts` 的 task-flow 规则、测试与 `lib/client.js`；`src/host/**`、`src/shared/**`、`FlowView` 快照契约、`FlowLayout` 字段、`FlowCanvas` props 未变，无数据不可逆点。回滚风险只在几何/交互/文案层。回滚目标：v0.3.7（含 r77–r81）。

1. **整体回退到 v0.3.7（推荐）**：
   - 若 r82 已单独提交：`git revert <r82 提交>`；若仍在工作树（未提交、且混有并行 run 改动）：**按文件/按 hunk 回退，不要整文件 checkout**。r82 负责的改动：`src/client/viewmodel.ts`（`:3139-3199` 的 `FLOW_DRAG_THRESHOLD`/`FLOW_KEY_STEP`/`flowDragMoved`/`flowPanMaxOf`/`clampFlowPan`/`flowPanByKey`/`flowRoleKeyOf`，`flowLayoutOf` 的角色分列与单列几何/连线段；恢复 r81 的 `lane` 按链路归属与多列几何）；`src/client/views/FlowCanvas.tsx`（平移状态/pointer/key/click 抑制、工具栏/复位按钮、`data-can-pan`/`data-dragging`/`data-resetting`、角色列文案与 aria，恢复 r81 的 `hasLanes`/`hasLinks`、`data-flow-lane-index`、链路文案与图例）；`src/client/styles.ts`（删除 r82 的视口/工具栏/复位/过渡规则，恢复 `overflow-x: auto` 等 r81 规则）；`lib/client.js`（回退源码后必须重跑 `pnpm build` 重建；`lib/index.js` 不因 r82 变化）。把 §1.3 所列 18 个迁移测试文件恢复到 v0.3.7 版本（按 hunk 回退），删除 `test/r82-flow-vertical-pan.test.ts`、`test/r82-flow-vertical-pan-qa.test.ts`。
   - 回退后同步：`package.json` 版本改回 `0.3.7`，两份 README 顶部版本与测试基线改回 `0.3.7` / 2077 例（2075 通过 / 2 skipped）并删掉升级段的新版本号说明，`AGENTS.md` 验证命令注释改回 2077 例并删除 §5 的 R82 条目，删除本任务夹 `03-release-notes.md`（或保留并在顶部标注「已回退」）。
   - 重新安装到 profile（同 §4.1 的 `pnpm remove` + `pnpm add "file:$REPO"`），`grep -n '"version"' node_modules/dsh-auto-team/package.json` 期望 `0.3.7`。
   - 验证：`pnpm typecheck && pnpm test && pnpm build` 退出 0，双产物 `import` 退出 0；仅 r82 回退时测试数应回到 2077 例（2075 通过 / 2 skipped），以回退完成后的实际输出为准。
2. **只回退布局/交互、保留 r82 其它改动**：不可行——r82 的 `FlowLayout` 值语义（角色列、单列几何）与 `FlowStageView.laneRoles` 单元素、`FlowCanvas` 新交互是同一套布局契约，不存在 r81/r82 双布局共存；只能整段回退 `viewmodel.ts` 的 r82 段、`FlowCanvas.tsx`、`styles.ts` 与相关测试，再 `pnpm build`。
3. **紧急止血（不重建即可）**：把 `lib/client.js` 回退到 v0.3.7 产物（从 v0.3.7 提交/备份恢复，例如 `git show <v0.3.7 提交>:lib/client.js > lib/client.js`，需替换为真实提交号），按 §4.1 重新 `pnpm add "file:$REPO"` 并重启宿主，界面即回到 r81 链路布局；此时 `src/` 与 `lib/` 会短暂不一致，事后必须补做第 1 步并 `pnpm build` 对齐。`lib/index.js` 不因 r82 变化，无需回退。

## 5. 范围外 / 已知限制 / 风险

1. **真实浏览器交互未验证**：QA 的运行时用例是自带 hooks 调度器 + 假 DOM 真调 `FlowCanvas.tsx` handler，不是真实浏览器；未验证真实鼠标/触摸/笔拖拽手感与 1:1 像素跟随、`setPointerCapture` 指针移出窗口后的行为、真实 `pointercancel/lostpointercapture` 时序、浏览器合成 `click` 在拖动后的拦截、`touch-action: none` 与页面滚动/触摸手势的实际交互、`180ms` 过渡与 `prefers-reduced-motion` 的实际视觉（`02-qa-report.md` §6）。
2. `requestAnimationFrame` 合并分支与 `ResizeObserver` 尺寸变化回调未被运行时用例走到（node 无 rAF / 仅源码与纯函数覆盖）；未在第二宿主 / 真机 dsh 中启动 UI 截图或人工走查，无视觉回归截图。
3. **行为变化**：原生滚动被拖拽平移取代，画布内滚轮/触摸板手势不再滚动画布；绘制区域 `touch-action: none` 使画布内触摸不滚页面（画布无滚动条，需从画布外滑）；`max-height: 480px` 固定裁切视口（内容不足 480 时按实际高度）；宽屏 L=1、W=1000 时卡宽 976px（不设每卡最大宽）。
4. **同列连线可能重叠**：同角色列所有连线 `x = 列中线`，同列任务多时多条竖线可能共线/部分重叠（卡片 `z-index: 3` 盖住连线 `z-index: 2`，箭头落点仍在目标卡缘）；未做连线避让。
5. **切 run 的 pan 保留**：组件被复用（非重挂载）时 pan 可能保留、仅按新布局夹紧；挂载面本次零改动。
6. **2 例全量 skip**：`R24_REAL_RUN`、`R65_REAL_RUN` 两个真机可选钩子缺省不跑，属既有基线。
7. **并行 run 未验收部分**：工作树里其它改动不在本记录验收范围；回退 `viewmodel.ts`、`FlowCanvas.tsx`、`styles.ts` 与测试时须按 hunk 处理，避免误伤并行改动。
8. **QA 可接受偏差（非阻断）**：`flowPanByKey` 对非有限 `pan` 分量先做 ±24 步进再经 `clampFlowPan` 归一，而非先把分量归 0 再步进；非法输入结果仍有限且在界内，生产路径 `panRef` 来自 `clampFlowPan` 的有限输出（`02-qa-report.md` §7）。未改源码。
