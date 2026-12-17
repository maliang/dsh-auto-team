# r79 选中 run 卡即可操作该 run · 发布记录（v0.3.5）

| 项 | 内容 |
|---|---|
| 版本 | `dsh-auto-team` 0.3.4 → **0.3.5**（patch，`package.json#version` 唯一来源） |
| 日期 | 2026-12-17 |
| 任务夹 | `docs/teamflow/2026-12-17-r79-run-card-operations/` |
| 依据 | `01-tech.md`（技术方案）、`02-qa-report.md`（z4 QA 独立验收，结论 **PASS**，14 例独立测试，5 个变异均判红后恢复） |
| 记录人 | docs-z5-th0p0r（技术文档工程师） |
| 状态 | **本地发布就绪（工作树）**：版本号、双语 README、AGENTS §5 与本记录已更新；`pnpm typecheck`、全量 `pnpm test` 已在本任务末尾实测通过（见 §3）；`pnpm build` / 双产物 import 证据来自 z4（`02-qa-report.md` §4）。未执行 `git commit`/`push`、未安装到任何 profile、未发布 npm。 |

## 1. 变更点（相对 v0.3.4）

- **动作作用域单一真值**（新文件 `src/shared/run-scope.ts`）：
  - `RUN_SCOPED_ACTION_TYPES` 18 个（`pause / resumeTeam / dispatch / cancel / closeRun / setTaskRole / cancelTask / skipTask / pauseTask / resumeTask / updateAcceptance / message / resume / receipt / reviewTask / confirmPending / rejectPending / forceParallel`），`SESSION_ACTION_TYPES` 8 个（`toggle / saveRole / deleteRole / restoreDefaultRoles / saveSettings / saveMemory / deleteMemory / curateMemory`），两集合互斥且并集覆盖 `PanelAction['type']`（有测试逐一对账）。
  - `RUN_ID_REQUIRED_TYPES = ['confirmPending', 'rejectPending']`：确认/拒绝的目标只能由请求体 `runId` 给出，必须显式。host 的 `bridge.ts` 与 client 的 `state.ts` 都从这里取分类，不再各自手写字符串数组。
- **宿主：显式 `runId` 真正落到目标 run**（`src/host/bridge.ts`）：
  - 新增唯一目标解析 `resolveActRun(sessionId, action, runId)`（`:2402`），`actUnlocked` 入口统一调用（`:2519` 起）；`preflightGate`（`:2352`）、`lockKeyOf`（`:2470`）、`resolvePending`（`:2434`）、`admissionOf`（`:2566`）以及 `executeActionUnlocked` 各 run 级分支都按解析后的目标 run 读写 state，不再回到 `loadState(sessionId)`（缺省 `runId` 时仍等价于「最新 run」，旧调用零变化）。
  - 显式 `runId` 校验：空串/空白/非字符串 → `BAD_REQUEST: runId 必须是非空字符串`；请求体 `runId` 与 `action.runId`（`dispatch`/`closeRun`）同时存在且不等 → `BAD_REQUEST: runId 与 action.runId 不一致`；`confirmPending`/`rejectPending` 缺 `runId` → `BAD_REQUEST: 确认/拒绝必须指定 runId`；显式 `runId` 不存在或属于别的会话 → `NOT_FOUND: 找不到运行 <id>（会话里没有这个 run）`，**绝不回落到最新 run**，错误回执不附其他 run 的快照。
  - 会话级动作即使带了 `runId` 也完全忽略（不校验存在、不参与 run 锁）。`snapshot(sessionId, runId?)` 显式 `runId` 找不到时抛 `NOT_FOUND`。
  - `src/host/http.ts`：`GET /api/auto-team/snapshot` 读 query `runId`、`POST /api/auto-team/act` 读 body `runId` 并原样透传给 bridge（缺省时不带该参，字节级兼容旧调用）；路由数仍为 3，未新增路由。
  - `src/host/adapters.ts`：结构化错误按 code 给 HTTP 状态码——`NOT_FOUND` → 404、`BAD_REQUEST` → 400，其余（含旧字符串错误）保持 200。
  - `RunDetailView` 新增可选 `paused?: boolean`（`src/shared/types.ts`），`src/host/library.ts:270` 以 `state.plan.status === 'paused'` 投影。
- **客户端：选中哪张 run 卡，读和写都指向哪条 run**：
  - `src/client/api.ts`：`snapshot(sessionId, runId?)` 在 query 追加 `&runId=`；`act(sessionId, action, runId?)` 在请求体带 `runId`；缺省/空串时请求体与 query 保持 r78 原样。
  - `src/client/state.ts`：store 新增 `selectedRunId: string | null`（`:55`，`null` = 跟随最新）与 `selectRun(runId)`；`refresh()` 与 `act()` 都以所选 run 为目标；旧响应由 `snapshotEpoch` + `selectedRunId` 双比较丢弃（`:230`、`:264`）；带 `runId` 的 GET 失败而不带的成功时清选中回落最新，选中 run 退出顶部候选时同样回落（r77 语义保留）；会话级动作永不发送 `runId`（即便调用方显式传入）；动作响应属于别的 run 时不覆盖当前视图。
  - `src/client/tabs/TasksTab.tsx`：`historicalRunId` 只剩**资料库/历史 drill-in** 一种只读（`:99`）；顶部选中的 run 卡（即使不是最新）全部可操作，`viewedRunId = historyDrillIn ? requestedRunId : (snapshot?.runId ?? '')`（`:101`），任务动作经 `runTaskAction` 携带该 runId（`:197`）；`onTaskAction = historicalRunId === null ? runTaskAction : undefined`（`:205`）；顶部卡瞬时切换（有效选中 ≠ 快照 run）时下方显示加载态，不渲染旧 run 内容；历史 drill-in 仍无操作入口、`paused` 不借用快照。
  - `src/client/Panel.tsx`：暂停/继续按选中 run 的 `runId` 发送；确认/拒绝把 `pendingConfirmation` 所属 `runId` 交给 `act`；`pauseBusy` 绑定被点的 run，切卡后新卡按钮不被旧请求禁用。
  - `src/client/LibraryPage.tsx:268`：资料库「继续成员」显式使用正在浏览的 `openRunId`，不依赖顶部选中。
  - `src/client/viewmodel.ts:3970`：`buildRunDetail` 的 `paused` 来自传入快照/详情的同源投影，`RunHeader` 的暂停态只看所选 run 自己。
- **仅剩待验收任务时仍能召集验收成员**（z6，`src/host/team/auto-dispatch.ts:141`）：`shouldAutoDispatch` 在 `ready.length === 0` 时若投影中仍有 `status === 'review'` 的任务返回 `{ ok: true }`，让 `dispatchReady` 走到 `conveneReviewers`；无 ready 且无 review 仍返回 `{ ok: false, reason: '没有就绪任务' }`。
- **测试**：
  - 新增 4 个文件共 **41 例**：`test/r79-act-run-target.test.ts`（z2 host 契约，9 例）、`test/r79-run-card-operations.test.ts`（z3 client 行为，15 例）、`test/r79-review-only-convene.test.ts`（z6，3 例）、`test/r79-run-card-operations-qa.test.ts`（z4 独立验收，14 例：双 run 夹具下 7 个动作只改旧 run 且其它 run 字节级不变、缺省/别会话/非法 runId 无副作用、`/act` 路由透传、client 静态/纯函数契约、pending 归属、dispatch 目标、确认类必填）。
  - 既有测试迁移（不删覆盖，补 `runId` 或新契约断言）：`test/bridge.test.ts`、`test/captain.test.ts`、`test/dispatch-nonblocking.test.ts`、`test/gate-cwd.test.ts`、`test/r57-run-scoped-jump.test.ts`、`test/r72-gc-integration.test.ts`、`test/r72-promote-integration.test.ts`、`test/run-switcher.test.ts`、`test/r77-run-card-selection.test.ts`、`test/r77-run-card-selection-qa.test.ts`（后两个由 r77 的「顶部选中即只读」迁移为 r79「顶部选中可操作、历史 drill-in 只读」，新增断言）。迁移后净 −24 例。
  - 全量实测 **2008 例 = 2006 通过 + 0 失败 + 2 skipped**（缺省 skip 的是 `R24_REAL_RUN`、`R65_REAL_RUN` 两个真机可选钩子）；基线 1991 → 2008 = 1991 + 41 − 24。
- **文档/元数据**：`package.json` 版本 `0.3.4` → `0.3.5`（仅 `version` 字段，依赖/lockfile 未动）；`README.md`、`README.en.md` 顶部版本同步为 `dsh-auto-team@0.3.5`、测试基线同步为「2006 通过 / 2008 例 / 2 skipped」；`AGENTS.md` 验证命令注释的用例数同步为 2008，§5 追加本条目；本发布记录。`AGENTS.md` 文末 TeamFlow 托管区未动。
- **范围提示**：工作树同时含并行 run（r77、r78 等）对 `src/`、`test/`、`lib/` 与各自 `docs/teamflow/` 的未提交改动；本记录只声明 r79 验收范围内的行为与证据。z5 只改版本号与文档，**未改产品源码、未改 `lib/`**。

## 2. 验收标准（AC）与判定方式

判定基线：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`，Node `v26.11.1`，pnpm `10.34.7`。AC-1～AC-9 的测试与结果来自 `02-qa-report.md` §3；AC-10～AC-12 在本发布任务中判定。

| AC | 可观测结果 | 判定方式 | 结果 |
|---|---|---|---:|
| AC-1 | 显式旧 `runId` 的 `pause / resumeTeam / cancelTask / skipTask / pauseTask / resumeTask / updateAcceptance` 只改旧 run 的落盘文件；最新 run 与别会话 run 文件逐字节不变 | `node --test test/r79-run-card-operations-qa.test.ts`（7 条 AC-1/2 用例） | PASS |
| AC-2 | 操作返回的快照 `runId` 为目标 run，`deps.dispatch` 只收到目标 run 的 state | 同上 + `test/r79-act-run-target.test.ts` | PASS |
| AC-3 | 显式不存在 / 别会话 `runId` → 各动作 `NOT_FOUND`、无 pending 写入、不回退最新 run 快照、三个 run 文件字节不变且零副作用（dispatch 0、resume 0、消息 0、回执/门禁 0） | `node --test test/r79-run-card-operations-qa.test.ts`（`AC-3 …`） | PASS |
| AC-4 | `runId` 为空串 / 空白 / 非字符串 → `BAD_REQUEST`、无 pending、run 文件字节不变；请求体 `runId` 与 `action.runId` 冲突 → `BAD_REQUEST`；确认/拒绝缺 `runId` → `BAD_REQUEST` 且 pending 保留 | 同上（`AC-4 …`）+ `test/r79-act-run-target.test.ts` | PASS |
| AC-5 | `runId` 缺省仍作用最新 run（旧调用兼容），旧 run 文件不变 | `node --test test/r79-run-card-operations-qa.test.ts`（`AC-5 …`） | PASS |
| AC-6 | `POST /api/auto-team/act` 读 body `runId` 透传：显式旧 runId 生效、缺省=最新、跨会话 `NOT_FOUND`、非字符串/空串 `BAD_REQUEST`；`GET /snapshot?runId=` 命中目标 run（`paused` 来自目标 run），找不到 → 404 `NOT_FOUND` | 同上（`AC-6 …`）+ `test/r79-act-run-target.test.ts`「HTTP 层…」 | PASS |
| AC-7 | 客户端 store：选中旧 run 后 run 级动作 `POST /act` 带该 `runId`（含「刚 selectRun、旧 run 快照未返回」时 `selectedRunId` 优先于过期 `snapshot.runId`）；会话级 `toggle` 不带 `runId`；`selectRun(null)` 回跟随最新后 refresh 不带 `runId` | `node --test test/r79-run-card-operations-qa.test.ts`（`AC-7 …`）+ `test/r79-run-card-operations.test.ts` | PASS |
| AC-8 | 客户端静态/纯函数：`viewedRunId = historyDrillIn ? requestedRunId : (snapshot?.runId ?? '')`；任务动作走 `actFeedback(act, action, viewedRunId)`；`historyDrillIn` 时 `onTaskAction`/`onTogglePause` 为 undefined；`paused` 来自正在查看 run 的 `detail.paused`；Panel `targetRunId = snapshot?.runId`，确认/拒绝带 `pendingConfirmation.runId`；`buildRunDetail` 的 `paused` 只来自传入快照/详情 | 同上（`AC-8 …`） | PASS |
| AC-9 | 待确认按目标 run 归属：旧 run 的 `pendingId` 拿去新 run 确认 → `NOT_FOUND` 且三个 run 字节不变；旧 runId 确认成功且只改旧 run；`dispatch` 显式旧 runId 只派旧 run | 同上（`AC-9 …`） | PASS |
| AC-10 | 仅剩 `review` 任务的 run：`shouldAutoDispatch` 返回 `{ ok: true }`，dispatcher 召集验收成员并发出待验收清单（started=0/failed=0 不算失败）；无 ready 且无 review 仍返回 false「没有就绪任务」 | `node --test test/r79-review-only-convene.test.ts`（3 例） | PASS |
| AC-11 | r77/r78 既有语义不回归：顶部卡选中回落、`historyDrillIn` 只读、`taskOverviewOf` 全量分组、`flowLayoutOf` 波次/角色块分组、r76 任务列表全量 | 全量 `pnpm test`（2006 通过 / 0 失败） | PASS |
| AC-12 | 发布元数据同批：`package.json` 为 `0.3.5`，两份 README 顶部版本号一致、测试基线与实测一致（2008 例 / 2006 通过 / 2 skipped），`AGENTS.md` §5 有 2026-12-17 r79 条目，本记录存在且含 `runId` | `grep -q '"version": "0.3.5"' package.json`；`node --test test/r33-readme-guard.test.ts`；`test -f docs/teamflow/2026-12-17-r79-run-card-operations/03-release-notes.md && grep -q 'runId' docs/teamflow/2026-12-17-r79-run-card-operations/03-release-notes.md` | PASS |

## 3. 验证命令与测试基线

### 3.1 本任务（z5）收尾实测

工作目录：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`。

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 通过（无输出） |
| `pnpm test > /tmp/r79-z5-full.log 2>&1` | 0 | `tests 2008 / pass 2006 / fail 0 / cancelled 0 / skipped 2 / todo 0`，duration ≈18.3s |
| `node --test test/r33-readme-guard.test.ts` | 0 | README 双语版本号与 `package.json` 一致、命令逐字一致（7 例） |

### 3.2 可复现的最小验证路径

```bash
# 以下命令都在仓库根执行（前置：Node v26.11.1 / pnpm 10.34.7，已 pnpm install）
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team

# 1) 定向：r79 新增的 4 个测试文件，期望退出码 0、fail 0
node --test test/r79-act-run-target.test.ts test/r79-run-card-operations.test.ts \
  test/r79-review-only-convene.test.ts test/r79-run-card-operations-qa.test.ts

# 2) 类型检查，期望退出码 0、无输出
pnpm typecheck

# 3) 结构不变量：共享分类存在且两端引用，期望全部退出码 0
test -f src/shared/run-scope.ts && grep -q 'isRunScopedAction' src/host/bridge.ts && grep -q 'isRunScopedAction' src/client/state.ts

# 4) 全量：期望退出码 0，尾部 tests 2008 / pass 2006 / fail 0 / skipped 2
pnpm test > /tmp/r79-z5-full.log 2>&1; rc=$?; tail -8 /tmp/r79-z5-full.log; echo "exit=$rc"
```

### 3.3 构建与产物（证据来自 z4，`02-qa-report.md` §4）

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `pnpm build` | 0 | `lib/index.js` 823.53 kB（gzip 270.26 kB）；`lib/client.js` 680.76 kB（gzip 174.39 kB） |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 产物可加载 |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 产物可加载 |

基线变化说明：v0.3.4（r78）基线 1991 例（1989 通过 + 2 skip）→ v0.3.5 实测 **2008 例（2006 通过 + 0 失败 + 2 skip）**；新增 r79 测试 41 例，迁移既有测试净 −24 例。

## 4. 回滚预案

r79 无数据迁移、无 schema 版本变化、无新增持久化字段、无新增 HTTP 路由（路由数仍为 3）；`runId` 为可选参数，缺省语义与 r78 相同。唯一的向后不兼容点是 `confirmPending`/`rejectPending` 现在必须显式带 `runId`（r79 客户端与 r79 测试已同批更新，旧客户端从不发送该参数的情况不适用）。

1. **整体回退到 v0.3.4（推荐，一次做完）**：
   - 若 r79 已单独提交：`git revert <r79 提交>`（或 `git checkout <r78 提交> -- <r79 改动文件>`），删除新增文件 `src/shared/run-scope.ts` 与 4 个 `test/r79-*.test.ts`（含 `test/r79-run-card-operations-qa.test.ts`），并把 `test/r77-run-card-selection*.test.ts`、`test/run-switcher.test.ts` 恢复到 r78 版本。
   - 若仍在当前工作树（未提交、且混有并行 run 改动）：**按文件/按 hunk 回退，不要整文件 checkout**。r79 负责的文件：`src/shared/run-scope.ts`（删除）、`src/shared/types.ts`（`RunDetailView.paused`、`ActRequest` 注释）、`src/host/bridge.ts`、`src/host/http.ts`、`src/host/adapters.ts`（404/400 映射）、`src/host/library.ts`（`paused` 投影）、`src/host/team/auto-dispatch.ts`（review-only 放行）、`src/client/api.ts`、`src/client/state.ts`、`src/client/viewmodel.ts`（仅 `buildRunDetail` 的 `paused` 投影那处，**不要**碰 r78 的 `flowLayoutOf` 波次分组改动）、`src/client/Panel.tsx`、`src/client/tabs/TasksTab.tsx`、`src/client/LibraryPage.tsx`（`resume` 的 `openRunId`）、`lib/index.js`、`lib/client.js`（回退源码后必须重跑 `pnpm build` 重建）。`src/client/nav.ts` 的 r77 改动、r78 的 `FlowCanvas.tsx` 文案不属于 r79，保持不动。
   - 回退后同步：`package.json` 版本改回 `0.3.4`，两份 README 顶部版本与测试基线改回 1991/1989，删除 `AGENTS.md` §5 的 r79 条目并恢复验证命令注释里的 1991，删除本任务夹 `03-release-notes.md`（或保留并在顶部标注「已回退」）。
   - 验证：`pnpm typecheck && pnpm test && pnpm build` 退出 0，双产物 `import` 退出 0；测试数以回退完成后的实际输出为准（仅 r79 回退时应回到 1991 例 / 1989 通过 / 2 skipped；如并行 run 已合入则以合入后基线为准）。
2. **分步回退顺序（两半之间有一周不兼容窗口，按序做）**：
   - 先回退客户端（M3：`api.ts` / `state.ts` / `Panel.tsx` / `TasksTab.tsx` / `LibraryPage.tsx` / `viewmodel.ts` 的 `paused` 投影）→ r78 前端恢复「顶部选中走 openRun 只读」，r79 宿主对不带 `runId` 的旧调用仍按最新 run 处理，兼容可用。
   - 再回退宿主（M2：`bridge.ts` / `http.ts` / `adapters.ts` / `library.ts` / `types.ts` / `run-scope.ts` 与 `lib/` 重建）。
   - **不要只回退宿主而保留 r79 客户端**：r79 客户端发 `confirmPending`/`rejectPending` 时带 `runId`，而 r78 路由层不读 body `runId` 且旧 bridge 对确认类不要求 runId——行为会退回「按最新 run 核销」，不再满足 r79 的 AC-9。
3. **只回退 z6（review-only 放行）**：仅恢复 `src/host/team/auto-dispatch.ts` 中 `if (ready.length === 0) return { ok: false, reason: '没有就绪任务' }` 这一段并重建 `lib/`；其余 r79 行为不受影响，但「只剩 review 任务时无人验收」的旧问题会复现。
4. **紧急止血（不重建即可）**：`lib/` 是 profile 的安装源，回退 `lib/index.js`、`lib/client.js` 到 v0.3.4 产物并重装插件即可让界面回到 r78 行为（注意此时 `src/` 与 `lib/` 会短暂不一致，事后必须补做第 1 步）。

## 5. 范围外 / 已知限制 / 风险

1. **真机浏览器点击未验证**：z4 只做 host / 路由 / store 单测、纯函数与源码契约断言、双产物构建与 import；`TasksTab.tsx` / `Panel.tsx` 的「历史只读、paused 来自所选 run、动作带目标 runId」是源码静态断言 + `buildRunDetail` 纯函数断言，不是 React DOM 渲染点击断言；未起第二宿主做无头浏览器真实点击。
2. **正向「显式旧 runId → 只改旧 run」覆盖不完整**：已逐一覆盖 `pause / resumeTeam / cancelTask / skipTask / pauseTask / resumeTask / updateAcceptance / dispatch / confirmPending`；`rejectPending / forceParallel / reviewTask / setTaskRole / message / resume / receipt / cancel` 只做了 `NOT_FOUND` 无副作用断言。这些动作都经同一个 `resolveActRun` 入口，属结构不变量 + 错误路径锁定。
3. **未做并发压测**：`lockKeyOf`、并发点击、同 run 串行锁未构造并发用例；只在 AC-7 覆盖「选中后立即 act 与在飞 refresh」的顺序语义。
4. **破坏性变更**：`confirmPending`/`rejectPending` 不带 `runId` 由「按最新 run 核销」变为 `BAD_REQUEST`（pending 保留）。若存在第三方直接调用 `POST /act` 的确认类请求，需同批补 `runId`。
5. **并行 run 未验收部分**：工作树里的 r77/r78 等改动不在本记录验收范围；`viewmodel.ts`、`adapters.ts`、`nav.ts` 等文件含并行 run 的 hunk，回退时须按 hunk 处理（见 §4）。
