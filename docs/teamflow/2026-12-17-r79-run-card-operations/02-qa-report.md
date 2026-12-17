# r79 选中 run 卡即可操作该 run · QA 独立验收报告（z4）

- 日期：2026-12-17
- 角色：QA 测试工程师（z4，独立验收）
- 工作目录：`/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`
- 环境：Node `v26.11.1` / pnpm `10.34.7`（pnpm 提示 engines 期望 `^24.22.3 || >=26.13.1`，与本次判定无关）
- 被测范围：z2（host 侧 bridge.act 的显式 runId 落到目标 run + `/act` 路由透传）、z3（client 侧选中 run 卡后的动作路由 / historyDrillIn 只读 / paused 来自所查看 run）、z6（仅剩 review 任务时仍能召集 reviewer，已单独评审）；QA 不改产品源码

## 1. 结论

**PASS。** 显式 `runId` 已真正作用到目标 run：`pause / resumeTeam / cancelTask / skipTask / pauseTask / resumeTask / updateAcceptance` 对旧 run 生效且最新 run、别的会话 run 的落盘文件逐字节不变；显式不存在 / 别会话 `runId` → `NOT_FOUND` 且零副作用；`runId` 缺省仍作用最新 run；`/act` 路由读 `body.runId` 透传到 `bridge.act`；客户端选中旧 run 后 run 级动作带该 `runId`、会话级动作不带、再点回跟随最新后不带；`historyDrillIn` 只读且 `paused` 来自正在查看的 run。

独立验收测试 **14 例全绿**；5 个变异自检（不转发 runId / 忽略显式 runId / 丢 selectedRunId 回落 / 历史视图放开暂停入口 / 暂停继续不带目标 runId）全部被独立测试判红，源码按备份 `cmp` 还原；`pnpm typecheck`、全量 `pnpm test`、`pnpm build`、双产物 `import` 均退出 0。未发现实现缺陷。

## 2. 交付物

| 文件 | 说明 |
|---|---|
| `test/r79-run-card-operations-qa.test.ts` | **新增**独立 QA 验收测试（14 例，698 行），自带宿主夹具 / 临时 runs 目录 / fake fetch，不复用 z2/z3 测试的断言与 helper |
| `docs/teamflow/2026-12-17-r79-run-card-operations/02-qa-report.md` | 本报告 |
| `lib/index.js`、`lib/client.js` | QA 收尾 `pnpm build` 重建的双产物（构建退出 0） |

产品源码未改。5 个变异自检期间临时注入的 `src/host/http.ts`、`src/host/bridge.ts`、`src/client/state.ts`、`src/client/tabs/TasksTab.tsx`、`src/client/Panel.tsx` 均已从 `/tmp/r79-qa-mut/` 备份恢复并 `cmp` 校验一致（见 §5）。z2/z3/z6 留下的工作区改动保持原样。

## 3. 验收判定表

| 验收点 | 独立测试用例 | 结果 |
|---|---|---|
| AC-1/2 `pause`（draft→paused）显式旧 runId：只改旧 run；最新 run、别会话 run 文件逐字节不变 | `AC-1/2 显式旧 runId 的 pause 只改旧 run，最新/别会话 run 文件逐字节不变` | 通过 |
| AC-1/2 `resumeTeam`（paused→离暂停态）显式旧 runId：只改旧 run | `AC-1/2 显式旧 runId 的 resumeTeam …` | 通过 |
| AC-1/2 `cancelTask`（先 `CONFIRM_REQUIRED` 把 pending 落旧 run、再带旧 runId 确认）只取消旧 run 的 t1 | `AC-1/2 显式旧 runId 的 cancelTask …` | 通过 |
| AC-1/2 `skipTask`（同样走二次确认）只跳过旧 run 的 t1 | `AC-1/2 显式旧 runId 的 skipTask …` | 通过 |
| AC-1/2 `pauseTask` 只暂停旧 run 的 t1 并记 `taskPauses.t1` | `AC-1/2 显式旧 runId 的 pauseTask …` | 通过 |
| AC-1/2 `resumeTask`（旧 run t1=paused）恢复 pending 并清 `taskPauses.t1` | `AC-1/2 显式旧 runId 的 resumeTask …` | 通过 |
| AC-1/2 `updateAcceptance` 只改旧 run 的验收命令 `exit 42 # qa-r79` | `AC-1/2 显式旧 runId 的 updateAcceptance …` | 通过 |
| AC-3 显式不存在 runId 或别会话 runId → 12 个动作全部 `NOT_FOUND`、无 `pendingId`、不回退最新 run 快照；三个 run 文件字节不变且零外部副作用（dispatch 0、resume 0、消息 0、回执/门禁 0） | `AC-3 显式不存在 / 别会话 runId → NOT_FOUND，三个 run 文件逐字节不变且零副作用` | 通过 |
| AC-4 `runId` 为 `''` / `'   '` / `42` / `null` / `{id}` / `[runId]` → `BAD_REQUEST`、无 pending、三个 run 文件字节不变 | `AC-4 runId 为空串 / 空白 / 非字符串 → BAD_REQUEST，三个 run 文件字节不变` | 通过 |
| AC-5 `runId` 缺省仍作用最新 run：pause 改最新 run、旧 run 文件不变；缺省的待确认挂最新 run、旧 run 无 pending | `AC-5 runId 缺省仍作用最新 run：旧 run 文件不变，最新 run 被改` | 通过 |
| AC-6 `POST /act` 读 `body.runId` 透传：带旧 runId 的 `pauseTask` 只改旧 run、结果快照为旧 run；缺省→最新 run；别会话 runId→`NOT_FOUND` 且字节不变；`runId:123`→`BAD_REQUEST`；`runId:''`→`BAD_REQUEST`（不当作缺省）；`GET snapshot?runId=` 命中旧 run 且 `paused=false`、`GET …runId=NEW` `paused=true` | `AC-6 adapter /act 读 body.runId 并透传：旧 run 生效、缺省=最新、跨会话 NOT_FOUND、非字符串 BAD_REQUEST` | 通过 |
| AC-7 客户端 store：选中旧 run 后 run 级动作 `POST /act` body 带该 `runId`（含「刚 `selectRun`、旧 run 快照未返回、snapshot 仍是新 run」时 `selectedRunId` 优先于过期 `snapshot.runId`）；会话级 `toggle` 不带 `runId`；`selectRun(null)` 回跟随最新后 refresh 不带 `runId`、快照为新 run 且 `paused=false`；旧 run 快照 `paused=true` | `AC-7 客户端 store：选中旧 run 后 run 级动作 POST body 带该 runId；会话级动作不带；回跟随最新后不带` | 通过 |
| AC-8 客户端静态/纯函数：`viewedRunId = historyDrillIn ? requestedRunId : (snapshot?.runId ?? '')`；任务动作走 `actFeedback(act, action, viewedRunId)`；`historyDrillIn` 时 `onTaskAction`、`onTogglePause` 为 undefined；`paused` 取 `detail.paused`（非历史视图），历史视图恒 false；Panel `targetRunId = snapshot?.runId` 交给 `actFeedback`，确认/拒绝带 `pendingConfirmation.runId`；`buildRunDetail` 的 `paused` 只来自传入快照（旧 run 快照→true，新→false） | `AC-8 客户端静态/纯函数：historyDrillIn 只读、paused 与动作路由自正在查看的 run` | 通过 |
| AC-9 待确认按目标 run 归属：旧 run 的 pendingId 拿去新 run 确认 → `NOT_FOUND` 且三个 run 字节不变；用旧 runId 确认成功且只改旧 run；`dispatch` 显式旧 runId 只派旧 run（deps.dispatch 只收到旧 run 状态）、新 run 与别会话文件不变 | `AC-9 待确认按目标 run 归属（跨 run 核销 NOT_FOUND 且字节不变）；dispatch 显式旧 runId 只派旧 run` | 通过 |

## 4. 门禁证据

| 命令 | 退出码 | 结果 |
|---|---|---|
| `node --test test/r79-run-card-operations-qa.test.ts` | 0 | tests 14 / pass 14 / fail 0 / skipped 0 |
| `pnpm typecheck` | 0 | `tsc --noEmit` 无输出（首次因 QA 测试多 import 了一个不存在的类型 `RunState` 报 TS2305，已删该 type-only import 后通过——属 QA 自身测试笔误，与实现无关） |
| `pnpm test > /tmp/r79-z4-full.log 2>&1` | 0 | **tests 2008 / pass 2006 / fail 0 / cancelled 0 / skipped 2**（2 例缺省 skip 的真机可选钩子），duration ≈19s |
| `pnpm build` | 0 | `lib/index.js` 823.53 kB（gzip 270.26 kB）；`lib/client.js` 680,760 字节 |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 产物可加载 |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 产物可加载 |
| z4 验收链（typecheck → full test → build → 双 import → 报告存在且含 `PASS`） | 0 | 见回执 |

测试总数变化说明：r79 前基线 1991 例（1989 通过 + 2 skip）；本 run 新增 z2 `test/r79-act-run-target.test.ts`（9 例）、z3 `test/r79-run-card-operations.test.ts`（15 例）、z6 `test/r79-review-only-convene.test.ts`（3 例）、z4 独立验收（14 例），z3 同步迁移了 `test/r18-run-cards.test.ts` / `test/run-switcher.test.ts` / `test/r77-run-card-selection*.test.ts` 的部分用例（净 −24 例），全量实测 **2008 例 = 2006 通过 + 0 失败 + 2 skip**。

## 5. 变异自检（5/5 判红并原样恢复）

做法：把单文件备份到 `/tmp/r79-qa-mut/`，注入单点退化 → 跑独立 QA 测试（`node --test test/r79-run-card-operations-qa.test.ts`）→ 立刻从备份写回；最后逐文件 `cmp` 与原字节比对。

| # | 注入的退化 | 退出码 | 结果（pass/fail） | 被哪类用例抓住 |
|---|---|---|---|---|
| M1 | `src/host/http.ts` 的 `/act` 不转发 `body.runId`（第三参恒 `undefined`） | 1 | 13 / 1 | AC-6（旧 run 的 `pauseTask` 打到了最新 run） |
| M2 | `src/host/bridge.ts` `resolveActRun` 的 `const target = runId ?? embedded` 改为 `undefined`（忽略显式 runId，恒回落最新） | 1 | 3 / 11 | AC-1/2 七条 + AC-3 + AC-6 + AC-9 + AC-5 的旧 run 字节不变断言 |
| M3 | `src/client/state.ts` 的 run 级 `sendRunId` 去掉 `view.selectedRunId` 回落（只剩显式 / 过期 `snapshot.runId`） | 1 | 13 / 1 | AC-7 的「selectRun 后旧 run 快照未返回时立即 act」断言 |
| M4 | `src/client/tabs/TasksTab.tsx` 的 `onTogglePause` 去掉 `historicalRunId === null` 闸门 | 1 | 13 / 1 | AC-8（历史 drill-in 只读契约） |
| M5 | `src/client/Panel.tsx` 的 `const targetRunId = snapshot?.runId` 改为 `undefined` | 1 | 13 / 1 | AC-8（暂停/继续必须带目标 runId） |

恢复校验：`cmp -s` 对 `src/host/http.ts`、`src/host/bridge.ts`、`src/client/state.ts`、`src/client/tabs/TasksTab.tsx`、`src/client/Panel.tsx` 五个文件全部 `OK`；恢复后 QA 测试 14/14 通过。

QA 过程自省（不是实现缺陷）：AC-7 初稿先 `selectRun(旧)` 再 `await refresh()` 后才 act，此路径下 `snapshot.runId` 已等于 `selectedRunId`，M3（去掉 `selectedRunId` 回落）在初稿上不红（假绿）；已补「选中后、旧 run 快照尚未返回时立即 act」的断言，M3 才判红。变异脚本本身曾因正则少括号报错一次，已修正后重跑五条。

## 6. 未覆盖 / 未验证 / 环境限制

1. **真机浏览器点击未做**：本任务只做单测（host / 路由 / store）、纯函数与源码契约断言、双产物构建与 import，没有起第二宿主做无头浏览器真实点击（`GET/DELETE` 等宿主真实 HTTP 栈也未起进程验证；HTTP 层用 `registerHttpRoutes` 的 fake `req/res` 走真实路由 handler，`/act` 用真实 `buildHttpRoutes` + 真实 `bridge.act` + 真实 `RunsStore`）。
2. **正向「显式旧 runId → 只改旧 run」覆盖**：已逐一覆盖 `pause / resumeTeam / cancelTask / skipTask / pauseTask / resumeTask / updateAcceptance / dispatch / confirmPending`；`rejectPending / forceParallel / reviewTask / setTaskRole / message / resume / receipt / cancel` 只做了 `NOT_FOUND` 无副作用断言（其中 `cancel` 与 `message / resume / receipt` 在 AC-3 的 12 动作循环里），未逐一做「显式旧 runId 正向只改旧 run」的文件级断言。理由：bridge 侧目标解析收敛在 `resolveActRun` 唯一入口（结构不变量），且 AC-3 已锁定这些动作的错误路径不产生副作用。
3. **客户端组件渲染未做**：`TasksTab.tsx` / `Panel.tsx` 的「历史只读、paused 来自正在查看 run、动作带目标 runId」是**源码契约（静态字符串）+ `buildRunDetail` 纯函数**断言，不是 React DOM 渲染点击断言；真实渲染的点击行为留给真机验证。
4. **并发 / 锁语义未做并发级压测**：`lockKeyOf`、并发点击、同 run 串行锁未构造并发用例；仅在 AC-7 覆盖了「选择后立即 act 与在飞 refresh」的顺序语义，AC-2/3 用落盘字节比对间接证明无串写。
5. **历史 drill-in 的 `loadLibrary` 只读通道**（r77 范围）未在本任务重复验证，由既有 `test/r77-run-card-selection-qa.test.ts` 等回归覆盖。
6. 临时目录 `/tmp/r79-qa-mut/`、`/tmp/r79-z4-*.log` 为证据/备份，不在仓库内；测试夹具用的 `mkdtempSync` 临时目录在 OS 临时目录下，不影响仓库工作区。
