# r81 流程图并行流转链路分线（泳道）· 发布记录（v0.3.7）

| 项 | 内容 |
|---|---|
| 版本 | `dsh-auto-team` 0.3.6 → **0.3.7**（patch，`package.json#version` 唯一来源） |
| 日期 | 2026-12-17 |
| 任务夹 | `docs/teamflow/2026-12-17-r81-flow-parallel-lanes/` |
| 依据 | `01-design.md`（设计稿，§1 链路推导 / §3 几何 / §4 连线 / §9 测试计划）、`02-qa-report.md`（v3 QA 独立验收，结论 **PASS**，15 例独立测试 QA01–QA15，6 个变异 M1–M6 均判红后恢复） |
| 记录人 | docs-v4-trk8xt（技术文档工程师） |
| 状态 | **本地发布就绪（工作树）**：版本号、双语 README、AGENTS §5 与本记录已更新；`pnpm typecheck`、全量 `pnpm test` 已在本任务末尾实测通过（见 §3）；`pnpm build` / 双产物 import / `npm pack --dry-run` 证据来自 v3（`02-qa-report.md` §1）。未执行 `git commit`/`push`、未安装到任何 profile、未发布 npm。 |

## 1. 变更点（相对 v0.3.6）

- **并行流转链路分线**（`src/client/viewmodel.ts` 的 `flowLayoutOf`，纯函数，`:3157`）：
  - 新增导出常量 `FLOW_LANE_MIN_WIDTH = 240`（`:2883`，多链路并排时每条链路最小宽 px）、`FLOW_LANE_GAP = 28`（`:2885`，相邻链路水平间距 px）、`FLOW_LANE_ROW_GAP = 28`（`:2887`，同链路相邻卡行垂直间距 px）。保留 `FLOW_PADDING = 12`、`FLOW_MIN_WIDTH = 240`、`FLOW_CARD_MIN_WIDTH = 240`、`FLOW_CARD_GAP = 6`、`FLOW_CARD_HEIGHT = 56`、`FLOW_STAGE_HEAD_HEIGHT = 36`、`FLOW_STAGE_HEAD_GAP = 8`、`FLOW_ARROW_SIZE = 8`。
  - `FlowStageView` 新增 `laneIndex: number`（`:3049`）与 `laneRoles: string[]`（`:3068`）；`FlowStageLinkView` 新增 `kind: 'same' | 'cross'`、`fromTask`、`toTask`、`fromIndex`、`toIndex`。删除 r80 的 `waveBlocks`、`waveLayout`、`FlowWaveLayoutKind`、`fromWave`、`toWave`、`FLOW_STAGE_PARALLEL_MIN`、`FLOW_WAVE_BLOCK_GAP`、`FLOW_STAGE_GAP`、`FLOW_CONNECTOR_INSET`。`FlowLayout` / `FlowView` 字段名与 `FlowCanvas` props 不变。
  - **有效边过滤**：`flow.edges` 中 `from` 与 `to` 都存在且 `from !== to`；同一 `(from,to)` 只保留首次出现的一条。
  - **链路归属**（有有效边时）：按时间排序（`startAt` 升 → `endAt` 升 → 计划序，无时间任务恒排在有时间任务之后）遍历任务。无可归属父（根任务 / 环入口 / 无入边）→ 新开一条链路；否则取可归属父中 `(laneIndex, 父 planIndex)` 最小者为主父：主父 `children` 去重后恰好 1 个 → 追加到主父链路；≥ 2（分叉）→ 新开一条链路。每个任务只进入一条链路、在 `layout.nodes` 只出现一次。
  - **用户核心场景**：`A(前端) → C1(测试)`、`B(后端) → C2(测试)` 得到 2 条并排链路 `[A, C1]`、`[B, C2]`；C1/C2 同角色但 `laneIndex`、`x` 不同，绝不并入同列/同块。`R → A`、`R → B`、`A → C1`、`B → C2` 得到 3 条链路 `[R]`、`[A, C1]`、`[B, C2]`。同一链路上的同角色任务（如 `A(开发) → B(测试) → C(开发)`）仍同列上下排列，链路头 `name` 为相邻去重的 `laneRoles.join(' → ')`（例 `开发 → 测试 → 开发`）。
  - **无有效边退化**（`edges` 缺失 / `undefined` / 非数组 / `[]`，或过滤后 0 条）：按 `roleKeyOf(node) = node.roleId ?? node.roleName ?? '角色未记录'` 的首次出现顺序建泳道（同角色一列），同列按时间排序，`stageLinks = []`；旧快照缺 `edges` 不崩溃、不画连线。
  - `key = lane:${laneIndex}:${entryRoleKey}`（全局唯一），`index = laneIndex`，`displayIndex = pad2(index+1)`，`count` 与 `allDone` 只算本链路（`allDone` 仅全部 `status === 'done'` 为真）；cancelled / skipped 任务仍保留在所属链路。
- **几何与宽度**（`flowLayoutOf`）：
  - 画布宽 `W = max(240, floor(width))`（非法宽归一到 240），`C = W - 24`，`L = stages.length`。
  - `L = 1`：`laneW = C`、`x = 12`、`layout.width = W`（`W = 240` 时 `laneW = 216`，保持单链路既有行为）。
  - `L ≥ 2`：并排最小宽 `minTotal = L × 240 + (L−1) × 28`（需 `C ≥ minTotal`，即 `W ≥ 24 + 240L + 28(L−1)`：L=2 → 532、L=3 → 800、L=4 → 1068、L=5 → 1336）。放得下：`laneWExact = (C − (L−1)×28) / L`，`laneW = round2(laneWExact)`，`x_j = round2(12 + j × (laneWExact + 28))`，`layout.width = W`。放不下：**不竖排/不堆叠**，`laneW = 240`、`x_j = round2(12 + j × 268)`、`layout.width = 24 + 240L + 28(L−1)`（L=2 → 532、L=3 → 800、L=4 → 1068），由既有 `[data-flow-canvas]` 的 `overflow-x: auto` 横向滚动承接。所有链路顶对齐 `y = 12`。
  - 链路内网格：`cols = max(1, floor((laneW + 6) / 246))`、`rows = ceil(n / cols)`、`cardW = round2((laneW − (cols−1)×6) / cols)`、`col` 行优先；卡行顶 `y = 56 + 84 × row`（行距统一 28，r75–r80 的 6 行距不再使用）；链路高 `H = 16 + 84 × rows`（rows=1 → 100、2 → 184、3 → 268）；`layout.height = 24 + max_l(H_l)`（全 1 行 → 124，含 2 行 → 208）；空 `nodes` → `height = 0`。
- **连线**（每条有效边一条 `<path>`，顺序 = 有效边在 `flow.edges` 中首次出现顺序）：
  - `key = ${fromTask}->${toTask}`、`kind = same | cross`（源/目标所在泳道相同与否）、`fromIndex` / `toIndex` = 泳道 `index`、`upstreamDone = edge.upstreamDone !== false`（不取源卡状态或源链路 `allDone`）。
  - 同链路：源卡下缘中点 → 目标卡上缘中点，同 x 直线 `M sx sy L tx ty`，不同 x 走行缝中线折线 `M sx sy V midY H tx V ty`（`midY = 源底 + 14`）；目标在上方或同一行时按设计 §4.1 用对应边缘与走廊。
  - 跨链路：走两列之间 28px 间隙的中线（`gx = 源泳道右缘/左缘 ± 14`），起止于卡片左右缘中点（`y + 28`），`M sx sy H gx V ty H tx`。
- **渲染与样式**（`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts`）：
  - `hasConcurrent` 删除，改为 `hasLanes = layout.stages.length > 1`、`hasLinks = layout.stageLinks.length > 0`（`:98-99`）；链路 wrapper 新增 `data-flow-lane-index`（`:171`），删除 `data-flow-wave-layout` 与 `data-flow-stage-concurrent`「同时」徽标。
  - 文案改为「链路流程」：空态 `计划里还没有任务，落盘后这里会按链路列出任务`；画布 `aria-label` 基础段 `链路流程，共 {L} 条链路、{N} 个任务，每条链路自上而下流转`，有连线追加 `；实线箭头表示上游已完成，虚线表示上游未完成`，多条链路追加 `；并排的多条链路相互并行、各自独立`；链路头 aria `链路 {displayIndex}：{name}，共 {count} 个任务`（`allDone` 追加 `，全部完成`）；`×{count}` 仅 `count > 1` 渲染。
  - 图例 `hasLinks || hasLanes` 时渲染：并行段 `并排的多条链路 = 并行流转，各自独立`、实线段 `实线 = 上游已完成`、虚线段 `虚线 = 上游未完成`，`title` 为可见段以 `；` 连接；画布 `aria`、链路头 `role="heading" aria-level="3"`、卡片原生 `button` 与键盘可达不变。
  - `src/client/styles.ts` 仅删除 r80 的 `[data-region="task-flow"] [data-flow-stage-concurrent]` 规则，不新增样式；沿用宿主 token 与 `font:` 简写；`flow-stage-link` 层 `z-index: 2` < 卡片 `z-index: 3`、头 `1` 不变；旧波次词/属性（`waveBlocks`、`waveLayout`、`fromWave`、`toWave`、`data-flow-wave-layout`、`data-flow-stage-concurrent`、`上一波次`、`hasConcurrent`）清零。
- **测试**：
  - 新增实现方测试 `test/r81-flow-parallel-lanes.test.ts`（22 例）与 QA 独立验收 `test/r81-flow-parallel-lanes-qa.test.ts`（15 例 QA01–QA15，独立夹具 `r81q-*`），共 37 例。
  - 既有 flow 测试迁移（不删覆盖，按 r81 契约改断言）：`test/client-ui.test.ts`、`test/r16-flow-canvas.test.ts`、`test/r52-flow-clarity.test.ts`、`test/r54-library-drawer-jump.test.ts`、`test/r70-flow-timeline.test.ts`、`test/r71-flow-timeline-fix.test.ts`、`test/r75-vertical-flow-layout.test.ts`、`test/r75-vertical-stage-flow.test.ts`、`test/r78-flow-role-recurrence.test.ts`、`test/r78-flow-role-recurrence-qa.test.ts`、`test/r80-flow-wave-parallel.test.ts`、`test/r80-flow-wave-parallel-qa.test.ts`、`test/viewmodel.test.ts`（迁移净 −9 例）。
  - 全量基线 2049 → **2077 例（2075 通过 / 0 失败 / 0 cancelled / 2 skipped）**：2049 + 新增 37 − 迁移 9 = 2077；2 例 skip 仍是缺省不跑的 `R24_REAL_RUN`、`R65_REAL_RUN` 真机可选钩子。
  - QA 变异自检 M1–M6（分叉子任务并回父链路、所有链路 x 固定 12、跨链路连线丢弃、链路左右顺序反转、`upstreamDone` 取源链路 `allDone`、无依赖退化改按时间序建列）全部被独立测试判红后恢复，`src/client/viewmodel.ts` sha256 前后一致（`cb0117a21dd65e02e76c45fef582c780864294ef21ba60d623a638c5bd519482`）。
- **范围与边界**：`src/host/**`、`src/shared/types.ts`、`FlowView`、三个挂载面（`HistoryTab` / `TasksTab` / `LibraryPage`）零改动；`package.json` 只改 `version`（`0.3.6` → `0.3.7`），依赖/lockfile 未动；`README.md`、`README.en.md` 顶部版本与测试基线、`AGENTS.md` 验证命令注释与 §5 条目、本记录同批更新。w4 只改版本号与文档，**未改产品源码、未改 `lib/`**；工作树同时含并行 run（r77–r80 等）未提交改动，本记录只声明 r81 验收范围内的行为与证据。

## 2. 验收标准（AC）与判定方式

判定基线：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`，Node `v26.11.1`，pnpm `10.34.7`。AC-1～AC-13 绑定 `02-qa-report.md` §2 的独立用例；AC-14～AC-16 在本发布任务中判定。每条 QA 用例可复制执行：`node --test test/r81-flow-parallel-lanes-qa.test.ts`（期望退出码 0、`pass 15` / `fail 0`）、`node --test test/r81-flow-parallel-lanes.test.ts`（期望退出码 0、`pass 22` / `fail 0`）。

| AC | 可观测结果 | 判定方式（QA 用例 / 命令） | 结果 |
|---|---|---|---:|
| AC-1 | 并行链路各自成线：A、B 均为根，各只有一个子卡 C1/C2 且同角色；2 条链路 `[A,C1]`、`[B,C2]`，`stageIndex` 不同、`x` 分别 12/414，不存在一列同时含 C1、C2，key 唯一 | QA01、QA12（`test/r81-flow-parallel-lanes-qa.test.ts`） | PASS |
| AC-2 | 同角色跨链路不合块/不并卡；同一链路同角色上下排列不拆列 | QA01、QA02、QA08、QA12 | PASS |
| AC-3 | 链路内按时间顺序自上而下：`R(10) → M(20) → N(30)` 与计划序打乱时仍 y=56/140/224 严格递增；单链路 4 卡 y=56/140/224/308；同角色有时间在前、无时间排尾 | QA02、QA06、QA08 | PASS |
| AC-4 | 链路头/DOM/aria/图例逐值：`data-flow-stage-head`、`data-flow-stage-badge/name/count`、`data-flow-node-role`、`data-flow-legend`、`data-flow-edges path`、`role="group"`、`tabindex`、`aria-hidden`、完整中文 aria 与图例顺序；空态/单链路/多链路/状态混合 4 组后缀按需出现；旧波次词/属性源码清零 | QA13、QA14、QA15 | PASS |
| AC-5 | 跨线连线走泳道间隙走廊：4 条跨线 `d` 逐值（如 `M 260 84 H 274 V 84 H 288`、`M 536 84 H 550 V 84 H 840`）；回边 C2→D `M 414 168 H 400 V 252 H 386`；同链路贴卡边直连 `M 199 112 L 199 140`；全矩阵 `d` 无 NaN、端点落在源/目标卡边缘 | QA04、QA03、QA01、QA10、QA12 | PASS |
| AC-6 | `upstreamDone` 取有效边 `edge.upstreamDone !== false`：A→C1 缺省 true 实线、B→C2 false 虚线；C2 上游摘要 `B`、pending 1；非法/重复边保留首条 `upstreamDone=false` | QA09、QA01、QA10 | PASS |
| AC-7 | 宽度退化：L=2 宽度 320/510/531 → `width=532`、laneW=240、x=12/280；532/560/800/1000 → laneW=240/254/374/474、x=12/294/414/514；L=3 799→800、800→并排；L=4 1000→width=1068；laneW ≥ 216、链路间不重叠、卡片不越出泳道；非法宽度（NaN/±Infinity/0/负数/<240/undefined）归一到 240 | QA05、QA11 | PASS |
| AC-8 | 无依赖 / 旧快照退化：无 `edges` / `edges=[]` / 缺字段 → 布局深度相等，按角色首次出现建列、0 条连线、不抛错；缺 `roleId`/空串/缺 `roleName` 用 `roleName` 或 `角色未记录`，不丢卡 | QA07、QA12 | PASS |
| AC-9 | 无时间 / 部分无时间：同链路有时间在前、无时间排尾，全部无时间按计划序稳定；不进入 startAt 计算、无 NaN | QA08、QA12 | PASS |
| AC-10 | 序号 / key / 计数 / 高度：`key=lane:0:…` 唯一、`displayIndex` 1..L 顺延、`count` 只算本链路、`allDone` 正确；总高 208（2 行）、292（3 行）、376（单链 4 卡）、124（全 1 行）、空流 0；`layout.height = 24 + max(stage.height)`，`layout.nodes` 每卡恰一次、展平=泳道→卡序 | QA01、QA02、QA06、QA08、QA11、QA12 | PASS |
| AC-11 | 状态与上游摘要不回归：cancelled / 运行中任务保留在链路，`count` 计入；`allDone` 只认全部 done；`upstream` 原值保留（重复入边 `A、A、B`，pending 1） | QA09、QA12 | PASS |
| AC-12 | 非法 / 重复依赖：自环、悬空 from/to、重复边不产生重复连线/死循环，`stageLinks` 数量=有效去重边数，`key=from->to` 唯一且顺序=有效边出现顺序；环 `A→B→C→A` 不死循环、每任务恰出现一次、3 条连线 | QA10、QA12 | PASS |
| AC-13 | 源码守卫：`waveBlocks / waveLayout / fromWave / toWave / data-flow-wave-layout / data-flow-stage-concurrent / 上一波次 / hasConcurrent / FLOW_STAGE_PARALLEL_MIN / FLOW_WAVE_BLOCK_GAP` 全 0；flow CSS 所有 font 声明为 `font: var(--dsw-font-…)`、无 `font-size`；`overflow-x: auto`、z-index 连线 2 < 卡片 3；新 `data-flow-stage-link` 等 hooks 存在 | QA15 | PASS |
| AC-14 | 质量门禁与变异自检：`pnpm typecheck` 退出 0；全量 `pnpm test` 退出 0（2077 例 / 2075 通过 / 0 失败 / 2 skipped）；`pnpm build` 双产物；两产物 `import` 退出 0；`npm pack --dry-run` 9 文件含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml`；6 个变异（M1 分叉并回父链路、M2 所有链路 x 固定 12、M3 跨链路连线丢弃、M4 链路左右顺序反转、M5 `upstreamDone` 取源链路 allDone、M6 无依赖退化改按时间序建列）均被独立测试判红后恢复 | 本任务末尾实测 §3.1 + v3 `02-qa-report.md` §1/§3 | PASS |
| AC-15 | 发布元数据同批：`package.json#version` 为 `0.3.7`；`README.md` / `README.en.md` 顶部版本 `dsh-auto-team@0.3.7` 与测试基线（2075 通过 / 2077 例 / 2 skipped，双语一致）；`AGENTS.md` 验证命令注释为 2077 例、§5 有 2026-12-17 R81 条目（含并行链路分线规则、同角色跨链路不合块、连线、退化、迁移测试与新增测试、验证结果）；本记录存在且含「链路」；`node --test test/r33-readme-guard.test.ts` 退出 0 | `grep -q '"version": "0.3.7"' package.json`；`grep -q 'dsh-auto-team@0.3.7' README.md README.en.md`；`test -f docs/teamflow/2026-12-17-r81-flow-parallel-lanes/03-release-notes.md && grep -q '链路' docs/teamflow/2026-12-17-r81-flow-parallel-lanes/03-release-notes.md`；`node --test test/r33-readme-guard.test.ts` | PASS |
| AC-16 | 定向：r81 两个测试文件共 37 例全过（实现方 22 + QA 15） | `node --test test/r81-flow-parallel-lanes.test.ts test/r81-flow-parallel-lanes-qa.test.ts`（期望退出码 0、`tests 37` / `pass 37` / `fail 0`） | PASS |

## 3. 验证命令与测试基线

### 3.1 本任务（w4）收尾实测

工作目录：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`。

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 通过（无输出） |
| `node --test test/r81-flow-parallel-lanes.test.ts` | 0 | `tests 22 / pass 22 / fail 0` |
| `node --test test/r81-flow-parallel-lanes-qa.test.ts` | 0 | `tests 15 / pass 15 / fail 0` |
| `pnpm test > /tmp/r81-v4-full.log 2>&1` | 0 | 尾部实测见下（`/tmp/r81-v4-full.log`） |
| `node --test test/r33-readme-guard.test.ts` | 0 | README 双语版本号与 `package.json` 一致、命令逐字一致 |

全量尾部（`tail -8 /tmp/r81-v4-full.log`）：

```text
ℹ tests 2077
ℹ suites 0
ℹ pass 2075
ℹ fail 0
ℹ cancelled 0
ℹ skipped 2
ℹ todo 0
ℹ duration_ms 14138.489958
```

全量门禁整链（任务卡验收命令原文，期望退出码 0）：

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
pnpm typecheck && test -f docs/teamflow/2026-12-17-r81-flow-parallel-lanes/03-release-notes.md && grep -q '链路' docs/teamflow/2026-12-17-r81-flow-parallel-lanes/03-release-notes.md && pnpm test > /tmp/r81-v4-full.log 2>&1; rc=$?; tail -8 /tmp/r81-v4-full.log; exit $rc
```

### 3.2 可复现的最小验证路径

```bash
# 以下命令都在仓库根执行（前置：Node v26.11.1 / pnpm 10.34.7，已 pnpm install）
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team

# 1) 定向：r81 新增的两个测试文件，期望退出码 0、tests 37 / pass 37 / fail 0
node --test test/r81-flow-parallel-lanes.test.ts test/r81-flow-parallel-lanes-qa.test.ts

# 2) 类型检查，期望退出码 0、无输出
pnpm typecheck

# 3) 结构不变量：r81 常量/字段/文案/清理项存在，期望全部退出码 0
grep -q 'FLOW_LANE_MIN_WIDTH = 240' src/client/viewmodel.ts \
  && grep -q 'FLOW_LANE_GAP = 28' src/client/viewmodel.ts \
  && grep -q 'FLOW_LANE_ROW_GAP = 28' src/client/viewmodel.ts \
  && grep -q 'data-flow-lane-index' src/client/views/FlowCanvas.tsx \
  && grep -q 'data-legend-lanes="parallel"' src/client/views/FlowCanvas.tsx \
  && ! grep -q 'data-flow-stage-concurrent' src/client/views/FlowCanvas.tsx src/client/styles.ts \
  && ! grep -q 'waveBlocks' src/client/viewmodel.ts src/client/views/FlowCanvas.tsx

# 4) 发布元数据一致，期望退出码 0
grep -q '"version": "0.3.7"' package.json \
  && grep -q 'dsh-auto-team@0.3.7' README.md README.en.md \
  && node --test test/r33-readme-guard.test.ts

# 5) 全量：期望退出码 0，尾部 tests 2077 / pass 2075 / fail 0 / skipped 2
pnpm test > /tmp/r81-v4-full.log 2>&1; rc=$?; tail -8 /tmp/r81-v4-full.log; echo "exit=$rc"
```

### 3.3 构建与产物（证据来自 v3，`02-qa-report.md` §1）

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `pnpm build` | 0 | `lib/index.js` 823.53 kB（gzip 270.26 kB）；`lib/client.js` 684.08 kB（gzip 175.25 kB） |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 产物可加载（无输出、无异常） |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 产物可加载（`window.__ModuleLoader__` 守卫成立） |
| `npm pack --dry-run` | 0 | 9 个文件（`package.json`、`LICENSE`、中英两份 README、`cordis.patch.yml`、两份 `lib/`、`locale/en.json`、`locale/zh.json`），含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml` |

基线变化说明：r80（v0.3.6）基线 2049 例（2047 通过 + 2 skip）→ r81（v0.3.7）实测 **2077 例（2075 通过 + 0 失败 + 2 skip）**；新增 r81 测试 37 例（22 + 15），既有 flow 测试迁移净 −9 例，净 +28。

## 4. 回滚预案

r81 无数据迁移、无 schema 版本变化、无新增持久化字段、无新增 HTTP 路由；只改客户端布局纯函数 `flowLayoutOf`、`FlowCanvas` 文案/钩子、删除一条 r80 CSS 规则与 `FlowStageView` / `FlowStageLinkView` 字段（类型层去掉了 r80 旧字段，编译期可感知）；`src/host/**` 与 `src/shared/types.ts` 未动，`FlowView` 快照契约未变。回滚风险只在几何/文案层，无数据不可逆点。回滚目标：v0.3.6（提交 `0a2b563`，含 r77–r80）。

1. **整体回退到 v0.3.6（推荐，一次做完）**：
   - 若 r81 已单独提交：`git revert <r81 提交>`，并删除新增文件 `test/r81-flow-parallel-lanes.test.ts`、`test/r81-flow-parallel-lanes-qa.test.ts`；若仍在当前工作树（未提交、且混有并行 run 改动）：**按文件/按 hunk 回退，不要整文件 checkout**。
   - r81 负责的改动：`src/client/viewmodel.ts`（`:2883-2887` 三个 `FLOW_LANE_*` 常量、`FlowStageView` 的 `laneIndex`/`laneRoles`、`FlowStageLinkView` 的 `kind/fromTask/toTask/fromIndex/toIndex`、`flowLayoutOf` 的链路归属/泳道几何/连线与无依赖退化段，并恢复 r80 的 `waveBlocks`/`waveLayout`/`fromWave`/`toWave` 与 `FLOW_STAGE_*`/`FLOW_WAVE_*`/`FLOW_CONNECTOR_INSET`；**不要**碰 r78/r79 的其它 hunk）；`src/client/views/FlowCanvas.tsx`（`hasLanes`/`hasLinks`、`data-flow-lane-index`、链路/图例/aria 文案，恢复 r80 的 `hasConcurrent`、`data-flow-wave-layout`、「同时」徽标与波次文案）；`src/client/styles.ts`（恢复 `[data-region="task-flow"] [data-flow-stage-concurrent]` 规则）；`lib/client.js`（回退源码后必须重跑 `pnpm build` 重建；`lib/index.js` 不因 r81 变化，但并行 run 的宿主改动仍保留）。把 §1 所列 13 个迁移测试文件恢复到 v0.3.6 版本（与 r78/r79/r80 各自的迁移合并处理，按 hunk 回退），并删除新增的两个 r81 测试文件。
   - 回退后同步：`package.json` 版本改回 `0.3.6`，两份 README 顶部版本与测试基线改回 `0.3.6` / 2049 例（2047 通过 / 2 skipped），`AGENTS.md` 验证命令注释改回 2049 例并删除 §5 的 R81 条目，删除本任务夹 `03-release-notes.md`（或保留并在顶部标注「已回退」）。
   - 验证：`pnpm typecheck && pnpm test && pnpm build` 退出 0，双产物 `import` 退出 0；仅 r81 回退时测试数应回到 2049 例（2047 通过 / 2 skipped），以回退完成后的实际输出为准。
2. **只回退「链路分线」、恢复 r80 波次/角色块并排（等价于方案 1 的布局子集）**：从 `0a2b563` 恢复 `viewmodel.ts` 的 `flowLayoutOf` 及其类型/常量、`FlowCanvas.tsx` 的波次渲染与图例/aria、`styles.ts` 的 `[data-flow-stage-concurrent]` 规则；保留 r81 对新文案的迁移以外的一切改动。注意 r81 删除了 r80 字段兼容层，**必须整段恢复 r80 字段与消费者，不存在双布局共存**；验证以 v0.3.6 的 flow 测试为准。
3. **紧急止血（不重建即可）**：`lib/` 是 profile 的安装源，把 `lib/client.js` 回退到 v0.3.6 产物（`git show 0a2b563:lib/client.js > lib/client.js`）并重装插件，界面即回到 r80 的波次/角色块布局；此时 `src/` 与 `lib/` 会短暂不一致（`src/client/viewmodel.ts` 的 r81 新字段仍被旧产物兼容，旧产物不读），事后必须补做第 1 步并 `pnpm build` 对齐。`lib/index.js` 不因 r81 变化，无需回退。

## 5. 范围外 / 已知限制 / 风险

1. **无真机/无头浏览器视觉验收**：QA 用 `react-dom/server` 求值 JSX 后断言 DOM 属性/文本/路径数，不是浏览器实渲染；未在真实宿主（DeepSeek Harness profile）挂载面板观察多条链路并排、横向滚动、跨线走廊的实际外观与 `ResizeObserver` 量宽行为（沿用 r75–r80 既有局限，`02-qa-report.md` §6）。
2. **无 `getComputedStyle` 对比度/字号实测**：链路头/图例沿用既有宿主 token（正文 `label-primary`、次级 `label-secondary`），未实测 WCAG AA；r81 不新增颜色。
3. **类型层破坏性变更（仅内部）**：删除 `FlowStageView.waveBlocks`、`waveLayout`、`FlowStageLinkView.fromWave`、`toWave`、`FlowWaveLayoutKind`、`FLOW_STAGE_PARALLEL_MIN`、`FLOW_WAVE_BLOCK_GAP`、`FLOW_STAGE_GAP`、`FLOW_CONNECTOR_INSET`；`FlowLayout` 只被 `FlowCanvas` 与测试消费，外部快照只暴露 `FlowView`（未变），故无跨端兼容问题，但任何直接 import 这些符号的代码会在 `pnpm typecheck` 报错。
4. **行为变化**：r80 的窄宽「竖向堆叠（stacked）」分支被移除；多链路放不下时改为**整图横向滚动**（`layout.width > 量宽`），单链路窄宽行为不变。同链路相邻卡行距由 6px 统一为 28px，单链路同样变高（rows=1 仍 100、2 行 184、3 行 268）。
5. **2 例全量 skip**：`R24_REAL_RUN`、`R65_REAL_RUN` 两个真机可选钩子缺省不跑，未在真机环境启用验证。
6. **未做真机键盘焦点/Tab 顺序与横向滚动交互验证**（沿用原生 button 契约，QA 未新增该断言）；未做性能/大任务量基准。
7. **并行 run 未验收部分**：工作树里的 r77–r80 等改动不在本记录验收范围；`viewmodel.ts`、`FlowCanvas.tsx`、`test/*` 含并行 run 的 hunk，回退时须按 hunk 处理（见 §4）。
