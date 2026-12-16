# r70 QA 全量回归报告

> 状态：**已完成**（2026-12-16 09:01 CST 全量门禁）｜任务：r2（全量回归，依赖 r1）｜环境：macOS，Node `v26.11.1`，pnpm `10.34.7`，仓库 `dsh-auto-team`。
> 范围：本卡只写本文件，未改任何产品代码/测试/文档；以下结论均来自本轮实测。任务卡原文不在仓库中，AC 按 `01-upgrade-audit.md` / `02-cleanup-audit.md` / `03-perf-token-audit.md` 的条目归并，不臆测逐任务标题。

## 1. 门禁结果（一次收尾全量执行，全部退出码 0）

| # | 门禁 | 命令 | 退出码 | 关键结果 |
|---|---|---|---|---|
| 1 | 类型检查 | `pnpm typecheck` | 0 | `tsc --noEmit` 无输出 |
| 2 | 全量单测 | `pnpm test > /tmp/auto-team-r70-t9-test.log` | 0 | `ℹ tests 1657` / `ℹ pass 1655` / `ℹ fail 0` / `ℹ skipped 2` |
| 3 | 双产物构建 | `pnpm build` | 0 | `lib/client.js 681.56 kB`（gzip 175.20 kB）、`lib/index.js 777.99 kB`（gzip 256.55 kB） |
| 4 | 产物含 t18 修复 | `grep -c memberForReviewRequest lib/index.js` | 0 | **2 命中**：定义 `:14226`、调用 `:14935` |
| 5 | 两条 r70 定向测试（构建后） | `node --test test/r70-review-identity.test.ts test/r70-receipt-race.test.ts` | 0 | `tests 12` / `pass 12` / `fail 0` / `skipped 0` |
| 6 | 宿主产物可 import | `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无异常 |
| 7 | 客户端产物可 import | `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无异常（`__ModuleLoader__` 守卫存在） |
| 8 | 发布清单 | `npm pack --dry-run > /tmp/auto-team-r70-pack.log` | 0 | 9 个文件，含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml`、`README.md`、`README.en.md`、`locale/en.json`、`locale/zh.json`、`package.json`、`LICENSE`；package 446.3 kB / unpacked 1.5 MB |
| 9 | README 兼容表与 `package.json` 一致 | 脚本逐项比对 + 抽读兼容表 | 0 | Node/dsh/React 三行与 `engines.node`、`engines.dsh`、`peerDependencies.react`、devDeps 一致；见 §2.1 |

被跳过的 2 例（缺省可选真机钩子，门禁不依赖）：
- `﹣ 可选真机钩子（R24_REAL_RUN）：真实残留 run 副本收口语义与合成夹具一致且不碰源文件` — 未设置 `R24_REAL_RUN`。
- `﹣ r65 ④（可选真机夹具）：R65_REAL_RUN 指向的真实 run 同样自愈且幂等` — 未设置 `R65_REAL_RUN`。

产物 import 已于构建完成后执行；`npm pack --dry-run` 清单见 `/tmp/auto-team-r70-pack.log`。测试脚本未残留自起进程/端口（全是 `node --test` 同步进程）。

## 2. 按 01–03 审计核对落实（t4–t8 / t11 / t12）

### 2.1 01 宿主兼容审计（`01-upgrade-audit.md` 的 P0）

| 审计项 | 落实证据（本轮实读/实跑） | 判定 |
|---|---|---|
| `ctx.root` 依赖会抛 `cannot get property "root" without inject` | `src/host/adapters.ts:575-598` `subscribeHostEvent` 只用 `ctx.on`，先试 `on.call(ctx, event, listener, { global: true })`，抛错回退两参 `on.call(ctx, event, listener)`，非函数直接返回；`grep -c ctx.root src/host/adapters.ts` = 0 | 通过 |
| 新测试用可红判据 | `test/host-runtime-contract.test.ts`（7 测通过）用 fake ctx 抛 `ROOT_GETTER_ERROR = 'cannot get property "root" without inject'` 并做静态扫描 | 通过 |
| Node/DSH 版本声明 | `package.json`：`engines.node ^24.22.3 \|\| >=26.13.1`、`engines.dsh >=0.3.0-rc.2 <0.4.0`、`@types/node ^24`；`.github/workflows/ci.yml:19` 固定 `24.22.3` | 通过 |
| README 兼容表（中/英）一致 | `README.md:7,26,91-100` 与 `README.en.md`：Node/dsh/React peer `^19.3.1`（devDeps `~19.3.1`）均与 `package.json` 一致；保留「仅激活+工具真机确认；面板渲染与 subagents 未真机回归」诚实边界 | 通过 |
| React 19 client 契约 | `test/client-r70-react19.test.ts`（6 测通过）；`lib/client.js` 中 `react/jsx-runtime` 0 命中、`require("react")` 1 处、`__ModuleLoader__` 守卫存在 | 通过 |

### 2.2 02 收口清理审计（`02-cleanup-audit.md`）

| 审计项 | 落实证据 | 判定 |
|---|---|---|
| P0-1 README 文档漂移（`auto_team_review` / 9 工具 / 任务状态全集 / reviewPolicy） | `README.md` 已列 9 个 `auto_team_*` 工具、`auto_team_review` 三段式用法、`reviewPolicy` 三态；`:57` 状态全集含 `pending/blocked/ready/waiting/running/gate/review/rework/done/paused/interrupted/failed/cancelled/skipped` | 通过 |
| P0-2 ARCHITECTURE 漂移 | 结构/工具/状态描述已对齐当前实现（本轮抽读） | 通过 |
| P0-3 AGENTS 版本漂移 | `AGENTS.md:10` 改为「当前版本：以 `package.json#version` 为唯一来源」 | 通过 |
| P1-1 auto-dispatch 注释与实现矛盾 | `src/shared/const.ts:55-59`、`src/host/team/auto-dispatch.ts:15` 改为「到上限进入冷却 → 冷却后自动重试一次」 | 通过 |
| P1-2 `PANEL_POLL_MS` 死常量 | `grep -rn PANEL_POLL_MS src test` = 0 | 通过 |
| P1-3 终态集合重复 3 份 | 单一来源 `src/shared/task-actions.ts:196 TERMINAL_TASK_STATUSES`；`src/host/store.ts:1242`、`src/host/team/dispatch.ts:1961` 改为别名；`test/r70-terminal-status-parity.test.ts` 17 测通过 | 通过 |
| P1-4 r24 测试依赖用户实盘 | `test/r24-stale-reconcile.test.ts` 改内联合成夹具 + `mkdtempSync`，真机分支为可选 `R24_REAL_RUN` 钩子（本轮 skip） | 通过 |
| P1-5 memory.md 路径过时 | `docs/teamflow/memory.md:12` 改为 `roles/*.json`（原 `roles/*.md`） | 通过 |
| P1-6 README「角色可删」措辞 | `README.md:70,115` 改为「内置角色与内置技能可改不可删（内置技能可恢复出厂）；用户自建角色与用户技能可删」 | 通过 |
| P1-7 `wire.test.ts` 断言信息过时 | `test/wire.test.ts:621` 断言信息为「宿主只注册 1 条 prefix 路由（4 条内部路由合成 1 条）」 | 通过 |

### 2.3 03 性能/token 审计（`03-perf-token-audit.md`）

| 审计项 | 落实证据 | 判定 |
|---|---|---|
| P0-1 F-10 `latestForSession` 每会话全量 load 两次 | `src/host/store.ts:908` 单次遍历；`test/perf-audit-r70.test.ts` 断言 3 个 run 只 load 3 次（旧实现 6 次）、损坏文件跳过、目录缺失零 load | 通过 |
| P0-2 F-09 run 已终结仍每 1.5s 加载 | `src/host/team/watcher.ts:126 summaryIsSettled(summary: Pick<RunSummary,'active'\|'status'>): boolean`；调用点 `src/host/team/watcher.ts:711`、`src/host/index.ts:481`；测试断言 3 个终态 run `store.load` 计数为 0（仅 list/短结构）、active run 照常 reconcile、`scanAwaitingReceipts` 只 load 3 次 | 通过 |
| P0-3 F-03 常驻提示词每轮重建（每 2s 一次 → 无缓存） | `src/host/prompt.ts` `registerCaptainPrompt(ctx, deps, sessionId, now: () => number = Date.now)` 内 `cache: {at, text} \| null`，`at < WATCHER_INTERVAL_MS (1500)` 复用，过期/时钟回拨重算；测试断言 TTL 内 `captainSection` 只调 1 次、过期后重算且输出格式不变、不同 session 缓存独立 | 通过 |
| P1-3 终态单一来源 | 同 §2.2 P1-3；`test/r70-terminal-status-parity.test.ts` 17 测通过 | 通过 |

新增测试文件本轮逐个跑过的用例数（合计 60 测全绿）：`r70-review-identity` 7、`r70-receipt-race` 5、`host-runtime-contract` 7、`perf-audit-r70` 8、`r70-flow-timeline` 10、`r70-terminal-status-parity` 17、`client-r70-react19` 6。

**未在本轮改动的审计项（只登记、非本轮 AC，不判失败）**：03 审计的 P1/P2 —— F-01（工具描述 7081 字符）、F-02（队长段 1829 字符）、F-04（成员提示词 4775–5538）、F-05（snapshot 省略 19816 B）、F-06（status compact 验收未截断）、F-08（`handleTriggerEvent` list+load）、F-11–F-15。它们仍留在 03 报告 backlog，后续卡处理。

## 3. t13–t17 时间线改造（对照 `05-flow-timeline-design.md`）

| 设计项 | 核对结果 | 判定 |
|---|---|---|
| §2.2 布局常量 | `src/client/viewmodel.ts:2840-2882` 逐项一致：`FLOW_NODE_WIDTH 180`、`FLOW_NODE_HEIGHT 64`、`FLOW_ROW_STEP 80`、`FLOW_PADDING 12`、`FLOW_NODE_TOP 54`、`FLOW_AXIS_TOP 12`、`FLOW_AXIS_HEIGHT 32`、`FLOW_LANE_HEAD_WIDTH 128`、`FLOW_LANE_HEAD_HEIGHT 32`、`FLOW_ZONE_GAP 8`、`FLOW_BACKLOG_WIDTH 196`、`FLOW_BACKLOG_PAD 8`、`FLOW_EDGE_RADIUS 8`、`FLOW_EDGE_CHANNEL_OFFSET 10`、`FLOW_EDGE_CHANNEL_MIN_X = FLOW_PADDING + FLOW_LANE_HEAD_WIDTH + FLOW_ZONE_GAP/2`、`FLOW_TICK_SPACING 112`、`FLOW_TIMELINE_MIN_WIDTH 320`、`FLOW_TICK_TARGET_MIN 2`、`FLOW_TICK_TARGET_MAX 10`、`FLOW_TICK_STEPS_MS` 14 档（10s…24h）、`FLOW_ROLE_FALLBACK '角色未记录'` | 通过 |
| 布局函数 | `flowLayoutOf` 在 `src/client/viewmodel.ts:3388` 起；输出泳道带（lane）/axis/backlog；`ticks` 数落在 `[FLOW_TICK_TARGET_MIN, FLOW_TICK_TARGET_MAX]` 且 epoch 对齐 | 通过 |
| 新 DOM 钩子（§6.3） | `src/client/views/FlowCanvas.tsx` 与 `src/client/styles.ts` 均有：`data-flow-lane`（5/4 处）、`lane-head`、`lane-name`、`lane-count`、`axis`、`tick`（2/4）、`tick-line`、`backlog`（3/3）、`backlog-head`、`backlog-count`、`zone`、`row`、`edge`（2/6）、`node`（4/7）；样式共 87 处 `flow-` 引用，`[data-flow-lane-head]` 在 `styles.ts:2337`、`[data-flow-axis]` 在 `:2371` | 通过 |
| 旧钩子下线（§6.3） | `data-flow-stage*`、`data-flow-column`、`角色列 NN` 在 `FlowCanvas.tsx`、`styles.ts`、`viewmodel.ts` 中 0 命中（仅 `viewmodel.ts:3061,4187` 历史注释提及） | 通过 |
| 旧样式删除 | 时间轴相关旧样式无残留；`flow-` 样式内 `font-size: var(...)` 0 处 | 通过 |
| §11.3 测试迁移 | `test/r70-flow-timeline.test.ts` 10 测通过（泳道/边界、同泳道堆叠、backlog、tick 2–10 + HH:mm + epoch 对齐、确定性、空计划 24×24 兜底、边正交路径合法、角色兜底、按 roleId 稳定键）；被迁移的 `r16-flow-canvas`、`r16-styles`、`r52-flow-clarity`、`r54-library-drawer-jump`、`client-ui`、`library-project`、`viewmodel` 等在全量 1655 中全绿 | 通过 |
| §2.2「删除旧常量导出」 | **偏差（可接受）**：`src/client/viewmodel.ts:2885-2909` 仍保留 7 个 `@deprecated` 旧常量导出（`FLOW_COLUMN_STEP 208`、`FLOW_STAGE_TOP 12`、`FLOW_STAGE_HEIGHT 32`、`FLOW_STAGE_LINK_Y 28`、`FLOW_STAGE_LINK_INSET 4`、`FLOW_WRAP_LANE_OFFSET 10`、`FLOW_EDGE_LANE_GAP 6`），并保留 `FlowStageView`/`FlowStageLinkView` 类型别名与 `FlowView.stages`/`stageLinks` 兼容字段（`:3066,3083,3108-3110,3401,3596,3687`）。已 grep 确认 `src/client/views/FlowCanvas.tsx` 与 `src/client/styles.ts` 均不引用；仅为外部既有导入保留，不影响新渲染与新钩子，记作非阻塞偏差；建议后续清理卡移除 | 可接受偏差 |
| §11.3 视觉自检（截图/真机） | **未验证**：未起真机/无头浏览器截图，320px 窄宽、轴刻度可读性、拖拽与 `R` 复位未实际点击验证；需队长真机阶段完成 | 未验证 |

## 4. t18 复核身份修复复核

- **代码落点**：`src/host/tools.ts:451-482` `function memberForReviewRequest(deps, meta, requestedTaskId, requestedRunId)` —— 只按 `agentId` 定位成员身份，`runId` 锁定在成员 binding 所属 run；目标 taskId 必须存在于该 run 计划中，否则返回所属任务拒绝文案；调用点 `src/host/tools.ts:1200`。`src/host/team/dispatch.ts:1860-1865` 同步。
- **构建产物已修复**：`pnpm build` 后 `lib/index.js` 含 `memberForReviewRequest` **2 处**（定义 `:14226`、调用 `:14935`），旧路径 `const resolved = memberForRequest(deps, meta, taskId, requestedRunId)` 不再出现。原报告「lib 0 命中」的根因已消除。
- **测试**：`test/r70-review-identity.test.ts` 7 测全绿，覆盖 ① 现场复现（qa binding.taskId=t3，review(t4, pass) 成功且 t4 → done）② 跨 run 同名 taskId（错 runId / 任务不在本 run）→ FORBIDDEN 且零写入 ③ 作者审自己被拒 → BAD_REQUEST、文案不变、任务仍在 review，两形态（`task.memberId` 存在 / 缺失时退回未退休 binding 判定）④ receipt 的 FORBIDDEN 行为与 status 的 taskId 归属限制不变 ⑤ `conveneReviewers` 新建 qa-review 绑 `pending[0]=t3` 仍能逐一验批内 t4。
- **profile 同步**：见 §6 R-01，`~/.dsh/profiles/desktop/node_modules/dsh-auto-team/` 是拷贝副本（非符号链接），其 `lib/index.js`、`lib/client.js`、`cordis.patch.yml`、`package.json` 与本仓库新构建 **SHA-256 完全一致**。
- **未完成项**：运行中宿主仍加载重启前的旧模块，真机「复核非本人任务不再 FORBIDDEN」复验尚未执行（需队长重启宿主后触发，见 R-01）。

## 5. t20 并发回执修复复核

- **代码落点**：
  - `src/host/bridge.ts:734` `const receiptInflight = new Set<string>()`；`executeAction`（约 `:2474-2500`）对 `receipt` 动作先算 `claim`，`receiptInflight.has(claim)` 时立即 `reject('BAD_REQUEST', '任务 … 正在执行门禁（另一条回执尚未结束）：不会重复跑门禁，等这次结果落盘', sessionId, undefined, runId)`，否则 `add(claim)` 后在 `try/finally` 中 `withRunLockOf(…, executeActionUnlocked)` 并 `delete(claim)`；非 receipt 动作走原有 `withRunLockOf`。
  - `src/host/index.ts:369` `runAutoReceipt(job)`：调用前记 `beforeTask` 与 `startedAt = Date.now()`；`bridge.act('receipt')` 后 `PAUSED` 拒绝清 `autoReceiptRan` 键；重载 run 后以 `gateRanNow = /^门禁(通过|未通过)/.test(result.notices?.[0] ?? '')`、`previous` 非终态、`freshTask.status` 非 `running/gate`、`freshTask.evidence.at >= startedAt` 才认定「本次代跑成功」并写 `autoReceiptRan` + 队长→用户账本；否则 `recordSilentFinish` 兜底；`finally` 删 `autoReceiptInflight` 键。
- **测试**：`test/r70-receipt-race.test.ts` 5 测全绿 —— ① 成员回执门禁进行中第二路被拒（不重复跑门禁），任务落 done 不回 gate；②a 第二路门禁抛错时 catch 不得回退已落 review 任务；②b 第二路空验收门禁失败不得覆盖 review；③a 已完成任务（盘上已有新鲜 evidence）不得被当成本次代跑成功；③b 普通 running 任务 idle 代跑真跑门禁 exit 0 → done + autoReceipt（正向对照）。
- **测试真实性**：变异自检使该文件 4 通过 / 1 失败（详见 §7），证明主断言能抓住回归。

## 6. 变异自检（2 条新增测试）

工作区在变异前已由 r1 完整构建，以下每次变异只改 1 行、跑完立即用 `/tmp` 备份还原并核对 sha256（与变异前完全一致）。

| # | 变异 | 目标测试 | 实际结果 | 结论 |
|---|---|---|---|---|
| M1 | `src/host/bridge.ts` 中唯一一行 `    if (receiptInflight.has(claim)) {` → `    if (false) {`（去掉并发回执闸门） | `node --test test/r70-receipt-race.test.ts` | 退出码 1；`tests 5` / `pass 4` / `fail 1`；失败用例 `r70 t20 ①：成员回执门禁进行中，第二路回执被拒（不重复跑门禁），任务落 done 不回 gate`，断言 `actual: undefined` vs `expected: 'BAD_REQUEST'` | 测试能抓：去掉闸门即红 |
| M2 | `src/host/tools.ts:1200` `const resolved = memberForReviewRequest(deps, meta, taskId, requestedRunId)` → `memberForRequest(deps, meta, taskId, requestedRunId)`（恢复 t18 错误路径） | `node --test test/r70-review-identity.test.ts` | 退出码 1；`tests 7` / `pass 4` / `fail 3`；失败用例 ① 现场复现、② 跨 run 同名 taskId、⑤ conveneReviewers | 测试能抓：恢复旧路径即红 |

其它 5 个新测试文件本轮逐个跑过：60 测全绿（§2.3 列表）。未对它们做变异自检。

## 7. 遗留风险与未验证项

### R-01（更新，仍部分开放）t18 产物与 profile 已同步，但运行中宿主必须重启后才加载新模块；真机复验由队长执行

- **已关闭部分**：① `pnpm build` 退出 0，`grep -c memberForReviewRequest lib/index.js` = 2；② `test/r70-review-identity.test.ts` + `test/r70-receipt-race.test.ts` 12/12 通过；③ 仓库 `lib/` 与 profile 已同步（下表哈希一致）。
- **仍开放部分**：运行中的桌面宿主仍持有重启前加载的旧 ESM 模块，profile 文件更新不会热替换已加载模块；因此 2026-12-15 18:14 的真机 `FORBIDDEN` 事件在「重启宿主」前不能宣称已消失。
- **解除条件（与队长对齐）**：队长重启宿主（或按宿主流程重载插件）后，由 QA 成员对非本人任务调用 `auto_team_review`，确认不再返回 `FORBIDDEN` 且任务状态按 verdict 变化；在此之前 t18 记为「源码 + 单测 + 构建产物 + profile 同步完成，真机重载复验待队长」。

| 文件 | 本仓库新构建 SHA-256 | profile 副本 SHA-256 |
|---|---|---|
| `lib/index.js` | `5a0361aa3fbb3b6166976f3d1d782c25c0e1ef843b67adb4387aeba301141690` | 一致 |
| `lib/client.js` | `3e65839a00af801397d84418880c3fe25f048c521446c707dc36a511770fd2bb` | 一致 |
| `cordis.patch.yml` | `2a237147427ee34efadbc35dede75fb432d2761b36814e89618330492ee1b4e0` | 一致 |
| `package.json` | `b0d8cd8328b738db6889eb13b3aa9d1d4af3b60cc39b9397c2cde3f99ea1b96a` | 一致 |

profile 路径：`~/.dsh/profiles/desktop/node_modules/dsh-auto-team/`（真实目录副本，非符号链接）。

### R-02 真机与视觉仍未回归（非本轮全部范围，如实保留）

- README 诚实边界仍成立：0.3.0-rc.2 只确认插件激活与 `auto_team_*` 工具可用；面板 React 19 渲染、`subagents` spawn/续聊/中断没有真机回归。
- 时间线（t13–t17）只做了代码/样式/单测层面核对；`05-flow-timeline-design.md §11.3` 要求的截图/真机视觉自检（320px 窄宽、轴刻度、拖拽、`R` 复位）未执行，由队长真机阶段完成。
- 性能/TTL 类断言均为计数型单测（load 次数、`captainSection` 调用次数），未在真实 351 runs 数据上复测耗时收益。

### R-03 文档计数漂移（非阻塞，不在本卡写域，仅登记）

- `AGENTS.md:56` 写「`pnpm test`（当前 1606 例，其中 2 例为缺省 skip 的真机可选钩子）」，实测 **1657 例 / 1655 通过 / 2 跳过**（时间线迁移测试新增 51 例后未更新）。
- `README.md:172` 与 `README.en.md:172` 基线写「2026-12-15 实测 1604 通过 / 0 失败 / 2 skipped」，实测 **1655 通过 / 0 失败 / 2 skipped**。
- 两者均为注释/说明性文字，不影响门禁；本卡只允许改本报告，建议文档卡顺手同步。

### R-04 03 审计 P1/P2 未在本轮实现（已登记，非本轮 AC）

- F-01、F-02、F-04、F-05、F-06、F-08、F-11–F-15 原样保留在 `03-perf-token-audit.md`（见 §2.3 末），不是本轮遗漏的失败项。

### R-05 时间线旧导出兼容层（可接受偏差）

- `src/client/viewmodel.ts:2885-2909` 等保留 `@deprecated` 旧常量与 `stages`/`stageLinks` 兼容字段，与设计 §2.2/§11.3「只留注释」的严格口径有偏差；已确认无 DOM/CSS 消费者，不影响新路径，建议后续清理卡移除。

## 8. 清理与自检

- 本卡未启动常驻进程/端口；全部测试为 `node --test` 同步执行，无残留 PID。
- 变异备份与还原核对：`/tmp/qa-r2-bridge.bak.ts`、`/tmp/qa-r2-tools.bak.ts`；还原后源文件 sha256 与变异前一致，完整门禁（§1）在还原后执行。
- 日志留在 `/tmp`：`/tmp/qa-r2-typecheck.log`、`/tmp/auto-team-r70-t9-test.log`、`/tmp/qa-r2-build.log`、`/tmp/auto-team-r70-t9-receipt.log`、`/tmp/auto-team-r70-pack.log`、`/tmp/qa-r2-mut-race.log`、`/tmp/qa-r2-mut-review.log`。
- 本卡唯一写入的仓库文件为本报告，未触碰 `src/`、`test/`、`lib/`、`package.json` 及 01–03/05 文档。

---

## r71 补充：任务结束大白话总结

> 本节在 r2 报告（§1–§8）之后追加，不改动 r2 任何结论。执行人：QA（任务 r8，2026-12-16）。

### 验收结论：通过（附未验证项，见 §r71-5）

新增测试：

| 文件 | 用例数 | 覆盖 |
|---|---|---|
| `test/r71-plain-summary-host.test.ts` | 9 | (a) 回执落盘与幂等 / (b) 缺省回落与 review→done / (c) library 投影 / (d) 非终态不伪造 |
| `test/r71-plain-summary-client.test.ts` | 9 | (e) taskRowOf / taskDetailOf / TaskTable 渲染 / r7 返工回归（buildRunDetail→buildTaskDetail 透传自述） |

```
pnpm typecheck
node --test test/r71-plain-summary.test.ts test/r71-plain-summary-host.test.ts test/r71-plain-summary-client.test.ts
```

断言与 AC 的对应（每条均可被变异打红，见 §r71-4）：

- **(a) 回执落盘**：`applyReceipt` 带 `plainSummary` → 终态任务落盘归一化后文本（trim + 折叠空白，≠ 通用模板）；重复回执幂等（任务对象 deepEqual、不带总结的重放不覆盖）；超长回执落盘后长度 160 且以 `…` 结尾。
- **(b) 缺省与复核**：回执不带 `plainSummary` → 任务已有总结优先，否则按终态模板；纯空白视同没给；`failed` 用失败模板；`review` 回执落盘自述后，`review→done` 人工复核的合成 `note` 与 done 模板都不得覆盖旧总结。
- **(c) library 投影**：done / failed / cancelled / cancelled(upstream) / skipped / interrupted 六种终态任务，经 `runDetailOf` 得到 `TaskDetailView.plainSummary` 非空且含任务标题，并逐条比对模板全文；盘上已有自述时按归一化原文投影。
- **(d) 非终态不伪造**：9 种非终态（pending / blocked / ready / running / paused / gate / review / rework / waiting）无总结时 `TaskDetailView.plainSummary === undefined`；已有真实总结时原样投影。
- **(e) 客户端**：`taskRowOf` / `taskDetailOf` 对终态有自述用自述、无自述用模板；非终态行一律无 `plainSummary`、详情不伪造但保留已有真实总结；`TaskTable` 渲染出 `data-task-plain-summary`（带 `title`、复用 `data-task-line="note"`）与 `data-detail-plain-summary`（有值才渲染；非终态无总结时两个节点与「一句话总结」文案都不出现）。
- **r7 返工回归**（队长追加）：`PanelSnapshot.tasks` 放「终态 + 自定义 plainSummary」，经 `buildRunDetail({ snapshot }) → buildTaskDetail → taskRowOf / taskDetailOf / TaskTable` 后，行/详情/HTML 都是成员自述而非通用模板；去掉 `buildTaskDetail` 透传（`src/client/viewmodel.ts:4153`）即红。

### r71-2 客户端测试的渲染方式（如实说明）

任务卡写「沿用现有测试的 `renderToStaticMarkup` 方式」，但仓库 **devDependencies 没有 react-dom / react-dom/server**（已查 `node_modules` 无此包，`require.resolve('react-dom/server')` 失败），`test/` 下也不存在任何 renderToStaticMarkup 实现（只有注释提到）。因此客户端测试改为：

- 用 `node:module` 的 `registerHooks`：`resolve` 把 `react` 指向 data: URL 的极小垫片（`createElement` / `Fragment` / `useState` / `useEffect` 等），`load` 把 `.tsx` 用仓库已装的 `typescript.transpileModule`（经典 JSX → `React.createElement`）转 ESM；
- 再把 TaskTable 产出的元素树序列化为 HTML 字符串，断言 `data-task-plain-summary` / `data-detail-plain-summary` / 文案 / `title`。

边界：它验证的是「TaskTable 在给定 props 下实际产出哪些 data-* 属性与文本（含经真实 viewmodel 函数的计算）」，**不是** react-dom 真渲染，更不是浏览器挂载、样式单行截断或交互。未用真实 React 19 渲染器核对；此点列入 §r71-5 未验证项。

### r71-3 门禁与全量结果（均实际执行）

| 命令 | 退出码 | 结果尾部 |
|---|---|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 无报错（Node 版本 WARN 为环境提示，与本次无关） |
| `node --test test/r71-plain-summary.test.ts test/r71-plain-summary-host.test.ts test/r71-plain-summary-client.test.ts` | 0 | `ℹ tests 44 / ℹ pass 44 / ℹ fail 0 / ℹ skipped 0`（新 host 9 + 新 client 9 + 既有 plain-summary 26） |
| `pnpm test` | 0 | `ℹ tests 1769 / ℹ pass 1767 / ℹ fail 0 / ℹ skipped 2 / ℹ todo 0`（2 条 skip 为缺省的真机可选钩子） |
| `pnpm build` | 0 | `lib/client.js 685.08 kB │ gzip: 176.39 kB`；`lib/index.js 786.27 kB │ gzip: 259.21 kB` |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | — |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | — |
| `grep -c 'data-task-plain-summary' lib/client.js` | 0 | `1`（产物包含新属性）；`plainSummary` 出现：client 12 处、index 11 处 |

日志：`/tmp/r71-summary-r8.log`（定向）、`/tmp/r71-summary-r8-full.log`（全量）、`/tmp/r71-summary-r8-build.log`、`/tmp/r71-summary-r8-typecheck.log`。基线对照：r2 时全量 1657 例（1655 通过 / 2 跳过），本次 1769 例（1767 通过 / 2 跳过），新增 112 例含本卡 18 例。

### r71-4 变异自检（/tmp 隔离副本，仓库 `src/**` 未动）

做法：`cp -R src test package.json tsconfig.json` 到 `/tmp/r71-r8-mutation-pristine`（`node_modules` 符号链接到仓库），每次变异前从 pristine 恢复并 `ln -sf` 链接；在副本中做单点替换后跑上表三条 r71 测试文件（共 44 例），跑完 `/tmp` 目录留在原地，仓库 `src/` 未被写入。变异脚本 `/tmp/r71-r8-mutate.mjs`，日志 `/tmp/r71-r8-mut-M1..M5.log`。

| # | 变异（在隔离副本中） | 退出码 | 结果（44 例中 fail） | 变红的新测试（节选） |
|---|---|---|---|---|
| M1 | 删掉终态模板：`src/shared/plain-summary.ts` 中 `case 'done'` 改为 `return undefined` | 1 | 8 | (b) 模板兜底、review→done； (c) library 终态投影； (e) taskRowOf/taskDetailOf 模板、TaskTable 终态模板；r7 回归（不再渲染模板）；plain-summary 既有 3 条模板用例 |
| M2 | 去掉 library 投影：`src/host/library.ts:500-501` 删除 `plainSummaryOf(task)` 赋值 | 1 | 3 | (c) 两条 library 投影用例； (d) 非终态已有总结投影 |
| M3 | 去掉 `buildTaskDetail` 自述透传：`src/client/viewmodel.ts:4153` 删除 `detail.plainSummary = task.plainSummary` | 1 | 5 | **r7 回归（队长追加）**； (e) taskRowOf/taskDetailOf 自述、TaskTable 自述、非终态已有总结 |
| M4 | 去掉 `taskRowOf` 的终态判断（`if (TERMINAL_TASK_STATUSES.has(task.status))` → `if (true)`） | 1 | 2 | (e) 非终态已有总结时行不渲染、TaskTable 非终态行不渲染 |
| M5 | 非终态也伪造模板：`plainSummaryOf` 的 `default` 分支返回「任务「…」正在处理中。」 | 1 | 13 | (d) 非终态不伪造； (e) 非终态视图与 TaskTable 不渲染；plain-summary 既有非终态 9 例 |

结论：五处变异全部让新测试变红（M1/M2 即卡面要求的「删终态模板 / 去 library 投影」两处），且仓内唯一被改的是 `/tmp` 副本。

### r71-5 遗留风险与未验证项

- **需重启宿主才加载新模块**：`lib/index.js` / `lib/client.js` 已重建，但正在运行的 DSH 宿主进程仍持有旧模块；新 `plainSummary` 字段要等宿主重启后才会在真实面板生效。本卡未做真机 smoke，重启后由队长在真机阶段确认面板出现「一句话总结」。
- **未用真实 React 19 渲染器 / 浏览器验证**（见 §r71-2）：客户端数据属性与文案经自写静态渲染器断言；真实 React DOM 挂载、320px 窄宽单行截断的视觉效果、展开/收起交互未验证。
- **宿主真实 schema 接受度未验证**：s4 新增的 `plan.ts` `requireRedProof` 透传，以及 `tools.ts` 里 receipt schema `exitCode: { type: ['number', 'null'] }` 是否能被真实宿主工具 schema 校验接受，目前只有单测/类型层面证据；由 r12/s12 QA 或真机 smoke 复核。
- 本卡未启动常驻进程或端口，无残留；`/tmp/r71-r8-mutation*` 为隔离变异副本，未影响仓库。

## r71 补充：时间线四问题

### 验收结论：通过（含未验证项，见本节末尾；仓库 `src/**` 未改，仅新增测试与本节）

r12（时间线四问题 QA）：新增 `test/r71-flow-timeline-fix.test.ts` 12 例，全部通过；全量 `pnpm test` 1861 例（1859 通过 / 0 失败 / 2 条缺省 skip 的真机可选钩子）；`pnpm typecheck`、`pnpm build`、双产物 import 均退出码 0；/tmp 隔离副本的 5 处单点变异全部让新测试变红（退出码 1）。

### 覆盖（`test/r71-flow-timeline-fix.test.ts`，12 例 = ①2 / ②3 / ③3 / ④4）

| 问题 | 用例数 | 判定要点（均执行真实 `flowLayoutOf` / `flowNodeViewOf` / `flowXOfTime` 与 `AUTO_TEAM_CSS`、去注释 `FlowCanvas.tsx` 源码） |
|---|---|---|
| ① 节点角色名 | 2 | `roleName`→`roleId`→兜底 `FLOW_ROLE_FALLBACK` 三级回退；`title` / `label` / 无成员时 `memberJumpOf` 的 `jump.label` 与 `jump.title` 都带「角色 X」；节点 `cell.roleText` 与泳道 `lane.name` 逐字相等；`data-flow-node-role` 位于节点 `button` 内、`title={cell.roleText}`、在 `data-flow-line="title"` / `"meta"` 之后（第三行）；旧注释「节点内不再渲染角色名」已不存在 |
| ② 同泳道时间排序与不重叠 | 3 | 计划序 `[b,a,d,c]` → 行号 `a=0,b=0,c=1,d=0`、`lanes[0].rows=2`、最早任务 `x=axis.x`；对任意布局复算不变量：按开始时间升序 `x` 单调不减，同一 `laneIndex:row` 内相邻 `x` 差 ≥ 180+32 且「前任务结束 ≤ 后任务开始」；4 种计划序给出同一 `(row,x,y,laneIndex)`，泳道顺序仍按首次出现；时间重叠必换行，且时间不重叠但像素差 190.4（∈[180,212) 的安全带）也必换行 |
| ③ 边/箭头可见与状态区分 | 3 | CSS 规则体精确取声明：lane 0 / axis 1 / backlog 1 / edges **2** / node **3**（`Number()` 比较而非子串）、`isolation: isolate`、edges `overflow: visible; pointer-events: none`、边 `stroke-width: 2`、`stroke-opacity: 1`、旧 0.45 与 1px 已删；done/undone 边颜色为不同 token，两个箭头 marker `fill` 各自与对应边 `stroke` 同值且互不相同，旧裸 `[data-flow-arrow]` 规则已删；`data-edge-focus` off=0.2/2px、on=1/2.5px 与 hover/focus 事件绑定仍在；a→b 与 b→a 两条真实布局：箭头尖端距目标卡边缘 8px、整支箭头（长 8）落在末段直线上且不进入目标卡、出线锚点贴源卡右缘、源/目标 stub 折点在中心线上；marker 8×8、`refX="8"`、`markerUnits="userSpaceOnUse"` |
| ④ 长时任务 / 长空白压缩 | 4 | 恰 3h 空档不压缩（`gaps=[]`、全 linear、宽度=线性公式）；3h+1ms 压缩为 96px 的 gap 段，`label=⋯ 间隔 3 小时`、`title` 前缀/日期文案、`width=320` 且等于 `linearWidth + k×96`；3 个 5h 空档各 96px、`width=326 <` 全线性 878，segments 覆盖完整时间域且首尾/相邻连续、`Σwidth=axis.width`、`Σlinear 段时长=任务覆盖时长`、`flowXOfTime` 边界钳位/gap 两端/单调/节点 x 同源映射；30 天单空档仍 `width=320`（与 5h 空档同为 320，不随时长增长）；长任务 10:00–16:00 覆盖 13:00–13:10 空档区间时 `gaps=[]`；单 6h 任务 `width=672 ≤ 10×112`、节点 x 对齐轴起点；`axis.gaps.map` 渲染 `data-flow-gap`（from/to/duration-ms、`left: gap.x - axis.x`、`width: gap.width`、`title={gap.title}`、`{gap.label}`）位于 axis 块内、backlog 之前，画布 aria 在 `gaps.length>0` 时追加「时间轴省略了 N 段空白」，gap CSS 虚线与 `height: 32px` 存在 |

说明：仓库无 `react-dom`，组件层沿用既有测试做法（去注释源码正则断言 `FlowCanvas.tsx`），纯逻辑与 CSS 规则体均直接执行真实实现（CSS 规则体解析成 `{selectors, body}`，按选择器精确取声明值，数值用 `Number()` 比较，不做数字子串匹配）。全部夹具用本地固定日期 2026-12-15 起（不读真实时钟、不依赖当前目录与执行顺序）。

### 门禁与全量结果（均实际执行）

| 命令 | 退出码 | 关键输出尾部 |
|---|---|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 无错误（仅 Node engine WARN：wanted `^24.22.3 \|\| >=26.13.1`, current v26.11.1） |
| `node --test test/r71-flow-timeline-fix.test.ts` | 0 | `ℹ tests 12` / `ℹ pass 12` / `ℹ fail 0` / `ℹ skipped 0` |
| `pnpm test` | 0 | `ℹ tests 1861` / `ℹ pass 1859` / `ℹ fail 0` / `ℹ skipped 2`（另 cancelled 0, todo 0） |
| `pnpm build` | 0 | `lib/client.js 697.42 kB │ gzip: 180.09 kB`；`lib/index.js 817.74 kB │ gzip: 268.52 kB` |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无输出 |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无输出 |
| `grep -q 'r71 补充：时间线四问题' docs/teamflow/2026-12-15-r70-dsh-0.3-hardening/04-qa-report.md` | 0 | 命中（本节标题） |

日志：`/tmp/r71-flow-r12.log`（定向）、`/tmp/r71-flow-r12-full.log`（全量）、`/tmp/r71-flow-r12-build.log`、`/tmp/r71-flow-r12-typecheck.log`。新增文件：`test/r71-flow-timeline-fix.test.ts`、本节。相对上一版报告（1769 例 / 1767 通过 / 2 跳过），全量新增 92 例来自 r71 其余并行任务，本轮 r12 新增 12 例。

### 变异自检（/tmp 隔离副本，仓库 `src/**` 未动）

做法：把仓库 `src`、`test`、`package.json`、`tsconfig.json` 复制到 `/tmp/r71-flow-qa-r12/pristine`；每处变异前重建 `/tmp/r71-flow-qa-r12/work`、链接仓库 `node_modules`，由 `/tmp/r71-flow-qa-r12/apply-mutation.mjs` 做唯一命中后的单点替换（目标串未命中/不唯一即报错退出），在 work 目录只跑 `node --test test/r71-flow-timeline-fix.test.ts`。变异后核对仓库 `src/**`：`data-flow-node-role-removed` 0 次、`covered === 0 && durationMs > FLOW_GAP_THRESHOLD_MS` 1 次、`starts.get(p)! - starts.get(q)!` 1 次、styles.ts 的 `z-index: 2;` 5 处（原状），仓库未被写入。日志 `/tmp/r71-flow-qa-r12/mutation-M{1..5}.log`；脚本 `/tmp/r71-flow-qa-r12/apply-mutation.mjs`。

（另记：第一次试跑时 /tmp 副本没有链接 `node_modules`，5 条都在加载阶段因 `ERR_MODULE_NOT_FOUND: Cannot find package 'react' imported from …/src/client/styles.ts` 失败（tests 1 / pass 0 / fail 1），属无效自检不采纳；链接后重跑得到下表。）

| # | 变异（隔离副本中） | 退出码 | 结果（12 例） | 变红用例与失败断言 |
|---|---|---|---|---|
| M1 ① | `FlowCanvas.tsx` 中 `data-flow-node-role` 全部改名为 `data-flow-node-role-removed`（节点不再渲染角色名锚点） | 1 | pass 11 / fail 1 | 「① 节点与泳道同源…」：缺少 `data-flow-node-role` 断言（正则不匹配） |
| M2 ② | `viewmodel.ts` 排序键 `const startDiff = starts.get(p)! - starts.get(q)!` → `const startDiff = p - q`（退回计划序） | 1 | pass 10 / fail 2 | 「② 乱序计划排齐…」：`最早开始的任务应落 row0`；「② 乱序输入结果稳定…」：计划序改变 `(row,x,y,laneIndex)` |
| M3 ③ | `styles.ts` 的 `[data-region="task-flow"] [data-flow-edges]` 块删掉 `z-index: 2` 声明 | 1 | pass 11 / fail 1 | 「③ 层序/线宽对比度…」：该选择器「缺少声明 z-index；实际：position: absolute; top: 0; left: 0; overflow: visible; pointer-events: none」 |
| M4 ④ | `viewmodel.ts` 的 `const gap = covered === 0 && durationMs > FLOW_GAP_THRESHOLD_MS` → `const gap = false`（恢复线性时间映射、不压缩） | 1 | pass 9 / fail 3 | 「④ 压缩阈值严格 >3h…」：`3h+1ms 必须压缩`；「④ 多空档/超长空白…」失败；「④ 断轴带可渲染…」失败（夹具无 gap 数据） |
| M5 ④ | 同一处 → `const gap = durationMs > FLOW_GAP_THRESHOLD_MS`（忽略 active 覆盖，长任务覆盖处也压缩） | 1 | pass 11 / fail 1 | 「④ 长任务不压 + 单长任务有界…」：`1 !== 0`（单长任务内部被切出 1 个断轴） |

结论：5 处变异全部让新测试变红（M1/M2/M3 覆盖卡面点名的「去掉节点角色名 / 恢复线性时间映射 / 去掉箭头 z-index」），且仓内唯一被改的是 /tmp 副本。

### 遗留风险与未验证项

- **未做真实 React DOM / 浏览器 / 真机验证**：仓库无 `react-dom`，组件层沿用 r16/r52/r70 的源码钩子断言；`data-flow-gap` 的真实 DOM 位置与遮挡、`getComputedStyle` 后的视觉对比度、`elementsFromPoint` 命中顺序、长任务文案在 320px 窄宽下的截断均未在真实浏览器或宿主面板中观察。本卡只保证数据层、CSS 声明与 JSX 源码钩子。
- **箭头可见性只验证几何与声明**：8px 端点 gap、末段直行 ≥ 箭头实长 8、marker 8×8/refX=8/userSpaceOnUse 均为布局数值与源码属性层面；真实浏览器在边层 `pointer-events: none` 下的 hover 命中链路（节点 hover→边 `data-edge-focus` 变色）未实测，仅有事件与属性绑定断言。
- **极端规模/性能未验证**：报告只覆盖 1/3/4 任务、单空档与 3 个空档、30 天域与 6h 单任务；未跑 100+ 节点或 n=20 个空档上限的宽度/性能夹具，`plotWidth` 的 320/326/672 具体数值依赖当前 `flowTickPlan` 步长规则，后续改刻度算法时这些数值断言需同步复核（不变量断言不受影响）。
- **真机/可选钩子**：全量 2 条 skip 为缺省关闭的真机可选钩子，本卡未启用；宿主需重启才会加载本次重建的 `lib/*.js`，重启后真机面板由队长确认（未在本卡越权操作）。
- **环境提示**：`pnpm` 报 engine WARN（wanted `^24.22.3 || >=26.13.1`, current v26.11.1），本轮所有门禁仍以退出码 0 完成，未升级运行时。
- 本卡未启动常驻进程或端口，无残留；`/tmp/r71-flow-qa-r12/*` 与 `/tmp/r71-flow-r12-*.log` 保留供复核，未影响仓库。
