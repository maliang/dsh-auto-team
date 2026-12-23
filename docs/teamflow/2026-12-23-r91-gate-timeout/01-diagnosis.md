# r91 诊断：门禁超时被当作「成员失败」，任务 t3 卡死并静默消耗返工次数

- 需求夹：`docs/teamflow/2026-12-23-r91-gate-timeout/`
- 现场：`~/.dsh/auto-team/runs/run-mxzqfui3-bf6.json`（项目 `guangdahehui/zhilianzhongshu`）
- 结论口径：本文只给形状、证据与落点；实现由成员按第 4/5 节接单。
- 探针（可复跑，均在 `docs/.../probes/`）：`gate-orphan-probe.ts`、`gate-null-evidence-probe.ts`

---

## 0. 结论速览

| # | 结论 | 一手证据 |
|---|---|---|
| **根因 ①** | **门禁超时（`exitCode=null`）被无条件算成「门禁未通过」**，`attempts 0→1`，任务转 `rework`、按下游继续阻塞 | `src/host/gate/gate.ts:98-108`（`ok = result.code === 0`）+ `src/host/bridge.ts:3501`（`!outcome.ok → 'rework'`）+ `src/host/team/dispatch.ts:1436-1445`（`attempts+1`） |
| **根因 ②** | 超时只 `SIGKILL` 直接子进程（sh），**孙进程成孤儿继续持有 stdout**，`child.on('close')` 迟迟不触发 → `defaultGateExec` 把「超时」当成软提示而不是截止时刻 | `src/host/gate/gate.ts:150-153`、`:194-200`；探针 A 实测 `timeoutMs=600 → 12016ms 才 resolve`，`t+1.5s` 抓到 `ppid=1` 孤儿 |
| **根因 ③** | 回执 `act('receipt')` 是 **run-scoped 锁内动作**，整个门禁（最长 = 超时 + 孤儿尾巴）都在 run 锁里；一旦门禁悬挂，watcher 自愈 / 派发 **全部拿不到锁**，计划永远 `dispatching` 且无任何告警 | `src/host/bridge.ts:2515` + `src/shared/run-scope.ts:12-18`（`'receipt'` 在列表里）+ `src/host/team/auto-dispatch.ts:311`（在飞则静默 `return null`） |
| **根因 ④** | 「门禁悬空自愈」只认 `0` / 非 0 数字；**`gate` + 本次 `exitCode=null` 证据 = 永久死胡同**（既不自愈，也不走残留退回分支） | `src/host/team/dispatch.ts:1357-1363` + `src/host/team/watcher.ts:656-664` + `:700`（残留分支只在 `freshEvidence===undefined` 时可达）；探针 B 实测「再等 1 小时仍 `gate`，`changed=0`」 |
| **根因 ⑤**（次要，但误导排障） | 证据时间戳取的是**门禁开始**时刻（`now` 在进 `runGate` 前取一次），面板上看不出「跑了 197s」；且日志文件按任务名固定（`t3.log`），同一任务重跑**覆盖上一次证据** | `src/host/bridge.ts:3451`（`const gateAt = now()`）、`:3466-3477`（把 `now` 数字传进 `runGate`）；`src/host/gate/gate.ts:74`（`${taskId}.log`） |

一句话：**「命令超时」被当成了「成员没改对」**，而超时本身又因为孤儿管道而不可靠、且会让整条回执锁死。真正的不变量缺口是「超时」这个第三态在数据模型里根本不存在。

---

## 1. 现场还原（时间线，全部来自 run JSON 与证据文件）

时间均为 +08。字段取自 `run-mxzqfui3-bf6.json`。

| 时刻 | 事实 | 字段 / 出处 |
|---|---|---|
| 14:16:03 | 需求修订，t3 验收被更新 | `plan.revisions[0].at=1798006563342` |
| 14:23:24 | t1 门禁通过（exit 0），t3 上游就绪 | `tasks[t1].evidence.exitCode=0` |
| 14:23:29 | t3 派发给 `qa-t3-veadxy` | `messages` |
| **14:47:50.074** | t3 进入 `gate` | `tasks[t3].gateAttemptAt=1798008470074` |
| 14:47:50.295 | 证据时间戳（**= 门禁开始时刻，不是结束**） | `tasks[t3].evidence.at=1798008470295` |
| ~14:50:50 | 到达用户设置的超时 | `~/.dsh/auto-team/settings.json` → `gateTimeoutMs: 180000`（默认 `300000`，`src/host/config.ts:30`、`:192`） |
| ~14:50:50–14:51:07 | sh 被 SIGKILL，**5 个 QA 脚本的孙进程仍在跑**，stdout 管道未关，`close` 事件迟迟不来 | 探针 A 同构复现（见 §3.1） |
| **14:51:07** | run 落盘：`exitCode=null` → `rework`，`attempts 0→1`，成员收到「返工第 1/5 次…请按证据修改」 | `tasks[t3].status='rework'`、`attempts=1`；`messages` 14:51:07 |
| 14:51:08 | 活动流文案：「宿主代跑门禁：exit 未知 → 转返工」 | `messages`（`autoReceiptNoteOf`，`src/host/team/auto-receipt.ts:79-90`） |
| 14:51:38 / 14:52:46 | 队长两次改 t3 验收（并行化 + 不改断言） | `plan.revisions[1]`、`[2]`；`tasks[t3].revisedAt=1798008766585` |
| 14:52:46 之后 | run 文件 3 分钟无任何写入；期间只有队长手动 `auto_team_message`（14:52:00） | 文件 mtime、`messages` 无新条目 |
| 14:57:50 之后 | t3 用**并行版验收**实跑 exit 0 → `done`，但 `attempts` 永久留在 `1` | `tasks[t3].status='done'`, `attempts=1`，`evidence.exitCode=0` |

关键换算：
- 门禁实跑 ≈ **197s**（14:47:50 → 14:51:07），用户 `180000ms` 上限 ⇒ 超时。
- 原验收命令是 5 个脚本**串行**（`evidence.command` 里可见 `for s in …; do bash "scripts/$s" | tail -25 …`），实跑约 **3m20s ≈ 200s**。
- 两者叠加：**180s 上限 × 200s 命令**。若沿用默认 `300000ms`，这条命令本来会通过 —— 说明「超时」在这里完全没有「这门禁没意义了」的含义，只是一条配置边界。
- `settings.maxAttempts: 5` ⇒ 文案「返工第 1/5 次」；默认仓常量是 `MAX_ATTEMPTS = 3`（`src/host/config.ts`），即**默认配置下这一次超时会吃掉 1/3 的返工预算**。

---

## 2. 根因链（逐行）

### R1 超时 = 失败：单一真值缺失

```
gate.ts:98    return { ok: result.code === 0, evidence: { …, exitCode: result.code, … } }
bridge.ts:3501  const verdict = outcome.ok ? (reviewRequired ? 'review' : 'done') : 'rework'
dispatch.ts:1440-1445  const nextAttempts = attempts + 1; status = giveUp ? 'failed' : 'rework'
```

`GateOutcome` 只有 `{ ok, evidence }`（`gate.ts:21-24`），**没有「超时」这一态**。于是三种语义完全不同的结果被压成两个值：

| 实际结果 | 正确语义 | 当前落点 |
|---|---|---|
| exit 0 | 通过 | done / review ✅ |
| exit 非 0 | 成员没改对 | rework，`attempts+1` ✅ |
| **超时 / 被信号杀（`null`）** | **未知：命令没跑完，不能判成员失败** | **rework，`attempts+1` ❌** |

`defaultGateExec` 明明知道是超时（`timedOut` 变量，`gate.ts:121/151/195`），但这个事实在 `finish(null, '超时（…）已被 SIGKILL 终止')` 里只变成了**一句尾巴文案**（`gate.ts:196`），没有进入返回结构，上层只能看见 `code=null`。

### R2 超时不是截止时刻：孤儿持有管道

```
gate.ts:135   const child = spawn(command, { cwd, shell: true })     // 拿到的是 sh，不是脚本
gate.ts:150-153  setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMs)
gate.ts:194-200  child.on('close', code => timedOut ? finish(null, '超时…') : finish(code))
```

`shell: true` ⇒ `child` 是 `/bin/sh -c "<command>"`；`SIGKILL` 只打死 sh。sh 的子/孙进程（`bash scripts/qa-mysql57-backup.sh`、其中的 `docker exec`、`mysqldump`…）**继续活着并继承 stdout/stderr 管道**。Node 的 `close` 要等「进程退出 **且** stdio 全关」，所以：

- 探针 A 实测：`timeoutMs=600` → `12016ms` 才 resolve（20×），`t+1.5s` 快照抓到 `78702 1 bash -c sleep 6; echo ORPHAN_MARK_R91_DONE`（`ppid=1` = 孤儿）；
- run 现场：超时 ~14:50:50 → 证据 14:51:07，**17s 的差额正是孤儿尾巴**；
- `finish` 里 `GATE_FLUSH_TIMEOUT_MS`（1s，`config.ts:44`）只兜「写流 close」，**兜不住 `child.on('close')` 不到**。

后果不是「慢一点」：孤儿活多久，这次回执就在 run 锁里挂多久（R3）。

### R3 门禁在 run 锁内跑：悬挂即全冻结

- `act()` 对整个 run 加锁：`bridge.ts:2515 withRunLockOf(lockKeyOf(...), () => actUnlocked(...))`；
- `'receipt'` 在 `RUN_SCOPED_ACTION_TYPES` 里（`src/shared/run-scope.ts:12-18`）⇒ 锁键是 runId；
- `actUnlocked` 里 `saveState(gateState)`（`bridge.ts:3459`，状态已写成 `gate`）之后**一直 await** `runGate`（`:3466`）→ `applyReceipt`（`:3513`）。

所以门禁期间：watcher 的「门禁悬空自愈」、`dispatchReady`、`resume`、`pause` 全部排在 run 锁后面。门禁一悬挂（R2），**自愈通道与被自愈的对象共用一把锁**，谁都不会动。此外 `enqueueGate` 的串行链是**整个 bridge 实例共享**的（`bridge.ts:1267-1281`，`GATE_QUEUE_LIMIT=8`）⇒ 一个悬挂门禁会把其它 run 的门禁一起堵住，第 9 个直接 `门禁队列已满` 拒绝。

### R4 兜底只认两个状态：`gate + null 证据` 是死胡同

`advanceStuckGates`（`watcher.ts:637-728`）分两支：

```
watcher.ts:656-664  freshEvidence 命中（证据 ≥ gateAttemptAt）
                      → stuckGateOf(task)：0→complete，非 0 数字→fail，其它（含 null）→ undefined → continue
watcher.ts:700      freshEvidence 不命中 → 宽限期（gateTimeoutMs+30s）后确定性退回
```

`null` 只落在**第一支**里的 `continue`，**永远到不了第二支**（残留退回需要 `freshEvidence === undefined`）。探针 B 实测：

```
形态1 gate+null 证据（本次证据）：changed = 0 任务状态 = gate      ← 死胡同
  stuckGateOf → undefined
形态2 gate 无证据（残留）：      changed = 1 任务状态 = pending    ← r90 已修好
形态1 再等 1 小时：              changed = 0 任务状态 = gate
```

即：只要「超时证据」与「任务仍停在 gate」同时成立（一次部分落盘、并发重入、或本次修复前 bridge 恰好崩在 `saveState(gateState)` 之后），任务就**静默永久**停住 —— 比 r90 修掉的悬空 gate 更隐蔽，因为面板上「有证据、有退出码」，看起来像正常等待。

### R5 证据时间戳与产物路径（次要，误导排障）

- `bridge.ts:3451 const gateAt = now()`，`:3466-3477` 把 **`now` 这个数字**传给 `runGate`；`gate.ts:62` 再取一次，`evidence.at = now`（门禁**开始**）。所以 `evidence.at ≈ gateAttemptAt + 221ms`，面板无法回答「这门禁跑了多久」。
- `gate.ts:74 const logPath = join(artifactsDir, `${taskId}.log`)`：同一任务每次重跑**覆盖**上一次日志。本次现场正是因为 14:57:50 用并行版重跑，`t3.log` 已被 `# exit: 0` 覆盖，原始超时日志不可再取 —— 事故复盘只能靠 run JSON。

---

## 3. 「除超时之外」还能把任务留在 gate / running 的路径

设计判据：**任何状态下都必须存在一个「下一个会动它的人」**。逐条列出目前没有的：

| # | 路径 | 停在哪 | 谁来推进 | 证据 |
|---|---|---|---|---|
| P1 | 门禁悬挂（R2/R3）：`close` 迟迟不来，run 锁被持有 | 任务 `gate`；计划 `dispatching`；其它动作全排队 | **无人**（自愈也需要同一把锁） | 探针 A；`bridge.ts:2515`+`run-scope.ts:12-18` |
| P2 | 自动派发单飞：`dispatchOnce` 里 `await deps.dispatch(state)`（含 `sendMessage`/`spawn`）一旦不返回 | `rework`/`pending` 任务没人派 | `auto-dispatch.ts:311` 直接 `return null`（**静默**，无日志无告警）；`:236` 同一把 run 锁 | 代码事实；r14 的退避只在 **抛错/全失败** 时累计，离散挂起不计 |
| P3 | `stalled(runId)` 冷却期 | 同上 | 30s 后自恢复（有界，可接受）；但 `return null` 同样静默 | `auto-dispatch.ts:312`、`:204-210` |
| P4 | `gate + 本次 null 证据` | `gate` 永久 | **无人** | 探针 B / R4 |
| P5 | 残留 gate 退回成 `running` 但成员已死 | `running` | 靠 `reconcileMembers` 标 `interrupted` → 再靠一次 `dispatch` | 已有兜底（r90），本次不重做，但要在回归网里钉住 |

> 本轮**不**顺手扩范围：P2/P3 只做「不再静默」（超时/在飞超过阈值时写一条可见告警），不改单飞模型。

---

## 4. 修复落点与不变量

### 4.1 模块边界表（新增/改动只走这张表）

| 模块 | 输入 | 输出 | 错误 | 谁调用 |
|---|---|---|---|---|
| `src/host/gate/gate.ts` | `PlanTask.acceptance`、`timeoutMs` | `GateOutcome { ok, timedOut, evidence }` | 启动失败/超时 → `timedOut` 或 `code:null` + 尾巴标注 | `bridge`、`autoReceipt` 链路（都走 `runGate`） |
| **新增** `src/host/gate/verdict.ts`（纯逻辑，零 IO） | `GateEvidence` + `PlanTask` + `reviewPolicy` | `'complete' \| 'fail' \| 'retry' \| 'unknown'` | 非法输入 → `'unknown'` | `bridge`（回执判定）、`watcher`（悬空自愈）—— **唯一判定实现** |
| `src/host/team/dispatch.ts` | `verdict` + 任务 | 新 `RunState` | 既有 `applyReceipt` 语义 | bridge / watcher |
| `src/host/team/watcher.ts` | 落盘 `RunState` | 自愈后的 `RunState` | 只 warn | watcher tick |

**契约（形状只加不改）**：

```ts
// src/host/gate/gate.ts
export interface GateOutcome { ok: boolean; timedOut: boolean; evidence: GateEvidence }
export type GateExec = (command: string, opts: { cwd: string; timeoutMs: number; logPath: string })
  => Promise<{ code: number | null; tail: string; timedOut?: boolean }>

// src/shared/types.ts（可选字段，老 run 文件缺键 = 旧行为）
interface GateEvidence { …; timeout?: true }          // 超时证据的事实标记（不是文案）
interface PlanTask    { …; gateTimeouts?: number; gateRetryAt?: number }
```

`verdict.ts` 的判定表（**唯一真值**，bridge 与 watcher 都只调它）：

| evidence | 判定 | 落点 |
|---|---|---|
| `exitCode === 0` | `complete` | `done` / `review`（`needsReviewOf` 不变） |
| `exitCode` 非 0 数字 | `fail` | `rework`，`attempts+1`（**逐字不变**） |
| `exitCode === null` 且 `timeout === true` | `retry` | 退回 `gatePrevStatus ?? 'pending'`，**`attempts` 不变**，`gateTimeouts+1` |
| `exitCode === null` 且无标记 | `unknown` | 保持 `gate`，但**必须**在 `gateAttemptAt + gateTimeoutMs + 30s` 后写一条可见告警（幂等键 `gate-unknown:<taskId>:<gateAttemptAt>`），不再永久沉默 |

### 4.2 不变量（每条都要有测试或类型兜住）

- **I1 超时 ≠ 成员失败**：`attempts` 只在 `fail` 分支 +1；超时只加 `gateTimeouts`。
- **I2 超时必须有界**：`defaultGateExec` 在 `timeoutMs + GATE_FLUSH_TIMEOUT_MS` 内 resolve（用 `timedOut` 强制 `finish`，不等 `close`），并在 kill 后主动 `destroy()` stdio 管道。
- **I3 不留孤儿**：`spawn(..., { detached: true })` + 超时 `process.kill(-child.pid, 'SIGKILL')`（整进程组），`try/catch` 兜 ESRCH；resolve 后 `ps` 不得再看到该命令的孙进程。
- **I4 真实非 0 仍返工**：`fail` 分支逐字不变（`rework` → `attempts+1` → 达上限 `failed`）。
- **I5 超时后必被推进**：`retry` 一次 `applyReceipt` 收口（退回 + 账本一条），下一拍派发把返工/续跑卡投出去 —— 不存在「停在 gate 等人工」的分支。
- **I6 不沉默**：每次超时恰好一条 `captain→user` 活动（幂等键 `gate-timeout:<taskId>:<gateAttemptAt>`），文案必须说「超时，不是断言失败」。
- **I7 有界重试**：同一 `attempts` 下 `gateTimeouts >= GATE_TIMEOUT_MAX_STREAK(=2)` ⇒ 不再由 `shouldAutoReceipt` 代跑（人工/成员显式回执仍可），且写一条「需人工：门禁连续超时」；`autoReceipt` 幂等键已含 `attempts/revisedAt/calls`，不会自转。
- **I8 不回归**：暂停（计划级/任务级）、`revisedAt` 晚于证据、`done` 后改验收重跑（`bridge.ts:3424` 仍拒绝）、`review` 不重跑门禁（`:3430`）、静默回执 `silentFinish`、`autoReceipt` 开关与幂等键 —— 全部逐字不变。

### 4.3 具体落点

1. `gate.ts:115-202` `defaultGateExec`：`detached: true`；超时回调里 `process.kill(-child.pid,'SIGKILL')` + `child.stdout?.destroy(); child.stderr?.destroy()` + **`finish(null, '门禁超时…')` 立即执行**（不等 `close`，用 `settled` 幂等）；`close` 分支保留但改为 `finish` 幂等兜底。`GateExec` 返回值加 `timedOut?: boolean`。
2. `gate.ts:98-108` `runGate`：`ok = code === 0` 不变，新增 `timedOut`（优先取 `result.timedOut`，其次 `code === null` 时按尾巴标记判定），并写 `evidence.timeout = true`；`evidence.at` 改为 **`exec` 结束后**取时（`deps.now` 支持函数，`gate.ts:62` 已支持）——调用侧 `bridge.ts:3472` 改传 `() => now()`。
3. `gate.ts:74` 产物路径：`${taskId}-${gateAttemptAt}.log`（`at` 由 `deps.now` 取；无 attempt 信息时退回 `${taskId}.log`），避免覆盖历史证据。
4. **新增** `src/host/gate/verdict.ts`：`gateVerdictOf(evidence, task, reviewPolicy)`；`stuckGateOf`（`dispatch.ts:1357-1363`）改为它的薄包装（保持导出与类型名不变，避免外部/测试分叉）。
5. `bridge.ts:3491-3545`：`verdict` 由 `gateVerdictOf` 决定；`retry` 分支**不走** `applyReceipt` 的 rework 路径，而是：
   - `patchTask(status: task.gatePrevStatus ?? 'pending', gateTimeouts+1, evidence)`，`attempts` 不动；
   - `appendMessage(captain→user, 幂等键 gate-timeout:…)`；
   - 清 `gateAttemptAt/gatePrevStatus`（沿用 `applyReceipt` 的收口写法）；
   - **不**向成员发「请按证据返工」；改发「门禁超时（Xms），非断言失败，已退回可重跑」。
   - 通知文案（`:3528` 一带）与 `autoReceiptNoteOf`（`auto-receipt.ts:79-90`）同步区分「超时」与「exit 未知」。
6. `watcher.ts:656-700`：`freshEvidence` 分支改为吃 `gateVerdictOf`；`retry` → 退回 `gatePrevStatus ?? 'pending'`（`liveBinding` 存续则 `running`）+ 补推派发；`unknown` → 写幂等告警（I5/I6）。**`freshEvidence` 为 `null` 的证据不得再 `continue` 到永久沉默。**
7. `auto-receipt.ts:shouldAutoReceipt`：加 `timeoutStreak` 参数（`task.gateTimeouts ?? 0`），`>= 2` 时返回 `false` 并让调用方写一次「需人工」。
8. `auto-dispatch.ts:311`：`inflightRuns` 命中时**不要静默** —— 若该 run 的在飞时长 > `AUTO_DISPATCH_INFLIGHT_WARN_MS(=GATE_TIMEOUT_MS + 60s)`，`onError` 播一条「派发在飞超 N 分钟」。只加可见性，不改单飞。

### 4.4 settings 口径

- 默认值**不动**：`GATE_TIMEOUT_MS = 300_000`（`config.ts:30`）、`DEFAULT_SETTINGS.gateTimeoutMs`（`:192`）、`SETTINGS_LIMITS.gateTimeoutMs = [1_000, 600_000]`（`:206`）。用户现有 `180000` 合法，不改写用户文件。
- 生效点已正确透传：回执 `bridge.ts:3472`、autoReceipt `:3275`、watcher 残留宽限 `index.ts:967 → watcher.ts:644`。**不动这三处口径**，只把「超时」语义修对。
- 面板提示（`src/client/ui.ts:519` 的 `SETTING_HINTS.gateTimeoutMs`）改为：「超时只是命令没跑完，不会记成员返工；会退回重跑并计数，连续 2 次转人工」。
- 不再建议「自动抬高超时」：那会让「180s 命令」变成 5 分钟卡死，且掩盖 R2。

### 4.5 迁移与回滚（每步可单独回退）

| 步 | 动作 | 回滚 |
|---|---|---|
| M1 | 只加字段与纯函数：`GateOutcome.timedOut`、`evidence.timeout`、`task.gateTimeouts`、`gate/verdict.ts`（此时 bridge 行为不变） | 删新增字段/文件，旧 run 文件不受影响（可选字段） |
| M2 | bridge 改用 `gateVerdictOf` 的 `retry` 分支 + 通知文案 | 回退单文件 `bridge.ts` 到 M1 版本（字段仍在，仅不使用） |
| M3 | watcher 吃同一判定（`retry`/`unknown` 可推进） | 同上，单文件回退 |
| M4 | 清理：移除 `rework-on-timeout` 文案与 `stuckGateOf` 旧实现（保留导出名） | 从 M3 恢复 |

数据兼容：`GateEvidence.timeout`、`PlanTask.gateTimeouts/gateRetryAt` 均为可选；`store.ts:1513` 一类的归一化对未知/缺键字段按「未设置」处理（老 run 缺 `gateTimeouts` = 0，行为与今天一致）。

---

## 5. 先红证明（requireRedProof）测试设计

原则：**每条都在未修代码上跑、必须非 0 退出**；断言锁「可观察行为」，不锁实现细节。文件命名沿用仓里 `test/rNN-*.test.ts` 惯例。

| ID | 文件 / 用例 | 注入点 | 未修时为什么红 | 修复后断言 |
|---|---|---|---|---|
| **R1** | `test/r91-gate-timeout.test.ts` / `门禁超时必须按时截止且不留孤儿` | 真 `defaultGateExec`，命令 `bash -c 'sleep 6; echo MARK_R91' & sleep 12`，`timeoutMs: 300` | 现在 `await` 要 ~12000ms（探针 A 实测 20×），`elapsed < 2000` 断言直接失败；且 `ps` 在 resolve 后仍能抓到 `MARK_R91` 孙进程 | `elapsed < 1500`、`result.code === null`、`result.timedOut === true`、`ps` 无匹配 |
| **R2** | 同上 / `runGate 对超时证据必须带 timeout 标记` | 注入 `exec: async () => ({ code: null, tail: 'x', timedOut: true })` | `GateOutcome` 没有 `timedOut` 字段（TS 报错 / `outcome.timedOut === true` 失败） | `outcome.ok === false`、`outcome.timedOut === true`、`evidence.timeout === true`、`evidence.exitCode === null` |
| **R3** | `test/r91-gate-timeout-bridge.test.ts` / `回执：超时不得消耗 attempts、不得转 rework` | `createBridge` + `deps.gate.exec` 返回 timeout；任务 `running, attempts:0, gatePrevStatus:'running'` | `bridge.ts:3501` 把 `!ok` 一律 `rework`，`:1443` 写 `attempts:1` ⇒ 断言 `attempts===0` 红 | `tasks[0].status==='running'`、`attempts===0`、`gateTimeouts===1`、账本有且仅有一条 `【门禁超时】`、无「返工第」文案 |
| **R4** | 同文件 / `真实非 0 仍然返工并消耗 attempts`（**反回归**） | 注入 `exec: async () => ({ code: 2, tail: 'assert failed' })` | 修复前也绿 —— 存在的意义是防「一刀切成不算失败」 | `status==='rework'`、`attempts===1`、成员收到「按证据返工」 |
| **R5** | `test/r91-gate-stuck-null.test.ts` / `gate + 超时证据必须被推进，不得永久停留` | 纯逻辑：`advanceStuckGates` + `gateAttemptAt=NOW-600000`、`evidence{exitCode:null,timeout:true,at:NOW-599000}`、`gateTimeoutMs:180000` | 探针 B 实测 `changed===0`、`status` 仍 `gate`（再等 1 小时也不动） | `changed===1`、`status==='pending'/'running'`、账本一条、再调一次 `changed===0` 且不多写消息 |
| **R6** | 同文件 / `无标记的 null 证据：宽限期后必须有可见告警（不沉默）` | 同上但 `timeout` 缺省，`now = gateAttemptAt + gateTimeoutMs + 31s` | 现在 `verdict===undefined → continue`，账本零条 | 账本恰好一条（幂等键 `gate-unknown:`），任务状态不被伪造为 done/rework |
| **R7** | 同文件 / `连续超时上限：第 3 次不再自动代跑` | `shouldAutoReceipt({ …, timeoutStreak: 2 })` | 现在无该参数/无该分支 | 返回 `false`；`timeoutStreak: 0/1` 时仍 `true` |
| **R8** | 同文件 / `证据时间戳必须是门禁结束时刻` | `runGate` + 注入 `exec` 里 `await sleep(120)`，`now: () => Date.now()` | `bridge` 现在传数字 `now`（开始时刻）⇒ `evidence.at - start < 100` 断言失败 | `evidence.at - start >= 100`，且 `>= gateAttemptAt`（不破坏 r90 的 fresh 判定） |
| **R9** | `test/r91-gate-queue.test.ts` / `悬挂门禁不得堵住后面排队的门禁` | `createBridge`，两次 `act('receipt')`；第一个 exec 挂 12s | 串行 `gateChain`（`bridge.ts:1262-1281`）⇒ 第二个在 ~12s 后才开始 | 第二个门禁开始时间 `< timeoutMs + 2000` |
| **R10** | `test/r91-gate-timeout-regression.test.ts` / 回归网：暂停拒跑、`review` 不重跑、`done` 不重跑、`revisedAt` 晚于证据不收尾、`silentFinish` 与 `autoReceipt` 幂等键不变 | 复用 `r90-gate-stuck.test.ts` / `r70-receipt-race.test.ts` 的桩 | 修复前绿（防回归，不是红证） | 逐条与现状一致 |

红证采集命令（成员回执要带 `exitCode != 0` 的原文）：

```bash
# 先红：未改代码时逐条跑，必须非 0
node --test test/r91-gate-timeout.test.ts 2>&1 | tail -30
node --test test/r91-gate-timeout-bridge.test.ts 2>&1 | tail -30
node --test test/r91-gate-stuck-null.test.ts 2>&1 | tail -30
# 单人可先只跑 R1/R3/R5 三条（最便宜、覆盖根因 ①②④）
```

变异自检（改回错误实现必须变红）：
- 把 `gateVerdictOf` 的 `null+timeout → 'retry'` 改回 `'fail'` ⇒ R3 红；
- 把 `gate.ts` 的超时 `finish` 改回「只 kill 不等」⇒ R1 红（elapsed 爆炸）+ R9 红；
- 把 `watcher` 的 `retry` 分支删掉 ⇒ R5 红；
- 把 `attempts` 改成超时也 +1 ⇒ R3 红；
- 把 `evidence.at` 改回开始时刻 ⇒ R8 红。

---

## 6. 门禁命令与交付自检

```bash
pnpm typecheck
node --test test/r91-gate-timeout.test.ts test/r91-gate-timeout-bridge.test.ts \
  test/r91-gate-stuck-null.test.ts test/r91-gate-queue.test.ts test/r91-gate-timeout-regression.test.ts
node --test test/gate.test.ts test/gate-cwd.test.ts test/r90-gate-stuck.test.ts test/r90-gate-stuck-qa.test.ts \
  test/r70-receipt-race.test.ts test/r45-auto-receipt.test.ts test/auto-dispatch.test.ts
pnpm test           # 收尾只跑一次
```

自检清单（交付前逐条打勾，不写「建议进一步优化」）：

- [ ] 探针 A 修复后：`timeoutMs=300` 命令 `elapsed < 1500ms`，`ps` 无 `MARK_R91`
- [ ] `gate` + 超时证据的 run（构造一份老 run 文件）被 watcher 一拍推进，不再停在 `gate`
- [ ] 现场 run 的 `attempts` 语义：新跑的 t3 超时后 `attempts` 保持 0，`gateTimeouts=1`
- [ ] exit 非 0 的既有用例（r90/r70/r72）逐字绿
- [ ] 面板设置页 `gateTimeoutMs` 提示更新，且保存 `180000` 后回显一致
- [ ] 连续 2 次超时后出现「需人工」活动，且不再自动重跑（无 tick 风暴：观察 60s 内账本条目 ≤1）

---

## 7. 附：本轮探针（可复跑）

```bash
node docs/teamflow/2026-12-23-r91-gate-timeout/probes/gate-orphan-probe.ts
node docs/teamflow/2026-12-23-r91-gate-timeout/probes/gate-null-evidence-probe.ts
```

探针 A 实测输出（2026-12-23 14:58 +08）：

```
[t+1561ms] 超时 kill 之后的进程快照：
78702     1 bash -c sleep 6; echo ORPHAN_MARK_R91_DONE
timeoutMs=600，实际 resolve 用时 12016ms（放大 20.0×）
退出码=null（null = 超时）
```

探针 B 实测输出：

```
形态1 gate+null 证据（本次证据）：changed = 0 任务状态 = gate
  stuckGateOf → undefined
形态2 gate 无证据（残留）：      changed = 1 任务状态 = pending
形态1 再等 1 小时：              changed = 0 任务状态 = gate
```

两个探针都只读真实行为（A 真 spawn、B 纯逻辑），不写产品文件；日志落在 `mkdtemp` 临时目录并在结束时删除。
