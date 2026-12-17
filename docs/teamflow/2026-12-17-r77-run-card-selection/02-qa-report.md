# r77 run 卡回落选中 + 详情跟随 · QA 独立验收报告（x3，终版）

- 日期：2026-12-17（终版 10:36，替代 10:14 首次验收快照与 10:28 状态更新）
- 角色：QA 测试工程师（x3，独立验收）
- 工作目录：`/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`
- 环境：Node `v26.11.1` / pnpm `10.34.7`（pnpm 提示 engines 期望 `^24.22.3 || >=26.13.1`，属环境告警）
- 被测范围：x1 实现（`src/client/nav.ts`、`src/client/tabs/TasksTab.tsx`、`src/client/state.ts`）+ x2 产物与旧测试迁移；后续 r79 契约定稿后的 `TaskTab` switchingRun 修复（z3）、`state.ts` 迟到响应竞态修复（z3）、r57/r79 测试迁移（z2/z3）；QA 不改产品源码
- 判定标准：原任务卡 AC ①–⑤ + 队长 10:21:41 裁决的 r79 新契约（顶部选中来源改为 `props.selectedRunId`、点击走 `props.selectRun`、`detailRunId` 仅用于历史 drill-in）

## 1. 结论

**通过（r77 范围内；按 r79 定稿契约验收）。** 独立验收测试 `test/r77-run-card-selection-qa.test.ts` **18 例全绿**（不复用实现方 `test/r77-run-card-selection.test.ts` 的断言或 helper，自带夹具与 React 静态渲染垫片）：

1. 顶部候选 `activeRunRowsOf`：有效选中按 `候选内 store 选中 > 候选内 current > rows[0]` 回落；选中 A 完成、只剩 B 时 `selectedRunId=B`、`rows` 中只有 `B.selected=true`，A 不会被塞回 rows；`rows[].selected` 与 `selectedRunId` 始终一致（r77 核心不变量未被 r79 破坏）。
2. `TasksTab` 下方内容跟随有效选中（r79 契约：快照来自 store 拉取的所选 run）：`有效选中 B ≠ snapshot.runId` 时显示既有「正在读取历史 run」加载态，**任何一帧都不出现 A 的任务内容**；store 交付 B 快照后渲染 B 的内容；顶部卡点击只发 `props.selectRun`、不再调项目库 `openRun`。
3. 历史页显式打开的历史 run（`detailRunId` 不在顶部候选、非刚从候选消失）保持 drill-in，不被快照刷新/顶部变化强行切换，也不触发 `openRun`/`closeRun`；只有用户显式点顶部卡才切换。
4. 详情加载失败不循环、不串旧 run：失败态展示既有错误页与失败原因，重渲染/快照刷新不重发请求；A 的旧失败原因不会串进新选中的 B；**迟到响应竞态修复后**（见 §6），历史 drill-in `openRun(A)` 迟到成功/失败响应不再覆盖已 `selectRun(B)`/`closeRun()` 的视图。
5. r76 任务列表全量分组不回归；顶部任务卡 `activeRunRowsOf` 原口径不回归（仅进行中 >0 才列出，全无进行中只列最新一条；`paused` 但 ongoing>0 也算）。

**门禁全绿**：`pnpm typecheck` exit 0；`node --test test/r77-run-card-selection-qa.test.ts` → 18/18 pass；9 文件定向回归 → 100/100 pass；全量 `pnpm test` → **tests 1979 / pass 1977 / fail 0 / skipped 2**（2 例缺省 skip 的真机可选钩子）；变异自检 M1 判红（18 例 6 红）并 `cmp` 原样恢复；`pnpm build` 两次构建哈希一致、产物不落后于源码、双产物 import exit 0。

**过程事故与缺陷（均已闭环，复盘见 §4–§7）**：
- 10:15 并行 run 的失控脚本把 `src/client/state.ts` 写成 77 MB 重复片段（原 16,933 字节）；QA 在收尾门禁发现（TS1434 数万条），未越权改源码，立即上报；队长协调后 z3 于 10:19:28 用其 r79 版本恢复（`state.ts` 现为 26,656 字节 / 605 行，r77 的 4 行 diff 与 r79 语义均在）。
- r79 首版合入后出现产品回归「有效选中 B ≠ snapshot.runId 时下方仍渲染 A」，QA 上报后被 z3 修复（`TasksTab.tsx:95-112` 的 `switchingRun` 加载态；§5）。
- QA 新增 2 例迟到响应竞态测试，判红并在 10:27 上报；z3 于 10:29:10 修复 `state.ts`（`loadLibrary` 三处守卫，§6）。
- `test/r57-run-scoped-jump.test.ts`（非 QA 写域）在 r79 后 5 例红（fixture 仍是 r77 形状），上报后由 r79 负责人于 10:35:38 迁移，复跑 9/9 绿（§8）。

## 2. 交付物

| 文件 | 说明 |
|---|---|
| `test/r77-run-card-selection-qa.test.ts` | **新增**独立 QA 验收测试（18 例 / 1683 行），自带 `PanelSnapshot`/`RunSummary`/`TaskDetailView` 夹具、带 hooks 的静态 React 垫片、`TasksTab` 驾驶器、真实 `createPanelStore` 行为用例 |
| `docs/teamflow/2026-12-17-r77-run-card-selection/02-qa-report.md` | 本报告（终版） |

产品源码未改：`src/client/nav.ts` 仅在变异自检期间被临时注入旧逻辑，已 `cmp` 逐字节恢复（§7）；其余 r77/r79 源码改动（`nav.ts`、`TasksTab.tsx`、`state.ts` 等）均由实现方完成。无 `git commit` / `git push`。

## 3. 验收判定表

| AC | 独立测试用例（`test/r77-run-card-selection-qa.test.ts` 行号） | 结果 |
|---|---|---|
| ① 有效选中回落到候选行默认项；A 从顶部消失只剩 B 时 `selectedRunId=B` 且 `rows` 里 `B.selected=true` | L755 `activeRunRowsOf：选中的 A 完成、顶部只剩 B → selectedRunId=B 且 B.selected=true，A 不被塞回 rows`；L774 `activeRunRowsOf：全无进行中时仍只列最新一条，选中/默认项都回落到这条`；L799 `activeRunRowsOf：选中优先级 = 候选内 store 选中 > 候选内 current > rows[0]，全程满足 rows 不变量` | 通过 |
| ② TasksTab 渲染 B 内容/加载态且不出现 A 的任务内容 | L875 `② TasksTab：当页 snapshot.runId=A，A 完成只剩 B → 顶部高亮 B、先加载 B 再渲染 B 内容，全程不出现 A 的任务`（逐帧扫描 A 标题，加载态「正在读取历史 run」，`openRun=[]`、`closeRun=0`）；L951 `② TasksTab：从顶部选中 A（selectedRunId=A，snapshot.runId=A）进入，A 先完成只剩 B → 高亮与内容都跟到 B，不残留 A 或旧 CUR`（含 store 交付 CUR 旧快照时只显加载态）；L1038 `② TasksTab：当前 run=B 正在跑，选中的 A（selectedRunId=A）完成后从顶部消失 → 内容回到 B 的当前快照并高亮 B，不渲染 A、不 openRun` | 通过 |
| ③ 历史页显式打开的历史 run 详情不被强行切换 | L1212 `③ TasksTab：历史页显式打开 HIST（不在顶部候选）→ 快照刷新/顶部变化都不切换详情、不 openRun/closeRun`；L1271 `③ TasksTab：历史 drill-in 时用户显式点顶部卡 B → 才切到 B；点当前 run 卡 → closeRun 回到当前快照`（按 r79 迁移为 `selectRun` + store 交付 B 快照）；L1345 `③⑤ 当前 run=B 进行中，detailRunId=A 是历史 run（从未出现在顶部）→ 保持 HIST/A 历史详情，不 openRun 也不 closeRun` | 通过 |
| ④ 加载失败不循环、不串旧 run | L1093 `④ TasksTab：历史 drill-in 详情加载中→失败：不自动重发 openRun、重渲染不循环；点顶部卡 B 切走后旧错误不串台`；L1163 `④ TasksTab：上一条 run（A）的失败原因不得串进新选中 run（B）的加载态`；L1383 `④ createPanelStore.openRun：切 run 先清旧错误/旧详情；同 run 重试先清错误；失败不缓存、可重试成功`（真实 store，calls `A→B→A→B→B`）；L1458 `④ createPanelStore：历史 drill-in 打开 A 后点顶部卡 B（selectRun）/closeRun → A 的迟到成功响应不得把 A 的详情写回视图`；L1516 `④ createPanelStore：A 的迟到失败响应不得把 A 的错误写进已切到 B 的视图`（L1458/L1516 为本次新增，修复前判红，见 §6） | 通过 |
| ⑤ r76 任务列表全量分组不回归、顶部任务卡 `activeRunRowsOf` 原口径不回归 | L840 `顶部任务卡原口径：只有 ongoing>0 的 run 才列（paused 但 ongoing>0 也算）；无进行中只列最新一条`；L1575 `taskOverviewOf 全量分组：14 种状态里只有 done 进已完成组，cancelled/skipped 仍在未完成组；环口径不变`；L1601 `TaskTable(grouped) 真实渲染：未完成/已完成组头与全量行都在；空组整组不渲染`；L1667 `TaskTable 源码无二次过滤（grouped 分支只做空组过滤，不过滤任务状态）；r77 未改 TaskTable / viewmodel.taskOverviewOf` | 通过 |
| 变异自检：旧逻辑 `selectedRunId = storeSelected \|\| currentRunId` 注回后测试判红 | 见 §7：exit 1、18 例 12 pass / 6 fail；恢复后 18/18 绿 | 通过（红证已取得并恢复） |
| `lib/client.js` 与源码一致（必要时 `pnpm build`） | 见 §9：两次 `pnpm build` exit 0、哈希一致；产物含 r77 回落逻辑、r79 `switchingRun` 与 `loadLibrary` 三处竞态守卫；双产物 import exit 0 | 通过 |

### 3.1 独立测试的覆盖设计（不存在「只断言存在性」的假绿）

- 每条 AC 的断言都取**结构化值**（`selectedRunId` 严格相等、`rows.filter(selected).map(id)` 深度相等、`selectRun`/`openRun`/`closeRun` 调用序列深度相等、渲染出的任务标题/`data-task-row` 数组、组头文本数组深度相等），不用 `includes("1")` 之类子串判数值。
- 「不出现 A 的内容」不仅断言最终帧，还遍历驱动器记录的所有中间帧（`driver.log.markups`），任何一帧出现 A 的任务即失败；同时断言初始帧有 A、切到 B 后加载帧无 A、成功帧有 B。
- 时间与随机固定：夹具使用常量 `T0` 基准时间、固定 runId；run 排序用固定 `plannedAt`。无网络、无真实文件系统读写、无真实宿主。
- 依赖隔离：测试通过 `node:module` 的 `registerHooks` 把 `react` 解析到自带垫片、把 `../api.ts` 解析到 `PanelApi` 假实现、把子视图（`RunHeader`/`TaskTable`/`HistoryTab`/`RunSwitcher` 等）替换为记录型桩；**TasksTab、viewmodel、nav、state 均为真实源码**。React 垫片实现 `useState`/`useEffect`/`useRef`/`useMemo`/`useCallback` 及依赖比较，驱动器对单次重渲染 >50 次抛「疑似 effect 死循环」。
- 每条断言都回答了「改回错误实现会红吗」：M1 证明 ① 的核心断言在旧逻辑下必红（6 例失败）；L1458/L1516 两例在 z3 修复前实测红（§6）。

## 4. 事故与恢复：`src/client/state.ts` 被并行 run 的失控脚本破坏

- **时间线**：10:13:06 `pnpm build` 成功、10:14:12 定向回归 97/97 绿（当时 `state.ts` 为 09:54:35 的 16,933 字节 x1 版本）；10:14:59 写 QA 报告；**10:15:10 跑门禁 `pnpm typecheck` 时 `state.ts` 已爆炸**（`error TS1434: Unexpected keyword or identifier` 等数万条）。
- **症状**：`src/client/state.ts` 变为 **77,613,580 字节 / 1,549,073 行**（mtime 10:15:07 后稳定），内容是同一段 4,260 字节片段（`async function act(action: PanelAction, runId?: string)` 至 `schedule(0)\n  }`）重复约 **18,218 次**；文件开头不再是 import/注释，`export function createPanelStore` 出现 0 次；`git diff --stat` 显示 +1,549,012 / -433（整文件被毁）。
- **QA 作为**：确认自己全程未写 `state.ts`（QA 只改动/变异 `nav.ts`、QA 测试文件、报告、lib 重建），按纪律不越权改源码；10:15 立即向队长上报事实、时间线与恢复路径建议（让并行 run 确认脚本、由原主/x1 或 z3 恢复）。当时工作区同时有 r79（`bridge.ts` 10:13:15 改动、新增 `src/shared/run-scope.ts`）与 r78（`/private/tmp/r78-y2-red.log` 10:15）在跑。
- **恢复**：队长协调后 **z3 于 10:19:28 恢复 `state.ts`**（r79 版本，25,952 字节 / 598 行，含 r77 的 4 行 diff 与 r79 的选中/run-scope/`selectRun` 语义），10:29:10 再合入竞态修复，当前 **26,656 字节 / 605 行**；恢复后 `pnpm typecheck` 回到 exit 0。
- **教训**（供团队记忆）：多个 run 共享一个工作区时，变异/批量写脚本必须先备份并按文件白名单写入、不得整文件重复追加；发现源码异常先核实自己的触碰记录，留证据、立即上报，不擅自修复他人的写域。
- 事故前的首次验收（10:14，16 例 16 绿、typecheck 0、97/97、变异 16 例 10 红、build 哈希一致）已全部被终版结果覆盖；当时全量 `pnpm test` 30 例红是 r79 中途 `runId` 必填校验导致（`bridge`/`r72`/`gate-cwd`），非 r77 范围，r79 收口后已消失。

## 5. 契约迁移：r79 对 r77 的有意变更（队长 10:21:41 裁决）

| 主题 | r77 原（10:14） | r79 定稿（经队长裁决为有意变更） |
|---|---|---|
| 顶部选中来源 | `activeRunRowsOf` 回落后的有效选中；点击当前卡走 `openRun`/`closeRun` | `props.selectedRunId`（null = 跟随最新）；回落仍由 `activeRunRowsOf` 负责；快照由 store 拉所选 run 的详情 |
| 顶部卡点击 | `props.openRun(runId)` / `closeRun` | 一律 `props.selectRun(runId)`（再点当前有效选中 = 回到跟随最新 `null`），不再调项目库 `openRun` |
| `detailRunId` | 所有「非当前快照 run」的详情（含顶部选中切换） | **仅用于历史 drill-in**（不在顶部候选且非刚从候选消失）；`historyDrillIn` 时 TasksTab 只显示 `props.detail`（含失败原因 `libraryError`，须 `detailRunId===historicalRunId`） |
| 有效选中 B ≠ `snapshot.runId` | 通过 `openRun(B)` 取详情 | 显示加载态（z3 的 `switchingRun`，`TasksTab.tsx:95-112`）直到 store 交付 B 的 `snapshot`；`openRun` 调用从 1 次变为 0 次，但「**任何一帧不出现 A 的任务内容**」不变量保留并继续逐帧断言 |
| 加载/失败 | TasksTab 自调 `openRun` | 历史详情加载/失败由历史页/store 负责，TasksTab 只读 `props.detail`/`props.detailRunId`/`props.libraryError` 并展示既有加载/错误页；无自动重试 effect |

**QA 测试驱动迁移点（未删任何核心断言）**：`DriverView` 增加 `selectedRunId: string | null`；`Driver.log` 增加 `selectRun: string[]`；`props()` 增传 `selectedRunId`、`selectRun`；新增 `selectRun(runId)` 模拟 store 语义（`runId === effective ? null : runId`；清 `detail`/`detailRunId`/`libraryError`；不模拟快照拉取，由 `setSnapshot` 交付）；③ 组两处（L1271、L1345 附近）与 ② 组的三例按上表改写或新增（L951/L1038 的「从顶部选中 A 进入」场景取代旧的 `detailRunId=A` 场景，同时新增「当前 run=B、选中 A 从顶部消失 → 回到 B 快照」场景）；`openRun` 调用序列断言由 `[B]` 改为 `[]`，`closeRun` 计数改为 0。测试文件头部的覆盖说明已同步为 r79 契约。

**r79 首版回归与修复**：r79 首版合入后，QA 实测「有效选中 B ≠ snapshot.runId 时下方仍渲染 A 的内容」（`buildRunDetail` 仍取 `props.snapshot`），按裁决报队长；z3 新增 `switchingRun` 后，② 组三例在「有效选中 B、快照仍 A」的阶段断言加载态且逐帧无 A，全部通过。

## 6. 缺陷（QA 新增 2 例判红后由 z3 修复）：`state.ts` `loadLibrary` 迟到响应竞态

- **症状**（r79 契约下，历史 drill-in 后切走）：
  1. `store.openRun(A)` 还在飞 → 用户点顶部卡 B（`selectRun(B)` 拉 B 的快照）或 `closeRun()` 清掉历史详情 → A 的成功响应迟到：`view.detailRunId` 变回 A、`view.detail` 变回 A 的详情（TasksTab 随后把 A 当历史 drill-in 重新显示），而 `selectedRunId` 仍是 B。
  2. A 的失败/异常响应迟到：`view.libraryError` 被写成 A 的错误，污染已切到 B 的视图。
- **根因**：`src/client/state.ts`（修复前）`loadLibrary` 的 `.then/.catch` 只判 `if (disposed) return`，不校验请求是否仍对应当前详情（`view.detailRunId`/选择代次）；`selectRun`/`closeRun` 只改视图、不清在飞请求。
- **复验命令**：`node --test test/r77-run-card-selection-qa.test.ts`。修复前 **16 pass / 2 fail**（`AssertionError: A 的迟到成功响应不得把 detailRunId 写回 A（实际 run-qa-a）`、`A 的迟到失败不得写进 B 的视图（实际 项目库不可达：A 的模拟失败）`）；并附 `/tmp` 独立探针同结论（已删除）。
- **修复**（z3，10:29:10）：`loadLibrary` 三个回写分支加守卫——失败 `.then`（`state.ts:385`）与 `.catch`（`state.ts:418`）：`if (key !== '' && view.detailRunId !== key) return`；成功（`state.ts:398`）：`if (view.detailRunId !== key) return`（detailCache 已先写入，缓存可留；`key === ''` 的全局 library 刷新路径保留）。`selectRun`/`closeRun` 语义不变。
- **修复确认（QA 独立复跑）**：L1458、L1516 两例由红转绿，QA 全文件 **18/18 pass**；`lib/client.js` 含 `view.detailRunId !== key` 3 处。无遗留缺陷。

## 7. 变异自检（M1：把 `nav.ts` 有效选中注回旧逻辑）

- **变异方式**：在 `src/client/nav.ts:355-360` 临时把
  ```ts
  const selectedRunId =
    storeSelected !== '' && pickedIds.has(storeSelected)
      ? storeSelected
      : pickedIds.has(currentRunId)
        ? currentRunId
        : picked[0].runId
  ```
  替换为旧逻辑 `const selectedRunId = storeSelected !== '' ? storeSelected : currentRunId`（等价 `selectedRunId = storeSelected || currentRunId`）。
- **备份**：`cp src/client/nav.ts /tmp/r77-nav-backup2.ts`；变异前 sha256 `d05111579a80227c8b506b359a89c8466d7071bdd774bed24d4477c6e41a0896`；变异体 sha256 `2bbea5a365215de24e0e9d6f6059f236be41398f97e5d3191eb37577bb28768d`。
- **红证**：`node --test test/r77-run-card-selection-qa.test.ts > /tmp/r77-x3-mutation.log 2>&1` → **exit 1，tests 18 / pass 12 / fail 6**。典型失败断言：
  - `AssertionError [ERR_ASSERTION]: 选中的 A 已不在候选内，应回落到唯一候选 B`
  - `Expected values to be strictly equal`（顶部高亮/`selectedRunId` 相关 5 例连锁失败）
- **恢复**：`cp /tmp/r77-nav-backup2.ts src/client/nav.ts` → `cmp` 一致（`nav_restored_identical`）；恢复后 sha256 仍为 `d0511157…`（与变异前逐字节一致；仅 mtime 变为 10:34:51）；删除备份；恢复后复跑 `node --test test/r77-run-card-selection-qa.test.ts` → **18/18 pass，exit 0**。

## 8. 门禁证据（终版，10:36 采集）

| # | 命令 | 退出码 | 结果 / 输出尾部 |
|---|---|---|---|
| 1 | `pnpm typecheck > /tmp/r77-x3-typecheck.log` | 0 | `> tsc --noEmit` 无错误 |
| 2 | `node --test test/r77-run-card-selection-qa.test.ts > /tmp/r77-x3-qa.log` | 0 | `tests 18 / pass 18 / fail 0 / skipped 0` |
| 3 | `node --test test/r77-run-card-selection.test.ts test/r77-run-card-selection-qa.test.ts test/r76-task-list-restore-qa.test.ts test/r74-task-list-full.test.ts test/r18-task-list.test.ts test/task-overview.test.ts test/run-switcher.test.ts test/r57-run-scoped-jump.test.ts test/r18-run-cards.test.ts > /tmp/r77-x3-regression.log` | 0 | `tests 100 / pass 100 / fail 0 / skipped 0`（9 个文件：实现方 + QA + r76/r74/r18 任务列表/顶部卡 + r57） |
| 4 | `pnpm test > /tmp/r77-x3-full.log` | 0 | `tests 1979 / pass 1977 / fail 0 / skipped 2 / todo 0`，`duration_ms 17603.819125` |
| 5 | `node --test test/r77-run-card-selection-qa.test.ts`（变异体，§7） | **1** | `tests 18 / pass 12 / fail 6`（`/tmp/r77-x3-mutation.log`） |
| 6 | `pnpm build`（两次，10:35:03 / 10:35:12） | 0 | 两次哈希相同：`lib/client.js bce1c43b…`、`lib/index.js bf126f6d…`（§9） |
| 7 | `node --input-type=module -e "await import('./lib/index.js')"` + `./lib/client.js` | 0 / 0 | 两产物 import 无输出无错误 |
| 8 | `node --test test/r57-run-scoped-jump.test.ts`（r79 负责人 10:35:38 迁移后） | 0 | `tests 9 / pass 9 / fail 0`（迁移前 5 红，见下） |

收尾验收判定命令（报告落盘后原样复跑：exit 0）：

```bash
pnpm typecheck && node --test test/r77-run-card-selection-qa.test.ts > /tmp/r77-x3-qa.log 2>&1 \
  && tail -3 /tmp/r77-x3-qa.log \
  && test -f docs/teamflow/2026-12-17-r77-run-card-selection/02-qa-report.md
```

**过程红证（已闭环）**：
- 10:34 首轮 9 文件回归 `pass 95 / fail 5`、全量 `tests 1979 / pass 1972 / fail 5 / skipped 2`，5 例全在 `test/r57-run-scoped-jump.test.ts`（L259/284/318/363/378）。原因：该文件 fixture 未按 r79 迁移——`tabProps`（L237-255）缺 `selectedRunId`/`selectRun`，且 `snapshotOf().runs` 里 OLD 默认 `ongoing: 1` 仍在顶部候选 → r79 `historyDrillIn`（`detailRunId` 不在 rows 内）为 false → `detailRunId: OLD` 被忽略，渲染 CUR 的成员/页头（`RoleGrid.members` 实际 `['m-cur']` 期望 `['m-old-1']`）。QA 用 temporary 副本探针（已删）验证迁移方案并上报，未改 r57 原件；r79 负责人于 10:35:38 迁移后复跑 9/9 绿、全量回绿。
- 10:28 `pnpm typecheck` exit 2：6 个错误全在 `test/r79-act-run-target.test.ts`（`closeRun` 缺 `runId`、`saveSettings`/`saveMemory`/`curateMemory` 旧字段）。非 QA 写域，上报后由 z2 于 10:30:48 修复，typecheck 回到 0。
- 10:27 竞态缺陷 2 红（§6），z3 修复后转绿。

## 9. `lib/client.js` 与源码一致性核对

- 核对前（10:35:03）：`lib/client.js` mtime 10:13:06、sha256 `0e1358f196e3398f5d9ac72ddae1046cb179806bc2696edf3cefe434578b40c3`——**落后于源码**（`TasksTab.tsx` 10:22:55、`state.ts` 10:29:10 的修复未进产物）；`lib/index.js` sha256 `7a37c7ddf3a538a917cc6ef5dab20a9b05faa3e186cd66e86042458215e80527`。已先备份到 `/tmp`（核对后删除）。
- 执行 `pnpm build`（10:35:03，exit 0）：`lib/client.js` → `bce1c43b57935857661b42fb832d42117225d56d93ca1dc4746ffcf91c3fa151`；`lib/index.js` → `bf126f6db52ac6bd65030f424c45edbc2e1bfef9d4e3e0ef18be9638347cd7d4`。再次 `pnpm build`（10:35:12）两哈希**完全不变** → 构建幂等。
- 一致性检查：`find src -type f -newer lib/client.js` 与 `-newer lib/index.js` 均为空（产物不落后于当前源码）；`lib/client.js` 中 `pickedIds.has(storeSelected)` 1 处（r77 回落逻辑）、`switchingRun` 4 处（r79 加载态）、`view.detailRunId !== key` 3 处（竞态守卫）。
- 双产物 `node --input-type=module -e "await import('./lib/index.js')"` 与 `await import('./lib/client.js')` 均 exit 0、无输出。
- 注意：构建时点为 10:35:11（源码：`state.ts` 10:29:10、`TasksTab.tsx` 10:22:55、`nav.ts` 内容未变）；此后仅 `test/r57-run-scoped-jump.test.ts`（10:35:38，测试文件）变化，不影响产物。若 r79 收口前再有 `src/` 改动，需由 r79 负责人重新 `pnpm build`。

## 10. 未验证项 / 环境限制

- **无真实浏览器 / 真机渲染验证**：本机无 react-dom/浏览器驱动，TasksTab/TaskTable 用例通过 `module.registerHooks` + React 垫片静态渲染为 HTML 字符串，验证的是真实组件 `props → 输出结构/文本/onClick` 行为，不是真实 DOM 挂载、布局、样式或键盘可达；面板视觉与真机点击需真机复核（建议 `scripts/real-host-smoke.mjs --execute` 隔离宿主或队长真机验证）。
- **无真实宿主（DSH）联调**：未起宿主、未在真实面板打开任务页；`selectRun`/`openRun` 时序通过 `TasksTab` 驾驶器（可控 `setSnapshot` 交付时刻）与真实 `createPanelStore` 的 promise 单测两条路径验证，未覆盖真实 HTTP 慢响应/乱序到达的真实网络路径（竞态用可控悬挂 promise 复现并锁定，比真网络更确定）。
- **加载态/错误态文案依赖**：断言使用既有文案「正在读取历史 run」「读不到这条历史 run」与 `data-run-id`/`data-task-row`/`data-task-toggle`/`data-selected` 等既有属性；若后续改文案/属性名，QA 测试需同步调整。
- **变异仅 1 组（M1）**：按要求只做了「`nav.ts` 有效选中注回旧逻辑」；`TasksTab` 的「旧详情不残留」「失败不循环」「历史 drill-in 不被打断」未做单独源码变异红证，仅由行为断言覆盖；竞态守卫不在本次变异范围（由 2 例新增测试在修复前实测红作为红证）。
- **r77 落盘前契约变更**：本报告按 r79 定稿契约验收；若 r79 后续再改契约（如 `selectRun` 语义、`detailRunId` 判定），需同步迁移 QA 测试并重跑。
- pnpm 提示 Node `v26.11.1` 不在 engines 声明范围（`^24.22.3 || >=26.13.1`），属环境告警，不影响本次 typecheck/build/测试。
- 队友对 `test/r77-run-card-selection.test.ts`、`test/r57-run-scoped-jump.test.ts`、`test/r79-act-run-target.test.ts` 的迁移内容非 QA 写域，本报告仅从门禁结果确认其全绿，不逐条独立评审。

## 11. 遗留风险 / 后续

- r79 仍在对齐中的文件若再改动：需重跑 `pnpm typecheck`、QA 18 例、9 文件回归、全量 `pnpm test`、`pnpm build` 并核对产物哈希。
- `state.ts` 竞态修复采用「回写前比对 `view.detailRunId`」：若用户在 A 请求在飞时先 `closeRun()` 再 `openRun(A)`（同一 run 重新打开），旧请求的迟到响应与当前 `detailRunId===A` 相同会正常回写（幂等，可接受）；若先切到 B 再点回 A 时存在两条 A 请求，先发后到的都可能回写（同目标 run、数据相同，可接受）。
- `lib/client.js` 当前哈希 `bce1c43b…`（10:35:11 构建）仅对应该时点源码；发版前须再跑一次 `pnpm build` 确认。
- r77 任务卡原验收不包含真实宿主/真机行为，发版前按团队惯例做真机冒烟。

## 12. 清理

- 未启动任何常驻进程或端口；仅运行一次性 `pnpm typecheck` / `node --test` / `pnpm test` / `pnpm build` / `node -e import` 命令。
- 临时文件已清理：`/tmp/r77-nav-backup2.ts`、`/tmp/r77-lib-client.before.js`、`/tmp/r77-lib-index.before.js`、`test/.tmp-r77-r57-probe*.test.ts`（r57 迁移验证副本）、`/private/tmp/r77-qa-section*.txt`、`/private/tmp/r77-race-probe.test.ts` 均已删除；仓库内无临时脚本或日志残留。
- `/tmp/r77-x3-qa.log`、`/tmp/r77-x3-mutation.log`、`/tmp/r77-x3-regression.log`、`/tmp/r77-x3-full.log`、`/tmp/r77-x3-typecheck.log`、`/tmp/r77-x3-build.log`、`/tmp/r77-x3-import.log`、`/tmp/r77-x3-r57.log` 为留证日志（仓库外）。
- 未执行 `git commit` / `git push`；产品源码 `src/` 无 QA 侧写入（仅 `src/client/nav.ts` 的临时变异已逐字节恢复）。
