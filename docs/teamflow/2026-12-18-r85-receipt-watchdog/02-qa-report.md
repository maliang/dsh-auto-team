# R85 五分钟回执巡检 — QA 独立验收报告（g4）

- 结论：**PASS**（2026-12-18，QA 独立验收）
- 验收人：QA 评审（g4 任务，非 r85 实现作者）
- 设计依据：`01-design.md`（§3 契约 / §4 接线 / §13 测试矩阵 / §14 变异清单 / §15 实现拆分）
- 被测实现（验收时）：`src/host/team/receipt-watchdog.ts` sha256 `814d4cdf293b7e8f4b5c65cd6f1c2285f69fabf89ad229ad93a502bf21cc332d`、`src/host/index.ts` sha256 `b7206fd11b28f50ec239de5cfee25deac0be913148595a74e0f02a33f3acd868`、`src/host/team/watcher.ts` sha256 `e402bcada48df959ef08a824f829742b516fa810a01aea405b9659de09a4e32b`（无 diff，符合设计）
- 独立验收夹具：`test/r85-receipt-watchdog-qa.test.ts`（589 行，sha256 `17ca5b50f97be0b5db5e51f8fd812665290e246c56bf1ba82188c7109c7c2877`）
  - 自有 session/run/member 名（`r85q-session` / `r85q-run` / `r85q-m1`）、自有注入时钟原点 `T0 = 1_850_000_000_000`、自建假宿主与门禁计数脚本；
  - 只 import 产品模块，**不** import `test/r85-receipt-watchdog.test.ts` 或 `test/r85-receipt-watchdog-wiring.test.ts`（夹具独立）；
  - 11 例：`r85Q-P1`–`P5`（纯函数）+ `r85Q-I1`–`I6`（真实 `apply()` + 假宿主 + 临时 HOME 真 RunsStore + 真实子进程门禁）。

> 一页结论：独立夹具 11/11 全绿；6 个变异注入全部判红并按 sha256 还原；`pnpm typecheck` / `pnpm test`（2190 例，0 失败）/ `pnpm build` / 双产物 import / `npm pack --dry-run` 退出码全 0。未验证项见 §6。

## 1. 验收判定（任务卡门禁）与退出码

| 命令 | 退出码 | 结果 |
|---|---|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 无输出（仅 pnpm engine WARN，见 §6） |
| `node --test test/r85-receipt-watchdog-qa.test.ts > /tmp/r85-g4-qa.log 2>&1` | 0 | `tests 11 / suites 0 / pass 11 / fail 0 / cancelled 0 / skipped 0 / todo 0`，`duration_ms 25559.07` |
| `pnpm test > /tmp/r85-g4-full.log 2>&1` | 0 | `tests 2190 / suites 0 / pass 2188 / fail 0 / cancelled 0 / skipped 2 / todo 0`，`duration_ms 79698.45`（日志尾 `FULL_RC=0`） |
| `pnpm build` | 0 | `lib/index.js 831.11 kB`（gzip 272.55 kB）、`lib/client.js 702.69 kB`（gzip 179.89 kB），两产物 `Build complete` |
| `node --input-type=module -e "await import('./lib/index.js')"` | 0 | 无输出无异常 |
| `node --input-type=module -e "await import('./lib/client.js')"` | 0 | 无输出无异常 |
| `npm pack --dry-run` | 0 | `total files: 9`；含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml`、`package.json`、`locale/*`；`dsh-auto-team-0.3.9.tgz` |

复核引用的实现方分项门禁（QA 独立复跑）：

| 文件（实现方） | 复跑命令 | 结果 |
|---|---|---|
| `test/r85-receipt-watchdog-wiring.test.ts`（g3，16 例） | `node --test test/r85-receipt-watchdog-wiring.test.ts` | exit 0，tests 16 / pass 16 / fail 0，duration_ms 67993.3 |
| `test/perf-audit-r70.test.ts`（g6，8 例） | `node --test test/perf-audit-r70.test.ts` | exit 0，tests 8 / pass 8 / fail 0，duration_ms 1881.5 |
| `test/r85-receipt-watchdog.test.ts`（g2，13 例） | 评审阶段复跑 | exit 0，tests 13 / pass 13 / fail 0 |

整份全量门禁只跑一次；无失败重跑。验收时用例数为 2190（= g3 时 2164 + 并行 r84 新增 + 本 QA 11 例），不是 2164 基线快照。

## 2. AC 映射（任务卡每条要求 → 用例 → 判定依据）

任务卡要求（g4）逐条映射；括号内为等价的设计 §13.1 / §13.2 编号。

| 要求 | QA 用例 | 断言要点（期望 | 实际） | 改回错误实现会红？ |
|---|---|---|---|---|
| 5 分钟周期，基于注入时钟与上次巡检时刻（§13.1 P01/P11、§13.2 I03） | `r85Q-P1`、`r85Q-I3` | `due(undefined)=true`；`due(t0, t0+300000-1)=false`；`due(t0, t0+300000)=true`；`due(t0, t0-1)=true`；四常量=300000。集成：首拍建立 lastSweepAt 且任务活跃无候选；改为卡死后隔 4 分钟等 2 拍门禁计数=0、仍 running；再推 1 分钟+1s 后门禁恰 1 次、任务 done、autoReceipt.exitCode=0 | 会红（M1 实测） |
| 卡住识别：running 且无 evidence；最后活动 ≥5 分钟（六时间戳取最大：progress/silentFinish/startedAt/spawnedAt/revisedAt/lastResumeAt）（§13.1 P02/P04–P07、§13.2 I01/I02） | `r85Q-P2`、`r85Q-I1`、`r85Q-I2` | 纯：六值相等、now-last=300000-1 → `{candidate:false, reason:'ACTIVE', lastActivityAt:max}`；=300000 → candidate；六个字段分别单独最新（距今 5 秒）→ 全部 ACTIVE 且 lastActivityAt 精确等于该字段；全缺省 → lastActivityAt 0、candidate；now<max → ACTIVE。集成：无 silentFinish/无 evidence 的 running 任务首拍后 done，evidence.exitCode=0、autoReceipt.exitCode=0、attempts 不增、captain→user 含「宿主代跑门禁：exit 0 → 已通过」；progress.at=now 的活跃任务 2 拍门禁计数 0、保持 running，推 6 分钟后才触发 1 次→done | 会红（M2、M5 实测） |
| 暂停 / 计划暂停 / 已暂停任务跳过（§13.1 P03/P10、§13.2 I08/I09） | `r85Q-P3`、`r85Q-I5` | 纯：NOT_ENABLED、PLAN_PAUSED、TASK_PAUSED、13 种非 running 状态（pending/blocked/ready/paused/gate/review/done/rework/failed/interrupted/waiting/cancelled/skipped）→ NOT_RUNNING、HAS_EVIDENCE、NO_ACCEPTANCE、NO_BINDING 各自返回对应 reason 且 candidate=false；多条件同时满足按固定优先级 `NOT_ENABLED > PLAN_PAUSED > TASK_PAUSED > NOT_RUNNING > HAS_EVIDENCE > NO_ACCEPTANCE > NO_BINDING > ACTIVE`；其余满足但活跃 → ACTIVE。集成：taskPauses[t1] 存在，等 1 拍门禁=0、silentFinish 未写、warnings 不含 回执|巡检|门禁|BAD_REQUEST；移除暂停后 4 分钟仍 0，满 5 分钟后门禁恰 1 次→done | 会红（M3 实测）；PLAN_PAUSED 分支未做变异（纯函数断言覆盖） |
| 每任务幂等键 + 冷却 + in-flight（§13.1 P08/P09/P12、§13.2 I04/I05） | `r85Q-P4`、`r85Q-P5`、`r85Q-I4`、`r85Q-I6` | 纯：throttle `undefined→false`、`t0+300000-1→true`、`t0+300000→false`、回拨→true；cooldown `undefined→true`、`-1ms→false`、`=300000→true`、回拨→false；幂等键 `runId|taskId|attempts|revisedAt|calls` 同输入恒定且等于 `r85q-run|t1|0|111|1`，attempts/revisedAt/calls(2、0)/runId 任一变化换新键。集成：慢门禁（等待放行文件）在飞时 status=gate，时钟推 5 分钟再等 1 拍门禁计数仍 1，放行后 done、全程恰 1 次；done 后推 6 分钟再等 1 拍不重跑 | 会红（M4、M6 实测）；in-flight 的独立变异见 §6 |
| 重新触发回执走既有 `bridge.act('receipt')`（不直接调门禁；幂等键/在飞/失败回落复用 autoReceipt） | `r85Q-I1`（真实 tick → 真实门禁子进程）、`r85Q-I5`/`I6`（重触发） | 无 silentFinish 的 running 卡死任务由真实 watcher tick 触发门禁一次并产出真实 evidence exit 0；done 后不再重跑 | 会红（观察真实门禁计数与 evidence） |
| 纯逻辑模块：零 IO、零宿主 API、只返回候选与动作（契约 §3） | 结构性 grep（§3） | `src/host/team/receipt-watchdog.ts` 唯一 import 是 `import type { TaskStatus } from '../../shared/types.ts'`；无 `node:` / `Date.now` / `setInterval` / `setTimeout` / `fetch(` / `process.` / `ctx.` 命中 | 结构不变量 |
| 不新增定时器；`watcher.ts` 不动（设计 §2/§15、AC-20） | grep + `git diff --numstat` | `src/host` 下 `setInterval` 仅 `watcher.ts:668`（声明）与 `:878`（调用）各 1 处；`git diff --numstat HEAD -- src/host/team/watcher.ts` 为空；全量含 `host-contract.test.ts` 绿 | 结构不变量 |
| 重启回归（设计 §4.1/§8/§16：账本在 apply 闭包内，watcher 重建不丢，重启清零可接受） | `r85Q-I6` | 实例 1 巡检 done 后 close；盘上把任务复位为卡死 running（清 evidence/autoReceipt/silentFinish、startedAt 回到 T0-6min）、**不重新 enable**；新 `apply()` 实例首拍立即巡检 → 门禁计数 1→2、任务 done、autoReceipt.exitCode=0；之后推 6 分钟等 1 拍计数仍 2 | 会红（M5 同理：阈值失效即误触发） |
| 实现方测试与回归（g2 纯函数 P01–P12 / g3 接线 16 例 / r45 / r70 / host-contract） | 全量 `pnpm test` 一次 + QA 定向复跑 g3/perf | 全量 2190 例 0 失败；g3 16/16；perf-audit-r70 8/8（含 P0-2 终态 run 每拍 3 次 load、全局 list 恰 3 次） | 回归覆盖 |

设计 §13.1 纯函数对照：`P01↔r85Q-P1`、`P02/P04/P05/P06/P07↔r85Q-P2`、`P03/P10↔r85Q-P3`、`P08/P09↔r85Q-P4`、`P11↔r85Q-P1`（四常量）、`P12↔r85Q-P5`（并额外断言精确键值）。

## 3. 纯模块零 IO / 无新增定时器（结构证据）

```
$ grep -nE "^(import|export) |node:|Date\.now|setInterval|setTimeout|fetch\(|process\.|ctx\." src/host/team/receipt-watchdog.ts | head -12
12:import type { TaskStatus } from '../../shared/types.ts'
15:export const RECEIPT_WATCHDOG_PERIOD_MS = 5 * 60 * 1000
...（其余全为 export const/interface/type/function，无运行时 IO/宿主/时钟引用）

$ grep -rn "setInterval" src/host --include='*.ts' | head -10
src/host/team/watcher.ts:65:   * 挂在**既有的 1500ms tick** 上，不新增 `setInterval`（AC-20：定时器仍只有本文件一处）；
src/host/team/watcher.ts:668:  let timer: ReturnType<typeof setInterval> | null = null
src/host/team/watcher.ts:878:      timer = setInterval(() => {

$ git diff --numstat HEAD -- src/host/team/watcher.ts
（空输出 —— watcher.ts 相对 HEAD 无改动）
```

## 4. 变异自检（用户要求 ≥3；实际 6 个，全部判红并按 sha256 还原）

做法：备份到 `/tmp/r85q-mut/<M>.bak` → `shasum -a 256` 记录 before → 注入错误实现 → 记录 mutated 哈希 → `node --test --test-name-pattern='<应判红用例>' test/r85-receipt-watchdog-qa.test.ts` → 还原备份 → 复核 after 与 before 完全一致。脚本 `/tmp/r85q-mut/run.sh`（仓库外，不提交）。

| # | 注入的错误实现（位置） | 应判红定向用例 | 退出码 | 实际判红 | sha256 前后一致（before=after） |
|---|---|---|---|---|---|
| M1 | `receipt-watchdog.ts:75` `return now - lastSweepAt >= periodMs` → `return true`（周期闸恒真，去掉 5 分钟节流） | `r85Q-P1` | 1 | ✖ `r85Q-P1 周期闸…` | 一致：`814d4cdf293b…332d`（mutated `0fd763cd77d7…`） |
| M2 | `receipt-watchdog.ts:114` `< quietMs` → `<= quietMs`（静默边界提前 1ms 判卡住） | `r85Q-P2` | 1 | ✖ `r85Q-P2 卡住识别…`（「静默差 1ms 不满 5 分钟不得候选」） | 一致：`814d4cdf293b…332d`（mutated `b9efd5e2dc0f…`） |
| M3 | 删除 `receipt-watchdog.ts:109` `if (facts.taskPaused) return skip('TASK_PAUSED')`（暂停任务不再跳过） | `r85Q-P3` | 1 | ✖ `r85Q-P3 跳过原因…` | 一致：`814d4cdf293b…332d`（mutated `e0d29971d4c7…`） |
| M4 | `receipt-watchdog.ts:137` `return now - attemptAt >= ms` → `return true`（同 key 冷却永不拦截） | `r85Q-P4` | 1 | ✖ `r85Q-P4 每任务节流与同 key 冷却…` | 一致：`814d4cdf293b…332d`（mutated `89da9851e436…`） |
| M5 | 删除 `receipt-watchdog.ts:114` 整行 ACTIVE 静默阈值（活跃任务也被判为候选） | `r85Q-I2`（集成，真实 tick） | 1 | ✖ `r85Q-I2 卡住识别不误伤…`（3.4s 内红） | 一致：`814d4cdf293b…332d`（mutated `1e8f62dcd010…`） |
| M6 | `auto-receipt.ts:63` 幂等键模板去掉 `\|${input.calls ?? 0}`（成员新推进不再换新键） | `r85Q-P5` | 1 | ✖ `r85Q-P5 幂等键…` | 一致：`bc26f1a4065a…6220`（mutated `abd1d1ef1d33…`） |

说明：M1–M4、M6 用 `--test-name-pattern` 只跑目标纯函数用例（毫秒级）；M5 跑一条集成用例（3.4s）。全部还原后 `git diff` 相对变异前无新增改动；两个被变异文件的 before/after 完整 sha256 分别等于 §0 所列 `814d4cdf…332d` 与 `bc26f1a4065a…6220`。

自查记录：QA 夹具首跑 1 例红（`r85Q-P2`，原因是 QA 自己把 `maxAt` 误写成 `old+60000` 而六个夹具值都等于 `old`），修正夹具后 11/11 绿——属 QA 夹具自身缺陷，不是产品缺陷；已修正无残留。

## 5. 缺陷

无产品缺陷。验收过程中未发现需要打回的实现问题。

## 6. 未验证项 / 环境限制 / 残余风险

1. **未独立黑盒覆盖的集成矩阵项**：QA 文件未独立构造 §13.2 的 I04（门禁队列满回退后的冷却重试）、I06/I07（idle 快路径被拒后回退/PAUSED 清键）、I08（计划级暂停）、I10（autoReceipt 开关）、I11–I14（终态 run、已有 evidence、空验收、无绑定）、I15（exit 3→返工→新 key 再触发、maxAttempts=1），I17–I21（执行中取消、act 抛错、store.load 抛错隔离、同拍两次、有 kick 时 info 日志）。
   - 已由实现方 `test/r85-receipt-watchdog-wiring.test.ts`（16 例，QA 独立复跑全绿并评审）覆盖的：I06、I07、I08、I10、I15、I18、R01（不新增 setInterval/挂既有 tick/复用 scan 的 run 列表）、R06（团队暂停/任务暂停/已有证据/空验收）、R08（与既有 silentFinish 兜底同拍共存，门禁只跑一次）；
   - 仍**既无独立用例也无「不可黑盒构造，改测 X」降级说明**的：I11–I14、I17、I19、I20、I21（g3 评审已作为次要项提出，未阻塞通过）。纯函数层面对应跳过原因（NOT_RUNNING 13 态、HAS_EVIDENCE、NO_ACCEPTANCE、NO_BINDING、PLAN_PAUSED）由 `r85Q-P3` 覆盖，但「真实接线是否在这些条件下不 kick」未由 QA 独立黑盒断言。
2. **变异未覆盖项**：未对「删 `autoReceiptInflight` 检查（设计 M5）」「PAUSED 拒绝清键（设计 M12）」「watcher 重建保留 `lastSweepAt`（I16 后半）」「sweep 不复用 summaries 再 list（perf 基线）」做独立变异注入。理由：前两者的独立判红需要实现方 `r85-I05`/`r85-I07`/`r85-R08` 的时钟推进与快路径夹具（QA 的 `r85Q-I4` 只推进到下一拍，在 `lastSweepAt` 周期闸下未必能单独判红 inflight 删除）；后两者由实现方 `r85-I16` 与 `perf-audit-r70` 锁定、QA 复跑全绿。此处如实列为「仅代码审查 + 实现方测试佐证，未独立变异」。
3. **真机未验证**：未启动真实宿主（Electron/dsh profile/真实成员 Agent）；全部为假宿主 + 临时 HOME 真 RunsStore + 真实子进程门禁的注入时钟测试。真实宿主 1500ms 事件循环抖动、真实成员 idle 事件、真实 `bridge.act('receipt')` 的 HTTP 路径耗时、跨真实进程重启后的 watcher 首拍未验证；本设计未新增 UI/设置项，无需真机界面验证。
4. **并发环境说明**：验收时工作树同时包含并行进行中的 r84 client 改动（`src/client/viewmodel.ts`、`FlowCanvas.tsx`、`styles.ts` 及 18 个 flow 测试迁移）与并行新增测试；全量 `pnpm test` 为 2190 例（2188 通过 / 0 失败 / 2 skip），不是 2164。r85 定向用例（QA 11、g3 16、perf 8）均独立通过。
5. **构建副作用**：`pnpm build` 重新生成了入库产物 `lib/index.js`（831.11 kB）与 `lib/client.js`（702.69 kB，因工作树含未提交的 r84 client 改动，构建产物包含该并行改动）——提交/发版前需由发版任务确认 `lib/` 与最终源码同批一致；本 QA 任务未改 `src/**`、未手工改 `lib/**`。
6. **环境提示**：pnpm 输出 `WARN Unsupported engine: wanted: {"node":"^24.22.3 || >=26.13.1"} (current: v26.11.1)`，非阻塞（typecheck/test/build/pack 均 exit 0）。
7. **清理**：测试内 watcher 定时器均在 `finally` 的 `h.close()` 释放，`Date.now` 在 finally 还原；无监听端口；临时目录 `auto-team-r85q-*` 由用例 finally `rmSync`；日志在 `/tmp/r85-g4-*.log`、变异备份在 `/tmp/r85q-mut/`（均在仓库外）。

## 7. 产物清单（本 QA 任务新增）

- `test/r85-receipt-watchdog-qa.test.ts`（新增，11 例，589 行）
- `docs/teamflow/2026-12-18-r85-receipt-watchdog/02-qa-report.md`（本报告）

未修改任何 `src/**` 产品代码、未修改任何既有测试、未修改 `lib/**`（`lib/` 的变化仅来自 `pnpm build`）。
