# r75 竖向阶段流程 · QA 验收报告（v4）

- 验收人：qa-review-af4zpl（QA 测试工程师，独立于实现）
- 日期：2026-12-16
- 范围：`docs/teamflow/2026-12-16-r75-vertical-stage-flow/01-design.md` §3/§4/§7/§8/§9/§10 对照当前工作树（含 v1 布局引擎、v2 测试同步、v3 FlowCanvas 消费方迁移）
- 结论：**通过**。无阻塞缺陷；4 项变异全部被独立验收测试判红，恢复后复跑全绿。

## 1. 本次 QA 的改动

| 文件 | 性质 |
|---|---|
| `test/r75-vertical-stage-flow.test.ts` | 新增独立验收测试（10 例，元素树渲染 + 纯函数 + 样式源码三层断言） |
| `docs/teamflow/2026-12-16-r75-vertical-stage-flow/02-qa-report.md` | 本报告 |

未修改任何产品源码、未改实现方已有测试。变异自检对 `src/client/viewmodel.ts`、`src/client/styles.ts`、`src/client/views/FlowCanvas.tsx` 的临时改动均以备份回滚，`sha256sum -c` 全部 `OK`，`git status --porcelain` 与基线一致（仅新增上述两个文件所在路径）。

## 2. 验收命令与结果（实际执行，非引用上游）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `node --test test/r75-vertical-stage-flow.test.ts`（定向，收尾复跑） | 0 | tests 10 / pass 10 / fail 0 / skipped 0；duration_ms ≈ 274 |
| `pnpm typecheck` | 0 | `tsc --noEmit` 无输出 |
| `pnpm test > /tmp/r75-v4-full.log 2>&1`（收尾全量） | 0 | tests 1901 / pass 1899 / fail 0 / cancelled 0 / skipped 2（既有真机可选钩子）/ todo 0；duration_ms ≈ 10580 |
| 基线 `pnpm test`（写新测试前） | 0 | tests 1891 / pass 1889 / fail 0 / skipped 2；新增测试使其 +10 |

环境：Node v26.11.1、pnpm 10.34.7（`WARN Unsupported engine` 为仓库既有 expected 告警，不影响）。无长驻进程/端口被本轮 QA 启动。

## 3. AC ↔ 断言判定矩阵

| AC / 设计点 | 可执行判定（`test/r75-vertical-stage-flow.test.ts` 用例） | 防假绿理由（改坏后会不会红） |
|---|---|---|
| 阶段自上而下、首次出现顺序、不重叠 | ①：`flowLayoutOf(demo,296)` 断 `stages.key=['prd-writing','dev','testing']`、`displayIndex 01/02/03`、`y=[12,202,392]`、`H=[162,162,100]`、`height=504`、相邻 `next.y >= prev.y+prev.height+28`；渲染 wrapper 的 `data-flow-stage` 顺序与 `style.top` 升序一致 | M1 反转分组顺序 → 4 例红 |
| 同阶段按列排布、换行、不重叠、不越阶段块 | ②：单阶段 5 卡在 W∈{296,320,509,510,760,1000} 下断言 `row=floor(k/cols)`、`col=k%cols`，卡片两两矩形不相交、左右/底不越阶段块、`width>=240`；760 宽断 `cols=3/rows=2/cardW=241.33`、第二行 `y=y0+62` 且首卡 `x=a0.x`（末行左对齐）；296 宽断 5 行 `H=348`、y 序列；W=240 断 `cardW=216`（设计公式值，不崩） | M2 卡宽 +20px → ②⑤c 红（`296px 卡片右缘 304 越过阶段块右缘 284`） |
| 相邻阶段连接线与箭头路径 | ③：`stageLinks` 长度 2、key 顺序、`d` 精确等于 `M 148 178 L 148 198` / `M 148 368 L 148 388`；解析 `d` 验证 `x=W/2`、`yStart=上阶段底+4`、`yEnd=下阶段顶−4` 并落在间距带内；渲染 `<svg data-flow-edges>` 的 width/height/viewBox/aria-hidden；两枚 marker（done/undone）的 viewBox、refX/refY、8×8、`M 0 0 L 8 4 L 0 8 Z`；每条 path 的 `data-flow-stage-link`、`data-upstream-done`、`markerEnd` 指向对应 marker id；任务级 `data-flow-edge`/`data-from` 计数为 0 | M1 反转顺序使阶段配对错位 → ③ 红 |
| 连线层级可见（卡 > 线 > 头） | ③b：从 `styles.ts` r75 段抽规则断 `node z=3`、`edges z=2`、`head z=1` 且 `3>2>1`；edges 为 absolute/inset 0/overflow visible/pointer-events none；stage wrapper 无 z-index/transform/isolation 等建层叠上下文属性；path 自身无 z-index；done 线 success-primary + dasharray none，undone label-secondary + `6 4` 虚线；done/undone marker fill 不同；legend 非 absolute 且 `margin: 8px 0 0` | M3 卡 z-index 改 1 → ③b 红（`任务卡必须 z-index:3`） |
| 角色名保留可见（r71） | ④：卡片子树中存在 `[data-flow-node-role]` 的 `span`，文本=`cell.roleText`=`flowRoleNameOf(node)` 且非空、title 同、不被 aria-hidden；位于 `[data-flow-line="title"]` 内、在 `[data-flow-sep]`(' · ') 之前及任务标题之前；`data-flow-line="role"` 旧第三行不存在；CSS `max-width:45%`+省略且非 absolute/非隐藏 | M4 hook 改名（等价于移除角色前缀）→ ④ 红（`卡片 t1 缺少可见的角色名前缀`） |
| 阶段头：序号徽标/图标/阶段名/×N | ④：`data-flow-stage-badge` 文本 `01/02/03` 且 aria-hidden；`data-flow-stage-icon` 的 `data-icon`=`doc/code/check`、16×16、stroke currentColor、`focusable=false`、path `d` 精确；stage name 文本与 title；×N 只在 count>1 渲染（2/2/1 → 仅两个 ×2）；head 为 `role=heading aria-level=3` 且 `aria-label="阶段 01：需求，共 2 个任务，全部完成"` 形式、非 button/无 tabIndex/无 onClick | 由 ④ 结构化断言覆盖 |
| 卡片：角色+标题、截断、时长、状态胶囊、↗ | ④：每卡 `button type=button`、`data-status/tone/stage-index/row/col`、`left/top/width/height` 与布局一致；角色名→标题→分隔符顺序；`data-flow-node-title` 文本=`cell.taskTitle`、title=`node.title`；`data-cell="duration"` 文本=`cell.durationText`、`data-duration-state`=`node.duration.state`、title=`durationTitleOf(node.duration)`；状态胶囊 `data-tone`+`title` 与 `statusBadge` 一致、文本=`statusIcon+statusText`（图标 span aria-hidden、整胶囊不隐藏）；↗ 文本 `↗` aria-hidden；阶段头/任务标题两行 DOM 顺序与 `data-flow-line` 钩子；token 不再出现在可见节点；上游徽标 `↑1`/`data-pending` 及 title/aria 上游摘要（t2 `；上游 t1（均已完成）`、t4 `；上游 t2（1 项未完成）`）；CSS title 单行省略（flex:1 1 0/min-width:0/overflow hidden/ellipsis/nowrap）、role `max-width:45%`、meta nowrap+gap 6、胶囊 `margin-left:auto`/`max-width:76px`/gap 2、unavailable 时仅 `visibility:hidden` 仍占 16px、基础规则不隐藏可跳箭头 | ④ 同时锁住内容与样式两层 |
| 空态 / 单阶段 / 全取消 / 无开始时间退化 | ⑤a：空 plan `flowLayoutOf` 深等于 `{width:296,height:0,nodes:[],stages:[],stageLinks:[]}`；渲染仅 section + 一句话 `计划里还没有任务，落盘后这里会按阶段列出任务`，section aria-label `阶段流程`，无画布/图例/连线/按钮。单阶段：`stageLinks=0`、无 legend、画布 aria 为 `阶段流程，共 1 个阶段、3 个任务，自上而下`（无箭头说明）、head aria 不追加「全部完成」、仍渲染 ×3。⑤b：全 cancelled 两阶段 `allDone=false`、连线 `data-upstream-done="false"` 且 markerEnd 以 `undone)` 结尾、三卡可读文本 `⊘已取消`、不 disabled；多阶段 legend 文本含 `实线 = 上一阶段全部完成`/`虚线 = 上一阶段未全部完成`，title 全句，两条 `data-legend-line` solid/dashed，位置在画布之后。⑤c：混合开始时间排序 `n4,n3,n1,n2,n5`（无时间保持计划序在后）、y/height 确定、无 NaN/undefined；全无 startAt 保持计划序；渲染时无时间卡时长原文 `未开始`+state not-started、标题 span 显示 `先计划`、胶囊 `·待派发` | M5 全取消阶段 allDone 写死 true → ①③⑤a⑤b 红（5 例失败）；②⑤c 也覆盖几何 |
| 键盘可达（原生 button、Tab 顺序、focus-visible） | ⑥：所有卡为原生 `button`、`type="button"`、无 disabled/aria-disabled、无 tabIndex=-1、onClick 为函数；全树 `button` 集合=卡片集合（阶段头/连线/↗ 均非 button）；DOM 顺序=阶段→row-major 展平顺序 `layout.nodes`；画布 `tabIndex=-1 role=group` 完整 aria；`[data-flow-node]:focus-visible` 与 `[data-flow-canvas]:focus-visible` 规则含 2px business-primary outline（offset 1px / −2px）；装饰性图标 focusable=false；状态胶囊不整体 aria-hidden | 由 ⑥ 结构与 CSS 规则断言覆盖 |
| 三个挂载面契约未被扩大（无 width/height prop） | 附：`HistoryTab.tsx`/`TasksTab.tsx`/`LibraryPage.tsx` 的 `<FlowCanvas .../>` 只传 `flow`、`onSelectTask`，无 `width=`/`height=` | 静态源码扫描 |
| 回归 | `pnpm test` 1901 例全绿（仅既有 2 例可选真机钩子 skip） | 全量 |

## 4. 变异自检（红证明，独立测试文件）

做法：`cp` 备份→改一行→`node --test test/r75-vertical-stage-flow.test.ts > /tmp/r75-v4-mutN.log 2>&1` 记退出码→`cp` 原样恢复。每次恢复后再继续下一变异；最后 `sha256sum -c` 三文件全 `OK` 并复跑定向测试 10/10 绿。

| # | 变异位置（恢复后工作树行号） | 变异 | 退出码 | 失败用例 / 断言尾部 |
|---|---|---|---|---|
| M1 | `src/client/viewmodel.ts:3239` 前 | 建阶段前插入 `groups.reverse()`（阶段顺序反转） | 1 | tests 10 / pass 6 / fail 4；①③④⑤b 红，首条 `Expected values to be strictly deep-equal` |
| M2 | `src/client/viewmodel.ts:3192` | `cardW` 计算末尾 `+ 20`（卡片越界/重叠） | 1 | tests 10 / pass 8 / fail 2；②⑤c 红，`AssertionError [ERR_ASSERTION]: 296px 卡片右缘 304 越过阶段块右缘 284` |
| M3 | `src/client/styles.ts:2358-2360` | `[data-region="task-flow"] [data-flow-node]` 的 `z-index: 3` → `1` | 1 | tests 10 / pass 9 / fail 1；③b 红，`AssertionError [ERR_ASSERTION]: 任务卡必须 z-index:3` |
| M4 | `src/client/views/FlowCanvas.tsx:289` | `data-flow-node-role` → `data-flow-node-role-x`（角色名前缀丢失） | 1 | tests 10 / pass 9 / fail 1；④ 红，`AssertionError [ERR_ASSERTION]: 卡片 t1 缺少可见的角色名前缀 [data-flow-node-role]（r71 角色名保留）` |
| M5 | `src/client/viewmodel.ts:3266` | `allDone: group.entries.every(status==='done')` → `allDone: true` | 1 | tests 10 / pass 5 / fail 5；①③⑤a⑤b 红（全取消被当完成、图例/连线语义错），首条 `Expected values to be strictly deep-equal` |

## 5. 缺陷

**无未关闭缺陷。** 未发现可复现的实现缺陷（症状/根因/复验命令三段式不适用）。

过程记录（测试侧，不是实现缺陷）：新验收测试首轮有 4 处断言把设计/契约读错——(a) W=240 时按公式 cardW=216，误当 `<240` 即失败；(b) `z-index:2` 在连接线父层 `[data-flow-edges]` 而非 path 自身，误对 path 要求 z-index；(c) `jump.title`（=cell.title）按设计不含状态词，状态在 `cell.label`/aria-label 中，误要求 title 含 statusText；(d) 上游摘要分隔符为 `；上游 t1（均已完成）`，误写成 `上游：`。均按 `01-design.md` 与现有契约修正了测试断言，实现未改；修正后 10/10 绿并通过 M1–M5 变异验证。另修正首稿里一处嵌套反引号模板字符串的语法错误与 3 处无效断言（已删除）。

## 6. 未验证项 / 环境限制

- **真实浏览器与真实宿主页面**：未在宿主 Web GUI 或 headless 浏览器里实测三处挂载面（HistoryTab / TasksTab / LibraryPage）的像素呈现。本文件没有 jsdom，FlowCanvas 通过 TypeScript 转译 + React shim 直接求值元素树（`useLayoutEffect`/`useEffect`/`useState`/`useRef` 为 stub，`useMemo` 直调），因此「渲染结果」= 元素树返回值，不是浏览器 DOM。
- **ResizeObserver / 首帧宽度回填**：v3 源码中 `clientWidth` + `ResizeObserver(contentRect.width)` 仅在本轮通过静态读码确认；未实测容器宽变化后的重排时序、首帧闪烁或 observer 泄漏。
- **真实键盘行为**：⑥ 只断言了元素结构（原生 button、type=button、未禁用、无 tabIndex=-1）、布局展平后的 DOM 顺序与 `:focus-visible` CSS 规则存在；未用真实键盘验证 Tab 序列、Enter/Space 触发、卡片被过滤后焦点恢复回画布，亦未验证 axe/读屏实际朗读。
- **对比度**：未用 `getComputedStyle`/axe 实测 done/undone 箭头、状态文本、focus ring 的对比度；仅核对均用宿主 token 且无硬编码颜色（v3 审查结论）。
- **窄屏真实渲染**：纯函数覆盖 240（最小）、296、320、509、510、760、1000 宽；未在浏览器实测滚动条出现后 `clientWidth` 与舍入边界（296/320 与 510 临界列数）。
- **全量 2 例 skipped**：为仓库既有真机可选钩子，与本需求无关。
- **变异自检边界**：M1–M5 是定点单行变异，不能证明任意实现错误都会被抓住；测试断言的是设计契约（顺序、几何公式、DOM 钩子、CSS 声明、状态单一来源），不是截图级外观。

## 7. 复跑指引与清理

- 定向复跑：`node --test test/r75-vertical-stage-flow.test.ts`（期望 tests 10 / pass 10 / fail 0，退出码 0）。
- 全量：`pnpm test`（期望 tests 1901 / pass 1899 / fail 0 / skipped 2，退出码 0）。
- 类型：`pnpm typecheck`（退出码 0）。
- 本轮 QA 未启动任何常驻进程、监听端口或开发服务；变异前后的备份目录与 `/tmp/r75-v4-*.log` 临时输出已清理，未留下未恢复的源码改动（`sha256sum -c` 三文件 OK，`git status --porcelain` 与基线相比只多出新测试与报告/设计目录）。
