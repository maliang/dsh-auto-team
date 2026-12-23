# r91 发布说明：门禁超时不再被当作「成员失败」，悬挂门禁不再堵住 run 锁（v0.3.18）

| 项 | 内容 |
|---|---|
| 任务夹 | `docs/teamflow/2026-12-23-r91-gate-timeout/` |
| 需求 | r91 门禁超时修复（R1–R9） |
| 发布版本 | `0.3.17` → `0.3.18`（patch；`package.json` 为唯一版本来源） |
| 发布收口任务 | t4 + t10（版本号、文档与构建产物；t10 在 t9 修复后同步基线、说明与产物；不改源码） |
| 上游 QA | t3 独立 QA 已通过门禁（`02-qa-report.md`：PASS，t8 修复后复验） |
| 日期 | 2026-12-23 |

## 1. 变更内容

**根因（详见 `01-diagnosis.md`）**：① 门禁证据只有 `exitCode` 单一真值，`exitCode === null`（超时/被信号杀）被判成与非 0 退出同类的「失败」→ `rework` 且 `attempts+1`，门禁超时被静默记成成员返工；② 默认 `spawn` 只杀 shell 本身，孙进程仍持有 stdout 管道导致 `close` 不触发，`runGate` 等不到返回、`evidence.at` 记的是开始时刻而非结束时刻；③ 门禁在 run 锁内 `await`，一条悬挂门禁冻结整个 run 的其它动作与排队门禁；④ `gate` + `null` 证据是死胡同，watcher 只认两个终态而无法推进；⑤ 超时重试无上限、不退不改 attempts 的可重跑状态；⑥ 已 `done` 任务改验收重跑门禁遇超时被当成失败并消耗 attempts（QA-DEF-01）。

**改动落点**：

- 新纯模块 `src/host/gate/verdict.ts:22-53`：`GateVerdict = 'complete' | 'fail' | 'retry' | 'unknown'`；`gateVerdictOf(evidence)`（`:25`）——`exitCode === 0`→`complete`、有限非 0 数字→`fail`、`exitCode === null && evidence.timeout === true`→`retry`、其余→`unknown`；`escalatedGateTimeoutMsOf(baseMs, gateTimeouts)`（`:37`）把基数钳到 `[1000, 600000]` 后按 `2^min(streak, 8)` 升级、封顶 `600_000`；`gateTimeoutStreakExhausted(n)`（`:49`）= `(n ?? 0) >= GATE_TIMEOUT_MAX_STREAK(2)`。
- `src/host/config.ts:50-54`：新增 `GATE_TIMEOUT_ESCALATION_FACTOR = 2`、`GATE_TIMEOUT_ESCALATION_CAP_MS = 600_000`、`GATE_TIMEOUT_MAX_STREAK = 2`、`GATE_RETRY_COOLDOWN_MS = 30_000`、`GATE_UNKNOWN_GRACE_MS = 30_000`。既有 `GATE_TIMEOUT_MS = 300_000`、`DEFAULT_SETTINGS.gateTimeoutMs`、`SETTINGS_LIMITS.gateTimeoutMs = [1_000, 600_000]` 均未改。
- `src/shared/types.ts`：`PlanTask.gateTimeouts?`、`PlanTask.gateRetryAt?`、`GateEvidence.timeout?: true`（全为可选字段，旧 run 文件缺省按 0/未超时处理，无需迁移回填）。
- `src/shared/run-scope.ts:36-54`：`RUN_LOCK_EXEMPT_ACTION_TYPES = ['receipt']` 与 `isRunLockExemptAction(type)`——回执不再被 run 锁挡在门外（其它 action 仍受锁保护）。
- `src/host/gate/gate.ts:119-128`：`runGate` 仅当执行结果显式 `timedOut === true` 才写 `evidence.timeout = true`，`evidence.at` 改在 exec 结束后采样；默认执行器 `defaultGateExec` 超时时杀进程树（非 Windows 用 `process.kill(-pid, 'SIGKILL')`，Windows 走 `taskkill /pid <pid> /T /F` 并回退 `child.kill`）、销毁管道流、立即以 `timedOut: true` 返回并在 `GATE_FLUSH_TIMEOUT_MS = 1000` 内收尾，日志路径仍是 `artifactsDir/<safe task id>.log`；启动失败/`error` 事件→`exitCode null` 且不带 timeout 标记，判定为 `unknown` 而非失败。
- `src/host/bridge.ts:2540` 起：回执在 run 锁外预检/登记门禁、解锁后再在锁内落到最新盘面（`receiptAfterGateLocked`，`:2831`）；门禁冷却检查（`:2739-2741`、`:3737-3738`）；升级超时取自 `deps.gate.timeoutMs ?? settings.gateTimeoutMs`（`:3099`、`:3759`）。`retry` 分支（回执 `:2831-2920`、已 done 改验收重跑 `:3736-3907`）：退回 `gatePrevStatus ?? 'pending'`（会话仍在跑则退回 running），`attempts` **不变**，`gateTimeouts + 1`，`gateRetryAt = at + 30s`（用尽时清空），写一条 captain→user 的幂等提示（key `gate-timeout:<taskId>:<attemptAt>`），说明超时不是断言失败、不消耗返工次数；用尽（第 2 次连续超时）→ `failed` + 释放写域 + `stampTaskTime` 记 `endedAt` + 提示转人工。真实非 0 退出语义不变（`rework` 且 `attempts+1`，达 `maxAttempts` 记 `failed`）。`unknown`（`exitCode null` 但无 timeout 标记）保持 `gate`、不耗 attempts、不计 `gateTimeouts`，写「门禁结果未知」明确提示。
- `src/host/team/dispatch.ts:1361-1384`：`stuckGateOf` 改用 `gateVerdictOf`；新增导出 `withGateUnknownAlert(state, taskId, now, gateTimeoutMs)`——仅当任务仍在 `gate`、判定为 `unknown` 且已过 `attemptAt + 超时基数 + 30s` 宽限，写且只写一条幂等告警（key `gate-unknown:<taskId>:<gateAttemptAt ?? 0>`），不改任务状态。
- `src/host/team/watcher.ts:654-688`：`advanceStuckGates` 共用同一判定——`retry` 按 `gatePrevStatus` 回退、计 `gateTimeouts`、写 `gateRetryAt`，用尽则 `failed` + 记 `endedAt` + 幂等转人工提示；`unknown` 走 `withGateUnknownAlert`；不参与 `changedCount` 误判。
- `src/host/index.ts:489` 附近：`claimAutoReceipt` 在 `gateTimeouts >= 2`（`GATE_TIMEOUT_MAX_STREAK`）后停止自动代跑门禁（手动/成员回执仍可跑），写一次幂等提示（key `gate-timeout-manual:<taskId>:<attempts>:<gateTimeouts>`）提示人工核对验收命令或超时设置后手动重新回执；`:1095` 处 bridge 不再写死超时常量，传入设置口径的 `gateTimeoutMs`，`watcher` 同样拿 `settings.gateTimeoutMs`。

**未改动**：`src/client/ui.ts`（含设置页 `gateTimeoutMs` 提示文案，仍是旧口径）；`src/host/gate/auto-receipt.ts` 的自助代跑判定逻辑（仅入口 `claimAutoReceipt` 加了超时上限）；日志文件命名（仍按任务 id 单文件，非按 attempt 分文件）。版本号 `package.json` → `0.3.18`；`README.md` / `README.en.md` 顶部版本、升级段（旧 `0.3.17` → 确认 `0.3.18`，含 profile 重装步骤）与测试基线（2424 通过 / 2427 例 / 2 skipped / 1 todo）同步；`AGENTS.md` §4 基线计数同步；`docs/teamflow/CHANGELOG.md` 追加 R91 条目；新增本发布说明。

**t9 修复（复用成员承接新任务缺 binding → 成员自助回执 FORBIDDEN）**：

- 根因：`src/host/team/dispatch.ts:995-1021` 复用空闲成员承接新任务的 `else` 分支只把新 binding 追加到磁盘状态，但成员身份解析（`src/host/tools.ts`）原先只认成员最新一条 `binding.taskId`；当同一成员续接 t3、而 `bindings` 里 t3 的 binding 尚未落盘或因并发合并丢失时，成员对 t3 提交 `auto_team_receipt` 被 `taskId !== member.binding.taskId` 误拒 `FORBIDDEN`（r90 也发生过同一现象）。
- 修复：① 复用分支每次成功派发都把 `{ taskId, roleId, memberId, name, spawnedAt }` 追加进 `next.bindings`，同一成员名下多张未退休 binding 均落盘；状态写入的 CAS 合并按 `(taskId, spawnedAt)` 区分 binding，迟到的合并不会丢掉同成员其他卡；② `src/host/tools.ts` 的身份解析改为按请求 `taskId` / `runId` 精确优先——先找 `memberId` 名下未退休且 `taskId` 匹配的 binding；找不到时若 `plan.tasks` 中该 `taskId` 的 `memberId` 指向本人且该成员对该卡无任何退休绑定记录，也认作本人，成员对自身任务提交 `auto_team_receipt` / `auto_team_review` 不再被误拒；③ 暂停、修订、完工时退休 binding 的既有语义不变，退休 binding 仍不提供身份；他人任务仍 `FORBIDDEN` 且零写入。
- 回归：新增 `test/r91-reuse-binding.test.ts`（6 例）——复用空闲成员承接 t2 后 t1/t2 两条未退休 binding 都落盘且本人回执成功；丢失 binding 的本人卡（`plan.t3.memberId=本人`）receipt 成功、他人任务仍被拒；外层持锁时 `setTimeout(0)` 回调排队拿真锁不重入；迟到 CAS 合并不丢同成员其他卡；同步重入与同链 await 后续体放行不死锁；退休绑定不提供身份且丢失 binding 但 plan 归属本人的成员可复核他人任务。未修代码上该文件先红（复用派发后 `state.bindings` 缺该 taskId 的 binding，成员对该 taskId 调 `receipt` 被拒 `FORBIDDEN`），修复后 6/6 全绿。

### 1.1 `settings.gateTimeoutMs` 用户配置说明

- 默认值 `300_000` ms（5 分钟）不变；可配置范围 `[1_000, 600_000]` 不变；不修改、不改写任何用户已保存的 `settings` 文件（如用户已设 `180000` 仍合法且沿用）。
- 生效链路：回执入口（`bridge.ts:3099` 与已 done 改验收重跑 `:3759`）取 `escalatedGateTimeoutMsOf(baseMs, task.gateTimeouts)`，其中 `baseMs = deps.gate.timeoutMs ?? settings.gateTimeoutMs`（测试注入优先，否则读设置）；`src/host/index.ts` 起 watcher/autoReceipt 时同样传 `settings.gateTimeoutMs`，未知告警宽限与残留宽限按同一基数 + 30s 计算。
- 升级语义：第 1 次超时按用户设置的基数重跑；第 2 次超时按 `min(base × 2, 600_000)` 重跑并递增 `gateTimeouts`，连续 2 次（`GATE_TIMEOUT_MAX_STREAK`）仍超时即判 `failed` 并转人工，不会无限升级或无限重试；两次重跑之间强制冷却 30s（`gateRetryAt`），冷却期内重复回执/再改验收不触发新门禁。用户若希望更长命令不被判超时，可在范围内上调 `settings.gateTimeoutMs`（上限 600s）；本次**不**自动抬高超时阈值、不修改用户设置。

## 2. 验收要点与测试覆盖

| AC | 覆盖（`test/r91-*`） | 结果 |
|---|---|---|
| ① 超时（`exitCode null` + timeout 标记）不消耗 `attempts`、不长期停在 `gate`/`running`、有明确用户提示、重试有界且最终收口 | `r91-gate-timeout.test.ts`（R3 冷却/升级/用尽，R6 未知宽限告警）；`r91-gate-timeout-qa.test.ts:205`、`:326` | PASS：首次超时保持 `running`、`attempts` 不变、`gateTimeouts=1`、`gateRetryAt=now+30s`、`evidence.at` 为结束时刻、captain→user 消息含【门禁超时】且说明非断言失败；冷却期内重复回执不重跑；到期后第二次超时用升级超时并 `gateTimeouts=2` → `failed` 转人工，下游保持 `blocked`；watcher 对带超时证据的 `gate` 任务推进且提示幂等 |
| ① 边界：`exitCode null` 无 timeout 标记 → `unknown` | `r91-gate-timeout-qa.test.ts:303`；`r91-gate-watchdog.test.ts`（R6） | PASS：保持 `gate`、不计 `gateTimeouts`、不耗 `attempts`、不设 `gateRetryAt`、有「门禁结果未知」提示；宽限期满由 `withGateUnknownAlert` 补一条幂等告警 |
| ② 真实非 0 退出仍 `rework` + 耗 `attempts`；达上限 `failed` | `r91-gate-timeout.test.ts`（R4）；`r91-gate-timeout-qa.test.ts:384` | PASS：`exit 2` → `rework`、`attempts 0→1`、`evidence.exitCode=2`、无 timeout 标记、提示含「退出码 2」「返工」；`attempts=2` 时 `exit 1` → `failed`、`attempts=3` |
| ③ 超时杀进程树：孙进程无残留、`runGate` 在 timeout+≤1s 有界返回、`evidence.at`=结束时刻、日志落盘 | `r91-gate-process.test.ts`；`r91-gate-timeout-qa.test.ts:432` | PASS：真实 shell 派生 node 孙进程，超时前 450ms 内观测到存活；`timeoutMs=600` 用例耗时约 627ms（≤ timeoutMs+1000）；`ok=false`、`timedOut=true`、`evidence.exitCode=null`、`timeout=true`、`evidence.at` 在结束附近；超时后孙进程消失（`process.kill(pid,0)` 抛 ESRCH），日志仍含输出 |
| ④ 已 `done` 改验收重跑门禁的超时路径（QA-DEF-01） | `r91-gate-timeout-qa.test.ts:526`；`r91-gate-timeout.test.ts:458-589` | PASS（t8 修复后）：保持 `status=done`、`attempts=0`、`gateTimeouts=1`、`gateRetryAt=now+30s`，`evidence.exitCode=null` + `timeout=true`，幂等消息 `gate-timeout:<taskId>:<gateAt>` 含【门禁超时】；冷却期内再改验收 `BAD_REQUEST` 且不落新验收；到期后再确认改验收用升级超时重跑；连续两次超时用尽 → `failed` + `endedAt` + 转人工；真实非 0 仍 `rework` + `attempts+1` |
| ④ 暂停/修订竞态、重复回执幂等、`autoReceipt`/`silentFinish` 不回归 | `r91-gate-timeout-qa.test.ts:612`、`:672`、`:893`、`:968`；`r91-gate-lock.test.ts` | PASS：暂停或修订期间旧门禁结果被丢弃（不覆盖最新盘面）；继续后重新回执按新门禁通过；重复 `done` 回执不重跑门禁；真 `apply(ctx)` 假宿主下 `gateTimeouts=0` 成员 idle 自动代跑并 `done`、`gateTimeouts>=2` 不自动代跑并有【门禁超时】/「已停止自动代跑门禁」/「人工」提示；`silentFinish` 纯判定边界不变 |
| ⑤ 悬挂/慢门禁不堵其它 run 的动作与排队门禁（R9）；同 run 门禁 FIFO；单飞重复回执被拒 | `r91-gate-lock.test.ts`；`r91-gate-timeout-qa.test.ts:989`、`:1058` | PASS：A 门禁悬挂时 A 发送 message 与 B 回执均在预算内返回；B 的排队门禁能开始并结束；同一 run 两条门禁仍串行 FIFO，重复回执被拒且 A 消息不被覆盖 |
| ⑥ 测试能抓回归（变异自检 ≥3 个，先红再按 sha256 还原） | 见 `02-qa-report.md` §3：M1 超时分支 `'retry'→'fail'` 红 1 例；M2 `process.kill(-pid)`→`child.kill` 红 1 例（孙进程存活断言）；M3 `gateTimeoutStreakExhausted` 恒 `false` 红 2 例（无上限/永不收口） | 3 个变异全部命中预期断言并已还原 |
| ⑦ 复用成员承接新任务缺 binding 导致成员本人回执 / 复核被误拒 FORBIDDEN（t9） | `test/r91-reuse-binding.test.ts`（6 例） | PASS：复用承接 t2 后 t1/t2 两条未退休 binding 都落盘、本人回执成功；丢失 binding 的本人卡凭 `plan.task.memberId` 归属可 receipt / review，他人任务仍 FORBIDDEN；CAS 合并不丢同成员其他卡；同步重入与同线程 await 不死锁；退休绑定不提供身份 |
| 已知遗留 QA-DEF-02（非阻塞，`todo` 跟踪） | `r91-gate-timeout-qa.test.ts:575` 标 `todo` | 已知：`updateAcceptance` 的 done 改验收重跑仍在 run 锁内 `await enqueueGate`，实测 352ms 内同 run 的 message 动作被阻塞；t8 与队长决定本轮不修（修它需要把 updateAcceptance 也协议化拆分锁，超出本次范围），不计入失败也不使测试变红 |

**测试增量**：新增 5 个 r91 用例文件共 36 例——`r91-gate-timeout-qa.test.ts`（13：12 实跑 + 1 已知 `todo`）、`r91-gate-timeout.test.ts`（7）、`r91-gate-process.test.ts`（6）、`r91-gate-watchdog.test.ts`（6）、`r91-gate-lock.test.ts`（4）；t9 新增 `test/r91-reuse-binding.test.ts`（6 例）；基线由 2385 例（2383 通过 + 2 skip）→ 2421 例 → **2427 例（2424 通过 / 0 失败 / 2 skipped / 1 todo）**。

## 3. 验证命令与基线（收尾门禁，2026-12-23 实测）

收尾门禁（一条链，**退出码 0**）：

```bash
pnpm typecheck && pnpm test && pnpm build \
  && node --input-type=module -e "await import('./lib/index.js')" \
  && node --input-type=module -e "await import('./lib/client.js')" \
  && npm pack --dry-run >/dev/null \
  && grep -q '"version": "0.3.18"' package.json
```

- `pnpm typecheck`：退出码 0，无类型错误。
- `pnpm test`（全量）：退出码 0，**2427 例 / 2424 通过 / 0 失败 / 2 skipped / 1 todo**（既有 `R24_REAL_RUN`、`R65_REAL_RUN` 真机可选钩子缺省 skip；1 例 `todo` 为 QA-DEF-02；t10 收尾门禁实测 duration_ms 74143.68ms，本机 Node `v26.11.1`）。
- `pnpm build`：退出码 0；t10 重建后 `lib/index.js` 879,635 B（879.63 kB）、`lib/client.js` 708,285 B。
- 两产物 `node --input-type=module -e "await import(...)"`：`lib/index.js` 退出码 0、`lib/client.js` 退出码 0。
- `npm pack --dry-run`：退出码 0，`dsh-auto-team-0.3.18.tgz`，**9 文件**（`package.json`、`LICENSE`、`README.md`、`README.en.md`、`cordis.patch.yml`、`lib/index.js`、`lib/client.js`、`locale/en.json`、`locale/zh.json`），含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml`。
- 版本断言 `grep -q '"version": "0.3.18"' package.json`：退出码 0。
- 本机环境：macOS，Node `v26.11.1`（`package.json#engines` 为 `^24.22.3 || >=26.13.1`，pnpm 有既有 engine 警告，非本次引入）。

定向命令（上游 QA 证据，详见 `02-qa-report.md` §1）：`node --test test/r91-gate-timeout-qa.test.ts` → 退出码 0，tests 13 / pass 12 / fail 0 / skipped 0 / todo 1，约 4114ms；`node --test test/r91-gate-timeout.test.ts test/r91-gate-timeout-qa.test.ts` → 退出码 0，tests 20 / pass 19 / fail 0 / todo 1。

## 4. 升级与运行期缓解 / 回滚预案

### 4.1 升级（profile 重装步骤）

1. `pnpm install && pnpm build` 重建双产物（本次 `lib/` 已随包入库，仍需在目标机执行 build 或直接用已构建产物）。
2. 本地 profile **不能只硬链 `lib/`**（profile 里 `node_modules/dsh-auto-team/package.json` 版本不会变）：在 `~/.dsh/profiles/desktop` 执行 `pnpm remove dsh-auto-team && pnpm add "file:$REPO"`（`$REPO` 为仓库根），再 `grep -n '"version"' node_modules/dsh-auto-team/package.json` 确认已是 `0.3.18`。
3. 重载宿主并刷新 GUI（常驻提示词在会话创建/宿主加载时固化，需重载并新开会话才用新词）。
4. 无 schema 迁移、无必填字段新增：`gateTimeouts` / `gateRetryAt` / `evidence.timeout` 均为可选字段，旧 run 文件缺省按 0/未超时处理。已停在 `gate` 且证据为空的旧任务：升级后在 watcher 下一拍按 `unknown` 判定，超过 `超时基数 + 30s` 宽限后自动补一条幂等告警，不再静默死等。
5. 已有门禁任务若此前因超时被误记为 `rework`/`attempts+1`，数据不会自动回滚；请人工核对后按需改验收或重新回执。

### 4.2 运行期缓解 / 降级

- 本需求**无独立运行期开关**；若要回到旧行为，只能将 profile 重装为上一版 `0.3.17` 产物并重载宿主（见 4.3 风险提示）。
- 临时止血：若某条验收命令耗时接近或超过用户设置的 `settings.gateTimeoutMs`，可在范围内上调 `settings.gateTimeoutMs`（最大 600_000 ms）或缩短命令；不要通过反复重试绕过 30s 冷却（冷却期内重复回执不触发新门禁）。
- `gateTimeouts >= 2` 后自动代跑停止是**有意的保护**：需人工核对验收命令或超时设置后手动重新回执；成员/队长手动回执仍可运行门禁。
- 无不可逆数据变更：新字段均为可选；回退到 `0.3.17` 时旧版读取会忽略未知字段（但注意旧版会把超时重新当失败处理，回退只是回退发布包，不会修复 bug）。

### 4.3 回滚预案

1. **代码按 hunk 回退，不要整文件 `git checkout` 或整树 reset**（工作树同时含 r91 的未提交源码与测试；t4 只改了版本/文档/产物）：
   - 删新增文件：`src/host/gate/verdict.ts`；回退 `src/host/config.ts`（删升级/冷却/宽限/上限常量）、`src/shared/types.ts`（删 `gateTimeouts`/`gateRetryAt`/`evidence.timeout`）、`src/shared/run-scope.ts`（删回执豁免）、`src/host/gate/gate.ts`（恢复单进程 kill 与旧 `evidence.at` 语义）、`src/host/bridge.ts`（回退回执锁外拆分、冷却检查、`retry` 分支与升级超时）、`src/host/team/dispatch.ts`（恢复 `stuckGateOf` 旧判定、删 `withGateUnknownAlert`）、`src/host/team/watcher.ts`（恢复旧 `advanceStuckGates`）、`src/host/index.ts`（删自动代跑上限）。
   - 回退/删除测试：删 `test/r91-gate-{lock,process,timeout-qa,timeout,watchdog}.test.ts`；按 hunk 回退 `test/bridge.test.ts`、`test/r59-write-race.test.ts`、`test/r85-receipt-watchdog-wiring.test.ts` 中 r91 迁移的断言。
   - 回退 t9 修复：`src/host/team/dispatch.ts` 复用分支恢复为不追加新 binding、恢复 CAS 合并旧键与锁重入旧逻辑；`src/host/tools.ts` 恢复只按最新单条 `binding.taskId` 解析身份；删除 `test/r91-reuse-binding.test.ts`。
2. **文档/版本回退**：`package.json` 版本改回 `0.3.17`；`README.md` / `README.en.md` 顶部版本、升级段（旧 `0.3.16` → 确认 `0.3.17`）与基线改回 2385 例 / 2383 通过 / 2 skipped；`AGENTS.md` §4 改回 2385 例 / 2383 通过（t9 修复一并回退后）；从 `docs/teamflow/CHANGELOG.md` 删除 R91 条目；删除本文件（或保留任务夹作历史记录并在文首注明已回退）。
3. `pnpm build` 重建 `lib/index.js` 与 `lib/client.js`，按 4.1 重新安装 profile 并重载宿主；回滚后复核 `pnpm typecheck && pnpm test`（回到 2385 例基线）、双产物 import、`npm pack --dry-run`（9 文件）、`grep -q '"version": "0.3.17"' package.json`。

## 5. 未验证项 / 已知限制

- **未上真机宿主**：本次与 QA 验证都在 `node:test` 层（真 `RunsStore` + 真流程函数/假宿主 `apply(ctx)`）；未在真实 DSH 宿主进程做 GUI 真机验收、真实多成员端到端或真实网络/宿主 HTTP 行为验证。profile `0.3.17` → `0.3.18` 重装与宿主重载由主 agent 执行，未包含在本次门禁中。
- **Windows 进程树清理分支未实测**：`taskkill /pid <pid> /T /F` 分支只在代码中实现，QA 与本机环境均为 macOS（darwin arm64），未在 Windows 上跑过；非 Windows 的 `process.kill(-pid)` 分支已有真进程树测试。
- **`updateAcceptance` 改验收重跑门禁仍在 run 锁内等待（QA-DEF-02，已知遗留 `todo`）**：实测约 352ms 阻塞同 run 其它 message 动作；本轮明确不修，未覆盖其修复。
- **已 `done` 改验收遇超时需要人工重新提交**：连续 2 次超时后任务转 `failed` + 记 `endedAt` 并提示转人工，设计上没有后台自动再跑；冷却 30s 内再次改验收会被 `BAD_REQUEST` 拒绝（需等冷却到期后人工重新确认），未验证超过冷却后的长时间壁钟行为。
- **2 例 skip 是既有跳过**：`R24_REAL_RUN`、`R65_REAL_RUN` 真机可选钩子缺省不跑，未在本次发布收口中运行，不计入通过数；另 1 例 `todo` 为 QA-DEF-02，不计入通过数也不计失败。
- **t9 修复已由单测覆盖、未上真机**：复用成员承接新任务的 binding 落盘与本人回执/复核身份解析由 `test/r91-reuse-binding.test.ts` 6 例与全量单测覆盖，未在真实 DSH 宿主进程做多成员端到端复验。
- **时序敏感测试**：QA 套件中部分断言依赖 wall-clock 时间窗（超时、冷却、宽限、`≤ timeout+1000ms`），在极高负载机器上可能有抖动风险；本次实测全绿。
- **变异不穷举**：QA 只回放了 3 个定向变异（M1–M3），其余改动行（如 `evidence.at` 结束时刻采样、`unknown` 宽限告警、done 改验收分支细节）未逐个变异回放。
- **面板设置页提示文案未改**：诊断 §4.4 建议更新的 `SETTING_HINTS.gateTimeoutMs` 文案不在本次源码改动内（`src/client/ui.ts` 未动），`gateTimeoutMs` 的新行为由服务端与测试保证；面板中旧提示文案仍在，可能与本说明口径不一致。
- **未复测其它 Node 版本**：仅本机 Node `v26.11.1` 实测；`package.json#engines` 的其它版本范围（如 Node 24）未在本次复测。
