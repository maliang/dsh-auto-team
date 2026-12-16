# r72 演进闭环 · QA 验收报告（s12）

- 日期：2026-12-16（Asia/Shanghai）
- 角色：QA 测试工程师（s12）
- 验收对象：`docs/teamflow/2026-12-16-r72-evolution-loop/01-design.md` 指定三项机制 + 真机 smoke CLI 契约
- 环境：macOS，Node `v26.11.1`，pnpm `10.34.7`（`package.json` engines 声明 `^24.22.3 || >=26.13.1`，pnpm 报 `WARN Unsupported engine`，不影响本次门禁）
- QA 新增文件（**未改 `src/**` 任何实现文件**）：
  - `test/r72-evolution-qa.test.ts`
  - `docs/teamflow/2026-12-16-r72-evolution-loop/02-qa-report.md`（本报告）

## 1. 验收结论

**通过（有条件）**：验收矩阵范围内 21 条独立验收用例全部通过；`pnpm typecheck`、`pnpm test`（全量 1836 例）、`pnpm build`、双产物 `import`、`npm pack --dry-run`、`smoke --dry-run` 全绿；4 处变异自检均按预期变红。

**条件 / 未验证项**：真机 `node scripts/real-host-smoke.mjs --execute` **未由 QA 运行**（任务卡与设计 §7.6 S11 规定仅队长主 agent 执行），本报告只记录真机 `--dry-run` 与注入 fake deps 的 `--dry-run` 契约测试结果；真机行为待队长补测后并入验收报告。详细局限见 §6。

## 2. 验收矩阵逐项对照（`test/r72-evolution-qa.test.ts`，21 例）

### 2.1 机制① 三振晋升（5 例）

| 用例 | 验收判定 | 结果 |
|---|---|---|
| P-QA1 | `PROMOTE_THRESHOLD_DAYS === 3`；第 1 天仅产生候选、不产条目；第 2 个不同日期后 `entries.length === 0`、无 P0、无 `promoted` 事件 | 通过 |
| P-QA2 | 同一日期 3 个 run + 同一 run 3 个失败任务：日期集合仍只有 1 个元素，不晋升、不产 P0 | 通过 |
| P-QA3 | 3 个不同本地日期（2026-12-14/15/16）：恰好生成 1 条 `project / pitfalls.md / P0 / source=系统/晋升` 条目；尾注可解析且 `seenCount=3`、`state=active`；ledger 候选删除 | 通过 |
| P-QA4 | 对已落地结果重放同一终态 run：`entriesChanged=false`、`ledgerChanged=false`、无事件、条目逐字段不变；同指纹第 4 天命中：原地更新同一条目（数量仍 1、`seenCount=4`），不产生新候选 | 通过 |
| P-QA5 | `cancelled` / `dispatching`（未终态）run 中的失败任务不计失败、不写候选、不产 P0 | 通过 |

### 2.2 机制② 反假绿门禁与详情投影 / 渲染（10 例）

| 用例 | 验收判定 | 结果 |
|---|---|---|
| R-QA1 | `requireRedProof:true` 任务提交 `done` 且无红证 → `rework`、`attempts` 恰 +1、`redProof` 未写入；消息正文含「先红证明缺失」原因 | 通过 |
| R-QA2 | 假红 `exitCode:0` 与 `exitCode:null`：均不得 `done`，转 `rework`、`attempts` +1、无效红证不落盘；消息含「redProof.exitCode 必须是非 0 数字」 | 通过 |
| R-QA3 | 合法红证（`exitCode:1`，命令/输出尾带首尾空白）：`review` 成功、`task.redProof` 深等于归一值（去空白后 command/tail 等四字段）、`attempts` 不变 | 通过 |
| R-QA4 | 未标 `requireRedProof` 的任务：无红证 `done` 照常；带假红证也不拦、不写 `attempts`/`redProof`、消息不含红证拒绝原因 | 通过 |
| R-QA5 | 本次提交 `exitCode:0` 时不回退任务已有有效红证：仍 `rework` 且旧有效 `task.redProof` 不被覆盖；任务上已有有效红证、本次未提交时可回退使用并 `done` | 通过 |
| R-QA6 | 返工次数达到上限（`attempts=1`、`maxAttempts=2`）再缺红证 → `failed`、`attempts=2`，消息含拒绝原因 | 通过 |
| R-QA7 | `runDetailOf` 宿主详情投影含 `requireRedProof` 与 `redProof` 深值，且是拷贝（与 state 非同一对象）；未标任务两个键均不补默认值 | 通过 |
| R-QA8 | 客户端视图模型 `taskDetailOf(...).redProof` 含退出码文案/`exitOk`/command/输出尾/时间四字段；未标任务 `undefined` | 通过 |
| R-QA9 | TaskTable 静态渲染：有红证时出现 `data-detail-red-proof`（`data-red-proof-missing="false"`）、退出码/命令/输出尾/时间钩子，位于 `data-gate-evidence` 之后 | 通过 |
| R-QA10 | `requireRedProof` 但缺红证：渲染 `data-detail-red-proof` 且 `data-red-proof-missing="true"`、含缺失提示、无伪造 exit/command/tail；旧快照（无新字段）完全不渲染红证块且不出现「红证」占位 | 通过 |

### 2.3 机制③ 约束回收 / GC（4 例）

| 用例 | 验收判定 | 结果 |
|---|---|---|
| G-QA1 | `GC_IDLE_DAYS === 30`；last seen + 29 天不回收：`changed=false`、条目不写、仍 `P0/active` | 通过 |
| G-QA2 | last seen + 30 天：原地降级 `P1`、`state=reclaimed`、`reclaimedAt=2026-12-16`；不删除条目、不 supersede、仍 canonical；规则正文不变、`revisions+1`、hash 重算，`reclaimed` 记录完整 | 通过 |
| G-QA3 | 对已降级结果同日重跑 `changed=false` 且输出逐字段相同；再过 1000 天仍不改写（已 `reclaimed` 不再回收） | 通过 |
| G-QA4 | 手写 P0（来源=队长，无尾注 / 即便带同形尾注）、`public` 轨、已有配对回归测试（`meta.regression`）、`canonical=false`、`superseded=true` 五类跨度 1000 天均不回收、保持 P0；混合批次反向对照：只回收到期的托管条目，手写 P0 保持 P0 | 通过 |

### 2.4 真机 smoke `--dry-run` 契约（2 例）

| 用例 | 验收判定 | 结果 |
|---|---|---|
| S-QA1 | 注入 fake deps（临时 HOME fixture、fake host、`connectPort`、`spawnHost`/`cloneProfile`/`pluginAdd` 计数桩）：`--dry-run` → exit 0、stderr 空、stdout 含 `mode: dry-run (no side effects)`、`[ok]`/`[would]`、`51890`、`HOME`、`DSH_HOME`、`克隆`、`profile`、`--execute`、`~/.dsh`、各阶段步骤、`[r72-smoke] PASS`；`spawnHost/cloneProfile/pluginAdd` 调用数均为 0；临时 HOME 目录树 sha256 指纹前后一致（零写入）；缺省无参数等同 dry-run；`--execute --dry-run` → exit 2 且 stderr 有用法；未知参数 `--port 1234` → exit 2；全程零 spawn、零写盘 | 通过 |
| S-QA2 | `package.json#scripts.smoke` 精确等于 `node scripts/real-host-smoke.mjs --dry-run`，`smoke:real` 等于 `node scripts/real-host-smoke.mjs --execute`，`smoke` 不含 `--execute`，无旧键 `slack`/`slack:real` | 通过 |

## 3. 质量门禁实测（退出码与关键输出）

| 门禁 | 命令 | 退出码 | 实测结果 |
|---|---|---|---|
| 类型检查 | `pnpm typecheck` | 0 | `tsc --noEmit`，无错误 |
| 定向验收 | `node --test test/r72-evolution-qa.test.ts` | 0 | `tests 21 / pass 21 / fail 0 / skipped 0`（`/tmp/r72-qa.log` 同） |
| 全量测试 | `pnpm test` | 0 | **`tests 1836 / suites 0 / pass 1834 / fail 0 / cancelled 0 / skipped 2 / todo 0`**（首轮 `duration_ms 14069.05`；写入报告后最终门禁复跑 `duration_ms 10868.39`，计数一致） |
| 构建 | `pnpm build` | 0 | client `lib/client.js 694.72 kB (gzip 179.13 kB)`；host `lib/index.js 817.74 kB (gzip 268.52 kB)` |
| 宿主产物 import | `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无输出错误 |
| 客户端产物 import | `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无输出错误（无 `window is not defined`） |
| 打包清单 | `npm pack --dry-run` | 0 | 9 个文件，package size 464.8 kB / unpacked 1.6 MB；含 `lib/index.js`（817.7 kB）、`lib/client.js`（694.7 kB）、`cordis.patch.yml`（646 B）各命中 1 次 |
| 真机 smoke（只读 dry-run） | `node scripts/real-host-smoke.mjs --dry-run` | 0 | 6 项 `[ok]` 前置（node v26.11.1、host、profile、repo、port 51890 空闲、tmpdir）+ 9 条 `[would]` 步骤，末行 `[r72-smoke] PASS` |

全量 `skipped 2` 均为缺省跳过的真机可选钩子（日志行 840、1234）：`R24_REAL_RUN`（真实残留 run 副本）与 `R65_REAL_RUN`（真实 run 自愈复跑），未设置环境变量故不执行。`pnpm test` 输出无 `not ok`/失败用例。

证据日志（本机 `/tmp`，临时留存）：`/tmp/r72-qa.log`、`/tmp/r72-qa-full.log`、`/tmp/r72-qa-typecheck.log`、`/tmp/r72-qa-build.log`、`/tmp/r72-qa-smoke-dry.log`、`/tmp/r72-qa-pack.log`、`/tmp/r72-mut-m1.log`…`m4.log`。

## 4. 变异自检（`/tmp` 隔离副本）

方法：`rsync` 复制仓库（排除 `node_modules/.git/.auto-team/logs`）到 `/tmp/r72-qa-mut`，符号链接 `node_modules`；仅在副本上逐项改回错误实现 → 跑 `node --test test/r72-evolution-qa.test.ts` → 记录后还原。

| 变异 | 改动位置（副本） | 预期 | 实测（退出码 / 总数 / 通过 / 失败） | 变红用例 |
|---|---|---|---|---|
| M1 晋升阈值 `3 → 1` | `src/host/memory/promote.ts:18` `PROMOTE_THRESHOLD_DAYS = 3` → `= 1` | 阈值/日期去重类变红 | exit 1；21 / 18 pass / 3 fail | P-QA1、P-QA2、P-QA3 |
| M2 去掉红证校验 | `src/host/team/dispatch.ts:1399` `redProofGuarded` 表达式追加 `&& false` | 红证门禁类变红 | exit 1；21 / 17 pass / 4 fail | R-QA1、R-QA2、R-QA5、R-QA6 |
| M3 去掉 GC「有配对回归测试不回收」保护 | `src/host/memory/gc.ts:55` `if (meta.regression !== undefined) return false` → 条件前置 `false &&` | 手写/锁定保护断言变红 | exit 1；21 / 20 pass / 1 fail | G-QA4 |
| M4 TaskTable 永不渲染红证块 | `src/client/views/TaskTable.tsx:374` 条件改为 `false && (panel.requireRedProof \|\| panel.redProof)` | 渲染类变红 | exit 1；21 / 19 pass / 2 fail | R-QA9、R-QA10 |

- 副本基线（未变异）：21/21 通过；逐项还原后副本复跑 21/21 通过。
- 4 个副本文件还原后用 `diff -q` 与仓库原件比对，全部一致（SAME），确认变异未触碰仓库 `src/**`。
- 收尾：已删除 `/tmp/r72-qa-mut` 及 4 个备份文件；本次未启动常驻进程/监听端口（真机 smoke 仅 `--dry-run`，不 spawn、不占端口）。

## 5. 缺陷记录

本次独立验收范围内**未发现实现缺陷**（0 条新增缺陷）。返工/失败路径均按设计表现（缺红证转 `rework` 并附原因、假红不落盘、无效提交不覆盖既有有效红证等），由上述 R-QA 系列用例固定。

## 6. 未验证项与遗留风险

1. **真机 `--execute` 未由 QA 运行**：只执行了真机 `--dry-run`（exit 0，PASS）与 fake deps 注入测试。真实宿主激活（无 `entry did not activate`/`without inject`）、克隆 profile 安装、token URL/cookie、`/api/auto-team/snapshot` 返回 200 且带 `roles`、真实 `~/.dsh/auto-team` 指纹前后不变、端口/进程清理等，均须队长主 agent 按 REAL-HOST-VERIFY 运行 `node scripts/real-host-smoke.mjs --execute` 并在验收报告记录；QA 结论不覆盖这些真机行为。
2. **设计 §5.6 自知局限（必须随报告披露）**：
   - 宿主只校验红证形状与时间，不重跑红证命令；无法证明命令真实执行、输出确来自该命令，恶意成员可伪造 `exitCode:1` 与 tail。
   - 无代码状态快照证明红证产生于修复前；`at` 只防未来时间，不防事后补写早于修复的 `at`。
   - 非 0 `exitCode` 可能是任意失败（语法错、环境错），不等于「新测试因缺陷而失败」；测试是否新增、是否真的先红不在自动判定内。
   - 任务级红证回退（`task.redProof`）允许同一任务早先提交的有效红证复用于后续收口。
   - `review` 待人工验收后 `reviewTask` 会凭 `task.redProof` 复核；人工绕过状态机直接改状态不在防护范围。
   - 计划修订把 `requireRedProof` 从 `true` 改 `false` 会解除要求（`revisePlan` 属队长/用户显式动作）。
3. **三振计次的设计局限（§8.1）**：只读终态 `task.evidence`，同 run 内失败后又修复为绿的任务不计失败；`cancelled` run 不计失败；`exitCode === null`（timeout/signal）视为失败信号；错误类别靠 tail 关键词启发式；仅项目轨 `pitfalls.md` 晋升，不提供手工补计历史 run 的入口。
4. **平台/前端范围**：TaskTable 只做静态标记断言，未在真机浏览器/宿主面板中验证样式、事件与最终像素；CSS 交互不在本文件覆盖。全量测试中 2 例真机可选钩子（`R24_REAL_RUN`、`R65_REAL_RUN`）默认 skip，本次未启用真实 run 目录复跑。
5. **测试环境**：Node v26.11.1 与 engines 的 `^24.22.3 || >=26.13.1` 不完全匹配（pnpm WARN）；本机 macOS 上 typecheck/test/build/import 均通过，未在 Node 22/24 与 Linux/Windows 复跑。日期夹具按本地时区构造，跨时区/夏令时行为沿用既有套件的时区用例，本文件未额外设置 `TZ` 重跑。
6. **独立测试边界**：本文件对晋升/GC/红证判定/投影/渲染/smoke CLI 是独立夹具与断言；bridge 侧的落盘接线、通知文案、记忆文件读写集成由上游 s5/s7/s9/s14 的测试及本次全量套件覆盖，QA 未逐行复核其全部内部实现。

## 7. 交付清单

- 新增：`test/r72-evolution-qa.test.ts`（21 例，独立夹具）
- 新增：`docs/teamflow/2026-12-16-r72-evolution-loop/02-qa-report.md`（本报告）
- 未修改：`src/**`、`package.json`、`scripts/**`、其他测试文件
