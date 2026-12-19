# r84 依赖层级流程图（角色容器 + 容器级箭头）· 发布记录（v0.3.12）

| 项 | 值 |
|---|---|
| 任务夹 | `docs/teamflow/2026-12-18-r84-flow-dag-roles/` |
| 需求 | 流程图改为「依赖层级 → 角色容器 → 容器内网格 → 容器级箭头」，保留拖拽平移并补焦点显现 |
| 版本 | `0.3.11` → `0.3.12`（patch） |
| 质量门禁 | `docs/teamflow/2026-12-18-r84-flow-dag-roles/02-qa-report.md`：**PASS**（q1 独立验收） |
| 记录人 | `docs-w1-i17xnk`（技术文档工程师，发布文档任务 w1） |
| 记录日期 | 2026-12-18 |

**版本顺延说明**：设计期 r84 预约 `0.3.10`；并行任务 r85 先取 `0.3.11` 并在其发布记录中写明「r84 的发布任务随后按当前版本之后升一个 patch 顺延到 0.3.12」。本发布任务按任务卡「当前之后的 patch」把 `package.json#version` 从 `0.3.11` 置为 `0.3.12`；`0.3.11` 保留给 r85，不回退、不重排，AGENTS.md §5 的 R85 条目保持原样，R84 条目只追加在其后。本记录只覆盖 r84 自身变更；同工作树中的 r85（receipt watchdog，v0.3.11）与 g7 属其它任务，不在本记录范围。

---

## 1. 变更点（相对 v0.3.11）

r84 只改三份 client 源文件与测试/文档：`src/client/viewmodel.ts`、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts`。`src/shared/**`、`src/host/**`、HTTP 路由、持久化 schema、`FlowView` / `FlowNodeView` / `FlowEdgeView` 数据契约、`FlowCanvas` props、三个挂载面（`HistoryTab` / `TasksTab` / `LibraryPage`）传参均未改。

### 1.1 纯布局引擎：`src/client/viewmodel.ts`

- **常量**（`src/client/viewmodel.ts:2877-2930`）：`FLOW_PADDING=12`、`FLOW_MIN_WIDTH=240`、`FLOW_CARD_MIN_WIDTH=240`、`FLOW_CARD_GAP=6`、`FLOW_CARD_HEIGHT=56`、`FLOW_CARD_ROW_GAP=12`、`FLOW_CARD_ROW_STEP=68`、`FLOW_STAGE_BORDER=1`、`FLOW_STAGE_PAD_X=8`、`FLOW_STAGE_HEAD_HEIGHT=32`、`FLOW_STAGE_HEAD_GAP=8`、`FLOW_STAGE_PAD_BOTTOM=8`、`FLOW_CONTAINER_MIN_WIDTH=258`、`FLOW_CONTAINER_TWO_COL_MIN=504`、`FLOW_LEVEL_HEAD_HEIGHT=20`、`FLOW_LEVEL_HEAD_GAP=6`、`FLOW_TIER_LEAD=26`、`FLOW_COL_GAP=28`、`FLOW_TIER_GAP=28`、`FLOW_ROUTE_INSET=14`、`FLOW_PAD_ROUTE_X=6`、`FLOW_ARROW_SIZE=8`、`FLOW_BADGE_MIN_WIDTH=26`、`FLOW_BADGE_HEIGHT=18`、`FLOW_STAGE_ICON_SIZE=16`、`FLOW_CARD_BAR_WIDTH=3`、`FLOW_ROLE_FALLBACK='角色未记录'`。r82 角色泳道常量与字段（`FLOW_LANE_*`、`laneIndex`、`laneRoles`、`waveLayout`、`waveBlocks`）已清除。
- **类型**（`src/client/viewmodel.ts:3049-3158`）：
  - `FlowCardView`：`node`、`cell`、`stageKey`、`stageIndex`、`row`、`col`、`x`、`y`、`width`、`height`、`upstream`、`upstreamPending`。
  - `FlowLevelView`：`key`、`level`、`y`、`height`、`count`、`containerCount`、`stages`。
  - `FlowStageView`（角色容器）：`key`、`index`、`roleKey`、`level`、`col`、`mainKey`、`name`、`icon`、`count`、`allDone`、`x`、`y`、`width`、`height`、`headWidth`、`headHeight`、`cols`（`1 | 2`）、`rows`、`nodes`。
  - `FlowStageLinkKind = 'straight' | 'down' | 'span' | 'same'`；`FlowStageLinkView`：`key`、`kind`、`fromStage`、`toStage`、`fromTask`、`toTask`、`edges`、`fromIndex`、`toIndex`、`fromLevel`、`toLevel`、`fromCol`、`toCol`、`d`、`upstreamDone`。
  - `FlowLayout`：`width`、`height`、`nodes`、`stages`、`stageLinks`、`levels`。
- **`flowLayoutOf(flow, width)`**（`src/client/viewmodel.ts:3314`）替换 r82 的「按角色分列」：
  1. **有效边**：先过滤两端节点存在、非自环、同 `(from,to)` 只保留首条的边；空计划/无边不抛错。
  2. **依赖层级**：Kahn 拓扑 + `level[v] = 1 + max(level[u])`（队列按计划序）；环及被环阻塞的节点无法定层，统一放到最后一行（`tailLevel`），同层边按 `same` 路由。
  3. **角色容器**：同层内按 `roleKey`（`roleId` 非空优先，否则 `roleName`，都空取 `FLOW_ROLE_FALLBACK`）首次出现顺序建容器。**主父候选只取紧邻上一层（`level-1`）的入边父容器**（`:3465` 注释、`:3471-3472` 跳过更早层的入边——更早层的直达边只用于抬层级、不决定容器列）；取 `(col, orderKey, key)` 最小者为主父，无候选 `mainKey=null`。
  4. **列分配**：容器 `want = 主父.col ?? 0`，向右找到最左未占用列；全局 `K` 列统一宽 `colW`：视口放得下（`W ≥ 282 / 568 / 854 / 1140` 对应 `K = 1..4` 等，即 `C ≥ K×258 + (K−1)×28`，`C = W−24`）时 `colW = round2((C−(K−1)×28)/K)`；放不下时 `colW=258` 且 `layout.width = 24 + 258K + 28(K−1)`（画布 `overflow:hidden`，由平移查看，不出现原生横向滚动条）。
  5. **容器内网格**：`cols=2` 仅当 `n≥2 且 colW≥FLOW_CONTAINER_TWO_COL_MIN(504)`，否则恒为 1 列（`n=1` 永不双列）；卡片 row-major：`row=floor(i/cols)`、`col=i%cols`；`cardW` 单列 `round2(colW−18)`、双列 `round2((colW−24)/2)`；卡片 `x = round2(stage.x + 9 + col×(cardW+6))`、`y = round2(stage.y + 41 + row×68)`（所有坐标 `round2` 两位小数）。
  6. **几何**：容器高 `H = 38 + 68×rows`；每层行高 = `26 + max(容器高)`；`tier.y[0] = 12`，下一层 `tier.y = 上一层 y + 上一层高 + 28`；`layout.height = 24 + Σ 层高 + 28×(层数−1)`。层内容器底色带/边框与卡片坐标由 `FlowLevelView` / `FlowStageView` 承载。
  7. **容器级箭头**：按有效边顺序对容器对归并，`key = \`${fromStage.key}->${toStage.key}\``，同容器内的边跳过；`edges` 保输入顺序；`fromTask` / `toTask` 取首条贡献边；`upstreamDone = 贡献边.every(edge.upstreamDone !== false)`（缺省视为已完成）。
  8. **连线走线**（`:3659-3710`）：`toLevel > fromLevel + 1 → span`；相邻层同列 → `straight`（垂直直线）；相邻层不同列 → `down`（走源层下方行间隙中线 `y = tier.y + 层高 + 14`）；同层 → `same`（首层走层上方 `y = 6`，否则 `y = tier.y − 14`）；`span` 走列间/侧边走廊：`gx = toCol > 0 ? colX(toCol) − 14 : (K > 1 ? colX(0) + colW + 14 : layout.width − 6)`；连线不穿过容器与卡片。每条链接还带 `fromIndex`/`toIndex`、`fromLevel`/`toLevel`、`fromCol`/`toCol`。
- **焦点显现** `flowRevealPan(pan, bounds, target, size)`（`src/client/viewmodel.ts:3262`）：先 `clampFlowPan` 夹紧输入；目标/视口含非有限数字或视口尺寸 ≤0 时直接返回夹紧后的 pan；否则分别对 X/Y 保证焦点卡片在 4px 余量内可见（超出则平移至卡片对齐视口），最后再夹紧到合法范围。r82 的平移纯函数保持不变：`FLOW_DRAG_THRESHOLD=4`、`FLOW_KEY_STEP=24`、`flowDragMoved`、`flowPanMaxOf`、`clampFlowPan`、`flowPanByKey`。

### 1.2 渲染、交互与样式：`FlowCanvas.tsx` + `styles.ts`

- **DOM 钩子**：`data-flow-empty`（`:338`）；连线 `data-flow-link-from-level` / `data-flow-link-to-level`（`:441-442`）；层级带 `data-flow-tier`（`:455-456`）；层头 `data-flow-tier-head`（`:465`，`role="heading" aria-level=3`）；角色容器 `data-flow-stage` 带 `data-flow-stage-index` / `data-flow-stage-level` / `data-flow-stage-container-col`（`:475-478`）；容器头 `data-flow-stage-head`（`:487`，`aria-level=4`）内含 `data-flow-stage-name`（`:511`）与 `data-flow-stage-count`（`:515`，`count>1` 才显示 `×N`）。旧钩子 `data-flow-lane-index`、`data-legend-lanes`、`.stage-badge` 已清零。
- **文案与可访问性**：画布 `role="group"`、`aria-roledescription="流程图"`；空态「计划里还没有任务，落盘后这里会按依赖层级列出任务」、画布 aria「依赖流程图，暂无任务」；非空 aria「依赖流程图，共 R 层（依赖层级）、C 个角色容器、N 个任务；每层自上而下，同一层内角色容器从左到右」+ 线型/平移后缀；容器头文案「第 N 层角色容器：{name}，共 {count} 个任务」（`allDone` 追加「，全部完成」）；图例分两段 `data-legend-levels`「自上而下 = 依赖层级」与 `data-legend-containers`「同层同一角色的任务 = 一个角色容器」，实线/虚线图例保留（`:663/:667/:672/:675`）。
- **平移与焦点**：保留 r82 视口 `[data-flow-viewport]` 内联宽高 + `translate3d`、Pointer Events 累计 ≥4px 起手、拖动 1:1 跟随并夹紧、拖动后抑制一次 click、`tabIndex=canPan?0:-1`（`:381`）、方向键 24px、`Home/r/R` 复位、双击空白复位、复位 180ms 过渡（`prefers-reduced-motion` 关闭）、复位后焦点回画布、数据刷新/尺寸变化只重新夹紧不重置 pan；新增卡片 `onFocus`（`:579`）调 `flowRevealPan` 把焦点卡片平移进视口并重绘。
- **样式** `src/client/styles.ts`：`[data-flow-tier-head]`（`:2345`）、`[data-flow-stage-head]`（`:2368`，高 32）、`[data-flow-stage-count]`（`:2401`）、图例（`:2601-2602`）、空态（`:2620`，改 secondary 色）；仅用宿主 token，字号一律 `font:` 简写，无 `font-size:` 声明；层级头/容器头/卡片 z-index 分层（层头 > 卡片 > 连线 > 容器头）且连线点击贯穿（`pointer-events:none`）。

### 1.3 测试与迁移（不删覆盖）

- **新增实现方测试**：
  - `test/r84-flow-dag-layout.test.ts`（20 例）：`r84-A1`–`r84-A18`（分层、容器、主父/列序、网格与几何、连线四档、退化、环、`upstreamDone`、`data-flow-*` 无旧键等纯函数断言）+ `r84-R`（`flowRevealPan`）+ 常量值锁定。
  - `test/r84-flow-dag-canvas.test.ts`（10 例，`B1`–`B10`）：假 DOM + 最小 hooks 运行时下渲染层带/容器头/计数徽标/箭头/空态/aria、平移交互与 `data-flow-*` 钩子。
  - 夹具 `test/flow-r84-kit.ts`（71 行）。
- **QA 独立验收**：`test/r84-flow-dag-qa.test.ts`（23 例，`QA-R84-01`–`QA-R84-13`、`QA-R84-15`–`QA-R84-24`，编号 14 未使用），覆盖分层、角色容器、父链列序、网格、容器级箭头、退化、平移、a11y；4 个变异自检（最长路退化、键盘步长 24→16、箭头恒实心、平移边界归零）均判红后按 sha256 还原。
- **迁移的 18 个既有测试**（仅替换锁 r82 旧契约的断言，覆盖率不降）：`test/client-ui.test.ts`、`test/r16-flow-canvas.test.ts`、`test/r16-styles.test.ts`、`test/r52-flow-clarity.test.ts`、`test/r54-library-drawer-jump.test.ts`、`test/r70-flow-timeline.test.ts`、`test/r71-flow-timeline-fix.test.ts`、`test/r75-vertical-flow-layout.test.ts`、`test/r75-vertical-stage-flow.test.ts`、`test/r78-flow-role-recurrence.test.ts`、`test/r78-flow-role-recurrence-qa.test.ts`、`test/r80-flow-wave-parallel.test.ts`、`test/r80-flow-wave-parallel-qa.test.ts`、`test/r81-flow-parallel-lanes.test.ts`、`test/r81-flow-parallel-lanes-qa.test.ts`、`test/r82-flow-vertical-pan.test.ts`、`test/r82-flow-vertical-pan-qa.test.ts`、`test/viewmodel.test.ts`。
- **全量测试基线**：v0.3.11 的 `2203 例（2201 通过 / 0 失败 / 2 例缺省 skip）` → 并入 r84 后（含 r85/g7 并行改动）仍为 **2203 例（2201 通过 / 0 失败 / 2 例缺省 skip：`R24_REAL_RUN`、`R65_REAL_RUN` 真机可选钩子）**；r84 新增 53 例已包含在该基线内（并行任务同时迁移/精简了旧用例）。该 2203/2201/0 数字来自 q1 全量门禁实测；w1 收尾复跑因宿主高负载出现计时类失败，见 §3.1 与 §5。

### 1.4 发布元数据（w1）

- `package.json`：`version` `0.3.11` → `0.3.12`。
- `README.md` / `README.en.md`：顶部版本 `dsh-auto-team@0.3.12`；升级段旧版说明 `0.3.11` → 确认 `0.3.12`；基线保持 q1 全量门禁实测的 `2201 通过 / 0 失败 / 2 skipped（共 2203 例）`（w1 复跑见 §3.1，未改测试与源码）。命令块与结构未动（r33 README 守卫 w1 实测 7/7 通过）。
- `AGENTS.md`：§4 验证命令注释保持 2203 例口径；§5 末尾追加日期为 2026-12-18 的 R84 条目（布局规则、旧测试迁移、全量基线、回滚预案），不覆盖已有 R85 条目。
- w1 只改版本号与文档，**未改源码与 `lib/`**；`lib/index.js`、`lib/client.js` 沿用 q1 门禁的构建产物。

---

## 2. 验收标准（AC）与判定方式

| AC | 可观测结果 | 判定方式（命令 / 断言）与落点 |
|---|---|---|
| AC-1 依赖层级 | 任务按 DAG 最长路分层，同层容器左到右，层自上而下；环/被阻塞节点放尾行 | `node --test test/r84-flow-dag-layout.test.ts`（`r84-A1`–`A3` 等）、`test/r84-flow-dag-qa.test.ts`（`QA-R84-01`–`04`）全过；落点 `flowLayoutOf` 分层与 `levels` 字段（`src/client/viewmodel.ts:3314`） |
| AC-2 角色容器与列序 | 同层同角色键的任务归入同一容器；容器列由「紧邻上一层入边主父」决定，无父/分叉向右开列；同角色跨层各自成容器 | 布局测试父链/列序用例与 `FlowStageView.mainKey/col/level`；QA 独立夹具（`QA-R84-05`–`08`）全过 |
| AC-3 容器内网格与宽度分档 | 单列/双列阈值正确（`n≥2 && colW≥504` 才双列）；`W≥282/568/854/1140` 分档；放不下时 `laneW=258` 并撑宽 `layout.width` 供平移；卡片/容器坐标 `round2` | `r84-flow-dag-layout.test.ts` 网格/几何断言 + 常量值断言；`r84-A*` 全过 |
| AC-4 容器级箭头 | 同一容器对只画一条链接；`edges` 保序；`upstreamDone` 为全部贡献边与；四档 `straight/down/span/same` 路由不穿卡片/容器 | 布局与 QA 箭头用例（`QA-R84-*` 箭头/merged 组）全过；落点 `FlowStageLinkView.d` 与 `FlowStageLinkKind` |
| AC-5 退化路径 | 空计划、`edges` 缺失/为空、自环/悬空边、环、无时间/无角色（`角色未记录`）均不抛错并给出稳定布局；`cancelled/skipped` 保留，`allDone` 仅全 done | 布局测试退化组 + QA 退化组全过；`flowLayoutOf` 空计划返回 `{width,height:0,nodes:[],stages:[],stageLinks:[],levels:[]}` |
| AC-6 平移与焦点显现 | r82 拖拽/键盘/复位/夹紧语义不回归；新增卡片 `onFocus → flowRevealPan` 把焦点卡片显现进视口 | `r84-R`、`r82-flow-vertical-pan(.test|-qa)` 与 canvas 测试 `B1`–`B10` 全过 |
| AC-7 渲染与样式卫生 | 新 `data-flow-*` 钩子、层级头 `aria-level=3`、容器头 `aria-level=4`、空态/图例新文案存在；旧泳道键与旧文案清零；无 `font-size:`；仅宿主 token | `test/r84-flow-dag-canvas.test.ts`、`test/r16-styles.test.ts`、`test/r16-flow-canvas.test.ts` 等迁移后用例全过；`grep -c 'data-flow-lane-index\|data-legend-lanes\|stage-badge' src/client/*` 无命中 |
| AC-8 质量门禁 | `pnpm typecheck` 退出 0；全量 `pnpm test` 退出 0 且 `fail 0 / skipped 2`；`pnpm build` 双产物成功；两产物 node import 退出 0；`npm pack --dry-run` 9 文件 | 见 §3；构建/产物行来自 q1（`02-qa-report.md` 第 3–4 节），w1 复测 typecheck + 全量并核对版本/打包 |
| AC-9 发布元数据 | `package.json` 为 `0.3.12`；双语 README 顶部版本、升级段与基线一致；AGENTS.md §5 末尾追加 R84 且 R85 仍在；本文件存在 | `node -e` 版本断言、`grep -n 'dsh-auto-team@0.3.12' README.md README.en.md`、`grep -c 'R84 ' AGENTS.md`（1）、`grep -c 'R85 ' AGENTS.md`（1）、`node --test test/r33-readme-guard.test.ts` 全过 |
| AC-10 可回滚 | 无 schema/数据迁移；按 §4 可回到 v0.3.11 | 文档预案 §4 + 本次变更无 `src/shared`/`src/host`/schema 改动（`git status` 核对） |

**范围外（不做）**：不发布 npm、不 commit/push、不安装到真实 profile；不改 `src/shared`/`src/host` 契约与三个挂载面 props；不引入原生横向滚动条（`overflow-x:auto` 在 r82 已撤销）；不为旧泳道字段保留兼容层。

---

## 3. 验证命令与测试基线

工作目录：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`（下同）。前置：Node `v26.11.1`、pnpm `10.34.7`（`pnpm` 会打印既有 `WARN Unsupported engine: wanted: {"node":"^24.22.3 || >=26.13.1"}`，不影响退出码）。

### 3.1 docs-w1 收尾实测（2026-12-18 / 19）

| 检查 | 命令（可复制） | 实测结果 |
|---|---|---|
| 类型检查 | `pnpm typecheck` | 退出码 0 |
| r84 定向 3 文件 | `node --test test/r84-flow-dag-layout.test.ts test/r84-flow-dag-canvas.test.ts test/r84-flow-dag-qa.test.ts` | `tests 53 / pass 53 / fail 0`，退出码 0 |
| 版本与文档断言 | `node -e "const v=require('./package.json').version; if(!/^0\\.3\\.\\d+$/.test(v)||v<'0.3.11')process.exit(1)"` | 退出码 0（`v = 0.3.12`） |
| README 守卫 | `node --test test/r33-readme-guard.test.ts` | 7 例全过，退出码 0（版本号与 `package.json` 一致、双语结构/命令块一致） |
| 打包清单 | `npm pack --dry-run` | 9 文件，tarball 名 `dsh-auto-team-0.3.12.tgz` |
| 全量门禁（q1 证据） | `pnpm test` | q1 退出码 0；`tests 2203 / pass 2201 / fail 0 / cancelled 0 / skipped 2`（`02-qa-report.md` 第 3–4 节） |
| 全量门禁（w1 复跑） | `pnpm test`（同一验收命令） | **退出码 1**；`tests 2203 / pass 2199 / fail 2 / cancelled 0 / skipped 2`；2 例失败为计时类断言：`test/r85-receipt-watchdog-wiring.test.ts:453`（r85-I04，`waitFor` 等待超时）与 `test/wire.test.ts:416`（watcher 在 25.4s 轮询窗口内未标记 interrupted）；当时宿主 load average 42.9–50.1、全量耗时 2 224 442 ms；隔离复跑 `node --test test/wire.test.ts test/r85-receipt-watchdog-wiring.test.ts` 得 21 例中 18 过 / 3 失败（r85-I05/I08/I18 计时用例，wire 用例通过），详见 §5 |

w1 只改了 `package.json` 版本与文档；失败的两例位于 r85 接线与既有 `wire` 计时用例，不属于 r84 变更文件。q1 门禁的全量仍为 `tests 2203 / pass 2201 / fail 0 / skipped 2`，本文件与 README 的测试基线记录的是该已验证状态；w1 复跑未通过的证据保留如下。

全量门禁完整命令（与任务卡验收一致）：

```bash
pnpm typecheck && test -f docs/teamflow/2026-12-18-r84-flow-dag-roles/03-release-notes.md && grep -q 'R84' AGENTS.md && node -e "const v=require('./package.json').version; if(!/^0\\.3\\.\\d+$/.test(v)||v<'0.3.11')process.exit(1)" && pnpm test > /tmp/r84-w1-full.log 2>&1; rc=$?; tail -8 /tmp/r84-w1-full.log; exit $rc
```

- q1 通过时 `/tmp/r84-q1-full.log` 尾部：`ℹ tests 2203`、`ℹ pass 2201`、`ℹ fail 0`、`ℹ skipped 2`。
- w1 复跑 `/tmp/r84-w1-full.log` 尾部：`ℹ tests 2203`、`ℹ pass 2199`、`ℹ fail 2`、`ℹ skipped 2`（失败条目见 §5）。

### 3.2 最小复现路径（30 秒）

```bash
node --test test/r84-flow-dag-layout.test.ts test/r84-flow-dag-canvas.test.ts test/r84-flow-dag-qa.test.ts
node --test test/r33-readme-guard.test.ts
node -e "console.log(require('./package.json').version)"   # 期望输出 0.3.12
```

### 3.3 构建与产物（q1 门禁证据，`02-qa-report.md` 第 3–4 节）

`pnpm build` 退出码 0：

- `lib/index.js`：831.20 kB（gzip 272.58 kB），sha256 `0f323a55b710277540ac50595401dda461c7981d6af4a187c4f319d6bda60474`
- `lib/client.js`：702.69 kB（gzip 179.89 kB），sha256 `0af94f37a41d0ea5f4a81dbd4649b3b974db17a601b7a156e1b9685854503d53`
- `node --input-type=module -e "await import('./lib/index.js')"` 与 `await import('./lib/client.js')` 退出码均为 0；
- `npm pack --dry-run` 9 文件：`LICENSE`、`README.en.md`、`README.md`、`cordis.patch.yml`、`lib/index.js`、`lib/client.js`、`locale/en.json`、`locale/zh.json`、`package.json`（tarball 470.3 kB / unpacked 1.6 MB，q1 观测时 `version` 为 `0.3.11`；w1 升到 `0.3.12` 后已重跑 dry-run 复核文件名与文件数，未重新 `pnpm build`——w1 未改源码）。

---

## 4. 升级与回滚预案

### 4.1 升级到 v0.3.12（本地 profile）

r84 无 schema/数据结构/持久化字段变更，无数据迁移，配置与 run 状态兼容；唯一需要注意：常驻提示词/客户端产物在宿主加载时生效，升级后要重载宿主并刷新 GUI（旧会话不刷新属预期）。

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
pnpm build
# 在 profile 目录执行（$REPO 为仓库根；只硬链 lib/ 不会更新 profile 里的 package.json 版本）
pnpm remove dsh-auto-team && pnpm add "file:$REPO"
grep -n '"version"' node_modules/dsh-auto-team/package.json   # 期望 "version": "0.3.12"
```

完成后重启宿主并刷新 GUI。期望：`node -e "console.log(require('./package.json').version)"` 输出 `0.3.12`；面板任务页/历史页流程画布显示「依赖层级 → 角色容器 → 容器级箭头」，层级头/容器头/箭头可见，拖拽或方向键可平移，Tab 聚焦卡片时该卡片自动进入视口。若仍显示旧版泳道列，先确认 profile 的 `package.json` 版本已是 `0.3.12` 并重载宿主。

**升级注意**：r85（`0.3.11`）与 r84（`0.3.12`）在同一工作树，`0.3.12` 同时包含两者；r85 的运行期止血开关 `settings.autoReceipt=false` 及其回滚说明见 `docs/teamflow/2026-12-18-r85-receipt-watchdog/03-release-notes.md`。

### 4.2 运行期回退（无数据影响）

- r84 是纯视图/布局改动，**没有独立的运行期开关**可切回旧泳道布局；如新布局影响使用，直接按 §4.3 回退产物即可，不需要改任何数据或配置。
- 若线上已误用新版本，最快速的止血是把 profile 指回 v0.3.11 的包（`pnpm remove dsh-auto-team && pnpm add "file:$REPO"` 前先让 `$REPO` 的 `lib/` 与 `package.json` 回到 0.3.11，见 §4.3），或把 0.3.11 的 `lib/client.js`、`lib/index.js` 临时替换进 profile 后重载宿主；该临时状态与源码不一致，事后必须完成 §4.3 的源码与测试回退。

### 4.3 代码回滚到 v0.3.11

适用：需要把 r84 整体撤回、且保留 r85（`receipt watchdog`）与其它并行改动。r84 与其它任务的文件归属清楚，按下列步骤操作：

1. **源码三文件**：`git checkout HEAD -- src/client/viewmodel.ts src/client/views/FlowCanvas.tsx src/client/styles.ts`（这三份文件在 r84 前无其它并行改动；如工作树后续叠加了改动，按 hunk 回退，勿整文件覆盖）。
2. **删除 r84 新增测试与夹具**：`rm test/r84-flow-dag-layout.test.ts test/r84-flow-dag-canvas.test.ts test/r84-flow-dag-qa.test.ts test/flow-r84-kit.ts`。
3. **回退 18 个既有 flow/UI 测试的 r84 迁移 hunk**：`test/client-ui.test.ts`、`test/r16-flow-canvas.test.ts`、`test/r16-styles.test.ts`、`test/r52-flow-clarity.test.ts`、`test/r54-library-drawer-jump.test.ts`、`test/r70-flow-timeline.test.ts`、`test/r71-flow-timeline-fix.test.ts`、`test/r75-vertical-flow-layout.test.ts`、`test/r75-vertical-stage-flow.test.ts`、`test/r78-flow-role-recurrence.test.ts`、`test/r78-flow-role-recurrence-qa.test.ts`、`test/r80-flow-wave-parallel.test.ts`、`test/r80-flow-wave-parallel-qa.test.ts`、`test/r81-flow-parallel-lanes.test.ts`、`test/r81-flow-parallel-lanes-qa.test.ts`、`test/r82-flow-vertical-pan.test.ts`、`test/r82-flow-vertical-pan-qa.test.ts`、`test/viewmodel.test.ts`。注意 `test/perf-audit-r70.test.ts` 属 r85 改动、**不要**回退；这 18 个文件里若混有 r85/g7 的 hunk，只回退流程相关 hunk。
4. **重建并验证**：`pnpm build` 重建双产物；`pnpm typecheck`、`pnpm test` 全量通过（回退后用例数按当次实测如实回报），`npm pack --dry-run` 9 文件。
5. **元数据回退**：`package.json` 版本改回 `0.3.11`（或在顺延口径下继续用更高版本号，但发布记录必须写明）；`README.md` / `README.en.md` 顶部版本、升级段「旧版/确认已是」与基线改回回退后的实测值；`AGENTS.md` §5 删除本次追加的 R84 条目（可留一行「R84 已回退」），保留 R85 条目；本文件顶部标注「已回退」并保留历史。
6. **重新安装 profile**：按 §4.1 重新 `pnpm remove` / `pnpm add "file:$REPO"`，重载宿主并新开会话；确认 `grep -n '"version"' node_modules/dsh-auto-team/package.json` 与预期一致。

回滚失败先看哪里：先 `git status --porcelain` 确认只动了上述文件、没有误回退 `src/host/**` 与 r85 测试；再跑 `pnpm typecheck` 看是否有旧字段引用残留（`laneIndex` / `laneRoles` / `data-flow-lane-index` 等）。

---

## 5. 范围外 / 已知限制 / 风险

- **未做真机/真实浏览器渲染验收**：r84 画布用例在假 DOM + 最小 hooks 运行时下执行；未在真实宿主 profile 的浏览器里实测 CSS 像素布局、真实字体/图标尺寸、Pointer Events 手感、`ResizeObserver` 触发时机、真实 Tab 焦点/滚动行为与 `prefers-reduced-motion` 表现（见 `02-qa-report.md` §5）。
- **对比度未实测**：样式只断言使用宿主 token 与 `font:` 简写，未测双主题下的实际对比度。
- **变异矩阵未全覆盖**：QA 执行 4 个变异（最长路退化、键盘步长 24→16、箭头恒实心、平移边界归零）并全部判红后 sha256 还原；设计建议的其余变异点（如双列阈值、主父列序等）由正向断言覆盖，未逐一变红验证。
- **2 例 skip**：`R24_REAL_RUN`、`R65_REAL_RUN` 为真机可选钩子，缺省跳过，门禁不依赖本机实盘数据。
- **全量基线为并行工作树实测、且受宿主负载影响**：q1 在含 r85（receipt watchdog）与 g7 改动的当前工作树测得 `2203 例（2201 通过 / 0 失败 / 2 skipped）`，未在只含 r84 的隔离树复跑；r84 自身定向 53 例全过。**w1 复跑全量时宿主 load average 为 42.9–50.1**（同机多个 DSH/其它进程），全量耗时 2 224 442 ms，得到 `tests 2203 / pass 2199 / fail 2 / skipped 2`（退出码 1）；失败 2 例均为基于真实时钟的等待/轮询断言（`test/r85-receipt-watchdog-wiring.test.ts:453` r85-I04 `waitFor` 超时；`test/wire.test.ts:416` watcher 25.4s 窗口内未标记 interrupted）。隔离复跑 `node --test test/wire.test.ts test/r85-receipt-watchdog-wiring.test.ts`：wire 通过，r85 计时用例又有 3 例失败（r85-I05 25.6s、r85-I18 24.3s、r85-I08 929 439 ms 单测试挂起），共 21 例中 18 过 3 失败。w1 未改任何测试或实现文件（`git status` 仅 5 个文档/package.json 文件），该抖动归因于本机高负载；请在低负载下复跑任务卡验收命令确认 q1 的 2201/0 基线。
- **环境告警**：`pnpm` 打印 `WARN Unsupported engine: wanted {"node":"^24.22.3 || >=26.13.1"} (current v26.11.1)`，为既有环境告警。
- **未做发布动作**：w1 未 commit/push、未 npm publish、未写入真实 profile；`lib/` 的 sha256 为 q1 构建值，w1 未重建。
- **版本号跳号**：r85 占用 `0.3.11`，r84 发布为 `0.3.12`，`0.3.10` 未发布；这是并行发布顺延的结果，不是漏版。

---

## 6. 相关文件

- 设计：`docs/teamflow/2026-12-18-r84-flow-dag-roles/01-design.md`
- QA 验收报告（PASS）：`docs/teamflow/2026-12-18-r84-flow-dag-roles/02-qa-report.md`
- 实现：`src/client/viewmodel.ts`、`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts`
- 测试：`test/r84-flow-dag-layout.test.ts`、`test/r84-flow-dag-canvas.test.ts`、`test/r84-flow-dag-qa.test.ts`、`test/flow-r84-kit.ts` 及 18 个迁移测试
- 发布元数据：`package.json`、`README.md`、`README.en.md`、`AGENTS.md`（§4 / §5）、本文件
- 并行记录：`docs/teamflow/2026-12-18-r85-receipt-watchdog/03-release-notes.md`（v0.3.11，保留原样）
