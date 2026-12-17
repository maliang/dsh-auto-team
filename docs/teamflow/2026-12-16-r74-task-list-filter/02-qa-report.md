> **后续状态（2026-12-17，r76，v0.3.2）：本报告验收的 r74「任务列表只显示执行中任务」过滤已被 r76 撤销。** 任务列表恢复全量分组（`open` = 全部非 done 任务，cancelled/skipped 留在 open 且可见；`done` = 全部 done；组头「未完成 · N」/「已完成 · N」），进度环与 done/total 仍按全量；顶部任务卡 `activeRunRowsOf` 口径不变。当前口径以 `docs/teamflow/2026-12-17-r76-task-list-restore/02-qa-report.md` 与 `test/r74-task-list-full.test.ts`、`test/r76-task-list-restore-qa.test.ts` 为准，本报告仅作历史记录保留。

# r74 任务列表只显示执行中任务 · QA 验收报告（u2）

- 结论：**通过**（独立验收，无必改项；遗留风险见 §6）
- 环境：`/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`，HEAD `45837f0`，Node v26.11.1 / pnpm 10.34.7（pnpm 仅报 engines 警告：期望 ^24.22.3 || >=26.13.1，不影响结果）
- QA 只新增 `test/r74-task-list-filter.test.ts` 与本报告，**未改 `src/**` 实现**；`pnpm build` 由门禁重建了 `lib/index.js`、`lib/client.js`
- 验收对象（u1）：`src/client/viewmodel.ts:2666 isOngoingTaskStatus`、`:2683 recentCompletedTaskOf`、`:2721 taskOverviewOf`，`src/client/views/TaskTable.tsx:65 GROUP_LABEL` 与 grouped 分支

## 1. 判定方式

`test/r74-task-list-filter.test.ts` 共 **13 个用例**，全部使用本文件自建夹具（直接构造 `TaskDetailView`，不复用其它测试 helper）：

- `Record<TaskStatus, 'open' | 'done' | 'none'>` 让 `pnpm typecheck` 承担「状态一态不漏」的穷尽检查；
- 纯函数断言用 `assert.deepEqual` / `assert.equal` 做结构化比较（ID 数组、数值、ratio、dashOffset），不用子串匹配代替数值判定；
- TaskTable 用 `module.registerHooks` + TypeScript `transpileModule` + 极小 React 垫片做**真实渲染**（仓库无 react-dom，沿用 r71 验证过的做法），断言组头文本、`data-task-group`、`data-task-row` 与 `data-task-id` 行集合；另保留一条源码契约断言（`GROUP_LABEL` 文案与「先过滤空组再 map」）。

## 2. AC → 可执行判定 → 结果

| AC | 判定（用例） | 结果 |
|---|---|---|
| 混合状态只列执行中、保计划顺序；pending/gate/review/rework/waiting/failed/interrupted 都算执行中 | `14 个 TaskStatus 全部核对`（11 进行中 / done / cancelled / skipped）；`混合状态…`（15 行混合夹具，open 依次为 `m02,m04,m06,m07,m08,m09,m10,m11,m12,m13,m14`，done 为空） | 通过 |
| 无执行中时只列 1 个最近 done；`evidence.at` 大者胜 | `无进行中…`（`d1@100,d2@300,d3@200` → `d2`，胜过更靠后的 `d3`；返回原对象）；`全部完成…` | 通过 |
| 缺失/非法回退计划索引靠后 | `最近完成回退…` 逐项枚举 `0 / -5 / NaN / Infinity / -Infinity / "999" / null / at 缺失` 八类，全部按「没有时间」处理；全非法时取计划最后 done，同批有有效正数 `10` 时非法/缺失不得胜出（含 `Infinity`/`NaN` 专项） | 通过 |
| 时间相同后者胜 | `最近完成 tie-break…`（`t1=t2=t3=500` → `t3`；`x=y=42` → `y`） | 通过 |
| 最近完成只在 done 里挑 | `最近完成只在 done 里挑…`（cancelled@9999 / skipped@8888 / running@7777 / gate@6666 不参与；有进行中时 done 组为空；仅 done+终态时 done 组只放最近 done） | 通过 |
| cancelled/skipped 不出现 | `混合状态…`、`最近完成只在 done 里挑…`（两组 ID 集合均无 cancelled/skipped）、`全取消/全跳过…`（两组皆空） | 通过 |
| 环仍按全量（done/total/ratio 不受列表过滤影响） | `混合状态…`（2 done / 13 total / 2/13，cancelled 1，列表 11 行）；`环仍按全量…`（2 done + running + cancelled + skipped → `2/3`、dashOffset=`C/3`、列表 1 行，并与 `runProgressOf` 逐字段相等）；`全部完成…`（3/3、dashOffset=0、列表仅 1 行） | 通过 |
| 空任务与全取消不崩 | `全取消/全跳过…`（空列表 `0/0`、ratio 0、dashOffset=C、两组空、字段均有限；全取消 `取消 2`、`ariaLabel` 含「全部被取消」；仅 skipped `0/0`；`recentCompletedTaskOf([]/undefined) === undefined`） | 通过 |
| TaskTable 组头文案为「进行中 / 最近完成」且空组不渲染 | `TaskTable 渲染（混合状态）`（出「进行中 · 2」，无 done 组/「最近完成」）；`TaskTable 渲染（全部完成）`（出「最近完成 · 1」，无 open 组/「进行中」）；`TaskTable 渲染（全取消/全跳过/空任务）`（全取消/跳过返回空片段、无 `data-task-group`/`data-task-row`；空任务走 `data-empty`「尚未生成计划」）；源码契约断言 | 通过 |

## 3. 门禁命令与证据

全部在仓库根执行；退出码取自实际命令（收窄输出，日志留在 `/tmp`）。

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 无报错 |
| `node --test test/r74-task-list-filter.test.ts` | 0 | `tests 13 / pass 13 / fail 0 / skipped 0` |
| `pnpm test` | 0 | `tests 1880 / pass 1878 / fail 0 / cancelled 0 / skipped 2 / todo 0` |
| `pnpm build` | 0 | `lib/client.js 699.57 kB`、`lib/index.js 817.74 kB`，两产物 Build complete |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 宿主产物可加载 |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 客户端产物可加载（`window.__ModuleLoader__` 守卫有效） |
| `grep -c '最近完成' lib/client.js` | 0 | 10 处（新组头文案已进产物） |
| `grep -c 'isOngoingTaskStatus' src/client/viewmodel.ts` | 0 | 3 处（定义、注释、taskOverviewOf 调用） |
| `grep -q 'r74 任务列表' docs/teamflow/2026-12-16-r74-task-list-filter/02-qa-report.md` | 0 | 本报告包含结论标题 |

完整门禁链（`pnpm typecheck && node --test test/r74-task-list-filter.test.ts && pnpm test && pnpm build && 双产物 import && grep 文案`）整体退出码 **0**。

- 全量 2 条 skip 均为既有真机可选钩子：`test/r24-stale-reconcile.test.ts:525`（`R24_REAL_RUN` 未设）与 `test/r65-blocked-semantics.test.ts:50`（`R65_REAL_RUN` 未设），**不是**本需求新增或遗漏的用例。
- 证据日志：`/tmp/r74-qa.log`（定向）、`/tmp/r74-qa-full.log`（全量）、`/tmp/r74-qa-build.log`（构建）、`/tmp/r74-qa-mut-base.log` / `-mut-1..5.log` / `-mut-restored.log`（变异）。

## 4. 变异自检（/tmp 隔离副本）

副本：`/tmp/r74-qa-mut`（`rsync` 仓库工作区，排除 `node_modules`/`.git`，`node_modules` 软链回仓库；基线重跑 `tests 13 / pass 13 / fail 0`，退出码 0）。每处变异后均从仓库原文件恢复，最终恢复复跑再次 13/13 全绿。

| # | 变异位置 | 变异内容 | 定向测试结果 |
|---|---|---|---|
| M1 | `src/client/viewmodel.ts:2733-2738` | 恢复全量分组：`done` 组无条件取 `doneAll` 全部行 | **exit 1**，13 tests / 4 pass / 9 fail（混合状态、最近完成各例、环用例、TaskTable 两组渲染等均红） |
| M2 | `src/client/viewmodel.ts:2667` | `isOngoingTaskStatus` 放宽为 `status !== 'done'`（cancelled/skipped 混入进行中） | **exit 1**，13 tests / 5 pass / 8 fail（状态归属、混合状态、全取消、TaskTable 渲染混合/全空等红） |
| M3 | `src/client/viewmodel.ts:2692` | tie-break 的 `at >= bestAt` 改为 `at > bestAt`（相等/都缺失时选靠前者） | **exit 1**，13 tests / 11 pass / 2 fail（`最近完成回退…`、`最近完成 tie-break…` 红） |
| M4 | `src/client/viewmodel.ts:2692` | 选择条件改为 `best === undefined`（最近完成 = 计划顺序首个 done） | **exit 1**，13 tests / 7 pass / 6 fail（大者胜、回退、tie-break、只挑 done、全部完成环、最近完成组渲染红） |
| M5 | `src/client/views/TaskTable.tsx:67` | `done` 组头文案改回 `'已完成'` | **exit 1**，13 tests / 11 pass / 2 fail（TaskTable 全部完成渲染、源码契约红） |

结论：新测试对「全量分组回流 / 进行中口径放宽 / tie-break 方向 / 计划首胜 / 旧文案回流」均会实际变红，不是假绿。

## 5. 缺陷

无（必改项 0）。

## 6. 未验证项 / 遗留风险

1. **非真浏览器 / 非宿主真机**：TaskTable 仅用 React 垫片做静态渲染快照（文本与 `data-*` 行集合），没有 react-dom、没有真实 DOM 挂载、点击交互、CSS 布局与悬浮态验证；`src/client/styles.ts` 的注释同步也不参与视觉验证。需要时按 REAL-HOST-VERIFY 在克隆宿主里人工复核。
2. **状态数口径**：上游交接写「15 态归属」，但当前 `src/shared/types.ts:16` 的 `TaskStatus` union 实际是 **14 态**（11 进行中 + done + cancelled + skipped）。测试按源码 14 态断言，并在夹具表用 `Record<TaskStatus,…>` 做编译期穷尽；若后续新增态，`pnpm typecheck` 会先报缺失，再需同步更新夹具表。
3. **TaskTable 组件不做二次过滤**依赖 `taskOverviewOf` 单点；测试直接调 `taskOverviewOf` 并渲染组件 props，未验证真实 `TaskOverview` 父组件的取数与状态刷新链路（由既有 `r18-task-list` / `task-overview` 套件覆盖，本次全量已绿）。
4. **源码契约断言**对 `GROUP_LABEL` 字面量与 grouped 分支写法敏感；若后续重构文案结构（非文案语义变化）需同步更新该断言。行为面已有渲染用例兜底。
5. 门禁证据只覆盖本次仓库工作区副本；变异日志在 `/tmp`，重启后不保留，表内已记录退出码与失败用例名以便复跑。
