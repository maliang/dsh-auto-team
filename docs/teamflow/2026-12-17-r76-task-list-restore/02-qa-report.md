# r76 任务列表全量口径恢复 · QA 独立验收报告（w3）

- 日期：2026-12-17
- 角色：QA 测试工程师（w3，独立验收）
- 工作目录：`/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`
- 环境：Node `v26.11.1` / pnpm `10.34.7`（pnpm 提示 engines 期望 `^24.22.3 || >=26.13.1`，与本次判定无关）
- 被测范围：w1 撤销 r74 任务列表过滤 + w2 测试迁移/产物重建；QA 不改产品源码

## 1. 结论

**通过。** 任务列表已恢复全量口径：`taskOverviewOf` 的 `open` = 全部非 done 任务（cancelled / skipped 留在 open 且可见）、`done` = 全部 done，均保持计划顺序；进度环仍按全量 `runProgressOf` 口径；TaskTable 组头恢复「未完成 · N」「已完成 · N」；顶部任务卡 `activeRunRowsOf` 口径未变。

新增独立验收测试 9 例全绿；`pnpm typecheck`、全量 `pnpm test`、`pnpm build` 均退出 0；变异自检（把 r74 过滤注回 `taskOverviewOf`）被独立测试判红（8/9 例失败）且源码已按校验和原样恢复；`lib/client.js` 重建前后哈希一致且不含「最近完成」。未发现实现缺陷。

## 2. 交付物

| 文件 | 说明 |
|---|---|
| `test/r76-task-list-restore-qa.test.ts` | **新增**独立 QA 验收测试（9 例），自带夹具与 React 静态渲染垫片，不 import 其它测试的 helper |
| `docs/teamflow/2026-12-17-r76-task-list-restore/02-qa-report.md` | 本报告 |

产品源码未改：`src/client/viewmodel.ts` 仅在变异自检期间被临时注入 r74 过滤，已从备份原样恢复（哈希见 §5）。w1/w2 留下的工作区改动（`src/client/styles.ts`、`TaskOverview.tsx`、`TaskTable.tsx`、`viewmodel.ts`、`lib/client.js`、测试迁移）均保持原样。

## 3. 验收判定表

| 验收点 | 独立测试（`test/r76-task-list-restore-qa.test.ts`） | 结果 |
|---|---|---|
| 全量分组：14 个 `TaskStatus` 逐一归属（除 done 外全部进 open） | `全量分组：14 个 TaskStatus 逐一判定，除 done 外全部进 open，cancelled/skipped 不丢`（`Record<TaskStatus,…>` 穷尽性由类型检查兜底） | 通过 |
| cancelled/skipped 可见；无进行中时 done 组仍是全部 done（不打折成最近一个） | `无进行中任务时仍全量：cancelled/skipped/failed 留在未完成组，全部 done 按计划顺序进已完成组（不打折成最近一个）`（done 的 evidence.at 乱序，回退 r74 会只剩 done-2） | 通过 |
| 有进行中任务时仍全量：done 组不清空、cancelled/skipped 不隐藏、计划顺序与行数=任务数 | `有进行中任务时也全量：done 组不被清空，cancelled/skipped 不被隐藏` | 通过 |
| 环全量：done/total/ratio/cancelled/text/ariaLabel/dashOffset 不随列表过滤缩小 | `环按全量：… 与 runProgressOf 一致，不随列表分组缩小`（5 组数据：混合 / 全完成+取消 / 全取消+全跳过 / 仅跳过 / 空）；`total>0` 时与 `runProgressOf.ratio` 直接比，`total=0` 时环 ratio 期望 0、宿主 run 级为 1，二者语义差异单列 | 通过 |
| 组头文案「未完成 · N」/「已完成 · N」，旧文案「最近完成」「进行中 · N」组头不得回流 | `TaskTable 渲染（混合态）…`（结构化解析 `<section data-task-group>`，检查每组组头文本与行 id 集合） | 通过 |
| 全完成只出「已完成 · 3」三行都在、无「未完成」组头；全取消/全跳过仍出「未完成 · 2」两行；空任务走空态 | `TaskTable 渲染（全完成）…`、`TaskTable 渲染（全取消/全跳过）…` | 通过 |
| 与 `src/client/nav.ts:330 activeRunRowsOf` 任务卡口径不变 | `不变量（src/client/nav.ts activeRunRowsOf）…`：只列 `ongoing>0` 的 run 并按 `plannedAt` 倒序；全无进行中时只列最新一条；runs 空返回 null | 通过 |
| 源码契约 + 产物不含旧口径 | `源码契约：viewmodel 已删 r74 过滤助手…；TaskTable 组头为 未完成/已完成；产物 lib/client.js 无「最近完成」`（`taskOverviewOf` 函数体内无 `.filter(`、无 `evidence` 字样；`lib/client.js` 的 `GROUP_LABEL` 必须为 `{ open: "未完成", done: "已完成" }`） | 通过 |

测试总数变化说明：r74 期间 `test/r74-task-list-filter.test.ts`（13 例）已由 w2 删除、新增 `test/r74-task-list-full.test.ts`（11 例）；`test/r18-task-list.test.ts` 由 17 例变成 11 例（删掉的 6 例是「最近完成 tie-break / 只挑 done / r74 组头」等专门锁定 r74 口径的旧断言，保留的用例已改写为全量期望）；QA 新增 9 例。全量由基线 1901 例变为 **1902 例**（1901 − 13 + 11 − 6 + 9 = 1902）。

## 4. 门禁证据

| # | 命令 | 退出码 | 结果 / 输出尾部 |
|---|---|---|---|
| 1 | `pnpm typecheck` | 0 | `tsc --noEmit` 无输出 |
| 2 | `node --test test/r76-task-list-restore-qa.test.ts` | 0 | `tests 9 / pass 9 / fail 0 / skipped 0` |
| 3 | `pnpm test`（全量） | 0 | `tests 1902 / pass 1900 / fail 0 / skipped 2 / cancelled 0 / duration_ms 11097.53`；2 例 skip 为仓库既有的真机可选钩子 |
| 4 | `pnpm build` | 0 | `lib/index.js 817.74 kB`、`lib/client.js 671.95 kB`、`Build complete`；重建前后 sha256 完全一致（见 §6） |
| 5 | `! grep -rq '最近完成' src lib` | 0（取反后） | 无任何命中 |
| 6 | `node --input-type=module -e "await import('./lib/client.js'); await import('./lib/index.js')"` | 0 | `LIB_IMPORT_OK` |

收尾验收判定命令（报告落盘后于 2026-12-17 09:06 在仓库根**原样复跑：exit 0**；新测试 9/9、全量 1902 例 / 1900 pass / 0 fail / 2 skipped、`duration_ms 12478.40`）：

```bash
pnpm typecheck && node --test test/r76-task-list-restore-qa.test.ts > /tmp/r76-w3-new.log 2>&1 \
  && tail -3 /tmp/r76-w3-new.log && pnpm test > /tmp/r76-w3-full.log 2>&1 \
  && tail -3 /tmp/r76-w3-full.log \
  && test -f docs/teamflow/2026-12-17-r76-task-list-restore/02-qa-report.md \
  && test -f test/r76-task-list-restore-qa.test.ts
```

全量日志尾部（`tail -3 /tmp/r76-w3-full.log`）：

```
ℹ skipped 2
ℹ todo 0
ℹ duration_ms 11097.531542
```

## 5. 变异自检（M1：把 r74 过滤注回 `taskOverviewOf`）

- **变异方式**：在 `src/client/viewmodel.ts` 的 `taskOverviewOf` 内临时把分组循环改成 r74 语义 —— `open` 只收非 done 且非 cancelled/skipped 的进行中任务；`open` 为空时 `done` 只保留一个按 `evidence.at` 最大（非法/缺失回退计划顺序靠后）的 done。等价于回退 r74（`isOngoingTaskStatus` / `evidenceAtScoreOf` / `recentCompletedTaskOf`）。
- **变异前哈希**（先备份原件 `cp src/client/viewmodel.ts /tmp/r76-w3-viewmodel.backup.ts`）：
  `5a798f1e50fb6548a11bff8ae43dcf613494efc710ec75d3120c0cf2335e201b  src/client/viewmodel.ts`
- **变异后哈希**：
  `2eecd8ed1eaf9ac855a22bbba4168c1400ae7721478fddfbeff7c23026085cd6  src/client/viewmodel.ts`
- **红证**：`node --test test/r76-task-list-restore-qa.test.ts > /tmp/r76-w3-mutation.log 2>&1` → **exit 1**，`tests 9 / pass 1 / fail 8`。
  - 失败 8 例：全量分组、无进行中仍全量、有进行中仍全量、环按全量、TaskTable 混合态、TaskTable 全完成、TaskTable 全取消/全跳过、源码契约。
  - 通过 1 例：`activeRunRowsOf` 不变量（该例不依赖 `taskOverviewOf`，预期保持绿）。
  - 典型失败信息：`AssertionError … cancelled: open 组归属错误（非 done 必须全部留在 open）`；`混合（进行中+done+取消+跳过）: 列表必须包含全部任务  1 !== 5`（环用例末尾的「列表行数=任务总数」断言在变异体上变红）。
- **恢复**：`cp /tmp/r76-w3-viewmodel.backup.ts src/client/viewmodel.ts` 后
  `5a798f1e50fb6548a11bff8ae43dcf613494efc710ec75d3120c0cf2335e201b  src/client/viewmodel.ts`，与变异前逐字节一致；`grep -c "QA MUTATION" src/client/viewmodel.ts` = 0。恢复后复跑新测试 9/9 绿、全量 1902 例全绿（见 §4）。

## 6. `lib/client.js` 与源码一致性核对

- 记录 `lib/client.js`、`lib/index.js` 的 sha256 后执行 `pnpm build`（exit 0），再比对：**两文件哈希完全一致**，说明 w2 重建的产物与当前源码一致、构建幂等，无需再提交产物变更。
  - `lib/client.js`：`3c45f632b3b21ce5e2dab3f5c16a59ffe7160035a4fde60c0e59877871fc6068`
  - `lib/index.js`：`844d8f8bbee5a9e5ed9529bd9e614fd0bf8c169c44d4eaf8314d80d9e30f9316`
- 产物内容：`! grep -rq '最近完成' src lib` 通过；`lib/client.js` 内含 `const GROUP_LABEL = { open: "未完成", done: "已完成" };`（新测试的源码契约用例断言）；导入 `lib/client.js` 与 `lib/index.js` 均成功。
- 注：「进行中 · N」在产物里另有合法用途（`src/client/viewmodel.ts:575` 的任务行状态元信息 `进行中 · done/total`、`src/client/nav.ts:313` 的 run 卡 meta），因此产物判据取 `GROUP_LABEL` 字面量而非全局禁用「进行中」。

## 7. 上游交付核对（w1 / w2）

- **w1**：`src/client/viewmodel.ts` 的 `taskOverviewOf` 已无 `isOngoingTaskStatus` / `evidenceAtScoreOf` / `recentCompletedTaskOf`，分组为 `if (task.status === 'done') done.push(row) else open.push(row)`；`TaskTable.tsx` 的 `GROUP_LABEL` 为 `open: '未完成'`、`done: '已完成'`；`styles.ts` / `TaskOverview.tsx` 仅注释改为全量口径（`git diff` 核对，无逻辑变更）。
- **w2**：`test/r18-task-list.test.ts`、`test/task-overview.test.ts`、`test/r18-styles.test.ts` 的期望值改回全量（r70–r72 其它断言保留）；旧的 `test/r74-task-list-filter.test.ts` 已删除并新增 `test/r74-task-list-full.test.ts`（11 例）。
- 覆盖性说明：w2 改写后的 `test/task-overview.test.ts` 用例把 14 态列表写成 13 项数组（少一个 `waiting` 的显式枚举），但 QA 新测试用 `Record<TaskStatus,'open'|'done'>` 对 14 态做穷尽枚举并由 `pnpm typecheck` 兜底，Status 新增时会在编译期报错，不构成覆盖缺口。

## 8. 缺陷

无。未发现阻断或一般缺陷。

## 9. 未验证项 / 环境限制

- **无真实浏览器/真机渲染验证**：本机仓库无 react-dom / react-dom/server / 浏览器驱动，TaskTable 用例通过 `module.registerHooks` + React 垫片把组件输出静态序列化为 HTML 字符串，验证的是 props → 真实产出（DOM 结构、组头文案、行集合），不是浏览器挂载、样式布局或点击交互。面板视觉与交互需真机/浏览器复核。
- **无真实宿主（DSH）联调**：本次未起宿主、未装 profile、未在真实面板里打开任务页；`activeRunRowsOf` 用合成 `PanelSnapshot` 验证不改口径，不覆盖宿主快照真实到达路径。
- **变异仅 1 组**：只验证了「把 r74 过滤注回 `taskOverviewOf`」会被判红（M1）；未对 `GROUP_LABEL` 文案、`activeRunRowsOf` 另做变异（两者分别由源码契约断言与行为断言覆盖，未做独立红证）。
- **产物的 `GROUP_LABEL` 断言依赖当前 tsdown 输出格式**（`const GROUP_LABEL = { open: "未完成", done: "已完成" }`）；若构建器格式变化需同步调整该正则，不影响行为测试。
- pnpm 提示 Node `v26.11.1` 不在 engines 声明范围（`^24.22.3 || >=26.13.1`），属环境告警，本次 typecheck/test/build 均通过。

## 10. 清理

- 未启动任何常驻进程或端口；仅运行了 `pnpm typecheck` / `node --test` / `pnpm test` / `pnpm build` 等一次性命令。
- 变异备份与日志位于 `/tmp`（`/tmp/r76-w3-*.log`、`/tmp/r76-w3-viewmodel.backup.ts`、`/tmp/r76-w3-viewmodel.*.sha`、`/tmp/r76-w3-lib.*.sha`），不属于仓库产物；仓库内无临时脚本或日志残留。
