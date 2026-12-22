# r90 发布说明：门禁悬空自愈 / 派发停摆修复（v0.3.17）

| 项 | 值 |
|---|---|
| 任务夹 | `docs/teamflow/2026-12-22-r90-gate-stuck-fix/` |
| 需求 | r90-gate-stuck-fix（门禁回执终态回退导致任务停在 `gate`、watcher 恒 `busy`） |
| 发布版本 | `dsh-auto-team@0.3.17`（patch，`0.3.16` → `0.3.17`） |
| 发布收口任务 | r90-t4（发布说明、版本/基线同步、双产物重建） |
| 上游 QA | r90-t3 结论 PASS（`02-qa-report.md`，独立套件 14/14 绿 + 3 个定向变异判红并按 sha256 还原） |
| 日期 | 2026-12-22 |

## 1. 变更内容

- **根因（`01-diagnosis.md`）**：门禁回执的终态写盘（`done` / `review`）被一条陈旧整份状态写回退成 `gate`（旧 `evidence` / `review` 字段随 spread 保留）；随后 1.5s tick 的单飞 `busy` 闸与 `advanceStuckGates` 的「必须有 `evidence`」前提共同导致永不自愈、自动派发停摆。
- **F1 CAS 防御（`src/host/store.ts:866`）**：锁内 `save` 遇 `expected !== base` 不再静默重基整份覆盖，改为抛 `StaleWriteError`；迟到旧快照不再覆盖盘上终态与外部消息。
- **F2 门禁 attempt 标记（`src/shared/types.ts:135-146`、`src/host/bridge.ts:3449-3451`、`src/host/team/dispatch.ts:1456+`、`src/host/bridge.ts:2633+`）**：进入 `gate` 时记录 `gateAttemptAt` / `gatePrevStatus`（可选字段，旧数据缺省按旧语义），`applyReceipt` 收口后清除，门禁失败回退时清理标记。
- **F3 自愈（`src/host/team/watcher.ts:637 advanceStuckGates`）**：只认本次 attempt 的证据（旧证据不当作本次通过）；无本次证据且超过宽限期（`gateTimeoutMs + 30_000`）的残留 `gate` 退回 `gatePrevStatus`（旧 run 无标记时按 `plannedAt` 判龄）；幂等键已在账本但任务仍停在 `gate` 时必须真的推进且不重复写消息；`paused` / `revisedAt` 晚于证据不误收；`reviewPolicy='code'` 且写域含 `src` 走 `review`（不解除下游阻塞），仅 `docs` 写域走 `done`。
- **F4 watcher 不再被单次 await 毒化（`src/host/team/watcher.ts:106-134, 766, 801, 826, 988, 994`）**：新增 `withAwaitTimeout` / `guardAwait`，`onDispatchTick` / `onPoll` / 锁等待 / 成员名单等 await 均有上限；`tick` 的 `finally { busy = false }` 保证单次 await 悬挂/抛错不吞掉后续 tick；自愈后补推派发；`guardAwait` 仅对超时（消息含「等待超时」）告警，普通抛错静默跳过、下一拍重试恢复（QA 观察项，非阻塞）。
- **F5 派发/巡检接线超时（`src/host/index.ts:980, 988, 999`）**：`onDispatchTick` 内 `autoDispatcher.tick` / `scanAwaitingReceipts` / `sweepStuckReceipts` 各自包 `withAwaitTimeout(WATCHER_AWAIT_TIMEOUT_MS=10_000)`，超时/抛错只跳过依赖步骤，不永久占住 watcher。
- **F6 回执终态先落盘（`src/host/bridge.ts:3562+`）**：先把 `next`（done/review）落盘，再做 `deliverPeerHandoffs` 的实发 await；慢 `sendMessage` 不再阻塞 done 落盘与下游解锁。
- **测试**：实现方新增 `test/r90-gate-stuck.test.ts`（13 例）；QA 独立验收新增 `test/r90-gate-stuck-qa.test.ts`（14 例，独立夹具 `qa-*`，不复用实现方夹具）；迁移既有 `test/r66-stuck-gate.test.ts`、`test/r66-stuck-gate-e2e.test.ts` 的断言（不删覆盖）。共新增 27 例。
- **版本与文档基线**：`package.json` 版本 `0.3.16` → `0.3.17`；`README.md` / `README.en.md` 顶部版本、升级段（旧版 `0.3.16` → 确认 `0.3.17`）与测试基线（2385 例 / 2383 通过 / 0 失败 / 2 skipped）同步；`AGENTS.md` §4 验证命令注释更新为 2385 例 / 2383 通过 + 2 例缺省 skip；`docs/teamflow/CHANGELOG.md` 追加 R90 条目。
- **产物重建**：`pnpm build` 重建 `lib/index.js`（850.64 kB，850,639 B）与 `lib/client.js`（707,699 B）；无新增依赖、无必填 schema 变更、无配置项变更、无 HTTP 路由/client 行为改动。

## 2. 验收要点与测试覆盖

| # | 验收要点 | 可执行覆盖 |
|---|---|---|
| AC① | `gate` + 本次 `evidence` exit 0：watcher tick / `onDispatchTick` 路径自动收尾（`done` 或 `review`）、解锁下游并补推派发；重放零写盘 | `test/r90-gate-stuck.test.ts` r90 ①/①review；`test/r90-gate-stuck-qa.test.ts` QA① 两例（`dispatchCalls` = 2、第二拍返回 0 且目录字节不变） |
| AC② | `exit` 非 0 → `rework`（attempts+1 带回证据），达到 `maxAttempts` → `failed` | r90 ②；QA② 两分支（attempts 0→1 rework；attempts 2/max 3 → failed） |
| AC③ | tick 内一个 await 抛错/挂起不使 watcher 永久 busy、不阻断开锁，下一拍恢复后仍能自愈+派发 | r90 ③；QA③ 四例（`onPoll` 悬挂超时告警+释放 busy；派发反复抛错；run 锁长期占用后释放可自愈；锁回调抛错后下一把立即可得） |
| AC④ | 幂等、暂停（计划级/任务级）、用户修订边界、已 `done` 不误改；`reviewPolicy=code` 写域含 `src` 自愈为 `review`、仅 `docs` 为 `done`、`review` 不解除下游阻塞 | r90 ④a–④d/⑤a/⑤b/⑥；QA④ 四例（旧幂等键不挡实际推进；暂停不误收且兄弟任务照常自愈；`revisedAt` 晚于证据不按旧证据收尾；`src`→review / `docs`→done） |
| AC⑤ | 残留 `gate` 无本次证据超宽限期（`gateTimeoutMs + 30_000`）退回原状态不判 `done`；旧证据不当本次证据；宽限期内不动；旧 run 按 `plannedAt` 判龄 | r90 ④a–④d；QA⑤ 四夹具（`qa-expired`/`qa-oldev`/`qa-grace`/`qa-old-run`），断言 3 条 STUCK 文案且第二拍零写 |
| AC⑥ | 锁内 `save(陈旧快照)` 必须抛 `StaleWriteError`，盘上终态/外部消息不被覆盖 | r90 ⑦；QA⑥（先外部写 done 与消息，再锁内 `store.save(stale)` 抛错，盘上保留） |
| AC⑦ | bridge 回执：慢 `sendMessage` 不挡 done 落盘，下游被解锁 | r90 ⑧（永不 resolve 的 `sendMessage`）；QA⑦（真 bridge，盘上立即 done + evidence exit 0、清两标记、下游解锁） |
| 回归 | 既有 r66 门禁悬空用例、全量测试、类型检查、双产物 import、pack 9 文件 | §3 全量门禁；`test/r66-stuck-gate.test.ts`、`test/r66-stuck-gate-e2e.test.ts` |
| 变异自检 | 改回错误实现必须判红 | QA 报告 §4：M1 去掉自愈调用（fail 11）、M2 回退 CAS（fail 1）、M3 破坏锁释放（fail 1），均判红后按 sha256 还原并复跑 14/14 绿 |

## 3. 验证命令与基线（收尾门禁，2026-12-22 实测）

收尾门禁（仓库根一次执行，退出码 0）：

```bash
pnpm typecheck && pnpm test && pnpm build && node --input-type=module -e "await import('./lib/index.js')" && node --input-type=module -e "await import('./lib/client.js')" && npm pack --dry-run >/dev/null && grep -q '"version": "0.3.17"' package.json
```

结果：

- `pnpm typecheck`：退出码 0（`tsc --noEmit` 无报错）。
- `pnpm test`：退出码 0，**2385 例 / 2383 通过 / 0 失败 / 2 skipped**（既有 `R24_REAL_RUN`、`R65_REAL_RUN` 真机可选钩子缺省 skip；未新增 skip；duration_ms ≈ 83254）。基线较 v0.3.16 的 2358 例（2356 通过 + 2 skip）净增 27 例（实现方 13 + 独立 QA 14）。
- `pnpm build`：退出码 0；`lib/index.js` 850.64 kB（850,639 B）、`lib/client.js` 707,699 B。
- 两产物 `node --input-type=module -e "await import(...)"`：`lib/index.js` 退出码 0、`lib/client.js` 退出码 0。
- `npm pack --dry-run`：退出码 0，`dsh-auto-team-0.3.17.tgz`，**9 文件**（`package.json`、`LICENSE`、`README.md`、`README.en.md`、`cordis.patch.yml`、`lib/index.js`、`lib/client.js`、`locale/en.json`、`locale/zh.json`），含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml`。
- 版本断言 `grep -q '"version": "0.3.17"' package.json`：退出码 0。
- 本机环境：macOS，Node `v26.11.1`（与 `package.json#engines` 的 `^24.22.3 || >=26.13.1` 存在既有 engine 警告，非本次引入）。

定向命令（上游证据，t3 QA 报告 §3）：`node --test test/r90-gate-stuck-qa.test.ts` → tests 14 / pass 14 / fail 0 / skipped 0 / duration_ms 583；`pnpm typecheck` 退出 0；变异还原后复跑 14/14 绿。

## 4. 升级与回滚预案

### 4.1 升级

1. `pnpm install && pnpm build` 重建双产物。
2. 本地 profile 不能只硬链 `lib/`（profile 里 `package.json` 版本不会变）：在 `~/.dsh/profiles/desktop` 执行 `pnpm remove dsh-auto-team && pnpm add "file:$REPO"`，确认 `node_modules/dsh-auto-team/package.json` 版本为 `0.3.17`。
3. 重载宿主并刷新 GUI。无 schema 迁移、无必填字段新增（`gateAttemptAt` / `gatePrevStatus` 为可选字段，旧 run 缺省按旧语义，无需回填）。
4. 已处于 `gate` 的旧任务：升级后首个 watcher tick 按 `gateAttemptAt` / `plannedAt` 判龄，有本次证据即自愈，无证据超宽限期退回 `gatePrevStatus`；无需手工重提回执。

### 4.2 运行期止血 / 降级

- 本需求无独立运行期开关；如需立即回到旧行为，将 profile 重新安装为上一版 `0.3.16` 产物并重载宿主。
- 无不可逆数据变更：`gateAttemptAt` / `gatePrevStatus` 为可选字段，旧版 `0.3.16` 读取时忽略，回退不损坏 run 数据。

### 4.3 代码回滚

1. 按 hunk 回退 r90 源码：`src/host/store.ts`（锁内 `save` 改回静默重基，删 `StaleWriteError` 抛出）、`src/host/bridge.ts`（删 `gateAttemptAt` / `gatePrevStatus` 标记、恢复 `deliverPeerHandoffs` 在终态落盘前 await、恢复门禁失败回退标记清理）、`src/host/team/watcher.ts`（删 `withAwaitTimeout` / `guardAwait`、恢复 `advanceStuckGates` 旧语义与 tick busy 旧逻辑、移除自愈后补推）、`src/host/team/dispatch.ts`（移除 gate 标记写入）、`src/host/index.ts`（移除三处 `withAwaitTimeout` 包裹）、`src/shared/types.ts`（删两可选字段定义）。**按 hunk 回退，不要整文件 checkout**：工作树含 t2/t3 的未提交改动与 r90 新文件。
2. 回退测试：删除 `test/r90-gate-stuck.test.ts`、`test/r90-gate-stuck-qa.test.ts`；按 hunk 回退 `test/r66-stuck-gate.test.ts`、`test/r66-stuck-gate-e2e.test.ts` 的 r90 迁移断言（t4 未改这两个文件，保持 t2 迁移后的状态即可，若整体回退到 v0.3.16 则恢复其原断言）。
3. 文档回退：`package.json` 版本改回 `0.3.16`；`README.md` / `README.en.md` 当前版本、升级段（旧版 `0.3.15`、确认 `0.3.16`）与基线改回 2358 例 / 2356 通过；`AGENTS.md` §4 计数改回 2358 例 / 2356 通过；从 `docs/teamflow/CHANGELOG.md` 删除 R90 条目；删除 `docs/teamflow/2026-12-22-r90-gate-stuck-fix/03-release-notes.md`（或整夹保留作历史记录并在 §4 注明已回退）。
4. `pnpm build` 重建 `lib/index.js` 与 `lib/client.js`，按 §4.1 重新安装 profile 并重载宿主。
5. 回滚后复核：`pnpm typecheck && pnpm test`（回到 2358 例基线）、双产物 import、`npm pack --dry-run`（9 文件）。

## 5. 未验证项 / 已知限制

- **未上真机宿主**：本需求所有验证都在 `node:test` 层（真 `RunsStore` + 真 watcher/bridge + 显式桩模拟 1.5s tick 与宿主端口）；未在真实 DSH 宿主进程验证面板状态、真实网络层 `bus.poll` 挂起或宿主 HTTP 行为（QA 报告 §5.1）。
- **现场回退写者仍是推断**：`01-diagnosis.md` §3.2 未从运行期日志锁定造成 `gate` 旧字段回退的具体写者；本次验证的是 F1 CAS 防御生效（M2 证明其必要性），不足以证明该写者就是现场根因（QA 报告 §5.2）。
- **未在未修代码上回放独立 QA 套件先红**：t3 以 3 个定向变异 + sha256 还原替代；t2 的 `requireRedProof` 已由其回执门禁核验（QA 报告 §5.3）。
- **变异不穷举**：仅 M1–M3 三个定向变异；F5 的 `index.ts` 包裹、F6 的 bridge 顺序调整、`gatePrevStatus` 等其余改动行未逐个变异回放（QA 报告 §5.4）。
- **观察项（非阻塞）**：`guardAwait` 普通抛错时被静默吞掉、无告警输出（行为上每拍重试可恢复，但可观测性弱）；`withRunLock` 的 `finally` 释放不变量仅由 1 条用例守护（QA 报告 §6）。
- **2 例 skip 是既有跳过**：`R24_REAL_RUN`、`R65_REAL_RUN` 真机可选钩子缺省不跑，未在本次发布收口中运行，不计入通过数。
- **未复测其它 Node 版本**：仅本机 Node `v26.11.1` 实测；`package.json#engines` 声明的其它版本范围未在本次复测。
- **未验证真实 profile 升级**：`0.3.16` → `0.3.17` 的 profile 重装与真实宿主重载未在本次发布收口中执行（安装只能由主 agent 执行）。
