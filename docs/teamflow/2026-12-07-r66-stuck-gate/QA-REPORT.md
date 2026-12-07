# QA-REPORT — r66 门禁悬空自愈（QA-02 真机回归）

- 任务：t2 / runId `run-mxd2pycu-zoe`（依赖 t1：门禁悬空自愈实现）
- 交付：`test/r66-stuck-gate-e2e.test.ts`（5 例，真 `RunsStore` + 真 watcher `tick`）
- 环境：macOS / node --test 直跑 TS / 临时目录夹具、固定 `NOW`
- 门禁：`pnpm typecheck && pnpm test && pnpm build` 全绿（见 §8）
- 结论：**通过**；产品代码未改动（本卡只写测试与报告）。附一条 t1 单测「假绿」发现（§6，非本卡必改项）。

## 1. 复现对象：r65 的真机时间线

1. r65 的 t3 在门禁跑完后把回执写进 run：`evidence.exitCode === 0`、证据时刻 `1796635820451`（毫秒时间戳），并按 r65 的直投规则给下游 t6 写了 `peer` 交接。
2. 但 `plan.tasks[t3].status` 停在 `gate`、`review === null` —— 证据已消费、状态却没被推进。
3. t6 的 `dependsOn` 含 t3；`blocked → pending` 只在 `applyReceipt(done)` 里发生，t3 不终态 ⇒ **t6 永远 blocked**。
4. 计划因此永远 `dispatching`（既没有可派发任务，也没有全部结清），只能由队长手工 `auto_team_receipt('t3')` 重跑一次才变 done。

本文件把这个现场固化成：`t1(status:'gate', evidence.exitCode=0)` + `t2(status:'blocked', dependsOn:['t1'])`，跑真 `tick` 后断言 t1 `done`、t2 `pending`（`test/r66-stuck-gate-e2e.test.ts:115`）。

## 2. AC → 可执行判定 → 变异是否变红

| 判据 | 断言位置 | 改回错误实现会红吗 |
|---|---|---|
| ① 事故复现：tick 后 t1 done、t2 pending、写一条 `【门禁悬空】` 活动、自愈后补推一次派发 | e2e①（`watcher.tick()`，真盘） | 会：变异 A（把自愈从 tick 摘掉）→ 该例红 |
| ① 幂等：连跑两次零改动、盘面**字节完全一致**；状态回灌成 gate 后重放也零改动 | e2e① 后半 | 会：变异 B（去掉 `messageId` 守卫）→ 回灌重放 `changed=1` 红 |
| ① 计划能收口：唯一任务自愈后 `plan.status='terminated'` 且 `finishedAt` 落盘 | e2e① 第二例 | 会：变异 A → 停在 gate，计划永远 dispatching |
| ① 策略口径：`reviewPolicy='code'` + `src/` 写域 → `review`（`by='gate'`）、下游仍 blocked | e2e① 第三例 | 会：自愈不走 `needsReviewOf` 直接 done 时红 |
| ② 失败分支：`exitCode=1` → `rework`、`attempts=1`、返工消息**恰 1 条**且含 `证据：exit=1` 与证据尾部 | e2e② | 会：把 fail 当 complete，或自愈另写一套消息时红 |
| ② 返工卡可用：既有 `reworkCardText` 含退出码与证据尾部 | e2e② | 会：卡片丢证据时红 |
| ③ 并发窗口：tick 前 load 的陈旧快照在自愈后回写必须抛 `STALE_WRITE`；盘上终态不被抹回 gate；以盘上真值重放后 t1 `done` + t2 的 review 投影 + usage 全部存活 | e2e③ | 会：删掉 `expectRev` CAS 守卫 → 旧快照静默覆盖、`done` 被抹回 `gate`，断言红 |
| ④ 不新增定时器 | `grep setInterval src/host/team/*.ts` 仍只有 `watcher.ts:865` 一处（既有 1500ms tick） | — |

证据写法上刻意避开「只断言存在性」：状态用精确值、计数用 `assert.equal`、消息用 `messageId`/正文精确匹配、二次 tick 用**文件字节**比较而不是结构比较。

## 3. 变异实验（逐字节还原）

还原判据：`shasum -a 256` 前后一致；还原后 `git diff` 只剩本卡应有的改动。

### 变异 A：把自愈从 tick 摘掉（用 ① 打红）

- 改动：`src/host/team/watcher.ts:704` 的 `advanceStuckGates(loaded, {` → `advanceStuckGates({ ...loaded, pause: { at: 0 } }, {`（命中既有 pause 闸门，等价于不自愈）。
- 结果：`node --test test/r66-stuck-gate-e2e.test.ts` → **pass 0 / fail 5**（三例 ① 与 ②③ 全部红，因为都依赖落盘后的真实推进）。
- 还原：sha256 `2e9ef1ed5063d996348435fc9288969409e9512b7b2f108627bd52047f135fec` 前后一致。

### 变异 B：去掉幂等守卫（用「连跑两次」打红）

- 改动：`src/host/team/watcher.ts:606` 的 `if (next.messages.some((message) => message.messageId === key)) continue` → `if (false && ...)`。
- 结果：`node --test test/r66-stuck-gate-e2e.test.ts test/r66-stuck-gate.test.ts` → **fail 1 / pass 15**，红的正是 e2e① 的「回灌重放零改动」。
- 还原：sha256 `2e9ef1ed…f135fec` 前后一致。

## 4. 为什么选「对账兜底」而不是「在 receipt 里加重试」

- receipt 链路的失效模式是**「没人再触发」**：事件丢失、宿主重启、写盘前后进程退出、或回执只应用了一半。在这些场景里加重试没有触发者——重试藏在 receipt 里，回执本身就没再来。
- 对账 tick 是既有的每 1.5s 读盘循环，判据只需「盘上状态 + 盘上证据」，不依赖事件源；同一份证据重放天然可幂等（`stuck-gate:<taskId>:<attempts>` 作为 `messageId`）。
- 不新增定时器（AC-20 仍只有 `watcher.ts:865` 一处 `setInterval`）；receipt 路径行为不变，只多一条「没人再来推进」时的兜底。

## 5. 为什么不许另写一套状态机

`applyReceipt`（`src/host/team/dispatch.ts:1361`）是 done/rework 的**唯一写点**，一次调用同时负责：释放写域/`endedAt`、done 解锁下游 blocked→pending、上游直投交接、rework 的 `attempts+1` 与返工卡、返工用尽转 failed、全部结清时收口（`terminated + finishedAt`）。另写一套「把 gate 改 done」的捷径必然漏掉其中若干项，且会与正常回执分叉——r65 的教训是**状态落后于证据**，不是状态机坏了。`advanceStuckGates` 只做三件事：判定谁卡住（`stuckGateOf`）、调 `applyReceipt`、以幂等键写一条 activity。

## 6. 发现（只报告，不改实现）

### F1（测试质量，非产品缺陷）t1 的幂等单测是「假绿」

`test/r66-stuck-gate.test.ts:155-172`「证据已消费的重放零改动」在变异 B 下**仍然通过**。原因：该用例只有一个任务，第一次自愈后 `applyReceipt` 已把 `plan.status` 置为 `terminated`；回灌成 gate 后 `advanceStuckGates` 在 `src/host/team/watcher.ts:594`（终态计划不推进）就提前返回了，根本走不到 606 行的幂等守卫——它断言的是「终态计划不推进」，不是「幂等键生效」。

- 证据：变异 B 输出 `✔ r66② 幂等：同一 attempts 只写一次活动…`，同一变异下 e2e① 红。
- 影响：若有人删掉 `messageId` 守卫，t1 的测试不会报警（本次 e2e 才抓住）。
- 建议（留给 lead 决定是否返工 t1）：把该用例保持 `plan.status='dispatching'`（加一个未结任务，或先 `plan.status` 复位），才真正覆盖幂等守卫；本卡不越权改 t1 的测试。

### F2（既有窗口，本卡范围外）`bridge.refreshUsage` 的锁外保存不带 `expectRev`

`src/host/bridge.ts:1952-2007` 在锁外 `save(updated, { historyNeutral: true })`。若它与「锁内 save」交错，仍可能覆盖对方的字段；本卡要求的是自愈终态不被旧快照抹回，已由 `expectRev` CAS + 重试路径覆盖，未改 bridge 行为。

## 7. 未验证项

1. **真机面板渲染未验证**：活动文案（`【门禁悬空】…`）只在 store/messages 层断言；没有在 53813 GUI 上截图确认「活动」区渲染与 `[data-*]` 选择器。
2. **真实宿主 gate 长跑中断未复现**：本文件是 store + tick 层；没有起宿主进程制造「回执写一半 / 事件丢失 / 重启」的真机时序。
3. tick 的真实 1500ms 节拍未在宿主内计时（只验证调用语义与幂等）。
4. `lib/` 产物未单独做真机 import/安装验证（`pnpm build` 已通过，按本卡验收口径未要求 `npm pack`）。

## 8. 门禁记录（2026-12-07）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `pnpm typecheck` | 0 | `tsc --noEmit` 无输出 |
| `node --test test/r66-stuck-gate-e2e.test.ts` | 0 | tests 5 / pass 5 / fail 0 |
| `pnpm test` | 0 | **tests 1579 / pass 1579 / fail 0**（含 t1 的 11 例与本卡 5 例） |
| `pnpm build` | 0 | `lib/index.js 770.48 kB`，Build complete |

复跑命令（仓库根）：

```bash
pnpm typecheck && pnpm test && pnpm build
node --test test/r66-stuck-gate-e2e.test.ts
```
