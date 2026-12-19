# r85 五分钟回执巡检（receipt watchdog）· 发布记录（v0.3.11）

| 项 | 内容 |
|---|---|
| 版本 | `dsh-auto-team` 0.3.9 → **0.3.11**（patch，`package.json#version` 唯一来源） |
| 版本顺延说明 | 派发时工作树 `package.json` 仍为 `0.3.9`（并行 r84 的 `0.3.10` 尚未落盘）。g5 门禁要求 `version >= 0.3.11`，故本任务直接置 `0.3.11`，给 r84 保留 `0.3.10` 位；并行 r84 的发布任务随后按「当前版本之后升一个 patch」顺延到 `0.3.12` 并在 §5 末尾追加 R84 条，不回退本记录。 |
| 日期 | 2026-12-18 |
| 任务夹 | `docs/teamflow/2026-12-18-r85-receipt-watchdog/` |
| 依据 | `02-qa-report.md`（g4 QA 独立验收，结论 **PASS**；独立夹具 `test/r85-receipt-watchdog-qa.test.ts` 11 例；6 个变异 M1–M6 均判红后按 sha256 还原） |
| 记录人 | docs-g5-o8bwk0（技术文档工程师） |
| 状态 | **本地发布就绪（工作树）**：版本号、双语 README、AGENTS §5 与本记录已更新；g5 收尾的 `pnpm typecheck` / 定向 r85 用例 / 全量 `pnpm test` 实测见 §3.1。`pnpm build` / 双产物 import / `npm pack --dry-run` 证据来自 g4（`02-qa-report.md` §1）。未执行 `git commit`/`push`、未安装到任何 profile、未发布 npm。 |

## 1. 变更点（相对 v0.3.9，本记录只覆盖 r85）

> 工作树中并行的 r84（ flowchart 布局）与 g7（评审后重新召集）改动不在本记录范围；`pnpm build` 产物里若包含它们的未提交源码，属并行施工的预期现象。

### 1.1 新增纯逻辑模块 `src/host/team/receipt-watchdog.ts`（138 行）

- **四个 5 分钟常量**（均可通过函数参数在测试里注入，不 fake 全局时钟）：
  - `RECEIPT_WATCHDOG_PERIOD_MS = 5 * 60 * 1000`（两次全量巡检最小间隔）；
  - `RECEIPT_WATCHDOG_QUIET_MS = 5 * 60 * 1000`（最后活动距今 ≥ 此值才算「卡住」）；
  - `RECEIPT_WATCHDOG_TASK_THROTTLE_MS = 5 * 60 * 1000`（同一 `runId|taskId` 两次 watchdog 触发最小间隔）；
  - `RECEIPT_WATCHDOG_KEY_COOLDOWN_MS = 5 * 60 * 1000`（同一 `autoReceiptKeyOf` 幂等键的 watchdog 重试最小间隔）。
- **候选判定** `receiptWatchdogCandidateOf(facts, quietMs)`：固定优先级
  `NOT_ENABLED → PLAN_PAUSED → TASK_PAUSED → NOT_RUNNING → HAS_EVIDENCE → NO_ACCEPTANCE → NO_BINDING → ACTIVE`。
  只有 `running`、无 evidence、验收命令非空白、有未退休绑定、团队与任务都未暂停，且
  `now - lastActivityAt >= quietMs` 才是 candidate。`lastActivityAt = max(progressAt, silentFinishAt, startedAt, spawnedAt, revisedAt, lastResumeAt)`（全缺省按 `0`）；**不依赖 `silentFinish` 是否存在**。时钟回拨（`now < lastActivityAt`）按 `ACTIVE` 保守处理。
- **周期闸** `receiptWatchdogDue(lastSweepAt, now, periodMs)`：`undefined`（刚启动/重启）→ `true` 立即巡检；时钟回拨 `now < lastSweepAt` → `true`；否则 `now - lastSweepAt >= periodMs`。
- **节流/冷却**：`receiptWatchdogThrottled(lastKickAt, now, ms)`（`undefined` → `false`；回拨 → `true` 拦住）；`receiptWatchdogCooldownElapsed(attemptAt, now, ms)`（`undefined` → `true`；回拨 → `false`）。
- **纯函数铁律**：唯一 import 是 `import type { TaskStatus } from '../../shared/types.ts'`；零 IO、零时钟（`now` 由调用方传入）、零宿主 API，不做任何动作——真正重新触发回执只走既有 `bridge.act('receipt')`。

### 1.2 接线 `src/host/index.ts`

- **账本**：`autoReceiptRan: Set<string>` 改为 `autoReceiptAttempts: Map<string, { at: number; kicks: number }>`（`src/host/index.ts:354`）；新增 `receiptWatchdogTaskLastAt: Map<string, number>`（`:356`）与 `receiptWatchdogLastSweepAt: number | undefined`（`:358`）。全在 `apply()` 闭包内、**不落盘**：watcher 因保存设置重建时不丢，进程重启清零。
- **快路径语义不变**：idle 事件 / `silentFinish` 扫描仍「同一 key 只代跑一次」（`trigger !== 'watchdog' && autoReceiptAttempts.has(job.key)` 直接跳过）；只有 `trigger === 'watchdog'` 才受 `receiptWatchdogCooldownElapsed` 与 `receiptWatchdogThrottled` 约束，允许同一 key 冷却 5 分钟后重试。`PAUSED` 拒绝时删 `autoReceiptAttempts` 条目（原 `autoReceiptRan.delete`）。`autoReceiptInflight` 仍在飞去重（跨入口）。
- **巡检入口** `sweepStuckReceipts(reusedSummaries)`（`src/host/index.ts:504`）：挂在既有 `onDispatchTick` 的 1500ms tick 上（`:985`，紧接 `scanAwaitingReceipts()` 之后调用）；复用同一拍的 run 列表，不再多 `store.list()`（perf-audit-r70 P0-2）。`receiptWatchdogDue` 不通过直接 return（不写 `lastSweepAt`）；`settings.autoReceipt === false` 时提前 return 且**不写** `lastSweepAt`（重新打开后下一拍即巡检）；`plan.status === 'paused'` 的 run 跳过；`receiptWatchdogCandidateOf` 的 `TASK_PAUSED`/非 running 等跳过（不写账本、不消耗冷却）；每 run 独立 try/catch，一个 run 读坏不连累其它 run。
- **只触发不复制门禁**：动作仍只经 `claimAutoReceipt → runAutoReceipt → bridge.act('receipt')`；`attempts` 上限、`maxAttempts` 转 `failed`、门禁队列、暂停拒绝全部复用既有逻辑。成功/失败消息与日志沿用既有 `autoReceipt` / `recordSilentFinish` 文案；仅 `kicked > 0` 时打一条 `info`「回执巡检：重新触发回执 N 个任务」，读失败/异常打 `warn`，无候选零日志。
- **不新增定时器**：`watcher.ts` 零改动，全仓 `setInterval` 仍只有 `src/host/team/watcher.ts` 一处（结构守卫 `test/host-contract.test.ts` 覆盖）。**无 schema 变更、无新增持久化字段、无新 HTTP 路由、无 client 改动**（`src/shared`、`src/client`、`watcher.ts`、`auto-receipt.ts`、`bridge.ts`、`dispatch.ts`、`store.ts` 均未改）。

### 1.3 测试

- **新增实现方纯函数用例** `test/r85-receipt-watchdog.test.ts`（13 例，g2，P01–P12）。
- **新增接线用例** `test/r85-receipt-watchdog-wiring.test.ts`（16 例，g3；覆盖挂既有 tick、不新增 `setInterval`、团队/任务暂停、已有证据、空验收、idle 快路径、终态 run、exit 3→返工→新 key 再触发、maxAttempts=1 等；QA 独立复跑 16/16）。
- **新增 QA 独立验收** `test/r85-receipt-watchdog-qa.test.ts`（11 例 `r85Q-P1`–`P5` + `r85Q-I1`–`I6`；自有夹具、临时 HOME 真 `RunsStore`、真实子进程门禁；QA 独立重跑 11/11）。
- **性能回归** `test/perf-audit-r70.test.ts`（8 例，g6 调整；终态 run 每拍 load 3 次、全局 `list` 恰 3 次、巡检复用 summaries）。
- **QA 变异自检**（6 个，均判红后按 sha256 还原，详见 `02-qa-report.md` §4）：M1 周期闸恒真、M2 静默边界提前 1ms、M3 删除 `TASK_PAUSED` 跳过、M4 同 key 冷却恒真、M5 删除 `ACTIVE` 静默阈值、M6 幂等键去掉 `calls`。
- **全量基线**：v0.3.9（r83）**2115 例（2113 通过 / 0 失败 / 2 skip）**；g4 QA 验收时工作树含并行 r84 用例，实测 **2190 例（2188 通过 / 0 失败 / 2 skip）**。g5 收尾实测数字见 §3.1（以最终输出为准；跳过的是 `R24_REAL_RUN`、`R65_REAL_RUN` 两个缺省不跑的真机可选钩子）。

### 1.4 发布元数据

- `package.json#version`：`0.3.9` → `0.3.11`（patch；顺延说明见顶部表）。
- `README.md` / `README.en.md`：顶部版本 `dsh-auto-team@0.3.11`、升级段（旧版 `0.3.9` → 确认 `0.3.11`）、测试基线（见 §3.1）同批更新。
- `AGENTS.md`：§4 验证命令注释的用例数改为本次实测值；§5 追加 2026-12-18 R85 条（5 分钟回执巡检规则、测试基线、回滚预案）。
- 本文件由 docs-g5 新建；docs-g5 **未改源码、未改 `lib/`**。

## 2. 验收标准（AC）与判定方式

判定基线：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`，Node `v26.11.1`，pnpm `10.34.7`。定向用例（g5 实测见 §3.1）：

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
node --test test/r85-receipt-watchdog.test.ts test/r85-receipt-watchdog-wiring.test.ts test/r85-receipt-watchdog-qa.test.ts
# 期望退出码 0：tests 40 / pass 40 / fail 0 / skipped 0
```

| AC | 可观测结果（摘要） | 判定方式（用例 / 命令，期望 PASS） | 结果 |
|---|---|---|---:|
| AC-1 | 巡检周期 5 分钟：`due(undefined)=true`、`due(t0, t0+300000-1)=false`、`due(t0, t0+300000)=true`、回拨 `true`；四常量均为 300000；集成测试里任务卡死 4 分钟后仍不触发、满 5 分钟+1s 后门禁恰 1 次 | `r85Q-P1`、`r85Q-I3`（`test/r85-receipt-watchdog-qa.test.ts`） | PASS |
| AC-2 | 卡住识别：`running`、无 evidence、验收非空、有未退休绑定、未暂停，且六个时间戳最大值距今 ≥5 分钟才候选（`=300000` 含等号）；活跃任务 5 分钟内不被踢；无 `silentFinish` 的卡死任务首拍即被代跑门禁并 `done` | `r85Q-P2`、`r85Q-I1`、`r85Q-I2`；`test/r85-receipt-watchdog.test.ts` | PASS |
| AC-3 | 跳过：`NOT_ENABLED`、`PLAN_PAUSED`、`TASK_PAUSED`、13 种非 `running` 状态、`HAS_EVIDENCE`、`NO_ACCEPTANCE`、`NO_BINDING` 各自返回对应 reason 且 `candidate=false`，优先级固定；任务暂停移除后 4 分钟仍 0、满 5 分钟恰 1 次 | `r85Q-P3`、`r85Q-I5` | PASS |
| AC-4 | 每任务节流 5 分钟、同幂等键冷却 5 分钟、`inFlight` 在飞不重复；慢门禁在飞时推时钟仍只跑 1 次、done 后推 6 分钟不重跑；重新触发只经既有 `bridge.act('receipt')`，attempts 上限由既有逻辑管 | `r85Q-P4`、`r85Q-P5`、`r85Q-I4`、`r85Q-I6`；变异 M4/M6 判红 | PASS |
| AC-5 | 无新增定时器：`src/host` 下 `setInterval` 仅 `watcher.ts` 的声明与调用各 1 处、`git diff --numstat HEAD -- src/host/team/watcher.ts` 为空；`receipt-watchdog.ts` 唯一 import 是 type-only，零 IO/时钟/宿主 API；无新持久化字段、无 client 改动 | 结构 grep（`02-qa-report.md` §3）、`test/host-contract.test.ts`、`test/perf-audit-r70.test.ts` | PASS |
| AC-6 | 重启回归：账本在内存、重启清零 → 新 `apply()` 实例首拍立即巡检并再次代跑（门禁计数 1→2、任务 `done`、`autoReceipt.exitCode=0`），之后推 6 分钟不重复 | `r85Q-I6` | PASS |
| AC-7 | 质量门禁：`pnpm typecheck` 退出 0；定向 r85 用例 40/40；全量 `pnpm test` 退出 0（g5 实测见 §3.1）；`pnpm build` 双产物、双产物 import、`npm pack --dry-run` 9 文件退出 0（g4 证据）；`02-qa-report.md` 结论 PASS | §3.1（g5 实测）+ `02-qa-report.md` §1（g4） | PASS |
| AC-8 | 发布元数据同批：`package.json#version` 为 `0.3.11`；双语 README 顶部 `dsh-auto-team@0.3.11`、升级段确认 `0.3.11`、测试基线与 §3.1 一致；`AGENTS.md` §5 含 R85 条（5 分钟规则 / 基线 / 回滚）；本记录存在且含 `R85` | `node -e "const v=require('./package.json').version; if(v!=='0.3.11'&&v<'0.3.11')process.exit(1)"`；`grep -q 'dsh-auto-team@0.3.11' README.md README.en.md`；`node --test test/r33-readme-guard.test.ts`；`grep -q 'R85' AGENTS.md` | PASS |
| AC-9 | 回滚预案可执行：运行期 `settings.autoReceipt = false` 停掉全部自动回执（含 watchdog）；代码回滚目标与需回退文件、重建与重装步骤、验证命令见 §4 | 本文 §4 + 设计 §11 | PASS |

## 3. 验证命令与测试基线

### 3.1 本任务（docs-g5）收尾实测

工作目录：仓库根 `/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`。

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 通过（仅 pnpm engine WARN） |
| `node --test test/r85-receipt-watchdog.test.ts test/r85-receipt-watchdog-wiring.test.ts test/r85-receipt-watchdog-qa.test.ts > /tmp/r85-g5-targeted.log 2>&1` | 0 | 见下方尾部：tests 40 / pass 40 / fail 0 / skipped 0 |
| `pnpm test > /tmp/r85-g5-full.log 2>&1` | 0 | 见下方尾部：`2203` 例 / `2201` 通过 / 0 失败 / 2 skipped |
| `node --test test/r33-readme-guard.test.ts` | 0 | 双语 README 版本号 / 命令 / 结构守卫通过 |
| 版本与条目检查：`node -e "const v=require('./package.json').version; if(v<'0.3.11')process.exit(1)"`、`grep -q 'dsh-auto-team@0.3.11' README.md README.en.md`、`grep -q 'R85' AGENTS.md` | 0 | 均通过 |

全量尾部（`tail -8 /tmp/r85-g5-full.log`，docs-g5 实测）：

```text
ℹ tests 2203
ℹ suites 0
ℹ pass 2201
ℹ fail 0
ℹ cancelled 0
ℹ skipped 2
ℹ todo 0
ℹ duration_ms 84213.167666
FULL_RC=0
```

### 3.2 可复现的最小验证路径

```bash
# 以下命令都在仓库根执行（前置：已 pnpm install；本机 Node v26.11.1 / pnpm 10.34.7，pnpm 会报 engine WARN）
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team

# 1) 定向 r85：纯函数 13 + 接线 16 + QA 独立 11 = 40 例，期望退出码 0、tests 40 / pass 40 / fail 0
node --test test/r85-receipt-watchdog.test.ts test/r85-receipt-watchdog-wiring.test.ts test/r85-receipt-watchdog-qa.test.ts

# 2) 类型检查，期望退出码 0、无输出
pnpm typecheck

# 3) 结构不变量：全仓 setInterval 只在 watcher.ts；纯模块唯一 import 是 type-only；watcher.ts 相对 HEAD 无 diff，期望退出码 0
grep -rn "setInterval(" src/host --include='*.ts' | grep -v '^\s*//' | cut -d: -f1 | sort -u
grep -n "^import" src/host/team/receipt-watchdog.ts
git diff --numstat HEAD -- src/host/team/watcher.ts

# 4) 发布元数据一致，期望退出码 0
grep -q '"version": "0.3.11"' package.json \
  && grep -q 'dsh-auto-team@0.3.11' README.md README.en.md \
  && grep -q 'R85' AGENTS.md \
  && node --test test/r33-readme-guard.test.ts

# 5) 全量：期望退出码 0，尾部 tests 2203 / pass 2201 / fail 0 / skipped 2
pnpm test > /tmp/r85-g5-full.log 2>&1; rc=$?; tail -8 /tmp/r85-g5-full.log; echo "exit=$rc"
```

### 3.3 构建与产物（证据来自 g4，`02-qa-report.md` §1）

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `pnpm build` | 0 | `lib/index.js` 831.11 kB（gzip 272.55 kB）；`lib/client.js` 702.69 kB（gzip 179.89 kB）；两产物 `Build complete`（构建时工作树含并行 r84 未提交 client 改动） |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 产物可加载（无输出、无异常） |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 产物可加载（`window.__ModuleLoader__` 守卫成立） |
| `npm pack --dry-run` | 0 | `total files: 9`，含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml`、`package.json`、`locale/*`；g4 时 package 名 `dsh-auto-team-0.3.9.tgz`（版本号升到 0.3.11 后包名随 `package.json` 变化，文件数不变） |

基线变化说明：g4 QA 验收时全量 **2190 例（2188 通过 / 0 失败 / 2 skip）**（工作树含并行 r84 新增用例，r85 新增 13+16+11 = 40 例）；docs-g5 收尾实测 `2203` 例（`2201` 通过 / 0 失败 / 2 skip），与 g4 的差异来自并行 r84 / g7 在用例落盘期间的新增，r85 自身的 40 例全部通过。

## 4. 升级与回滚预案

### 4.1 升级本地 profile（**必须重新 add/install**）

`lib/` 是 `file:` 安装源；只把 `lib/` 硬链进 profile 不会更新 profile 里 `dsh-auto-team/package.json` 的版本（仍是旧版 `0.3.9`），宿主界面会继续读旧产物。本机 DSH 内置 pnpm `11.28.5`（PATH 上的 `pnpm --version` 实测为 `10.34.7`）。

最短路径（先确认 `lib/` 已由发布流程 `pnpm build` 重建，含 r85 的 `receipt-watchdog` 代码）：

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
pnpm typecheck
pnpm test
pnpm build
export REPO="$(pwd)"
cd ~/.dsh/profiles/desktop
pnpm remove dsh-auto-team
pnpm add "file:$REPO"
grep -n '"version"' node_modules/dsh-auto-team/package.json   # 期望："version": "0.3.11"
```

之后**重载宿主并刷新 GUI**。r85 无新的设置项或界面，升级后无需额外操作；常驻提示词未改，**不需要**为新开会话才能用上 r85。若 `grep` 只剩 `dependencies` 一行（缺 `dsh.profile.bundles`），按 README「安装」段把 `"dsh-auto-team"` 补进数组再重启。

验证升级生效：在仓库根跑 `node --test test/r85-receipt-watchdog.test.ts test/r85-receipt-watchdog-wiring.test.ts test/r85-receipt-watchdog-qa.test.ts`（期望 40/40 通过）；真机侧可观察运行中宿主日志出现 `[auto-team] 回执巡检：重新触发回执 N 个任务`（仅在真触发时）。

### 4.2 运行期止血（不重建、不重装）

设置里把自动回执总开关关掉（`settings.autoReceipt = false`）：`sweepStuckReceipts` 提前 return 且不写 `lastSweepAt`，全部自动回执（含 watchdog 与既有 idle/silentFinish 快路径）立即停掉；重新打开后首个 tick 即巡检。已写成 `running` 的任务需要人工 `auto_team_receipt` / 面板操作收口。

### 4.3 代码回滚目标：v0.3.9 及之前的版本

r85 **无数据迁移、无 schema 版本变化、无新增持久化字段、无新 HTTP 路由**；所有账本在内存，重启即清空，无不可逆点。回滚风险只在宿主逻辑 / 测试 / 产物层。

1. **整体回退到 r85 之前（推荐，若工作树混有并行改动则按文件 / hunk 回退，不要整文件 checkout）**：
   - 删除 `src/host/team/receipt-watchdog.ts`（新增文件）；
   - `src/host/index.ts` 回到 r85 前：移除 `receipt-watchdog.ts` 的 import 与 `sweepStuckReceipts` 及其在 `onDispatchTick` 中的调用；`autoReceiptAttempts: Map<...>` 恢复为 `autoReceiptRan: Set<string>`，移除 `receiptWatchdogTaskLastAt`、`receiptWatchdogLastSweepAt` 及 `claimAutoReceipt`/`runAutoReceipt` 中的 `watchdog` 分支，`PAUSED` 分支恢复 `autoReceiptRan.delete(key)`；
   - 删除 `test/r85-receipt-watchdog.test.ts`、`test/r85-receipt-watchdog-wiring.test.ts`、`test/r85-receipt-watchdog-qa.test.ts`；`test/perf-audit-r70.test.ts` 恢复 r85 前版本（巡检复用 summaries 相关断言）；保留并行 r84 / g7 的用例；
   - `pnpm build` 重建 `lib/index.js`（`lib/client.js` 若并行 r84 仍需要则保留其构建结果）；
   - 同步元数据：`package.json#version` 回退到 `0.3.9`（或保留顺延后的版本也可，版本号只增不回退——以顺延说明为准）；双语 README 的版本 / 升级段 / 基线改回回退后的实测值；`AGENTS.md` §4 用例数改回实测值并删除 §5 的 R85 条；本记录保留并在顶部标注「已回退」或删除；
   - 重新 `pnpm remove dsh-auto-team && pnpm add "file:$REPO"` 到 profile，重载宿主；验证 `pnpm typecheck && pnpm test && pnpm build` 退出 0、双产物 `import` 退出 0。
2. **只回退源码不删测试**：不可行——r85 三个测试文件与 `perf-audit-r70` 的 r85 断言会直接判红；必须同时删除/恢复对应测试。
3. **紧急止血**：直接把 `lib/index.js` 回退到 r85 之前提交的产物并重新 `pnpm add "file:$REPO"`，重载宿主；此时 `src/` 与 `lib/` 会短暂不一致，事后补做第 1 步并 `pnpm build` 对齐。

## 5. 范围外 / 已知限制 / 风险

1. **未做真机 / 真实成员端到端验证**：g4 QA 未启动真实宿主（Electron/dsh profile/真实成员 Agent），全部为假宿主 + 临时 HOME 真 `RunsStore` + 真实子进程门禁的注入时钟测试。真实宿主 1500ms 事件循环抖动、真实成员 idle 事件、真实 `bridge.act('receipt')` 的 HTTP 路径耗时、跨真实进程重启后的 watcher 首拍未验证；本设计未新增 UI/设置项（`02-qa-report.md` §6.3）。
2. **QA 未独立黑盒覆盖的集成项**：g4 QA 文件未独立构造 `I04`（门禁队列满回退后的冷却重试）、`I06/I07`（idle 快路径被拒后回退 / PAUSED 清键）、`I08`（计划级暂停）、`I10`（autoReceipt 开关）、`I11–I14`（终态 run、已有 evidence、空验收、无绑定）、`I15`（exit 3→返工→新 key 再触发、maxAttempts=1）、`I17–I21`（执行中取消、act 抛错、store.load 抛错隔离、同拍两次、有 kick 时 info 日志）。其中 `I06/I07/I08/I10/I15/I18` 与 `R01/R06/R08` 已由实现方 `test/r85-receipt-watchdog-wiring.test.ts`（16 例，QA 独立复跑全绿）覆盖；`I11–I14、I17、I19、I20、I21` 仍**无独立黑盒用例**，仅纯函数层的对应跳过原因被 `r85Q-P3` 覆盖，真实接线在这些条件下不 kick 由实现方审查佐证（QA 列为次要项，未阻塞通过）。
3. **未独立变异的项**：未对「删 `autoReceiptInflight` 检查（设计 M5）」「PAUSED 拒绝清键（设计 M12）」「watcher 重建保留 `lastSweepAt`（I16 后半）」「sweep 不复用 summaries 再 list（perf 基线）」做独立变异注入，理由与证据见 `02-qa-report.md` §6.2。
4. **时延量级**：最坏延迟（运行中）= 静默 5 分钟 + 等下一个巡检点 5 分钟 + 1.5s tick + 门禁执行时间（约 10 分钟量级）；重启后首个 tick 立即巡检，已静默任务约 5 分钟 + 1.5s 内被处理。同一 key 的 watchdog 重试间隔 5 分钟，attempts 上限最终由既有 `applyReceipt` 转 `failed`。
5. **总开关**：`settings.autoReceipt = false` 关闭全部自动回执（含 watchdog）；未开启插件 / 未 enable 的会话不巡检（`bridge.enabled` 检查）。
6. **并行 run 不属本记录范围**：工作树里并行 r84（流程图布局）、g7（评审后重新召集）改动不在 r85 验收范围；`lib/` 由 g4 在含并行 r84 client 改动时构建，发版前由发布流程确认 `lib/` 与最终源码同批一致。回退 `src/host/index.ts` 时须按 hunk 处理，避免误伤并行改动。
7. **2 例全量 skip**：`R24_REAL_RUN`、`R65_REAL_RUN` 两个真机可选钩子缺省不跑，属既有基线。
8. **环境引擎 WARN 未消除**：pnpm 报 wanted Node `^24.22.3 || >=26.13.1`、current `v26.11.1`；全部门禁仍 exit 0，属既有环境提示。
9. **版本号跳号**：`0.3.9 → 0.3.11` 不是连续 patch，是给并行 r84 保留 `0.3.10` 位的协调结果；npm 无已发布 `0.3.10` 时不影响安装，但外部若按语义化版本号假设「连续」，以本说明为准。
