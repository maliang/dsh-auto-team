# r80 流程图同一波次内并行角色块并排 · 发布记录（v0.3.6）

| 项 | 内容 |
|---|---|
| 版本 | `dsh-auto-team` 0.3.5 → **0.3.6**（patch，`package.json#version` 唯一来源） |
| 日期 | 2026-12-17 |
| 任务夹 | `docs/teamflow/2026-12-17-r80-flow-wave-parallel/` |
| 依据 | `01-design.md`（设计稿，P01–P19 验收点）、`02-qa-report.md`（w3 QA 独立验收，结论 **PASS**，20 例独立测试，7 个变异均判红后恢复） |
| 记录人 | docs-w4-pqlyxm（技术文档工程师） |
| 状态 | **本地发布就绪（工作树）**：版本号、双语 README、AGENTS §5 与本记录已更新；`pnpm typecheck`、全量 `pnpm test` 已在本任务末尾实测通过（见 §3）；`pnpm build` / 双产物 import / `npm pack --dry-run` 证据来自 w3（`02-qa-report.md` §2）。未执行 `git commit`/`push`、未安装到任何 profile、未发布 npm。 |

## 1. 变更点（相对 v0.3.5）

- **同一波次多角色块并排**（`src/client/viewmodel.ts`）：
  - 新增导出常量 `FLOW_STAGE_PARALLEL_MIN = 240`（`:2883`，并排时单个角色块的最小宽度 px）与 `FLOW_WAVE_BLOCK_GAP = 6`（`:2885`，同波并排块之间的水平间距 px）；`FLOW_PADDING = 12`、`FLOW_STAGE_GAP = 28`、`FLOW_CONNECTOR_INSET = 4`、`FLOW_CARD_MIN_WIDTH = 240` 等沿用值不变。
  - 新增类型 `FlowWaveLayoutKind = 'single' | 'parallel' | 'stacked'`（`:3047`）；`FlowStageView` 新增 `waveBlocks: number`（本波块数 m）与 `waveLayout: FlowWaveLayoutKind`（`:3071-3073`）；`FlowStageLinkView` 新增 `fromWave` / `toWave`（`:3080-3082`，相邻波次序号，`toWave === fromWave + 1`）。旧字段语义不变：`fromIndex` 仍是源波最后一块的 `stage.index`，`toIndex` 仍是目标块 `stage.index`。`FlowLayout` / `FlowView` 契约不变。
  - `flowLayoutOf` 的逐块几何（`:3273` 起）：波内块数 `m > 1` 且 `C ≥ m × FLOW_STAGE_PARALLEL_MIN + (m−1) × FLOW_WAVE_BLOCK_GAP` 时该波为 `parallel`（`m=2` 需 W ≥ 510、`m=3` 需 W ≥ 756、`m=4` 需 W ≥ 1002、`m=5` 需 W ≥ 1248）；块宽 `blockW = round2((C − (m−1) × 6) / m)`，块 `x_j = round2(12 + j × (blockW + 6))`、同波所有块 `y = waveY`（顶对齐）；块内列数按块宽重算 `blockCols = max(1, floor((blockW + 6) / 246))`、`cardW = round2((blockW − (blockCols−1) × 6) / blockCols)`；块高 `H = 36 + 8 + rows × 56 + (rows−1) × 6`，并排波高 `waveH = max_j(H_j)`，下一波 `y = waveY + waveH + 28`。`m = 1` 的波 `x = 12`、`width = C`、几何与 r78 逐值一致。
  - **宽度不足退化竖排**：`m > 1` 但宽度不够阈值时该波为 `stacked`，每块 `x = 12`、`width = C`，首块 `y = waveY`、其后逐块 `y = 上一块 y + 上一块 H + 28`，`waveH = ΣH_j + (m−1) × 28`；只退化该波，同图其它满足阈值的波仍并排。块内排序、`stage.key = wave:role`、`index`/`displayIndex`（全局顺延）、`count`/`allDone`（只算本块）、图标/角色名均沿用 r78。
  - **跨波连线**（`:3355` 起）：相邻波次从源波底中线 `(W/2, 源波底 + 4)` 分叉到下一波每块顶中线 `(块中心 x, 块 y − 4)`；目标波为 `stacked` 时只连首块；同波块间零连线；`upstreamDone` 仍取**源波整波** `every(status === 'done')`，不取源最后一个块的 `allDone`；线只在两波间 20px 空带内（`FLOW_STAGE_GAP = 28`、两端各内缩 4）。
- **渲染与「同时」语义**（`src/client/views/FlowCanvas.tsx`、`src/client/styles.ts`）：
  - 新增 `hasConcurrent = layout.stages.some((stage) => stage.waveBlocks > 1)`（`FlowCanvas.tsx:98`）；阶段块新增 `data-flow-wave-layout={stage.waveLayout}`（`:167`）；阶段头 aria 在 `stage.waveBlocks > 1` 时追加 `，与同波次其他 N 块同时进行`（`:181`）。
  - `stacked` 波每块头渲染可见「同时」徽标 `data-flow-stage-concurrent`（`aria-hidden="true"`，位置在角色名后、数量前，`:206-210`）；`parallel` 不渲染徽标（靠并排 + aria + 图例）。
  - 图例在有连线或 `hasConcurrent` 时渲染（`:345` 起）：仅同时时文段 `并排或标「同时」的阶段块 = 同一波次同时进行`；同时 + 连线时 title 用「；」拼接既有实线/虚线段与同时段；画布 aria 在 `hasConcurrent` 时追加 `；并排或标「同时」的阶段块属于同一波次，同时进行`（无连线无同波多块时保持 r78 原串）。旧 DOM 钩子与 `上一波次` 文案全部保留，FlowCanvas 无 `上一阶段` 残留。
  - `src/client/styles.ts:2358` 新增 `[data-region="task-flow"] [data-flow-stage-concurrent]` 规则，字号用宿主 token 简写 `font: var(--dsw-font-xxxs-11, 11px/16px sans-serif)`（不加 `font-size`）。
- **测试**：
  - 新增 `test/r80-flow-wave-parallel.test.ts`（实现方，21 例 `r80①`–`r80㉑`）与 `test/r80-flow-wave-parallel-qa.test.ts`（QA 独立验收，20 例 `QA01`–`QA20`，独立夹具角色 `arch/ops/sec`，硬编码期望几何与文案，不复刻实现方断言）。
  - 既有 flow 测试迁移（不删覆盖，改为按 `waveLayout` 分档断言并补新字段）：`test/r78-flow-role-recurrence-qa.test.ts`、`test/r52-flow-clarity.test.ts`、`test/r71-flow-timeline-fix.test.ts`、`test/r16-flow-canvas.test.ts`、`test/viewmodel.test.ts`；迁移净增 0 例。
  - 全量实测 **2049 例 = 2047 通过 + 0 失败 + 0 cancelled + 2 skipped**（缺省 skip 的是 `R24_REAL_RUN`、`R65_REAL_RUN` 两个真机可选钩子）；基线 r79 的 2008 → 2049 = 2008 + 41（r80 新增 21 + 20）。
- **文档/元数据**：`package.json` 版本 `0.3.5` → `0.3.6`（仅 `version` 字段，依赖/lockfile 未动）；`README.md`、`README.en.md` 顶部版本同步为 `dsh-auto-team@0.3.6`、测试基线同步为「2047 通过 / 2049 例 / 2 skipped」；`AGENTS.md` 验证命令注释的用例数同步为 2049，§5 追加本条目；本发布记录。`AGENTS.md` 文末 TeamFlow 托管区未动。
- **范围提示**：工作树同时含并行 run（r77、r78、r79 等）未提交改动；本记录只声明 r80 验收范围内的行为与证据。w4 只改版本号与文档（`package.json`、`README.md`、`README.en.md`、`AGENTS.md`、本记录），**未改产品源码、未改 `lib/`**。r80 的宿主侧零改动（`src/host/**`、`src/shared/types.ts`、`adapters.ts` 不动），`lib/client.js` 由 w3 的 `pnpm build` 重建（683.91 kB / gzip 175.37 kB），`lib/index.js` 未因 r80 变化（823.53 kB，来自 r79 及更早）。

## 2. 验收标准（AC）与判定方式

判定基线：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`，Node `v26.11.1`，pnpm `10.34.7`。AC-1～AC-11 绑定 `02-qa-report.md` §1 的独立用例；AC-12～AC-14 在本发布任务中判定。每条均可复制执行：`node --test test/r80-flow-wave-parallel-qa.test.ts`（期望退出码 0、`pass 20` / `fail 0`）。

| AC | 可观测结果 | 判定方式（QA 用例 / 命令） | 结果 |
|---|---|---|---:|
| AC-1 | 同波 `m > 1` 且宽度达到阈值时横向并排：x 不同、y 相同、块宽均分 `blockW = round2((C − (m−1)×6)/m)`、相邻块间隙 6；阈值表 m=2@509/510、m=3@755/756、m=4@1000/1002（1001 为 stacked）、m=5@1247/1248，临界块宽 = 240 | QA01、QA02、QA03（`test/r80-flow-wave-parallel-qa.test.ts`） | PASS |
| AC-2 | 块内列数/卡宽按块宽重算（`blockCols`/`cardW`），卡片不越出所在块、卡间与块间两两不重叠 | QA02、QA05 | PASS |
| AC-3 | 波高 = 最高块 `max_j(H_j)`（首块矮、次块高反例成立），下一波 y 让过最高块底 +28；总高 = 末波底 + 12 | QA01、QA02、QA06 | PASS |
| AC-4 | 宽度不足（W=296 等）该波退化竖排：块全宽 `x=12, width=C`、y 按 `上一块 H+28` 逐块累加、`waveLayout='stacked'` 且 `waveBlocks=m` 仍在；退化块内仍按全宽重算列数（W=510 m=3 时 `cols=2/cardW=240`），不锁 1 列 | QA04、QA05 | PASS |
| AC-5 | 退化只影响该波：同图可同时出现 `parallel → stacked → single`，y/总高逐波衔接 | QA06、QA13 | PASS |
| AC-6 | 跨波连线分叉：波0单块 → 波1并排两块时 2 条线共享源锚点 `(W/2, 源波底+4)`、各自终点 `(块中心, 目标 y−4)`；`fromWave/toWave/fromIndex/toIndex` 与 `d` 逐值成立；并排源波锚点取最高块底（波底） | QA07、QA01 追加反例 | PASS |
| AC-7 | `upstreamDone` = 源波整波全部 done：源块 done 但同波另一块未完成时，两条分流线均为 `false`（虚线） | QA08 | PASS |
| AC-8 | 目标波退化（stacked）时只连首块，后续堆叠块无入线；同波块间零连线；线只在波间 20px 空带内、不穿过任何卡片 | QA09、QA10 | PASS |
| AC-9 | 同波同角色多任务仍合并为一块多卡；同角色跨波各自成块（key 含波次前缀），`displayIndex` 全局顺延、key 唯一、`count`/`allDone` 只算本块、icon/name/roleId 按块首卡 | QA11、QA14、QA15 | PASS |
| AC-10 | 单块波与 r78 不回归：W=296 单块波几何/连线 `d`/`fromIndex`/`toIndex`/`key`/`upstreamDone` 逐值一致，仅新增字段；纯函数不改入参、两次调用相等、`stages.flatMap(nodes) === layout.nodes`、空计划精确形状、宽度归一化（<240/NaN/Infinity → 240）；displayIndex 到三位数（100 波末块 `'100'`，总高 12796） | QA12、QA13、QA14、QA15、QA16 | PASS |
| AC-11 | 渲染与样式：并排 W=760 无「同时」徽标、阶段头 aria 带同时后缀、图例/画布 aria 逐字、2 条分支 `<path>`；退化 W=296 每块渲染可见「同时」徽标（`aria-hidden="true"`，名字后数量前）、图例仅同时文段、画布 aria 无箭头后缀；单块/仅连线回归 r78 文案；`[data-flow-stage-concurrent]` 使用 `font: var(…)` 简写且位于 flow 段；FlowCanvas 无「上一阶段」残留 | QA17、QA18、QA19、QA20 | PASS |
| AC-12 | 质量门禁与变异自检：`pnpm typecheck` 退出 0；全量 `pnpm test` 退出 0（2049 例 / 2047 通过 / 0 失败 / 2 skipped）；`pnpm build` 双产物；两产物 `import` 退出 0；`npm pack --dry-run` 9 文件含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml`；7 个变异（M1 并排改回竖排、M2 块宽固定/忘减 gap、M3 连线只连首块、M4 退化阈值 240→230、M5 `upstreamDone` 取源块、M6 波高取首块、M7 退化块内列数锁 1）均被独立测试判红后恢复（`origSha == restoredSha == 3f3abe3967e9aed0c0e26ad83b29a32cb87b677b283785b230264aee686ce61e`） | 本任务末尾实测 §3.1 + w3 `02-qa-report.md` §2–§3 | PASS |
| AC-13 | 发布元数据同批：`package.json#version` 为 `0.3.6`；`README.md` / `README.en.md` 顶部版本 `dsh-auto-team@0.3.6` 与测试基线（2047 通过 / 2049 例 / 2 skipped，双语一致）；`AGENTS.md` 验证命令注释为 2049 例、§5 有 2026-12-17 R80 条目（含并排规则、退化阈值、连线、迁移测试与新增测试、验证结果）；本记录存在且含「并排」；`node --test test/r33-readme-guard.test.ts` 退出 0 | `grep -q '"version": "0.3.6"' package.json`；`grep -q 'dsh-auto-team@0.3.6' README.md README.en.md`；`test -f docs/teamflow/2026-12-17-r80-flow-wave-parallel/03-release-notes.md && grep -q '并排' docs/teamflow/2026-12-17-r80-flow-wave-parallel/03-release-notes.md`；`node --test test/r33-readme-guard.test.ts` | PASS |
| AC-14 | 定向：r80 两个测试文件共 41 例全过（实现方 21 + QA 20） | `node --test test/r80-flow-wave-parallel.test.ts test/r80-flow-wave-parallel-qa.test.ts`（期望退出码 0、`tests 41` / `pass 41` / `fail 0`） | PASS |

## 3. 验证命令与测试基线

### 3.1 本任务（w4）收尾实测

工作目录：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`。

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 通过（无输出） |
| `node --test test/r80-flow-wave-parallel.test.ts test/r80-flow-wave-parallel-qa.test.ts` | 0 | `tests 41 / pass 41 / fail 0`（实现方 21 + QA 20） |
| `pnpm test > /tmp/r80-w4-full.log 2>&1` | 0 | `tests 2049 / pass 2047 / fail 0 / cancelled 0 / skipped 2 / todo 0` |
| `node --test test/r33-readme-guard.test.ts` | 0 | README 双语版本号与 `package.json` 一致、命令逐字一致（7 例） |

### 3.2 可复现的最小验证路径

```bash
# 以下命令都在仓库根执行（前置：Node v26.11.1 / pnpm 10.34.7，已 pnpm install）
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team

# 1) 定向：r80 新增的两个测试文件，期望退出码 0、tests 41 / pass 41 / fail 0
node --test test/r80-flow-wave-parallel.test.ts test/r80-flow-wave-parallel-qa.test.ts

# 2) 类型检查，期望退出码 0、无输出
pnpm typecheck

# 3) 结构不变量：并排常量与退化阈值 / 新字段在几何与渲染两处存在，期望全部退出码 0
grep -q 'FLOW_STAGE_PARALLEL_MIN = 240' src/client/viewmodel.ts \
  && grep -q 'FLOW_WAVE_BLOCK_GAP = 6' src/client/viewmodel.ts \
  && grep -q 'data-flow-stage-concurrent' src/client/views/FlowCanvas.tsx \
  && grep -q 'data-flow-wave-layout={stage.waveLayout}' src/client/views/FlowCanvas.tsx

# 4) 全量：期望退出码 0，尾部 tests 2049 / pass 2047 / fail 0 / skipped 2
pnpm test > /tmp/r80-w4-full.log 2>&1; rc=$?; tail -8 /tmp/r80-w4-full.log; echo "exit=$rc"
```

### 3.3 构建与产物（证据来自 w3，`02-qa-report.md` §2）

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `pnpm build` | 0 | `lib/index.js` 823.53 kB（gzip 270.26 kB）；`lib/client.js` 683.91 kB（gzip 175.37 kB） |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 产物可加载（无输出、无异常） |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 产物可加载（`window.__ModuleLoader__` 守卫成立） |
| `npm pack --dry-run` | 0 | 9 个文件，含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml` |

基线变化说明：r79（v0.3.5）基线 2008 例（2006 通过 + 2 skip）→ r80（v0.3.6）实测 **2049 例（2047 通过 + 0 失败 + 2 skip）**；新增 r80 测试 41 例（21 + 20），既有 flow 测试迁移净增 0 例。

## 4. 回滚预案

r80 无数据迁移、无 schema 版本变化、无新增持久化字段、无新增 HTTP 路由；只改客户端布局纯函数、Canvas 文案/徽标与一条 CSS 规则，`src/host/**` 与 `src/shared/types.ts` 未动；`FlowStageView` / `FlowStageLinkView` 新增字段为加法变更，旧消费方忽略即可。回滚风险只在几何/文案层，无数据不可逆点。

1. **整体回退到 v0.3.5（推荐，一次做完）**：
   - 若 r80 已单独提交：`git revert <r80 提交>`，并删除新增文件 `test/r80-flow-wave-parallel.test.ts`、`test/r80-flow-wave-parallel-qa.test.ts`；若仍在当前工作树（未提交、且混有并行 run 改动）：**按文件/按 hunk 回退，不要整文件 checkout**。
   - r80 负责的改动：`src/client/viewmodel.ts`（仅 `FLOW_STAGE_PARALLEL_MIN`/`FLOW_WAVE_BLOCK_GAP` 两个导出常量、`FlowWaveLayoutKind`、`FlowStageView` 的 `waveBlocks`/`waveLayout`、`FlowStageLinkView` 的 `fromWave`/`toWave`、`flowLayoutOf` 的并排/退化几何与分叉连线那几段；**不要**碰 r78 的波次分组与 r79 的 `buildRunDetail` 改动）；`src/client/views/FlowCanvas.tsx`（`hasConcurrent`、`data-flow-wave-layout`、阶段头 aria 同时后缀、「同时」徽标、图例同时文段与画布 aria 后缀；保留 r78 的「上一波次」文案）；`src/client/styles.ts`（仅删除 `[data-region="task-flow"] [data-flow-stage-concurrent]` 规则）；`lib/client.js`（回退源码后必须重跑 `pnpm build` 重建；`lib/index.js` 不因 r80 变化，但并行 run 的宿主改动仍保留）。把 `test/r78-flow-role-recurrence-qa.test.ts`、`test/r52-flow-clarity.test.ts`、`test/r71-flow-timeline-fix.test.ts`、`test/r16-flow-canvas.test.ts`、`test/viewmodel.test.ts` 的 r80 迁移断言恢复到 r79 版本（与 r78/r79 各自的迁移合并处理，按 hunk 回退）。
   - 回退后同步：`package.json` 版本改回 `0.3.5`，两份 README 顶部版本与测试基线改回 `0.3.5` / 2008（2006 通过 / 2 skipped），`AGENTS.md` 验证命令注释改回 2008 例并删除 §5 的 r80 条目，删除本任务夹 `03-release-notes.md`（或保留并在顶部标注「已回退」）。
   - 验证：`pnpm typecheck && pnpm test && pnpm build` 退出 0，双产物 `import` 退出 0；仅 r80 回退时测试数应回到 2008 例（2006 通过 / 2 skipped），以回退完成后的实际输出为准。
2. **只回退「同时」语义渲染（保留并排）**：恢复 `src/client/views/FlowCanvas.tsx` 中「同时」徽标、阶段头 aria 后缀、图例同时文段、`hasConcurrent` 与画布 aria 后缀，以及 `styles.ts` 的 `[data-flow-stage-concurrent]` 规则，并让 `data-flow-wave-layout` 不再渲染；`viewmodel.ts` 的几何与 `waveBlocks`/`waveLayout` 字段保留（纯数据，不影响旧渲染）。副作用：退化竖排时不再有可见「同时」提示，同波语义只剩图例缺失后的空间位置——**不推荐长期停留在此状态**。
3. **紧急止血（不重建即可）**：`lib/` 是 profile 的安装源，把 `lib/client.js` 回退到 v0.3.5 产物并重装插件（以 git 历史中 v0.3.5 对应的 `lib/client.js` 为准；r80 重建版为 683.91 kB），界面即回到 r78/r79 的竖排布局；此时 `src/` 与 `lib/` 会短暂不一致（`src/client/viewmodel.ts` 的新字段仍被旧产物兼容，旧产物不读），事后必须补做第 1 步并 `pnpm build` 对齐。

## 5. 范围外 / 已知限制 / 风险

1. **无真机/无头浏览器视觉验收**：QA 用 `react-dom/server` 求值 JSX 后断言 DOM 属性/文本/路径数，不是浏览器实渲染；未在真实宿主（DeepSeek Harness profile）挂载面板观察并排/退化实际外观、`ResizeObserver` 量宽与横向滚动行为（沿用 r75/r78 既有局限）。
2. **无 `getComputedStyle` 对比度/字号实测**：「同时」徽标对比度按设计复用 `label-secondary` on `bg-layer-1`，未实测 WCAG AA。
3. **320px 侧栏路径**：`W≈296` 时任意多块波必然退化竖排（并排阈值 m=2 为 W≥510），并排外观只在更宽画布生效；退化后靠「同时」徽标与 aria/图例保语义。
4. **2 例全量 skip**：`R24_REAL_RUN`、`R65_REAL_RUN` 两个真机可选钩子缺省不跑，未在真机环境启用验证。
5. **未做键盘焦点/Tab 顺序在并排块上的真机验证**（沿用 r75 原生 button 契约，QA 未新增该断言）；未做性能/大任务量基准，仅做 100 波 100 块的确定性用例（QA15）。
6. **向后兼容/破坏性变更**：无破坏性变更。新增字段（`waveBlocks`、`waveLayout`、`fromWave`、`toWave`）为加法；单块波几何/连线/图例/aria 与 r78 逐值一致；`FlowView`、挂载面 props、`src/host/**` 零改动。
7. **并行 run 未验收部分**：工作树里的 r77/r78/r79 等改动不在本记录验收范围；`viewmodel.ts`、`FlowCanvas.tsx`、`test/*` 含并行 run 的 hunk，回退时须按 hunk 处理（见 §4）。
