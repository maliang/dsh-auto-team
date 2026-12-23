# r91 门禁超时修复 — QA 验收报告（t3 独立门禁）

- 日期：2026-12-23（t8 修复后复验）
- 环境：Darwin 27.0.0 arm64 / Node v26.11.1 / pnpm 10.34.7
- QA 产物：`test/r91-gate-timeout-qa.test.ts`（13 条：12 条实测 + 1 条 todo；独立夹具，不 import 实现侧测试 helper；sha256 `702883b6c1ca53cbe1bc44890e76e0bff46eeeb29704afb19f0bd3b95fdc830b`）
- 被测写域（QA 未改动实现）：`src/host/bridge.ts`、`src/host/gate/gate.ts`、`src/host/gate/verdict.ts`、`src/host/team/{dispatch,watcher}.ts`、`src/shared/{types,run-scope}.ts`、`src/host/{config,index}.ts`、相关既有测试；t8 修复另含 `test/r91-gate-timeout.test.ts`。

## 结论：PASS（t8 修复后复验）

首轮 QA 判红的唯一缺陷 **QA-DEF-01**（已 done 任务改验收重跑门禁，超时被当失败 → `rework` + `attempts`+1、无超时提示）已由 t8 修复（`src/host/bridge.ts:3736-3907`，`updateAcceptance` done 重跑分支复用 `gateVerdictOf` 超时语义），并经 QA 独立复验与本报告全部验收命令复核通过。`pnpm typecheck`、QA 定向测试与全量 `pnpm test` 均退出码 0；QA 用例 ④ 由 FAIL 转 PASS。**QA-DEF-02**（updateAcceptance 仍在 run 锁内 await，同 run 动作被堵）按队长决定保留为 `todo` 跟踪（已知遗留，不计入本次 fail）。

## 1. 门禁命令与退出码（t8 修复后复验）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `pnpm typecheck` | **0** | 无类型错误 |
| `node --test test/r91-gate-timeout-qa.test.ts` | **0** | tests 13 / pass 12 / **fail 0** / skipped 0 / todo 1；耗时 4114.39ms |
| `pnpm test`（全量，收尾一次） | **0** | tests 2421 / pass 2418 / **fail 0** / skipped 2 / todo 1；耗时 74877.44ms |
| `node --test test/r91-gate-timeout.test.ts test/r91-gate-timeout-qa.test.ts`（t8 独立复验） | **0** | tests 20 / pass 19 / **fail 0** / todo 1；t8 新增 3 例全绿、QA ④ 已转绿、F2 仍 todo |
| `test -s docs/teamflow/2026-12-23-r91-gate-timeout/02-qa-report.md` | **0** | 报告非空 |

- 全量 2 条 skipped 为需真实数据钩子：`R24_REAL_RUN`（未设置真实 runs 目录）、`R65_REAL_RUN`（未设置真实 run）——非本次改动范围。
- 唯一 `todo` 为 QA-DEF-02 的已有 F2 用例（`test/r91-gate-timeout-qa.test.ts` ④ 残留），不计失败。
- 历史记录（首轮 t3 红，供追溯）：同一 QA 测试初跑 exit 1（tests 13 / pass 11 / fail 1 / todo 1），全量 `pnpm test` exit 1（tests 2418 / pass 2414 / fail 1 / skipped 2 / todo 1，唯一失败即 QA-DEF-01）。t8 修复后以上指标转绿。

## 2. AC → 可执行判定（每条都经「改回错误实现会红」检查，见 §3）

| 卡要求 | QA 用例（`test/r91-gate-timeout-qa.test.ts` 行号） | 判定（红/绿实测） |
|---|---|---|
| ① 超时(exitCode null+timeout) 不耗 attempts / 不长期停在 gate 或 running / 有可见提示 / 重试有界 | :205 `① 超时…不消耗 attempts`；:326 `① watcher 推进…用尽转人工` | **PASS**：假 exec 模拟耗时 500ms 后超时（夹具可控时钟）；首次门禁有效超时 1000ms（配置基数下限）、`status=running`、`attempts` 保持 2 不变、`gateTimeouts=1`、`gateRetryAt=now+30s`、`evidence.at=now`（结束时刻=开始+500）、captain→user 消息含【门禁超时】且说明不是断言失败；冷却期内重复回执不跑门禁（calls 仍 1）；冷却到期后第二次超时升级 2000ms、`gateTimeouts=2` → `failed` 且消息转人工、`attempts` 仍 2；下游 `t2` 全程 blocked。watcher `advanceStuckGates` 对带 timeout 证据的 gate 任务推进、幂等不重复写提示，用尽 failed |
| ① 边界：exitCode null 但**无** timeout 标记 → unknown | :303 `① 边界…unknown` | **PASS**：保持 `gate`、不计 `gateTimeouts`、`gateRetryAt` 不在、不耗 attempts、有「门禁结果未知」明确提示 |
| ② 真实非 0 仍 rework + 耗 attempts；达上限 failed | :384 `② 真实非 0…` | **PASS**：`exit 2` → `rework`、`attempts 0→1`、evidence.exitCode=2、无 timeout 标记、notice 含「退出码 2」「返工」；`attempts=2` 时 `exit 1` → `failed`、`attempts=3` |
| ③ 真进程树孙进程无残留 / runGate 在 timeout+≤1s 有界返回 / evidence.at=结束时刻 | :432 `③ 超时杀进程树…` | **PASS**：真实 shell 派生 node 孙进程（pid 写入 pidFile，超时前 450ms 内观测到存活且 ≠ 本进程）；`timeoutMs=600` 用例耗时约 627ms（断言 `elapsed <= timeoutMs+1000`）；`ok=false`、`timedOut=true`、`evidence.exitCode=null`、`timeout=true`、`evidence.at` 在结束后（不等于开始时刻且 ≥ 结束附近）；超时后孙进程已消失（`process.kill(pid,0)` 抛 ESRCH），日志仍落盘含输出 |
| ④ done 改验收重跑门禁**超时**路径 | :526 `④ 已 done 改验收重跑门禁超时…` | **PASS（t8 修复后）**：不再是 `rework`/`attempts=1`；实测保持 `status=done`、`attempts=0`、`gateTimeouts=1`、`gateRetryAt=now+30s`、`evidence.exitCode=null` 且 `timeout=true`、captain→user 幂等消息 `gate-timeout:<taskId>:<gateAt>` 含【门禁超时】/不消耗返工次数；冷却期内再改验收被 BAD_REQUEST 拒绝且不落新验收；冷却到期后再次确认改验收会用升级超时重跑门禁并收口；连续两次超时用尽 → `failed` + 记 endedAt + 转人工；真实非 0 仍 rework+attempts+1；暂停竞态旧结果按最新盘面丢弃（详见 §4 t8 复验及 `test/r91-gate-timeout.test.ts:458-589`） |
| ④ 暂停竞态/继续后新回执/重复回执幂等 | :612 `④ 不回归：暂停竞态…` | **PASS**：暂停期间旧门禁结果被丢弃（「丢弃」notice，不落盘覆盖）；继续后重新回执按新门禁通过；重复回执 `done` 不重跑门禁（通过退出码 0 notice、无新执行） |
| ④ 修订竞态旧结果不覆盖新验收 | :672 `④ 不回归：修订竞态…` | **PASS**：旧门禁结果被修订竞态丢弃；重新回执按新验收（exit 0）通过，旧失败证据不落盘 |
| ④ autoReceipt/silentFinish 不回归 | :893 `④ 不回归：autoReceipt…`；:968 `④ silentFinish 判定…` | **PASS**：真 `apply(ctx)` 假宿主（临时 HOME + 独立 store/route/member 事件）挂起 gateTimeouts=0 时成员 idle 自动代跑门禁并 `done`、`autoReceipt.exitCode=0`；`gateTimeouts>=2` 不自动代跑、10s 轮询期间消息含【门禁超时】/「已停止自动代跑门禁」/「人工」；silentFinish 纯判定不改既有边界 |
| ⑤ 悬挂/慢门禁不堵其它 run 动作与排队门禁（R9） | :989 `⑤ 悬挂门禁不堵其它 run…`；:1058 `⑤ 同一 run 的两条门禁仍 FIFO…` | **PASS**：A 门禁悬挂时，A 发送 message 和 B 的回执都在预算内返回（有界）；B 的排队门禁（第三条）能开始并结束，不被 A 阻塞；同一 run 两条门禁仍串行 FIFO（第一条释放前第二条不并发开跑）；单飞重复回执被拒且 A 消息不被覆盖 |
| ④ 同 run 的 action 不被 updateAcceptance 重跑门禁堵住 | :575 `④ 残留（todo）：…` | **TODO（QA-DEF-02，已知遗留）**：实测门禁等待 352ms 内同 run message 未返回（被堵）；标 `todo` 不使测试变红 |

（注：所有时间类断言均用夹具可控时钟或宽裕上限，不依赖真实等待顺序；③ 用宽裕的 timeout+1s 与 450ms pidFile 观测窗。）

## 3. 变异自检（⑥：≥3 个；均先红后按 sha256 还原）

原始哈希（sha256）：`src/host/gate/verdict.ts b9876c6cd07c90190bf656363bd5ce3caadbf095ad5f19f6f8c87351f100ceff`；`src/host/gate/gate.ts 670a058d7237ce7c29c565f0febb3283610698906c5eb4dd035e657db04ddff4`。备份在 `mktemp -d`，每次 `sha256sum -c` 校验还原 OK；临时目录跑完已删。三处变异修改的 `verdict.ts`/`gate.ts` 不在 t8 改动范围内（t8 只改 `bridge.ts` 与其测试），还原后哈希保持不变。

| 变异 | 改动（单行） | 运行 | 退出码 | 红检断言（改写回错误实现后变红） |
|---|---|---|---|---|
| M1 去掉「超时不消耗 attempts」 | `verdict.ts` 超时分支 `'retry'` → `'fail'` | `node --test --test-name-pattern='① 超时（exitCode' …` | **1** | `超时不是失败：应退回可重跑状态，不能判 rework/failed`（tests 1 / pass 0 / fail 1） |
| M2 去掉进程树清理 | `gate.ts` `process.kill(-pid,'SIGKILL')` → `child.kill('SIGKILL')` | `--test-name-pattern='③ 超时杀进程树' …` | **1** | `超时后孙进程 pid=81851 仍存活：进程树未被清理`（tests 1 / pass 0 / fail 1） |
| M3 重试无上限 | `verdict.ts` `gateTimeoutStreakExhausted` 恒 `false` | `--test-name-pattern='① 超时（exitCode|watcher 推进' …` | **1** | `连续超时达到上限后必须明确 failed 转人工收口` + `上限用尽必须明确 failed 转人工，不能继续停在 gate 无人推进`（tests 2 / pass 0 / fail 2） |

变异后均以备份 cp 还原并 `sha256sum -c` 通过；还原后重跑中绿用例未受影响。

## 4. 缺陷记录（症状 / 根因 / 复验命令）

### QA-DEF-01（首轮必改，已由 t8 修复并复验通过）：done 改验收重跑门禁遇超时被当失败 → rework、attempts+1、无超时提示
- **症状（首轮）**：任务已是 `done`（attempts=0），改验收为一条会超时的命令并确认后：`applyReceipt` 落盘 `status=rework`、`attempts=1`；evidence `exitCode=null`；调用方 notice 仅「门禁重跑未通过（退出码 null）：任务 t1 转返工」。用户期望（诊断 I1/I6）：超时不是成员失败 → `attempts` 不变（0）、任务回可重跑态而非返工，且出现【门禁超时】可见提示（并按门禁超时语义进入冷却/上限收口）。
- **根因（首轮）**：`src/host/bridge.ts:3743-3777`（`updateAcceptance` 的 done 分支）在锁内 `await enqueueGate(...)` 后，直接以二元的 `const passed = outcome.ok`（3762）选 `verdict = passed ? 'done' : 'rework'`（3767）并 `applyReceipt`。`runGate` 对超时返回 `ok:false, timedOut:true, evidence:{exitCode:null, timeout:true}`，因此超时落入 `rework` 分支并消耗 attempts；未复用 `receiptAfterGateLocked` 的 `gateVerdictOf` 超时判定（冷却/次数/转人工/超时提示消息），且未按 `priorGateTimeouts` 升级超时。
- **t8 修复**：`src/host/bridge.ts:3736-3907` 的 done 重跑路径改为按 `gateVerdictOf` 判定：超时（retry）→ 保持 `done`、`attempts` 不变、`gateTimeouts+1`、`gateRetryAt=at+30s`、evidence 带 `timeout:true`、写幂等 `gate-timeout:<taskId>:<gateAt>` 提示（首条提示含【门禁超时】/不是断言失败/不消耗返工次数/冷却后可再次重跑验收），不给「转返工」notice；冷却期内再次改验收被明确 `BAD_REQUEST` 拒绝且不落新验收；冷却到期后再次确认改验收会重跑门禁；连续超时达上限 → `failed` + 记 endedAt + 转人工；真实非 0 仍 `rework` + attempts+1；暂停/修订竞态按最新状态丢弃。按队长决定未透传 `deps.gate.exec`（不影响 QA 真 shell 用例）。
- **独立复验命令与结果（2026-12-23）**：
  - `pnpm typecheck && node --test test/r91-gate-timeout-qa.test.ts && test -s docs/teamflow/2026-12-23-r91-gate-timeout/02-qa-report.md` → **exit 0**；QA 13 tests / pass 12 / fail 0 / todo 1；④ 原红用例转绿。
  - `node --test test/r91-gate-timeout.test.ts test/r91-gate-timeout-qa.test.ts` → **exit 0**；20 tests / pass 19 / fail 0 / todo 1；t8 新增三例（done 重跑超时保持 done+冷却、冷却到期重跑通过、连续超时用尽 failed、暂停竞态丢弃）全绿。
  - `pnpm test` → **exit 0**；2421 tests / pass 2418 / fail 0 / skipped 2 / todo 1；74.88s。
  - 复验重点「保持 done + gateRetryAt 冷却到期后是否推进」：冷却期内显式 BAD_REQUEST（不落盘），冷却到期后再次确认 updateAcceptance 会真实重跑门禁并收口（t8 `test/r91-gate-timeout.test.ts:458-521` 及 `:523-557` 已实跑绿）。**设计边界**：done 路径超时后需用户再次提交改验收才会回到门禁（无后台自动重跑；与 receipt 超时后需重新回执同一冷却模式），有明确提示与拒绝原因，不是沉默卡住；该语义在 t8 pass 评审中已向队长明确。

### QA-DEF-02（已知遗留，todo 跟踪）：updateAcceptance 重跑门禁仍在 run 锁内 await
- **症状**：done 改验收重跑一条慢门禁期间，同 run 的无关 `message` 动作被堵（实测 352ms 才返回，期望 <350ms 预算内返回；本质是等待整个门禁结束）。
- **根因**：`src/host/bridge.ts:3145-3148` 非 receipt 动作整个 `executeActionUnlocked` 包在 `withRunLockOf(...)` 内；`case updateAcceptance` 的 done 分支在锁内 `await enqueueGate(...)`。
- **复验命令**：`node --test --test-name-pattern='④ 残留（todo）' test/r91-gate-timeout-qa.test.ts`（当前记 `todo`；去掉 `{ todo }` 后应红）。
- **状态**：t7 卡已声明只把 receipt 移出 run 锁，updateAcceptance 属后续项；t8 按队长决定不修。本报告按已知残留列为 todo，不与 QA-DEF-01 混算。

## 5. 未验证项 / 环境限制

- **Windows 进程树清理分支**（`taskkill /pid <pid> /T /F` 回退）：本机为 macOS，未实跑；仅 POSIX 进程组（`process.kill(-pid,'SIGKILL')`）有真孙进程证明。建议 Windows CI 或人工真机补跑 ③。
- **真宿主 GUI / 真多成员联调**：④ 的 autoReceipt/silentFinish 用 `apply(ctx)` + 假宿主事件/路由夹具验证（真实临时 HOME、真实 RunsStore、真实 dispatcher）；`r91` 功能在真实桌面 GUI 的端到端点击未在本卡范围/本机复跑。
- **`pnpm build` / 双产物验收**（`node --input-type=module -e "await import(...)"`、`npm pack --dry-run`）：t3 验收命令未要求，未执行；`lib/` 如今是否已重建不在本报告证据内。
- **可选真机钩子**：全量 2 条 skip（`R24_REAL_RUN`、`R65_REAL_RUN`）无真实车现场数据，未验证。
- **CI 时序敏感性**：QA ⑤ 与 F2 todo 使用了墙钟阈值（<350ms 预算）；在重负载 CI 上边界断言可能抖动，缓解为 R9 相关断言已用宽松窗口。已知边界，不作独立缺陷。
- **设计边界（接受偏差，非缺陷）**：done 改验收超时保持 done + gateRetryAt，需用户在冷却到期后重新提交改验收（再次两段确认）才重跑；无后台自动重跑。依据队长决定的 t8 设计，且冷却期有明确拒绝提示、超时有幂等【门禁超时】消息，不会静默；t8 新增测试证明了冷却到期后重跑路径可用。
- **清理**：所有门禁测试子进程随用例结束被清理（③ 超时后孙进程 ESRCH；变异 M2 故意残留的孙进程由同用例 finally 杀掉）；复验后 `ps` 检查无 `auto-team-r91`/`spawn-tree`/`setTimeout(() => {}, 5000)` 残留；无新开端口；`mktemp` 变异备份目录已删。复验日志保存在 `/tmp/r91-t3-typecheck.log`、`/tmp/r91-t3-qa.log`、`/tmp/r91-full-rerun.log`（不入库）。
