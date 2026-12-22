# r90-t3 独立 QA 报告：门禁悬空自愈 / 派发停摆修复

- 任务：r90-t3（独立 QA，验证 r90-t2 修复）
- 工作目录：`/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`
- 被测基线：t2 交付后的工作树（`git HEAD = 532b5f8`；改动为未提交工作树，见 §2）
- 独立测试：`test/r90-gate-stuck-qa.test.ts`（t3 新增，独立夹具，不复用 t2 的 `test/r90-gate-stuck.test.ts`）
- 日期：2026-12-22

## 1. 结论

**通过（PASS）**：独立 QA 套件 14/14 绿，`pnpm typecheck` 退出码 0，全量 `pnpm test` 2385 例（2383 通过 / 0 失败 / 2 例既有 skip）退出码 0；3 个定向变异全部成功判红并按 sha256 还原，还原后复跑 14/14 绿。

- 未发现必须打回的缺陷（实现缺陷：无）。
- 观察项 2 条（非阻塞，见 §6），未验证项 5 条（见 §5）。
- AC①–⑦ 均至少一条可执行断言覆盖；变异证明「去掉自愈调用 / 回退 CAS / 破坏锁释放」会让对应用例变红。

## 2. 被测改动与修复点

`git status --short` 在 t3 交付前显示（t3 只新增 `test/r90-gate-stuck-qa.test.ts` 与本报告，不改被测源码）：

```
 M src/host/bridge.ts
 M src/host/index.ts
 M src/host/store.ts
 M src/host/team/dispatch.ts
 M src/host/team/watcher.ts
 M src/shared/types.ts
 M test/r66-stuck-gate-e2e.test.ts
 M test/r66-stuck-gate.test.ts
?? docs/teamflow/2026-12-22-r90-gate-stuck-fix/
?? test/r90-gate-stuck-qa.test.ts
?? test/r90-gate-stuck.test.ts
```

`git diff --stat`（不含未跟踪的新文件）：8 files changed, 262 insertions(+), 70 deletions(-)。

与 `01-diagnosis.md` §5 修复落点的对应（行号为当前工作树）：

| 诊断编号 | 落点（当前行号） | 修复内容 |
|---|---|---|
| F1 | `src/host/store.ts:866` | 锁内 `save` 遇 `expected !== base` 不再 `base = revOf(...)` 静默重基，改为抛 `StaleWriteError`；迟到旧快照不再整份覆盖盘上终态/外部消息 |
| F2 | `src/host/bridge.ts:3449-3451`；`src/shared/types.ts:135-146`；`src/host/team/dispatch.ts:1456+`；`src/host/bridge.ts:2633+` | 进入 gate 记录 `gateAttemptAt` / `gatePrevStatus`；`applyReceipt` 收口后清除；门禁失败回退时清理标记 |
| F3 | `src/host/team/watcher.ts:637` `advanceStuckGates` | 只认本次 attempt 的证据（旧证据不当通过）；无本次证据且超宽限期（`gateTimeoutMs + 30_000`）的残留 gate 退回 `gatePrevStatus`（旧 run 按 `plannedAt` 判龄后端）；幂等键已在账本但任务仍停 gate 时必须真的推进；`paused`/`revisedAt` 晚于证据不误收；`reviewPolicy='code'` 且写域含 `src` 走 review |
| F4 | `src/host/team/watcher.ts:106-134, 766, 801, 826, 988, 994` | 新增 `withAwaitTimeout` / `guardAwait`；`onDispatchTick`、`onPoll`、锁等待、成员名单等 await 有上限；`tick` 的 `finally { busy = false }` 保证单次 await 悬挂/抛错不吞掉后续 tick；自愈后补推派发 |
| F5 | `src/host/index.ts:980, 988, 999` | `onDispatchTick` 内 `autoDispatcher.tick` / `scanAwaitingReceipts` / `sweepStuckReceipts` 各自包 `withAwaitTimeout(WATCHER_AWAIT_TIMEOUT_MS=10_000)`，超时/抛错只跳过依赖步骤，不永久占住 watcher |
| F6 | `src/host/bridge.ts:3562+` | 终态先落盘，再做 `deliverPeerHandoffs` 的实发 await（慢 `sendMessage` 不阻塞 done 落盘） |

迁移的既有断言：`test/r66-stuck-gate-e2e.test.ts`、`test/r66-stuck-gate.test.ts`；全量 `pnpm test` 下均通过（没有放宽 9 条规则 / ≤2600 等无关不变量；t3 未改任何既有测试或源码）。

## 3. 命令与结果

| # | 命令 | 退出码 | 结果 |
|---|---|---|---|
| 1 | `pnpm typecheck` | 0 | `tsc --noEmit` 无报错 |
| 2 | `node --test test/r90-gate-stuck-qa.test.ts`（修复后基线） | 0 | tests 14 / pass 14 / fail 0 / cancelled 0 / skipped 0 |
| 3 | `pnpm test`（全量，收尾一次） | 0 | tests 2385 / pass 2383 / fail 0 / skipped 2（既有 2 例 skip，未新增） / duration 80350ms |
| 4 | 3 个变异 + 还原复跑（§4） | 每个变异 1，还原后 0 | M1 fail 11、M2 fail 1、M3 fail 1；还原后 14/14 通过 |
| 5 | 验收判定 `pnpm typecheck && node --test test/r90-gate-stuck-qa.test.ts && test -s docs/teamflow/2026-12-22-r90-gate-stuck-fix/02-qa-report.md` | 0（见 §7） | 三项全过 |

说明：
- 命令 1、2、4 在 `test/` 未含本报告时执行；命令 2/4 的 14 例清单见 §3.1。
- 基线 sha256（变异前、还原后一致）：
  - `src/host/team/watcher.ts` = `dc2d5f7574ab9bbec88a4a1cf981fe81b7f46453ccab2a284fbc5fbf7545d4bc`
  - `src/host/store.ts` = `0297b7e91971296b596e963f9c6c79a726de360ae17441bd3ceaba7ccd463ee1`
- 新测试文件对当前工作树（未修代码）的先红证明属于 t2 的 `requireRedProof`，已由 t2 回执门禁核验（本报告不复跑 t2 的先红）；t3 自己用「3 个定向变异 + sha256 还原」证明断言有效。

### 3.1 独立 QA 套件用例与 AC 映射（`test/r90-gate-stuck-qa.test.ts`）

夹具：`QA_NOW=1_850_000_000_000`、独立 runId/sessionId、`STUCK_MARK='【门禁悬空】'`、`QA_MEMBERS`、真 `RunsStore`（临时目录）+ 真 `createMemberWatcher` / `createBridge`；`qaWatcher` 默认 `awaitTimeoutMs=200`、`stallMs=600_000`、`now` 固定；锁测试用 `withAwaitTimeout` 给上限，所有外部依赖（`onPoll`/`onDispatchTick`/`sendMessage`/`listMembers`）都是显式桩。

| AC | 用例（全部通过） | 断言要点 |
|---|---|---|
| ① | QA① watcher tick：gate+本次 exit0 → 自愈 done、解锁下游并补推派发；重放零写盘 | tick 返回 1；t1 `done`/review、t2 由 `blocked` 解锁、`dispatchCalls` = 2（开头一次 + 自愈后补推一次）且补推时看到 done/pending；清掉 `gateAttemptAt`/`gatePrevStatus`；只写 1 条 `messageId === stuckGateKeyOf(task)` 的 STUCK 消息；第二拍返回 0 且临时目录字节不变 |
| ① | QA① onDispatchTick 先抛错：自愈照常落盘、下游解锁，下一拍派发恢复后不再重复写 | 首拍 `onDispatchTick` 抛错后 tick 仍返回 1、t1 done、下游解锁、calls=2；第二拍恢复后返回 0、calls=3（含首拍失败那次），零重复写 |
| ② | QA② exit 非 0 → rework（attempts+1 带回证据）；达到 maxAttempts → failed | `attempts=0` → `rework` `attempts=1` 带失败证据；`attempts=2, maxAttempts=3` → `failed` `attempts=3`；两类各写含 `rework`/`failed` 的 STUCK 消息 |
| ③ | QA③ onPoll 首拍永不 resolve：tick 在等待上限内收口并释放 busy，下一拍恢复后仍能自愈+派发 | 首拍在等待上限内返回 0 且发出含「超时」的 warn；把进度改回 gate+evidence 后第二拍返回 1、t1 done、`onDispatchTick` 再次被调用 → busy 已释放 |
| ③ | QA③ tick 开头派发反复抛错也不恒 busy：每拍都返回、自愈照常落盘 | `onDispatchTick` 每拍都抛；首拍仍返回 1 且 done，第二拍返回 0、自愈照常落盘 |
| ③ | QA③ run 锁被长期占住：tick 在等待上限内返回 0（不永久 busy），锁释放后仍能自愈 | 用真 `store.withRunLock` 持锁；tick 在等待上限内返回 0；释放后轮询直至第二拍返回 1 → t1 done、下游解锁 |
| ③ | QA③ 锁释放：锁内回调抛错后，下一把 withRunLock 必须立刻拿到锁（不泄漏/不死锁） | 第一次锁回调抛 `boom` 被捕获为 `rejected`；第二次锁在 500ms 内拿到并返回 `after-error-ok` |
| ④ | QA④ 幂等键已在账本但任务仍停在 gate：必须推进且不重复写消息 | 已存在 `messageId === stuckGateKeyOf` 的旧 STUCK 消息（exit0 证据）→ tick 1、t1 done；同键消息仍只有 1 条、STUCK 消息仍只有 1 条；第二拍 0、字节不变 |
| ④ | QA④ 暂停（计划级 / 任务级）不误收尾；未暂停的兄弟任务照常自愈 | `state.pause` 存在 / `plan.status='paused'` → tick 0、保持 gate、字节不变；`taskPauses['qa-p2']` 存在 → p2 保持 gate，兄弟 p3 自愈 done、tick 1 |
| ④ | QA④ 用户修订边界：revisedAt 晚于证据 → 不按旧证据收尾；revisedAt 早于证据 → 正常收尾；已 done 不动 | 晚于：保持 gate 且不写消息；早于：done；已 done：tick 0 且字节不变 |
| ④ | QA④ reviewPolicy=code：写域含 src 的自愈为 review（by gate）、仅 docs 的为 done，review 不解除下游阻塞 | src 写域 → `review`（verdict `pass`、reasons 含「门禁通过」、downstream 仍 blocked）；docs 写域 → `done`；`dispatchCalls=2`、tick=2 |
| ⑤（诊断 §6 边界） | QA⑤ 残留 gate：无本次证据超宽限期退回原状态（不判 done）；旧证据不当代次证据；宽限期内不动 | `gateTimeoutMs=10_000`（宽限 40s）：qa-expired（旧证据、超期）→ 退回 `gatePrevStatus='running'` 并清两标记；qa-oldev（旧证据 `at < gateAttemptAt`，即使 exit0 也不判 done）；qa-grace（在途、宽限内）保持 gate；qa-old-run 无 `gateAttemptAt`（mqz t6 形态）按 `plannedAt` 判龄 → `pending`；tick=3、3 条 STUCK 文案含「无本次门禁证据」且无「自动收尾为 done」；第二拍 0、字节与消息数不变 |
| ⑥（诊断 F1） | QA⑥ 锁内 save(陈旧快照) 必须抛 StaleWriteError，且盘上终态/外部消息不被覆盖 | 锁内读到旧快照后外部写入消息与 done 终态；`store.save(stale)` 在锁内抛 `StaleWriteError`；盘上 done 与外部消息保留 |
| ⑦（诊断 F6） | QA⑦ bridge 回执：慢 sendMessage 不挡 done 落盘，下游被解锁 | 真 bridge + 永不 resolve 的 `sendMessage`；`bridge.act(..., {type:'receipt', taskId:'qa-a'}, QA_RUN)`；盘上 t1 立即 `done` + evidence exit0、清 `gateAttemptAt`/`gatePrevStatus`、`sendCalls=1`、t2 由 blocked 解锁；不等 sendMessage 返回 |

`node --test test/r90-gate-stuck-qa.test.ts` 摘要（修复后基线）：

```
ℹ tests 14
ℹ pass 14
ℹ fail 0
```

## 4. 变异自检（≥3，全部判红后按 sha256 还原）

方法：备份 `src/host/team/watcher.ts`、`src/host/store.ts` 到 `/tmp/r90qa-mutation/` → 对源码做精确字符串替换（锚点计数必须为 1）→ 跑 `node --test test/r90-gate-stuck-qa.test.ts` → `cp` 备份还原 → `shasum -a 256` 与基线核对 → 全部还原后复跑绿灯。变异脚本 `/tmp/r90qa-apply.mjs`、`/tmp/r90qa-mutate.sh`，日志 `/tmp/r90qa-mutation/M{1,2,3}.log`（临时文件，交付前已清理）。

| 变异 | 改法 | 变异后 sha256 | 套件退出码 | 统计 | 判红用例（示例） |
|---|---|---|---|---|---|
| M1 去掉自愈调用 | `src/host/team/watcher.ts:648` 循环内插 `if (task.id !== '__never__') continue`，使 `advanceStuckGates` 对全部任务空转 | watcher `8e31ae00a17b6c8bc0f567eb7238588d8b0b940251b905ebb3462e181c38007f`；store 不变 | 1 | tests 14 / pass 3 / fail 11 | `QA① watcher tick…`（AssertionError: tick 开头一次 + 自愈后补推一次）、`QA① onDispatchTick 先抛错…`（自愈必须在派发抛错后仍然落盘）、`QA② exit 非 0…`（两条失败证据都必须被收口）、`QA③ onPoll 首拍永不 resolve…`（busy 已释放，下一拍必须能自愈） |
| M2 回退 CAS 修复 | `src/host/store.ts:866` 的 `if (expected !== base) throw new StaleWriteError(...)` 改为 `if (expected !== base) base = expected`（回到静默重基） | store `0187a9c3239409b57b907ed957d7079d646e1ffdfb388eda351a55f59322e4cb`；watcher 不变 | 1 | tests 14 / pass 13 / fail 1 | `QA⑥ 锁内 save(陈旧快照) 必须抛 StaleWriteError…`（AssertionError: 陈旧裸写必须抛 StaleWriteError，实际：未抛错（静默重基覆盖）） |
| M3 破坏锁释放 | `src/host/store.ts:829` 注释掉 `release()`（`withRunLock` 的 `finally` 不再释放锁） | store `9119f044be00385f2c9f5a433fd85bc5b779bdf9591afcef3b31f149db5feada`；watcher 不变 | 1 | tests 14 / pass 13 / fail 1 | `QA③ run 锁被长期占住…`（AssertionError: 锁释放后必须完成自愈（不得永久 busy），用时 1088ms） |

- 还原后 sha256 与基线一致：watcher `dc2d5f75…`、store `0297b7e9…`（完整值见 §3）。
- 还原后复跑 `node --test test/r90-gate-stuck-qa.test.ts`：tests 14 / pass 14 / fail 0，退出码 0。
- 3 个变异分别对应诊断 F3/F4（自愈调用）、F1（CAS）、F4（withRunLock 释放）三个修复面；并非穷举全部改动行。

## 5. 未验证项 / 环境限制

1. **只在 node:test 层验证，未上真机宿主**：watcher 的 `onPoll`/`onDispatchTick`/`sendMessage`/`listMembers` 以及 1.5s 定时器 tick 都用显式桩模拟，未在真实 DSH 宿主进程里验证面板状态、真实网络层 `bus.poll` 挂起或宿主 HTTP 行为。`pnpm build`、`npm pack --dry-run`、`node --input-type=module -e "await import('./lib/index.js')"` 不在本卡验收判定内，未跑。
2. **现场回退写者仍是推断**：`01-diagnosis.md` §3.2 未从运行期日志锁定造成 `gate` 旧字段回退的具体写者；t3 验证的是 F1 CAS 防御生效（M2 证明其必要性），不足以证明该写者就是现场根因。
3. **未在未修代码上回放独立 QA 套件的先红**：t3 没有另行 stash/回退 t2 改动去重现「未修代码先红」（t2 的 `requireRedProof` 已在其回执门禁内核验）；t3 以 3 个定向变异 + sha256 还原替代。
4. **变异不是穷举**：仅 M1–M3 三个定向变异；F5 的 `index.ts` 包裹、F6 的 bridge 顺序调整、`gatePrevStatus` 等其余改动行没有逐个变异回放。
5. **2 例 skip 是既有跳过**（全量 2385 例中 skipped 2，修复前既有；非本次新增，本报告未去展开）。

## 6. 缺陷与观察

**必须打回的缺陷：无。**

观察项（非阻塞，记录供实现方参考）：
1. `src/host/team/watcher.ts` 的 `guardAwait` 只在 `Error.message` 含「等待超时」时 `onWarn`；普通抛错（如 `onDispatchTick` 首拍抛 `Error`）被静默吞掉、无告警输出。行为上每拍重试可恢复（QA①/QA③ 用例证明），但可观测性偏弱，现场排查时看不到错误日志。
2. M3（破坏锁释放）只让 1 条用例变红（`QA③ run 锁被长期占住…`）；其余 tick 用例在 `awaitTimeoutMs=200` 下靠超时路径返回 0 仍然通过。「`withRunLock` 的 `finally` 必须释放」这一不变量目前由单条用例守护，建议后续保持/加强（本次仅记录，不改实现）。

## 7. 验收判定实跑记录

- 判定命令（工作目录 = 仓库根）：

```
pnpm typecheck && node --test test/r90-gate-stuck-qa.test.ts && test -s docs/teamflow/2026-12-22-r90-gate-stuck-fix/02-qa-report.md
```

- 结果：退出码 0（`pnpm typecheck` 无报错；`node --test test/r90-gate-stuck-qa.test.ts` tests 14 / pass 14 / fail 0；报告文件非空）。
- 清理：t3 未起后台进程或监听端口；临时变异脚本/日志（`/tmp/r90qa-*`）在交付前删除；测试临时目录由各用例自行 mkdtemp/清理。
